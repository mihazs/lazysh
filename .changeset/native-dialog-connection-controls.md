---
"@lazysh/client": patch
---

fix(agents): keep recognized dialogs native while their input connection changes

Recognized agent menus, checklists and ordinary text forms no longer direct users to Terminal. The same native controls and form draft stay visible while input is busy or disconnected; reconnecting does not send any key or draft. Unsupported secret and startup-only text input are still refused safely.
