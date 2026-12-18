---
"@lazysh/client": minor
---

feat(repository): add an opt-in Highlight syntax toggle to the side-by-side diff

Each side of a changed file is coloured by its own path (renamed files by old and new path) with the same 100,000 character and 2,000 row bounds as the Files preview. The highlighter restarts at each hunk. Plain text stays the default.
