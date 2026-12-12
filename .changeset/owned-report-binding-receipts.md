---
"@lazysh/client": patch
---

test(agents): distinguish a missing report from a wrong pane in native tests

When an owned tmux Agent view test cannot follow its conversation, its diagnostics now say whether the companion recorded the expected report and whether it names the expected pane and server. The test still requires the conversation to appear.
