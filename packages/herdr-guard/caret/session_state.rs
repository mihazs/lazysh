// Copyright 2026 lazysh contributors. SPDX-License-Identifier: Apache-2.0

use crate::guarded_input::session_generation::{ProcessGeneration, SessionExitWatch};

#[derive(Debug)]
struct ReportedSessionProcess {
    agent: Agent,
    session: crate::agent_resume::AgentSessionRef,
    process: ProcessGeneration,
    _watch: Option<SessionExitWatch>,
}

impl TerminalState {
    fn current_session_process(&self) -> Option<&ReportedSessionProcess> {
        let current = self.session_process.as_ref()?;
        let (source, agent, kind, value) = self.current_session_identity_for_persistence()?;
        (crate::agent_resume::is_official_agent_source(&source, &agent)
            && crate::detect::parse_agent_label(&agent) == Some(current.agent)
            && kind == current.session.kind
            && value == current.session.value)
            .then_some(current)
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
        watch: Option<SessionExitWatch>,
    ) {
        if self.session_ref_is_current(&session) {
            self.session_process = Some(ReportedSessionProcess {
                agent,
                session,
                process,
                _watch: watch,
            });
        }
    }

    pub(crate) fn apply_reported_codex_exit(
        &mut self,
        process: ProcessGeneration,
        observed_at: Instant,
    ) -> Option<TerminalStateMutation> {
        let current = self.current_session_process()?;
        if current.agent != Agent::Codex || current.process != process {
            return None;
        }
        let mutation = self.apply_tracked_exit(Agent::Codex, process, observed_at)?;
        self.reported_codex_exit = Some(process);
        Some(mutation)
    }

    pub(crate) fn apply_tracked_exit(
        &mut self,
        agent: Agent,
        process: ProcessGeneration,
        observed_at: Instant,
    ) -> Option<TerminalStateMutation> {
        if self.reported_codex_exit == Some(process)
            || self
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
