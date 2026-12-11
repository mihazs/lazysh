---
"@lazysh/client": minor
---

feat(companion): set up a host from a card on first connect, with the companion and the browser shim installed for you

The first time you connect to a host, a card lists what lazysh would put there (the companion and the browser shim) and asks Always, Not now or Never, remembered per host on this device. Always installs the companion through the host and enables the shim without any command on the host; if the host cannot download it, you can choose Install through this device. Nothing is written before you answer, and Never stops the card for that host until you take it back in Agents settings. Preferences now shows Enable, Repair or Set up this host for the browser shim, with a note to restart your shell, instead of telling you to run a command on the host. The Agents setup text is shorter. Setup already needed no root; the shim wrapper links and one marked block in your shell startup files are the only changes, and `lazysh-agent browser-shim uninstall` still removes them.
