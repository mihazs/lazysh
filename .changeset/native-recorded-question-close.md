---
"@lazysh/client": patch
---

fix(agents): restore the native composer after a Codex question leaves the screen

A final acknowledged native blocking-question answer followed by a recognized ordinary input editor now releases the question dock without waiting for the transcript receipt. A later request-only record is shown inline when its question is not on the live screen; regular Send remains held until its pending status is resolved. Neither path repeats an answer or switches views.
