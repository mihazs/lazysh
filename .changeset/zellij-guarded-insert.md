---
"@lazysh/client": minor
---

feat(agents): check the Zellij pane and paste the composer draft in one host call

The Agent view composer's draft insert into a Zellij pane now re-reads the pane list and pastes in the same host call, with no Enter. A pane that closed, exited or no longer runs the agent in the moment between the check and the paste receives nothing, where before the check and the paste were two host calls. The clear step and stock Herdr are unchanged.
