---
"@lazysh/agent": patch
---

fix(agents): list an npm-installed Codex or Copilot CLI once on a Linux host

Where the npm package's `node` loader stays running as the parent of the native binary, the Agents page listed both. It now lists only the binary.
