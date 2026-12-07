---
"@lazysh/client": patch
"@lazysh/host-base": patch
---

refactor(build): move the host error, shell quoting and command types into a Tauri-free crate

The first slice of #2743. `SshError`, `quote` and `Cmd` now live in `packages/host-base`, which depends on `serde` only; the app re-exports them and behaves as before.
