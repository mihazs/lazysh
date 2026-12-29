# Build caching: sccache, Zig and the GitHub Actions caches

- Status: measured 2026-11-26, every layer re-measured 2026-12-24, the removals checked on hosted runs 2026-12-29, workstream 2 of [#2736](https://github.com/mihazs/lazysh/issues/2736), tracked in [#2742](https://github.com/mihazs/lazysh/issues/2742).
- Related: [ADR 0006](adr-0006-dagger-for-ci.md) (Dagger, rejected; it also found the 10 GB budget too small) · [release artifacts](../release-artifacts.md) · #2529, #384, #2098 (slow Zig package downloads)

## Cache layers in use, and what a hit saves

Every cache in the workflows, measured on 2026-12-24 from the step timings and logs of hosted `checks.yml`,
`release-artifacts.yml` and companion jobs of 2026-12-10 to 2026-12-24. "Hit" and "miss" are the log's own
`Cache hit` / `No cache found` lines; values are medians, with the sample sizes in brackets. Hosted numbers carry
about 10 % of runner noise, and `client` job totals are dominated by Playwright, so compile steps are compared there.

| Layer | Hit | Miss | Kept because |
| --- | --- | --- | --- |
| `rust-cache`: `agent` | job 686 s (28) | 860 s (28) | 3 minutes |
| `rust-cache`: `client` (builds the agent for Playwright) | agent build 22 s (7) | 51 s (9) | about 25 s after the 5 s longer restore |
| `rust-cache`: `native-linux` | `verify-native` step 1301 s (9) | 1644 s (22) | 6 minutes |
| `rust-cache`: `native-linux-runtimes` | job 1098 s (17) | 1369 s (11) | 4.5 minutes |
| `rust-cache`: `native-terminal-bridge` | job 906 s (22) | 1075 s (5) | 3 minutes |
| `rust-cache`: `native-linux-surface` | job 147 s (19) | 210 s (13) | 1 minute |
| `rust-cache`: `native-android` | build step 531 s (23) | 586 s (4) | under 1 minute, the smallest gain kept |
| `rust-cache`: shared `android-emulator` | `native-android-biometric` job 802 s (22) | 999 s (5) | 3 minutes in each of about ten jobs |
| `rust-cache`: `native-desktop` (macOS, Windows) | job 1920 s, 3652 s (4, 4) | 2577 s, 4985 s (12, 10) | 11 and 22 minutes |
| `rust-cache`: `native-ios-simulator` | job 2273 s (13) | 2418 s (9) | 2.5 minutes |
| `rust-cache`: companion candidates | release build: Linux 148 and 151 s, macOS 209 and 371 s, Windows 259 s (16, 17, 15, 5, 7) | 200, 215, 290, 718, 311 s (15, 15, 16, 24, 21) | 50 s to 6 minutes |
| Gradle downloads | restore 6 s for 450 MB | cold download of the plugin classpath and direct dependencies alone (199 files, 144 MB): 33 and 37 s, warm 4 and 5 s, on a developer machine; no hosted miss in 30 sampled jobs | at least 30 s, and Maven Central stays off the critical path |
| Pinned downloads (Zig and fixtures) | Zig step about 8 s | 100 to 450 s on stalls ([below](#what-a-pinned-download-miss-costs)) | the slow downloads of #2529 |
| Herdr Zig packages | same Zig step | same | same |
| Herdr crate downloads, macOS only | libghostty and runtime build 131 s (9) | 166 s (7) | 35 s |
| ONNX Runtime and Eigen archives | step 2 s (7) | 3 s (7) | 1 s; the direct downloads have failed on hosted runners (#3533, #4926) |
| `tauri-driver` binary (Linux and Windows) | Linux install step 0 to 1 s (13) | Linux 11 to 18 s (17), Windows 25 to 45 s (15; no Windows hit was sampled, the entry had been evicted) | 15 s on Linux for an entry under 1 MB |
| `cargo-edit` binary (version jobs) | restore only | about 70 s to compile | 70 s in each of three jobs a release |

## Removed on 2026-12-24

| Layer | What the measurement showed |
| --- | --- |
| Bun package store (`~/.bun/install/cache`, 130 to 190 MB an OS) | Windows: restore plus install 62.5 s on a hit against 39.5 s on a miss (18, 6). macOS arm64: 13 s against 10 s (11, 13). Linux: install 2 s with (x64, 24) and without (arm64, 24) a restored store; on a developer machine 0.7 and 3.5 s warm against 2.3 and 2.8 s cold. |
| Bun executable (`oven-sh/setup-bun`, about 48 MB an OS) | Step time on a hit against a download: macOS arm64 1.8 and 1.7 s, macOS x64 4.1 and 2.9 s, Linux arm64 1.0 and 1.4 s, Windows 3.6 and 2.7 s. |
| Cargo registry downloads (126 MB an OS and architecture); [one job got slower](#hosted-runs-after-the-removals) | On cold companion builds, restoring (2 to 12 samples) took as long as a miss that also ran `cargo fetch` and uploaded the entry (7 to 12): Linux 10 s against 9 s, Linux arm64 7 s against 9 s, Windows 60 s against 56 s, macOS x64 35 s against 38 s, macOS arm64 15 s against 20 s. |
| `rust-cache` in `native-windows-linux-host` | No hit in 17 runs, while each run uploaded 1.2 GB (94 s) into an over-budget store. |
| `rust-cache` in `native-android-mosh` | A hit left 1 crate to compile and a miss 23, and the job was no faster: 327 s with a hit (7), 288 s without (9). |
| `rust-cache` in the two Herdr navigation jobs, the Gotify job, and the terminal core and session jobs | Never a hit: `CARGO_BUILD_JOBS`, or a second Rust toolchain, is part of the key, and no job that saves has it. |
| CJK font cache | Restore 0 to 3 s (56) for a 16 MiB file that downloads in 0.3 to 1.8 s. |
| Herdr crate downloads on Linux | No difference (1 s either way). |

`CARGO_INCREMENTAL=0` is now set for the whole `checks.yml` workflow, because `rust-cache` set it for the jobs that lost the step.

Not done, and worth a measurement of its own: letting the five never-hit Android jobs share the emulator entry
(their key would have to match) could be worth the 3 minutes a hit saves the sibling jobs, but the Gotify job is
already tight on disk.

## Hosted runs after the removals

Read on 2026-12-29 from the step timings and logs of the first runs without the removed layers (#5449): the release runs
of v2.63.0 and v2.64.0 against the five releases of 2026-12-23 to 2026-12-28, and the two `main` `checks.yml` runs of
`e3c03c3e` and `25206f0e` against five `main` pushes and nightlies of 2026-12-23 to 2026-12-28. "Affected" is the sum of
the steps a removal can change: Bun setup, `bun install`, the Cargo registry step and the crate downloads (first
`Downloading crates` to last `Downloaded` in the log), with their post steps. Values are medians in seconds.

| Release job | Affected, before | Affected, after |
| --- | --- | --- |
| desktop, `linux-x64` | 8 | 8 |
| desktop, `windows-x64` | 52 | 79 |
| companion, Linux x64 and arm64 | 13 and 9 | 7 and 9 |
| companion, macOS arm64 and x64 | 14 and 31 | 14 and 31 |
| companion, Windows | 64 | 62 |
| `android` and `herdr` | 10 and 11 | 7 and 7 |

- One job got slower: the Windows desktop release, by about 20 s of crate downloads (21 and 32 s without the Cargo
  registry cache, against a 4 to 7 s restore in four runs that hit; the fifth missed and downloaded for 29 s). **The
  removal stays.** The entry was seeded by the Windows companion candidate on `main`, whose registry step took 54 to
  75 s in the five runs before, so bringing it back costs more runner time than it saves, and about 126 MB of an
  over-budget store, for 20 s of a release job of half an hour.
- Elsewhere, Linux downloads its crates in 0 to 3 s and macOS in 4 to 9 s, and no affected total grew.
- The `checks.yml` jobs on `main` spend the same or less in the affected steps (`native-linux-runtimes`, one run, 3 s
  more). `native-windows-linux-host` fell from 131 to 58 s and the Windows companion candidate from 122 to 29 s. The
  `native-desktop` jobs failed in both runs after and are not compared.
- `native-android-mosh` without `rust-cache` compiles 23 crates in 20 s of `cargo` time; with it, four of five runs still
  compiled 23, in 16 to 31 s.
- Some whole jobs took longer in their compile steps (Linux arm64 companion 251 to 372 s, Windows desktop 1623 to
  1990 s, medians). The arm64 job downloaded its crates in 0 and 3 s, so the removals are not the cause there; the rest
  of the Windows desktop difference was not investigated. Two release runs are a small sample.
- The budget is still over: 10.1 GB in 41 entries at 19:50 UTC.

## Decisions

The first pass, 2026-11-26. The later removals are [above](#removed-on-2026-12-24).

| Option | Decision | Why, in one line |
| --- | --- | --- |
| Speech fixtures cache (626 MB per pull request) | Removed | A hit saved nothing: restore 3 to 9 s against a 4 to 14 s download. |
| Playwright browser cache (293 MB) | Removed | A hit (restore 2 to 7 s + install 8 to 13 s) was no faster than a miss (install 8 to 17 s). |
| moon cache of the `client` job | Removed | The entry is 45 KB and its key ends in the commit SHA, so a pull request never hits it exactly. |
| Windows Parakeet model cache (487 MB) | Removed | 0 hits in 5 runs; the download takes 3.6 s; saving it took 36 s a run. |
| Herdr crate download cache | macOS only | Linux fetches the locked crates in 1 s without it; macOS saves 35 s ([above](#cache-layers-in-use-and-what-a-hit-saves)). |
| Pinned downloads cache (Zig, fixtures) | Kept | A miss made the Zig step 133 to 1138 s instead of about 14 s; the one layer that protects against #2529. |
| sccache in CI | Rejected | See [sccache](#sccache). |
| sccache locally | Documented, opt-in | See [Using sccache locally](#using-sccache-locally). |
| Persistent Zig output caches | Rejected | See [Zig](#zig). |
| Android SDK, NDK and apt caches | Rejected | The install they replace is about 20 s a job and the entries would be 1.5 GB or more. |

The removals free 1.4 GB of the 10 GB budget (the speech entry alone was saved by every pull request that missed, 2.5 GB at once) and drop restore and save steps from jobs that gain nothing from them. No job's output changes: every removed cache held a download that its step re-verifies against a SHA-256 or lock file, or a tool that its step installs.

## Before and after

| Measure | Before | After (expected) | Basis |
| --- | --- | --- | --- |
| Budget in use, 2026-11-26 | 10.8 GB in 35 entries at 20:30 UTC, 10.1 GB in 43 at 21:30 UTC | 1.4 GB less at once, up to 3.3 GB less when several pull requests hold a speech entry | cache API |
| Pull request scoped bytes | 3.2 GB in 21 entries | about 0.7 GB (pinned downloads only) | cache API |
| `client` job cache steps | 3 (`bun`, moon, Playwright) | 1 (`bun`) | workflow |
| `native-linux-runtimes` | 626 MB restore, 3 to 9 s, plus 4 s save on a miss | 4 to 14 s download, no cache step | step timings |
| `native-desktop (windows-latest)` | 36 s post-step save, 487 MB | none | step timings |
| Compile time of any job | unchanged | unchanged | none of the removed layers held build output |

"After" is projected from the sizes and times above. A hosted run is the only proof; the wall-time change of each job is inside runner noise by construction (the removed steps cost 2 to 36 s), and the value is the budget: with the speech entry gone, the entries that save 100 to 700 s (`rust-cache`) are evicted less often.

## How this was measured

- Cache inventory: `gh api repos/mihazs/lazysh/actions/caches` and `.../cache/usage`, 2026-11-26 about 20:30 UTC.
- Hit rates and per-step times: logs and step timings of 52 successful jobs from 15 green `checks.yml` runs of 2026-11-25 and 2026-11-26 (`agent`, `native-terminal-bridge`, `native-android`, `native-linux-runtimes`, `native-linux`, `herdr-native`, `client`), plus Windows jobs from the last `main` runs. In the Rust table, "cold" means no Rust cache was restored; "exact" and "partial" are `rust-cache`'s `full match: true` and `false`.
- Hosted-runner numbers are medians with the sample size beside them, and carry runner noise of roughly 10 %: a smaller difference is called no difference.
- Local numbers (sccache, Zig): one machine shared with other benchmarks, 8 pinned cores (`taskset -c 8-15`), under `flock /tmp/claude-drive/bench.lock`, load average recorded with each result.
- Limit: a workflow change is proven only by a hosted run. The removals are deletions of steps whose output nothing else reads, checked with `actionlint` (no new finding) and the CI structure tests (`checks-step-conditions`, `main-verdict`, `moon-graph`, `native-changes`: 156 pass); the first pull request run after merge is the real check.

## The 10 GB budget

On 2026-11-26 the repository held 10.8 GB in 35 caches, over GitHub's limit, so entries were being evicted by least recent use while this was measured. Before and after this change:

| Layer | Scope | Entries | Size | Hit rate (sampled jobs) | Measured benefit | Verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `rust-cache`, 6 jobs | main | 5 | 6.6 GB | see [Rust caches](#rust-caches) | 100 to 200 s a job, 7 to 11 min on `native-linux` | Kept |
| Speech fixtures | pull request | 4 at peak | 626 MB each | 5 of 13 | none | Removed (-0.6 to -2.5 GB) |
| Pinned downloads | main and pull request | 20 | 0.9 GB | 17 of 54 | avoids 133 to 1138 s Zig stalls | Kept |
| Windows Parakeet model | main | 1 | 487 MB | 0 of 5 | negative | Removed (-0.5 GB) |
| Gradle (`modules-2`, wrapper) | main | 1 | 472 MB | 17 of 17 | restore 6 s; keeps Maven Central off the critical path | Kept |
| `bun install` | main, Linux and macOS | 3 | 470 MB | 70 of 70 | `bun install` takes 2 to 4 s warm; no cold run observed | Kept |
| Playwright Chromium | main | 1 | 293 MB | 24 of 28 | none | Removed (-0.3 GB) |
| Herdr crate downloads | pull request and main | 4 | 100 MB | 8 of 15 | none on Linux (1 s either way); macOS and iOS not measured | Kept |
| Parakeet ONNX Runtime archive | main | 1 | 24 MB | 31 of 39 | avoids a GitHub release download | Kept |
| moon, `client` job | main | 1 | 45 KB | 4 of 15 (all partial) | none | Removed |

### Rust caches

Medians per job, seconds. `step` is the job's longest compile step, `job` its whole duration; n is in brackets.

| Job | Cold | Exact | Partial | Warm saves (step) |
| --- | --- | --- | --- | --- |
| `native-linux` | step 1916, job 4106 (11) | step 1504, job 3428 (1) | step 1234, job 2852 (1) | 410 to 680 s |
| `native-terminal-bridge` | step 534, job 1448 (4) | step 416, job 1299 (3) | step 411, job 1141 (5) | 120 s |
| `native-android` | step 799, job 977 (7) | step 654, job 844 (5) | step 600, job 796 (1) | 145 to 200 s |
| `native-linux-runtimes` | step 348, job 1089 (6) | step 251, job 1035 (4) | step 242, job 996 (2) | 100 s |

`herdr-native` has no Rust cache. It compiles three Herdr targets from scratch every run (3 min 12 s, 3 min 4 s and 3 min 36 s of `cargo build`, 587 crates), which is the largest compile in CI that nothing reuses.

Findings:

1. The entries pay (100 to 200 s a job), but 21 of 52 sampled jobs found none: the budget is over, so least-recently-used entries are evicted before the next run, and `native-linux` (an hour long) found a main entry in 2 of 13 runs. Its entry is absent from the list today.
2. Only a successful `main` job saves, and `main` rarely completes: of the last 60 `main` push runs of `checks.yml`, 51 were cancelled (a new push replaces the one pending run of the concurrency group) and 7 failed. The nightly run is the main source of entries.
3. `rust-cache` hashes `Cargo.lock`, and every Changesets version PR changes it (10 changes in two days), so each release writes a new generation of about 1 GB a job and keeps the old one until evicted. A partial restore still works, because `rust-cache` falls back to the newest entry with the same prefix.

### What the removed layers cost

- Speech fixtures: `main` never saved one, so every pull request that missed saved its own 626 MB copy, readable by that pull request alone. Four of them held 2.5 GB, a quarter of the budget.
- Windows Parakeet: the `native-desktop (windows-latest)` job runs on `main` only and its entry was evicted before the next run (0 hits in 5 runs); the post-step that uploaded 487 MB took 36 s. Windows also spends 82 s saving the bun cache and 96 s saving `rust-cache` after a miss, and both missed in 4 of the 5 runs; that is listed under follow-ups.
- Playwright: restore plus install on a hit (`client` median 26.5 s over 14 runs, `native-linux-runtimes` 10 to 20 s) against install alone on a miss (19 s, 8 to 17 s).
- moon: the entry holds task hashes only (45 KB). A pull request runs only tasks its diff affects, whose input hashes differ from `main`'s, so a restored entry cannot skip them.

### What a pinned download miss costs

`.github/actions/ghostty-zig` (Zig 0.16.0 from `ziglang.org`, three Ghostty archives from `deps.files.ghostty.org`) took 10 to 15 s when the pinned-downloads cache hit, and 36 to 136 s typically and 378 to 1138 s on six occasions when it missed. This is the slow-download problem of #2529, #384 and #2098; the cache is its cheapest defence and is kept for pull requests too. Making `main` save it more often is a follow-up.

## Zig

Libghostty-vt is built by `zig build` from the `ghostty-vt` build script (`packages/herdr-upstream/crates/ghostty-vt/build.rs`), always in `ReleaseFast`, whatever Cargo profile is used. Zig 0.16.0, the x86_64 Linux GNU target, 8 pinned cores (`taskset -c 8-15`), one fresh `ZIG_GLOBAL_CACHE_DIR` and `ZIG_LOCAL_CACHE_DIR` per row, run under the shared bench lock (load average 4.9 to 8.8 at the start of each run):

| Cache state at the start | Wall | CPU (user + sys) | Peak RSS | Notes |
| --- | --- | --- | --- | --- |
| Both empty (cold) | 65.7 to 73.2 s | 175 to 186 s | 0.8 to 1.0 GB | global 93 MB, local 307 to 412 MB afterwards |
| Global `o`, `h`, `z` kept, local empty | 49.4 to 49.9 s | 124 to 126 s | 0.8 to 1.0 GB | -25 % wall and -31 % CPU against the mean of the three cold-start rows (66.6 s, 179 s) |
| Both kept, same inputs | 0.1 s | 0.2 s | 41 MB | Zig finds every artifact; byte-identical `libghostty-vt` |
| Package tarballs only (`zig-global/p`), the layer CI keeps today | 61.0 s | 174.5 s | 0.9 GB | the same as cold: `p` holds downloads, not compiled output |

Rows are single runs (cold n = 3 counting the p-only row, global kept n = 2); the spread between runs of one row is 1 to 12 %. Limit: x86_64 Linux GNU only. The Android targets need the NDK, which this machine lacks, so they were not measured; they share the build runner and standard-library objects, so the saving should be of the same size per ABI.

What CI does today: `ghostty-zig` caches only `zig-global/p`, the hash-addressed package tarballs, keyed by the `build.zig.zon` files. That layer is what protects against the slow `deps.files.ghostty.org` and `ziglang.org` downloads of #2529, #384 and #2098: a miss made the step 133 to 1138 s on six of 17 sampled jobs and a hit made it 10 to 15 s. Inside a job the guarded builds of `herdr-native` (debug, release, tests) already share one `ZIG_GLOBAL_CACHE_DIR` and `ZIG_LOCAL_CACHE_DIR`, so a rebuild with unchanged inputs costs about the "both kept" row's 0.1 s; a second target (an Android ABI) reuses the build runner and standard-library objects only. The stock Herdr build uses its own directories on purpose, to stay independent of the guarded build.

Rejected, with the numbers:

- **Persist `zig-global/o`, `h`, `z` across runs (91 MB):** saves 12 to 23 s of wall time and about 50 CPU-seconds per cold libghostty build. `herdr-native` has two cold directories (guarded and stock), so 24 to 46 s of 1056 s, under 4 %; every other job builds once, under 2 %. It also makes jobs restore compiled executables (Zig's build runner) from a cache. Not worth the extra write path at this size.
- **Also persist `zig-local` (307 to 412 MB uncompressed):** saves about 65 s of wall time per Zig build when the inputs match (the 0.1 s row), about 5 % of `native-terminal-bridge`. Zig keys by target, so a useful cache needs one entry for x86_64 Linux and one per Android ABI, in a budget that is already over (10.8 of 10 GB), and only a successful `main` job could save them, which `main` rarely is ([Rust caches](#rust-caches)). Revisit after the budget is fixed and the `native-linux`-style entries survive; the number to beat is 65 s a build.
- **One shared Zig cache for the guarded and stock Herdr builds:** the stock build is independent evidence by design.
- **`zig-global/p` for the Android jobs under a separate key:** the existing key already covers them (`herdr-zig-packages`, 27 of 27 hits).

Release jobs keep `restore-only` for `zig-global/p` and restore no compiled output, so every shipped library is compiled from source.

## sccache

Measured with sccache 0.20.1 (the official musl release, SHA-256 checked), local disk backend, Rust 1.96.1, `taskset -c 8-15`, a fresh target directory per row, under the shared bench lock (load 5.6 to 7.8). `lazysh-agent` stands for the Rust workspace (268 compile requests, 1.8 GB target, dev profile, `cargo build -p lazysh-agent`); `whisper-rs-sys` 0.15.0 built from a scratch crate (default stable Rust 1.99.0, without the app's `.cargo/config.toml` `GGML_*` flags) stands for the CMake and C/C++ side, whisper.cpp and ggml (74 requests). CPU time is not shown: the sccache server does the compiling and is not a child of the build.

| Build | Wall | sccache hit rate | Cache size |
| --- | --- | --- | --- |
| `lazysh-agent`, no sccache | 24.5 s | n/a | n/a |
| `lazysh-agent`, sccache, empty cache | 26.9 s (+10 %) | 0 of 221 | 129 MiB |
| `lazysh-agent`, sccache, warm | 19.9 s (-19 %) | 207 of 221 (94 %) | 188 MiB |
| `whisper-rs-sys`, no sccache | 29.0 s | n/a | n/a |
| `whisper-rs-sys`, sccache, empty cache | 30.7 s (+6 %) | 6 of 60 | 168 MiB |
| `whisper-rs-sys`, sccache, warm | 27.7 s (-4.5 %) | 33 of 60 (55 %) | 204 MiB |

Reading the numbers: a fully warm sccache saves a fifth of a dev build and costs a tenth on an empty cache. The rest is not cacheable: linking, build scripts, proc macros and the CMake configure and link steps. The C/C++ side hit only 55 % warm because CMake puts the build directory into every compile command and each row used a different target path; the same path would hit more. Rows are single runs; treat differences under 10 % as noise.

Decision for CI: **rejected**.

- `rust-cache` already restores the same compiled dependencies (it saves 100 to 200 s a job), so sccache would be a second layer for the same objects. Its GitHub Actions backend writes into the same 10 GB budget, so it does not escape the eviction problem; its entries are per compile unit and add a request per unit.
- A fully warm sccache saves 19 % of a dev build here; `rust-cache` restores the whole target for jobs that run the same build, which is why they compile less.
- Compiler caches must not touch release, signing or F-Droid jobs ([cache poisoning](#cache-poisoning-and-the-release-jobs)), so the only candidate jobs are the test jobs where `rust-cache` is already in place.
- Release builds use `lto = true`, `codegen-units = 1`: the final crates are not cacheable across source changes either way.

Decision for local use: **opt-in, documented, not configured in the repository.** `.cargo/config.toml` is shared by CI and by release builds, so a `rustc-wrapper` there would put sccache into jobs where it must not be.

### Using sccache locally

It pays when you keep several worktrees, as this repository's workflow does: every worktree has its own `target`, and the second one compiles from the shared cache instead. Install it (`cargo install sccache --locked`, or your package manager) and export, in your shell profile and not in the repository:

```sh
export RUSTC_WRAPPER=sccache
export CMAKE_C_COMPILER_LAUNCHER=sccache    # whisper.cpp, ggml, the Parakeet native build
export CMAKE_CXX_COMPILER_LAUNCHER=sccache
export SCCACHE_CACHE_SIZE=20G               # the default is 10G; a Rust target here is 1.8 GB
```

`sccache --show-stats` reports hits and misses; `sccache --zero-stats` resets them. Notes:

- sccache cannot cache a crate that Cargo compiles incrementally, which is every workspace crate in the dev profile; it caches dependencies. Unset `RUSTC_WRAPPER` if it ever gets in the way of a tight edit loop.
- Entries depend on the compiler version, flags and paths, so worktrees share the crates from `~/.cargo/registry` that were built with the same flags, but workspace crates at different worktree paths do not share.
- Never set these variables for a release or signing build. A cached object is produced by whoever wrote it last; release builds must compile from source.
- Zig is not covered by sccache. Zig has its own content-addressed cache in `ZIG_GLOBAL_CACHE_DIR` and `ZIG_LOCAL_CACHE_DIR`; point both at a directory outside any worktree (`~/.cache/zig` for the global one) to share it, as the CI jobs do within a job.

## Cache poisoning and the release jobs

A cache is an input of the job that restores it. A job that signs or publishes must not take build output from a place a lower-trust job can write.

What the repository already does, and this change keeps:

- A pull request writes only to its own `refs/pull/N/merge` scope. Entries there are unreadable by `main`, by release workflows and by other pull requests, so a pull request cannot plant bytes that a release restores.
- `release-artifacts.yml` restores no `target/` and no Gradle `build/`; every release binary compiles from source. It restores only download caches (`ghostty-zig` in `restore-only` mode, the ONNX Runtime archive and the Gradle dependency cache) and never saves.
- Downloads are checked against a pin before use: Zig against the package hash in `build.zig.zon`, `pinned-download.sh` and the ORT step against a SHA-256, Cargo against the `Cargo.lock` checksums, `bun install --frozen-lockfile` against `bun.lock` integrity.
- `companion-artifacts.yml` restores `rust-cache` only for candidates (`!inputs.stage`), never for release staging.

Findings and rules for new caches:

- The Gradle dependency cache is the one restored layer that no hash pins: the repository has no `gradle/verification-metadata.xml`, so Gradle trusts the jars in `~/.gradle/caches/modules-2`. Only `main` writes it and the release job reads it without saving. That is the standing risk of any `main`-written cache read by a release; Gradle dependency verification would close it (follow-up).
- A compiler cache (sccache, ccache) must never run in a release, signing, provenance or F-Droid job. It replays object code from storage, so the output would depend on whoever last wrote the entry. It is for development and for jobs whose output is only tested.
- Zig output caches (`zig-global` outside `p/`, `zig-local`) follow the same rule. Only `zig-global/p`, the hash-addressed package tarballs, is cached.
- A pull request never saves to a key that `main` reads. Use `actions/cache/restore` on pull requests and `actions/cache/save` guarded by `github.ref == 'refs/heads/main'`.

## Follow-ups

- Make the `native-linux` Rust cache exist: seed it from the nightly run, or let `main` push runs finish. Worth 7 to 11 min a run; costs one extra hour-long job a night, a CI-minutes trade for the owner.
- Gradle dependency verification, so the Gradle cache can reach signing jobs without trusting its contents.
- `native-desktop` hits its Rust cache in only a quarter to a third of runs; the entries are evicted by the 10 GB budget.
- Shrink the 1.1 to 1.5 GB Rust cache entries, a Cargo profile question for the profile workstream.
- Let `main` save the pinned-downloads cache whenever it is missing, so pull requests stop paying 133 to 1138 s on a cold `ziglang.org`.
