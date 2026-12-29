---
"@lazysh/client": patch
---

fix(agents): keep a long paste whole in the Conversation draft and terminal composer

Both boxes cut a paste at 65,536 characters without saying so, so the cut text could be staged or sent. The whole text now stays in the box, and Stage, Insert and Send stay off until you shorten it.
