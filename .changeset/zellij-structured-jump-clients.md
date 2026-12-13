---
"@lazysh/agent": patch
"@lazysh/client": patch
---

fix(zellij): let Jump To count attached displays when a pane command spans lines

With Zellij 0.46.1, Jump To can verify the count through the updated host companion when the text listing is ambiguous. Jump To still requires one attached display.
