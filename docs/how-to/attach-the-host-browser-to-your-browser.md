# Attach the Host browser to a browser you already run

Show the Chrome, Chromium or Firefox that is already open on your host, with its tabs and sign-ins, in the app's **Host browser** tool instead of a blank browser the app starts. The app never starts, restarts, closes or reconfigures that browser: you give it a loopback debug endpoint on the host, and the app connects to it.

This guide is for a task. The design, the threat model and the wire contract are in the [Host browser specification](../host-browser.md#attaching-to-the-normal-profile); what a real Chrome did when asked is in the [feasibility measurements](../reference/host-browser-feasibility.md#attaching-to-a-running-chrome-approval-mode).

## Before you start

- A saved host with the [companion installed](configure-companion.md) and current. A companion that predates attaching answers `host_browser_companion_required`, and the screen shows the discovery error.
- The **Host browser** switch on for that host, and the first-use confirmation given on this device (**Host settings**, see [Host browser](../companion-settings.md#host-browser)). It is the only switch that is off by default.
- A Linux or macOS host. A Windows host is not supported (see [Troubleshooting](#troubleshooting)).
- Someone at the host's screen, if the browser asks for approval (Chrome 144 or newer, below). Your phone cannot answer that dialog.
- One of these browsers on the host:

| Browser | Version | How you give it an endpoint |
| --- | --- | --- |
| Google Chrome or Chromium | 144 or newer | Tick **Allow remote debugging for this browser instance** at `chrome://inspect/#remote-debugging`. Nothing restarts. Every connection then needs **Allow** on the host's screen. |
| Any Chromium (the relay accepts 111 or newer) | Chrome 136 or newer needs its own profile folder | Start it with `--remote-debugging-port` and its own `--user-data-dir`. Chrome 136 or newer ignores the flag on its default profile. There is no approval step. |
| Firefox | 159 or newer (the managed Firefox adapter's floor) | Start it with `--remote-debugging-port`. There is no approval step. |

The version is read from the browser when you attach; an older one ends the attach with a message naming it. The 144 figure for the box is from the spec and the app's own text; it was measured on a Chromium 157 and on [Google Chrome stable 159](../reference/host-browser-feasibility.md#google-chrome-stable-159). A Chrome 144 build itself has not been tried.

## Give your browser a debug endpoint

Do this on the host, once. Pick one way.

**Chrome or Chromium 144 or newer, no restart.** Open `chrome://inspect/#remote-debugging` and tick **Allow remote debugging for this browser instance**. The setting stays on across restarts until you untick it. Untick it when you are done if you do not want the endpoint to remain.

**Any Chromium, started with a flag.** Close the browser, then start it again with a debugging port and its own profile folder. Every window of the running browser goes away when you close it.

```sh
google-chrome --remote-debugging-port=9222 --user-data-dir="$HOME/.config/lazysh-chrome"
```

Anyone who can reach that port holds the profile, with no approval. Use a profile folder you do not mind exposing.

**Firefox.** Start it with a debugging port. A running Firefox ignores the flag, so quit it first.

```sh
firefox --remote-debugging-port=9222
```

The screen shows these same commands, each with a copy button, when it finds nothing to attach to.

## Attach in the app

1. Connect to the host and open the **Host browser** tool in the session. It starts its blank managed browser first, as it always does.
2. Choose **Attach to your browser** in the tool's bar. This stops the managed browser and opens the chooser.
3. Wait for **Looking for browsers on the host**. The browsers the host can attach to are listed as radio buttons, each with a Chrome or Firefox icon and the name the host reported. A single browser is already selected. Choose **Look again** after you changed the host.
4. Read **What attaching exposes**: everything open in that browser (tabs with titles and addresses, and what the pages show), with cookies and signed-in sessions in reach of the connection; the connection stays on the host's loopback and this device never learns the port; the app never closes your tabs or your browser; and Chrome 144 and newer asks you to allow the connection on the host's screen in a dialog that names no app, so approve only a dialog you just caused.
5. Tick **I understand what attaching exposes**. **Attach** stays disabled until a browser is picked and the box is ticked.
6. Choose **Attach**. For a flag-started Chromium or a Firefox the view opens at once. For a Chrome in approval mode the bar says **Waiting for approval in the browser** with a hint that this device cannot answer it. At the host, click **Allow** in the browser's remote debugging dialog. **Cancel** gives up at once. If nobody answers within two minutes, the attach ends and is not retried.
7. Use the view. The tab list shows the browser's own pages (up to 16, never developer tools or extension pages); choose a tab to switch to it, which also activates it on the host's screen. **New tab** opens a page the app may close later. The close button is not drawn on a tab you did not open. Control, the address bar, back, forward, reload and the keyboard work as in [any Host browser session](../host-browser.md#first-page-load-failures-and-open-in-host-browser); **Control** is off until you turn it on.
8. Choose **Detach** when you are done. The app stops its connection, closes only the pages it opened, and leaves your browser, its tabs and its debug setting as they were. The tool says so.

An attach that ends for any reason, including a refusal, offers the chooser again and is never restarted by itself, because each attempt raises a dialog on the host's screen.

## What it exposes and what it never does

An approved connection reaches the whole browser: every tab's title and address, and the signed-in sessions of that profile. The app's relay on the host stands between that and your phone and answers only a closed list of commands, the same list as for a managed browser.

- Tabs and their titles and addresses are shown. The page is streamed as pictures; the app stores no page content, address, title, cookie or frame, and logs none.
- It never closes a tab it did not open, restarts or closes the browser, answers its approval dialog, or changes its settings or profile.
- It does not give the phone cookies, storage, a JavaScript console, raw DevTools or request interception, and it denies downloads, file choosers and permission prompts for as long as it is connected.
- It never sends a port or a path to the app. You can only pick what discovery listed, and the id is checked against a fresh discovery at attach time.

The full model, including what remains open, is in [Threat model](../host-browser.md#threat-model) and [What it will not do](../host-browser.md#what-it-will-not-do).

## Troubleshooting

**"No browser on this host accepts a connection yet."** Discovery lists only a browser that is running now with an endpoint of yours. It reads the port file the browser writes (`DevToolsActivePort` for Chromium, `WebDriverBiDiServer.json` in the Firefox profile) and keeps it only when the file is yours, is not a link, is at most 512 bytes, names the loopback, and something listens on that port. Check that the browser is running, that the box is still ticked or the flag was used, and press **Look again**. A port file left behind by a quit or unticked browser is not listed.

Where it looks:

- Linux, Chromium: `~/.config/google-chrome`, `google-chrome-beta`, `google-chrome-unstable` and `chromium` (below `$XDG_CONFIG_HOME` when set), plus the `--user-data-dir=<absolute path>` of every process of yours started with `--remote-debugging-port`. Write the flag with an equals sign, or the folder is not found.
- Linux, Firefox: the profiles in `~/.mozilla/firefox`, `~/.config/mozilla/firefox` and the snap and flatpak locations, plus the `--profile <absolute path>` of every such process.
- macOS: `~/Library/Application Support/Google/Chrome` and `Chromium`, and the Firefox profiles in `~/Library/Application Support/Firefox/Profiles`. The process scan is Linux only, so on macOS a Chromium started with its own `--user-data-dir` is not found. Use the `chrome://inspect` box there, or leave the profile in a standard folder.
- The relay's own managed Firefox profile is never listed.

**The host browser is turned off** (`HostBrowserDisabled`). Turn on **Host browser** in Host settings, then start again.

**"Refused on the host. Nothing was connected."** The browser declined the connection, for example because the dialog was refused. Any failure to open the connection also ends this way. Start again and approve a dialog you just caused. It is not retried.

**"Nobody approved the connection on the host in time."** The dialog waits two minutes. Someone must be at the host's display; a host without a display cannot use approval mode. The flag-started way needs no approval.

**"That browser is no longer listening for a connection on the host."** Remote debugging was turned off or the browser quit between the list and the attach. Check the box or the flag, then pick it again.

**Firefox ends with a code such as `BrowserSessionBusy`.** Firefox allows one remote session at a time, and one is already open (another tool, or a previous attach that never ended). The relay never restarts Firefox or ends a session that is not its own. Quit and start Firefox again with the flag, then attach. The app shows this as "The host browser ended (BrowserSessionBusy)" because the screen has no wording for it yet.

**"This host's browser version is not supported."** The message says Chrome or Chromium 111 or newer for every browser. A Firefox older than 159 is refused with the same message and names its version.

**Windows hosts.** Not supported. Discovery lists nothing on Windows (the check that a port file is yours exists on Unix only), and the managed browser answers that the host cannot run the host browser.

**The box at `chrome://inspect/#remote-debugging` is greyed out.** The host's `RemoteDebuggingAllowed` policy is off, so the browser opens no endpoint and the app lists nothing. Ask whoever manages the host, or use a managed browser.

**The browser never prompts but I expected it to.** A Chromium started with `--remote-debugging-port` and a Firefox have no approval step; only the Chrome 144 box does.

## Reference: `host-browser discover`

The app runs this over the SSH session, and you can run it on the host to see what the app would list:

```sh
lazysh-agent host-browser discover
```

```json
{"schemaVersion":1,"browsers":[{"id":"chrome-9222","browser":"chrome","name":"Chromium"}]}
```

- `id` is `chrome-<port>` or `firefox-<port>`. `browser` is `chrome` or `firefox`. `name` is, for example, `Google Chrome`, `Google Chrome Beta`, `Google Chrome Dev`, `Chromium`, `Firefox`, or `Chrome-family browser` for a browser found through its command line. The command never prints a port path, a directory or a process.
- It starts, writes and signals nothing, and exits 0 with an empty `browsers` list when nothing is found.
- It needs the Host browser switch on. When it is off it exits 1 with `lazysh-agent: HostBrowserDisabled: operation failed`.
- The `host-browser` command is hidden from the top-level `--help`. The app bounds the answer: at most 16 browsers, and it refuses a schema version other than 1.

Return to [documentation](../README.md) for other tasks.
