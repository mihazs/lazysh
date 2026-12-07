---
"@lazysh/client": patch
---

test(browser): assert the host browser is idle within two seconds of the Host browser view being hidden

The opt-in Linux CPU measurement now defines idle as at most half the active CPU, or 10% of a core, and fails when the browser stays busier than that between one and two seconds after the pause. The numbers and the definition are in the host browser feasibility page.
