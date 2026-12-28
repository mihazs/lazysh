---
"@lazysh/client": patch
---

perf(agents): stop working status rings from keeping the processor busy while a full board is open

The ring of a working agent now turns three times and then stands still as a partial arc, instead of spinning for as long as the row is shown. It still does not move under reduced motion. With 32 working agents on the All hosts board, measured on Linux with software rendering, WebKit CPU fell from 205 % of one core to 4 %.
