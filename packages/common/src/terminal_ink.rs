// Copyright 2026 lazysh contributors. SPDX-License-Identifier: GPL-3.0-or-later
//! The visible screen of the pane an agent runs in, as Herdr (`agent read --format ansi`) and Zellij (`dump-screen --ansi`) print it,
//! read as rows of text and where that text is faint (#4121). The Agent view tells a suggested next prompt, which Claude Code draws in
//! faint text (SGR 2), from text somebody typed; the text alone cannot. Nothing else of a style leaves this module.

/// Rows and columns of the screen read: a terminal is far smaller, so more is not a screen.
pub const SCREEN_ROWS: usize = 200;
pub const SCREEN_COLUMNS: usize = 400;

/// `rows` are the screen's lines with control characters blanked, bounded. `ink` says per character of each row (the same index) what
/// it is: `f` faint text, `t` other text, a space a blank; trailing blanks are trimmed. A host that sent no styles has empty `ink`.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct HostScreen {
    pub rows: Vec<String>,
    pub ink: Vec<String>,
}

impl HostScreen {
    /// The screen of `output`: text with escape sequences taken out and the faint state (SGR 2, until 0 or 22) tracked across them.
    /// Colours, other attributes, hyperlinks and any other sequence are dropped.
    pub fn parse(output: &str) -> Self {
        let mut faint = false;
        let (rows, ink) = output
            .lines()
            .take(SCREEN_ROWS)
            .map(|line| {
                let (mut text, mut ink, mut width) = (String::new(), String::new(), 0);
                let mut chars = line.chars().peekable();
                while let Some(c) = chars.next() {
                    if c == '\u{1b}' {
                        match chars.next() {
                            Some('[') => {
                                let params: String = std::iter::from_fn(|| {
                                    chars.next_if(|c| !('\u{40}'..='\u{7e}').contains(c))
                                })
                                .collect();
                                if chars.next() == Some('m') {
                                    faint = sgr(&params, faint);
                                }
                            }
                            Some(']') => {
                                // An operating system command ends at BEL or ST (ESC \).
                                while let Some(c) = chars.next() {
                                    if c == '\u{7}' || (c == '\u{1b}' && chars.next() == Some('\\'))
                                    {
                                        break;
                                    }
                                }
                            }
                            _ => {}
                        }
                        continue;
                    }
                    if width == SCREEN_COLUMNS {
                        continue;
                    }
                    width += 1;
                    let c = if c.is_control() { ' ' } else { c };
                    text.push(c);
                    ink.push(match (c.is_whitespace(), faint) {
                        (true, _) => ' ',
                        (false, true) => 'f',
                        (false, false) => 't',
                    });
                }
                ink.truncate(ink.trim_end().len());
                (text, ink)
            })
            .unzip();
        Self { rows, ink }
    }
}

/// The faint state after one SGR sequence's parameters: 2 sets it, 0 (also none) and 22 clear it, and the arguments of the extended
/// colours (`38;5;n`, `38;2;r;g;b`, and 48, 58) are skipped so a colour number never reads as an attribute.
fn sgr(params: &str, mut faint: bool) -> bool {
    let mut params = params.split(';');
    while let Some(param) = params.next() {
        match param {
            "" | "0" => faint = false,
            "22" => faint = false,
            "2" => faint = true,
            "38" | "48" | "58" => {
                let skip = match params.next() {
                    Some("5") => 1,
                    Some("2") => 3,
                    _ => 0,
                };
                params.by_ref().take(skip).for_each(drop);
            }
            _ => {}
        }
    }
    faint
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rows(output: &str) -> Vec<String> {
        HostScreen::parse(output).rows
    }

    #[test]
    fn a_screen_is_bounded_text_without_control_characters_or_escape_sequences() {
        assert_eq!(
            rows("  Pick one\n\u{1b}[31mred\u{7}\n› 1. Yes\n"),
            ["  Pick one", "red ", "› 1. Yes"]
        );
        assert_eq!(
            rows("a\u{1b}]8;;http://x\u{7}link\u{1b}]8;;\u{1b}\\!\tz"),
            ["alink! z"]
        );
        let long = format!("{}\n", "x".repeat(SCREEN_COLUMNS + 50)).repeat(SCREEN_ROWS + 20);
        let screen = HostScreen::parse(&long);
        assert_eq!(screen.rows.len(), SCREEN_ROWS);
        assert!(screen
            .rows
            .iter()
            .all(|row| row.chars().count() == SCREEN_COLUMNS));
        assert!(screen.ink.iter().all(|ink| ink.len() == SCREEN_COLUMNS));
        assert_eq!(HostScreen::parse(""), HostScreen::default());
    }

    #[test]
    fn faint_text_is_told_from_other_text_across_the_sequences_a_host_prints() {
        // Herdr resets before each run; Zellij resets every attribute before each cell it styles.
        let screen = HostScreen::parse(concat!(
            "\u{1b}[0m\u{1b}[38;2;153;153;153m\u{1b}[0m❯ \u{1b}[0m\u{1b}[2mcommit this\u{1b}[0m\n",
            "\u{1b}[mplain \u{1b}[39m\u{1b}[49m\u{1b}[22m\u{1b}[2mfaint\u{1b}[m x\n",
            "\u{1b}[1;2mboth\u{1b}[22m bold\u{1b}[2m again\u{1b}[22;1m not\n",
            "\u{1b}[38;5;2mnumber is a colour\u{1b}[38;2;2;2;2m so is this\n",
            "\u{1b}[2mcarried\n",
            "to the next row"
        ));
        assert_eq!(
            screen.ink,
            [
                "t ffffff ffff",
                "ttttt fffff t",
                "ffff tttt fffff ttt",
                "tttttt tt t tttttt tt tt tttt",
                "fffffff",
                "ff fff ffff fff"
            ]
        );
        assert_eq!(screen.rows[0], "❯ commit this");
    }
}
