---
"@lazysh/agent": patch
"@lazysh/client": patch
---

fix(agents): stream Codex history pages beyond the rollout size limit

Agent view receives progress while the companion reads a large Codex rollout, then opens a verified page. Older and newer pages keep their message anchors, and the current draft stays editable. Cancel ends the owned page read. The streamed reader keeps bounded records, indexes and pages.
