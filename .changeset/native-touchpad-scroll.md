---
"@lazysh/client": patch
---

fix(terminal): scroll at touchpad speed on the Native engine

Each small touchpad wheel event moved a whole history row, or sent a wheel report to a program that tracks the mouse, such as tmux. Pixels now add up to rows first, so it scrolls at the speed of your fingers.
