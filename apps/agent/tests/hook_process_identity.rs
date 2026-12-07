//! A hook records the agent process that launched it, so a later correlation can revalidate that exact process.
#![cfg(target_os = "linux")]
#[path = "support/process.rs"]
mod process;
use lazysh_agent::Store;
use std::{os::unix::fs::symlink, path::Path, process::Command};

const PAYLOAD: &str =
    r#"{"hook_event_name":"UserPromptSubmit","session_id":"s1","cwd":"/work/app","prompt":"hi"}"#;

/// Runs `lazysh-agent ingest --agent claude` as a child of a shell that `exec -a` names `launcher`, and returns that shell's pid.
fn ingest_under(directory: &Path, state: &Path, launcher: &str, payload: &str) -> u32 {
    let shell = directory.join(launcher);
    let _ = symlink("/bin/sh", &shell);
    let mut command = Command::new(&shell);
    command
        .env("LAZYSH_STATE_DIR", state)
        .env("AGENT", env!("CARGO_BIN_EXE_lazysh-agent"))
        .env("PAYLOAD", payload)
        .args([
            "-c",
            r#"printf '%s' "$PAYLOAD" | "$AGENT" ingest --agent claude; echo $$"#,
        ]);
    let output = process::run(&mut command, b"");
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout)
        .unwrap()
        .trim()
        .parse()
        .unwrap()
}

#[test]
fn a_hook_records_its_agent_process_unless_another_agent_sits_between() {
    let directory = tempfile::tempdir().unwrap();
    let state = tempfile::tempdir().unwrap();
    let pid = ingest_under(directory.path(), state.path(), "claude", PAYLOAD);
    let store = Store::open(state.path()).unwrap();
    let observed = store.session_process("Claude Code", "s1").unwrap().unwrap();
    assert_eq!(
        (observed.pid, observed.uid),
        (pid, unsafe { libc::geteuid() })
    );
    assert!(observed.start_time > 0);

    ingest_under(
        directory.path(),
        state.path(),
        "codex",
        &PAYLOAD.replace("s1", "s2"),
    );
    assert_eq!(store.session_process("Claude Code", "s2").unwrap(), None);
}
