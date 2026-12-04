---
"@lazysh/client": minor
---

feat(agents): show the full Agent view title and details in scrolling regions that loop on their own

A long session title wraps to two lines and the chips under it wrap to one visible line, instead of ending in an ellipsis; each is its own scroll region that does not move the page or the other one. A region that overflows pages by itself (5 s rest, one page every 5 s, 5 s at the end, then again), stops on touch, wheel, key, focus or mouse hover and resumes after 10 s idle, and never moves under reduced motion. New default: auto-scroll is on; **Preferences > Appearance and fonts > Auto-scroll long titles in the Agent view** turns it off on this device.
