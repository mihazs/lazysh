---
"@lazysh/agent": patch
---

fix(agents): open Codex sessions that used /review or /side in the Agent view

The Agent view refused such a session as a whole (older apps showed `Remote command exited with status Some(1)`). A review now shows its work and result, and a side chat shows its own messages. Update the host companion to get the fix.
