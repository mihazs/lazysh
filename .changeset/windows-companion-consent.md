---
"@lazysh/client": minor
---

feat(companion): offer to update an older companion on 64-bit Windows hosts

The app now asks **Update the host companion to match this app?** (Always, Not now or Never) on a Windows OpenSSH host whose companion cannot update itself, as it already does on Linux and macOS. Installing over a Windows companion too old to have `lazysh-agent update` now works instead of failing, and the new copy is used without reconnecting.
