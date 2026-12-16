---
"@lazysh/client": patch
---

fix(ios): restore native app builds after the sign-in callback change

The iOS sign-in tab uses the validated callback ports so it still closes when a matching tunnel ends.
