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

#[test]
fn a_copilot_session_is_listed_while_its_terminal_process_holds_its_lock() {
    let host = Host::new();
    let home = tempfile::tempdir().unwrap();
    let state = home.path().join("session-state");
    // `workspace.yaml` and `events.jsonl` as Copilot CLI 1.0.129 writes them.
    let session = |id: &str, cwd: &str, client: &str, events: &[Value]| {
        let directory = state.join(id);
        fs::create_dir_all(&directory).unwrap();
        let workspace = format!(
            "id: {id}\ncwd: {cwd}\nclient_name: github/cli\nlast_client_name: {client}\nname: 'Fix: {id}'\n"
        );
        fs::write(directory.join("workspace.yaml"), workspace).unwrap();
        if !events.is_empty() {
            let text: String = events.iter().map(|event| format!("{event}\n")).collect();
            fs::write(directory.join("events.jsonl"), text).unwrap();
        }
        directory
    };
    let cli = |id: &str, events: &[Value]| session(id, "/work", "github/cli", events);
    let event = |kind: &str| json!({"type":kind,"data":{}});
    let child = |kind: &str| json!({"type":kind,"data":{},"agentId":"child"});
    let ask = json!({"type":"tool.execution_start","data":{"toolName":"ask_user"}});
    let open = [
        cli("fresh", &[]),
        cli(
            "busy",
            &[
                event("assistant.turn_end"),
                event("user.message"),
                child("assistant.turn_end"),
            ],
        ),
        cli(
            "ended",
            &[event("user.message"), event("assistant.turn_end")],
        ),
        cli(
            "approval",
            &[event("tool.execution_start"), child("permission.requested")],
        ),
        cli("question", &[event("assistant.turn_start"), ask]),
        session(
            "quoted",
            "'/work/it''s: here'",
            "github/cli",
            &[event("abort")],
        ),
        session("editor", "/work", "github/acp", &[]),
    ];
    // Holds a lock of its own in each directory named, as Copilot does.
    let holder = |directories: &[std::path::PathBuf], argument: &str| {
        let mut command = Running::command(
            "copilot",
            "n=3; for d do [ -d \"$d\" ] || continue; : >\"$d/inuse.$$.hold\"; \
             eval \"exec $n<\\\"\\$d/inuse.$$.hold\\\"\"; n=$((n+1)); done; echo; read _",
        );
        command
            .args(directories)
            .arg(argument)
            .env("COPILOT_HOME", home.path())
            .stdout(Stdio::piped());
        opened(Running(command.spawn().unwrap()))
    };
    let terminal = holder(&open, "--no-auto-update");
    let _prompt = holder(&[cli("prompt", &[])], "-p");
    let _server = holder(&[cli("served", &[])], "--acp");
    // A lock another process left, which this one only reads.
    let stale = cli("stale", &[]);
    fs::write(stale.join("inuse.1.hold"), "").unwrap();
    let mut command = Running::command("copilot", "exec 3<\"$1\"; echo; read _");
    command
        .arg(stale.join("inuse.1.hold"))
        .env("COPILOT_HOME", home.path())
        .stdout(Stdio::piped());
    let _reader = opened(Running(command.spawn().unwrap()));

    let owned = || {
        let mut rows: Vec<_> = host
            .sessions()
            .as_array()
            .unwrap()
            .iter()
            .filter(|row| {
                row["agent"] == "GitHub Copilot CLI"
                    && row["project"].as_str().unwrap().starts_with("/work")
            })
            .map(|row| {
                assert_eq!(row["liveProcess"], true);
                assert!(row["paneId"].is_null());
                let id = row["sessionId"].as_str().unwrap();
                assert_eq!(row["title"], format!("Fix: {id}"));
                format!(
                    "{id} {} {} {}",
                    row["project"].as_str().unwrap(),
                    row["state"].as_str().unwrap(),
                    row["waiting"].as_str().unwrap_or("-")
                )
            })
            .collect();
        rows.sort_unstable();
        rows
    };
    assert_eq!(
        owned(),
        [
            "approval /work needs_attention approval",
            "busy /work working -",
            "ended /work done -",
            "fresh /work done -",
            "question /work needs_attention question",
            "quoted /work/it's: here done -",
        ]
    );
    drop(terminal);
    assert!(owned().is_empty());
}
