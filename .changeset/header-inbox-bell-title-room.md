---
"@lazysh/client": patch
---

fix(client): keep the session title readable on a phone when the header inbox bell has nothing to report

Between 361px and 600px wide, the header's inbox bell shows only while an agent needs you, or in a browser preview where it explains why the inbox is unavailable. Workspace tools and the side menu still open the inbox.
