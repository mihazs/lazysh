---
"@lazysh/agent": patch
---

fix(agent): expect the shell-free Claude Code hook preview on Windows hosts

The Windows companion already previews Claude Code's hook as the bound `shell-free-exec` form; the release test of that preview still expected the POSIX template and failed the Windows companion build.
