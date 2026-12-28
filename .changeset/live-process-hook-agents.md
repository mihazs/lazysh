---
"@lazysh/agent": patch
---

fix(agents): show the Live process label for Cursor CLI, Droid, Amp, Cline and Kimi Code sessions

The host companion did not recognize these agents' processes on Linux, so their reported sessions never carried the label. Process discovery now also recognizes Devin CLI, OpenClaw and OpenCode v2. Update the host companion to get it.
