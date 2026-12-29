---
"@lazysh/client": patch
---

fix(agents): stop reporting an OpenCode model switch as applied while its screen keeps another model

After a `/models` pick in OpenCode's own screen, a switch from the Agent view could read as applied although the next message used the pick. On tmux, Zellij and Herdr it now says the agent did not confirm. Update the host companion to get the fix.
