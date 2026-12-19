---
"@lazysh/client": minor
---

feat(multiplexer): offer managed Herdr in the host setup card, off by default

When a host has no Herdr, no default multiplexer and the release lists a managed Herdr for it, the first-connect setup card shows an unchecked box to install it and open it when you connect. Tick the box before choosing Always to install Herdr after the companion and browser shim. A confirmed install selects the managed backend for future connections if the host's default is still empty.
