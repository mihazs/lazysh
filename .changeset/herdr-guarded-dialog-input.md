---
"@lazysh/client": minor
---

feat(agents): answer an agent dialog from the Agent view through the guard on a guarded Herdr pane

On a managed guarded Herdr, the Agent view now sends a question or list-dialog answer (an option's digit, the Submit row, arrows with Enter, Escape) through the guarded input: the host writes the keys to the verified pane itself, and for a list pick or dismiss only while the pane still shows the dialog the card was read from. A stock Herdr keeps its own `agent send-keys`. A managed Herdr built before this release refuses the new inputs, so update the managed Herdr on the host to answer dialogs from the Agent view there.
