---
"@lazysh/client": patch
---

fix(agents): offer Skip and Back on a long Codex follow-up draft

A follow-up question whose draft answer takes more than one line in Codex showed only "not recognized yet". The Agent view now shows the question and the draft, with Skip and the other navigation. It still does not submit or clear that draft.
