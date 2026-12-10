//! The visible agent screen wire value. Text/style parsing is shared with the guarded Other editor.
use serde::Serialize;

#[derive(Debug, Default, PartialEq, Eq, Serialize)]
pub(crate) struct HostScreen {
    pub(crate) rows: Vec<String>,
    pub(crate) ink: Vec<String>,
}

impl HostScreen {
    pub(crate) fn parse(output: &str) -> Self {
        let parsed = lazysh_common::terminal_ink::HostScreen::parse(output);
        Self {
            rows: parsed.rows,
            ink: parsed.ink,
        }
    }
}
