//! Hook-reported Antigravity sessions bound to their step logs, driven by `agy` 1.6.4 recordings.
#[path = "support/pane.rs"]
mod pane;
use serde_json::{json, Value};
use std::{fs, path::Path};

const HOOKS: &str = include_str!("fixtures/antigravity-hooks/agy-1.6.4-subagent-hooks.jsonl");
const LOG: &str = include_str!("fixtures/antigravity-hooks/agy-1.6.4-parent-transcript.jsonl");

/// The recorded reports, with their transcripts moved under `home`.
fn recorded(home: &Path) -> Vec<Value> {
    let home = home.to_str().unwrap();
    HOOKS
        .lines()
        .map(|line| serde_json::from_str(&line.replace("/home/user", home)).unwrap())
        .collect()
}

fn log_path(payload: &Value) -> &Path {
    Path::new(payload["transcriptPath"].as_str().unwrap())
}

fn write_log(payload: &Value) {
    let path = log_path(payload);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, LOG).unwrap();
}

fn ingest(state: &Path, payload: &Value) {
    let args = ["ingest", "--agent", "antigravity", "--reported-history"];
    pane::stdout(state, &args, payload);
}

fn reply(state: &Path, args: &[&str]) -> Value {
    serde_json::from_slice(&pane::stdout(state, args, &Value::Null)).unwrap()
}

fn lookup(state: &Path, id: &str) -> Value {
    reply(
        state,
        &["reported-history", "--session-id", id, "--reference"],
    )
}

fn records(state: &Path, reference: &str, extra: &[&str]) -> std::process::Output {
    let mut args = vec![
        "transcript",
        "--agent",
        "antigravity-jsonl",
        "--reference",
        reference,
    ];
    args.extend_from_slice(extra);
    pane::run(state, &args, &Value::Null)
}

fn page(state: &Path, reference: &str, extra: &[&str]) -> Value {
    let output = records(state, reference, extra);
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    serde_json::from_slice(&output.stdout).unwrap()
}

#[test]
fn a_recorded_session_opens_its_own_records_and_its_subagent_stays_out() {
    let dir = tempfile::tempdir().unwrap();
    let (state, home) = (dir.path().join("state"), dir.path().join("home"));
    let reports = recorded(&home);
    let parent = reports[0]["conversationId"].as_str().unwrap();
    let child = reports
        .iter()
        .find(|report| report["conversationId"] != parent)
        .unwrap();
    for report in &reports {
        write_log(report);
        ingest(&state, report);
    }
    let sessions = reply(&state, &["snapshot"])["sessions"].clone();
    assert_eq!(sessions.as_array().unwrap().len(), 1);
    assert_eq!(sessions[0]["sessionId"], parent);
    assert_eq!(sessions[0]["state"], "done");
    assert_eq!(sessions[0]["paneId"], "%7");
    let child = child["conversationId"].as_str().unwrap();
    assert_eq!(lookup(&state, child)["status"], "missing");

    let found = lookup(&state, parent);
    assert_eq!(found["status"], "available");
    assert_eq!(found["paneId"], "%7");
    assert!(found.get("path").is_none());
    let reference = found["reference"].as_str().unwrap();
    let first = page(&state, reference, &["--limit", "4"]);
    assert_eq!(first["view"], "record_stream");
    assert_eq!(first["messages"].as_array().unwrap().len(), 4);
    assert_eq!(first["messages"][0]["record"]["type"], "USER_INPUT");
    assert_eq!(first["hasMore"], true);
    let offset = first["nextOffset"].to_string();
    let checkpoint = first["checkpoint"].as_str().unwrap();
    let rest = ["--offset", &offset, "--checkpoint", checkpoint];
    assert_eq!(
        page(&state, reference, &rest)["messages"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    // A conversation view is not claimed, and a rewritten log is not read on.
    assert!(!records(&state, reference, &["--view", "conversation"])
        .status
        .success());
    fs::write(
        log_path(&reports[0]),
        LOG.replace("delegate now", "rewritten"),
    )
    .unwrap();
    let rewritten = records(&state, reference, &rest);
    assert!(!rewritten.status.success());
    assert!(String::from_utf8_lossy(&rewritten.stderr).contains("TranscriptChanged"));
    // The reference is Antigravity's alone.
    assert!(!pane::run(
        &state,
        &[
            "transcript",
            "--agent",
            "claude",
            "--reference",
            reference,
            "--view",
            "conversation"
        ],
        &Value::Null
    )
    .status
    .success());
    // Discovery stays the host's consent for reading it.
    lazysh_agent::settings::update(&state, 0, false, true, true).unwrap();
    assert!(!records(&state, reference, &[]).status.success());
}

#[test]
fn concurrent_sessions_keep_their_own_log_and_an_unproven_one_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    let report = |id: &str, root: Value, log: &str| {
        let mut payload = json!({"hookEventName":"PreInvocation","conversationId":id,"cwd":"/work",
            "transcriptPath":dir.path().join(format!("brain/{log}/.system_generated/logs/transcript.jsonl"))});
        if !root.is_null() {
            payload["rootConversationId"] = root;
        }
        payload
    };
    for id in ["one", "two"] {
        let payload = report(id, json!(id), id);
        fs::create_dir_all(log_path(&payload).parent().unwrap()).unwrap();
        fs::write(log_path(&payload), LOG.replace("delegate now", id)).unwrap();
        ingest(&state, &payload);
    }
    for id in ["one", "two"] {
        let reference = lookup(&state, id)["reference"].as_str().unwrap().to_owned();
        let text = page(&state, &reference, &[])["messages"][0]["blocks"][0]["text"].clone();
        assert!(text.as_str().unwrap().contains(id), "{text}");
    }
    // A hook that names no root (`agy` 1.4.7) cannot prove the conversation is top level.
    ingest(&state, &report("old", Value::Null, "old"));
    assert_eq!(lookup(&state, "old")["status"], "missing");
    // Another conversation's log, and a later replacement of the source, are refused for good.
    ingest(&state, &report("three", json!("three"), "one"));
    assert_ne!(lookup(&state, "three")["status"], "available");
    let reference = lookup(&state, "one")["reference"]
        .as_str()
        .unwrap()
        .to_owned();
    let mut moved = report("one", json!("one"), "one");
    moved["transcriptPath"] = json!(dir
        .path()
        .join("elsewhere/brain/one/.system_generated/logs/transcript.jsonl"));
    ingest(&state, &moved);
    ingest(&state, &report("one", json!("one"), "one"));
    assert_eq!(lookup(&state, "one")["status"], "ambiguous");
    assert!(!records(&state, &reference, &[]).status.success());
}

#[test]
fn the_opted_in_hook_block_binds_the_session_and_the_default_one_does_not() {
    let dir = tempfile::tempdir().unwrap();
    for (flags, status) in [
        (&["antigravity-config"][..], "missing"),
        (
            &["antigravity-config", "--reported-history"][..],
            "available",
        ),
    ] {
        let state = dir.path().join(status);
        let report = &recorded(dir.path())[0];
        let config = reply(&state, flags);
        for (event, handler) in [
            ("PreInvocation", "/lazysh/PreInvocation/0/command"),
            ("PostToolUse", "/lazysh/PostToolUse/0/hooks/0/command"),
            ("Stop", "/lazysh/Stop/0/command"),
        ] {
            let command = config.pointer(handler).unwrap().as_str().unwrap();
            let companion = Path::new(env!("CARGO_BIN_EXE_lazysh-agent"));
            let mut payload = report.clone();
            payload["hookEventName"] = json!(event);
            let output = pane::process::run(
                std::process::Command::new("/bin/sh")
                    .args(["-c", command])
                    .env("PATH", companion.parent().unwrap())
                    .env("LAZYSH_STATE_DIR", &state),
                payload.to_string().as_bytes(),
            );
            assert!(output.status.success());
        }
        let id = report["conversationId"].as_str().unwrap();
        assert_eq!(lookup(&state, id)["status"], status, "{flags:?}");
    }
}
