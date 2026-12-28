---
"@lazysh/client": minor
---

feat(agents): send prompts over 64 KiB to Gemini CLI and Grok Build on tmux

As with Claude Code and Codex, the draft is staged, pasted once into the agent's empty input box and kept in the app until the conversation shows the exact text. It needs tmux 3.8 or later and an updated host companion. Gemini CLI drafts with whitespace at the start or end, and Grok Build drafts with tabs, stay in the app with an explanation, because those agents would change them.
