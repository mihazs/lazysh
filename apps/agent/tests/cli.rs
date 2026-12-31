#[path = "support/binary.rs"]
mod binary;
#[path = "support/contention.rs"]
mod contention;
#[cfg(unix)]
#[path = "support/permissions.rs"]
mod permissions;
#[path = "support/process.rs"]
mod process;
#[path = "support/thread_join.rs"]
mod thread_join;
use lazysh_agent::{Agent, SessionState, Store};
use serde_json::{json, Value};
use std::{
    fs,
    path::Path,
    process::{Command, Output},
};
#[path = "support/storage_trace.rs"]
mod storage_trace;

fn run(directory: &Path, args: &[&str], payload: &[u8]) -> Output {
    let _run = contention::shared_run();
    run_traced(directory, args, payload, None, false)
}
fn run_traced(
    directory: &Path,
    args: &[&str],
    payload: &[u8],
    trace: Option<(&storage_trace::StorageTrace, usize)>,
    diagnostics: bool,
) -> Output {
    let program = binary::path();
    let mut command = trace.map_or_else(
        || Command::new(&program),
        |(trace, worker)| trace.command(worker, &program),
    );
    // The full native test process may opt into phase records; ordinary CLI
    // children retain their normal stderr contract. Explicit traces opt in above.
    if diagnostics {
        command.env("LAZYSH_STORAGE_DIAGNOSTICS", "1");
    } else if trace.is_none() {
        command.env_remove("LAZYSH_STORAGE_DIAGNOSTICS");
    }
    process::run(
        command
            .args(args)
            .env("LAZYSH_STATE_DIR", directory)
            // The developer's own running Claude and Codex sessions must not show up as rows.
            .env("CLAUDE_CONFIG_DIR", directory)
            .env("CODEX_HOME", directory)
            .env("COPILOT_HOME", directory)
            .env("TMUX_PANE", "%7")
            .current_dir(directory),
        payload,
    )
}
fn assert_report_snapshot_eq(mut actual: Value, expected: &Value) {
    let mut expected = expected.clone();
    actual.as_object_mut().unwrap().remove("liveAgents");
    expected.as_object_mut().unwrap().remove("liveAgents");
    assert_eq!(actual, expected);
}

fn event(session: &str, state: &str) -> Value {
    json!({"schemaVersion":1,"sessionId":session,"agent":"Test Agent","project":"/work/app","state":state,"summary":"A turn","paneId":"%1"})
}
fn ingest(directory: &Path, kind: &str, payload: &Value) -> Output {
    run(
        directory,
        &["ingest", "--agent", kind],
        &serde_json::to_vec(payload).unwrap(),
    )
}
fn snapshot(directory: &Path, limit: &str) -> Value {
    let output = run(directory, &["snapshot", "--limit", limit], b"");
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    serde_json::from_slice(&output.stdout).unwrap()
}

#[test]
fn journal_cli_pages_owned_observations_without_exposing_prompt_text() {
    let dir = tempfile::tempdir().unwrap();
    let mut first_event = event("session", "needs_attention");
    first_event["summary"] = json!("PRIVATE JOURNAL PROMPT");
    assert!(ingest(dir.path(), "generic", &first_event).status.success());
    let first = run(dir.path(), &["event-journal", "--limit", "1"], b"");
    assert!(first.status.success());
    let first: Value = serde_json::from_slice(&first.stdout).unwrap();
    assert!(!first.to_string().contains("PRIVATE JOURNAL PROMPT"));
    assert_eq!(first["events"].as_array().unwrap().len(), 1);
    let id = first["journalId"].as_str().unwrap();
    let cursor = first["nextAfter"].as_str().unwrap();
    assert!(ingest(dir.path(), "generic", &event("session", "done"))
        .status
        .success());
    let second = run(
        dir.path(),
        &[
            "event-journal",
            "--limit",
            "1",
            "--after",
            cursor,
            "--journal-id",
            id,
        ],
        b"",
    );
    assert!(second.status.success());
    let second: Value = serde_json::from_slice(&second.stdout).unwrap();
    assert_eq!(second["events"][0]["reason"], "completion");
    assert_eq!(second["gap"], false);
    assert!(!run(
        dir.path(),
        &["event-journal", "--after", cursor, "--journal-id", "wrong"],
        b""
    )
    .status
    .success());
}

#[test]
fn distinct_sessions_and_agents_keep_their_latest_state() {
    let dir = tempfile::tempdir().unwrap();
    for (session, state) in [("a", "working"), ("b", "done"), ("a", "needs_attention")] {
        assert!(ingest(dir.path(), "generic", &event(session, state))
            .status
            .success());
    }
    let mut other = event("a", "done");
    other["agent"] = json!("Other Agent");
    assert!(ingest(dir.path(), "generic", &other).status.success());
    let output = snapshot(dir.path(), "10");
    assert_eq!(output["schemaVersion"], 1);
    let sessions = output["sessions"].as_array().unwrap();
    assert_eq!(sessions.len(), 3);
    let first = sessions
        .iter()
        .find(|s| s["sessionId"] == "a" && s["agent"] == "Test Agent")
        .unwrap();
    assert_eq!(first["state"], "needs_attention");
    assert_eq!(first["eventCount"], 2);
    assert_eq!(first["paneId"], "%1");
    assert!(chrono::DateTime::parse_from_rfc3339(first["updatedAt"].as_str().unwrap()).is_ok());
    assert_eq!(
        sessions.iter().find(|s| s["sessionId"] == "b").unwrap()["eventCount"],
        1
    );
}

#[test]
fn claude_discards_prompts_tool_arguments_and_unknown_fields() {
    let dir = tempfile::tempdir().unwrap();
    let output = ingest(
        dir.path(),
        "claude",
        &json!({"hook_event_name":"PreToolUse","session_id":"s1","cwd":"/work","tool_name":"Bash","tool_input":{"command":"SECRET-TOKEN"},"prompt":"PRIVATE-PROMPT"}),
    );
    assert!(output.status.success());
    assert!(output.stdout.is_empty());
    assert!(output.stderr.is_empty());
    let state = snapshot(dir.path(), "50");
    assert_eq!(state["sessions"][0]["paneId"], "%7");
    assert_eq!(state["sessions"][0]["summary"], "Bash");
    for entry in fs::read_dir(dir.path()).unwrap() {
        let bytes = fs::read(entry.unwrap().path()).unwrap();
        assert!(!bytes
            .windows(b"SECRET-TOKEN".len())
            .any(|w| w == b"SECRET-TOKEN"));
        assert!(!bytes
            .windows(b"PRIVATE-PROMPT".len())
            .any(|w| w == b"PRIVATE-PROMPT"));
    }
}

#[test]
fn invalid_events_fail_without_files_or_secret_echo() {
    let dir = tempfile::tempdir().unwrap();
    let mut bad_version = event("a", "done");
    bad_version["schemaVersion"] = json!(true);
    let mut float_version = event("a", "done");
    float_version["schemaVersion"] = json!(1.0);
    for payload in [
        json!([]),
        json!({"password":"SECRET"}),
        event("a", "approved"),
        event("a\ncmd", "done"),
        bad_version,
        float_version,
        event(&"界".repeat(257), "done"),
    ] {
        let output = ingest(dir.path(), "generic", &payload);
        assert_eq!(output.status.code(), Some(1));
        assert!(output.stdout.is_empty());
        assert!(!String::from_utf8_lossy(&output.stderr).contains("SECRET"));
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
    }
    let malformed = run(
        dir.path(),
        &["ingest", "--agent", "generic"],
        b"{SECRET malformed",
    );
    assert_eq!(malformed.status.code(), Some(1));
    assert!(!String::from_utf8_lossy(&malformed.stderr).contains("SECRET"));
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
}

#[test]
fn notifications_distinguish_attention_from_information() {
    let dir = tempfile::tempdir().unwrap();
    for kind in ["auth_success", "unrecognized"] {
        assert!(ingest(dir.path(),"claude",&json!({"hook_event_name":"Notification","notification_type":kind,"session_id":"a","cwd":"/work"})).status.success());
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
    }
    assert!(ingest(dir.path(),"claude",&json!({"hook_event_name":"Notification","notification_type":"permission_prompt","session_id":"a","cwd":"/work"})).status.success());
    assert_eq!(
        snapshot(dir.path(), "50")["sessions"][0]["state"],
        "needs_attention"
    );
}

#[cfg(target_os = "linux")]
#[test]
fn snapshot_includes_and_removes_a_live_agent_process() {
    use std::os::unix::fs::symlink;

    let directory = tempfile::tempdir().unwrap();
    let executable = directory.path().join("codex");
    symlink("/bin/sleep", &executable).unwrap();
    let mut child = Command::new(executable).arg("60").spawn().unwrap();
    let pid = child.id();
    let before = snapshot(directory.path(), "50");
    child.kill().unwrap();
    child.wait().unwrap();
    let after = snapshot(directory.path(), "50");

    let has_process = |value: &Value| {
        value["liveAgents"]["processes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|item| item["pid"] == pid && item["agent"] == "Codex")
    };
    assert_eq!(before["liveAgents"]["status"], "available");
    assert!(has_process(&before));
    assert!(!has_process(&after));
}

#[test]
fn snapshot_caps_rows_and_uses_private_local_storage() {
    let dir = tempfile::tempdir().unwrap();
    // 120 in-process durable commits share the volume like companion runs.
    let writes = contention::shared_run();
    let mut store = Store::open(dir.path()).unwrap();
    for i in 0..120 {
        let normalized =
            lazysh_agent::normalize(&event(&i.to_string(), "done"), Agent::Generic, None)
                .unwrap()
                .unwrap();
        store.ingest(&normalized, chrono::Utc::now()).unwrap();
    }
    drop(store);
    drop(writes);
    assert_eq!(
        snapshot(dir.path(), "100")["sessions"]
            .as_array()
            .unwrap()
            .len(),
        100
    );
    assert_eq!(
        snapshot(dir.path(), "2")["sessions"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    #[cfg(unix)]
    permissions::assert_state_modes(dir.path(), 0o700, 0o600);
}

#[test]
fn snapshot_expires_old_rows_even_without_new_events() {
    let dir = tempfile::tempdir().unwrap();
    {
        // A cold open and a commit are durable flushes like a companion run's.
        let _writes = contention::shared_run();
        let mut store = Store::open(dir.path()).unwrap();
        let normalized = lazysh_agent::normalize(&event("old", "done"), Agent::Generic, None)
            .unwrap()
            .unwrap();
        store
            .ingest(&normalized, chrono::Utc::now() - chrono::TimeDelta::days(8))
            .unwrap();
    }
    assert!(snapshot(dir.path(), "100")["sessions"]
        .as_array()
        .unwrap()
        .is_empty());
}

#[test]
fn codex_hooks_preserve_main_turn_while_subagents_finish() {
    let dir = tempfile::tempdir().unwrap();
    for (kind, state) in [
        ("UserPromptSubmit", "working"),
        ("PermissionRequest", "needs_attention"),
        ("PostToolUse", "working"),
        ("Interrupt", "done"),
        ("Stop", "done"),
        ("SessionEnd", "done"),
    ] {
        let payload = json!({"hook_event_name":kind,"session_id":"parent","cwd":"/work","prompt":"PRIVATE-PROMPT","tool_input":{"token":"SECRET-TOKEN"}});
        let output = ingest(dir.path(), "codex", &payload);
        assert!(output.status.success());
        assert!(output.stdout.is_empty() && output.stderr.is_empty());
        let before = snapshot(dir.path(), "1");
        assert_eq!(before["sessions"][0]["state"], state);
        assert_eq!(before["sessions"][0]["agent"], "Codex");
        for ignored in [
            "SessionStart",
            "SubagentStart",
            "SubagentStop",
            "Notification",
            "PostToolUseFailure",
            "Unknown",
        ] {
            let output = ingest(
                dir.path(),
                "codex",
                &json!({"hook_event_name":ignored,"session_id":"parent","agent_id":"child","cwd":"/work"}),
            );
            assert!(output.status.success());
            assert_report_snapshot_eq(snapshot(dir.path(), "1"), &before);
        }
    }
}

#[test]
fn opencode_native_events_keep_exact_sessions_and_bounded_metadata() {
    let dir = tempfile::tempdir().unwrap();
    for (kind, status, state) in [
        ("session.status", "busy", "working"),
        ("session.status", "retry", "working"),
        ("permission.asked", "", "needs_attention"),
        ("question.asked", "", "needs_attention"),
        ("session.error", "", "needs_attention"),
        ("session.status", "idle", "done"),
        ("session.deleted", "", "done"),
    ] {
        let output = ingest(
            dir.path(),
            "opencode",
            &json!({"type":kind,"directory":"/work","properties":{"sessionID":"ses_owned","status":{"type":status},"metadata":{"secret":"SECRET-TOKEN"},"error":{"message":"PRIVATE-PROMPT"}}}),
        );
        assert!(output.status.success());
        assert!(output.stdout.is_empty() && output.stderr.is_empty());
        let snapshot = snapshot(dir.path(), "1");
        assert_eq!(snapshot["sessions"][0]["sessionId"], "ses_owned");
        assert_eq!(snapshot["sessions"][0]["state"], state);
        assert_eq!(snapshot["sessions"][0]["agent"], "OpenCode");
        assert_eq!(snapshot["sessions"][0]["paneId"], "%7");
        assert!(!snapshot.to_string().contains("SECRET-TOKEN"));
        assert!(!snapshot.to_string().contains("PRIVATE-PROMPT"));
    }
    let before = snapshot(dir.path(), "1");
    for payload in [
        json!({"type":"session.error","properties":{}}),
        json!({"type":"permission.replied"}),
        json!({"type":"session.idle"}),
        json!({"type":"session.status","properties":{"status":{"type":"future"}}}),
    ] {
        assert!(ingest(dir.path(), "opencode", &payload).status.success());
        assert_report_snapshot_eq(snapshot(dir.path(), "1"), &before);
    }
    for bad in [
        json!(""),
        json!("bad\nsession"),
        json!("s".repeat(257)),
        json!(12),
    ] {
        assert!(!ingest(
            dir.path(),
            "opencode",
            &json!({"type":"permission.asked","directory":"/work","properties":{"sessionID":bad}})
        )
        .status
        .success());
        assert_report_snapshot_eq(snapshot(dir.path(), "1"), &before);
    }
}

#[test]
fn native_hook_assets_are_print_only_and_never_change_profiles_or_trust() {
    let dir = tempfile::tempdir().unwrap();
    for command in ["codex-config", "opencode-plugin", "kimi-config"] {
        let output = run(dir.path(), &[command], b"");
        assert!(output.status.success());
        let value: Value = serde_json::from_slice(&output.stdout).unwrap();
        if command == "codex-config" {
            let hooks = value["hooks"].as_object().unwrap();
            assert_eq!(hooks.len(), 7);
            for (kind, value) in hooks {
                assert!(!kind.starts_with("Subagent") && kind != "SessionStart");
                assert_eq!(
                    value[0]["hooks"][0]["command"],
                    "lazysh-agent ingest --agent codex"
                );
                assert_eq!(value[0]["hooks"][0]["timeout"], 3);
            }
        } else if command == "opencode-plugin" {
            assert_eq!(value["filename"], "lazysh.js");
            assert_eq!(value["content"], include_str!("../hooks/opencode.js"));
        } else {
            use sha2::{Digest, Sha256};
            // Byte identity of the existing legacy printer, not a new Kimi Code dialect.
            assert_eq!(
                format!("{:x}", Sha256::digest(&output.stdout)),
                "ab51fa6241aa7d6d6d7fc4408de5e9f47938f969aa75de5684a9c1e8ddb48f6d"
            );
            let help = run(dir.path(), &[command, "--help"], b"");
            assert!(help.status.success());
            let help = String::from_utf8(help.stdout).unwrap();
            for text in [
                "legacy Kimi CLI 1.52",
                "never changes settings",
                "--dialect kimi-code-2.4",
                "reports only approval requests",
            ] {
                assert!(help.contains(text));
            }
        }
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
    }
}

#[test]
fn unscoped_kimi_terminal_hooks_do_not_finish_or_fault_the_parent() {
    let dir = tempfile::tempdir().unwrap();
    let mut observed = Vec::new();
    // Kimi 1.52.0 shares parent session/engine with child souls and omits role from these events.
    for terminal in [
        json!({"hook_event_name":"Stop","session_id":"owned-parent","cwd":"/owned/project","stop_hook_active":false}),
        json!({"hook_event_name":"StopFailure","session_id":"owned-parent","cwd":"/owned/project","error_type":"OwnedChildError","error_message":"PRIVATE-PROMPT"}),
    ] {
        for payload in [
            json!({"hook_event_name":"UserPromptSubmit","session_id":"owned-parent","cwd":"/owned/project","prompt":"parent prompt"}),
            json!({"hook_event_name":"PreToolUse","session_id":"owned-parent","cwd":"/owned/project","tool_name":"Agent"}),
            json!({"hook_event_name":"UserPromptSubmit","session_id":"owned-parent","cwd":"/owned/project","prompt":"child prompt"}),
        ] {
            assert!(ingest(dir.path(), "kimi", &payload).status.success());
        }
        let before = snapshot(dir.path(), "1");
        let output = ingest(dir.path(), "kimi", &terminal);
        assert!(output.status.success() && output.stdout.is_empty() && output.stderr.is_empty());
        let after = snapshot(dir.path(), "1");
        observed.push((
            after["sessions"][0]["state"].as_str().unwrap().to_owned(),
            before == after,
        ));
    }
    assert_eq!(
        observed,
        vec![("working".into(), true), ("working".into(), true)]
    );
}

fn kimi_code_payload(kind: &str, request: &str, agent: Option<&str>) -> Value {
    // The key set of the payloads recorded from Kimi Code 2.4.1, with secret-bearing values to prove none is kept.
    let mut payload = json!({"hook_event_name":kind,"session_id":"owned-session","cwd":"/owned/project","id":request,"turn_id":0,"tool_call_id":"call_1","tool_name":"Bash","tool_input":{"command":"PRIVATE-COMMAND"},"display":{"kind":"generic"},"action":"Run PRIVATE-COMMAND"});
    if let Some(agent) = agent {
        payload["agent_id"] = json!(agent);
    }
    if kind == "PermissionResult" {
        payload["decision"] = json!("approved");
    }
    payload
}
fn kimi_code_rows(dir: &Path) -> Vec<Value> {
    snapshot(dir, "10")["sessions"].as_array().unwrap().clone()
}

#[test]
fn kimi_code_reports_a_root_approval_request_until_every_request_is_answered() {
    let dir = tempfile::tempdir().unwrap();
    let send = |payload: Value| assert!(ingest(dir.path(), "kimi-code", &payload).status.success());
    send(kimi_code_payload(
        "PermissionRequest",
        "approval_a",
        Some("main"),
    ));
    let rows = kimi_code_rows(dir.path());
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["agent"], "Kimi Code");
    assert_eq!(rows[0]["state"], "needs_attention");
    assert_eq!(rows[0]["waiting"], "approval");
    assert_eq!(rows[0]["summary"], "Approval requested");
    assert_eq!(rows[0]["project"], "/owned/project");
    assert_eq!(rows[0]["paneId"], "%7");
    assert!(!snapshot(dir.path(), "10").to_string().contains("PRIVATE"));
    // A second request keeps the report open when the first is answered; the last answer retires it.
    send(kimi_code_payload(
        "PermissionRequest",
        "approval_b",
        Some("main"),
    ));
    // Each request is its own entry in the event journal.
    let journal = Command::new(env!("CARGO_BIN_EXE_lazysh-agent"))
        .env("LAZYSH_STATE_DIR", dir.path())
        .arg("event-journal")
        .output()
        .unwrap();
    let journal: Value = serde_json::from_slice(&journal.stdout).unwrap();
    assert_eq!(journal["events"].as_array().unwrap().len(), 2);
    send(kimi_code_payload(
        "PermissionResult",
        "approval_a",
        Some("main"),
    ));
    assert_eq!(kimi_code_rows(dir.path()).len(), 1);
    send(kimi_code_payload(
        "PermissionResult",
        "approval_b",
        Some("main"),
    ));
    assert!(kimi_code_rows(dir.path()).is_empty());
}

#[test]
fn kimi_code_result_delivered_before_its_request_cannot_reopen_attention() {
    let dir = tempfile::tempdir().unwrap();
    for (kind, request) in [
        ("PermissionResult", "approval_a"),
        ("PermissionRequest", "approval_a"),
    ] {
        assert!(ingest(
            dir.path(),
            "kimi-code",
            &kimi_code_payload(kind, request, Some("main"))
        )
        .status
        .success());
    }
    assert!(kimi_code_rows(dir.path()).is_empty());
    // Another request is a new observation, and the end of its session retires it.
    assert!(ingest(
        dir.path(),
        "kimi-code",
        &kimi_code_payload("PermissionRequest", "approval_b", Some("main"))
    )
    .status
    .success());
    let end = |session: &str| json!({"hook_event_name":"SessionEnd","session_id":session,"cwd":"/owned/project","reason":"exit"});
    assert!(ingest(dir.path(), "kimi-code", &end("another-session"))
        .status
        .success());
    assert_eq!(kimi_code_rows(dir.path()).len(), 1);
    assert!(ingest(dir.path(), "kimi-code", &end("owned-session"))
        .status
        .success());
    assert!(kimi_code_rows(dir.path()).is_empty());
}

#[test]
fn kimi_code_ignores_what_it_cannot_attribute_to_the_root_and_refuses_incomplete_identity() {
    let dir = tempfile::tempdir().unwrap();
    let mut unattributable = vec![
        kimi_code_payload("PermissionRequest", "approval_a", Some("agent-0")),
        kimi_code_payload("PermissionRequest", "approval_a", None),
        kimi_code_payload("PermissionRequest", "approval_a", Some("")),
    ];
    // The recorded events that name no agent: the root and a sub-agent look the same, and `Stop` is not completion.
    for kind in [
        "UserPromptSubmit",
        "TurnStarted",
        "PostToolUse",
        "PostToolUseFailure",
        "Stop",
        "StopFailure",
        "Interrupt",
    ] {
        unattributable.push(json!({"hook_event_name":kind,"session_id":"owned-session","cwd":"/owned/project","turn_id":0}));
    }
    for payload in unattributable {
        assert!(
            ingest(dir.path(), "kimi-code", &payload).status.success(),
            "{payload}"
        );
    }
    assert!(kimi_code_rows(dir.path()).is_empty());
    for missing in ["session_id", "cwd", "id", "tool_call_id", "turn_id"] {
        let mut payload = kimi_code_payload("PermissionRequest", "approval_a", Some("main"));
        payload.as_object_mut().unwrap().remove(missing);
        assert!(
            !ingest(dir.path(), "kimi-code", &payload).status.success(),
            "{missing}"
        );
    }
    assert!(kimi_code_rows(dir.path()).is_empty());
    // A sub-agent's answer never retires the root's open request.
    assert!(ingest(
        dir.path(),
        "kimi-code",
        &kimi_code_payload("PermissionRequest", "approval_a", Some("main"))
    )
    .status
    .success());
    assert!(ingest(
        dir.path(),
        "kimi-code",
        &kimi_code_payload("PermissionResult", "approval_a", Some("agent-0"))
    )
    .status
    .success());
    assert_eq!(kimi_code_rows(dir.path()).len(), 1);
}

#[test]
fn kimi_code_dialect_prints_only_what_kimi_accepts_and_the_default_stays_legacy() {
    let dir = tempfile::tempdir().unwrap();
    let printed = |args: &[&str]| {
        let output = run(dir.path(), args, b"");
        assert!(output.status.success());
        output.stdout
    };
    let modern: Value =
        serde_json::from_slice(&printed(&["kimi-config", "--dialect", "kimi-code-2.4"])).unwrap();
    // Kimi drops the whole hooks section for a field outside event, matcher, command and timeout (1 to 600).
    let config: toml::Table = modern["content"].as_str().unwrap().parse().unwrap();
    let hooks = config["hooks"].as_array().unwrap();
    let events: Vec<_> = hooks
        .iter()
        .map(|hook| hook["event"].as_str().unwrap())
        .collect();
    assert_eq!(
        events,
        ["PermissionRequest", "PermissionResult", "SessionEnd"]
    );
    for hook in hooks {
        let keys: Vec<_> = hook
            .as_table()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        assert_eq!(keys, ["command", "event", "timeout"]);
        assert_eq!(
            hook["command"].as_str(),
            Some("lazysh-agent ingest --agent kimi-code")
        );
        assert!((1..=600).contains(&hook["timeout"].as_integer().unwrap()));
    }
    assert_eq!(
        printed(&["kimi-config", "--dialect", "legacy-1.52"]),
        printed(&["kimi-config"])
    );
    assert!(!run(
        dir.path(),
        &["kimi-config", "--dialect", "kimi-code-2.6"],
        b""
    )
    .status
    .success());
}

#[test]
fn copilot_distinct_children_complete_without_retiring_the_parent() {
    for completion in ["Stop", "SessionEnd"] {
        let dir = tempfile::tempdir().unwrap();
        for id in ["owned-parent", "owned-child"] {
            let mut payload = json!({"hook_event_name":"UserPromptSubmit","session_id":id,"cwd":"/owned/project"});
            if id == "owned-child" {
                payload["agent_id"] = json!(id);
                payload["parent_agent_id"] = json!("owned-parent");
            }
            assert!(ingest(dir.path(), "copilot", &payload).status.success());
        }
        let before = snapshot(dir.path(), "20");
        for (child, parent, session) in [
            (
                json!("owned-child"),
                json!("owned-parent"),
                json!("owned-parent"),
            ),
            (json!("owned-child"), Value::Null, json!("owned-child")),
            (
                json!("owned-child"),
                json!("owned-child"),
                json!("owned-child"),
            ),
            (
                json!({"invalid":"identity"}),
                json!("owned-parent"),
                json!("owned-child"),
            ),
            (json!("owned-child"), json!(" "), json!("owned-child")),
            (
                json!("owned-child"),
                json!("private\nparent"),
                json!("owned-child"),
            ),
            (
                json!("owned-child"),
                json!("x".repeat(257)),
                json!("owned-child"),
            ),
            (
                json!("x".repeat(257)),
                json!("owned-parent"),
                json!("x".repeat(257)),
            ),
        ] {
            let output = ingest(
                dir.path(),
                "copilot",
                &json!({"hook_event_name":completion,"session_id":session,"agent_id":child,"parent_agent_id":parent,"cwd":"/owned/project"}),
            );
            assert!(output.status.success());
            assert!(output.stdout.is_empty() && output.stderr.is_empty());
            assert_report_snapshot_eq(snapshot(dir.path(), "20"), &before);
        }
        assert!(ingest(dir.path(), "copilot", &json!({"hook_event_name":completion,"session_id":"owned-child","agent_id":"owned-child","parent_agent_id":"owned-parent","cwd":"/owned/project","last_assistant_message":"PRIVATE-CHILD-RESPONSE"})).status.success());
        let current = snapshot(dir.path(), "20");
        let rows = current["sessions"].as_array().unwrap();
        assert_eq!(rows.len(), 2);
        for (id, state, count) in [("owned-parent", "working", 1), ("owned-child", "done", 2)] {
            let row = rows.iter().find(|row| row["sessionId"] == id).unwrap();
            assert_eq!(row["state"], state);
            assert_eq!(row["eventCount"], count);
        }
        assert!(!current.to_string().contains("PRIVATE-CHILD-RESPONSE"));
        assert!(ingest(
            dir.path(),
            "copilot",
            &json!({"hook_event_name":"Stop","session_id":"owned-parent","cwd":"/owned/project"})
        )
        .status
        .success());
        let finished = snapshot(dir.path(), "20");
        for row in finished["sessions"].as_array().unwrap() {
            assert_eq!(row["state"], "done");
            assert_eq!(row["eventCount"], 2);
        }
    }
}

#[test]
fn additional_native_agents_report_only_their_actual_lifecycle_contracts() {
    for (agent, name, events, unsupported, attention_type) in [
        (
            "gemini",
            "Gemini CLI",
            vec![
                ("BeforeAgent", "working"),
                ("BeforeTool", "working"),
                ("AfterTool", "working"),
                ("Notification", "needs_attention"),
                ("AfterAgent", "done"),
                ("SessionEnd", "done"),
            ],
            vec![
                "UserPromptSubmit",
                "PreToolUse",
                "PostToolUse",
                "Stop",
                "PermissionRequest",
                "StopFailure",
            ],
            "ToolPermission",
        ),
        (
            "droid",
            "Droid",
            vec![
                ("UserPromptSubmit", "working"),
                ("PreToolUse", "working"),
                ("PostToolUse", "working"),
                ("Notification", "needs_attention"),
                ("Stop", "done"),
                ("SessionEnd", "done"),
            ],
            vec![
                "BeforeAgent",
                "BeforeTool",
                "AfterTool",
                "AfterAgent",
                "PermissionRequest",
                "PostToolUseFailure",
                "StopFailure",
            ],
            "permission_prompt",
        ),
        (
            "kimi",
            "Kimi CLI",
            vec![
                ("UserPromptSubmit", "working"),
                ("PreToolUse", "working"),
                ("PostToolUse", "working"),
                ("PostToolUseFailure", "working"),
                ("Notification", "needs_attention"),
                ("SessionEnd", "done"),
            ],
            vec![
                "BeforeAgent",
                "BeforeTool",
                "AfterTool",
                "AfterAgent",
                "PermissionRequest",
                "Stop",
                "StopFailure",
            ],
            "permission_prompt",
        ),
        (
            "copilot",
            "GitHub Copilot CLI",
            vec![
                ("UserPromptSubmit", "working"),
                ("PostToolUse", "working"),
                ("PostToolUseFailure", "working"),
                ("Notification", "needs_attention"),
                ("Stop", "done"),
                ("SessionEnd", "done"),
            ],
            vec![
                "BeforeAgent",
                "BeforeTool",
                "AfterTool",
                "AfterAgent",
                "PreToolUse",
                "PermissionRequest",
                "StopFailure",
            ],
            "permission_prompt",
        ),
    ] {
        let dir = tempfile::tempdir().unwrap();
        for (index, (kind, state)) in events.iter().enumerate() {
            let mut payload = json!({"hook_event_name":kind,"session_id":"owned-main","cwd":"/owned/project","notification_type":attention_type,"response":"PRIVATE-PROMPT","prompt_response":"PRIVATE-PROMPT","body":"PRIVATE-PROMPT","tool_input":{"token":"SECRET-TOKEN"},"error_message":"SECRET-TOKEN"});
            if agent == "copilot" && *kind == "Notification" {
                payload.as_object_mut().unwrap().remove("session_id");
                payload["sessionId"] = json!("owned-main");
            }
            let output = ingest(dir.path(), agent, &payload);
            assert!(output.status.success(), "{agent}/{kind}");
            assert!(output.stdout.is_empty() && output.stderr.is_empty());
            let row = &snapshot(dir.path(), "1")["sessions"][0];
            assert_eq!(row["sessionId"], "owned-main");
            assert_eq!(row["agent"], name);
            assert_eq!(row["project"], "/owned/project");
            assert_eq!(row["paneId"], "%7");
            assert_eq!(row["state"], *state);
            assert_eq!(row["eventCount"], index + 1);
            let before = snapshot(dir.path(), "1");
            for ignored in unsupported.iter().copied().chain([
                "SessionStart",
                "SubagentStart",
                "SubagentStop",
                "PreCompact",
                "Unknown",
            ]) {
                let output = ingest(
                    dir.path(),
                    agent,
                    &json!({"hook_event_name":ignored,"session_id":"owned-main","agent_id":"owned-child","cwd":"/owned/project","response":"PRIVATE-PROMPT"}),
                );
                assert!(output.status.success());
                assert_report_snapshot_eq(snapshot(dir.path(), "1"), &before);
            }
            let output = ingest(
                dir.path(),
                agent,
                &json!({"hook_event_name":"Notification","session_id":"owned-main","cwd":"/owned/project","notification_type":"auth_success","message":"PRIVATE-PROMPT"}),
            );
            assert!(output.status.success());
            assert_report_snapshot_eq(snapshot(dir.path(), "1"), &before);
        }
        if agent == "copilot" {
            let before = snapshot(dir.path(), "1");
            for kind in ["Stop", "SessionEnd"] {
                assert!(ingest(dir.path(), agent, &json!({"hook_event_name":kind,"session_id":"owned-main","agent_id":"owned-child","parent_agent_id":"owned-parent","cwd":"/owned/project"})).status.success());
                assert_report_snapshot_eq(snapshot(dir.path(), "1"), &before);
            }
            for kind in [
                "agent_completed",
                "agent_idle",
                "shell_completed",
                "shell_detached_completed",
            ] {
                assert!(ingest(dir.path(), agent, &json!({"hook_event_name":"Notification","sessionId":"owned-main","cwd":"/owned/project","notification_type":kind})).status.success());
                assert_report_snapshot_eq(snapshot(dir.path(), "1"), &before);
            }
            assert!(!ingest(dir.path(), agent, &json!({"hook_event_name":"Notification","session_id":"wrong-snake-field","cwd":"/owned/project","notification_type":"permission_prompt"})).status.success());
            assert_report_snapshot_eq(snapshot(dir.path(), "1"), &before);
            assert!(ingest(dir.path(), agent, &json!({"hook_event_name":"Notification","sessionId":"owned-main","session_id":"ignored-wrong-field","cwd":"/owned/project","notification_type":"elicitation_dialog"})).status.success());
            let row = &snapshot(dir.path(), "1")["sessions"][0];
            assert_eq!(row["sessionId"], "owned-main");
            assert_eq!(row["state"], "needs_attention");
        }
        for entry in fs::read_dir(dir.path()).unwrap() {
            let bytes = fs::read(entry.unwrap().path()).unwrap();
            for secret in [b"SECRET-TOKEN".as_slice(), b"PRIVATE-PROMPT"] {
                assert!(!bytes.windows(secret.len()).any(|window| window == secret));
            }
        }
        let before = snapshot(dir.path(), "1");
        let kind = events[0].0;
        for invalid in [
            json!(""),
            json!(12),
            json!("id\ncontrol"),
            json!("s".repeat(257)),
        ] {
            let output = ingest(
                dir.path(),
                agent,
                &json!({"hook_event_name":kind,"session_id":invalid,"cwd":"/owned/project"}),
            );
            assert!(!output.status.success());
            assert_report_snapshot_eq(snapshot(dir.path(), "1"), &before);
        }
    }
}

#[test]
fn config_is_print_only_and_contains_supported_hooks() {
    let dir = tempfile::tempdir().unwrap();
    let output = run(dir.path(), &["claude-config"], b"");
    assert!(output.status.success());
    assert!(output.stderr.is_empty());
    let config: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(config["hooks"]["Stop"][0]["hooks"][0]["type"], "command");
    assert_eq!(
        config["hooks"]["Stop"][0]["hooks"][0]["command"],
        "lazysh-agent ingest --agent claude"
    );
    assert_eq!(config["hooks"].as_object().unwrap().len(), 8);
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
}

#[test]
fn concurrent_hooks_preserve_every_event() {
    let burst = contention::exclusive_burst();
    let trace = storage_trace::StorageTrace::from_env();
    let dir = tempfile::tempdir().unwrap();
    let epoch = std::time::Instant::now();
    let workers = std::thread::scope(|scope| {
        let workers = (0..16)
            .map(|worker| {
                let trace = trace.as_ref();
                let directory = dir.path();
                scope.spawn(move || {
                    let started = std::time::Instant::now();
                    let output = run_traced(
                        directory,
                        &["ingest", "--agent", "generic"],
                        &serde_json::to_vec(&event("same", "working")).unwrap(),
                        trace.map(|trace| (trace, worker)),
                        std::env::var_os("LAZYSH_STORAGE_DIAGNOSTICS")
                            .is_some_and(|value| value == "1"),
                    );
                    (output, (started.duration_since(epoch), started.elapsed()))
                })
            })
            .collect::<Vec<_>>();
        thread_join::join_workers(workers)
    });
    drop(burst);
    let (outputs, timings): (Vec<_>, Vec<_>) = workers.into_iter().unzip();
    if outputs.iter().any(|output| !output.status.success()) {
        storage_trace::concurrent_workers(&outputs, &timings);
    }
    // Retain evidence from this exact failing case before its unchanged gates.
    if let Some(trace) = trace {
        trace
            .export(&outputs)
            .expect("export owned storage trace excerpts");
    }
    for output in &outputs {
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
    let output = snapshot(dir.path(), "50");
    let sessions = output["sessions"].as_array().unwrap();
    if sessions.len() != 1
        || sessions
            .first()
            .is_none_or(|session| session["eventCount"] != 16)
    {
        storage_trace::concurrent_workers(&outputs, &timings);
    }
    assert_eq!(sessions.len(), 1);
    assert_eq!(sessions[0]["eventCount"], 16);
}

fn close_test_writer(writer: rusqlite::Connection) {
    let _flush = contention::shared_run();
    writer.execute_batch("ROLLBACK").unwrap();
    // Closing the last SQLite connection can checkpoint the WAL.
    writer.close().unwrap();
}

#[test]
fn opening_another_store_preserves_an_existing_sqlite_writer_lock() {
    let dir = tempfile::tempdir().unwrap();
    let open = || {
        let _writes = contention::shared_run();
        drop(Store::open(dir.path()).unwrap());
    };
    open();
    let writer = rusqlite::Connection::open(dir.path().join("events.sqlite3")).unwrap();
    // A RESERVED writer permits schema reads from another connection, but no
    // other process may start a write until this transaction ends.
    writer.execute_batch("BEGIN IMMEDIATE").unwrap();
    open();
    let output = ingest(dir.path(), "generic", &event("blocked", "working"));
    close_test_writer(writer);
    assert!(
        !output.status.success(),
        "opening another Store released a live SQLite writer's OS lock"
    );
    storage_trace::assert_child_storage_error(&output, 5);
    assert_eq!(
        String::from_utf8(output.stderr).unwrap(),
        "lazysh-agent: StorageError: operation failed (sqlite_code=5)\n"
    );
    assert!(snapshot(dir.path(), "50")["sessions"]
        .as_array()
        .unwrap()
        .is_empty());
}

#[test]
fn simultaneous_initialization_and_ingest_preserve_every_event() {
    let _burst = contention::exclusive_burst();
    for round in 0..4 {
        let (workers, stored) = contention::rerun_while_slowed(
            || {
                // A slow-flush episode can start between rounds, so each round checks its premise.
                contention::await_quiet_volume();
                let dir = tempfile::tempdir().unwrap();
                let barrier = std::sync::Barrier::new(16);
                let normalized =
                    lazysh_agent::normalize(&event("same", "working"), Agent::Generic, None)
                        .unwrap()
                        .unwrap();
                // Reference the round's spawn epoch without adding a barrier participant.
                let epoch = std::time::Instant::now();
                let workers = std::thread::scope(|scope| {
                    let workers =
                        ContendedWorker::spawn(scope, &barrier, dir.path(), &normalized, epoch);
                    thread_join::join_workers(workers)
                });
                (workers, stored_events(dir.path()))
            },
            |(workers, stored)| refused_by_a_slow_volume(workers, *stored),
        );
        if workers.iter().any(|worker| worker.result.is_err()) {
            storage_trace::initialization_workers(round, &workers);
        }
        for worker in &workers {
            worker.result.as_ref().expect(if worker.stage == "open" {
                "concurrent Store::open"
            } else {
                "concurrent ingest"
            });
        }
        if stored != 16 {
            storage_trace::initialization_workers(round, &workers);
        }
        assert_eq!(stored, 16);
    }
}

#[cfg(feature = "storage-observation")]
#[test]
fn bootstrap_observation_tracks_real_store_per_thread() {
    // Two concurrent initializations share one three-second bootstrap budget.
    let _burst = contention::exclusive_burst();
    let enabled = std::env::var_os("LAZYSH_BOOTSTRAP_OBSERVATION").as_deref()
        == Some(std::ffi::OsStr::new("1"));
    let dir = tempfile::tempdir().unwrap();
    std::thread::scope(|scope| {
        let workers = (0..2)
            .map(|_| {
                let path = dir.path();
                scope.spawn(move || {
                    drop(Store::open(path).unwrap());
                    let marks = lazysh_agent::take_bootstrap_observation();
                    assert_eq!(marks.is_some(), enabled);
                    if let Some(marks) = marks {
                        assert!(marks.iter().all(Option::is_some));
                        assert!(marks.windows(2).all(|pair| pair[0] <= pair[1]));
                        assert!(lazysh_agent::take_bootstrap_observation().is_none());
                    }
                })
            })
            .collect::<Vec<_>>();
        for worker in workers {
            worker.join().unwrap();
        }
    });
    assert!(lazysh_agent::take_bootstrap_observation().is_none());
}

#[derive(Debug)]
struct ContendedWorker {
    bootstrap_marks: Option<[Option<u64>; 7]>,
    started_after: std::time::Duration,
    open_elapsed: std::time::Duration,
    total_elapsed: std::time::Duration,
    stage: &'static str,
    result: lazysh_agent::Result<()>,
}

impl ContendedWorker {
    fn spawn<'scope>(
        scope: &'scope std::thread::Scope<'scope, '_>,
        barrier: &'scope std::sync::Barrier,
        directory: &'scope Path,
        normalized: &'scope lazysh_agent::Event,
        epoch: std::time::Instant,
    ) -> Vec<std::thread::ScopedJoinHandle<'scope, Self>> {
        (0..16)
            .map(|_| {
                scope.spawn(move || {
                    barrier.wait();
                    Self::ingest(directory, normalized, epoch)
                })
            })
            .collect()
    }
    fn ingest(
        directory: &Path,
        normalized: &lazysh_agent::Event,
        epoch: std::time::Instant,
    ) -> Self {
        let started = std::time::Instant::now();
        let started_after = started.duration_since(epoch);
        let opened = Store::open(directory);
        let open_elapsed = started.elapsed();
        #[cfg(feature = "storage-observation")]
        let bootstrap_marks = lazysh_agent::take_bootstrap_observation();
        #[cfg(not(feature = "storage-observation"))]
        let bootstrap_marks = None;
        let (stage, result) = match opened {
            Ok(mut store) => match store.ingest(normalized, chrono::Utc::now()) {
                Ok(()) => ("complete", Ok(())),
                Err(error) => ("ingest", Err(error)),
            },
            Err(error) => ("open", Err(error)),
        };
        ContendedWorker {
            bootstrap_marks,
            started_after,
            open_elapsed,
            total_elapsed: started.elapsed(),
            stage,
            result,
        }
    }
}

fn stored_events(directory: &Path) -> u64 {
    Store::open(directory)
        .unwrap()
        .snapshot(50, chrono::Utc::now())
        .unwrap()
        .sessions
        .first()
        .map_or(0, |session| session.event_count)
}

/// Every refusal is SQLITE_BUSY and the writers that did commit were too slow for the burst's premise.
fn refused_by_a_slow_volume(workers: &[ContendedWorker], stored: u64) -> bool {
    // A rerun must not hide a lost commit.
    let committed = workers.iter().filter(|worker| worker.result.is_ok());
    assert_eq!(stored, committed.count() as u64, "{workers:#?}");
    let mut refusals = workers
        .iter()
        .filter_map(|worker| worker.result.as_ref().err())
        .peekable();
    refusals.peek().is_some()
        && refusals.all(|error| {
            matches!(error, lazysh_agent::Error::Storage(rusqlite::Error::SqliteFailure(code, _)) if code.extended_code == 5)
        })
        && contention::commits_slowed(
            workers
                .iter()
                .filter(|worker| worker.result.is_ok())
                .map(|worker| worker.started_after + worker.total_elapsed)
                .collect(),
        )
}

fn exclusive_store() -> (tempfile::TempDir, rusqlite::Connection) {
    let dir = tempfile::tempdir().unwrap();
    drop(Store::open(dir.path()).unwrap());
    let blocker = rusqlite::Connection::open(dir.path().join("events.sqlite3")).unwrap();
    blocker.execute_batch("BEGIN EXCLUSIVE").unwrap();
    (dir, blocker)
}
fn contended_ingests(
    hold: std::time::Duration,
) -> (Vec<ContendedWorker>, std::time::Duration, u64) {
    let _burst = contention::exclusive_burst();
    let (dir, blocker) = exclusive_store();
    let barrier = std::sync::Barrier::new(17);
    let normalized = lazysh_agent::normalize(&event("same", "working"), Agent::Generic, None)
        .unwrap()
        .unwrap();
    let epoch = std::time::Instant::now();
    let (workers, actual_hold) = std::thread::scope(|scope| {
        let workers = ContendedWorker::spawn(scope, &barrier, dir.path(), &normalized, epoch);
        barrier.wait();
        let hold_started = std::time::Instant::now();
        std::thread::sleep(hold);
        blocker.execute_batch("ROLLBACK").unwrap();
        let actual_hold = hold_started.elapsed();
        (thread_join::join_workers(workers), actual_hold)
    });
    (workers, actual_hold, stored_events(dir.path()))
}

#[test]
fn concurrent_ingest_recovers_after_a_transient_database_lock() {
    // Leave ample budget for all writers, scheduling and durable filesystem I/O.
    let (workers, actual_hold, stored) = contention::rerun_while_slowed(
        || contended_ingests(std::time::Duration::from_millis(250)),
        |(workers, _, stored)| refused_by_a_slow_volume(workers, *stored),
    );
    if workers.iter().any(|worker| worker.result.is_err()) || stored != 16 {
        storage_trace::transient_workers(actual_hold, &workers);
    }
    assert!(
        workers.iter().all(|worker| worker.result.is_ok()),
        "actual_hold={actual_hold:?}, workers={workers:#?}"
    );
    assert_eq!(
        stored, 16,
        "actual_hold={actual_hold:?}, workers={workers:#?}"
    );
}

#[test]
fn near_deadline_contention_counts_every_success_and_fails_explicitly() {
    // This stress case deliberately leaves little wait budget. Recovery of all
    // workers is not promised; successful commits must still never be lost.
    let (workers, actual_hold, stored) = contended_ingests(std::time::Duration::from_millis(2700));
    eprintln!("actual_hold={actual_hold:?}, workers={workers:#?}");
    let mut successes = 0;
    for worker in &workers {
        assert!(
            worker.started_after < std::time::Duration::from_secs(7),
            "{worker:?}"
        );
        assert!(worker.open_elapsed <= worker.total_elapsed, "{worker:?}");
        assert!(
            worker.total_elapsed < std::time::Duration::from_secs(7),
            "{worker:?}"
        );
        match &worker.result {
            Ok(()) => {
                assert_eq!(worker.stage, "complete");
                successes += 1;
            }
            Err(lazysh_agent::Error::Storage(rusqlite::Error::SqliteFailure(code, _))) => {
                assert_eq!(code.extended_code, 5, "{worker:?}");
                // Catch immediate non-retryable upgrades separately from budget exhaustion.
                let failed_stage_elapsed = match worker.stage {
                    "open" => worker.open_elapsed,
                    "ingest" => worker.total_elapsed.saturating_sub(worker.open_elapsed),
                    _ => panic!("unexpected failed stage: {worker:?}"),
                };
                assert!(
                    failed_stage_elapsed >= std::time::Duration::from_secs(2),
                    "early busy failure: {worker:?}"
                );
            }
            Err(error) => panic!("unexpected contention failure: {error:?}, worker={worker:?}"),
        }
    }
    assert_eq!(
        stored, successes,
        "actual_hold={actual_hold:?}, workers={workers:#?}"
    );
}

#[cfg(target_os = "linux")]
#[test]
#[ignore = "runs two copies of this whole test binary beside a simulated slow durable volume"]
fn contention_cases_keep_their_budget_beside_slow_shared_flushes() {
    // Two copies of this binary run at once, as parallel checkouts' suites do,
    // each with every other case in parallel as in a hosted owner run. Every
    // durable flush takes 50 ms and queues behind every other flush from both
    // processes. Bursts of sixteen writers fit their unchanged budget only
    // when they run alone on the volume, so the gate must span processes.
    let directory = tempfile::tempdir().unwrap();
    let library = directory.path().join("slow_flush.so");
    let compiler = std::env::var_os("CC").unwrap_or_else(|| "cc".into());
    let built = Command::new(compiler)
        .args(["-shared", "-fPIC", "-O2", "-o"])
        .arg(&library)
        .arg(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests/support/slow_flush.c"
        ))
        .arg("-ldl")
        .status()
        .expect("build the slow flush simulation");
    assert!(built.success());
    let nested = || {
        let mut command = Command::new(std::env::current_exe().unwrap());
        command
            .env("LD_PRELOAD", &library)
            .env("LAZYSH_TEST_SLOW_FLUSH_MS", "50")
            .env(
                "LAZYSH_TEST_SLOW_FLUSH_LOCK",
                directory.path().join("volume.lock"),
            )
            // Both copies share one private temporary directory, and with it
            // the gate, apart from other suites on this machine.
            .env("TMPDIR", directory.path())
            .env_remove("LAZYSH_STORAGE_DIAGNOSTICS")
            .env_remove("LAZYSH_TEST_STORAGE_TRACE_DIR")
            .env_remove("LAZYSH_TEST_FLUSH_GATE_PATH");
        command
    };
    // A parallel case holding the gate would hide another case's escaped flush,
    // and one ungated case is enough to starve a burst past its budget (#3267).
    // Run every case alone first, without the delay: only the gate is checked.
    let serial = nested()
        .arg("--test-threads=1")
        .env_remove("LAZYSH_TEST_SLOW_FLUSH_MS")
        .env(
            "LAZYSH_TEST_FLUSH_GATE_PATH",
            directory.path().join("lazysh-agent-test-volume.lock"),
        )
        .output()
        .unwrap();
    assert!(
        serial.status.success(),
        "{}\n{}",
        String::from_utf8_lossy(&serial.stdout),
        String::from_utf8_lossy(&serial.stderr)
    );
    let copy = || nested().arg("--test-threads=4").output().unwrap();
    let outputs = std::thread::scope(|scope| {
        let copies = [scope.spawn(copy), scope.spawn(copy)];
        copies.map(|copy| copy.join().unwrap())
    });
    for output in outputs {
        let report = String::from_utf8_lossy(&output.stdout);
        let summary = report
            .lines()
            .filter(|line| line.ends_with("FAILED") || line.starts_with("test result:"))
            .collect::<Vec<_>>();
        // The inner panic messages say which writer failed and why; the summary alone does not.
        let failures = report
            .split_once("\nfailures:\n")
            .map_or("", |(_, details)| details.get(..4000).unwrap_or(details));
        assert!(
            output.status.success(),
            "{summary:#?}\n{failures}\n{}",
            storage_trace::initialization_report(&output.stderr).unwrap_or_default()
        );
    }
}

#[test]
fn sustained_storage_contention_is_bounded_and_reports_only_the_sqlite_code() {
    let (dir, blocker) = {
        let _open = contention::shared_run();
        exclusive_store()
    };
    let started = std::time::Instant::now();
    let output = ingest(
        dir.path(),
        "generic",
        &event("private-session-marker", "working"),
    );
    assert!(!output.status.success());
    assert!(started.elapsed() < std::time::Duration::from_secs(5));
    assert!(output.stdout.is_empty());
    assert_eq!(
        String::from_utf8(output.stderr).unwrap(),
        "lazysh-agent: StorageError: operation failed (sqlite_code=5)\n"
    );
    close_test_writer(blocker);
    assert!(snapshot(dir.path(), "50")["sessions"]
        .as_array()
        .unwrap()
        .is_empty());
}

#[test]
fn oversized_stdin_fails_before_opening_storage() {
    let dir = tempfile::tempdir().unwrap();
    let mut payload = event("a", "working");
    // Past the hook bound (`MAX_HOOK_INPUT`, 32 MiB); a 300 KiB tool result is accepted since #2912.
    payload["unused"] = json!("x".repeat(32 * 1024 * 1024));
    let output = ingest(dir.path(), "generic", &payload);
    assert_eq!(output.status.code(), Some(1));
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
}

#[test]
fn invalid_snapshot_limits_fail_before_creating_storage() {
    let dir = tempfile::tempdir().unwrap();
    for limit in ["0", "101", "-1", "true"] {
        let output = run(dir.path(), &["snapshot", "--limit", limit], b"");
        assert!(!output.status.success());
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
    }
}

#[test]
fn lifecycle_events_update_status_without_executing_actions() {
    let dir = tempfile::tempdir().unwrap();
    for (kind, state) in [
        ("UserPromptSubmit", SessionState::Working),
        ("PermissionRequest", SessionState::NeedsAttention),
        ("Stop", SessionState::Done),
        ("SessionEnd", SessionState::Done),
    ] {
        let output = ingest(
            dir.path(),
            "claude",
            &json!({"hook_event_name":kind,"session_id":"a","cwd":"/work"}),
        );
        assert!(output.status.success());
        let summary: lazysh_agent::Snapshot =
            serde_json::from_value(snapshot(dir.path(), "1")).unwrap();
        assert_eq!(summary.sessions[0].event.state, state);
    }
    assert_eq!(
        fs::read_dir(dir.path())
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| !matches!(
                e.file_name().to_str(),
                Some(
                    "events.sqlite3"
                        | "events.sqlite3-init-lock"
                        | "events.sqlite3-wal"
                        | "events.sqlite3-shm"
                )
            ))
            .count(),
        0
    );
}

#[cfg(unix)]
#[test]
fn refuses_state_symlinks_and_database_links_without_changing_the_target() {
    use std::os::unix::fs::symlink;
    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join("target");
    fs::create_dir(&target).unwrap();
    let link = dir.path().join("linked");
    symlink(&target, &link).unwrap();
    assert!(Store::open(&link).is_err());
    assert_eq!(fs::read_dir(&target).unwrap().count(), 0);
    let storage = dir.path().join("state");
    fs::create_dir(&storage).unwrap();
    let victim = dir.path().join("victim");
    fs::write(&victim, b"untouched").unwrap();
    let db = storage.join("events.sqlite3");
    symlink(&victim, &db).unwrap();
    assert!(Store::open(&storage).is_err());
    assert_eq!(fs::read(&victim).unwrap(), b"untouched");
    fs::remove_file(&db).unwrap();
    fs::hard_link(&victim, &db).unwrap();
    assert!(Store::open(&storage).is_err());
    assert_eq!(fs::read(&victim).unwrap(), b"untouched");
}

#[test]
fn cursor_observers_keep_conversation_identity_and_ignore_permission_and_child_hooks() {
    let dir = tempfile::tempdir().unwrap();
    let mut payload = json!({"hook_event_name":"beforeSubmitPrompt","conversation_id":"conv-owned","generation_id":"turn-one","workspace_roots":["/project/one","/project/two"],"response":"PRIVATE_CURSOR","tool_input":{"secret":"PRIVATE_CURSOR"}});
    for (kind, status, state) in [
        ("beforeSubmitPrompt", "", "working"),
        ("postToolUseFailure", "", "working"),
        ("stop", "completed", "done"),
        ("stop", "error", "needs_attention"),
        ("stop", "aborted", "done"),
    ] {
        payload["hook_event_name"] = json!(kind);
        payload["status"] = json!(status);
        payload["generation_id"] = json!(format!("turn-{status}"));
        let output = ingest(dir.path(), "cursor", &payload);
        assert!(output.status.success());
        assert!(output.stdout.is_empty());
        let observed = snapshot(dir.path(), "10");
        assert_eq!(observed["sessions"].as_array().unwrap().len(), 1);
        assert_eq!(observed["sessions"][0]["sessionId"], "conv-owned");
        assert_eq!(
            observed["sessions"][0]["project"],
            "Cursor (2 workspace roots)"
        );
        assert_eq!(observed["sessions"][0]["state"], state);
        assert!(!observed.to_string().contains("PRIVATE_CURSOR"));
    }
    let before = snapshot(dir.path(), "10");
    for kind in [
        "subagentStop",
        "beforeShellExecution",
        "beforeMCPExecution",
        "preToolUse",
        "workspaceOpen",
    ] {
        payload["hook_event_name"] = json!(kind);
        assert!(ingest(dir.path(), "cursor", &payload).status.success());
    }
    assert_report_snapshot_eq(snapshot(dir.path(), "10"), &before);
    payload["hook_event_name"] = json!("postToolUse");
    payload["cwd"] = json!("/actual/tool/project");
    assert!(ingest(dir.path(), "cursor", &payload).status.success());
    assert_eq!(
        snapshot(dir.path(), "10")["sessions"][0]["project"],
        "/actual/tool/project"
    );
    payload["cwd"] = Value::Null;
    payload["workspace_roots"] = json!([]);
    assert!(ingest(dir.path(), "cursor", &payload).status.success());
    assert_eq!(
        snapshot(dir.path(), "10")["sessions"][0]["project"],
        "Cursor (no workspace)"
    );
    for (field, value) in [
        ("conversation_id", json!("x".repeat(257))),
        ("workspace_roots", json!(["/valid", 123])),
        ("cwd", json!(false)),
    ] {
        let mut malformed = payload.clone();
        malformed[field] = value;
        assert!(!ingest(dir.path(), "cursor", &malformed).status.success());
    }
}

#[test]
fn amp_native_state_projection_requires_exact_version_and_bounded_identity() {
    let dir = tempfile::tempdir().unwrap();
    let mut payload = json!({"schemaVersion":1,"threadId":"amp-owned","directory":"/amp/project","state":"running","messages":["PRIVATE_AMP"]});
    for (state, expected) in [
        ("running", "working"),
        ("awaiting-approval", "needs_attention"),
        ("idle", "done"),
        ("error", "needs_attention"),
    ] {
        payload["state"] = json!(state);
        let output = ingest(dir.path(), "amp", &payload);
        assert!(output.status.success());
        assert!(output.stdout.is_empty());
        let observed = snapshot(dir.path(), "10");
        assert_eq!(observed["sessions"][0]["state"], expected);
        assert_eq!(observed["sessions"][0]["agent"], "Amp");
        assert!(!observed.to_string().contains("PRIVATE_AMP"));
    }
    let before = snapshot(dir.path(), "10");
    payload["state"] = json!("unknown");
    assert!(ingest(dir.path(), "amp", &payload).status.success());
    assert_report_snapshot_eq(snapshot(dir.path(), "10"), &before);
    payload["state"] = json!("running");
    for (field, value) in [
        ("schemaVersion", json!(2)),
        ("threadId", json!("x".repeat(257))),
        ("directory", json!("/x\nsecret")),
    ] {
        let mut malformed = payload.clone();
        malformed[field] = value;
        assert!(!ingest(dir.path(), "amp", &malformed).status.success());
    }
}

#[test]
#[cfg(unix)]
fn aider_native_callback_records_only_health_without_reading_stdin_or_changing_sessions() {
    use std::process::Stdio;
    let dir = tempfile::tempdir().unwrap();
    assert!(
        ingest(dir.path(), "generic", &event("existing-parent", "working"))
            .status
            .success()
    );
    let before = snapshot(dir.path(), "10");
    let read_health = || {
        let output = run(dir.path(), &["aider-hook-status"], b"");
        assert!(output.status.success());
        serde_json::from_slice::<Value>(&output.stdout).unwrap()
    };
    assert_eq!(read_health()["callbackCount"], 0);
    assert_eq!(read_health()["lastObservedAt"], Value::Null);
    // Aider v0.86.0 io.py invokes the configured command through a shell with
    // capture_output=True, no arguments, stdin payload or identity environment.
    let writes = contention::shared_run();
    let output = Command::new("sh")
        .args([
            "-c",
            "exec \"$1\" aider-notification",
            "aider-native-notification",
        ])
        .arg(binary::path())
        .env("LAZYSH_STATE_DIR", dir.path())
        .output()
        .unwrap();
    assert!(output.status.success());
    assert!(output.stdout.is_empty());
    assert!(output.stderr.is_empty());
    let mut child = Command::new(binary::path())
        .arg("aider-notification")
        .env("LAZYSH_STATE_DIR", dir.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let held_stdin = child.stdin.take().unwrap();
    let started = std::time::Instant::now();
    loop {
        if let Some(status) = child.try_wait().unwrap() {
            assert!(status.success());
            break;
        }
        if started.elapsed() > std::time::Duration::from_secs(5) {
            child.kill().unwrap();
            panic!("notification unexpectedly waited for stdin");
        }
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
    drop(held_stdin);
    drop(writes);
    let health = read_health();
    assert_eq!(health["callbackCount"], 2);
    assert_eq!(health["sessionAttribution"], "unavailable");
    assert_eq!(health["lifecycleStates"], json!([]));
    assert!(
        chrono::DateTime::parse_from_rfc3339(health["lastObservedAt"].as_str().unwrap()).is_ok()
    );
    assert_report_snapshot_eq(snapshot(dir.path(), "10"), &before);
    assert_eq!(health.as_object().unwrap().len(), 7);
}

#[test]
fn hook_previews_label_their_dialect_and_platform_binding_without_creating_state() {
    let directory = tempfile::tempdir().unwrap();
    for (agent, dialect) in [
        ("claude", "posix-shell"),
        ("codex", "posix-shell"),
        ("gemini", "posix-shell"),
        ("cursor", "posix-shell"),
        ("opencode", "bun-javascript"),
        ("copilot", "shell-free-exec"),
        ("amp", "amp-javascript"),
        ("grok", "posix-shell"),
    ] {
        let output = run(
            directory.path(),
            &["hooks", "preview", "--agent", agent],
            b"",
        );
        assert!(output.status.success());
        let preview: Value = serde_json::from_slice(&output.stdout).unwrap();
        assert_eq!(preview["agent"], agent);
        // A Windows host renders the Windows form (template version 2), not a POSIX line.
        let windows_dialect = match agent {
            "claude" => "shell-free-exec",
            "codex" | "cursor" | "gemini" => "powershell",
            _ => dialect,
        };
        assert_eq!(
            preview["dialect"],
            if cfg!(windows) {
                windows_dialect
            } else {
                dialect
            }
        );
        assert_eq!(preview["reporting"], "notChecked");
        if agent == "cursor" {
            assert_eq!(preview["asset"]["version"], 1);
            assert!(preview["asset"]["hooks"]["preToolUse"].is_null());
        } else if agent == "gemini" {
            assert_eq!(
                preview["asset"]["hooks"]["BeforeAgent"][0]["hooks"][0]["timeout"],
                5000
            );
        }
        // A Windows host binds only the providers `qualified` in hook_setup/mod.rs (Claude Code, Codex, Copilot,
        // Droid, Cursor CLI, Gemini CLI, OpenCode, Cline, Amp); every other provider stays a print-only
        // template there.
        let bound = cfg!(any(target_os = "linux", target_os = "macos"))
            || (cfg!(windows)
                && matches!(
                    agent,
                    "claude" | "codex" | "copilot" | "cursor" | "gemini" | "opencode" | "amp"
                ));
        if bound {
            assert_eq!(preview["binaryBinding"], "currentExecutable");
            assert!(Path::new(preview["binary"].as_str().unwrap()).is_absolute());
            if agent == "grok" {
                // The managed file is the opted-in fragment, bound to this executable.
                let command = preview["asset"]["hooks"]["SessionStart"][0]["hooks"][0]["command"]
                    .as_str()
                    .unwrap();
                assert!(command.ends_with("' ingest --agent grok --reported-history"));
                assert!(command.contains(preview["binary"].as_str().unwrap()));
                assert!(preview["asset"]["hooks"]["PreToolUse"].is_null());
            }
        } else {
            assert_eq!(preview["binaryBinding"], "unboundTemplate");
            assert_eq!(preview["managedSetupSupported"], false);
            assert!(preview.get("binary").is_none());
        }
    }
    assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 0);
}

#[test]
fn cline_root_lifecycle_preserves_native_identity_and_prints_without_profile_changes() {
    let directory = tempfile::tempdir().unwrap();
    let output = run(directory.path(), &["cline-plugin"], b"");
    assert!(output.status.success());
    let printed: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(printed["scope"], "root-only");
    assert_eq!(printed["content"], include_str!("../hooks/cline.js"));
    assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 0);
    for (status, state) in [
        ("start", "working"),
        ("completed", "done"),
        ("aborted", "done"),
        ("failed", "needs_attention"),
    ] {
        let event = json!({"schemaVersion":1,"agentId":"agent_root","conversationId":"conv_root","runId":"run_native","parentAgentId":null,"directory":"/owned/project","status":status,"messages":["SECRET"],"error":{"message":"SECRET"},"policy":{"autoApprove":true}});
        assert!(ingest(directory.path(), "cline", &event).status.success());
        let report = snapshot(directory.path(), "10");
        assert!(report["sessions"][0]["sessionId"]
            .as_str()
            .unwrap()
            .starts_with("cline:"));
        assert_eq!(report["sessions"][0]["agent"], "Cline CLI");
        assert_eq!(report["sessions"][0]["state"], state);
        assert!(!report.to_string().contains("SECRET"));
    }
    let before = snapshot(directory.path(), "10");
    let child = json!({"schemaVersion":1,"agentId":"agent_child","conversationId":"conv_child","runId":"run_child","parentAgentId":"agent_root","directory":"/unqualified/child","status":"completed"});
    assert!(ingest(directory.path(), "cline", &child).status.success());
    assert_report_snapshot_eq(snapshot(directory.path(), "10"), &before);
    for key in ["runId", "agentId", "conversationId"] {
        let mut invalid = child.clone();
        invalid["parentAgentId"] = Value::Null;
        invalid[key] = json!("");
        assert!(!ingest(directory.path(), "cline", &invalid).status.success());
    }
    assert_report_snapshot_eq(snapshot(directory.path(), "10"), &before);
}

#[test]
fn a_recorded_cline_report_names_the_session_its_discovery_finds() {
    let directory = tempfile::tempdir().unwrap();
    let payload: Value =
        serde_json::from_str(include_str!("fixtures/cline-3.0.77-hook-payload.json")).unwrap();
    assert!(ingest(directory.path(), "cline", &payload).status.success());
    let sessions = tempfile::tempdir().unwrap();
    let session = sessions.path().join("recorded");
    fs::create_dir(&session).unwrap();
    fs::write(
        session.join("recorded.messages.json"),
        include_str!("fixtures/cline-3.0.77-session.messages.json"),
    )
    .unwrap();
    let root = sessions.path().to_str().unwrap();
    let found = run(
        directory.path(),
        &["discover", "--agent", "cline", "--root", root],
        b"",
    );
    let found: Value = serde_json::from_slice(&found.stdout).unwrap();
    assert_eq!(
        snapshot(directory.path(), "10")["sessions"][0]["sessionId"],
        found["sessions"][0]["sessionId"]
    );
}

#[test]
fn cline_distinct_roots_sharing_a_conversation_keep_separate_stable_report_rows() {
    let directory = tempfile::tempdir().unwrap();
    let first = json!({"schemaVersion":1,"agentId":"agent_one","conversationId":"shared_conversation","runId":"run_one","parentAgentId":null,"directory":"/owned/project","status":"start"});
    let mut second = first.clone();
    second["agentId"] = json!("agent_two");
    second["status"] = json!("completed");
    for event in [&first, &second] {
        assert!(ingest(directory.path(), "cline", event).status.success());
    }
    let report = snapshot(directory.path(), "10");
    let rows = report["sessions"].as_array().unwrap();
    assert_eq!(rows.len(), 2);
    assert_ne!(rows[0]["sessionId"], rows[1]["sessionId"]);
    for row in rows {
        assert_eq!(row["sessionId"].as_str().unwrap().len(), 70);
    }
    let mut next = first.clone();
    next["runId"] = json!("run_next");
    next["status"] = json!("failed");
    assert!(ingest(directory.path(), "cline", &next).status.success());
    let after = snapshot(directory.path(), "10");
    assert_eq!(after["sessions"][0]["state"], "needs_attention");
    assert_eq!(after["sessions"][0]["eventCount"], 2);
    assert_eq!(after["sessions"][1]["state"], "done");
    assert_eq!(after["sessions"][1]["eventCount"], 1);
}

#[test]
fn hook_discovery_refuses_unrecognized_schema_versions_before_reading_profiles() {
    let directory = tempfile::tempdir().unwrap();
    for version in ["0", "7", "-1", "latest", "256"] {
        let output = run(
            directory.path(),
            &["hooks", "discover", "--schema-version", version],
            b"",
        );
        assert!(!output.status.success());
        assert!(output.stdout.is_empty());
    }
    assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 0);
}
