---
"@lazysh/agent": patch
---

fix(host-browser): a burst of input no longer leaves the host's mouse button held

The relay forwards at most 240 input messages a second. When a long or repeated Select drag passed that limit,
the release was refused along with the rest and the page kept the button down. The release of a press that
reached the page now always goes through.
