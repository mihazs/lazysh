---
"@lazysh/client": patch
---

fix(terminal): restore gestures when the keyboard erases its composing word

The xterm renderer now restores gestures after the Android WebView confirms that a keyboard deletion ended composition, even when the browser omits its composition-end event.
