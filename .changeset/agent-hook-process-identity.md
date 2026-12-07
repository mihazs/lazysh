---
"@lazysh/agent": patch
---

chore(agent): record the agent process a hook ran under, as groundwork for matching live processes to sessions

On Linux the companion now stores, per session, the PID, start time and owner of the agent process that sent the latest report. Nothing in the app changes yet, and the record is not sent to clients or the relay.
