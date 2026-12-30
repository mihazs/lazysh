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
}

const PICKER: &str = "Restore the code and/or conversation to the point before…";
const RESTORE: &str = "Restore to the point before you sent this message:";
const WARNING: &str = "⚠ Restored files go back whole, losing later changes by anyone. Bash changes to other files are not undone.";
const BEFORE: &str = "The conversation goes back to before this message.";
const KEEP_CONVERSATION: &str = "The conversation will be unchanged.";
const KEEP_CODE: &str = "The code will be unchanged.";
const RESTORED: &str = "The code will be restored ";
// 2.1.354 writes its key names in lower case, names the arrows on a wide picker and adds a footer to the restore screen.
const PICKER_FOOTERS: [&str; 3] = [
    "Enter to continue · Esc to cancel",
    "enter to continue · esc to cancel",
    "↑/↓ to navigate · enter to continue · esc to cancel",
];
const RESTORE_FOOTER: &str = "enter to confirm · esc to go back";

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

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Selection {
    pub row: usize,
    pub column: Option<usize>,
}

fn join<'a>(rows: impl Iterator<Item = &'a str>) -> String {
    rows.map(str::trim)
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
fn selection(row: usize, text: &str, summary: bool) -> Selection {
    Selection {
        row,
        column: (!summary).then_some(text.len() - text.trim_start().len()),
    }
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
    allowed.then(|| selection(row, &seen[row], false))
}
fn restore(seen: &[String], action: ClaudeRewindAction) -> Option<Selection> {
    let quote = seen
        .iter()
        .position(|row| row.trim_start().starts_with("│ "))?;
    if join(seen[1..quote].iter().map(String::as_str)) != RESTORE {
        return None;
    }
    let prompt = seen[quote].trim().strip_prefix("│ ")?;
    let age = seen
        .get(quote + 1)?
        .trim()
        .strip_prefix("│ (")?
        .strip_suffix(" ago)")?;
    let (unit, digits) = age.split_at_checked(age.len().checked_sub(1)?)?;
    if !unclipped(prompt)
        || unit.is_empty()
        || !unit.bytes().all(|b| b.is_ascii_digit())
        || !matches!(digits, "s" | "m" | "h" | "d")
    {
        return None;
    }
    let first = (quote + 2..seen.len()).find(|i| option(&seen[*i]).is_some())?;
    let effect = join(seen[quote + 2..first].iter().map(String::as_str));
    let rows = seen[first..]
        .iter()
        .map(|row| option(row))
        .take_while(Option::is_some)
        .flatten()
        .collect::<Vec<_>>();
    let numbers = rows.iter().map(|row| row.1).collect::<Vec<_>>();
    // 2.1.326 scrolls its six code choices five at a time; 2.1.354 draws them all.
    let has_code =
        numbers == [1, 2, 3, 4, 5] || numbers == [2, 3, 4, 5, 6] || numbers == [1, 2, 3, 4, 5, 6];
    let choices: &[Choice] = if has_code {
        &[
            Choice::Both,
            Choice::Conversation,
            Choice::Code,
            Choice::From,
            Choice::UpTo,
            Choice::Cancel,
        ]
    } else if numbers == [1, 2, 3, 4] {
        &[
            Choice::Conversation,
            Choice::From,
            Choice::UpTo,
            Choice::Cancel,
        ]
    } else {
        return None;
    };
    let mut highlighted = None;
    for (i, (mark, number, label)) in rows.iter().enumerate() {
        let choice = choices[number - 1];
        if *label != choice.label()
            && !(*mark == Some('❯')
                && choice.summary()
                && *label == format!("{}: add context (optional)", choice.label()))
        {
            return None;
        }
        match mark {
            Some('❯') => {
                if highlighted.replace((i, *number, choice)).is_some() {
                    return None;
                }
            }
            Some('↑') if !has_code || i != 0 || *number != 2 => return None,
            Some('↓') if !has_code || i + 1 != rows.len() || *number != 5 => return None,
            _ => {}
        }
    }
    let (i, number, choice) = highlighted?;
    if has_code
        && ((numbers[0] == 2 && rows[0].0 != Some('↑'))
            || (numbers.last() == Some(&5) && rows.last()?.0 != Some('↓') && i + 1 != rows.len()))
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
        effect == match choice {
            Choice::Conversation => format!("{BEFORE} {KEEP_CODE}"),
            Choice::Cancel => format!("{KEEP_CONVERSATION} {KEEP_CODE}"),
            Choice::From => "Messages after this point will be summarized.".into(),
            Choice::UpTo => {
                "Earlier messages will be summarized. This message and later ones stay as they are."
                    .into()
            }
            _ => return None,
        }
    };
    if !effect_matches {
        return None;
    }
    let warning = join(seen[first + rows.len()..].iter().map(String::as_str));
    let full = warning == WARNING;
    if has_code
        && !full
        && !warning
            .strip_suffix(" ↓")
            .is_some_and(|prefix| WARNING.starts_with(prefix))
        || !has_code && !warning.is_empty()
    {
        return None;
    }
    let allowed = match action {
        ClaudeRewindAction::Up => number > 1,
        ClaudeRewindAction::Down => number < choices.len(),
        ClaudeRewindAction::RestoreConversation => choice == Choice::Conversation,
        ClaudeRewindAction::RestoreBoth => choice == Choice::Both && full,
        ClaudeRewindAction::RestoreCode => choice == Choice::Code && full,
        ClaudeRewindAction::CancelRestore => choice == Choice::Cancel,
        _ => false,
    };
    allowed.then(|| selection(first + i, &seen[first + i], choice.summary()))
}

/// The row the caret must be on for `action` on the screen block `seen`, or nothing when that block grants no key.
pub fn selected(seen: &[String], action: ClaudeRewindAction) -> Option<Selection> {
    if seen.first()?.trim() != "Rewind" {
        return None;
    }
    let last = seen.last()?.trim();
    if PICKER_FOOTERS.contains(&last) {
        picker(seen, action)
    } else if last == RESTORE_FOOTER {
        restore(&seen[..seen.len() - 1], action)
    } else {
        restore(seen, action)
    }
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
    matches.next().is_none()
        && rows.len() == height
        && start > 0
        && rewind_frame(&rows[start - 1])
        && rows[start + seen.len()..]
            .iter()
            .all(|row| row.trim().is_empty())
        && y == start + selection.row
        && selection.column.is_none_or(|column| column == x)
}
fn rewind_frame(row: &str) -> bool {
    let row = row.trim();
    row.chars().count() >= 20 && row.chars().all(|c| matches!(c, '─' | '▔')) || row.ends_with(" ▔")
}
