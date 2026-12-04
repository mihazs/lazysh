---
"@lazysh/client": patch
---

fix(terminal): keep a text selection through scroll and resize

A selection now keeps the text you chose when the terminal scrolls, rotates, resizes (the keyboard opening or closing) or a full-screen program redraws the rows under it, and Copy returns that text. A quick tap anywhere outside the selected cells and the selection's own actions now clears the selection.
