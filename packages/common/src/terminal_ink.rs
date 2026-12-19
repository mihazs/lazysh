// Copyright 2026 lazysh contributors. SPDX-License-Identifier: GPL-3.0-or-later
//! The visible screen of the pane an agent runs in, as Herdr (`agent read --format ansi`) and Zellij (`dump-screen --ansi`) print it,
//! read as rows of text and where that text is faint (#4121). The Agent view tells a suggested next prompt, which Claude Code draws in
//! faint text (SGR 2), from text somebody typed; the text alone cannot. The inverse-cell and foreground proofs are consumed only by guarded editor actions.

/// Rows and columns of the screen read: a terminal is far smaller, so more is not a screen.
pub const SCREEN_ROWS: usize = 200;
pub const SCREEN_COLUMNS: usize = 400;

/// `rows` are the screen's lines with control characters blanked, bounded. `ink` says per character of each row (the same index) what
/// it is: `f` faint text, `t` other text, a space a blank; trailing blanks are trimmed. A host that sent no styles has empty `ink`.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct HostScreen {
    pub rows: Vec<String>,
    pub ink: Vec<String>,
    // Internal strict proof only; the renderer wire wrapper omits this.
    pub inverse_cells: Option<Vec<(usize, usize)>>,
    /// Red/cyan foreground per character, retained only for guarded editor proofs.
    pub colors: Vec<String>,
    /// Per character: `r` where reverse video (SGR 7) is on, a space otherwise; trailing blanks trimmed. Codex marks its selected rewind prompt this way (#4601).
    pub reverse: Vec<String>,
}

impl HostScreen {
    /// The screen of `output`: text with escape sequences taken out and the faint state (SGR 2, until 0 or 22) tracked across them.
    /// Only red/cyan and inverse attributes are retained internally; other styles and hyperlinks are dropped.
    pub fn parse(output: &str) -> Self {
        let (mut faint, mut inverse, mut color) = (false, false, 't');
        let mut colors = Vec::new();
        let mut reverse = Vec::new();
        let mut inverse_cells = Vec::new();
        let mut complete = !output.is_empty() && output.lines().count() <= SCREEN_ROWS;
        let (rows, ink) = output
            .lines()
            .take(SCREEN_ROWS)
            .enumerate()
            .map(|(y, line)| {
                let (mut text, mut ink, mut width) = (String::new(), String::new(), 0);
                let (mut colored, mut reversed) = (String::new(), String::new());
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
                                    (faint, inverse, color) = sgr(&params, faint, inverse, color);
                                } else {
                                    complete = false;
                                }
                            }
                            Some(']') => {
                                // An operating system command ends at BEL or ST (ESC \).
                                let mut terminated = false;
                                while let Some(c) = chars.next() {
                                    if c == '\u{7}' || (c == '\u{1b}' && chars.next() == Some('\\'))
                                    {
                                        terminated = true;
                                        break;
                                    }
                                }
                                complete &= terminated;
                            }
                            _ => complete = false,
                        }
                        continue;
                    }
                    if width == SCREEN_COLUMNS {
                        complete = false;
                        continue;
                    }
                    if inverse && inverse_cells.len() < 2 {
                        inverse_cells.push((width, y));
                    }
                    width += 1;
                    if c.is_control() {
                        complete = false;
                    }
                    let c = if c.is_control() { ' ' } else { c };
                    text.push(c);
                    colored.push(if c.is_whitespace() { ' ' } else { color });
                    reversed.push(if inverse { 'r' } else { ' ' });
                    ink.push(match (c.is_whitespace(), faint) {
                        (true, _) => ' ',
                        (false, true) => 'f',
                        (false, false) => 't',
                    });
                }
                ink.truncate(ink.trim_end().len());
                colors.push(colored.trim_end().into());
                reverse.push(reversed.trim_end().into());
                (text, ink)
            })
            .unzip();
        Self {
            rows,
            ink,
            inverse_cells: complete.then_some(inverse_cells),
            colors,
            reverse,
        }
    }
}

/// The faint state after one SGR sequence's parameters: 2 sets it, 0 (also none) and 22 clear it, and the arguments of the extended
/// colours (`38;5;n`, `38;2;r;g;b`, and 48, 58) are skipped so a colour number never reads as an attribute.
fn sgr(params: &str, mut faint: bool, mut inverse: bool, mut color: char) -> (bool, bool, char) {
    let mut params = params.split(';');
    while let Some(param) = params.next() {
        match param {
            "" | "0" => {
                faint = false;
                inverse = false;
                color = 't';
            }
            "22" => faint = false,
            "2" => faint = true,
            "7" => inverse = true,
            "27" => inverse = false,
            "31" => color = 'r',
            "36" => color = 'c',
            "30" | "32" | "33" | "34" | "35" | "37" | "39" | "90" | "91" | "92" | "93" | "94"
            | "95" | "96" | "97" => color = 't',
            "38" | "48" | "58" => {
                let skip = match params.next() {
                    Some("5") => {
                        let value = params.next();
                        if param == "38" {
                            color = match value {
                                Some("1") => 'r',
                                Some("6") => 'c',
                                _ => 't',
                            };
                        }
                        0
                    }
                    Some("2") => {
                        if param == "38" {
                            color = 't';
                        }
                        3
                    }
                    _ => {
                        if param == "38" {
                            color = 't';
                        }
                        0
                    }
                };
                params.by_ref().take(skip).for_each(drop);
            }
            value if value.starts_with("38:") => color = 't',
            _ => {}
        }
    }
    (faint, inverse, color)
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
    fn strict_inverse_proof_retains_the_virtual_blank_without_changing_ink() {
        let screen = HostScreen::parse("❯\u{a0}owned mirror\u{1b}[7m \u{1b}[0m\n");
        assert_eq!(screen.rows[0], "❯\u{a0}owned mirror ");
        assert_eq!(screen.ink[0], "t ttttt tttttt");
        assert_eq!(screen.inverse_cells, Some(vec![(14, 0)]));
        let middle = HostScreen::parse("❯\u{a0}owned \u{1b}[7mm\u{1b}[27mirror\n");
        assert_eq!(middle.inverse_cells, Some(vec![(8, 0)]));
        assert_eq!(
            HostScreen::parse("\u{1b}[38;5;7mcolor\u{1b}[0m").inverse_cells,
            Some(vec![])
        );
        assert_eq!(
            HostScreen::parse("\u{1b}[7mxx ").inverse_cells,
            Some(vec![(0, 0), (1, 0)])
        );
        assert_eq!(HostScreen::parse("x\u{1b}[7").inverse_cells, None);
        assert_eq!(HostScreen::parse("x\u{1b}[2J").inverse_cells, None);
        assert_eq!(
            HostScreen::parse("x\u{1b}]8;;truncated").inverse_cells,
            None
        );
    }

    #[test]
    fn reverse_selection_is_independent_of_faint_and_color_parameters() {
        let screen =
            HostScreen::parse("\x1b[38;5;7mA\x1b[2;7mB C\x1b[22mD\x1b[27mE\x1b[7mF\x1b[0mG");
        assert_eq!(screen.rows, ["AB CDEFG"]);
        assert_eq!(screen.ink, ["tf ftttt"]);
        assert_eq!(screen.reverse, [" rrrr r"]);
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
