---
"@lazysh/client": patch
---

fix(test): tap the terminal before the Appium typing spec starts typing

The Android Appium typing and Backspace spec (#1208) now focuses the terminal with a tap, as the other keyboard specs do, instead of relying on the soft keyboard still being carried over from the host-key dialog, which made it fail on slow emulators. Test-only; no app behavior changes.
