---
"@lazysh/client": patch
---

fix(agents): keep a long paste whole in the dictation draft and preview comment

Both boxes cut a longer paste without saying so, so the cut text could be staged into the prompt. The whole text now stays. A dictation draft over 65,536 characters says why and cannot be staged, and a preview comment over 4,000 characters is refused when you stage it.
