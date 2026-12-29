---
"@lazysh/client": patch
---

fix(terminal): draw emoji on macOS and iOS, and CJK text on iOS, in the native terminal

With the Native engine, emoji showed as missing-glyph boxes on macOS, and on iOS so did Japanese, Chinese
and Korean text. They are now drawn with the fonts of the machine.
