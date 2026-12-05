# Imported themes

Open Preferences → Import and share theme. Paste JSON or a `lazysh-theme:` code,
then select Preview theme. Review the name, mode and sample before choosing
Apply to app and terminal. Reading the clipboard is a separate explicit action;
the app never reads or writes it automatically. Read theme from clipboard uses the
same platform path as terminal Paste: Android reads plain text through the native
clipboard bridge (the WebView clipboard API is never used there), other targets use
the browser clipboard API. Clipboard text goes through the same validation as pasted
input and always stops at the preview; text over 16 KiB or an invalid theme shows
the validation error and keeps the current draft. Android refuses clipboard text
over 64 KiB before it reaches the app and reports that the clipboard could not be
read. Export produces selectable JSON
or a share code for the saved imported palette. Neither import nor export fetches
URLs or uploads anything.

Versioned JSON contains `v: 1`, a nonempty `name` of at most 40 Unicode code points,
`mode: "light"` or `"dark"`, and a `colors` object:

```json
{"v":1,"name":"Evening","mode":"dark","colors":{"background":"#101311","foreground":"#d9e0d6","cursor":"#c4eb89"}}
```

Canonical imports fill omitted ANSI base colors from foreground and bright colors
from their matching base; cursor defaults to foreground and selection background
is a 30% foreground blend over background. These fallbacks apply to reviewed or
metadata-backed themes, while unreviewed legacy palettes keep xterm defaults.
Theme names must contain well-formed Unicode (no unpaired UTF-16 surrogates).

Colors support background/foreground, cursor/cursorAccent, the three selection
colors, and the sixteen ANSI colors accepted by xterm. Values are hexadecimal
`#rgb`, `#rrggbb` or `#rrggbbaa`; shorthand is normalized. Whole-app background and
foreground must be opaque. Unknown fields and CSS expressions are rejected.
JSON is bounded to 8 KiB, encoded input to 16 KiB, and
share codes contain UTF-8 JSON encoded as base64url. Only `lazysh-theme:` share
codes are accepted; third-party-prefixed codes must be converted to JSON before
import. Existing stored theme palettes remain valid.

The terminal honors supplied colors. App surfaces derive opaque colors from the
palette and choose readable text/accent colors, so low-contrast terminal colors
cannot make Preferences unreadable.

## Light terminal indexed colors

See [light terminal indexed colors](reference/theme-rendering.md#light-terminal-indexed-colors) for details.

### Evidence and limits

See [evidence and limits](reference/theme-rendering.md#evidence-and-limits).

## Terminal bold colors

See [terminal bold colors](reference/theme-rendering.md#terminal-bold-colors) for details.

## Installed-app theme links

Export theme link produces selectable `lazysh://theme?data=BASE64URL` text. It
contains the same bounded UTF-8 theme document as a share code; no service is
contacted, URL fetched or clipboard changed. The unpadded base64url alphabet is
required, and the canonical URI is limited to 16 KiB. A slash right after the host
(`lazysh://theme/?data=`) is accepted too, because Windows and browsers add it when
they hand a link to the installed app. Actual credentials, ports, fragments, other
paths, duplicate `data` keys and unknown authorities are rejected.
CLI and Android string ingress also enforce a 16 KiB raw input bound. Apple OS
callbacks already contain parsed URLs: equivalent spelling such as empty userinfo
or outer whitespace may have normalized away before lazysh receives the URI.

An installed native app receives cold and warm OS opens. A second desktop
invocation delivers to the existing app instance. Native storage retains one
pending candidate in memory while locked; the latest syntactically valid link replaces an
unreviewed candidate. URLs and theme data are never broadcast to webviews.
After the native access-ready acknowledgement, a metadata notice offers Review
linked theme. Reviewing does not apply or acknowledge the candidate. Apply linked
theme saves the reviewed app/terminal theme; Discard theme link keeps the current
theme. If another link arrives during review, acknowledging the old receipt
cannot discard the new candidate. Manual import drafts stay in their existing
form, including while Preferences is open. Resume locking still clears transient
renderer drafts as documented for app protection.

The official deep-link plugin is pinned with a small, licensed
[native-event patch](../packages/deep-link-vendor/LAZYSH_PATCH.md). Rust owns its
current URL cache and per-listener generations; forged metadata events cannot
replay an acknowledged URL, while a genuine second OS open of the same URL is
delivered. Three application commands require the original native access lease
and guarded serialization. The review panel retains its original mount's lease
through dispatch, completion and cleanup; an obsolete renderer cannot freshen
that lease after a lock/unlock. No deep-link plugin JavaScript permission is granted.
The existing `lazysh://agents/...` iOS status route remains independent.

OS registration is installed-bundle behavior. Browser tests use a synthetic native
bridge and cannot establish desktop OS association, Android intent, iOS URL-open
or physical resume behavior. Native Cargo tests exercise the actual patched
plugin's CLI delivery, `get_current`, `on_open_url`, unlisten, metadata replay and
same-URL reopening, plus route bounds and stale lease/read/ack behavior. Mobile
and packaged desktop cold/warm OS delivery remain platform acceptance checks.

### Android intent acceptance

On an isolated, unlocked API 36 emulator, run `bun run test:android`. moon first
builds the emulator APK, runs the single native theme-link method through
`test:android-theme-links`, then runs the ordinary instrumentation suite with
that method excluded. `bun run test:android-theme-links` also runs the focused
method alone. These are AndroidJUnit4/ActivityScenario/Espresso tests against the
bundled app and real implicit `ACTION_VIEW` intents, not a synthetic bridge.

The focused invocation requires no existing MainActivity. It checks packaged
manifest resolution, first-Activity delivery, explicit preview/discard, reopening
the exact same URL into the same warm Activity, explicit apply, replacement
discard and preservation of a manually typed theme draft. It resets its own
appearance fixture through Preferences. It never force-stops the app, closes the
last Tauri Activity, enrolls protection or bypasses a native cover. First-Activity
startup inside instrumentation does not establish an external force-stopped
process launch or physical biometric behavior.

The two invocations retain separate native Gradle report/results directories
under `app/build/reports/androidTests/` and `app/build/outputs/androidTest-results/`;
CI uploads both, including failure diagnostics. Merely compiling the test is not
runtime acceptance: inspect the dedicated method and ordinary-suite results for
the tested commit. iOS and packaged desktop URL delivery stay separate gates.

QR scanning remains a separate issue #16 task. No camera permission or barcode
scanner is added by this change.

Validation uses project Vitest tests for input bounds, Unicode round trips,
legacy preference migration, preview consent and contrast; Playwright exercises
actual desktop/phone light and dark rendering, apply/reload/export/invalid-input/
reset behavior. Additional real-xterm tests cover bold policies, ANSI/indexed/RGB
colors, inverse/selection/decoration combinations, faint text, alternate buffers,
theme changes, contrast, wide/combined characters and unchanged buffer attributes.
A test-only proposed character joiner exercises joined cells; the application
keeps proposed APIs disabled. Native Cargo tests cover settings import validation.
Browser checks do not establish physical mobile WebView, clipboard or native
system-bar behavior or the reference client's mobile rendering.

Choose **App theme** in Appearance to open the theme sheet. Selecting a theme saves it immediately and previews it behind the sheet; close the sheet to return to settings. Terminal theme remains a separate choice.
