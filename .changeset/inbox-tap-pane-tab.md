---
"@lazysh/client": patch
---

fix(multiplexers): open the tab that holds a notification's pane

With two connections to one host, a notification or inbox row could open the plain shell and focus
no pane. It now opens the tab attached to the tmux or rmux server, Zellij session or Herdr server
that the report names.
