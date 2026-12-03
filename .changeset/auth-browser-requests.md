---
"@lazysh/client": minor
---

feat(auth): open pages requested by a host after consent

Open the pages a program on the host asks for on this device. With the browser shim installed on a host (off by default), a program that wants a browser (`gh auth login --web`, `aws sso login`, `xdg-open`, `$BROWSER`) now shows a banner naming the page and the program, with Open once, Always for this host and Deny. Allowing binds the port the page returns to, then opens the page in an in-app tab on a phone or the default browser on a desktop. Settings, General, Sign-in on hosts gains Open host browser requests on this device (Ask, Always or Never, per host) and shows the shim's state on the open session's host. The default is Ask, and a host without the shim changes nothing.
