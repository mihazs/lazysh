---
"@lazysh/client": patch
---
fix(agents): stop a question card's keys once a second question is pending

In the Agent view, an answer that takes several keys (a multi-select, a typed answer, a review page) kept sending them after its card had turned read-only because another question, even an identical one, was still unanswered. The remaining keys are now withheld.
