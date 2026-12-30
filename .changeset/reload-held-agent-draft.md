---
"@lazysh/client": patch
---

fix(agents): keep your unsent agent message after a reload when another window saved one first

If another window already has text for the conversation your agent reports, the message box now keeps your own text, also after you reload that tab. The other draft stays under the message box, where you can open or discard it.
