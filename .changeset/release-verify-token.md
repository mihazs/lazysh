---
"@lazysh/client": patch
---

fix(release): authenticate the post-publication Herdr check so a correct release no longer ends red

The check that downloads the published Herdr assets ran anonymously and hit the GitHub API rate limit, which outlasted its retries. It now receives the workflow token, which it sends to api.github.com only.
