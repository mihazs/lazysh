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
    top: usize,
    above: usize,
    total: usize,
    geometry: (usize, usize),
    mode: String,
    body: Vec<String>,
    pub caret: EditorCell,
}

impl ClaudeEditorWindow {
    pub fn last_row(&self) -> usize {
        self.total - 1
    }

    fn span(&self) -> std::ops::Range<usize> {
        self.above..self.above + self.body.len()
    }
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

    /// The draft these rows most likely hold: a row break is a wrap (one space) when the next word would
    /// not have fitted before the last three columns, else a new line. Only a candidate: it authorizes nothing
    /// until `layout` accepts it and the host proves its logical boundaries with live caret readback.
    pub fn candidate(&self) -> Option<String> {
        let width = self.initial.geometry.0;
        let rows = self
            .observed
            .iter()
            .map(Option::as_deref)
            .collect::<Option<Vec<_>>>()?;
        let mut draft = String::new();
        for (index, row) in rows.iter().enumerate() {
            if let Some(previous) = index.checked_sub(1).map(|at| rows[at]) {
                let word = row.split(' ').next().unwrap_or_default().len();
                draft.push(if previous.len() + 3 + word > width.saturating_sub(3) {
                    ' '
                } else {
                    '\n'
                });
            }
            draft.push_str(row);
        }
        self.layout(&draft).map(|_| draft)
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
            checks.push(at("Left", edge));
            checks.push(at("Right", continuation));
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_same_visible_rows_require_distinct_logical_and_whitespace_evidence() {
        let rows = [
            "A0123456789 balance charlie delta echo foxtrot golf",
            "hotel india juliet kilo lima november oscar papa quebec",
            "romeo sierra tango uniform victor",
        ];
        let plan = |draft: &str| visible_mirror_layout(&rows, 19, 60, draft).unwrap();
        let soft = plan(&rows.join(" "));
        let hard = plan(&rows.join("\n"));
        let spaces = plan(&format!("{}  {} {}", rows[0], rows[1], rows[2]));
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
        assert!(visible_mirror_layout(&rows[..2], 19, 60, &rows.join(" ")).is_none());
        assert!(visible_mirror_layout(&rows, 19, 60, "another visible draft").is_none());
        assert!(visible_mirror_layout(&rows, 19, 53, &rows.join("\n")).is_none());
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
            scan.candidate().unwrap(),
            "alpha\nbravo\ncharlie\ndelta\necho"
        );

        // A long row that could not take the next word was wrapped there; every other break is a new line.
        let start = capture(0, &["alpha bravo charlie", "delta", "echo"], 2);
        let mut wrapped = ClaudeClippedReadback::new(read(&start, None, caret).unwrap()).unwrap();
        assert!(wrapped.candidate().is_none());
        let end = capture(2, &["echo", "foxtrot", "golf"], 0);
        assert!(wrapped.observe(&read(&end, None, caret).unwrap()).is_some());
        assert_eq!(
            wrapped.candidate().unwrap(),
            "alpha bravo charlie delta\necho\nfoxtrot\ngolf"
        );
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
