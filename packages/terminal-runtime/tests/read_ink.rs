//! Which cells hold faint text (`TerminalRuntime::read_ink`, and the row window's `ink`): how the Agent view tells the
//! suggested next prompt Claude Code draws in its empty input box from text somebody typed (#4121). The panes are
//! real Claude Code 2.1.326 screens (tmux `capture-pane -e`, 110 columns), the same ones the xterm.js backend reads in
//! `apps/client/src/xterm/readFaintRows.test.ts`.

mod support;

use lazysh_terminal_runtime::TerminalRuntime;
use support::*;

fn pane(name: &str) -> TerminalRuntime {
    let path = format!(
        "{}/fixtures/panes/{name}.ansi.txt",
        env!("CARGO_MANIFEST_DIR")
    );
    let text = std::fs::read_to_string(path).unwrap();
    let rows: Vec<&str> = text.trim_end_matches('\n').split('\n').collect();
    let mut rt = runtime(110, rows.len() as u16);
    feed(&mut rt, rows.join("\r\n").as_bytes());
    rt
}

/// The row that holds the prompt mark and the box's text.
fn input_row(rt: &TerminalRuntime) -> usize {
    rt.read_rows(0, 6, None)
        .unwrap()
        .iter()
        .position(|row| row.starts_with('❯'))
        .unwrap()
}

#[test]
fn a_suggestion_is_faint_after_the_prompt_mark_and_typed_text_is_not() {
    let (suggested, typed) = (
        pane("claude-2.1.326-suggestion"),
        pane("claude-2.1.326-suggestion-accepted"),
    );
    let (row, same) = (input_row(&suggested), input_row(&typed));
    assert_eq!(row, same);
    assert_eq!(
        suggested.read_rows(row, 1, None).unwrap(),
        typed.read_rows(row, 1, None).unwrap(),
        "the same words: only the style tells them apart"
    );
    // `❯`, a blank, then `commit this`.
    assert_eq!(
        suggested.read_ink(row, 1).unwrap(),
        ["t ffffff ffff"],
        "the prompt mark is plain, the suggestion faint"
    );
    assert_eq!(typed.read_ink(row, 1).unwrap(), ["t tttttt tttt"]);
    // A colour is not faintness: the box's rules and the status line are drawn in 256-colour greys.
    for rt in [&suggested, &typed] {
        for other in (0..6).filter(|&other| other != row) {
            assert!(
                !rt.read_ink(other, 1).unwrap()[0].contains('f'),
                "row {other}"
            );
        }
    }
}

#[test]
fn faint_text_after_typed_text_in_a_row_is_told_apart_and_blank_cells_are_not_ink() {
    let mut rt = runtime(20, 3);
    feed(
        &mut rt,
        b"ab\x1b[2mcd\x1b[22m  \x1b[2mef\x1b[0m\r\n\x1b[2m   \x1b[0m\r\nplain",
    );
    assert_eq!(
        rt.read_ink(0, 4).unwrap(),
        ["ttff  ff", "", "ttttt", ""],
        "faint blanks hold no text, and rows past the screen are empty"
    );
}

#[test]
fn only_the_rows_a_reader_sees_carry_ink_in_the_control_window() {
    let mut rt = runtime(20, 3);
    let history: String = (0..6)
        .map(|i| format!("\x1b[2mold {i}\x1b[0m\r\n"))
        .collect();
    feed(&mut rt, history.as_bytes());
    feed(&mut rt, b"\x1b[2mnow\x1b[0m");
    let window = rt.control_snapshot(8).unwrap().window;
    assert_eq!(window.ink.len(), window.rows.len());
    let live = rt.viewport().unwrap();
    for (row, ink) in window.ink.iter().enumerate() {
        let seen = (live.top..live.top + live.rows).contains(&(window.first + row));
        assert_eq!(ink.is_empty(), !seen, "row {}", window.first + row);
    }
    assert_eq!(window.ink[live.top + 2 - window.first], "fff");
}
