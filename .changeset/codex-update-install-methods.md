---
"@lazysh/client": patch
---

fix(agents): offer Skip on Codex's update page for standalone, Bun, pnpm and Homebrew installs

On a managed Herdr host, a freshly started Codex that was not installed with npm now accepts **Skip** on its update page. On a narrow terminal, the standalone installer's command is also shown without a stray space inside its address.
