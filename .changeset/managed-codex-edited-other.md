---
"@lazysh/client": minor
---

feat(herdr): edit existing Codex custom answers natively on managed hosts

Updated managed Herdr guards verify the live caret of a complete single-line Other answer before moving to its end, clearing or submitting it. Older guards retain ordinary question controls without admitting unsupported editor keys; ambiguous or wrapped answers stay read-only.
