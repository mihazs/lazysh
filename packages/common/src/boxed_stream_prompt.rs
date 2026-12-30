// Copyright 2026 lazysh contributors. SPDX-License-Identifier: GPL-3.0-or-later
//! Positive proofs of the one-row editors of Gemini CLI 0.74.1 and Grok Build 1.0.116 for a staged large prompt.
use super::claude_mirrored_prompt::{visible_block_once, VirtualCaret};
use super::opencode_stream_prompt::PasteMarker;

/// The rows around the caret row, when the screen still shows exactly the block the client saw with `body` in it.
fn one_row_box(
    rows: &[String],
    seen: &[String],
    caret: VirtualCaret,
    body: String,
    edges: impl Fn(&str, &str) -> bool,
) -> bool {
    if seen.len() != 3
        || rows.len() != caret.height
        || caret.y == 0
        || caret.y + 1 >= caret.height
        || rows[caret.y].trim_end() != body
        || !edges(rows[caret.y - 1].trim_end(), rows[caret.y + 1].trim_end())
    {
        return false;
    }
    let mut expected = seen.to_vec();
    expected[1] = body;
    visible_block_once(rows, &expected, caret.y - 1, caret.y + 2)
}

/// Gemini CLI draws `▄`, ` > `, `▀` and its workspace footer. The empty box shows its placeholder; a paste of more than
/// five lines or 500 UTF-16 units shows as one token. Shell mode (`!`) and dialogs draw neither.
pub fn gemini_stream_editor(
    rows: &[String],
    seen: &[String],
    caret: VirtualCaret,
    marker: Option<PasteMarker>,
) -> bool {
    let text = match marker {
        None => "  Type your message or @path/to/file".to_owned(),
        Some(marker) if marker.lines > 5 => format!("[Pasted Text: {} lines]", marker.lines),
        Some(marker) => format!("[Pasted Text: {} chars]", marker.chars),
    };
    let at = if marker.is_some() { 3 + text.len() } else { 3 };
    let Some(row) = rows.get(caret.y).map(|row| row.trim_end()) else {
        return false;
    };
    // `*` is the YOLO mode mark.
    let Some(mark) = [" > ", " * "]
        .into_iter()
        .find(|mark| row.starts_with(mark))
    else {
        return false;
    };
    let rule =
        |row: &str, fill| row.chars().count() == caret.width && row.chars().all(|c| c == fill);
    caret.x == at
        && rows
            .get(caret.y + 2)
            .is_some_and(|row| row.starts_with(" workspace (/directory)"))
        && one_row_box(rows, seen, caret, format!("{mark}{text}"), |top, bottom| {
            rule(top, '▄') && rule(bottom, '▀')
        })
}

/// Grok Build draws one `│ ❯ │` row in a rounded box. It has no placeholder, and its suggested next prompt is drawn after
/// the caret, so this holds only where the caller has already sent End: typed text would have taken the caret with it.
pub fn grok_stream_editor(rows: &[String], seen: &[String], caret: VirtualCaret) -> bool {
    let Some(row) = rows.get(caret.y).map(|row| row.trim_end()) else {
        return false;
    };
    caret.x == 6
        && row.starts_with("  │ ❯")
        && row.ends_with('│')
        && one_row_box(rows, seen, caret, row.to_owned(), |top, bottom| {
            top.starts_with("  ╭─")
                && top.ends_with("─╮")
                && bottom.starts_with("  ╰─")
                && bottom.ends_with("─╯")
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The recorded phone-width screen, with the empty rows `str::lines` drops.
    fn screen(capture: &str) -> (Vec<String>, Vec<String>, VirtualCaret) {
        let mut rows: Vec<String> = capture.lines().map(str::to_owned).collect();
        rows.resize(24, String::new());
        let seen = rows[18..21].to_vec();
        let caret = VirtualCaret {
            x: 3,
            y: 19,
            width: 44,
            height: 24,
        };
        (rows, seen, caret)
    }

    #[test]
    fn recorded_gemini_editor_names_only_the_empty_box_and_its_exact_paste_token() {
        let (rows, seen, caret) = screen(include_str!(
            "../../../apps/client/src/test/agentDialogs/gemini-0.74.1-stream-editor.txt"
        ));
        assert!(gemini_stream_editor(&rows, &seen, caret, None));
        let moved = VirtualCaret { x: 4, ..caret };
        assert!(!gemini_stream_editor(&rows, &seen, moved, None));
        for row in [" > hello", " !   Type your shell command"] {
            let mut changed = rows.clone();
            changed[19] = row.into();
            assert!(!gemini_stream_editor(&changed, &seen, caret, None));
        }
        let mut dialog = rows.clone();
        dialog[21] = "a dialog".into();
        assert!(!gemini_stream_editor(&dialog, &seen, caret, None));
        for (lines, chars, token) in [
            (1074, 9, "[Pasted Text: 1074 lines]"),
            (1, 64439, "[Pasted Text: 64439 chars]"),
        ] {
            let marker = Some(PasteMarker {
                lines,
                chars,
                separator: false,
            });
            let mut pasted = rows.clone();
            pasted[19] = format!(" > {token}");
            let at = VirtualCaret {
                x: 3 + token.len(),
                ..caret
            };
            assert!(gemini_stream_editor(&pasted, &seen, at, marker));
            assert!(!gemini_stream_editor(&pasted, &seen, caret, marker));
            assert!(!gemini_stream_editor(&rows, &seen, at, marker));
        }
    }

    #[test]
    fn recorded_grok_editor_needs_the_caret_at_the_start_of_its_one_row() {
        let (rows, seen, caret) = screen(include_str!(
            "../../../apps/client/src/test/agentDialogs/grok-1.0.116-stream-editor.txt"
        ));
        // The suggested prompt after the caret is not text.
        let caret = VirtualCaret { x: 6, ..caret };
        assert!(grok_stream_editor(&rows, &seen, caret));
        // Typed text takes the caret with it on End.
        assert!(!grok_stream_editor(
            &rows,
            &seen,
            VirtualCaret { x: 8, ..caret }
        ));
        for (row, text) in [
            (19, "  │ !                                    │"),
            (20, "  │   a second line                      │"),
            (18, "  a dialog"),
        ] {
            let mut changed = rows.clone();
            changed[row] = text.into();
            assert!(!grok_stream_editor(&changed, &seen, caret));
        }
    }
}
