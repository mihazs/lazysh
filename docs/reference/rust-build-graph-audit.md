# Rust build graph audit

Audit of what the Rust workspace's dependency graph costs to compile, run for epic [#2736](https://github.com/mihazs/lazysh/issues/2736) by [#2738](https://github.com/mihazs/lazysh/issues/2738). Every number below was measured on one machine (24 threads, shared with other build jobs) from a clean target directory with `cargo build --timings`, commit `dd8397c8` unless a row says otherwise. Production behaviour, release profiles and the supply-chain gates are out of scope and unchanged.

## How the numbers were taken

- One timing-sensitive run at a time, serialised with `flock`, each in its own `CARGO_TARGET_DIR`, run as `cargo test -p <package> --no-run --locked --timings` (debug profile, `cargo` 1.99.0).
- CPU time and peak RSS come from the run's cgroup (`cpu.stat` user plus system, `memory.peak`). Unit counts and per-unit durations come from the `--timings` report.
- **Wall time is not comparable between runs**: the machine carried other jobs, and the load average is recorded with every result. Compare CPU time, unit counts and target size; use wall time only as a magnitude.

| Run | Load before | Wall | CPU (user + system) | Peak RSS | Target dir | Units |
| --- | --- | --- | --- | --- | --- | --- |
| `lazysh-agent` tests, clean | 20.8 | 46.5 s | 383.6 + 86.7 = 470 s | 9.7 GB | 11 GB | 431 |
| `lazysh` lib tests, clean (before) | 26.2 | 208.4 s | 1,048.3 + 138.5 = 1,187 s | 6.0 GB | 7.4 GB | 888 |
| `lazysh` lib tests, clean (after finding 1) | 9.9 | 206.1 s | 981.7 + 136.9 = 1,119 s | 5.8 GB | 7.3 GB | 881 |

## Findings

| # | Finding | Measured cost | Decision |
| --- | --- | --- | --- |
| 1 | The client's dev-dependency `tokio-rustls = "0.26"` kept its default `aws_lc_rs` feature, so `aws-lc-rs`, `aws-lc-sys` (a C and assembly build) and `jobserver` were compiled for tests only. Production already uses `ring` everywhere. | `aws-lc-sys` build script 25.9 CPU-s plus about 3 CPU-s of Rust units: 68 CPU-s (5.8 %) and 7 units less in the clean `lazysh` lib test build; 3 packages and 38 lock lines removed. Wall time did not move (206 vs 208 s), because the critical path is finding 2. | **Done.** `tokio-rustls` takes `ring` and `tls12` like the other crates, and the test TLS front uses the `ring` provider. The 14 `share::` tests that drive it pass. No production graph changes (`cargo tree -e normal,build` never contained `aws-lc`). Fewer C toolchain steps also helps the F-Droid from-source recipe. |
| 2 | The critical path of the client's lib tests is native code, not Rust: the `lazysh-parakeet-runtime` build script (CMake, sherpa-onnx) runs 129 s and `lazysh_lib` cannot start until it finishes, then compiles for 57 s. Whisper's build script is another 35.5 s, `lazysh-mosh-transport` (OpenSSL) 10 s, SQLite 9 s. | 98 build-script runs total 218 CPU-s of 961; 129 s of the 208 s wall time is one script. | **Not changed here.** Skipping Parakeet and Whisper in dev and test builds is the lightweight-features work of [#2740](https://github.com/mihazs/lazysh/issues/2740); caching the C builds is [#2742](https://github.com/mihazs/lazysh/issues/2742). |
| 3 | Duplicate crate versions: 55 extra versions in the client test build, 27 in the agent test build. | 36.8 CPU-s of 961 (3.8 %) and 16.8 of 518 (3.2 %). Largest: `syn` 1/2/3 (6.3), `toml_edit` 0.19/0.20/0.25 (6.1), `num-bigint` (2.2), `toml` (2.0), `nix` 0.28/0.31 (2.0), `winnow` (1.9). | **Not changed.** Almost all are owned upstream: `syn` 1, `toml_edit` 0.19/0.20, `toml` 0.8, `winnow` 0.5, `heck` 0.4 and `proc-macro-crate` 1/2 come from gtk-rs 0.18 through `tauri`/`wry`; the two RustCrypto generations (`digest`, `sha2`, `rand_core`, `der`, `curve25519-dalek`, ...) split `russh` 0.64 and `ai-usagebar-core` (new) from `age` 0.11, `web-push`, `jwt-simple` and `keyring` (old); `fluent`/`i18n-embed` bring `thiserror` 1 and `toml` 0.5. No compatible bump removes them. The one in-repo cause, `nix` 0.28 in `packages/portable-pty-vendor` (2.0 CPU-s), is not worth touching vendored PTY code for. Revisit when `age`, `web-push` and gtk-rs release on the new generation. |
| 4 | Unused direct dependencies. `cargo machete --with-metadata` and `-W unused-crate-dependencies` over every lib and bin (no `cfg` target the host cannot build). | The only real hits are four dev-dependencies of `lazysh-agent`: `hyper-util`, `rcgen`, `rustls`, `tokio-rustls`. Removing them changes no compiled unit, because `lazysh-companion-release/test-support` enables the same crates. The other `machete` reports (`tauri-plugin`, `tauri-build`, `cc`, `cmake`, `openssl-src`, `pkg-config`, `sha2` in build scripts) are false positives: they are used from `build.rs` or from `#[path]` modules. | **Not changed.** Removing them is manifest hygiene with zero build-cost change, so it does not meet this audit's bar; the audit lists them so a later cleanup does not claim a speed-up. |
| 5 | Feature unification. Checked the heavy shared crates (`tauri`, `tokio`, `reqwest`, `image`, `russh`, `age`, `whisper-rs`, `rusqlite`) with `cargo tree -e features -i`. | `reqwest`, `russh`, `image`, `age` and `whisper-rs` already use `default-features = false`. `moxcms` (8.6 CPU-s) is a mandatory dependency of `image`. `tauri` default features (`compression`, `wry`, `x11`, `dynamic-acl`) are product features: dropping `compression` would grow the embedded assets. | **Rejected**, nothing to trim without a behaviour or size change. |
| 6 | The client library is built as `staticlib`, `cdylib` and `rlib` (needed by Android and iOS). | A rebuild of the lib after a touch takes 28.6 and 29.2 s with all three types (48 CPU-s, 5.9 GB peak RSS) and 27.7 and 26.2 s as `rlib` only (41 CPU-s, 2.5 GB). The three artifacts are 1.47 GB (`.a`), 443 MB (`.so`) and 337 MB (`.rlib`). | **Rejected.** Saves about 2 s wall and 1.8 GB of disk per profile, and `crate-type` cannot be conditional on the target, so it would need a per-platform manifest. `cargo test` and `cargo check` already build neither. |
| 7 | One 99,403-line client crate. Only 25,160 lines (25 %) are in files that never mention `tauri`. | `lazysh_lib` tests are 57.4 s of rustc after the whole Tauri stack (156 CPU-s of 961) is built; the plain `lazysh-agent` crate needs 263 packages against 822. | **Follow-up** [#2743](https://github.com/mihazs/lazysh/issues/2743): extract the multiplexer, herdr, zellij and tmux protocol code (about 8,500 lines, 18 `tauri` mentions) into a plain crate first. Not done here: it is a refactor across `ssh.rs`-sized modules, not a mechanical cut. |
| 8 | The agent has 62 integration test binaries. | 62 test units are 283 CPU-s of 518 (55 %); each links a 100 to 200 MB debug executable (87 s of the 470 CPU-s is kernel time). | **Rejected** ([#2744](https://github.com/mihazs/lazysh/issues/2744)): at most 18 percent of this build's CPU, for a change to test isolation and to the test names CI lists ([numbers](linkers-moon-and-android-build-measurements.md#rejected-after-evaluation)). |
| 9 | `cargo deny` and `cargo audit`. | No `deny.toml` or audit step exists in the repository, so there is no gate to protect. Finding 1 removes three packages and adds none; licences and advisories can only shrink. | Recorded for the record. |

## Extracting the multiplexer logic ([#2743](https://github.com/mihazs/lazysh/issues/2743))

The cut line in finding 7 was wrong: `multiplexer.rs`, `herdr.rs`, `zellij.rs` and `tmux_chat.rs` barely mention `tauri`, but each depends on client-internal types (`SshError`, `quote`, `Cmd`, `Host`, `AccessLease`, `LocalState`). The extraction therefore runs in three slices, each a pull request from `main`:

| Slice | Content | State |
| --- | --- | --- |
| 1 | `packages/host-base` (`lazysh-host-base`, depends on `serde` only): `SshError`, `ConnectReason`, `Result`, `quote` and the native-built `Cmd`. The client re-exports them, so no call site changes except `Cmd::exec_ssh`, now `host::exec_ssh(&cmd, ...)`. | Done |
| 2a | `packages/access-lease` (`lazysh-access-lease`): `AccessState`, `AccessLease`, `Guarded` and `GuardedError`, split out of `tauri-plugin-lazysh-vault`. Their Tauri `CommandArg` and `IpcResponse` impls sit behind the crate's `tauri` feature, which the vault plugin enables; the plugin re-exports the crate as `access` and manages the shared `AccessState` at setup. `lazysh-host-base` gains the `CmdExec` trait, implemented by the SSH `Session` and the local host, so logic generic over a host builds on the base alone. | Done |
| 2b | `packages/multiplexer-protocol` (`lazysh-multiplexer-protocol`, depends on `lazysh-host-base`, `lazysh-common` and `serde`): `tmux_server` (`Binary`, `TmuxServer`), `tmux` (`MultiplexerKind`, `parse_tree`, the tool support table, `action_cmd`, the server-identity fence, `history_command`), `herdr` (snapshot parser, `HerdrAction`, `action_command`, exact-target rules) and `zellij` (`ZellijAction`, tab, pane and client parsers), each with its pure tests. The client re-exports them; the host calls, discovery scripts, Tauri commands and tests on the host harness stay in the client. | Done |
| 3 | Measurements and dependency graph, below. The glue (host calls, discovery scripts, Tauri commands) stays in the client. The moon graph picks the three crates up from their Cargo path dependencies, so [moon-tasks.md](moon-tasks.md) needs no change; `tests/moon-graph.test.ts` passes. | Done |

Slices 1 and 2a move no compile time yet: they create the Tauri-free base the later slices build on. `cargo tree -p lazysh-host-base -e normal,build` lists 24 lines and no `tauri`, `wry`, `webkit2gtk` or `gtk` (`serde`, `tokio` with its sync, macros, rt and time features, and `uuid`).

### Before and after

Clean `cargo test --no-run --locked --timings` builds on one machine, one after another, before (`db30830e`, the parent of slice 2b, the only slice that moved code with tests) and after (`71acd31a`, slice 2b). CPU and peak RSS come from the run's cgroup, wall from cargo's `Finished` line.

| Run | Commit | Load before | Wall | CPU (user + system) | Peak RSS | Target dir | Units |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `lazysh` lib tests, before | `db30830e` | 7.9 | 224 s | 1,251 + 118 = 1,370 s | 6.2 GB | 5.5 GB | 914 |
| `lazysh` lib tests, after | `71acd31a` | 25.3 | 197 s | 1,185 + 105 = 1,290 s | 5.6 GB | 5.5 GB | 915 |
| `lazysh-multiplexer-protocol` tests, after | `71acd31a` | 13.9 | 4.7 s | 16.5 + 2.9 = 19.4 s | 1.1 GB | 226 MB | 58 |

- The client's test build is essentially unchanged: one unit more, and the CPU and wall differences are single runs on a shared machine under different loads, so they are not claimed as a speed-up.
- The gain is for work on the pure protocol code: its tests build with 58 units instead of 914, about 1.4 % of the CPU time.
- `cargo tree -p lazysh-multiplexer-protocol -e normal,build,dev` lists no `tauri`, `wry`, `webkit2gtk` or `gtk`.
- On `main` at `fa49c0f9` the crate's 43 tests pass, and `cargo test -p lazysh --lib` passes (1,046 passed, 132 ignored).

## Effect on the shipped binary

Measured 2026-12-24 for the epic's last criterion, "release artifacts keep their runtime performance and startup budgets". Slice 2b is the only build-cost change that moved code a release compiles. Release desktop builds (`cargo build --release --locked -p lazysh --features tauri/custom-protocol`, fat LTO, stub frontend `dist`, Linux x86_64) of `db30830e` (before) and `71acd31a` (after), then 8 interleaved launches each with [`desktopRuntime.ts`](../../tests/support/desktopRuntime.ts)'s sampler on a private Xvfb, 15 s idle window, host load 11 to 36. Medians (min to max):

| Build | Binary | `coldStartMs` | `settledMs` | `startupCpuSeconds` | `idleCpuPercent` | `peakRssMiB` |
| --- | --- | --- | --- | --- | --- | --- |
| before | 60,315,640 B | 640 (423 to 902) | 4925 (4610 to 5186) | 0.48 (0.34 to 0.58) | 0.07 (0.00 to 0.07) | 422 (413 to 424) |
| after | 60,354,424 B (+0.06 %) | 499 (360 to 944) | 4679 (4533 to 5451) | 0.40 (0.32 to 0.61) | 0.03 (0.00 to 0.07) | 420 (414 to 424) |

The ranges overlap on every metric, so this shows no regression, not a gain. The empty start page does not exercise the moved parsers. The other build-cost changes do not reach a release: the release profile is unchanged ([ADR 0007](../architecture/adr-0007-keep-fat-lto-release-profile.md)), the dev profile does not apply, and `cargo tree -p lazysh -e normal,build --target all` lists the same 729 packages before and after the lightweight-build feature ([#2764](https://github.com/mihazs/lazysh/pull/2764)). Package size ceilings are checked on every release (v2.60.1 published with all 18 assets). Windows, Android and macOS were measured afterwards, [below](#windows-android-and-macos).

### Windows, Android and macOS

Measured 2026-12-30 on GitHub-hosted runners: `db30830e` (before) and `71acd31a` (after), built from source with the release profile, then 8 interleaved launches each on one runner, after one discarded warm-up launch per build and each from an empty profile. The builds come from [run 52741114338](https://github.com/mihazs/lazysh/actions/runs/52741114338) (workflow and sampler at [58813853](https://github.com/mihazs/lazysh/commit/58813853b1523e3a1e469af311a9cd8705000870)), which also holds the Windows and first Android launches. The macOS and second Android launches reuse those builds in [run 52779254614](https://github.com/mihazs/lazysh/actions/runs/52779254614) ([4ec53028](https://github.com/mihazs/lazysh/commit/4ec53028fcc376ca655b3af66e9620acb5c17919)).

| Platform | Build recipe and runner |
| --- | --- |
| Windows | `tauri build --no-bundle --features native-terminal` (no bundled companion or installer), `windows-2025`, 4 cores |
| Android | Google release APK, `parakeet-android,native-terminal`, x86_64 instead of the published arm64, API 36 emulator (SwiftShader) on `ubuntu-24.04` |
| macOS | ad-hoc signed `.app`, default features (no native terminal), `macos-15` arm64, 3 cores; no macOS package is published |

`coldStartMs` ends at the first window at least 360 px wide (Windows), the first on-screen window (macOS) or `am start -W`'s `TotalTime` (Android). `settledMs` ends once the app's processes stay under 5 % of one core for three one-second samples. These samplers differ from the Linux one, so compare before with after, not platforms with each other. Medians (min to max):

| Build | Binary or APK | `coldStartMs` | `settledMs` | `startupCpuSeconds` | `idleCpuPercent` | `peakRssMiB` |
| --- | --- | --- | --- | --- | --- | --- |
| Windows, before | 59,012,096 B | 43 (43 to 43) | 5064 (5061 to 7072) | 1.36 (1.27 to 1.55) | 0.10 (0.00 to 0.10) | 367 (364 to 372) |
| Windows, after | 59,031,040 B (+0.03 %) | 43 (43 to 43) | 5063 (5061 to 7070) | 1.33 (1.19 to 1.45) | 0.21 (0.00 to 0.31) | 367 (364 to 368) |
| Android, run 1, before | 74,041,346 B | 946 (774 to 1098) | 9411 (9229 to 10397) | 6.82 (5.35 to 7.96) | 0.03 (0.00 to 0.13) | 549 (548 to 550) |
| Android, run 1, after | 74,086,402 B (+0.06 %) | 852 (689 to 1048) | 9374 (9051 to 10577) | 7.53 (7.06 to 8.26) | 0.07 (0.00 to 0.13) | 550 (549 to 550) |
| Android, run 2, before | 74,041,346 B | 554 (465 to 654) | 9013 (8824 to 10068) | 7.62 (5.73 to 9.06) | 0.07 (0.00 to 0.13) | 548 (546 to 549) |
| Android, run 2, after | 74,086,402 B (+0.06 %) | 525 (485 to 632) | 9489 (8824 to 10008) | 7.97 (6.16 to 8.96) | 0.07 (0.00 to 0.13) | 548 (547 to 549) |
| macOS, before | 25,863,504 B | 498 (385 to 868) | 6802 (5964 to 7602) | 2.70 (2.39 to 3.63) | 0.45 (0.13 to 2.06) | 232 (226 to 314) |
| macOS, after | 25,880,080 B (+0.06 %) | 565 (390 to 704) | 7028 (6025 to 11301) | 2.91 (2.47 to 3.60) | 0.28 (0.11 to 0.65) | 230 (227 to 308) |

The ranges of before and after overlap on every metric of every platform, so no startup regression shows, and no gain is claimed. Binaries and APKs grew by less than 0.1 %. The widest gap, Android `startupCpuSeconds` in the first run (+10 % median), shrank to +5 % in the second, inside a spread of about 3 s on the same APKs.

## Not measured

- iOS startup, and startup on physical Android, Windows or macOS hardware.
- Windows, macOS, Android and iOS graphs: only the host (Linux x86_64) graph was built for the audit. Their target-specific dependencies were checked with `cargo tree` only.
- LTO and codegen units: they belong to [#2737](https://github.com/mihazs/lazysh/issues/2737).
- Warm and incremental rebuilds, except finding 6.

## Reproduce

```sh
export CARGO_TARGET_DIR=/path/to/a/private/target
cargo test -p lazysh-agent --no-run --locked --timings
cargo test -p lazysh --lib --no-run --locked --timings
# per-unit data: the UNIT_DATA array in $CARGO_TARGET_DIR/cargo-timings/cargo-timing.html
cargo tree -p lazysh -e normal,build,dev -d            # duplicates
cargo tree -p lazysh -e features -i <crate>            # who enables which feature
RUSTC_WORKSPACE_WRAPPER=<script that adds -W unused-crate-dependencies> cargo check --workspace --lib --bins
```
