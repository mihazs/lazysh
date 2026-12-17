//! The opaque Codex token proves a current editor, never the identity of its hidden pasted text.
use lazysh_common::claude_mirrored_prompt::VirtualCaret;
use lazysh_common::codex_empty_prompt::codex_idle_footer;
use lazysh_common::terminal_ink::HostScreen;

/// The pinned Codex 0.175 rejection is a red error above a ruled single-line cyan token.
/// Retain the entire viewport for comparison, and return the token's visible end only.
pub(super) fn rejected_end(
    screen: &HostScreen,
    caret: VirtualCaret,
    provided: usize,
) -> Option<usize> {
    let (rows, colors, y) = (&screen.rows, &screen.colors, caret.y);
    if rows.len() != caret.height
        || colors.len() != caret.height
        || y == 0
        || y + 2 >= rows.len()
        || !screen.inverse_cells.as_ref()?.is_empty()
    {
        return None;
    }
    let token = format!("› [Pasted Content {provided} chars]");
    let end = token.chars().count();
    let rule = |row: &str| row.chars().count() == caret.width && row.chars().all(|c| c == '─');
    let colored = |row: &str, style: char| row.chars().all(|c| c == ' ' || c == style);
    if rows[y].trim_end() != token
        || !(2..=end).contains(&caret.x)
        || end >= caret.width
        || !rule(&rows[y - 1])
        || !rule(&rows[y + 1])
        || !colored(colors[y].get(2..)?, 'c')
        || colors[y].chars().count() != end
        || !colored(screen.ink[y].get(2..)?, 't')
    {
        return None;
    }
    let mut limits = Vec::new();
    for start in 0..y - 1 {
        if !rows[start].trim_start().starts_with("■ ") {
            continue;
        }
        let mut message = String::new();
        for line in start..(y - 1).min(start + 4) {
            let row = rows[line].trim();
            if row.is_empty() || !colored(&colors[line], 'r') {
                break;
            }
            if !message.is_empty() {
                message.push(' ');
            }
            message.push_str(row);
            if let Some(limit) = message
                .strip_prefix("■ Message exceeds the maximum length of ")
                .and_then(|msg| msg.strip_suffix(&format!(" characters ({provided} provided).")))
                .and_then(|num| num.parse::<usize>().ok())
            {
                limits.push(limit);
                break;
            }
        }
    }
    if limits.len() != 1 || limits[0] == 0 || limits[0] >= provided {
        return None;
    }
    codex_idle_footer(rows, y + 2)?;
    Some(end)
}

pub(super) fn same_visible_rows(screen: &HostScreen, seen: &[String]) -> bool {
    screen.rows.len() == seen.len()
        && screen
            .rows
            .iter()
            .zip(seen)
            .all(|(a, b)| a.trim_end() == b.trim_end())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_styled_current_idle_refusal_with_exact_caret() {
        let rule = "─".repeat(100);
        let error =
            "■ Message exceeds the maximum length of 1048576 characters (1106477 provided).";
        let token = "[Pasted Content 1106477 chars]";
        let fixture = |error: &str, token: &str, footer: &str| {
            format!("{error}\n{rule}\n› {token}\n{rule}\n{footer}")
        };
        let red = format!("\x1b[38;5;1m{error}\x1b[0m");
        let cyan = format!("\x1b[38;5;6m{token}\x1b[0m");
        let footer = "  gpt-5.4 default · /owned";
        let caret = VirtualCaret {
            x: 2,
            y: 2,
            width: 100,
            height: 5,
        };
        let good = HostScreen::parse(&fixture(&red, &cyan, footer));
        assert_eq!(rejected_end(&good, caret, 1106477), Some(32));
        assert!(same_visible_rows(&good, &good.rows));
        for bad in [
            fixture(error, &cyan, footer),
            fixture(&red, token, footer),
            fixture(&red, &cyan, "  ? 1 question · shift+← to answer"),
        ] {
            assert_eq!(rejected_end(&HostScreen::parse(&bad), caret, 1106477), None);
        }
        assert_eq!(
            rejected_end(&good, VirtualCaret { x: 1, ..caret }, 1106477),
            None
        );
        assert_eq!(rejected_end(&good, caret, 1106478), None);
    }
}
