---
"@lazysh/client": patch
---

fix(agents): do not refuse the next Herdr request as busy right after a reply

Sending to an agent in Herdr could fail as "already in progress" when the app asked again the moment the previous request answered.
