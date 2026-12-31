//! A hook records the agent process that launched it, so a later correlation can revalidate that exact process.
#![cfg(target_os = "linux")]
#[path = "support/process.rs"]
mod process;
#[path = "support/reporting_agent.rs"]
mod reporting_agent;
use lazysh_agent::{correlate::correlate, Store};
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

#[test]
fn a_recorded_process_is_correlated_while_it_lives_and_not_after_it_exits() {
    let directory = tempfile::tempdir().unwrap();
    let state = tempfile::tempdir().unwrap();
    let mut agent =
        reporting_agent::spawn(directory.path(), state.path(), "claude", "claude", PAYLOAD);

    let store = Store::open(state.path()).unwrap();
    let live = correlate(&store).unwrap();
    assert_eq!(
        live.iter()
            .map(|c| (c.agent.as_str(), c.session_id.as_str(), c.process.pid))
            .collect::<Vec<_>>(),
        [("Claude Code", "s1", agent.id())]
    );

    let snapshot = || {
        let output = process::run(
            Command::new(env!("CARGO_BIN_EXE_lazysh-agent"))
                .env("LAZYSH_STATE_DIR", state.path())
                .env("CLAUDE_CONFIG_DIR", state.path())
                .env("CODEX_HOME", state.path())
                .env("COPILOT_HOME", state.path())
                .args(["snapshot", "--limit", "5"]),
            b"",
        );
        assert!(output.status.success());
        serde_json::from_slice::<serde_json::Value>(&output.stdout).unwrap()
    };
    // An independently reported session has no correlated process and must remain unmarked.
    ingest_under(
        directory.path(),
        state.path(),
        "codex",
        &PAYLOAD.replace("s1", "s2"),
    );
    let rows = |value: serde_json::Value| {
        value["sessions"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| {
                assert!(row.get("process").is_none());
                assert!(row.get("pid").is_none());
                assert!(row.get("startTime").is_none());
                assert!(row.get("uid").is_none());
                (
                    row["sessionId"].as_str().unwrap().to_owned(),
                    row.get("liveProcess").cloned(),
                )
            })
            .collect::<std::collections::BTreeMap<_, _>>()
    };
    assert_eq!(
        rows(snapshot()),
        [
            ("s1".into(), Some(serde_json::json!(true))),
            ("s2".into(), None)
        ]
        .into()
    );

    agent.kill().unwrap();
    agent.wait().unwrap();
    assert_eq!(correlate(&store).unwrap(), []);
    assert_eq!(
        rows(snapshot()),
        [("s1".into(), None), ("s2".into(), None)].into()
    );
    // A claim that no longer revalidates says the process is gone; a report that never had one says nothing.
    let gone: Vec<_> = snapshot()["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| {
            (
                row["sessionId"].as_str().unwrap().to_owned(),
                row.get("processGone").cloned(),
            )
        })
        .collect();
    assert_eq!(gone.len(), 2);
    for (session, value) in gone {
        assert_eq!(value, (session == "s1").then(|| true.into()), "{session}");
    }
    // The report itself is kept: only the process claim stopped being provable.
    assert!(store
        .session_process("Claude Code", "s1")
        .unwrap()
        .is_some());
}

#[test]
fn one_agent_process_reporting_several_sessions_marks_each_live_and_none_once_it_exits() {
    let directory = tempfile::tempdir().unwrap();
    let state = tempfile::tempdir().unwrap();
    let payloads = format!("{PAYLOAD}\n{}", PAYLOAD.replace("s1", "s2"));
    let mut agent = reporting_agent::spawn(
        directory.path(),
        state.path(),
        "claude",
        "claude",
        &payloads,
    );

    let store = Store::open(state.path()).unwrap();
    let sessions = |store: &Store| {
        let mut ids: Vec<_> = correlate(store)
            .unwrap()
            .into_iter()
            .map(|c| (c.session_id, c.process.pid))
            .collect();
        ids.sort();
        ids
    };
    assert_eq!(
        sessions(&store),
        [("s1".into(), agent.id()), ("s2".into(), agent.id())]
    );

    agent.kill().unwrap();
    agent.wait().unwrap();
    assert_eq!(sessions(&store), []);
}
