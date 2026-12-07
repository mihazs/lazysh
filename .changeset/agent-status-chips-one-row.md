---
"@lazysh/client": patch
---

fix(agents): keep the Agent view status chips on one row that scrolls sideways

The model chip and the running, shell and monitor counters under the message field wrapped onto up to three rows on a phone and took height from the conversation. They now stay on one row; what does not fit scrolls sideways with a soft fade at the clipped edge, and a swipe on the row scrolls it without switching views. The lists the counters open still open below the row.
