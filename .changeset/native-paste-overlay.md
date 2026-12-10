---
"@lazysh/client": patch
---

fix(test): wait for Android clipboard preview before real native Paste acceptance

The owned emulator now waits for the SystemUI copy preview to leave before physically tapping Paste, retaining exact wrapped and unwrapped shell-byte checks. No application clipboard behavior changes.
