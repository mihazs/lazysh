---
"@lazysh/client": patch
---

fix(test): keep the native Mosh rotation observation on its bounded readback window

A transient missing read-only WebView callback during orientation is not a successful state observation. The test waits for the original terminal's exact settled state without repeating input or relaxing the deadline.
