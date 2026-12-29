---
"@lazysh/client": patch
"@lazysh/parakeet-runtime": patch
---

fix(voice): download the Parakeet model again after its publisher replaced the archive

On 2026-12-25 the publisher replaced the pinned archive with one that keeps the encoder weights in a separate file, so
the download was refused. The app now accepts the new archive (488,140,948 bytes) and extracts the weights file. A
model installed by an earlier version is not accepted: remove it and download it again.
