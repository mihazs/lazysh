---
"@lazysh/client": minor
---
feat(agents): report Qwen Code sessions with their state through companion hooks

`lazysh-agent qwen-config` prints a `hooks` block for `~/.qwen/settings.json`; the companion never edits the file. Sessions then show as working, waiting for an approval, answer or plan decision, failed, or done. Qwen Code runs no hook when you cancel a turn with Esc, so the last state stays until the next one.
