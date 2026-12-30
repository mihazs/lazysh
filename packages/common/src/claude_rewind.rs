// Copyright 2026 lazysh contributors. SPDX-License-Identifier: GPL-3.0-or-later
//! The selected rows of Claude Code's two rewind screens (2.1.326 and 2.1.354), shared by the tmux host and the managed
//! Herdr guard. No generic Enter on a restore.

/// A semantic Claude picker or restore operation, only on the exact selected row.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ClaudeRewindAction {
    Up,
    Down,
    Choose,
    Dismiss,
    RestoreConversation,
    RestoreBoth,
    RestoreCode,
    CancelRestore,
    PageDown,
    Context,
    Summarize,
}

const PICKER: &str = "Restore the code and/or conversation to the point before…";
const RESTORE: &str = "Restore to the point before you sent this message:";
const WARNING: &str = "⚠ Restored files go back whole, losing later changes by anyone. Bash changes to other files are not undone.";
const BEFORE: &str = "The conversation goes back to before this message.";
const KEEP_CONVERSATION: &str = "The conversation will be unchanged.";
const KEEP_CODE: &str = "The code will be unchanged.";
const RESTORED: &str = "The code will be restored ";
const FROM: &str = "Messages after this point will be summarized.";
const UP_TO: &str =
    "Earlier messages will be summarized. This message and later ones stay as they are.";
// 2.1.354 writes its key names in lower case, names the arrows on a wide picker and adds a footer to the restore screen.
const PICKER_FOOTERS: [&str; 3] = [
    "Enter to continue · Esc to cancel",
    "enter to continue · esc to cancel",
    "↑/↓ to navigate · enter to continue · esc to cancel",
];
/// 2.1.354's footer under the restore page; 2.1.326 draws none.
const BACK: &str = "enter to confirm · esc to go back";
const FAILED: &str = "✘ Couldn't summarize:";
const PLACEHOLDER: &str = "add context (optional)";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Choice {
    Both,
    Conversation,
    Code,
    From,
    UpTo,
    Cancel,
}
impl Choice {
    fn label(self) -> &'static str {
        match self {
            Self::Both => "Restore code and conversation",
            Self::Conversation => "Restore conversation",
            Self::Code => "Restore code",
            Self::From => "Summarize from here",
            Self::UpTo => "Summarize up to here",
            Self::Cancel => "Never mind",
        }
    }
    fn summary(self) -> bool {
        matches!(self, Self::From | Self::UpTo)
    }
}

/// What the pane must also show for the key to go.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Selection {
    /// The hidden cursor inside the highlighted option's `rows` rows from `row`; nothing below the block.
    Cursor {
        row: usize,
        rows: usize,
        column: Option<usize>,
    },
    /// A failed summary: nothing below the block.
    Page,
    /// A running summary: its spinner and footer below the block, whose glyph is never compared.
    Running,
}

/// A row without the `↑`/`↓` PageDown draws at its right edge.
fn unscrolled(row: &str) -> &str {
    let row = row.trim_end();
    match row.strip_suffix(['↑', '↓']) {
        Some(rest) if rest.ends_with(char::is_whitespace) => rest.trim_end(),
        _ => row,
    }
}
fn join<'a>(rows: impl Iterator<Item = &'a str>) -> String {
    rows.map(unscrolled)
        .map(str::trim)
        .filter(|row| !row.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}
fn unclipped(text: &str) -> bool {
    !text.is_empty()
        && !text.contains(['…', '↓'])
        && !text.contains("...")
        && !text.chars().any(char::is_control)
}
fn option(row: &str) -> Option<(Option<char>, usize, &str)> {
    let text = row.trim_start();
    if !(2..=5).contains(&(row.len() - text.len())) {
        return None;
    }
    let marked = text.chars().next().filter(|c| matches!(c, '❯' | '↑' | '↓'));
    let rest = if let Some(mark) = marked {
        text.strip_prefix(mark)?.strip_prefix(' ')?
    } else {
        text
    };
    let (number, label) = rest.split_once(". ")?;
    let number = number.parse::<usize>().ok()?;
    ((1..=6).contains(&number) && !label.is_empty()).then_some((marked, number, label))
}
fn picker(seen: &[String], action: ClaudeRewindAction) -> Option<Selection> {
    let groups = seen[..seen.len() - 1]
        .split(|row| row.trim().is_empty())
        .filter(|group| !group.is_empty())
        .collect::<Vec<_>>();
    if groups.len() < 3
        || !(groups[0].len() == 1 && groups[0][0].trim() == "Rewind")
        || join(groups[1].iter().map(String::as_str)) != PICKER
    {
        return None;
    }
    let mut choices = Vec::new();
    let mut selected = None;
    for group in &groups[2..] {
        let line = group[0].trim_start();
        let marked = line.strip_prefix("❯ ");
        let label = marked.unwrap_or(line);
        if !unclipped(label)
            || (label == "(current)" && group.len() != 1)
            || (label != "(current)" && (group.len() != 2 || !unclipped(group[1].trim())))
        {
            return None;
        }
        if marked.is_some() {
            let row = seen.iter().position(|row| row == &group[0])?;
            if selected.replace((choices.len(), row)).is_some() {
                return None;
            }
        }
        choices.push(label);
    }
    let (index, row) = selected?;
    if choices
        .iter()
        .filter(|label| **label == choices[index])
        .count()
        != 1
    {
        return None;
    }
    let allowed = match action {
        ClaudeRewindAction::Up => index > 0,
        ClaudeRewindAction::Down => index + 1 < choices.len(),
        ClaudeRewindAction::Choose => choices[index] != "(current)",
        ClaudeRewindAction::Dismiss => true,
        _ => false,
    };
    allowed.then(|| Selection::Cursor {
        row,
        rows: 1,
        column: Some(seen[row].len() - seen[row].trim_start().len()),
    })
}
/// Whether an option row and the rows it wraps onto are `choice`'s, and whether a summary row holds context.
fn read_option(choice: Choice, marked: bool, first: &str, rest: &[&str]) -> Option<bool> {
    let label = choice.label();
    let text = std::iter::once(first)
        .chain(rest.iter().copied())
        .collect::<Vec<_>>()
        .join(" ");
    if text == label {
        return Some(false);
    }
    if !choice.summary() {
        return None;
    }
    if marked {
        if text == format!("{label}: {PLACEHOLDER}") {
            return Some(false);
        }
        // A narrow pane draws the empty field beside a wrapped label.
        if let Some((head, field)) = first.split_once("  ") {
            let field = field.trim_start().trim_end_matches('…');
            let wrapped = std::iter::once(head)
                .chain(rest.iter().copied())
                .collect::<Vec<_>>()
                .join(" ");
            if field.starts_with("add context (")
                && PLACEHOLDER.starts_with(field)
                && wrapped == format!("{label}:")
            {
                return Some(false);
            }
        }
    }
    text.strip_prefix(label)?
        .strip_prefix(": ")
        .filter(|context| !context.is_empty())
        .map(|_| true)
}
/// The heading, quoted prompt and age above the effect; `skip` is the title row, absent once PageDown scrolled it off.
fn quoted(seen: &[String], skip: usize) -> Option<usize> {
    let quote = seen
        .iter()
        .position(|row| row.trim_start().starts_with("│ "))?;
    if join(seen.get(skip..quote)?.iter().map(String::as_str)) != RESTORE {
        return None;
    }
    let prompt = unscrolled(&seen[quote]).trim().strip_prefix("│ ")?;
    let age = unscrolled(seen.get(quote + 1)?)
        .trim()
        .strip_prefix("│ (")?
        .strip_suffix(" ago)")?;
    let (digits, unit) = age.split_at_checked(age.len().checked_sub(1)?)?;
    (unclipped(prompt)
        && !digits.is_empty()
        && digits.bytes().all(|b| b.is_ascii_digit())
        && matches!(unit, "s" | "m" | "h" | "d"))
    .then_some(quote)
}
/// A summary that runs or failed takes only Escape.
fn summary_page(seen: &[String], skip: usize, action: ClaudeRewindAction) -> Option<Selection> {
    if action != ClaudeRewindAction::Dismiss {
        return None;
    }
    if seen.last()?.trim() == "esc to cancel" {
        let failed = seen.iter().any(|row| row.trim() == FAILED);
        return (skip == 1 && failed).then_some(Selection::Page);
    }
    let quote = quoted(seen, skip)?;
    let effect = join(seen.get(quote + 2..)?.iter().map(String::as_str));
    (effect == FROM || effect == UP_TO).then_some(Selection::Running)
}
/// One option of the restore page: where it starts, and the rows it wraps onto.
struct Row<'a> {
    mark: Option<char>,
    number: usize,
    label: &'a str,
    at: usize,
    rest: Vec<&'a str>,
}
fn restore(seen: &[String], skip: usize, action: ClaudeRewindAction) -> Option<Selection> {
    let quote = quoted(seen, skip)?;
    let first = (quote + 2..seen.len()).find(|i| option(unscrolled(&seen[*i])).is_some())?;
    let effect = join(seen[quote + 2..first].iter().map(String::as_str));
    let back = seen.last()?.trim() == BACK;
    let body = &seen[..seen.len() - usize::from(back)];
    let mut rows: Vec<Row> = Vec::new();
    let mut end = first;
    while let Some(row) = body.get(end).map(|row| unscrolled(row)) {
        if let Some((mark, number, label)) = option(row) {
            rows.push(Row {
                mark,
                number,
                label,
                at: end,
                rest: Vec::new(),
            });
        } else if !row.trim().is_empty() && row.len() - row.trim_start().len() >= 7 {
            rows.last_mut()?.rest.push(row.trim());
        } else {
            break;
        }
        end += 1;
    }
    let numbers = rows.iter().map(|row| row.number).collect::<Vec<_>>();
    let start = *numbers.first()?;
    let has_code = start == 2 || rows[0].label == Choice::Both.label();
    let choices: &[Choice] = if has_code {
        &[
            Choice::Both,
            Choice::Conversation,
            Choice::Code,
            Choice::From,
            Choice::UpTo,
            Choice::Cancel,
        ]
    } else {
        &[
            Choice::Conversation,
            Choice::From,
            Choice::UpTo,
            Choice::Cancel,
        ]
    };
    let last = start + numbers.len() - 1;
    if numbers
        .iter()
        .zip(start..)
        .any(|(number, at)| *number != at)
        || !(start == 1 || has_code && start == 2)
        || last > choices.len()
    {
        return None;
    }
    let mut highlighted = None;
    let mut context = false;
    for (i, row) in rows.iter().enumerate() {
        let Row {
            mark,
            number,
            label,
            at,
            rest,
        } = row;
        let choice = choices[number - 1];
        let marked = *mark == Some('❯');
        let holds = read_option(choice, marked, label, rest)?;
        match mark {
            Some('❯') => {
                if highlighted
                    .replace((i, *number, choice, *at, 1 + rest.len()))
                    .is_some()
                {
                    return None;
                }
                context = holds;
            }
            Some('↑') if !has_code || i != 0 || *number != 2 => return None,
            Some('↓') if !has_code || i + 1 != rows.len() || *number != 5 => return None,
            _ => {}
        }
    }
    let (i, number, choice, at, span) = highlighted?;
    // A page cut off at the bottom of the pane ends with the scroll indicator; only then may rows be missing from the list.
    let bottom = seen.last()?.trim_end();
    let cut = !back && bottom.ends_with('↓') && unscrolled(bottom) != bottom;
    if start == 2 && rows[0].mark != Some('↑') {
        return None;
    }
    if !cut
        && if has_code {
            last < 5 || last == 5 && rows.last()?.mark != Some('↓') && i + 1 != rows.len()
        } else {
            numbers.len() != 4
        }
    {
        return None;
    }
    let code_prefix = match choice {
        Choice::Both => Some(BEFORE),
        Choice::Code => Some(KEEP_CONVERSATION),
        _ => None,
    };
    let effect_matches = if let Some(prefix) = code_prefix {
        effect
            .strip_prefix(&format!("{prefix} {RESTORED}"))
            .and_then(|value| value.strip_suffix('.'))
            .is_some_and(unclipped)
    } else {
        effect
            == match choice {
                Choice::Conversation => format!("{BEFORE} {KEEP_CODE}"),
                Choice::Cancel => format!("{KEEP_CONVERSATION} {KEEP_CODE}"),
                Choice::From => FROM.into(),
                Choice::UpTo => UP_TO.into(),
                _ => return None,
            }
    };
    if !effect_matches {
        return None;
    }
    // Only the warning may follow the options; a short pane cuts it, or leaves it wholly below.
    let warning = join(body[end..].iter().map(String::as_str));
    let full = warning == WARNING;
    // A restore choice needs the warning on screen; only a summary's typed context pushes it wholly off the page.
    if if warning.is_empty() {
        has_code && !choice.summary()
    } else {
        !(has_code && warning.starts_with("⚠ ") && WARNING.starts_with(&warning))
    } {
        return None;
    }
    let risky = matches!(choice, Choice::Both | Choice::Code);
    let allowed = match action {
        ClaudeRewindAction::Up => number > 1,
        ClaudeRewindAction::Down => number < choices.len(),
        ClaudeRewindAction::RestoreConversation => choice == Choice::Conversation,
        ClaudeRewindAction::RestoreBoth => choice == Choice::Both && full,
        ClaudeRewindAction::RestoreCode => choice == Choice::Code && full,
        ClaudeRewindAction::CancelRestore => choice == Choice::Cancel,
        ClaudeRewindAction::PageDown => risky && !full,
        ClaudeRewindAction::Context => choice.summary() && !context,
        ClaudeRewindAction::Summarize => choice.summary(),
        ClaudeRewindAction::Dismiss => back,
        ClaudeRewindAction::Choose => false,
    };
    allowed.then(|| Selection::Cursor {
        row: at,
        // An empty field keeps the cursor on the option's row; a typed context carries it down its wrapped rows.
        rows: if context { span } else { 1 },
        column: (!choice.summary()).then(|| seen[at].len() - seen[at].trim_start().len()),
    })
}

/// What the screen block `seen` grants `action`: nothing when it grants no key.
pub fn selected(seen: &[String], action: ClaudeRewindAction) -> Option<Selection> {
    let top = unscrolled(seen.first()?).trim();
    let titled = top == "Rewind";
    if !titled && (top.is_empty() || !RESTORE.starts_with(top)) {
        return None;
    }
    if PICKER_FOOTERS.contains(&seen.last()?.trim()) {
        return titled.then(|| picker(seen, action)).flatten();
    }
    let skip = usize::from(titled);
    summary_page(seen, skip, action).or_else(|| restore(seen, skip, action))
}
fn rewind_frame(row: &str) -> bool {
    let row = row.trim();
    row.chars().count() >= 20 && row.chars().all(|c| matches!(c, '─' | '▔')) || row.ends_with(" ▔")
}
/// The pane's visible rows and its hidden caret must both show the chosen row: the block ends the screen under Claude's
/// frame line, is drawn once, and the caret Claude parks on the highlighted row is there.
pub fn proved(
    rows: &[String],
    seen: &[String],
    action: ClaudeRewindAction,
    (x, y): (usize, usize),
    height: usize,
) -> bool {
    let Some(selection) = selected(seen, action) else {
        return false;
    };
    let mut matches = rows.windows(seen.len()).enumerate().filter(|(_, run)| {
        run.iter()
            .zip(seen)
            .all(|(row, want)| row.trim_end() == want.trim_end())
    });
    let Some((start, _)) = matches.next() else {
        return false;
    };
    // Scrolled by PageDown, a blank row can separate the heading from the rule.
    let framed = rows[..start]
        .iter()
        .rfind(|row| !row.trim().is_empty())
        .is_some_and(|row| rewind_frame(row));
    let mut tail = rows[start + seen.len()..]
        .iter()
        .map(|row| row.trim())
        .filter(|row| !row.is_empty());
    matches.next().is_none()
        && framed
        && rows.len() == height
        && match selection {
            Selection::Cursor { row, rows, column } => {
                tail.next().is_none()
                    && (start + row..start + row + rows).contains(&y)
                    && column.is_none_or(|column| column == x)
            }
            Selection::Page => tail.next().is_none(),
            Selection::Running => {
                tail.next()
                    .is_some_and(|row| row.ends_with(" Summarizing…"))
                    && tail.next_back() == Some("esc to cancel")
            }
        }
}
