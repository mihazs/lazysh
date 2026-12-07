---
"@lazysh/client": minor
---

feat(companion): roll the host companion back from the app to the version the host kept

After **Check for updates**, a host whose companion can update itself and kept a previous version shows **Roll back to X.Y.Z**. The host restores that copy itself and nothing is downloaded on this device. The app binds the rollback to the digest of the kept copy it just read, so if another update replaced it first the host refuses and the panel asks you to check again. English, Portuguese and Spanish.
