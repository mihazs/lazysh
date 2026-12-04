---
"@lazysh/client": patch
---

fix(agents): answer multi-page questions in the Agent view and show the answers given

The question card in the Agent view no longer lists the options twice or sends you to the terminal: each option is one tappable button, a call with several questions shows one page at a time, and the answer the agent recorded (a typed one included) appears on the card. The terminal button only shows when the card cannot answer the question.
