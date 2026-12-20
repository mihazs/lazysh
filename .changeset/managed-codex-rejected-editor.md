---
"@lazysh/client": patch
---

fix(agents): recover from oversized Codex input in managed Herdr

When Codex refuses an oversized prompt, Agent view reads the live managed Codex editor and caret through the same host receipt and offers Discard current agent input. Confirm it to clear the rejected input; the draft and attachments stay in the composer, and Send becomes available after the host verifies that the same editor is empty. An older managed Herdr keeps the draft held without the control.
