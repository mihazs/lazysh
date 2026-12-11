---
"@lazysh/client": patch
---

fix(agents): keep native control recovery and unavailable-content states in Agent view

The existing model, permission-mode, task stop, recorded API error, session information and content cards explain the actual native state. Unconfirmed actions stay unconfirmed; no model or task result is guessed. The Agent view no longer asks the person to use Terminal as recovery for those controls or unavailable records. The independent Terminal view and legacy Chat remain unchanged.
