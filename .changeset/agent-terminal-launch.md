---
"@lazysh/client": minor
---

feat(agents): New agent opens a terminal session in the folder when the session has no multiplexer

In a session with no tmux, Zellij or Herdr, **New agent** now opens a new terminal session on the same host, in the chosen folder (existing, new or a new Git worktree), running the agent, with the same review step and literal-argument safety as the multiplexer launches. It replaces **Start in a folder** in plain shells. The new session closes when the agent exits.
