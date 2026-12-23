---
"@lazysh/client": patch
---

fix(terminal): follow a Herdr pane switch made in lazysh in the composer at once

After you switched Herdr pane, tab or workspace from lazysh, the Terminal composer could keep the previous pane's draft for up to five seconds. It now re-reads the pane as soon as the switch returns. A switch made inside Herdr itself still shows on the next periodic read.
