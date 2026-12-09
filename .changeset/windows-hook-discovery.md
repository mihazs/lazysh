---
"@lazysh/client": minor
---

feat(hooks): find agents and profiles on a Windows host and offer managed hook setup only for providers it qualifies

The Hooks panel now lists the agent executables (found through `PATH` and `PATHEXT`) and profile folders (under `%USERPROFILE%`) of a Windows host, and accepts Windows drive and share paths as profile roots. A Windows host manages only Claude Code, OpenCode, Cline and Amp; every other agent is listed as manual setup and the panel does not offer to inspect or install it. The discovery schema gains no field and `managedSetupSupported` stays true while the host qualifies at least one provider. The app-driven acceptance against a real Windows companion is tracked in #1961.
