---
"@lazysh/client": patch
---

fix(agents): show an Antigravity /model pick before the next hook report

On tmux, the Antigravity model badge now takes the model and effort from the footer under `agy`'s prompt box.
A pane under about 50 columns drops them from the footer, and the badge then shows the last hook report.
