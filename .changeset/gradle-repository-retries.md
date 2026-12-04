---
"@lazysh/client": patch
---

fix(ci): back off inside Gradle when Maven Central answers 429 in Android builds

Android CI, release and F-Droid Gradle builds now retry a throttled repository response up to 8 times with a 2 second exponential initial backoff, instead of the Gradle defaults of 3 tentatives and 125 ms. No default for users changes; the Gradle cache key changes once because it hashes `gradle.properties`.
