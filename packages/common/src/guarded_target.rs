// Copyright 2026 lazysh contributors. SPDX-License-Identifier: Apache-2.0
//! Exact shared boundaries for guarded Herdr input: the target's shape, and the only screens that take a secret.
pub fn valid_guarded_target(ids: [&str; 4], generation: u64, width: u16, height: u16) -> bool {
    ids.into_iter().all(|value| {
        !value.is_empty() && value.len() <= 128 && !value.chars().any(char::is_control)
    }) && generation > 0
        && width > 0
        && height > 0
}

/// A binding is either ordinary or bound to exactly one live agent process.
pub fn valid_guarded_process<T>(
    dialog: Option<&(T, u32, u32, u64)>,
    prompt: Option<&(T, u32, u32, u64)>,
    valid_agent: impl Fn(&T) -> bool,
) -> bool {
    !(dialog.is_some() && prompt.is_some())
        && dialog.or(prompt).is_none_or(|(agent, group, pid, start)| {
            valid_agent(agent) && *group > 0 && *pid > 0 && *start > 0
        })
}

/// A text box (`╭──╮`, `│ text │`, `╰──╯`) under a heading that names a key, token, secret, password or pasted code, or the sign-in code prompt: the only fields
/// a typed secret may go into.
pub fn secret_box_seen(seen: &[String]) -> bool {
    let top = seen
        .iter()
        .position(|row| row.trim_start().starts_with('╭'));
    let boxed = top.is_some_and(|top| {
        let field = |at: usize| seen.get(at).map(|row| row.trim());
        field(top + 1).is_some_and(|row| row.starts_with('│') && row.ends_with('│'))
            && field(top + 2).is_some_and(|row| row.starts_with('╰'))
    });
    // The sign-in code page has no box: its prompt over an empty `>`.
    let code = seen
        .windows(2)
        .any(|rows| rows[0].trim() == "Paste code here if prompted" && rows[1].trim() == ">");
    (boxed || code)
        && seen.iter().any(|row| {
            let row = row.to_lowercase();
            ["api key", "token", "secret", "password", "paste code"]
                .iter()
                .any(|word| row.contains(word))
        })
}
#[cfg(test)]
mod tests {
    use super::{valid_guarded_process, valid_guarded_target};

    #[test]
    fn bound_process_must_be_positive_known_and_exclusive() {
        let known = |agent: &&str| matches!(*agent, "claude" | "codex");
        let valid = ("claude", 1, 2, 3);
        assert!(valid_guarded_process(None, None, known));
        assert!(valid_guarded_process(Some(&valid), None, known));
        assert!(valid_guarded_process(None, Some(&valid), known));
        assert!(!valid_guarded_process(Some(&valid), Some(&valid), known));
        for bad in [
            ("other", 1, 2, 3),
            ("claude", 0, 2, 3),
            ("claude", 1, 0, 3),
            ("claude", 1, 2, 0),
        ] {
            assert!(!valid_guarded_process(Some(&bad), None, known));
            assert!(!valid_guarded_process(None, Some(&bad), known));
        }
    }

    #[test]
    fn every_identity_and_runtime_dimension_keeps_the_existing_boundary() {
        let longest = "é".repeat(64);
        assert!(valid_guarded_target([&longest; 4], u64::MAX, u16::MAX, 1));
        for invalid in [String::new(), "a".repeat(129), "pane\n".into()] {
            for position in 0..4 {
                let mut ids = ["ordinary"; 4];
                ids[position] = &invalid;
                assert!(!valid_guarded_target(ids, 1, 80, 24));
            }
        }
        for (generation, width, height) in [(0, 80, 24), (1, 0, 24), (1, 80, 0)] {
            assert!(!valid_guarded_target(
                ["ordinary"; 4],
                generation,
                width,
                height
            ));
        }
    }
}
