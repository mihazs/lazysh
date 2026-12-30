---
"@lazysh/agent": patch
"@lazysh/client": patch
---

fix(terminal): follow a pane switch made inside Zellij in the composer at once

The Terminal composer draft now moves to the new pane as soon as you switch inside Zellij, instead of up to five seconds later. This needs Zellij 0.46.0 or later and an updated host companion.
