// Copyright 2026 lazysh contributors. SPDX-License-Identifier: GPL-3.0-or-later
use lazysh_common::claude_mirrored_prompt::VirtualCaret;
use lazysh_common::codex_empty_prompt::RejectedCodexEditor;

// Owned Codex 0.175.0 with a disposable profile and a disabled network. Replayed through the exact
// managed Ghostty viewport at 73×30. The styled bytes are identical after one C-e, with x 2→32.
// Fixture files normalize newline encoding and remove trailing unstyled padding.
const REJECTED: &str = include_str!("fixtures/codex-0.175-managed-rejected.ansi");
const CLEARED: &str = include_str!("fixtures/codex-0.175-managed-cleared.ansi");
const PROVIDED: usize = 1_100_000;
const CARET: VirtualCaret = VirtualCaret {
    x: 2,
    y: 11,
    width: 73,
    height: 30,
};

#[test]
fn managed_rejected_editor_requires_current_styled_refusal_and_exact_caret() {
    assert!(RejectedCodexEditor::observe(REJECTED, CARET, true, PROVIDED).is_some());
    for changed in [
        REJECTED.replace("\x1b[38;5;1m", "\x1b[38;5;5m"),
        REJECTED.replace("\x1b[38;5;6m", "\x1b[38;5;5m"),
        REJECTED.replace("\x1b[38;5;1m", "\x1b[2;31m"),
        REJECTED.replace("1048576", "1100001"),
        REJECTED.replace("(1100000", "(1100001"),
        REJECTED.replace("provided).", "omitted)."),
        REJECTED.replace("1100000 chars", "1099999 chars"),
        REJECTED.replace("›", "❯"),
        REJECTED.replace("gpt-5.4 default", "⚠ 1 warning"),
        REJECTED.replacen(
            "provided).\x1b[0m\n\n",
            "provided).\x1b[0m\n• New activity\n",
            1,
        ),
        format!("{REJECTED}\n  1 question · Shift+Left"),
        format!("{REJECTED}\n  ⚠ 1 warning · f2 to view"),
    ] {
        assert_ne!(changed, REJECTED);
        assert!(RejectedCodexEditor::observe(&changed, CARET, true, PROVIDED).is_none());
    }
    let historic_duplicate = REJECTED
        .replacen(
            "  Astra performance at a lower cost.",
            "\x1b[31m■ Message exceeds the maximum length of 1 characters (1100000\x1b[0m",
            1,
        )
        .replacen(
            "\n\n\x1b[0m\x1b[38;5;1m■",
            "\n\x1b[31mprovided).\x1b[0m\n\x1b[0m\x1b[38;5;1m■",
            1,
        );
    assert_eq!(historic_duplicate.matches("Message exceeds").count(), 2);
    assert!(RejectedCodexEditor::observe(&historic_duplicate, CARET, true, PROVIDED).is_none());
    for caret in [
        VirtualCaret { x: 1, ..CARET },
        VirtualCaret { x: 33, ..CARET },
        VirtualCaret { y: 10, ..CARET },
        VirtualCaret { height: 9, ..CARET },
    ] {
        assert!(RejectedCodexEditor::observe(REJECTED, caret, true, PROVIDED).is_none());
    }
    assert!(RejectedCodexEditor::observe(REJECTED, CARET, false, PROVIDED).is_none());
}

#[test]
fn managed_rejected_editor_accepts_only_exact_end_then_positive_empty() {
    let observed = RejectedCodexEditor::observe(REJECTED, CARET, true, PROVIDED).unwrap();
    let end = VirtualCaret { x: 32, ..CARET };
    assert_eq!(observed.logical_end(), end.x);
    assert!(observed.at_end(REJECTED, end, true));
    assert!(!observed.at_end(REJECTED, CARET, true));
    assert!(!observed.at_end(REJECTED, end, false));
    let repaint = REJECTED.replace("48;5;237", "48;5;238");
    assert!(!observed.at_end(&repaint, end, true));
    assert!(observed.cleared(CLEARED, CARET, true));
    assert!(!observed.cleared(CLEARED, end, true));
    assert!(!observed.cleared(CLEARED, CARET, false));
    for changed in [
        REJECTED.into(),
        CLEARED.replace("\x1b[2m\x1b[48;5;237mAsk", "\x1b[48;5;237mAsk"),
        CLEARED.replace("provided).", "omitted)."),
        CLEARED.replace("default", "high"),
        format!("{CLEARED}\n  ⚠ 1 warning · f2 to view"),
    ] {
        assert_ne!(changed, CLEARED);
        assert!(!observed.cleared(&changed, CARET, true));
    }
}

#[test]
fn managed_rejected_editor_only_reassembles_a_full_width_in_word_wrap() {
    let prefix = "■ Message exceeds the maximum length of 1048576 characters (1100000 provi";
    assert_eq!(prefix.chars().count(), CARET.width);
    let full = REJECTED
        .replace("(1100000", "(1100000 provi")
        .replace("provided).", "ded).");
    assert!(RejectedCodexEditor::observe(&full, CARET, true, PROVIDED).is_some());
    let clipped = full.replace(" provi", " prov").replace("ded).", "ided).");
    assert!(RejectedCodexEditor::observe(&clipped, CARET, true, PROVIDED).is_none());
}

// Codex 0.180.0 in an owned, network-isolated 100×30 tmux (`capture-pane -ep`). Without a colour
// reply it rules the editor; with one it pads it with shaded blank rows. Path replaced.
#[test]
fn current_codex_editor_is_recognized_with_rules_or_shaded_padding() {
    let caret = VirtualCaret {
        x: 2,
        y: 26,
        width: 100,
        height: 30,
    };
    for (rejected, cleared) in [
        (
            include_str!("fixtures/codex-0.180-ruled-rejected.ansi"),
            include_str!("fixtures/codex-0.180-ruled-cleared.ansi"),
        ),
        (
            include_str!("fixtures/codex-0.180-shaded-rejected.ansi"),
            include_str!("fixtures/codex-0.180-shaded-cleared.ansi"),
        ),
    ] {
        let editor = RejectedCodexEditor::observe(rejected, caret, true, PROVIDED).unwrap();
        assert!(editor.at_end(rejected, VirtualCaret { x: 32, ..caret }, true));
        assert!(editor.cleared(cleared, caret, true));
        assert!(!editor.cleared(rejected, caret, true));
    }
    // One rule without its pair is neither layout.
    let ruled = include_str!("fixtures/codex-0.180-ruled-rejected.ansi");
    let half = ruled.replacen('─', " ", 1);
    assert!(RejectedCodexEditor::observe(&half, caret, true, PROVIDED).is_none());
}
