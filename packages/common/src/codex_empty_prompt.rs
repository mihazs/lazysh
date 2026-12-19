// Copyright 2026 lazysh contributors. SPDX-License-Identifier: GPL-3.0-or-later
//! Positive proof of the pinned Codex normal idle editor, never a question or literal placeholder.
use super::claude_mirrored_prompt::{visible_block_once, VirtualCaret};

pub fn codex_empty_prompt(
    rows: &[String],
    ink: &[String],
    inverses: &[(usize, usize)],
    seen: &[String],
    caret: VirtualCaret,
) -> bool {
    codex_empty_prompt_block(rows, ink, inverses, caret)
        .is_some_and(|(first, end)| visible_block_once(rows, seen, first, end))
}

pub fn codex_empty_prompt_block(
    rows: &[String],
    ink: &[String],
    inverses: &[(usize, usize)],
    caret: VirtualCaret,
) -> Option<(usize, usize)> {
    if caret.width < 24
        || caret.x != 2
        || caret.y == 0
        || rows.len() != caret.height
        || ink.len() != caret.height
        || caret.y.checked_add(2).is_none_or(|y| y >= caret.height)
        || !inverses.is_empty()
    {
        return None;
    }
    let y = caret.y;
    let row = rows[y].trim_end();
    if !matches!(
        row,
        "› Ask Codex to do anything" | "› Ask a follow-up question"
    ) {
        return None;
    }
    let body = ink[y].as_bytes().get(2..)?;
    if body.is_empty()
        || body.len() != row.chars().count() - 2
        || body.iter().any(|style| !matches!(style, b'f' | b' '))
    {
        return None;
    }
    let rule = |row: &str| row.chars().count() == caret.width && row.chars().all(|c| c == '─');
    let (first, footer) = if rule(&rows[y - 1]) && rule(&rows[y + 1]) {
        (y - 1, y + 2)
    } else if rows[y + 1].trim().is_empty() {
        (y, y + 2)
    } else {
        return None;
    };
    let end = codex_idle_footer(rows, footer)?;
    Some((first, end))
}

/// Positive proof of the normal idle footer below a Codex editor.
pub fn codex_idle_footer(rows: &[String], footer: usize) -> Option<usize> {
    let last = rows.iter().rposition(|row| !row.trim().is_empty())?;
    if last < footer
        || last > footer + 1
        || rows[footer..=last].iter().any(|row| {
            row.contains("esc to interrupt") || row.contains("question") || row.contains("queued")
        })
    {
        return None;
    }
    let shortcuts = |row: &str| {
        row.trim() == "? for shortcuts" || row.trim() == "← for agents · ? for shortcuts"
    };
    let model = |row: &str| {
        row.starts_with("  ")
            && row
                .trim()
                .split_once(" · ")
                .is_some_and(|(left, right)| !left.is_empty() && !right.is_empty())
    };
    let recognized = if last == footer {
        shortcuts(&rows[footer]) || model(&rows[footer])
    } else {
        model(&rows[footer]) && shortcuts(&rows[last])
    };
    recognized.then_some(last + 1)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn literal_placeholder_and_changed_footers_are_not_empty() {
        let rule = "─".repeat(100);
        let rows = vec![
            rule.clone(),
            "› Ask Codex to do anything".into(),
            rule,
            "  gpt-5.4 default · /owned".into(),
            "  ← for agents · ? for shortcuts".into(),
        ];
        let mut ink = vec![String::new(); rows.len()];
        ink[1] = "t fff fffff ff ff ffffffff".into();
        let caret = VirtualCaret {
            x: 2,
            y: 1,
            width: 100,
            height: rows.len(),
        };
        assert!(codex_empty_prompt(&rows, &ink, &[], &rows, caret));
        let mut literal = ink.clone();
        literal[1] = literal[1].replace('f', "t");
        assert!(!codex_empty_prompt(&rows, &literal, &[], &rows, caret));
        let mut changed = rows.clone();
        changed[4] = "  1 question · Shift+Left".into();
        assert!(!codex_empty_prompt(&changed, &ink, &[], &changed, caret));
        assert!(!codex_empty_prompt(
            &rows,
            &ink,
            &[],
            &rows,
            VirtualCaret { x: 26, ..caret }
        ));
    }
    #[test]
    fn real_codex_placeholder_style_is_not_the_literal_prompt() {
        use super::super::terminal_ink::HostScreen;
        let rule = "─".repeat(100);
        let footer = "  gpt-5.4 default · /owned";
        let shortcut = "  ← for agents · ? for shortcuts";
        let seen = vec![
            rule.clone(),
            "› Ask Codex to do anything".into(),
            rule.clone(),
            footer.into(),
            shortcut.into(),
        ];
        // Codex 0.175.0 in isolated tmux: ghost uses SGR 2, literal text is normal even when its caret is at column 2.
        for (body, expected) in [
            ("\u{1b}[2mAsk Codex to do anything\u{1b}[0m", true),
            ("Ask Codex to do anything", false),
        ] {
            let raw = format!(
                "{rule}\n\u{1b}[1m\u{1b}[39m›\u{1b}[0m {body}\n{rule}\n{footer}\n{shortcut}"
            );
            let screen = HostScreen::parse(&raw);
            assert_eq!(
                codex_empty_prompt(
                    &screen.rows,
                    &screen.ink,
                    screen.inverse_cells.as_deref().unwrap(),
                    &seen,
                    VirtualCaret {
                        x: 2,
                        y: 1,
                        width: 100,
                        height: 5
                    }
                ),
                expected
            );
        }
    }
}
