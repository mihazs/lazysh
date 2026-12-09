---
"@lazysh/client": minor
---

feat(agents): step back through a multi-page question dialog and see the chosen answers on its review page

A Claude Code question with several pages now has Back, Next and Cancel the question in the Agent view. They send the terminal's left arrow, right arrow and Escape, and only while the terminal still shows the page the card shows. The review page lists the answers the terminal shows, also ones given or changed there.
