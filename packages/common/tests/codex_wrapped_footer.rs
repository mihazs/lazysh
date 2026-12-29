// An integration test, not a unit test: the Herdr build compiles these sources without the fixtures.
use lazysh_common::{
    claude_mirrored_prompt::VirtualCaret,
    codex_empty_prompt::{codex_empty_prompt, codex_empty_prompt_block},
    terminal_ink::HostScreen,
};

/// Codex 0.180.0 in a 45x20 tmux pane: the status line wraps, and a warning takes the place of the shortcuts.
#[test]
fn real_codex_wrapped_status_line_is_an_idle_footer() {
    for ansi in [
        include_str!("fixtures/codex-0.180.0-empty-wrapped-status.ansi"),
        include_str!("fixtures/codex-0.180.0-empty-wrapped-status-warning.ansi"),
    ] {
        let mut screen = HostScreen::parse(ansi);
        screen.rows.resize(20, String::new());
        screen.ink.resize(20, String::new());
        let caret = VirtualCaret {
            x: 2,
            y: 15,
            width: 45,
            height: 20,
        };
        let seen = screen.rows[14..].to_vec();
        assert!(codex_empty_prompt(
            &screen.rows,
            &screen.ink,
            &[],
            &seen,
            caret
        ));
        // A wrapped status line counts only with the hint row that ends it.
        let mut rows = screen.rows.clone();
        rows[19] = "  Press enter to confirm".into();
        assert!(codex_empty_prompt_block(&rows, &screen.ink, &[], caret).is_none());
    }
}
