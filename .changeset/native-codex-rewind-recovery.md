---
"@lazysh/client": patch
---

fix(agents): recover a partially opened Codex rewind in Agent view

A failed rewind stays in the native chooser. On tmux, a deliberate recovery dismisses only the verified current Codex rewind transcript and waits for the native editor to return; an unavailable or uncertain target stays held without guessing keys or switching to Terminal.
