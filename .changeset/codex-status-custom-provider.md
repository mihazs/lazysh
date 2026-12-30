---
"@lazysh/client": patch
---

fix(agents): show the Codex Session status card when Codex uses a custom model provider

With a custom `model_provider`, `/status` showed no card in Agent view. It now opens, switches tabs and closes like with the built-in provider.
