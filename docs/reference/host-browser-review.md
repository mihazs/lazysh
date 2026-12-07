# Host browser independent review

Status: the review required by [#1698](https://github.com/mihazs/lazysh/issues/1698), against the threat model
in the [host browser design](../host-browser.md#threat-model). Review of 2026-12-07.

## Reviewer, commit and independence

| | |
| --- | --- |
| Reviewer | A delegated Claude Code subagent (model `claude-sonnet-5-5`) in a fresh session and a fresh worktree. The maintainer chose a delegated subagent as the independent reviewer on #1698 (comment of 2026-12-03). |
| Independence | The session wrote none of the relay, the launcher, the viewer, the attach path or their tests, and had no part in the earlier review of `58ae6d60` (which filed [#3555](https://github.com/mihazs/lazysh/issues/3555)). It read the code and the tests first and used no author's summary as evidence. |
| Limit of that independence | The reviewer is the same model family as the agent sessions that wrote most of the code, and it is not a person, so it can share their blind spots. A person's review of the attach path is still worth having before the screen is promoted; no row has an open blocker. |
| Reviewed commit | `9d938df9` (`main`, 2026-12-07). Everything under review is on it: the opt-in gate and managed profile (#1707), the allow-list (#1708), the relay (#1884, #1907), the viewer (#2826), the input controls (#3143), navigation and tabs (#3401), the attach path (#3840, #3847, #3865) and the attach tests (#3903). |
| Raised by the review | One defect in the attach discovery, [#4006](https://github.com/mihazs/lazysh/issues/4006), fixed in [#4010](https://github.com/mihazs/lazysh/pull/4010). Two non-blockers: [#4011](https://github.com/mihazs/lazysh/issues/4011) and [#4012](https://github.com/mihazs/lazysh/issues/4012). |

## Method

Each threat-model row, and each item the issue names, was checked three ways: the code was read, the tests that
claim to cover it were read and run, and where no test exercised the claim on a real browser a probe was run
against one. The suites ran on one Linux host with Chromium 157.0.8103.79, Firefox 160.0.1 and OpenSSH 10.6, with
no real-browser test skipped for a missing browser:

| Command | Result |
| --- | --- |
| `cargo test -p lazysh-agent host_browser` (unit) | 77 passed |
| `cargo test -p lazysh-agent --test host_browser --test host_browser_relay` | 13 and 94 passed, 1 ignored (`cpu_by_rung`, a measurement that asserts nothing) |
| `cargo test --lib host_browser` in `apps/client/src-tauri` | 30 passed, 1 ignored |
| `LAZYSH_TEST_AGENT_BIN=<agent> cargo test --lib openssh_host_browser -- --ignored` (owned OpenSSH, real relay, real Chromium) | 1 passed |
| `vitest run` for `src/hostBrowser`, `HostBrowserPanel`, `HostBrowserSwitch` and `useHostBrowserOffered` | 230 passed |

The probes are small scripts that drive `lazysh-agent host-browser` over its wire protocol and look at the host
from outside (`/proc`, the file system, a download server). Each is described beside the row it backs.

## Verdicts per threat-model row

**Holds**: the mitigation works as written, with evidence. **Holds with a residual**: it works, and the named
residual is real and accepted or tracked.

| Row | Verdict | Evidence |
| --- | --- | --- |
| A page attacks the app | Holds | The client renders titles, URLs, dialog text and tab names as React text. `dangerouslySetInnerHTML`, `innerHTML` and an `href` built from page data do not occur under `src/hostBrowser` or `HostBrowser*.tsx`; frames are decoded with `createImageBitmap` of a JPEG blob. The native bridge bounds every message (`wire.rs`: JSON 64 KiB, JPEG 4 MiB, title 512, address 2048, tab title 200) and ends the stream on a broken length, an oversize frame or an unknown tag (`a_broken_length_an_oversized_frame_and_an_unknown_tag_break_the_stream`). Residual as written: a decoder bug in the device's JPEG stack, not reviewed. |
| A remote site attacks the debug endpoint (DNS rebinding, cross-site request) | Holds | Managed Chrome starts with `--remote-debugging-pipe` and no `--remote-allow-origins`. Probe: with a running managed Chromium session its 9 processes held **no TCP listener and no listening Unix socket**. For Firefox the relay writes the one `Host` header Firefox accepts and no `Origin` (`bidi.rs`), and refuses an upgrade whose `Sec-WebSocket-Accept` does not answer its key (tests for Chrome and Firefox). |
| Another account drives the browser through the loopback port | Holds with a residual | Chrome has no socket (probe above). Firefox listens on 127.0.0.1 for the session and accepts one session, so a second client is refused (`a_real_firefox_refuses_a_second_client_while_the_relay_holds_the_session`, passes on real Firefox). What remains is the window between Firefox publishing its port and the relay's `session.new`; it is the open question in the design and is filed as [#4012](https://github.com/mihazs/lazysh/issues/4012). |
| The debug endpoint is left open | Holds with a residual | See "Managed profile lifetime". The residual is [#4011](https://github.com/mihazs/lazysh/issues/4011): a browser that stays alive but stops reading its pipe blocks the relay's blocking write, and closing the channel does not end it (read from the code and its `shortcut:` comment, not reproduced). |
| The phone drives the browser into the host's network | Holds | `allow::address` accepts only `http://` and `https://` (case-sensitive, printable ASCII, at most 2048 bytes) and `about:blank`; `addresses_are_web_pages_or_blank` and the relay tests refuse `file:`, `chrome:`, `view-source:`, `javascript:` and `data:` for a typed address, a first page and a new tab in both adapters. The native command checks the same rule first (`valid_address`) and the relay checks again. The wording of the private-range confirmation is not a boundary and was not reviewed. |
| Cookies and sessions are read through the protocol | Holds | The relay sends only methods named in `ALLOWED` (28 Chrome methods) and `BIDI_ALLOWED` (14); `Cdp::send` asks `allow::command` before every write, whatever asked for it. The lists name no `Network`, `Storage`, `Runtime`, `DOM`, `Fetch` or cookie method; `Browser.setDownloadBehavior` is allowed only with `deny` and `script.evaluate` only for the fixed title expression in a sandbox realm. `whatever_a_client_sends_the_browser_only_gets_allow_listed_input_methods` and, for an attached browser, `a_client_cannot_make_an_attached_browser_do_more_than_the_closed_list` assert the browser only receives listed commands for a client that sends anything. The profile is ephemeral by default (below). |
| Typed secrets are captured | Holds | There is no logging call in `apps/agent/src/host_browser`, `apps/client/src-tauri/src/host_browser*` or `apps/client/src/hostBrowser`: no `println`, `eprintln`, `tracing`, `log::` or `console.`. The managed browser's stderr goes to `/dev/null` in the relay. A refusal names a class and never a page (`a_refusal_names_a_class_and_never_the_page`). Input travels only as messages over the SSH channel. The text field sets `autoCapitalize`, `autoCorrect`, `autoComplete` off and `spellCheck` false. Residual: the phone keyboard's own policies, not reviewed. |
| A site refuses or traps an automated browser | Holds | Documented as a limit; no workaround ships. |
| A compromised relay or companion | Accepted | Same trust as the companion; not reviewed further. |
| The user attaches to their normal browser | Holds with a residual, one defect fixed | See "Attach path". |

## The review items named in the issue

### Opt-in gate

Holds. The switch lives in its own strict file (`host-browser.json`); absent means off and a read creates nothing.
`session()` and `run()` call `settings::require_enabled` before anything else, and so does discovery. Tests
`a_switch_that_is_off_or_unreadable_starts_nothing`, `a_switch_that_is_off_or_unreadable_fails_before_anything_starts`,
`attach::discovery_is_refused_while_the_host_browser_switch_is_off` and
`attach::an_attach_with_the_switch_off_starts_and_contacts_nothing` pass. The developer prototype also needs
`LAZYSH_DEV_HOST_BROWSER=1`; the product relay needs only the switch, as designed.

### Managed profile lifetime (crash, SSH drop, SIGKILL)

Holds. Existing tests: `closing_the_view_ends_the_browser_its_helpers_and_the_profile`,
`signals_end_the_browser_and_remove_the_profile`, `a_killed_relay_leaves_a_profile_that_the_next_start_removes`, the
profile race tests (`stale_sweep_cannot_remove_a_fresh_kept_claim`, `cleanup_refuses_a_replaced_marker`) and the
owned-OpenSSH test, where closing the real SSH channel ends the real browser. The review added a probe against
real Chromium that relies on none of them:

| Case | Observed |
| --- | --- |
| SIGKILL of the relay | All 9 browser processes were gone within 0.2 s (`PR_SET_PDEATHSIG` and the closed pipe). The profile directory and its marker stayed (a SIGKILL cannot clean up); the next start removed them. |
| Stdin closed (what an SSH drop does to the exec channel) | All 9 processes gone within 0.2 s and the profile removed at once. |
| Permissions | The state directory and the profile directory were mode 0700 and the marker 0600. |

Residual, as the design says: a kill of the companion and the browser together leaves a profile until the next
start. A recycled pid can delay the removal of a stale profile; it cannot make the sweep delete a live one, because
the sweep removes only profiles whose marker names a dead process and cleanup refuses a marker another process replaced.

### Relay allow-list and denied-by-default capabilities

Holds. The cookie row above is the base. In addition: a clipboard command in a key event is refused
(`CLIPBOARD_COMMANDS`; `input_outside_its_bounds_a_clipboard_chord_or_an_unknown_field_is_refused` for Chrome and
`input_outside_its_bounds_a_clipboard_chord_a_pinch_or_an_unknown_message_is_refused` for Firefox), downloads are
denied before a page can start one (real Chromium `a_real_browser_denies_a_download_with_one_notice_and_writes_no_file`,
real Firefox `a_real_firefox_writes_no_download_to_the_host`), the file chooser is intercepted and no file is
supplied, and permissions and geolocation are refused by class. The client cancels device paste before it can be
forwarded (`HostBrowserInput.test.tsx` `refuses clipboard paste without forwarding its text`; the real browser's
default action in `host-browser-clipboard.spec.ts`). **Control** is off at every start and enforced by the relay
(`with_control_off_which_is_how_a_session_starts_every_input_is_refused_and_counted`, both adapters); the native
queue's revocation path from #3579 holds (`turning_control_off_is_not_rejected_by_a_full_command_queue` and the
interrupted-input cases pass).

### What reaches logs, app storage and sync

Holds. The code has no logging (above). The app keeps two device-local lists in `localStorage` under their own keys,
`lazysh.hostBrowserConfirmed.v1` and `lazysh.hostBrowserKeepProfile.v1`, holding host ids only (at most 64 each), and
a data-saver flag. A search for `lazysh.hostBrowser` finds them only in `hostBrowserConfirmation.ts` and its tests, so
the preferences snapshot that sync reads does not carry them. No address, title or frame is stored by the app or the
companion; the managed profile is the only place page data lands, and it is removed unless **Keep profile** was chosen
(`real_browser_kept_profile_persists_until_cleared`).

### First-use confirmation

Holds, with an observation. The confirmation is per host and device-local. The tool is offered only for a host whose
switch is on and which this device confirmed (`useHostBrowserOffered`), a second device can confirm without changing the
host switch (#3555, fixed in #3557; `HostBrowserSwitch.test.tsx` passes), and the confirmation names what the browser can
reach. Observation, not a defect: the confirmation gates what the app offers, while the native `host_browser_start` and the
relay check the host's switch only. The renderer is trusted app code, so no boundary is crossed; a future caller of
`host_browser_start` that is not the UI would not be asked.

### Attach path

Holds with a residual; one defect fixed.

- Acknowledgement and identity: the relay refuses an attach without `acknowledged` (`AttachNotAcknowledged`) and an
  id that a fresh discovery does not list, and the client never names a port or a path
  (`an_attach_that_is_not_acknowledged_or_not_discovered_connects_to_nothing`, and the Firefox variant).
- Discovery reads only files the user owns, opens them once with `O_NOFOLLOW | O_NONBLOCK`, bounds them to 512
  bytes, accepts only a plain `/devtools/browser/...` path, and requires every listener on the loopback port to be
  the user's (`/proc/net/tcp`). Directories of the companion's own managed profiles are left out of the process
  scan. Unit tests cover each.
- The same allow-list applies to an attached browser, and the tests with a real Chromium and a real Firefox that
  are already running pass (`a_real_chromium_that_is_already_running_is_attached_and_left_running`,
  `a_real_firefox_that_is_already_running_is_attached_and_left_running`).
- Only pages the relay opened are ever closed: `close_tab` refuses a page that is `theirs`, detach closes only the
  claimed ones, and the one other `closeTarget` is guarded by `!attached()`
  (`a_stopped_relay_closes_the_pages_it_opened_and_nothing_else`).
- **Probe: the user's browser keeps its own download behavior.** A real Chromium 157 with its own profile and a debug
  port, and a local server that answers every request as a download. Without the relay the page downloaded the
  file. While the relay was attached the same request wrote **no file**. After the relay detached, the next request
  downloaded again. The deny therefore ends with the relay's connection.
- **Defect found and fixed:** [#4006](https://github.com/mihazs/lazysh/issues/4006). Discovery found a Chromium with
  its own `--user-data-dir` only through the process's command line, and Chromium rewrites that into one
  space-joined string, so the browser was not listed. That is the path the documented instructions lead to
  (Chrome 136 and later ignores the flag on the default profile). The probe listed an empty set before the fix and
  the browser after it. Fixed in [#4010](https://github.com/mihazs/lazysh/pull/4010) with a parser test for both
  forms. Not a security defect: nothing was attached that should not have been. The real-browser attach tests did
  not catch it because they start the browser in its standard directory.
- Residual as written: while approval mode is ticked any process of any local account can raise the host's dialog,
  and a flag-started endpoint has no approval. The review did not find a way to make the relay act before the
  connection was accepted.

## Earlier findings reconciled

| Finding | State on the reviewed commit |
| --- | --- |
| [#3555](https://github.com/mihazs/lazysh/issues/3555) a second device could not confirm | Fixed in #3557; the tests pass. |
| [#3579](https://github.com/mihazs/lazysh/issues/3579) revocation lost to a full queue | Closed with evidence on 2026-12-07; the dedicated revocation channel and generations are on `main` and their Rust and Vitest tests pass. |
| [#3580](https://github.com/mihazs/lazysh/issues/3580) device clipboard paste reached the host browser | Closed with evidence; paste is cancelled and the real browser's default action is covered. |
| [#3581](https://github.com/mihazs/lazysh/issues/3581) rejected input was swallowed | Closed with evidence; a current-generation rejection ends the browser visibly. |
| [#3582](https://github.com/mihazs/lazysh/issues/3582) a rejected pause when the view hides | Closed with evidence; visibility changes are ordered and bounded. |

## Blockers

None. The one defect is fixed in #4010 (a functional defect, not a way past a protection), and the two
non-blockers are filed.

## Not reviewed

- A physical device: the soft keyboard, touch drag and pinch, the device's JPEG decoder and the app on Android or iOS
  (tracked under [#1710](https://github.com/mihazs/lazysh/issues/1710)).
- Google Chrome 144 or newer's approval mode. Only Chromium 157 ran, so the dialog's behavior on a stock Chrome stays as
  the [feasibility note](host-browser-feasibility.md) records it.
- macOS and Windows hosts: discovery's listener check and process scan are Linux only, and Windows has no relay.
- Whether an attached browser gives back its file-chooser interception and page size after detach, beyond what the
  stand-in tests show; only the download behavior was measured on a real browser.
- Real SSH saturation and mobile networks, and a host with several interactive accounts ([#4012](https://github.com/mihazs/lazysh/issues/4012)).
- The companion's own SSH server, the app's lock and access lease, the wording of the confirmations, and the crates
  the relay depends on.

## Conclusion

On the reviewed commit the threat-model rows hold with the residuals the design already states, one defect is fixed in
#4010, and the two non-blockers are filed. That meets the gate on the Firefox milestone and the normal-profile attach.
A person's review is still welcome and is not blocking.
