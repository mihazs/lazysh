---
"@lazysh/client": patch
---

fix(agents): keep Send enabled when a keyboard composition holds back a draft write retry

On Zellij and stock Herdr panes, a failed write of the draft into the terminal followed by typing on a touch keyboard could leave Send disabled until you tapped elsewhere.
