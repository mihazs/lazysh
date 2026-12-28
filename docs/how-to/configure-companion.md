# Install and configure the companion

Add agent visibility to an existing verified SSH connection. You need an agent and host you control; ordinary SSH and terminal access work without the companion. Installing it does not launch an agent or enable reporting automatically.

## Install on the remote host

1. Read [companion distribution and verification](../install-and-update.md#remote-companion-executables). Use a published release that actually contains the required executable and installation command; source support does not establish availability. Public v0.23.0 has no companion assets and is not backfilled.
2. In the native app, connect to the host and open **Agents → Host companion installation → Install companion**. The section first says where the companion goes and what it checks; nothing is installed until you press the button. On an existing installation, expand that section and choose **Update companion**.
3. Wait for the host's result and the app's own check of the installed version before treating installation as successful. An interrupted or unconfirmed attempt is not a rollback; retry verifies again.

**The host downloads the companion, not the phone.** The app fetches only the small release metadata and verifies it (the tag's commit, the release manifest and GitHub's digest for the asset), then sends the host a pin: the version, the exact size and the SHA-256. The host downloads that one file over HTTPS with its own `curl` or GNU `wget`, checks the exact size and digest before anything runs, runs the new executable once in a cleared environment (`--version` and a lifecycle event round trip), keeps the previous companion as `lazysh-agent.previous` and replaces the managed executable atomically. If the check after the replace fails, the previous companion is put back. A newer companion already on the host is never replaced, a file that is not the pinned one is discarded, and nothing uses `sudo`. The panel shows the host's download progress and each step. Companions without an `update` command (1.28.0 onwards) are updated this way; the app does not need SFTP for it.

**Check for updates.** **Check for updates** reads the installed version and the latest verified release without installing anything. When the companion has the `lazysh-agent update` command, **Update companion** normally runs it on the host with the app's verified version, size and SHA-256 pin. The host verifies the pin, downloads, tests and replaces the companion. On Linux and macOS the app uses the fixed script for older companions, and to install a managed copy when the latest version is only on PATH.

**Roll back.** When the check finds that the host kept a previous companion (`lazysh-agent.previous`), the panel offers **Roll back to X.Y.Z**. The host restores that copy through its own `lazysh-agent update --rollback`, which needs no network and downloads nothing on the phone or the host. The app reads the digest of the kept copy from `lazysh-agent update --status` and sends it as `--expect-previous-sha256`, so a rollback never restores a copy other than the one the panel showed: if another update or a rollback replaced it first, the host exits 31, nothing is replaced, and the panel asks you to check again. The companion you leave becomes the new previous copy, so a second rollback undoes the first. Companions without `update` have nothing to roll back through.

A Linux or macOS host therefore needs outbound HTTPS to `github.com`, `curl` or GNU `wget` (BusyBox `wget` is refused because it may not check certificates) and `sha256sum` or `shasum`. If it cannot reach GitHub or lacks those tools, the panel shows a separate button, **Install through this device**. That is the previous behavior, kept only as an explicit offline fallback: this device downloads the 9 to 12 MB companion, verifies it and uploads it over SFTP, so it uses the device's data and needs SFTP. It is never used unless you press it. Failures from the host are named in the panel (for example a downloaded file that did not match the release, a companion that failed its self test, or another update already running) and none of them leaves a partial installation.

The managed location supports Linux x64/ARM64, macOS Intel/ARM64 and Windows x64 OpenSSH hosts. A Windows host installs through the host route only (it downloads the companion itself with PowerShell and `update --ensure-managed`; there is no upload through the phone) into `%LOCALAPPDATA%\lazysh\companion\lazysh-agent.exe`. Any other host (another CPU architecture, a BSD, 32-bit or ARM64 Windows) is refused on both routes with "not supported on this host platform yet" before anything is downloaded or written, and a companion already on its PATH keeps working. The app prefers this managed executable but preserves existing PATH installations, including SSH hosts without SFTP. Installation does not modify PATH, hooks, settings or event data and requires no extra credentials or shell command. The managed binary is not thereby a global `lazysh-agent` command. Its user-data location follows the remote environment: on Linux an absolute `XDG_DATA_HOME` (otherwise `~/.local/share`), and on macOS `~/Library/Application Support`, followed by `lazysh/companion/lazysh-agent`. Do not assume that installation data and the separate event-state directory are the same location.

For a source installation instead, run these commands **on the remote host from a trusted repository checkout**, with Rust stable installed:

```sh
cargo install --path apps/agent --locked
lazysh-agent snapshot --limit 50
```

For this source/PATH installation, make `lazysh-agent` available on the noninteractive SSH PATH. The shell commands below assume that PATH installation; with a managed-only installation, use the app controls or invoke its verified absolute executable path explicitly. A new store can return an empty session list; that confirms a snapshot read, not a running agent.

## Update the companion on the host

**Update companion** runs on the host, as described in [Install on the remote host](#install-on-the-remote-host); [ADR 0003](../architecture/adr-0003-host-side-companion-update.md) fixes the design. What it does, and what stays the same:

The Agent view and Host settings show **Update available** after the host's last successful scheduled check finds a newer companion. Select it to open the installation controls; this notice does not start an update or download anything on the device.

- **No download on the phone.** The app fetches only the small release metadata (at most 344,064 bytes) and tells the host which version, size and SHA-256 to install. The host downloads the release over its own network, over HTTPS with certificate verification, checks the size and the pinned SHA-256 before it runs anything, tests the new executable, keeps the previous one and replaces the managed executable atomically. The host needs outbound HTTPS to GitHub, no `sudo` and no extra credentials. It only ever writes the user's managed `lazysh/companion` location, never a PATH copy.
- **Old companions.** A companion without the `update` command (for example 1.28.0) is updated by a short fixed script that the app runs over SSH: `sh` with `curl` or GNU `wget` on Linux and macOS. It needs `curl` or GNU `wget` and `sha256sum` or `shasum`. On a Windows x64 host, managed updates use the companion’s own `update` command.
- **Linux or macOS host has no internet.** The app offers a separate, clearly labelled **Install through this device** action, which keeps the previous behavior (the device downloads about 9 to 12 MB and uploads it over SFTP). It is never used unless you choose it.
- **From the host terminal**, with a PATH or managed executable that has the command:

  ```sh
  lazysh-agent update --check     # exit 0 up to date, 10 update available
  lazysh-agent update --dry-run   # download, verify and test, change nothing
  lazysh-agent update --yes       # install the latest stable release
  lazysh-agent update --rollback --yes
  lazysh-agent update --status --json
  ```

  Exit codes, JSON output and every flag are in the [CLI contract](../architecture/adr-0003-host-side-companion-update.md#cli-contract) and the [companion update reference](../reference/companion-update.md). A lower version is installed only with `--version X.Y.Z --allow-downgrade`.
- **Automatic updates.** A companion older than the lazysh app that connects updates itself to the app's version unless you turn it off; see [Keep the companion current](#keep-the-companion-current). It also checks for a newer release by itself (channel, interval and window are settings, and `auto-update enable` adds a timer for hosts nobody opens the app on); the update-available badge in the app is planned and not released yet ([#1446](https://github.com/mihazs/lazysh/issues/1446)).

## Keep the companion current

A companion older than the app that talks to it updates itself to the app's version (policy `install`, the default). Nothing needs doing, and nothing is downloaded on the phone: the host fetches the release itself. It also looks for a newer release by itself, at most once a day, and installs it when the host is idle (never during an agent turn; you can restrict it to a time window). To stop it, run `lazysh-agent auto-update status` on the host, then `lazysh-agent auto-update set --expected-revision <revision> --policy off` (or `notify` to keep it from changing the executable). To undo an update, use `lazysh-agent update --rollback`; the rolled-back version is not installed again behind your back. See [Companion updates](../companion-settings.md#companion-updates).

## Let lazysh set up the host

When you connect to a host (native app, SSH sessions), a card **Set up lazysh on <host>** lists what lazysh would put there: the companion in your user data folder, and the [browser shim](../companion.md#open-host-browser-requests-on-your-device-browser-shim) (links in your user data folder and one marked block in your shell startup files). Nothing is written before you answer:

- **Always** installs the companion through the host (the host downloads and verifies it, as in [Install on the remote host](#install-on-the-remote-host); a host without a route to GitHub offers **Install through this device**) and then enables the shim. For every agent lazysh finds on the host with an existing profile folder (Claude Code, Codex, and so on), the card lists a ticked box for its lifecycle hooks (with the lazysh skills for Claude Code and Codex); untick an agent to skip it. An agent that already has hooks of its own is shown and left alone, and no profile folder is ever created. A host without the companion cannot name its agents yet, so the card has one ticked box for every agent found there; untick it to choose them one by one once the companion is installed. Kimi and Aider keep their manual cards under Agents settings. The card ends with a reminder to restart your shell on the host. The next connections to that host set up anything still missing without asking.
- **Not now** hides the card for this connection only; it comes back on the next one.
- **Never** is remembered for the host on this device and the host is not read again. Take it back under **Agents → Setup → Setting up this host**.

On a Linux or macOS host with no Herdr or saved default multiplexer, if the verified release lists a managed build, the card also shows an unchecked box to install the managed Herdr and open it when you connect; ticking it before **Always** installs it after the companion and the shim and sets it as the host's default multiplexer (see [Managed Herdr in the card](../companion.md#managed-herdr-in-the-card)). Leaving it off changes nothing.

The answer lives on this device, per host. A host whose shim is already enabled, or that cannot have it, shows no card. **Preferences → Sign-in on hosts** shows the shim as Enabled, Not enabled or needing the companion, with **Enable**, **Repair** or **Set up this host** to do it from the app. No step needs a command on the host. Repair after a companion update and **Remove lazysh from this host** are in the same place (see [Repair and remove from the app](../companion.md#repair-and-remove-from-the-app)). Design: [ADR 0004](../architecture/adr-0004-sso-localhost-tunnel-and-guest-browser.md#amendment-built-in-host-setup), epic [#3945](https://github.com/mihazs/lazysh/issues/3945).

Open a new shell and restart running agents to pick up what changed. The setup cannot reach `ssh host command`, cron, services or a cleaned `PATH`, and Windows hosts get nothing.

## Open host links on your device (optional)

Programs on the host that open a browser (`aws sso login`, `gcloud auth login`, `codex login`, `xdg-open`) can hand the link to lazysh so it opens on your phone or desktop. The host half is the opt-in browser shim ([details](../companion.md#open-host-browser-requests-on-your-device-browser-shim)); the app reads them while a session is open and asks you first ([Open pages the host asks for](sign-in-on-a-host-from-your-device.md#open-pages-the-host-asks-for)).

1. The card above (or **Preferences → Sign-in on hosts**) enables it. By hand, on the host, run `lazysh-agent browser-shim install`. Then open a new shell (the startup files are read when a shell starts). It adds wrapper commands under `~/.local/share/lazysh/companion/shims/` and one marked block to your shell startup files; nothing else changes.
2. Run `lazysh-agent browser-shim status` to see the wrappers, the startup files and whether a device is attached.
3. Until a device is attached, `xdg-open` and friends behave as before, and on a host with no browser they print `lazysh: open this on your device: URL`, which the terminal turns into a tappable link.
4. To undo it, run `lazysh-agent browser-shim uninstall`. It restores each startup file byte for byte.

With the shim installed, tools that fall back to a device code when the host has no browser launcher (`az login`) start their browser flow instead.

## Enable reporting deliberately

1. Follow [agent hook setup](../agent-hooks.md) for your installed provider and selected existing profile. Inspect changes before applying them; preserve unrelated hooks. Managed hook setup binds the resolved absolute executable and needs no PATH change. Select alternate profiles explicitly: discovery respects provider overrides/XDG paths but does not prove which profile a running agent loaded. Configuration printers only print fragments and do not install them or change provider trust.
2. For manual Claude configuration, run `lazysh-agent claude-config` on the host and merge its printed `hooks` entries into Claude settings. Run Claude in tmux if you need its reported `TMUX_PANE`. For other agents, use the [adapter contracts](../companion.md); unsupported integration is not implied by the generic event protocol.
3. Open or refresh **Agents** in the app. It reads `lazysh-agent snapshot --limit 50` over the selected verified SSH connection. Check that a known, newly reported event appears. If no event appears, inspect the installed provider hook rather than assuming the agent is idle or finished.

The foreground board refreshes every five seconds without duplicating pending reads. Hidden/background boards do not initiate automatic reads. Refresh does not scan transcripts, open history or reload host settings. A displayed row is the last report, not proof that its process is alive.

## Configure optional access separately

Use [host settings](../companion-settings.md) to control new discovery, recorded-usage and device operations. Reading a selected transcript, enabling [reported history](../companion.md#optional-claude-reported-history-shortcut), installing [product skills](../product-skills.md) and enabling [Claude waiting-hook approvals](../approvals.md) are separate actions. Transcript views and lifecycle events grant no approval or terminal-input authority. Review [confirmed terminal input](../chat-terminal-input.md) before using its separate destination confirmation flow.

For exact schema, retention and backup constraints, see [event storage reference](../reference/companion-events.md). For session meaning, see [session lifetime](../explanation/session-lifetime.md). Return to [documentation](../README.md) for other tasks.

## Set up or remove the host from a script

`lazysh-agent setup --check --json` reports the browser shim and the hooks of detected agents without writing anything. `lazysh-agent setup --apply [--shim] [--hooks claude codex]` applies them and records your choice, `lazysh-agent setup --repair` re-applies only what the record names, and `lazysh-agent uninstall [--purge]` removes exactly that (`--purge` also deletes the companion from the managed directory). The app does the same from Settings, General, Sign-in on hosts, "On this host": it repairs after a companion update and offers Remove lazysh from this host; see [Repair and remove from the app](../companion.md#repair-and-remove-from-the-app). See [Set up the host with one command](../companion.md#set-up-the-host-with-one-command-setup).
