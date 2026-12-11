---
"@lazysh/client": patch
---

fix(test): retain connection form errors during native host-key review

The owned Appium host-key wait now observes a visible idle connection failure as it happens and records only its existing structured reason. The review deadline, exact fingerprint comparison and credential redaction remain unchanged.
