---
"@lazysh/agent": patch
---

feat(agent): record the controlling terminal of an agent in a launched terminal

The companion now reports `paneTty` (device, process group and start time) for hooks that run in a terminal lazysh launched, the first step toward confirmed input in plain SSH, Mosh, ET and local sessions. Nothing changes in the Agent view yet: those sessions still stage text in the terminal.
