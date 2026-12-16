# Development workflow

Use trunk-based development.

- Fetch the latest `main` before starting work. Create every work branch and worktree from `main` or `origin/main`.
- Never create a branch from another branch. Every work branch starts at the current `origin/main`, with `git fetch origin` first and then `git worktree add -b <type>/<short-name> ~/dev/.worktrees/<name> origin/main`. Never run `git checkout -b` or `git switch -c` while a feature, fix, docs, release or backup branch is checked out, and never use another branch, a tag or a detached commit as the start point. Do not create stacked pull requests: a pull request's base is always `main`.
- Before the first push of a branch, check that `git merge-base --is-ancestor origin/main HEAD` succeeds and that `git log --oneline origin/main..HEAD` lists only your own commits. If it carries someone else's commits, recreate the branch from `origin/main` and cherry-pick only yours. Sync with `main` by rebasing onto `origin/main`, never onto another feature branch.
- Target `main` for every pull request and merge completed work into `main`.
- If a change depends on another change, merge that prerequisite into `main` first, then start the dependent branch from updated `main`.
- Keep branches short-lived. Track work with GitHub issues, the project board, and pull requests.
- Never open draft pull requests. Open a PR only when its change is complete and locally verified, then drive it to merge. There is no limit on open pull requests: open each one as soon as it is complete and verified, and never hold finished work back waiting for a free slot.
- Review changes, address findings, and run relevant checks. Once ready, merge autonomously; do not leave a ready pull request open awaiting user confirmation.
- Every completed user-facing milestone must lead to a published version. Follow the release policy in `CONTRIBUTING.md`; version preparation or a merge alone is not delivery. Verify the public release and its assets before reporting the milestone released.
- Test-only changes, including changes to fixtures and test infrastructure, must never trigger a release. Do not add a Changesets fragment, bump a version, or publish a release for a test-only PR. Merge it normally after checks pass; a later product release may include the test commits without being triggered by them. This rule takes precedence over release and template guidance for test-only work.
- Release every completed user-facing issue; do not batch finished work into a later release. After a PR with a user-facing changeset merges, merge the regenerated Changesets version PR (`chore(release): version lazysh packages`) as soon as its `release-tools` check passes, then verify the published GitHub release and its assets before reporting the issue released. Do not hold other ready PRs to keep releases separate; the next version PR ships whatever merged meanwhile.
- Create every Git worktree under `~/dev/.worktrees/`.

# Continuous delivery without waiting

Keep the PR, issue, and release queues moving in every implementation session.

- At startup, on resume, and before handing work back, reconcile open PRs, newly merged PRs and their linked issues, the current Changesets version PR, and the latest public release. Fix actionable failures, conflicts, or stale metadata and advance every merge-ready PR under the existing driver and required checks. Continue independent work while a real dependency is pending. Record the exact outstanding check, owner, or dependency on each affected issue.
- Start the release follow-through as soon as a user-facing PR merges. Use the Version run for current `main`, advance its regenerated version PR as soon as the release gates pass, and verify the published version and assets. If a superseded Version run is still queued with no runner or executed steps and blocks the confirmed pending successor for current `main`, verify that the older run's exact-main guard would skip release preparation, then cancel only that superseded run. Preserve the current run and all release gates.

- Open a pull request only when its slice is complete, tested and shippable on its own (including relevant tests and docs, and a Changesets fragment when the change requires a release). It is merged as soon as its required checks are green, so it must never carry half-wired code or work in progress.
- After pushing a pull request, keep implementing the next slice while CI runs. Start the next branch from fresh `origin/main`, or locally on top of the pushed branch when it depends on it, but do not open stacked pull requests: open the dependent pull request after its prerequisite has merged.
- Do not poll CI, sleep on checks or merge your own pull requests when the PR driver is running (`/tmp/lazysh-driver/driver.py`, status in `/tmp/lazysh-pr-status.json`). It squash-merges a pull request when its required checks are green, reruns failed jobs up to twice, approves and merges the Changesets version pull request under its safety conditions, and records `needs-owner` or `needs-rebase`. Read the status at natural breaks and fix those states immediately. A pull request that must not merge yet is listed in `/tmp/lazysh-pr-hold.txt`.
- Without the driver, merge your own pull request when the required checks pass, as described above, and still continue with the next slice instead of waiting.

# Issue tracking

Map all work to GitHub issues before implementing it, and keep the issues current.

- Every request, bug report and follow-up gets an issue first: search for an existing one and extend it, otherwise create it with the issue template (problem, current and expected behavior, scope, acceptance criteria, test strategy, dependencies). Link child issues to their epic as sub-issues and add them to the project board.
- State the priority in the issue (P0 blocks use of the app, P1 core, P2 later) and order the work by it.
- Every pull request references its issue. Use a separate `Closes #N` directive for each issue whose implementation and required acceptance checks the PR delivers. Use `Refs #N` for a related issue with remaining work, and record the exact unchecked criterion or linked follow-up on that issue.
- Update the issue and its project-board state when work starts, a PR opens or merges, a blocker changes, or a release is verified. Keep acceptance checklists, dependencies, and child issues current. Link the exact PR, check, or verified release when it explains the change.
- Immediately after merge, and during each reconciliation pass, confirm that every resolved issue is closed. If GitHub missed it, close it manually with the merged PR and acceptance evidence. Record publication as pending if it is the only outstanding step, then add the verified release and assets when they ship. Keep genuinely unfinished work open in its existing issue or a linked follow-up with its exact acceptance condition. Close duplicate or obsolete issues only when current evidence identifies their replacement or why the reported behavior no longer applies.
- Work discovered while implementing becomes a new linked issue, not unrecorded scope.

# Continuing implementation

Treat “continue”, “resume”, and “keep implementing” as requests to execute the
unfinished objective in the conversation. Across sessions, use
`lazysh-history-research` and the installed ai-memory handoff skill to recover it,
then verify progress against the checkout, open PRs, linked issues, and the live
roadmap in `docs/roadmap.md`. Memory supplies evidence of prior work; the current
user request supplies authorization.

Context recovery, a plan, a status report, or completion of one issue does not
finish a request to keep implementing the broader roadmap. After recovery, take
the next actionable acceptance criterion through implementation and relevant
checks; review and merge ready work using the workflow above, then continue with
the next remaining item in the requested scope. Join an existing PR for that work
instead of starting a duplicate. Keep progress updates in commentary.

End the turn when the requested scope is complete, the user asks to stop or pause,
or further progress requires specific missing input, access, or an external event.
If one item is blocked, continue independent work in scope when available; report
the exact blocker and remaining work when no such work remains. Do not require
the user to invoke Codex `/goal` or repeat “continue”. Create a goal only when
explicitly requested. A recap-only or planning-only request remains read-only.

# Naming

- Commit messages and PR titles must follow [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/): `<type>[optional scope][!]: <description>`. Use a nonempty description and one of `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, or `revert`. Examples: `fix(ssh): preserve the original host binding`, `docs: clarify setup`, and `feat(sync)!: change the export format`. Include a breaking-change explanation when using `!` or a `BREAKING CHANGE:` footer.
- Name new human work branches `<type>/<short-kebab-case-description>`, using the same type list and lowercase ASCII words separated by single hyphens. Examples: `feat/zellij-tab-quick-access`, `fix/ssh-host-binding`, and `docs/conventional-naming-rules`. Do not use spaces, underscores, extra path segments, or trailing hyphens.
- `main` and the Changesets-managed `changeset-release/main` branch are exceptions to the work-branch format. Keep the automated release commit and PR title `chore(release): version lazysh packages` compatible with the rule. Naming does not change the requirement to branch from and target `main`.
- Apply these rules to new work; do not rewrite historical commits or rename existing branches solely to conform.

# Issues and pull requests

Use the issue and PR templates in `.github/`, adapted from `akitaonrails/ai-memory`. Keep every required section, state checks accurately, and mark inapplicable checks with a reason. A user-facing change is recorded by its Changesets fragment, which is the changelog entry: first line `type(scope): headline` (a Conventional Commits type, a user-facing headline of at most 110 characters), then an optional blank line and details that call out changed defaults. A separate `CHANGELOG.md` `[Unreleased]` entry is no longer required; see `CONTRIBUTING.md`, "Changelog entries". The templates do not override the trunk-based workflow above.

# Bug fixes

Every bug fix adds a regression test at the lowest layer that reproduces the bug (Vitest or `cargo test`, Playwright, an instrumented test, then Appium; an Appium test too when the bug only exists on a device), shows it failing on the parent commit, and adds or updates its row in `docs/regression-tests.md`. A `fix(...)` PR ticks one box of "Regression test" in the PR template: "Added" with the test, or "Not applicable" with the reason (an existing test already covers it, or no layer can reproduce it and a follow-up issue is linked); the `regression-test` check reads it. Never weaken or delete an existing test to land a fix. Steps: `docs/how-to/write-and-run-appium-tests.md#add-a-regression-test-for-a-bug`.

# Zero duplication

If jscpd detects any duplicates, the pre-commit hook must fail. Refactor duplicated
code with DRY until the repository scan reports zero clones. Do not bypass the
hook, baseline existing clones, relax detection thresholds, or exclude handwritten
source/tests to make it pass. Keep vendor, generated-artifact and legal-notice
scope explicit and preserve third-party attribution. The hook prints this
instruction after every actual run, whether it succeeds or fails.
