// Copyright 2026 lazysh contributors. SPDX-License-Identifier: Apache-2.0
pub(crate) use self::terminal::VisibleCaretSnapshot;

impl PaneRuntime {
    pub(crate) fn visible_caret_snapshot(&self) -> Option<VisibleCaretSnapshot> {
        self.terminal.visible_caret_snapshot()
    }
}
