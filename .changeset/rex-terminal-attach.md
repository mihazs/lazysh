---
"@lazysh/agent": minor
---

feat(rex): attach a Rex terminal from a shell with the host companion (experimental)

On a Linux or macOS host with a running Rex server, `lazysh-agent rex list` prints its terminals and
`lazysh-agent rex attach <block>` shows and types into one; Ctrl+\ detaches and leaves it running.
Verified only with Rex 1.0.1 on Linux. The app's Sessions panel does not list Rex yet.
