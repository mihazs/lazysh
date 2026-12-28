---
"@lazysh/client": minor
---
feat(agents): read Cline CLI conversations in the Agent view

A Cline CLI pane (3.0.77 or a compatible session file) opens its conversation, read only: there is no message box, and nothing is written to Cline. Also fixes the managed Cline hook, which reported nothing on Cline 3.0.77. Install the hook again from the Agents hook setup to get both.
