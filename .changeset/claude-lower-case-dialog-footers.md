---
"@lazysh/client": patch
---

fix(agents): show Claude Code 2.1.354's dialogs as cards in the Agent view again

Claude Code 2.1.354 writes its key names in lower case, so the folder trust, project MCP, API key and Bypass Permissions pages, `/model`, `/theme`, `/export`, `/memory` and `/hooks` were no longer answerable cards. They are again. A freshly started agent on managed Herdr also needs the updated Herdr build to answer the new folder trust page. `/add-dir` and `/release-notes` were redrawn and are not covered yet.
