---
"@lazysh/client": patch
---

fix(agents): keep unsupported dialogs and startup states in Agent view

Unknown dialogs and secure prompts remain native read-only without asking the user to switch to Terminal. Native reconnect, launch, session and history controls stay in place; secrets are not collected through ordinary input.
