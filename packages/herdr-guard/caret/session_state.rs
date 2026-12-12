// Copyright 2026 lazysh contributors. SPDX-License-Identifier: Apache-2.0

use crate::guarded_input::session_generation::ProcessGeneration;

#[derive(Debug, Clone)]
struct ReportedSessionProcess {
    agent: Agent,
    session: crate::agent_resume::AgentSessionRef,
    process: ProcessGeneration,
}

impl TerminalState {
    fn current_session_process(&self) -> Option<&ReportedSessionProcess> {
        self.session_process.as_ref().filter(|current| {
            self.effective_known_agent() == Some(current.agent)
                && self.session_ref_is_current(&current.session)
        })
    }

    pub(crate) fn requires_verified_codex_report(&self) -> bool {
        self.current_session_process()
            .is_some_and(|current| current.agent == Agent::Codex)
    }

    pub(crate) fn associate_session_process(
        &mut self,
        agent: Agent,
        session: crate::agent_resume::AgentSessionRef,
        process: ProcessGeneration,
    ) {
        if self.session_ref_is_current(&session) {
            self.session_process = Some(ReportedSessionProcess {
                agent,
                session,
                process,
            });
        }
    }

    pub(crate) fn apply_tracked_exit(
        &mut self,
        agent: Agent,
        process: ProcessGeneration,
        observed_at: Instant,
    ) -> Option<TerminalStateMutation> {
        if self
            .current_session_process()
            .is_some_and(|current| current.process != process)
        {
            return None;
        }
        self.session_process = None;
        Some(self.set_detected_state_with_screen_signals_at(
            Some(agent),
            AgentState::Idle,
            false,
            false,
            false,
            true,
            observed_at,
        ))
    }
}
