---
"@lazysh/client": patch
---

fix(agents): preserve the full initial launch text when it exceeds the command argument limit

The native launcher no longer silently clips pasted text at 2,000 characters. Review retains the entire text and reports the existing UTF-8 byte limit without sending a launch request. Arbitrary-size initial draft handoff is a separate follow-up.
