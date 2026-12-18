---
"@lazysh/client": patch
---

fix(agents): retain unresolved streamed prompt receipts across reconnects

A streamed prompt stays blocked from resubmission after the app reconnects or reloads. The existing saved draft carries a bounded digest and source receipt before the final host commit; a storage failure cancels staging rather than risking an unprotected send. A new exact conversation receipt settles the transfer without discarding later edits. No automatic resend or Terminal handoff is offered.
