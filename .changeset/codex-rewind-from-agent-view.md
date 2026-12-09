---
"@lazysh/client": minor
---

feat(agents): rewind a Codex conversation from the Agent view and edit an earlier message

For Codex 0.174.0 in tmux, Zellij and Herdr, **Rewind to an earlier message** in the Agent view options opens Codex's own rewind (Esc, Esc) and shows the terminal so you pick the message there. **Edit and resend from here** on a message presses Esc, Esc, Left once for each later message and Enter, and puts that message in the composer to edit and send again. Each key is pressed only after the screen is read again and shows the screen it was chosen from. The agent must be idle with an empty input box, nothing is pressed otherwise, and the plan stops with a note if Codex shows another screen or puts back another message. It rewinds the conversation only: Codex restores no files, and no key of the plan could ask it to.
