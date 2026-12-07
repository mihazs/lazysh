---
"@lazysh/agent": minor
"@lazysh/client": minor
---

feat(agents): show a Cline pane's configured model and effort on the Agent view badge

A Cline pane now has a model badge. It shows the model and reasoning effort Cline's provider settings name, labelled as configured because the running session can differ, and says "Cline can't change model from here." instead of the generic text. Cline has no documented way to list or change models in a running session, so switching stays read-only until it has been observed on a real Cline. The companion's `lazysh-agent models --agent cline` returns the configured model; no credential leaves the host.
