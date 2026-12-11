// Copyright 2026 lazysh contributors. SPDX-License-Identifier: Apache-2.0
impl TerminalRuntime {
    pub(crate) fn visible_caret_snapshot(&self) -> Option<crate::pane::VisibleCaretSnapshot> {
        self.0.visible_caret_snapshot()
    }
}
