//! A hook outside a multiplexer reports the terminal its agent is attached to: in a launched terminal always, in a
//! shell the agent was typed into only while the agent's UI holds it.
#![cfg(target_os = "linux")]
#[path = "support/process.rs"]
mod process;
#[path = "support/pty.rs"]
mod pty;
use serde_json::{json, Value};
use std::os::unix::io::FromRawFd;
use std::process::{Command, Stdio};

const TERMINAL: &str = "0123456789abcdef0123456789abcdef";

/// Runs `lazysh-agent ingest` as the child of a shell that leads a fresh terminal's session, in a terminal lazysh
/// launched (`launched`) or not, with the terminal out of line editing (`raw`) or not and `pane` as `TMUX_PANE`, and
/// returns the shell's pid, the report's `paneTty` and the terminal's path.
fn reported_tty(launched: bool, raw: bool, pane: Option<&str>) -> (u32, Value, String) {
    let directory = tempfile::tempdir().unwrap();
    let payload = directory.path().join("payload.json");
    std::fs::write(
        &payload,
        serde_json::to_vec(
            &json!({"hook_event_name":"UserPromptSubmit","session_id":"s1","cwd":"/work"}),
        )
        .unwrap(),
    )
    .unwrap();
    let state = directory.path().join("state");
    // Not an exec of the last command: the hook must have the shell as its parent.
    let mut shell = Command::new("sh");
    shell
        .args([
            "-c",
            r#"if [ -n "$RAW" ]; then stty raw || exit 9; fi; "$AGENT" ingest --agent claude < "$PAYLOAD"; status=$?; exit $status"#,
        ])
        .env("AGENT", env!("CARGO_BIN_EXE_lazysh-agent"))
        .env("PAYLOAD", &payload)
        .env("LAZYSH_STATE_DIR", &state)
        .env_remove("TMUX_PANE")
        .env_remove("ZELLIJ_SESSION_NAME")
        .env_remove("HERDR_ENV")
        .env("RAW", if raw { "1" } else { "" });
    if let Some(pane) = pane {
        shell.env("TMUX_PANE", pane).env_remove("TMUX");
    }
    if launched {
        shell.env("LAZYSH_TERMINAL", TERMINAL);
    } else {
        shell.env_remove("LAZYSH_TERMINAL");
    }
    let (master, slave, path) = pty::open();
    pty::lead(&mut shell, master, slave);
    // SAFETY: the slave fd is open and owned here; the child gets its own copy as stdin.
    shell.stdin(unsafe { Stdio::from_raw_fd(libc::dup(slave)) });
    shell.stdout(Stdio::null()).stderr(Stdio::piped());
    let child = shell.spawn().unwrap();
    let pid = child.id();
    let output = child.wait_with_output().unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    pty::close(master, slave);
    let mut snapshot = Command::new(env!("CARGO_BIN_EXE_lazysh-agent"));
    snapshot
        .args(["snapshot", "--limit", "10"])
        .env("LAZYSH_STATE_DIR", &state);
    let output = process::run(&mut snapshot, b"");
    assert!(output.status.success(), "{output:?}");
    let state: Value = serde_json::from_slice(&output.stdout).unwrap();
    (pid, state["sessions"][0]["paneTty"].clone(), path)
}

#[test]
fn a_hook_reports_the_terminal_and_process_group_of_the_agent_that_ran_it() {
    // A launched terminal, and an agent typed into a shell while its UI holds the terminal.
    for (launched, raw) in [(true, false), (false, true)] {
        let (pid, tty, path) = reported_tty(launched, raw, None);
        let device = path.strip_prefix("/dev/").unwrap().to_owned();
        assert_eq!(tty["device"], device);
        // The shell leads its session, so its group is its pid.
        assert_eq!(tty["pgrp"], pid);
        assert!(tty["start"].as_u64().unwrap() > 0, "{tty}");
    }
}

#[test]
fn a_one_shot_run_or_a_multiplexer_pane_reports_no_terminal() {
    // A terminal left in line editing is no agent UI: input written there would reach the shell afterwards.
    assert_eq!(reported_tty(false, false, None).1, Value::Null);
    assert_eq!(reported_tty(false, true, Some("%1")).1, Value::Null);
    assert_eq!(reported_tty(true, true, Some("%1")).1, Value::Null);
}
