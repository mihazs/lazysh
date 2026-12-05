---
"@lazysh/client": minor
---

feat(terminal): tap a printed URL to open it, hold or right-click for Copy and Open

A tap or click on an `http` or `https` address in the terminal (plain, wrapped over several rows, or an OSC 8 hyperlink) now opens it on your device at once. The confirmation bar with Open in browser, Copy URL and Dismiss is gone for terminal links. Touch and hold, or right-click, shows a menu with the full address and Copy and Open (a hold that is not over an address still selects a word, and a program that tracks the mouse keeps its right click unless Shift is held). On a phone the menu is a sheet above the soft keyboard that leaves the keyboard open. An Open on host item follows once the Host browser can load a first page. Links in the Agent view's transcript keep their own confirmation.
