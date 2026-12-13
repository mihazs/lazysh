---
"@lazysh/client": patch
---

fix(terminal): show the current Android keyboard state when a terminal opens

The keyboard control now reads the existing IME state when the terminal mounts, even if the window does not resize. A pending status check cannot restore an old state after you show or hide the keyboard.
