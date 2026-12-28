// Copyright 2026 lazysh contributors. SPDX-License-Identifier: Apache-2.0
use unicode_width::{UnicodeWidthChar, UnicodeWidthStr};

/// Codex 0.175's asynchronous question stack; these are not the blocking question's keys.
pub fn async_queue_seen(seen: &[String]) -> bool {
    let [header, count, hint] = seen else {
        return false;
    };
    let Some((number, noun)) = count
        .trim()
        .strip_prefix("? ")
        .and_then(|row| row.split_once(' '))
    else {
        return false;
    };
    header.trim() == "• Queued follow-up inputs"
        && number.parse::<u8>().is_ok_and(|n| {
            (1..=99).contains(&n)
                && if n == 1 {
                    noun == "question"
                } else {
                    noun == "questions"
                }
        })
        && matches!(hint.trim(), "shift+← to answer" | "⇧← to answer")
}
/// A screen row without the countdown Codex draws on a new follow-up's queue row (`? 2 questions · 17s`).
/// The number changes every second, so the live screen is compared without it.
pub fn without_queue_countdown(row: &str) -> &str {
    let Some((head, left)) = row.rsplit_once(" · ") else {
        return row;
    };
    let counting = left
        .strip_suffix('s')
        .is_some_and(|n| (1..=3).contains(&n.len()) && n.bytes().all(|b| b.is_ascii_digit()));
    if counting
        && head.starts_with("  ? ")
        && (head.ends_with(" question") || head.ends_with(" questions"))
    {
        head
    } else {
        row
    }
}
pub const ASYNC_TEXT_PLACEHOLDER: &str = "Type your answer";

pub fn async_text_seen(seen: &[String]) -> bool {
    let Some(placeholder) = seen
        .iter()
        .position(|row| row.trim() == ASYNC_TEXT_PLACEHOLDER)
    else {
        return async_other_seen(seen);
    };
    if placeholder < 2
        || seen
            .first()
            .is_none_or(|row| row.trim() != "• Queued follow-up inputs")
        || seen[..placeholder]
            .iter()
            .any(|row| row.trim_start().starts_with("› "))
    {
        return false;
    }
    async_footer(&seen[placeholder + 1..])
}

// The terminal ink map has one entry per scalar. Refuse zero-width and composed clusters
// until the screen reader can prove how those clusters occupy the live editor.
fn other_cell_width(value: &str) -> Option<usize> {
    let mut cells = 0;
    for character in value.chars() {
        if character.is_whitespace() && character != ' ' {
            return None;
        }
        let width = character.width()?;
        if width == 0 {
            return None;
        }
        cells += width;
    }
    (cells == value.width()).then_some(cells)
}

/// Exact selected final numbered row; without a live visible caret this is not proof of an edited Other.
pub fn async_other_row(seen: &[String]) -> Option<(usize, usize, &str)> {
    if seen
        .first()
        .is_none_or(|row| row != "• Queued follow-up inputs")
    {
        return None;
    }
    let (selected, row) = seen
        .iter()
        .enumerate()
        .find(|(_, row)| row.starts_with("  › "))?;
    let (number, value) = row.strip_prefix("  › ")?.split_once(". ")?;
    let ordinal = number.parse::<usize>().ok()?;
    if !(2..=12).contains(&ordinal)
        || number != ordinal.to_string()
        || value.is_empty()
        || value.trim() != value
        || other_cell_width(value).is_none()
    {
        return None;
    }
    let start = seen[..selected]
        .iter()
        .position(|row| row.starts_with("    1. "))?;
    (start > 2
        && seen[start - 1].trim().is_empty()
        && seen[1..start - 1].iter().any(|row| !row.trim().is_empty())
        && seen
            .iter()
            .filter(|row| row.trim() == "• Queued follow-up inputs")
            .count()
            == 1
        && seen[..selected]
            .iter()
            .all(|row| !row.trim_start().starts_with("› "))
        && {
            let mut next = 1;
            seen[start..selected].iter().all(|row| {
                if row
                    .strip_prefix(&format!("    {next}. "))
                    .is_some_and(|label| !label.trim().is_empty())
                {
                    next += 1;
                    true
                } else {
                    next > 1
                        && row
                            .strip_prefix("       ")
                            .is_some_and(|label| !label.trim().is_empty())
                }
            }) && next == ordinal
        }
        && async_footer(&seen[selected + 1..]))
    .then_some((selected, format!("  › {ordinal}. ").chars().count(), value))
}

pub fn async_other_seen(seen: &[String]) -> bool {
    async_other_row(seen).is_some_and(|(_, _, value)| value == "Other")
}

/// Codex 0.175 keeps two blank columns at the right edge and moves the caret down with the
/// text. An answer that leaves its row cannot be read back, so it would stay unsent in the editor.
/// Room is reserved even when the terminal assigns two cells to ambiguous-width glyphs.
fn fits_answer_row(prefix: usize, value: &str, width: usize) -> bool {
    prefix + value.width_cjk() + 2 < width
}

pub fn async_other_text_fits(seen: &[String], value: &str, width: usize) -> bool {
    async_other_row(seen).is_some_and(|(_, prefix, label)| {
        label == "Other"
            && !value.is_empty()
            && value != "Other (write an answer)"
            && value.trim() == value
            && other_cell_width(value).is_some()
            && fits_answer_row(prefix, value, width)
    })
}

/// A complete candidate. Only live style and caret distinguish literal Other from its placeholder.
pub fn async_edited_other(seen: &[String]) -> Option<(usize, usize, &str)> {
    async_other_row(seen).filter(|(_, _, value)| *value != "Other (write an answer)")
}

/// The multiplexers share the same proof for the final Other editor and a
/// free-text row whose plain value is indistinguishable from its placeholder.
pub fn async_editable_editor(seen: &[String]) -> Option<(usize, usize, &str)> {
    async_edited_other(seen).or_else(|| {
        let (row, value) = async_text_field(seen)?;
        (value == ASYNC_TEXT_PLACEHOLDER).then_some((row, 2, value))
    })
}

pub fn async_editor_accepts_edit(seen: &[String], submit: bool) -> bool {
    async_edited_other(seen).is_some() || (submit && async_editable_editor(seen).is_some())
}

pub fn async_editor_text_requires_proof(seen: &[String], text: &str) -> bool {
    text == ASYNC_TEXT_PLACEHOLDER || async_other_seen(seen)
}

pub fn async_editor_text_fits(seen: &[String], text: &str, width: usize) -> bool {
    if async_other_seen(seen) {
        return async_other_text_fits(seen, text, width);
    }
    if text != ASYNC_TEXT_PLACEHOLDER {
        return async_text_seen(seen) && fits_answer_row(2, text, width);
    }
    async_editable_editor(seen).is_some_and(|(_, prefix, value)| {
        value == ASYNC_TEXT_PLACEHOLDER && fits_answer_row(prefix, value, width)
    })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AsyncOtherCaret {
    pub x: usize,
    pub y: usize,
    pub width: usize,
    pub height: usize,
    pub visible: bool,
}

/// Both guarded hosts use the same exact visible row and terminal-cell proof.
/// The ink map counts scalars, while the caret advances in terminal cells.
pub fn async_other_editor<'a>(
    screen: &[String],
    ink: &[String],
    seen: &'a [String],
    caret: AsyncOtherCaret,
) -> Option<(&'a str, bool)> {
    let (row, prefix, value) = async_editable_editor(seen)?;
    let end = prefix + other_cell_width(value)?;
    if !caret.visible
        || caret.x >= caret.width
        || caret.y >= caret.height
        || screen.len() != caret.height
        || end >= caret.width
        || !(prefix..=end).contains(&caret.x)
    {
        return None;
    }
    let mut matches = screen.windows(seen.len()).enumerate().filter(|(_, run)| {
        run.iter()
            .zip(seen)
            .all(|(actual, expected)| actual.trim_end() == expected.trim_end())
    });
    let (start, _) = matches.next()?;
    if matches.next().is_some() || start + row != caret.y {
        return None;
    }
    let style = ink
        .get(caret.y)?
        .as_bytes()
        .get(prefix..prefix + value.chars().count())?;
    let ink_matches = |ink| {
        style
            .iter()
            .zip(value.chars())
            .all(|(&cell, character)| cell == if character == ' ' { b' ' } else { ink })
    };
    let literal_text = prefix == 2 && value == ASYNC_TEXT_PLACEHOLDER;
    if (value == "Other" || literal_text) && ink_matches(b'f') {
        return (caret.x == prefix).then_some(("", true));
    }
    (ink_matches(b't') && (!literal_text || caret.x == end)).then_some((value, caret.x == end))
}

fn normalized_footer(rows: &[String]) -> String {
    rows.iter()
        .flat_map(|row| row.split_whitespace())
        .collect::<Vec<_>>()
        .join(" ")
        .replace("⌃]", "^]")
        .replace("ctrl+]", "^]")
        .replace("⇧→", "shift+→")
        .replace("⇧←", "shift+←")
}

fn async_footer(rows: &[String]) -> bool {
    let footer = normalized_footer(rows);
    let Some(rest) = footer.strip_prefix("enter submit ^] skip shift+→ ") else {
        return false;
    };
    ["main prompt", "prev question"].iter().any(|prefix| {
        rest.strip_prefix(prefix).is_some_and(|tail| {
            matches!(
                tail,
                "" | " shift+← next question" | " shift+← queued messages"
            )
        })
    })
}

/// Only an expanded question with the complete observed footer accepts navigation or skip.
pub fn async_navigation_seen(seen: &[String], next: bool) -> bool {
    let Some(foot) = seen
        .iter()
        .position(|row| row.starts_with("  enter submit"))
    else {
        return false;
    };
    foot >= 5
        && seen
            .first()
            .is_some_and(|row| row == "• Queued follow-up inputs")
        && seen
            .iter()
            .filter(|row| row.trim() == "• Queued follow-up inputs")
            .count()
            == 1
        && seen[1..foot].iter().any(|row| !row.trim().is_empty())
        && async_footer(&seen[foot..])
        && (!next || normalized_footer(&seen[foot..]).ends_with("shift+← next question"))
}

/// A clear key belongs to a single visible, already edited free-text field, never a choice.
pub fn async_text_draft_seen(seen: &[String]) -> bool {
    async_text_field(seen).is_some_and(|(_, value)| value != ASYNC_TEXT_PLACEHOLDER)
}

fn async_text_field(seen: &[String]) -> Option<(usize, &str)> {
    if !async_navigation_seen(seen, false) {
        return None;
    }
    let foot = seen
        .iter()
        .position(|row| row.starts_with("  enter submit"))?;
    let field = seen[..foot]
        .iter()
        .rposition(|row| !row.trim().is_empty())?;
    let value = seen[field].strip_prefix("  ")?;
    (field > 3
        && seen[field - 1].trim().is_empty()
        && !value.starts_with(char::is_whitespace)
        && !value.is_empty()
        && seen[1..field - 1].iter().any(|row| !row.trim().is_empty())
        && seen[1..field].iter().all(|row| {
            !row.trim_start().starts_with("› ")
                && row
                    .strip_prefix("    ")
                    .and_then(|tail| tail.split_once(". "))
                    .is_none_or(|(number, _)| number.parse::<u8>().is_err())
        }))
    .then_some((field, value))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rows(text: &str) -> Vec<String> {
        text.lines().map(str::to_owned).collect()
    }

    #[test]
    fn only_the_owned_codex_async_stack_opens() {
        let queue = "• Queued follow-up inputs\n  ? 2 questions\n    shift+← to answer";
        assert!(async_queue_seen(&rows(queue)));
        assert!(async_queue_seen(&rows(&queue.replace("shift+←", "⇧←"))));
        for invalid in [
            queue.replace("2 questions", "0 questions"),
            queue.replace("2 questions", "1 questions"),
            queue.replace("shift+←", "←"),
            queue.replace("Queued follow-up", "Other"),
            format!("{queue}\nextra"),
        ] {
            assert!(!async_queue_seen(&rows(&invalid)));
        }
    }

    #[test]
    fn literal_text_needs_normal_ink_and_a_visible_caret_at_its_end() {
        // Same frame as apps/client/src/test/agentDialogs/codex-0.175.0-async-text.txt, inline so this
        // file builds from the trimmed herdr-native copy, which has no apps/client.
        let form = "• Queued follow-up inputs\n\n  What name should we use?\n\n  Type your answer\n\n  enter submit   ^] skip   shift+→ main prompt";
        let seen = rows(form);
        let row = seen
            .iter()
            .position(|row| row == "  Type your answer")
            .unwrap();
        let classify = |output: &str, x, y, visible| {
            let screen = super::super::terminal_ink::HostScreen::parse(output);
            async_other_editor(
                &screen.rows,
                &screen.ink,
                &seen,
                AsyncOtherCaret {
                    x,
                    y,
                    width: 42,
                    height: seen.len(),
                    visible,
                },
            )
        };
        let faint = form.replace("Type your answer", "\x1b[2mType your answer\x1b[0m");
        assert_eq!(classify(&faint, 2, row, true), Some(("", true)));
        assert_eq!(
            classify(form, 18, row, true),
            Some(("Type your answer", true))
        );
        assert_eq!(classify(form, 2, row, true), None);
        assert_eq!(classify(&faint, 18, row, true), None);
        assert_eq!(classify(form, 18, row - 1, true), None);
        assert_eq!(classify(form, 18, row, false), None);
        assert_eq!(
            classify(
                &form.replace("What name should we use?", "Replaced question"),
                18,
                row,
                true
            ),
            None
        );
        assert!(async_editor_text_requires_proof(
            &seen,
            ASYNC_TEXT_PLACEHOLDER
        ));
        assert!(async_editor_accepts_edit(&seen, true));
        assert!(!async_editor_accepts_edit(&seen, false));
    }

    #[test]
    fn a_literal_unsupported_screen_cannot_fall_back_to_ordinary_typing() {
        let form = "• Queued follow-up inputs\n\n  What name should we use?\n  Type your answer\n\n  enter submit   ^] skip   shift+→ main prompt";
        let seen = rows(form);
        assert!(async_text_seen(&seen));
        assert!(async_editor_text_requires_proof(
            &seen,
            ASYNC_TEXT_PLACEHOLDER
        ));
        assert!(!async_editor_text_fits(&seen, ASYNC_TEXT_PLACEHOLDER, 42));
    }

    fn selected_other() -> [String; 10] {
        [
            "• Queued follow-up inputs",
            "",
            "  1 of 2",
            "  Which color?",
            "",
            "    1. Red",
            "    2. Green",
            "  › 3. Other",
            "",
            "  enter submit   ^] skip   shift+→ main prompt",
        ]
        .map(str::to_owned)
    }

    #[test]
    fn literal_other_is_distinct_from_the_faint_empty_placeholder_even_at_the_same_caret() {
        let form = selected_other();
        let classify = |style: &str, x| {
            let mut styled = form.clone();
            styled[7] = format!("  › 3. {style}");
            let screen = super::super::terminal_ink::HostScreen::parse(&styled.join("\n"));
            async_other_editor(
                &screen.rows,
                &screen.ink,
                &form,
                AsyncOtherCaret {
                    x,
                    y: 7,
                    width: 100,
                    height: 10,
                    visible: true,
                },
            )
        };
        assert_eq!(classify("\x1b[2mOther\x1b[0m", 7), Some(("", true)));
        assert!(async_other_text_fits(&form, "Other", 15));
        for (value, width) in [
            ("Other", 14),
            (" Other", 100),
            ("Other ", 100),
            ("Other (write an answer)", 100),
        ] {
            assert!(!async_other_text_fits(&form, value, width));
        }
        for x in [7, 11, 12] {
            assert_eq!(classify("\x1b[0mOther", x), Some(("Other", x == 12)));
        }
        assert_eq!(classify("\x1b[2mOther", 12), None);
        assert_eq!(classify("\x1b[2mO\x1b[0mther", 7), None);
    }

    #[test]
    fn unicode_other_requires_an_exact_styled_row_and_the_right_cell_boundary() {
        let mut seen = selected_other();
        let row = seen.iter().position(|line| line == "  › 3. Other").unwrap();
        let value = "café 日本";
        assert!(async_other_text_fits(&seen, value, 30));
        assert!(!async_other_text_fits(&seen, value, 16));
        assert!(!async_other_text_fits(&seen, "a\u{200d}b", 30));
        seen[row] = format!("  › 3. {value}");
        let mut screen = super::super::terminal_ink::HostScreen::parse(&seen.join("\n"));
        screen.rows.resize(seen.len(), String::new());
        let caret = AsyncOtherCaret {
            x: 16,
            y: row,
            width: 30,
            height: seen.len(),
            visible: true,
        };
        let prove = |screen: &super::super::terminal_ink::HostScreen, caret| {
            async_other_editor(&screen.rows, &screen.ink, &seen, caret)
        };
        assert_eq!(prove(&screen, caret), Some((value, true)));
        assert_eq!(
            prove(&screen, AsyncOtherCaret { x: 14, ..caret }),
            Some((value, false))
        );
        let faint = super::super::terminal_ink::HostScreen::parse(
            &seen
                .join("\n")
                .replace(value, &format!("\x1b[2m{value}\x1b[0m")),
        );
        assert_eq!(prove(&faint, caret), None);
    }

    #[test]
    fn custom_text_only_on_the_exact_empty_selected_other_row() {
        let form = "• Queued follow-up inputs\n\n  1 of 2\n  Which color?\n\n    1. Red\n    2. Green\n  › 3. Other\n\n  enter submit   ^] skip   shift+→ main prompt   shift+← next question";
        assert!(async_text_seen(&rows(form)));
        assert!(async_text_seen(&rows(
            &form
                .replace(
                    "    1. Red",
                    "    1. Red with a very long\n       explanation about the choice"
                )
                .replace("   shift+→", "\n  shift+→")
                .replace("   shift+←", "\n  shift+←")
        )));
        for invalid in [
            form.replace("  › 3. Other", "  › 3. Mosaic"),
            form.replace("  › 3. Other", "    3. Other")
                .replace("    2. Green", "  › 2. Green"),
            form.replace("    2. Green", "    4. Green"),
            form.replace("    1. Red", "    1. Red\n      malformed continuation"),
            form.replace("    1. Red", "  › 1. Red"),
            form.replace("  › 3. Other", "  › 3. Other\n    4. Later"),
            form.replace("^] skip", "esc to interrupt"),
            form.replace("• Queued follow-up inputs", "Question 1/2"),
        ] {
            assert!(!async_text_seen(&rows(&invalid)));
        }
    }

    #[test]
    fn an_answer_that_would_leave_its_row_is_never_typed() {
        // Real Codex 0.175.0 at 42 columns: 32 characters stay on the Other row, 33 move the
        // caret off it and 34 wrap; a free-text row takes 37 with its caret.
        let other = selected_other();
        assert!(async_editor_text_fits(&other, &"a".repeat(32), 42));
        assert!(!async_editor_text_fits(&other, &"a".repeat(33), 42));
        assert!(async_editor_text_fits(&other, &"日".repeat(16), 42));
        assert!(!async_editor_text_fits(&other, &"日".repeat(17), 42));
        let text = rows("• Queued follow-up inputs\n\n  What name should we use?\n\n  Type your answer\n\n  enter submit   ^] skip   shift+→ main prompt");
        assert!(async_editor_text_fits(&text, &"a".repeat(37), 42));
        assert!(!async_editor_text_fits(&text, &"a".repeat(39), 42));
    }

    #[test]
    fn navigation_requires_the_expanded_question_and_advertised_next_action() {
        let expanded = "• Queued follow-up inputs\n\n  What name should we use?\n\n  Type your answer\n\n  enter submit   ^] skip   shift+→ main prompt";
        assert!(async_navigation_seen(&rows(expanded), false));
        assert!(!async_navigation_seen(&rows(expanded), true));
        let expanded = format!("{expanded}\n  shift+← next question");
        assert!(async_navigation_seen(&rows(&expanded), true));
        for invalid in [
            expanded.replace("next question", "queued messages"),
            expanded.replace("^] skip", "esc to interrupt"),
            expanded.replace("• Queued follow-up inputs", "Question 1/2"),
            format!("{expanded}\nextra"),
        ] {
            assert!(!async_navigation_seen(&rows(&invalid), true));
        }
        assert!(!async_navigation_seen(
            &rows("• Queued follow-up inputs\n  ? 1 question\n    shift+← to answer"),
            false
        ));
    }

    #[test]
    fn only_the_unambiguous_existing_text_field_can_be_cleared() {
        let draft = "• Queued follow-up inputs\n\n  What name should we use?\n\n  Lime\n\n  enter submit   ^] skip   shift+→ main prompt";
        assert!(async_text_draft_seen(&rows(draft)));
        for invalid in [
            draft.replace("Lime", "Type your answer"),
            draft.replace("Lime", "First line\n  Second line"),
            draft.replace("Lime", "    1. Red\n  › 2. Lime"),
            draft.replace("Lime", "    1. Red\n    2. Lime"),
            draft.replace("^] skip", "esc cancel"),
        ] {
            assert!(!async_text_draft_seen(&rows(&invalid)));
        }
    }

    #[test]
    fn text_only_while_the_empty_async_editor_is_on_screen() {
        let form = "• Queued follow-up inputs\n\n  What name should we use?\n\n  Type your answer\n\n  enter submit   ^] skip   shift+→ main prompt";
        assert!(async_text_seen(&rows(form)));
        assert!(async_text_seen(&rows(
            &form.replace("   shift+→", "\n  shift+→")
        )));
        for invalid in [
            form.replace("Type your answer", "Already typed"),
            form.replace("^] skip", "esc to interrupt"),
            form.replace("Type your answer", "› 1. Other\n  Type your answer"),
            form.replace("• Queued follow-up inputs", "Question 1/1"),
        ] {
            assert!(!async_text_seen(&rows(&invalid)));
        }
    }
}
