---
"@lazysh/client": patch
---

fix(agents): show a Gemini CLI model switch before the next reply

A model picked with `/model` in the Gemini CLI terminal showed in the Agent view only after the next reply. On tmux the
model chip and header now follow Gemini CLI's footer. Changed default: while Gemini CLI is on automatic selection they
read `Auto`, as its footer does, instead of the model that wrote the last reply.
