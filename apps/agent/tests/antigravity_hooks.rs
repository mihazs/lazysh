//! Synthetic payloads from the public Antigravity hooks contract, and recorded ones from `agy` 1.4.7.
#[path = "support/pane.rs"]
mod pane;
use lazysh_agent::{normalize, Agent, SessionState};
use serde_json::{json, Value};
use std::process::{Command, Stdio};

fn event(kind: &str, extra: Value) -> Value {
    let mut payload = json!({"hookEventName":kind,"conversationId":"conversation-1","cwd":"/work"});
    payload
        .as_object_mut()
        .unwrap()
        .extend(extra.as_object().unwrap().clone());
    payload
}

#[test]
fn lifecycle_respects_background_work_and_stop_reason() {
    for (kind, extra, state) in [
        ("PreInvocation", json!({}), SessionState::Working),
        ("PostToolUse", json!({}), SessionState::Working),
        (
            "Stop",
            json!({"fullyIdle":false,"terminationReason":"NO_TOOL_CALL"}),
            SessionState::Working,
        ),
        (
            "Stop",
            json!({"fullyIdle":true,"terminationReason":"NO_TOOL_CALL"}),
            SessionState::Done,
        ),
        (
            "Stop",
            json!({"fullyIdle":true,"terminationReason":"ERROR"}),
            SessionState::NeedsAttention,
        ),
        (
            "Stop",
            json!({"fullyIdle":true,"terminationReason":"UNKNOWN"}),
            SessionState::NeedsAttention,
        ),
    ] {
        let actual = normalize(&event(kind, extra), Agent::Antigravity, Some("%7"))
            .unwrap()
            .unwrap();
        assert_eq!(actual.state, state);
        assert_eq!(actual.agent, "Antigravity");
        assert_eq!(actual.session_id, "conversation-1");
        assert_eq!(actual.pane_id.as_deref(), Some("%7"));
    }
    assert!(
        normalize(&event("Stop", json!({})), Agent::Antigravity, None)
            .unwrap()
            .is_none()
    );
    assert!(
        normalize(&event("PreToolUse", json!({})), Agent::Antigravity, None)
            .unwrap()
            .is_none()
    );
    assert!(normalize(
        &json!({"hookEventName":"PreInvocation","conversationId":"","cwd":"/work"}),
        Agent::Antigravity,
        None
    )
    .is_err());
}

#[test]
fn printed_hook_configuration_is_fail_open() {
    let dir = tempfile::tempdir().unwrap();
    let printed = pane::run(dir.path(), &["antigravity-config"], &Value::Null);
    assert!(printed.status.success());
    let config: Value = serde_json::from_slice(&printed.stdout).unwrap();
    let hook = &config["lazysh"];
    let commands = [
        &hook["PreInvocation"][0],
        &hook["PostToolUse"][0]["hooks"][0],
        &hook["Stop"][0],
    ];
    assert_eq!(hook["PostToolUse"][0]["matcher"], "*");
    for (handler, expected) in
        commands
            .into_iter()
            .zip([b"{}\n".as_slice(), b"{}\n", b"{\"decision\":\"\"}\n"])
    {
        assert_eq!(handler["type"], "command");
        assert_eq!(handler["timeout"], 5);
        let output = Command::new("/bin/sh")
            .arg("-c")
            .arg(handler["command"].as_str().unwrap())
            .env("PATH", dir.path())
            .stdin(Stdio::null())
            .output()
            .unwrap();
        assert!(output.status.success());
        assert_eq!(output.stdout, expected);
    }
}

fn ingest(dir: &std::path::Path, payload: &Value) {
    let output = pane::run(dir, &["ingest", "--agent", "antigravity"], payload);
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
}

fn sessions(dir: &std::path::Path) -> Vec<Value> {
    let snapshot = pane::run(dir, &["snapshot"], &Value::Null);
    let body: Value = serde_json::from_slice(&snapshot.stdout).unwrap();
    body["sessions"].as_array().unwrap().clone()
}

#[test]
fn hook_ingestion_reaches_snapshot() {
    let dir = tempfile::tempdir().unwrap();
    ingest(dir.path(), &event("PreInvocation", json!({})));
    let session = &sessions(dir.path())[0];
    assert_eq!(session["sessionId"], "conversation-1");
    assert_eq!(session["state"], "working");
}

#[test]
fn the_reported_model_reaches_the_snapshot_and_a_later_hook_replaces_it() {
    let dir = tempfile::tempdir().unwrap();
    for (kind, model) in [
        (
            "PreInvocation",
            json!({"modelName":"gemini-3.6-flash-medium"}),
        ),
        ("PostToolUse", json!({"modelName":"claude-sonnet-4.6"})),
        // No modelName, or one that is not a plain identifier, keeps the last good value and never refuses the report.
        ("PostToolUse", json!({})),
        ("PostToolUse", json!({"modelName":"x\u{1b}[31m"})),
        ("PostToolUse", json!({"modelName":"m".repeat(65)})),
    ] {
        ingest(dir.path(), &event(kind, model));
    }
    let session = &sessions(dir.path())[0];
    assert_eq!(session["model"], "claude-sonnet-4.6");
    assert_eq!(session["eventCount"], 5);
}

#[test]
fn a_session_that_never_reported_a_model_has_none() {
    let dir = tempfile::tempdir().unwrap();
    ingest(dir.path(), &event("PreInvocation", json!({})));
    assert!(sessions(dir.path())[0].get("model").is_none());
}

#[test]
fn recorded_agy_reports_give_the_state_folder_and_model_of_each_turn() {
    // `agy` 1.4.7 through a loopback stand-in model: two prompts with a `/model` change between them, then a tool call.
    let dir = tempfile::tempdir().unwrap();
    let mut shown = Vec::new();
    for line in include_str!("fixtures/model-change/antigravity-1.4.7-hooks.jsonl").lines() {
        let payload: Value = serde_json::from_str(line).unwrap();
        ingest(dir.path(), &payload);
        let session = sessions(dir.path())
            .into_iter()
            .find(|session| session["sessionId"] == payload["conversationId"])
            .unwrap();
        assert_eq!(session["project"], "/work/project");
        shown.push((session["state"].clone(), session["model"].clone()));
    }
    let turn = |model: &str| {
        [
            (json!("working"), json!(model)),
            (json!("done"), json!(model)),
        ]
    };
    let mut expected = [turn("stand-in-a"), turn("stand-in-b")].concat();
    // The tool turn: before the call, after it, before the next model call, and the end.
    expected.extend([
        (json!("working"), json!("stand-in-b")),
        (json!("working"), json!("stand-in-b")),
        (json!("working"), json!("stand-in-b")),
        (json!("done"), json!("stand-in-b")),
    ]);
    assert_eq!(shown, expected);
}
