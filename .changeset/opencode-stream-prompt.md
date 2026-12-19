---
"@lazysh/client": patch
"@lazysh/agent": patch
---

fix(agents): stream large OpenCode prompts from Agent view

For a positively verified normal OpenCode conversation on tmux, single-line and multiline prompts without outer whitespace now stage without the former 64 KiB transport cap. A verified paste separator is removed before one submit, and the exact database digest confirms delivery before the draft clears. Because OpenCode trims leading and trailing whitespace, the composer keeps those drafts and names that runtime constraint. Unqualified editors retain the draft without a Terminal handoff.
