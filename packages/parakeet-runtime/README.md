# Parakeet runtime

Internal, synchronous CPU inference support for issue #13. The Linux x86_64 and Windows x86_64 clients and the Google build of the Android client (`arm64-v8a`, and `x86_64` for the owned emulator) integrate this package through their [owned local model manager](../../docs/voice-parakeet.md); other client platforms and the F-Droid build report Parakeet unavailable. This runtime package itself makes no provider requests and never downloads a speech model.

`VerifiedBundle::read_in(reader, private_parent)` accepts only the exact pinned Parakeet TDT 0.6B v3 INT8 catalog archive described in [PROVENANCE.md](PROVENANCE.md). It streams at most the expected compressed size plus one byte into an owned private file, checks the fixed SHA-256 before decompression, and extracts only five fixed files (the encoder keeps its weights in `encoder.int8.weights`, beside the graph). There is no arbitrary-directory, arbitrary-ONNX, caller-selected digest, or unchecked model constructor. A private snapshot avoids changing the input between verification and extraction.

Preparation needs roughly 1.1 GiB of temporary disk space: the compressed snapshot and extracted files coexist briefly. The extracted `TempDir` belongs to the reusable `VerifiedBundle`, then to its `Recognizer`; transcription does not re-extract the archive. Dropping the recognizer destroys its native model before deleting the files. No model files are shipped here.

Storage validation runs before consuming model bytes. On Linux/Android, `private_parent` must already exist, belong to the effective user, and have no group/other permission bits (normally mode 0700). It is canonicalized once; only that canonical path is subsequently used. A root-to-leaf `symlink_metadata` walk rejects non-directories, changed symlinks, untrusted owners and untrusted write access. Sticky shared temporary directories may be ancestors when the next child's trusted ownership prevents replacement, but cannot themselves be the private parent. The extracted directory explicitly uses mode 0700 and files use 0600. Android additionally trusts only platform root/system (UID/GID 0/1000) and the app's own group, not other application IDs. macOS adds a descriptor walk using `openat` with `O_NOFOLLOW` and a native Darwin ACL check, rather than treating mode bits as the complete security boundary. Each opened directory is checked for trusted ownership, local ownership-enforcing storage and actual extended ACL grants. Delete, security, owner, attribute and unknown ALLOW grants are rejected even when masked by mode 0700 or marked inherit-only. Read/search and create-only ancestor grants do not by themselves permit replacement of an existing trusted child; private parent and newly created objects admit no nonzero ALLOW grants. ACL DENY entries only restrict access and are retained. Unreadable or unsupported security information fails closed. This conservative policy may reject custom ACLs granting even the owner additional access.

The private parent is checked before creating any child, preventing an inherited unsafe grant from exposing the model during a later cleanup window. Created directories and file descriptors are checked again. Retaining a descriptor does not itself prevent a UNIX directory rename; the trusted ancestry and ACL checks establish the path-reopening boundary used by the unchanged sherpa API.

iOS model preparation still fails closed pending its own native storage implementation and acceptance. On Windows, `private_parent` is canonicalized without a verbatim prefix and checked through `lazysh_common::windows_acl`: every directory above it must be owned by the current user, the administrators or the system and must not let another account delete, rename or re-protect it (others may add entries beside the existing ones, as on a drive root; the volume root itself is not read), and the parent must grant no other account any access. The extracted directory and each file are read back the same way, as private, right after they are created and before any model byte is written to them. A symbolic link, a junction or any other reparse point is refused. The decision is a pure function tested on every platform; the Windows reader and the decisions on real folders and `icacls` grants run in the hosted Windows desktop job. macOS native ACL fixtures and the pinned native runtime must pass on macOS CI before accepting that platform; a Linux source check is not macOS execution.

Safe iOS model storage remains an explicit issue #13 acceptance requirement before that client path can be enabled, not a permanent platform exclusion. Platform validation may use retained verified descriptors/native handles instead of reopening mutable names; that alternative has not been implemented or tested here.

`Recognizer::new(bundle)` creates an exclusively owned CPU recognizer; `transcribe(&mut self, samples)` accepts finite normalized mono 16 kHz PCM lasting 0.1–30 seconds and returns at most 64 KiB of UTF-8 text. Parakeet v3 detects language automatically. There is no forced-language or translation parameter. The native provider is fixed to CPU, greedy decoding and two threads per ONNX session; that is not a process-wide thread-count guarantee.

The C++17 shim owns native models, streams and returned JSON, catches exceptions before Rust FFI, and copies bounded text into caller-owned storage. It uses the public JSON result API instead of the full token snapshot API, which has partial-allocation exception leaks in this pinned source. The shim itself logs no audio, transcript, or exception text. Upstream error diagnostics can still write to stderr/platform logs, and native fatal exits are not C++ exceptions.

## Cancellation and client integration

Calls are synchronous and cannot be interrupted through this API. A client may immediately cancel **delivery** of a result while its native worker continues. The client must keep the worker, recognizer, input and capacity lease alive until the call returns; it must not destroy the model, release its permit, delete files, or start replacement inference early. App lock/session generations must discard stale results. The UI should distinguish cancellation from work that is still finishing. This package does not call `RunOptionsSetTerminate` or promise a CPU/RAM cancellation deadline.

The Linux client manager builds on the merged resume-lock prerequisite. It reuses audio bounds, explicit model-download consent, cancellation IDs, output limits and editable draft/staging flows. Whisper's 160 MiB limit remains separate. No arbitrary model import or automatic cloud fallback is permitted through this package.

## Build and checks

The build uses pinned official sherpa-onnx source/CMake with CPU static dependencies. It extracts only native build inputs, excluding upstream scripts and their absolute symlink. It downloads source/runtime dependencies, not model weights. `LAZYSH_PARAKEET_SOURCE_ARCHIVE` may point to a predownloaded source archive, but its fixed checksum is always checked. On Linux x86_64 and Android arm64, `LAZYSH_PARAKEET_ORT_ARCHIVE` may likewise point to a predownloaded copy of the upstream-pinned static ONNX Runtime archive: the build refuses a checksum mismatch or a changed upstream pin, then uses that copy instead of downloading it. CI provides it through `.github/actions/parakeet-onnxruntime`. See provenance for the initial Linux proof and cross-platform limits.

On Linux, the ORT archive uses Rust's `static:-bundle` linkage so it retains its filename at the final link instead of being copied into the Rust rlib. Rust rlib consumers inherit that named dependency; non-Rust consumers of a Linux `staticlib` must explicitly link the ORT archive themselves because it is not packed into the staticlib. A final executable that also links system protobuf must use `-Wl,--exclude-libs,libonnxruntime.a` to prevent ORT's private protobuf symbols from preempting that shared library. The client's optional `parakeet-acceptance` feature applies this exact-archive rule; the standalone package does not link system protobuf. On Windows (MSVC, x86_64) the pinned static ORT archive is the dynamic-CRT release build named in [PROVENANCE.md](PROVENANCE.md), which the pinned sherpa-onnx recipe downloads and verifies; its single `onnxruntime.lib` is hundreds of MiB, so it is linked with `static:-bundle` too instead of being copied into every rlib and staticlib, and the libraries it references (`advapi32`, `setupapi`, `dbghelp` and the like) are named in `build.rs`. This does not alter the pinned architecture-specific C++ ABI or Apple link flags. See [combined client acceptance](../../docs/voice-native-interop.md) for the reproduced shutdown failure and validation scope.

From the repository root:

```sh
cargo test -p lazysh-parakeet-runtime --locked
cargo clippy -p lazysh-parakeet-runtime --all-targets --locked -- -D warnings
bunx moon run parakeet-runtime:test-parakeet-native
```

On macOS, Cargo also builds a standard CTest fixture that exercises real filesystem ACL creation/retrieval, mode-masked grants, inheritance, safe deny entries, private file handles and create-only ancestor classification without loading a model. The macOS CI task separately builds and links the pinned runtime and exercises its version check.

Cargo's desktop native integration test builds the fake-C-API exception/ownership fixture plus a real no-model ORT environment/regex fixture. Linux additionally asserts the pinned architecture's libstdc++ ABI. Android/iOS builds do not execute host CTest. Rust fixtures test the sealed archive boundary using small generated non-model payloads. No custom test runner or scripts directory is used. The hosted Windows desktop job runs the same two fixtures against the MSVC build; macOS execution of the ORT startup fixture remains pending CI.

## Explicit Linux speech acceptance

The ignored Cargo integration test uses the small [licensed public LibriSpeech fixture](tests/fixtures/librispeech/README.md), with a fixed WAV hash and independent 17-word corpus reference. It prepares the actual fixed catalog archive, loads one real recognizer, requires normalized word error rate <= 0.10 (chosen before inference), checks ten identical outputs using the same recognizer, and verifies that its model directory disappears after native destruction. It reports phase timings, `getrusage` process peak RSS and Linux `/proc/self/status` current RSS without an invented allocator-dependent RAM cap.

Explicitly supply the manually downloaded, hash-pinned archive; these tasks never download weights, and a missing environment variable fails rather than silently skipping:

```sh
LAZYSH_PARAKEET_TEST_ARCHIVE=/private/cache/parakeet-v3-int8.tar.bz2 \
  bunx moon run parakeet-runtime:test-parakeet-inference
LAZYSH_PARAKEET_TEST_ARCHIVE=/private/cache/parakeet-v3-int8.tar.bz2 \
  bunx moon run parakeet-runtime:test-parakeet-inference-release
```

Both tasks disable moon caching. Normal `test:rust` runs the inexpensive WAV/provenance and metric fixtures but leaves real inference ignored; normal CI exercises actual ORT startup without a model.

### Observed desktop results

On 2026-10-25, both profiles passed the unchanged reference/threshold and all ten calls returned `mister Quilter is the apostle of the middle classes, and we are glad to welcome his gospel.` Normalized word error rate was zero. Host: Linux x86_64, AMD Ryzen 9 5900X (24 logical CPUs), GCC 16.2.1. Native CMake code was Release in both runs; the Rust preparation pipeline used the indicated Cargo profile. CPU is fixed with two threads per ONNX session, not a process-wide two-thread guarantee.

| Cargo profile | Prepare archive (s) | Load model (s) | First inference (ms) | Second inference (ms) | Calls 3–10 (ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Debug | 98.124445 | 1.706526 | 391.114 | 389.813 | 381.141–382.922 |
| Release | 26.307601 | 1.667505 | 404.338 | 389.054 | 380.740–382.168 |

| Cargo profile | Process peak after ten calls (KiB) | Current RSS, calls 2–10 (KiB) | Current RSS after model drop (KiB) |
| --- | ---: | ---: | ---: |
| Debug | 1,091,640 | 1,092,992 | 651,916 |
| Release | 1,048,308 | 1,049,424 | 651,472 |

Current RSS stayed at the listed value through calls 2–10, so this bounded run showed a plateau rather than continued per-call growth. After destruction the files were removed, but RSS did **not** return to baseline: allocator/runtime retention remains visible. This does not prove leak freedom, a strict RAM cap, or immediate OS memory release. `getrusage` and `/proc` are independently sampled approximate kernel counters and can differ slightly; the fixture does not impose agreement between them.

These are observations from one shared desktop host, not controlled device benchmarks or latency guarantees. Preparation includes private spooling, hashes and decompression of the already downloaded archive, without network access. OS caches/frequency were not controlled. The release preparation cost remains substantial; the Linux client manager retains/reuses its recognizer rather than re-extracting for each dictation. Long-lived use, model replacement and mobile memory/battery acceptance remain separate work.

The first actual attempt exposed a native invalid-free abort before model loading. The Linux static ABI fix and a reproduced-red/then-green no-model regression are documented in [PROVENANCE.md](PROVENANCE.md). This is not a model-quality or acceptance-threshold workaround. Combined Linux client C++/Whisper initialization, inference and clean process exit were subsequently exercised in [native interop acceptance](../../docs/voice-native-interop.md).

### Observed Android emulator results

On 2026-11-14 the same ignored test ran as a native `x86_64-linux-android` executable (NDK 29.0.14206865, API 24, Cargo `--release`, native code Release) through `adb shell` on the owned Waydroid guest (Android 13, x86_64, sharing the 24-thread AMD Ryzen 9 5900X host with other jobs), with the pinned archive and `libc++_shared.so` pushed next to it. Normalized word error rate was zero and all ten calls returned `mister Quilter is the apostle of the middle classes, and we are glad to welcome his gospel.`

| Prepare archive (s) | Load model (s) | First inference (ms) | Second inference (ms) | Calls 3–10 (ms) |
| ---: | ---: | ---: | ---: | ---: |
| 31.745 | 2.717 | 460.856 | 436.527 | 417.968–438.963 |

| Process peak after load (KiB) | Process peak after ten calls (KiB) | Current RSS, calls 2–10 (KiB) | Current RSS after model drop (KiB) |
| ---: | ---: | ---: | ---: |
| 727,104 | 825,768 | 827,012–827,020 | 53,504 |

Bionic returned the memory after destruction (53 MiB against 636 MiB retained on the glibc host), which answers the retained-memory question of #13 for this libc only; it says nothing about a phone. This is an emulator on a desktop CPU: it is not a phone-class latency, memory, thermal or battery measurement, and no 16 KiB-page or API 35 device was run. The ELF load segments of the x86_64 client library are 16 KiB aligned.

Real archive layout and the one English acceptance sample have now been exercised on Linux x64. General/multilingual accuracy, repeated model replacement, cancellation-drain latency, thermals, battery cost, macOS loading, Windows accuracy beyond the same one English sample (the Windows client manager case transcribes it twice at zero word error rate on the hosted runner), Android API 24/16 KiB compatibility and iOS device/simulator acceptance remain pending. A single desktop fixture does not establish those claims. iOS model preparation remains fail-closed; Windows model preparation uses the owner and ACL checks above; macOS uses the native storage guard above but actual model loading remains unverified. The Linux x86_64 client now has an explicitly requested model download and owned worker integration; the runtime package still performs no downloads itself.
