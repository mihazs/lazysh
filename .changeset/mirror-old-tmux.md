---
"@lazysh/client": patch
---

fix(agents): keep the agent's input box filled on tmux older than 3.5

On tmux 3.4 and older, as on Ubuntu 24.04, editing a draft in the Agent view emptied the agent's input box and then could not write the draft back. A single line is now written. A draft with line breaks or tabs still needs tmux 3.5 or newer to reach the box, and the box is no longer cleared for it.
