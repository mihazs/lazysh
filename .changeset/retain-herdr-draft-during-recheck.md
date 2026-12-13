---
"@lazysh/client": patch
---

fix(agents): keep the Herdr composer open while rechecking its pane

A temporary Herdr tree read failure no longer interrupts typing or moves the caret. Send waits for the same conversation to be verified again.
