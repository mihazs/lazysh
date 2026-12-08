---
"@lazysh/client": minor
---

feat(agents): write composer edits into the agent's input box as minimal edits, with a Syncing note and Retry

When you add text to the end of the Agent view composer, only the new text is pasted into the agent's input box on tmux, and the box is read back; anything else still clears the box and pastes the whole text. A box whose caret was in the middle of a line is now cleared from the end of that line, so no tail is left behind. A line under the field says Syncing while the write runs, and "Not mirrored" with the reason and a Retry button when it fails. A recalled history entry in the box is never written over.
