---
"@lazysh/client": patch
---

fix(herdr): keep server setup open when clicked as the connection settles

Healthy navigation still starts with setup collapsed. An explicit open now survives the first server update; switching hosts or servers still resets to that connection's defaults.
