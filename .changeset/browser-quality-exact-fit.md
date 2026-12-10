---
"@lazysh/agent": patch
---

fix(browser): keep the adaptive quality rung at the exact delivery threshold

Floating-point rounding could incorrectly lower quality when the host was delivering exactly the required share of frames. Compare the existing 80% threshold and useful-frame-rate cap exactly, without changing adaptive quality defaults or timing.
