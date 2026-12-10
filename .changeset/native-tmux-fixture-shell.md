---
"@lazysh/client": patch
---

fix(test): use the owned fixture shell in native tmux handback

The native Android verification explicitly starts its private tmux panes with the same shell on every runner and checks the shell before attachment. It still requires the original outer shell to resume after the private server exits; no app or terminal behavior changes.
