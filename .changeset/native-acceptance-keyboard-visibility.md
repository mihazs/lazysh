---
"@lazysh/client": patch
---

fix(test): require actual guest keyboard keys in native acceptance

The native keyboard-open test now distinguishes visible IME insets from a software keyboard whose keys are exposed. The owned-emulator run uses the existing reversible keyboard preparation; app input behavior is unchanged.
