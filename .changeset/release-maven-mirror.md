---
"@lazysh/client": patch
---

fix(ci): resolve release Android dependencies from the Maven Central mirror first so a 429 cannot fail a release

The release Android job and the F-Droid source build now list Google's byte-identical Maven Central mirror ahead of Maven Central, which stays the fallback. No dependency version, checksum check or app behavior changes.
