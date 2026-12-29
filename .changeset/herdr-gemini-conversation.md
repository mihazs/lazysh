---
"@lazysh/client": minor
"@lazysh/agent": minor
---

feat(agents): follow a Gemini CLI conversation on a Herdr pane in the Agent view

The pane is named by the companion's own Gemini CLI hook report, so the conversation appears from its first prompt and needs
the companion on the host. It takes a message, a draft, Stop and the screen read, on stock and managed Herdr. Before each
one the host checks that Gemini CLI still runs in that pane and that its report still stands. Gemini CLI reports nothing on
`/resume`, so until the next prompt the view still shows the session from before it.
