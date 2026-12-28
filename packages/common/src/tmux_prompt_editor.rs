// Copyright 2026 lazysh contributors. SPDX-License-Identifier: GPL-3.0-or-later
//! Editor proofs only the tmux host uses: clipped readback, explicit discard, live caret probes
//! and the typed Codex prompt. The Herdr build path-includes the shared proofs without this file.
use super::claude_mirrored_prompt::{
    claude_mirrored_prompt, idle_footer, visible_block_once, visible_mirror_layout,
    ClaudeEditorWindow, EditorCell, VirtualCaret, VisibleMirrorLayout,
};
use super::codex_empty_prompt::codex_prompt_block;

impl ClaudeEditorWindow {
    pub fn last_row(&self) -> usize {
        self.total - 1
    }

    fn span(&self) -> std::ops::Range<usize> {
        self.above..self.above + self.body.len()
    }
}

/// Collect checked display rows as the same clipped viewport moves. A complete projection
/// still needs proof of the logical caret boundaries and restoration of the original editor.
pub struct ClaudeClippedReadback {
    initial: ClaudeEditorWindow,
    previous: std::ops::Range<usize>,
    observed: Vec<Option<String>>,
}

impl ClaudeClippedReadback {
    pub fn new(initial: ClaudeEditorWindow) -> Option<Self> {
        if initial.total == initial.body.len() {
            return None;
        }
        let previous = initial.span();
        let mut observed = vec![None; initial.total];
        for (index, row) in previous.clone().zip(&initial.body) {
            observed[index] = Some(row.clone());
        }
        Some(Self {
            initial,
            previous,
            observed,
        })
    }

    fn same_editor(&self, frame: &ClaudeEditorWindow) -> bool {
        frame.geometry == self.initial.geometry
            && frame.total == self.initial.total
            && frame.mode == self.initial.mode
    }

    pub fn observe(&mut self, frame: &ClaudeEditorWindow) -> Option<()> {
        let range = frame.span();
        if !self.same_editor(frame)
            || range.start >= self.previous.end
            || range.end <= self.previous.start
            || range
                .clone()
                .zip(&frame.body)
                .any(|(index, row)| self.observed[index].as_ref().is_some_and(|old| old != row))
        {
            return None;
        }
        for (index, row) in range.clone().zip(&frame.body) {
            self.observed[index] = Some(row.clone());
        }
        self.previous = range;
        Some(())
    }

    /// After collection, a logical movement can jump between disjoint viewports.
    /// Every newly shown row must still match its independently collected row.
    pub fn matches(&self, frame: &ClaudeEditorWindow) -> bool {
        self.same_editor(frame)
            && frame
                .span()
                .zip(&frame.body)
                .all(|(index, row)| self.observed[index].as_ref() == Some(row))
    }

    /// The draft these rows hold when a new line starts at each row of `line_starts` and every other row break is a
    /// wrap (one space). The host observes those starts with `C-a`: the rows alone cannot tell them apart. It authorizes
    /// nothing until the host proves the logical boundaries and wraps with live caret readback.
    pub fn draft(&self, line_starts: &[usize]) -> Option<String> {
        let rows = self
            .observed
            .iter()
            .map(Option::as_deref)
            .collect::<Option<Vec<_>>>()?;
        let mut draft = String::new();
        for (index, row) in rows.iter().enumerate() {
            if index > 0 {
                draft.push(if line_starts.contains(&index) {
                    '\n'
                } else {
                    ' '
                });
            }
            draft.push_str(row);
        }
        self.layout(&draft).map(|_| draft)
    }

    /// The cell `C-e` reaches from the last row of a logical line.
    pub fn end_of_row(&self, row: usize) -> Option<EditorCell> {
        let text = self.observed.get(row)?.as_deref()?;
        Some(EditorCell {
            x: text.len() + 2,
            y: row,
        })
    }

    pub fn layout(&self, expected: &str) -> Option<VisibleMirrorLayout> {
        let rows = self
            .observed
            .iter()
            .map(Option::as_deref)
            .collect::<Option<Vec<_>>>()?;
        visible_mirror_layout(&rows, 0, self.initial.geometry.0, expected)
    }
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
    screen: &super::terminal_ink::HostScreen,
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

#[derive(Debug, PartialEq, Eq)]
pub struct MirroredCaretCheck {
    pub key: &'static str,
    pub x: Option<usize>,
    pub y: usize,
}

/// These read-only movements reveal logical line ends and absorbed spaces before Enter.
pub fn mirrored_caret_checks(
    layout: &VisibleMirrorLayout,
    initial_y: usize,
) -> Option<Vec<MirroredCaretCheck>> {
    let &(first, _) = layout.logical_lines.first()?;
    let &(_, last) = layout.logical_lines.last()?;
    if !(first.y..=last.y).contains(&initial_y) {
        return None;
    }
    let mut checks = Vec::new();
    let at = |key, cell: EditorCell| MirroredCaretCheck {
        key,
        x: Some(cell.x),
        y: cell.y,
    };
    let on_row = |key, y| MirroredCaretCheck { key, x: None, y };
    for y in initial_y + 1..=last.y {
        checks.push(on_row("Down", y));
    }
    // Logical End exposes trailing spaces even when the original caret hides them.
    checks.push(at("C-e", last));
    if first.y == last.y {
        return Some(checks);
    }

    for &(start, end) in layout.logical_lines.iter().rev() {
        if end != last {
            checks.push(on_row("Up", end.y));
            checks.push(at("C-e", end));
        }
        checks.push(at("C-a", start));
        for &(edge, continuation) in layout
            .soft_wraps
            .iter()
            .filter(|(_, continuation)| (start.y + 1..=end.y).contains(&continuation.y))
        {
            checks.push(at("Down", continuation));
            // Claude Code 2.1.326 draws the space after a row that fills the editor on the next row's first cell, so one
            // Left shows nothing: two must reach the last character, which also proves a single space.
            if edge.x + 2 < layout.width {
                checks.push(at("Left", edge));
                checks.push(at("Right", continuation));
            } else {
                let last_character = EditorCell {
                    x: edge.x - 1,
                    ..edge
                };
                checks.push(at("Left Left", last_character));
                checks.push(at("Right Right", continuation));
            }
        }
        if start.y != end.y {
            checks.push(at("C-a", start));
        }
    }
    for y in first.y + 1..=last.y {
        checks.push(on_row("Down", y));
    }
    checks.push(at("C-e", last));
    Some(checks)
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::claude_mirrored_prompt::claude_editor_window;
    use crate::claude_mirrored_prompt::tests::wrapped_plans;
    use crate::codex_empty_prompt::tests::idle_editor;

    #[test]
    fn a_wrap_after_a_full_row_is_proved_two_cells_back() {
        let rows = [
            "owned words fill the editor row to the last usable cell",
            "next",
        ];
        let width = rows[0].len() + 4;
        let layout = visible_mirror_layout(&rows, 5, width, &rows.join(" ")).unwrap();
        let checks = mirrored_caret_checks(&layout, 6).unwrap();
        let moved = |key| checks.iter().find(|check| check.key == key).unwrap();
        assert_eq!(
            (moved("Left Left").x, moved("Left Left").y),
            (Some(rows[0].len() + 1), 5)
        );
        assert_eq!(
            (moved("Right Right").x, moved("Right Right").y),
            (Some(2), 6)
        );
        let roomier = visible_mirror_layout(&rows, 5, width + 1, &rows.join(" ")).unwrap();
        assert!(mirrored_caret_checks(&roomier, 6)
            .unwrap()
            .iter()
            .all(|check| check.key != "Left Left"));
    }

    #[test]
    fn caret_checks_follow_the_logical_lines_and_soft_wraps() {
        let [soft, hard, spaces] = wrapped_plans();
        let keys = |layout| {
            mirrored_caret_checks(layout, 21)
                .unwrap()
                .into_iter()
                .map(|probe| (probe.key, probe.x, probe.y))
                .collect::<Vec<_>>()
        };
        assert_eq!(
            keys(&hard),
            [
                ("C-e", Some(35), 21),
                ("C-a", Some(2), 21),
                ("Up", None, 20),
                ("C-e", Some(57), 20),
                ("C-a", Some(2), 20),
                ("Up", None, 19),
                ("C-e", Some(53), 19),
                ("C-a", Some(2), 19),
                ("Down", None, 20),
                ("Down", None, 21),
                ("C-e", Some(35), 21),
            ]
        );
        assert_eq!(
            keys(&soft),
            [
                ("C-e", Some(35), 21),
                ("C-a", Some(2), 19),
                ("Down", Some(2), 20),
                ("Left", Some(53), 19),
                ("Right", Some(2), 20),
                ("Down", Some(2), 21),
                ("Left", Some(57), 20),
                ("Right", Some(2), 21),
                ("C-a", Some(2), 19),
                ("Down", None, 20),
                ("Down", None, 21),
                ("C-e", Some(35), 21),
            ]
        );
        assert_eq!(keys(&spaces)[3], ("Left", Some(54), 19));
        assert!(mirrored_caret_checks(&hard, 22).is_none());
    }

    #[test]
    fn clipped_editor_readback_needs_consistent_contiguous_observations() {
        use super::super::terminal_ink::HostScreen;
        let width = 28;
        let ruled = |hidden: usize, direction: char| {
            if hidden == 0 {
                return "─".repeat(width);
            }
            let prefix = format!("─── {direction} {hidden} more ");
            format!("{prefix}{}", "─".repeat(width - prefix.chars().count()))
        };
        let capture = |above, body: &[&str], below| {
            let prefix = if above == 0 { "❯ " } else { "  " };
            let mut rows = vec![
                ruled(above, '↑'),
                format!("{prefix}\x1b[7m{}\x1b[27m{}", &body[0][..1], &body[0][1..]),
            ];
            rows.extend(body[1..].iter().map(|row| format!("  {row}")));
            rows.push(ruled(below, '↓'));
            rows.push("  ⏸ manual mode on".into());
            rows.resize(6, String::new());
            HostScreen::parse(&format!("{}\n", rows.join("\n")))
        };
        let caret = VirtualCaret {
            x: 2,
            y: 1,
            width,
            height: 6,
        };
        let read = |screen: &HostScreen, seen: Option<&[String]>, caret| {
            claude_editor_window(
                &screen.rows,
                &screen.ink,
                screen.inverse_cells.as_deref()?,
                seen,
                caret,
            )
        };
        let bottom = capture(2, &["charlie", "delta", "echo"], 0);
        let initial = read(&bottom, Some(&bottom.rows[..]), caret).unwrap();
        assert_eq!(initial.caret, EditorCell { x: 2, y: 2 });
        assert!(read(&bottom, Some(&bottom.rows[1..]), caret).is_none());
        assert!(read(&bottom, None, VirtualCaret { x: 3, ..caret }).is_none());
        let oversized = capture(999, &["charlie", "delta", "echo"], 0);
        assert!(read(&oversized, None, caret).is_none());
        let mut faint = capture(0, &["alpha", "bravo", "charlie"], 2);
        faint.ink[2].replace_range(2..3, "f");
        assert!(read(&faint, None, caret).is_none());

        let mut scan = ClaudeClippedReadback::new(initial).unwrap();
        assert!(scan.layout("alpha\nbravo\ncharlie\ndelta\necho").is_none());
        let disjoint = capture(0, &["alpha", "bravo"], 3);
        assert!(scan
            .observe(&read(&disjoint, None, caret).unwrap())
            .is_none());
        let changed = capture(0, &["alpha", "bravo", "swapped"], 2);
        assert!(scan
            .observe(&read(&changed, None, caret).unwrap())
            .is_none());
        let resized = capture(0, &["alpha", "bravo", "charlie"], 3);
        assert!(scan
            .observe(&read(&resized, None, caret).unwrap())
            .is_none());
        let top = capture(0, &["alpha", "bravo", "charlie"], 2);
        let mut switched = read(&top, None, caret).unwrap();
        switched.mode = "⏸ plan mode on".into();
        assert!(scan.observe(&switched).is_none());
        assert!(scan.observe(&read(&top, None, caret).unwrap()).is_some());
        let hard = scan.layout("alpha\nbravo\ncharlie\ndelta\necho").unwrap();
        assert_eq!(hard.logical_lines.len(), 5);
        let soft = scan.layout("alpha bravo charlie  delta echo").unwrap();
        assert_eq!(soft.logical_lines.len(), 1);
        assert_eq!(
            soft.soft_wraps[2],
            (EditorCell { x: 10, y: 2 }, EditorCell { x: 2, y: 3 })
        );
        assert!(scan.layout("alpha bravo skipped delta echo").is_none());
        assert_eq!(
            scan.draft(&[1, 4]).unwrap(),
            "alpha\nbravo charlie delta\necho"
        );
        let start = capture(0, &["alpha bravo charlie", "delta", "echo"], 2);
        let partial = ClaudeClippedReadback::new(read(&start, None, caret).unwrap()).unwrap();
        assert!(partial.draft(&[]).is_none());
    }

    #[test]
    fn explicit_discard_requires_current_normal_nonfaint_editor_and_strict_prefix_progress() {
        use super::super::terminal_ink::HostScreen;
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
    fn typed_prompt_needs_literal_ink_and_its_end_caret() {
        let (rows, ink, caret) = idle_editor();
        let mut literal = ink.clone();
        literal[1] = literal[1].replace('f', "t");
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
    }
}
