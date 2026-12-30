// Copyright 2026 lazysh contributors. SPDX-License-Identifier: Apache-2.0
//! Proposed optional protocol, not a stock Herdr API. Secret-bearing values
//! use redacted Debug; errors contain finite codes only.

use super::claude_rewind::{self, ClaudeRewindAction};
use super::codex_async_question::{
    async_editable_editor, async_editor_accepts_edit, async_editor_text_fits,
    async_editor_text_requires_proof, async_navigation_seen, async_other_editor, async_queue_seen,
    async_text_draft_seen, async_text_seen, without_queue_countdown, AsyncOtherCaret,
};
use super::codex_blocking_question::{
    blocking_question_move_seen, blocking_question_navigate_seen, blocking_question_seen,
    blocking_question_submit_seen, blocking_question_tail_complete, blocking_question_toggle_seen,
    BlockingQuestion,
};
use std::io;

use serde::{Deserialize, Serialize};

pub(crate) const CAPABILITY: &str = "lazysh.guarded-input.v1";
pub(crate) const MAX_ENVELOPE: usize = 32 * 1024;
pub(crate) const MAX_TEXT: usize = 4096;
pub(crate) const MAX_OPERATION: u64 = (1_u64 << 53) - 1;
pub(crate) const MAX_BINDINGS: usize = 64;
pub(crate) const REGISTER_TTL: std::time::Duration = std::time::Duration::from_secs(30);
pub(crate) const BINDING_TTL: std::time::Duration = std::time::Duration::from_secs(60);
pub(crate) const CHALLENGE_TTL: std::time::Duration = std::time::Duration::from_secs(2);

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(try_from = "String")]
pub struct Secret(String);

impl Secret {
    pub(crate) fn generate() -> io::Result<Self> {
        let mut bytes = [0_u8; 32];
        getrandom::fill(&mut bytes).map_err(|_| io::Error::other("guard_unavailable"))?;
        let mut encoded = String::with_capacity(64);
        for byte in bytes {
            use std::fmt::Write;
            // String formatting cannot fail.
            let _ = write!(encoded, "{byte:02x}");
        }
        Ok(Self(encoded))
    }
}

impl TryFrom<String> for Secret {
    type Error = &'static str;
    fn try_from(value: String) -> Result<Self, Self::Error> {
        canonical_digest(&value)
            .then_some(Self(value))
            .ok_or("guard_invalid")
    }
}

#[path = "../common/src/hex_digest.rs"]
mod hex_digest;
pub(crate) use hex_digest::valid_sha256 as canonical_digest;

/// An exact prompt digest is receipt evidence, not a credential and not log text.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(try_from = "String")]
pub struct PromptDigest(String);
impl TryFrom<String> for PromptDigest {
    type Error = &'static str;
    fn try_from(value: String) -> Result<Self, Self::Error> {
        canonical_digest(&value)
            .then_some(Self(value))
            .ok_or("guard_invalid")
    }
}

/// A dialog-only preparation names the expected program, never a transcript or user-supplied PID.
#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum DialogAgent {
    Claude,
    Codex,
}

/// The live agent process in the pane's foreground job (kind, group, PID, start token).
pub(crate) type DialogProcess = (DialogAgent, u32, u32, u64);

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Target {
    pub(crate) workspace: String,
    pub(crate) tab: String,
    pub(crate) pane: String,
    pub(crate) terminal: String,
    pub(crate) runtime_generation: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) dialog_process: Option<DialogProcess>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) prompt_process: Option<DialogProcess>,
    pub(crate) viewport: Viewport,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Viewport {
    pub(crate) x: u16,
    pub(crate) y: u16,
    pub(crate) width: u16,
    pub(crate) height: u16,
}

#[path = "../common/src/guarded_target.rs"]
mod guarded_target;

impl Target {
    pub(crate) fn valid(&self) -> bool {
        guarded_target::valid_guarded_target(
            [&self.workspace, &self.tab, &self.pane, &self.terminal],
            self.runtime_generation,
            self.viewport.width,
            self.viewport.height,
        ) && guarded_target::valid_guarded_process(
            self.dialog_process.as_ref(),
            self.prompt_process.as_ref(),
            |_| true,
        )
    }
}

/// Features of this running guarded server, proven through the attachment owner.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct GuardCapabilities {
    pub pick_space: bool,
    pub async_questions: bool,
    pub advanced_async_questions: bool,
}
impl GuardCapabilities {
    pub(crate) const CURRENT: Self = Self {
        pick_space: true,
        async_questions: true,
        advanced_async_questions: true,
    };
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum OtherEditKey {
    End,
    Clear,
    Submit,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum RejectedCodexPhase {
    Start,
    Clear,
    Verify,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum RejectedCodexProgress {
    Pending,
    Ended,
    Cleared,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct RejectedCodexRecovery {
    pub(crate) phase: RejectedCodexPhase,
    pub(crate) seen: Vec<String>,
    pub(crate) provided: usize,
    pub(crate) x: usize,
    pub(crate) y: usize,
    pub(crate) width: usize,
}
#[derive(Clone, PartialEq, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct RejectedCodexObservation {
    pub(crate) seen: Vec<String>,
    pub(crate) provided: usize,
    pub(crate) x: usize,
    pub(crate) y: usize,
    pub(crate) width: usize,
}

fn valid_rejected_codex_observation(
    seen: &[String],
    provided: usize,
    x: usize,
    y: usize,
    width: usize,
) -> bool {
    provided > 0
        && (2..width).contains(&x)
        && width <= super::terminal_ink::SCREEN_COLUMNS
        && y < seen.len()
        && bounded_seen(seen)
}

impl RejectedCodexObservation {
    pub(crate) fn valid(&self) -> bool {
        valid_rejected_codex_observation(&self.seen, self.provided, self.x, self.y, self.width)
    }
}

impl RejectedCodexRecovery {
    fn valid(&self) -> bool {
        valid_rejected_codex_observation(&self.seen, self.provided, self.x, self.y, self.width)
    }

    pub(crate) fn same_editor(&self, other: &Self) -> bool {
        self.provided == other.provided
            && self.x == other.x
            && self.y == other.y
            && self.width == other.width
            && self.seen == other.seen
    }
}

#[derive(Clone, PartialEq, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Input {
    Send {
        text: String,
    },
    Insert {
        text: String,
    },
    /// Managed-only bytes held under the original bound receipt; no PTY input.
    StagePrompt {
        agent: DialogAgent,
        text: String,
        start: bool,
        last: bool,
    },
    /// The sole text submission after the host proves this normal empty editor.
    CommitPrompt {
        seen: Vec<String>,
    },
    /// Drop the owned stage without touching the editor.
    CancelPrompt {},
    /// Discard only a confirmed opaque Codex editor on its original staged receipt.
    RejectedCodexRecovery(RejectedCodexRecovery),
    RequestStop,
    /// One option of a numbered dialog: its digit alone, no Enter.
    Select {
        option: u8,
        of: u8,
    },
    /// Confirms a multi-select list of `of` options: the Submit row follows "Type something".
    Submit {
        of: u8,
    },
    /// Moves the highlight on the current dialog. Horizontal movement is limited to Codex status tabs.
    Pick {
        rows: i8,
        enter: bool,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        space: bool,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        across: bool,
        seen: Vec<String>,
    },
    /// One modified arrow in Codex's collapsed asynchronous question stack.
    OpenAsyncQuestion {
        seen: Vec<String>,
    },
    /// One line into an empty asynchronous free-text question, without Enter.
    TypeAsyncQuestion {
        text: String,
        seen: Vec<String>,
    },
    /// Modified arrow in an expanded Codex question.
    NavigateAsyncQuestion {
        next: bool,
        seen: Vec<String>,
    },
    /// Skip an expanded Codex question.
    SkipAsyncQuestion {
        seen: Vec<String>,
    },
    /// Clear an already edited free-text async question.
    ClearAsyncQuestion {
        seen: Vec<String>,
    },
    EditAsyncOther {
        key: OtherEditKey,
        seen: Vec<String>,
    },
    /// A bounded move or submit of a single blocking Codex question.
    PickBlockingQuestion {
        rows: i8,
        enter: bool,
        seen: Vec<String>,
    },
    /// One unmodified arrow to the exact advertised neighboring question.
    NavigateBlockingQuestion {
        next: bool,
        seen: Vec<String>,
    },
    /// Open or clear the blocking question's own notes field.
    ToggleBlockingNotes {
        seen: Vec<String>,
    },
    /// Literal text in an empty blocking notes field, never Enter.
    TypeBlockingNotes {
        text: String,
        seen: Vec<String>,
    },
    /// One key of Claude Code's rewind, written only while the pane's screen and caret prove the row it was read from.
    ClaudeRewind {
        #[schemars(with = "String")]
        key: ClaudeRewindAction,
        seen: Vec<String>,
    },
    /// Escape, written only while the screen shows `seen` once.
    Dismiss {
        seen: Vec<String>,
    },
    /// One line and Enter into Codex's first-run API key box. The line is the secret: no `Debug`, error or log holds it.
    TypeSecret {
        text: String,
        seen: Vec<String>,
    },
}

/// A key of a dialog answer. The runtime encodes it for the terminal modes the pane has now.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum DialogKey {
    Digit(u8),
    Up,
    Down,
    Enter,
    Space,
    Tab,
    Left,
    Right,
    ShiftLeft,
    ShiftRight,
    SkipQuestion,
    ClearQuestion,
    EndOther,
}

const PICK_ROWS: i8 = 30;
const SEEN_ROWS: usize = 100;
const SEEN_ROW_BYTES: usize = 2000;
const SEEN_BYTES: usize = 16 * 1024;
const SEEN_TEXT_ROWS: usize = 3;

fn bounded_seen(seen: &[String]) -> bool {
    let bytes = seen.iter().map(String::len).sum::<usize>();
    let printable =
        |row: &String| row.len() <= SEEN_ROW_BYTES && !row.chars().any(char::is_control);
    seen.len() <= SEEN_ROWS && bytes <= SEEN_BYTES && seen.iter().all(printable)
}

/// A typed answer: one bounded line without control characters.
fn one_line(text: &str) -> bool {
    (1..=1000).contains(&text.len())
        && !text
            .chars()
            .any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}'))
}

/// A dialog block the screen can be compared with: bounded, printable, starting and ending on text, and long enough to name one dialog.
fn seen_valid(seen: &[String]) -> bool {
    let has_text = |row: &&String| !row.trim().is_empty();
    bounded_seen(seen)
        && seen.iter().filter(has_text).count() >= SEEN_TEXT_ROWS
        && seen.first().is_some_and(|row| !row.trim().is_empty())
        && seen.last().is_some_and(|row| !row.trim().is_empty())
}

/// The panel's title row: its version, or the copy result Codex shows in its place (alone on the row at a narrow width).
fn status_title(row: &str) -> bool {
    const COPIED: &str = "Sent Whole status · try pasting";
    let Some(row) = row.strip_prefix("  ") else {
        return false;
    };
    if row == COPIED {
        return true;
    }
    let Some(result) = row.strip_prefix(">_ Session status ").map(str::trim) else {
        return false;
    };
    result == COPIED
        || result.strip_prefix('v').is_some_and(|version| {
            version.split('.').count() == 3
                && version.split('.').all(|part| part.parse::<u16>().is_ok())
        })
}

fn status_tab_move(seen: &[String], rows: i8) -> bool {
    if !status_title(&seen[0]) {
        return false;
    }
    let Some(tabs) = seen.iter().skip(1).find(|row| !row.is_empty()) else {
        return false;
    };
    if !matches!(
        tabs.split_whitespace().collect::<Vec<_>>().as_slice(),
        ["Overview", "Configuration", "Session" | "›"] | ["‹", "Configuration", "Session"]
    ) || !matches!(
        seen.last().map(String::as_str),
        Some(
            "  ←/→ tabs · ↑/↓/j/k select · c copy all · u usage settings · esc close"
                | "  ←→  ↑/↓/j/k  c all  u usage  esc"
                // A custom `model_provider` offers no usage settings.
                | "  ←/→ tabs · ↑/↓/j/k select · c copy all · esc close"
                | "  ←→  ↑/↓/j/k  c all  esc"
        )
    ) {
        return false;
    }
    let has = |label: &str| seen.iter().any(|row| row.starts_with(label));
    let current = match (
        has("  Token usage:") && has("  Limits:"),
        has("  Permissions:") && has("  Directory:"),
        has("  Session:") && (has("  Account:") || has("  Collaboration mode:")),
    ) {
        (true, false, false) => 0,
        (false, true, false) => 1,
        (false, false, true) => 2,
        _ => return false,
    };
    rows != 0 && (0..=2).contains(&(current + i16::from(rows)))
}

/// Claude Code's Settings card (`/status`, `/config`, `/usage`): its tab strip, wrapped onto a second row when narrow, heads the
/// block. Left and Right move one tab, and the screen must still show the block at the end of the pane.
fn claude_settings_move(seen: &[String], rows: i8) -> bool {
    let tabs: Vec<_> = seen[0].split_whitespace().collect();
    matches!(rows, -1 | 1)
        && matches!(
            tabs.as_slice(),
            ["Settings", "Status", "Config", "Usage"]
                | ["Settings", "Status", "Config", "Usage", "Stats"]
        )
}

impl Input {
    /// A fresh receipt can dismiss the exact Codex startup update, answer folder trust or pick
    /// the recorded Claude first-run theme.
    pub(crate) fn fresh_dialog_action(&self, agent: DialogAgent) -> bool {
        (agent == DialogAgent::Codex
            && matches!(self, Self::Dismiss { seen } if fresh_codex_update(seen)))
            || self.fresh_trust_action(agent)
            || (agent == DialogAgent::Codex && self.fresh_codex_signin())
            || (agent == DialogAgent::Claude && self.fresh_claude_theme())
    }

    /// Codex's first-run sign-in: a move or Enter on one of its two recorded method lists, Escape where the page offers it,
    /// and the typed line only into the API key box.
    fn fresh_codex_signin(&self) -> bool {
        let Some(seen) = self.seen() else {
            return false;
        };
        let rows = dialog_content_rows(seen);
        if !rows
            .first()
            .is_some_and(|row| row.starts_with("Welcome to Codex,"))
        {
            return false;
        }
        let key_box = rows.iter().any(|row| row.starts_with("╭API key"));
        match self {
            Self::TypeSecret { .. } => key_box,
            Self::Dismiss { .. } => {
                key_box
                    || (codex_signin_list(&rows).is_some()
                        && rows.last() == Some(&"Press esc to go back"))
            }
            Self::Pick {
                rows: steps,
                enter,
                space: false,
                across: false,
                ..
            } => codex_signin_list(&rows).is_some_and(|(highlighted, count)| {
                if *enter {
                    *steps == 0
                } else {
                    *steps != 0
                        && highlighted
                            .checked_add_signed(isize::from(*steps))
                            .is_some_and(|next| next < count)
                }
            }),
            _ => false,
        }
    }

    fn fresh_claude_theme(&self) -> bool {
        let Self::Pick {
            rows: steps,
            enter,
            space: false,
            across: false,
            seen,
        } = self
        else {
            return false;
        };
        let labels = [
            "Auto (match terminal)",
            "Dark mode",
            "Light mode",
            "Dark mode (colorblind-friendly)",
            "Light mode (colorblind-friendly)",
            "Dark mode (ANSI colors only)",
            "Light mode (ANSI colors only)",
        ];
        let rows: Vec<_> = seen
            .iter()
            .map(|row| row.trim())
            .filter(|row| !row.is_empty())
            .collect();
        let Some(start) = rows.len().checked_sub(labels.len()) else {
            return false;
        };
        let Some((&"To change this later, run /theme", heading)) = rows[..start].split_last()
        else {
            return false;
        };
        if heading.join(" ") != "Choose the text style that looks best with your terminal" {
            return false;
        }
        let mut highlighted = None;
        let mut saved = 0;
        for (index, (row, label)) in rows[start..].iter().zip(labels).enumerate() {
            let mut text = *row;
            if let Some(rest) = text.strip_prefix("❯ ") {
                if highlighted.replace(index).is_some() {
                    return false;
                }
                text = rest.trim_start();
            }
            if let Some(rest) = text.strip_prefix("✔ ") {
                saved += 1;
                text = rest;
            }
            if text != label {
                return false;
            }
        }
        saved == 1
            && highlighted.is_some_and(|index| {
                if *enter {
                    *steps == 0
                } else {
                    *steps != 0
                        && index
                            .checked_add_signed(isize::from(*steps))
                            .is_some_and(|next| next < labels.len())
                }
            })
    }

    /// A fresh dialog receipt can only move between or activate the two recorded trust choices.
    pub(crate) fn fresh_trust_action(&self, agent: DialogAgent) -> bool {
        let Some(seen) = self.seen() else {
            return false;
        };
        let rows = dialog_content_rows(seen);
        // Each recorded wording: (title, footer, a row the warning starts with).
        let (wordings, wanted_first, wanted_second, marker): (&[(&str, &str, &str)], _, _, _) =
            match agent {
                DialogAgent::Claude => (
                    &[
                        (
                            "Accessing workspace:",
                            "Enter to confirm · Esc to cancel",
                            "Quick safety check:",
                        ),
                        // 2.1.354
                        (
                            "Trust this folder?",
                            "enter to confirm · esc to cancel",
                            "Files here can run code without asking.",
                        ),
                    ],
                    "No, exit",
                    "Yes, I trust this folder",
                    '❯',
                ),
                DialogAgent::Codex => (
                    &[(
                        "Folder access",
                        "enter continue · esc back · ^c quit",
                        "Trust this folder?",
                    )],
                    "1. Trust and continue",
                    "2. Back to Agent Command Center",
                    '›',
                ),
            };
        // A pane narrower than the footer draws it on two rows.
        let Some((above, footer)) = (1..=2).find_map(|count| {
            let (above, footer) = rows.split_at(rows.len().checked_sub(count)?);
            let footer = footer.join(" ");
            let known = wordings.iter().any(|wording| wording.1 == footer);
            known.then_some((above, footer))
        }) else {
            return false;
        };
        let [title, body @ .., first, second] = above else {
            return false;
        };
        if !wordings
            .iter()
            .any(|(wanted_title, wanted_footer, prefix)| {
                title == wanted_title
                    && footer == *wanted_footer
                    && body.iter().any(|row| row.starts_with(prefix))
            })
            || body.iter().any(|row| row.starts_with(marker))
        {
            return false;
        }
        let marked = |row: &str| row.starts_with(marker);
        let label = |row: &str, expected: &str| {
            row.strip_prefix(marker).unwrap_or(row).trim_start() == expected
        };
        if !label(first, wanted_first)
            || !label(second, wanted_second)
            || marked(first) == marked(second)
        {
            return false;
        }
        match self {
            Self::Pick {
                rows: 0,
                enter: true,
                space: false,
                across: false,
                ..
            }
            | Self::Dismiss { .. } => true,
            Self::Pick {
                rows,
                enter: false,
                space: false,
                across: false,
                ..
            } => *rows == if marked(first) { 1 } else { -1 },
            _ => false,
        }
    }

    pub(crate) fn valid(&self) -> bool {
        match self {
            Self::Send { text } | Self::Insert { text } | Self::StagePrompt { text, .. } => {
                !text.is_empty()
                    && text.len() <= MAX_TEXT
                    && !text.chars().any(|character| {
                        (character.is_control() && !matches!(character, '\n' | '\t'))
                            || matches!(character, '\u{2028}' | '\u{2029}')
                    })
            }
            Self::CommitPrompt { seen } => seen_valid(seen),
            Self::CancelPrompt {} | Self::RequestStop => true,
            Self::RejectedCodexRecovery(proposal) => proposal.valid(),
            // Digits 1-9 are the only option keys; a dialog with more options stays in the terminal.
            Self::Select { option, of } => (1..=9).contains(of) && (1..=*of).contains(option),
            Self::Submit { of } => (1..=8).contains(of),
            Self::Pick {
                rows,
                enter,
                space,
                across,
                seen,
            } => {
                if *across {
                    return !(*enter || *space)
                        && seen_valid(seen)
                        && (status_tab_move(seen, *rows) || claude_settings_move(seen, *rows));
                }
                (-PICK_ROWS..=PICK_ROWS).contains(rows)
                    && (*rows != 0 || *enter || *space)
                    && !(*enter && *space)
                    && seen_valid(seen)
            }
            Self::OpenAsyncQuestion { seen } => seen_valid(seen) && async_queue_seen(seen),
            Self::TypeAsyncQuestion { text, seen } | Self::TypeBlockingNotes { text, seen } => {
                one_line(text)
                    && seen_valid(seen)
                    && match self {
                        Self::TypeBlockingNotes { .. } => {
                            text != "Add notes"
                                && blocking_question_seen(seen)
                                    == Some(BlockingQuestion::EmptyNotes)
                        }
                        _ => async_text_seen(seen),
                    }
            }
            Self::NavigateAsyncQuestion { next, seen } => {
                seen_valid(seen) && async_navigation_seen(seen, *next)
            }
            Self::SkipAsyncQuestion { seen } => {
                seen_valid(seen) && async_navigation_seen(seen, false)
            }
            Self::ClearAsyncQuestion { seen } => seen_valid(seen) && async_text_draft_seen(seen),
            Self::EditAsyncOther { key, seen } => {
                seen_valid(seen) && async_editor_accepts_edit(seen, *key == OtherEditKey::Submit)
            }
            Self::PickBlockingQuestion { rows, enter, seen } => {
                seen_valid(seen)
                    && if *enter {
                        *rows == 0 && blocking_question_submit_seen(seen)
                    } else {
                        blocking_question_move_seen(seen, *rows)
                    }
            }
            Self::NavigateBlockingQuestion { next, seen } => {
                seen_valid(seen) && blocking_question_navigate_seen(seen, *next)
            }
            Self::ToggleBlockingNotes { seen } => {
                seen_valid(seen) && blocking_question_toggle_seen(seen)
            }
            Self::Dismiss { seen } => seen_valid(seen),
            // Summaries and PageDown are proved for tmux only (#4568); here their key would go as Enter.
            Self::ClaudeRewind { key, seen } => {
                !matches!(
                    key,
                    ClaudeRewindAction::PageDown
                        | ClaudeRewindAction::Context
                        | ClaudeRewindAction::Summarize
                ) && seen_valid(seen)
                    && claude_rewind::selected(seen, *key).is_some()
            }
            Self::TypeSecret { text, seen } => {
                one_line(text) && seen_valid(seen) && guarded_target::secret_box_seen(seen)
            }
        }
    }

    pub(crate) fn is_prompt_stage(&self) -> bool {
        matches!(
            self,
            Self::StagePrompt { .. } | Self::CommitPrompt { .. } | Self::CancelPrompt {}
        )
    }

    /// The keys of a dialog answer, as a person presses them. Empty for any other input.
    pub(crate) fn dialog_keys(&self) -> Vec<DialogKey> {
        let (key, count, enter) = match self {
            Self::OpenAsyncQuestion { .. } | Self::NavigateAsyncQuestion { next: true, .. } => {
                return vec![DialogKey::ShiftLeft];
            }
            Self::NavigateAsyncQuestion { next: false, .. } => return vec![DialogKey::ShiftRight],
            Self::SkipAsyncQuestion { .. } => return vec![DialogKey::SkipQuestion],
            Self::ClearAsyncQuestion { .. } => return vec![DialogKey::ClearQuestion],
            Self::EditAsyncOther { key, .. } => {
                return vec![match key {
                    OtherEditKey::End => DialogKey::EndOther,
                    OtherEditKey::Clear => DialogKey::ClearQuestion,
                    OtherEditKey::Submit => DialogKey::Enter,
                }];
            }
            Self::Select { option, .. } => return vec![DialogKey::Digit(b'0' + option)],
            // Dismiss is Escape, which the server writes itself.
            Self::ClaudeRewind { key, .. } => {
                return match key {
                    ClaudeRewindAction::Up => vec![DialogKey::Up],
                    ClaudeRewindAction::Down => vec![DialogKey::Down],
                    ClaudeRewindAction::Dismiss => Vec::new(),
                    _ => vec![DialogKey::Enter],
                };
            }
            Self::Submit { of } => (DialogKey::Down, usize::from(*of) + 1, true),
            Self::NavigateBlockingQuestion { next, .. } => {
                return vec![if *next {
                    DialogKey::Right
                } else {
                    DialogKey::Left
                }];
            }
            Self::ToggleBlockingNotes { .. } => return vec![DialogKey::Tab],
            Self::Pick {
                rows, across: true, ..
            } => {
                let key = if *rows < 0 {
                    DialogKey::Left
                } else {
                    DialogKey::Right
                };
                (key, usize::from(rows.unsigned_abs()), false)
            }
            Self::Pick { rows, enter, .. } | Self::PickBlockingQuestion { rows, enter, .. } => {
                let key = if *rows < 0 {
                    DialogKey::Up
                } else {
                    DialogKey::Down
                };
                (key, usize::from(rows.unsigned_abs()), *enter)
            }
            _ => return Vec::new(),
        };
        let mut keys = vec![key; count];
        keys.extend(enter.then_some(DialogKey::Enter));
        if matches!(self, Self::Pick { space: true, .. }) {
            keys.push(DialogKey::Space);
        }
        keys
    }

    pub(crate) fn requires_tail(&self) -> bool {
        matches!(self, Self::Pick { across: true, .. })
    }

    /// An ordinary free-text answer that would leave the editor's row is refused before any byte.
    pub(crate) fn overflows_answer_row(&self, width: u16) -> bool {
        matches!(self, Self::TypeAsyncQuestion { seen, text }
            if !async_editor_text_fits(seen, text, usize::from(width)))
    }

    /// Selected Other needs a fresh styled empty-editor proof before any text.
    pub(crate) fn other_text(&self) -> Option<(&[String], &str)> {
        match self {
            Self::TypeAsyncQuestion { seen, text }
                if async_editor_text_requires_proof(seen, text) =>
            {
                Some((seen, text))
            }
            _ => None,
        }
    }

    /// The dialog block this input was read from, which the screen must still show exactly once before anything is written.
    pub(crate) fn seen(&self) -> Option<&[String]> {
        match self {
            Self::Pick { seen, .. }
            | Self::Dismiss { seen }
            | Self::TypeSecret { seen, .. }
            | Self::OpenAsyncQuestion { seen }
            | Self::TypeAsyncQuestion { seen, .. }
            | Self::NavigateAsyncQuestion { seen, .. }
            | Self::SkipAsyncQuestion { seen }
            | Self::ClearAsyncQuestion { seen }
            | Self::EditAsyncOther { seen, .. }
            | Self::PickBlockingQuestion { seen, .. }
            | Self::NavigateBlockingQuestion { seen, .. }
            | Self::ToggleBlockingNotes { seen }
            | Self::TypeBlockingNotes { seen, .. } => Some(seen),
            _ => None,
        }
    }
}

/// Claude Code's rewind block must end the live screen with its hidden caret on the chosen row.
pub(crate) fn observed_claude_rewind(
    snapshot: crate::pane::VisibleCaretSnapshot,
    key: ClaudeRewindAction,
    seen: &[String],
) -> bool {
    let height = usize::from(snapshot.height);
    let mut rows = super::terminal_ink::HostScreen::parse(&snapshot.text).rows;
    if rows.len() > height {
        return false;
    }
    rows.resize(height, String::new());
    let caret = (
        usize::from(snapshot.cursor.x),
        usize::from(snapshot.cursor.y),
    );
    !snapshot.cursor.visible && claude_rewind::proved(&rows, seen, key, caret, height)
}

/// Whether `screen` shows `seen` as one run of rows exactly once (rows compared without trailing blanks): a dialog that is gone,
/// changed or drawn twice is not the one the card was read from.
pub(crate) fn shows_once(screen: &str, seen: &[String]) -> bool {
    let rows: Vec<&str> = screen
        .lines()
        .map(|row| without_queue_countdown(row.trim_end()))
        .collect();
    if seen.is_empty() {
        return false;
    }
    let mut matches = rows.windows(seen.len()).enumerate().filter(|(_, run)| {
        run.iter()
            .zip(seen)
            .all(|(row, want)| *row == want.trim_end())
    });
    let Some((start, _)) = matches.next() else {
        return false;
    };
    matches.next().is_none()
        && blocking_question_tail_complete(seen, rows[start + seen.len()..].iter().copied())
}

fn dialog_content_rows(seen: &[String]) -> Vec<&str> {
    seen.iter()
        .map(|row| row.trim())
        .filter(|row| !row.is_empty())
        .collect()
}

fn fresh_codex_update(seen: &[String]) -> bool {
    const RELEASE_NOTES: &str = "https://github.com/openai/codex/releases/latest";
    // Codex 0.180.0 names the command for how it was installed (`tui/src/update_action.rs`).
    const COMMANDS: [&str; 6] = [
        "npm install -g @openai/codex",
        "bun install -g @openai/codex",
        "pnpm add -g @openai/codex",
        "vp install -g @openai/codex",
        "brew upgrade --cask codex",
        r#"sh -c 's=$(curl -fsSL https://chatgpt.com/codex/install.sh) && CODEX_NON_INTERACTIVE=1 eval "$s"'"#,
    ];
    let rows = dialog_content_rows(seen);
    let [title, notes, body @ .., skip, defer, "enter continue · esc skip"] = rows.as_slice()
    else {
        return false;
    };
    let Some((current, available)) = title
        .strip_prefix("Update available · ")
        .and_then(|title| title.split_once(" → "))
    else {
        return false;
    };
    let version = |value: &str| {
        let parts = value.split('.').collect::<Vec<_>>();
        parts.len() == 3
            && parts.iter().all(|part| {
                (1..=10).contains(&part.len()) && part.bytes().all(|byte| byte.is_ascii_digit())
            })
    };
    let Some(notes) = notes.strip_prefix("Release notes:") else {
        return false;
    };
    let Some(index) = body
        .iter()
        .position(|row| unmark_codex_update_choice(row).starts_with("1. Update now "))
    else {
        return false;
    };
    let (release, install) = body.split_at(index);
    let [first, continuation @ ..] = install else {
        return false;
    };
    let mut shown = unmark_codex_update_choice(first).to_owned();
    for row in continuation {
        // A phone-width terminal wraps the installer's address after a slash, with no space there.
        let inside_address = shown
            .strip_suffix('/')
            .is_some_and(|rest| !rest.ends_with(' '));
        if !inside_address {
            shown.push(' ');
        }
        shown.push_str(row);
    }
    version(current)
        && version(available)
        && std::iter::once(notes.trim())
            .chain(release.iter().copied())
            .collect::<String>()
            == RELEASE_NOTES
        && COMMANDS
            .iter()
            .any(|command| shown == format!("1. Update now (runs `{command}`)"))
        && unmark_codex_update_choice(skip) == "2. Skip"
        && unmark_codex_update_choice(defer) == "3. Skip until next version"
        && [first, skip, defer]
            .iter()
            .filter(|row| row.starts_with('›'))
            .count()
            == 1
}

fn unmark_codex_update_choice(row: &str) -> &str {
    row.strip_prefix('›').unwrap_or(row).trim_start()
}

/// The highlighted option and the option count of one of Codex's two first-run sign-in lists. A narrow pane wraps a long
/// label, so a shown label is the start of a recorded one.
fn codex_signin_list(rows: &[&str]) -> Option<(usize, usize)> {
    const LISTS: [&[&str]; 2] = [
        &[
            "Sign in with ChatGPT",
            "Sign in with Device Code",
            "Sign in another way",
        ],
        &[
            "Use an OpenAI API key",
            "Use Amazon Bedrock",
            "Use Google Cloud Vertex AI",
            "Use a custom provider or gateway",
        ],
    ];
    if !rows.contains(&"Press enter to continue") {
        return None;
    }
    let mut highlighted = None;
    let mut shown = Vec::new();
    for row in rows {
        let (marked, text) = match row.strip_prefix('>') {
            Some(rest) => (true, rest.trim_start()),
            None => (false, *row),
        };
        let Some((number, label)) = text.split_once(". ") else {
            continue;
        };
        if number.parse::<usize>() != Ok(shown.len() + 1) {
            continue;
        }
        if marked && highlighted.replace(shown.len()).is_some() {
            return None;
        }
        shown.push(label);
    }
    LISTS
        .iter()
        .any(|list| {
            list.len() == shown.len()
                && list
                    .iter()
                    .zip(&shown)
                    .all(|(want, label)| label.len() >= 10 && want.starts_with(label))
        })
        .then_some((highlighted?, shown.len()))
}

/// Codex draws its two key hints under the API key box, below the block the card reads.
pub(crate) fn codex_key_box_at_end(screen: &str, seen: &[String]) -> bool {
    let mut rows = screen.lines().map(str::trim_end).collect::<Vec<_>>();
    while rows.last() == Some(&"") {
        rows.pop();
    }
    matches!(
        rows.as_slice(),
        [.., save, back] if save.trim() == "Press enter to save" && back.trim() == "Press esc to go back"
    ) && dialog_at_end(&rows[..rows.len() - 2].join("\n"), seen)
}

/// A live dialog must end the visible screen, below any previous output.
pub(crate) fn dialog_at_end(screen: &str, seen: &[String]) -> bool {
    if seen.is_empty() {
        return false;
    }
    let mut rows = screen.lines().map(str::trim_end).collect::<Vec<_>>();
    while rows.last() == Some(&"") {
        rows.pop();
    }
    rows.len().checked_sub(seen.len()).is_some_and(|start| {
        rows[start..]
            .iter()
            .zip(seen)
            .all(|(row, want)| *row == want.trim_end())
    })
}

pub(crate) fn decode<T: serde::de::DeserializeOwned>(bytes: &[u8]) -> Result<T, &'static str> {
    if bytes.len() > MAX_ENVELOPE {
        return Err("guard_invalid");
    }
    serde_json::from_slice(bytes).map_err(|_| "guard_invalid")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn staged_prompt_wire_accepts_bounded_literal_utf8_without_a_total_message() {
        let valid = |text: String| {
            serde_json::from_value::<Input>(serde_json::json!({
                "kind":"stage_prompt","agent":"claude","text":text,
                "start":true,"last":false
            }))
            .is_ok_and(|input| input.valid())
        };
        assert!(valid("é".repeat(2048)));
        assert!(!valid("é".repeat(2049)));
        assert!(!valid("bad\u{1b}key".into()));
        assert!(valid("one\ntwo\t🙂".into()));
    }

    #[test]
    fn blocking_question_notes_have_only_exact_guarded_moves_and_tab() {
        let choices = [
            "  Question 1/1 (1 unanswered)",
            "  Which shade?",
            "  › 1. Blue",
            "    2. Gold",
            "    3. None of the above  Optionally, add details in notes (tab)",
            "  tab to add notes | enter to submit answer | esc to interrupt",
        ]
        .map(str::to_owned)
        .to_vec();
        let multi = choices
            .iter()
            .map(|row| {
                row.replace("1/1 (1 unanswered)", "1/2 (2 unanswered)")
                    .replace(
                        " | esc to interrupt",
                        " | ←/→ to navigate questions | esc to interrupt",
                    )
            })
            .collect::<Vec<_>>();
        let next = Input::NavigateBlockingQuestion {
            next: true,
            seen: multi.clone(),
        };
        assert!(next.valid());
        assert_eq!(next.dialog_keys(), [DialogKey::Right]);
        assert!(!Input::NavigateBlockingQuestion {
            next: false,
            seen: multi
        }
        .valid());
        assert!(!Input::NavigateBlockingQuestion {
            next: true,
            seen: choices.clone()
        }
        .valid());
        let toggle = Input::ToggleBlockingNotes {
            seen: choices.clone(),
        };
        assert!(toggle.valid());
        assert_eq!(toggle.dialog_keys(), [DialogKey::Tab]);
        let pick = |rows| Input::PickBlockingQuestion {
            rows,
            enter: false,
            seen: choices.clone(),
        };
        assert!(pick(2).valid());
        assert_eq!(pick(2).dialog_keys(), [DialogKey::Down, DialogKey::Down]);
        assert!(!pick(3).valid());
        let notes = choices[..choices.len() - 1]
            .iter()
            .cloned()
            .chain(
                [
                    "",
                    "  › Add notes",
                    "",
                    "  tab or esc to clear notes | enter to submit answer",
                ]
                .map(str::to_owned),
            )
            .collect::<Vec<_>>();
        let type_note = |text: &str| Input::TypeBlockingNotes {
            text: text.into(),
            seen: notes.clone(),
        };
        assert!(type_note("Violet").valid());
        assert!(!type_note("Add notes").valid());
        assert!(!type_note("bad\nnext").valid());
        assert!(type_note("Violet").dialog_keys().is_empty());
        assert!(!Input::PickBlockingQuestion {
            rows: 0,
            enter: true,
            seen: notes
        }
        .valid());
    }

    #[test]
    fn async_question_stack_accepts_only_its_guarded_keys() {
        let seen = [
            "• Queued follow-up inputs",
            "  ? 1 question",
            "    shift+← to answer",
        ]
        .map(str::to_owned)
        .to_vec();
        let input = Input::OpenAsyncQuestion { seen: seen.clone() };
        assert!(input.valid());
        assert!(matches!(
            input.dialog_keys().as_slice(),
            [DialogKey::ShiftLeft]
        ));
        assert_eq!(input.seen(), Some(seen.as_slice()));
        assert!(shows_once(
            "• Queued follow-up inputs\n  ? 1 question · 20s\n    shift+← to answer",
            &seen
        ));
        assert!(!shows_once(
            "• Queued follow-up inputs\n  ? 1 question · soon\n    shift+← to answer",
            &seen
        ));
        let mut wrong = seen;
        wrong[2] = "← to answer".into();
        assert!(!Input::OpenAsyncQuestion { seen: wrong }.valid());
    }

    #[test]
    fn a_free_text_answer_that_would_wrap_overflows_the_row() {
        let seen: Vec<String> = "• Queued follow-up inputs\n\n  What name should we use?\n\n  Type your answer\n\n  enter submit   ^] skip   shift+→ main prompt"
            .lines()
            .map(str::to_owned)
            .collect();
        let typed = |length| Input::TypeAsyncQuestion {
            text: "a".repeat(length),
            seen: seen.clone(),
        };
        assert!(!typed(37).overflows_answer_row(42));
        assert!(typed(39).overflows_answer_row(42));
    }

    #[test]
    fn expanded_async_question_only_takes_the_observed_navigation_keys() {
        let seen = [
            "• Queued follow-up inputs",
            "",
            "  What name should we use?",
            "",
            "  Type your answer",
            "",
            "  enter submit   ^] skip   shift+→ main prompt",
        ]
        .map(str::to_owned)
        .to_vec();
        for (input, key) in [
            (
                Input::NavigateAsyncQuestion {
                    next: false,
                    seen: seen.clone(),
                },
                DialogKey::ShiftRight,
            ),
            (
                Input::SkipAsyncQuestion { seen: seen.clone() },
                DialogKey::SkipQuestion,
            ),
        ] {
            assert!(input.valid());
            assert_eq!(input.dialog_keys(), [key]);
            assert_eq!(input.seen(), Some(seen.as_slice()));
        }
        assert!(!Input::NavigateAsyncQuestion {
            next: true,
            seen: seen.clone()
        }
        .valid());
        let mut next = seen;
        next.push("  shift+← next question".into());
        let input = Input::NavigateAsyncQuestion {
            next: true,
            seen: next,
        };
        assert!(input.valid());
        assert_eq!(input.dialog_keys(), [DialogKey::ShiftLeft]);
    }

    #[test]
    fn edited_other_requires_the_raw_visible_caret_and_only_fixed_editor_keys() {
        let seen="• Queued follow-up inputs\n\n  1 of 2\n  Which color?\n\n    1. Red\n    2. Green\n  › 3. Mosaic\n\n  enter submit   ^] skip   shift+→ main prompt   shift+← next question"
            .lines().map(str::to_owned).collect::<Vec<_>>();
        let snapshot = |x, y, visible| crate::pane::VisibleCaretSnapshot {
            bracketed_paste: true,
            text: format!("noise\n{}", seen.join("\n")),
            cursor: crate::pane::TerminalCursorState {
                x,
                y,
                visible,
                shape: 0,
            },
            width: 100,
            height: 24,
        };
        assert_eq!(
            observed_async_other(snapshot(13, 8, true), &seen),
            Some(AsyncOtherEditor {
                value: "Mosaic".into(),
                at_end: true
            })
        );
        assert_eq!(
            observed_async_other(snapshot(12, 8, true), &seen),
            Some(AsyncOtherEditor {
                value: "Mosaic".into(),
                at_end: false
            })
        );
        let unicode = seen
            .iter()
            .map(|row| row.replace("Mosaic", "café 日本"))
            .collect::<Vec<_>>();
        let mut observed = snapshot(16, 8, true);
        observed.text = observed.text.replace("Mosaic", "café 日本");
        assert!(observed_async_other(observed, &unicode)
            .is_some_and(|editor| editor.value == "café 日本" && editor.at_end));
        assert!(Input::EditAsyncOther {
            key: OtherEditKey::Submit,
            seen: unicode
        }
        .valid());
        let literal = seen
            .iter()
            .map(|row| row.replace("Mosaic", "Other"))
            .collect::<Vec<_>>();
        let mut same = snapshot(7, 8, true);
        same.text = same.text.replace("Mosaic", "Other");
        assert!(observed_async_other(same, &literal)
            .is_some_and(|editor| editor.value == "Other" && !editor.at_end));
        let mut blank = snapshot(7, 8, true);
        blank.text = blank.text.replace("Mosaic", "\x1b[2mOther\x1b[0m");
        assert!(observed_async_other(blank, &literal)
            .is_some_and(|editor| editor.value.is_empty() && editor.at_end));
        assert!(observed_async_other(snapshot(13, 8, false), &seen).is_none());
        assert!(observed_async_other(snapshot(13, 7, true), &seen).is_none());
        for (key, expected) in [
            (OtherEditKey::End, DialogKey::EndOther),
            (OtherEditKey::Clear, DialogKey::ClearQuestion),
            (OtherEditKey::Submit, DialogKey::Enter),
        ] {
            let input = Input::EditAsyncOther {
                key,
                seen: seen.clone(),
            };
            assert!(input.valid());
            assert_eq!(input.dialog_keys(), [expected]);
        }
        let mut wrapped = seen.clone();
        wrapped.insert(8, "       suffix".into());
        assert!(!Input::EditAsyncOther {
            key: OtherEditKey::Clear,
            seen: wrapped
        }
        .valid());
    }

    #[test]
    fn clearing_an_existing_async_text_draft_has_one_control_key() {
        let seen = [
            "• Queued follow-up inputs",
            "",
            "  What name should we use?",
            "",
            "  Lime",
            "",
            "  enter submit   ^] skip   shift+→ main prompt",
        ]
        .map(str::to_owned)
        .to_vec();
        let input = Input::ClearAsyncQuestion { seen: seen.clone() };
        assert!(input.valid());
        assert_eq!(input.dialog_keys(), [DialogKey::ClearQuestion]);
        let mut blank = seen;
        blank[4] = "  Type your answer".into();
        assert!(!Input::ClearAsyncQuestion { seen: blank }.valid());
    }

    #[test]
    fn fresh_codex_skip_accepts_the_recorded_update_and_rejects_lookalikes() {
        let captured = include_str!("fixtures/codex-0.174.0-update.txt");
        let seen = captured
            .trim_matches('\n')
            .lines()
            .map(str::to_owned)
            .collect::<Vec<_>>();
        let dismiss = |seen| Input::Dismiss { seen };
        assert!(dismiss(seen.clone()).fresh_dialog_action(DialogAgent::Codex));
        assert!(!dismiss(seen.clone()).fresh_dialog_action(DialogAgent::Claude));
        for (from, to) in [
            ("https://github.com/openai/codex", "https://example.test"),
            ("› 1.", "  1."),
            ("enter continue · esc skip", "enter continue"),
        ] {
            let altered = seen.iter().map(|row| row.replace(from, to)).collect();
            assert!(!dismiss(altered).fresh_dialog_action(DialogAgent::Codex));
        }
    }

    #[test]
    fn fresh_codex_skip_accepts_each_install_method_and_no_other_command() {
        let skip = |screen: &str| {
            let seen = screen
                .trim_matches('\n')
                .lines()
                .map(str::to_owned)
                .collect();
            Input::Dismiss { seen }.fresh_dialog_action(DialogAgent::Codex)
        };
        // Recorded with the standalone installer's Codex 0.180.0 at 100 and 40 columns.
        assert!(skip(include_str!(
            "fixtures/codex-0.180.0-update-standalone.txt"
        )));
        assert!(skip(include_str!(
            "fixtures/codex-0.180.0-update-standalone-narrow.txt"
        )));
        let npm = include_str!("fixtures/codex-0.174.0-update.txt");
        for command in [
            "bun install -g @openai/codex",
            "pnpm add -g @openai/codex",
            "vp install -g @openai/codex",
            "brew upgrade --cask codex",
        ] {
            assert!(skip(&npm.replace("npm install -g @openai/codex", command)));
        }
        assert!(!skip(
            &npm.replace("npm install -g @openai/codex", "rm -rf ~")
        ));
    }

    #[test]
    fn fresh_trust_accepts_the_lower_case_claude_2_1_354_page() {
        let seen = [
            " Trust this folder?",
            " │ /owned",
            " Files here can run code without asking. Learn more",
            " ❯ No, exit",
            "   Yes, I trust this folder",
            " enter to confirm · esc to cancel",
        ]
        .map(String::from)
        .to_vec();
        let pick = |seen| Input::Pick {
            rows: 1,
            enter: false,
            space: false,
            across: false,
            seen,
        };
        assert!(pick(seen.clone()).fresh_trust_action(DialogAgent::Claude));
        assert!(!pick(seen.clone()).fresh_trust_action(DialogAgent::Codex));
        // One wording's title does not pair with the other's footer.
        let mixed = seen
            .iter()
            .map(|row| row.replace("enter to confirm · esc", "Enter to confirm · Esc"))
            .collect();
        assert!(!pick(mixed).fresh_trust_action(DialogAgent::Claude));
        let mut narrow = seen.clone();
        narrow.splice(
            5..,
            [" enter to confirm · esc to", " cancel"].map(String::from),
        );
        assert!(pick(narrow).fresh_trust_action(DialogAgent::Claude));
    }

    #[test]
    fn fresh_trust_only_accepts_recorded_choices_and_the_live_screen_tail() {
        let seen = [
            "Folder access",
            "/owned",
            "Trust this folder? Codex can read, edit, and run files here",
            "› 1. Trust and continue",
            "  2. Back to Agent Command Center",
            "enter continue · esc back · ^c quit",
        ]
        .map(String::from)
        .to_vec();
        let pick = |rows, enter| Input::Pick {
            rows,
            enter,
            space: false,
            across: false,
            seen: seen.clone(),
        };
        assert!(pick(1, false).fresh_trust_action(DialogAgent::Codex));
        assert!(pick(0, true).fresh_trust_action(DialogAgent::Codex));
        assert!(!pick(1, true).fresh_trust_action(DialogAgent::Codex));
        assert!(!pick(-1, false).fresh_trust_action(DialogAgent::Codex));
        assert!(!pick(0, true).fresh_trust_action(DialogAgent::Claude));
        assert!(!Input::Send {
            text: "prompt".into()
        }
        .fresh_trust_action(DialogAgent::Codex));
        let screen = format!("earlier output\n{}\n   \n", seen.join("\n"));
        assert!(dialog_at_end(&screen, &seen));
        assert!(!dialog_at_end(&format!("{screen}› New prompt"), &seen));
        let mut changed = seen.clone();
        changed[4] = "  2. Do something else".into();
        assert!(!Input::Dismiss { seen: changed }.fresh_trust_action(DialogAgent::Codex));
    }

    #[test]
    fn fresh_codex_signin_picks_its_method_lists_and_types_only_into_its_key_box() {
        let rows = |text: &str| text.lines().map(String::from).collect::<Vec<_>>();
        let pick = |steps, enter, seen: &Vec<String>| Input::Pick {
            rows: steps,
            enter,
            space: false,
            across: false,
            seen: seen.clone(),
        };
        let secret = |text: &str, seen: &Vec<String>| Input::TypeSecret {
            text: text.into(),
            seen: seen.clone(),
        };
        let fresh = |input: Input| input.valid() && input.fresh_dialog_action(DialogAgent::Codex);
        let welcome = "  Welcome to Codex, OpenAI's command-line coding agent";
        let methods = rows(&format!(
            "{welcome}\n\n  Choose how you want to use Codex.\n\n> 1. Sign in with ChatGPT\n     Usage included\n\n  2. Sign in with Device Code\n  3. Sign in another way\n\n  Press enter to continue"
        ));
        let other = rows(&format!(
            "{welcome}\n\n  Sign in another way\n\n  1. Use an OpenAI API key\n> 2. Use Amazon Bedrock\n  3. Use Google Cloud Vertex AI\n  4. Use a custom provider or\n     gateway\n\n  Press enter to continue\n  Press esc to go back"
        ));
        let key = rows(&format!(
            "{welcome}\n\n> Use your own OpenAI API key for usage-based billing\n\n╭API key─────╮\n│Paste or type your API key│\n╰────────────╯"
        ));
        assert!(fresh(pick(2, false, &methods)) && fresh(pick(0, true, &methods)));
        assert!(!fresh(pick(3, false, &methods)) && !fresh(pick(-1, false, &methods)));
        assert!(!pick(0, true, &methods).fresh_dialog_action(DialogAgent::Claude));
        assert!(fresh(pick(-1, false, &other)) && fresh(pick(2, false, &other)));
        assert!(fresh(Input::Dismiss {
            seen: other.clone()
        }));
        assert!(!fresh(Input::Dismiss {
            seen: methods.clone()
        }));
        assert!(fresh(secret("sk-test", &key)));
        assert!(fresh(Input::Dismiss { seen: key.clone() }));
        assert!(!fresh(secret("sk-test\r", &key)) && !fresh(secret("", &key)));
        assert!(!fresh(secret("sk-test", &methods)));
        let mut unknown = methods.clone();
        unknown[8] = "  3. Delete everything".into();
        assert!(!fresh(pick(0, true, &unknown)));
        let screen = format!(
            "{}\n  Press enter to save\n  Press esc to go back\n\n",
            key.join("\n")
        );
        assert!(codex_key_box_at_end(&screen, &key));
        assert!(!codex_key_box_at_end(&format!("{screen}$ \n"), &key));
    }

    #[test]
    fn fresh_theme_moves_only_inside_the_recorded_startup_picker() {
        let seen = [
            " Choose the text style that looks best with",
            " your terminal",
            " To change this later, run /theme",
            "",
            " ❯ ✔ Auto (match terminal)",
            "     Dark mode",
            "     Light mode",
            "     Dark mode (colorblind-friendly)",
            "     Light mode (colorblind-friendly)",
            "     Dark mode (ANSI colors only)",
            "     Light mode (ANSI colors only)",
        ]
        .map(String::from)
        .to_vec();
        let pick = |rows, enter, seen: Vec<String>| Input::Pick {
            rows,
            enter,
            space: false,
            across: false,
            seen,
        };
        assert!(pick(1, false, seen.clone()).fresh_dialog_action(DialogAgent::Claude));
        assert!(pick(0, true, seen.clone()).fresh_dialog_action(DialogAgent::Claude));
        assert!(!pick(1, true, seen.clone()).fresh_dialog_action(DialogAgent::Claude));
        assert!(!pick(-1, false, seen.clone()).fresh_dialog_action(DialogAgent::Claude));
        assert!(!pick(7, false, seen.clone()).fresh_dialog_action(DialogAgent::Claude));
        assert!(!pick(0, true, seen.clone()).fresh_dialog_action(DialogAgent::Codex));
        assert!(!Input::Dismiss { seen: seen.clone() }.fresh_dialog_action(DialogAgent::Claude));
        assert!(!pick(0, true, seen[..seen.len() - 1].to_vec())
            .fresh_dialog_action(DialogAgent::Claude));
        let screen = seen.join("\n");
        assert!(dialog_at_end(&screen, &seen));
        assert!(!dialog_at_end(&format!("{screen}\nNext screen"), &seen));
        let mut changed = seen;
        changed[5] = " ❯   Dark mode".into();
        assert!(!pick(0, true, changed.clone()).fresh_dialog_action(DialogAgent::Claude));
        changed[4] = "   ✔ Auto (match terminal)".into();
        assert!(pick(-1, false, changed).fresh_dialog_action(DialogAgent::Claude));
    }

    #[test]
    fn exact_secret_grammar_and_finite_errors() {
        let token = "ab".repeat(32);
        let serialized = serde_json::to_vec(&token).unwrap();
        assert!(decode::<Secret>(&serialized).is_ok());
        for invalid in ["AB".repeat(32), format!("{token}\n"), "a".repeat(63)] {
            assert_eq!(
                decode::<Secret>(&serde_json::to_vec(&invalid).unwrap()).err(),
                Some("guard_invalid")
            );
        }
        assert_eq!(
            decode::<Secret>(&vec![b' '; MAX_ENVELOPE + 1]).err(),
            Some("guard_invalid")
        );
    }

    #[test]
    fn dialog_answers_have_the_closed_key_set_and_bounds() {
        let block = || {
            ["Pick one", "1. Yes", "2. No", "Enter to confirm"]
                .map(String::from)
                .to_vec()
        };
        assert_eq!(
            Input::Select { option: 2, of: 3 }.dialog_keys(),
            [DialogKey::Digit(b'2')]
        );
        assert_eq!(
            Input::Submit { of: 2 }.dialog_keys(),
            [
                DialogKey::Down,
                DialogKey::Down,
                DialogKey::Down,
                DialogKey::Enter
            ]
        );
        let pick = |rows, enter| Input::Pick {
            rows,
            enter,
            space: false,
            across: false,
            seen: block(),
        };
        assert_eq!(
            pick(-2, true).dialog_keys(),
            [DialogKey::Up, DialogKey::Up, DialogKey::Enter]
        );
        assert_eq!(pick(1, false).dialog_keys(), [DialogKey::Down]);
        let toggle = Input::Pick {
            rows: 1,
            enter: false,
            space: true,
            across: false,
            seen: block(),
        };
        assert!(toggle.valid());
        assert_eq!(toggle.dialog_keys(), [DialogKey::Down, DialogKey::Space]);
        assert!(!Input::Pick {
            rows: 0,
            enter: true,
            space: true,
            across: false,
            seen: block()
        }
        .valid());
        assert!(serde_json::to_value(pick(1, false))
            .unwrap()
            .get("space")
            .is_none());
        assert!(
            Input::Dismiss { seen: block() }.valid()
                && Input::Dismiss { seen: block() }.dialog_keys().is_empty()
        );
        for refused in [
            Input::Select { option: 0, of: 2 },
            Input::Select { option: 3, of: 2 },
            Input::Select { option: 1, of: 10 },
            Input::Submit { of: 0 },
            Input::Submit { of: 9 },
            pick(0, false),
            pick(31, true),
            pick(-31, true),
            Input::Pick {
                rows: 1,
                enter: true,
                space: false,
                across: false,
                seen: vec!["a".into(), "b".into()],
            },
            Input::Dismiss { seen: vec![] },
            Input::Dismiss {
                seen: vec!["a".into(), "b\u{1b}".into(), "c".into()],
            },
            Input::Dismiss {
                seen: vec![String::new(), "b".into(), "c".into(), "d".into()],
            },
        ] {
            assert!(!refused.valid());
        }
        assert!(pick(0, true).valid() && pick(30, true).valid() && pick(-30, false).valid());
        assert!(decode::<Input>(br#"{"kind":"select","option":1,"of":2,"extra":1}"#).is_err());
        assert!(decode::<Input>(br#"{"kind":"cycle_mode"}"#).is_err());
    }

    #[test]
    fn codex_status_keys_only_move_within_verified_tabs() {
        let status: Vec<_> = include_str!("fixtures/codex-status-screen.txt")
            .lines()
            .map(String::from)
            .collect();
        let pick = |seen, rows, enter, space| Input::Pick {
            rows,
            enter,
            space,
            across: true,
            seen,
        };
        let to_session = pick(status.clone(), 2, false, false);
        assert!(to_session.valid() && to_session.requires_tail());
        assert_eq!(
            to_session.dialog_keys(),
            [DialogKey::Right, DialogKey::Right]
        );
        for rows in [0, -1, 3] {
            assert!(!pick(status.clone(), rows, false, false).valid());
        }
        assert!(!pick(status.clone(), 1, true, false).valid());
        assert!(!pick(status.clone(), 1, false, true).valid());
        // Without a ChatGPT account the footer offers no usage settings.
        for footer in [
            "  ←/→ tabs · ↑/↓/j/k select · c copy all · esc close",
            "  ←→  ↑/↓/j/k  c all  esc",
        ] {
            let mut api_key = status.clone();
            *api_key.last_mut().unwrap() = footer.into();
            assert!(pick(api_key, 1, false, false).valid(), "{footer}");
        }
        for title in [
            "  >_ Session status          Sent Whole status · try pasting",
            "  Sent Whole status · try pasting",
        ] {
            let mut copied = status.clone();
            copied[0] = title.into();
            assert!(pick(copied, 1, false, false).valid(), "{title}");
        }
        for title in [
            "  Sent session id · try pasting",
            "Sent Whole status · try pasting",
        ] {
            let mut other = status.clone();
            other[0] = title.into();
            assert!(!pick(other, 1, false, false).valid(), "{title}");
        }
        // A custom `model_provider`: no usage action in the footer, no Account on the Session tab.
        for footer in [
            "  ←/→ tabs · ↑/↓/j/k select · c copy all · esc close",
            "  ←→  ↑/↓/j/k  c all  esc",
        ] {
            let session: Vec<String> = [
                "  >_ Session status          v0.175.0",
                "",
                "  ‹  Configuration   Session",
                "",
                "  Collaboration mode:  Default",
                "  Session:",
                "                00000000-0000-0000-00",
                "",
                footer,
            ]
            .map(String::from)
            .to_vec();
            assert!(pick(session.clone(), -2, false, false).valid(), "{footer}");
            assert!(!pick(session, 1, false, false).valid(), "{footer}");
        }
        let screen = status.join("\n");
        assert!(dialog_at_end(&screen, &status));
        assert!(!dialog_at_end(&format!("{screen}\n› Next prompt"), &status));
        let mut changed = status;
        changed[0] = "  >_ A different overlay".into();
        assert!(!pick(changed, 1, false, false).valid());
    }

    #[test]
    fn claude_settings_keys_move_one_tab_at_the_end_of_the_pane() {
        let card = |text: &str| text.lines().map(String::from).collect::<Vec<_>>();
        let wide = card(include_str!("fixtures/claude-2.1.326-settings-status.txt"));
        let narrow = card(include_str!(
            "fixtures/claude-2.1.326-settings-usage-narrow.txt"
        ));
        let pick = |seen: &[String], rows, enter, space| Input::Pick {
            rows,
            enter,
            space,
            across: true,
            seen: seen.to_vec(),
        };
        for seen in [&wide, &narrow] {
            for rows in [-1, 1] {
                let input = pick(seen, rows, false, false);
                assert!(input.valid() && input.requires_tail());
            }
        }
        assert_eq!(
            pick(&wide, -1, false, false).dialog_keys(),
            [DialogKey::Left]
        );
        assert_eq!(
            pick(&wide, 1, false, false).dialog_keys(),
            [DialogKey::Right]
        );
        // One tab a key: no jump, no standing still, and neither Enter nor Space reaches a setting.
        for rows in [0, 2, -2] {
            assert!(!pick(&wide, rows, false, false).valid());
        }
        assert!(!pick(&wide, 1, true, false).valid());
        assert!(!pick(&wide, 1, false, true).valid());
        let mut other = wide.clone();
        other[0] = "   Settings  Status   Config".into();
        assert!(!pick(&other, 1, false, false).valid());
        let screen = wide.join("\n");
        assert!(dialog_at_end(&screen, &wide));
        assert!(!dialog_at_end(&format!("{screen}\n❯ Next prompt"), &wide));
        let mut redrawn = wide.clone();
        redrawn[0] = redrawn[0].replace("Stats", "");
        assert!(!dialog_at_end(&screen, &redrawn));
    }

    #[test]
    fn a_dialog_block_must_show_exactly_once() {
        let seen: Vec<String> = ["Pick one", "1. Yes", "2. No"].map(String::from).to_vec();
        assert!(shows_once("noise\nPick one  \n1. Yes\n2. No\n", &seen));
        assert!(!shows_once("noise\nPick one\n1. Yes\n2. Maybe\n", &seen));
        assert!(!shows_once(
            "Pick one\n1. Yes\n2. No\nPick one\n1. Yes\n2. No",
            &seen
        ));
        assert!(!shows_once("Pick one\n1. Yes", &seen));
        assert!(!shows_once("", &[]));
    }

    #[test]
    fn send_matches_confirmed_chat_utf8_and_multiline_bounds() {
        for text in ["hello", "one\ntwo\tthree", "é🙂"] {
            assert!(Input::Send { text: text.into() }.valid());
        }
        for text in ["", "\r", "\0", "\u{1b}", "\u{2028}", "\u{2029}"] {
            assert!(!Input::Send { text: text.into() }.valid());
        }
        assert!(Input::Send {
            text: "é".repeat(MAX_TEXT / 2)
        }
        .valid());
        assert!(!Input::Send {
            text: "é".repeat(MAX_TEXT / 2 + 1)
        }
        .valid());
        assert!(Input::RequestStop.valid());
    }
}

/// Values bearing tickets or payloads must never inherit derived wire Debug.
impl std::fmt::Debug for Secret {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("Secret([redacted])")
    }
}

pub(crate) const REGISTERED_KIND: &str = "lazysh.guard.registered.v1";
pub(crate) const CHALLENGE_KIND: &str = "lazysh.guard.challenge.v1";
pub(crate) const COMMIT_KIND: &str = "lazysh.guard.commit.v1";

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Registered {
    pub(crate) boot: Secret,
    pub(crate) nonce: Secret,
    pub(crate) ticket: Secret,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Commit {
    pub(crate) boot: Secret,
    pub(crate) challenge: Secret,
    pub(crate) accepted: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct ClientChallenge {
    pub(crate) boot: Secret,
    pub(crate) nonce: Secret,
    pub(crate) target: Target,
}

#[derive(Clone, Default)]
pub struct Cancellation(std::sync::Arc<std::sync::atomic::AtomicBool>);
impl Cancellation {
    pub(crate) fn cancel(&self) {
        self.0.store(true, std::sync::atomic::Ordering::Release);
    }
    pub(crate) fn cancelled(&self) -> bool {
        self.0.load(std::sync::atomic::Ordering::Acquire)
    }
}
impl PartialEq for Cancellation {
    fn eq(&self, _other: &Self) -> bool {
        true
    } // Process-local state is not wire identity.
}

macro_rules! guard_parameters {
    ($name:ident { $($fields:tt)* }) => {
        #[derive(Clone, PartialEq, Serialize, Deserialize, schemars::JsonSchema)]
        #[serde(deny_unknown_fields)]
        pub struct $name { $($fields)* }
    };
}

guard_parameters! { ObserveParams {
    pub(crate) boot: Secret,
    pub(crate) ownership: Secret,
}}

guard_parameters! { ObserveAsyncOtherParams {
    pub(crate) boot: Secret,
    pub(crate) receipt: Secret,
    pub(crate) source: String,
    pub(crate) seen: Vec<String>,
}}

impl ObserveAsyncOtherParams {
    pub(crate) fn valid(&self) -> bool {
        seen_valid(&self.seen) && async_editable_editor(&self.seen).is_some()
    }
}

guard_parameters! { ObserveRejectedCodexParams {
    pub(crate) boot: Secret,
    pub(crate) receipt: Secret,
    pub(crate) source: String,
    pub(crate) provided: usize,
}}

impl ObserveRejectedCodexParams {
    pub(crate) fn valid(&self) -> bool {
        self.provided > 0 && canonical_digest(&self.source)
    }
}

#[derive(Clone, PartialEq, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AsyncOtherEditor {
    pub(crate) value: String,
    pub(crate) at_end: bool,
}
pub(crate) fn observed_empty_other_for_text(
    snapshot: crate::pane::VisibleCaretSnapshot,
    seen: &[String],
    text: &str,
) -> bool {
    let width = usize::from(snapshot.width);
    async_editor_text_fits(seen, text, width)
        && observed_async_other(snapshot, seen).is_some_and(|editor| editor.value.is_empty())
}

pub(crate) fn observed_async_other(
    snapshot: crate::pane::VisibleCaretSnapshot,
    seen: &[String],
) -> Option<AsyncOtherEditor> {
    let height = usize::from(snapshot.height);
    let screen = super::terminal_ink::HostScreen::parse(&snapshot.text);
    let mut rows = screen.rows;
    if rows.len() > height {
        return None;
    }
    rows.resize(height, String::new());
    let (value, at_end) = async_other_editor(
        &rows,
        &screen.ink,
        seen,
        AsyncOtherCaret {
            x: usize::from(snapshot.cursor.x),
            y: usize::from(snapshot.cursor.y),
            width: usize::from(snapshot.width),
            height,
            visible: snapshot.cursor.visible,
        },
    )?;
    Some(AsyncOtherEditor {
        value: value.to_owned(),
        at_end,
    })
}

guard_parameters! { ScrollHistoryParams {
    pub(crate) boot: Secret,
    pub(crate) ownership: Secret,
    pub(crate) target: Target,
    pub(crate) x: u16,
    pub(crate) y: u16,
    pub(crate) lines: i16,
    #[serde(skip)]
    #[schemars(skip)]
    pub(crate) cancellation: Cancellation,
}}

impl ScrollHistoryParams {
    pub(crate) fn valid(&self) -> bool {
        self.target.valid()
            && self.lines != 0
            && self.lines.unsigned_abs() <= 200
            && u32::from(self.x) >= u32::from(self.target.viewport.x)
            && u32::from(self.y) >= u32::from(self.target.viewport.y)
            && u32::from(self.x)
                < u32::from(self.target.viewport.x) + u32::from(self.target.viewport.width)
            && u32::from(self.y)
                < u32::from(self.target.viewport.y) + u32::from(self.target.viewport.height)
    }
}

#[derive(Clone, PartialEq, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct ObservedReply {
    pub(crate) target: Target,
}

guard_parameters! { PrepareParams {
    pub(crate) boot: Secret,
    pub(crate) ownership: Secret,
    pub(crate) preparation: u64,
    pub(crate) source: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) dialog_agent: Option<DialogAgent>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) prompt_agent: Option<DialogAgent>,
    /// The caller's source is a fresh runtime: this binding takes only that process's first prompt.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub(crate) first_prompt: bool,
    #[serde(skip)]
    #[schemars(skip)]
    pub(crate) cancellation: Cancellation,
}}

guard_parameters! { InputParams {
    pub(crate) boot: Secret,
    pub(crate) receipt: Secret,
    pub(crate) source: String,
    pub(crate) operation: u64,
    pub(crate) input: Input,
    #[serde(skip)]
    #[schemars(skip)]
    pub(crate) cancellation: Cancellation,
}}

guard_parameters! { ReleaseParams {
    pub(crate) boot: Secret,
    pub(crate) receipt: Secret,
}}

fn redacted(formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
    formatter.write_str("GuardRequest([redacted])")
}

impl PrepareParams {
    pub(crate) fn valid(&self) -> bool {
        canonical_digest(&self.source)
            && valid_operation(self.preparation)
            && !(self.dialog_agent.is_some() && self.prompt_agent.is_some())
            && (self.prompt_agent.is_none() || super::prompt::STREAM_SUPPORTED)
    }
}
impl InputParams {
    pub(crate) fn valid(&self) -> bool {
        canonical_digest(&self.source)
            && self.operation > 0
            && self.operation <= MAX_OPERATION
            && self.input.valid()
    }
}

#[derive(Clone, PartialEq, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct PreparedReply {
    pub(crate) boot: Secret,
    pub(crate) receipt: Secret,
    pub(crate) target: Target,
    pub(crate) preparation: u64,
    pub(crate) source: String,
}

guard_parameters! { ClaimParams {
    pub(crate) boot: Secret,
    pub(crate) ticket: Secret,
    #[serde(skip)]
    #[schemars(skip)]
    pub(crate) cancellation: Cancellation,
}}

#[derive(Clone, PartialEq, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct OwnershipReply {
    pub(crate) boot: Secret,
    pub(crate) ownership: Secret,
    pub(crate) last_preparation: u64,
}

guard_parameters! { CancelPreparationParams {
    pub(crate) boot: Secret,
    pub(crate) ownership: Secret,
    pub(crate) preparation: u64,
}}

guard_parameters! { RevokeParams {
    pub(crate) boot: Secret,
    pub(crate) ownership: Secret,
}}

pub(crate) fn valid_operation(operation: u64) -> bool {
    operation > 0 && operation <= MAX_OPERATION
}

macro_rules! redacted_debug {
    ($($type:ty),+ $(,)?) => {$(
        impl std::fmt::Debug for $type {
            fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { redacted(formatter) }
        }
    )+};
}
redacted_debug!(
    PrepareParams,
    ObserveParams,
    PromptDigest,
    ObserveAsyncOtherParams,
    ObserveRejectedCodexParams,
    RejectedCodexObservation,
    AsyncOtherEditor,
    ScrollHistoryParams,
    ObservedReply,
    InputParams,
    ReleaseParams,
    PreparedReply,
    ClaimParams,
    OwnershipReply,
    CancelPreparationParams,
    RevokeParams
);

/// The read-only probes whose envelope needs no further validation.
macro_rules! probe_methods {
    () => {
        Method::GuardObserve(_)
            | Method::GuardCapabilities(_)
            | Method::GuardBlockingQuestionCapability(_)
            | Method::GuardBlockingQuestionPagesCapability(_)
            | Method::GuardAsyncOtherCapability(_)
            | Method::GuardFreshCodexUpdateSkipCapability(_)
            | Method::GuardFreshThemeCapability(_)
            | Method::GuardFreshCodexSigninCapability(_)
            | Method::GuardClaudeSettingsTabsCapability(_)
            | Method::GuardClaudeRewindCapability(_)
            | Method::GuardPromptStreamCapability(_)
            | Method::GuardRejectedCodexRecoveryCapability(_)
            | Method::GuardFirstPromptCapability(_)
    };
}
pub(crate) use probe_methods;

macro_rules! guard_methods {
    () => {
        Method::GuardClaim(_)
            | Method::GuardPrepare(_)
            | Method::GuardInput(_)
            | Method::GuardRelease(_)
            | Method::GuardCancelPreparation(_)
            | Method::GuardRevoke(_)
            | crate::guarded_input::protocol::probe_methods!()
            | Method::GuardObserveAsyncOther(_)
            | Method::GuardObserveRejectedCodex(_)
            | Method::GuardScrollHistory(_)
    };
}
pub(crate) use guard_methods;

pub(crate) fn is_guard_method(method: &crate::api::schema::Method) -> bool {
    use crate::api::schema::Method;
    matches!(method, guard_methods!())
}
