// @vitest-environment jsdom
import {act, cleanup, fireEvent} from "@testing-library/react";
import {afterEach, beforeEach, expect, it, vi} from "vitest";
import {writeAndroidPreferences} from "./androidPreferencesStore";
import {t} from "./i18n/core";
import {defaults, getPreferences, prepareAndroidPreferences, savePreferences} from "./preferences";
import {mountPreferences} from "./test/preferencesPanel";

vi.mock("./androidPreferencesStore", () => ({
  readAndroidPreferences: vi.fn(async () => undefined),
  writeAndroidPreferences: vi.fn(async () => {})
}));

const write = vi.mocked(writeAndroidPreferences);
beforeEach(async () => {
  await prepareAndroidPreferences();
  await savePreferences(defaults);
  write.mockClear();
});
afterEach(cleanup);

function holdWrite() {
  const started = Promise.withResolvers<void>();
  const pending = Promise.withResolvers<void>();
  write.mockImplementationOnce(() => {
    started.resolve();
    return pending.promise;
  });
  return {started: started.promise, finish: () => act(async () => pending.resolve())};
}

it("keeps both gesture edits while the first preference write commits", async () => {
  const page = mountPreferences(t("preferencesCategoryInput"), t("preferencesTerminalTouchGestures"));
  const held = holdWrite();
  fireEvent.click(page.getByRole("checkbox", {name: t("edgeGestureLeftMenu")}));
  await held.started;
  fireEvent.click(page.getByRole("checkbox", {name: t("edgeGestureBottomMenu")}));
  await held.finish();
  expect(getPreferences().edgeGestures).toMatchObject({leftMenu: false, bottomMenu: false});
});

it("keeps typing visible before storage acknowledges either edit", async () => {
  const page = mountPreferences(t("preferencesCategoryAppearance"));
  const font = page.getByRole<HTMLInputElement>("textbox", {name: t("preferencesFontFamily")});
  const first = holdWrite(), second = holdWrite();
  fireEvent.change(font, {target: {value: "M"}});
  await first.started;
  const firstDraft = font.value;
  expect(getPreferences().fontFamily).toBe(defaults.fontFamily);
  fireEvent.change(font, {target: {value: font.value + "o"}});
  await first.finish();
  await second.started;
  const secondDraft = font.value;
  expect(getPreferences().fontFamily).toBe("M");
  await second.finish();
  expect([firstDraft, secondDraft, getPreferences().fontFamily]).toEqual(["M", "Mo", "Mo"]);
});

it.each([
  {field: "snippets", title: "preferencesTextSnippets", remove: "preferencesRemoveSnippetValue1", alpha: {label: "alpha", text: "A"}, beta: {label: "beta", text: "B"}},
  {field: "chords", title: "preferencesKeyboardChords", remove: "preferencesRemoveChordValue1", alpha: {label: "alpha", keys: "C-a"}, beta: {label: "beta", keys: "C-b"}}
] as const)("preserves the selected duplicate in $field until commit", async ({field, title, remove, alpha, beta}) => {
  await savePreferences({...defaults, [field]: [alpha, beta, alpha]});
  const page = mountPreferences(t("preferencesCategoryInput"), t(title));
  const removals = (label: string) => page.getAllByRole<HTMLButtonElement>("button", {name: t(remove, {value1: label})});
  const held = holdWrite();
  fireEvent.click(removals("alpha")[1]);
  await held.started;
  const disabled = removals("alpha")[0].disabled;
  expect(getPreferences()[field]).toEqual([alpha, beta, alpha]);
  fireEvent.click(removals("beta")[0]);
  await held.finish();
  expect(getPreferences()[field]).toEqual([alpha, beta]);
  expect(disabled).toBe(true);
  expect(removals("alpha")[0].disabled).toBe(false);
});

it("blocks stale toolbar positions until the visible layout updates", async () => {
  await savePreferences({...defaults, toolbar: ["esc", "tab", "paste"]});
  const page = mountPreferences(t("preferencesCategoryInput"), t("preferencesToolbarKeysAndOrder"));
  const remove = (key: string) => page.getByRole<HTMLButtonElement>("button", {name: t("preferencesRemoveValue1", {value1: key})});
  const held = holdWrite();
  fireEvent.click(remove("esc"));
  await held.started;
  const disabled = remove("tab").disabled;
  fireEvent.click(remove("tab"));
  await held.finish();
  expect(getPreferences().toolbar).toEqual(["tab", "paste"]);
  expect(disabled).toBe(true);
  expect(remove("tab").disabled).toBe(false);
  await act(async () => fireEvent.click(remove("tab")));
  expect(getPreferences().toolbar).toEqual(["paste"]);
});

it("keeps a rejected font edit available for the next edit", async () => {
  const page = mountPreferences(t("preferencesCategoryAppearance"));
  const fallback = page.getByRole<HTMLInputElement>("textbox", {name: t("preferencesCJKFallbackFamilies")});
  write.mockRejectedValueOnce(new Error("storage rejected the write"));
  await act(async () => fireEvent.change(fallback, {target: {value: "Noto"}}));
  expect(fallback.value).toBe("Noto");
  expect(getPreferences().cjkFallback).toBe(defaults.cjkFallback);
  expect(document.querySelector('[role="alert"]')?.textContent).toBe(t("preferencesSettingsCouldNotBeSavedOnThisDevice"));
  await act(async () => fireEvent.change(fallback, {target: {value: fallback.value + " Sans"}}));
  expect(getPreferences().cjkFallback).toBe("Noto Sans");
});
