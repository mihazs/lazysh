//! Sessions no hook reported (#2541) whose agent was started with its own directory. They have their own test binary:
//! such a stand-in is found by every companion that runs beside it.
#![cfg(target_os = "linux")]
// Each shared support file also serves tests that use more of it.
#[allow(dead_code)]
#[path = "support/claude_host.rs"]
mod claude_host;
#[path = "support/json_output.rs"]
mod json_output;
#[path = "support/process.rs"]
mod process;
#[allow(dead_code)]
#[path = "support/stand_in.rs"]
mod stand_in;
use chrono::Duration;
use claude_host::Host;
use serde_json::{json, Value};
use stand_in::{ids, Running};
use std::{fs, process::Stdio};

/// Waits for the line a script prints once its files are open.
fn opened(mut running: Running) -> Running {
    let mut line = [0];
    std::io::Read::read_exact(running.0.stdout.as_mut().unwrap(), &mut line).unwrap();
    running
}

#[test]
fn a_claude_process_with_its_own_configuration_directory_is_read_there() {
    let host = Host::new();
    let other = Host::new();
    let mut command = Running::command("claude", "read _");
    command
        .env("CLAUDE_CONFIG_DIR", other.config.path())
        .env("API_KEY", "secret-environment");
    let elsewhere = Running(command.spawn().unwrap());
    other.register(elsewhere.0.id(), "elsewhere", "busy", Duration::zero());

    let sessions = host.sessions();
    let claude: Vec<_> = sessions
        .as_array()
        .unwrap()
        .iter()
        .filter(|row| row["agent"] == "Claude Code")
        .cloned()
        .collect();
    assert_eq!(ids(&claude.into()), ["elsewhere"]);
    assert!(!sessions.to_string().contains("secret"));
}

#[test]
fn a_codex_thread_is_listed_while_its_terminal_process_writes_the_rollout() {
    let host = Host::new();
    let home = tempfile::tempdir().unwrap();
    let sessions = home.path().join("sessions");
    fs::create_dir(&sessions).unwrap();
    let rollout = |directory: &std::path::Path, thread: &str, source: Value, events: &[&str]| {
        let path = directory.join(format!("rollout-{thread}.jsonl"));
        let mut records = vec![json!({"type":"session_meta",
            "payload":{"id":thread,"cwd":"/work","source":source}})];
        records.extend(
            events
                .iter()
                .map(|event| json!({"type":"event_msg","payload":{"type":event}})),
        );
        let text: String = records.iter().map(|record| format!("{record}\n")).collect();
        fs::write(&path, text).unwrap();
        path
    };
    let cli = |thread: &str, events: &[&str]| rollout(&sessions, thread, json!("cli"), events);
    let busy = cli("busy", &["task_complete", "task_started"]);
    let idle = cli("idle", &["task_started", "task_complete"]);
    let child = rollout(
        &sessions,
        "child",
        json!({"subagent":{}}),
        &["task_started"],
    );
    let stray = rollout(home.path(), "stray", json!("cli"), &[]);
    let read = cli("read", &[]);
    let served = cli("served", &[]);
    // Holds the first four for appending, as Codex does, and only reads the last.
    let mut command = Running::command(
        "codex",
        "exec 3>>\"$1\" 4>>\"$2\" 5>>\"$3\" 6>>\"$4\" 7<\"$5\"; echo; read _",
    );
    command
        .args([&busy, &idle, &child, &stray, &read])
        .env("CODEX_HOME", home.path())
        .stdout(Stdio::piped());
    let terminal = opened(Running(command.spawn().unwrap()));
    let mut command = Running::command("codex", "exec 3>>\"$1\"; echo; read _");
    command
        .arg(&served)
        .arg("app-server")
        .env("CODEX_HOME", home.path())
        .stdout(Stdio::piped());
    let _server = opened(Running(command.spawn().unwrap()));

    // The other test's stand-in and other Codex processes of this user may run beside this one.
    let owned = |sessions: Value| {
        let mut rows: Vec<_> = sessions
            .as_array()
            .unwrap()
            .iter()
            .filter(|row| row["agent"] == "Codex" && row["project"] == "/work")
            .map(|row| {
                assert_eq!(row["liveProcess"], true);
                assert!(row["paneId"].is_null());
                format!(
                    "{} {}",
                    row["sessionId"].as_str().unwrap(),
                    row["state"].as_str().unwrap()
                )
            })
            .collect();
        rows.sort_unstable();
        rows
    };
    assert_eq!(owned(host.sessions()), ["busy working", "idle done"]);
    drop(terminal);
    assert!(owned(host.sessions()).is_empty());
}
