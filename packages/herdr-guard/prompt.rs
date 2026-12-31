// Copyright 2026 lazysh contributors. SPDX-License-Identifier: Apache-2.0
//! A receipt-owned, non-PTY prompt stage. No input is written while accumulating.
use super::{
    claude_mirrored_prompt::VirtualCaret,
    codex_empty_prompt::RejectedCodexEditor,
    protocol::{
        DialogKey, DialogProcess, RejectedCodexObservation, RejectedCodexPhase,
        RejectedCodexProgress, RejectedCodexRecovery,
    },
    terminal_ink::HostScreen,
};
use sha2::{Digest, Sha256};
use std::time::Instant;

const PREFIX: &[u8] = b"\x1b[200~";
const SUFFIX: &[u8] = b"\x1b[201~";

pub(crate) struct PromptStage {
    pub(crate) process: DialogProcess,
    pub(crate) touched: Instant,
    frame: Vec<u8>,
    pub(crate) characters: usize,
    digest: Sha256,
    sealed: Option<String>,
}

impl PromptStage {
    pub(crate) fn new(process: DialogProcess, now: Instant) -> Self {
        Self {
            process,
            touched: now,
            frame: PREFIX.to_vec(),
            characters: 0,
            digest: Sha256::new(),
            sealed: None,
        }
    }

    pub(crate) fn sealed(&self) -> bool {
        self.sealed.is_some()
    }

    /// Store the literal bytes, never a shell argument or a partially pasted editor.
    /// Reserve fallibly and avoid copying the aggregate buffer again at commit.
    pub(crate) fn append(
        &mut self,
        text: &str,
        last: bool,
        now: Instant,
    ) -> Result<Option<String>, &'static str> {
        if self.sealed() {
            return Err("guard_stale");
        }
        self.frame
            .try_reserve(text.len() + if last { SUFFIX.len() } else { 0 })
            .map_err(|_| "guard_unavailable")?;
        self.characters = self
            .characters
            .checked_add(text.chars().count())
            .ok_or("guard_unavailable")?;
        self.frame.extend_from_slice(text.as_bytes());
        self.digest.update(text.as_bytes());
        if last {
            self.frame.extend_from_slice(SUFFIX);
            self.sealed = Some(format!("{:x}", self.digest.clone().finalize()));
        }
        self.touched = now;
        Ok(self.sealed.clone())
    }

    pub(crate) fn finish(self) -> Result<(bytes::Bytes, String), &'static str> {
        let digest = self.sealed.ok_or("guard_stale")?;
        Ok((bytes::Bytes::from(self.frame), digest))
    }
}

/// An admitted recovery belongs to one receipt and expires without extending its lease.
pub(crate) struct RejectedRecovery {
    pub(crate) started: Instant,
    proposal: RejectedCodexRecovery,
    editor: RejectedCodexEditor,
    clear_admitted: bool,
}
pub(crate) fn observe_rejected_codex(
    snapshot: &crate::pane::VisibleCaretSnapshot,
    provided: usize,
) -> Option<(RejectedCodexObservation, RejectedCodexEditor)> {
    let caret = recovery_caret(snapshot);
    let editor =
        RejectedCodexEditor::observe(&snapshot.text, caret, snapshot.cursor.visible, provided)?;
    let mut seen = HostScreen::parse(&snapshot.text).rows;
    for row in &mut seen {
        row.truncate(row.trim_end().len());
    }
    seen.resize(caret.height, String::new());
    let observed = RejectedCodexObservation {
        seen,
        provided,
        x: caret.x,
        y: caret.y,
        width: caret.width,
    };
    observed.valid().then_some((observed, editor))
}

impl RejectedRecovery {
    pub(crate) fn start(
        proposal: RejectedCodexRecovery,
        snapshot: &crate::pane::VisibleCaretSnapshot,
        now: Instant,
    ) -> Option<Self> {
        let (observed, editor) = observe_rejected_codex(snapshot, proposal.provided)?;
        if [proposal.x, proposal.y, proposal.width] != [observed.x, observed.y, observed.width]
            || observed
                .seen
                .iter()
                .map(|row| row.trim_end())
                .ne(proposal.seen.iter().map(|row| row.trim_end()))
        {
            return None;
        }
        Some(Self {
            started: now,
            proposal,
            editor,
            clear_admitted: false,
        })
    }

    pub(crate) fn step(
        &mut self,
        proposal: &RejectedCodexRecovery,
        snapshot: &crate::pane::VisibleCaretSnapshot,
    ) -> Result<(RejectedCodexProgress, Option<DialogKey>), &'static str> {
        if !self.proposal.same_editor(proposal) {
            return Err("guard_stale");
        }
        let caret = recovery_caret(snapshot);
        let ansi = &snapshot.text;
        let visible = snapshot.cursor.visible;
        match (proposal.phase, self.clear_admitted) {
            (RejectedCodexPhase::Clear, false) => {
                if self.editor.at_end(ansi, caret, visible) {
                    self.clear_admitted = true;
                    Ok((RejectedCodexProgress::Ended, Some(DialogKey::ClearQuestion)))
                } else if caret.x == self.proposal.x
                    && self.editor.at_end(
                        ansi,
                        VirtualCaret {
                            x: self.editor.logical_end(),
                            ..caret
                        },
                        visible,
                    )
                {
                    Ok((RejectedCodexProgress::Pending, None))
                } else {
                    Err("guard_stale")
                }
            }
            (RejectedCodexPhase::Verify, true) => {
                if self.editor.cleared(ansi, caret, visible) {
                    Ok((RejectedCodexProgress::Cleared, None))
                } else if self.editor.at_end(ansi, caret, visible) {
                    Ok((RejectedCodexProgress::Pending, None))
                } else {
                    Err("guard_stale")
                }
            }
            _ => Err("guard_stale"),
        }
    }
}
fn recovery_caret(snapshot: &crate::pane::VisibleCaretSnapshot) -> VirtualCaret {
    VirtualCaret {
        x: usize::from(snapshot.cursor.x),
        y: usize::from(snapshot.cursor.y),
        width: usize::from(snapshot.width),
        height: usize::from(snapshot.height),
    }
}

/// Only positively empty pinned normal editors. A bare Claude mark with its
/// virtual caret at column two can hide trailing blanks, so the bare mark
/// needs a faint suggestion, the pinned empty-editor navigation affordance, or
/// `untouched`: nobody typed since the agent started. At Claude 2.1.326,
/// typing three spaces and going Home hides the footer hint; clearing restores it.
/// At 2.1.354 the hint also leaves by itself about ten seconds after the start.
/// Unlike the tmux logical-End flow we never assume a queued caret key was
/// consumed just because the prior screen still looks unchanged.
pub(crate) fn positive_empty_prompt(
    snapshot: crate::pane::VisibleCaretSnapshot,
    agent: super::protocol::DialogAgent,
    seen: &[String],
    untouched: bool,
) -> bool {
    use super::{
        claude_mirrored_prompt::claude_mirrored_prompt,
        codex_empty_prompt::codex_empty_prompt,
        protocol::DialogAgent,
        terminal_ink::{HostScreen, SCREEN_COLUMNS, SCREEN_ROWS},
    };
    let caret = recovery_caret(&snapshot);
    if !snapshot.bracketed_paste || caret.width > SCREEN_COLUMNS || caret.height > SCREEN_ROWS {
        return false;
    }
    let HostScreen {
        mut rows,
        mut ink,
        inverse_cells,
        ..
    } = HostScreen::parse(&snapshot.text);
    if rows.len() > caret.height {
        return false;
    }
    rows.resize(caret.height, String::new());
    ink.resize(caret.height, String::new());
    let Some(inverses) = inverse_cells else {
        return false;
    };
    match agent {
        DialogAgent::Claude => {
            let ghost = ink
                .get(caret.y)
                .and_then(|row| row.as_bytes().get(2..))
                .is_some_and(|body| body.contains(&b'f'));
            let empty_navigation = rows.get(caret.y + 2).is_some_and(|footer| {
                footer.split(" · ").any(|segment| {
                    segment
                        .strip_prefix("← for agents")
                        .is_some_and(|tail| tail.is_empty() || tail.starts_with("  "))
                })
            });
            !snapshot.cursor.visible
                && (ghost || empty_navigation || untouched)
                && claude_mirrored_prompt(&rows, &ink, &inverses, seen, caret, "") == Some(true)
        }
        DialogAgent::Codex => {
            snapshot.cursor.visible && codex_empty_prompt(&rows, &ink, &inverses, seen, caret)
        }
    }
}

/// This capability is opt-in for the managed build and the process proof
/// platform exercised by its owned acceptance fixture.
pub(crate) const STREAM_SUPPORTED: bool =
    cfg!(all(feature = "lazysh-managed", target_os = "linux"));

#[cfg(test)]
mod tests {
    use super::*;
    use crate::guarded_input::protocol::DialogAgent;

    #[test]
    fn only_a_positively_empty_styled_editor_with_live_paste_mode_is_admitted() {
        let rule = "─".repeat(80);
        for (agent, mark, ghost, footer, visible) in [
            (
                DialogAgent::Claude,
                "❯",
                "Try something",
                "  ⏸ manual mode on",
                false,
            ),
            (
                DialogAgent::Codex,
                "›",
                "Ask Codex to do anything",
                "  gpt-5.4 default · /owned",
                true,
            ),
        ] {
            let seen = vec![
                rule.clone(),
                format!("{mark} {ghost}"),
                rule.clone(),
                footer.into(),
            ];
            let snapshot = |body: &str, x, paste| crate::pane::VisibleCaretSnapshot {
                text: format!("\n{rule}\n{mark} {body}\n{rule}\n{footer}"),
                cursor: crate::pane::TerminalCursorState {
                    x,
                    y: 2,
                    visible,
                    shape: 0,
                },
                width: 80,
                height: 24,
                bracketed_paste: paste,
            };
            let styled = if visible {
                format!("\x1b[2m{ghost}\x1b[0m")
            } else {
                format!("\x1b[2;7m{}\x1b[27m{}\x1b[0m", &ghost[..1], &ghost[1..])
            };
            assert!(positive_empty_prompt(
                snapshot(&styled, 2, true),
                agent,
                &seen,
                false
            ));
            assert!(!positive_empty_prompt(
                snapshot(ghost, 2, true),
                agent,
                &seen,
                false
            ));
            assert!(!positive_empty_prompt(
                snapshot(&styled, 2, false),
                agent,
                &seen,
                false
            ));
            assert!(!positive_empty_prompt(
                snapshot(&styled, 3, true),
                agent,
                &seen,
                false
            ));
            assert!(!positive_empty_prompt(
                snapshot(&styled, 2, true),
                agent,
                &seen[1..],
                false
            ));
            let mut bare = seen.clone();
            bare[1] = mark.into();
            assert!(!positive_empty_prompt(
                snapshot("\x1b[7m \x1b[27m", 2, true),
                agent,
                &bare,
                false
            ));
        }
    }

    #[test]
    fn pinned_claude_empty_navigation_disambiguates_the_same_bare_virtual_caret() {
        // Actual 2.1.326 at 100×30 in an isolated synthetic directory. The bare
        // inverse blank and hidden physical caret are identical with 3 spaces
        // at Home; only the empty navigation affordance is absent then.
        let rule = "─".repeat(100);
        let base = "  ⏵⏵ auto mode on (shift+tab to cycle)";
        let hint = " · ← for agents                           ◐ medium · /effort";
        let gone = "                                          ◐ medium · /effort";
        for (suffix, body, untouched, expected) in [
            (hint, "", false, true),
            (gone, "", false, false),
            // The hint left by itself: only a pane nobody typed into is still empty.
            (gone, "", true, true),
            (gone, "typed", true, false),
        ] {
            let footer = format!("{base}{suffix}");
            let seen = vec![rule.clone(), "❯".into(), rule.clone(), footer.clone()];
            let snapshot = crate::pane::VisibleCaretSnapshot {
                text: format!("\n{rule}\n❯\u{a0}{body}\x1b[7m \x1b[0m\n{rule}\n{footer}"),
                cursor: crate::pane::TerminalCursorState {
                    x: 2 + body.len() as u16,
                    y: 2,
                    visible: false,
                    shape: 0,
                },
                width: 100,
                height: 30,
                bracketed_paste: true,
            };
            assert_eq!(
                positive_empty_prompt(snapshot, DialogAgent::Claude, &seen, untouched),
                expected
            );
        }
    }

    #[test]
    fn stage_has_no_total_wire_ceiling_and_seals_exact_unframed_bytes() {
        let now = Instant::now();
        let mut stage = PromptStage::new((DialogAgent::Codex, 1, 2, 3), now);
        let chunk = "é".repeat(2048);
        for _ in 0..256 {
            assert_eq!(stage.append(&chunk, false, now).unwrap(), None);
        }
        let digest = stage.append("tail\n\t🙂", true, now).unwrap().unwrap();
        assert!(stage.append("not another prompt", true, now).is_err());
        let (frame, sealed) = stage.finish().unwrap();
        let raw = &frame[PREFIX.len()..frame.len() - SUFFIX.len()];
        assert!(raw.len() > 1024 * 1024);
        assert!(frame.starts_with(PREFIX) && frame.ends_with(SUFFIX));
        assert_eq!(raw, (chunk.repeat(256) + "tail\n\t🙂").as_bytes());
        assert_eq!(digest, format!("{:x}", Sha256::digest(raw)));
        assert_eq!(sealed, digest);
    }
}
