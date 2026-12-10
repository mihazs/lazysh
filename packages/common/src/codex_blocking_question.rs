// Copyright 2026 lazysh contributors. SPDX-License-Identifier: Apache-2.0
//! Exact single-question blocking Codex 0.175 form, not the async queue.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BlockingQuestion {
    Choices,
    EmptyNotes,
    WrittenNotes,
}

fn blocking_question_shape(seen: &[String]) -> Option<(BlockingQuestion, usize, usize)> {
    if seen.iter().any(|row| row.chars().any(char::is_control)) {
        return None;
    }
    if seen.first()?.as_str() != "  Question 1/1 (1 unanswered)" {
        return None;
    }
    if seen[1..].iter().any(|row| row.starts_with("  Question ")) {
        return None;
    }
    let foot = seen.iter().position(|row| row.starts_with("  tab "))?;
    let footer = seen[foot..]
        .iter()
        .flat_map(|row| row.split_whitespace())
        .filter(|word| *word != "|")
        .collect::<Vec<_>>()
        .join(" ");
    let rule = |row: &str| {
        row.strip_prefix("  ")
            .is_some_and(|line| line.chars().count() >= 8 && line.chars().all(|c| c == '─'))
    };
    let (end, mode) = match footer.as_str() {
        "tab to add notes enter to submit answer esc to interrupt" => {
            (foot, BlockingQuestion::Choices)
        }
        "tab or esc to clear notes enter to submit answer" => {
            // The real packaged pane can draw both editor borders as blank lines.
            let top = foot.checked_sub(3)?;
            if seen[top] != seen[top + 2] || !(seen[top].is_empty() || rule(&seen[top])) {
                return None;
            }
            let value = seen[top + 1].strip_prefix("  › ")?;
            if value.trim().is_empty() {
                return None;
            }
            (
                top,
                if value == "Add notes" {
                    BlockingQuestion::EmptyNotes
                } else {
                    BlockingQuestion::WrittenNotes
                },
            )
        }
        _ => return None,
    };
    let mut rows = seen[1..end].iter().filter(|row| !row.trim().is_empty());
    let title = rows.next()?;
    if !title.starts_with("  ") || title.starts_with("  › ") {
        return None;
    }
    let mut options: Vec<String> = Vec::new();
    let mut selected = None;
    for row in rows {
        let parsed = row
            .strip_prefix("  › ")
            .map(|tail| (true, tail))
            .or_else(|| row.strip_prefix("    ").map(|tail| (false, tail)))
            .and_then(|(marked, tail)| {
                let (number, label) = tail.split_once(". ")?;
                Some((marked, number.parse::<usize>().ok()?, label))
            });
        if let Some((marked, number, label)) = parsed {
            if number != options.len() + 1 || label.trim().is_empty() {
                return None;
            }
            if marked && selected.replace(options.len()).is_some() {
                return None;
            }
            options.push(label.to_owned());
        } else if let Some(last) = options.last_mut() {
            if !row.starts_with("       ") {
                return None;
            }
            last.push(' ');
            last.push_str(row.trim());
        } else if !row.starts_with("  ") || row.starts_with("  › ") {
            return None;
        }
    }
    let last = options
        .last()?
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    ((3..=9).contains(&options.len())
        && last == "None of the above Optionally, add details in notes (tab)")
        .then_some((mode, selected?, options.len()))
}

pub fn blocking_question_seen(seen: &[String]) -> Option<BlockingQuestion> {
    blocking_question_shape(seen).map(|(mode, _, _)| mode)
}

pub fn blocking_question_move_seen(seen: &[String], rows: i8) -> bool {
    blocking_question_shape(seen).is_some_and(|(mode, selected, count)| {
        mode == BlockingQuestion::Choices
            && rows != 0
            && selected
                .checked_add_signed(isize::from(rows))
                .is_some_and(|target| target < count)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    const LIST: &str = "  Question 1/1 (1 unanswered)\n  Which color?\n\n  › 1. Red  Choose red.\n    2. Green  Choose green.\n    3. None of the above  Optionally,\n                          add details in notes (tab)\n\n  tab to add notes\n  enter to submit answer\n  esc to interrupt";
    #[test]
    fn recognises_only_the_captured_blocking_notes_forms() {
        let rows = |text: &str| text.lines().map(str::to_owned).collect::<Vec<_>>();
        assert_eq!(
            blocking_question_seen(&rows(LIST)),
            Some(BlockingQuestion::Choices)
        );
        let opening = LIST.replace("\n\n  tab to add notes\n  enter to submit answer\n  esc to interrupt", "\n  ────────────────────────\n  › Add notes\n  ────────────────────────\n  tab or esc to clear notes\n  enter to submit answer");
        assert_eq!(
            blocking_question_seen(&rows(&opening)),
            Some(BlockingQuestion::EmptyNotes)
        );
        assert_eq!(
            blocking_question_seen(&rows(&opening.replace("Add notes", "Violet"))),
            Some(BlockingQuestion::WrittenNotes)
        );
        let blank = opening.replace("  ────────────────────────", "");
        assert_eq!(
            blocking_question_seen(&rows(&blank)),
            Some(BlockingQuestion::EmptyNotes)
        );
        assert_eq!(
            blocking_question_seen(&rows(&blank.replace("Add notes", "Violet"))),
            Some(BlockingQuestion::WrittenNotes)
        );
        for bad in [
            blank.replace("\n  › Add notes\n", "\n  › Add notes\n  wrap\n"),
            opening.replace("Question 1/1", "Question 1/2"),
            opening.replace("None of the above", "Another choice"),
            opening.replace("Add notes", "long\n    wrap"),
            opening.replace("  › 1.", "    1."),
            opening.replace("enter to submit answer", "enter to submit all"),
        ] {
            assert_eq!(blocking_question_seen(&rows(&bad)), None);
        }
    }
}
