---
"@lazysh/client": patch
---

fix(macos): draw Japanese, Chinese and Korean text in the native terminal

With the Native engine on macOS, this text showed as empty boxes. It is now drawn with a font that ships with macOS. Emoji are still boxes (#5350).
