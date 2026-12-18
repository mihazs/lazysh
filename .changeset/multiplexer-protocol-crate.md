---
"@lazysh/client": patch
"@lazysh/multiplexer-protocol": patch
---

refactor(build): move the pure tmux, Herdr and Zellij parsers and command builders into a Tauri-free crate

Slice 2b of #2743. `packages/multiplexer-protocol` holds the tmux-family tree parser and action command builder, the server selection, the Herdr snapshot parser and action builder, and the Zellij tab, pane and client parsers with their pure tests. The app re-exports them and behaves as before.
