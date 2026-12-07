---
"@lazysh/agent": minor
"@lazysh/client": minor
---

feat(agents): change an OpenCode session's model and variant from the Agent view's model badge

Tapping the badge on an OpenCode 2.x session lists the models of the providers you are signed in to, grouped by provider, each with the variants (its effort) that model offers. One tap switches the session through the OpenCode background service, so it works without a tmux pane, and a change asked while a turn runs applies from the next turn. The badge now also shows the variant the newest reply ran with. Keys and URLs in the service's model list are never passed on.
