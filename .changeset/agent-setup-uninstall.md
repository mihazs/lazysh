---
"@lazysh/agent": minor
---

feat(agent): add `lazysh-agent setup` and `uninstall` for the browser shim and hooks, with repair after an update

One idempotent command now checks, applies and repairs the browser shim and the lifecycle hooks of detected agents, and records what you opted into in the companion state directory. `setup --check --json` reports without writing, `setup --apply` is a no-op the second time, and `setup --repair` (also run once on the first `snapshot` of a new companion version) re-links a dangling shim wrapper and re-binds a hook whose companion path moved, only for recorded items. `uninstall` removes the recorded items and restores every shell startup file byte for byte. Nothing changes on a host until you apply it; `browser-shim` and `hooks` keep working as before.
