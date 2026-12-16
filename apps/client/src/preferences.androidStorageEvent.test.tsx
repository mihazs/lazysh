// @vitest-environment jsdom
import {act, cleanup, render} from "@testing-library/react";
import {afterEach, expect, it, vi} from "vitest";
import {writeAndroidPreferences} from "./androidPreferencesStore";
import {defaults, prepareAndroidPreferences, usePreferences} from "./preferences";

vi.mock("./androidPreferencesStore", () => ({
  readAndroidPreferences: vi.fn(async () => undefined),
  writeAndroidPreferences: vi.fn(async () => {})
}));

afterEach(cleanup);

// The Android instrumentation seeds settings (terminal engine, toolbar chords) through localStorage plus a storage event.
it("adopts and persists a localStorage edit announced by a storage event on Android", async () => {
  await prepareAndroidPreferences();
  const seen: string[] = [];
  function Probe() {
    seen.push(usePreferences().terminalEngine ?? "default");
    return null;
  }
  render(<Probe />);
  const key = "lazysh.preferences.v1";
  await act(async () => {
    localStorage.setItem(key, JSON.stringify({...defaults, terminalEngine: "native"}));
    window.dispatchEvent(new StorageEvent("storage", {key}));
  });
  expect(seen.at(-1)).toBe("native");
  expect(vi.mocked(writeAndroidPreferences)).toHaveBeenCalledWith(expect.objectContaining({terminalEngine: "native"}));
});
