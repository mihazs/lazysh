---
"@lazysh/client": patch
---

fix(ui): let the theme QR scan open the camera in the Linux desktop app

**Scan QR with camera** failed with a camera error on Linux. The app's own window now gets the camera when you start a scan; preview pages shown from a host still cannot ask for it.
