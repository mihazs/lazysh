---
"@lazysh/client": patch
---

fix(agents): send a first prompt to Claude Code on managed Herdr after its empty-editor hint leaves

Claude Code removes `← for agents` from its footer about ten seconds after it starts, and the managed Herdr guard then refused the prompt. An editor nobody has typed into since Claude Code started now takes it. After typing in the terminal, the guard still asks for the hint or a suggestion. Needs the updated managed Herdr; an older one behaves as before.
