---
"@lazysh/client": patch
---

test(android): use a real hit-tested touch to arm Agent view Stop

Both steps of the owned Android Stop acceptance now resolve the current visible control through native touch, without requiring an actively working UI to become Espresso-idle. Confirmation, interruption and host receipts remain strict.
