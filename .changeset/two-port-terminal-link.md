---
"@lazysh/client": patch
---

fix(auth): say why a tapped terminal link that needs two localhost ports cannot open

Tapping such a link asked you to allow a sign-in tunnel first, which could not make it open. The message now names both ports,
and nothing is opened or tunnelled.
