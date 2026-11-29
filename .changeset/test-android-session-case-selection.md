---
"@lazysh/client": patch
---

fix(test): run only the native session case in the Android terminal session and Mosh resize jobs

The runner now selects `NativeTerminalSessionTest#aNativeSessionDrawsTheShellTakesTypingAndIsDrawnAgainAfterStopAndStart`, so the class's skipped SwiftKey case no longer fails the report check. Test infrastructure only: the application is unchanged.
