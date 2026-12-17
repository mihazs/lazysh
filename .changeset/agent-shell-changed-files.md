---
"@lazysh/client": minor
---

feat(agent): list the files a shell command changed in the Agent view

A successful shell command in the Agent view now lists the files its text plainly writes (redirects, tee, touch, rm, mv, cp and sed -i) under "Files this command appears to have changed", with Open in Files and Open in Diff buttons. Paths the shell would expand and relative paths after a cd are left out.
