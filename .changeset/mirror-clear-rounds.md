---
"@lazysh/client": patch
---

fix(agents): keep mirroring the composer into the agent's input box when a clear leaves text

Claude Code draws its suggested next prompt back into the input box after every Ctrl+U, and the native engine, Herdr and Zellij read it as typed text, so a clear never saw the box empty and every later write was refused. Emptying the box now repeats Ctrl+E and Ctrl+U while text is left (up to 4 rounds), types over a suggestion that comes back and reads the paste back, and keeps its record of the box in step with each round. A write the host failed is tried again twice before the note shows, and typing on writes again and clears the note.
