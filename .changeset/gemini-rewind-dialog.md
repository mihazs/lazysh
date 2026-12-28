---
"@lazysh/client": minor
---

feat(agents): rewind a Gemini CLI conversation from the Agent view

On tmux, **Rewind to an earlier message** and **Edit and resend from here** open Gemini's own list; you pick the prompt and what to restore there, and a choice that reverts code takes a second tap. The picked prompt comes back to the composer (send it from the terminal for now). A `/rewind` opened in the terminal is answered the same way, and Gemini's input box is now read in phone-wide panes.
