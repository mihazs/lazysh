//! The selected rows of Claude Code 2.1.326's two rewind screens. No generic Enter on a restore.
use super::ClaudeRewindAction;

const PICKER: &str = "Restore the code and/or conversation to the point before…";
const RESTORE: &str = "Restore to the point before you sent this message:";
const WARNING: &str = "⚠ Restored files go back whole, losing later changes by anyone. Bash changes to other files are not undone.";
const BEFORE: &str = "The conversation goes back to before this message.";
const KEEP_CONVERSATION: &str = "The conversation will be unchanged.";
const KEEP_CODE: &str = "The code will be unchanged.";
const RESTORED: &str = "The code will be restored ";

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
pub(super) struct Selection {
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
    (number >= 1 && number <= 6 && !label.is_empty()).then_some((marked, number, label))
}
fn selection(row: usize, text: &str, summary: bool) -> Selection {
    Selection {
        row,
        column: (!summary).then_some(text.len() - text.trim_start().len()),
    }
}
fn picker(seen: &[String], action: ClaudeRewindAction) -> Option<Selection> {
    if seen.last()?.trim() != "Enter to continue · Esc to cancel" {
        return None;
    }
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
    let has_code = numbers == [1, 2, 3, 4, 5] || numbers == [2, 3, 4, 5, 6];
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

pub(super) fn selected(seen: &[String], action: ClaudeRewindAction) -> Option<Selection> {
    if seen.first()?.trim() != "Rewind" {
        return None;
    }
    if seen.last()?.trim() == "Enter to continue · Esc to cancel" {
        picker(seen, action)
    } else {
        restore(seen, action)
    }
}
pub(super) fn rewind_frame(row: &str) -> bool {
    let row = row.trim();
    row.chars().count() >= 20 && row.chars().all(|c| matches!(c, '─' | '▔')) || row.ends_with(" ▔")
}

#[cfg(test)]
mod tests {
    use super::super::rewind_fixture_data::capture;
    use super::*;
    use ClaudeRewindAction as Key;
    fn rows(capture: &str) -> Vec<String> {
        capture.lines().skip(1).map(str::to_owned).collect()
    }
    #[test]
    fn each_claude_restore_key_requires_its_selected_effect_and_complete_code_warning() {
        let full = rows(&capture("code"));
        assert!(selected(&full, Key::RestoreBoth).is_some());
        for key in [
            Key::RestoreCode,
            Key::RestoreConversation,
            Key::CancelRestore,
            Key::Choose,
            Key::Dismiss,
            Key::Up,
        ] {
            assert!(selected(&full, key).is_none(), "{key:?}");
        }
        assert!(selected(&full, Key::Down).is_some());
        let clipped = rows(&capture("code-clipped"));
        assert!(selected(&clipped, Key::RestoreBoth).is_none());
        assert!(selected(&clipped, Key::Down).is_some());
        let narrow = rows(&capture("narrow"));
        assert!(selected(&narrow, Key::RestoreConversation).is_some());
        assert!(selected(&narrow, Key::RestoreBoth).is_none());
        let cancel = rows(&capture("cancel"));
        assert!(selected(&cancel, Key::CancelRestore).is_some());
        assert!(selected(&cancel, Key::Down).is_none());
        for bad in [
            capture("code").replace("Restore code and conversation", "Restore code"),
            capture("code").replace(
                "The code will be restored -1 in owned-note.txt.",
                "The code will be unchanged.",
            ),
            capture("code").replace("   ❯", "     "),
            capture("code").replace("owned write marker", "owned write marker…"),
        ] {
            assert!(selected(&rows(&bad), Key::RestoreBoth).is_none());
        }
    }
    #[test]
    fn claude_picker_enter_only_opens_a_unique_visible_prompt() {
        let capture = include_str!("../../src/test/agentDialogs/claude-2.1.326-rewind-narrow.txt");
        let current = rows(capture);
        assert!(selected(&current, Key::Choose).is_none());
        assert!(selected(&current, Key::Up).is_some());
        let chosen = capture
            .replace("   ❯ (current)", "     (current)")
            .replace("     first owned marker", "   ❯ first owned marker");
        assert!(selected(&rows(&chosen), Key::Choose).is_some());
        assert!(selected(
            &rows(&chosen.replace("second owned marker", "first owned marker")),
            Key::Choose
        )
        .is_none());
    }
}
