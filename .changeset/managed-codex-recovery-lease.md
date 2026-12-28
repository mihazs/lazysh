---
"@lazysh/client": patch
---

fix(agents): keep a refused Codex prompt discardable on managed Herdr after a long transfer

A prompt longer than Codex accepts takes a while to reach managed Herdr. Its recovery receipt expired 60 seconds after
the send started, so **Discard current agent input** could be missing or fail. The receipt now lasts from the delivery of
the prompt and stays valid while Agent view is watching the refused editor. Reinstall managed Herdr on the host to get this.
