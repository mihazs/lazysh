// Copyright 2026 lazysh contributors. SPDX-License-Identifier: Apache-2.0

use crate::guarded_input::session_generation::{
    foreground_generation, PeerLineage, ProcessGeneration, SessionExitWatch,
};

impl super::App {
    fn codex_report_process(
        &self,
        ws_idx: usize,
        pane_id: crate::layout::PaneId,
        source: &str,
        agent: &str,
        lineage: Option<PeerLineage>,
    ) -> Result<Option<(ProcessGeneration, u32)>, &'static str> {
        if (source, agent) != ("herdr:codex", "codex") {
            return Ok(None);
        }
        match lineage {
            Some(lineage) => self
                .verify_codex_report_process(ws_idx, pane_id, &lineage)
                .map(Some)
                .ok_or("session report does not belong to the foreground Codex process"),
            None if self
                .pane_terminal(ws_idx, pane_id)
                .is_some_and(crate::terminal::TerminalState::requires_verified_codex_report) =>
            {
                Err("the current Codex session requires a verified process report")
            }
            None => Ok(None),
        }
    }

    fn verify_codex_report_process(
        &self,
        ws_idx: usize,
        pane_id: crate::layout::PaneId,
        lineage: &PeerLineage,
    ) -> Option<(ProcessGeneration, u32)> {
        use crate::detect::Agent;

        let pane = self.state.workspaces.get(ws_idx)?.pane_state(pane_id)?;
        let runtime = self.terminal_runtimes.get(&pane.attached_terminal_id)?;
        let shell = runtime.child_pid()?;
        let (_, generation) = foreground_generation(shell, Agent::Codex)?;
        lineage.contains(generation).then_some((generation, shell))
    }

    fn record_codex_session_process(
        &mut self,
        ws_idx: usize,
        pane_id: crate::layout::PaneId,
        session: crate::agent_resume::AgentSessionRef,
        (process, shell): (ProcessGeneration, u32),
    ) {
        if let Some(terminal) = self.state.workspaces[ws_idx]
            .pane_state(pane_id)
            .and_then(|pane| self.state.terminals.get_mut(&pane.attached_terminal_id))
        {
            let watch = SessionExitWatch::start(shell, process, pane_id, self.event_tx.clone());
            terminal.associate_session_process(
                crate::detect::Agent::Codex,
                session,
                process,
                watch,
            );
        }
    }
}
