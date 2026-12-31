---
"@lazysh/client": patch
---

fix(agents): keep Send usable when the agent in a managed Herdr pane is replaced before its first report

If the agent process was replaced while the app stayed open on the new-agent message box, the earlier first prompt no longer moves to the new conversation and no longer blocks Send there.
