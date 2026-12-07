---
"@lazysh/client": patch
---

fix(agents): mirror a multi-line Claude Code input box that shows the editor hint, and a prompt recalled with Up

Text in the Claude Code box was not taken into the Agent view composer when the box held several lines and the row under it said `ctrl+g to edit in <editor>`, or when an earlier prompt was recalled with Up (the box rule then reads `History 2/2`). Both are read now; a real dialog is still never read as text.
