---
"@lazysh/client": patch
---

fix(terminal): keep blank touches from opening host files

Tapping the gap below the terminal’s last printed row keeps the file sheet closed, even if the terminal resizes during the tap.
