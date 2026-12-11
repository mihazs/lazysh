---
"@lazysh/client": patch
---

fix(agents): distinguish an empty Codex Other placeholder from a typed literal answer

The native custom choice uses live faint/style and caret readback before writing, clearing or submitting. Literal Other answers remain editable and are submitted once. Unsupported older managed guards keep ordinary choices and text questions but cannot type into an unverified custom-choice editor; no Terminal handoff or automatic retry.
