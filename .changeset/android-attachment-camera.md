---
"@lazysh/client": patch
---

fix(android): open the camera from the attachment Photo button

On Android 11 and newer, Photo or camera opened the file picker because the app could not see the camera app. It now
opens the camera, and the picture you take is added to the attachment draft without being uploaded.
