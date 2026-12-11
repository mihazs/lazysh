---
"@lazysh/agent": patch
---

fix(browser): avoid a quality drop while a borderline frame acknowledgement is in flight

Automatic browser quality still requires 80% of the useful frame rate. When one actual pending acknowledgement would satisfy that threshold, the relay allows at most another 100 ms before deciding, rather than dropping quality at the window boundary.
