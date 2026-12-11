// Copyright 2026 lazysh contributors. SPDX-License-Identifier: Apache-2.0
//! Exact blocking Codex 0.175 question pages and their explicit incomplete-answer confirmation, not the async queue.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BlockingQuestion {
    Choices,
    EmptyNotes,
    WrittenNotes,
    StoredNotes,
    Confirmation,
}

#[derive(Clone, Copy)]
struct Page {
    number: usize,
    total: usize,
}
struct Shape {
    mode: BlockingQuestion,
    selected: usize,
    count: usize,
    page: Option<Page>,
}

fn page_header(row: &str) -> Option<Page> {
    let tail = row.strip_prefix("  Question ")?;
    let (numbers, remaining) = tail
        .split_once(" (")
        .map_or((tail, None), |(numbers, rest)| (numbers, Some(rest)));
    let (current, total) = numbers.split_once('/')?;
    let (number, total) = (current.parse::<usize>().ok()?, total.parse::<usize>().ok()?);
    if !(1..=9).contains(&total)
        || !(1..=total).contains(&number)
        || numbers != format!("{number}/{total}")
    {
        return None;
    }
    if let Some(rest) = remaining {
        let unanswered = rest.strip_suffix(" unanswered)")?.parse::<usize>().ok()?;
        if !(1..=total).contains(&unanswered) || rest != format!("{unanswered} unanswered)") {
            return None;
        }
    } else if total == 1 {
        return None;
    }
    Some(Page { number, total })
}
fn words(rows: &[String]) -> String {
    rows.iter()
        .flat_map(|row| row.split_whitespace())
        .filter(|word| *word != "|")
        .collect::<Vec<_>>()
        .join(" ")
}
fn options<'a>(
    rows: impl Iterator<Item = &'a String>,
    wrapped_title: bool,
) -> Option<(Vec<String>, usize)> {
    let mut values: Vec<String> = Vec::new();
    let mut selected = None;
    for row in rows.filter(|row| !row.trim().is_empty()) {
        let parsed = row
            .strip_prefix("  › ")
            .map(|tail| (true, tail))
            .or_else(|| row.strip_prefix("    ").map(|tail| (false, tail)))
            .and_then(|(marked, tail)| {
                let (number, label) = tail.split_once(". ")?;
                Some((marked, number.parse::<usize>().ok()?, label))
            });
        if let Some((marked, number, label)) = parsed {
            if number != values.len() + 1 || label.trim().is_empty() {
                return None;
            }
            if marked && selected.replace(values.len()).is_some() {
                return None;
            }
            values.push(label.to_owned());
        } else if let Some(last) = values.last_mut() {
            if !row.starts_with("       ") {
                return None;
            }
            last.push(' ');
            last.push_str(row.trim());
        } else if !wrapped_title || !row.starts_with("  ") || row.starts_with("  › ") {
            return None;
        }
    }
    for value in &mut values {
        *value = value.split_whitespace().collect::<Vec<_>>().join(" ");
    }
    Some((values, selected?))
}
fn confirmation(seen: &[String]) -> Option<Shape> {
    // This is a separate, explicit choice, never a response automatically inferred from a page disappearing.
    let mut content = seen[1..].iter().filter(|row| !row.is_empty());
    let count_row = content.next()?.strip_prefix("  ")?;
    let count = count_row.split_whitespace().next()?.parse::<usize>().ok()?;
    let description = format!(
        "{count} unanswered question{}",
        if count == 1 { "" } else { "s" }
    );
    if !(1..=8).contains(&count) || count_row != description {
        return None;
    }
    let footer = seen
        .iter()
        .position(|row| row.starts_with("  Press enter to confirm"))?;
    if words(&seen[footer..]) != "Press enter to confirm or esc to go back" {
        return None;
    }
    let count_at = seen
        .iter()
        .position(|row| row.strip_prefix("  ") == Some(count_row))?;
    if count_at >= footer {
        return None;
    }
    let (options, selected) = options(seen[count_at + 1..footer].iter(), false)?;
    if options
        != [
            format!("Proceed Submit with {description}"),
            "Go back Return to the first unanswered question".to_owned(),
        ]
    {
        return None;
    }
    Some(Shape {
        mode: BlockingQuestion::Confirmation,
        selected,
        count: 2,
        page: None,
    })
}

fn blocking_question_shape(seen: &[String]) -> Option<Shape> {
    if seen.iter().any(|row| row.chars().any(char::is_control)) {
        return None;
    }
    if seen.first()?.as_str() == "  Submit with unanswered questions?" {
        return confirmation(seen);
    }
    let page = page_header(seen.first()?)?;
    if seen[1..].iter().any(|row| row.starts_with("  Question ")) {
        return None;
    }
    let foot = seen.iter().position(|row| row.starts_with("  tab "))?;
    let footer = words(&seen[foot..]);
    let submit = if page.total > 1 && page.number == page.total {
        "all"
    } else {
        "answer"
    };
    let nav = if page.total > 1 {
        " ←/→ to navigate questions"
    } else {
        ""
    };
    let choice_footer = format!("tab to add notes enter to submit {submit}{nav} esc to interrupt");
    let notes_footer = format!("tab or esc to clear notes enter to submit {submit}");
    let stored = page.total > 1 && footer == format!("{notes_footer}{nav}");
    let (end, mode) = if footer == choice_footer {
        (foot, BlockingQuestion::Choices)
    } else if footer == notes_footer || stored {
        // The real packaged pane can draw both editor borders as blank lines.
        let rule = |row: &str| {
            row.strip_prefix("  ")
                .is_some_and(|line| line.chars().count() >= 8 && line.chars().all(|c| c == '─'))
        };
        let top = foot.checked_sub(3)?;
        if seen[top] != seen[top + 2] || !(seen[top].is_empty() || rule(&seen[top])) {
            return None;
        }
        let value = seen[top + 1].strip_prefix("  › ")?;
        if value.trim().is_empty() || (stored && value == "Add notes") {
            return None;
        }
        (
            top,
            if stored {
                BlockingQuestion::StoredNotes
            } else if value == "Add notes" {
                BlockingQuestion::EmptyNotes
            } else {
                BlockingQuestion::WrittenNotes
            },
        )
    } else {
        return None;
    };
    if end <= 1 {
        return None;
    }
    let mut rows = seen[1..end].iter().filter(|row| !row.trim().is_empty());
    let title = rows.next()?;
    if !title.starts_with("  ") || title.starts_with("  › ") {
        return None;
    }
    let (options, selected) = options(rows, true)?;
    ((3..=9).contains(&options.len())
        && options.last()?.as_str() == "None of the above Optionally, add details in notes (tab)")
        .then_some(Shape {
            mode,
            selected,
            count: options.len(),
            page: Some(page),
        })
}

pub fn blocking_question_seen(seen: &[String]) -> Option<BlockingQuestion> {
    blocking_question_shape(seen).map(|shape| shape.mode)
}
pub fn blocking_question_move_seen(seen: &[String], rows: i8) -> bool {
    blocking_question_shape(seen).is_some_and(|shape| {
        matches!(
            shape.mode,
            BlockingQuestion::Choices | BlockingQuestion::Confirmation
        ) && rows != 0
            && shape
                .selected
                .checked_add_signed(isize::from(rows))
                .is_some_and(|target| target < shape.count)
    })
}
pub fn blocking_question_navigate_seen(seen: &[String], next: bool) -> bool {
    blocking_question_shape(seen).is_some_and(|shape| {
        matches!(
            shape.mode,
            BlockingQuestion::Choices | BlockingQuestion::StoredNotes
        ) && shape.page.is_some_and(|page| {
            if next {
                page.number < page.total
            } else {
                page.number > 1
            }
        })
    })
}
pub fn blocking_question_submit_seen(seen: &[String]) -> bool {
    matches!(
        blocking_question_seen(seen),
        Some(
            BlockingQuestion::Choices
                | BlockingQuestion::WrittenNotes
                | BlockingQuestion::Confirmation
        )
    )
}
pub fn blocking_question_toggle_seen(seen: &[String]) -> bool {
    blocking_question_seen(seen).is_some_and(|mode| mode != BlockingQuestion::Confirmation)
}

/// A narrow stored-note footer may wrap its navigation line after an otherwise valid editing prefix.
/// The live screen, not a shortened client block, determines which state can take typing or Enter.
pub fn blocking_question_tail_complete<'a>(
    seen: &[String],
    following: impl Iterator<Item = &'a str>,
) -> bool {
    let editing_multi = blocking_question_shape(seen).is_some_and(|shape| {
        matches!(
            shape.mode,
            BlockingQuestion::EmptyNotes | BlockingQuestion::WrittenNotes
        ) && shape.page.is_some_and(|page| page.total > 1)
    });
    !editing_multi
        || following
            .map(str::trim)
            .find(|row| !row.is_empty())
            .is_none_or(|row| !row.starts_with("←/→"))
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
            opening.replace("Question 1/1", "Question 3/2"),
            opening.replace("None of the above", "Another choice"),
            opening.replace("Add notes", "long\n    wrap"),
            opening.replace("  › 1.", "    1."),
            opening.replace("enter to submit answer", "enter to submit all"),
        ] {
            assert_eq!(blocking_question_seen(&rows(&bad)), None);
        }
    }
    #[test]
    fn multi_page_keys_require_the_advertised_page_and_explicit_confirmation() {
        let parse = |text: &str| text.lines().map(str::to_owned).collect::<Vec<_>>();
        let first = LIST
            .replace("1/1 (1 unanswered)", "1/2 (2 unanswered)")
            .replace(
                "  esc to interrupt",
                "  ←/→ to navigate questions\n  esc to interrupt",
            );
        let first = parse(&first);
        assert!(blocking_question_navigate_seen(&first, true));
        assert!(!blocking_question_navigate_seen(&first, false));
        let stored = LIST.replace("1/1 (1 unanswered)", "2/2").replace("\n\n  tab to add notes\n  enter to submit answer\n  esc to interrupt", "\n\n  › Violet\n\n  tab or esc to clear notes\n  enter to submit all\n  ←/→ to navigate questions");
        let stored = parse(&stored);
        assert_eq!(
            blocking_question_seen(&stored),
            Some(BlockingQuestion::StoredNotes)
        );
        assert!(blocking_question_navigate_seen(&stored, false));
        assert!(!blocking_question_navigate_seen(&stored, true));
        assert!(!blocking_question_submit_seen(&stored));
        assert!(blocking_question_toggle_seen(&stored));
        let editing = &stored[..stored.len() - 1];
        assert_eq!(
            blocking_question_seen(editing),
            Some(BlockingQuestion::WrittenNotes)
        );
        assert!(!blocking_question_tail_complete(
            editing,
            ["", "  ←/→ to navigate questions"].into_iter()
        ));
        assert!(blocking_question_tail_complete(
            editing,
            ["", "  status"].into_iter()
        ));

        let review = "  Submit with unanswered questions?\n  1 unanswered question\n\n  › 1. Proceed  Submit with 1\n                unanswered question\n    2. Go back  Return to the first\n                unanswered question\n\n  Press enter to confirm or esc to go\n  back";
        let seen = parse(review);
        assert_eq!(
            blocking_question_seen(&seen),
            Some(BlockingQuestion::Confirmation)
        );
        assert!(blocking_question_move_seen(&seen, 1));
        assert!(!blocking_question_move_seen(&seen, 2));
        assert!(blocking_question_submit_seen(&seen));
        assert!(!blocking_question_toggle_seen(&seen));
        assert!(!blocking_question_navigate_seen(&seen, true));
        for changed in [
            review.replace("Submit with 1", "Submit with 2"),
            review.replace("go\n  back", "cancel"),
            review.replace("Go back", "Unknown"),
        ] {
            assert_eq!(blocking_question_seen(&parse(&changed)), None);
        }
    }
}
