---
"@lazysh/client": minor
---

feat(browser): control the host's browser from the Host browser tool with taps, scrolling, text and keys

The Host browser tool now has a **Control** switch, off at every start and whenever the view stops being live. While it is on, a tap, a long press, a drag and the phone keyboard reach the host's browser; while it is off nothing is sent. The tool hides **Zoom page** and explains the page-zoom and text-composition limits when Firefox reports them. Local frame zoom remains available.

Device clipboard paste stays off.

If browser input or a pause change cannot be delivered, the session ends and shows an error. An interrupted control change may also end the session.
