---
"@lazysh/client": patch
---

test(android): distinguish a missed workspace swipe from a snap back

When the owned Android workspace-tools swipe fails, its existing timeout reports whether the finger hit the carousel, how far it moved before lifting, and how far the carousel actually scrolled. Gesture timing, the selected-page assertion, and app behavior are unchanged.
