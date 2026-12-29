# Source, artifact and license provenance

Inspected 2026-10-25. lazysh-owned integration code uses the workspace GPL-3.0-or-later license. Upstream source, runtime libraries, Unicode data and model weights retain their original terms; the GPL license does not replace them.

## Native source

- Upstream: [sherpa-onnx 2.0.0](https://github.com/k2-fsa/sherpa-onnx/tree/8abb7c8f87eae85b2e75f9a4115236c978980add), commit `8abb7c8f87eae85b2e75f9a4115236c978980add`.
- [Source archive](https://codeload.github.com/k2-fsa/sherpa-onnx/tar.gz/8abb7c8f87eae85b2e75f9a4115236c978980add): 11,883,245 bytes; observed SHA-256 `a5a7aac23fdc35fc4caf12e5a8ba63dc425ddb414904640bf13c4e7f38c3632b`. This is a checked download identity, not a publisher signature.
- Only root `CMakeLists.txt`/`LICENSE`, `cmake/`, `sherpa-onnx/` and `toolchains/` are extracted. Upstream build sources are unchanged. Upstream scripts include an absolute symlink; they are excluded, not extracted with relaxed safety settings.
- Official [C API](https://github.com/k2-fsa/sherpa-onnx/blob/8abb7c8f87eae85b2e75f9a4115236c978980add/sherpa-onnx/c-api/c-api.h), [Parakeet example](https://github.com/k2-fsa/sherpa-onnx/blob/8abb7c8f87eae85b2e75f9a4115236c978980add/c-api-examples/nemo-parakeet-c-api.c), and [implementation](https://github.com/k2-fsa/sherpa-onnx/blob/8abb7c8f87eae85b2e75f9a4115236c978980add/sherpa-onnx/c-api/c-api.cc).

The disabled CMake features are Python/JNI, binaries/examples, PortAudio, websocket, TTS, diarization and optional accelerator providers. This remains the broad upstream ASR core; it is not a bespoke Parakeet-only fork. Static link inputs follow the upstream no-TTS library list, with the owning shim first.

The public full result getter allocates raw result/token buffers before later throwing operations. The shim therefore uses `SherpaOnnxGetOfflineStreamResultAsJson` and `SherpaOnnxDestroyOfflineStreamResultJson`, a single returned allocation with RAII for the local JSON string, then parses at most 4 MiB of JSON and copies at most 64 KiB of text. This does not bound upstream intermediate tensor/JSON allocation. Fatal `_Exit` calls on malformed metadata still exist; only the sealed authenticated catalog bundle may reach model loading.

## Declared dependency pins

These identities come from the pinned upstream CMake files. FetchContent checks their archive hashes. Do not substitute unversioned host ONNX Runtime libraries. The Kaldi archive uses the direct GitHub codeload endpoint with the same upstream archive hash.

| Dependency | Pinned revision/version | SHA-256 |
| --- | --- | --- |
| kaldi-native-fbank | 1.22.4 | `257fea639585ca6ee00860493bb9d7ab32488b8a5407ffe434c1f361ea545fae` |
| kissfft | `febd4caeed32e33ad8b2e0bb5ea77542c40f18ec` | `497103e664168ebe39580b757adbe616f6cf85a16572af581ca7bc42d0ab13fd` |
| utf8proc | 2.12.0 | `f564011d38b2888d583d510b08e69ffa15aa117155db1b9b49ef1dfe1fa25111` |
| kaldi-decoder | 0.3.0 | `b9f34cfb4fd3b1344100eead79ef4d37aa15962274b9e3056de345021f76a1b0` |
| kaldifst | 1.8.0 | `3f247b7e5a2409071202f5e2bc6200060f66728c0a3443c03923ad2723e040b3` |
| OpenFST fork | 1.8.5-2026-04-10 | `c3549940384cbe4fa9f18c2bcfb1bfbd0a80492fd1b0bfa27433cee395a6a199` |
| Eigen | 5.0.1 | `e9c326dc8c05cd1e044c71f30f1b2e34a6161a3b6ecf445d56b53ff1669e3dec` |
| simple-sentencepiece | 0.7 | `1748a822060a35baa9f6609f84efc8eb54dc0e74b9ece3d82367b7119fdc75af` |
| nlohmann/json | 3.12.0 | `4b92eb0c06d10683f7447ce9406cb97cd4b453be18d7279320f7b2f025c10187` |

The root sherpa Eigen recipe resolves 5.0.1; it overrides kaldi-decoder's separate 3.4.0 recipe through the CMake module path. The initial configure log confirms the 5.0.1 resolution.

ONNX Runtime is **1.28.2**, from the upstream-selected [runtime distribution](https://github.com/csukuangfj/onnxruntime-libs/releases/tag/v1.28.2):

| Static target | SHA-256 |
| --- | --- |
| Linux x64 glibc 2.17 | `2dada92465b40a16fb5011956d93eaf90e3091cf621a953e5371a5e6a687794e` |
| Linux arm64 glibc 2.17 | `fba13fa68dbc9305512869bfa74f53a15e7af983c44ba8a9cbecbce5c21b33b3` |
| macOS arm64 | `bf6e35dc9440d2899c3d21f52b1045fb99176a6ae822281b7245c5418cc338ab` |
| macOS x64 | `cf879fe1fae47078d84fea4d8d4f8d5e38da813c9c3890dd5cc2ff28524c71c8` |
| Android arm64-v8a | `bc68410f35f13df82c260830bf476ee5565f5efd0ec7622297829a929613c6c0` |
| Android x86_64 | `f49dbf456ffe71dd417afb2123ef15202f8f57a4b2a05f12af1cf71f55448137` |
| Windows x64 MD Release | `6fdf64a246ff8c46a303f84b7514e94eda63ae8fefa94491b157f9c14449dbaa` |
| iOS static XCFramework | `2c2299acbb461d26d4bac4bc85985d40e7c7177ed6072703ae0846d88b0b4599` |

The iOS archive digest is the publisher release API digest; no iOS archive was downloaded during the initial Linux proof. Its device/simulator slice paths follow the official iOS recipe. Android uses API 24 and the caller's NDK toolchain, and the Android ORT archive's protobuf symbols are renamed into a private namespace like the Linux one (Mosh's pinned static protobuf-lite shares the client shared object). The x86_64 client library built with NDK 29.0.14206865 has 16 KiB aligned load segments; execution was checked on one API 33 x86_64 guest only. Windows uses the dynamic CRT to match normal Cargo MSVC builds. All platforms must share the client's existing C++ runtime rather than bundle conflicting runtimes.

## Runtime licenses

Retain source copyright notices and applicable notices when redistributing binaries/source. Bundled license texts are in `licenses/`; trailing whitespace is normalized without changing license wording:

- sherpa-onnx, kaldi-native-fbank, kaldi-decoder, kaldifst/OpenFST and simple-sentencepiece: Apache-2.0. Original per-file authorship remains in the pinned source archives.
- ONNX Runtime: MIT, plus its upstream third-party notices (included).
- Eigen: MPL-2.0. Keep the covered source available with its license; this dependency is not an all-permissive closure.
- kissfft: BSD-3-Clause, including its copyright/COPYING notice.
- utf8proc: MIT and the Unicode data terms in its full license file.
- nlohmann/json: MIT.
- Rust `bzip2` wrapper: MIT OR Apache-2.0; its `libbz2-rs-sys` backend uses bzip2-1.0.6 terms (included). Other Rust dependencies retain Cargo-declared licenses and locked checksums.

## Model catalog

- Original model: [NVIDIA Parakeet TDT 0.6B v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3/blob/541d1f99c6b0c3cd0b11a95167540bb8edefd82b/README.md), model revision `541d1f99c6b0c3cd0b11a95167540bb8edefd82b`, **CC-BY-4.0**. Preserve NVIDIA attribution, model/license links and conversion changes. These weights are not relicensed as GPL.
- Conversion: sherpa INT8 bundle, as published in the release archive below on 2026-12-25. Its five model files have the exact sizes and SHA-256 digests pinned in `src/bundle.rs`: the encoder graph `encoder.int8.onnx`, its external data `encoder.int8.weights`, the decoder, the joiner and `tokens.txt` (`d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d`). No Hugging Face revision is recorded for this conversion.
- [Release archive](https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.tar.bz2): 488,140,948 bytes, SHA-256 `45894326b0394a80b928be7f80dad937e94275acd0ebbd8de356c95f4d539f9d` (uploaded 2026-12-25). The product verifies this whole archive before decompression, then each of the five extracted members against its size and digest. Only those five fixed leaf names are extracted. Extra regular files/directories are bounded and ignored; links and paths outside the expected prefix fail.

### Why the release archive, and the 2026-11-07 re-upload

The release URL is mutable: upstream replaced the asset on 2026-11-07, and the earlier pin (487,170,055 bytes, SHA-256 `5793d0fd397c5778d2cf2126994d58e9d56b1be7c04d13c7a15bb1b4eafb16bf`) can no longer be downloaded. The replacement is a new conversion, not a repackaging: comparing extracted members, `tokens.txt` and the four `test_wavs/` files are byte-identical, while `encoder.int8.onnx` (652,184,281 → 652,282,294 bytes), `decoder.int8.onnx` (11,845,275 → 11,845,274) and `joiner.int8.onnx` (same size) changed digests, and a `README.md` was added. The earlier members are exactly Hugging Face revision `2bda32ec70b097a55adaa07d9a7173915b43cc78`; the new members are exactly revision `ed5d745623472f97cfc2e6c2916ee248798fc5a8`.

No commit-addressed copy of the archive exists: Hugging Face hosts the members individually, and the product downloads, stores and verifies one archive. Fetching the members from the Hugging Face revision would make the source immutable but needs a per-file download and storage format; until then a future re-upload fails safely. The client reports that the download does not match the pinned archive and installs nothing, and the CI fixture step names the replaced asset instead of failing with a bare curl status; it runs after the shared setup, so it fails only the speech suites.

The replaced archive was downloaded on 2026-11-09, matched its compressed size and SHA-256, and the product manager test (`test:parakeet-product`) installed it, transcribed the LibriSpeech fixture to its exact 17-word reference twice and removed the owned files. Its layout is the expected prefix/four model files, `README.md` and four small `test_wavs/{en,fr,es,de}.wav` files. Bundled WAV provenance was not assumed: acceptance instead uses a separately attributed CC-BY-4.0 LibriSpeech fixture with its independent corpus transcript. No model weights are committed. See [README.md](README.md) for the original acceptance scope and measurements, which used the earlier conversion. Future client download/distribution must include model attribution/license/provenance alongside the verified bundle.

### The 2026-12-14 re-upload

The same release asset was replaced again on 2026-12-14 03:57 UTC (Hugging Face revision `47ae16ffe8296c615b38407145d645adf5f9e8c0`, same publisher), so the pin above moved from 487,211,443 bytes, SHA-256 `1495e91b59d7fc53ddca91f3431758ec99f8fa253fdb0e1e851be0f72b14b0f9`. The new archive was downloaded and matched the GitHub release API digest. It is a new conversion, not a repackaging: comparing extracted members, `decoder.int8.onnx`, `joiner.int8.onnx` and `tokens.txt` are byte-identical to the previous pin; the unpinned `bpe.vocab`, `README.md` and `test_wavs/` files were not compared with the earlier archive. `encoder.int8.onnx` is the changed member: it went from 652,282,294 bytes (SHA-256 `1afbe69c1ffdabee94755f42e4daf1d93549131a3da11356bda84fcef0f2c479`) to 653,312,901 bytes (SHA-256 `269c3819b33395c9a85b68afa6378d76cb52ccb2f38cb9e657285c23e0a1ebe8`). The new encoder digest equals the one Hugging Face lists at revision `47ae16ff`. The weights therefore changed upstream; this pin accepts that publisher change (issue #1153 and #1154 are the 2026-11-07 precedent) and the owner should review it.

### The 2026-12-25 re-upload

The same release asset was replaced on 2026-12-25, so the pin moved from 488,251,891 bytes, SHA-256 `a2bc508667e1016024d4a335627c1f3d866a0b9e70a2279fed299b18e756e3d1`. The new archive was downloaded on 2026-12-28 and matched the size and digest above. Comparing extracted members with the previous pins, `decoder.int8.onnx`, `joiner.int8.onnx` and `tokens.txt` are byte-identical. The encoder is split: `encoder.int8.onnx` went from 653,312,901 bytes (SHA-256 `269c3819b33395c9a85b68afa6378d76cb52ccb2f38cb9e657285c23e0a1ebe8`) to a 42,455,691-byte graph (`d3b34b1c10a55f1346d8d7d9ab20e162ecda65dc128c3eb46cc80580d5e126ec`) plus 610,897,920 bytes of external data in `encoder.int8.weights` (`20ae5418d9d0a91e0ebe711d1c308dc01b63995aa7e46da42ab2b4e53106e98f`). The old encoder was not available to compare tensors, so the weights are not claimed to be unchanged; this pin accepts the publisher change. `README.md`, `bpe.vocab`, `ort.config` and `test_wavs/` are not extracted.

ONNX Runtime finds the weights by name in the graph's directory, which works because sherpa-onnx opens the model by path on every platform here. The publisher's `ort.config` (no weight prepacking, to lower memory) is not applied.

## Linux static C++ ABI

The first actual-model run aborted with `free(): invalid pointer` at `OrtApis::CreateEnv` -> device discovery -> `std::__detail::_Compiler<std::regex_traits<char>>`, before opening a model or processing speech. The local GCC 16.2.1 objects instantiated new-ABI regex/string types while the pinned Linux x64 static ORT used old-ABI strings. Both supplied weak unversioned `std::__detail::_Scanner<char>` definitions. GCC's [dual ABI documentation](https://gcc.gnu.org/onlinedocs/libstdc++/manual/using_dual_abi.html) explains that string-containing classes can retain the same mangled name across ABIs.

`nm -C` inspection of the hash-verified artifacts establishes separate pins: Linux x64 uses old strings/regex traits (`_GLIBCXX_USE_CXX11_ABI=0`, GCC 11.2.1), while Linux aarch64 uses `std::__cxx11` strings/regex traits (`=1`, GCC 11.4.0). The aarch64 artifact was inspected, not executed. CMake sets the matching value for this package's Linux C++ compilation, rejects other unverified Linux architectures and leaves other operating systems unchanged. The native desktop CTest instantiates local `std::regex` and the real ORT environment without a model; Linux additionally asserts the selected ABI at compile time. It reproduced the Linux abort before the fix and passed after matching the pin. macOS/Windows execution remains pending CI; Android/iOS do not execute host CTest.

Standalone success is not combined-client integration proof. Other C++ libraries, including Whisper, may introduce conflicting unversioned libstdc++ internals; combined linking/startup/inference must be validated before enabling the client engine. This change does not patch ORT or claim that every mixed-ABI application is safe.

## Initial proof

Before package implementation, unmodified official native sources were built in `/tmp` on Linux x64 with CMake 4.4.4/GCC 16.2.1, CPU/static, optional features disabled. A C++17 probe linked the full published no-TTS static library order. CTest passed two checks: linked ABI reports 2.0.0 and an empty model config returns failure without loading a model. This establishes that Linux build/link slice only; it is not a speech, performance, mobile, or CI acceptance result.

The package's Linux Cargo fixtures include the real linked version check, sealed archive validation, explicit directory/file permissions and real-filesystem unsafe ancestry/sticky-temp/symlink replacement cases. Android's narrow root/system identity allowlist follows [AOSP filesystem identities](https://source.android.com/docs/core/permissions/filesystem); other application IDs are not trusted. iOS and Windows model preparation remain disabled. macOS uses the native descriptor/ACL boundary described below; its runtime and native filesystem fixtures require execution on macOS CI. Apple's [native ACL declarations](https://github.com/apple-oss-distributions/Libc/blob/main/include/sys/acl.h) define independent mutation/delete/security grants; POSIX mode bits alone are not used to claim that boundary there.

The Cargo-driven CTest fixtures exercise the fake public-C-API exception/ownership boundary and, on Linux, actual no-model ORT environment initialization alongside local regex code. The archive fixtures use small generated payloads through a private test-only catalog, while the public API remains sealed to the fixed production catalog. The normal Linux CI task runs these checks independently of client integration; real-model inference remains an explicit ignored/env-required Cargo task rather than an automatic model download.

## Windows MSVC build

The pinned sherpa-onnx source's `cmake/onnxruntime-win-x64-static.cmake` selects the dynamic-CRT (`/MD`) Release archive `onnxruntime-win-x64-static_lib-MD-Release-1.28.2.tar.bz2` and refuses a download that does not match its `URL_HASH`, which is the digest in the table above (`6fdf64a2…`); this build sets `SHERPA_ONNX_USE_STATIC_CRT=OFF` so it matches Rust's default `/MD`. The archive holds one `lib/onnxruntime.lib` of about 841 MB and the public headers. The archive was also downloaded outside the build and its SHA-256 compared with that digest. CMake's own `/EHsc` is not used: it lets the compiler assume that an `extern "C"` function never throws, and the native fixtures that make the sherpa-onnx C API throw (every stage, allocation failure and cleanup failure) failed on the hosted Windows runner until the native code was compiled with `/EHs`. After that change the boundary fixture and the no-model ORT environment and `std::regex` fixture passed there. Windows x86_64 is the only MSVC target built; no ARM64 or 32-bit Windows archive was built or run.

## macOS storage boundary

The lazysh-owned helper uses the platform SDK declarations, not copied Apple implementation code: `openat`/`fstatx_np`, `filesec_query_property`, `filesec_get_property`, `acl_valid`, `acl_get_entry`, `acl_get_tag_type`, `acl_get_permset_mask_np` and `acl_free`. The filesystem must support extended security, be local and enforce ownership. Darwin's ACL iterator uses zero for a retrieved entry and EINVAL at the end, unlike the POSIX-style iterator contract; failures are handled using that documented platform contract. A successful extended-stat query distinguishes an absent ACL from an unreadable one.

Primary references: [Apple ACL retrieval](https://developer.apple.com/library/archive/documentation/System/Conceptual/ManPages_iPhoneOS/man3/acl_get_fd_np.3.html), [Darwin ACL iteration](https://developer.apple.com/library/archive/documentation/System/Conceptual/ManPages_iPhoneOS/man3/acl_get_entry.3.html), [Apple filesystem security](https://developer.apple.com/library/archive/documentation/FileManagement/Conceptual/FileSystemProgrammingGuide/FileSystemDetails/FileSystemDetails.html), and [SDK ACL permission declarations](https://github.com/apple-oss-distributions/Libc/blob/main/include/sys/acl.h).

The shared bridge, public model constructor and upstream inference sources are unchanged by this storage slice. Native ACL tests use only disposable owned directories and public APIs. No model weights or user files are used by those fixtures. macOS model recognition, memory and physical-device acceptance remain separate from filesystem and build/link evidence.
