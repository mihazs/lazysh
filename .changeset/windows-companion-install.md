---
"@lazysh/client": minor
---

feat(companion): install, update and roll back the companion on a 64-bit Windows host from the app

The host route now installs on a Windows OpenSSH host (PowerShell downloads the release file over TLS 1.2, checks its size and SHA-256, then runs `update --ensure-managed`), reuses a managed copy that has the pinned bytes, and keeps the running executable and the previous copy. There is no upload through the phone for Windows, and x86 and ARM64 Windows hosts stay unsupported. The panel texts say so in English, Portuguese and Spanish.
