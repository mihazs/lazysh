---
"@lazysh/client": patch
---

fix(hooks): keep every character of a profile path typed quickly in Agent hook setup

A long path typed by an input method, password manager or automation could lose a character, and inspection then failed on a folder that does not exist.
