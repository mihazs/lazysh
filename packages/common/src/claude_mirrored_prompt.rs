// Copyright 2026 lazysh contributors. SPDX-License-Identifier: GPL-3.0-or-later
//! Proof of the visible Claude editor before submitting already mirrored text.
//! The host must confirm the logical boundaries with live caret observations.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct VirtualCaret {
    pub x: usize,
    pub y: usize,
    pub width: usize,
    pub height: usize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct EditorCell {
    pub x: usize,
    pub y: usize,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VisibleMirrorLayout {
    pub logical_lines: Vec<(EditorCell, EditorCell)>,
    /// The last cell reachable with Left from the beginning of the continuation row, then that continuation cell.
    pub soft_wraps: Vec<(EditorCell, EditorCell)>,
    pub width: usize,
}

/// Project the coordinates for the expected draft over an already recognized complete editor body.
/// Its rows exclude the two-column prompt or continuation prefix. A matching projection still
/// needs actual caret readback at each logical boundary and wrap before it can authorize input.
pub fn visible_mirror_layout(
    rows: &[&str],
    first_y: usize,
    width: usize,
    expected: &str,
) -> Option<VisibleMirrorLayout> {
    if rows.is_empty()
        || expected.is_empty()
        || !expected
            .bytes()
            .all(|byte| byte == b'\n' || (b' '..=b'~').contains(&byte))
        || expected.trim_end() != expected
        || expected
            .lines()
            .any(|line| line.is_empty() || line.trim() != line)
        || expected.contains("[Pasted ")
        || expected.contains("[Image ")
    {
        return None;
    }
    let mut layout = VisibleMirrorLayout {
        logical_lines: Vec::new(),
        soft_wraps: Vec::new(),
        width,
    };
    let mut remaining = expected;
    let mut start = EditorCell { x: 2, y: first_y };
    for (offset, &row) in rows.iter().enumerate() {
        if row.is_empty() || !row.bytes().all(|byte| (b' '..=b'~').contains(&byte)) {
            return None;
        }
        let y = first_y.checked_add(offset)?;
        let x = row.len().checked_add(2)?;
        let next = EditorCell {
            x: 2,
            y: y.checked_add(1)?,
        };
        remaining = remaining.strip_prefix(row)?;
        if remaining.is_empty() {
            if offset + 1 != rows.len() || x >= width {
                return None;
            }
            layout.logical_lines.push((start, EditorCell { x, y }));
            return Some(layout);
        }
        if let Some(line) = remaining.strip_prefix('\n') {
            if x >= width {
                return None;
            }
            layout.logical_lines.push((start, EditorCell { x, y }));
            remaining = line;
            start = next;
        } else {
            let continuation = remaining.trim_start_matches(' ');
            let spaces = remaining.len() - continuation.len();
            let edge = x.checked_add(spaces)?.checked_sub(1)?;
            if edge >= width {
                return None;
            }
            layout.soft_wraps.push((EditorCell { x: edge, y }, next));
            remaining = continuation;
        }
    }
    None
}

/// The captured, non-faint, unwrapped editor must match the exact draft the person is sending.
/// The boolean says whether the inverse virtual caret appears at the end. Even a true result
/// before End is not sufficient: trailing blanks can be hidden with a caret to their left.
/// An empty draft is the bare idle prompt: only faint suggestion text may follow its mark.
pub fn claude_mirrored_prompt(
    rows: &[String],
    ink: &[String],
    inverse_cells: &[(usize, usize)],
    seen: &[String],
    caret: VirtualCaret,
    expected: &str,
) -> Option<bool> {
    if expected.is_empty() {
        claude_mirrored_frame(rows, ink, inverse_cells, seen, caret, expected)?;
        return (caret.x == 2 && seen.len() == 4).then_some(true);
    }
    if expected.contains('\n') || expected.len().checked_add(3)? >= caret.width {
        return None;
    }
    let layout = claude_mirrored_layout(rows, ink, inverse_cells, seen, caret, expected)?;
    let [(start, end)] = layout.logical_lines.as_slice() else {
        return None;
    };
    (start.y == end.y && caret.y == end.y && caret.x <= end.x).then_some(caret.x == end.x)
}

/// Match a complete editor frame and project the caret evidence needed to prove the draft.
pub fn claude_mirrored_layout(
    rows: &[String],
    ink: &[String],
    inverse_cells: &[(usize, usize)],
    seen: &[String],
    caret: VirtualCaret,
    expected: &str,
) -> Option<VisibleMirrorLayout> {
    let (first, body) = claude_mirrored_frame(rows, ink, inverse_cells, seen, caret, expected)?;
    visible_mirror_layout(
        &body.iter().map(String::as_str).collect::<Vec<_>>(),
        first + 1,
        caret.width,
        expected,
    )
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ClaudeEditorWindow {
    pub(crate) top: usize,
    pub(crate) above: usize,
    pub(crate) total: usize,
    pub(crate) geometry: (usize, usize),
    pub(crate) mode: String,
    pub(crate) body: Vec<String>,
    pub caret: EditorCell,
}

fn rule_hidden(row: &str, width: usize, direction: char) -> Option<usize> {
    if row.chars().count() != width {
        return None;
    }
    if row.chars().all(|character| character == '─') {
        return Some(0);
    }
    let (before, suffix) = row.split_once(' ')?;
    let suffix = suffix.strip_prefix(direction)?.strip_prefix(' ')?;
    let (count, after) = suffix.split_once(" more ")?;
    if before != "───" || after.is_empty() || !after.chars().all(|character| character == '─')
    {
        return None;
    }
    let hidden: usize = count.parse().ok()?;
    (hidden > 0 && hidden.to_string() == count).then_some(hidden)
}

/// The screen shape and the inverse virtual caret every Claude editor proof starts from.
fn editor_caret_visible(
    rows: &[String],
    ink: &[String],
    inverse_cells: &[(usize, usize)],
    caret: VirtualCaret,
) -> Option<()> {
    use super::terminal_ink::{SCREEN_COLUMNS, SCREEN_ROWS};
    if !(24..=SCREEN_COLUMNS).contains(&caret.width)
        || caret.height > SCREEN_ROWS
        || caret.y == 0
        || caret.y.checked_add(2)? >= caret.height
        || rows.len() != caret.height
        || ink.len() != caret.height
        || inverse_cells != [(caret.x, caret.y)]
        || !(2..caret.width).contains(&caret.x)
    {
        return None;
    }
    Some(())
}

/// Read one coherent editor window. Initial observations must also match the exact renderer rows.
/// The screen and its cursor are evidence only and do not authorize reading or writing a pane.
pub fn claude_editor_window(
    rows: &[String],
    ink: &[String],
    inverse_cells: &[(usize, usize)],
    seen: Option<&[String]>,
    caret: VirtualCaret,
) -> Option<ClaudeEditorWindow> {
    use super::terminal_ink::SCREEN_ROWS;
    editor_caret_visible(rows, ink, inverse_cells, caret)?;
    let (first, above) = rows[..caret.y]
        .iter()
        .enumerate()
        .rev()
        .find_map(|(y, row)| Some((y, rule_hidden(row, caret.width, '↑')?)))?;
    let (last, below) = rows
        .iter()
        .enumerate()
        .skip(caret.y + 1)
        .find_map(|(y, row)| Some((y, rule_hidden(row, caret.width, '↓')?)))?;
    let top = first + 1;
    let total = above.checked_add(last - top)?.checked_add(below)?;
    if total > SCREEN_ROWS {
        return None;
    }
    let normalize = |row: &String| row.trim_end().replace('\u{a0}', " ");
    let mut body = Vec::with_capacity(last - top);
    for y in top..last {
        let normalized = normalize(&rows[y]);
        let row = normalized.strip_prefix(if y == top && above == 0 { "❯ " } else { "  " })?;
        let styles = ink[y].as_bytes().get(2..)?;
        if row.is_empty()
            || row.len() > caret.width - 2
            || !row.bytes().all(|byte| (b' '..=b'~').contains(&byte))
            || styles.len() != row.len()
            || row
                .bytes()
                .zip(styles)
                .any(|(character, style)| *style != if character == b' ' { b' ' } else { b't' })
        {
            return None;
        }
        body.push(row.to_owned());
    }
    if !idle_footer(rows, last) {
        return None;
    }
    let mode = rows[last + 1..]
        .iter()
        .find(|row| !row.trim().is_empty())?
        .trim();
    if let Some(seen) = seen {
        if !visible_block_once(rows, seen, first, last + 2) {
            return None;
        }
    }
    Some(ClaudeEditorWindow {
        top,
        above,
        total,
        geometry: (caret.width, caret.height),
        mode: mode.to_owned(),
        body,
        caret: EditorCell {
            x: caret.x,
            y: above + caret.y - top,
        },
    })
}

/// The ruled editor, its mode footer and the exact visible block, returning the first rule row and the
/// editor rows without their two-column prefix (none for an empty draft).
fn claude_mirrored_frame(
    rows: &[String],
    ink: &[String],
    inverse_cells: &[(usize, usize)],
    seen: &[String],
    caret: VirtualCaret,
    expected: &str,
) -> Option<(usize, Vec<String>)> {
    if !expected.is_empty() {
        if expected.trim() != expected
            || expected.contains("[Pasted ")
            || expected.contains("[Image ")
        {
            return None;
        }
        let editor = claude_editor_window(rows, ink, inverse_cells, Some(seen), caret)?;
        return (editor.total == editor.body.len()).then_some((editor.top - 1, editor.body));
    }
    editor_caret_visible(rows, ink, inverse_cells, caret)?;
    if !(4..=caret.height).contains(&seen.len()) {
        return None;
    }
    let rule = |row: &str| {
        row.chars().count() == caret.width && row.chars().all(|character| character == '─')
    };
    let first = rows[..caret.y].iter().rposition(|row| rule(row))?;
    let last = first.checked_add(seen.len() - 2)?;
    if caret.y >= last || !rule(rows.get(last)?) {
        return None;
    }
    let normalize = |row: &String| row.trim_end().replace('\u{a0}', " ");
    let row = normalize(&rows[caret.y]);
    let styles = ink[caret.y].as_bytes().get(2..).unwrap_or_default();
    // A ghost suggestion is not a draft. Its text must be faint; a bare prompt has no ink after the mark.
    if caret.y != first + 1
        || (row != "❯"
            && (!row.starts_with("❯ ")
                || styles.is_empty()
                || styles.iter().any(|style| !matches!(style, b'f' | b' '))))
    {
        return None;
    }
    let body = Vec::new();
    if !idle_footer(rows, last) {
        return None;
    }
    // The exact editor and mode footer the native composer saw. Do not match scrollback,
    // clipped or repeated blocks, and do not infer a prompt from a history rule.
    visible_block_once(rows, seen, first, last + 2).then_some((first, body))
}

pub(crate) fn idle_footer(rows: &[String], last: usize) -> bool {
    let Some(footer) = rows[last + 1..]
        .iter()
        .find(|row| !row.trim().is_empty())
        .map(|row| row.trim_start())
    else {
        return false;
    };
    let mode = footer
        .trim_start_matches(['⏸', '⏵', ' '])
        .split(['·', '('])
        .next()
        .unwrap_or_default()
        .trim_end();
    rows[last + 1..]
        .iter()
        .filter(|row| !row.trim().is_empty())
        .count()
        == 1
        && !footer.contains("esc to interrupt")
        && [
            "manual mode on",
            "auto mode on",
            "accept edits on",
            "plan mode on",
            "bypass permissions on",
        ]
        .contains(&mode)
}

pub(crate) fn visible_block_once(
    rows: &[String],
    seen: &[String],
    first: usize,
    end: usize,
) -> bool {
    let normalize = |row: &String| row.trim_end().replace('\u{a0}', " ");
    if seen.is_empty() || end < first || end > rows.len() {
        return false;
    }
    let seen = seen.iter().map(normalize).collect::<Vec<_>>();
    rows[first..end]
        .iter()
        .map(normalize)
        .eq(seen.iter().cloned())
        && rows
            .windows(seen.len())
            .filter(|window| window.iter().map(normalize).eq(seen.iter().cloned()))
            .count()
            == 1
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub(crate) const WRAPPED_ROWS: [&str; 3] = [
        "A0123456789 balance charlie delta echo foxtrot golf",
        "hotel india juliet kilo lima november oscar papa quebec",
        "romeo sierra tango uniform victor",
    ];

    /// The same rows as a soft-wrapped, a hard-broken and a double-spaced draft.
    pub(crate) fn wrapped_plans() -> [VisibleMirrorLayout; 3] {
        let rows = WRAPPED_ROWS;
        [
            rows.join(" "),
            rows.join("\n"),
            format!("{}  {} {}", rows[0], rows[1], rows[2]),
        ]
        .map(|draft| visible_mirror_layout(&rows, 19, 60, &draft).unwrap())
    }

    #[test]
    fn the_same_visible_rows_require_distinct_logical_and_whitespace_evidence() {
        let rows = WRAPPED_ROWS;
        let [soft, hard, spaces] = wrapped_plans();
        let cell = |x, y| EditorCell { x, y };
        assert_eq!(soft.logical_lines, [(cell(2, 19), cell(35, 21))]);
        assert_eq!(
            hard.logical_lines,
            [
                (cell(2, 19), cell(53, 19)),
                (cell(2, 20), cell(57, 20)),
                (cell(2, 21), cell(35, 21)),
            ]
        );
        assert!(hard.soft_wraps.is_empty());
        assert_eq!(
            soft.soft_wraps,
            [(cell(53, 19), cell(2, 20)), (cell(57, 20), cell(2, 21))]
        );
        assert_eq!(spaces.logical_lines, soft.logical_lines);
        assert_eq!(spaces.soft_wraps[0], (cell(54, 19), cell(2, 20)));
        assert_eq!(spaces.soft_wraps[1], soft.soft_wraps[1]);
        assert!(visible_mirror_layout(&rows[..2], 19, 60, &rows.join(" ")).is_none());
        assert!(visible_mirror_layout(&rows, 19, 60, "another visible draft").is_none());
        assert!(visible_mirror_layout(&rows, 19, 53, &rows.join("\n")).is_none());
    }

    #[test]
    fn guarded_multiline_capture_requires_the_complete_live_ink_frame() {
        let rule = "─".repeat(28);
        let ansi = format!(
            "prior response\n{rule}\n❯ first answer\n  second \x1b[7ma\x1b[27mnswer\n{rule}\n  ⏸ manual mode on"
        );
        let caret = VirtualCaret {
            x: 9,
            y: 3,
            width: 28,
            height: 6,
        };
        let screen = super::super::terminal_ink::HostScreen::parse(&ansi);
        let seen = &screen.rows[1..];
        let observe = |screen: &super::super::terminal_ink::HostScreen, seen: &[String]| {
            claude_mirrored_layout(
                &screen.rows,
                &screen.ink,
                screen.inverse_cells.as_deref().unwrap(),
                seen,
                caret,
                "first answer\nsecond answer",
            )
        };
        let layout = observe(&screen, seen).unwrap();
        assert_eq!(
            layout.logical_lines,
            [
                (EditorCell { x: 2, y: 2 }, EditorCell { x: 14, y: 2 }),
                (EditorCell { x: 2, y: 3 }, EditorCell { x: 15, y: 3 }),
            ]
        );
        assert!(observe(&screen, &seen[1..]).is_none());
        assert!(observe(&screen, &seen[..seen.len() - 1]).is_none());
        let faint = super::super::terminal_ink::HostScreen::parse(
            &ansi.replace("second ", "\x1b[2msecond \x1b[22m"),
        );
        assert!(observe(&faint, seen).is_none());
        let wrong_footer = super::super::terminal_ink::HostScreen::parse(
            &ansi.replace("manual mode on", "manual mode on · esc to interrupt"),
        );
        assert!(observe(&wrong_footer, &wrong_footer.rows[1..]).is_none());
    }

    fn fixture() -> (Vec<String>, Vec<String>, Vec<String>, VirtualCaret) {
        let width = 100;
        let rows = vec![
            "".into(),
            "─".repeat(width),
            "❯\u{a0}owned mirror ".into(),
            "─".repeat(width),
            "  ⏸ manual mode on".into(),
        ];
        let ink = vec![
            "".into(),
            "t".repeat(width),
            "t ttttt tttttt".into(),
            "t".repeat(width),
            "  t tttttt tttt tt".into(),
        ];
        (
            rows.clone(),
            ink,
            rows[1..].to_vec(),
            VirtualCaret {
                x: 14,
                y: 2,
                width,
                height: 5,
            },
        )
    }

    #[test]
    fn a_visible_mirrored_single_line_requires_its_exact_virtual_caret_and_non_faint_body() {
        let (rows, ink, seen, mut caret) = fixture();
        let observe = |rows: &[String],
                       ink: &[String],
                       seen: &[String],
                       caret: VirtualCaret,
                       inverse: &[(usize, usize)],
                       draft: &str| {
            claude_mirrored_prompt(rows, ink, inverse, seen, caret, draft)
        };
        assert_eq!(
            observe(&rows, &ink, &seen, caret, &[(14, 2)], "owned mirror"),
            Some(true)
        );
        caret.x = 7;
        assert_eq!(
            observe(&rows, &ink, &seen, caret, &[(7, 2)], "owned mirror"),
            Some(false)
        );
        caret.x = 15;
        assert_eq!(
            observe(&rows, &ink, &seen, caret, &[(15, 2)], "owned mirror"),
            None
        );
        caret.x = 14;
        assert_eq!(
            observe(&rows, &ink, &seen, caret, &[], "owned mirror"),
            None
        );
        assert_eq!(
            observe(
                &rows,
                &ink,
                &seen,
                caret,
                &[(14, 2), (4, 2)],
                "owned mirror"
            ),
            None
        );
        assert_eq!(
            observe(&rows, &ink, &seen, caret, &[(14, 2)], "owned mirror "),
            None
        );
        assert_eq!(
            observe(&rows, &ink, &seen, caret, &[(14, 2)], "owned\nmirror"),
            None
        );
        let mut faded = ink.clone();
        faded[2] = "t fffff ffffff".into();
        assert_eq!(
            observe(&rows, &faded, &seen, caret, &[(14, 2)], "owned mirror"),
            None
        );
        let mut changed = rows.clone();
        changed[2] = "❯\u{a0}other text".into();
        assert_eq!(
            observe(&changed, &ink, &seen, caret, &[(14, 2)], "owned mirror"),
            None
        );
        changed = rows.clone();
        changed[1] = "─── ↑ 1 more ───".into();
        assert_eq!(
            observe(&changed, &ink, &seen, caret, &[(14, 2)], "owned mirror"),
            None
        );
        changed = rows.clone();
        changed[4] = "  ⏸ manual mode on · esc to interrupt".into();
        assert_eq!(
            observe(&changed, &ink, &seen, caret, &[(14, 2)], "owned mirror"),
            None
        );
    }
    #[test]
    fn real_claude_editor_style_proves_only_the_logical_exact_end() {
        use super::super::terminal_ink::HostScreen;
        // Claude 2.1.326, 100 columns: captured via tmux -ep in an isolated synthetic project.
        let rule = "─".repeat(100);
        let seen = vec![
            rule.clone(),
            "❯ owned mirror".into(),
            rule.clone(),
            "  ⏵⏵ auto mode on (shift+tab to cycle)".into(),
        ];
        let prefix = "\u{1b}[39m❯\u{a0}";
        let footer = "\u{1b}[39m  \u{1b}[38;5;220m⏵⏵ auto mode on\u{1b}[38;5;246m (shift+tab to cycle)\u{1b}[39m";
        for (body, x, expected) in [
            ("owned mirror\u{1b}[7m \u{1b}[0m", 14, Some(true)),
            ("owned mirro\u{1b}[7mr\u{1b}[0m", 13, Some(false)),
            ("owned mirror \u{1b}[7m \u{1b}[0m", 15, None),
        ] {
            let styled =
                format!("\u{1b}[38;5;244m{rule}\n{prefix}{body}\n\u{1b}[38;5;244m{rule}\n{footer}");
            let screen = HostScreen::parse(&styled);
            assert_eq!(
                claude_mirrored_prompt(
                    &screen.rows,
                    &screen.ink,
                    screen.inverse_cells.as_deref().unwrap(),
                    &seen,
                    VirtualCaret {
                        x,
                        y: 1,
                        width: 100,
                        height: 4
                    },
                    "owned mirror"
                ),
                expected
            );
        }
    }
}
