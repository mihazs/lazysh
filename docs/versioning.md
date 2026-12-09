# Versioning and milestone releases

lazysh uses Changesets 3.0.3 under Bun 1.4.5 to prepare reviewed version PRs.
All owned private workspace packages listed in `.changeset/bun-lock.ts` form one fixed release group. Their
generated package changelogs describe each release. Version preparation itself
does not publish packages or installers. Merging the reviewed version transition
to main starts the [verified GitHub publication workflow](release-tag-gate.md).
Registry and application-store distribution remain separate.

Every completed milestone must lead to a published version. Delivery includes
the version PR, successful publication gates, and verification of the public
release and all expected assets. Link the released version from the milestone's
issue and project card; a fragment, merge or tag alone is not a release. This
applies to the current version and every future version, without backfilling
historical versions. Existing signing, scan and installer gates remain mandatory.

For a user-facing change, run `bun run changeset` and add a fragment with the
appropriate patch, minor or major impact. The fragment is the changelog entry: its
first line is `type(scope): headline` and the details, including changed
defaults, follow after a blank line (see [Changelog
entries](../CONTRIBUTING.md#changelog-entries)). A separate root `CHANGELOG.md`
`[Unreleased]` entry is no longer required; one that is still added is moved into
the release section when the version is prepared. Select an affected owned
package; the fixed group releases together. The pre-commit hook lints only the
staged fragments; fragments written before the format are not rejected, because
the generator derives a headline and a type from their text. Internal/test-only
follow-up changes can use an
empty changeset (`bun run changeset --empty`) when covered by a planned release.
A completed milestone must have a real version bump, including at least a patch
fragment for an internal/test-only milestone. No registry configuration is needed.
An empty-only plan does not create a version PR: fragments remain until a real
release fragment arrives, and the workflow checks planned releases rather than
the number of fragment files.

## Release notes and changelogs

`.changeset/changelog.mjs` is the Changesets changelog generator. Each fragment
becomes one line in the package changelog,
`- type(scope): headline ([#N](…))`, where `N` is read from the `(#N)` of the
squash commit that added the fragment (no link when it is not there), with the
details inside a collapsed `<details>` block. It adds no commit hashes and no
dependency-update lines. `bun run release:version` then prepends the version's
section to the root `CHANGELOG.md` (`.changeset/changelog-rotate.ts`) with one line per
change and no details, because the duplicate scan covers that file and the collapsed
blocks of two similar fragments of one pull request would be clones, and moves any
hand-written bullets still under `[Unreleased]` into it. The GitHub release notes
(`releaseNotes()` in `.changeset/release-artifacts.ts`) regroup the same lines as
**New**, **Improved**, **Fixed**, **Documentation** and **Under the hood**, merge in
the versions that were prepared but never published with one "Includes the
unpublished versions" line, and end with a pointer to the attached installation guide.
`.changeset/changelog-model.mjs` holds the shared parsing, the legacy classifier and
the rendering; `bun run changelog:preview` prints the pending fragments in the same
grouping. The root history from before the structured changelog stays verbatim under
its own heading in `CHANGELOG.md`; it was not converted into fragments, and generated
package changelogs begin with the first consumed fragment.

The existing PR release-impact selection and review still apply. All work starts
from and targets `main`; the generated `changeset-release/main` branch is reset
from current `main` when the action prepares the next release PR. It is not a
stacked feature branch. Merging an ordinary PR does not publish a release.

## Version authority

Changesets updates the private Bun package versions. `bun run release:version`
then uses Bun's native `pm version --no-git-tag-version` for the root tooling
package and the checked-in release synchronizer for the Rust
workspace version and lockfile. All owned Cargo packages inherit that workspace
version. Vendored `portable-pty` and deep-link versions remain independent.
The App's About action and About description read the same client manifest
version at build time; their translated labels do not embed an independent
version or request it asynchronously from native code.

Bun 1.3.14 left version-only workspace entries in `bun.lock` stale even after
ordinary install or `--lockfile-only --force`. The maintained
`.changeset/bun-lock.ts` compatibility module validates exact owned paths/names,
stable synchronized manifest/native-lock versions and the supported Bun lock
schema before editing only existing workspace-version strings. It retains all
other lock text byte-for-byte, including resolved external dependencies, and
fails closed on unexpected metadata/layout. It neither deletes nor regenerates
the lockfile, installs packages, or resolves dependency versions. Repeated
synchronization with the same version leaves the file unchanged.

Tauri's base config uses its supported `version: "../package.json"` facility.
The actual locked CLI 2.12.4 resolves that path relative to the config directory,
so its parsed config contains the same synchronized client semver. The strict
release gate permits only this exact base path and rejects platform config
version overrides; Cargo packages still inherit the Rust workspace authority.
Desktop Cargo fallback alone does not populate the mobile config: Android would
omit version properties and Apple would default to `1.0.0`. An independently
inspected pre-fix compiled APK reported `versionName=1.0` / `versionCode=1`.
Android's tracked Gradle source reads the generated
`tauri.android.versionName`/`versionCode` properties. The canonical Apple
XcodeGen template already uses Tauri's `apple.bundle-version-short` and
`apple.bundle-version` for the app, Live Activity, Watch app/widget and privacy
bundles. Those expressions and application identifiers are preserved. Build
numbers and store-specific release requirements are not configured here.

### Committed Android update metadata

`apps/client/android-version.properties` exposes the synchronized client
`versionName` and decimal `versionCode` to source-based update tooling. It is
generated metadata, verified by `release:check` and updated by the existing
release synchronization helper. The file uses LF line endings on every checkout.
It does not introduce a second manually maintained version authority.

The code preserves the locked Tauri mapping:
`major * 1_000_000 + minor * 1_000 + patch`. Minor and patch must each be at most
999; the result must be between 1 and 2,100,000,000. For example, `0.11.0` maps
to `11000`, while `9.4.2` maps to `9004002`. Restricting the components prevents
`0.1.1000` and `0.2.0` from sharing a code. Prereleases, zero and overflow fail
before synchronization writes. Committed Android `versionCode` overrides and
enabled auto-increment options, including Tauri's supported hyphenated aliases,
are rejected because they can disagree with the published metadata. Explicit
`autoIncrementVersionCode: false` retains Tauri's normal deterministic behavior.

[F-Droid's official metadata reference](https://f-droid.org/docs/Build_Metadata_Reference/#UpdateCheckData)
allows a source file to supply both values. A future, separately reviewed
fdroiddata recipe can use the following after a first valid build recipe and
stable tags exist:

```yaml
AutoUpdateMode: Version
UpdateCheckMode: 'Tags ^v[0-9]+\.[0-9]+\.[0-9]+$'
UpdateCheckData: 'apps/client/android-version.properties|(?m)^versionCode=([0-9]+)$|.|(?m)^versionName=([0-9]+\.[0-9]+\.[0-9]+)$'
```

These are documentation examples, not an enabled F-Droid submission or publisher.
The version and publication workflows have separate responsibilities. The
publication workflow gates stable tags and GitHub assets on source builds,
FOSS scans, signing, native installer acceptance and artifact verification.
Official F-Droid inclusion remains separate. The SDK-gated generator fixture compares the real
Tauri-generated properties with this committed format; it deliberately stops
before compilation and does not establish successful release APK acceptance.

Run the checked-in synchronizer through the normal local version operation:

```sh
bun install --frozen-lockfile
bun run release:check
bun run test:release
```

`release:version` is a checkout mutation, so run it in a clean disposable
main-based worktree or let the release workflow run it. It deliberately fails
when no fragments remain or initial versions disagree. If a later command
fails, it does not publish or roll back files: inspect the failure and recreate
the release worktree from main instead of repeatedly applying a partial plan.
Version mutations run directly, outside moon's task cache, because a task with
external side effects must stay uncached.

## GitHub prerequisites and review

The `version` workflow validates the real-tool fixtures on PRs and main. Its
separate main-only write job uses the **version-only** Changesets action pinned
to v2.1.2's immutable commit. This job prepares versions; the separate stable-tag
workflow publishes verified GitHub release artifacts. A repository-scoped Release
App token is used when configured, otherwise the default GitHub token and its
normal workflow-admission constraints apply. No registry token is needed. The
generated PR body uses the repository's release review template and retains the
pending publication gates.
The `main-verdict` workflow (client build and `tsc -b` type check, companion compile check, release-tools
tests) reports on every `main` commit, because pull requests that each pass `checks` can still
type-check or build badly once combined. It is evidence, not a merge gate for the version PR; see
[Main verdict](../CONTRIBUTING.md#main-verdict).
Reviewers must record applicable checks and the highest consumed release impact.

On 2026-10-26, the repository administrator enabled **Settings → Actions →
General → Workflow permissions → Allow GitHub Actions to create and approve
pull requests**. API readback confirmed `can_approve_pull_request_reviews: true`
and retained `default_workflow_permissions: read`; main rules were unchanged.
The PR-creation field was `false` during initial implementation discovery.
Other installations must enable that setting explicitly and retain default read
permissions. This setup change does not establish hosted release-PR acceptance.
The workflow itself
requests `contents: write` and `pull-requests: write` only for its main-only
version job. It never approves a review or merges its own PR. This repository
setting is a separate administrator prerequisite, not changed by installing the code.

The pinned version action commits through GitHub's API, which does not execute
local Git hooks. Its supported version command calls `bun run release:prepare`,
which runs the repository's strict `duplicates:check` after generation and
before the action can commit or push. The compound operation lives in the Bun
package script because the action tokenizes its command without a shell. Any
detected clone fails the job; no scope exception or threshold change
is made for authored fragments, source or tests.

The scanner's generated-artifact scope lists exactly the owned package
`CHANGELOG.md` paths in `.jscpd.json`. Changesets 3.0.3 produces these files;
the original workspaces’ histories began with automated release PRs #220 and
#239. New workspaces begin their generated history at their first release. These
files contain no handwritten entries. Shared fixed-train release notes and accumulated
dependency entries can legitimately repeat across that output. Keep manual
release explanations in authored changeset fragments, which remain scanned along
with the root `CHANGELOG.md` (its release sections are generated from them, so it is
not in the generated scope), documentation and source/tests. Do not broaden
this list to a changelog glob or add handwritten content to a generated file.
Changing workspace membership requires reviewing this exact generated-path list.

Current GitHub documentation says PRs opened or synchronized by `GITHUB_TOKEN`
create approval-required workflow runs. A writer must choose **Approve workflows
to run** and review the exact generated head. Token-created pushes do not
automatically create push workflow runs. The Changesets guide still describes
the older suppressed-PR behavior; do not promise unattended CI. If a hosted run
does not appear, inspect that repository's event/approval behavior before
merging. App/PAT setup is outside this workflow.

## Verification boundaries

The standard Bun integration tests execute Changesets, Bun's version/install
commands, cargo-edit, Cargo metadata and a tiny owned Rust client build. On Linux
the installed Tauri CLI bundles that fixture into a Debian package and its
version is read back from its control archive with `ar` and `tar`. These are real local tools, not application
store uploads or production application builds. A Linux Android-SDK fixture
also invokes the actual CLI with a deliberately failing supported
`beforeBuildCommand: "false"`: it must report that exact hook failure and leave
the expected manifest-derived `tauri.android.versionName` and semver-derived
code in its generated properties, proving generation happened before the
intentional compilation stop. This is not a successful APK build. The case is
explicitly skipped without Linux, `ANDROID_HOME`, `NDK_HOME` (or
`ANDROID_NDK_HOME`) and `JAVA_HOME`. Apple mobile effective-version handling is
separately traced in the pinned CLI and its checksum-verified cargo-mobile2
dependency; it consumes the parsed config's version. Actual macOS,
iOS and Android packaging/version acceptance require their native SDK jobs.
The iOS job records the already-built simulator app's public identifier,
short version and build version in a bounded compiled-app-version.json receipt,
alongside a path-free SHA256 of the same compiled plist snapshot. The existing
lazysh-ios-signing artifact retains it before runtime checks and the later app
acceptance artifact includes it again. A missing, malformed, oversized or
unsupported value records an explicit unavailable status and a fixed failure
stage (input, snapshot, identifier, short-version, build-version, validation or
publication), without retaining raw errors, private paths or additional values.
The three scalar fields use `plutil -extract ... raw -expect string -n`; bounded
private files preserve their exact bytes for validation without shell trimming.
The unavailable receipt observed in #241 did not identify its failing stage and
does not establish that scalar JSON extraction caused that outcome. These
observations do not change the
build or test verdict. This app-only observation does not certify embedded
extension/watch versions or physical runtime behavior; native version acceptance
requires inspecting a retained receipt from the exact hosted source/job.
Hosted release-PR creation and default-token CI approval were observed in #220.
Completion also requires correct effective native versions, reviewed checks and
a normal merge; #215 tracks that acceptance and current evidence. These steps
still do not publish packages, installers, tags or store submissions.

Primary references: [Changesets configuration](https://changesets.dev/guide/config),
[non-npm packages](https://changesets.dev/guide/beyond-npm),
[version-only action](https://github.com/changesets/action/blob/v2.1.2/version/README.md),
[Tauri version resolution](https://v2.tauri.app/reference/config/#version),
[Cargo workspace inheritance](https://doc.rust-lang.org/cargo/reference/workspaces.html#the-package-table),
[cargo-edit](https://github.com/killercup/cargo-edit), and
[GitHub workflow token events](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow).
