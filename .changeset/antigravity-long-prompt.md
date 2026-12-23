---
"@lazysh/client": patch
---
fix(agents): keep a long Antigravity message instead of ending the conversation and losing it

A message over 32 KB of UTF-8 (for example 17,000 accented characters) was accepted by the box, refused by the host, and the conversation closed with the text gone. A longer paste was also silently cut at 32,768 characters. The whole text now stays in the box with a note about the limit, and Send is off until it fits.
