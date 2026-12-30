---
"@lazysh/agent": patch
---

fix(agents): show an achieved Kimi Code goal, and keep a Grok Build conversation readable after /goal resume

Kimi Code removes a goal the moment it completes, so the Agent view never showed it as achieved. It now stays until the next goal. A Grok Build conversation could stop loading once a prompt cancelled before its reply was sent again, as /goal resume does.
