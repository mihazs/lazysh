//! A sub-agent's permission dialog outlives its parent's turn (#5651). The hook orders replayed here were recorded from
//! Claude Code 2.1.354 and Codex 0.180.0.
use chrono::Utc;
use lazysh_agent::{normalize, Agent, Store};
use serde_json::{json, Value};

const CHILD: &str = "01a2c490-160c-7513-ac56-fa2ef6ccdd78";

fn root(kind: &str) -> Value {
    json!({"hook_event_name":kind,"session_id":"parent","cwd":"/work"})
}
fn child(kind: &str, id: &str) -> Value {
    json!({"hook_event_name":kind,"session_id":"parent","cwd":"/work","agent_id":id,"tool_name":"Write"})
}
/// The result of Claude Code's `Agent` tool in the parent's turn.
fn agent_result(status: &str) -> Value {
    json!({"hook_event_name":"PostToolUse","session_id":"parent","cwd":"/work","tool_name":"Agent",
        "tool_response":{"status":status,"agentId":CHILD}})
}
/// Ingests the reports and returns the row as `state summary waiting`.
fn replay(store: &mut Store, agent: Agent, reports: &[Value]) -> String {
    for report in reports {
        if let Some(event) = normalize(report, agent, None).unwrap() {
            store.ingest(&event, Utc::now()).unwrap();
        }
    }
    row(&serde_json::to_value(store.snapshot(1, Utc::now()).unwrap()).unwrap())
}
fn row(snapshot: &Value) -> String {
    let row = &snapshot["sessions"][0];
    let text = |key: &str| row[key].as_str().unwrap_or("-");
    format!("{} {} {}", text("state"), text("summary"), text("waiting"))
}
/// A background child that waits at its dialog after the parent's turn ended.
fn waiting() -> [Value; 5] {
    [
        root("UserPromptSubmit"),
        agent_result("async_launched"),
        child("PreToolUse", CHILD),
        child("PermissionRequest", CHILD),
        root("Stop"),
    ]
}

#[test]
fn a_child_approval_outlives_the_parent_turn_until_it_is_answered() {
    for agent in [Agent::Claude, Agent::Codex] {
        let directory = tempfile::tempdir().unwrap();
        let mut store = Store::open(directory.path()).unwrap();
        assert_eq!(
            replay(&mut store, agent, &waiting()),
            "needs_attention Write approval"
        );
        // Neither the parent's later tools nor another child's answer this dialog.
        let others = [
            root("PreToolUse"),
            root("PostToolUse"),
            child("PostToolUse", "other"),
            root("Stop"),
        ];
        assert_eq!(
            replay(&mut store, agent, &others),
            "needs_attention Write approval"
        );
        // The approved tool completes: the parent is idle, so the row is finished, and stays so.
        let approved = [child("PostToolUse", CHILD), child("PreToolUse", CHILD)];
        assert_eq!(replay(&mut store, agent, &approved), "done Turn finished -");
    }
}

#[test]
fn a_second_child_dialog_keeps_the_row_waiting() {
    let directory = tempfile::tempdir().unwrap();
    let mut store = Store::open(directory.path()).unwrap();
    replay(&mut store, Agent::Claude, &waiting());
    let second = [
        child("PermissionRequest", "other"),
        child("PostToolUse", CHILD),
    ];
    assert_eq!(
        replay(&mut store, Agent::Claude, &second),
        "needs_attention Write approval"
    );
    assert_eq!(
        replay(&mut store, Agent::Claude, &[child("PostToolUse", "other")]),
        "done Turn finished -"
    );
}

#[test]
fn a_rejected_or_interrupted_child_dialog_still_settles() {
    for (agent, ending, expected) in [
        // Claude Code resumes the parent with the background child's notice.
        (
            Agent::Claude,
            root("UserPromptSubmit"),
            "working Working on your prompt -",
        ),
        // A foreground child's rejection sends no hook of its own: its result does.
        (
            Agent::Claude,
            agent_result("completed"),
            "done Turn finished -",
        ),
        (Agent::Codex, root("Interrupt"), "done Turn interrupted -"),
        (Agent::Codex, root("SessionEnd"), "done Session ended -"),
    ] {
        let directory = tempfile::tempdir().unwrap();
        let mut store = Store::open(directory.path()).unwrap();
        replay(&mut store, agent, &waiting());
        assert_eq!(replay(&mut store, agent, &[ending]), expected);
    }
}

#[test]
fn a_codex_child_dialog_rejected_without_a_hook_settles_from_its_rollout() {
    let directory = tempfile::tempdir().unwrap();
    let state = directory.path().join("state");
    let day = directory.path().join("sessions/2026/12/29");
    std::fs::create_dir_all(&day).unwrap();
    let rollout = day.join(format!("rollout-2026-12-29T22-28-26-{CHILD}.jsonl"));
    let record = |kind: &str| {
        json!({"timestamp":Utc::now().to_rfc3339(),"type":"event_msg","payload":{"type":kind}})
            .to_string()
            + "\n"
    };
    std::fs::write(&rollout, record("task_started")).unwrap();
    replay(&mut Store::open(&state).unwrap(), Agent::Codex, &waiting());
    let snapshot = || {
        let output = std::process::Command::new(env!("CARGO_BIN_EXE_lazysh-agent"))
            .args(["snapshot", "--limit", "1"])
            .env("LAZYSH_STATE_DIR", &state)
            .env("CODEX_HOME", directory.path())
            .env("HOME", directory.path())
            .output()
            .unwrap();
        assert!(output.status.success());
        row(&serde_json::from_slice(&output.stdout).unwrap())
    };
    assert_eq!(snapshot(), "needs_attention Write approval");
    std::fs::write(&rollout, record("task_started") + &record("turn_aborted")).unwrap();
    assert_eq!(snapshot(), "done Turn finished -");
}
