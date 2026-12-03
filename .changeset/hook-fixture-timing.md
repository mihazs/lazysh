---
"@lazysh/agent": patch
---

test(hooks): speed up managed hook fixture admission on macOS

The Rust test profile optimizes SHA-256 for fixture hashing. Release builds and executable validation keep their existing behavior.
