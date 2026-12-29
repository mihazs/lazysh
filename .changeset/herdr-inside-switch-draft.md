---
"@lazysh/client": patch
---

fix(terminal): follow a pane switch made inside Herdr in the composer at once

The Terminal composer draft stayed on the previous pane until the next periodic read after a switch made with Herdr's own keys or commands. It now clears and re-reads when the host companion's Herdr event stream reports the change. Without that stream the periodic read applies as before. No default changes.
