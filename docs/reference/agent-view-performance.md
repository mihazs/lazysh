# Agent view load performance

Status: **the budgets are met on the recorded fixture in desktop Chromium; nothing is measured on a phone yet.** Tracked by
[#1459](https://github.com/mihazs/lazysh/issues/1459). This page records the method, the fixture, the baseline and, after each
fix, the new numbers. It never states a number that was not measured: a missing measurement says so.

The question it answers: how long from tapping the Agent view to the latest messages on screen, and what costs that time.

## Budgets

| Budget | Where it is measured | Status |
| --- | --- | --- |
| First meaningful content (the latest messages) under 1 s on a LAN link after tapping the Agent view | Modelled SSH link, production bundle (below) | met: about 0.5 s, also with a 61 MB session |
| Last-known content shown instantly (under 100 ms) while the refresh runs | Production bundle | met: 43-74 ms, also with a 4x CPU throttle |
| No main-thread task above 50 ms during load | Chromium long tasks; 4x CPU throttle as a phone proxy (under 200 ms) | met at desktop speed (none); at 4x CPU the proxy is met, tasks of 56-182 ms remain |
| 60 fps scrolling | Chromium frame intervals | met: p95 16.7 ms |
| A streaming update costs O(changed rows) | React render counts | met: see [Client](#client) |
| Host read of a long session is O(window), not O(file) | Companion timings on the fixtures | met: 61 MB read in 102 ms with 50 MiB of memory |

See [Budgets on the recorded fixture](#budgets-on-the-recorded-fixture) for the runs.

A real phone number is **still needed**: the WebView, the radio and the CPU of the device are not represented by a desktop Chromium
with a CPU throttle.

## Method

Every stage is timed separately so a regression can be attributed.

| # | Stage | How it is measured | Where it is recorded |
| --- | --- | --- | --- |
| 1 | Host read and projection (`transcript --view conversation`, `herdr-conversation`, `transcript-watch`) | Release `lazysh-agent` on the fixture files: wall, user and system CPU, peak RSS, median of 5 runs. Phase timings come from temporary instrumentation of `project_claude_bounded` (not committed). | [Host](#host-companion) |
| 2 | SSH exec cost and count | Real OpenSSH `sshd` on a private port with throwaway keys, one multiplexed connection, behind a delay proxy (0, 15 and 40 ms one way). The commands are the exact `sh -c` wrappers the client sends (`companion/resolve.rs`). The number of execs per native command is counted from the Rust command paths and, from the transport slice on, asserted by an owned-sshd test. | [SSH](#ssh-exec) |
| 3 | Payload | Bytes on stdout of the page and of the first watch frames. | [Host](#host-companion) |
| 4 | Client parse, normalise, render, markdown | The real `AgentView` in a production bundle (`bench/agent-view-bench.html`), CPU profile (CDP `Profiler`) of an unminified build, React `Profiler` commit counts from React's profiling build. | [Client](#client) |
| 5 | Layout, paint, scroll | Chromium frame intervals over a scripted scroll; long tasks. | [Client](#client) |
| 6 | Tap to first content | Mount of the view to the frame that paints the first message bubble, with a modelled host: every native command answers after the delay its SSH cost implies. | [Results](#results) |
| 7 | Real WebView | Not measured. Needs a phone or the Waydroid procedure. | n/a |

The modelled host answers with the page the **real companion** produced for the fixture, so the shape and the size of the page are
the companion's own. Only the time of a native command is modelled: `execs x execMs` plus the host projection time for the
commands that read the transcript. `execMs` comes from stage 2 (8 ms locally, 70 ms for a 30 ms round trip, 172 ms for an 80 ms
round trip: an exec costs a little more than two round trips because the channel open, the command and the close each wait).

### Fixture

`apps/client/bench/agentFixture.ts` generates a seeded Claude Code JSONL transcript. Only the record types, key sets and size
distributions of real sessions are copied (user and assistant turns, `tool_use`/`tool_result` with Bash, Read, Edit with a
structured patch, Write, Grep, Agent and TodoWrite, thinking, base64 images, attachments, system, queue-operation,
file-history-snapshot, last-prompt, permission-mode records). Every word comes from a PRNG, so the fixture holds no private content
and is byte-identical for a seed. Long markdown (headings, lists, tables, fenced code in several languages) and heavy tool output
(1.5-2.6k line dumps) are part of the mix.

| Fixture | Command | Records | Conversation records | Size |
| --- | --- | ---: | ---: | ---: |
| small | `bun bench/agentFixture.ts small.jsonl 120 1 0.02` | 1,794 | 1,411 | 3.4 MB |
| medium | `... medium.jsonl 400 1 0.03` | 5,834 | 4,626 | 11.3 MB |
| large | `... large.jsonl 700 1 0.03` | 10,610 | 8,367 | 21.1 MB |
| huge | `... huge.jsonl 1900 2 0.04` | 28,712 | 22,612 | 61.1 MB |

`bench/recordAgentPages.ts` runs the companion on two seeded transcripts and stores the pages it returns
(`bench/fixtures/agent-page-*.json`): `typical` is the newest 100 messages of an ordinary session (255 KB), `heavy` is the
companion's page cap of tool output, diffs and long markdown (522 KB, 43 messages).

### Procedure

```sh
# Host (needs a release lazysh-agent: cargo build --release -p lazysh-agent)
bun bench/agentFixture.ts /tmp/medium.jsonl 400 1 0.03
lazysh-agent transcript --agent claude --path /tmp/medium.jsonl --view conversation --limit 100 > /tmp/page.json

# Client: production bundle, modelled SSH host, 5 runs per scenario
cd apps/client
LAZYSH_BENCH_RUNS=5 LAZYSH_BENCH_OUT=/tmp/agent-view.json bun run bench:agent-view
# Render counts need React's profiling build (it adds overhead of its own, so timings come from the plain build):
LAZYSH_BENCH_PROFILING=1 LAZYSH_BENCH_RUNS=1 bun run bench:agent-view
# CPU profile of one scenario (unminified so frames have names): .cpuprofile files open in Chromium DevTools
LAZYSH_BENCH_UNMINIFIED=1 LAZYSH_BENCH_PROFILE=/tmp/profiles bun run bench:agent-view -g "4x CPU"
```

Run the heavy commands through the machine's heavy-job wrapper, one at a time. Without `LAZYSH_BENCH=agent-view` (the default e2e
run) the spec is a smoke test: one scenario, one run, no timing threshold.

## Baseline

Hardware: AMD Ryzen 9 5900X (12 cores, 24 threads), 31 GiB RAM, Linux 7.3.3 (CachyOS), Chromium from Playwright 1.64.1, Bun 1.3.14,
Rust 1.99 release build of `lazysh-agent` 1.52.0, commit `9d0da93e` plus the benchmark files. A desktop part is roughly three to
five times faster than a mid-range phone core, so desktop numbers are a lower bound.

### Host (companion)

`lazysh-agent transcript --agent claude --view conversation --limit 100` (newest 100 messages), median of 5 runs:

| Fixture | Wall | User | Sys | Peak RSS | Page bytes | Outcome |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| small (3.4 MB, 1.4k records) | 27 ms | 18 ms | 8 ms | 22 MiB | 139 KB | ok |
| medium (11.3 MB, 4.6k records) | 88 ms | 64 ms | 22 ms | 57 MiB | 185 KB | ok |
| large (21.1 MB) | 1 ms | n/a | n/a | 13 MiB | 0 | **fails: `InvalidArgument`** |
| huge (61.1 MB) | 1 ms | n/a | n/a | 13 MiB | 0 | **fails: `InvalidArgument`** |

Phases for medium (ms): capture 6, JSON parse of every line 35, uuid de-duplication 4, active chain 10, activity, tasks and session 5,
normalise **every** chain record 22, select the newest 100 and serialise 4. The projection reads and normalises the whole file to
return 100 messages: cost is O(file).

Findings:

1. **A transcript over 16 MiB cannot be opened.** `MAX_SNAPSHOT` (16 MiB) rejects the file, and the client shows a generic failure.
   Of five real local Claude Code sessions between 9 and 36 MB, two exceed 16 MiB, two more hold lines over 256 KiB, and one opens.
2. **A single record line over 256 KiB cannot be opened.** `MAX_LINE` (256 KiB) rejects the whole session with `InvalidEvent`; a
   base64 image or one large tool result is enough.
3. **The live stream re-projects the whole file on every change.** `transcript-watch` on the medium fixture with one record
   appended every 100 ms used 1.48 s CPU in 9.6 s: **18 % of a core** on the host, in competition with the agent it watches.

### SSH exec

Private `sshd` (OpenSSH), one multiplexed connection, median of 7:

| One-way delay | Bare exec | Positive-Unix probe | `snapshot` (wrapped) | `transcript` of medium (wrapped, 185 KB) |
| --- | ---: | ---: | ---: | ---: |
| 0 ms | 5 ms | 8 ms | 12 ms | 109 ms |
| 15 ms (30 ms RTT) | 67 ms | 70 ms | 75 ms | 175 ms |
| 40 ms (80 ms RTT) | 168 ms | 172 ms | 175 ms | 275 ms |

Every companion command runs **two** execs: `companion::command` first runs the positive-Unix probe (`uname`, `id`, `pwd`),
uncached, then the command itself. Execs per native command, counted from the code:

| Native command | Execs (sequential) |
| --- | ---: |
| `agent_snapshot`, `agent_reported_history`, `agent_transcript` | 2 each (probe + command) |
| `multiplexer_sessions` (Herdr), `herdr_tree` | 1 each (the Herdr navigation read runs them one after the other, every 3 s) |
| `agent_herdr_conversation` | 4 (Herdr tree, probe, conversation, Herdr tree again) |
| `agent_watch_start` | 2 (probe, then the long-lived `transcript-watch`; Herdr adds a tree read) |
| `tmux_chat` snapshot | a tmux control round trip, no exec |

Opening a conversation bound by hook reports (tmux, Zellij) therefore runs, one after another: the bind (`agent_snapshot`,
`tmux_chat`, `agent_reported_history`), the pre-read validation (the same three), `agent_transcript`, and the post-read validation
(the same three again): **11 native calls and 14 execs one after another (plus 3 tmux control round trips) before the first message is shown.** The stream starts only after that.

### Client

Production bundle of the real `AgentView`, newest 100 messages (`typical` page), desktop Chromium:

| Measure | 1x CPU | 4x CPU |
| --- | ---: | ---: |
| Main-thread script during load | 55 ms | 205 ms |
| Longest task during load | 0-70 ms | 171-184 ms (340 ms with the `heavy` page) |
| React commits during load | 9-10 (one mount) | 9 |
| Longest commit | 49 ms | 168 ms |
| DOM nodes after load | 1,489 (68 bubbles) | same |
| Scroll frame p95 over the loaded window | 16.7 ms | 16.7 ms |
| Streaming: 40 deltas on the newest message, p95 delta to paint | 20 ms | 34 ms |

CPU profile of the 4x run (inclusive, unminified): React render 380 ms of 480 ms of script; **markdown parsing (react-markdown /
micromark) 112 ms (23 %)**; i18n `t()` 52 ms (11 %); `formatRelativeTime` 30 ms (6 %); `AgentToolCard` 26 ms. Finished turns fold their
tool activity into a closed `<details>`, but its rows are still rendered. Scrolling and streaming are not bottlenecks on this fixture.

## Results

Tap to first content, median of 5 runs (`bun run bench:agent-view`), desktop Chromium, modelled SSH link:

| Scenario | First content | Sequential native calls before it | Longest load task |
| --- | ---: | ---: | ---: |
| tmux, local link (exec 8 ms) | 273 ms | 11 | 0 ms |
| tmux, LAN (30 ms RTT, exec 70 ms) | **1,236 ms** | 11 | 0 ms |
| tmux, mobile (80 ms RTT, exec 172 ms) | **2,809 ms** | 11 | 0 ms |
| tmux, LAN, 4x CPU | 1,373 ms | 11 | 184 ms |
| tmux, mobile, 4x CPU | 2,970 ms | 11 | 171 ms |
| tmux, LAN, 4x CPU, heavy page | 1,360 ms | 11 | 340 ms |
| tmux, LAN, host without the stream (polling) | 1,391 ms | 11 | 196 ms |
| Herdr, local link | 192 ms | 3 | 0 ms |
| Herdr, LAN | 568 ms | 3 | 0 ms |
| Herdr, mobile | 1,190 ms | 3 | 56 ms |
| Herdr, mobile, 4x CPU | 1,349 ms | 3 | 179 ms |

### Where the time goes (ranked by measured impact)

1. **The sequential native calls (14 execs in a row for tmux, 6 for Herdr: server list, tree, then the 4 of the conversation read).** On LAN 1,236 ms of the 1,236 ms are waiting; the client's own
   work is 55 ms. A single repeated probe exec is 44 % of the tmux execs. This is the biggest cost and it grows with the link.
2. **Client main thread at phone speed.** 205 ms of script and a 184 ms task at 4x CPU, of which markdown parsing and rows folded
   inside closed `<details>` are the largest parts. It breaks the 50 ms task budget as soon as the CPU is slow.
3. **Host projection.** 88 ms for 11 MB, O(file), twice per open (page and stream snapshot), 18 % of a host core while streaming, and a
   hard failure above 16 MiB or with one line over 256 KiB.
4. Payload: 185-522 KB per page. Not a first-order cost on these links; it matters on a slow radio only.

Each fix lands as its own change; the section below is extended by the change that makes the new numbers.

## After each fix

Same bench, same hardware, 5 runs, medians. "Before" is the baseline above.

### Fewer SSH round trips

Changes: the host probe runs once per connection (it ran before every companion command), the host's reports and the tmux pane are read
together, the three reads that check a bound report run together and the first read of a conversation does not repeat the check the bind
made a moment earlier, and the Herdr pane check overlaps the conversation read. For a hook-bound tmux conversation the first message
needs **4 execs in a row (5 with the cold probe), was 14**; a Herdr conversation read needs 2 in a row, was 4. The unit tests count the
calls (`AgentView.test.tsx`, "round trips before the first message") and the owned-OpenSSH companion test asserts one exec for a later
companion command.

| Scenario | Before | After |
| --- | ---: | ---: |
| tmux, local link | 273 ms | 197 ms |
| tmux, LAN (30 ms RTT) | 1,236 ms | **503 ms** |
| tmux, mobile (80 ms RTT) | 2,809 ms | **1,009 ms** |
| tmux, LAN, 4x CPU | 1,373 ms | 772 ms (min 637) |
| tmux, mobile, 4x CPU | 2,970 ms | 1,165 ms |
| tmux, LAN, 4x CPU, heavy page | 1,360 ms | 634 ms |
| tmux, LAN, host without the stream (polling) | 1,391 ms | 493 ms |
| Herdr, local link | 192 ms | 180 ms |
| Herdr, LAN | 568 ms | 496 ms |
| Herdr, mobile | 1,190 ms | 1,009 ms |
| Herdr, mobile, 4x CPU | 1,349 ms | 1,194 ms |

Herdr gains least: its read still waits for the server list, then the tree, then the conversation and the tree again. Overlapping the
server list with the tree would save a step, but `useHerdrNavigation` never reads a tree for a server the list did not name, and its tests
pin that, so it was left alone. The benchmark model counts the cold probe for the first companion command of a connection and does not
count the probe the baseline Herdr navigation also made once (`herdr_path::admit`), so the Herdr "before" is slightly low.

### Folded tool activity drawn on open

A finished turn keeps its prompt, its folded summary row and its answer in the page; the tool cards and the intermediate text inside the
fold are drawn the first time it is opened (`AgentFold`). Guarded by `AgentView.test.tsx` ("draw cost of a long conversation"). Desktop
Chromium with a 4x CPU throttle, the `typical` 100-message page unless noted, medians of 5 runs, the first read of the conversation:

| Measure at 4x CPU | Before | After |
| --- | ---: | ---: |
| DOM nodes after load | 1,489 | **414** |
| Main-thread script during load (LAN) | 356 ms | 174 ms |
| Main-thread script during load (mobile link) | 224 ms | 163 ms |
| Longest task during load (LAN, median of runs) | 222 ms | 102 ms |
| `heavy` page: DOM nodes / script / longest task | 1,084 / 197 ms / 107 ms | 282 / 114 ms / 64 ms |
| Herdr, mobile link: script / longest task | 262 ms / 135 ms | 131 ms / 77 ms |

The longest task is still above 50 ms at a 4x throttle: one React commit of the message list. A time-sliced render of the newest turns
first would split it; not done. The Agent view's own search (`AgentSearch`) matches on the messages, and the folds that hold a match draw their rows (`reveal`), so it still finds and opens text inside a fold; the browser's find in page does not see text in a fold that was never opened.

### Budgets on the recorded fixture

The older turns of a staged open (and of a cached revisit) now mount in a React transition, so React yields between them instead of
holding the main thread for one commit. A host answer can commit ahead of that transition, so the view keeps its place until the older
turns are in (`ChatPanel.cache.test.tsx`, "stays at the latest message when the host answers while the older turns are still mounting").

2026-12-23, AMD Ryzen 9 5900X, Linux 7.3.9, production bundle, modelled SSH link, phone viewport (390 x 844, still desktop Chromium),
five runs, medians. Other work ran on the host (load average 5-38), so single runs spread widely. Before is `e23797840`.

| Scenario | First content before / after | Longest load task before / after |
| --- | ---: | ---: |
| tmux, LAN | 536 / 493 ms | 0 / 0 ms |
| tmux, mobile | 1,053 / 1,006 ms | 51 / 0 ms |
| tmux, LAN, 4x CPU | 641 / 665 ms | 219 / 182 ms |
| tmux, mobile, 4x CPU | 1,090 / 1,072 ms | 204 / 74 ms |
| tmux, LAN, 4x CPU, heavy page | 704 / 606 ms | 142 / 56 ms |
| Herdr, mobile, 4x CPU | 1,086 / 1,045 ms | 204 / 73 ms |
| Herdr revisit, mobile, 4x CPU | 208 / 74 ms | 155 / 117 ms |

In the desktop viewport the unthrottled tmux and Herdr opens (LAN and mobile) had no long task in any of five runs.

The 50 MB acceptance uses the 61 MB `huge` fixture (28,712 records). Its newest 100 messages: `lazysh-agent` 2.60.1 reads them in
102 ms with 50 MiB peak RSS (`medium`, 11 MB: 106 ms, 59 MiB; the 21 MB and 61 MB files failed at the baseline), a 225 KB page.
The client bench with that page in place of `typical`: first content 508 ms on the tmux LAN model, 71 ms or less on revisits, scroll
frame p95 16.7 ms.

A 4x throttle still shows tasks above 50 ms, mostly on the first run of a page (cold script). A real phone number is still needed.

### All-hosts polling on loopback

**Supported budget.** The All hosts board reads at most 32 hosts, four reads at once, every five seconds. The budget is kept: with 32 hosts it showed every changed row within about one interval on loopback and, at a 300 ms round trip, in 5.8–7.8 seconds (single rounds reached about 10 s, one of them on loopback). It is measured on one Linux desktop with emulated hosts (below), not on independent machines or phones.

On source `32e86596`, an opt-in [native GUI case](../../apps/client/native-e2e/agentBoardPollBudget.spec.ts) opened 32 independently owned loopback SSH servers, each with its own companion and one reported session. After all 32 rows appeared in **All hosts**, each of three rounds submitted a new hook event to every host concurrently and waited until all 32 updated rows were visible. The board uses a five-second interval and at most four simultaneous snapshot reads. The check observes the real bundled app and SSH/companion path; it does not intercept the native bridge.

One Linux run on an AMD Ryzen 9 5900X (24 threads, 31 GiB RAM, Linux 7.3.4, WebKitGTK 2.54.2, Xvfb) used a release-mode app built with Rust 1.99.0 and `tauri/custom-protocol`, without local voice. App SHA-256: `0810ea5af8f22ffcf073bf998e935736db570dd0d1a55497b8a0841b7f2d6db6`. Event submission took 218–223 ms; all rows were updated 4,972–4,977 ms after submission began, or 4,753–4,754 ms after the last event was submitted. An earlier single 32-host run measured 210 ms submission and 5,212 ms total. The three repeated samples used about 4.0% of one CPU core in the native app process over each total interval.

The app-process CPU in that run excludes WebKit, SSH servers and companion processes; the runs below cover them.

#### Delayed links, more reports, memory, traffic and CPU

On source `fa49c0f99` (release build, same machine, Linux 7.3.9, Xvfb with software rendering) the same case ran with [`shapeLink.sh`](../../apps/client/native-e2e/shapeLink.sh) delaying only the SSH ports with `tc netem` in a private network namespace. Each round changed one report on each of the 32 hosts. The times are from the last event submitted to all 32 changed rows shown, for three rounds:

| Round trip | Reports per host | Rows shown after submission |
| --- | ---: | --- |
| loopback | 1 | 4.8, 4.8, 4.5 s |
| 50 ms | 1 | 5.0, 4.0, 4.3 s |
| 300 ms | 1 | 5.8, 6.0, 6.3 s |
| 300 ms | 10 | 6.2, 5.8, 5.8 s |
| loopback | 50 | 5.4, 4.6, 10.5 s |
| 300 ms | 50 | 7.8, 6.3, 6.2 s |

A snapshot returns at most 50 reports (the app asks for `snapshot --limit 50`; the companion keeps 100 sessions), so hundreds of reports in one snapshot cannot happen. A second series of the same workloads on a machine with load average 20–40 reached 9.7 s (300 ms, 10 and 50 reports). A host whose read is still running is not read again, so a slow link makes rows older but does not queue reads.

Cost with the board shown, against the same connections with the sidebar on Connections (board hidden). CPU is percent of one core; traffic is the IP bytes of the SSH ports, both directions, per five seconds of wall time:

| Workload | SSH traffic | App CPU | WebKit CPU | SSH servers and companion CPU |
| --- | ---: | ---: | ---: | ---: |
| 1 report, loopback, 60 s, shown | 106 KB | 4.2 % | 199 % | 18 % |
| 1 report, loopback, 60 s, idle | 2.8 KB | 0.1 % | 0.3 % | 0 % |
| 50 reports, 300 ms, 20 min, shown | 362 KB | 4.9 % | 327 % | 18 % |
| 50 reports, 300 ms, 20 min, idle | 2.8 KB | 0.1 % | 0.6 % | 0 % |

Most of the WebKit cost in the shown rows above is the status ring of working rows, which then spun without end, not the polling ([#5277](https://github.com/mihazs/lazysh/issues/5277)). The ring now turns three times and then stands still, and it never turns under reduced motion. On the same machine (source `e3c03c3e5`, release build with `CARGO_PROFILE_RELEASE_LTO=off` and 16 codegen units, Xvfb with software rendering), the 1 report, loopback, 60 s case measured:

| Board shown, 32 working rows | App CPU | WebKit CPU |
| --- | ---: | ---: |
| before (endless spin) | 4.5 % | 205 % |
| after (three turns) | 0.5 % | 3.8 % |

Xvfb renders in software, so a desktop with a GPU can differ.

Memory over the 20 minutes with 50 reports per host showed no upward trend: WebKit processes 727–956 MiB resident with the board shown (617–696 MiB idle), the app process 50–71 MiB. In the 60 s run with one report they were 880 MiB and 238 MiB. Resident size leaves out swapped pages, and the machine had swap in use, so read these as what stayed resident.

Left out: **Android** (no device was attached, and the case drives WebKitWebDriver on Linux only) and **Windows and macOS** (the case needs a Linux network namespace). The 32 SSH servers share one CPU, so 32 independent machines were not modelled; the delay is fixed, with no jitter, loss or bandwidth limit.

To repeat, build the app and companion from the chosen source, prepare the owned native GUI tools described in [native GUI testing](../native-gui-testing.md), set `LAZYSH_TEST_AGENT_BIN` to the companion and `LAZYSH_MEASURE_ALL_HOSTS=1`, and run the case from `apps/client` through the link helper (the argument is the round trip in milliseconds):

```sh
bwrap --unshare-user --unshare-net --cap-add CAP_NET_ADMIN --dev-bind / / -- native-e2e/shapeLink.sh 300 \
  vitest run --config vitest.native-gui.config.ts native-e2e/agentBoardPollBudget.spec.ts
```

`LAZYSH_MEASURE_REPORTS` sets the reports per host (1 to 50) and `LAZYSH_MEASURE_LONG_SECONDS` adds the shown and idle cost windows of that length. The system tools must belong to your account or root as seen from inside the namespace; point the `LAZYSH_NATIVE_GUI_*` variables at owned copies. The case is opt-in because it creates 32 fixture servers and takes several minutes; it stops them after the run.

### Last known messages shown at once (coming back to a conversation)

`agentConversationCache.ts` keeps the newest 100 messages of up to 8 read conversations in memory for the life of the page and
`ChatPanel` paints them while the host is asked again (`data-stale` until the host answers). Memory only, never storage: a conversation
can hold secrets, as the composer history does (`agentComposerHistory.ts` is also page-lifetime), and the cache is dropped when the app
locks. A cold start, a new connection and another conversation are not helped. Tests: `ChatPanel.cache.test.tsx` (shown before the
host answers and replaced by its answer, kept with the error when the host cannot answer, never shown for another conversation or
session, gone after a lock). The benchmark opens the view once on a fast link, then measures opening it again with the modelled link and
a warm connection (`revisit`); that remounts the whole Agent view, which has to bind the conversation again before it can show it, so it is
a conservative case for switching between Herdr agents, where the binding is already known:

| Scenario (revisit) | First open, no cache | Revisit |
| --- | ---: | ---: |
| tmux, LAN | 503 ms | **222 ms** |
| Herdr, mobile | 1,009 ms | **212 ms** |
| Herdr, mobile, 4x CPU | 1,194 ms | 313 ms |

The revisit time is the bind step (the Agent view still checks that the conversation belongs to the pane) plus one render, so it grows
with the link only by that step.

A 2026-12-03 rerun used one access epoch for both opens after the cache was changed to clear on every epoch change. On a Ryzen 9 5900X with concurrent host activity and low CPU/I/O priority, the five-run desktop medians were 263 ms (tmux LAN), 579 ms (Herdr mobile-link model) and 754 ms (Herdr mobile-link model, 4x CPU throttle). A separate run asserted that cached messages appeared first in each scenario. The earlier measurement changed access epoch between opens and relied on the cache incorrectly surviving that change. These runs are not a controlled comparison, and neither measures a phone.

### Revisit before the binding is checked (tmux and Zellij)

Profile of the 263 ms tmux revisit: the cached messages were only available once the view had bound the pane to a conversation, which is
three sequential steps (the host probe, then the reports and the pane, then the reported history) of about 70 ms each on the LAN model,
plus one render. The binding is now remembered in memory with the cached messages (`rememberBinding`, same lifetime and the same drop on an
access-epoch change), so a terminal whose pane was bound before shows and reads its last known conversation at once while the binding is
checked again. Only the read-only conversation is shown early: the message field, the docks and everything that acts on the pane wait for
the check, and a pane that no longer holds an agent hides the conversation again. Tests: `AgentView.test.tsx`, "coming back to a terminal
whose pane was bound".

Desktop Chromium on the Ryzen 9 5900X, five runs, production bundle, concurrent host activity, modelled SSH link (not a phone):

| Scenario (revisit) | Before (2026-12-03) | After |
| --- | ---: | ---: |
| tmux, LAN | 263 ms | **62 ms** (runs 60, 52, 100, 62 and one 934 ms outlier under host load) |
| Herdr, mobile | 579 ms | 611 ms (unchanged: Herdr takes its binding from the server list and the tree, not remembered yet) |
| Herdr, mobile, 4x CPU | 754 ms | 796 ms (unchanged) |

### Revisit before the focused pane is read (Herdr)

A Herdr terminal takes its conversation from the focused pane: the server list, then the tree, then the link Herdr reports for that pane
(three sequential steps on the mobile link model, about 170 ms each) before the cached messages could be shown. The link is now remembered
in memory like the tmux binding (`rememberBinding` under `herdr:<session>`, same lifetime, same drop on an access-epoch change), so a
terminal whose focused pane was linked before shows and reads that conversation at once while the list and the tree are read again. The
read is the host's own check of that exact pane. Only the read-only conversation is shown early: the message field, the docks and the agent
list wait for the live reading, and a pane that no longer holds the agent hides the conversation again. Tests: `AgentView.test.tsx`,
"coming back to a Herdr terminal whose focused pane was linked to a conversation".

Desktop Chromium on the Ryzen 9 5900X, five runs, production bundle, concurrent host activity (so the spread is wide), modelled SSH link
(not a phone), 2026-12-08:

| Scenario (Herdr revisit) | Before (2026-12-07) | After, median | After, runs |
| --- | ---: | ---: | --- |
| Mobile link | 611 ms | **93 ms** | 79, 85, 251, 111, 93 |
| Mobile link, 4x CPU | 796 ms | **320 ms** | 402, 320, 423, 314, 247 |

The 4x CPU case stays above 100 ms: it is the mount and first render of 100 messages on a throttled CPU, not host round trips.
The same bench with the phone viewport (still desktop Chromium) gave medians of 66 ms and 266 ms. Remaining for the under-100 ms budget:
rendering cost at phone CPU speed, and a measurement on a real phone, which stays with the owner.

### Warm cache: paint the newest turn first

On current main (`c1dd81a5`), a new phone-viewport, production Chromium benchmark with the modelled 80 ms mobile SSH RTT and
4x CPU throttle measured a 218.4 ms median Herdr revisit (five runs: 225.8, 232.4, 218.4, 215.2, 209.0). A separate
unminified CDP profile of the warm-up and revisit sampling window found that repeated `Intl.DateTimeFormat` construction
in `renderMessage` accounted for 559.7 ms of sampled self time. The same profile with a shared formatter per timeline render
sampled only 57 ms in the formatter constructor. The count-based recorded-page test fails on the parent: 69 constructors over five
React commits; now at most one for each render.

The warm cache first draws its newest complete turn, beginning the same host read and live pane verification as before.
The remaining cached turns mount after the initial paint; expanding them keeps the same visible message anchor or the bottom
of the timeline. An active search shows the whole cache immediately, and changing or verifying the conversation cancels the
staged render. No content is persisted, and the stale/read-only behavior is unchanged.

| Variant (Herdr mobile, 4x CPU, phone viewport) | Median first content | First-paint DOM nodes | Median longest load task |
| --- | ---: | ---: | ---: |
| Current baseline | 218.4 ms | 1,593 | 153 ms |
| One timestamp formatter per render | 204.2 ms | 1,593 | 140 ms |
| Newest two cached turns first (intermediate) | 167.9 ms | 1,071 | 113 ms |
| Newest single complete cached turn first (first run) | 154.2 ms | 1,038 | 116 ms |
| Final guarded version with structural paint/position assertions | 157.2 ms | 1,038 | 120 ms |

The final guarded run samples were 180.9, 166.1, 154.4, 154.4, 157.2 ms. Each line is five samples on the Ryzen 9 5900X desktop, 390 x 844 browser viewport with modelled SSH, not a phone. All variants
settled with 23 visible message bubbles, 1,639 DOM nodes and the same recorded history; their whole-load host conversation read
counts stayed within the same observed 3–4 range. The absolute under-100 ms revisit target and 50 ms longest-task target remain
unmet on this model. The latest-message identity and bottom-position guards do not use wall-clock thresholds.

### First open: paint the newest turn first

A first read of more than 40 messages now paints its newest complete turn and mounts the older ones two frames later, as the warm cache
does. No earlier page is asked for while only that turn is drawn. Five and seven runs per side, desktop Chromium on the Ryzen 9 5900X,
modelled SSH link (not a phone), 2026-12-22, under heavy concurrent load (load average 6-28), so only the direction is meaningful:

| Scenario (first open, 4x CPU) | First content before | First content after |
| --- | ---: | ---: |
| tmux, LAN, 5 runs / 7 runs | 896 / 854 ms | 759 / 563 ms |
| Herdr, mobile link, 5 runs / 7 runs | 1,233 / 1,209 ms | 1,097 / 1,097 ms |

The DOM at first paint went from 982 to 173 nodes. The longest task did not improve consistently: the older turns still mount in one
commit, and the open takes two more React commits (7, was 5).

### Guardrails that do not depend on the clock

Wall-clock thresholds are flaky on shared machines, so the regression guards count work instead:

- `ChatPanel.openBudget.test.tsx` (Vitest) opens the recorded 100-message `typical` page and asserts one host read, at most 3 message
  projections and at most 7 React commits (measured: 3 and 7); one more message over a poll costs one read, one projection and at most 3 commits.
- The `agent-view-bench.spec.ts` smoke run (part of the default e2e run) asserts the native commands of an open: a tmux open reads
  the reports once and issues at most 6 native commands before its first conversation read, and a Herdr revisit starts reading the
  remembered conversation before the tree answers.

### Not measured

- A real phone, the Android WebView, and the radio: needs a device number.
- The Waydroid emulator: not run for the baseline.
- Mosh and Eternal Terminal transports: the model assumes SSH exec.
- Sessions of other agents than Claude Code and Codex (no stream, records only).
