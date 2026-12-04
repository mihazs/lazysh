---
"@lazysh/agent": patch
---

fix(devices): resolve Windows Android SDK tools from the companion's working directory

Windows companions now honor relative and empty Android SDK PATH entries when discovering devices and emulators.
