# Phone task paths

The task map for [#668](https://github.com/mihazs/lazysh/issues/668): how far each phone task is, what is on screen when you arrive, and how much of the screen the terminal keeps.

`apps/client/e2e/phone-task-paths.spec.ts` walks these paths and prints the table below. Run it again after a navigation or layout change:

```sh
cd apps/client && bunx playwright test e2e/phone-task-paths.spec --project=phone
```

## What was measured

Frontend of `main` at `40e9628b0`, 2026-12-23, in Playwright Chromium with touch, default settings, and a synthetic native bridge: one saved SSH host with a stored credential and one Herdr server with two agents. The failing case makes the Herdr listing and the companion report read fail. This is browser evidence. It says nothing about a real SSH connection, the native splash, Android Back, SwiftKey, TalkBack or performance.

| Screen | Stands for |
| --- | --- |
| 393×852 | the reference phone of the [first study](android-workspace-benchmark.md) |
| 360×640 | a narrow, short phone |
| 291×631 | 393×852 with everything 135% larger; Android's text-only font scale is a different thing and was not measured |

The keyboard is played by shrinking the window by 320 px, at most 40% of the height, as Android resizes it.

## Map

A step is one tap or one swipe. Each path starts where the one above it ended.

| Task | 393×852 | 360×640 | 291×631 |
| --- | --- | --- | --- |
| Start → saved host → Skip the host sheet → terminal | 2 | 2 | 2 |
| Terminal grid and share of the screen height | 46×36, 85% | 42×28, 88% | 34×27, 86% |
| Same, keyboard up | 46×22, 83% | 42×15, 78% | 34×15, 79% |
| Terminal → first live Herdr agent | 1 | 1 | 1 |
| Live agents → first recorded report | 1 | 1 | 1 |
| Activity → terminal | 1 | 1 | 1 |
| Terminal → AI usage | 1 | 2 | 2 |
| AI usage → the same terminal | 1 | 1 | 1 |
| Agents → AI usage → back to Agents | 2 | 2 | 2 |
| Terminal → Files, Diff or Preview | 3 and a scroll | 3 and a scroll (Files) | 3 and a scroll (Files) |
| Files, Diff or Preview → the same terminal | 1 | 1 | 1 |
| Terminal → Preferences | 3 | 3 and a scroll | 3 and a scroll |
| Failing host: start → saved host → terminal | 1 | 1 | 1 |
| Failing host: terminal → why no agent is listed, with retry | 1 | 1 | 1 |
| Failing host: → why no activity is listed | 1 | 1 | 1 |

Apart from the rows marked with a scroll, each target was whole inside the screen on arrival and the page never scrolled sideways. At 360×640 and 291×631, Diff and Preview were visited after Files, with the Workspaces page still scrolled to the grid.

## Hierarchy, back and disclosure

A review of what `main` does against the map, not an owner review.

- **Hierarchy.** The terminal is the base view. The side page holds Agents, Workspaces and Connections, and Agents shows work first: live agents, then the Activity section one tap away. It reopens on the section you left.
- **Back.** A view opened from the terminal returns to it, on the same mounted terminal. Usage opened from Agents has Back (to Agents) and Return to terminal (from Agents, one more step).
- **Drafts.** Unsent composer text survived a visit to AI usage, and the composer stayed on screen with the keyboard up.
- **Disclosure.** A host with a stored credential connects from its row, without the connection dialog. When the host has sessions or recent directories to offer, a sheet covers the terminal until you pick one or Skip; no field takes focus and raises the keyboard while it is open. The failing host offers nothing, so no sheet appears.
- **Short screens.** At 700 px of height or less the terminal drops its status row, so the usage shortcut moves into the side page and costs one more step.
- **Gap.** The spaces list sits above the Workspace tools grid, so the tools need a scroll, and more spaces push them further: [#5308](https://github.com/mihazs/lazysh/issues/5308).

## Still unmeasured

Physical-device behaviour stays with the owners of each outcome: the cold start on a Galaxy S23+ with the published build ([#582](https://github.com/mihazs/lazysh/issues/582)) and a TalkBack review of the text density on the same phone ([#585](https://github.com/mihazs/lazysh/issues/585)). Android system Back, SwiftKey and rendering speed are not covered by this map.
