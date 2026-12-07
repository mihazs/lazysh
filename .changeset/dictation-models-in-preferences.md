---
"@lazysh/client": minor
---

feat(settings): manage Whisper dictation models in Preferences without a session

Preferences now has a Dictation models page that downloads, imports and removes local Whisper models without an open terminal session. Voice keeps model choice, language and recording, and links to the page. The page is locked while dictation records or transcribes, and Voice cannot start recording while it is open. Parakeet and Apple assets still live in Voice.
