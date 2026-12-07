---
"@lazysh/client": minor
---

feat(browser): choose per host whether browser requests open on this device or in the Host browser

Settings, Sign-in on hosts, has a new "Where host browser requests open" choice, as a default and per host: This device (the default) or Host browser. With Host browser and the host's browser requests set to Always, a page that a program on the host asks to open (`xdg-open`, `$BROWSER`) and that needs no sign-in callback opens in the Host browser tool by itself, and the banner says so. Ask still waits for a tap, a page that returns to a port on the host keeps opening on this device, and when the Host browser is not on the page opens on this device instead of being lost.
