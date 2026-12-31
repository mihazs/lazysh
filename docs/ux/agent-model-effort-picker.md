# Agent view model and effort picker

Status: built for Claude Code on tmux, Zellij and Herdr ([#3925](https://github.com/mihazs/lazysh/issues/3925)); every other agent shows the read-only chip with its reason until its row below is observed. As built: the picker is the app's shared sheet dialog (a bottom sheet on a phone, a centred dialog on a desktop, with its focus trap and Escape), not a popover anchored to the chip; the "recently used" ordering is not built, and the list shows the first five models with **More models** for the rest. Issue [#2237](https://github.com/mihazs/lazysh/issues/2237), epic
[#2236](https://github.com/mihazs/lazysh/issues/2236). Implemented by the host actions
([#2238](https://github.com/mihazs/lazysh/issues/2238)), the client chip and picker
([#2239](https://github.com/mihazs/lazysh/issues/2239)) and the other agents
([#2240](https://github.com/mihazs/lazysh/issues/2240)). Behaviour around it lives in [Agent view](../agent-view.md); the
type, spacing and colour scale in [Agent view design](../reference/agent-view-design.md), which this page follows.

The goal: the current model and effort are always visible where you type, one tap opens the choice, one more tap
applies it, and the chip then shows what the agent itself reports.

## Reference review

Only general, public interaction patterns are taken; no screens, copy, icons or brand are copied.

| Reference | What it does | Adopted | Not adopted, and why |
| --- | --- | --- | --- |
| Claude, web | The model name sits in the composer next to send; a short list with a one-line description per model and a check on the current one; less used models under "More models"; extended thinking sits in the same menu. | The composer chip, the description line, the check, "More models", effort inside the same picker. | Nothing removed. |
| Claude, mobile | The same list as a bottom sheet from the composer. | Bottom sheet on phones. | — |
| ChatGPT, web | The model is a dropdown in the header with modes (Auto, Instant, Thinking); the thinking level is a pill in the composer with a few named levels. | Effort as a small fixed, named scale. The header pill opens the same picker. | Model in the header only: on a phone it is far from the thumb and drops out under 520 px (see the header rule). A separate effort pill: two chips crowd a 360 px composer, so model and effort share one chip. |
| ChatGPT, mobile | Model as a sheet from the header, thinking level in the composer. | Sheet. | Splitting the two controls, for the reason above. |
| Codex CLI | `/model` shows model and reasoning effort as one combined list (a model, then its effort). | The combined idea survives as one chip and one sheet with two sections. | A flat list of every model-plus-effort pair: it multiplies rows (models × levels) and hides which part changed. |

Shared rule adopted from all of them: the choice applies to the next message and is confirmed in place, never in a
toast that disappears.

## The composer chip

- Placement: in the wrapping chip row directly above the composer, alongside the background-work counters
  ([#3148](https://github.com/mihazs/lazysh/issues/3148)). Show the row when a bound conversation reports session metadata,
  even with no background work. Until the full picker is available, the desktop header remains informational and the chip
  opens the guarded Claude Code model list on supported tmux, Zellij and Herdr sessions. Other conversations explain read-only access.
- Content: `<model> · <effort>`. With no effort (the agent has none, or does not report it) it is `<model>` only.
- Size: 32 px tonal pill, 13 px medium text, a chevron; its tap area is 44 px.
- Truncation: the chip is at most 45% of the composer row (162 px on a 360 px phone). A longer name is cut at the end
  with an ellipsis, keeping the effort: `claude-sonnet-4-… · High`; when even that does not fit, the effort goes first and
  the chip shows the model alone. The full name and effort are always in the accessible name and in the picker title.
- Looks: **normal** (tonal, chevron), **pending** (muted text, a spinner in place of the chevron, so nothing moves),
  **applied** (success tint for 2 s, then normal), **failed** (danger tint, chevron; tap reopens the picker with the
  reason), **read-only** (no fill, dashed hairline, a lock in place of the chevron; tap shows the reason, never a list).
- Compact layout (window under 620 px tall): the chip stays, 28 px high, with a 40 px tap area.

## The picker

![Phone, light: the bottom sheet](agent-model-effort-picker/phone-picker-light.svg)
![Phone, dark: the bottom sheet](agent-model-effort-picker/phone-picker-dark.svg)

![Desktop, light: the popover](agent-model-effort-picker/desktop-picker-light.svg)
![Desktop, dark: the popover](agent-model-effort-picker/desktop-picker-dark.svg)

Model names and descriptions in the wireframes are placeholders; the real list always comes from the host's
`list_models` (#2238), never from the app.

- Form: a bottom sheet under 720 px of window width (drag handle, scrim, swipe down or tap the scrim to close); a
  popover anchored above the chip at 720 px and wider, 340 px wide, with the same content. It opens above the keyboard
  and keeps the draft.
- Title: **Model and effort**, with the agent and host under it ("Claude Code on host devbox").
- **Model** section: rows of 52 px (name in 15 px semibold, one-line description in 13 px muted, the check on the
  current one). Order: the current model, then recently used ones on this host (at most three, most recent first), then
  the rest in the agent's own order. When there are more than five, the first five show and **More models** opens the
  full list in place (a back arrow returns). A list being read shows three placeholder rows; a list that fails to load
  says why and offers **Retry**; the effort section still works.
- **Effort** section: a segmented control of the levels the agent's capability record lists, in its order, with the
  agent's own names translated (for example Low, Medium, High). One level is selected. A model that supports no effort
  hides the section; a model that supports fewer levels shows only those. Under it: "Applies to your next message."
- Selecting: one tap on a model row or an effort segment applies that one change. The sheet closes when the host
  answers applied or queued; it stays open with the reason when the change fails. Model and effort are separate
  requests, so a failed effort never undoes an applied model.
- Combined entries: an agent whose own mechanism only offers model-plus-effort pairs (as Codex's list does) is still
  shown as two sections; the host maps the pair. A pair the agent does not offer (an effort that model lacks) is not
  shown as a segment.

## States

![Chip states, light](agent-model-effort-picker/chip-states-light.svg)
![Chip states, dark](agent-model-effort-picker/chip-states-dark.svg)

The note sits under the composer as a tinted line, like the send receipt; it is also announced through the composer's
status region.

| State | When | Chip | Note (English) |
| --- | --- | --- | --- |
| Ready | The agent reported a model (and effort). | normal | — |
| Unknown model | The agent has not reported a model yet (no turn, or a source that does not record it). | normal, `Model · —` | Model not reported yet. Pick one to set it. |
| Agent busy | A change was asked while a turn runs and the agent allows changes only when idle. | pending, the new choice | {model} applies after this turn. |
| Applying | The host is applying the change and waiting for the read-back. | pending, the new choice | Switching to {model}… |
| Applied | The read-back matches. | applied, the reported value | Now using {model}. |
| Failed | The host answered refused or the read-back did not match. | failed, the reported (old) value | Could not switch: {reason}. **Retry** |
| Agent cannot switch | The capability record says no, or the pane has no input path for it (rmux, a terminal with no multiplexer, a pane that is gone, or no live pane). | read-only, the reported value | {agent} can't change model from here. |
| Companion too old | The companion does not answer the new actions. | read-only, the reported value | Update the companion on {host} to change model. |

The chip shows the value the agent reports, never only the value asked for: after Applied or Failed it is the read-back.
Queued and Applying show the requested value muted, with the spinner, until the read-back settles it.

Fixed failure reasons the host may give (#2238), with their copy: `not_confirmed` "the agent did not confirm",
`dialog_closed` "the agent's menu closed", `unknown_model` "that model is not available", `unsupported_effort` "that
model has no such effort", `pane_busy` "the agent is answering a prompt", `timeout` "no answer in time".

An attached OpenCode TUI can keep a `/models` pick over the session's model until the next message (observed 2.6.7: its
model row does not move when the service switches the session, and the message uses the pick). With a tmux, Zellij or
Herdr pane, the host reads the row under the prompt box after a switch and answers `not_confirmed` when it still names
another model or effort. A narrow pane omits the provider, so a name two providers list is not confirmed there, and
neither is a name cut with `…`. Over rmux or in a terminal with no multiplexer the host has no screen, so the app reads
the same row on the terminal and shows the answer as not confirmed while the row names another listed model or effort. A
screen with no readable model row leaves the service's read-back as the answer.

## Copy

| Key | English | Português (Brasil) | Español |
| --- | --- | --- | --- |
| Picker title | Model and effort | Modelo e esforço | Modelo y esfuerzo |
| Model section | Model | Modelo | Modelo |
| Effort section | Effort | Esforço | Esfuerzo |
| More models | More models | Mais modelos | Más modelos |
| Effort hint | Applies to your next message. | Vale a partir da próxima mensagem. | Se aplica a tu próximo mensaje. |
| Unknown | Model not reported yet. Pick one to set it. | O modelo ainda não foi informado. Escolha um para defini-lo. | El modelo aún no se ha informado. Elige uno para fijarlo. |
| Queued | {model} applies after this turn. | {model} entra depois desta resposta. | {model} se aplica después de este turno. |
| Applying | Switching to {model}… | Trocando para {model}… | Cambiando a {model}… |
| Applied | Now using {model}. | Usando {model} agora. | Ahora usando {model}. |
| Failed | Could not switch: {reason}. | Não foi possível trocar: {reason}. | No se pudo cambiar: {reason}. |
| Retry | Retry | Tentar de novo | Reintentar |
| Cannot switch | {agent} can't change model from here. | {agent} não permite trocar o modelo por aqui. | {agent} no permite cambiar el modelo desde aquí. |
| Too old | Update the companion on {host} to change model. | Atualize o companion em {host} para trocar o modelo. | Actualiza el companion en {host} para cambiar el modelo. |
| List failed | Could not load the models. | Não foi possível carregar os modelos. | No se pudieron cargar los modelos. |
| Chip label (a11y) | Model {model}, effort {effort}. Change | Modelo {model}, esforço {effort}. Alterar | Modelo {model}, esfuerzo {effort}. Cambiar |
| Read-only chip (a11y) | Model {model}, effort {effort}. {reason} | Modelo {model}, esforço {effort}. {reason} | Modelo {model}, esfuerzo {effort}. {reason} |

Effort levels are translated by key, not by the agent's raw string: low Baixo / Bajo, medium Médio / Medio, high Alto /
Alto, and the agent's highest level (for example `xhigh` or `max`) Máximo / Máximo. A level with no key shows the
agent's own word.

## Accessibility and keyboard

- The chip is a button with `aria-haspopup="dialog"` and the label above; the read-only chip is a button that shows its
  reason, not a disabled control, so it stays reachable.
- The sheet and popover are a dialog named by the title. The model list is a `listbox` (the current row
  `aria-selected`); the effort control is a `radiogroup`.
- Desktop keys: Enter or Space on the chip opens it, focus lands on the current model; Up and Down move in the list,
  Home and End jump; Tab moves to the effort group, where Left and Right move; Enter or Space selects; Esc closes and
  returns focus to the chip. Focus is kept inside while it is open.
- Every row, segment, **More models**, **Retry** and the chip have a 44 px tap area (40 px in the compact layout).
- State is never colour alone: each state has its note text and a mark (spinner, lock).
- Motion: the sheet slides and the popover fades under 0.2 s, only behind `prefers-reduced-motion: no-preference`.

## Per-agent capability table

What each supported agent is expected to allow, from the code and measurements already in this repository. Every cell
marked *to observe* is confirmed or corrected on the pinned version by #2238 (Claude Code, Codex) or #2240 (the rest),
and this table is updated then. Until a row is confirmed, the chip is read-only for that agent.

| Agent | Model | Effort | Mechanism | When | Evidence today |
| --- | --- | --- | --- | --- | --- |
| Claude Code | Yes | Yes, per model (Haiku 4.5 has none, Sonnet 4.6 has no `xhigh`) | List from `cache/model-catalog/*-cc.json`; `/model` dialog driven with guarded keys: Down to the model (Enter on "More models" opens the overflow list in place), Left and Right for the effort, `s` for this session only, read back from `Set model to ... for this session only with <effort> effort` or `Kept model as ...`. Never `/model <id>` or `/effort <level>` and never Enter in the `/model` dialog: both write the saved default (observed 2.1.326). Enter only answers the `Switch model?` question a cached conversation gets after `s` | Idle only; a change asked mid-turn is held by the client until the turn ends | Observed on 2.1.326: the dialog (`src/test/agentDialogs/claude-2.1.326-model.txt`), the `s` footer and the read-back lines. 2.1.354, signed in nowhere against a stand-in model: the lower-case footer, `Switch model?`, and wrapped lines at 40 columns (`apps/agent/tests/fixtures/claude-2.1.354-model-switch/`) |
| Codex | Yes | Yes, per model, from `supported_reasoning_levels` of its cache (the luna models stop at Max; the others reach Ultra) | List from `models_cache.json`; `/model` driven with guarded keys: Down to the model, Enter, Down to the level (Max and Ultra are behind "More reasoning…", Enter on that row opens them), then `s` for this session only, read back from `Model changed to <id> <effort> for this session only`. Never Enter on a level: it writes `model` and `model_reasoning_effort` into `config.toml`, and the line it prints has no "for this session only" (observed 0.174.0). The app-server daemon's settings are a later slice | Idle only (`/model` still opens mid-turn on 0.174.0, but the companion refuses a busy pane); a change asked mid-turn is held by the client until the turn ends | Observed on 0.174.0 in a scratch `CODEX_HOME`: the three dialogs, the footers (`enter default · s session`, and `enter select` on "More reasoning…" and on the model list), the wrap-around of every list and the confirmation line (`apps/agent/tests/fixtures/codex-0.174.0-*.txt`). The prompt glyph is `»` instead of `›` while the effort is Ultra |
| OpenCode | Yes (2.x), listed by provider | Yes, the model's `variants` (none for a model without them) | The OpenCode 2.x background service: `GET /api/model` to list, `POST /api/session/{id}/model` to switch, session read again for the read-back. No terminal input, so any multiplexer or none. The service accepts an unknown variant, so the host validates | Any time; a turn that runs finishes on the old model and the change is `queued` for the next | Observed on OpenCode 2.3.2 (list, current model and variant, a switch on a throwaway session). On 2.6.7 an attached TUI's footer follows a switch that changes the session's model, not one to the model the session already holds after a `/models` pick. [Agent view, shipped per agent](../agent-view.md#what-is-shipped-per-agent) |
| Antigravity (`agy`) | Yes: `agy models`, one row per model | Yes, the effort-suffixed ids of a model (`-low`, `-medium`, `-high`, `-max`, ...); none for a model with one id | The companion types `/model <id>` with a listed id into an idle prompt and reads `Model set to <name>` under it, on tmux, Zellij and Herdr. `agy` saves every pick as its default and the picker says so | Idle only; a change asked mid-turn is held by the client until the turn ends | Observed on 1.6.4 against a loopback stand-in model, no Google account: list, `/model <id>`, the picker, `/effort`, narrow panes, mid-turn (`tests/fixtures/agy-model/`). 1.6.3 and older are `unsupported_version`. The badge's current model is the `modelName` every Antigravity hook payload carries (observed on 1.4.7) |
| Gemini CLI | Yes: Auto, or one of the ids of its Manual list | None: it has no reasoning-effort setting, so the picker shows no Effort section and says so (`canEffort: false`) | Its `/model` dialog is both the list and the switch: type `/model` (after the text lands, because an Enter sent with it is taken as a pasted newline), Enter, Down to Auto or Manual, Enter, Down to the id, Enter. Enter applies for this session only while the dialog's own line reads "Remember model for future sessions: false"; any other layout is refused and Tab is never sent. Read back from the model the footer names. Never `/model set <id>`: its first Enter was swallowed by the command suggestion | Idle only: a turn shows "(esc to cancel" and Gemini answers "Slash commands cannot be queued", so nothing is typed while it works or holds a draft. The list is read from the dialog when the picker opens, so it is unavailable (Retry) mid-turn | Observed on 0.72.0 in a private tmux server with a stand-in endpoint: the dialogs, the busy and draft screens (`src/test/agentDialogs/gemini-0.72.0-*.txt`), `~/.gemini/settings.json` byte-identical after switching. Not observed: a real account, so what "Auto" resolves to per task |
| Grok Build | Yes: the models of `models_cache.json` and `[model.*]` in `config.toml`, by name | Yes, per model, from its `reasoning_efforts` (none for a model without them) | One `/model <id> [effort]` line typed into an idle, empty prompt; Enter only while the highlighted menu row is the one asked for (the menu matches loosely); read back from the session's `summary.json`. Grok also saves the choice as `[models] default` and `default_reasoning_effort`, which the picker says | Idle only; a change asked mid-turn is held by the client until the turn ends (Grok itself applies a `/model` typed mid-turn from the next request) | Observed on 1.0.116 with a stand-in model, under tmux, Zellij and Herdr (`apps/agent/tests/fixtures/grok-model/`). Not observed: a signed-in account and xAI's model list |
| GitHub Copilot CLI | Read-only. Observed only with a stand-in provider of your own: a searchable `/model` picker and `/model --session <id>` | Read-only, not observed | None wired: the model list and effort of a signed-in account have not been seen | — | 1.0.129, offline with `COPILOT_PROVIDER_BASE_URL`, no GitHub sign-in ([#2240](https://github.com/mihazs/lazysh/issues/2240)) |
| Kimi Code | Yes, the dialog's rows (configured providers) | Off plus the model's `support_efforts` (no Off for `always_thinking`), or On and Off without them | List and switch through the `/model` dialog: Up and Down (no wrap), Left and Right for the level, `Alt+S` for this session only (Enter saves the default, never pressed). Read back from the footer `<name> thinking: <level>` (`<name> thinking` when on, `<name>` when off). The pane is the one tmux or Zellij says runs `kimi-code`, or Herdr detects as `kimi`; no hook report is needed | Idle only: an empty prompt box, no spinner, no dialog. The list is read when the picker opens | 2.11.0, loopback stand-in model: list, switch and refusals (draft, turn, approval) through tmux; list and switch through Zellij and Herdr; `config.toml` byte-identical ([#5398](https://github.com/mihazs/lazysh/issues/5398), `apps/agent/tests/fixtures/kimi-2.11.0-*.txt`) |
| Kimi CLI (1.52) | *To observe* | *To observe* | *To observe* | — | Read-only records, no composer |
| Droid | Read-only, not observed past sign-in | Read-only, not observed past sign-in | — | — | 1.41.0 stops at "Please login with your Factory account", also with a `customModels` entry |
| Cursor CLI | Read-only, not run: needs an account | Read-only, not run | — | — | State only |
| Amp | Read-only, not observed past sign-in | Read-only, not observed past sign-in | — | — | 0.0.1798041645 asks to log in before anything else |
| Cline | Read-only, decided ([#3954](https://github.com/mihazs/lazysh/issues/3954)): the agent can switch in its own terminal, but the view does not drive it (see [Why Cline stays read-only](#why-cline-stays-read-only)) | Read-only, `none`, `low`, `medium`, `high`, `xhigh` | The configured model and effort from `providers.json` (`lastUsedProvider`), shown as configured, not as the running session's | `/model` also opens during a turn; a switch there drops the running turn | 3.0.74, private tmux without network, placeholder keys and a loopback stand-in model: `src/test/agentDialogs/cline-3.0.74-*.txt`. Not observed: a signed-in Cline account, so its live model catalog. [#3931](https://github.com/mihazs/lazysh/issues/3931), on 3.0.77 with a stand-in model: a model picked under `/settings` is also written to `providers.json` at once |
| Pi | Yes, the `/model` selector's rows | Yes, the current model's `/thinking` levels only | `/model` and `/thinking`: Down (wraps), Enter for this session while the dialog offers `Ctrl+S` to save the default, never pressed. Read back from `Model: <id>`, `Thinking level: <level>` or the footer `<model> • <level>`. The pane is the one tmux or Zellij says runs `pi`, or Herdr detects as `pi` | Idle only: an empty prompt box, no spinner, no selector. The list is read when the picker opens | 1.11.0, loopback stand-in model: list, switch and refusals (draft, turn) through tmux; list and switch through Zellij and Herdr; `settings.json` byte-identical ([#5398](https://github.com/mihazs/lazysh/issues/5398), `apps/agent/tests/fixtures/pi-1.11.0-*.txt`) |
| OMP, Hermes | *To observe* | *To observe* | *To observe* | — | State only |

Multiplexers: the companion drives the agent's own dialog through one `Pane` per multiplexer, so every adapter that uses keys
works wherever one exists. tmux (`send-keys`, `capture-pane`), Zellij (`action send-keys`, `write-chars`, `dump-screen` of the one
pane, after the pane list proves it is a live terminal pane) and Herdr (`pane send-keys`, `send-text`, `read`) switch the model;
the pane is named as the agent's hook report names it (`%7`, `zellij:<session>:<n>`, `herdr:<session>:<pane id>`). The same
safety rules hold on each: the closed key set, an empty prompt box and no running turn, `s` for this session only, and
`applied` only after the screen is read back. rmux (a tmux-family binary that was never run against the dialog) and a terminal
with no multiplexer (only the app can write to its bytes, not the companion) show the read-only chip with `no_input_path`.

## Why Cline stays read-only

Observed on Cline CLI 3.0.74 ([#3954](https://github.com/mihazs/lazysh/issues/3954)):

- `/model` opens "Choose a model" (the `cline` provider) or "Select Model" (other providers), then "Thinking Level for
  <model>" when the model reasons. Neither offers a session-only choice.
- The last Enter writes `providers.json` at once (the level, or the model when it has no levels), so every switch also
  changes the default of new sessions, which the picker never does (see [Out of scope](#out-of-scope)).
- `/model` opens while a turn runs. Picking a model there drops that turn without a notice: its pending tool call never
  runs and no follow-up request is sent. Esc closes the list and the turn goes on.
- Esc on the level step goes back without saving, yet the running session already uses the new model, so the footer and
  `providers.json` can disagree. This is why the badge says "configured".

## Out of scope

- Editing the agent's configuration file to change the default model for new sessions.
- Models or levels typed as free text.
- Cost or speed figures per model; the description line is the agent's or the catalog's one-liner.
