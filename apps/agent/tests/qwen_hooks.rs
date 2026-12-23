//! The companion fed the hook inputs Qwen Code 0.31.0 sent in a real tmux pane against a loopback model endpoint
//! (keys it does not read and local paths removed).
#[path = "support/pane.rs"]
mod pane;
use pane::stdout;
use serde_json::{json, Value};

#[test]
fn a_printed_fragment_reports_a_qwen_code_session_from_prompt_to_exit() {
    let directory = tempfile::tempdir().unwrap();
    let call = |args: &[&str], input: &Value| stdout(directory.path(), args, input);
    let fragment: Value = serde_json::from_slice(&call(&["qwen-config"], &Value::Null)).unwrap();
    let hooks = fragment["hooks"].as_object().unwrap();
    assert!(!hooks.contains_key("PreToolUse"));
    let report = |event: &str, extra: Value| {
        assert_eq!(
            hooks[event][0]["hooks"][0]["command"],
            "lazysh-agent ingest --agent qwen"
        );
        let mut payload = json!({"session_id": "0a8033a4", "cwd": "/work/project",
            "hook_event_name": event, "permission_mode": "default"});
        payload
            .as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        // An observer prints nothing, so it never answers a permission request.
        assert!(call(&["ingest", "--agent", "qwen"], &payload).is_empty());
        let snapshot: Value = serde_json::from_slice(&call(&["snapshot"], &Value::Null)).unwrap();
        let row = &snapshot["sessions"][0];
        assert_eq!(
            (&row["agent"], &row["paneId"]),
            (&json!("Qwen Code"), &json!("%7"))
        );
        json!([row["state"], row["waiting"]])
    };
    let working = json!(["working", null]);
    let done = json!(["done", null]);
    let notification = |kind: &str| json!({"notification_type": kind, "message": "m"});

    assert_eq!(
        report("UserPromptSubmit", json!({"prompt": "please RUNTOOL"})),
        working
    );
    for (tool, waiting) in [
        ("run_shell_command", "approval"),
        ("ask_user_question", "question"),
        ("exit_plan_mode", "plan"),
    ] {
        let wait = json!(["needs_attention", waiting]);
        assert_eq!(
            report("PermissionRequest", json!({"tool_name": tool})),
            wait
        );
        // The notification that follows names no tool and must not replace the specific wait.
        assert_eq!(
            report("Notification", notification("permission_prompt")),
            wait
        );
        assert_eq!(report("PostToolUse", json!({"tool_name": tool})), working);
    }
    assert_eq!(
        report(
            "PostToolUseFailure",
            json!({"tool_name": "run_shell_command"})
        ),
        working
    );
    assert_eq!(report("Stop", json!({})), done);
    // Sent after every finished turn, so it is not a wait.
    assert_eq!(report("Notification", notification("idle_prompt")), done);
    assert_eq!(
        report("StopFailure", json!({"error": "invalid_request"}))[0],
        "needs_attention"
    );
    assert_eq!(
        report("SessionEnd", json!({"reason": "prompt_input_exit"})),
        done
    );
}
