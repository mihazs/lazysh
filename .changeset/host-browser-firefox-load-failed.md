---
"@lazysh/client": patch
---

fix(browser): show why a page does not load in a Host browser that runs Firefox

An address that Firefox cannot reach, resolve or trust, as the first page or typed later, now shows the failure card with the reason and Try again, instead of Firefox's error page. The card goes away when a page loads.
