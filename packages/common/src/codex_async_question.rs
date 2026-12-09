// Copyright 2026 lazysh contributors. SPDX-License-Identifier: Apache-2.0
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
pub fn async_text_seen(seen: &[String]) -> bool {
    let Some(placeholder) = seen.iter().position(|row| row.trim() == "Type your answer") else {
        return false;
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
    let footer = seen[placeholder + 1..]
        .iter()
        .flat_map(|row| row.split_whitespace())
        .collect::<Vec<_>>()
        .join(" ")
        .replace("⌃]", "^]")
        .replace("ctrl+]", "^]")
        .replace("⇧→", "shift+→")
        .replace("⇧←", "shift+←");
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
