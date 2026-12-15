---
"@lazysh/client": patch
"@lazysh/parakeet-runtime": patch
---

fix(voice): pin the Parakeet model archive the publisher re-uploaded on 2026-12-14

The Parakeet model download failed again after upstream replaced the sherpa-onnx archive on 2026-12-14 with a new encoder. The app now accepts the re-uploaded archive (488,251,891 bytes) and its new encoder, and still verifies the whole archive and every extracted file.
