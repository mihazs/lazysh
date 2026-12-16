---
"@lazysh/client": patch
---

fix(multiplexer): refresh tabs after an edit overlaps a pending read

The tmux and Zellij tab strips reread their current session after an edit or tab switch, even if an earlier read is still finishing.
