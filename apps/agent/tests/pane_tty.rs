//! A hook in a launched terminal reports the terminal its agent is attached to; one with no terminal reports none.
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
/// launched (`launched`) or not, and returns the shell's pid, the report's `paneTty` and the terminal's path.
fn reported_tty(launched: bool) -> (u32, Value, String) {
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
            r#""$AGENT" ingest --agent claude < "$PAYLOAD"; status=$?; exit $status"#,
        ])
        .env("AGENT", env!("CARGO_BIN_EXE_lazysh-agent"))
        .env("PAYLOAD", &payload)
        .env("LAZYSH_STATE_DIR", &state)
        .env_remove("TMUX_PANE")
        .env_remove("ZELLIJ_SESSION_NAME")
        .env_remove("HERDR_ENV");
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
    let (pid, tty, path) = reported_tty(true);
    let device = path.strip_prefix("/dev/").unwrap().to_owned();
    assert_eq!(tty["device"], device);
    // The shell leads its session, so its group is its pid.
    assert_eq!(tty["pgrp"], pid);
    assert!(tty["start"].as_u64().unwrap() > 0, "{tty}");
}

#[test]
fn a_hook_outside_a_terminal_lazysh_launched_reports_no_terminal() {
    let (_, tty, _) = reported_tty(false);
    assert_eq!(tty, Value::Null);
}
