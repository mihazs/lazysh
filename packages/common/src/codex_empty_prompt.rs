// Copyright 2026 lazysh contributors. SPDX-License-Identifier: GPL-3.0-or-later
//! Positive proof of the pinned Codex normal idle editor, never a question or literal placeholder.
use super::claude_mirrored_prompt::{visible_block_once, VirtualCaret};
use super::terminal_ink::{HostScreen, SCREEN_COLUMNS, SCREEN_ROWS};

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
    codex_prompt_block(rows, ink, inverses, caret, "")
}

/// Exact normal single-line input and physical End caret, for a fresh literal-only send.
pub fn codex_typed_prompt(
    rows: &[String],
    ink: &[String],
    inverses: &[(usize, usize)],
    seen: &[String],
    caret: VirtualCaret,
    expected: &str,
) -> bool {
    !expected.is_empty()
        && codex_prompt_block(rows, ink, inverses, caret, expected)
            .is_some_and(|(first, end)| visible_block_once(rows, seen, first, end))
}

fn codex_prompt_block(
    rows: &[String],
    ink: &[String],
    inverses: &[(usize, usize)],
    caret: VirtualCaret,
    expected: &str,
) -> Option<(usize, usize)> {
    if caret.width < 24
        || caret.x != expected.len().checked_add(2)?
        || expected.len().checked_add(3)? >= caret.width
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
    let body = ink[y].as_bytes().get(2..)?;
    let valid_body = if expected.is_empty() {
        matches!(
            row,
            "› Ask Codex to do anything" | "› Ask a follow-up question"
        ) && !body.is_empty()
            && body.len() == row.chars().count() - 2
            && body.iter().all(|style| matches!(style, b'f' | b' '))
    } else {
        expected.bytes().all(|byte| (b' '..=b'~').contains(&byte))
            && expected.trim() == expected
            && row.strip_prefix("› ") == Some(expected)
            && body.len() == expected.len()
            && expected
                .bytes()
                .zip(body)
                .all(|(byte, style)| *style == if byte == b' ' { b' ' } else { b't' })
    };
    if !valid_body {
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

/// Positive proof of the normal idle footer below a Codex editor: the status line, which Codex 0.180.0 wraps onto
/// indented rows in a narrow pane, and the hint row. A wrapped status line counts only with the hint row that ends it.
pub fn codex_idle_footer(rows: &[String], footer: usize) -> Option<usize> {
    let last = rows.iter().rposition(|row| !row.trim().is_empty())?;
    if last < footer
        || last > footer + 4
        || rows[footer..=last].iter().any(|row| {
            row.contains("esc to interrupt") || row.contains("question") || row.contains("queued")
        })
    {
        return None;
    }
    let shortcuts = |row: &str| row == "? for shortcuts" || row == "← for agents · ? for shortcuts";
    // A warning count shares the hint row and, in a narrow pane, takes the place of the shortcuts.
    let hint = |row: &str| match row.trim().split_once('⚠') {
        None => shortcuts(row.trim()),
        Some((left, warning)) => {
            let left = left.trim_end();
            (shortcuts(left) || left == "← for agents" || left.is_empty())
                && warning.ends_with("· f2 to view")
        }
    };
    let status = |rows: &[String]| {
        let indented = |row: &String| {
            row.strip_prefix("  ")
                .is_some_and(|rest| rest.starts_with(|c: char| !c.is_whitespace()))
        };
        let joined = rows.iter().map(|row| row.trim()).collect::<Vec<_>>();
        rows.first().is_some_and(|row| row.starts_with("  "))
            && rows[1..].iter().all(indented)
            && joined
                .join(" ")
                .split_once(" · ")
                .is_some_and(|(left, right)| !left.is_empty() && !right.is_empty())
    };
    let recognized = if last == footer {
        shortcuts(rows[footer].trim()) || status(&rows[footer..=last])
    } else {
        status(&rows[footer..last]) && hint(&rows[last])
    };
    recognized.then_some(last + 1)
}

/// A styled, currently rejected borderless editor. The visible token does not identify its hidden text.
pub struct RejectedCodexEditor {
    before: HostScreen,
    ansi: String,
    caret: VirtualCaret,
    logical_end: usize,
}

impl RejectedCodexEditor {
    /// The caller must already own the live runtime and the recorded attempt for `provided`.
    pub fn observe(
        ansi: &str,
        caret: VirtualCaret,
        visible: bool,
        provided: usize,
    ) -> Option<Self> {
        let before = editor_screen(ansi, caret, visible)?;
        let y = caret.y;
        let token = format!("› [Pasted Content {provided} chars]");
        let logical_end = token.chars().count();
        if y < 2
            || y + 2 >= caret.height
            || !(2..=logical_end).contains(&caret.x)
            || logical_end >= caret.width
            || before.rows[y].trim_end() != token
            || !before.rows[y - 1].trim().is_empty()
            || !before.rows[y + 1].trim().is_empty()
            || before.ink[y].len() != logical_end
            || !only_style(before.ink[y].get(2..)?, b't')
            || before.colors[y].len() != logical_end
            || !only_style(before.colors[y].get(2..)?, b'c')
        {
            return None;
        }
        let end = codex_idle_footer(&before.rows, y + 2)?;
        if before.rows[y + 2..end].iter().any(|row| row.contains('⚠')) {
            return None;
        }
        let history = &before.rows[..y];
        let last_text = history.iter().rposition(|row| !row.trim().is_empty())?;
        let mut warnings = history.iter().enumerate().filter_map(|(start, row)| {
            row.trim_start().starts_with("■ ").then_some(())?;
            refusal_warning_end(history, &before, start, caret.width, provided)
        });
        if warnings.next() != Some(last_text) || warnings.next().is_some() {
            return None;
        }
        Some(Self {
            before,
            ansi: ansi.into(),
            caret,
            logical_end,
        })
    }

    pub fn logical_end(&self) -> usize {
        self.logical_end
    }

    /// Readback before Clear. Foreground/background style and the rest of the viewport must stay exact.
    pub fn at_end(&self, ansi: &str, caret: VirtualCaret, visible: bool) -> bool {
        visible
            && caret
                == VirtualCaret {
                    x: self.logical_end,
                    ..self.caret
                }
            && ansi == self.ansi
    }

    /// Readback after Clear. The old rejection can stay in history, while the editor becomes positively empty.
    pub fn cleared(&self, ansi: &str, caret: VirtualCaret, visible: bool) -> bool {
        let y = self.caret.y;
        if caret != (VirtualCaret { x: 2, ..self.caret }) {
            return false;
        }
        let Some(after) = editor_screen(ansi, caret, visible) else {
            return false;
        };
        after.rows[..y] == self.before.rows[..y]
            && after.ink[..y] == self.before.ink[..y]
            && after.colors[..y] == self.before.colors[..y]
            && after.rows[y + 2] == self.before.rows[y + 2]
            && codex_empty_prompt_block(&after.rows, &after.ink, &[], caret).is_some()
    }
}

fn editor_screen(ansi: &str, caret: VirtualCaret, visible: bool) -> Option<HostScreen> {
    if !visible
        || caret.width > SCREEN_COLUMNS
        || caret.height > SCREEN_ROWS
        || caret.x >= caret.width
        || caret.y >= caret.height
    {
        return None;
    }
    let mut screen = HostScreen::parse(ansi);
    if screen.rows.len() > caret.height || !screen.inverse_cells.as_ref()?.is_empty() {
        return None;
    }
    screen.rows.resize(caret.height, String::new());
    screen.ink.resize(caret.height, String::new());
    screen.colors.resize(caret.height, String::new());
    Some(screen)
}

fn only_style(style: &str, expected: u8) -> bool {
    style.bytes().all(|byte| byte == b' ' || byte == expected)
}

fn refusal_warning_end(
    history: &[String],
    screen: &HostScreen,
    start: usize,
    width: usize,
    provided: usize,
) -> Option<usize> {
    let suffix = format!(" characters ({provided} provided).");
    let mut joined = vec![String::new()];
    for (offset, row) in history[start..].iter().take(4).enumerate() {
        let index = start + offset;
        let line = row.trim();
        let style = screen.colors.get(index)?;
        let ink = screen.ink.get(index)?;
        if line.is_empty()
            || style.len() != row.trim_end().chars().count()
            || !only_style(style, b'r')
            || !only_style(ink, b't')
        {
            return None;
        }
        // A physical full-width row can wrap within a word. Short rows may only split between words.
        let split_word = offset > 0 && history[index - 1].trim_end().chars().count() == width;
        joined = joined
            .into_iter()
            .flat_map(|prefix| {
                let separated = if offset == 0 {
                    line.into()
                } else {
                    format!("{prefix} {line}")
                };
                [
                    Some(separated),
                    split_word.then(|| format!("{prefix}{line}")),
                ]
                .into_iter()
                .flatten()
            })
            .collect();
        let matches = joined
            .iter()
            .filter(|message| {
                message
                    .strip_prefix("■ Message exceeds the maximum length of ")
                    .and_then(|rest| rest.strip_suffix(&suffix))
                    .and_then(|limit| limit.parse::<usize>().ok())
                    .is_some_and(|limit| limit > 0 && limit < provided)
            })
            .count();
        if matches > 0 {
            return (matches == 1).then_some(index);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    /// Codex 0.180.0 in a 45x20 tmux pane: the status line wraps, and a warning takes the place of the shortcuts.
    #[test]
    fn real_codex_wrapped_status_line_is_an_idle_footer() {
        for ansi in [
            include_str!("../tests/fixtures/codex-0.180.0-empty-wrapped-status.ansi"),
            include_str!("../tests/fixtures/codex-0.180.0-empty-wrapped-status-warning.ansi"),
        ] {
            let mut screen = HostScreen::parse(ansi);
            screen.rows.resize(20, String::new());
            screen.ink.resize(20, String::new());
            let caret = VirtualCaret {
                x: 2,
                y: 15,
                width: 45,
                height: 20,
            };
            let seen = screen.rows[14..].to_vec();
            assert!(codex_empty_prompt(
                &screen.rows,
                &screen.ink,
                &[],
                &seen,
                caret
            ));
            // A wrapped status line counts only with the hint row that ends it.
            let mut rows = screen.rows.clone();
            rows[19] = "  Press enter to confirm".into();
            assert!(codex_empty_prompt_block(&rows, &screen.ink, &[], caret).is_none());
        }
    }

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
        let value = "Ask Codex to do anything";
        let end = VirtualCaret {
            x: value.len() + 2,
            ..caret
        };
        assert!(codex_typed_prompt(&rows, &literal, &[], &rows, end, value));
        assert!(!codex_typed_prompt(&rows, &ink, &[], &rows, end, value));
        assert!(!codex_typed_prompt(
            &rows,
            &literal,
            &[],
            &rows,
            caret,
            value
        ));
        assert!(!codex_typed_prompt(
            &rows,
            &literal,
            &[],
            &rows,
            end,
            "another value"
        ));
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
