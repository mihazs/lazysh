---
"@lazysh/client": minor
---

feat(agents): offer Gemini, Qwen, Kimi and Cursor approval flags when starting an agent

The New agent launcher offers the `--yolo` flag for Gemini CLI, Qwen Code, Kimi Code CLI and Cursor Agent as an explicit choice. It remains off by default and is remembered only when you opt in; the review step shows the flag and its effect. Kimi still asks for risky actions, questions and plans; Cursor retains explicit deny rules.
