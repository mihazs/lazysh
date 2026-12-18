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
    let footer = rows[last + 1..]
        .iter()
        .find(|row| !row.trim().is_empty())?
        .trim_start();
    let mode = footer
        .trim_start_matches(['⏸', '⏵', ' '])
        .split(['·', '('])
        .next()?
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
        return None;
    }
    // The exact editor and mode footer the native composer saw. Do not match scrollback,
    // clipped or repeated blocks, and do not infer a prompt from a history rule.
    if !visible_block_once(rows, seen, first, last + 2) {
        return None;
    }
    Some(caret.x == expected.len() + 2)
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
