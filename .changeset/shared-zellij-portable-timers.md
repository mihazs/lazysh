---
"@lazysh/client": patch
---

fix(test): use portable timers in the shared Zellij acceptance fixture

The Node native GUI and Bun Android host checks share the same bounded Zellij waits without changing their deadlines or pane assertions.
