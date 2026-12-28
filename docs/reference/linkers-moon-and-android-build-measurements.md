# Linkers, codegen backends, moon granularity and the Android build: measurements and decisions

This page records what was measured for the epic [#2736](https://github.com/mihazs/lazysh/issues/2736)
(child issue [#2739](https://github.com/mihazs/lazysh/issues/2739)) and what was decided for each option. Nothing here changes
a release artifact: the release profile, signing, provenance, F-Droid's source build and every quality gate are untouched.
Read the numbers with the limits at the end.

## Decisions

| Option | Decision | Reason in one line |
| --- | --- | --- |
| mold as the dev/test linker | **Opt-in**, documented below; not in the repository config, not in CI | 17 to 21 percent less CPU on a clean test build, 20 percent less wall time on the desktop crate (255 against 318 s), 3.5 to 6 times less CPU on an incremental relink; but Linux only and a new tool |
| wild as the dev/test linker | Rejected | More CPU than the default linker in both builds (+27 percent clean, +86 percent incremental) |
| Cranelift codegen backend | Rejected | Nightly only; no build-time gain over nightly LLVM (clean -6 percent CPU, incremental +8 percent); the agent's unit tests abort under it |
| Plain nightly toolchain | Rejected | Faster on this crate, but forces nightly on contributors and F-Droid has no use for it; see the table |
| Skip the browser suites when the change cannot reach the client | **Adopted** ([#2741](https://github.com/mihazs/lazysh/pull/2741)) | 2977 s of the `client` job's 52 minutes |
| Drop `check-rust` from the `agent` job | **Adopted** ([#2748](https://github.com/mihazs/lazysh/pull/2748)) | clippy already compiles everything check does; 18 percent CPU and 40 percent wall on the agent crate |
| One cargo run per verb instead of one per crate in the moon tasks | Rejected ([#2759](https://github.com/mihazs/lazysh/issues/2759)) | about 15 to 25 s on the non-critical `agent` job, at the price of feature unification; [numbers](#rejected-after-evaluation) |
| Build the x86_64 emulator APK once and share it | Rejected ([#2760](https://github.com/mihazs/lazysh/issues/2760)) | saves runner minutes but roughly doubles the critical path while jobs queue 40 to 58 minutes; [numbers](#rejected-after-evaluation) |
| Consolidate the agent's integration test binaries | Rejected ([#2744](https://github.com/mihazs/lazysh/issues/2744)) | at most 18 percent of one clean build's CPU and about 20 s a job; [numbers](#rejected-after-evaluation) |
| Gradle parallel, daemon heap, configuration cache | Rejected | Gradle is under 100 s of a 14.7 minute job and a local rerun shows no difference |
| Per-ABI builds in test jobs | Nothing to change | No job compiles all four ABIs |
| R8 and minification | Not touched | Release behaviour; out of scope by the release guarantees |

## Toolchain facts the decisions rest on

- CI uses `dtolnay/rust-toolchain@stable` for most jobs and `1.96.1` for the Android and iOS native jobs; the F-Droid recipe
  runs `rustup default 1.99.0`. There is no `rust-toolchain.toml`, and `.moon/toolchains.yml` leaves Rust unpinned.
- Since Rust 1.90 the default linker on `x86_64-unknown-linux-gnu` is `rust-lld` (checked: a hello-world link line on 1.96.1
  contains `-fuse-ld=lld`, and the binary's `.comment` says `Linker: LLD`). So "the default" below is already LLD, not GNU ld.
- The Cranelift backend and every `-Z` option need a nightly toolchain. Adopting one for any CI job or the F-Droid recipe would
  put a nightly on a path that is meant to build with a stable, packaged toolchain.
- mold and wild are Linux ELF linkers. They do not apply to macOS, iOS (Apple's linker), Windows (MSVC link) or Android (the NDK
  links with its own `lld`).

## Linkers and codegen backends

Method: the same commit (`dd8397c8`), one worktree, a separate `CARGO_TARGET_DIR` per variant, `cargo test --locked --no-run -p lazysh-agent`
(the crate has 68 test targets, so it is link heavy), `CARGO_INCREMENTAL=1`, stable 1.99.0 unless the row says nightly (1.102.0-nightly
2026-11-25), mold 3.0.0, wild 0.11.0, GCC 16.2 as the linker driver. Every variant ran under `flock /tmp/claude-drive/bench.lock`. "Clean" deletes
the target directory first (2 runs). "Incremental" appends a comment to `apps/agent/src/lib.rs` and rebuilds (3 runs). CPU is user plus system
seconds of all child processes. Tests: `cargo test --lib -p lazysh-agent` after the build (306 expected).

| Variant | Clean wall | Clean CPU | Incremental wall | Incremental CPU | Peak RSS | Target | Unit tests |
| --- | --- | --- | --- | --- | --- | --- | --- |
| default (LLD), stable | 45.6, 45.4 s | 470.5, 466.8 s | 14.6, 14.1, 15.6 s | 157.7, 152.3, 160.4 s | 1121 MB | 11 GB | 306 pass |
| mold | 54.4, 57.4 s | 370.2, 370.2 s | 31.4, 35.0, 28.1 s | 27.2, 26.4, 26.2 s | 1087 MB (clean), 763 MB (incr.) | 11 GB | 306 pass |
| wild | 54.6, 54.2 s | 594.2, 596.3 s | 23.6, 23.7, 26.2 s | 293.5, 289.5, 293.0 s | 1072 MB | 11 GB | 306 pass |
| nightly (LLVM, LLD) | 36.3, 36.3 s | 378.8, 377.7 s | 7.9, 7.4, 8.2 s | 85.5, 85.0, 68.0 s | 1049 to 1075 MB | 3.7 GB | 306 pass |
| nightly + Cranelift | 39.4, 38.4 s | 356.4, 355.4 s | 9.0, 8.6, 8.5 s | 93.1, 91.4, 93.2 s | 968 MB | 4.0 GB | aborted (SIGABRT) |

Load average at the start of each run is in the raw log lines; the default's first run started at 4, the others between 6 and 66, and
the machine reached 100 to 200 during the mold runs because of processes outside the benchmark lock. A second, paired run alternated the
default and mold incremental builds inside one lock hold so both saw the same load:

| Paired run | Clean wall / CPU | Incremental wall (4 runs) | Incremental CPU (4 runs) |
| --- | --- | --- | --- |
| default (LLD) | 52.9 s / 497.4 s | 15.7, 19.8, 20.7, 18.2 s | 171.8, 169.9, 160.0, 166.0 s |
| mold | 62.9 s / 384.8 s | 21.4, 28.3, 27.0, 24.7 s | 26.6, 27.8, 26.9, 27.6 s |

Readings:

- **CPU time is stable and the comparison is clear.** mold needs 21 to 23 percent less CPU for a clean build and 83 percent less (about
  27 against about 165 CPU-seconds) for the incremental relink of 68 test binaries.
- **Wall time is not resolvable here.** In the paired run mold's wall time was higher while its CPU was a sixth of the default's,
  which is what a starved process looks like at load 60 to 190; the same shape appears in the clean builds. This page therefore
  claims no wall-clock gain for mold. On a quiet 24-core machine the relink difference should show in wall time; that was not
  observed.
- **wild** costs more CPU than the default in both modes and is not competitive in this setup.
- **Cranelift** compiles the crate in about the same CPU as the nightly LLVM backend (clean 356 against 378, incremental 92 against
  85), so on a test build whose time is dominated by dependencies and linking it buys nothing. The unit-test binary built with it aborts
  in `devices::idb::tests::input_runs_idb_ui_subcommands_with_point_arguments` (SIGABRT from a panic), where the same tests pass with
  LLVM. The cause was not investigated further. It would also need nightly in every place it is used.
- The nightly target directory is a third of the stable one (3.7 against 11 GB) for the same crate; that comes from the toolchain, not
  the backend, and is noted so nobody reads the Cranelift row's 4.0 GB as a backend saving.

The desktop application crate (`lazysh`, Tauri with Whisper, Parakeet and the rest, `cargo test --locked --no-run -p lazysh`, one clean run and three incremental runs
after touching `apps/client/src-tauri/src/lib.rs`, at a load of 4 to 19, so wall time is meaningful here) agrees:

| Variant | Clean wall / CPU | Incremental wall (3 runs) | Incremental CPU (3 runs) | Peak RSS | Target | Unit tests |
| --- | --- | --- | --- | --- | --- | --- |
| default (LLD) | 318.2 s / 1504.9 s | 14.6, 15.7, 15.3 s | 58.0, 61.1, 62.0 s | 3853 MB | 12 GB | 795 pass |
| mold | 255.5 s / 1249.2 s | 13.2, 13.0, 13.2 s | 16.6, 17.1, 17.0 s | 4219 MB (clean), 2256 MB (incr.) | 12 GB | 795 pass |

mold is 20 percent faster on the clean test build, 14 percent faster on the incremental one and uses 17 percent and 72 percent less CPU. Those are the gains
on this machine only; they do not change the decision below, because the cost is paid by every contributor and every job.

### Enable mold on your machine (opt-in)

Nothing in the repository selects mold. To use it for your own debug and test builds, install `mold` and add one of these
to your user-level `~/.cargo/config.toml` (Cargo concatenates `rustflags` arrays from every config file; a `RUSTFLAGS` environment variable
replaces them):

```toml
[target.x86_64-unknown-linux-gnu]
rustflags = ["-C", "link-arg=-fuse-ld=mold"]   # GCC 12.1 or newer, or Clang
```

or wrap a single command, which works with any compiler driver and needs no config: `mold -run cargo test`.
Both forms were checked on a sample crate: the binary's `.comment` section reports `mold 3.0.0` instead of `LLD`.

Keep this out of builds you publish. The user-level setting also applies to `cargo build --release` on your machine; released
artifacts come from CI, which does not read it, so the F-Droid recipe and every published artifact keep the default linker.

Why not the repository default or CI: it needs a new tool on every contributor's machine and an `apt-get install mold` on each hosted job (the
install is paid on every job, a clean agent build saves about 100 CPU-seconds, and a hosted runner has 4 vCPUs), and it does not apply to the macOS,
Windows, iOS or Android jobs. If a measured wall-clock gain on a hosted runner appears later, a CI trial belongs in its own change.

## moon task granularity and CI selection

Measured on the pull-request run 45856165676 (the one run among the latest 100 `checks` runs whose per-job timings were all
available) and on local replays.

| Finding | Number | Outcome |
| --- | --- | --- |
| The `client` job runs `client:test-e2e` (Playwright) on every pull request, whatever it changes | 2977 s of 52.3 minutes | [#2741](https://github.com/mihazs/lazysh/pull/2741): the three Playwright suites follow the `client` area of `native-changes.sh`; replay of the last 40 first-parent commits on `main` selects the client area for 28 and skips it for 12 |
| `agent` runs `check-rust` and then `lint` (clippy `--all-targets`, same features) | check then clippy 39.0, 39.8 s wall, 193.4, 196.3 CPU-s; clippy alone 23.4, 24.6 s wall, 158.5, 159.7 CPU-s on `lazysh-agent` | [#2748](https://github.com/mihazs/lazysh/pull/2748): `check-rust` left out of the `agent` job; `verdict-agent` still runs it on `main` |
| moon runs each Cargo verb once per crate | per-crate: 221.8 s wall, 999.9 CPU-s (17 GB); one cargo run per verb: 124.3 s, 832.8 CPU-s (16 GB) on the companion crates | [rejected](#rejected-after-evaluation) (the wall difference was measured under different load; the 17 percent CPU difference is the firm part) |
| `client-native:verify-native` depends on `^:test-rust`, `^:lint`, `^:format-check`, so `native-linux` re-runs the agent crate's checks that the `agent` job just ran | 62 tasks in the action graph for `client:build client-native:verify-native` | Left as is: `native-linux` builds on a different glibc baseline and is a required check of its own |
| Rust tasks are `cache: false` | by design (`.moon/tasks/cargo.yml`) | Left as is: their outputs are not declared and Cargo's own incremental cache (rust-cache in CI) does the work; moon's cache is restored only for the `client` job |
| Affected-area selection cost | `moon-areas.mjs` 0.63 s per path warm (1.14 s cold) | Negligible against the 1.4 minute mean of `changes` |
| Version pull requests | already select no native job ([#2299](https://github.com/mihazs/lazysh/pull/2299)) | Nothing to add |

Reproduce the replay: for each first-parent commit `c` of `main`, run `EVENT=pull_request BASE=c~1 HEAD=c sh .github/scripts/native-changes.sh` and read the
`client=` line.

## Android build

Step timings from run 45856165676 (one run; the jobs queued 25 to 131 minutes before starting, so shortening a job's run time shortens every dependent chain):

| Job | Dominant step |
| --- | --- |
| `native-android` (14.7 min) | `bun run build:android` (aarch64 debug APK) 683 s; two Gradle unit-test steps 45 s and 46 s |
| `native-android-terminal-core` (25.5 min) | arm64 debug app with the terminal core (compiled and linked, not run) 764 s; x86_64 app 441 s |
| `native-android-appium` (25.9 min) | x86_64 debug APK 638 s; instrumentation 779 s |
| `native-android-biometric`, `-zellij`, `-tmux` | one instrumentation step of 667 to 799 s, which includes the x86_64 build through `deps: [~:build-android-emulator]` |

- **ABIs.** Every build task passes one target (`--target aarch64` or `--target x86_64`), and the instrumented tasks pass
  `-PabiList=x86_64 -ParchList=x86_64 -PtargetList=x86_64 -x :app:rustBuildX86_64Debug`. A Gradle dry run of the unit-test invocation of `native-android`
  (`:tauri-plugin-lazysh-push:testDebugUnitTest :app:testUniversalDebugUnitTest :app:testUniversalReleaseUnitTest`) lists 250 tasks and none is a `rustBuild*` or JNI-merge task,
  so no test job compiles all four ABIs. Nothing to change.
- **Gradle settings.** `org.gradle.parallel` is commented out, the daemon heap is 2 GB and the configuration cache is on. Rerunning that unit-test invocation locally
  (warm dependency cache, three rounds each of `-Dorg.gradle.parallel=false` and `true`) took 2.8 to 3.2 s wall and 9 to 9.4 CPU-seconds in every round except the first (11.3 s, daemon and
  configuration cold). The tuning options cannot show a difference when the work is that small, and Gradle is under 100 s of the 14.7 minutes. Rejected.
- **The real cost is the Rust build of the APK** and the fact that about ten emulator jobs build the same x86_64 debug APK. Sharing one build was [rejected](#rejected-after-evaluation).
- **Waydroid and the x86_64 lane** consume the same APK as the emulator jobs (`docs/architecture/waydroid-lane.md`); no change.
- **R8 and minification** are release settings and were not touched.

## Rejected after evaluation

Evaluated 2026-11-27 and closed as not planned on 2026-11-29. Reopen on the condition named in each row.

| Option | Numbers | Why not | Reopen when |
| --- | --- | --- | --- |
| Consolidate the 62 agent integration test crates ([#2744](https://github.com/mihazs/lazysh/issues/2744)) | `cargo test -p lazysh-agent --no-run`: 470 CPU-s, of which 87 s is kernel time (linking), so at most 18 percent; the `agent` job's median is 236 s (30 runs), so at most about 20 s | 50 test files spawn processes and would need a one-by-one isolation review; 16 `--test` names in two workflows and the moon tasks would move together. The dev profile (11 to 6.1 GB target, 834 to 749 CPU-s) and opt-in mold already cut the same link cost. No consolidated build was run. | the `agent` job grows, or a quiet-machine measurement beats the 18 percent bound |
| One Cargo run per verb instead of one per crate ([#2759](https://github.com/mihazs/lazysh/issues/2759)) | companion crates: 999.9 to 832.8 CPU-s (-17 percent), about 15 to 25 s of the `agent` job's 236 s median | a pull request would compile all seven crates instead of the affected ones, and unified features can hide a crate-specific compile failure | a `native-linux` measurement on a quiet runner shows more than the 17 percent |
| One shared x86_64 emulator APK ([#2760](https://github.com/mihazs/lazysh/issues/2760)) | 30 runs: each of eight emulator jobs queues 40 to 58 minutes (up to 127) in parallel and then runs 11 to 36 minutes; sharing saves about 90 runner-minutes a run | consumers would queue again after the producer's own queue and 10-minute build, roughly doubling the critical path, and they need the earlier build's Gradle outputs, not only the APK | the hosted queue is under 10 minutes |

## CI jobs that ship nothing build without fat LTO ([#2768](https://github.com/mihazs/lazysh/issues/2768))

The workspace release profile (fat LTO, one codegen unit) is kept for everything that is published; see ADR 0007 and the release profile benchmark
([#2737](https://github.com/mihazs/lazysh/issues/2737)). Two CI jobs compile it only to run or inspect the result, so they set
`CARGO_PROFILE_RELEASE_LTO=false` and `CARGO_PROFILE_RELEASE_CODEGEN_UNITS=16` in the job or step environment (no `Cargo.toml` change):

| Job | Release-profile build | Decision | Reason |
| --- | --- | --- | --- |
| `native-linux`, step "Exercise owned companion transfer ..." | `lazysh-agent` and two examples, driven over SSH | **relax** | the cases check protocol and file effects; the 64 MiB acceptance limit of hook setup is still met (16.2 MiB) |
| `native-desktop` (main only; macOS and Windows) | `build:native`, the macOS `.app` bundle, the Windows NSIS installer | **relax** | the job lints localization files and installs, repairs and uninstalls the installer; nothing it builds is uploaded, and `release-artifacts.yml` builds what ships |
| `herdr-native` | the managed Herdr release build | keep | its digest is the receipt the later jobs check |
| `terminal-perf` | `perf_gate` in release mode | keep | it measures the shipped codegen |
| `companion-artifacts.yml`, `native-android-release-core`, release staging, F-Droid | published companion, release APKs | keep | they build or gate a published artifact and its size ceiling |
| `parakeet-runtime` `test-rust` (`cargo test --release`) | inference test | keep | a runtime-speed test of the model path, not a link-time cost |

Measured locally: `lazysh-agent` and the two examples (`cargo build --release --locked -p lazysh-agent --bin lazysh-agent --example owned_terminal_receiver
--example fake_android_sdk`), pinned to four CPUs (`taskset -c 0-3`, `CARGO_BUILD_JOBS=4`), rustc stable 1.99.0, dedicated target directories, under
`flock /tmp/claude-drive/bench.lock`, one sample per cell. "Warm" keeps the dependencies and touches `apps/agent/src/main.rs` and `lib.rs`, which is what a build
with a restored `rust-cache` pays. The load average (1, 5, 15 minutes) at the start of each run is in the third column; it is not controlled, so read the warm
rows (a 4.7 times difference) and not the cold ones (a 27 percent difference in wall time and 26 percent more CPU).

| Profile | Run | Load at start | Wall | CPU (user + system) | Peak RSS (largest process) | Target dir | `lazysh-agent` |
| --- | --- | --- | --- | --- | --- | --- | --- |
| fat LTO (current) | cold | 1.7, 0.8, 0.6 | 139 s | 305 s | 1101 MiB | 718 MiB | 13.9 MiB |
| fat LTO (current) | warm | 3.0, 2.0, 1.1 | 84 s | 88 s | 1101 MiB | | |
| `lto = false`, 16 units | cold | 4.1, 2.7, 1.4 | 102 s (-27 %) | 384 s (+26 %) | 961 MiB | 705 MiB | 16.2 MiB (+16 %) |
| `lto = false`, 16 units | warm | 7.1, 4.1, 2.1 | 18 s (-79 %) | 46 s (-48 %) | 923 MiB | | |

The non-LTO `lazysh-agent` starts and prints its help. The desktop crate was measured in the release profile benchmark (four CPUs, one to two samples each): a warm
rebuild 296 s with fat LTO against 66 s without, 579 and 611 s against 359 and 422 s cold, with a 9.6 percent larger binary.

Estimated saving per run, from the last runs of `checks.yml` (`gh api`, successful jobs) and the warm ratios above; the hosted runner was not exercised:

| Job | Step | Median now | Estimate after |
| --- | --- | --- | --- |
| `native-linux` (pull requests, n = 19) | "Exercise owned companion transfer ..." (138 to 321 s, includes 15 test cases) | 262 s | about 1 minute less (84 s to 18 s build on four CPUs) |
| `native-desktop` macOS (main, n = 6) | `build:native` 1015 s, then the `.app` bundle 444 s | 1459 s | 25 to 60 percent less of the Rust link-bound part, so roughly 6 to 15 minutes, unmeasured on macOS |
| `native-desktop` Windows (main, n = 3) | `build:native` 1167 s, then the NSIS installer 541 s | 1708 s | the same range, roughly 7 to 17 minutes, unmeasured on Windows |

The `native-desktop` second build (444 and 541 s) is large for a step that should hit the cache of the first: `tauri build --bundles ...` links the binary again, and under fat LTO
that link is the dominant cost, which is why the relaxed profile helps it most. Risks: the relaxed binaries are 10 to 17 percent larger and 1 to 7 percent slower, so a timing-sensitive
case in these two jobs would see it (none of the listed cases measures speed); the first run after the change recompiles the release dependencies once, because the profile is part of
their fingerprint, and `main` then saves the new cache.

Observed on `main` after [#2776](https://github.com/mihazs/lazysh/pull/2776) merged, median step times (samples in brackets). Cache state
and runner load varied, so these are observations, not a controlled pair: desktop steps fell, the Linux step did not.

| Step | Before | After |
| --- | --- | --- |
| Linux owned companion Cargo build | 172 s (5) | 187 s (3) |
| Linux owned companion transfer step, with tests | 226 s (5) | 252 s (3) |
| macOS native build | 865.5 s (8) | 538.5 s (8) |
| macOS package and localization validation | 469.5 s (8) | 214 s (8) |
| Windows native build | 1132 s (8) | 903 s (8) |
| Windows NSIS packaging | 536.5 s (8) | 218 s (7) |

## Limits of these numbers

- One machine (24 threads, 31 GB), shared with other sessions: wall times are affected by load, which is why CPU time is the primary metric and the load average is
  recorded with each run. Wall-clock claims are made only where the result is large against that noise.
- The full linker matrix is one link-heavy crate (`lazysh-agent`); the desktop crate was measured for the default linker and mold only (wild and Cranelift were already rejected on the agent crate).
- CI changes were validated by running the classifier and the moon graph locally and by the existing workflow tests; the hosted runner was not exercised.
- Android timings come from one hosted run; no emulator or device was run locally for this page.
