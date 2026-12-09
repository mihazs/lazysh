---
"@lazysh/client": patch
---

fix(agent): show Stop in the Agent view only while the agent runs a turn

Request stop no longer sits beside Send when the agent is idle, waiting for an answer or blocked on a dialog. It appears as soon as a turn starts and stays 600 ms after the last working signal. Send and the message box do not move when it goes.
