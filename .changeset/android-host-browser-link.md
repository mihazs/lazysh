---
"@lazysh/client": patch
---

fix(terminal): retain the open Android keyboard when holding a terminal link

The Host browser link sheet restores the same terminal editor's keyboard if Android WebView hides it during the long press. A closed keyboard or a different focused control is left alone.
