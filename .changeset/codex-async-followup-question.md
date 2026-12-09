---
"@lazysh/client": patch
"@lazysh/common": patch
---

fix(agents): show Codex's queued follow-up questions in Agent View

Open a queued question without interrupting Codex or hiding the composer, and answer supported choices and short text from the live screen on guarded backends. A question that cannot be answered safely still has **Show terminal**.
