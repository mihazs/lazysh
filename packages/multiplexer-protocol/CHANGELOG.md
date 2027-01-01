# @lazysh/multiplexer-protocol

## 2.74.0

No changes in this release.

## 2.73.0

No changes in this release.

## 2.72.0

No changes in this release.

## 2.71.1

No changes in this release.

## 2.71.0

No changes in this release.

## 2.70.0

No changes in this release.

## 2.69.0

No changes in this release.

## 2.68.0

No changes in this release.

## 2.67.0

No changes in this release.

## 2.66.0

No changes in this release.

## 2.65.0

No changes in this release.

## 2.64.0

No changes in this release.

## 2.63.0

No changes in this release.

## 2.62.0

No changes in this release.

## 2.61.0

No changes in this release.

## 2.60.1

No changes in this release.

## 2.60.0

No changes in this release.

## 2.59.0

No changes in this release.

## 2.58.0

No changes in this release.

## 2.57.0

No changes in this release.

## 2.56.0

No changes in this release.

## 2.55.4

No changes in this release.

## 2.55.3

No changes in this release.

## 2.55.2

No changes in this release.

## 2.55.1

No changes in this release.

## 2.55.0

No changes in this release.

## 2.54.3

No changes in this release.

## 2.54.2

No changes in this release.

## 2.54.1

No changes in this release.

## 2.54.0

No changes in this release.

## 2.53.0

No changes in this release.

## 2.52.0

No changes in this release.

## 2.51.0

No changes in this release.

## 2.50.0

### Patch Changes

- refactor(build): move the pure tmux, Herdr and Zellij parsers and command builders into a Tauri-free crate ([#5107](https://github.com/mihazs/lazysh/pull/5107))

  <details><summary>Details</summary>

  Slice 2b of #2743. `packages/multiplexer-protocol` holds the tmux-family tree parser and action command builder, the server selection, the Herdr snapshot parser and action builder, and the Zellij tab, pane and client parsers with their pure tests. The app re-exports them and behaves as before.

  </details>
