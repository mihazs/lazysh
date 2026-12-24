# Host browser feasibility measurements

Status: evidence for the [host browser design](../host-browser.md), umbrella
[#1250](https://github.com/mihazs/lazysh/issues/1250). Measured on 2026-11-11 on one development host; the
approval mode for a running Chrome was measured on 2026-11-15 on the same host
([#1697](https://github.com/mihazs/lazysh/issues/1697)), and repeated on Google Chrome stable on 2026-12-23
([below](#google-chrome-stable-159)). The figures describe what was measured, not released behavior. It answers one question: can lazysh show and control the host's
Chrome and Firefox from a phone, and at what cost.

## Answer

| | Chrome / Chromium (DevTools Protocol) | Firefox (WebDriver BiDi) |
| --- | --- | --- |
| Live frames | Yes. Push screencast: 60 frames per second on loopback and through an SSH tunnel, sent only when the page changes. | Yes, by polling screenshots. No push screencast: the BiDi `startScreencast` command writes a video file on the host and delivers no frames. |
| Input | Mouse, touch (including two-finger pinch), wheel, key events, `insertText` and IME composition. Long press needs a right click. | Pointer (touch and mouse), wheel and key actions. No text insertion or composition: one key action per character. No page pinch in the probe. |
| Tabs and navigation | Yes (`Target`, `Page`). | Yes (`browsingContext`). |
| Needs a debug flag at launch | Yes, `--remote-debugging-port` or `--remote-debugging-pipe`. | Yes, `--remote-debugging-port`. |
| Socket-free mode | Yes, `--remote-debugging-pipe`. | No. |
| Attach to the user's running browser | Only by restarting it with the flag (Chrome 136 or newer ignores the flag on the default profile) or, on Chrome 144 or newer, by a box the user ticks and an "Allow remote debugging?" dialog on the host's screen for every connection. The dialog cannot be answered from the phone ([measured](#attaching-to-a-running-chrome-approval-mode)). | Only by restarting it with the flag. A running instance ignores it. |
| Concurrent clients | Several. | One session. A dropped client blocks all later ones until Firefox exits. |
| Cost on the host (this machine) | 41 percent of one core at 60 fps, 185 MB. | 73 percent of one core polled at 60 fps, 520 MB. |

Both are feasible. Chrome is the first target because it streams frames by itself and has a socket-free
mode. Firefox needs a polling relay and a session guard, and is a later milestone.

## Machine and method

- One Linux x86_64 development host with 24 cores. Chromium 156.0.8078.79 (Arch Linux build) in
  `--headless=new`, Firefox 159.0.1 in `--headless`. Client scripts ran in Bun 1.3.14 using its built-in
  WebSocket.
- Every browser used a throwaway profile directory under `/tmp`, started by the script and deleted
  afterwards. No real browser profile, running browser, cookie store, history or saved password was touched or
  read; the host's own Firefox kept running untouched in a separate process. One probe called the BiDi
  `storage.getCookies` command against the empty throwaway Firefox profile only to see whether the command
  exists (it answered with an empty list).
- The SSH path was a real OpenSSH: a throwaway `sshd` on a random loopback port with key authentication and its
  own host key, and `ssh -L` forwarding a local port to the browser's loopback debug port. This is the same
  hop that `direct-tcpip` adds in the app, except that the app's Rust client does not need a local listener.
- Phone links were simulated by a user-space proxy between the client and the SSH-forwarded port. It delays
  each direction by a fixed one-way time and caps the rate, in strict order. Three profiles: Wi-Fi-like
  (10 ms round trip, 50 Mbit/s), LTE-like (40 ms, 20 Mbit/s) and poor (150 ms, 1.5 Mbit/s). These are
  models, not recordings of a real network.
- Fixture page, 412 by 915 CSS pixels at device scale factor 1:
  **scroll** is a long white text page that scrolls by itself (the heaviest realistic page),
  **busy** is a full-viewport canvas with a moving gradient and 60 circles, and **static** is a page that
  only changes when tapped. The same page served from a Bun loopback server.
- Frame sizes below are the encoded image bytes. On the wire, DevTools frames are base64 inside JSON, which is
  about 33 percent larger.
- A measurement is a single run of 5 to 6 seconds, not a statistical study. Differences of a few percent are
  noise.

## Chrome streaming

`Page.startScreencast` is marked experimental in the protocol. It accepts `format` (`jpeg` or `png`),
`quality`, `maxWidth`, `maxHeight` and `everyNthFrame`; Chromium 156 also lists `maxFramesInFlight` and
`sendLastFrame`. Each `Page.screencastFrame` event must be acknowledged with `Page.screencastFrameAck`
before more frames arrive.

Loopback directly and through the SSH tunnel (no simulated link):

| Page | Encoding | Direct | Through SSH | KB per frame | Payload, direct |
| --- | --- | --- | --- | --- | --- |
| scroll | JPEG q60, every frame | 59.6 fps | 59.8 fps | 67.3 | 32.8 Mbit/s |
| busy | JPEG q60, every frame | 60.0 fps | 60.0 fps | 14.6 | 7.2 Mbit/s |
| busy | JPEG q35, every frame | 59.8 fps | 55.6 fps | 10.9 | 5.3 Mbit/s |
| busy | JPEG q60, every 3rd frame | 20.0 fps | 20.0 fps | 14.6 | 2.4 Mbit/s |
| busy | PNG, every frame | 59.4 fps | 59.4 fps | 340 | 165 Mbit/s |
| static | JPEG q60 | 1 frame when nothing changes | | 4 | idle is free |

- The SSH hop itself cost nothing visible at this rate: a protocol round trip rose from 0.09 ms to 0.13 ms.
- Frames are produced only when the page changes. An idle page costs one frame and no bandwidth.
- PNG is unusable on a phone link. Quality 35 against 60 saved about 25 percent.
- Frames come at CSS size. With a device scale factor override the screencast stayed 412 by 915 while
  `Page.captureScreenshot` returned 824 by 1830. A sharp frame needs `--force-device-scale-factor` at launch,
  or a `captureScreenshot` once the page is idle.
- Through the simulated links, scroll page, JPEG:

| Link | q60, every frame | q40, every 3rd frame | q35, 309 by 686, every 6th frame | Protocol round trip |
| --- | --- | --- | --- | --- |
| Wi-Fi-like, 10 ms, 50 Mbit/s | 49.1 fps, 27.1 Mbit/s | 20.0 fps, 8.8 Mbit/s | 9.8 fps, 2.3 Mbit/s | 10.3 ms |
| LTE-like, 40 ms, 20 Mbit/s | 35.2 fps, 19.4 Mbit/s | 19.9 fps, 8.7 Mbit/s | 9.9 fps, 2.4 Mbit/s | 46 ms |
| Poor, 150 ms, 1.5 Mbit/s | 2.9 fps, 1.6 Mbit/s | 3.7 fps, 1.6 Mbit/s | 6.3 fps, 1.5 Mbit/s | 152 ms |

  On the first two links the frame rate follows the requested rate until the rate cap is reached. On the poor
  link every configuration filled the 1.5 Mbit/s cap, so the frame rate was set by bytes per frame, not by the
  round trip. The lesson is that frame size, quality and rate are the levers, and that a text-heavy page at full
  rate needs 27 to 33 Mbit/s.
- Tap to visible change (24 taps per link, mean image brightness crossing a threshold in the next frame):

| Link | Median | 95th percentile |
| --- | --- | --- |
| Loopback directly | 17.3 ms | 25.3 ms |
| Loopback through SSH | 16.6 ms | 24.2 ms |
| Wi-Fi-like | 49.9 ms | 137 ms |
| LTE-like | 95 ms | 98 ms |
| Poor (19 of 24 taps seen in the window) | 319 ms | 330 ms |

  The script awaited the mouse press before sending the release, so each figure includes two sequential round
  trips. A tap sent as press and release without waiting should save one round trip; that is derived, not
  measured. A loopback tap costs one display refresh (16.7 ms).
- `Page.captureScreenshot` as a fallback: 30.8 frames per second on loopback (33 ms each, 5.3 KB for the
  static page), 19.9 on the LTE-like link and 5.4 on the poor link. Tap to visible change by polling: 44 ms on
  loopback, 158 ms on the LTE-like link, 490 ms on the poor link.
- **Hidden tabs do not stream.** With two tabs, the background tab produced 1 frame in 1.5 seconds against 90
  in the foreground, and the protocol reports `Page.screencastVisibilityChanged`. A viewer shows one tab at a
  time, and switching tabs means `Target.activateTarget`, which also switches the tab a person at the host sees
  in a headed window.
- Chrome's address bar and tab strip are not in the frames. The screencast is the page content only, so lazysh
  draws its own address bar and tab list.

## Chrome input and tabs

Probed on a page with mobile emulation and touch emulation on.

| Action | Result |
| --- | --- |
| Tap by `Input.dispatchMouseEvent` press and release | Works. 24 of 24 toggles seen. |
| Tap by `Input.dispatchTouchEvent` | Works and focused an input field. |
| Mouse wheel, `deltaY` 500 | Page scrolled 408 px after 0.5 s (smooth scrolling still in progress). |
| One-finger touch drag of 400 px | Page scrolled 420 px. |
| `Input.synthesizeScrollGesture` (experimental), 300 px | Page scrolled 426 px. |
| Two-finger spread by `Input.dispatchTouchEvent` | Visual viewport scale 1 to 5 (the page's maximum). |
| `Emulation.setPageScaleFactor(2)` | Scale 2. |
| `Input.synthesizePinchGesture` (experimental) | No change in this run. |
| Control and wheel | No zoom. |
| Touch held 700 ms | No `contextmenu` event. |
| Right-button mouse click | `contextmenu` event fired. Long press must map to a right click. |
| `Input.insertText` of `hello éç 世界 😀` | Typed exactly, 16 ms in one call. The protocol describes it as inserting text "that doesn't come from a key press, for example an emoji keyboard or an IME"; a page's key handlers are not exercised by it (not tested). |
| `Input.dispatchKeyEvent` with `text` | Typed the character. Backspace and Enter key events worked and the page saw `Enter`. |
| `Input.imeSetComposition` then `insertText` | Typed the composed character 你. |

Tabs and navigation: `Target.getTargets` lists pages with title and URL (filter to type `page`; a fresh
Chromium profile also reported a built-in extension background page). `Target.createTarget`, `closeTarget` and
`activateTarget` work. `Page.getNavigationHistory` plus `navigateToHistoryEntry` went back, and `Page.reload`
worked. `navigator.webdriver` was `true` in the page, so sites that refuse automated browsers may refuse the
page or a sign-in; that is a real limit for OAuth flows and is not worked around by default.

## Chrome host cost and startup

Same process tree of 11 processes, animated page unless stated:

| State | CPU, share of one core | Memory (PSS) |
| --- | --- | --- |
| Idle static page | 0 percent | 164 MB |
| Screencast of an idle page | 0 percent | 167 MB |
| Animated page, no screencast | 13 percent | 176 MB |
| Screencast at 60 fps | 41 percent | 185 MB |
| Screencast at about 20 fps, 309 by 686, q40 | 26 percent | 193 MB |

Cold start of a fresh profile to a usable debug endpoint: 130 to 136 ms. A browser per session is cheap enough
to start on demand and stop when the session ends.

### Chromium viewer hide and resume CPU

On 2026-12-03, the real viewer and debug relay were run on the Linux host above with Chromium
157.0.8103.79 and a 412 × 915 phone viewport. The loopback page changed a colored region every 120 ms;
the viewer acknowledged decoded frames without a shaped link. The initial run used automatic quality;
subsequent runs confirmed the viewer displayed High before sampling.
`LAZYSH_MEASURE_BROWSER_CPU=1 LAZYSH_TEST_CHROME=/usr/bin/chromium bunx playwright test
e2e/host-browser-viewer.spec.ts --project=phone -g 'measures host CPU' --workers=1` runs the opt-in
measurement from `apps/client` after building `lazysh-agent` at the repository’s `target/debug/lazysh-agent`. The host was shared; sampled
one-minute load averages were 1.95–6.69 on 24 logical CPUs.

The test samples user and system CPU from `/proc` for the **owned relay and its descendants together**,
matching PID and process start time at 250 ms intervals. Active and resumed windows last 3 seconds. After
hiding, it records four consecutive 0.5-second windows and another 2-second window, and checks that no
further frames arrive in the latter window. Percentages are shares of one core:

| Run | Active | First four hidden half-seconds | Later hidden | Resumed |
| --- | ---: | --- | ---: | ---: |
| Initial | 7% | 2% averaged over two seconds | 1% | 6% |
| 1 | 7% | 2%, 0%, 4%, 0% | 2% | 5% |
| 2 | 7% | 0%, 0%, 4%, 4% | 1% | 8% |
| 3 | 8% | 4%, 0%, 2%, 2% | 1% | 6% |
| 4 | 6% | 2%, 0%, 0%, 6% | 2% | 5% |
| 5 | 5% | 2%, 2%, 0%, 2% | 1% | 5% |
| 6 | 6% | 0%, 2%, 4%, 0% | 2% | 5% |

A busier canvas requesting animation frames and drawing 400 random colored rectangles per frame can be measured by setting
`LAZYSH_MEASURE_BROWSER_CPU=busy`. It uses the viewer's 50 Mbit/s, 10 ms userspace shaper and confirms High
both before and after the active sample. Three runs on the same host yielded:

| Run | Active | First four hidden half-seconds | Later hidden | Resumed |
| --- | ---: | --- | ---: | ---: |
| 1 | 46% | 11%, 9%, 13%, 9% | 9% | 45% |
| 2 | 53% | 9%, 8%, 11%, 11% | 10% | 45% |
| 3 | 47% | 11%, 13%, 9%, 9% | 10% | 43% |
| 4 | 49% | 13%, 11%, 9%, 13% | 10% | 46% |

A separate control (`LAZYSH_MEASURE_BROWSER_CPU=baseline`, same command and page) started an owned
Chromium with a disposable profile and no screencast, set a 412 × 915 viewport and sampled its process tree
for 3 seconds after a 1-second warmup. Four runs measured **40%, 41%, 41% and 40%** of one core. Unlike the
relay run, this control uses a loopback DevTools port and a Playwright connection, keeps an extra blank tab,
and excludes relay CPU. It is a useful comparison, not an isolated measurement of the cause of the lower
paused values. The capture stops sending frames, but the measurement does not establish zero browser CPU: the
page keeps running while hidden.

**Idle** is defined here as at most half of the same run's active CPU, or 10% of one core when that is higher.
The measurement test asserts that the mean of the two half-second windows between 1 and 2 seconds after the
pause, and the following 2-second window, are idle by that definition. On the same host and page, a busy-page
run gave active 50%, hidden 21%, 16%, 13%, 13% and later 14% (limit 25%); a light-page run gave active 7%,
hidden 0%, 4%, 0%, 2% and later 1% (limit 10%). The test is still opt-in and Linux only.

The measured active High rung stayed below the one-core budget for these pages. Hidden samples were
idle by the definition above within two seconds of the pause; the test does not measure the exact transition time. `/proc`
uses 100 ticks per second here, so short windows are coarse; a child that starts and exits between snapshots
can be missed. These figures include relay overhead and do not measure a physical phone, a real network,
energy, another browser build, or other pages.

## Chrome security observations

| Property | Observed on Chromium 156 |
| --- | --- |
| Listening address | `--remote-debugging-port=0` bound `127.0.0.1` only, on a random port. The port and the browser path are written to `<profile>/DevToolsActivePort` and printed on stderr. |
| No socket at all | `--remote-debugging-pipe` opened no TCP listener on the browser process. The browser reads commands on file descriptor 3 and writes on 4, NUL-delimited. Round trip 0.1 ms, 59.5 fps screencast, 9.4 Mbit/s on the wire for the busy page. |
| Authentication | None. The browser id in the URL (`/devtools/browser/<uuid>`) is the only secret, and `GET /json/version` and `/json/list` on the same port return it, and every page's debug URL, to anyone who can connect. A wrong id was refused. |
| Host header | Anything that is not an IP address or `localhost` got HTTP 500 ("Host header is specified and is not an IP address or localhost"). This is the DNS-rebinding defense. Any IP literal, including `10.0.0.5`, was accepted. |
| WebSocket Origin | Any request with an `Origin` header was refused, including `http://127.0.0.1:<port>` and an unrelated site. Requests without an `Origin` were accepted. `--remote-allow-origins` is the opt-in allow list. |
| Creating targets over HTTP | `GET /json/new` was refused (405); it needs `PUT`. |
| Other local users | Loopback is reachable by every account on a shared host. On such a host the port needs no password to drive the browser. The pipe mode has no such exposure. |
| Default profile | On a stable Google Chrome 136 or newer, `--remote-debugging-port` and `--remote-debugging-pipe` are ignored for the default user data directory, so a custom `--user-data-dir` is required ([Chrome for Developers](https://developer.chrome.com/blog/remote-debugging-port)). The Chromium 156 build used here still honored the flag on a default directory; this was tried only under an empty fake `HOME`, never against a real profile. |

## Firefox streaming and input

Firefox 159 runs the BiDi server behind `--remote-debugging-port`. `firefox --headless --no-remote --profile
<dir> --remote-debugging-port 0 about:blank` printed `WebDriver BiDi listening on ws://127.0.0.1:<port>` and
reached that state in 411 to 412 ms. The Chrome protocol is no longer available in Firefox.

- **No push screencast.** `browsingContext.captureScreenshot` returns one base64 image per call. The BiDi
  specification lists `browsingContext.startScreencast`, and Firefox 159 accepted it, but the specification
  and the probe agree that it records a video file to a folder on the host and returns its path, with no frame
  events. The probe call wrote a WebM file into the user's Downloads folder, which was deleted. It must never be
  called by lazysh: it writes to disk and gives no frames.
- Sequential screenshots (request, wait, request) of the scroll page at JPEG 0.6: 99 per second on loopback and
  149 per second through SSH, 67.8 KB each, of which about 60 per second were different (the page changes 60
  times a second; the rest were repeats). Lower quality 0.3 gave 47.8 KB and PNG 107 KB. On the busy page, 17.1
  KB at 0.6 and 12.8 KB at 0.3.
- Through the simulated links, sequential screenshots are limited to one per round trip:

| Link | Sequential fps, JPEG 0.4, scroll page | Pipelined 3 deep | Pipelined 6 deep |
| --- | --- | --- | --- |
| Wi-Fi-like | 32.9 (14.8 Mbit/s) | not measured | not measured |
| LTE-like | 12.4 (5.6 Mbit/s) | 57 (3.8 Mbit/s) | 115 (7.6 Mbit/s) |
| Poor | 1.8 (0.8 Mbit/s) | not measured | not measured |

  The pipelined figures were taken on a static page, so almost every shot was a repeat and they show only that
  pipelining hides the round trip (one request in flight gave 19 per second there). A relay must pipeline
  requests, compare frames, skip repeats and pace itself to the link.
- Tap to visible change by polling (touch pointer): 9 ms on loopback, 33 ms Wi-Fi-like, 97 ms LTE-like, 389 ms
  poor. Each of the 14 taps per run reached the page exactly once.
- Input through `input.performActions`: touch and mouse pointers, a wheel action and key actions all worked. A
  15-character string went in one call in 12 ms. `hé 世界 😀` was typed key by key, with Backspace as the key
  value U+E003. There is no `insertText` and no composition. A wheel delta of 600 moved the page 444 to 606 px
  depending on smooth scrolling. A mouse right click produced a context menu; a held touch did not. Two touch
  pointers spreading did not change the page scale in the headless probe, so page pinch is not available. A
  headed run was not tried.
- Tabs: `browsingContext.getTree` returns contexts with their URL and no title, so a title takes one
  `script.evaluate` of `document.title` per tab. `create`, `close`, `activate`, `navigate`, `reload` and
  `traverseHistory` worked. A screenshot of a non-active tab succeeded in headless mode.

## Firefox host cost

Same 11-process tree, animated page unless stated:

| State | CPU, share of one core | Memory (PSS) |
| --- | --- | --- |
| Idle static page | 0 percent | 468 MB |
| Static page, screenshots polled at 20 per second | 13 percent | 468 MB |
| Animated page, no capture | 14 percent | 476 MB |
| Animated page, polled at 20 per second | 32 percent | 521 MB |
| Animated page, polled at 60 per second | 73 percent | 522 MB |

### Firefox host cost per rung

The relay's quality ladder drives the polling ([#1717](https://github.com/mihazs/lazysh/issues/1717)). Method:
`cargo test -p lazysh-agent --test host_browser_relay -- --ignored --nocapture cpu_by_rung` starts a real Firefox
160.0.1 headless for each rung, on a loopback page of 20 blocks that move and rotate with a CSS animation, pins the
rung, lets the stream run 4 seconds, then sums the user and system CPU time of the relay and every process under
it from `/proc` over the next 5 seconds, over an acknowledging link of 50 Mbit/s and 10 ms (a device that keeps
up). The rungs poll every 50 ms (High, Balanced, Low) and every 100 ms (Minimal).

| Rung | Share of one core, three runs |
| --- | --- |
| High (q60, full size) | 82, 83, 89 percent |
| Balanced (q50) | 59, 72, 78 percent |
| Low (q40) | 56, 68, 79 percent |
| Minimal (q35, 75 percent size, every 100 ms) | 49, 71, 72 percent |

Machine: AMD Ryzen 9 5900X (12 cores, 24 threads), Linux, **with a load average of 56 to 99 from other jobs**, so
every figure is inflated by contention and the spread between runs is as large as the difference between rungs.
What the runs support: the highest rung stays under one core, and the lower rungs cost the same or less. They do
not support a ranking of Balanced, Low and Minimal, and they are higher than the 32 percent the quiet-host probe
above measured for 20 requests a second on an animated page. A Firefox that had already served other rungs cost
more than a fresh one in the same run (measured), which is why each rung has a Firefox of its own. The
`a_real_firefox_stays_under_one_core_at_the_highest_rung` test asserts only the 100 percent bound.

On 2026-12-03, the same `cpu_by_rung` test was repeated three times at commit `cf4ea150` on the same Ryzen 9
5900X (24 threads), Linux 7.3.4-1-cachyos, Firefox 160.0.1, and rustc 1.99.0 with Cargo's debug test profile.
The one-minute load averages sampled before and between runs and after the last run were 2.63, 1.27, 1.05 and
1.05; other processes were still running. `LAZYSH_REQUIRE_FIREFOX=1 cargo test --locked -p lazysh-agent --test
host_browser_relay cpu_by_rung -- --ignored --nocapture` completed all three runs:

| Rung | Share of one core, three runs |
| --- | --- |
| High | 22, 21, 22 percent |
| Balanced | 22, 21, 21 percent |
| Low | 21, 21, 21 percent |
| Minimal | 15, 14, 14 percent |

Each rung used a fresh headless browser, four seconds of warm-up and five seconds of sampling as above. The
highest rung was below one core in these samples; Minimal cost less on this synthetic page. These are local
loopback measurements, not phone, real-network or energy results. The `/proc` process-tree snapshots can omit
CPU from a child that exits between samples, and the shared host was not isolated.

## Firefox security observations

| Property | Observed on Firefox 159 |
| --- | --- |
| Listening address | `127.0.0.1` only, random port with port 0. Mozilla's documentation says the server accepts only loopback hosts ([Remote Agent security](https://firefox-source-docs.mozilla.org/remote/Security.html)). |
| Authentication and encryption | None, as documented. |
| Host header | Must be an IP address or loopback name **and carry the real port**. `Host: 127.0.0.1` without a port, with another port, a non-loopback IP and an unrelated name were refused (HTTP 400). Through an SSH forward on a different local port, the client has to send the remote port in `Host` itself. A web view cannot set that header. |
| Origin | Any request with an `Origin` header was refused, including the server's own origin. `--remote-allow-origins` and `--remote-allow-hosts` add exceptions. |
| One session | `session.new` failed with "Maximum number of active sessions" while another session existed. A client that closed its WebSocket without sending `session.end` left the session in place; a second client still failed 1, 5 and 15 seconds later. `session.end` freed it. |
| Reach | A connected client can read every secret the browser holds, including cookies, which Mozilla states plainly. By default commands reach web content only; `MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1` removes that limit and must never be set. |
| No socket-free mode | There is none. |

## Attaching to a running Chrome (approval mode)

What is known without a browser: a debug flag is only read at startup, so attaching to a running Chrome or
Firefox by the flag means closing it and starting it again, and all its windows go away. Turning the port on gives
its holder the profile: cookies, signed-in sessions, saved sites, history, every tab. Chrome 136 changed the
default profile to ignore the flag precisely because attackers used the port to steal cookies. Firefox has no
equivalent of the approval mode below. The rest of this section was measured.

### Machine and method

- Chromium 157.0.8103.38 (Arch Linux build) on the same Linux x86_64 host, **headed**, on `--ozone-platform=x11`
  with `--disable-gpu` (software rendering) against a rootful Xwayland inside a virtual KWin 6.8.2 session
  (`kwin_wayland --virtual`), because the host's shell has no display. xdotool clicked and typed on that display
  and ImageMagick `import -window root` took the screenshots quoted below. Client scripts ran in Bun 1.3.14 using
  its built-in WebSocket; one probe used `curl` with the upgrade headers.
- This is the open-source Chromium build, **not Google Chrome stable**, and version 157, not 144. It has the same
  page (`chrome://inspect/#remote-debugging`) and the same dialog, but nothing here shows that Google Chrome 144
  behaves identically.
- Every browser started with an empty `HOME` under `/tmp`, so its "default profile" directory was a throwaway
  one and `Local State`, cookies and tabs were its own. No real browser profile, running browser, cookie store or
  history was touched or read. The cookies that one probe read were the ones a fresh Chromium profile seeds for
  itself; none are quoted here. Every browser and the display were started and stopped by the script.
- The setup, to repeat it (the dialog needs a person or a display automation to click it):

```sh
P=$(mktemp -d /tmp/probe.XXXX); mkdir -p $P/rt $P/home/.config; chmod 700 $P/rt
XDG_RUNTIME_DIR=$P/rt kwin_wayland --virtual --no-lockscreen --no-global-shortcuts --socket probe-wl &
XDG_RUNTIME_DIR=$P/rt WAYLAND_DISPLAY=probe-wl Xwayland :77 -geometry 1280x900 -noreset &
env -u DBUS_SESSION_BUS_ADDRESS -u WAYLAND_DISPLAY -u XDG_CONFIG_HOME -u XDG_RUNTIME_DIR HOME=$P/home DISPLAY=:77 \
  chromium --ozone-platform=x11 --password-store=basic --no-first-run --no-default-browser-check --disable-gpu about:blank &
# On DISPLAY=:77: type chrome://inspect/#remote-debugging in the address bar and tick the box.
# Client: new WebSocket("ws://127.0.0.1:9222/devtools/browser/<second line of $P/home/.config/chromium/DevToolsActivePort>")
```

### What Chromium 157 did

| Question | Observed |
| --- | --- |
| Where the switch is | `chrome://inspect/#remote-debugging`, a checkbox "Allow remote debugging for this browser instance". The page says external apps can request full control, "read access to your saved data, cookies and site data, and the ability to navigate to any URL". |
| What ticking does | A listener on `127.0.0.1:9222` opened at once and the page showed "Server running at: 127.0.0.1:9222". `<user data dir>/DevToolsActivePort` was written (the port, then `/devtools/browser/<uuid>`, mode 0644). Port 9222 was used when it was free; a second browser started while 9222 was taken got a random port (34869) instead, so a client must read the file rather than assume 9222. The state is stored as `devtools.remote_debugging.user-enabled` in `Local State`. |
| Whether it lasts | It survives a restart: the same profile started again opened the listener by itself, with a new browser id and no click. A `Local State` written before the first start with that key set made a brand new profile do the same. Unticking closed the listener within seconds but left `DevToolsActivePort` on disk with the dead port and id, and the file also stays after the browser exits, so the file alone does not say a browser is listening. |
| HTTP discovery | `GET /json/version`, `/json/list`, `/json` and `/json/protocol` and `PUT /json/new` all answered 404. Only a WebSocket upgrade on `/devtools/browser/<id>` is served. |
| Before the dialog | A `Host` that is not an IP address or `localhost` got 500 and an `Origin` header got 403 at once, the same rules as the flag mode. A **wrong browser id did not**: the upgrade to `/devtools/browser/00000000-0000-0000-0000-000000000000` raised the same dialog and stayed pending. Any local process that can reach the port can raise the dialog; the id protects nothing. |
| The dialog | Modal, drawn inside the browser window: "Allow remote debugging? An external app wants full control over this Chrome session to debug it. This includes access to your saved data, cookies and site data, and the ability to navigate to any URL. Only web developers should turn on this feature, and only use it with trusted apps." Buttons **Turn off in settings**, **Cancel** (focused) and **Allow**. It names no app and no client. |
| While it is open | The WebSocket upgrade gets no answer. A client waited 95 seconds with the connection established and nothing returned, and the dialog was still there: no timeout showed in that time. A dialog raised by a client that had already disconnected stayed on screen until someone answered it. |
| Allow | The upgrade completed as soon as the dialog was answered. A bar "Chrome is being controlled by automated test software" with **Turn off in settings** appeared in the window. |
| Cancel | `curl` got `403 Forbidden`, body "Connection rejected"; the Bun WebSocket client failed with close code 1002, "Expected 101 status code". |
| Every connection | A second connection opened while the first was approved and in use raised a new dialog and stayed pending for the 24 seconds watched; the first kept working. Another connection after the first closed raised another. The approval belongs to one connection, not to the client or the session. |
| What an approved connection reaches | The whole browser protocol, not one tab: `Browser.getVersion`; `Target.getTargets` listing every tab with its title and URL (plus a `browser_ui` target for the omnibox popup); `Storage.getCookies` returned cookies with their values; `Page.navigate`; `Target.attachToTarget` with `Page.startScreencast`, which delivered 239 frames in 4 seconds (about 60 per second) of an animating page in the headed window. A viewer on this endpoint would work, and the only thing between the phone and the cookies is the relay's closed list. |

### Whether the phone can approve

No, on this build. The dialog is browser UI, not a page, and the protocol cannot reach it:

- While a dialog was pending, `Target.getTargets` listed only the omnibox popup and the page, never the dialog.
- `Page.captureScreenshot` on the approved connection returned the page content only; the dialog, drawn in the
  window, was in the screenshot taken on the host and not in the one taken through the protocol. A screencast has
  the same property.
- On the approved connection, 72 left clicks on a 9 by 8 grid of the viewport and the keys Enter, Tab and Escape
  sent through `Input.dispatchMouseEvent` and `Input.dispatchKeyEvent` left the second connection pending.
- Before approval there is no protocol session to send anything on, and HTTP discovery answers 404.

Someone has to click **Allow** at the host's display: a person at the machine, or a remote desktop. A host with no
display, such as a server reached over SSH, cannot show the dialog at all.
The first approval does not carry over to a reconnect: a client that loses its connection needs a new click.

### The debug flag on a default profile directory

Chromium 157 honored `--remote-debugging-port=0` with `--headless=new` on its default user data directory under an
empty `HOME`: it printed `DevTools listening on ws://127.0.0.1:<port>/devtools/browser/<id>` and `GET /json/version`
answered 200. Unlike a custom `--user-data-dir`, the default directory got no `DevToolsActivePort` file. This build
is not subject to Chrome 136's refusal, which the Chrome team documents for Google Chrome; whether Google Chrome 136
or newer refuses the same call was **not** tried, because no Chrome-branded build was available.

### Tabs, dialogs, downloads and permissions (Chromium 157, headless, measured 2026-11-14)

- A link with `target="_blank"` produced a `Target.targetCreated` for a page whose `openerId` is the opener and whose
  title and URL are empty at first, then a `targetInfoChanged` with both.
- After a navigation made with `Page.navigate`, `Target.targetInfoChanged` carried the new URL and a title made of
  the URL (`127.0.0.1:port/b`) and no later event carried the real `<title>`; `Target.getTargets` had it. The first
  page of a browser did get a later event. The prototype reads `Target.getTargets` again when a page settles.
- The main frame of a page has the id of its target, so `Page.frameStartedLoading` and `frameStoppedLoading` for that
  id are the page's loading state.
- With `Browser.setDownloadBehavior` `deny` and `eventsEnabled`, a download link produced `Browser.downloadWillBegin`
  (and a `Page.downloadWillBegin`), a progress event, and a `canceled` event; the server saw the request, and no file
  appeared under a private `HOME` or the profile. With `allow` and a download path the file appeared there, so the
  check can fail. `Page.setInterceptFileChooserDialog` produced `Page.fileChooserOpened` on a click.
- Headless Chromium answered `Notification.requestPermission()` with `denied` without a prompt. The protocol has
  `Browser.setPermission`, `grantPermissions` and `resetPermissions` but no event for a permission request, so a
  denied prompt cannot be reported from the protocol.

### Google Chrome stable 159

Measured on 2026-12-23 with Google Chrome 159.0.8154.112, the branded stable build, unpacked into a temporary
directory from `https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb` and not installed. It
ran **headed** (`--ozone-platform=x11`) on an Xvfb 26.1.0 display, so with a display but no window manager and no
person: xdotool typed and clicked, ImageMagick took screenshots. The same throwaway-`HOME` rules as above applied.
The client of the approval probes was the companion itself (`lazysh-agent host-browser discover` and
`host-browser serve`, built from `main` at `e23797840`), driven over its own wire format.

```sh
Xvfb :77 -screen 0 1280x900x24 -noreset &
env -i PATH=/usr/bin:/bin HOME=$P/home DISPLAY=:77 ./opt/google/chrome/chrome --ozone-platform=x11 \
  --password-store=basic --no-first-run --no-default-browser-check [--remote-debugging-port=0] about:blank &
# Approval mode: type chrome://inspect/#remote-debugging in the address bar and tick the box.
env -i PATH=/usr/bin:/bin HOME=$P/home lazysh-agent settings host-browser update --expected-revision 0 --host-browser-enabled true
env -i PATH=/usr/bin:/bin HOME=$P/home lazysh-agent host-browser discover
env -i PATH=/usr/bin:/bin HOME=$P/home lazysh-agent host-browser serve
# stdin: {"type":"open","browser":"chrome","viewport":{"width":400,"height":800},"attach":{"id":"chrome-9222","acknowledged":true}}
```

**The debug flag on the default profile is refused.** Headed, with no `--user-data-dir`, and also with
`--user-data-dir` naming the default directory, `--remote-debugging-port=0` printed `DevTools remote debugging
requires a non-default data directory. Specify this using --user-data-dir.`, opened no listener and wrote no
`DevToolsActivePort`. With another `--user-data-dir` it listened on loopback and wrote the file. `--headless=new`
with no `--user-data-dir` listened too: headless used a directory of its own
(`~/.config/google-chrome-headless/`), not the default profile.

**Approval mode behaves like the Chromium 157 above**, with these observations:

| Question | Observed on Google Chrome 159 |
| --- | --- |
| The box and listener | Same page and text. Ticking opened `127.0.0.1:9222` and wrote `DevToolsActivePort` (mode 0600 here). `/json/version`, `/json/list`, `/json`, `/json/protocol` and `PUT /json/new` answered 404. A foreign `Host` got 500 and an `Origin` got 403. A wrong browser id raised the same dialog. |
| Discovery | The companion listed `{"id":"chrome-9222","browser":"chrome","name":"Google Chrome"}`, still listed it after a restart, and listed nothing once the box was unticked (the port file stayed). |
| The dialog | Same title, text and three buttons, **Cancel** focused. The relay reported `awaitingApproval` after 0.77 s. |
| Cancel | The relay ended with `AttachRefused`. |
| Allow | Clicked 20 s later: the relay went to `running` as `Chrome/159.0.8154.112` with `attached`, listed the tabs and streamed frames. The "being controlled by automated test software" bar appeared. |
| A second connection | Raised a new dialog while the first was in use. |
| Answering it from the phone | On the approved relay, with Control on, 72 taps on a grid over its 400 by 800 page viewport and Enter, Tab and Escape left the second dialog pending. |
| Nobody answers | The relay ended with `AttachApprovalTimeout` at 120 s; the dialog stayed on screen. |
| Detach | The browser, its tab and the ticked box stayed; the bar went away and the page had its full width again. |
| Reach of an approved connection | A direct client listed every page and the omnibox popups, and `Storage.getCookies` returned the throwaway profile's cookies with their values. |
| Restart | The listener came back with no click, with a new browser id. |
| Policy `RemoteDebuggingAllowed: false` | The box was greyed out and no listener opened, although `Local State` had it ticked. Set as a managed policy in a private mount namespace (`bwrap`). |

## Prototype measurements

The prototype in the repository (`lazysh-agent host-browser` and the Vite-only viewer, see the
[design](../host-browser.md#prototype)) was run by hand against the same machine, with a real `ssh -L` to a
throwaway `sshd` and the same user-space link shaper. The page is the static fixture: a tap turns the whole page
from red to blue. The time runs from the viewer's pointer-down to the moment the first decoded frame on the canvas
differs (so it includes the screencast encode, the transfer, the JPEG decode and the canvas draw). Press and
release are sent together. Twelve taps per link, single run.

| Link | Median | 95th percentile |
| --- | --- | --- |
| Loopback through SSH, no shaper | 16 ms | 17 ms |
| Wi-Fi-like, 10 ms round trip, 50 Mbit/s | 17 ms | 19 ms |
| LTE-like, 40 ms, 20 Mbit/s | 47 ms | 48 ms |
| Poor, 150 ms, 1.5 Mbit/s | 158 ms | 158 ms |

These are lower than the 50, 95 and 319 ms of the screencast tests above for the same links because the earlier
script awaited the press before sending the release, which costs a second round trip. Sent together, a tap costs
about one display refresh plus one round trip, which is what the design assumes (the derived saving noted above
is confirmed). The
same fixture test runs in CI and prints its loopback figure (16 to 17 ms on this machine) without asserting on
it, because a hosted runner's speed is not a requirement.

## Not verified

- A real phone. Rendering, decode speed, battery and the on-screen keyboard behavior in the app's web view were
  not measured. All client numbers come from a desktop Bun process.
- A real mobile network. The three links are simulated.
- Headed browsers, apart from the approval-mode probe. The host's shell had no display server, so the Chrome and
  Firefox measurements above were taken with `--headless=new` and `--headless`. The approval-mode probe used a
  headed Chromium on a virtual display with software rendering: it streamed about 60 frames per second, which
  says nothing about a real GPU, a real compositor or a minimized or covered window (untested).
  `--ozone-platform=headless` gave the same 60 fps and is not a headed run.
- macOS and Windows hosts, and other Chromium builds (Edge, Brave; Google Chrome stable only as
  [measured above](#google-chrome-stable-159)).
- Pinch in headed Firefox, and Firefox on Android.
- The Firefox relay ([#1257](https://github.com/mihazs/lazysh/issues/1257), slice 1) was exercised on Firefox 160
  on Linux, headless, against a loopback fixture. Not tried: Firefox older than 159 (the relay refuses it),
  Firefox from a snap or a Flatpak, headed Firefox, macOS and Windows hosts, a real phone and a real network. The
  ladder's pacing (20 screenshot requests a second at most, 10 at the lowest rung, one every 250 ms for a page
  that stopped changing) was measured for host cost on both loaded and lightly loaded shared hosts (see above),
  and not for latency with the relay. Whether Firefox renders a page identically at a device pixel ratio
  below 1 (media queries and `resize` events fire when the rung changes the ratio) and what the lower pixel ratio
  costs on a real page were not examined. The shaped link is the userspace one of the Chrome ladder tests, which
  models goodput and round trip but not radio behaviour. Permission, telemetry and update preferences are set in the profile; their effect was not observed.
- The user's normal profile, in either browser. The approval-mode probe used throwaway profiles by design.
- Chrome 144 itself, and any Chrome between 144 and 158: Google Chrome stable was tried at 159 only. Edge, Brave
  and other builds, and Chrome on macOS and Windows, are untested.
- A real person's approval flow: a real display, a real window manager, and what the dialog does when the browser
  window is minimized, on another workspace or when a screen is locked.
- Whether a sign-in flow that rejects automated browsers can be completed.
- A statistical confidence interval for any figure. They are single short runs.

The scripts that produced the figures above were kept outside the repository. The repeatable part is the
prototype's CI test described in the [design](../host-browser.md#prototype).
