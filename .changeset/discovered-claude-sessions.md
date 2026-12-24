---
"@lazysh/client": minor
---

feat(agents): list running Claude Code sessions that have no hook reports

On a Linux host, the Agents page now shows Claude Code sessions started without Lazysh hooks, including outside a multiplexer, and drops them when they exit. They come from Claude Code's own session records and never get terminal input. Turning off Transcript discovery hides them. Update the host companion to get this.
