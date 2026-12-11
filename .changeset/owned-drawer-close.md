---
"@lazysh/client": patch
---

fix(test): close only a settled owned Android hosts drawer

Native acceptance now distinguishes the logically closed slide-out from one visible, settled and hit-testable drawer control. It performs one real touch only, retaining bounded hit evidence when the drawer cannot be closed.
