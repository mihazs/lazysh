---
"@lazysh/client": patch
---

feat(agents): scroll the Agent view header title and details sideways instead of up and down

A long session title and the row of chips now stay on one line and scroll horizontally, in the same rest-and-advance loop (and the same Preferences switch). The header keeps its 44 px for any text, so the terminal below never moves.
