---
"@lazysh/client": minor
"@lazysh/agent": minor
---

feat(agents): show each workflow agent's prompt, result, error and attempt, and the run's arguments and return value

The Explore view of a Claude Code workflow now lists, under each agent, its model, attempt, prompt, result or error, and at the top the script name, arguments, return value and run error. Long text is cut and opens with Show more. An older companion simply omits these fields.
