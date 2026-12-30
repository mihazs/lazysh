---
"@lazysh/client": minor
---

feat(herdr): install the managed Herdr in a WSL distribution from Sessions

A WSL session now offers **Managed Herdr on this device** in Sessions, with install and removal inside the distribution.
Changed default: in a WSL session `herdr` is also found in the distribution's `~/.local/bin`, and the managed Herdr
answers when the distribution has none. macOS and native Windows shells have no managed Herdr to install.
