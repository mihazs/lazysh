---
"@lazysh/client": patch
---

fix(gestures): move between all Herdr panes with the two-finger up and down swipes

In Herdr, next and previous pane now send the prefix with Tab and Shift+Tab (Herdr's pane cycling) instead of l and h. They used to move only right and left, so a top and bottom split could not be crossed.
