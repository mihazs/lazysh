# @lazysh/host-base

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

No changes in this release.

## 2.49.1

No changes in this release.

## 2.49.0

No changes in this release.

## 2.48.1

No changes in this release.

## 2.48.0

No changes in this release.

## 2.47.2

No changes in this release.

## 2.47.1

No changes in this release.

## 2.47.0

No changes in this release.

## 2.46.7

No changes in this release.

## 2.46.6

No changes in this release.

## 2.46.5

No changes in this release.

## 2.46.4

No changes in this release.

## 2.46.3

No changes in this release.

## 2.46.2

No changes in this release.

## 2.46.1

No changes in this release.

## 2.46.0

No changes in this release.

## 2.45.2

No changes in this release.

## 2.45.1

No changes in this release.

## 2.45.0

No changes in this release.

## 2.44.4

No changes in this release.

## 2.44.3

No changes in this release.

## 2.44.2

No changes in this release.

## 2.44.1

No changes in this release.

## 2.44.0

No changes in this release.

## 2.43.5

No changes in this release.

## 2.43.4

No changes in this release.

## 2.43.3

No changes in this release.

## 2.43.2

No changes in this release.

## 2.43.1

No changes in this release.

## 2.43.0

No changes in this release.

## 2.42.2

No changes in this release.

## 2.42.1

No changes in this release.

## 2.42.0

No changes in this release.

## 2.41.1

No changes in this release.

## 2.41.0

No changes in this release.

## 2.40.1

No changes in this release.

## 2.40.0

No changes in this release.

## 2.39.2

No changes in this release.

## 2.39.1

No changes in this release.

## 2.39.0

No changes in this release.

## 2.38.1

No changes in this release.

## 2.38.0

No changes in this release.

## 2.37.0

No changes in this release.

## 2.36.1

No changes in this release.

## 2.36.0

No changes in this release.

## 2.35.0

No changes in this release.

## 2.34.0

No changes in this release.

## 2.33.0

No changes in this release.

## 2.32.0

No changes in this release.

## 2.31.0

No changes in this release.

## 2.30.0

No changes in this release.

## 2.29.0

No changes in this release.

## 2.28.0

No changes in this release.

## 2.27.0

### Patch Changes

- refactor(build): split the app-lock access lease out of the vault plugin and add a command exec trait ([#4263](https://github.com/mihazs/lazysh/pull/4263))

  <details><summary>Details</summary>

  The second slice of #2743, part one. `AccessState` and `AccessLease` now live in `packages/access-lease`, which depends on Tauri only through an opt-in `tauri` feature; the vault plugin re-exports them and manages the shared state for the command argument, so the app behaves as before. `lazysh-host-base` gains `CmdExec`, implemented by the SSH session and the local host.

  </details>

## 2.26.4

No changes in this release.

## 2.26.3

No changes in this release.

## 2.26.2

No changes in this release.

## 2.26.1

No changes in this release.

## 2.26.0

No changes in this release.

## 2.25.0

No changes in this release.

## 2.24.0

No changes in this release.

## 2.23.1

No changes in this release.

## 2.23.0

No changes in this release.

## 2.22.0

No changes in this release.

## 2.21.0

No changes in this release.

## 2.20.1

No changes in this release.

## 2.20.0

No changes in this release.

## 2.19.0

No changes in this release.

## 2.18.0

No changes in this release.

## 2.17.0

No changes in this release.

## 2.16.0

No changes in this release.

## 2.15.0

No changes in this release.

## 2.14.1

No changes in this release.

## 2.14.0

No changes in this release.

## 2.13.0

No changes in this release.

## 2.12.0

No changes in this release.

## 2.11.3

No changes in this release.

## 2.11.2

No changes in this release.

## 2.11.1

No changes in this release.

## 2.11.0

No changes in this release.

## 2.10.0

No changes in this release.

## 2.9.1

No changes in this release.

## 2.9.0

### Patch Changes

- refactor(build): move the host error, shell quoting and command types into a Tauri-free crate ([#4049](https://github.com/mihazs/lazysh/pull/4049))

  <details><summary>Details</summary>

  The first slice of #2743. `SshError`, `quote` and `Cmd` now live in `packages/host-base`, which depends on `serde` only; the app re-exports them and behaves as before.

  </details>
