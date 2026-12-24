---
"@lazysh/client": minor
---
feat(agents): answer Grok Build's question from the Agent view

A question Grok Build asks stayed in the terminal. On tmux the Agent view now shows it as a dialog card: the choice is made with arrows, the highlight read back from the cell colors, then Enter. Several questions are answered one by one. Check boxes, previews, typed answers, a list taller than its window and backends without cell styles stay read-only, and Grok Build's permission prompt stays in the terminal.
