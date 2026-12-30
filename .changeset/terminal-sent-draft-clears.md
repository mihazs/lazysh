---
"@lazysh/client": patch
---

fix(agents): clear the Agent view draft once you send it from the terminal

A message carried over to the agent's input box and entered in the terminal no longer stays in the Agent view's composer, where Send would deliver it a second time. The composer is cleared once the box is empty and the conversation shows that exact text; a draft you changed since is kept.
