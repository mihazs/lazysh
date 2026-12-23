// @vitest-environment jsdom
import { cleanupNativeMocks } from "./test/nativeCoreMock";
import { afterEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import SyncPanel, { parseSyncPreview } from "./SyncPanel";
import { defaults, getPreferences, savePreferences } from "./preferences";
vi.mock("@tauri-apps/api/core", async original => (await import("./test/nativeCoreMock")).mockNativeCore(original));
afterEach(() => { cleanupNativeMocks(); localStorage.clear(); });

const preview = {
  token: "review-one",
  scope: "settings",
  hosts: [
    {
      id: "new",
      name: "New host",
      hostname: "machine",
      port: 22,
      username: "dev",
      fingerprint: "SHA256:review",
      addHost: true,
      importCredentials: false,
    },
  ],
  conflicts: [],
};
it("rejects malformed encrypted-sync preview identities", () => {
  expect(parseSyncPreview(preview)).toEqual(preview);
  for (const value of [
    null,
    { ...preview, scope: "all" },
    { ...preview, hosts: [{ ...preview.hosts[0], port: 0 }] },
    { ...preview, conflicts: [{ id: "x", reason: 5 }] },
  ])
    expect(() => parseSyncPreview(value)).toThrow();
});
it("requires explicit preview and apply, and never automatically uploads", async () => {
  vi.mocked(invoke).mockImplementation(async (command) =>
    command === "sync_status"
      ? {
          configured: true,
          endpoint: "https://dav.example/",
          username: "dev",
          settingsEnabled: true,
          credentialsEnabled: false,
        }
      : command === "sync_preview"
        ? preview
        : { hostsAdded: 1, credentialsAdded: 0 },
  );
  const changed = vi.fn();
  render(<SyncPanel onHostsChanged={changed} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Preview remote settings" }),
  );
  expect(await screen.findByText("SHA256:review")).toBeTruthy();
  expect(
    vi
      .mocked(invoke)
      .mock.calls.some(
        ([name]) => name === "sync_apply" || name === "sync_push",
      ),
  ).toBe(false);
  fireEvent.click(
    screen.getByRole("button", { name: "Apply reviewed changes" }),
  );
  expect(
    await screen.findByText("Imported 1 host and 0 credential entries."),
  ).toBeTruthy();
  expect(invoke).toHaveBeenCalledWith("sync_apply", { token: "review-one" }, { headers: { "X-Lazysh-Access": expect.any(String) } });
  expect(changed).toHaveBeenCalledOnce();
});

it("keeps this device's toolbar key height, private keyboard and terminal engine choice out of uploads and out of reach of downloads", async () => {
  savePreferences({ ...defaults, toolbarKeyHeight: 44, privateKeyboard: true, terminalEngine: "native", fontSize: 18 });
  vi.mocked(invoke).mockImplementation(async (command) =>
    command === "sync_status"
      ? { configured: true, endpoint: "https://dav.example/", username: "dev", settingsEnabled: true, credentialsEnabled: false }
      : command === "sync_preview"
        ? preview
        : command === "sync_apply"
          // Another device's settings, with its own key height.
          ? { hostsAdded: 0, credentialsAdded: 0, preferences: { ...defaults, fontSize: 22, toolbarKeyHeight: 56, privateKeyboard: false, terminalEngine: "xterm" } }
          : undefined,
  );
  render(<SyncPanel onHostsChanged={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button", { name: "Upload settings" }));
  await vi.waitFor(() => expect(vi.mocked(invoke).mock.calls.some(([name]) => name === "sync_push")).toBe(true));
  const pushed = vi.mocked(invoke).mock.calls.find(([name]) => name === "sync_push")![1] as { preferences: Record<string, unknown> };
  expect(pushed.preferences.fontSize).toBe(18);
  expect(Object.hasOwn(pushed.preferences, "toolbarKeyHeight")).toBe(false);
  expect(Object.hasOwn(pushed.preferences, "privateKeyboard")).toBe(false);
  expect(Object.hasOwn(pushed.preferences, "terminalEngine")).toBe(false);
  fireEvent.click(await screen.findByRole("button", { name: "Preview remote settings" }));
  fireEvent.click(await screen.findByRole("button", { name: "Apply reviewed changes" }));
  await vi.waitFor(() => expect(getPreferences().fontSize).toBe(22));
  expect(getPreferences().toolbarKeyHeight).toBe(44);
  expect(getPreferences().privateKeyboard).toBe(true);
  expect(getPreferences().terminalEngine).toBe("native");
});

it("enables a category's preview and upload only once its ticked box is saved, and disables them as soon as it is cleared", async () => {
  vi.mocked(invoke).mockImplementation(async (command) =>
    command === "sync_status"
      ? { configured: true, endpoint: "https://dav.example/", username: "dev", settingsEnabled: true, credentialsEnabled: false }
      : { recipient: "shared-recovery-v1" },
  );
  render(<SyncPanel onHostsChanged={vi.fn()} />);
  const upload = await screen.findByRole("button", { name: "Upload credentials" });
  const preview = screen.getByRole("button", { name: "Preview remote credentials" });
  const box = screen.getByRole("checkbox", { name: /credential/i });
  fireEvent.click(box);
  expect(upload.matches(":disabled")).toBe(true);
  expect(preview.matches(":disabled")).toBe(true);
  fireEvent.submit(box.closest("form")!);
  await vi.waitFor(() => expect(upload.matches(":disabled")).toBe(false));
  expect(preview.matches(":disabled")).toBe(false);
  fireEvent.click(box);
  expect(upload.matches(":disabled")).toBe(true);
});
