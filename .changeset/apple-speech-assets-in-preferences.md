---
"@lazysh/client": minor
---

feat(settings): manage Apple speech language assets in Preferences without a session

Preferences → Dictation models now also installs and releases Apple SpeechAnalyzer language assets without an open terminal session. Voice keeps engine and language choice and links to the page. The page is locked while dictation records or transcribes, and closing it cancels only its own install.
