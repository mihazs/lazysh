---
"@lazysh/client": minor
---

feat(agents): start New agent in a local terminal and in its tmux or Zellij session

On the desktop, New agent now works in a local terminal. With tmux or Zellij it opens a window or pane of the attached session in the folder you pick; with no multiplexer it opens a new local terminal tab that runs only the agent in that folder, in the Agent view. An existing folder, a new folder and a new Git worktree are prepared on this device after you review the commands, as over SSH. A Windows or WSL local terminal cannot start an agent this way yet.
