---
"@lazysh/client": patch
---

fix(agents): show Codex renames and shell edits, and Kimi Code tool calls, in the Agent view

A file Codex renames now draws a rename card. Codex shell commands are shown as the command itself, without the
`bash -lc` wrapper, so the files they change are listed. The Kimi Code records view now shows tool calls and their
results, including the file cards. Hosts need the updated companion.
