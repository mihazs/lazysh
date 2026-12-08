---
"@lazysh/client": minor
---

feat(agents): take the text of the OpenCode input box into the Agent view composer

Text typed in the OpenCode terminal box, on its start screen or in a session, becomes the Agent view composer draft with the same rules as Claude Code and Codex: the view typed in last wins, and a box that cannot be read exactly (a pasted-text token, a screen that is not the box) is left alone. The composer text is not written back into OpenCode's box yet.
