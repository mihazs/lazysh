//! Explicit terminal destination authority, never an assertion of agent identity.
use super::*;
#[cfg(test)]
use crate::claude_rewind_fixture_data as rewind_fixture_data;
use lazysh_common::boxed_stream_prompt::{gemini_stream_editor, grok_stream_editor};
use lazysh_common::claude_mirrored_prompt::{
    claude_editor_window, claude_mirrored_layout, claude_mirrored_prompt, ClaudeEditorWindow,
    EditorCell, VirtualCaret, VisibleMirrorLayout,
};
use lazysh_common::codex_async_question::{
    async_editable_editor, async_editor_accepts_edit, async_editor_text_fits,
    async_editor_text_requires_proof, async_navigation_seen, async_other_editor, async_queue_seen,
    async_text_draft_seen, async_text_seen, without_queue_countdown, AsyncOtherCaret,
};
use lazysh_common::codex_blocking_question::{
    blocking_question_move_seen, blocking_question_navigate_seen, blocking_question_seen,
    blocking_question_submit_seen, blocking_question_tail_complete, blocking_question_toggle_seen,
    BlockingQuestion,
};
use lazysh_common::codex_empty_prompt::RejectedCodexEditor;
use lazysh_common::opencode_stream_prompt::{opencode_stream_editor, PasteMarker};
use lazysh_common::tmux_prompt_editor::{
    claude_discard_editor, mirrored_caret_checks, ClaudeClippedReadback,
};
use serde::Deserialize;
use sha2::{Digest, Sha256};
#[path = "claude_rewind.rs"]
mod claude_rewind_tests;
use lazysh_common::claude_rewind;
pub use lazysh_common::claude_rewind::ClaudeRewindAction;
use std::sync::atomic::{AtomicBool, Ordering};

#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Source {
    agent: Agent,
    path: String,
    view: View,
    inline_images: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    startup: bool,
    /// The process id of a fresh pane's own program, observed by the view and proven again at bind and before every key.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pane_pid: Option<u32>,
    #[serde(
        default,
        deserialize_with = "present_selector",
        skip_serializing_if = "Option::is_none"
    )]
    transcript_session_id: Option<String>,
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum View {
    Records,
    Conversation,
    /// A pane whose agent has no transcript yet (a first-run dialog): only `Pick` and `Dismiss`, only while the pane still runs the agent.
    Dialog,
    /// A direct-exec pane whose agent has not reported or written anything: one first prompt, staged and committed into the empty editor.
    Fresh,
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Agent {
    Claude,
    Codex,
    Pi,
    Omp,
    Hermes,
    Opencode,
    Copilot,
    #[serde(rename = "qoder-ide")]
    QoderIde,
    Kimi,
    Jcode,
    Droid,
    Gemini,
    Cursor,
    Omo,
    Senpi,
    #[serde(rename = "devin-atif")]
    DevinAtif,
    #[serde(rename = "amp-json")]
    AmpJson,
    #[serde(rename = "grok-acp")]
    GrokAcp,
    #[serde(rename = "antigravity-jsonl")]
    AntigravityJsonl,
    #[serde(rename = "qwen-code")]
    QwenCode,
    Crush,
    #[serde(rename = "openclaw")]
    OpenClaw,
    /// Read-only records: it takes only the dialog keys of its approvals and its `/undo` picker, and the draft of its input box (the dialog view).
    #[serde(rename = "kimi-code")]
    KimiCode,
}
// A missing selector preserves the legacy four fields; a present null is not absence.
fn present_selector<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> std::result::Result<Option<String>, D::Error> {
    String::deserialize(deserializer).map(Some)
}
/// Kimi Code 2.6.3 ran as `kimi`; 2.11.0 renames its process to this.
const KIMI_CODE_PROGRAM: &str = "kimi-code";
impl Agent {
    /// The program tmux names for a pane running this agent (`#{pane_current_command}`); only the agents with a recorded first-run corpus.
    fn pane_program(&self) -> Option<&'static str> {
        match self {
            Self::Claude => Some("claude"),
            Self::Codex => Some("codex"),
            _ => None,
        }
    }
    fn stream_program(&self) -> Option<&'static str> {
        match self {
            Self::Opencode => Some("opencode"),
            // Gemini CLI is a Node script; its own empty editor is what names it.
            Self::Gemini => Some("node"),
            Self::GrokAcp => Some("grok"),
            _ => self.pane_program(),
        }
    }
}
impl Source {
    /// The program tmux names for this source's pane. Kimi Code has no first-run corpus, so only its dialog view names one.
    fn program(&self) -> Option<&'static str> {
        if self.agent == Agent::KimiCode {
            self.is_dialog().then_some("kimi")
        } else {
            self.agent.pane_program()
        }
    }
    /// A pane with no transcript, which only the program it runs ties to the agent.
    pub(crate) fn is_dialog(&self) -> bool {
        self.view == View::Dialog
    }
    pub(crate) fn dialog_agent(&self) -> Option<&'static str> {
        if self.is_dialog() {
            self.agent.pane_program()
        } else {
            None
        }
    }
    /// Codex's Session status and Claude's Settings take Left and Right; a startup dialog has no such card.
    pub(crate) fn has_status_tabs(&self) -> bool {
        matches!(self.agent, Agent::Codex | Agent::Claude) && !self.is_dialog()
    }
    /// A fresh runtime takes its one first prompt through the same guarded stage as a recorded conversation.
    pub(crate) fn prompt_agent(&self) -> Option<&'static str> {
        if matches!(self.view, View::Conversation | View::Fresh) {
            self.agent.pane_program()
        } else {
            None
        }
    }
    /// A managed Herdr names its fresh runtime by the guard's own process proof, never by a tmux pane process id.
    pub(crate) fn validate_managed(&self) -> Result<()> {
        if self.agent == Agent::KimiCode {
            return Err(invalid());
        }
        if self.view != View::Fresh {
            return self.validate();
        }
        if !self.startup
            && self.path.is_empty()
            && !self.inline_images
            && self.transcript_session_id.is_none()
            && self.pane_pid.is_none()
            && self.agent.pane_program().is_some()
        {
            Ok(())
        } else {
            Err(invalid())
        }
    }
    /// A fresh runtime takes one first prompt: its commit spends the binding.
    pub(crate) fn is_fresh(&self) -> bool {
        self.view == View::Fresh
    }
    pub(crate) fn validate(&self) -> Result<()> {
        if self.agent == Agent::KimiCode && !self.is_dialog() {
            return Err(invalid());
        }
        if self.startup {
            return if self.agent == Agent::Claude
                && self.pane_pid.is_none()
                && self.view == View::Conversation
                && !self.inline_images
                && self.transcript_session_id.is_none()
                && ssh::check_reference(&self.path).is_ok()
            {
                Ok(())
            } else {
                Err(invalid())
            };
        }
        if self.view == View::Fresh {
            // No transcript and no report: only the exact process of a direct-exec pane names the agent.
            return if self.path.is_empty()
                && !self.inline_images
                && self.transcript_session_id.is_none()
                && self.pane_pid.is_some_and(|pid| pid > 1)
                && self.agent.pane_program().is_some()
            {
                Ok(())
            } else {
                Err(invalid())
            };
        }
        if self.pane_pid.is_some() {
            return Err(invalid());
        }
        if self.view == View::Dialog {
            // No transcript: nothing but the agent names what the pane runs.
            return if self.path.is_empty()
                && !self.inline_images
                && self.transcript_session_id.is_none()
                && self.program().is_some()
            {
                Ok(())
            } else {
                Err(invalid())
            };
        }
        if self.path.is_empty() || self.path.len() > 4096 || self.path.chars().any(char::is_control)
        {
            return Err(invalid());
        }
        let database = matches!(
            &self.agent,
            Agent::Hermes | Agent::Opencode | Agent::Crush | Agent::OpenClaw
        );
        if database != self.transcript_session_id.is_some()
            || self.transcript_session_id.as_deref().is_some_and(|id| {
                id.is_empty() || id.len() > 256 || id.chars().any(char::is_control)
            })
            || (self.view == View::Conversation
                && !matches!(
                    &self.agent,
                    Agent::Claude | Agent::GrokAcp | Agent::Opencode | Agent::Codex | Agent::Gemini
                ))
            || (self.inline_images
                && !(matches!(&self.agent, Agent::Claude)
                    || (self.view == View::Records
                        && matches!(&self.agent, Agent::Codex | Agent::GrokAcp))))
        {
            return Err(invalid());
        }
        Ok(())
    }
}
/// True (`1`) only while the pane is exactly this session/window/pane, ready for input, and the one client that owns it is
/// the original display. S resets inherited window/pane to this session's CURRENT context. L then matches the original
/// client, including its actual session name against that same live session (names are unique within one server).
/// User labels are format values, never embedded into format syntax.
#[allow(clippy::too_many_arguments)]
pub(crate) fn input_guard(
    identity: &Identity,
    session: &str,
    window: &str,
    pane: &str,
    bracketed: bool,
    editor_cursor: Option<EditorCursor>,
    program: Option<&str>,
    pane_pid: Option<u32>,
) -> String {
    input_guard_for(
        identity,
        session,
        window,
        pane,
        bracketed,
        editor_cursor.map(|c| VirtualCaret {
            x: c.x,
            y: c.y,
            width: c.width,
            height: c.height,
        }),
        program,
        pane_pid,
    )
}
#[allow(clippy::too_many_arguments)]
fn input_guard_for(
    identity: &Identity,
    session: &str,
    window: &str,
    pane: &str,
    bracketed: bool,
    caret: Option<VirtualCaret>,
    program: Option<&str>,
    pane_pid: Option<u32>,
) -> String {
    let client_checks = [
        format!("#{{==:#{{client_tty}},{}}}", identity.tty),
        "#{==:#{client_control_mode},0}".into(),
        "#{==:#{m:*read-only*,#{client_flags}},0}".into(),
        "#{==:#{m:*active-pane*,#{client_flags}},0}".into(),
        "#{==:#{client_session},#{session_name}}".into(),
    ];
    let mut pane_checks = vec![
        format!("#{{==:#{{session_id}},{session}}}"),
        format!("#{{==:#{{window_id}},{window}}}"),
        format!("#{{==:#{{pane_id}},{pane}}}"),
        "#{==:#{pane_dead},0}".into(),
        "#{==:#{pane_in_mode},0}".into(),
        "#{==:#{synchronize-panes},0}".into(),
    ];
    if let Some(pid) = pane_pid {
        pane_checks.push(format!("#{{==:#{{pane_pid}},{pid}}}"));
    }
    if bracketed {
        pane_checks.push("#{==:#{bracket_paste_flag},1}".into());
    }
    if let Some(program) = program {
        let runs = |name: &str| format!("#{{==:#{{pane_current_command}},{name}}}");
        pane_checks.push(if program == "kimi" {
            format!("#{{||:{},{}}}", runs(program), runs(KIMI_CODE_PROGRAM))
        } else {
            runs(program)
        });
    }
    if let Some(caret) = caret {
        pane_checks.extend([
            format!(
                "#{{==:#{{cursor_flag}},{}}}",
                // Claude Code and Gemini CLI draw their own caret.
                if matches!(program, Some("claude" | "node")) {
                    0
                } else {
                    1
                }
            ),
            format!("#{{==:#{{cursor_x}},{}}}", caret.x),
            format!("#{{==:#{{cursor_y}},{}}}", caret.y),
            format!("#{{==:#{{pane_width}},{}}}", caret.width),
            format!("#{{==:#{{pane_height}},{}}}", caret.height),
        ]);
    }
    let all = |checks: Vec<String>| {
        checks
            .into_iter()
            .reduce(|a, b| format!("#{{&&:{a},{b}}}"))
            .unwrap()
    };
    let client_condition = identity.only_this_client(&all(client_checks.into()));
    let pane_condition = all(pane_checks);
    format!("#{{==:#{{S:#{{?{pane_condition},#{{L:#{{?{client_condition},1,}}}},}}}},1}}")
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Destination {
    generation: String,
    session_id: String,
    window_id: String,
    pane_id: String,
}
impl Destination {
    fn validate(&self) -> Result<()> {
        if uuid::Uuid::parse_str(&self.generation).is_err()
            || self.generation.len() != 36
            || !id(&self.session_id, b'$')
            || !id(&self.window_id, b'@')
            || !id(&self.pane_id, b'%')
        {
            return Err(invalid());
        }
        Ok(())
    }
}
/// Socket and server process metadata read through the live attachment's actor.
#[derive(Debug, PartialEq, Eq)]
pub struct StartupScope {
    destination: Destination,
    server_pid: u32,
    socket: String,
}
impl StartupScope {
    fn new(destination: Destination, rows: &[String]) -> Option<Self> {
        let [row] = rows else { return None };
        let (pid, socket) = row.split_once('|')?;
        let server_pid = pid.parse().ok().filter(|pid| *pid > 0)?;
        if !socket.starts_with('/') || socket.len() > 4096 || socket.chars().any(char::is_control) {
            return None;
        }
        Some(Self {
            destination,
            server_pid,
            socket: socket.into(),
        })
    }
    fn args(&self, prefix: &str) -> String {
        format!(
            " --{prefix}tmux-socket={} --{prefix}tmux-server-pid={} --{prefix}tmux-pane={}",
            ssh::quote(&self.socket),
            self.server_pid,
            self.destination.pane_id
        )
    }
}
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Action {
    Snapshot,
    Bind {
        destination: Destination,
        source: Source,
    },
    Release {
        receipt: String,
    },
    ObserveAsyncOther {
        receipt: String,
        source: Source,
        seen: Vec<String>,
    },
    Input {
        receipt: String,
        source: Source,
        operation: u32,
        input: Input,
    },
    /// The opaque identity of the live server this control is bound to; Rust-only, never read from the renderer.
    #[serde(skip)]
    ServerInstance,
    #[serde(skip)]
    StartupTarget,
    #[serde(skip)]
    BindStartup {
        scope: StartupScope,
        source: Source,
        proof: StartupProof,
    },
    #[cfg(test)]
    #[serde(skip)]
    Gate {
        before_dispatch: bool,
        ready: oneshot::Sender<()>,
        release: oneshot::Receiver<()>,
    },
}
impl Action {
    /// The deadline and output budget of an action that may walk a clipped editor, instead of the usual ones.
    pub(super) fn walk_bounds(&self) -> Option<(std::time::Duration, usize)> {
        matches!(
            self,
            Self::Input {
                input: Input::SubmitMirroredPrompt { .. } | Input::ReadMirroredPrompt { .. },
                ..
            }
        )
        .then_some((CLIPPED_DEADLINE, CLIPPED_BUDGET))
    }
    pub(super) fn rmux_allowed(&self) -> bool {
        let conversation = |source: &Source| {
            source.view == View::Conversation && source.agent.pane_program().is_some()
        };
        match self {
            Self::Snapshot | Self::Release { .. } | Self::ServerInstance => true,
            Self::Bind { source, .. } => conversation(source),
            // A reported startup is a tmux-only proof: Rmux never offers it.
            Self::StartupTarget | Self::BindStartup { .. } => false,
            Self::ObserveAsyncOther { source, .. } => {
                conversation(source) && source.agent == Agent::Codex
            }
            // Of the dialogs, only Codex's asynchronous follow-up question was checked on Rmux.
            Self::Input { source, input, .. } => {
                conversation(source)
                    && (matches!(input, Input::Send { .. } | Input::SendLong { .. })
                        || source.agent == Agent::Codex && input.answers_async_question())
            }
            #[cfg(test)]
            Self::Gate { .. } => true,
        }
    }
    fn validate(&self) -> Result<()> {
        match self {
            #[cfg(test)]
            Self::Gate { .. } => Ok(()),
            Self::Snapshot | Self::ServerInstance | Self::StartupTarget => Ok(()),
            Self::Bind {
                destination,
                source,
            }
            | Self::BindStartup {
                scope: StartupScope { destination, .. },
                source,
                ..
            } => {
                destination.validate()?;
                source.validate()
            }
            Self::Release { receipt }
            | Self::ObserveAsyncOther { receipt, .. }
            | Self::Input { receipt, .. }
                if receipt.len() != 36 || uuid::Uuid::parse_str(receipt).is_err() =>
            {
                Err(invalid())
            }
            Self::Release { .. } => Ok(()),
            Self::ObserveAsyncOther { source, seen, .. } => {
                validate_async_other_observation(source, seen)
            }
            Self::Input { source, input, .. } => {
                source.validate()?;
                input.validate_for(source)
            }
        }
    }
}
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum OtherEditKey {
    End,
    Clear,
    Submit,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Input {
    Send {
        text: String,
    },
    /// Submit an exact already-visible Claude prompt, after the native editor proof. Never type the text again.
    SubmitMirroredPrompt {
        text: String,
        seen: Vec<String>,
    },
    /// Read the draft a clipped Claude editor holds: guarded caret moves only, and the caret goes back where it was.
    ReadMirroredPrompt {
        seen: Vec<String>,
    },
    /// One bounded part of a long prompt. Nothing is written into the editor.
    StagePrompt {
        text: String,
        start: bool,
        last: bool,
    },
    /// Final paste and Enter into the exact empty editor seen by the native composer.
    CommitPrompt {
        seen: Vec<String>,
    },
    /// One explicitly confirmed clear step of the visible current Claude editor.
    DiscardClaudeInputStep {
        seen: Vec<String>,
    },
    /// Explicitly discard the current opaque Codex editor, not the native draft.
    #[serde(rename = "discard_rejected_codex_input")]
    DiscardRejectedCodex {
        seen: Vec<String>,
        provided: usize,
        x: usize,
        y: usize,
        width: usize,
    },
    /// Discard the owned staged buffer, not the editor.
    CancelPrompt {},
    /// Paste a draft into the bound pane without submitting it.
    Insert {
        text: String,
    },
    /// Clears the agent's own input box without submitting: `lines` lines of it, Ctrl+U once for each line's text and once for each break
    /// (checked on Claude Code 2.1.326, Codex 0.174.0 and OpenCode 2.3.2; on an empty box it does nothing). A caret that was not at the end leaves
    /// text behind, which the caller reads off the screen before it inserts anything. `end` first moves the caret to the end of its line
    /// (Ctrl+E), so a caret in the middle of a line no longer leaves the text after it.
    /// `paste` says the text to follow has a line break or a tab: nothing is cleared where tmux cannot prove bracketed paste for it.
    #[serde(rename = "clear_input")]
    Clear {
        lines: u8,
        #[serde(default)]
        end: bool,
        #[serde(default)]
        paste: bool,
    },
    RequestStop,
    /// One option of a numbered dialog: Claude Code's key for it is the digit alone, no Enter (verified on 2.1.318).
    Select {
        option: u8,
        of: u8,
    },
    /// Confirms a multi-select list of `of` options: Claude Code puts its Submit row after "Type something".
    Submit {
        of: u8,
    },
    /// A prompt longer than `Send` takes: up to `LONG_MAX` bytes as one bracketed paste, then Enter.
    SendLong {
        text: String,
    },
    /// One Shift+Tab, Claude Code's permission-mode cycle (profile `claude-2.1`). The reply reads the mode back off the status line.
    CycleMode {},
    /// Moves the highlight of a list dialog by `rows` (negative is up) and, with `enter`, presses Enter: how a person chooses a row.
    /// `seen` is the dialog block the card drew, row by row: the pane is read again right before the key and must show that
    /// block exactly once, else nothing is sent.
    /// With `space` it ticks the row it landed on instead (Claude Code's check list, Space), and then takes no `enter`.
    Pick {
        rows: i8,
        enter: bool,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        space: bool,
        /// Side-by-side options use Left and Right. Managed Herdr only accepts these keys on Codex status tabs.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        across: bool,
        seen: Vec<String>,
    },
    /// One line typed into the free-text row a dialog has open, then Enter. Only Herdr's own agent input has this kind (its `prompt`
    /// refuses an agent that waits for an answer); tmux sends the same line as `Send`.
    Type {
        text: String,
    },
    /// One line into the boxed secret field (an API key or a login code) of a Claude Code dialog or Codex's first-run sign-in, then Enter,
    /// only while the pane still shows that field once. The line is the secret itself: it is sent as keys and never kept, logged or echoed in an error.
    TypeSecret {
        text: String,
        seen: Vec<String>,
    },
    /// Types `t` in Codex's hook table (trust all) or in one event's hook list (trust the highlighted hook), only while the pane
    /// still shows the captured block, whose footer offers that key.
    TrustHook {
        seen: Vec<String>,
    },
    /// `c` on Codex's Session status panel (Copy all), only while the pane still shows that panel. Codex copies with OSC 52,
    /// which reaches the attached terminal and its clipboard consent.
    CopyStatus {
        seen: Vec<String>,
    },
    /// Text with no Enter into Claude Code's Settings pane, only while it still shows the captured block once: a Config search query, or
    /// the `r` that cycles the Stats date ranges.
    TypeSettings {
        text: String,
        seen: Vec<String>,
    },
    /// Escapes a dialog only if the pane still shows the captured dialog block once.
    Dismiss {
        seen: Vec<String>,
    },
    /// Opens Codex's collapsed async question stack with Shift+Left, after exact screen readback.
    OpenAsyncQuestion {
        seen: Vec<String>,
    },
    /// One line into an empty Codex async free-text question, without Enter, only while its screen still matches.
    TypeAsyncQuestion {
        text: String,
        seen: Vec<String>,
    },
    /// A modified horizontal arrow in an expanded Codex question.
    NavigateAsyncQuestion {
        next: bool,
        seen: Vec<String>,
    },
    /// Ctrl+] skips the exact expanded Codex question.
    SkipAsyncQuestion {
        seen: Vec<String>,
    },
    /// Ctrl+U clears a single visible draft in the exact Codex async text field.
    ClearAsyncQuestion {
        seen: Vec<String>,
    },
    /// A fixed editor-only key on an exact, currently focused edited Other row.
    EditAsyncOther {
        key: OtherEditKey,
        seen: Vec<String>,
    },
    /// One guarded move or Enter on the exact blocking question or confirmation (never both).
    PickBlockingQuestion {
        rows: i8,
        enter: bool,
        seen: Vec<String>,
    },
    /// One unmodified horizontal arrow only where the exact blocking question advertises a neighboring page.
    NavigateBlockingQuestion {
        next: bool,
        seen: Vec<String>,
    },
    /// Tab toggles the exact blocking Codex question notes editor.
    ToggleBlockingNotes {
        seen: Vec<String>,
    },
    /// Literal short text only into an exact empty blocking Codex notes editor, without Enter.
    TypeBlockingNotes {
        text: String,
        seen: Vec<String>,
    },
    /// One Left arrow, which Claude Code's question dialog reads as the previous page, only if the pane still shows the page `seen` once.
    Back {
        seen: Vec<String>,
    },
    /// One Right arrow, the next page of that dialog, under the same screen guard as `Back`.
    Next {
        seen: Vec<String>,
    },
    /// A recorded rewind key. Codex opens, browses and restores its conversation; Claude only opens and highlights, never confirms a restore.
    /// The pane is read again right before the key and must show `seen` exactly once; each key names the screen it is for.
    Rewind {
        key: RewindKey,
        seen: Vec<String>,
        /// Exact recorded selected prompt for native tmux confirmation; other keys never take text.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        expected: Option<String>,
    },
    /// A semantic Claude picker or restore operation, only on the exact selected row.
    ClaudeRewind {
        key: ClaudeRewindAction,
        seen: Vec<String>,
        /// A summary's optional context, for `context` only: pasted into the highlighted row without Enter.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        text: Option<String>,
    },
}
/// The longest summary context: a longer one can push its own prompt off a short pane, where it cannot be read back.
const SUMMARY_CONTEXT: usize = 80;
/// The tmux name of the key a person presses for it.
fn claude_rewind_key(action: ClaudeRewindAction) -> &'static str {
    match action {
        ClaudeRewindAction::Up => "Up",
        ClaudeRewindAction::Down => "Down",
        ClaudeRewindAction::Dismiss => "Escape",
        ClaudeRewindAction::PageDown => "PageDown",
        _ => "Enter",
    }
}
/// Opening and preselecting a rewind never automatically chooses a Claude restore.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RewindKey {
    Open,
    Back,
    Confirm,
    Cancel,
    ClaudeOpen,
    ClaudeBack,
    /// Types `/undo` and Enter into Kimi Code's empty box: its two-Escape gesture closes after 600 ms, less than a slow link needs.
    KimiOpen,
}
impl RewindKey {
    pub(crate) fn for_agent(self, agent: &str) -> bool {
        match self {
            Self::ClaudeOpen | Self::ClaudeBack => agent == "claude",
            Self::KimiOpen => agent == "kimi",
            _ => agent == "codex",
        }
    }
}
#[cfg(test)]
impl Input {
    /// A pick whose dialog block passes validation, for tests of the paths that never compare `seen` with a pane.
    pub(crate) fn pick_for_test(rows: i8, enter: bool) -> Self {
        Self::Pick {
            rows,
            enter,
            space: false,
            across: false,
            seen: Self::seen_for_test(),
        }
    }
    /// A rewind key whose block passes validation, for tests of the paths that never compare `seen` with a pane.
    pub(crate) fn rewind_for_test(key: RewindKey) -> Self {
        Self::Rewind {
            key,
            expected: None,
            seen: match key {
                RewindKey::Open => ["─".repeat(20).as_str(), "› ", "─".repeat(20).as_str()]
                    .map(String::from)
                    .to_vec(),
                RewindKey::ClaudeOpen => ["─".repeat(20).as_str(), "❯", "─".repeat(20).as_str()]
                    .into_iter()
                    .map(String::from)
                    .collect(),
                RewindKey::ClaudeBack => [
                    "Rewind",
                    "Restore the code and/or conversation to the point before…",
                    "❯ (current)",
                    "Enter to continue · Esc to cancel",
                ]
                .into_iter()
                .map(String::from)
                .collect(),
                _ => [
                    "• charlie",
                    "  Worked for 1s",
                    "Browsing transcript · ←→/hl prompts · ↵ rewind · esc back",
                ]
                .map(String::from)
                .to_vec(),
            },
        }
    }
    /// One of each key of Codex's async question stack and one typed line, with rows nothing checks.
    #[cfg(test)]
    pub(crate) fn async_key_cases_for_test() -> [Self; 6] {
        let seen = Vec::new;
        [
            Self::OpenAsyncQuestion { seen: seen() },
            Self::NavigateAsyncQuestion {
                next: false,
                seen: seen(),
            },
            Self::SkipAsyncQuestion { seen: seen() },
            Self::ClearAsyncQuestion { seen: seen() },
            Self::EditAsyncOther {
                key: OtherEditKey::End,
                seen: seen(),
            },
            Self::TypeAsyncQuestion {
                text: "Lime".into(),
                seen: seen(),
            },
        ]
    }
    /// `Back` and `Next` over the same block, with the key names Herdr and Zellij take for them.
    pub(crate) fn step_cases_for_test() -> [(Self, &'static str); 2] {
        [
            (
                Self::Back {
                    seen: Self::seen_for_test(),
                },
                "left",
            ),
            (
                Self::Next {
                    seen: Self::seen_for_test(),
                },
                "right",
            ),
        ]
    }
    pub(crate) fn seen_for_test() -> Vec<String> {
        ["Pick one", "1. Yes", "Enter to confirm"]
            .map(String::from)
            .to_vec()
    }
}
/// A clipped editor is read through one guarded caret move at a time, each with two captures of the pane.
const CLIPPED_WALK: std::time::Duration = std::time::Duration::from_secs(25);
const CLIPPED_DEADLINE: std::time::Duration = std::time::Duration::from_secs(30);
const CLIPPED_BUDGET: usize = 32 * 1024 * 1024;
/// What `Send` takes in one tmux command.
pub(crate) const SEND_MAX: usize = 4096;
/// What `SendLong` takes: bounded, never split into several messages. Only tmux has this kind.
pub(crate) const LONG_MAX: usize = 64 * 1024;
/// Payload bytes one tmux command carries while a long prompt is assembled in a private paste buffer.
const CHUNK: usize = 4096;
/// Rows one `pick` may move: far more than any dialog list shows at once.
const PICK_ROWS: i8 = 30;
/// The most lines of an input box one `clear_input` empties.
const CLEAR_LINES: u8 = 64;
/// The longest line a `Type` takes: what the Agent view's answer field allows.
const TYPE_MAX: usize = 1000;
/// What the block of a dialog a `pick` was read from may hold: far more than any list dialog draws.
const SEEN_ROWS: usize = 100;
const SEEN_ROW_BYTES: usize = 2000;
const SEEN_BYTES: usize = 64 * 1024;
/// A block that is a title and a footer around too little cannot tell one dialog from another.
const SEEN_TEXT_ROWS: usize = 3;

/// A dialog block a screen can be compared with: bounded, printable, starting and ending on text.
pub(crate) fn valid_rejected_codex_editor(
    seen: &[String],
    provided: usize,
    x: usize,
    y: usize,
    width: usize,
) -> bool {
    y < seen.len()
        && x < width
        && (24..=lazysh_common::terminal_ink::SCREEN_COLUMNS).contains(&width)
        && provided != 0
        && seen_valid_trimmed(seen)
}

const BUFFER_NAMES: &str = "list-buffers -F '#{buffer_name}'";
fn seen_valid_trimmed(seen: &[String]) -> bool {
    seen.len() <= SEEN_ROWS
        && seen.iter().map(String::len).sum::<usize>() <= SEEN_BYTES
        && seen
            .iter()
            .all(|row| row.len() <= SEEN_ROW_BYTES && !row.chars().any(char::is_control))
        && seen.iter().filter(|row| !row.trim().is_empty()).count() >= SEEN_TEXT_ROWS
}
/// The footers of Codex's hook screens that offer `t` (`codex-0.180.0-hook-*.txt`); a status row or two may follow one.
fn hook_trust_seen(seen: &[String]) -> bool {
    seen.last().is_some_and(|row| {
        matches!(
            row.trim(),
            "t trust all · enter review · esc close" | "t trust · esc back"
        )
    })
}
/// Codex's Session status panel: its title row (the version, or the last copy's result) and a footer that offers `c`.
fn status_panel_seen(seen: &[String]) -> bool {
    const COPIED: &str = "  Sent Whole status · try pasting";
    seen.first()
        .is_some_and(|row| row.starts_with("  >_ Session status ") || row == COPIED)
        && seen.last().is_some_and(|row| {
            row.starts_with("  ←/→ tabs · ↑/↓/j/k select · c copy all · ")
                || row.starts_with("  ←→  ↑/↓/j/k  c all  ")
        })
}
fn seen_valid(seen: &[String]) -> bool {
    seen_valid_trimmed(seen)
        && seen.first().is_some_and(|row| !row.trim().is_empty())
        && seen.last().is_some_and(|row| !row.trim().is_empty())
}

pub(crate) fn validate_async_other_observation(source: &Source, seen: &[String]) -> Result<()> {
    source.validate()?;
    if source.agent == Agent::Codex
        && source.view == View::Conversation
        && edited_other(seen).is_some()
    {
        Ok(())
    } else {
        Err(invalid())
    }
}
fn edited_other(seen: &[String]) -> Option<(usize, usize, &str)> {
    if !seen_valid(seen) {
        return None;
    }
    async_editable_editor(seen)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct EditorCursor {
    x: usize,
    y: usize,
    pub(crate) width: usize,
    pub(crate) height: usize,
}
impl EditorCursor {
    /// A visible caret inside a pane of that size.
    pub(crate) fn new(x: usize, y: usize, width: usize, height: usize) -> Option<Self> {
        (x < width && y < height).then_some(Self {
            x,
            y,
            width,
            height,
        })
    }
    fn parse(rows: &[String]) -> Option<Self> {
        Self::parse_flag(rows, true)
    }
    fn parse_flag(rows: &[String], visible: bool) -> Option<Self> {
        let [row] = rows else {
            return None;
        };
        let fields = row.split('|').collect::<Vec<_>>();
        let [flag, x, y, width, height] = fields.as_slice() else {
            return None;
        };
        if *flag != if visible { "1" } else { "0" } {
            return None;
        }
        let [x, y, width, height] =
            [*x, *y, *width, *height].map(|v| v.parse::<u16>().ok().map(usize::from));
        let (x, y, width, height) = (x?, y?, width?, height?);
        Self::new(x, y, width, height)
    }
    pub(crate) fn editor(self, styled: &[String], seen: &[String]) -> Option<AsyncOtherEditor> {
        if styled.len() != self.height {
            return None;
        }
        let screen = lazysh_common::terminal_ink::HostScreen::parse(&styled.join("\n"));
        let mut rows = screen.rows;
        // capture-pane may end in a blank row; only pad explicit trailing rows.
        if rows.len() > self.height {
            return None;
        }
        rows.resize(self.height, String::new());
        if !seen_valid(seen) {
            return None;
        }
        let (value, at_end) = async_other_editor(
            &rows,
            &screen.ink,
            seen,
            AsyncOtherCaret {
                x: self.x,
                y: self.y,
                width: self.width,
                height: self.height,
                visible: true,
            },
        )?;
        Some(AsyncOtherEditor {
            value: value.to_owned(),
            at_end,
        })
    }
}

#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AsyncOtherEditor {
    pub(crate) value: String,
    pub(crate) at_end: bool,
}

/// Whether `screen` shows `seen` as one run of rows exactly once (compared without trailing blanks): a dialog that is gone,
/// changed, or drawn twice is not the one the card was read from.
pub(crate) fn shows_once(screen: &[String], seen: &[String]) -> bool {
    seen_start(screen, seen).is_some()
}
fn seen_start(screen: &[String], seen: &[String]) -> Option<usize> {
    let rows = |rows: &[String]| {
        rows.iter()
            .map(|row| without_queue_countdown(row.trim_end()).to_owned())
            .collect::<Vec<_>>()
    };
    let (screen, seen) = (rows(screen), rows(seen));
    if seen.is_empty() {
        return None;
    }
    let mut matches = screen
        .windows(seen.len())
        .enumerate()
        .filter(|(_, run)| *run == seen);
    let (start, _) = matches.next()?;
    let tail = &screen[start + seen.len()..];
    (matches.next().is_none()
        && (!(claude_settings_heading(&seen[0]) || claude_permissions_heading(&seen))
            || tail.iter().all(String::is_empty))
        && blocking_question_tail_complete(&seen, tail.iter().map(String::as_str)))
    .then_some(start)
}
fn claude_settings_heading(row: &str) -> bool {
    matches!(
        row.split_whitespace().collect::<Vec<_>>().as_slice(),
        ["Settings", "Status", "Config", "Usage"]
            | ["Settings", "Status", "Config", "Usage", "Stats"]
    )
}

/// Claude Code's `/permissions` tab strip, wrapped onto a second row when the pane is narrow.
fn claude_permissions_heading(rows: &[String]) -> bool {
    const STRIP: &str = "Permissions Recently blocked Allow Ask Deny Auto mode Workspace";
    rows.iter()
        .take_while(|row| !row.trim().is_empty())
        .flat_map(|row| row.split_whitespace())
        .eq(STRIP.split(' '))
}

/// The Config tab's search row, holding its placeholder or a query.
fn claude_config_seen(seen: &[String]) -> bool {
    seen.iter()
        .any(|row| row.trim_start_matches([' ', '│']).starts_with("⌕ "))
}
/// The Stats tab's two views.
fn claude_stats_seen(seen: &[String]) -> bool {
    seen.iter()
        .any(|row| row.split_whitespace().eq(["Overview", "Models"]))
}
/// A Config list row Enter flips or opens: Claude Code 2.1.326 and 2.1.354 footers, which a narrow pane wraps onto a second row.
fn claude_config_footer(seen: &[String]) -> bool {
    let tail = seen[seen.len().saturating_sub(2)..]
        .iter()
        .map(|row| row.trim())
        .collect::<Vec<_>>()
        .join(" ");
    ["Enter/Space to change", "space to toggle", "enter to open"]
        .iter()
        .any(|hint| tail.contains(hint))
}

/// The footer of Codex's transcript overlay, which every key past the opening one must be read from.
const REWIND_FOOTER: &str = "Browsing transcript";
/// What the rows a rewind key is read from must show: `Open` an idle input box (no turn to interrupt), the others the transcript overlay.
fn rewind_screen_valid(key: RewindKey, seen: &[String]) -> bool {
    match key {
        RewindKey::Open => {
            seen.iter().any(|row| row.trim_start().starts_with("› "))
                && !seen.iter().any(|row| row.contains("esc to interrupt"))
        }
        RewindKey::KimiOpen => matches!(
            seen,
            [top, input, bottom] if top.trim().starts_with('╭')
                && input
                    .trim()
                    .strip_prefix("│ >")
                    .and_then(|rest| rest.strip_suffix('│'))
                    .is_some_and(|rest| rest.trim().is_empty())
                && bottom.trim().starts_with('╰')
        ),
        RewindKey::ClaudeOpen => {
            let rule = |row: &str| row.chars().count() >= 20 && row.chars().all(|c| c == '─');
            seen.len() >= 3
                && rule(seen[0].trim())
                && seen[1].trim() == "❯"
                && rule(seen[2].trim())
                && !seen.iter().any(|row| row.contains("esc to interrupt"))
        }
        RewindKey::ClaudeBack => {
            seen.first().is_some_and(|row| row.trim() == "Rewind")
                && seen
                    .iter()
                    .filter(|row| row.trim_start().starts_with("❯ "))
                    .count()
                    == 1
                && seen
                    .iter()
                    .skip(1)
                    .take(6)
                    .map(|row| row.trim())
                    .filter(|row| !row.is_empty())
                    .collect::<Vec<_>>()
                    .join(" ")
                    .starts_with("Restore the code and/or conversation to the point before…")
                && seen
                    .last()
                    .is_some_and(|row| row.trim() == "Enter to continue · Esc to cancel")
        }
        RewindKey::Back | RewindKey::Confirm | RewindKey::Cancel => {
            seen.last().is_some_and(|row| {
                row.trim().starts_with(REWIND_FOOTER)
                    && row.contains("↵ rewind")
                    && (key != RewindKey::Cancel || row.trim_end().ends_with("· esc back"))
            })
        }
    }
}
/// Dismiss only the live overlay at the bottom, never a copied or scrolled-away footer.
fn rewind_cancel_screen(screen: &[String], seen: &[String]) -> bool {
    shows_once(screen, seen)
        && screen
            .iter()
            .rfind(|row| !row.trim().is_empty())
            .map(|row| row.trim_end())
            == seen.last().map(|row| row.trim_end())
}
fn valid_rewind_expected(text: &str) -> bool {
    !text.trim().is_empty() && text.len() <= 4096 && !text.chars().any(char::is_control)
}
/// 0.175.0 marks only the selected prompt's complete visible body with reverse. A clipped,
/// wrapped, duplicated, or unstyled prompt is not positive pre-confirmation evidence.
fn rewind_selection_matches(styled: &[String], seen: &[String], expected: &str) -> bool {
    if !valid_rewind_expected(expected) {
        return false;
    }
    let screen = lazysh_common::terminal_ink::HostScreen::parse(&styled.join("\n"));
    if screen.inverse_cells.is_none() || !rewind_cancel_screen(&screen.rows, seen) {
        return false;
    }
    let mut selected = false;
    let mut occurrences = 0;
    for (row, reverse) in screen.rows.iter().zip(&screen.reverse) {
        let body = row.trim_end().strip_prefix("› ");
        if body == Some(expected) {
            occurrences += 1;
        }
        if reverse.contains('r') {
            if selected
                || body != Some(expected)
                || reverse.len() != 2 + expected.chars().count()
                || !reverse.starts_with("  ")
                || !reverse[2..].bytes().all(|byte| byte == b'r')
            {
                return false;
            }
            selected = true;
        }
    }
    selected && occurrences == 1
}
impl Input {
    /// Whether the pane must prove bracketed paste first, which tmux older than 3.5 cannot. A single printable line needs no
    /// proof for the mirrored draft: it has nothing that acts as a key, so it lands the same typed or pasted.
    fn needs_bracket_proof(&self, rmux: bool) -> bool {
        match self {
            Self::Insert { text } => rmux || text.chars().any(char::is_control),
            Self::Clear { paste, .. } => *paste,
            // A summary's context goes into a menu row, where a typed digit would choose an option.
            Self::ClaudeRewind { text: Some(_), .. } => true,
            _ => rmux && (self.long_text().is_some() || self.paste_text().is_some()),
        }
    }

    pub(crate) fn validate(&self) -> Result<()> {
        if let Self::Send { text }
        | Self::SendLong { text }
        | Self::Insert { text }
        | Self::StagePrompt { text, .. } = self
        {
            let range = match self {
                Self::Send { .. } | Self::StagePrompt { .. } => 1..=SEND_MAX,
                Self::Insert { .. } => 1..=LONG_MAX,
                _ => SEND_MAX + 1..=LONG_MAX,
            };
            if !range.contains(&text.len())
                || text.chars().any(|c| {
                    (c.is_control() && !matches!(c, '\n' | '\t'))
                        || matches!(c, '\u{2028}' | '\u{2029}')
                })
            {
                return Err(invalid());
            }
        }
        if let Self::Type { text }
        | Self::TypeSecret { text, .. }
        | Self::TypeSettings { text, .. }
        | Self::TypeAsyncQuestion { text, .. }
        | Self::TypeBlockingNotes { text, .. } = self
        {
            if !(1..=TYPE_MAX).contains(&text.len())
                || text
                    .chars()
                    .any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}'))
            {
                return Err(invalid());
            }
        }
        if let Self::SubmitMirroredPrompt { text, seen } = self {
            if !(1..=SEND_MAX).contains(&text.len())
                || text.trim() != text
                || !text
                    .bytes()
                    .all(|byte| byte == b'\n' || (b' '..=b'~').contains(&byte))
                || !seen_valid(seen)
            {
                return Err(invalid());
            }
        }
        if let Self::CommitPrompt { seen }
        | Self::DiscardClaudeInputStep { seen }
        | Self::ReadMirroredPrompt { seen } = self
        {
            if !seen_valid(seen) {
                return Err(invalid());
            }
        }
        if let Self::DiscardRejectedCodex {
            seen,
            provided,
            x,
            y,
            width,
        } = self
        {
            if !valid_rejected_codex_editor(seen, *provided, *x, *y, *width) {
                return Err(invalid());
            }
        }
        // Digits 1-9 are the only option keys; a dialog with more options stays in the terminal.
        match self {
            Self::Clear { lines, .. } if !(1..=CLEAR_LINES).contains(lines) => {
                return Err(invalid())
            }
            Self::Select { option, of } if !(1..=9).contains(of) || !(1..=*of).contains(option) => {
                return Err(invalid())
            }
            Self::Submit { of } if !(1..=8).contains(of) => return Err(invalid()),
            Self::Pick {
                rows,
                enter,
                space,
                seen,
                ..
            } if !(-PICK_ROWS..=PICK_ROWS).contains(rows)
                || (*rows == 0 && !enter && !space)
                || (*enter && *space)
                || !seen_valid(seen) =>
            {
                return Err(invalid())
            }
            Self::OpenAsyncQuestion { seen } if !seen_valid(seen) || !async_queue_seen(seen) => {
                return Err(invalid())
            }
            Self::TrustHook { seen } if !seen_valid(seen) || !hook_trust_seen(seen) => {
                return Err(invalid())
            }
            Self::TypeSecret { seen, .. }
                if !seen_valid(seen) || !lazysh_common::secret_box_seen(seen) =>
            {
                return Err(invalid())
            }
            Self::TypeSettings { text, seen }
                if !seen_valid(seen)
                    || !claude_settings_heading(&seen[0])
                    || !(claude_config_seen(seen) || text == "r" && claude_stats_seen(seen)) =>
            {
                return Err(invalid())
            }
            Self::TypeAsyncQuestion { seen, .. } if !seen_valid(seen) || !async_text_seen(seen) => {
                return Err(invalid())
            }
            Self::NavigateAsyncQuestion { next, seen }
                if !seen_valid(seen) || !async_navigation_seen(seen, *next) =>
            {
                return Err(invalid())
            }
            Self::SkipAsyncQuestion { seen }
                if !seen_valid(seen) || !async_navigation_seen(seen, false) =>
            {
                return Err(invalid())
            }
            Self::ClearAsyncQuestion { seen }
                if !seen_valid(seen) || !async_text_draft_seen(seen) =>
            {
                return Err(invalid())
            }
            Self::EditAsyncOther { key, seen }
                if !seen_valid(seen)
                    || !async_editor_accepts_edit(seen, *key == OtherEditKey::Submit) =>
            {
                return Err(invalid())
            }
            Self::PickBlockingQuestion { rows, enter, seen }
                if !seen_valid(seen)
                    || !(-9..=9).contains(rows)
                    || (*rows == 0 && !enter)
                    || (*rows != 0 && *enter)
                    || if *enter {
                        !blocking_question_submit_seen(seen)
                    } else {
                        !blocking_question_move_seen(seen, *rows)
                    } =>
            {
                return Err(invalid())
            }
            Self::NavigateBlockingQuestion { next, seen }
                if !seen_valid(seen) || !blocking_question_navigate_seen(seen, *next) =>
            {
                return Err(invalid())
            }
            Self::ToggleBlockingNotes { seen }
                if !seen_valid(seen) || !blocking_question_toggle_seen(seen) =>
            {
                return Err(invalid())
            }
            Self::TypeBlockingNotes { text, seen }
                if text == "Add notes"
                    || !seen_valid(seen)
                    || blocking_question_seen(seen) != Some(BlockingQuestion::EmptyNotes) =>
            {
                return Err(invalid())
            }
            Self::CopyStatus { seen } if !seen_valid(seen) || !status_panel_seen(seen) => {
                return Err(invalid())
            }
            Self::Dismiss { seen } | Self::Back { seen } | Self::Next { seen }
                if !seen_valid(seen) =>
            {
                return Err(invalid())
            }
            Self::Rewind {
                key,
                seen,
                expected,
            } if !seen_valid(seen)
                || !rewind_screen_valid(*key, seen)
                || expected.as_ref().is_some_and(|text| {
                    *key != RewindKey::Confirm || !valid_rewind_expected(text)
                }) =>
            {
                return Err(invalid())
            }
            Self::ClaudeRewind { key, seen, text }
                if !seen_valid(seen)
                    || claude_rewind::selected(seen, *key).is_none()
                    || text.is_some() != (*key == ClaudeRewindAction::Context)
                    || text.as_ref().is_some_and(|text| {
                        text.is_empty()
                            || text.trim() != text
                            || text.chars().count() > SUMMARY_CONTEXT
                            || text.chars().any(char::is_control)
                    }) =>
            {
                return Err(invalid())
            }
            _ => {}
        }
        Ok(())
    }
    /// A key profile belongs to one agent: its bytes are never sent to another program.
    pub(crate) fn validate_for(&self, source: &Source) -> Result<()> {
        self.validate()?;
        if matches!(
            self,
            Self::SubmitMirroredPrompt { .. }
                | Self::ReadMirroredPrompt { .. }
                | Self::DiscardClaudeInputStep { .. }
        ) && (source.agent != Agent::Claude || source.view != View::Conversation)
        {
            return Err(invalid());
        }
        if matches!(self, Self::DiscardRejectedCodex { .. })
            && (source.agent != Agent::Codex || source.view != View::Conversation)
        {
            return Err(invalid());
        }
        if source.view == View::Fresh && !self.prompt_stage() {
            return Err(invalid());
        }
        if self.prompt_stage()
            && (!matches!(source.view, View::Conversation | View::Fresh)
                || source.agent.stream_program().is_none()
                || source.agent == Agent::Opencode && source.transcript_session_id.is_none())
        {
            return Err(invalid());
        }
        if source.startup && !matches!(self, Self::Send { .. } | Self::SendLong { .. }) {
            return Err(invalid());
        }
        if matches!(self, Self::CycleMode {}) && source.agent != Agent::Claude {
            return Err(invalid());
        }
        if let Self::Pick {
            rows,
            enter,
            space,
            across: true,
            seen,
        } = self
        {
            if source.agent == Agent::Claude
                && (*enter
                    || *space
                    || !matches!(rows, -1 | 1)
                    || !(seen.first().is_some_and(|row| claude_settings_heading(row))
                        || claude_permissions_heading(seen)))
            {
                return Err(invalid());
            }
        }
        // Claude's Config list moves the keyboard one key group at a time and flips a switch only from a row its footer says Enter changes.
        if let Self::Pick {
            rows,
            enter,
            space,
            across: false,
            seen,
        } = self
        {
            if source.agent == Agent::Claude
                && seen.first().is_some_and(|row| claude_settings_heading(row))
                && (*space
                    || *enter && (*rows != 0 || !claude_config_footer(seen))
                    // Stats takes one Up or Down to move between its tab strip and its views.
                    || !(claude_config_seen(seen)
                        || !*enter && matches!(rows, -1 | 1) && claude_stats_seen(seen)))
            {
                return Err(invalid());
            }
        }
        if (self.is_async_question_key()
            || matches!(
                self,
                Self::PickBlockingQuestion { .. }
                    | Self::NavigateBlockingQuestion { .. }
                    | Self::ToggleBlockingNotes { .. }
                    | Self::TypeBlockingNotes { .. }
                    | Self::TrustHook { .. }
            ))
            && source.agent != Agent::Codex
        {
            return Err(invalid());
        }
        if matches!(self, Self::EditAsyncOther { .. }) && source.view != View::Conversation {
            return Err(invalid());
        }
        if matches!(self, Self::ClaudeRewind { .. })
            && (source.agent != Agent::Claude || source.view != View::Conversation)
        {
            return Err(invalid());
        }
        // Rewind choices never use a generic option/key action.
        if source.agent == Agent::Claude
            && matches!(self, Self::Pick{seen,..}|Self::Dismiss{seen} if seen.first().is_some_and(|row|row.trim()=="Rewind"))
        {
            return Err(invalid());
        }
        if let Self::Rewind { key, .. } = self {
            if !key.for_agent(source.program().unwrap_or("")) {
                return Err(invalid());
            }
        }
        if matches!(self, Self::TypeSettings { .. }) && source.agent != Agent::Claude {
            return Err(invalid());
        }
        // A first-run page has no conversation yet, so the dialog view also takes the guarded secret line.
        // Codex only there: its API key box was checked to take this text and Enter.
        if matches!(self, Self::TypeSecret { .. })
            && source.agent != Agent::Claude
            && !(source.agent == Agent::Codex && source.view == View::Dialog)
        {
            return Err(invalid());
        }
        if matches!(self, Self::CopyStatus { .. }) && source.agent != Agent::Codex {
            return Err(invalid());
        }
        // Kimi Code's draft (the prompt a rewind puts back) is replaced in its box; `chat_dispatch` ties each write to the program.
        let kimi_draft = source.is_dialog()
            && source.agent == Agent::KimiCode
            && matches!(self, Self::Insert { .. } | Self::Clear { .. });
        if source.view == View::Dialog
            && !kimi_draft
            && !matches!(
                self,
                Self::Pick { .. }
                    | Self::Dismiss { .. }
                    | Self::TrustHook { .. }
                    | Self::TypeSecret { .. }
                    | Self::Rewind {
                        key: RewindKey::KimiOpen,
                        ..
                    }
                    | Self::CopyStatus { .. }
            )
        {
            return Err(invalid());
        }
        if matches!(self, Self::Clear { .. })
            && !kimi_draft
            && !matches!(
                source.agent,
                Agent::Claude | Agent::Codex | Agent::Opencode | Agent::Gemini | Agent::GrokAcp
            )
        {
            return Err(invalid());
        }
        Ok(())
    }
    pub(crate) fn is_blocking_question(&self) -> bool {
        matches!(
            self,
            Self::PickBlockingQuestion { .. }
                | Self::NavigateBlockingQuestion { .. }
                | Self::ToggleBlockingNotes { .. }
                | Self::TypeBlockingNotes { .. }
        )
    }
    pub(crate) fn requires_blocking_pages(&self) -> bool {
        match self {
            Self::NavigateBlockingQuestion { .. } => true,
            Self::PickBlockingQuestion { seen, .. }
            | Self::ToggleBlockingNotes { seen }
            | Self::TypeBlockingNotes { seen, .. } => seen
                .first()
                .is_none_or(|row| row != "  Question 1/1 (1 unanswered)"),
            _ => false,
        }
    }
    fn claude_context(&self) -> Option<&str> {
        match self {
            Self::ClaudeRewind { text, .. } => text.as_deref(),
            _ => None,
        }
    }
    /// The inputs only Codex's asynchronous question takes.
    fn is_async_question_key(&self) -> bool {
        matches!(
            self,
            Self::OpenAsyncQuestion { .. }
                | Self::TypeAsyncQuestion { .. }
                | Self::NavigateAsyncQuestion { .. }
                | Self::SkipAsyncQuestion { .. }
                | Self::ClearAsyncQuestion { .. }
                | Self::EditAsyncOther { .. }
        )
    }
    /// Those, and a `pick`, which counts only on the whole expanded question.
    fn answers_async_question(&self) -> bool {
        self.is_async_question_key()
            || matches!(self, Self::Pick { space: false, across: false, seen, .. } if async_navigation_seen(seen, false))
    }
    fn rewind_requires_program(&self) -> bool {
        matches!(
            self,
            Self::Rewind {
                key: RewindKey::Confirm | RewindKey::Cancel | RewindKey::KimiOpen,
                ..
            }
        )
    }
    pub(crate) fn prompt_stage(&self) -> bool {
        matches!(
            self,
            Self::StagePrompt { .. } | Self::CommitPrompt { .. } | Self::CancelPrompt {}
        )
    }
    /// How many times Ctrl+U clears the box: once for the text of each line and once for each break, and once more for the line the caret is on.
    pub(crate) fn clear_presses(&self) -> Option<usize> {
        match self {
            Self::Clear { lines, .. } => Some(2 * usize::from(*lines) + 1),
            _ => None,
        }
    }
    /// Whether Ctrl+E moves the caret to the end of its line before the Ctrl+U presses.
    pub(crate) fn clear_end(&self) -> bool {
        matches!(self, Self::Clear { end: true, .. })
    }
    fn paste_text(&self) -> Option<&str> {
        match self {
            Self::Send { text } if text.contains(['\n', '\t']) => Some(text),
            _ => None,
        }
    }
    /// Only `SendLong` is assembled in chunks; it has no key form. `pasted` adds the prompts an agent takes only as a paste.
    fn long_text(&self) -> Option<&str> {
        match self {
            Self::SendLong { text } => Some(text),
            _ => None,
        }
    }
    fn keys(&self, pane: &str) -> Result<String> {
        self.validate()?;
        let command = match self {
            Self::Send { text }
            | Self::TypeSecret { text, .. }
            | Self::TypeSettings { text, .. }
            | Self::TypeAsyncQuestion { text, .. }
            | Self::TypeBlockingNotes { text, .. } => {
                // Only generated ASCII hex enters tmux's newline-framed parser.
                let bytes = text
                    .as_bytes()
                    .iter()
                    .map(|b| format!("{b:02x}"))
                    .collect::<Vec<_>>()
                    .join(" ");
                // A literal CR is the terminal's Enter byte. Keep the text and
                // Enter in one bounded send-keys command.
                format!(
                    "send-keys -t {pane} -H {bytes}{}",
                    if matches!(self, Self::Send { .. } | Self::TypeSecret { .. }) {
                        " 0d"
                    } else {
                        ""
                    }
                )
            }
            Self::OpenAsyncQuestion { .. } | Self::NavigateAsyncQuestion { next: true, .. } => {
                format!("send-keys -t {pane} S-Left")
            }
            Self::NavigateAsyncQuestion { next: false, .. } => {
                format!("send-keys -t {pane} S-Right")
            }
            Self::SkipAsyncQuestion { .. } => format!("send-keys -t {pane} C-]"),
            Self::ClearAsyncQuestion { .. } => format!("send-keys -t {pane} C-u"),
            Self::EditAsyncOther { key, .. } => format!(
                "send-keys -t {pane} {}",
                match key {
                    OtherEditKey::End => "C-e",
                    OtherEditKey::Clear => "C-u",
                    OtherEditKey::Submit => "Enter",
                }
            ),
            Self::PickBlockingQuestion { rows, enter, .. } => {
                let keys = if *enter {
                    "Enter".to_owned()
                } else {
                    std::iter::repeat_n(
                        if *rows < 0 { "Up" } else { "Down" },
                        usize::from(rows.unsigned_abs()),
                    )
                    .collect::<Vec<_>>()
                    .join(" ")
                };
                format!("send-keys -t {pane} {keys}")
            }
            Self::NavigateBlockingQuestion { next, .. } => format!(
                "send-keys -t {pane} {}",
                if *next { "Right" } else { "Left" }
            ),
            Self::ToggleBlockingNotes { .. } => format!("send-keys -t {pane} Tab"),
            Self::SubmitMirroredPrompt { .. } => format!("send-keys -t {pane} Enter"),
            Self::ClaudeRewind {
                key, text: None, ..
            } => {
                format!("send-keys -t {pane} {}", claude_rewind_key(*key))
            }
            Self::CopyStatus { .. } => format!("send-keys -t {pane} -H 63"),
            Self::RequestStop
            | Self::Dismiss { .. }
            | Self::Rewind {
                key: RewindKey::Open | RewindKey::Cancel | RewindKey::ClaudeOpen,
                ..
            } => format!("send-keys -t {pane} Escape"),
            // `/undo` and Enter as one write.
            Self::Rewind {
                key: RewindKey::KimiOpen,
                ..
            } => format!("send-keys -t {pane} -H 2f 75 6e 64 6f 0d"),
            Self::Select { option, .. } => format!("send-keys -t {pane} -H {:02x}", b'0' + option),
            Self::SendLong { .. }
            | Self::Insert { .. }
            | Self::Type { .. }
            | Self::StagePrompt { .. }
            | Self::CommitPrompt { .. }
            | Self::DiscardRejectedCodex { .. }
            | Self::DiscardClaudeInputStep { .. }
            | Self::ReadMirroredPrompt { .. }
            | Self::CancelPrompt {}
            | Self::ClaudeRewind { .. } => return Err(invalid()),
            Self::CycleMode {} => format!("send-keys -t {pane} -H 1b 5b 5a"),
            Self::Clear { lines, end, .. } => format!(
                "send-keys -t {pane} {}{}",
                if *end { "C-e " } else { "" },
                ["C-u"; 2 * CLEAR_LINES as usize + 1][..2 * usize::from(*lines) + 1].join(" ")
            ),
            Self::TrustHook { .. } => format!("send-keys -t {pane} t"),
            Self::Submit { .. }
            | Self::Pick { .. }
            | Self::Rewind { .. }
            | Self::Back { .. }
            | Self::Next { .. } => {
                format!("send-keys -t {pane} {}", self.dialog_keys().join(" "))
            }
        };
        Ok(command)
    }
    /// Whether the input is a dialog answer written as named keys (`dialog_keys`), which Herdr and Zellij take as they are.
    pub(crate) fn is_key_answer(&self) -> bool {
        matches!(
            self,
            Self::Select { .. }
                | Self::Submit { .. }
                | Self::Pick { .. }
                | Self::Rewind { .. }
                | Self::Back { .. }
                | Self::Next { .. }
        )
    }
    /// The keys of a dialog answer by name, as a person presses them: an option's digit, `Up`, `Down` and `Enter`. Empty for any other input.
    pub(crate) fn dialog_keys(&self) -> Vec<String> {
        let rows = |key: &str, count: usize| std::iter::repeat_n(key.to_owned(), count);
        match self {
            Self::Select { option, .. } => vec![option.to_string()],
            Self::Submit { of } => rows("Down", usize::from(*of) + 1)
                .chain(["Enter".to_owned()])
                .collect(),
            Self::Pick {
                rows: moved,
                enter,
                space,
                across,
                ..
            } => rows(
                match (*across, *moved < 0) {
                    (false, true) => "Up",
                    (false, false) => "Down",
                    (true, true) => "Left",
                    (true, false) => "Right",
                },
                usize::from(moved.unsigned_abs()),
            )
            .chain(enter.then(|| "Enter".to_owned()))
            .chain(space.then(|| "Space".to_owned()))
            .collect(),
            Self::Rewind { key, .. } => vec![match key {
                RewindKey::Open | RewindKey::Cancel | RewindKey::ClaudeOpen => "Escape",
                RewindKey::ClaudeBack => "Up",
                RewindKey::Back => "Left",
                RewindKey::Confirm => "Enter",
                // Typed by `keys`; Herdr and Zellij refuse it.
                RewindKey::KimiOpen => return Vec::new(),
            }
            .to_owned()],
            Self::Back { .. } => vec!["Left".to_owned()],
            Self::Next { .. } => vec!["Right".to_owned()],
            _ => Vec::new(),
        }
    }
}

/// Gemini CLI 0.74.1 reads an Enter within 30 ms of other input as a newline (`FAST_RETURN_TIMEOUT`).
const GEMINI_ENTER_GAP: Duration = Duration::from_millis(60);

/// The text written as one bracketed paste followed by Enter: a long prompt for every agent, and every prompt for OpenCode, Codex and Gemini CLI.
/// OpenCode's prompt box drops a short prompt written as a burst of keys (checked on OpenCode 2.2.7; a paste arrives whole). Codex takes
/// text and Enter typed together as a paste and keeps the Enter as a new line, so nothing is submitted (checked on Codex 0.180.0).
fn pasted<'a>(agent: &Agent, input: &'a Input) -> Option<&'a str> {
    match input {
        Input::Send { text } if matches!(agent, Agent::Opencode | Agent::Gemini) => Some(text),
        // Codex opens the status panel only for the exact command.
        Input::Send { text } if *agent == Agent::Codex && text.trim_end() == "/status" => {
            Some("/status")
        }
        Input::Send { text } if *agent == Agent::Codex => Some(text),
        _ => input.long_text(),
    }
}

/// Gemini CLI's Ctrl+U stops at the start of a line: Backspace joins that line to the one above, and Ctrl+K takes the rest of
/// the caret's line and then joins the one below, so the box empties wherever the caret is.
pub(crate) fn gemini_clear(lines: u8) -> Vec<&'static str> {
    let lines = usize::from(lines);
    [["C-u", "BSpace"].repeat(lines), ["C-k"].repeat(2 * lines)].concat()
}
fn gemini_clear_keys(pane: &str, lines: u8) -> String {
    format!("send-keys -t {pane} {}", gemini_clear(lines).join(" "))
}

/// Every payload byte is decoded once by tmux from `\ooo`, never read as a shell/control-line token.
fn octal(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("\\{b:03o}")).collect()
}
fn report(marker: &str, state: &str) -> String {
    format!(
        "display-message -p {}",
        ssh::quote(&format!("{marker}:{state}"))
    )
}
/// A tmux command line is bounded: whatever carries payload must fit and stay one ASCII line.
fn bounded(command: String) -> Result<String> {
    if command.len() + 1 > 32 * 1024 || !command.is_ascii() || command.contains(['\r', '\n']) {
        return Err(invalid());
    }
    Ok(command)
}
/// A fresh process takes one first prompt from anyone: the admitted paste branch spends it on the pane itself, so no later
/// binding, display or device pastes another one into the same process. A refused guard spends nothing.
fn spending(action: String, fresh: Option<u32>, pane: &str, buffer: &str, marker: &str) -> String {
    let Some(pid) = fresh else { return action };
    format!(
        "if-shell -F -t {pane} '#{{==:#{{@lazysh_first_prompt}},{pid}}}' {{ delete-buffer -b {buffer}; {} }} {{ set-option -p -t {pane} @lazysh_first_prompt {pid}; {action} }}",
        report(marker, "gone")
    )
}
/// Recheck the target before pasting and again before Enter when submitting.
fn paste_stage(guard: &str, pane: &str, buffer: &str, marker: &str, submit: bool) -> String {
    paste_stage_with_finish(guard, guard, pane, buffer, marker, submit, None)
}
fn paste_stage_with_finish(
    guard: &str,
    finish_guard: &str,
    pane: &str,
    buffer: &str,
    marker: &str,
    submit: bool,
    fresh: Option<u32>,
) -> String {
    let (guard, finish_guard, pane) = (
        ssh::quote(guard),
        ssh::quote(finish_guard),
        ssh::quote(pane),
    );
    let finish = if submit {
        format!(
            "if-shell -F {finish_guard} {{ send-keys -t {pane} -H 0d; {} }} {{ {} }}",
            report(marker, "ok"),
            report(marker, "partial")
        )
    } else {
        report(marker, "ok")
    };
    let paste = spending(
        format!("paste-buffer -p -r -d -b {buffer} -t {pane}; {finish}"),
        fresh,
        &pane,
        buffer,
        marker,
    );
    format!(
        "if-shell -F {guard} {{ {paste} }} {{ delete-buffer -b {buffer}; {} }}",
        report(marker, "gone")
    )
}
fn paste_command(
    guard: &str,
    pane: &str,
    text: &str,
    buffer: &str,
    marker: &str,
) -> Result<String> {
    bounded(format!(
        "if-shell -F {} {{ set-buffer -b {buffer} -- \"{}\"; {} }} {{ {} }}",
        ssh::quote(guard),
        octal(text.as_bytes()),
        paste_stage(guard, pane, buffer, marker, true),
        report(marker, "gone")
    ))
}
/// One step of a long prompt: add a chunk to the private buffer while the context still matches. Once the buffer exists a
/// changed context deletes it, so nothing of the prompt stays behind when the terminal is no longer the destination.
fn append_command(
    guard: &str,
    buffer: &str,
    chunk: &[u8],
    marker: &str,
    existing: bool,
) -> Result<String> {
    let gone = if existing {
        format!("delete-buffer -b {buffer}; {}", report(marker, "gone"))
    } else {
        report(marker, "gone")
    };
    bounded(format!(
        "if-shell -F {} {{ set-buffer {}-b {buffer} -- \"{}\"; {} }} {{ {gone} }}",
        ssh::quote(guard),
        if existing { "-a " } else { "" },
        octal(chunk),
        report(marker, "ok")
    ))
}
#[derive(Serialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum Reply {
    Destination {
        destination: Destination,
        session_name: String,
        window_name: String,
        pane_index: u32,
        /// The program the pane runs (`#{pane_current_command}`), which names the agent of a pane that has not reported yet.
        pane_command: String,
        /// The pane's own process, only while the pane is a direct exec of one agent program with no arguments: the identity of a fresh pane.
        #[serde(skip_serializing_if = "Option::is_none")]
        fresh_pid: Option<u32>,
    },
    Bound {
        receipt: String,
        destination: Destination,
        next_operation: u32,
    },
    Released,
    AsyncOther {
        editor: Option<AsyncOtherEditor>,
    },
    /// `None` when the platform or the live process cannot prove the identity.
    ServerInstance {
        instance: Option<String>,
    },
    #[serde(skip)]
    StartupTarget {
        scope: StartupScope,
    },
    Delivered {
        next_operation: u32,
        /// Only for `cycle_mode`: the permission mode the status line showed afterwards.
        #[serde(skip_serializing_if = "Option::is_none")]
        mode: Option<Mode>,
        /// Exact digest of the staged input, present only after commit was delivered to the pane.
        #[serde(skip_serializing_if = "Option::is_none")]
        prompt_sha256: Option<String>,
        /// A sealed complete stage's digest, before any editor mutation.
        #[serde(skip_serializing_if = "Option::is_none")]
        staged_sha256: Option<String>,
        /// Only for `read_mirrored_prompt`: the proved draft of the clipped editor.
        #[serde(skip_serializing_if = "Option::is_none")]
        draft: Option<String>,
    },
}
fn grok_stop(agent: &Agent, input: &Input) -> bool {
    *agent == Agent::GrokAcp && matches!(input, Input::RequestStop)
}
/// Whether one Ctrl+C cancels Grok Build's turn: its footer offers it and the prompt box is empty. With text in the box the
/// key only clears the text, and on an idle screen a second one quits Grok Build (recorded on 1.0.122).
fn grok_cancellable(rows: &[String]) -> bool {
    let Some(bottom) = rows
        .iter()
        .rposition(|row| row.trim_start().starts_with('╰'))
    else {
        return false;
    };
    let Some(top) = rows[..bottom]
        .iter()
        .rposition(|row| row.trim_start().starts_with('╭'))
    else {
        return false;
    };
    let mut inner = rows[top + 1..bottom]
        .iter()
        .map(|row| row.trim().trim_matches('│').trim());
    inner.next() == Some("❯")
        && inner.all(str::is_empty)
        && rows[bottom..]
            .iter()
            .any(|row| row.contains("Ctrl+c:cancel"))
}
/// Claude Code's permission modes as its status line names them; `Unconfirmed` is any screen the profile does not recognise.
#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Mode {
    Default,
    AcceptEdits,
    Plan,
    Auto,
    BypassPermissions,
    Unconfirmed,
}
/// Profile `claude-2.1` (verified on 2.1.318): the status line under the prompt box starts with a glyph, then the mode.
const MODE_LABELS: [(&str, Mode); 5] = [
    ("manual mode on", Mode::Default),
    ("accept edits on", Mode::AcceptEdits),
    ("plan mode on", Mode::Plan),
    ("auto mode on", Mode::Auto),
    ("bypass permissions on", Mode::BypassPermissions),
];
/// The mode shown on the last few lines of a pane. Text the agent printed higher up is never read, and two different
/// modes on those lines are no answer at all.
fn mode_on_screen(rows: &[String]) -> Mode {
    let mut found = None;
    for row in rows
        .iter()
        .rev()
        .filter(|row| !row.trim().is_empty())
        .take(6)
    {
        let label = row.trim_start_matches(|c: char| c == ' ' || !c.is_ascii());
        for (text, mode) in MODE_LABELS {
            if label.starts_with(text) && row.trim_start() != label {
                if found.is_some_and(|seen| seen != mode) {
                    return Mode::Unconfirmed;
                }
                found = Some(mode);
            }
        }
    }
    found.unwrap_or(Mode::Unconfirmed)
}
struct StagedPrompt {
    buffer: String,
    digest: Sha256,
    sealed: bool,
    bytes: u64,
    newlines: u64,
    utf16: u64,
    tabs: bool,
    starts_nonspace: bool,
    ends_nonspace: bool,
    /// A bounded printable line staged for typing where tmux cannot prove bracketed paste.
    literal: Option<String>,
}
fn opencode_nonspace(ch: char) -> bool {
    !ch.is_whitespace() && ch != '\u{feff}'
}
impl StagedPrompt {
    /// The paste token OpenCode and Gemini CLI show, for a prompt they record exactly: both cut outer whitespace.
    fn paste_marker(&self) -> Option<PasteMarker> {
        if self.bytes > LONG_MAX as u64 && self.starts_nonspace && self.ends_nonspace {
            Some(PasteMarker {
                lines: self.newlines.checked_add(1)?,
                chars: self.utf16,
                separator: false,
            })
        } else {
            None
        }
    }
}
pub(super) struct Receipt {
    token: String,
    destination: Destination,
    source: Source,
    owner: AccessLease,
    next: u32,
    staged: Option<StagedPrompt>,
    startup: Option<StartupProof>,
    /// The pane's shell, when a fresh agent is that shell's foreground job and not the pane's own process.
    shell: Option<u32>,
}
impl Receipt {
    fn pin(&self) -> Pin {
        Pin {
            pane: self.shell.or(self.source.pane_pid),
            job: self.shell.and(self.source.pane_pid),
        }
    }
}
/// The processes a pane write is tied to.
#[derive(Clone, Copy, Default)]
struct Pin {
    /// The pane's own process, named by the format guard.
    pane: Option<u32>,
    /// The agent typed into that process when it is a shell.
    job: Option<u32>,
}
impl Pin {
    /// No tmux format names a pane's foreground group, so tmux's own host reads it right before the guarded write.
    /// `gone` is what runs when another job, or the shell itself, has the terminal.
    fn dispatch(self, command: String, gone: &str) -> Result<String> {
        let (Some(pane), Some(job)) = (self.pane, self.job) else {
            return Ok(command);
        };
        bounded(format!(
            r#"if-shell "{}" {{ {command} }} {{ {gone} }}"#,
            octal(job_test(pane, job).as_bytes())
        ))
    }
}
/// Succeeds only while `job` still has the terminal of `pane`. Linux reads `/proc`; macOS has none and asks `ps`.
fn job_test(pane: u32, job: u32) -> String {
    format!(
        r#"if [ -r /proc/{pane}/stat ]; then awk '{{sub(/.*\) /,""); exit $6!={job}}}' /proc/{pane}/stat; else [ $(ps -o tpgid= -p {pane}) = {job} ]; fi"#
    )
}
/// Leaves `<pane pid> <foreground process group of its terminal>` in `option`, for `run-shell` on the tmux host. The job's parent
/// is the tmux server, so its own binary answers even off the job's PATH (`/proc` on Linux, `ps` where there is none, as on
/// macOS). A failing job would print into the control stream, so it prints nothing and always succeeds.
fn job_script(pane: &str, option: &str) -> String {
    let script = format!(
        r##"s=/proc/#{{pane_pid}}/stat; if [ -r $s ]; then j=$(awk '{{sub(/.*\) /,""); print $6}}' $s); t=/proc/$PPID/exe; else j=$(ps -o tpgid= -p #{{pane_pid}}); t=$(ps -o comm= -p $PPID); fi; "$t" set-option -p -t '{pane}' {option} "#{{pane_pid}} $((j))"; exit 0"##
    );
    format!("{{ {script}; }} >/dev/null 2>&1")
}
pub struct StartupProof {
    pane_pid: u32,
    claim: String,
}
impl StartupProof {
    /// The nested command verifies the attachment again after the native helper
    /// claims the exact process and idle editor on this same tmux host.
    fn dispatch(&self, guard: &str, action: &str, gone: &str) -> Result<String> {
        let command = octal(Binary::Tmux.literal_directory(&self.claim).as_bytes());
        bounded(format!(
            r#"if-shell -F {} {{ if-shell "{command}" {{ {action} }} {{ {gone} }} }} {{ {gone} }}"#,
            ssh::quote(guard),
        ))
    }
}
pub(super) struct Permit(Arc<AtomicBool>);
#[cfg(test)]
pub(super) type Gate = (oneshot::Sender<()>, oneshot::Receiver<()>);
impl Drop for Permit {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}
fn invalid() -> SshError {
    SshError::new(
        "tmux_chat_invalid",
        "Unsupported terminal input or destination",
    )
}
fn stale() -> SshError {
    SshError::new("tmux_chat_stale", "Confirm the terminal destination again")
}
fn context_unavailable() -> SshError {
    SshError::new(
        "tmux_chat_context_unavailable",
        "Summary context needs tmux 3.5 or later",
    )
}
/// The one prompt tmux 3.4 may type without bracketed-paste proof: a short printable line the editor cannot wrap or abbreviate.
fn literal_first_prompt(text: &str) -> bool {
    !text.is_empty()
        && text.len() <= 128
        && text.trim() == text
        && text.bytes().all(|byte| (b' '..=b'~').contains(&byte))
        && !text.contains("[Pasted ")
        && !text.contains("[Image ")
}
fn stream_unavailable() -> SshError {
    SshError::new(
        "tmux_chat_stream_unavailable",
        "This pane cannot verify bracketed paste",
    )
}
fn first_prompt_spent() -> SshError {
    SshError::new(
        "tmux_chat_first_prompt_spent",
        "This agent process already took its first prompt",
    )
}
fn one_line_only() -> SshError {
    SshError::new(
        "tmux_chat_stream_unavailable_one_line",
        "This pane takes only one short first line",
    )
}
fn literal_uncertain() -> SshError {
    SshError::new(
        "tmux_chat_uncertain",
        "First prompt editor could not be verified; draft retained",
    )
}
fn paste_uncertain() -> SshError {
    SshError::new(
        "tmux_chat_uncertain",
        "The paste marker could not be verified; draft retained",
    )
}
/// The pane does not show the dialog the key was meant for: nothing was sent and the destination still stands.
fn screen() -> SshError {
    SshError::new(
        "tmux_chat_screen",
        "The terminal no longer shows this dialog",
    )
}

impl Control {
    pub(super) async fn chat_abandoned(
        &mut self,
        action: &Action,
        lease: &AccessLease,
        budget: &mut usize,
    ) -> Result<()> {
        let retire = match action {
            #[cfg(test)]
            Action::Gate { .. } => false,
            Action::Input { .. } | Action::Bind { .. } | Action::BindStartup { .. } => true,
            Action::Release { receipt } => self.chat.as_ref().is_some_and(|r| r.token == *receipt),
            Action::Snapshot
            | Action::ObserveAsyncOther { .. }
            | Action::ServerInstance
            | Action::StartupTarget => false,
        };
        if retire {
            self.retire_chat(lease, budget).await?;
        }
        Ok(())
    }
    pub(super) async fn retire_chat(
        &mut self,
        lease: &AccessLease,
        budget: &mut usize,
    ) -> Result<()> {
        if let Some(previous) = self.chat.take() {
            if previous.owner.check().is_ok() && lease.check().is_ok() {
                self.discard_prompt(previous.staged, budget).await?;
            }
        }
        Ok(())
    }
    async fn chat_destination(&mut self, budget: &mut usize) -> Result<Destination> {
        // list-clients uses each client's session/current window, but tmux 3.4
        // formats use the window's active pane even for independent active-pane
        // clients. Reject that unsupported flag rather than infer their pane.
        let rows = self.client_rows("#{client_pid}|#{client_tty}|#{client_control_mode}|#{session_id}|#{window_id}|#{pane_id}|#{client_flags}", budget).await?;
        let mut found = None;
        for row in rows {
            let f = row.split('|').collect::<Vec<_>>();
            if f.len() != 7 {
                return Err(protocol());
            }
            if f[0] == self.identity.pid.to_string() && f[1] == self.identity.tty && f[2] == "0" {
                if found.is_some()
                    || f[6]
                        .split(',')
                        .any(|flag| matches!(flag, "read-only" | "active-pane"))
                {
                    return Err(stale());
                }
                let target = Destination {
                    generation: self.generation.clone(),
                    session_id: f[3].into(),
                    window_id: f[4].into(),
                    pane_id: f[5].into(),
                };
                target.validate()?;
                found = Some(target);
            }
        }
        found.ok_or_else(stale)
    }
    async fn chat_snapshot(&mut self, budget: &mut usize) -> Result<Reply> {
        // Reuse navigation's bounded/escaped labels. They help confirmation;
        // only native IDs and the original client establish the destination.
        let snapshot = self.snapshot(budget).await?;
        let destination = self.chat_destination(budget).await?;
        if snapshot.current.session_id != destination.session_id
            || snapshot.current.window_id != destination.window_id
        {
            return Err(stale());
        }
        let session = snapshot
            .sessions
            .iter()
            .find(|s| s.id == destination.session_id)
            .ok_or_else(stale)?;
        let window = session
            .windows
            .iter()
            .find(|w| w.id == destination.window_id)
            .ok_or_else(stale)?;
        let rows = self
            .command(
                &format!(
                    "display-message -p -t {} '#{{pane_index}}|#{{pane_current_command}}'",
                    destination.pane_id
                ),
                budget,
            )
            .await?;
        if rows.len() != 1 {
            return Err(protocol());
        }
        let (index, command) = rows[0].split_once('|').ok_or_else(protocol)?;
        let pane_index = index.parse::<u32>().map_err(|_| protocol())?;
        // A label for display and for naming the agent: bounded, and empty when it holds anything else than printable text.
        let pane_command = if command.len() <= 256 && !command.chars().any(char::is_control) {
            command.to_string()
        } else {
            String::new()
        };
        let (session_name, window_name) = (session.name.clone(), window.name.clone());
        let mut fresh_pid = self.direct_exec_pid(&destination.pane_id, budget).await?;
        if fresh_pid.is_none()
            && self.binary == Binary::Tmux
            && matches!(pane_command.as_str(), "claude" | "codex")
        {
            fresh_pid = self
                .shell_job(&destination.pane_id, budget)
                .await?
                .map(|(_, job)| job);
        }
        Ok(Reply::Destination {
            destination,
            session_name,
            window_name,
            pane_index,
            pane_command,
            fresh_pid,
        })
    }
    /// The pid of the pane's own process when tmux started the pane with `claude` or `codex` itself as the command (a bare program,
    /// then any arguments). A shell, a wrapper or a quoted shell line stands between the pane and the program in no other case, so the
    /// pid names the one runtime of the agent; anything else has no fresh identity and is never offered the first-prompt input.
    async fn direct_exec_pid(&mut self, pane: &str, budget: &mut usize) -> Result<Option<u32>> {
        let rows = self
            .command(
                &format!(
                    "display-message -p -t {pane} '#{{pane_dead}}|#{{pane_pid}}|#{{pane_current_command}}|#{{pane_start_command}}'"
                ),
                budget,
            )
            .await?;
        let [row] = rows.as_slice() else {
            return Err(protocol());
        };
        let mut fields = row.splitn(4, '|');
        let (Some("0"), Some(pid), Some(current), Some(start)) =
            (fields.next(), fields.next(), fields.next(), fields.next())
        else {
            return Ok(None);
        };
        let first = start.split(' ').next().unwrap_or_default();
        let program = first.rsplit('/').next().unwrap_or_default();
        let direct = matches!(program, "claude" | "codex")
            && first
                .chars()
                .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '/' | '.' | '_' | '-'))
            && current == program;
        Ok(pid.parse().ok().filter(|pid| *pid > 1 && direct))
    }
    /// The pane's shell and the other process group that owns its terminal: an agent typed at that shell's prompt. A control
    /// client gets no output from a job, so the job leaves it in a pane option of its own, read and removed at once. A host
    /// with neither `/proc` nor a `ps` that answers leaves no identity.
    async fn shell_job(&mut self, pane: &str, budget: &mut usize) -> Result<Option<(u32, u32)>> {
        let option = format!("@lazysh_job_{}", uuid::Uuid::new_v4().simple());
        let run = format!(
            r#"run-shell -t {pane} "{}""#,
            octal(job_script(pane, &option).as_bytes())
        );
        if !self.command(&run, budget).await?.is_empty() {
            return Err(protocol());
        }
        let rows = self
            .command(
                &format!("display-message -p -t {pane} '#{{{option}}}'"),
                budget,
            )
            .await?;
        self.command(&format!("set-option -pu -t {pane} {option}"), budget)
            .await?;
        let [row] = rows.as_slice() else {
            return Err(protocol());
        };
        let parsed = row
            .split_once(' ')
            .and_then(|(shell, job)| Some((shell.parse::<u32>().ok()?, job.parse::<u32>().ok()?)));
        Ok(parsed.filter(|(shell, job)| *shell > 1 && *job > 1 && shell != job))
    }
    async fn chat_server_instance(&mut self, budget: &mut usize) -> Result<Reply> {
        let rows = self
            .command("display-message -p '#{pid}|#{socket_path}'", budget)
            .await?;
        let [row] = rows.as_slice() else {
            return Err(protocol());
        };
        let (pid, socket) = row.split_once('|').ok_or_else(protocol)?;
        let pid = pid.parse::<u32>().map_err(|_| protocol())?;
        Ok(Reply::ServerInstance {
            instance: lazysh_common::tmux_server_instance::identify(
                pid,
                std::path::Path::new(socket),
            ),
        })
    }
    async fn chat_ready(&mut self, target: &Destination, budget: &mut usize) -> Result<()> {
        if self.chat_destination(budget).await? != *target {
            return Err(stale());
        }
        // The exact pane/window are server-wide IDs. A linked window can be in
        // several sessions; session ownership comes only from chat_destination.
        let rows = self.command(&format!("display-message -p -t {} '#{{window_id}}|#{{pane_id}}|#{{pane_dead}}|#{{pane_in_mode}}|#{{synchronize-panes}}'", target.pane_id), budget).await?;
        if rows != [format!("{}|{}|0|0|0", target.window_id, target.pane_id)] {
            return Err(stale());
        }
        Ok(())
    }
    async fn ready_with_stage(&mut self, bound: &mut Receipt, budget: &mut usize) -> Result<()> {
        let result = self.chat_ready(&bound.destination, budget).await;
        if result
            .as_ref()
            .is_err_and(|error| error.kind() == "tmux_chat_stale")
        {
            self.discard_prompt(bound.staged.take(), budget).await?;
        }
        result
    }
    async fn startup_scope(&mut self, budget: &mut usize) -> Result<StartupScope> {
        if self.binary != Binary::Tmux {
            return Err(unavailable());
        }
        let destination = self.chat_destination(budget).await?;
        let rows = self
            .command("display-message -p '#{pid}|#{socket_path}'", budget)
            .await?;
        let scope = StartupScope::new(destination, &rows).ok_or_else(protocol)?;
        self.chat_ready(&scope.destination, budget).await?;
        Ok(scope)
    }
    async fn chat_bind(
        &mut self,
        lease: &AccessLease,
        destination: Destination,
        source: Source,
        proof: Option<StartupProof>,
        budget: &mut usize,
    ) -> Result<Reply> {
        self.retire_chat(lease, budget).await?;
        source.validate()?;
        if source.startup != proof.is_some() {
            return Err(stale());
        }
        destination.validate()?;
        self.chat_ready(&destination, budget).await?;
        let mut shell = None;
        if source.view == View::Fresh {
            if self.binary != Binary::Tmux
                || self.pane_program(&destination.pane_id, budget).await?
                    != source.program().unwrap_or_default()
            {
                return Err(stale());
            }
            if self.direct_exec_pid(&destination.pane_id, budget).await? != source.pane_pid {
                let found = self.shell_job(&destination.pane_id, budget).await?;
                shell = match found {
                    Some((shell, job)) if source.pane_pid == Some(job) => Some(shell),
                    _ => return Err(stale()),
                };
            }
        }
        if self.binary == Binary::Rmux
            && self.pane_program(&destination.pane_id, budget).await?
                != source.program().unwrap_or_default()
        {
            return Err(stale());
        }
        lease.check()?;
        let token = uuid::Uuid::new_v4().to_string();
        self.chat = Some(Receipt {
            token: token.clone(),
            destination: destination.clone(),
            source,
            owner: lease.clone(),
            next: 1,
            staged: None,
            startup: proof,
            shell,
        });
        Ok(Reply::Bound {
            receipt: token,
            destination,
            next_operation: 1,
        })
    }
    async fn chat_dispatch(
        &mut self,
        bound: &Receipt,
        input: &Input,
        editor_cursor: Option<EditorCursor>,
        budget: &mut usize,
    ) -> Result<()> {
        let target = &bound.destination;
        let proof = bound.startup.as_ref();
        let guard = input_guard(
            &self.identity,
            &target.session_id,
            &target.window_id,
            &target.pane_id,
            input.needs_bracket_proof(self.binary == Binary::Rmux),
            editor_cursor,
            // Kimi Code's pane has no report: a shell it left behind must take neither a paste nor a key.
            if self.binary == Binary::Rmux
                || bound.source.agent == Agent::KimiCode
                || input.rewind_requires_program()
                || matches!(input, Input::ClaudeRewind { .. })
            {
                bound.source.program()
            } else {
                None
            },
            proof.map(|startup| startup.pane_pid),
        );
        let marker = format!("LAZYSH_INPUT_{}", uuid::Uuid::new_v4().simple());
        input.validate()?;
        // Typed keys would choose an option if the highlight had left the row; a paste never does.
        let inserted = match input {
            Input::Insert { text } => Some(text.as_str()),
            _ => input.claude_context(),
        };
        let delivered = if let Some(text) = inserted {
            self.paste_long(&guard, &target.pane_id, text, false, None, budget)
                .await
        } else if let Some(text) =
            pasted(&bound.source.agent, input).or_else(|| proof.and_then(|_| input.paste_text()))
        {
            let apart = bound.source.agent == Agent::Gemini;
            match self
                .paste_long(&guard, &target.pane_id, text, !apart, proof, budget)
                .await
            {
                Ok(true) if apart => {
                    tokio::time::sleep(GEMINI_ENTER_GAP).await;
                    bound.owner.check()?;
                    let enter = format!("send-keys -t {} -H 0d", target.pane_id);
                    // The text is in the box by now, so a refused Enter is not "nothing was written".
                    let entered = self.marked_command(&guard, &enter, &marker, budget).await?;
                    entered.then_some(true).ok_or_else(protocol)
                }
                pasted => pasted,
            }
        } else if let Some(text) = input.paste_text() {
            let buffer = format!("lazysh-{}", uuid::Uuid::new_v4().simple());
            let command = paste_command(&guard, &target.pane_id, text, &buffer, &marker)?;
            // Partial/error/cancelled streams still retire; never resync to clean a buffer.
            self.marked_dispatch(&command, &marker, budget).await
        } else {
            let keys = match input {
                Input::Clear { lines, .. } if bound.source.agent == Agent::Gemini => {
                    gemini_clear_keys(&target.pane_id, *lines)
                }
                // Grok Build ignores Escape while a turn runs; Ctrl+C cancels it.
                _ if grok_stop(&bound.source.agent, input) => {
                    format!("send-keys -t {} C-c", target.pane_id)
                }
                _ => input.keys(&target.pane_id)?,
            };
            if let Some(proof) = proof {
                let action = guarded_command(&guard, &keys, &marker);
                let command = proof.dispatch(&guard, &action, &report(&marker, "gone"))?;
                self.marked_dispatch(&command, &marker, budget).await
            } else {
                self.marked_command(&guard, &keys, &marker, budget).await
            }
        };
        delivered?.then_some(()).ok_or_else(stale)
    }
    /// Fill and paste a private buffer, rechecking the destination at each step.
    /// `false` means a step found the destination changed and nothing was pasted.
    async fn paste_long(
        &mut self,
        guard: &str,
        pane: &str,
        text: &str,
        submit: bool,
        proof: Option<&StartupProof>,
        budget: &mut usize,
    ) -> Result<bool> {
        let buffer = format!("lazysh-{}", uuid::Uuid::new_v4().simple());
        let marker = format!("LAZYSH_INPUT_{}", uuid::Uuid::new_v4().simple());
        let stage = paste_stage(guard, pane, &buffer, &marker, submit);
        let command = if let Some(proof) = proof {
            let gone = format!("delete-buffer -b {buffer}; {}", report(&marker, "gone"));
            proof.dispatch(guard, &stage, &gone)?
        } else {
            bounded(stage)?
        };
        for (index, chunk) in text.as_bytes().chunks(CHUNK).enumerate() {
            let marker = format!("LAZYSH_INPUT_{}", uuid::Uuid::new_v4().simple());
            let command = append_command(guard, &buffer, chunk, &marker, index > 0)?;
            if !self.marked_dispatch(&command, &marker, budget).await? {
                return Ok(false);
            }
        }
        self.marked_dispatch(&command, &marker, budget).await
    }
    /// Read the permission mode back off the pane once the TUI had time to repaint.
    async fn read_mode(&mut self, pane: &str, budget: &mut usize) -> Result<Mode> {
        let mut mode = Mode::Unconfirmed;
        for wait in [300, 500] {
            tokio::time::sleep(Duration::from_millis(wait)).await;
            let rows = self
                .command(&format!("capture-pane -p -t {pane}"), budget)
                .await?;
            mode = mode_on_screen(&rows);
            if mode != Mode::Unconfirmed {
                break;
            }
        }
        Ok(mode)
    }
    async fn pane_program(&mut self, pane: &str, budget: &mut usize) -> Result<String> {
        let rows = self
            .command(
                &format!("display-message -p -t {pane} '#{{pane_current_command}}'"),
                budget,
            )
            .await?;
        let name = rows.into_iter().next().ok_or_else(protocol)?;
        Ok(if name == KIMI_CODE_PROGRAM {
            "kimi".into()
        } else {
            name
        })
    }
    /// Codex copies with `tmux load-buffer -w`, and a tmux that cannot be told which client is newest may give that to
    /// this control connection, which drops it. Send the new buffer on to the terminal client, whose OSC 52 asks for consent.
    async fn relay_codex_copy(&mut self, before: &[String], budget: &mut usize) -> Result<()> {
        for _ in 0..20 {
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
            let rows = self
                .command(
                    "list-buffers -F '#{m:>_ OpenAI Codex*,#{buffer_sample}} #{buffer_name}'",
                    budget,
                )
                .await?;
            let Some(name) = rows
                .iter()
                .filter_map(|row| row.strip_prefix("1 "))
                .find(|name| {
                    !before.iter().any(|old| old == name)
                        && name.bytes().all(|byte| byte.is_ascii_alphanumeric())
                })
            else {
                continue;
            };
            let command = format!(
                "run-shell \"tmux -S #{{q:socket_path}} save-buffer -b {name} - | tmux -S #{{q:socket_path}} load-buffer -b {name} -w -t {} -\"",
                self.identity.tty
            );
            self.command(&command, budget).await?;
            break;
        }
        Ok(())
    }
    /// Read the pane again, right before a key, and tell whether it still shows `seen` once.
    async fn screen_shows(
        &mut self,
        pane: &str,
        seen: &[String],
        input: &Input,
        budget: &mut usize,
    ) -> Result<bool> {
        if let Input::Rewind {
            key: RewindKey::Confirm,
            expected,
            ..
        } = input
        {
            let Some(expected) = expected else {
                return Ok(false);
            };
            let styled = self
                .command(&format!("capture-pane -ep -t {pane}"), budget)
                .await?;
            return Ok(rewind_selection_matches(&styled, seen, expected));
        }
        let rows = self
            .command(&format!("capture-pane -p -t {pane}"), budget)
            .await?;
        Ok(
            if matches!(
                input,
                Input::Rewind {
                    key: RewindKey::Cancel,
                    ..
                }
            ) {
                rewind_cancel_screen(&rows, seen)
            } else {
                shows_once(&rows, seen)
            },
        )
    }
    // Same exact bound pane, with the visible caret sampled on both sides of the screen read.
    async fn observe_claude_rewind(
        &mut self,
        pane: &str,
        seen: &[String],
        key: ClaudeRewindAction,
        budget: &mut usize,
    ) -> Result<Option<EditorCursor>> {
        if claude_rewind::selected(seen, key).is_none() {
            return Ok(None);
        }
        if self.pane_program(pane, budget).await? != "claude" {
            return Ok(None);
        }
        let metadata=format!("display-message -p -t {pane} '#{{cursor_flag}}|#{{cursor_x}}|#{{cursor_y}}|#{{pane_width}}|#{{pane_height}}'");
        let Some(cursor) = EditorCursor::parse_flag(&self.command(&metadata, budget).await?, false)
        else {
            return Ok(None);
        };
        let capture = format!("capture-pane -p -t {pane}");
        let proves = |rows: &[String]| {
            claude_rewind::proved(rows, seen, key, (cursor.x, cursor.y), cursor.height)
        };
        if !proves(&self.command(&capture, budget).await?)
            || EditorCursor::parse_flag(&self.command(&metadata, budget).await?, false)
                != Some(cursor)
        {
            return Ok(None);
        }
        Ok(proves(&self.command(&capture, budget).await?).then_some(cursor))
    }
    async fn observe_async_other(
        &mut self,
        pane: &str,
        seen: &[String],
        budget: &mut usize,
    ) -> Result<Option<(EditorCursor, AsyncOtherEditor)>> {
        let metadata = format!("display-message -p -t {pane} '#{{cursor_flag}}|#{{cursor_x}}|#{{cursor_y}}|#{{pane_width}}|#{{pane_height}}'");
        let Some(before) = EditorCursor::parse(&self.command(&metadata, budget).await?) else {
            return Ok(None);
        };
        let rows = self
            .command(&format!("capture-pane -ep -t {pane}"), budget)
            .await?;
        let Some(editor) = before.editor(&rows, seen) else {
            return Ok(None);
        };
        let after = EditorCursor::parse(&self.command(&metadata, budget).await?);
        if after != Some(before) {
            return Ok(None);
        }
        let again = self
            .command(&format!("capture-pane -ep -t {pane}"), budget)
            .await?;
        Ok((before.editor(&again, seen).as_ref() == Some(&editor)).then_some((before, editor)))
    }
    // Claude's own caret is inverse-video (cursor_flag=0), unlike Codex's physical caret.
    async fn prompt_caret(
        &mut self,
        pane: &str,
        agent: &Agent,
        budget: &mut usize,
    ) -> Result<Option<VirtualCaret>> {
        let metadata=format!("display-message -p -t {pane} '#{{cursor_flag}}|#{{cursor_x}}|#{{cursor_y}}|#{{pane_width}}|#{{pane_height}}'");
        let parse = |rows: &[String]| {
            let [row] = rows else {
                return None;
            };
            let parts = row.split('|').collect::<Vec<_>>();
            let [flag, x, y, width, height] = parts.as_slice() else {
                return None;
            };
            let drawn = matches!(agent, Agent::Claude | Agent::Gemini);
            if *flag != if drawn { "0" } else { "1" } {
                return None;
            }
            let [x, y, width, height] =
                [*x, *y, *width, *height].map(|part| part.parse::<u16>().ok().map(usize::from));
            Some(VirtualCaret {
                x: x?,
                y: y?,
                width: width?,
                height: height?,
            })
        };
        Ok(parse(&self.command(&metadata, budget).await?))
    }

    /// Prove the same screen twice around a second read of the pane caret. The proof alone says what the screen shows.
    async fn observe_prompt<T: PartialEq>(
        &mut self,
        pane: &str,
        agent: &Agent,
        budget: &mut usize,
        proof: impl Fn(&lazysh_common::terminal_ink::HostScreen, VirtualCaret) -> Option<T>,
    ) -> Result<Option<(VirtualCaret, T)>> {
        let Some(program) = agent.stream_program() else {
            return Ok(None);
        };
        if self.pane_program(pane, budget).await? != program {
            return Ok(None);
        }
        let Some(caret) = self.prompt_caret(pane, agent, budget).await? else {
            return Ok(None);
        };
        let capture = format!("capture-pane -ep -t {pane}");
        let prove = |styled: &[String]| {
            if styled.len() != caret.height
                || caret.width > lazysh_common::terminal_ink::SCREEN_COLUMNS
                || caret.height > lazysh_common::terminal_ink::SCREEN_ROWS
            {
                return None;
            }
            let mut screen = lazysh_common::terminal_ink::HostScreen::parse(&styled.join("\n"));
            screen.rows.resize(caret.height, String::new());
            screen.ink.resize(caret.height, String::new());
            proof(&screen, caret)
        };
        let first = prove(&self.command(&capture, budget).await?);
        if first.is_none() || self.prompt_caret(pane, agent, budget).await? != Some(caret) {
            return Ok(None);
        }
        let again = prove(&self.command(&capture, budget).await?);
        Ok(if first == again {
            first.map(|proved| (caret, proved))
        } else {
            None
        })
    }

    async fn observe_mirrored_prompt(
        &mut self,
        pane: &str,
        agent: &Agent,
        seen: &[String],
        text: &str,
        marker: Option<PasteMarker>,
        budget: &mut usize,
    ) -> Result<Option<(VirtualCaret, bool, Option<VisibleMirrorLayout>)>> {
        let observed = self
            .observe_prompt(pane, agent, budget, |screen, caret| {
                let (rows, ink) = (&screen.rows, &screen.ink);
                let inverse = screen.inverse_cells.as_deref()?;
                if *agent == Agent::Opencode {
                    (text.is_empty() && opencode_stream_editor(rows, seen, caret, marker))
                        .then_some((true, None))
                } else if *agent == Agent::Gemini {
                    (text.is_empty() && gemini_stream_editor(rows, seen, caret, marker))
                        .then_some((true, None))
                } else if *agent == Agent::GrokAcp {
                    (text.is_empty() && grok_stream_editor(rows, seen, caret))
                        .then_some((true, None))
                } else if *agent == Agent::Claude && !text.is_empty() {
                    // A single-row draft also needs the original exact-row proof, which bounds the caret to that row.
                    if seen.len() == 4 {
                        claude_mirrored_prompt(rows, ink, inverse, seen, caret, text)?;
                    }
                    let layout = claude_mirrored_layout(rows, ink, inverse, seen, caret, text)?;
                    let end = layout.logical_lines.last()?.1;
                    Some((
                        end == EditorCell {
                            x: caret.x,
                            y: caret.y,
                        },
                        Some(layout),
                    ))
                } else if *agent == Agent::Claude {
                    claude_mirrored_prompt(rows, ink, inverse, seen, caret, text)
                        .map(|at_end| (at_end, None))
                } else if text.is_empty() {
                    lazysh_common::codex_empty_prompt::codex_empty_prompt(
                        rows, ink, inverse, seen, caret,
                    )
                    .then_some((true, None))
                } else {
                    lazysh_common::tmux_prompt_editor::codex_typed_prompt(
                        rows, ink, inverse, seen, caret, text,
                    )
                    .then_some((true, None))
                }
            })
            .await?;
        Ok(observed.map(|(caret, (at_end, layout))| (caret, at_end, layout)))
    }

    async fn observe_claude_window(
        &mut self,
        pane: &str,
        seen: Option<&[String]>,
        budget: &mut usize,
    ) -> Result<Option<(VirtualCaret, ClaudeEditorWindow)>> {
        self.observe_prompt(pane, &Agent::Claude, budget, |screen, caret| {
            claude_editor_window(
                &screen.rows,
                &screen.ink,
                screen.inverse_cells.as_deref()?,
                seen,
                caret,
            )
        })
        .await
    }

    async fn move_clipped_mirror(
        &mut self,
        bound: &Receipt,
        lease: &AccessLease,
        before: &(VirtualCaret, ClaudeEditorWindow),
        key: &str,
        landed: impl Fn(EditorCell) -> bool,
        budget: &mut usize,
    ) -> Result<Option<(VirtualCaret, ClaudeEditorWindow)>> {
        bound.owner.check()?;
        lease.check()?;
        self.mirrored_prompt_key(
            &bound.destination,
            &bound.source.agent,
            before.0,
            key,
            budget,
        )
        .await?;
        // Moving the caret can change the viewport. A delayed repaint permits another
        // observation of the same move, never another Up/Down or an unproved Enter.
        for _ in 0..20 {
            let result = self
                .observe_claude_window(&bound.destination.pane_id, None, budget)
                .await?;
            if let Some((_, frame)) = &result {
                if landed(frame.caret) {
                    return Ok(result);
                }
                if frame != &before.1 {
                    return Ok(None);
                }
            }
            tokio::time::sleep(std::time::Duration::from_millis(15)).await;
        }
        Ok(None)
    }

    /// Walk a clipped editor with adjacent Up/Down moves, collecting its rows, then prove the logical
    /// boundaries of the `expected` draft. Without one, prove the draft the rows most likely hold, return it
    /// and put the caret back where it started. Any change or uncertainty returns `None`, with no retry.
    async fn verify_clipped_mirror(
        &mut self,
        bound: &Receipt,
        lease: &AccessLease,
        seen: &[String],
        expected: Option<&str>,
        budget: &mut usize,
    ) -> Result<Option<(VirtualCaret, ClaudeEditorWindow, String)>> {
        // Ends inside the action's own deadline, so a slow link refuses instead of losing the control stream.
        let until = tokio::time::Instant::now() + CLIPPED_WALK;
        let pane = &bound.destination.pane_id;
        let Some(mut observation) = self.observe_claude_window(pane, Some(seen), budget).await?
        else {
            return Ok(None);
        };
        let Some(mut readback) = ClaudeClippedReadback::new(observation.1.clone()) else {
            return Ok(None);
        };
        let last = observation.1.last_row();
        let start = observation.1.caret;
        let movement = (0..start.y)
            .rev()
            .map(|y| ("Up", y))
            .chain((1..=last).map(|y| ("Down", y)));
        for (key, y) in movement {
            let next = self
                .walk_clipped_mirror(
                    bound,
                    lease,
                    &observation,
                    key,
                    |caret| caret.y == y,
                    until,
                    budget,
                )
                .await?;
            let Some(next) = next.filter(|next| readback.observe(&next.1).is_some()) else {
                return Ok(None);
            };
            observation = next;
        }
        // Every row is known now. Each logical end and start after it is one observed `C-e` and `C-a`,
        // from the draft's end upwards, and every newly shown row must still match.
        macro_rules! step {
            ($key:expr, $landed:expr) => {{
                let next = self
                    .walk_clipped_mirror(bound, lease, &observation, $key, $landed, until, budget)
                    .await?;
                let Some(next) = next.filter(|next| readback.matches(&next.1)) else {
                    return Ok(None);
                };
                observation = next;
            }};
        }
        let text = match expected {
            Some(text) => text.to_owned(),
            None => {
                let mut line_starts = Vec::new();
                let mut row = last;
                loop {
                    let Some(end) = readback.end_of_row(row) else {
                        return Ok(None);
                    };
                    step!("C-e", |caret| caret == end);
                    step!("C-a", |caret| caret.x == 2 && caret.y <= row);
                    let start = observation.1.caret.y;
                    if start == 0 {
                        break;
                    }
                    line_starts.push(start);
                    row = start - 1;
                    step!("Up", |caret| caret.y == row);
                }
                let Some(text) = readback.draft(&line_starts) else {
                    return Ok(None);
                };
                text
            }
        };
        let Some(checks) = readback
            .layout(&text)
            .and_then(|layout| mirrored_caret_checks(&layout, observation.1.caret.y))
        else {
            return Ok(None);
        };
        for check in checks {
            step!(check.key, |caret| caret.y == check.y
                && check.x.is_none_or(|x| caret.x == x));
        }
        // The checks end at the draft's end, never above the row the caret started on.
        while expected.is_none() && observation.1.caret != start {
            let at = observation.1.caret;
            if at.y > start.y {
                step!("Up", |caret| caret.y == at.y - 1);
            } else if at.y == start.y {
                let (key, x) = if at.x > start.x {
                    ("Left", at.x - 1)
                } else {
                    ("Right", at.x + 1)
                };
                step!(key, |caret| caret == EditorCell { x, y: at.y });
            } else {
                return Ok(None);
            }
        }
        Ok(Some((observation.0, observation.1, text)))
    }

    /// One guarded move of the walk, unless its time is up.
    #[allow(clippy::too_many_arguments)]
    async fn walk_clipped_mirror(
        &mut self,
        bound: &Receipt,
        lease: &AccessLease,
        before: &(VirtualCaret, ClaudeEditorWindow),
        key: &str,
        landed: impl Fn(EditorCell) -> bool,
        until: tokio::time::Instant,
        budget: &mut usize,
    ) -> Result<Option<(VirtualCaret, ClaudeEditorWindow)>> {
        if tokio::time::Instant::now() >= until {
            return Ok(None);
        }
        self.move_clipped_mirror(bound, lease, before, key, landed, budget)
            .await
    }

    async fn mirrored_prompt_key(
        &mut self,
        target: &Destination,
        agent: &Agent,
        caret: VirtualCaret,
        key: &str,
        budget: &mut usize,
    ) -> Result<()> {
        self.pinned_prompt_key(target, agent, Pin::default(), caret, key, budget)
            .await
    }
    /// The same guarded key, also tied to the processes of a fresh pane when the binding names them.
    async fn pinned_prompt_key(
        &mut self,
        target: &Destination,
        agent: &Agent,
        pin: Pin,
        caret: VirtualCaret,
        key: &str,
        budget: &mut usize,
    ) -> Result<()> {
        let guard = input_guard_for(
            &self.identity,
            &target.session_id,
            &target.window_id,
            &target.pane_id,
            *agent == Agent::Opencode,
            Some(caret),
            agent.stream_program(),
            pin.pane,
        );
        let marker = format!("LAZYSH_INPUT_{}", uuid::Uuid::new_v4().simple());
        let key = format!("send-keys -t {} {key}", target.pane_id);
        let command = pin.dispatch(
            guarded_command(&guard, &key, &marker),
            &report(&marker, "gone"),
        )?;
        self.marked_dispatch(&command, &marker, budget)
            .await?
            .then_some(())
            .ok_or_else(stale)
    }

    async fn observe_prompt_screen(
        &mut self,
        pane: &str,
        agent: &Agent,
        budget: &mut usize,
    ) -> Result<
        Option<(
            VirtualCaret,
            lazysh_common::terminal_ink::HostScreen,
            Vec<String>,
        )>,
    > {
        if Some(self.pane_program(pane, budget).await?.as_str()) != agent.pane_program() {
            return Ok(None);
        }
        let Some(caret) = self.prompt_caret(pane, agent, budget).await? else {
            return Ok(None);
        };
        let capture = format!("capture-pane -ep -t {pane}");
        let first = self.command(&capture, budget).await?;
        if first.len() != caret.height
            || caret.width > lazysh_common::terminal_ink::SCREEN_COLUMNS
            || caret.height > lazysh_common::terminal_ink::SCREEN_ROWS
            || self.prompt_caret(pane, agent, budget).await? != Some(caret)
            || self.command(&capture, budget).await? != first
        {
            return Ok(None);
        }
        let mut screen = lazysh_common::terminal_ink::HostScreen::parse(&first.join("\n"));
        screen.rows.resize(caret.height, String::new());
        screen.ink.resize(caret.height, String::new());
        screen.colors.resize(caret.height, String::new());
        Ok(Some((caret, screen, first)))
    }

    // After the first key any uncertainty burns this operation's binding, never retries the clear.
    async fn discard_rejected_codex_input(
        &mut self,
        bound: &mut Receipt,
        lease: &AccessLease,
        proposed: VirtualCaret,
        seen: &[String],
        provided: usize,
        budget: &mut usize,
    ) -> Result<bool> {
        let pane = bound.destination.pane_id.clone();
        let Some((caret, current, styled)) = self
            .observe_prompt_screen(&pane, &Agent::Codex, budget)
            .await?
        else {
            return Ok(false);
        };
        let same_rows = current.rows.len() == seen.len()
            && std::iter::zip(&current.rows, seen).all(|(a, b)| a.trim_end() == b.trim_end());
        let Some(editor) = RejectedCodexEditor::observe(&styled.join("\n"), caret, true, provided)
            .filter(|_| caret == proposed && same_rows)
        else {
            return Ok(false);
        };
        bound.owner.check()?;
        lease.check()?;
        self.mirrored_prompt_key(&bound.destination, &Agent::Codex, caret, "C-e", budget)
            .await?;
        self.ready_with_stage(bound, budget).await?;
        let Some((moved, _, restyled)) = self
            .observe_prompt_screen(&pane, &Agent::Codex, budget)
            .await?
        else {
            return Err(stale());
        };
        if !editor.at_end(&restyled.join("\n"), moved, true) {
            return Err(stale());
        }
        bound.owner.check()?;
        lease.check()?;
        self.mirrored_prompt_key(&bound.destination, &Agent::Codex, moved, "C-u", budget)
            .await?;
        self.ready_with_stage(bound, budget).await?;
        let Some((after, _, empty)) = self
            .observe_prompt_screen(&pane, &Agent::Codex, budget)
            .await?
        else {
            return Err(stale());
        };
        if !editor.cleared(&empty.join("\n"), after, true) {
            return Err(stale());
        }
        Ok(true)
    }

    // One bounded pair per request, with fresh host screen after each key. A changed target,
    // non-idle or clipped editor, or anything other than strict shrinkage stops the recovery.
    async fn discard_claude_input_step(
        &mut self,
        bound: &mut Receipt,
        lease: &AccessLease,
        seen: &[String],
        budget: &mut usize,
    ) -> Result<bool> {
        let pane = bound.destination.pane_id.clone();
        let Some((caret, current, _)) = self
            .observe_prompt_screen(&pane, &Agent::Claude, budget)
            .await?
        else {
            return Ok(false);
        };
        let Some(editor) = claude_discard_editor(&current, caret)
            .filter(|editor| !editor.body.is_empty() && editor.seen == seen)
        else {
            return Ok(false);
        };
        bound.owner.check()?;
        lease.check()?;
        self.mirrored_prompt_key(&bound.destination, &Agent::Claude, caret, "C-e", budget)
            .await?;
        self.ready_with_stage(bound, budget).await?;
        let Some((moved, next, _)) = self
            .observe_prompt_screen(&pane, &Agent::Claude, budget)
            .await?
        else {
            return Err(stale());
        };
        if moved
            != (VirtualCaret {
                x: editor.end,
                ..caret
            })
            || claude_discard_editor(&next, moved).as_ref() != Some(&editor)
        {
            return Err(stale());
        }
        bound.owner.check()?;
        lease.check()?;
        self.mirrored_prompt_key(&bound.destination, &Agent::Claude, moved, "C-u", budget)
            .await?;
        self.ready_with_stage(bound, budget).await?;
        // Only reads may be repeated while waiting for the editor to repaint. Never repeat a key.
        for _ in 0..4 {
            tokio::time::sleep(Duration::from_millis(25)).await;
            let Some((after, screen, _)) = self
                .observe_prompt_screen(&pane, &Agent::Claude, budget)
                .await?
            else {
                return Err(stale());
            };
            let Some(current) = claude_discard_editor(&screen, after) else {
                return Err(stale());
            };
            if caret.width != after.width || caret.height != after.height {
                return Err(stale());
            }
            if editor.shrinks_to(&current) {
                return Ok(true);
            }
            if editor != current {
                return Err(stale());
            }
        }
        Err(stale())
    }

    async fn discard_prompt(
        &mut self,
        staged: Option<StagedPrompt>,
        budget: &mut usize,
    ) -> Result<()> {
        if let Some(buffer) = staged {
            self.command(&format!("delete-buffer -b {}", buffer.buffer), budget)
                .await?;
        }
        Ok(())
    }
    async fn append_prompt(
        &mut self,
        bound: &mut Receipt,
        text: &str,
        start: bool,
        last: bool,
        budget: &mut usize,
    ) -> Result<Option<String>> {
        let buffer = bound
            .staged
            .as_ref()
            .map(|stage| stage.buffer.clone())
            .unwrap_or_else(|| format!("lazysh-{}", uuid::Uuid::new_v4().simple()));
        let target = &bound.destination;
        let guard = input_guard_for(
            &self.identity,
            &target.session_id,
            &target.window_id,
            &target.pane_id,
            false,
            None,
            bound.source.agent.stream_program(),
            bound.pin().pane,
        );
        let marker = format!("LAZYSH_INPUT_{}", uuid::Uuid::new_v4().simple());
        let command = append_command(&guard, &buffer, text.as_bytes(), &marker, !start)?;
        if !self.marked_dispatch(&command, &marker, budget).await? {
            return Err(stale());
        }
        let stage = bound.staged.get_or_insert_with(|| StagedPrompt {
            buffer,
            digest: Sha256::new(),
            sealed: false,
            bytes: 0,
            newlines: 0,
            utf16: 0,
            tabs: false,
            starts_nonspace: text.chars().next().is_some_and(opencode_nonspace),
            ends_nonspace: false,
            literal: None,
        });
        stage.digest.update(text.as_bytes());
        stage.bytes = stage
            .bytes
            .checked_add(text.len() as u64)
            .ok_or_else(invalid)?;
        stage.newlines = stage
            .newlines
            .checked_add(text.bytes().filter(|byte| *byte == b'\n').count() as u64)
            .ok_or_else(invalid)?;
        stage.utf16 = stage
            .utf16
            .checked_add(text.encode_utf16().count() as u64)
            .ok_or_else(invalid)?;
        stage.tabs |= text.contains('\t');
        stage.ends_nonspace = text.chars().last().is_some_and(opencode_nonspace);
        stage.sealed = last;
        Ok(last.then(|| format!("{:x}", stage.digest.clone().finalize())))
    }
    async fn wait_paste_marker(
        &mut self,
        bound: &Receipt,
        lease: &AccessLease,
        original: VirtualCaret,
        seen: &[String],
        marker: PasteMarker,
        budget: &mut usize,
    ) -> Result<VirtualCaret> {
        // Gemini CLI takes about a second to draw the token of a 1 MiB paste.
        // shortcut: the wait must end inside the 3 s operation deadline; a host slower than this keeps the draft as uncertain.
        let deadline = tokio::time::Instant::now() + Duration::from_secs(2);
        while tokio::time::Instant::now() < deadline {
            self.chat_ready(&bound.destination, budget)
                .await
                .map_err(|_| paste_uncertain())?;
            let observed = self
                .observe_mirrored_prompt(
                    &bound.destination.pane_id,
                    &bound.source.agent,
                    seen,
                    "",
                    Some(marker),
                    budget,
                )
                .await
                .map_err(|_| paste_uncertain())?;
            if let Some((caret, true, _)) = observed {
                if caret.y != original.y
                    || caret.width != original.width
                    || caret.height != original.height
                {
                    return Err(paste_uncertain());
                }
                bound.owner.check()?;
                lease.check()?;
                return Ok(caret);
            }
            tokio::time::sleep(Duration::from_millis(40)).await;
        }
        Err(paste_uncertain())
    }

    /// OpenCode and Gemini CLI fold a large paste into one token and take Enter only after it is on screen.
    async fn commit_token_prompt(
        &mut self,
        bound: &Receipt,
        stage: StagedPrompt,
        lease: &AccessLease,
        caret: VirtualCaret,
        seen: &[String],
        budget: &mut usize,
    ) -> Result<String> {
        let Some(token) = stage.paste_marker() else {
            self.discard_prompt(Some(stage), budget).await?;
            return Err(stream_unavailable());
        };
        let target = &bound.destination;
        let agent = &bound.source.agent;
        let guard = input_guard_for(
            &self.identity,
            &target.session_id,
            &target.window_id,
            &target.pane_id,
            true,
            Some(caret),
            agent.stream_program(),
            None,
        );
        let marker = format!("LAZYSH_INPUT_{}", uuid::Uuid::new_v4().simple());
        let command = bounded(paste_stage(
            &guard,
            &target.pane_id,
            &stage.buffer,
            &marker,
            false,
        ))?;
        if !self.marked_dispatch(&command, &marker, budget).await? {
            return Err(stale());
        }
        // The editor now owns the paste. A lost proof is uncertain, not a refusal or a reason to replay.
        let opencode = *agent == Agent::Opencode;
        let shown = PasteMarker {
            separator: opencode,
            ..token
        };
        let mut at = self
            .wait_paste_marker(bound, lease, caret, seen, shown, budget)
            .await?;
        if opencode {
            // OpenCode puts a separator after its token: remove it and prove the resulting caret.
            self.mirrored_prompt_key(target, agent, at, "BSpace", budget)
                .await
                .map_err(|_| paste_uncertain())?;
            let after = self
                .wait_paste_marker(bound, lease, caret, seen, token, budget)
                .await?;
            if after != (VirtualCaret { x: at.x - 1, ..at }) {
                return Err(paste_uncertain());
            }
            at = after;
        } else {
            tokio::time::sleep(GEMINI_ENTER_GAP).await;
        }
        self.mirrored_prompt_key(target, agent, at, "Enter", budget)
            .await
            .map_err(|_| paste_uncertain())?;
        Ok(format!("{:x}", stage.digest.finalize()))
    }

    async fn commit_prompt(
        &mut self,
        bound: &mut Receipt,
        caret: VirtualCaret,
        budget: &mut usize,
    ) -> Result<String> {
        let stage = bound.staged.take().ok_or_else(stale)?;
        // Grok Build 1.0.116 records a tab as four spaces, so no receipt could name that prompt.
        if bound.source.agent == Agent::GrokAcp && stage.tabs {
            self.discard_prompt(Some(stage), budget).await?;
            return Err(stream_unavailable());
        }
        let target = &bound.destination;
        let guard = |caret| {
            input_guard_for(
                &self.identity,
                &target.session_id,
                &target.window_id,
                &target.pane_id,
                true,
                caret,
                bound.source.agent.stream_program(),
                bound.pin().pane,
            )
        };
        let marker = format!("LAZYSH_INPUT_{}", uuid::Uuid::new_v4().simple());
        let command = bound.pin().dispatch(
            bounded(paste_stage_with_finish(
                &guard(Some(caret)),
                &guard(None),
                &target.pane_id,
                &stage.buffer,
                &marker,
                true,
                bound.source.pane_pid,
            ))?,
            &format!(
                "delete-buffer -b {}; {}",
                stage.buffer,
                report(&marker, "gone")
            ),
        )?;
        self.marked_dispatch(&command, &marker, budget)
            .await?
            .then(|| format!("{:x}", stage.digest.finalize()))
            .ok_or_else(stale)
    }

    /// tmux 3.4 cannot prove bracketed paste, so the one bounded line is typed, read back exactly
    /// with the caret at its logical End, and only then submitted. The receipt is already spent:
    /// any refusal after the write leaves the typed line alone and is never retried.
    async fn commit_literal_prompt(
        &mut self,
        bound: &mut Receipt,
        lease: &AccessLease,
        caret: VirtualCaret,
        seen: &[String],
        budget: &mut usize,
    ) -> Result<String> {
        let stage = bound.staged.take().ok_or_else(stale)?;
        let text = stage.literal.clone().ok_or_else(stale)?;
        let target = bound.destination.clone();
        let (agent, pin) = (bound.source.agent.clone(), bound.pin());
        let program = agent.pane_program();
        let mark = if program == Some("claude") {
            "❯"
        } else {
            "›"
        };
        let mut typed = seen.to_vec();
        let mut rows = typed
            .iter()
            .enumerate()
            .filter(|(_, row)| row.starts_with(mark))
            .map(|(index, _)| index);
        // Refuse before any pane write when the line could wrap or the editor row is ambiguous.
        let row = rows.next().filter(|_| rows.next().is_none());
        let (Some(row), true) = (row, text.len() + 3 < caret.width) else {
            self.discard_prompt(Some(stage), budget).await?;
            return Err(screen());
        };
        typed[row] = format!("{mark} {text}");
        let guard = |identity: &Identity, caret| {
            input_guard_for(
                identity,
                &target.session_id,
                &target.window_id,
                &target.pane_id,
                false,
                Some(caret),
                program,
                pin.pane,
            )
        };
        let marker = format!("LAZYSH_INPUT_{}", uuid::Uuid::new_v4().simple());
        let pane = ssh::quote(&target.pane_id);
        let paste = spending(
            format!(
                "paste-buffer -r -d -b {} -t {pane}; {}",
                stage.buffer,
                report(&marker, "ok")
            ),
            bound.source.pane_pid,
            &pane,
            &stage.buffer,
            &marker,
        );
        let gone = format!(
            "delete-buffer -b {}; {}",
            stage.buffer,
            report(&marker, "gone")
        );
        let command = pin.dispatch(
            bounded(format!(
                "if-shell -F {} {{ {paste} }} {{ {gone} }}",
                ssh::quote(&guard(&self.identity, caret)),
            ))?,
            &gone,
        )?;
        if !self.marked_dispatch(&command, &marker, budget).await? {
            return Err(stale());
        }
        for _ in 0..4 {
            tokio::time::sleep(std::time::Duration::from_millis(25)).await;
            self.chat_ready(&target, budget)
                .await
                .map_err(|_| literal_uncertain())?;
            let observed = self
                .observe_mirrored_prompt(&target.pane_id, &agent, &typed, &text, None, budget)
                .await
                .map_err(|_| literal_uncertain())?;
            if let Some((after, true, _)) = observed {
                let end = VirtualCaret {
                    x: text.len() + 2,
                    ..caret
                };
                if after != end {
                    return Err(literal_uncertain());
                }
                bound.owner.check()?;
                lease.check()?;
                self.pinned_prompt_key(&target, &agent, pin, after, "-H 0d", budget)
                    .await
                    .map_err(|_| literal_uncertain())?;
                return Ok(format!("{:x}", stage.digest.finalize()));
            }
        }
        Err(literal_uncertain())
    }

    async fn submit_mirrored_prompt(
        &mut self,
        bound: &Receipt,
        lease: &AccessLease,
        seen: &[String],
        text: &str,
        budget: &mut usize,
    ) -> Result<bool> {
        let target = &bound.destination;
        let agent = &bound.source.agent;
        let Some((mut caret, _, Some(layout))) = self
            .observe_mirrored_prompt(&target.pane_id, agent, seen, text, None, budget)
            .await?
        else {
            if *agent != Agent::Claude {
                return Ok(false);
            }
            let Some((caret, window, _)) = self
                .verify_clipped_mirror(bound, lease, seen, Some(text), budget)
                .await?
            else {
                return Ok(false);
            };
            let proved = (caret, window);
            self.chat_ready(target, budget).await?;
            if self
                .observe_claude_window(&target.pane_id, None, budget)
                .await?
                .as_ref()
                != Some(&proved)
            {
                return Ok(false);
            }
            bound.owner.check()?;
            lease.check()?;
            self.mirrored_prompt_key(target, agent, proved.0, "Enter", budget)
                .await?;
            return Ok(true);
        };
        let Some(checks) = mirrored_caret_checks(&layout, caret.y) else {
            return Ok(false);
        };
        for check in checks {
            bound.owner.check()?;
            lease.check()?;
            self.mirrored_prompt_key(target, agent, caret, check.key, budget)
                .await?;
            let before = caret;
            let mut proved = false;
            for _ in 0..4 {
                let Some((current, _, Some(observed))) = self
                    .observe_mirrored_prompt(&target.pane_id, agent, seen, text, None, budget)
                    .await?
                else {
                    return Ok(false);
                };
                if observed != layout
                    || current.width != before.width
                    || current.height != before.height
                {
                    return Ok(false);
                }
                if current.y == check.y && check.x.is_none_or(|x| current.x == x) {
                    caret = current;
                    proved = true;
                    break;
                }
                if current != before {
                    return Ok(false);
                }
                tokio::time::sleep(std::time::Duration::from_millis(15)).await;
            }
            if !proved {
                return Ok(false);
            }
        }
        self.chat_ready(target, budget).await?;
        if self
            .observe_mirrored_prompt(&target.pane_id, agent, seen, text, None, budget)
            .await?
            .map(|(current, _, observed)| (current, observed))
            != Some((caret, Some(layout)))
        {
            return Ok(false);
        }
        bound.owner.check()?;
        lease.check()?;
        self.mirrored_prompt_key(target, agent, caret, "Enter", budget)
            .await?;
        Ok(true)
    }

    pub(super) async fn chat_action(
        &mut self,
        lease: &AccessLease,
        action: Action,
        budget: &mut usize,
    ) -> Result<Reply> {
        match action {
            #[cfg(test)]
            Action::Gate {
                before_dispatch,
                ready,
                release,
            } => {
                if before_dispatch {
                    self.chat_before_dispatch = Some((ready, release));
                } else {
                    let _ = ready.send(());
                    release.await.map_err(|_| unavailable())?;
                }
                Ok(Reply::Released)
            }
            Action::Snapshot => self.chat_snapshot(budget).await,
            Action::ServerInstance => self.chat_server_instance(budget).await,
            Action::StartupTarget => Ok(Reply::StartupTarget {
                scope: self.startup_scope(budget).await?,
            }),
            Action::Bind {
                destination,
                source,
            } => {
                self.chat_bind(lease, destination, source, None, budget)
                    .await
            }
            Action::BindStartup {
                scope,
                source,
                proof,
            } => {
                self.retire_chat(lease, budget).await?;
                if self.startup_scope(budget).await? != scope {
                    return Err(stale());
                }
                self.chat_bind(lease, scope.destination, source, Some(proof), budget)
                    .await
            }
            Action::Release { receipt } => {
                if self.chat.as_ref().is_some_and(|r| r.token == receipt) {
                    self.retire_chat(lease, budget).await?;
                }
                Ok(Reply::Released)
            }
            Action::ObserveAsyncOther {
                receipt,
                source,
                seen,
            } => {
                let bound = self
                    .chat
                    .as_ref()
                    .filter(|bound| bound.token == receipt && bound.source == source)
                    .ok_or_else(stale)?;
                let (destination, owner) = (bound.destination.clone(), bound.owner.clone());
                owner.check()?;
                self.chat_ready(&destination, budget).await?;
                let editor = self
                    .observe_async_other(&destination.pane_id, &seen, budget)
                    .await?
                    .map(|(_, editor)| editor);
                owner.check()?;
                lease.check()?;
                Ok(Reply::AsyncOther { editor })
            }
            Action::Input {
                receipt,
                source,
                operation,
                input,
            } => {
                // Take before any await: every failed/uncertain input retires its
                // authority. Never recover by capturing a new access proof.
                let mut bound = self.chat.take().ok_or_else(stale)?;
                source.validate()?;
                if bound.token != receipt || bound.source != source || operation != bound.next {
                    if bound.owner.check().is_ok() && lease.check().is_ok() {
                        self.discard_prompt(bound.staged.take(), budget).await?;
                    }
                    return Err(stale());
                }
                bound.owner.check().map_err(|_| stale())?;
                input.validate_for(&bound.source)?;
                let stage_valid = match &input {
                    Input::StagePrompt { start, .. } => {
                        *start == bound.staged.is_none()
                            && bound.staged.as_ref().is_none_or(|stage| !stage.sealed)
                    }
                    Input::CommitPrompt { .. } => {
                        bound.staged.as_ref().is_some_and(|stage| stage.sealed)
                    }
                    Input::CancelPrompt {} => bound.staged.is_some(),
                    _ => bound.staged.is_none(),
                };
                if !stage_valid {
                    self.chat = Some(bound);
                    return Err(stale());
                }
                if !matches!(input, Input::CancelPrompt {}) {
                    self.ready_with_stage(&mut bound, budget).await?;
                }
                let mut literal_stage = false;
                if matches!(
                    input,
                    Input::StagePrompt { start: true, .. } | Input::CommitPrompt { .. }
                ) {
                    let mode = self
                        .command(
                            &format!(
                                "display-message -p -t {} '#{{version}}|#{{bracket_paste_flag}}'",
                                bound.destination.pane_id
                            ),
                            budget,
                        )
                        .await?;
                    // Another binding already pasted this process's one first prompt: refuse before anything is staged.
                    if let Some(pid) = bound
                        .source
                        .pane_pid
                        .filter(|_| matches!(input, Input::StagePrompt { .. }))
                    {
                        let spent = self
                            .command(
                                &format!(
                                    "display-message -p -t {} '#{{@lazysh_first_prompt}}'",
                                    bound.destination.pane_id
                                ),
                                budget,
                            )
                            .await?;
                        if spent == [pid.to_string()] {
                            self.chat = Some(bound);
                            return Err(first_prompt_spent());
                        }
                    }
                    let bracketed = matches!(mode.as_slice(), [row] if row.ends_with("|1"));
                    // Only a fresh direct launch on the pinned tmux 3.4 may type one bounded line without that proof.
                    let legacy = self.binary == Binary::Tmux
                        && mode == ["3.4|"]
                        && bound.source.view == View::Fresh;
                    let literal = bound
                        .staged
                        .as_ref()
                        .is_some_and(|stage| stage.literal.is_some());
                    literal_stage = legacy
                        && matches!(&input, Input::StagePrompt { text, start: true, last: true } if literal_first_prompt(text));
                    if !(literal_stage || legacy && literal || bracketed && !literal) {
                        self.discard_prompt(bound.staged.take(), budget).await?;
                        self.chat = Some(bound);
                        // Name the one draft this pane does take, so the view can say so.
                        return Err(if legacy {
                            one_line_only()
                        } else {
                            stream_unavailable()
                        });
                    }
                }
                if self.binary == Binary::Rmux
                    && self
                        .pane_program(&bound.destination.pane_id, budget)
                        .await?
                        != bound.source.program().unwrap_or_default()
                {
                    return Err(stale());
                }
                // A pick is a person's keys: they go only to a pane that shows the dialog it was chosen from, once, right now.
                // Nothing was sent, so a refusal keeps the destination and the operation number.
                let mut editor_cursor = None;
                let other_text = match &input {
                    Input::TypeAsyncQuestion { seen, text }
                        if async_editor_text_requires_proof(seen, text) =>
                    {
                        Some((seen, text))
                    }
                    _ => None,
                };
                if let Input::EditAsyncOther { key, seen } = &input {
                    let observed = self
                        .observe_async_other(&bound.destination.pane_id, seen, budget)
                        .await?;
                    let Some((cursor, _)) = observed.filter(|(_, editor)| {
                        !editor.value.is_empty() && (*key == OtherEditKey::End || editor.at_end)
                    }) else {
                        self.chat = Some(bound);
                        return Err(screen());
                    };
                    editor_cursor = Some(cursor);
                } else if let Some((seen, text)) = other_text {
                    let observed = self
                        .observe_async_other(&bound.destination.pane_id, seen, budget)
                        .await?;
                    let Some((cursor, _)) = observed.filter(|(cursor, editor)| {
                        editor.value.is_empty() && async_editor_text_fits(seen, text, cursor.width)
                    }) else {
                        self.chat = Some(bound);
                        return Err(screen());
                    };
                    editor_cursor = Some(cursor);
                } else if let Input::Pick { seen, .. }
                | Input::CopyStatus { seen }
                | Input::Dismiss { seen }
                | Input::TrustHook { seen }
                | Input::Rewind { seen, .. }
                | Input::OpenAsyncQuestion { seen }
                | Input::TypeSecret { seen, .. }
                | Input::TypeSettings { seen, .. }
                | Input::TypeAsyncQuestion { seen, .. }
                | Input::NavigateAsyncQuestion { seen, .. }
                | Input::SkipAsyncQuestion { seen }
                | Input::ClearAsyncQuestion { seen }
                | Input::PickBlockingQuestion { seen, .. }
                | Input::NavigateBlockingQuestion { seen, .. }
                | Input::ToggleBlockingNotes { seen }
                | Input::TypeBlockingNotes { seen, .. }
                | Input::Back { seen }
                | Input::Next { seen } = &input
                {
                    // A pane with no transcript is the agent's only by what it runs: another program in it gets no key.
                    let program = bound.source.program();
                    if (bound.source.view == View::Dialog || input.rewind_requires_program())
                        && self
                            .pane_program(&bound.destination.pane_id, budget)
                            .await?
                            != program.unwrap_or_default()
                    {
                        self.chat = Some(bound);
                        return Err(screen());
                    }
                    if !self
                        .screen_shows(&bound.destination.pane_id, seen, &input, budget)
                        .await?
                    {
                        self.chat = Some(bound);
                        return Err(screen());
                    }
                    if let Input::TypeAsyncQuestion { text, .. } = &input {
                        let width = format!(
                            "display-message -p -t {} '#{{pane_width}}'",
                            bound.destination.pane_id
                        );
                        let width = self.command(&width, budget).await?;
                        if !width
                            .first()
                            .and_then(|width| width.parse().ok())
                            .is_some_and(|width| async_editor_text_fits(seen, text, width))
                        {
                            self.chat = Some(bound);
                            return Err(screen());
                        }
                    }
                }
                if grok_stop(&bound.source.agent, &input) {
                    let rows = self
                        .command(
                            &format!("capture-pane -p -t {}", bound.destination.pane_id),
                            budget,
                        )
                        .await?;
                    if !grok_cancellable(&rows) {
                        self.chat = Some(bound);
                        return Err(screen());
                    }
                }
                bound.owner.check().map_err(|_| stale())?;
                lease.check()?;
                let next_operation = bound.next.checked_add(1).ok_or_else(stale)?;
                #[cfg(test)]
                if let Some((ready, release)) = self.chat_before_dispatch.take() {
                    let _ = ready.send(());
                    release.await.map_err(|_| unavailable())?;
                    bound.owner.check()?;
                    lease.check()?;
                }
                if let Input::ClaudeRewind { key, seen, .. } = &input {
                    self.chat_ready(&bound.destination, budget).await?;
                    let Some(cursor) = self
                        .observe_claude_rewind(&bound.destination.pane_id, seen, *key, budget)
                        .await?
                    else {
                        self.chat = Some(bound);
                        return Err(screen());
                    };
                    editor_cursor = Some(cursor);
                    // The context is pasted, and tmux before 3.5 cannot say whether the pane takes a bracketed paste:
                    // say that, not that the destination changed (#5771).
                    if input.claude_context().is_some()
                        && self
                            .command(
                                &format!(
                                    "display-message -p -t {} '#{{bracket_paste_flag}}'",
                                    bound.destination.pane_id
                                ),
                                budget,
                            )
                            .await?
                            == [""]
                    {
                        self.chat = Some(bound);
                        return Err(context_unavailable());
                    }
                    bound.owner.check()?;
                    lease.check()?;
                }
                let mut prompt_sha256 = None;
                let mut staged_sha256 = None;
                let mut draft = None;
                match &input {
                    Input::StagePrompt { text, start, last } => {
                        staged_sha256 = self
                            .append_prompt(&mut bound, text, *start, *last, budget)
                            .await?;
                        if let Some(stage) = bound.staged.as_mut() {
                            stage.literal = literal_stage.then(|| text.clone());
                        }
                    }
                    Input::CancelPrompt {} => {
                        self.discard_prompt(bound.staged.take(), budget).await?
                    }
                    Input::DiscardClaudeInputStep { seen } => {
                        if !self
                            .discard_claude_input_step(&mut bound, lease, seen, budget)
                            .await?
                        {
                            self.chat = Some(bound);
                            return Err(screen());
                        }
                    }
                    Input::DiscardRejectedCodex {
                        seen,
                        provided,
                        x,
                        y,
                        width,
                    } => {
                        let proposed = VirtualCaret {
                            x: *x,
                            y: *y,
                            width: *width,
                            height: seen.len(),
                        };
                        if !self
                            .discard_rejected_codex_input(
                                &mut bound, lease, proposed, seen, *provided, budget,
                            )
                            .await?
                        {
                            self.chat = Some(bound);
                            return Err(screen());
                        }
                    }
                    Input::SubmitMirroredPrompt { text, seen } => {
                        if !self
                            .submit_mirrored_prompt(&bound, lease, seen, text, budget)
                            .await?
                        {
                            self.chat = Some(bound);
                            return Err(screen());
                        }
                    }
                    Input::ReadMirroredPrompt { seen } => {
                        let Some((_, _, text)) = self
                            .verify_clipped_mirror(&bound, lease, seen, None, budget)
                            .await?
                            .filter(|(_, _, text)| text.len() <= SEND_MAX)
                        else {
                            self.chat = Some(bound);
                            return Err(screen());
                        };
                        draft = Some(text);
                    }
                    Input::CommitPrompt { seen } => {
                        // End is necessary even when the visible caret appears at the end: it can hide trailing blanks.
                        let literal = bound
                            .staged
                            .as_ref()
                            .is_some_and(|stage| stage.literal.is_some());
                        for submit in [false, true] {
                            // A typed line has no End to press first: the exact empty editor is its only precondition.
                            if literal && !submit {
                                continue;
                            }
                            self.ready_with_stage(&mut bound, budget).await?;
                            let observed = self
                                .observe_mirrored_prompt(
                                    &bound.destination.pane_id,
                                    &bound.source.agent,
                                    seen,
                                    "",
                                    None,
                                    budget,
                                )
                                .await?;
                            let Some((caret, _, _)) =
                                observed.filter(|(_, at_end, _)| !submit || *at_end)
                            else {
                                self.discard_prompt(bound.staged.take(), budget).await?;
                                self.chat = Some(bound);
                                return Err(screen());
                            };
                            bound.owner.check()?;
                            lease.check()?;
                            if submit {
                                prompt_sha256 = Some(
                                    if matches!(bound.source.agent, Agent::Opencode | Agent::Gemini)
                                    {
                                        let stage = bound.staged.take().ok_or_else(stale)?;
                                        self.commit_token_prompt(
                                            &bound, stage, lease, caret, seen, budget,
                                        )
                                        .await?
                                    } else if literal {
                                        self.commit_literal_prompt(
                                            &mut bound, lease, caret, seen, budget,
                                        )
                                        .await?
                                    } else {
                                        self.commit_prompt(&mut bound, caret, budget).await?
                                    },
                                );
                            } else {
                                self.pinned_prompt_key(
                                    &bound.destination,
                                    &bound.source.agent,
                                    bound.pin(),
                                    caret,
                                    "C-e",
                                    budget,
                                )
                                .await?;
                            }
                        }
                    }
                    Input::CopyStatus { .. } => {
                        // Made the newest client, the terminal gets the copy from tmux itself: relaying it too would
                        // write it twice (#5770). Only a tmux that refuses the touch (rmux, before 3.4) needs the relay.
                        // shortcut: a client that becomes active between the touch and Codex's copy takes it; the card
                        // then says nothing arrived and Copy all can be pressed again.
                        let relay = match self.touch_terminal(budget).await {
                            Ok(()) => None,
                            Err(_) if self.binary == Binary::Tmux => {
                                Some(self.command(BUFFER_NAMES, budget).await?)
                            }
                            Err(_) => None,
                        };
                        self.chat_dispatch(&bound, &input, editor_cursor, budget)
                            .await?;
                        // The key is sent: a relay that fails must not report it as unsent. The card says when nothing arrived.
                        if let Some(before) = relay {
                            let _ = self.relay_codex_copy(&before, budget).await;
                        }
                    }
                    _ => {
                        // Dispatch cutoff: after this write begins, cancellation cannot recall bytes.
                        self.chat_dispatch(&bound, &input, editor_cursor, budget)
                            .await?;
                    }
                }
                bound.next = next_operation;
                // The key has no echo of its own: the status line is the only proof of where the cycle landed.
                let mode = match input {
                    Input::CycleMode {} => {
                        Some(self.read_mode(&bound.destination.pane_id, budget).await?)
                    }
                    _ => None,
                };
                bound.owner.check()?;
                let next_operation = bound.next;
                // A reported startup and a fresh pane take one first prompt: the commit ends the authority.
                let committed = matches!(input, Input::CommitPrompt { .. });
                if bound.startup.is_none() && !(committed && bound.source.view == View::Fresh) {
                    self.chat = Some(bound);
                }
                Ok(Reply::Delivered {
                    next_operation,
                    mode,
                    prompt_sha256,
                    staged_sha256,
                    draft,
                })
            }
        }
    }
}
impl Binding {
    #[cfg(test)]
    pub(crate) async fn fixture_startup_bind(
        &self,
        lease: &AccessLease,
        mut cancel: watch::Receiver<bool>,
        source: serde_json::Value,
        pane_pid: u32,
        claim: String,
    ) -> Result<serde_json::Value> {
        let scope = self.startup_target(lease, &mut cancel).await?;
        let reply = self
            .chat_call(
                lease,
                &mut cancel,
                Action::BindStartup {
                    scope,
                    source: serde_json::from_value(source)?,
                    proof: StartupProof { pane_pid, claim },
                },
            )
            .await?;
        Ok(serde_json::to_value(reply)?)
    }
    #[cfg(test)]
    pub(crate) async fn fixture_held_input(
        &self,
        lease: &AccessLease,
        cancel: watch::Receiver<bool>,
        action: serde_json::Value,
    ) -> (oneshot::Sender<()>, tokio::task::JoinHandle<Result<Reply>>) {
        let (ready, release, configured) = self.fixture_gate(lease.clone(), cancel.clone(), true);
        configured.await.unwrap().unwrap();
        let pending = self.fixture_call(lease.clone(), cancel, action);
        tokio::time::timeout(DEADLINE, ready)
            .await
            .unwrap()
            .unwrap();
        (release, pending)
    }
    #[cfg(test)]
    pub(crate) fn fixture_gate(
        &self,
        lease: AccessLease,
        mut cancel: watch::Receiver<bool>,
        before_dispatch: bool,
    ) -> (
        oneshot::Receiver<()>,
        oneshot::Sender<()>,
        tokio::task::JoinHandle<Result<Reply>>,
    ) {
        let (ready, observed) = oneshot::channel();
        let (release, wait) = oneshot::channel();
        let binding = self.clone();
        let pending = tokio::spawn(async move {
            binding
                .chat_call(
                    &lease,
                    &mut cancel,
                    Action::Gate {
                        before_dispatch,
                        ready,
                        release: wait,
                    },
                )
                .await
        });
        (observed, release, pending)
    }
    #[cfg(test)]
    pub(crate) fn fixture_call(
        &self,
        lease: AccessLease,
        mut cancel: watch::Receiver<bool>,
        action: serde_json::Value,
    ) -> tokio::task::JoinHandle<Result<Reply>> {
        let binding = self.clone();
        tokio::spawn(async move {
            binding
                .chat_call(
                    &lease,
                    &mut cancel,
                    serde_json::from_value(action).expect("valid fixture action"),
                )
                .await
        })
    }
    #[cfg(test)]
    pub(crate) fn fixture_input_pending(&self) -> bool {
        self.input_busy.load(Ordering::SeqCst)
    }
    #[cfg(test)]
    pub(crate) fn fixture_queue_depth(&self) -> usize {
        self.requests.max_capacity() - self.requests.capacity()
    }
    async fn chat_call(
        &self,
        lease: &AccessLease,
        cancel: &mut watch::Receiver<bool>,
        action: Action,
    ) -> Result<Reply> {
        let permit = if matches!(action, Action::Input { .. }) {
            self.input_busy
                .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
                .map_err(|_| {
                    SshError::new("tmux_chat_busy", "Terminal input is already in progress")
                })?;
            Some(Permit(self.input_busy.clone()))
        } else {
            None
        };
        match self
            .call_action(lease, cancel, super::Action::Chat(action), permit)
            .await?
        {
            super::Reply::Chat(reply) => Ok(reply),
            _ => Err(protocol()),
        }
    }
}
/// The live identity of the tmux server a local terminal is attached to.
pub(crate) async fn server_instance(
    session_id: &str,
    lease: &AccessLease,
    state: &AppState,
    local: &crate::local::LocalState,
) -> Result<Option<String>> {
    match request(session_id, Action::ServerInstance, lease, state, local).await? {
        Reply::ServerInstance { instance } => Ok(instance),
        _ => Err(protocol()),
    }
}

/// A pane id such as `%3` names a pane only inside one tmux server, and two servers can share a label. Reports of a local
/// terminal attached to tmux therefore stay only when their recorded server instance is the live server's; one without it
/// (an older companion, another platform, a dead process) is dropped rather than guessed.
pub(crate) async fn retain_attached_server(
    snapshot: &mut serde_json::Value,
    session_id: &str,
    lease: &AccessLease,
    state: &AppState,
    local: &crate::local::LocalState,
) -> Result<()> {
    #[cfg(desktop)]
    if session_id.starts_with("local:") {
        let server = crate::local::tmux_server(local, session_id, lease);
        if let Some(server) = server.map_err(|_| unavailable())? {
            let wsl = crate::local::host_session(local, session_id, lease);
            // A distribution's server is a Linux process this device cannot read: it is identified inside.
            let live = match wsl.map_err(|_| unavailable())?.1 {
                Some(wsl) => wsl.tmux_server_instance(server.label()).await,
                None => server_instance(session_id, lease, state, local).await?,
            };
            retain_instance(snapshot, live.as_deref());
        }
    }
    let _ = (snapshot, session_id, lease, state, local);
    Ok(())
}

fn retain_instance(snapshot: &mut serde_json::Value, live: Option<&str>) {
    let Some(rows) = snapshot
        .get_mut("sessions")
        .and_then(serde_json::Value::as_array_mut)
    else {
        return;
    };
    rows.retain(|row| {
        let text = |key| row.get(key).and_then(serde_json::Value::as_str);
        let tmux = row.get("paneServer").is_some()
            || text("paneId").is_some_and(|pane| pane.starts_with('%'));
        !tmux || live.is_some_and(|live| text("paneServerInstance") == Some(live))
    });
}

#[derive(Deserialize)]
#[serde(
    tag = "status",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum StartupReport {
    Missing {
        schema_version: u8,
    },
    Available {
        schema_version: u8,
        session_id: String,
        reference: String,
        pane_id: String,
        reported_at: String,
        witness: String,
        pane_pid: u32,
    },
}
impl StartupReport {
    fn valid(&self, target: &Destination) -> bool {
        match self {
            Self::Missing { schema_version } => *schema_version == 1,
            Self::Available {
                schema_version,
                session_id,
                reference,
                pane_id,
                reported_at,
                witness,
                pane_pid,
            } => {
                *schema_version == 1
                    && !session_id.is_empty()
                    && session_id.len() <= 1024
                    && !session_id.chars().any(char::is_control)
                    && ssh::check_reference(reference).is_ok()
                    && pane_id == &target.pane_id
                    && chrono::DateTime::parse_from_rfc3339(reported_at).is_ok()
                    && *pane_pid > 0
                    && witness.len() == 64
                    && witness
                        .bytes()
                        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            }
        }
    }
}
impl Binding {
    async fn startup_target(
        &self,
        lease: &AccessLease,
        cancel: &mut watch::Receiver<bool>,
    ) -> Result<StartupScope> {
        match self.chat_call(lease, cancel, Action::StartupTarget).await? {
            Reply::StartupTarget { scope } => Ok(scope),
            _ => Err(protocol()),
        }
    }
}
async fn startup_report(
    host: &crate::host::Host,
    lease: &AccessLease,
    scope: &StartupScope,
) -> Result<StartupReport> {
    let command = format!("lazysh-agent reported-startup{}", scope.args(""));
    let reply = serde_json::from_str::<StartupReport>(&host.companion(lease, command).await?)?;
    reply
        .valid(&scope.destination)
        .then_some(reply)
        .ok_or_else(protocol)
}

#[tauri::command]
pub async fn agent_reported_startup(
    lease: AccessLease,
    state: State<'_, AppState>,
    local: State<'_, crate::local::LocalState>,
    session_id: String,
) -> AccessResult<serde_json::Value> {
    lease.run(async {
        let (binding, mut cancel) = super::resolve_binding(&lease, &state, &local, &session_id).await?;
        let scope = binding.startup_target(&lease, &mut cancel).await?;
        let host = crate::host::Host::resolve(&state, &local, &session_id, &lease).await?;
        let report = startup_report(&host, &lease, &scope).await?;
        if binding.startup_target(&lease, &mut cancel).await? != scope {
            return Err(stale());
        }
        use serde_json::json;
        Ok(match report {
            StartupReport::Missing { .. } => json!({"schemaVersion": 1, "status": "missing"}),
            StartupReport::Available { session_id, reference, pane_id, reported_at, .. } => json!({
                "schemaVersion": 1, "status": "available", "sessionId": session_id, "reference": reference,
                "paneId": pane_id, "reportedAt": reported_at, "destination": scope.destination,
            }),
        })
    }).await
}

/// Read through the live attachment, including an opaque reference after its first records appear.
pub(crate) async fn read_startup(
    session_id: &str,
    command: String,
    lease: &AccessLease,
    state: &AppState,
    local: &crate::local::LocalState,
) -> Result<serde_json::Value> {
    let (binding, mut cancel) = super::resolve_binding(lease, state, local, session_id).await?;
    let scope = binding.startup_target(lease, &mut cancel).await?;
    let host = crate::host::Host::resolve(state, local, session_id, lease).await?;
    let value = serde_json::from_str(
        &host
            .companion(lease, format!("{command}{}", scope.args("startup-")))
            .await?,
    )?;
    if binding.startup_target(lease, &mut cancel).await? != scope {
        return Err(stale());
    }
    Ok(value)
}

pub(crate) async fn request(
    session_id: &str,
    action: Action,
    lease: &AccessLease,
    state: &AppState,
    local: &crate::local::LocalState,
) -> Result<Reply> {
    lease.check()?;
    action.validate()?;
    let (binding, mut cancel) = super::resolve_binding(lease, state, local, session_id).await?;
    let action = match action {
        Action::Bind {
            destination,
            source,
        } if source.startup => {
            let scope = binding.startup_target(lease, &mut cancel).await?;
            if destination != scope.destination {
                return Err(stale());
            }
            let host = crate::host::Host::resolve(state, local, session_id, lease).await?;
            let StartupReport::Available {
                reference,
                witness,
                pane_pid,
                ..
            } = startup_report(&host, lease, &scope).await?
            else {
                return Err(stale());
            };
            if reference != source.path {
                return Err(stale());
            }
            let line = format!(
                "lazysh-agent reported-startup{} --expect-witness={witness}",
                scope.args("")
            );
            let claim = host.tmux_startup_claim(lease, &line).await?;
            Action::BindStartup {
                scope,
                source,
                proof: StartupProof { pane_pid, claim },
            }
        }
        action => action,
    };
    binding.chat_call(lease, &mut cancel, action).await
}

#[tauri::command]
pub async fn tmux_chat(
    lease: AccessLease,
    state: State<'_, AppState>,
    local: State<'_, crate::local::LocalState>,
    session_id: String,
    action: Action,
) -> AccessResult<Reply> {
    lease
        .run(request(&session_id, action, &lease, &state, &local))
        .await
}

#[cfg(test)]
pub(crate) const READER_FIXTURE_IDS: &[&str] = &[
    "claude",
    "codex",
    "pi",
    "omp",
    "hermes",
    "opencode",
    "copilot",
    "qoder-ide",
    "kimi",
    "jcode",
    "droid",
    "gemini",
    "cursor",
    "omo",
    "senpi",
    "devin-atif",
    "amp-json",
    "grok-acp",
    "antigravity-jsonl",
    "qwen-code",
    "crush",
    "openclaw",
];

#[cfg(test)]
mod tests {
    use super::*;
    /// The job probe and its write guard against a real tmux server and real processes of the running OS: `/proc` on Linux,
    /// `ps` on macOS.
    #[cfg(unix)]
    #[test]
    #[ignore = "requires tmux on PATH"]
    fn real_tmux_job_probe_names_the_program_typed_into_a_shell() {
        use std::time::{Duration, Instant};
        let dir = tempfile::tempdir().unwrap();
        let socket = dir.path().join("s");
        let tmux = |args: &[&str]| {
            let output = std::process::Command::new("tmux")
                .args(["-f", "/dev/null", "-S"])
                .arg(&socket)
                .args(args)
                .output()
                .unwrap();
            assert!(output.status.success(), "{args:?}: {output:?}");
            String::from_utf8(output.stdout).unwrap().trim().to_string()
        };
        let pane = |format: &str| tmux(&["display-message", "-p", "-t", "%0", format]);
        let until = |running: bool| {
            let deadline = Instant::now() + Duration::from_secs(10);
            while (pane("#{pane_current_command}") == "sleep") != running {
                assert!(Instant::now() < deadline);
                std::thread::sleep(Duration::from_millis(20));
            }
        };
        tmux(&["new-session", "-d", "--", "/bin/sh", "-i"]);
        let shell: u32 = pane("#{pane_pid}").parse().unwrap();
        tmux(&["send-keys", "-t", "%0", "sleep 60", "Enter"]);
        until(true);
        tmux(&["run-shell", "-t", "%0", &job_script("%0", "@job")]);
        let row = pane("#{@job}");
        let (named, job) = row.split_once(' ').expect("a shell and its job");
        let job: u32 = job.parse().unwrap();
        assert_eq!(named, shell.to_string());
        assert_ne!(job, shell);
        let guard = || {
            tmux(&[
                "if-shell",
                "-t",
                "%0",
                &job_test(shell, job),
                "display-message -p held",
                "display-message -p gone",
            ])
        };
        assert_eq!(guard(), "held");
        tmux(&["send-keys", "-t", "%0", "C-c"]);
        until(false);
        assert_eq!(guard(), "gone");
        tmux(&["kill-server"]);
    }
    #[test]
    fn a_streamed_prompt_has_bounded_chunks_but_no_total_wire_ceiling() {
        let parse = |text: String| {
            serde_json::from_value::<Input>(serde_json::json!({
                "kind":"stage_prompt", "text":text, "start":true,"last":true
            }))
            .expect("native streaming input is supported")
        };
        assert!(parse("界".repeat(1365)).validate().is_ok());
        assert!(parse("界".repeat(1366)).validate().is_err());
        assert!(parse("\u{1b}".into()).validate().is_err());
        assert!(parse("\n\t".into()).validate().is_ok());
        assert!(parse(String::new()).validate().is_err());
    }
    #[test]
    fn startup_source_can_only_submit_a_claude_prompt_to_an_opaque_reference() {
        let path = uuid::Uuid::new_v4().to_string();
        let value = serde_json::json!({
            "agent": "claude", "path": path, "view": "conversation",
            "inlineImages": false, "startup": true,
        });
        let source: Source = serde_json::from_value(value.clone()).unwrap();
        assert!(source.validate().is_ok());
        assert!(Input::Send { text: "hi".into() }
            .validate_for(&source)
            .is_ok());
        assert!(Input::SendLong {
            text: "x".repeat(SEND_MAX + 1)
        }
        .validate_for(&source)
        .is_ok());
        assert!(Input::Insert { text: "hi".into() }
            .validate_for(&source)
            .is_err());
        for (key, wrong) in [
            ("agent", serde_json::json!("codex")),
            ("path", serde_json::json!("/host/history.jsonl")),
            ("view", serde_json::json!("dialog")),
            ("inlineImages", serde_json::json!(true)),
        ] {
            let mut invalid = value.clone();
            invalid[key] = wrong;
            assert!(serde_json::from_value::<Source>(invalid)
                .unwrap()
                .validate()
                .is_err());
        }
    }

    #[test]
    fn only_reports_of_the_live_tmux_server_survive() {
        let live = "a".repeat(64);
        let rows = || {
            serde_json::json!({"sessions":[
                {"sessionId":"same","paneId":"%1","paneServer":"tmux:default","paneServerInstance":"a".repeat(64)},
                {"sessionId":"other","paneId":"%1","paneServer":"tmux:default","paneServerInstance":"b".repeat(64)},
                {"sessionId":"old","paneId":"%1","paneServer":"tmux:default"},
                {"sessionId":"unlabelled","paneId":"%1"},
                {"sessionId":"zellij","paneId":"zellij:work:3"},
                {"sessionId":"none"}
            ]})
        };
        let kept = |live: Option<&str>| {
            let mut value = rows();
            retain_instance(&mut value, live);
            value["sessions"]
                .as_array()
                .unwrap()
                .iter()
                .map(|row| row["sessionId"].as_str().unwrap().to_owned())
                .collect::<Vec<_>>()
        };
        assert_eq!(kept(Some(&live)), ["same", "zellij", "none"]);
        assert_eq!(kept(None), ["zellij", "none"]);
    }
    /// A list dialog as a card reads it: the rows from its text down to its footer.
    fn dialog() -> Vec<String> {
        [
            "  Select model",
            "",
            "  ❯ 1. Haiku  Fast",
            "    2. Opus   Smart",
            "",
            "  Enter to select · Esc to cancel",
        ]
        .map(String::from)
        .to_vec()
    }
    fn pick(rows: i8, enter: bool) -> Input {
        Input::Pick {
            rows,
            enter,
            space: false,
            across: false,
            seen: dialog(),
        }
    }
    #[test]
    fn copy_status_is_one_c_to_codexs_status_panel_only() {
        let panel: Vec<String> =
            include_str!("../../src/test/agentDialogs/codex-0.180.0-status-api-key.txt")
                .lines()
                .map(str::to_owned)
                .collect();
        let copy = Input::CopyStatus { seen: panel };
        assert_eq!(copy.keys("%12").unwrap(), "send-keys -t %12 -H 63");
        assert!(copy
            .validate_for(&ordinary_source_for(Agent::Codex))
            .is_ok());
        assert!(copy
            .validate_for(&ordinary_source_for(Agent::Claude))
            .is_err());
        assert!(Input::CopyStatus { seen: dialog() }.validate().is_err());
    }
    fn ordinary_source() -> Source {
        ordinary_source_for(Agent::Claude)
    }
    fn ordinary_source_for(agent: Agent) -> Source {
        Source {
            agent,
            path: "/owned".into(),
            view: View::Records,
            inline_images: false,
            startup: false,
            pane_pid: None,
            transcript_session_id: None,
        }
    }
    #[test]
    fn opencode_stream_wire_requires_the_recorded_conversation_profile() {
        let mut source = ordinary_source_for(Agent::Opencode);
        source.view = View::Conversation;
        let staged = Input::StagePrompt {
            text: "line one\nline two".into(),
            start: true,
            last: true,
        };
        assert!(staged.validate_for(&source).is_err());
        source.transcript_session_id = Some("ses_owned_stream".into());
        assert!(staged.validate_for(&source).is_ok());
        source.view = View::Records;
        assert!(staged.validate_for(&source).is_err());
        source.view = View::Dialog;
        assert!(staged.validate_for(&source).is_err());
    }
    fn dialog_source(agent: Agent) -> Source {
        Source {
            agent,
            path: String::new(),
            view: View::Dialog,
            inline_images: false,
            startup: false,
            pane_pid: None,
            transcript_session_id: None,
        }
    }
    fn fresh_source(agent: Agent) -> Source {
        Source {
            agent,
            path: String::new(),
            view: View::Fresh,
            inline_images: false,
            startup: false,
            pane_pid: Some(4242),
            transcript_session_id: None,
        }
    }
    /// tmux 3.4 types only a short printable line a TUI editor cannot wrap, pad or abbreviate.
    #[test]
    fn only_a_short_printable_unpadded_line_is_typed_without_bracketed_paste() {
        for text in ["a", "first prompt", &"x".repeat(128)] {
            assert!(literal_first_prompt(text), "{text:?}");
        }
        for text in [
            "",
            "a\nb",
            "tab\t",
            "caf\u{e9}",
            " lead",
            "trail ",
            "[Pasted text]",
            "see [Pasted x",
            "[Image 1]",
            &"x".repeat(129),
        ] {
            assert!(!literal_first_prompt(text), "{text:?}");
        }
    }
    /// A fresh pane takes only the staged first prompt, and only for a named process of the two recorded agents.
    #[test]
    fn a_fresh_source_names_one_process_and_takes_only_the_staged_prompt() {
        let stage = Input::StagePrompt {
            text: "first".into(),
            start: true,
            last: true,
        };
        let rows = ["rule", "❯", "rule", "  footer"].map(String::from).to_vec();
        let commit = Input::CommitPrompt { seen: rows.clone() };
        for agent in [Agent::Claude, Agent::Codex] {
            let source = fresh_source(agent);
            assert!(source.validate().is_ok());
            assert!(stage.validate_for(&source).is_ok());
            assert!(Input::CancelPrompt {}.validate_for(&source).is_ok());
            assert!(commit.validate_for(&source).is_ok());
            for refused in [
                Input::Send {
                    text: "typed".into(),
                },
                Input::Dismiss { seen: rows.clone() },
            ] {
                assert!(refused.validate_for(&source).is_err());
            }
        }
        for broken in [
            Source {
                pane_pid: None,
                ..fresh_source(Agent::Claude)
            },
            Source {
                pane_pid: Some(1),
                ..fresh_source(Agent::Claude)
            },
            Source {
                path: "/owned/x.jsonl".into(),
                ..fresh_source(Agent::Claude)
            },
            Source {
                inline_images: true,
                ..fresh_source(Agent::Claude)
            },
            Source {
                startup: true,
                ..fresh_source(Agent::Claude)
            },
            fresh_source(Agent::Opencode),
            Source {
                pane_pid: Some(4242),
                ..dialog_source(Agent::Claude)
            },
            Source {
                pane_pid: Some(4242),
                ..ordinary_source()
            },
        ] {
            assert!(broken.validate().is_err());
        }
    }
    /// A pane with no transcript is answered by `Pick` and `Dismiss` alone, for the two agents whose first-run dialogs were recorded.
    #[test]
    fn a_dialog_only_source_takes_only_a_pick_or_a_dismiss() {
        for agent in [Agent::Claude, Agent::Codex] {
            let source = dialog_source(agent);
            assert!(source.validate().is_ok());
            assert!(pick(1, true).validate_for(&source).is_ok());
            assert!(pick(0, true).validate_for(&source).is_ok());
            assert!(Input::Dismiss { seen: dialog() }
                .validate_for(&source)
                .is_ok());
            for input in [
                Input::Send { text: "y".into() },
                Input::SendLong {
                    text: "y".repeat(SEND_MAX + 1),
                },
                Input::Insert { text: "y".into() },
                Input::Type { text: "y".into() },
                Input::Select { option: 1, of: 2 },
                Input::Submit { of: 2 },
                Input::CycleMode {},
                Input::RequestStop,
            ] {
                assert!(input.validate_for(&source).is_err());
            }
        }
        let mut invalid_sources = vec![dialog_source(Agent::Gemini), dialog_source(Agent::Hermes)];
        for change in [
            |s: &mut Source| s.path = "/owned".into(),
            |s: &mut Source| s.inline_images = true,
            |s: &mut Source| s.transcript_session_id = Some("id".into()),
        ] {
            let mut source = dialog_source(Agent::Codex);
            change(&mut source);
            invalid_sources.push(source);
        }
        assert!(invalid_sources
            .iter()
            .all(|source| source.validate().is_err()));
        // A transcript source still needs its path, and the same wire form deserializes to the dialog view.
        let mut source = ordinary_source();
        source.path.clear();
        assert!(source.validate().is_err());
        let wire =
            serde_json::json!({"agent":"claude","path":"","view":"dialog","inlineImages":false});
        assert!(serde_json::from_value::<Source>(wire).unwrap() == dialog_source(Agent::Claude));
    }

    /// `t` is typed only for Codex, and only for a block whose footer offers it.
    #[test]
    fn a_hook_is_trusted_only_from_a_codex_screen_that_offers_it() {
        let block = |footer: &str| Input::TrustHook {
            seen: ["  PreToolUse hooks", "› [!]  1  Unnamed hook · new", footer]
                .map(String::from)
                .to_vec(),
        };
        let offered = block("  t trust · esc back");
        assert_eq!(offered.keys("%1").unwrap(), "send-keys -t %1 t");
        assert!(offered.validate_for(&dialog_source(Agent::Codex)).is_ok());
        assert!(block("  t trust all · enter review · esc close")
            .validate_for(&dialog_source(Agent::Codex))
            .is_ok());
        assert!(offered.validate_for(&dialog_source(Agent::Claude)).is_err());
        for footer in [
            "  space/enter toggle · esc back",
            "  enter details · esc close",
        ] {
            assert!(block(footer)
                .validate_for(&dialog_source(Agent::Codex))
                .is_err());
        }
        assert!(!offered.is_key_answer());
    }

    /// The secret line is typed only into the boxed key or code field the card read: Claude Code's in a conversation or a first-run page,
    /// Codex's on a first-run page.
    #[test]
    fn a_secret_line_goes_only_into_a_boxed_secret_field() {
        let rows = |rows: &[&str]| rows.iter().map(|row| row.to_string()).collect::<Vec<_>>();
        let field = rows(&[
            "Paste your API key",
            "╭──────────────╮",
            "│ sk-…         │",
            "╰──────────────╯",
            "Enter to save · Esc to cancel",
        ]);
        let secret = |text: &str, seen: Vec<String>| Input::TypeSecret {
            text: text.into(),
            seen,
        };
        let code = rows(&[
            " Browser didn't open? Use the URL below to sign in (c to copy)",
            " Paste code here if prompted",
            " >",
            " esc to go back",
        ]);
        for source in [
            dialog_source(Agent::Claude),
            dialog_source(Agent::Codex),
            ordinary_source(),
        ] {
            assert!(secret("k", field.clone()).validate_for(&source).is_ok());
            assert!(secret("k", code.clone()).validate_for(&source).is_ok());
        }
        for (name, input, source) in [
            (
                "a Codex conversation",
                secret("k", field.clone()),
                Source {
                    view: View::Conversation,
                    ..ordinary_source_for(Agent::Codex)
                },
            ),
            (
                "empty",
                secret("", field.clone()),
                dialog_source(Agent::Claude),
            ),
            (
                "newline",
                secret("a\nb", field.clone()),
                dialog_source(Agent::Claude),
            ),
            (
                "too long",
                secret(&"k".repeat(TYPE_MAX + 1), field.clone()),
                dialog_source(Agent::Claude),
            ),
            (
                "a plain text box",
                secret(
                    "k",
                    rows(&[
                        "Directory path",
                        "╭────╮",
                        "│ /x │",
                        "╰────╯",
                        "Enter to add",
                    ]),
                ),
                dialog_source(Agent::Claude),
            ),
            (
                "a heading without a box",
                secret(
                    "k",
                    rows(&["Paste your API key", "> ", "Enter to save", "Esc"]),
                ),
                dialog_source(Agent::Claude),
            ),
        ] {
            assert!(input.validate_for(&source).is_err(), "{name}");
        }
        // The value reaches the pane as typed keys and Enter, like a sent line.
        let keys = secret("ab", field).keys("%1").unwrap();
        assert_eq!(keys, "send-keys -t %1 -H 61 62 0d");
    }

    #[test]
    fn a_pick_needs_a_dialog_block_a_screen_can_be_checked_against() {
        let with = |seen: Vec<String>| Input::Pick {
            rows: 1,
            enter: true,
            space: false,
            across: false,
            seen,
        };
        assert!(with(dialog()).validate().is_ok());
        assert!(Input::Dismiss { seen: dialog() }.validate().is_ok());
        let rows = |rows: &[&str]| rows.iter().map(|row| row.to_string()).collect::<Vec<_>>();
        for (name, seen) in [
            ("nothing", vec![]),
            ("one row", rows(&["1. Yes"])),
            ("two rows", rows(&["Title", "Enter to select"])),
            ("a blank first row", rows(&["", "Title", "1. Yes", "Esc"])),
            ("a blank last row", rows(&["Title", "1. Yes", "Esc", ""])),
            ("only blanks", rows(&["", "", "", ""])),
            (
                "a control character",
                rows(&["Title", "1. Yes\u{1b}[2J", "Esc"]),
            ),
            ("too many rows", vec!["row".to_owned(); SEEN_ROWS + 1]),
            (
                "a row that is too long",
                rows(&["Title", &"x".repeat(SEEN_ROW_BYTES + 1), "Esc"]),
            ),
        ] {
            assert!(with(seen.clone()).validate().is_err(), "{name}");
            assert!(
                Input::Dismiss { seen: seen.clone() }.validate().is_err(),
                "{name}"
            );
            assert!(
                Input::Back { seen: seen.clone() }.validate().is_err(),
                "{name}"
            );
            assert!(Input::Next { seen }.validate().is_err(), "{name}");
        }
        assert!(with(vec!["x".repeat(SEEN_ROW_BYTES); SEEN_ROWS])
            .validate()
            .is_err());
    }

    /// The pane is compared with the dialog the card was read from, row by row without trailing blanks, and it must show it once.
    #[test]
    fn a_screen_shows_a_dialog_only_when_it_is_there_once_and_unchanged() {
        let screen = |dialogs: &[Vec<String>]| {
            let mut rows = vec!["• Running touch note.txt   ".to_owned(), String::new()];
            for dialog in dialogs {
                rows.extend(dialog.iter().map(|row| format!("{row}   ")));
                rows.push(String::new());
            }
            rows
        };
        let dialog = dialog();
        assert!(shows_once(&screen(std::slice::from_ref(&dialog)), &dialog));
        // Another row of the screen may change (a spinner, a clock) without changing the dialog.
        let mut busy = screen(std::slice::from_ref(&dialog));
        busy[0] = "• Running touch note.txt (3s)".into();
        assert!(shows_once(&busy, &dialog));
        // Answered, or closed: no dialog.
        assert!(!shows_once(&screen(&[]), &dialog));
        // The highlight moved, an option changed, or the prompt is another one with the same title.
        for (row, text) in [
            (2, "    1. Haiku  Fast"),
            (3, "  ❯ 2. Opus   Smart"),
            (3, "    2. Opus   Smarter"),
            (0, "  Select effort"),
        ] {
            let mut changed = dialog.clone();
            changed[row] = text.into();
            assert!(!shows_once(&screen(&[changed]), &dialog), "{text}");
        }
        // Two prompts that both match are not one request.
        assert!(!shows_once(
            &screen(&[dialog.clone(), dialog.clone()]),
            &dialog
        ));
        // Part of a dialog, or a block longer than the screen, is not the dialog.
        assert!(!shows_once(&dialog[..4], &dialog));
        assert!(!shows_once(&dialog, &[]));
    }

    #[test]
    fn claude_settings_must_still_end_the_live_pane() {
        for heading in [
            "  Settings  Status   Config   Usage",
            "   Settings  Status   Config   Usage   Stats",
        ] {
            let seen = [heading, "  Session", "  Esc to cancel"].map(String::from);
            let mut visible = vec!["earlier conversation".to_owned()];
            visible.extend(seen.clone());
            visible.push("   ".into());
            assert!(shows_once(&visible, &seen));
            visible.push("  ❯ A newer prompt".into());
            assert!(!shows_once(&visible, &seen));
        }
    }

    #[test]
    fn claude_settings_accept_one_horizontal_arrow_for_a_live_tab() {
        let seen = [
            "   Settings  Status   Config   Usage   Stats",
            "   No stats yet",
            "   Stats appear after your first conversation",
        ]
        .map(String::from)
        .to_vec();
        let source = ordinary_source_for(Agent::Claude);
        let pick = |rows, enter, seen| Input::Pick {
            rows,
            enter,
            space: false,
            across: true,
            seen,
        };
        assert!(pick(1, false, seen.clone()).validate_for(&source).is_ok());
        assert!(pick(-1, false, seen.clone()).validate_for(&source).is_ok());
        assert!(pick(2, false, seen.clone()).validate_for(&source).is_err());
        assert!(pick(1, true, seen).validate_for(&source).is_err());
        assert!(pick(1, false, dialog()).validate_for(&source).is_err());
    }

    #[test]
    fn claude_permission_tabs_accept_one_arrow_only_at_the_end_of_the_live_pane() {
        let source = ordinary_source_for(Agent::Claude);
        for heading in [
            vec!["  Permissions  Recently blocked   Allow   Ask   Deny   Auto mode   Workspace"],
            vec![
                "   Permissions  Recently blocked   Allow",
                "    Ask   Deny   Auto mode   Workspace",
            ],
        ] {
            let mut seen: Vec<String> = heading.into_iter().map(String::from).collect();
            seen.extend(
                [
                    "",
                    "  No recent blocks.",
                    "",
                    "  ←/→ to switch · esc to close",
                ]
                .map(String::from),
            );
            let pick = |seen| Input::Pick {
                rows: -1,
                enter: false,
                space: false,
                across: true,
                seen,
            };
            assert!(pick(seen.clone()).validate_for(&source).is_ok());
            assert!(shows_once(&seen, &seen));
            let mut newer = seen.clone();
            newer.push("  ❯ A newer prompt".into());
            assert!(!shows_once(&newer, &seen));
            seen[0] = "  Permissions".into();
            assert!(pick(seen).validate_for(&source).is_err());
        }
    }

    #[test]
    fn claude_settings_search_submenu_and_stats_keys_match_the_recorded_screens() {
        // The recorded pane without its colours and trailing blank rows.
        fn rows(screen: &str) -> Vec<String> {
            let plain = screen.lines().map(|line| {
                let mut parts = line.split('\u{1b}');
                let mut row = parts.next().unwrap_or_default().to_owned();
                for part in parts {
                    row.push_str(part.split_once('m').map_or("", |(_, text)| text));
                }
                row.trim_end().to_owned()
            });
            let mut rows: Vec<_> = plain.collect();
            while rows.last().is_some_and(String::is_empty) {
                rows.pop();
            }
            rows
        }
        macro_rules! recorded {
            ($name:literal) => {
                rows(include_str!(concat!(
                    "../../src/test/agentDialogs/claude-settings/claude-2.1.354-settings-",
                    $name,
                    ".ansi.txt"
                )))
            };
        }
        let source = ordinary_source_for(Agent::Claude);
        let pick = |rows, enter, seen| Input::Pick {
            rows,
            enter,
            space: false,
            across: false,
            seen,
        };
        let typed = |text: &str, seen| Input::TypeSettings {
            text: text.into(),
            seen,
        };
        let ok = |input: Input| input.validate_for(&source).is_ok();

        // A narrow pane wraps the footer that says Enter opens the row.
        let narrow = |footer: [&str; 2]| {
            let mut seen = recorded!("config-query-list");
            seen.pop();
            seen.extend(footer.map(String::from));
            seen
        };
        assert!(ok(pick(0, true, recorded!("config-query-list"))));
        assert!(ok(pick(
            0,
            true,
            narrow(["  / to search · enter to open · esc to", "  close"])
        )));
        assert!(!ok(pick(0, true, recorded!("config-query-search"))));

        assert!(ok(typed("theme", recorded!("config-query-search-empty"))));
        assert!(ok(typed("theme", recorded!("narrow-config-search"))));
        assert!(!ok(typed("a\rb", recorded!("config-query-search-empty"))));
        assert!(!ok(typed("theme", recorded!("status"))));
        assert!(typed("theme", recorded!("config-query-search-empty"))
            .validate_for(&ordinary_source_for(Agent::Codex))
            .is_err());

        for seen in [
            recorded!("stats-body-overview"),
            recorded!("narrow-stats-body"),
            recorded!("clipped-stats-models"),
        ] {
            assert!(ok(typed("r", seen.clone())));
            assert!(!ok(typed("x", seen.clone())));
            assert!(ok(pick(-1, false, seen.clone())));
            assert!(!ok(pick(-2, false, seen.clone())));
            assert!(!ok(pick(0, true, seen)));
        }
        assert_eq!(
            typed("r", recorded!("stats-body-overview"))
                .keys("%1")
                .unwrap(),
            "send-keys -t %1 -H 72"
        );
    }

    #[test]
    fn claude_config_picks_move_the_keyboard_or_flip_one_changeable_switch() {
        let source = ordinary_source_for(Agent::Claude);
        let config = |footer: &str| {
            [
                "   Settings  Status   Config   Usage   Stats",
                "   │ ⌕ Search settings…        │",
                "   ❯ Auto-compact                                on",
                footer,
            ]
            .map(String::from)
            .to_vec()
        };
        let pick = |rows, enter, space, seen| Input::Pick {
            rows,
            enter,
            space,
            across: false,
            seen,
        };
        let list = config("   Enter/Space to change · / to search · Esc to close");
        assert!(pick(1, false, false, list.clone())
            .validate_for(&source)
            .is_ok());
        assert!(pick(-3, false, false, list.clone())
            .validate_for(&source)
            .is_ok());
        assert!(pick(0, true, false, list.clone())
            .validate_for(&source)
            .is_ok());
        // Enter only from the row the footer says it changes, never together with a move, and no Space or other tab's list.
        assert!(pick(1, true, false, list.clone())
            .validate_for(&source)
            .is_err());
        assert!(pick(0, false, true, list).validate_for(&source).is_err());
        let toggle = config("  ↑/↓ to navigate · space to toggle · / to search · esc to close");
        assert!(pick(0, true, false, toggle).validate_for(&source).is_ok());
        let fixed = config("   / to search · Esc to close");
        assert!(pick(0, true, false, fixed).validate_for(&source).is_err());
        let usage = [
            "   Settings  Status   Config   Usage   Stats",
            "   Usage",
            "   Esc to cancel",
        ]
        .map(String::from)
        .to_vec();
        assert!(pick(1, false, false, usage).validate_for(&source).is_err());
    }

    /// The text a real tmux pane gives back for a recorded dialog is what the card compared: glyphs, indentation and trailing blanks included.
    #[test]
    fn a_real_pane_shows_the_recorded_dialogs_the_cards_were_read_from() {
        let dir = tempfile::tempdir().unwrap();
        let socket = dir.path().join("tmux.sock");
        let tmux = |args: &[&str]| private_tmux(&socket, args);
        for (name, first, last) in [
            (
                "codex-approval",
                "Would you like to run the following command?",
                "Press enter to confirm or esc to cancel",
            ),
            ("model", "Select model", "Enter to set as default"),
            ("trust", "Quick safety check", "Enter to confirm"),
        ] {
            let path = format!(
                "{}/../src/test/agentDialogs/{name}.txt",
                env!("CARGO_MANIFEST_DIR")
            );
            let recorded = std::fs::read_to_string(&path).unwrap();
            let rows: Vec<&str> = recorded.lines().collect();
            let from = rows
                .iter()
                .position(|row| row.trim().starts_with(first))
                .unwrap();
            let to = rows
                .iter()
                .rposition(|row| row.trim().starts_with(last))
                .unwrap();
            let seen: Vec<String> = rows[from..=to].iter().map(|row| row.to_string()).collect();
            match tmux(&[
                "new-session",
                "-d",
                "-x",
                "100",
                "-y",
                "40",
                "-s",
                name,
                &format!("cat {}; sleep 5", path),
            ]) {
                Ok(started) if started.status.success() => {}
                _ => {
                    eprintln!("tmux is not available; skipped");
                    return;
                }
            }
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
            loop {
                let shown = tmux(&["capture-pane", "-p", "-t", name]).unwrap();
                let screen: Vec<String> = String::from_utf8_lossy(&shown.stdout)
                    .lines()
                    .map(str::to_owned)
                    .collect();
                if shows_once(&screen, &seen) {
                    break;
                }
                assert!(
                    std::time::Instant::now() < deadline,
                    "{name}: the pane never showed the recorded dialog:\n{screen:#?}"
                );
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
            let _ = tmux(&["kill-session", "-t", name]);
        }
        let _ = tmux(&["kill-server"]);
    }

    #[test]
    fn the_mode_cycle_is_one_shift_tab_for_claude_only() {
        assert_eq!(
            Input::CycleMode {}.keys("%12").unwrap(),
            "send-keys -t %12 -H 1b 5b 5a"
        );
        assert!(serde_json::from_str::<Input>(r#"{"kind":"cycle_mode","times":3}"#).is_err());
        let claude = ordinary_source();
        let mut codex = ordinary_source();
        codex.agent = Agent::Codex;
        assert!(Input::CycleMode {}.validate_for(&claude).is_ok());
        assert!(Input::CycleMode {}.validate_for(&codex).is_err());
        assert!(Input::RequestStop.validate_for(&codex).is_ok());
    }
    #[test]
    fn clearing_the_input_box_is_one_ctrl_u_per_line_and_break_for_recorded_agents_only() {
        let clear = |lines| Input::Clear {
            lines,
            end: false,
            paste: false,
        };
        assert_eq!(clear(1).keys("%3").unwrap(), "send-keys -t %3 C-u C-u C-u");
        assert_eq!(
            clear(2).keys("%3").unwrap(),
            "send-keys -t %3 C-u C-u C-u C-u C-u"
        );
        assert!(clear(CLEAR_LINES).keys("%3").unwrap().len() < 32 * 1024);
        // A caret in the middle of a line goes to the end of it first, so Ctrl+U takes the whole line.
        assert_eq!(
            Input::Clear {
                lines: 1,
                end: true,
                paste: false
            }
            .keys("%3")
            .unwrap(),
            "send-keys -t %3 C-e C-u C-u C-u"
        );
        assert!(clear(0).validate().is_err() && clear(CLEAR_LINES + 1).validate().is_err());
        assert!(serde_json::from_str::<Input>(r#"{"kind":"clear_input"}"#).is_err());
        assert!(matches!(
            serde_json::from_str::<Input>(r#"{"kind":"clear_input","lines":2}"#),
            Ok(Input::Clear {
                lines: 2,
                end: false,
                paste: false
            })
        ));
        assert!(matches!(
            serde_json::from_str::<Input>(r#"{"kind":"clear_input","lines":2,"end":true}"#),
            Ok(Input::Clear { end: true, .. })
        ));
        let mut source = ordinary_source();
        assert!(clear(1).validate_for(&source).is_ok());
        source.agent = Agent::Codex;
        assert!(clear(1).validate_for(&source).is_ok());
        source.agent = Agent::Opencode;
        source.transcript_session_id = Some("ses_owned".into());
        assert!(source.validate().is_ok());
        assert!(clear(1).validate_for(&source).is_ok());
        source.agent = Agent::Gemini;
        source.transcript_session_id = None;
        assert!(clear(1).validate_for(&source).is_ok());
        assert_eq!(
            gemini_clear_keys("%12", 2),
            "send-keys -t %12 C-u BSpace C-u BSpace C-k C-k C-k C-k"
        );
        source.agent = Agent::GrokAcp;
        assert!(clear(1).validate_for(&source).is_ok());
        // An agent whose box keys were never checked is refused.
        source.agent = Agent::KimiCode;
        assert!(clear(1).validate_for(&source).is_err());
    }
    #[test]
    fn the_mode_is_read_from_the_status_line_and_nowhere_else() {
        let screen = |rows: &[&str]| rows.iter().map(|row| row.to_string()).collect::<Vec<_>>();
        let shows = |status: &str| {
            mode_on_screen(&screen(&[
                "answer text",
                "─────────",
                "❯ ",
                "─────────",
                status,
                "",
                "",
            ]))
        };
        assert_eq!(shows("  ⏸ manual mode on · ? for shortcuts"), Mode::Default);
        assert_eq!(
            shows("  ⏵⏵ accept edits on (shift+tab to cycle)"),
            Mode::AcceptEdits
        );
        assert_eq!(
            shows("  ⏸ plan mode on (shift+tab to cycle)  ◐ medium"),
            Mode::Plan
        );
        assert_eq!(
            shows("  ⏵⏵ auto mode on (shift+tab to cycle) · ← for agents"),
            Mode::Auto
        );
        assert_eq!(
            shows("  ⏵⏵ bypass permissions on (shift+tab to cycle)"),
            Mode::BypassPermissions
        );
        // Unknown wording, or no status line at all, confirms nothing.
        assert_eq!(shows("  ? for shortcuts"), Mode::Unconfirmed);
        assert_eq!(mode_on_screen(&[]), Mode::Unconfirmed);
        // Words the agent or the user wrote are not a status line: no glyph before them, or too far up the screen.
        assert_eq!(shows("plan mode on"), Mode::Unconfirmed);
        let mut old = screen(&["  ⏸ plan mode on"]);
        old.extend((0..10).map(|n| format!("later line {n}")));
        assert_eq!(mode_on_screen(&old), Mode::Unconfirmed);
        // Two different modes on the last lines are ambiguous.
        assert_eq!(
            mode_on_screen(&screen(&["  ⏸ plan mode on", "  ⏵⏵ auto mode on"])),
            Mode::Unconfirmed
        );
    }
    #[test]
    fn grok_build_is_stopped_only_on_a_recorded_running_turn_with_an_empty_box() {
        for (screen, cancellable) in [
            (
                include_str!("../../../agent/tests/fixtures/grok-stop/running.txt"),
                true,
            ),
            (
                include_str!("../../../agent/tests/fixtures/grok-stop/running-narrow.txt"),
                true,
            ),
            (
                include_str!("../../../agent/tests/fixtures/grok-stop/running-draft.txt"),
                false,
            ),
            (
                include_str!("../../../agent/tests/fixtures/grok-stop/cancelled.txt"),
                false,
            ),
            ("Esc:back", false),
        ] {
            let rows: Vec<String> = screen.lines().map(str::to_owned).collect();
            assert_eq!(grok_cancellable(&rows), cancellable, "{screen}");
        }
    }
    #[test]
    fn single_line_input_is_literal_and_terminal_keys_are_fixed() {
        let input = Input::Send {
            text: "é; '$#{pane_id}\\ 界".into(),
        };
        let keys = input.keys("%12").unwrap();
        assert_eq!(
            keys,
            "send-keys -t %12 -H c3 a9 3b 20 27 24 23 7b 70 61 6e 65 5f 69 64 7d 5c 20 e7 95 8c 0d"
        );
        assert_eq!(
            Input::RequestStop.keys("%12").unwrap(),
            "send-keys -t %12 Escape"
        );
        for text in [
            "", "line\r", "\u{1b}", "\0", "\u{85}", "\u{2028}", "\u{2029}",
        ] {
            assert!(Input::Send { text: text.into() }.keys("%12").is_err());
        }
        assert!(Input::Send {
            text: "界".repeat(1365)
        }
        .keys("%12")
        .is_ok());
        assert!(Input::Send {
            text: "界".repeat(1366)
        }
        .keys("%12")
        .is_err());
        assert!(Input::Send {
            text: "x".repeat(4096)
        }
        .keys("%12")
        .is_ok());
        assert!(serde_json::from_str::<Input>(r#"{"kind":"send","text":"\ud800"}"#).is_err());
        assert_eq!(
            Input::Select { option: 3, of: 4 }.keys("%12").unwrap(),
            "send-keys -t %12 -H 33"
        );
        for (option, of) in [(0, 3), (4, 3), (1, 0), (10, 10), (1, 10)] {
            assert!(
                Input::Select { option, of }.keys("%12").is_err(),
                "{option} of {of}"
            );
        }
        assert_eq!(
            Input::Submit { of: 3 }.keys("%12").unwrap(),
            "send-keys -t %12 Down Down Down Down Enter"
        );
        for of in [0, 9] {
            assert!(Input::Submit { of }.keys("%12").is_err(), "{of}");
        }
        for (rows, enter, keys) in [
            (2, true, "send-keys -t %12 Down Down Enter"),
            (-1, true, "send-keys -t %12 Up Enter"),
            (0, true, "send-keys -t %12 Enter"),
            (3, false, "send-keys -t %12 Down Down Down"),
            (-2, false, "send-keys -t %12 Up Up"),
        ] {
            assert_eq!(pick(rows, enter).keys("%12").unwrap(), keys);
        }
        // A check list is ticked with Space on the row the arrows reach, never together with Enter.
        let tick = |rows, enter| Input::Pick {
            rows,
            enter,
            space: true,
            across: false,
            seen: dialog(),
        };
        assert_eq!(
            tick(-2, false).keys("%12").unwrap(),
            "send-keys -t %12 Up Up Space"
        );
        assert_eq!(
            tick(0, false).keys("%12").unwrap(),
            "send-keys -t %12 Space"
        );
        assert!(tick(1, true).keys("%12").is_err());
        // Buttons side by side (OpenCode's Skip and Update) move with Left and Right, and the field is not sent when it is not needed.
        let across = |rows: i8, enter: bool| Input::Pick {
            rows,
            enter,
            space: false,
            across: true,
            seen: dialog(),
        };
        assert_eq!(
            across(-1, false).keys("%12").unwrap(),
            "send-keys -t %12 Left"
        );
        assert_eq!(
            across(1, true).keys("%12").unwrap(),
            "send-keys -t %12 Right Enter"
        );
        assert!(across(0, false).keys("%12").is_err());
        let wire = serde_json::to_value(across(-1, false)).unwrap();
        assert_eq!(wire["across"], true);
        assert!(serde_json::from_value::<Input>(wire).is_ok());
        assert!(serde_json::to_value(pick(1, true))
            .unwrap()
            .get("across")
            .is_none());
        // Nothing to send, or further than any list is long, is refused.
        for (rows, enter) in [
            (0, false),
            (-31, true),
            (31, false),
            (i8::MIN, true),
            (i8::MAX, true),
        ] {
            assert!(pick(rows, enter).keys("%12").is_err(), "{rows} {enter}");
        }
        let seen = r#""seen":["Select model","1. One","2. Two","Enter to select"]"#;
        let dismiss =
            serde_json::from_str::<Input>(&format!(r#"{{"kind":"dismiss",{seen}}}"#)).unwrap();
        assert_eq!(dismiss.keys("%12").unwrap(), "send-keys -t %12 Escape");
        assert!(serde_json::from_str::<Input>(r#"{"kind":"dismiss"}"#).is_err());
        // A page change is one arrow, and only for the page block the card was read from.
        for (kind, key) in [("back", "Left"), ("next", "Right")] {
            let step =
                serde_json::from_str::<Input>(&format!(r#"{{"kind":"{kind}",{seen}}}"#)).unwrap();
            assert_eq!(step.keys("%12").unwrap(), format!("send-keys -t %12 {key}"));
            assert!(step.validate_for(&ordinary_source()).is_ok());
            assert!(step.validate_for(&dialog_source(Agent::Claude)).is_err());
            assert!(serde_json::from_str::<Input>(&format!(r#"{{"kind":"{kind}"}}"#)).is_err());
            assert!(serde_json::from_str::<Input>(&format!(
                r#"{{"kind":"{kind}",{seen},"keys":"x"}}"#
            ))
            .is_err());
        }
        assert!(serde_json::from_str::<Input>(&format!(
            r#"{{"kind":"pick","rows":1,"enter":true,{seen}}}"#
        ))
        .is_ok());
        assert!(serde_json::from_str::<Input>(&format!(
            r#"{{"kind":"pick","rows":128,"enter":true,{seen}}}"#
        ))
        .is_err());
        assert!(
            serde_json::from_str::<Input>(&format!(r#"{{"kind":"pick","rows":1,{seen}}}"#))
                .is_err()
        );
        // A pick without the dialog block it was read from has nothing to be checked against.
        assert!(serde_json::from_str::<Input>(r#"{"kind":"pick","rows":1,"enter":true}"#).is_err());
        assert!(serde_json::from_str::<Input>(&format!(
            r#"{{"kind":"pick","rows":1,"enter":true,{seen},"keys":"x"}}"#
        ))
        .is_err());
        assert!(
            serde_json::from_str::<Input>(r#"{"kind":"select","option":1,"of":2,"keys":"x"}"#)
                .is_err()
        );
        assert!(serde_json::from_str::<Input>(r#"{"kind":"select","option":-1,"of":2}"#).is_err());
        assert!(
            serde_json::from_str::<Action>(r#"{"kind":"gate","before_dispatch":false}"#).is_err()
        );
    }

    /// One command to a tmux server of its own at `socket`: no user configuration, and never the server this test runs in.
    fn private_tmux(
        socket: &std::path::Path,
        args: &[&str],
    ) -> std::io::Result<std::process::Output> {
        std::process::Command::new("tmux")
            .args(["-f", "/dev/null", "-S"])
            .arg(socket)
            .args(args)
            .env_remove("TMUX")
            .output()
    }
    /// The bytes a program reading raw input in a real tmux pane receives when `input` is sent to it.
    fn bytes_received_by_a_real_pane(input: Input, expected: usize) -> Option<String> {
        use std::time::{Duration, Instant};
        let dir = tempfile::tempdir().unwrap();
        let socket = dir.path().join("tmux.sock");
        let tmux = |args: &[&str]| private_tmux(&socket, args);
        let (ready, output) = (dir.path().join("ready"), dir.path().join("keys.txt"));
        let program = format!(
            "stty raw -echo; touch {}; head -c {expected} | od -An -tx1 > {}; sleep 2",
            ready.display(),
            output.display()
        );
        match tmux(&[
            "new-session",
            "-d",
            "-x",
            "80",
            "-y",
            "24",
            "sh",
            "-c",
            &program,
        ]) {
            Ok(started) if started.status.success() => {}
            _ => {
                eprintln!("tmux is not available; skipped");
                return None;
            }
        }
        let wait = |path: &std::path::Path| {
            let deadline = Instant::now() + Duration::from_secs(10);
            while !path.exists()
                || std::fs::read_to_string(path)
                    .is_ok_and(|text| path == output && text.trim().is_empty())
            {
                assert!(
                    Instant::now() < deadline,
                    "{} never appeared",
                    path.display()
                );
                std::thread::sleep(Duration::from_millis(50));
            }
        };
        wait(&ready);
        let keys = input.keys("%0").unwrap();
        let sent = tmux(&keys.split(' ').collect::<Vec<_>>()).unwrap();
        assert!(
            sent.status.success(),
            "{}",
            String::from_utf8_lossy(&sent.stderr)
        );
        wait(&output);
        let received = std::fs::read_to_string(&output).unwrap();
        let _ = tmux(&["kill-server"]);
        Some(received.split_whitespace().collect::<Vec<_>>().join(" "))
    }

    /// The generated command, run by a real tmux, gives a program reading the pane exactly one digit and no Enter.
    #[test]
    fn select_reaches_a_real_pane_as_one_digit_without_enter() {
        if let Some(received) = bytes_received_by_a_real_pane(Input::Select { option: 2, of: 3 }, 1)
        {
            assert_eq!(received, "32", "the option digit and nothing else");
        }
    }

    /// The last `count` rows with text of a recorded Codex 0.174.0 screen, as the app takes them for a rewind key.
    fn recorded_tail(screen: &str, count: usize) -> Vec<String> {
        let rows: Vec<String> = screen
            .lines()
            .map(|row| row.trim_end().to_owned())
            .collect();
        let end = rows.iter().rposition(|row| !row.is_empty()).unwrap() + 1;
        rows[end - count..end].to_vec()
    }
    const REWIND_HINT: &str =
        include_str!("../../src/test/agentDialogs/codex-0.174.0-rewind-hint.txt");
    const REWIND_TRANSCRIPT: &str =
        include_str!("../../src/test/agentDialogs/codex-0.174.0-rewind-transcript.txt");
    const CLAUDE_REWIND_IDLE: &str =
        include_str!("../../src/test/agentDialogs/claude-input-empty.txt");
    const CLAUDE_REWIND_LIST: &str =
        include_str!("../../src/test/agentDialogs/claude-2.1.326-rewind-narrow.txt");
    fn rewind(key: RewindKey) -> Input {
        let (screen, count) = match key {
            RewindKey::Open => (REWIND_HINT, 5),
            RewindKey::ClaudeOpen => (CLAUDE_REWIND_IDLE, 4),
            RewindKey::ClaudeBack => (CLAUDE_REWIND_LIST, CLAUDE_REWIND_LIST.lines().count() - 1),
            _ => (REWIND_TRANSCRIPT, 4),
        };
        Input::Rewind {
            key,
            expected: None,
            seen: recorded_tail(screen, count),
        }
    }

    fn assert_codex_question_source(input: &Input) {
        assert!(input
            .validate_for(&ordinary_source_for(Agent::Codex))
            .is_ok());
        assert!(input
            .validate_for(&ordinary_source_for(Agent::Claude))
            .is_err());
        assert!(input.validate_for(&dialog_source(Agent::Codex)).is_err());
    }

    #[test]
    fn rmux_admits_only_codex_async_question_actions_beside_ordinary_sends() {
        let chat = |agent| Source {
            view: View::Conversation,
            ..ordinary_source_for(agent)
        };
        let observe = |agent| Action::ObserveAsyncOther {
            receipt: "owned".into(),
            source: chat(agent),
            seen: Vec::new(),
        };
        assert!(observe(Agent::Codex).rmux_allowed());
        assert!(!observe(Agent::Claude).rmux_allowed());

        // The expanded question as owned Codex 0.180.0 drew it in Rmux 0.11.0.
        let question = "• Queued follow-up inputs\n\n\n  1 of 2\n  Which color?\n\n  › 1. Red\n    2. Green\n    3. Other\n\n  enter submit   ^] skip   shift+→ main prompt   shift+← next question";
        let seen: Vec<String> = question.lines().map(str::to_owned).collect();
        let allowed = |source, input| {
            Action::Input {
                receipt: "owned".into(),
                source,
                operation: 1,
                input,
            }
            .rmux_allowed()
        };
        let pick = |seen: &[String], space| Input::Pick {
            rows: 1,
            enter: false,
            space,
            across: false,
            seen: seen.to_vec(),
        };
        for input in [
            pick(&seen, false),
            Input::SkipAsyncQuestion { seen: seen.clone() },
            Input::EditAsyncOther {
                key: OtherEditKey::End,
                seen: seen.clone(),
            },
        ] {
            assert!(input.answers_async_question());
        }
        assert!(allowed(chat(Agent::Codex), pick(&seen, false)));
        assert!(!allowed(chat(Agent::Claude), pick(&seen, false)));
        assert!(!allowed(dialog_source(Agent::Codex), pick(&seen, false)));
        // Any other dialog, a cut frame and a Space toggle stay refused.
        for input in [
            pick(&dialog(), false),
            pick(&seen[..seen.len() - 1], false),
            pick(&seen, true),
            Input::Dismiss { seen: seen.clone() },
        ] {
            assert!(!allowed(chat(Agent::Codex), input));
        }
    }

    #[test]
    fn codex_blocking_notes_have_only_the_exact_tab_and_literal_text_keys() {
        let choices =
            include_str!("../../src/test/agentDialogs/codex-0.175.0-blocking-choices.txt")
                .lines()
                .map(str::to_owned)
                .collect::<Vec<_>>();
        let empty = include_str!("../../src/test/agentDialogs/codex-0.175.0-blocking-empty.txt")
            .lines()
            .map(str::to_owned)
            .collect::<Vec<_>>();
        let written: Vec<_> = empty
            .iter()
            .map(|row| {
                row.replace("  › 2.", "    2.")
                    .replace("    3.", "  › 3.")
                    .replace("Add notes", "Violet")
            })
            .collect();
        let toggle = Input::ToggleBlockingNotes {
            seen: choices.clone(),
        };
        let moved = Input::PickBlockingQuestion {
            rows: 2,
            enter: false,
            seen: choices.clone(),
        };
        assert!(moved
            .validate_for(&ordinary_source_for(Agent::Codex))
            .is_ok());
        assert_eq!(moved.keys("%1").unwrap(), "send-keys -t %1 Down Down");
        for rows in [-1, 3] {
            assert!(Input::PickBlockingQuestion {
                rows,
                enter: false,
                seen: choices.clone()
            }
            .validate()
            .is_err());
        }
        assert!(Input::PickBlockingQuestion {
            rows: 0,
            enter: true,
            seen: written.clone()
        }
        .validate()
        .is_ok());
        assert!(Input::PickBlockingQuestion {
            rows: 1,
            enter: true,
            seen: choices.clone()
        }
        .validate()
        .is_err());
        assert!(Input::PickBlockingQuestion {
            rows: 1,
            enter: false,
            seen: written.clone()
        }
        .validate()
        .is_err());
        assert!(Input::PickBlockingQuestion {
            rows: 0,
            enter: true,
            seen: empty.clone()
        }
        .validate()
        .is_err());
        let typed = Input::TypeBlockingNotes {
            text: "Violet".into(),
            seen: empty.clone(),
        };
        for input in [&toggle, &typed] {
            assert_codex_question_source(input);
            assert!(!input.is_key_answer());
        }
        assert_eq!(toggle.keys("%1").unwrap(), "send-keys -t %1 Tab");
        assert_eq!(
            typed.keys("%1").unwrap(),
            "send-keys -t %1 -H 56 69 6f 6c 65 74"
        );
        assert!(Input::ToggleBlockingNotes {
            seen: written.clone()
        }
        .validate()
        .is_ok());
        for seen in [choices, written] {
            assert!(Input::TypeBlockingNotes {
                text: "x".into(),
                seen
            }
            .validate()
            .is_err());
        }
        assert!(Input::TypeBlockingNotes {
            text: "Add notes".into(),
            seen: empty
        }
        .validate()
        .is_err());
        if let Some(bytes) = bytes_received_by_a_real_pane(toggle, 1) {
            assert_eq!(bytes, "09");
        }
        if let Some(bytes) = bytes_received_by_a_real_pane(typed, 6) {
            assert_eq!(bytes, "56 69 6f 6c 65 74");
        }
    }

    #[test]
    fn edited_codex_other_requires_the_visible_caret_on_the_complete_final_row() {
        let seen = include_str!("../../src/test/agentDialogs/codex-0.175.0-async-other-typed.txt")
            .lines()
            .map(str::to_owned)
            .collect::<Vec<_>>();
        let mut screen = vec![String::new(); 18];
        screen.extend(seen.clone());
        screen.resize(30, String::new());
        let parse = |sample: &str| EditorCursor::parse(&[sample.to_owned()]);
        let end = parse("1|13|26|100|30").unwrap();
        let middle = parse("1|12|26|100|30").unwrap();
        assert_eq!(
            end.editor(&screen, &seen),
            Some(AsyncOtherEditor {
                value: "Mosaic".into(),
                at_end: true
            })
        );
        assert_eq!(
            middle.editor(&screen, &seen),
            Some(AsyncOtherEditor {
                value: "Mosaic".into(),
                at_end: false
            })
        );
        for sample in [
            "0|13|26|100|30",
            "1|13|25|100|30",
            "1|6|26|100|30",
            "1|14|26|100|30",
            "1|12|26|13|30",
            "1|13|26|100|29",
            "1|13|26|100|30|extra",
        ] {
            assert!(
                parse(sample)
                    .and_then(|cursor| cursor.editor(&screen, &seen))
                    .is_none(),
                "{sample}"
            );
        }
        let broken = seen
            .iter()
            .map(|row| row.replace("Mosaic", "Mosaic "))
            .collect::<Vec<_>>();
        assert!(edited_other(&broken).is_none());
        let mut wrapped = seen.clone();
        wrapped.insert(9, "       suffix".into());
        assert!(edited_other(&wrapped).is_none());
        let blank = seen
            .iter()
            .map(|row| row.replace("Mosaic", "Other"))
            .collect::<Vec<_>>();
        assert!(edited_other(&blank).is_some());
        let mut literal_screen = screen
            .iter()
            .map(|row| row.replace("Mosaic", "Other"))
            .collect::<Vec<_>>();
        let start = parse("1|7|26|100|30").unwrap();
        assert_eq!(
            start.editor(&literal_screen, &blank),
            Some(AsyncOtherEditor {
                value: "Other".into(),
                at_end: false
            })
        );
        literal_screen[26] = literal_screen[26].replace("Other", "\x1b[2mOther\x1b[0m");
        assert_eq!(
            start.editor(&literal_screen, &blank),
            Some(AsyncOtherEditor {
                value: String::new(),
                at_end: true
            })
        );

        let changed = screen
            .iter()
            .map(|row| row.replace("Mosaic", "Violet"))
            .collect::<Vec<_>>();
        assert!(end.editor(&changed, &seen).is_none());
        for (key, expected) in [
            (OtherEditKey::End, "C-e"),
            (OtherEditKey::Clear, "C-u"),
            (OtherEditKey::Submit, "Enter"),
        ] {
            let input = Input::EditAsyncOther {
                key,
                seen: seen.clone(),
            };
            let mut source = ordinary_source_for(Agent::Codex);
            assert!(input.validate_for(&source).is_err());
            source.view = View::Conversation;
            assert!(input.validate_for(&source).is_ok());
            source.agent = Agent::Claude;
            assert!(input.validate_for(&source).is_err());
            assert!(input.validate_for(&dialog_source(Agent::Codex)).is_err());
            assert!(!input.is_key_answer());
            assert_eq!(
                input.keys("%1").unwrap(),
                format!("send-keys -t %1 {expected}")
            );
        }
    }

    #[test]
    fn codex_blocking_pages_use_only_the_advertised_neighbor_and_complete_note_footer() {
        let choices =
            include_str!("../../src/test/agentDialogs/codex-0.175.0-blocking-choices.txt");
        let first = choices
            .replace("1/1 (1 unanswered)", "1/2 (2 unanswered)")
            .replace(
                "  esc to interrupt",
                "  ←/→ to navigate questions\n  esc to interrupt",
            )
            .lines()
            .map(str::to_owned)
            .collect::<Vec<_>>();
        let next = Input::NavigateBlockingQuestion {
            next: true,
            seen: first.clone(),
        };
        assert_codex_question_source(&next);
        assert_eq!(next.keys("%1").unwrap(), "send-keys -t %1 Right");
        assert!(!next.is_key_answer());
        assert!(next.requires_blocking_pages());
        assert!(Input::NavigateBlockingQuestion {
            next: false,
            seen: first
        }
        .validate()
        .is_err());
        if let Some(bytes) = bytes_received_by_a_real_pane(next, 3) {
            assert_eq!(bytes, "1b 5b 43");
        }
        let stored = include_str!("../../src/test/agentDialogs/codex-0.175.0-blocking-empty.txt")
            .replace("1/1 (1 unanswered)", "2/2")
            .replace("Add notes", "Violet")
            .replace(
                "enter to submit answer",
                "enter to submit all\n  ←/→ to navigate questions",
            )
            .lines()
            .map(str::to_owned)
            .collect::<Vec<_>>();
        let editing = stored[..stored.len() - 1].to_vec();
        assert!(Input::PickBlockingQuestion {
            rows: 0,
            enter: true,
            seen: editing.clone()
        }
        .validate()
        .is_ok());
        assert!(!shows_once(&stored, &editing));
        assert!(shows_once(&stored, &stored));
        assert!(Input::PickBlockingQuestion {
            rows: 0,
            enter: true,
            seen: stored
        }
        .validate()
        .is_err());
    }

    #[test]
    fn codex_async_clear_only_accepts_the_exact_existing_text() {
        let draft = include_str!("../../src/test/agentDialogs/codex-0.175.0-async-text-draft.txt");
        let seen = draft.lines().map(str::to_owned).collect::<Vec<_>>();
        let clear = Input::ClearAsyncQuestion { seen };
        assert!(clear
            .validate_for(&ordinary_source_for(Agent::Codex))
            .is_ok());
        assert!(clear
            .validate_for(&ordinary_source_for(Agent::Claude))
            .is_err());
        assert!(clear.validate_for(&dialog_source(Agent::Codex)).is_err());
        assert_eq!(clear.keys("%1").unwrap(), "send-keys -t %1 C-u");
        assert!(!clear.is_key_answer());
        assert!(Input::ClearAsyncQuestion {
            seen: draft
                .replace("Lime", "Type your answer")
                .lines()
                .map(str::to_owned)
                .collect()
        }
        .validate()
        .is_err());
    }

    #[test]
    fn codex_async_navigation_has_only_the_advertised_keys() {
        let choice = include_str!("../../src/test/agentDialogs/codex-0.175.0-async-other.txt")
            .lines()
            .map(str::to_owned)
            .collect::<Vec<_>>();
        let text =
            include_str!("../../src/test/agentDialogs/codex-0.175.0-async-next-unanswered.txt")
                .lines()
                .map(str::to_owned)
                .collect::<Vec<_>>();
        for (input, key) in [
            (
                Input::NavigateAsyncQuestion {
                    next: true,
                    seen: choice.clone(),
                },
                "S-Left",
            ),
            (
                Input::NavigateAsyncQuestion {
                    next: false,
                    seen: text.clone(),
                },
                "S-Right",
            ),
            (Input::SkipAsyncQuestion { seen: text.clone() }, "C-]"),
        ] {
            assert_codex_question_source(&input);
            assert_eq!(input.keys("%1").unwrap(), format!("send-keys -t %1 {key}"));
            assert!(!input.is_key_answer());
        }
        assert!(Input::NavigateAsyncQuestion {
            next: true,
            seen: text
        }
        .validate()
        .is_err());
        assert!(Input::SkipAsyncQuestion {
            seen: vec!["wrong".into()]
        }
        .validate()
        .is_err());
    }

    #[test]
    fn codex_async_queue_opens_with_shift_left_and_types_without_enter() {
        let screen = include_str!("../../src/test/agentDialogs/codex-0.175.0-async-queued.txt");
        let seen = screen
            .lines()
            .take(3)
            .map(str::to_owned)
            .collect::<Vec<_>>();
        let open = Input::OpenAsyncQuestion { seen: seen.clone() };
        assert!(open
            .validate_for(&ordinary_source_for(Agent::Codex))
            .is_ok());
        assert!(open
            .validate_for(&ordinary_source_for(Agent::Claude))
            .is_err());
        assert!(open.validate_for(&dialog_source(Agent::Codex)).is_err());
        assert_eq!(open.keys("%1").unwrap(), "send-keys -t %1 S-Left");
        assert!(!open.is_key_answer());
        assert!(shows_once(
            &screen.lines().map(str::to_owned).collect::<Vec<_>>(),
            &seen
        ));
        // Codex 0.180.0 counts a new question down on the row; any other suffix is another screen.
        for (suffix, same) in [
            (" · 17s", true),
            (" · 1s", true),
            (" · 17", false),
            (" · soon", false),
        ] {
            let live = screen
                .lines()
                .map(|row| match row.ends_with("questions") {
                    true => format!("{row}{suffix}"),
                    false => row.to_owned(),
                })
                .collect::<Vec<_>>();
            assert_eq!(shows_once(&live, &seen), same, "{suffix}");
        }
        for form in [
            include_str!("../../src/test/agentDialogs/codex-0.175.0-async-text.txt"),
            include_str!("../../src/test/agentDialogs/codex-0.175.0-async-other.txt"),
        ] {
            let seen = form.lines().map(str::to_owned).collect::<Vec<_>>();
            let typed = Input::TypeAsyncQuestion {
                text: "Mosaic".into(),
                seen: seen.clone(),
            };
            assert!(typed
                .validate_for(&ordinary_source_for(Agent::Codex))
                .is_ok());
            assert_eq!(
                typed.keys("%1").unwrap(),
                "send-keys -t %1 -H 4d 6f 73 61 69 63"
            );
            assert!(!typed.is_key_answer());
            assert!(Input::TypeAsyncQuestion {
                text: "Mosaic\n".into(),
                seen
            }
            .validate()
            .is_err());
        }
        let unicode = Input::TypeAsyncQuestion {
            text: "café 日本".into(),
            seen: include_str!("../../src/test/agentDialogs/codex-0.175.0-async-other.txt")
                .lines()
                .map(str::to_owned)
                .collect(),
        };
        let hex = "63 61 66 c3 a9 20 e6 97 a5 e6 9c ac";
        assert_eq!(
            unicode.keys("%1").unwrap(),
            format!("send-keys -t %1 -H {hex}")
        );
        if let Some(bytes) = bytes_received_by_a_real_pane(unicode, 12) {
            assert_eq!(bytes, hex);
        }
        let edited =
            include_str!("../../src/test/agentDialogs/codex-0.175.0-async-other-typed.txt");
        assert!(Input::TypeAsyncQuestion {
            text: "Another".into(),
            seen: edited.lines().map(str::to_owned).collect(),
        }
        .validate()
        .is_err());
    }

    /// Rewind has four named actions and no other: Escape, Left and Enter, each for the screen it was read from, and only for Codex.
    #[test]
    fn a_rewind_key_is_closed_and_only_for_the_screen_and_agent_it_belongs_to() {
        for key in [
            RewindKey::Open,
            RewindKey::Back,
            RewindKey::Confirm,
            RewindKey::Cancel,
        ] {
            assert!(rewind(key).validate().is_ok(), "{key:?}");
            assert!(rewind(key)
                .validate_for(&ordinary_source_for(Agent::Codex))
                .is_ok());
            for agent in [Agent::Claude, Agent::Opencode, Agent::GrokAcp] {
                assert!(
                    rewind(key)
                        .validate_for(&ordinary_source_for(agent))
                        .is_err(),
                    "{key:?}"
                );
            }
            // Never as the only input of a pane with no transcript: that takes a pick or a dismiss.
            assert!(rewind(key)
                .validate_for(&dialog_source(Agent::Codex))
                .is_err());
        }
        // Left and Enter need the transcript's footer, Escape the idle input box: a block of another screen is refused.
        let wrong = |key, seen: Vec<String>| {
            Input::Rewind {
                key,
                seen,
                expected: None,
            }
            .validate()
            .is_err()
        };
        assert!(wrong(RewindKey::Back, recorded_tail(REWIND_HINT, 5)));
        assert!(wrong(RewindKey::Confirm, recorded_tail(REWIND_HINT, 5)));
        assert!(wrong(RewindKey::Open, recorded_tail(REWIND_TRANSCRIPT, 4)));
        assert!(wrong(RewindKey::Open, dialog()));
        // A turn that runs (`esc to interrupt`) is interrupted by Escape: never pressed for it.
        let mut working = recorded_tail(REWIND_HINT, 5);
        working.insert(0, "• Working (3s • esc to interrupt)".into());
        assert!(wrong(RewindKey::Open, working));
        assert!(wrong(RewindKey::Back, dialog()));
        // The wire form is closed: a key name outside the closed set, or a field that is not named, is refused.
        let seen = serde_json::to_string(&recorded_tail(REWIND_TRANSCRIPT, 4)).unwrap();
        for wire in [
            format!(r#"{{"kind":"rewind","key":"back","seen":{seen}}}"#),
            format!(r#"{{"kind":"rewind","key":"confirm","seen":{seen}}}"#),
        ] {
            assert!(serde_json::from_str::<Input>(&wire)
                .unwrap()
                .validate()
                .is_ok());
        }
        for wire in [
            format!(r#"{{"kind":"rewind","key":"restore_code","seen":{seen}}}"#),
            format!(r#"{{"kind":"rewind","key":"back","seen":{seen},"keys":"x"}}"#),
            r#"{"kind":"rewind","key":"back"}"#.to_owned(),
        ] {
            assert!(serde_json::from_str::<Input>(&wire).is_err(), "{wire}");
        }
    }

    /// Kimi Code's records take no input but its `/undo` picker (typed into the empty box, then picked or left) and its box's draft.
    #[test]
    fn kimi_code_takes_only_its_undo_picker_and_draft_keys() {
        let rows = |rows: &[&str]| rows.iter().map(|row| (*row).to_owned()).collect::<Vec<_>>();
        let idle = rows(&[" ╭────╮", " │ >  │", " ╰────╯"]);
        let open = |seen| Input::Rewind {
            key: RewindKey::KimiOpen,
            seen,
            expected: None,
        };
        let source = dialog_source(Agent::KimiCode);
        assert!(source.validate().is_ok());
        assert!(open(idle.clone()).validate_for(&source).is_ok());
        // A draft in the box would be sent with `/undo` after it.
        let draft = rows(&[" ╭────╮", " │ > a│", " ╰────╯"]);
        assert!(open(draft).validate_for(&source).is_err());
        assert!(open(idle.clone())
            .validate_for(&dialog_source(Agent::Claude))
            .is_err());
        let picker = rows(&[
            " Select messages to undo",
            " ↑↓ navigate · Enter select · Esc cancel",
            "",
            "   ❯ first",
        ]);
        for input in [
            Input::Pick {
                rows: -1,
                enter: false,
                space: false,
                across: false,
                seen: picker.clone(),
            },
            Input::Dismiss { seen: picker },
        ] {
            assert!(input.validate_for(&source).is_ok());
        }
        // The draft a rewind puts back is cleared and pasted; only Enter on the box as read sends it.
        let clear = Input::Clear {
            lines: 2,
            end: true,
            paste: false,
        };
        let insert = Input::Insert { text: "hi".into() };
        for input in [&clear, &insert] {
            assert!(input.validate_for(&source).is_ok());
            for agent in [Agent::Claude, Agent::Codex] {
                assert!(input.validate_for(&dialog_source(agent)).is_err());
            }
        }
        assert!(Input::Send { text: "hi".into() }
            .validate_for(&source)
            .is_err());
        for view in [View::Records, View::Conversation, View::Fresh] {
            let mut followed = ordinary_source_for(Agent::KimiCode);
            followed.view = view;
            assert!(followed.validate().is_err());
        }
        assert!(source.validate_managed().is_err());
        let hex = "2f 75 6e 64 6f 0d";
        assert_eq!(
            open(idle.clone()).keys("%1").unwrap(),
            format!("send-keys -t %1 -H {hex}")
        );
        if let Some(bytes) = bytes_received_by_a_real_pane(open(idle), 6) {
            assert_eq!(bytes, hex);
        }
    }

    #[test]
    fn rewind_confirm_wire_names_the_exact_chosen_prompt_before_dispatch() {
        let wire = serde_json::json!({"kind":"rewind","key":"confirm",
            "seen":recorded_tail(REWIND_TRANSCRIPT,4),
            "expected":"Reply with just the word BRAVO"});
        let input = serde_json::from_value::<Input>(wire).unwrap();
        assert!(input
            .validate_for(&ordinary_source_for(Agent::Codex))
            .is_ok());
        for (key, expected) in [("back", "BRAVO"), ("confirm", ""), ("confirm", "BRAVO\n")] {
            let input: Input = serde_json::from_value(serde_json::json!({
                "kind":"rewind","key":key,"seen":recorded_tail(REWIND_TRANSCRIPT,4),"expected":expected
            })).unwrap();
            assert!(input.validate().is_err());
        }
    }

    #[test]
    fn codex_rewind_does_not_confirm_plain_or_mismatched_selected_ink() {
        use lazysh_common::terminal_ink::{HostScreen, SCREEN_COLUMNS, SCREEN_ROWS};
        #[derive(Deserialize)]
        struct Captured {
            unselected: Vec<String>,
            selected: std::collections::HashMap<String, String>,
        }
        let fixture: Captured = serde_json::from_str(include_str!(
            "../../src/test/agentDialogs/codex-0.175.0-rewind-selected.json"
        ))
        .unwrap();
        let seen = HostScreen::parse(&fixture.unselected.join("\n")).rows;
        let expected = [
            "Reply with just the word BRAVO",
            "Reply with just the word CHARLIE",
        ];
        let mut earlier = fixture.unselected.clone();
        earlier[1] = fixture.selected["bravo"].clone();
        let mut latest = fixture.unselected.clone();
        latest[2] = fixture.selected["charlie"].clone();
        for (styled, selected) in [(&earlier, 0), (&latest, 1)] {
            assert_eq!(HostScreen::parse(&styled.join("\n")).rows, seen);
            assert!(rewind_selection_matches(styled, &seen, expected[selected]));
            assert!(!rewind_selection_matches(
                styled,
                &seen,
                expected[1 - selected]
            ));
        }
        let mut color_only = earlier.clone();
        color_only[1] = color_only[1].replace("[0;7m", "[0m\x1b[38;5;7m");
        let mut partial = earlier.clone();
        partial[1] = partial[1].replace("word BRAVO", "word \x1b[27mBRAVO");
        for styled in [&fixture.unselected, &color_only, &partial] {
            assert!(!rewind_selection_matches(styled, &seen, expected[0]));
        }
        // Even outside the four-row seen block, a duplicate, a second selection,
        // a clipped capture or a non-overlay tail makes identity ambiguous.
        for prefix in [
            fixture.unselected[1].clone(),
            "\x1b[7mcontinuation\x1b[0m".into(),
            "x".repeat(SCREEN_COLUMNS + 1),
        ] {
            let mut styled = earlier.clone();
            styled.insert(0, prefix);
            assert!(!rewind_selection_matches(&styled, &seen, expected[0]));
        }
        let mut too_tall = vec![String::new(); SCREEN_ROWS];
        too_tall.extend(earlier.iter().cloned());
        assert!(!rewind_selection_matches(&too_tall, &seen, expected[0]));
        let mut stale = earlier;
        stale.push("different editor".into());
        assert!(!rewind_selection_matches(&stale, &seen, expected[0]));
        assert!(!rewind_selection_matches(
            &latest,
            &seen,
            "Reply\nwith just the word CHARLIE"
        ));
    }

    #[test]
    fn rewind_cancel_wire_requires_the_exact_escape_back_footer() {
        let wire = |seen: Vec<String>| {
            serde_json::from_value::<Input>(serde_json::json!({
                "kind": "rewind", "key": "cancel", "seen": seen
            }))
        };
        let seen = recorded_tail(REWIND_TRANSCRIPT, 4);
        let mut current = REWIND_TRANSCRIPT
            .lines()
            .map(str::to_owned)
            .collect::<Vec<_>>();
        assert!(rewind_cancel_screen(&current, &seen));
        current.push("› Something else".into());
        assert!(!rewind_cancel_screen(&current, &seen));
        let cancel = wire(seen.clone()).unwrap();
        assert!(cancel
            .validate_for(&ordinary_source_for(Agent::Codex))
            .is_ok());
        assert_eq!(cancel.keys("%12").unwrap(), "send-keys -t %12 Escape");
        assert!(wire(recorded_tail(REWIND_HINT, 5))
            .unwrap()
            .validate()
            .is_err());
        let no_escape = seen
            .into_iter()
            .map(|row| row.replace(" · esc back", ""))
            .collect();
        assert!(wire(no_escape).unwrap().validate().is_err());
    }

    #[test]
    fn claude_restore_semantics_are_bound_to_the_conversation_and_never_generic_keys() {
        let seen = rewind_fixture_data::capture("code")
            .lines()
            .skip(1)
            .map(str::to_owned)
            .collect::<Vec<_>>();
        let action = Input::ClaudeRewind {
            key: ClaudeRewindAction::RestoreBoth,
            seen: seen.clone(),
            text: None,
        };
        let mut source = ordinary_source_for(Agent::Claude);
        source.view = View::Conversation;
        assert!(action.validate_for(&source).is_ok());
        assert!(!action.is_key_answer());
        assert_eq!(action.keys("%1").unwrap(), "send-keys -t %1 Enter");
        assert!(Input::Pick {
            rows: 0,
            enter: true,
            space: false,
            across: false,
            seen
        }
        .validate_for(&source)
        .is_err());
        source.agent = Agent::Codex;
        assert!(action.validate_for(&source).is_err());
        assert!(action.validate_for(&dialog_source(Agent::Claude)).is_err());
    }

    #[test]
    fn a_summary_context_is_one_short_line_pasted_only_into_an_empty_field() {
        let seen = rewind_fixture_data::summary_capture("from")
            .lines()
            .skip(1)
            .map(str::to_owned)
            .collect::<Vec<_>>();
        let mut source = ordinary_source_for(Agent::Claude);
        source.view = View::Conversation;
        let context = |key, text: Option<&str>| {
            Input::ClaudeRewind {
                key,
                seen: seen.clone(),
                text: text.map(str::to_owned),
            }
            .validate_for(&source)
        };
        use ClaudeRewindAction::{Context, Summarize};
        assert!(context(Context, Some("1 keep the parser tests")).is_ok());
        assert!(context(Summarize, None).is_ok());
        for bad in [
            None,
            Some(""),
            Some(" padded"),
            Some("two\nlines"),
            Some("x".repeat(81).as_str()),
        ] {
            assert!(context(Context, bad).is_err(), "{bad:?}");
        }
        assert!(context(Summarize, Some("never with Enter")).is_err());
        let pasted = Input::ClaudeRewind {
            key: Context,
            seen: seen.clone(),
            text: Some("keep".into()),
        };
        assert_eq!(pasted.claude_context(), Some("keep"));
        assert!(pasted.keys("%1").is_err());
        // Unlike the mirrored draft, even one printable line needs the paste proof: typed, a digit picks a row.
        assert!(pasted.needs_bracket_proof(false));
    }

    #[test]
    fn claude_rewind_has_only_escape_and_up_and_never_accepts_the_restore_screen() {
        let confirm = include_str!("../../src/test/agentDialogs/rewind-confirm.txt");
        for key in [RewindKey::ClaudeOpen, RewindKey::ClaudeBack] {
            let input = rewind(key);
            assert!(input
                .validate_for(&ordinary_source_for(Agent::Claude))
                .is_ok());
            assert!(input
                .validate_for(&ordinary_source_for(Agent::Codex))
                .is_err());
            assert!(input.validate_for(&dialog_source(Agent::Claude)).is_err());
            let Input::Rewind { seen, .. } = input else {
                unreachable!()
            };
            assert!(!shows_once(
                &confirm.lines().map(str::to_owned).collect::<Vec<_>>(),
                &seen
            ));
            assert!(Input::Rewind {
                key,
                expected: None,
                seen: recorded_tail(confirm, 8)
            }
            .validate()
            .is_err());
        }
        assert!(serde_json::from_str::<Input>(
            r#"{"kind":"rewind","key":"claude_confirm","seen":["Rewind"]}"#
        )
        .is_err());
    }

    /// The pane is compared with the rows of the recorded screen the key was read from: the same screen takes the key, the transcript with a prompt changed or gone does not.
    #[test]
    fn a_rewind_key_is_pressed_only_while_the_pane_shows_the_recorded_screen_once() {
        let rows = |text: &str| text.lines().map(str::to_owned).collect::<Vec<_>>();
        let Input::Rewind { seen, .. } = rewind(RewindKey::Back) else {
            unreachable!()
        };
        assert!(shows_once(&rows(REWIND_TRANSCRIPT), &seen));
        assert!(!shows_once(&rows(REWIND_HINT), &seen));
        let moved = REWIND_TRANSCRIPT.replace("• charlie", "• delta");
        assert!(!shows_once(&rows(&moved), &seen));
        let Input::Rewind { seen, .. } = rewind(RewindKey::Open) else {
            unreachable!()
        };
        assert!(shows_once(&rows(REWIND_HINT), &seen));
        assert!(!shows_once(&rows(REWIND_TRANSCRIPT), &seen));
    }

    /// The recorded keys, by name and as the exact bytes a real private tmux pane receives.
    #[test]
    fn rewind_reaches_a_real_pane_as_only_the_recorded_keys() {
        for (key, names, bytes) in [
            (RewindKey::Open, "Escape", "1b"),
            (RewindKey::Back, "Left", "1b 5b 44"),
            (RewindKey::Confirm, "Enter", "0d"),
            (RewindKey::Cancel, "Escape", "1b"),
            (RewindKey::ClaudeOpen, "Escape", "1b"),
            (RewindKey::ClaudeBack, "Up", "1b 5b 41"),
        ] {
            let input = rewind(key);
            assert_eq!(input.dialog_keys(), [names]);
            assert_eq!(
                input.keys("%12").unwrap(),
                format!("send-keys -t %12 {names}")
            );
            // tmux sends a lone Escape byte only after its escape-time; a program reading raw input gets exactly the key's bytes.
            if let Some(received) = bytes_received_by_a_real_pane(input, bytes.split(' ').count()) {
                assert_eq!(received, bytes, "{key:?}");
            }
        }
    }

    /// Arrows, then Enter only when asked, and nothing else: the keys a person presses to choose a row of a list dialog.
    #[test]
    fn pick_reaches_a_real_pane_as_arrows_then_enter() {
        if let Some(received) = bytes_received_by_a_real_pane(pick(2, true), 7) {
            assert_eq!(received, "1b 5b 42 1b 5b 42 0d");
        }
        if let Some(received) = bytes_received_by_a_real_pane(pick(-1, false), 3) {
            assert_eq!(received, "1b 5b 41");
        }
    }

    #[test]
    fn paste_routing_covers_opencode_and_codex_prompts_status_and_long_prompts() {
        let short = Input::Send {
            text: "hello".into(),
        };
        let long = Input::SendLong {
            text: "x".repeat(5000),
        };
        for agent in [Agent::Claude, Agent::GrokAcp] {
            assert_eq!(
                pasted(&agent, &short),
                None,
                "{agent:?} types a short prompt"
            );
            assert_eq!(pasted(&agent, &long).map(str::len), Some(5000));
        }
        let status = Input::Send {
            text: "/status ".into(),
        };
        assert_eq!(pasted(&Agent::Codex, &status), Some("/status"));
        assert_eq!(pasted(&Agent::Claude, &status), None);
        // Codex keeps the Enter typed with a line as a new line (#4536), so its prompts are pasted.
        assert_eq!(pasted(&Agent::Codex, &short), Some("hello"));
        assert_eq!(pasted(&Agent::Codex, &long).map(str::len), Some(5000));
        assert_eq!(pasted(&Agent::Opencode, &short), Some("hello"));
        assert_eq!(pasted(&Agent::Opencode, &long).map(str::len), Some(5000));
        // Keys other than prompts stay keys for every agent.
        for input in [Input::RequestStop, Input::Select { option: 1, of: 2 }] {
            assert_eq!(pasted(&Agent::Opencode, &input), None);
        }
    }

    #[test]
    fn a_long_prompt_is_bounded_chunked_and_has_no_key_form() {
        let at = |len: usize| Input::SendLong {
            text: "x".repeat(len),
        };
        for len in [4097, 4098, LONG_MAX] {
            assert!(at(len).validate().is_ok(), "{len}");
        }
        // Up to 4096 bytes `send` is the kind; past the bound nothing is sent, never a part of it.
        for len in [0, 1, 4096, LONG_MAX + 1] {
            assert!(at(len).validate().is_err(), "{len}");
        }
        assert!(Input::Send {
            text: "x".repeat(4097)
        }
        .validate()
        .is_err());
        for text in ["a\rb", "a\u{1b}b", "a\0b", "a\u{2028}b"] {
            assert!(Input::SendLong {
                text: format!("{}{text}", "x".repeat(5000))
            }
            .validate()
            .is_err());
        }
        assert!(at(5000).keys("%12").is_err());
        assert_eq!(at(5000).long_text().map(str::len), Some(5000));
        assert!(Input::Send { text: "hi".into() }.long_text().is_none());
        assert!(
            serde_json::from_str::<Input>(r#"{"kind":"send_long","text":"a","chunk":9}"#).is_err()
        );
        // Every command that carries payload stays one ASCII line below the 32 KiB command bound, even with the
        // longest guard the format condition can reach, and only the later chunks append.
        let guard = "g".repeat(2000);
        let hard = "\u{ff}".repeat(2048);
        let first = append_command(
            &guard,
            "lazysh-owned",
            &hard.as_bytes()[..CHUNK],
            "OWNED_MARKER",
            false,
        )
        .unwrap();
        let next = append_command(
            &guard,
            "lazysh-owned",
            &hard.as_bytes()[..CHUNK],
            "OWNED_MARKER",
            true,
        )
        .unwrap();
        assert!(first.len() < 32 * 1024 && next.len() < 32 * 1024 && first.is_ascii());
        assert!(first.contains("set-buffer -b lazysh-owned --") && !first.contains("-a"));
        assert!(
            next.contains("set-buffer -a -b lazysh-owned --")
                && next.contains("delete-buffer -b lazysh-owned")
        );
        assert!(!first.contains("delete-buffer"));
        assert_eq!(first.matches(&guard).count(), 1);
        assert!(
            append_command(&guard, "lazysh-owned", &[0xff; 9000], "OWNED_MARKER", true).is_err()
        );
    }
    #[test]
    fn insert_paste_has_no_submit_step() {
        let command = paste_stage(
            "original-context",
            "%12",
            "lazysh-owned",
            "OWNED_MARKER",
            false,
        );
        assert!(command.contains("paste-buffer -p -r -d -b lazysh-owned -t '%12'"));
        assert!(command.contains("OWNED_MARKER:ok"));
        assert!(command.contains("OWNED_MARKER:gone"));
        assert!(!command.contains("send-keys"));
    }

    #[test]
    fn only_a_draft_with_a_break_or_a_tab_needs_bracketed_paste_proof() {
        let insert = |text: &str| Input::Insert { text: text.into() };
        assert!(!insert("left at once").needs_bracket_proof(false));
        assert!(insert("two\nlines").needs_bracket_proof(false));
        assert!(insert("a\ttab").needs_bracket_proof(false));
        assert!(insert("left at once").needs_bracket_proof(true));
        let clear = |paste| Input::Clear {
            lines: 1,
            end: true,
            paste,
        };
        assert!(clear(true).needs_bracket_proof(false));
        assert!(!clear(false).needs_bracket_proof(false));
    }

    #[test]
    fn input_guard_names_the_program_only_when_asked_and_a_mirrored_prompt_never_does() {
        let identity = Identity::from_pty(4242, std::path::Path::new("/dev/pts/7")).unwrap();
        let guard = |program| input_guard(&identity, "$1", "@2", "%3", false, None, program, None);
        assert!(guard(Some("codex")).contains("#{==:#{pane_current_command},codex}"));
        assert!(!guard(None).contains("pane_current_command"));
        let caret = VirtualCaret {
            x: 1,
            y: 2,
            width: 80,
            height: 24,
        };
        let mirrored = input_guard_for(
            &identity,
            "$1",
            "@2",
            "%3",
            false,
            Some(caret),
            Some("claude"),
            None,
        );
        assert_eq!(mirrored.matches("pane_current_command").count(), 1);
        assert!(mirrored.contains("#{==:#{pane_current_command},claude}"));
    }

    #[test]
    fn multiline_paste_is_one_bounded_octal_line_with_three_context_guards() {
        let text = "é\n\t; '$#{pane_id}\\ 界";
        let input = Input::Send { text: text.into() };
        input.validate().unwrap();
        assert_eq!(input.paste_text(), Some(text));
        let command = paste_command(
            "original-context",
            "%12",
            text,
            "lazysh-owned",
            "OWNED_MARKER",
        )
        .unwrap();
        assert!(command.is_ascii());
        assert!(!command.contains(['\n', '\r', '\t']));
        assert!(command.contains("\\303\\251\\012\\011\\073"));
        assert!(!command.contains("#{pane_id}"));
        assert_eq!(command.matches("original-context").count(), 3);
        assert_eq!(command.matches("send-keys -t '%12' -H 0d").count(), 1);
        assert!(command.contains("paste-buffer -p -r -d -b lazysh-owned -t '%12';"));
        assert!(command.contains("set-buffer -b lazysh-owned -- "));
        assert!(command.contains("delete-buffer -b lazysh-owned"));
        assert!(super::marked_rows(&["OWNED_MARKER:partial".into()], "OWNED_MARKER").is_err());
        let maximum = format!("{}\n", "x".repeat(4095));
        assert!(Input::Send {
            text: maximum.clone()
        }
        .validate()
        .is_ok());
        assert!(
            paste_command(
                "bounded-guard",
                "%12",
                &maximum,
                "lazysh-owned",
                "OWNED_MARKER"
            )
            .unwrap()
            .len()
                < 32 * 1024
        );
        assert!(paste_command(
            &"g".repeat(11000),
            "%12",
            "one\ntwo",
            "lazysh-owned",
            "OWNED_MARKER"
        )
        .is_err());
        assert!(Input::Send {
            text: maximum + "x"
        }
        .validate()
        .is_err());
    }
    #[test]
    fn every_native_reader_has_a_closed_records_context() {
        for &agent in READER_FIXTURE_IDS {
            let mut value = serde_json::json!({"agent":agent,"path":"/owned/界 ","view":"records","inlineImages":false});
            if matches!(agent, "hermes" | "opencode" | "crush" | "openclaw") {
                value["transcriptSessionId"] = "literal-session".into();
            }
            let source: Source =
                serde_json::from_value(value).unwrap_or_else(|error| panic!("{agent}: {error}"));
            source.validate().unwrap();
        }
    }

    #[test]
    fn source_options_and_selector_presence_are_closed() {
        for &agent in READER_FIXTURE_IDS {
            for view in ["records", "conversation"] {
                for images in [false, true] {
                    let mut value = serde_json::json!({"agent":agent,"path":"/owned/界 ","view":view,"inlineImages":images});
                    if matches!(agent, "hermes" | "opencode" | "crush" | "openclaw") {
                        value["transcriptSessionId"] = "literal-session".into();
                    }
                    let source: Source = serde_json::from_value(value.clone()).unwrap();
                    let expected = (view == "records"
                        || matches!(
                            agent,
                            "claude" | "grok-acp" | "opencode" | "codex" | "gemini"
                        ))
                        && (!images
                            || agent == "claude"
                            || (view == "records" && matches!(agent, "codex" | "grok-acp")));
                    assert_eq!(
                        source.validate().is_ok(),
                        expected,
                        "{agent}/{view}/{images}"
                    );
                    value["transcriptSessionId"] = serde_json::Value::Null;
                    assert!(serde_json::from_value::<Source>(value).is_err());
                }
            }
            let mut context = serde_json::json!({"agent":agent,"path":"/owned","view":"records","inlineImages":false});
            let database = matches!(agent, "hermes" | "opencode" | "crush" | "openclaw");
            assert_eq!(
                serde_json::from_value::<Source>(context.clone())
                    .unwrap()
                    .validate()
                    .is_ok(),
                !database
            );
            context["transcriptSessionId"] = "selector".into();
            assert_eq!(
                serde_json::from_value::<Source>(context.clone())
                    .unwrap()
                    .validate()
                    .is_ok(),
                database
            );
            if database {
                for selector in [
                    "".into(),
                    "x".repeat(257),
                    "😀".repeat(65),
                    "id\n".into(),
                    "\u{85}".into(),
                ] {
                    context["transcriptSessionId"] = selector.into();
                    assert!(serde_json::from_value::<Source>(context.clone())
                        .unwrap()
                        .validate()
                        .is_err());
                }
                for selector in [
                    "  literal $t(id) 界  ".into(),
                    "x".repeat(256),
                    "😀".repeat(64),
                ] {
                    context["transcriptSessionId"] = selector.clone().into();
                    let source: Source = serde_json::from_value(context.clone()).unwrap();
                    source.validate().unwrap();
                    assert_eq!(
                        source.transcript_session_id.as_deref(),
                        Some(selector.as_str())
                    );
                }
                let mut other = serde_json::from_value::<Source>(context.clone()).unwrap();
                other.transcript_session_id = Some("another-session".into());
                assert!(other != serde_json::from_value::<Source>(context).unwrap());
            }
        }
        for agent in ["qwen", "future", "constructor", "qoder_ide"] {
            assert!(serde_json::from_value::<Source>(serde_json::json!({"agent":agent,"path":"/owned","view":"records","inlineImages":false})).is_err());
        }
    }

    #[test]
    fn legacy_claude_context_preserves_the_original_four_fields_and_literal_path() {
        let value = serde_json::json!({"agent":"claude","path":"/owned/界 ","view":"conversation","inlineImages":false});
        let source: Source = serde_json::from_value(value.clone()).unwrap();
        source.validate().unwrap();
        assert_eq!(source.path, "/owned/界 ");
        for (field, replacement) in [("agent", "future"), ("view", "active_branch")] {
            let mut bad = value.clone();
            bad[field] = replacement.into();
            assert!(serde_json::from_value::<Source>(bad).is_err());
        }
        for path in [String::new(), "a".repeat(4097), "/owned/\n".into()] {
            let mut bad = source.clone();
            bad.path = path;
            assert!(bad.validate().is_err());
        }
    }
    #[tokio::test]
    async fn pending_input_permit_survives_a_closed_waiter_and_binding_clone() {
        let access = crate::app_lock::AccessState::disabled();
        let lease = access.lease(None).unwrap();
        let (requests, mut rx) = mpsc::channel(4);
        let binding = Binding {
            requests,
            input_busy: Arc::default(),
        };
        let first = binding.clone();
        let owner = lease.clone();
        let action = || Action::Input {
            receipt: "fixture".into(),
            source: ordinary_source(),
            operation: 1,
            input: Input::RequestStop,
        };
        let input = action();
        let pending = tokio::spawn(async move {
            let (_sender, mut cancel) = watch::channel(false);
            first.chat_call(&owner, &mut cancel, input).await
        });
        let request = rx.recv().await.unwrap();
        pending.abort();
        let _ = pending.await;
        let (_sender, mut cancel) = watch::channel(false);
        assert!(binding
            .chat_call(&lease, &mut cancel, action())
            .await
            .is_err());
        assert!(matches!(
            rx.try_recv(),
            Err(mpsc::error::TryRecvError::Empty)
        ));
        // Dropping the owned work, not the waiting frontend future, releases it.
        drop(request);
        assert!(!binding.input_busy.load(Ordering::SeqCst));
    }
    #[tokio::test]
    async fn unsupported_input_is_rejected_before_native_session_lookup() {
        use tauri::Manager;
        let dir = tempfile::tempdir().unwrap();
        let app = tauri::test::mock_app();
        app.manage(AppState::new(dir.path().join("config")).unwrap());
        app.manage(crate::local::LocalState::default());
        let lease = crate::app_lock::AccessState::disabled()
            .lease(None)
            .unwrap();
        for text in ["\r".into(), "x".repeat(4097), "\u{2028}".into()] {
            let action = Action::Input {
                receipt: "00000000-0000-4000-8000-000000000001".into(),
                source: ordinary_source(),
                operation: 1,
                input: Input::Send { text },
            };
            let error = match tmux_chat(
                lease.clone(),
                app.state(),
                app.state(),
                "absent".into(),
                action,
            )
            .await
            {
                Ok(_) => panic!("unsupported input was admitted"),
                Err(error) => error,
            }
            .into_inner()
            .unwrap();
            assert_eq!(error.kind(), "tmux_chat_invalid");
        }
    }
}
