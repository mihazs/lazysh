// Copyright 2026 lazysh contributors. SPDX-License-Identifier: Apache-2.0
pub(crate) struct VisibleCaretSnapshot {
    pub text: String,
    pub cursor: TerminalCursorState,
    pub width: u16,
    pub height: u16,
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
        let cursor = current_cursor_state(&mut core)?;
        let text = ghostty_visible_text(&mut core).ok()?;
        Some(VisibleCaretSnapshot {
            text,
            cursor,
            width,
            height,
        })
    }
}

impl PaneTerminal {
    pub(crate) fn visible_caret_snapshot(&self) -> Option<VisibleCaretSnapshot> {
        self.ghostty.visible_caret_snapshot()
    }
}
