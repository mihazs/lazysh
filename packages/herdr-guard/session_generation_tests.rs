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
    terminal.associate_session_process(Agent::Codex, latest.clone(), replacement, None);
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

#[test]
fn a_reported_codex_exit_releases_before_detection_and_only_once() {
    let mut terminal = TerminalState::new(TerminalId::alloc(), std::env::temp_dir());
    let session = AgentSessionRef::id("owned-early-session").unwrap();
    terminal.set_agent_session_ref_for_session_start(
        "herdr:codex".into(),
        "codex".into(),
        Some(session.clone()),
        Some(2),
        Some("startup".into()),
    );
    let process = ProcessGeneration { pid: 100, start: 5 };
    terminal.associate_session_process(Agent::Codex, session.clone(), process, None);
    let now = Instant::now();
    assert!(terminal.detected_agent.is_none());
    assert!(terminal.session_ref_is_current(&session));
    assert!(terminal.requires_verified_codex_report());
    assert!(terminal
        .apply_reported_codex_exit(
            ProcessGeneration {
                start: 2,
                ..process
            },
            now
        )
        .is_none());
    assert!(terminal.session_ref_is_current(&session));
    assert!(terminal
        .apply_reported_codex_exit(process, now)
        .is_some_and(|exit| exit.session_ref_changed));
    assert!(!terminal.session_ref_is_current(&session));
    assert!(terminal.effective_known_agent().is_none());
    assert!(terminal
        .apply_tracked_exit(Agent::Codex, process, now)
        .is_none());
}

#[cfg(target_os = "linux")]
#[tokio::test]
async fn owned_session_watch_reports_exit_without_treating_suspension_as_exit() {
    use crate::events::AppEvent;
    use crate::guarded_input::session_generation::SessionExitWatch;
    use crate::layout::PaneId;
    use std::time::Duration;

    let mut child = tokio::process::Command::new("/usr/bin/sleep")
        .arg("30")
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let pid = child.id().unwrap();
    let process = ProcessGeneration {
        pid,
        start: crate::platform::process_start_token(pid).unwrap(),
    };
    let (send, mut receive) = tokio::sync::mpsc::channel(1);
    let pane_id = PaneId::from_raw(42);
    let _watch = SessionExitWatch::start(std::process::id(), process, pane_id, send).unwrap();
    assert_eq!(unsafe { libc::kill(pid as i32, libc::SIGSTOP) }, 0);
    assert!(
        tokio::time::timeout(Duration::from_millis(300), receive.recv())
            .await
            .is_err()
    );
    child.start_kill().unwrap();
    let event = tokio::time::timeout(Duration::from_secs(2), receive.recv())
        .await
        .unwrap();
    assert!(
        matches!(event, Some(AppEvent::ReportedCodexExit { pane_id: pane, process: reported, .. }) if pane == pane_id && reported == process)
    );
    child.wait().await.unwrap();
}
