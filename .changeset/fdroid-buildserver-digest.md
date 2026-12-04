---
"@lazysh/client": patch
---

fix(release): pin the F-Droid buildserver image to a digest that still exists

The release source build failed to start because the previous pinned digest was removed from the registry.
