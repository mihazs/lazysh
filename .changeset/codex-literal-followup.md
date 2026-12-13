---
"@lazysh/client": patch
---

fix(agents): submit Codex free-text answers that match the placeholder

Agent view verifies the live editor style and caret before writing or submitting the literal answer “Type your answer”. A missing proof leaves the draft available in Agent view. Updated managed Herdr and tmux both verify the exact editor before sending Enter.
