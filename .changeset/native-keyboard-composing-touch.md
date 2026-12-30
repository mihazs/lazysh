---
"@lazysh/client": patch
---

fix(android): keep the word being typed when a toolbar key or touch takes focus on the native terminal

With the native terminal engine, a word the keyboard was still composing was lost when you tapped a toolbar key or
scrolled. It is now typed first, then the key is sent.
