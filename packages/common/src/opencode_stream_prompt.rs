// Copyright 2026 lazysh contributors. SPDX-License-Identifier: GPL-3.0-or-later
//! Positive proof of OpenCode 2.3.2's normal empty editor and its large paste token.
use super::claude_mirrored_prompt::{visible_block_once, VirtualCaret};

/// The paste token has an extra editable space after it; the real cursor proves the
/// separator before, and the same whole token at its end after, one Backspace.
#[derive(Clone, Copy)]
pub struct PasteMarker {
    pub lines: u64,
    /// UTF-16 units: what Gemini CLI counts in its token for a paste of five lines or fewer.
    pub chars: u64,
    pub separator: bool,
}

pub fn opencode_stream_editor(
    rows: &[String],
    seen: &[String],
    caret: VirtualCaret,
    marker: Option<PasteMarker>,
) -> bool {
    const BAR: &str = "  ┃";
    if caret.width < 24
        || caret.y == 0
        || caret
            .y
            .checked_add(4)
            .is_none_or(|last| last >= caret.height)
        || rows.len() != caret.height
        || seen.len() != 6
        || seen[1].trim_end() != BAR
    {
        return false;
    }
    let body = match marker {
        None => BAR.to_owned(),
        Some(marker) if marker.lines > 0 => format!("{BAR}  [Pasted ~{} lines]", marker.lines),
        _ => return false,
    };
    let at_end = match marker {
        None => 5,
        Some(marker) => body.chars().count() + usize::from(marker.separator),
    };
    if caret.x != at_end
        || rows[caret.y - 1].trim_end() != BAR
        || rows[caret.y].trim_end() != body
        || rows[caret.y + 1].trim_end() != BAR
        || !rows[caret.y + 2].starts_with("  ┃  Build · ")
        || rows[caret.y + 2].trim_end() == "  ┃  Build ·"
    {
        return false;
    }
    let rule = rows[caret.y + 3].trim_end();
    if rule.chars().count() != caret.width - 2
        || !rule
            .strip_prefix("  ╹")
            .is_some_and(|tail| tail.chars().all(|ch| ch == '▀'))
        || !rows[caret.y + 4].trim_end().ends_with("ctrl+p commands")
        || rows[caret.y + 5..].iter().any(|row| !row.trim().is_empty())
    {
        return false;
    }
    let mut expected = seen.to_vec();
    expected[1] = body;
    visible_block_once(rows, &expected, caret.y - 1, caret.y + 5)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn recorded_opencode_editor_names_only_the_exact_paste_marker_and_separator() {
        let mut rows: Vec<String> = include_str!(
            "../../../apps/client/src/test/agentDialogs/opencode-2.3.2-stream-editor.txt"
        )
        .lines()
        .map(str::to_owned)
        .collect();
        let caret = VirtualCaret {
            x: 5,
            y: 22,
            width: 100,
            height: 28,
        };
        // str::lines omits the final empty row; host has the complete captured geometry.
        rows.resize(caret.height, String::new());
        let seen = rows[21..27].to_vec();
        assert!(opencode_stream_editor(&rows, &seen, caret, None));
        assert!(!opencode_stream_editor(
            &rows,
            &seen,
            VirtualCaret { x: 6, ..caret },
            None
        ));
        for (lines, row, separator_x, end_x) in [
            (1, "  ┃  [Pasted ~1 lines]", 23, 22),
            (2836, "  ┃  [Pasted ~2836 lines]", 26, 25),
            (43875, "  ┃  [Pasted ~43875 lines]", 27, 26),
        ] {
            let mut pasted = rows.clone();
            pasted[caret.y] = row.into();
            for separator in [true, false] {
                let marker_x = if separator { separator_x } else { end_x };
                let at = VirtualCaret {
                    x: marker_x,
                    ..caret
                };
                let proof = PasteMarker {
                    lines,
                    chars: 0,
                    separator,
                };
                assert!(opencode_stream_editor(&pasted, &seen, at, Some(proof)));
                assert!(!opencode_stream_editor(
                    &pasted,
                    &seen,
                    VirtualCaret {
                        x: marker_x + 1,
                        ..at
                    },
                    Some(proof)
                ));
                assert!(!opencode_stream_editor(
                    &pasted,
                    &seen,
                    at,
                    Some(PasteMarker {
                        lines: lines + 1,
                        ..proof
                    })
                ));
                let mut changed = pasted.clone();
                changed[caret.y + 4] = "a different dialog".into();
                assert!(!opencode_stream_editor(&changed, &seen, at, Some(proof)));
            }
        }
        let mut home = rows.clone();
        home[caret.y] = "  ┃  Ask anything…".into();
        assert!(!opencode_stream_editor(&home, &seen, caret, None));
        let mut duplicate = rows.clone();
        duplicate[..seen.len()].clone_from_slice(&seen);
        assert!(!opencode_stream_editor(&duplicate, &seen, caret, None));
    }
}
