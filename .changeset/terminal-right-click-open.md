---
"@lazysh/client": patch
---

fix(terminal): do not open a URL while a secondary mouse button is held

On WebKitGTK, a right-click opens the link menu but may emit a synthetic button-0 mouseup. The opener now rejects that event and leaves the menu as the only action.
