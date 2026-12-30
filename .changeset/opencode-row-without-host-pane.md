---
"@lazysh/client": patch
---

fix(agents): check an OpenCode model switch against its screen over rmux and in a plain terminal

The Agent view now reads the model row under OpenCode's prompt box in these terminals too. It shows the model picked with `/models` in the TUI, and reports a switch from the app as not confirmed while the row still names another model or effort.
