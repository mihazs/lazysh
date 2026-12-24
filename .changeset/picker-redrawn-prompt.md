---
"@lazysh/client": patch
---

fix(agents): send no Enter when a prompt changes while the highlight moves to your choice

A dialog with the same title and option label but different text above the options, such as a trust prompt for another folder,
is now refused. Scrolling lists work as before. A replacement that looks identical on screen still cannot be detected.
