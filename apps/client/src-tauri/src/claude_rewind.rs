//! Recorded-screen tests of the shared rewind proof (`lazysh_common::claude_rewind`).
#[cfg(test)]
mod tests {
    use crate::claude_rewind_fixture_data::{capture, summary_capture};
    use lazysh_common::claude_rewind::{selected, ClaudeRewindAction as Key, Selection};
    fn rows(capture: &str) -> Vec<String> {
        capture.lines().skip(1).map(str::to_owned).collect()
    }
    /// A recorded 2.1.354 page as the card guards it: under its rule, from its first to its last text row.
    fn rows_354(name: &str) -> Vec<String> {
        rows(&summary_capture(name))
            .into_iter()
            .skip_while(|row| row.is_empty())
            .collect()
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
    fn claude_2_1_354_summary_pages_admit_only_their_own_keys() {
        let page = |name| rows_354(name);
        let takes = |seen: &[String], keys: &[Key]| {
            for key in [
                Key::Up,
                Key::Down,
                Key::Choose,
                Key::Dismiss,
                Key::RestoreConversation,
                Key::RestoreBoth,
                Key::RestoreCode,
                Key::CancelRestore,
                Key::PageDown,
                Key::Context,
                Key::Summarize,
            ] {
                assert_eq!(
                    selected(seen, key).is_some(),
                    keys.contains(&key),
                    "{key:?} {seen:?}"
                );
            }
        };
        let empty = [
            Key::Up,
            Key::Down,
            Key::Dismiss,
            Key::Context,
            Key::Summarize,
        ];
        takes(&page("from"), &empty);
        takes(&page("narrow-from"), &empty);
        let typed = [Key::Up, Key::Down, Key::Dismiss, Key::Summarize];
        takes(&page("from-context"), &typed);
        takes(&page("narrow-from-context"), &typed);
        // Cut by the pane: the footer that says Esc goes back is off it.
        takes(
            &page("narrow-from-long-context"),
            &[Key::Up, Key::Down, Key::Summarize],
        );
        takes(&page("up-to"), &empty);
        takes(&page("narrow-code-clipped"), &[Key::Down, Key::PageDown]);
        takes(
            &page("narrow-code-scrolled"),
            &[Key::Down, Key::Dismiss, Key::RestoreBoth],
        );
        takes(&page("failed"), &[Key::Dismiss]);
        // The spinner's row is left out of the guarded block: its glyph changes.
        let running = page("summarizing")
            .into_iter()
            .take_while(|row| !row.contains("Summarizing…"))
            .collect::<Vec<_>>();
        let running = &running[..=running.iter().rposition(|row| !row.is_empty()).unwrap()];
        assert_eq!(selected(running, Key::Dismiss), Some(Selection::Running));
        takes(running, &[Key::Dismiss]);
        let reworded = page("from")
            .into_iter()
            .map(|row| row.replace("Summarize up to here", "Summarize everything"))
            .collect::<Vec<_>>();
        takes(&reworded, &[]);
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
        // 2.1.354 writes the list's footer in lower case, after its arrow hint.
        let lower = chosen.replace(
            "Enter to continue · Esc to cancel",
            "↑/↓ to navigate · enter to continue · esc to cancel",
        );
        assert!(selected(&rows(&lower), Key::Choose).is_some());
    }
    #[test]
    fn claude_2_1_354_screens_are_proved_only_with_their_caret_on_the_chosen_row() {
        use crate::claude_rewind_fixture_data::capture_2_1_354;
        use lazysh_common::claude_rewind::proved;
        for (name, key) in [
            ("picker", Key::Choose),
            ("narrow-picker", Key::Choose),
            ("both", Key::RestoreBoth),
            ("conversation", Key::RestoreConversation),
            ("code", Key::RestoreCode),
            ("cancel", Key::CancelRestore),
            ("narrow", Key::RestoreConversation),
            ("narrow-code", Key::RestoreCode),
        ] {
            // The capture starts with Claude's frame line; the guarded block is everything under it.
            let mut screen = capture_2_1_354(name)
                .lines()
                .map(str::to_owned)
                .collect::<Vec<_>>();
            let seen = screen[1..].to_vec();
            screen.push(String::new());
            let y = screen.iter().position(|row| row.contains('❯')).unwrap();
            let height = screen.len();
            assert!(proved(&screen, &seen, key, (2, y), height), "{name}");
            for caret in [(2, y + 1), (0, y)] {
                assert!(!proved(&screen, &seen, key, caret, height), "{name}");
            }
            assert!(!proved(&screen, &seen, key, (2, y), height + 1), "{name}");
            assert!(!proved(&screen[1..], &seen, key, (2, y - 1), height - 1));
            screen.push("a later line".into());
            assert!(!proved(&screen, &seen, key, (2, y), height + 1), "{name}");
        }
        for (name, key) in [
            ("clipped", Key::RestoreCode),
            ("picker-current", Key::Choose),
        ] {
            assert!(
                selected(&rows(&capture_2_1_354(name)), key).is_none(),
                "{name}"
            );
        }
    }
}
