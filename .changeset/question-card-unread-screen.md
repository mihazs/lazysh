---
"@lazysh/client": patch
---
fix(agents): send a question card's keys only while the terminal shows its question

In the Agent view, tapping an answer sent the option's number even when the terminal showed something else: another dialog, a screen the card could not read, or a different Codex question with the same `Question n/m`. The card now sends nothing in those cases and says so. A question scrolled out of a short pane can no longer be answered from the card until it is on screen again.
