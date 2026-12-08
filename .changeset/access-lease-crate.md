---
"@lazysh/client": patch
"@lazysh/access-lease": patch
"@lazysh/credential-vault": patch
"@lazysh/host-base": patch
---

refactor(build): split the app-lock access lease out of the vault plugin and add a command exec trait

The second slice of #2743, part one. `AccessState` and `AccessLease` now live in `packages/access-lease`, which depends on Tauri only through an opt-in `tauri` feature; the vault plugin re-exports them and manages the shared state for the command argument, so the app behaves as before. `lazysh-host-base` gains `CmdExec`, implemented by the SSH session and the local host.
