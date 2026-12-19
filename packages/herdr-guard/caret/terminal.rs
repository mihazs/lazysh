// Copyright 2026 lazysh contributors. SPDX-License-Identifier: Apache-2.0
pub(crate) struct VisibleCaretSnapshot {
    pub text: String,
    pub cursor: TerminalCursorState,
    pub width: u16,
    pub height: u16,
    pub bracketed_paste: bool,
}

impl GhosttyPaneTerminal {
    /// Raw live caret and visible text under one core lock, not the debounced rendered cursor.
    pub(crate) fn visible_caret_snapshot(&self) -> Option<VisibleCaretSnapshot> {
        let mut core = self.core.lock().ok()?;
        if core
            .terminal
            .mode_get(crate::ghostty::MODE_SYNCHRONIZED_OUTPUT)
            .ok()?
        {
            return None;
        }
        let width = core.terminal.cols().ok()?;
        let height = core.terminal.rows().ok()?;
        let bracketed_paste = core
            .terminal
            .mode_get(crate::ghostty::MODE_BRACKETED_PASTE)
            .ok()?;
        let cursor = current_cursor_state(&mut core)?;
        let text = ghostty_visible_ansi(&core).ok()?;
        Some(VisibleCaretSnapshot {
            text,
            cursor,
            width,
            height,
            bracketed_paste,
        })
    }
}

impl PaneTerminal {
    pub(crate) fn visible_caret_snapshot(&self) -> Option<VisibleCaretSnapshot> {
        self.ghostty.visible_caret_snapshot()
    }
}
