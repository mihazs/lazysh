---
"@lazysh/client": patch
---

fix(agents): keep Codex answer controls usable if the question remains open

An acknowledged Enter is followed by a bounded live-screen check. If the question did not advance, the native card reports that it is still open and never repeats the key automatically.
