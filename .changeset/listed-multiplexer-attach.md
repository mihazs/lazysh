---
"@lazysh/client": patch
---

fix(multiplexer): check listed Herdr and Zellij sessions before attachment

Selecting a listed session now checks that it still exists instead of deliberately creating it when already missing. Named Open/create keeps its previous behavior. Herdr can still disappear between this check and its use-or-create command.
