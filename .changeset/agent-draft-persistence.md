---
"@lazysh/client": minor
---

feat(agents): keep the Agent composer draft per conversation across reloads and reconnects

The text typed in the Agent view message box, and the files attached to it, are now kept on this device for each conversation of each host. Switching to another agent session and back, reloading, restarting the app or reconnecting brings the draft back. Drafts are cleared when sent, kept for 30 days and not shared between devices.
