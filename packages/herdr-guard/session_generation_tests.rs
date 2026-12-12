// Copyright 2026 lazysh contributors. SPDX-License-Identifier: Apache-2.0

use crate::agent_resume::AgentSessionRef;
use crate::detect::{Agent, AgentState};
use crate::guarded_input::session_generation::ProcessGeneration;
use crate::terminal::{TerminalId, TerminalState};
use std::time::Instant;

#[test]
fn a_delayed_exit_preserves_the_replacement_codex_session() {
    let mut terminal = TerminalState::new(TerminalId::alloc(), std::env::temp_dir());
    terminal.set_detected_state(Some(Agent::Codex), AgentState::Working);
    let exited_at = Instant::now();
    let latest = AgentSessionRef::id("owned-replacement").unwrap();
    terminal.set_agent_session_ref_for_session_start(
        "herdr:codex".into(),
        "codex".into(),
        Some(latest.clone()),
        Some(2),
        Some("startup".into()),
    );
    assert!(terminal.session_ref_is_current(&latest));

    let replacement = ProcessGeneration { pid: 100, start: 5 };
    terminal.associate_session_process(Agent::Codex, latest.clone(), replacement);
    let old = ProcessGeneration {
        start: 2,
        ..replacement
    };
    let exit = terminal.apply_tracked_exit(Agent::Codex, old, exited_at);
    assert!(terminal.session_ref_is_current(&latest));
    assert!(exit.is_none());
    let own_exit = terminal.apply_tracked_exit(Agent::Codex, replacement, Instant::now());
    assert!(own_exit.is_some_and(|exit| exit.agent_released));
    assert!(!terminal.session_ref_is_current(&latest));
}
