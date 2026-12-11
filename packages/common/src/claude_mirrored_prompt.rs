//! Proof of the visible single-line Claude editor before submitting already mirrored text.
//! The host must observe the bound pane, move its virtual caret to logical End, and observe again.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct VirtualCaret {
    pub x: usize,
    pub y: usize,
    pub width: usize,
    pub height: usize,
}

/// The captured, non-faint, unwrapped editor must match the exact draft the person is sending.
/// The boolean says whether the inverse virtual caret appears at the end. Even a true result
/// before End is not sufficient: trailing blanks can be hidden with a caret to their left.
pub fn claude_mirrored_prompt(
    rows: &[String],
    ink: &[String],
    inverse_cells: &[(usize, usize)],
    seen: &[String],
    caret: VirtualCaret,
    expected: &str,
) -> Option<bool> {
    if !expected.bytes().all(|byte| (b' '..=b'~').contains(&byte))
        || expected.trim() != expected
        || expected.contains("[Pasted ")
        || expected.contains("[Image ")
        || caret.width < 24
        || expected.len().checked_add(3)? >= caret.width
        || caret.y == 0
        || caret.y.checked_add(2)? >= caret.height
        || rows.len() != caret.height
        || ink.len() != caret.height
        || inverse_cells != [(caret.x, caret.y)]
        || !(2..=expected.len() + 2).contains(&caret.x)
    {
        return None;
    }
    let rule = |row: &str| {
        row.chars().count() == caret.width && row.chars().all(|character| character == '─')
    };
    let first = caret.y - 1;
    let last = caret.y + 1;
    if !rule(&rows[first]) || !rule(&rows[last]) {
        return None;
    }
    let row = rows[caret.y].trim_end().replace('\u{a0}', " ");
    let body = ink[caret.y].as_bytes().get(2..).unwrap_or_default();
    if expected.is_empty() {
        // A ghost suggestion is not a draft. Its text must be faint; a bare prompt has no ink after the mark.
        if row != "❯"
            && (!row.starts_with("❯ ")
                || body.is_empty()
                || body.iter().any(|style| !matches!(style, b'f' | b' ')))
        {
            return None;
        }
    } else if row.strip_prefix("❯ ") != Some(expected)
        || body.len() != expected.len()
        || expected
            .bytes()
            .zip(body)
            .any(|(character, style)| *style != if character == b' ' { b' ' } else { b't' })
    {
        return None;
    }
    if !idle_footer(rows, last) {
        return None;
    }
    // The exact editor and mode footer the native composer saw. Do not match scrollback,
    // clipped or repeated blocks, and do not infer a prompt from a history rule.
    if !visible_block_once(rows, seen, first, last + 2) {
        return None;
    }
    Some(caret.x == expected.len() + 2)
}

fn idle_footer(rows: &[String], last: usize) -> bool {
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
    if rows[last + 1..]
        .iter()
        .filter(|row| !row.trim().is_empty())
        .count()
        != 1
        || footer.contains("esc to interrupt")
        || ![
            "manual mode on",
            "auto mode on",
            "accept edits on",
            "plan mode on",
            "bypass permissions on",
        ]
        .contains(&mode)
    {
        return false;
    }
    true
}

/// Recognizes the current normal, fully visible Claude editor for explicit discard only.
/// Even identical styled content and End caret cannot prove hard breaks or hidden trailing spaces.
#[derive(Debug, PartialEq, Eq)]
pub struct ClaudeDiscardEditor {
    pub seen: Vec<String>,
    pub body: String,
    pub end: usize,
}
impl ClaudeDiscardEditor {
    pub fn shrinks_to(&self, next: &Self) -> bool {
        self.seen.first() == next.seen.first()
            && self.seen.last() == next.seen.last()
            && next.body.len() < self.body.len()
            && self.body.starts_with(&next.body)
    }
}

pub fn claude_discard_editor(
    screen: &crate::terminal_ink::HostScreen,
    caret: VirtualCaret,
) -> Option<ClaudeDiscardEditor> {
    let (rows, ink) = (&screen.rows, &screen.ink);
    if caret.width < 24
        || caret.y < 1
        || caret.y.checked_add(2)? >= caret.height
        || rows.len() != caret.height
        || ink.len() != caret.height
        || screen.inverse_cells.as_deref()? != [(caret.x, caret.y)]
    {
        return None;
    }
    let rule = |row: &str| row.chars().count() == caret.width && row.chars().all(|c| c == '─');
    let bottom = caret.y + 1;
    if !rule(&rows[bottom]) || !idle_footer(rows, bottom) {
        return None;
    }
    let top = (0..caret.y).rev().find(|&row| rule(&rows[row]))?;
    if caret.y - top > 40 {
        return None;
    }
    let seen = rows[top..bottom + 2]
        .iter()
        .map(|row| row.replace('\u{a0}', " ").trim_end().to_owned())
        .collect::<Vec<_>>();
    if !visible_block_once(rows, &seen, top, bottom + 2) {
        return None;
    }
    if claude_mirrored_prompt(
        rows,
        ink,
        screen.inverse_cells.as_deref()?,
        &seen,
        caret,
        "",
    ) == Some(true)
    {
        return Some(ClaudeDiscardEditor {
            seen,
            body: String::new(),
            end: 2,
        });
    }
    let mut parts = Vec::new();
    for y in top + 1..bottom {
        let row = &seen[y - top];
        let part = if y == top + 1 {
            if row == "❯" {
                ""
            } else {
                row.strip_prefix("❯ ")?
            }
        } else if row.is_empty() {
            ""
        } else {
            row.strip_prefix("  ")?
        };
        let body = ink[y].as_bytes().get(2..).unwrap_or_default();
        if !part.bytes().all(|byte| (b' '..=b'~').contains(&byte))
            || body.len() != part.len()
            || part
                .bytes()
                .zip(body)
                .any(|(character, style)| *style != if character == b' ' { b' ' } else { b't' })
        {
            return None;
        }
        parts.push(part);
    }
    let end = 2 + parts.last()?.len();
    let body = parts.join("\n");
    if body.is_empty() || !(2..=end).contains(&caret.x) || end >= caret.width {
        return None;
    }
    Some(ClaudeDiscardEditor { seen, body, end })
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
mod tests {
    use super::*;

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
    fn explicit_discard_requires_current_normal_nonfaint_editor_and_strict_prefix_progress() {
        use crate::terminal_ink::HostScreen;
        let rule = "─".repeat(100);
        let mode = "  ⏵⏵ auto mode on (shift+tab to cycle)";
        let observe = |body: &str, x: usize, rows: usize, footer: &str, top: &str| {
            let styled = format!("{top}\n{body}\n{rule}\n{footer}");
            let screen = HostScreen::parse(&styled);
            claude_discard_editor(
                &screen,
                VirtualCaret {
                    x,
                    y: rows,
                    width: 100,
                    height: rows + 3,
                },
            )
        };
        let initial = observe("❯\u{a0}alpha\n  beta\x1b[7m \x1b[0m", 6, 2, mode, &rule).unwrap();
        assert_eq!(initial.body, "alpha\nbeta");
        let blank = observe("❯\u{a0}alpha\n  \x1b[7m \x1b[0m", 2, 2, mode, &rule).unwrap();
        let first = observe("❯\u{a0}alpha\x1b[7m \x1b[0m", 7, 1, mode, &rule).unwrap();
        let empty = observe("❯\u{a0}\x1b[7m \x1b[0m", 2, 1, mode, &rule).unwrap();
        assert!(initial.shrinks_to(&blank));
        assert!(blank.shrinks_to(&first));
        assert!(first.shrinks_to(&empty));
        assert!(!initial.shrinks_to(&initial));
        assert!(!first.shrinks_to(&initial));
        let changed = observe("❯\u{a0}other\x1b[7m \x1b[0m", 7, 1, mode, &rule).unwrap();
        assert!(!initial.shrinks_to(&changed));
        let token = observe(
            "❯\u{a0}[Pasted text #1 +9 lines]\x1b[7m \x1b[0m",
            27,
            1,
            mode,
            &rule,
        )
        .unwrap();
        assert!(token.shrinks_to(&empty));
        for (body, x, rows, footer, top) in [
            (
                "❯\u{a0}alpha\n  beta\x1b[7m \x1b[0m",
                6,
                2,
                "? question",
                rule.as_str(),
            ),
            (
                "❯\u{a0}alpha\x1b[7m \x1b[0m",
                7,
                1,
                mode,
                "─── ↑ 2 more ───",
            ),
            (
                "❯\u{a0}\x1b[2malpha\x1b[22m\x1b[7m \x1b[0m",
                7,
                1,
                mode,
                rule.as_str(),
            ),
            (
                "❯\u{a0}alph\x1b[7ma\x1b[0m\n  beta",
                6,
                2,
                mode,
                rule.as_str(),
            ),
        ] {
            assert!(observe(body, x, rows, footer, top).is_none());
        }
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
        use crate::terminal_ink::HostScreen;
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
