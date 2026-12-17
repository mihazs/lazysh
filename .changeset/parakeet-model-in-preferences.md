---
"@lazysh/client": minor
---

feat(settings): manage the Parakeet dictation model in Preferences without a session

Preferences → Dictation models now also downloads and removes the local Parakeet model without an open terminal session. Voice keeps engine choice and recording and links to the page. The page is locked while dictation records or transcribes or cancelled native work is still finishing, and closing it cancels only its own download.
