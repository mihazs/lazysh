#[path = "support/recorded_conversations.rs"]
mod recorded_conversations;

use lazysh_agent::transcript::{conversation, discover, TranscriptAgent};
use serde_json::{json, Value};
use std::{fs, process::Command};

#[path = "support/jsonl.rs"]
mod jsonl;
use jsonl::write;
fn message(id: &str, parent: Option<&str>, role: &str, text: &str) -> Value {
    json!({"type":role,"uuid":id,"parentUuid":parent,"message":{"content":text}})
}
fn ids(page: &lazysh_agent::transcript::TranscriptPage) -> Vec<&str> {
    page.messages
        .iter()
        .map(|message| message["id"].as_str().unwrap())
        .collect()
}

#[test]
fn refreshed_branch_replaces_recorded_tool_error_without_inventing_live_state() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("session.jsonl");
    let mut records = vec![
        message("root", None, "user", "inspect"),
        json!({"type":"assistant","uuid":"call","parentUuid":"root","message":{"content":[{"type":"tool_use","id":"tool1","name":"Read","input":{}}]}}),
        json!({"type":"user","uuid":"failed","parentUuid":"call","message":{"content":[{"type":"tool_result","tool_use_id":"tool1","content":"denied","is_error":true}]}}),
    ];
    write(&path, &records);
    let failed = conversation(&path, TranscriptAgent::Claude, 50).unwrap();
    assert_eq!(
        failed.messages.last().unwrap()["blocks"][0]["isError"],
        true
    );
    records.push(json!({"type":"user","uuid":"replacement","parentUuid":"call","message":{"content":[{"type":"tool_result","tool_use_id":"tool1","content":"read","is_error":false}]}}));
    write(&path, &records);
    let refreshed = conversation(&path, TranscriptAgent::Claude, 50).unwrap();
    assert_eq!(refreshed.branch_id.as_deref(), Some("replacement"));
    assert!(!ids(&refreshed).contains(&"failed"));
    assert_eq!(
        refreshed.messages.last().unwrap()["blocks"][0]["isError"],
        false
    );
    assert_eq!(
        refreshed.messages.last().unwrap()["blocks"][0]["id"],
        "tool1"
    );
}

#[test]
fn latest_main_leaf_selects_one_branch_ignoring_progress_sidechains_and_old_forks() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("session.jsonl");
    let mut side = message("side", Some("root"), "assistant", "other agent");
    side["isSidechain"] = json!(true);
    write(
        &path,
        &[
            message("root", None, "user", "question"),
            message("old", Some("root"), "assistant", "abandoned answer"),
            message("new", Some("root"), "assistant", "current answer"),
            json!({"type":"progress","uuid":"old-progress","parentUuid":"old"}),
            side,
        ],
    );
    let page = conversation(&path, TranscriptAgent::Claude, 100).unwrap();
    assert_eq!(page.view, "active_branch");
    assert_eq!(ids(&page), vec!["root", "new"]);
    assert_eq!(page.branch_id.as_deref(), Some("new"));
    assert!(!page.has_more && !page.truncated);
    let output = Command::new(env!("CARGO_BIN_EXE_lazysh-agent"))
        .env("LAZYSH_STATE_DIR", directory.path().join("companion-state"))
        .args([
            "transcript",
            "--agent",
            "claude",
            "--view",
            "conversation",
            "--path",
        ])
        .arg(&path)
        .output()
        .unwrap();
    assert!(output.status.success());
    let cli: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(cli["branchId"], "new");
    assert_eq!(cli["view"], "active_branch");
}

#[test]
fn compaction_keeps_the_earlier_conversation_above_the_summary_and_recent_limit_is_explicit() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("session.jsonl");
    let mut summary = message(
        "summary",
        Some("boundary"),
        "user",
        "summary of prior context",
    );
    summary["isCompactSummary"] = json!(true);
    write(
        &path,
        &[
            message("old", None, "user", "original context"),
            json!({"type":"system","uuid":"boundary","parentUuid":null,"logicalParentUuid":"old","subtype":"compact_boundary"}),
            summary,
            message("reply", Some("summary"), "assistant", "current answer"),
        ],
    );
    let page = conversation(&path, TranscriptAgent::Claude, 100).unwrap();
    // The boundary restarts the parent chain; the conversation before it is still the session's history.
    assert_eq!(ids(&page), vec!["old", "summary", "reply"]);
    let latest = conversation(&path, TranscriptAgent::Claude, 1).unwrap();
    assert_eq!(ids(&latest), vec!["reply"]);
    assert!(latest.truncated);
}

#[test]
fn a_compaction_link_that_names_a_later_record_starts_the_chain_instead_of_refusing_the_session() {
    // Claude Code has written a boundary whose logicalParentUuid is a record after it, which makes the session a loop.
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("session.jsonl");
    write(
        &path,
        &[
            message("old", None, "user", "original context"),
            json!({"type":"system","uuid":"boundary","parentUuid":null,"logicalParentUuid":"reply","subtype":"compact_boundary"}),
            message(
                "summary",
                Some("boundary"),
                "user",
                "summary of prior context",
            ),
            message("reply", Some("summary"), "assistant", "current answer"),
        ],
    );
    let page = conversation(&path, TranscriptAgent::Claude, 100).unwrap();
    // A loop through parentUuid is still refused (`cycles_oversize_files_and_wrong_provider_input_fail_closed`).
    assert_eq!(ids(&page), vec!["summary", "reply"]);
}

#[test]
fn a_claude_tool_result_of_a_megabyte_is_cut_so_the_session_still_opens() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("session.jsonl");
    let big = "r".repeat(1_300_000);
    write(
        &path,
        &[
            message("root", None, "user", "read the log"),
            json!({"type":"assistant","uuid":"call","parentUuid":"root","message":{"content":[{"type":"tool_use","id":"tool1","name":"Read","input":{}}]}}),
            json!({"type":"user","uuid":"result","parentUuid":"call","message":{"content":[{"type":"tool_result","tool_use_id":"tool1","content":big}]}}),
            message("done", Some("result"), "assistant", "after the big result"),
        ],
    );
    let page = conversation(&path, TranscriptAgent::Claude, 100).unwrap();
    assert_eq!(ids(&page).last(), Some(&"done"));
    let text = serde_json::to_string(&page.messages).unwrap();
    assert!(text.contains("more bytes not shown"));
    assert!(serde_json::to_vec(&page).unwrap().len() < 512 * 1024);
}

#[test]
fn parallel_tool_calls_and_results_are_recovered_without_answering_a_different_response() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("parallel.jsonl");
    let call = |id: &str, parent: &str, call_id: &str| json!({"type":"assistant","uuid":id,"parentUuid":parent,"message":{"id":"response1","content":[{"type":"tool_use","id":call_id,"name":"Read","input":{}}]}});
    let result = |id: &str, parent: &str, call_id: &str| json!({"type":"user","uuid":id,"parentUuid":parent,"message":{"content":[{"type":"tool_result","tool_use_id":call_id,"content":"result"}]}});
    write(
        &path,
        &[
            message("root", None, "user", "read both files"),
            call("a1", "root", "tool1"),
            call("a2", "a1", "tool2"),
            result("r2", "a2", "tool2"),
            result("r1", "a1", "tool1"),
            result("wrong", "root", "unrelated-call"),
            message("done", Some("r1"), "assistant", "summary"),
        ],
    );
    let page = conversation(&path, TranscriptAgent::Claude, 100).unwrap();
    assert_eq!(ids(&page), vec!["root", "a1", "a2", "r2", "r1", "done"]);
}

#[test]
fn cycles_oversize_files_and_wrong_provider_input_fail_closed() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("session.jsonl");
    write(
        &path,
        &[
            message("a", Some("b"), "user", "a"),
            message("b", Some("a"), "assistant", "b"),
        ],
    );
    assert!(conversation(&path, TranscriptAgent::Claude, 100).is_err());
    assert!(conversation(&path, TranscriptAgent::Codex, 100).is_err());
    fs::File::create(&path)
        .unwrap()
        .set_len(16 * 1024 * 1024 + 1)
        .unwrap();
    assert!(conversation(&path, TranscriptAgent::Claude, 100).is_err());
}

#[test]
fn duplicate_uuids_use_the_latest_record_once() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("duplicate.jsonl");
    let mut old = message("assistant", Some("root"), "assistant", "stale");
    old["message"]["id"] = json!("response1");
    let mut new = old.clone();
    new["message"]["content"] = json!("current");
    write(
        &path,
        &[message("root", None, "user", "question"), old, new],
    );
    let page = conversation(&path, TranscriptAgent::Claude, 100).unwrap();
    assert_eq!(ids(&page), vec!["root", "assistant"]);
    assert_eq!(page.messages[1]["blocks"][0]["text"], "current");
}

#[test]
fn discovery_only_lists_bounded_metadata_from_expected_depths() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("projects");
    fs::create_dir_all(root.join("project/subagents")).unwrap();
    fs::write(
        root.join("project/session.jsonl"),
        b"not JSON; discovery must not parse this",
    )
    .unwrap();
    fs::write(root.join("project/subagents/hidden.jsonl"), b"private").unwrap();
    fs::write(root.join("project/settings.json"), b"private").unwrap();
    let output = Command::new(env!("CARGO_BIN_EXE_lazysh-agent"))
        .env("LAZYSH_STATE_DIR", directory.path().join("companion-state"))
        .args(["discover", "--agent", "claude", "--root"])
        .arg(&root)
        .output()
        .unwrap();
    assert!(output.status.success());
    let page: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(page["sessions"].as_array().unwrap().len(), 1);
    assert_eq!(page["sessions"][0]["name"], "session.jsonl");
    assert_eq!(page["sessions"][0]["bytes"], 39);
    assert!(page["sessions"][0]["modifiedAt"].is_string());
    assert!(!String::from_utf8_lossy(&output.stdout).contains("not JSON"));
    let empty = serde_json::to_value(
        discover(
            TranscriptAgent::Claude,
            Some(&directory.path().join("absent")),
            50,
        )
        .unwrap(),
    )
    .unwrap();
    assert!(empty["sessions"].as_array().unwrap().is_empty());
    let codex = directory.path().join("sessions");
    fs::create_dir_all(codex.join("2026/10/24")).unwrap();
    fs::write(codex.join("2026/10/24/rollout.jsonl"), b"{}").unwrap();
    let codex =
        serde_json::to_value(discover(TranscriptAgent::Codex, Some(&codex), 50).unwrap()).unwrap();
    assert_eq!(codex["sessions"].as_array().unwrap().len(), 1);
}

#[cfg(unix)]
#[test]
fn discovery_ignores_symbolic_links_and_caps_results() {
    use std::os::unix::fs::symlink;
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("projects");
    fs::create_dir_all(root.join("project")).unwrap();
    let outside = directory.path().join("outside");
    fs::create_dir_all(&outside).unwrap();
    fs::write(outside.join("secret.jsonl"), b"secret").unwrap();
    symlink(&outside, root.join("linked-project")).unwrap();
    symlink(
        outside.join("secret.jsonl"),
        root.join("project/linked.jsonl"),
    )
    .unwrap();
    for i in 0..5 {
        fs::write(root.join(format!("project/{i}.jsonl")), b"{}").unwrap();
    }
    let page =
        serde_json::to_value(discover(TranscriptAgent::Claude, Some(&root), 2).unwrap()).unwrap();
    assert_eq!(page["sessions"].as_array().unwrap().len(), 2);
    assert_eq!(page["truncated"], true);
    assert!(!page.to_string().contains("secret"));
    assert!(discover(
        TranscriptAgent::Claude,
        Some(&root.join("linked-project")),
        50
    )
    .is_err());
}

fn codex_file(records: &[Value]) -> (tempfile::TempDir, std::path::PathBuf) {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("recorded.jsonl");
    write(&path, records);
    (directory, path)
}
/// The records in order, each carrying its ordinal.
fn codex_ordered(mut records: Vec<Value>) -> (tempfile::TempDir, std::path::PathBuf) {
    for (ordinal, record) in records.iter_mut().enumerate() {
        record["ordinal"] = json!(ordinal);
    }
    codex_file(&records)
}
// Independently authored records matching the official 0.166.0 persistence envelope.
fn codex_record(kind: &str, payload: Value) -> Value {
    json!({"timestamp":"2026-01-02T03:04:05Z","type":kind,"payload":payload})
}
fn codex_meta(id: &str, mode: &str) -> Value {
    codex_record("session_meta", json!({"id":id,"history_mode":mode}))
}
fn codex_event(kind: &str, mut payload: Value) -> Value {
    payload["type"] = json!(kind);
    if matches!(kind, "item_started" | "item_completed") && payload.get("thread_id").is_none() {
        payload["thread_id"] = json!("11111111-1111-4111-8111-111111111111");
    }
    codex_record("event_msg", payload)
}
fn codex_turn(id: &str) -> Value {
    codex_event("task_started", json!({"turn_id":id}))
}
fn codex_item(turn: &str, kind: &str, id: &str, text: &str) -> Value {
    let item = match kind {
        "UserMessage" => json!({"type":kind,"id":id,"content":[{"type":"text","text":text}]}),
        _ => json!({"type":kind,"id":id,"content":[{"type":"Text","text":text}]}),
    };
    codex_event(
        "item_completed",
        json!({"thread_id":"11111111-1111-4111-8111-111111111111","turn_id":turn,"item":item,"completed_at_ms":1}),
    )
}
fn codex_text(page: &lazysh_agent::transcript::TranscriptPage) -> String {
    page.messages
        .iter()
        .flat_map(|m| m["blocks"].as_array().unwrap())
        .filter_map(|b| b["text"].as_str())
        .collect::<Vec<_>>()
        .join("|")
}
// Observed Claude 2.1.326 persisted this exact privately submitted 396,033-byte prompt, despite drawing a paste token.
fn receipt_prompt() -> String {
    format!(
        "owned receipt start\n{}tail exact Ω",
        "  synthetic Unicode 🐙 界 [literal text]\n".repeat(9000)
    )
}
const RECEIPT_SHA256: &str = "379bac78cc3651c125bfcc408a189a7815f370d5fb42958dc580ade10ee4af2a";

fn assert_exact_receipt(message: &Value, text: &str) {
    use sha2::{Digest, Sha256};
    let display = message["blocks"][0]["text"].as_str().unwrap();
    assert_ne!(display, text);
    assert!(display.len() <= 262_144 && display.contains("more bytes not shown"));
    assert_eq!(message["promptSha256"], RECEIPT_SHA256);
    assert_ne!(
        message["promptSha256"],
        format!("{:x}", Sha256::digest(display.as_bytes()))
    );
}

#[test]
fn exact_claude_prompt_receipts_survive_clipping_queue_and_branch_selection() {
    use lazysh_agent::transcript::{conversation_window, window::Window};
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("owned.jsonl");
    let text = receipt_prompt();
    let clipped_collision = text.replace('Ω', "Ψ");
    let trailing = "  Same words \t\n";
    let mut records = vec![
        message("first", None, "user", &text),
        message("reply", Some("first"), "assistant", "reply"),
        message("abandoned", Some("reply"), "user", &clipped_collision),
    ];
    write(&path, &records);
    let abandoned = conversation(&path, TranscriptAgent::Claude, 1).unwrap();
    let start =
        conversation_window(&path, TranscriptAgent::Claude, 1, false, &Window::Start).unwrap();
    assert_eq!(ids(&start), ["first"]);
    assert_exact_receipt(&start.messages[0], &text);
    assert_eq!(abandoned.messages[0]["blocks"], start.messages[0]["blocks"]);
    assert_ne!(abandoned.messages[0]["promptSha256"], RECEIPT_SHA256);
    records.extend([
        message("same", Some("reply"), "user", &text),
        message("last", Some("same"), "user", trailing),
        queue_operation("enqueue", &text, "2026-11-11T10:00:00Z"),
    ]);
    write(&path, &records);
    let tail = conversation(&path, TranscriptAgent::Claude, 50).unwrap();
    assert_eq!(tail.branch_id.as_deref(), Some("last"));
    assert!(!ids(&tail).contains(&"abandoned"));
    assert!(serde_json::to_vec(&tail.messages).unwrap().len() <= 512 * 1024);
    assert_exact_receipt(
        tail.messages.iter().find(|m| m["id"] == "same").unwrap(),
        &text,
    );
    use sha2::{Digest, Sha256};
    assert_eq!(
        tail.messages.last().unwrap()["promptSha256"],
        format!("{:x}", Sha256::digest(trailing.as_bytes()))
    );
    assert!(tail.queued[0]["text"].as_str().unwrap().len() <= 4096);
    assert_eq!(tail.queued[0]["promptSha256"], RECEIPT_SHA256);
}

#[test]
fn exact_codex_prompt_receipts_use_the_completed_canonical_or_legacy_user_item() {
    let text = receipt_prompt();
    for mode in ["legacy", "paginated"] {
        let mut records = vec![
            codex_meta("11111111-1111-4111-8111-111111111111", mode),
            codex_turn("one"),
        ];
        if mode == "paginated" {
            records.push(codex_item("one", "UserMessage", "prompt", &text));
            records.push(codex_item("one", "AgentMessage", "answer", "reply"));
        } else {
            records.push(codex_event("user_message", json!({"message":text})));
            records.push(codex_event("agent_message", json!({"message":"reply"})));
        }
        // Raw model context does not count as another receipt.
        records.push(codex_record(
            "response_item",
            json!({"type":"message","role":"user","content":[{"type":"input_text","text":text}]}),
        ));
        let (_dir, path) = if mode == "paginated" {
            codex_ordered(records)
        } else {
            codex_file(&records)
        };
        let page = conversation(&path, TranscriptAgent::Codex, 100).unwrap();
        assert_eq!(page.messages.len(), 2);
        assert!(serde_json::to_vec(&page.messages).unwrap().len() <= 512 * 1024);
        assert_exact_receipt(&page.messages[0], &text);
        assert!(page.messages[1].get("promptSha256").is_none());
    }
}

#[test]
fn prompt_receipts_omit_harness_events_and_ambiguous_raw_content() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("owned.jsonl");
    let mut summary = message("summary", None, "user", "context");
    summary["isCompactSummary"] = json!(true);
    let raw = |id: &str, parent: &str, content: Value| json!({"type":"user","uuid":id,"parentUuid":parent,"message":{"content":content}});
    write(
        &path,
        &[
            summary,
            message(
                "injected",
                Some("summary"),
                "user",
                "<task-notification>done</task-notification>",
            ),
            raw(
                "multi",
                "injected",
                json!([{"type":"text","text":"one"},{"type":"text","text":"two"}]),
            ),
            raw(
                "unknown",
                "multi",
                json!([{"type":"text","text":"one"},{"type":"unknown","text":"two"}]),
            ),
            raw(
                "tool",
                "unknown",
                json!([{"type":"tool_result","tool_use_id":"call","content":"one"}]),
            ),
            message(
                "paste",
                Some("tool"),
                "user",
                "<pasted_content id=\"x\">one</pasted_content id=\"x\">",
            ),
            raw("plain", "paste", json!([{"type":"text","text":"one \t"}])),
        ],
    );
    let page = conversation(&path, TranscriptAgent::Claude, 50).unwrap();
    assert_eq!(
        page.messages
            .iter()
            .filter_map(|m| m.get("promptSha256").map(|_| m["id"].as_str().unwrap()))
            .collect::<Vec<_>>(),
        ["plain"]
    );
    use sha2::{Digest, Sha256};
    assert_eq!(
        page.messages.last().unwrap()["promptSha256"],
        format!("{:x}", Sha256::digest(b"one \t"))
    );

    let mut started = codex_item("turn", "UserMessage", "item", "incomplete");
    started["payload"]["type"] = json!("item_started");
    let mut multi = codex_item("turn", "UserMessage", "multi", "one");
    multi["payload"]["item"]["content"]
        .as_array_mut()
        .unwrap()
        .push(json!({"type":"image","image_url":"opaque"}));
    let (_dir, path) = codex_ordered(vec![
        codex_meta("11111111-1111-4111-8111-111111111111", "paginated"),
        codex_turn("turn"),
        started,
        multi,
    ]);
    let page = conversation(&path, TranscriptAgent::Codex, 50).unwrap();
    assert!(page
        .messages
        .iter()
        .all(|m| m.get("promptSha256").is_none()));
    let (_dir, path) = codex_file(&[
        codex_meta("11111111-1111-4111-8111-111111111111", "legacy"),
        codex_turn("turn"),
        codex_event(
            "user_message",
            json!({"message":"one","local_images":["opaque"]}),
        ),
    ]);
    let page = conversation(&path, TranscriptAgent::Codex, 50).unwrap();
    assert!(page.messages[0].get("promptSha256").is_none());
}

#[test]
fn codex_recorded_async_questions_are_history_with_stable_ids_in_both_modes() {
    const THREAD: &str = "11111111-1111-4111-8111-111111111111";
    let async_item = |turn: &str, id: &str| {
        // Actual Codex 0.175.0 item_completed AgentMessage shape; synthetic owned question values.
        codex_event(
            "item_completed",
            json!({"turn_id":turn,"item":{
                "type":"AgentMessage","id":id,"delivery":"async","phase":"final_answer",
                "content":[{"type":"Text","text":"Which color?\n- Red\n- Green\n\nWhich color?"}],
                "questions":[{"title":"Which color?","options":["Red","Green"]},{"title":"Which color?","options":null}]
            }}),
        )
    };
    for mode in ["legacy", "paginated"] {
        let records = vec![
            codex_meta(THREAD, mode),
            codex_turn("first"),
            codex_event(
                "agent_message",
                json!({"turn_id":"first","message":"ordinary assistant text"}),
            ),
            codex_item(
                "first",
                "AgentMessage",
                "ordinary",
                "ordinary assistant text",
            ),
            async_item("first", "call-one"),
            codex_record(
                "response_item",
                json!({"type":"function_call_output","call_id":"call-one","output":"{\"accepted\":true}"}),
            ),
            codex_turn("removed"),
            async_item("removed", "call-removed"),
            codex_event("thread_rolled_back", json!({"num_turns":1})),
        ];
        let (_directory, path) = if mode == "paginated" {
            codex_ordered(records)
        } else {
            codex_file(&records)
        };
        let page = conversation(&path, TranscriptAgent::Codex, 50).unwrap();
        let messages = page
            .messages
            .iter()
            .filter(|message| message["blocks"][0]["recordedAsyncQuestions"].is_array())
            .collect::<Vec<_>>();
        assert_eq!(messages.len(), 1, "{mode}");
        assert_eq!(
            codex_text(&page).matches("ordinary assistant text").count(),
            1,
            "{mode}"
        );
        let block = &messages[0]["blocks"][0];
        assert_eq!(
            block["text"],
            "Which color?\n- Red\n- Green\n\nWhich color?"
        );
        assert!(block.get("card").is_none());
        assert_eq!(
            block["recordedAsyncQuestions"],
            json!([
                {"id":"[\"request_user_input_async\",\"call-one\",0]","title":"Which color?","options":["Red","Green"]},
                {"id":"[\"request_user_input_async\",\"call-one\",1]","title":"Which color?","options":[]}
            ])
        );
        assert_ne!(page.activity, Some("waiting"));
    }
}

#[test]
fn codex_legacy_rollbacks_remove_turns_without_replaying_model_context_or_private_reasoning() {
    let (_directory, path) = codex_file(&[
        codex_meta("11111111-1111-4111-8111-111111111111", "legacy"),
        codex_turn("one"),
        codex_event("user_message", json!({"message":"question"})),
        codex_event("agent_message", json!({"message":"answer"})),
        codex_record(
            "response_item",
            json!({"type":"message","role":"assistant","content":[{"type":"output_text","text":"duplicate-model-context"}]}),
        ),
        codex_record(
            "compacted",
            json!({"message":"PRIVATE SUMMARY","replacement_history":[{"type":"message","role":"user","content":[{"type":"input_text","text":"PRIVATE CONTEXT"}]}]}),
        ),
        codex_turn("removed"),
        codex_event("user_message", json!({"message":"abandoned"})),
        codex_event("thread_rolled_back", json!({"num_turns":1})),
        codex_turn("replacement"),
        codex_event("user_message", json!({"message":"replacement"})),
        codex_event("agent_reasoning", json!({"text":"public summary"})),
        codex_event(
            "agent_reasoning_raw_content",
            json!({"text":"PRIVATE REASONING"}),
        ),
        codex_event(
            "turn_aborted",
            json!({"turn_id":"replacement","reason":"interrupted"}),
        ),
    ]);
    let page = conversation(&path, TranscriptAgent::Codex, 100).unwrap();
    assert_eq!(page.view, "active_branch");
    assert!(!page.has_more);
    assert_eq!(
        codex_text(&page),
        "question|answer|replacement|public summary"
    );
    assert!(!serde_json::to_string(&page).unwrap().contains("PRIVATE"));
}
#[test]
fn codex_records_of_megabytes_are_cut_not_refused_so_the_turns_after_them_still_open() {
    // Real rollouts hold a whole heredoc command, a command's output and a compaction's replaced history in one line each.
    let multi_megabyte = "y".repeat(3 * 1024 * 1024);
    let (_directory, path) = codex_file(&[
        codex_meta("11111111-1111-4111-8111-111111111111", "legacy"),
        codex_turn("one"),
        codex_event("user_message", json!({"message":"run it"})),
        codex_event(
            "exec_command_end",
            json!({"call_id":"call-1","command":["sh","-c",multi_megabyte.clone()],"aggregated_output":multi_megabyte,"exit_code":0}),
        ),
        codex_record(
            "compacted",
            json!({"message":"","replacement_history":[{"type":"message","role":"user","content":[{"type":"input_text","text":"x".repeat(2 * 1024 * 1024)}]}]}),
        ),
        codex_turn("two"),
        codex_event("user_message", json!({"message":"after the big records"})),
        codex_event("agent_message", json!({"message":"still here"})),
    ]);
    let page = conversation(&path, TranscriptAgent::Codex, 100).unwrap();
    let text = codex_text(&page);
    assert!(text.contains("after the big records|still here"));
    assert!(text.contains("more bytes not shown"));
    assert!(!text.contains(&"x".repeat(1024)), "model context stays out");
    // One page stays inside its 512 KiB budget however large the records were, and no block is past the 256 KiB the app accepts.
    assert!(serde_json::to_vec(&page).unwrap().len() < 512 * 1024);
    for block in page
        .messages
        .iter()
        .flat_map(|m| m["blocks"].as_array().unwrap())
    {
        assert!(block["text"]
            .as_str()
            .is_none_or(|text| text.len() <= 262_144));
    }
    for message in &page.messages {
        assert!(serde_json::to_vec(message).unwrap().len() < 512 * 1024);
    }
}
#[test]
fn codex_text_that_escapes_to_a_larger_message_still_fits_one_page() {
    // Control characters serialize to six bytes each, so the cut follows the serialized size, not the text length.
    let (_directory, path) = codex_file(&[
        codex_meta("11111111-1111-4111-8111-111111111111", "legacy"),
        codex_turn("one"),
        codex_event("user_message", json!({"message":"\u{1}".repeat(250_000)})),
        codex_event("agent_message", json!({"message":"answer"})),
    ]);
    let page = conversation(&path, TranscriptAgent::Codex, 100).unwrap();
    assert!(codex_text(&page).ends_with("|answer"));
    assert!(page
        .messages
        .iter()
        .all(|message| serde_json::to_vec(message).unwrap().len() < 512 * 1024));
}
#[test]
fn a_rollout_over_the_size_bound_is_reported_as_too_large() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("rollout.jsonl");
    fs::File::create(&path)
        .unwrap()
        .set_len(16 * 1024 * 1024 + 1)
        .unwrap();
    let error = conversation(&path, TranscriptAgent::Codex, 100).unwrap_err();
    assert_eq!(error.class(), "TooLarge");
}

#[test]
fn a_claude_file_over_the_size_bound_with_too_many_records_is_reported_as_too_large() {
    // Claude files over 16 MiB are paged from a bounded suffix, so only the record bound still refuses one: reading
    // from the first message needs every record, and 100,001 of them are over it.
    use lazysh_agent::transcript::{conversation_window, window::Window};
    use std::io::Write;
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("session.jsonl");
    let mut file = std::io::BufWriter::new(fs::File::create(&path).unwrap());
    let text = "x".repeat(100);
    for number in 0..=100_000u32 {
        let parent = number.checked_sub(1).map(|previous| format!("m{previous}"));
        let record = message(&format!("m{number}"), parent.as_deref(), "user", &text);
        writeln!(file, "{record}").unwrap();
    }
    drop(file);
    assert!(fs::metadata(&path).unwrap().len() > 16 * 1024 * 1024);
    let error = conversation_window(&path, TranscriptAgent::Claude, 100, false, &Window::Start)
        .unwrap_err();
    assert_eq!(error.class(), "TooLarge");
}

#[test]
fn codex_pages_across_more_than_a_hundred_thousand_rollout_records() {
    use lazysh_agent::transcript::{conversation_window_large, window::Window};
    use std::io::{BufWriter, Write};

    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("rollout.jsonl");
    let thread = "11111111-1111-4111-8111-111111111111";
    let mut header = codex_record(
        "session_meta",
        json!({"id":thread,"history_mode":"paginated"}),
    );
    header["ordinal"] = json!(0);
    let item = |ordinal, id, text| {
        let mut record = codex_item("turn", "UserMessage", id, text);
        record["payload"]["thread_id"] = json!(thread);
        record["ordinal"] = json!(ordinal);
        record
    };
    let mut file = BufWriter::new(fs::File::create(&path).unwrap());
    writeln!(file, "{header}").unwrap();
    writeln!(file, "{}", item(1, "first", "first question")).unwrap();
    let tool_context = "x".repeat(180);
    for ordinal in 2..=100_001 {
        writeln!(
            file,
            r#"{{"ordinal":{ordinal},"type":"response_item","payload":{{"type":"hidden","data":"{tool_context}"}}}}"#
        )
        .unwrap();
    }
    writeln!(file, "{}", item(100_002, "latest", "latest question")).unwrap();
    file.flush().unwrap();

    let read = |window| {
        conversation_window_large(&path, TranscriptAgent::Codex, 1, false, &window, true).unwrap()
    };
    let tail = read(Window::Tail);
    assert_eq!(codex_text(&tail), "latest question");
    assert!(tail.truncated && !tail.has_newer);
    let latest = ids(&tail)[0].to_owned();
    let older = read(Window::Before(latest.clone()));
    assert_eq!(codex_text(&older), "first question");
    assert!(!older.truncated && older.has_newer);

    writeln!(file, "{}", item(100_003, "append", "appended question")).unwrap();
    file.flush().unwrap();
    let newer = read(Window::After(latest));
    assert_eq!(codex_text(&newer), "appended question");
    assert!(newer.truncated && !newer.has_newer);
}

#[test]
fn codex_large_opt_in_opens_a_bounded_tail_and_preserves_fork_validation() {
    use lazysh_agent::transcript::{conversation_window_large, window::Window};
    let dir = tempfile::tempdir().unwrap();
    let (parent, child, mut records) = codex_fork(dir.path());
    for ordinal in 7..12 {
        let mut record = codex_record(
            "response_item",
            json!({"type":"hidden", "data":"x".repeat(4 * 1024 * 1024)}),
        );
        record["ordinal"] = json!(ordinal);
        records.push(record);
    }
    let mut last = codex_item("latest", "UserMessage", "latest-user", "newest question");
    last["payload"]["thread_id"] = json!("33333333-3333-4333-8333-333333333333");
    last["ordinal"] = json!(12);
    records.push(last);
    write(&child, &records);
    assert_eq!(
        conversation(&child, TranscriptAgent::Codex, 100)
            .unwrap_err()
            .class(),
        "TooLarge"
    );
    let page = conversation_window_large(
        &child,
        TranscriptAgent::Codex,
        100,
        false,
        &Window::Tail,
        true,
    )
    .unwrap();
    assert_eq!(
        codex_text(&page),
        "inherited|retained answer|fork question|newest question"
    );
    assert_eq!(page.next_offset, fs::metadata(&child).unwrap().len());
    let tail = conversation_window_large(
        &child,
        TranscriptAgent::Codex,
        2,
        false,
        &Window::Tail,
        true,
    )
    .unwrap();
    assert_eq!(codex_text(&tail), "fork question|newest question");
    assert!(tail.truncated);
    let first = tail.messages[0]["id"].as_str().unwrap().to_owned();
    let older = conversation_window_large(
        &child,
        TranscriptAgent::Codex,
        2,
        false,
        &Window::Before(first),
        true,
    )
    .unwrap();
    assert_eq!(codex_text(&older), "inherited|retained answer");
    assert!(!older.truncated && older.has_newer);
    let mut image = codex_event(
        "item_completed",
        json!({"thread_id":"33333333-3333-4333-8333-333333333333","turn_id":"latest","item":{"type":"UserMessage","id":"image-only","content":[{"type":"input_image","image_url":"https://example.invalid/image"}]}}),
    );
    image["ordinal"] = json!(13);
    records.push(image);
    write(&child, &records);
    let with_images = conversation_window_large(
        &child,
        TranscriptAgent::Codex,
        100,
        true,
        &Window::Tail,
        true,
    )
    .unwrap();
    assert!(with_images.messages.iter().any(|message| message["blocks"]
        .as_array()
        .is_some_and(|blocks| blocks.iter().any(|block| block["type"] == "image"))));
    let without_images = conversation_window_large(
        &child,
        TranscriptAgent::Codex,
        100,
        false,
        &Window::Tail,
        true,
    )
    .unwrap();
    assert!(!without_images
        .messages
        .iter()
        .any(|message| message["blocks"]
            .as_array()
            .is_some_and(|blocks| blocks.iter().any(|block| block["type"] == "image"))));
    records.pop();
    let mut late = codex_item("child", "AgentMessage", "late", "late old turn");
    late["payload"]["thread_id"] = json!("33333333-3333-4333-8333-333333333333");
    late["ordinal"] = json!(13);
    records.push(late);
    write(&child, &records);
    let updated = conversation_window_large(
        &child,
        TranscriptAgent::Codex,
        100,
        false,
        &Window::Tail,
        true,
    )
    .unwrap();
    assert_eq!(
        codex_text(&updated),
        "inherited|retained answer|fork question|late old turn|newest question"
    );
    records.pop();
    records[2]["payload"]["thread_id"] = json!("99999999-9999-4999-8999-999999999999");
    write(&child, &records);
    assert!(conversation_window_large(
        &child,
        TranscriptAgent::Codex,
        100,
        false,
        &Window::Tail,
        true
    )
    .is_err());
    records[2]["payload"]["thread_id"] = json!("33333333-3333-4333-8333-333333333333");
    let mut rollback = codex_event("thread_rolled_back", json!({"num_turns":1}));
    rollback["ordinal"] = json!(13);
    records.push(rollback);
    write(&child, &records);
    let rolled_back = conversation_window_large(
        &child,
        TranscriptAgent::Codex,
        100,
        false,
        &Window::Tail,
        true,
    )
    .unwrap();
    assert_eq!(
        codex_text(&rolled_back),
        "inherited|retained answer|fork question"
    );
    records.pop();
    write(&child, &records);
    fs::remove_file(parent).unwrap();
    assert!(conversation_window_large(
        &child,
        TranscriptAgent::Codex,
        100,
        false,
        &Window::Tail,
        true
    )
    .is_err());
}

#[test]
fn codex_partial_accepts_a_bounded_fork_prefix_in_a_large_ancestor() {
    use lazysh_agent::transcript::{conversation_window_large, window::Window};
    use std::io::Write;
    let dir = tempfile::tempdir().unwrap();
    let (parent, child, mut child_records) = codex_fork(dir.path());
    let mut file = fs::OpenOptions::new().append(true).open(&parent).unwrap();
    for ordinal in 6..11 {
        let mut record = codex_record(
            "response_item",
            json!({"type":"hidden", "data":"x".repeat(4 * 1024 * 1024)}),
        );
        record["ordinal"] = json!(ordinal);
        serde_json::to_writer(&mut file, &record).unwrap();
        writeln!(file).unwrap();
    }
    drop(file);
    let page = conversation_window_large(
        &child,
        TranscriptAgent::Codex,
        100,
        false,
        &Window::Tail,
        true,
    )
    .unwrap();
    assert_eq!(codex_text(&page), "inherited|retained answer|fork question");
    let mut file = fs::OpenOptions::new().append(true).open(&parent).unwrap();
    file.write_all(b"{\"type\":").unwrap();
    drop(file);
    child_records[0]["payload"]["history_base"]["end_ordinal_exclusive"] = json!(11);
    child_records[0]["payload"]["history_base"]["end_byte_offset"] =
        json!(fs::metadata(&parent).unwrap().len());
    write(&child, &paginated(child_records, 11));
    assert!(conversation_window_large(
        &child,
        TranscriptAgent::Codex,
        100,
        false,
        &Window::Tail,
        true
    )
    .is_err());
}

#[test]
fn codex_partial_keeps_new_messages_after_an_older_nine_mib_record() {
    use lazysh_agent::transcript::{conversation_window_large, window::Window};
    let mut records = vec![
        codex_meta("11111111-1111-4111-8111-111111111111", "legacy"),
        codex_record("turn_context", json!({"model":"gpt-synthetic"})),
        codex_turn("one"),
        codex_event(
            "item_completed",
            json!({"turn_id":"one","item":{"type":"SubAgentActivity","id":"start","kind":"started","agent_thread_id":"child","agent_path":"/root/child"}}),
        ),
        codex_event(
            "thread_goal_updated",
            json!({"goal":{"objective":"Fix it","status":"active"}}),
        ),
        codex_event(
            "user_message",
            json!({"message":"x".repeat(9 * 1024 * 1024)}),
        ),
    ];
    for _ in 0..5 {
        records.push(codex_record(
            "response_item",
            json!({"type":"hidden","data":"x".repeat(2 * 1024 * 1024)}),
        ));
    }
    records.push(codex_event(
        "thread_goal_updated",
        json!({"goal":{"objective":"Fix it","status":"active"}}),
    ));
    records.push(codex_record(
        "response_item",
        json!({"type":"function_call","name":"request_user_input","call_id":"question"}),
    ));
    records.push(codex_event("agent_message", json!({"message":"latest"})));
    let (_dir, path) = codex_file(&records);
    let page = conversation_window_large(
        &path,
        TranscriptAgent::Codex,
        100,
        false,
        &Window::Tail,
        true,
    )
    .unwrap();
    assert!(codex_text(&page).ends_with("latest"));
    assert_eq!(
        page.messages
            .iter()
            .filter(|message| message["event"]["kind"] == "goal")
            .count(),
        1
    );
    assert_eq!(page.activity, Some("waiting"));
    assert_eq!(page.session.as_ref().unwrap()["model"], "gpt-synthetic");
    assert_eq!(page.work.as_ref().unwrap().len(), 1);
}
#[test]
fn codex_web_search_shows_only_the_query_in_both_history_modes() {
    for mode in ["legacy", "paginated"] {
        let record = if mode == "legacy" {
            codex_event(
                "web_search_end",
                json!({"call_id":"search", "query":"owned query", "results":[{"secret":"PRIVATE RESULT"}]}),
            )
        } else {
            codex_event(
                "item_completed",
                json!({"turn_id":"one", "item":{"type":"WebSearch", "id":"search", "query":"owned query", "results":[{"secret":"PRIVATE RESULT"}]}}),
            )
        };
        let records = paginated(
            vec![
                codex_meta("11111111-1111-4111-8111-111111111111", mode),
                codex_turn("one"),
                codex_event(
                    "item_started",
                    json!({"turn_id":"one", "item":{"type":"WebSearch", "id":"search", "query":""}}),
                ),
                record,
                codex_record(
                    "response_item",
                    json!({"type":"hidden", "text":"PRIVATE CONTEXT"}),
                ),
            ],
            0,
        );
        let (_dir, path) = codex_file(&records);
        let page = conversation(&path, TranscriptAgent::Codex, 100).unwrap();
        assert_eq!(page.messages.len(), 1, "{mode}");
        let block = &page.messages[0]["blocks"][0];
        assert_eq!(block["name"], "WebSearch");
        assert_eq!(
            serde_json::from_str::<Value>(block["text"].as_str().unwrap()).unwrap()["query"],
            "owned query"
        );
        assert!(!serde_json::to_string(&page).unwrap().contains("PRIVATE"));
    }
    let records = paginated(
        vec![
            codex_meta("11111111-1111-4111-8111-111111111111", "paginated"),
            codex_turn("one"),
            codex_event(
                "item_completed",
                json!({"turn_id":"one", "item":{"type":"WebSearch", "id":"long", "query":"é".repeat(3000)}}),
            ),
        ],
        0,
    );
    let (_dir, path) = codex_file(&records);
    let page = conversation(&path, TranscriptAgent::Codex, 100).unwrap();
    let data: Value =
        serde_json::from_str(page.messages[0]["blocks"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(data["query"].as_str().unwrap().chars().count(), 2000);
}

#[test]
fn codex_records_of_an_unknown_type_are_label_only_lines_and_housekeeping_stays_hidden() {
    use lazysh_agent::transcript::{conversation_window_large, window::Window};
    for mode in ["legacy", "paginated"] {
        let records = vec![
            codex_meta("11111111-1111-4111-8111-111111111111", mode),
            codex_record("turn_context", json!({"summary":"PRIVATE"})),
            codex_turn("one"),
            codex_event("token_count", json!({"info":{"PRIVATE":1}})),
            codex_event(
                "plugin_status",
                json!({"turn_id":"one","text":"PRIVATE BODY"}),
            ),
            codex_record("future_record", json!({"text":"PRIVATE BODY"})),
            codex_event(
                "item_completed",
                json!({"turn_id":"one","item":{"type":"FutureItem","id":"item-1","text":"PRIVATE BODY"},"completed_at_ms":1}),
            ),
            codex_event(
                "item_completed",
                json!({"turn_id":"one","item":{"type":"ContextCompaction","id":"item-2"},"completed_at_ms":1}),
            ),
            if mode == "legacy" {
                codex_event("agent_message", json!({"message":"done"}))
            } else {
                codex_item("one", "AgentMessage", "assistant-1", "done")
            },
        ];
        let (_dir, path) = codex_ordered(records);
        let plain = conversation(&path, TranscriptAgent::Codex, 100).unwrap();
        let indexed = conversation_window_large(
            &path,
            TranscriptAgent::Codex,
            100,
            false,
            &Window::Tail,
            true,
        )
        .unwrap();
        for page in [plain, indexed] {
            let labels: Vec<_> = page
                .messages
                .iter()
                .filter(|message| message["event"]["kind"] == "unmapped")
                .map(|message| message["event"].clone())
                .collect();
            assert_eq!(
                labels,
                [
                    json!({"kind":"unmapped","text":"plugin_status"}),
                    json!({"kind":"unmapped","text":"future_record"}),
                    json!({"kind":"unmapped","text":"FutureItem"})
                ],
                "{mode}"
            );
            assert_eq!(codex_text(&page), "done", "{mode}");
            assert!(!serde_json::to_string(&page).unwrap().contains("PRIVATE"));
        }
    }
}

#[test]
fn codex_paginated_upserts_canonical_items_and_ignores_compatibility_copies() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("recorded.jsonl");
    let mut records = vec![
        codex_meta("11111111-1111-4111-8111-111111111111", "paginated"),
        codex_turn("one"),
        codex_item("one", "UserMessage", "user-1", "question"),
        codex_event("user_message", json!({"message":"duplicate user"})),
        codex_item("one", "AgentMessage", "assistant-1", "initial"),
        codex_item("one", "AgentMessage", "assistant-1", "corrected"),
        codex_event("agent_message", json!({"message":"duplicate answer"})),
    ];
    for (ordinal, record) in records.iter_mut().enumerate() {
        record["ordinal"] = json!(ordinal);
    }
    write(&path, &records);
    let page = conversation(&path, TranscriptAgent::Codex, 100).unwrap();
    assert_eq!(codex_text(&page), "question|corrected");
    assert_eq!(ids(&page), ["3:oneuser-1", "3:oneassistant-1"]);
}

#[test]
fn codex_file_changes_become_one_patch_call_with_its_outcome() {
    // Independently authored `FileChange` items in the recorded shape: a map of path to add, update or delete.
    let change = |id: &str, status: &str, changes: Value| {
        codex_event(
            "item_completed",
            json!({"turn_id":"one","item":{"type":"FileChange","id":id,"status":status,"stdout":"Done!","stderr":"","changes":changes}}),
        )
    };
    let records = vec![
        codex_meta("11111111-1111-4111-8111-111111111111", "paginated"),
        codex_turn("one"),
        change(
            "edit-1",
            "completed",
            json!({"src/a.rs":{"type":"update","unified_diff":"@@ -1,3 +1,3 @@\n fn a() {\n-    old();\n+    new();\n }\n","move_path":null},
                   "docs/b.md":{"type":"add","content":"# B\nhello\n"}}),
        ),
        change(
            "edit-2",
            "failed",
            json!({"old.txt":{"type":"delete","content":"gone\n"}}),
        ),
        change(
            "edit-3",
            "completed",
            json!({"big.txt":{"type":"add","content":"x".repeat(100_000)}}),
        ),
    ];
    let (_directory, path) = codex_ordered(records);
    let page = conversation(&path, TranscriptAgent::Codex, 100).unwrap();
    let blocks = |index: usize| page.messages[index]["blocks"].clone();
    let first = blocks(0);
    assert_eq!(first[0]["type"], "tool_use");
    assert_eq!(first[0]["name"], "apply_patch");
    assert_eq!(
        first[0]["text"],
        "*** Begin Patch\n*** Add File: docs/b.md\n+# B\n+hello\n*** Update File: src/a.rs\n@@ -1,3 +1,3 @@\n fn a() {\n-    old();\n+    new();\n }\n*** End Patch"
    );
    assert_eq!(
        (
            first[1]["type"].clone(),
            first[1]["id"].clone(),
            first[1]["isError"].clone(),
            first[1]["text"].clone()
        ),
        (
            json!("tool_result"),
            first[0]["id"].clone(),
            json!(false),
            json!("Done!")
        )
    );
    let second = blocks(1);
    assert!(second[0]["text"]
        .as_str()
        .unwrap()
        .contains("*** Delete File: old.txt\n-gone\n"));
    assert_eq!(second[1]["isError"], true);
    // A large new file is cut, and the patch still ends where a reader expects.
    let big = blocks(2)[0]["text"].as_str().unwrap().to_owned();
    assert!(big.len() < 33 * 1024 && big.ends_with("\n*** End Patch"));
}

#[test]
fn codex_sub_agents_run_from_their_start_until_their_recorded_completion() {
    // `SubAgentActivity` items as Codex records them: the agent is named by its thread id and its path.
    let activity = |kind: &str, thread: &str, path: &str, minute: u32| {
        let mut record = codex_event(
            "item_completed",
            json!({"turn_id":"one","item":{"type":"SubAgentActivity","id":format!("{kind}-{thread}"),"kind":kind,"agent_thread_id":thread,"agent_path":path}}),
        );
        record["timestamp"] = json!(format!("2026-01-02T03:{minute:02}:00Z"));
        record
    };
    let records = vec![
        codex_meta("11111111-1111-4111-8111-111111111111", "paginated"),
        codex_turn("one"),
        activity("started", "t-audit", "/root/audit_diff_review", 1),
        activity("started", "t-fix", "/root/fix_plan", 2),
        activity("started", "t-qa", "/root/qa_pass", 2),
        activity("interacted", "t-fix", "/root/fix_plan", 3),
        // Most sub-agents end with their final answer to the parent, not with a `completed` item.
        {
            let mut answer = codex_record(
                "response_item",
                json!({"type":"agent_message","author":"/root/qa_pass","recipient":"/root","content":[{"type":"input_text","text":"Message Type: FINAL_ANSWER\nTask name: /root\nSender: /root/qa_pass\nPayload:\nAll checks pass.\nSecond line"}]}),
            );
            answer["timestamp"] = json!("2026-01-02T03:04:00Z");
            answer
        },
        activity("completed", "t-audit", "/root/audit_diff_review", 5),
        // An end for an agent that was never seen starting changes nothing.
        activity("completed", "t-ghost", "/root/ghost", 6),
    ];
    let (_directory, path) = codex_ordered(records);
    let page =
        serde_json::to_value(conversation(&path, TranscriptAgent::Codex, 100).unwrap()).unwrap();
    let work = page["work"].as_array().unwrap();
    let rows: Vec<_> = work
        .iter()
        .map(|task| {
            (
                task["title"].clone(),
                task["kind"].clone(),
                task["state"].clone(),
            )
        })
        .collect();
    assert_eq!(
        rows,
        [
            (json!("audit_diff_review"), json!("agent"), json!("done")),
            (json!("fix_plan"), json!("agent"), json!("running")),
            (json!("qa_pass"), json!("agent"), json!("done")),
        ]
    );
    assert_eq!(work[0]["startedAt"], "2026-01-02T03:01:00Z");
    assert_eq!(work[0]["endedAt"], "2026-01-02T03:05:00Z");
    assert_eq!(
        (work[2]["last"].clone(), work[2]["endedAt"].clone()),
        (json!("All checks pass."), json!("2026-01-02T03:04:00Z"))
    );
    // A session without sub-agents reports no work.
    let (_directory, plain) = codex_file(&[
        codex_meta("11111111-1111-4111-8111-111111111111", "legacy"),
        codex_turn("one"),
    ]);
    assert!(
        serde_json::to_value(conversation(&plain, TranscriptAgent::Codex, 100).unwrap()).unwrap()
            ["work"]
            .is_null()
    );
}

/// The sub-agent lines of a page as `(kind, text, detail)`.
fn sub_agent_lines(
    page: &lazysh_agent::transcript::TranscriptPage,
) -> Vec<(String, String, String)> {
    page.messages
        .iter()
        .filter(|message| message["role"] == "event")
        .map(|message| {
            let event = &message["event"];
            let text = |field: &str| event[field].as_str().unwrap_or_default().to_owned();
            (text("kind"), text("text"), text("detail"))
        })
        .collect()
}

#[test]
fn codex_sub_agent_calls_mail_waits_and_listings_are_lines_in_their_turn() {
    // A redacted rollout in the shapes Codex 0.174 records for a v2 multi-agent session: the call texts are ciphertext.
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/codex-sub-agents.jsonl");
    let page = conversation(&path, TranscriptAgent::Codex, 100).unwrap();
    let line = |kind: &str, text: &str, detail: &str| {
        (kind.to_owned(), text.to_owned(), detail.to_owned())
    };
    assert_eq!(
        sub_agent_lines(&page),
        [
            line("subAgentStarted", "/root/auth_review", "gpt-test \u{b7} medium"),
            line("subAgentAsked", "/root/auth_review", ""),
            // The wait's result replaces the empty line the call and its item made.
            line("subAgentWaited", "Wait completed.", ""),
            // A readable final answer is shown; the one that is only ciphertext is never read.
            line(
                "subAgentAnswered",
                "/root/auth_review",
                "No auth issue found in the diff.\nSecond line"
            ),
            line("subAgentCompleted", "/root/auth_review", ""),
            line("subAgentStarted", "/root/closure_review", "gpt-test \u{b7} medium"),
            line("subAgentStopped", "/root/closure_review", ""),
            // `followup_task` has no item, and `spawn_agent` without one names the agent as the call did.
            line("subAgentAsked", "/root/closure_review", ""),
            line("subAgentWaited", "Wait timed out.", ""),
            line(
                "subAgentStatus",
                "",
                "/root: running\n/root/auth_review: completed - No auth issue found in the diff.\n/root/closure_review: interrupted"
            ),
            // Mail from a sub-agent is named; the parent's own `NEW_TASK` to it is the call's line.
            line("subAgentSaid", "/root/closure_review", ""),
            line("subAgentStarted", "docs_check", ""),
        ]
    );
    // Ciphertext never reaches the page, and no tool card is made of a sub-agent call.
    let all = serde_json::to_string(&page.messages).unwrap();
    assert!(!all.contains("gAAAA") && !all.contains("tool_use"));
    // The lines sit in the turn between the question and the answer, with ids no other message shares.
    let order: Vec<_> = page
        .messages
        .iter()
        .map(|m| m["role"].as_str().unwrap())
        .collect();
    assert_eq!(order.first(), Some(&"user"));
    assert_eq!(order.last(), Some(&"assistant"));
    let mut seen = std::collections::HashSet::new();
    assert!(page
        .messages
        .iter()
        .all(|m| seen.insert(m["id"].as_str().unwrap().to_owned())));
}

const PARENT: &str = "11111111-1111-4111-8111-111111111111";
const CHILD: &str = "22222222-2222-4222-8222-222222222222";
const FIXTURES: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures");

/// A Codex home with the recorded parent rollout and, when `child` says so, the sub-agent's own rollout in the same day.
fn codex_home_with_sub_agents(
    child: impl Fn(&mut Value),
) -> (tempfile::TempDir, std::path::PathBuf, std::path::PathBuf) {
    let directory = tempfile::tempdir().unwrap();
    let day = directory.path().join("sessions/2026/01/02");
    fs::create_dir_all(&day).unwrap();
    let parent = day.join(format!("rollout-2026-01-02T03-00-00-{PARENT}.jsonl"));
    fs::copy(format!("{FIXTURES}/codex-sub-agents.jsonl"), &parent).unwrap();
    let mut records: Vec<Value> =
        fs::read_to_string(format!("{FIXTURES}/codex-sub-agent-child.jsonl"))
            .unwrap()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
    child(&mut records[0]);
    let path = day.join(format!("rollout-2026-01-02T03-00-03-{CHILD}.jsonl"));
    write(&path, &records);
    (directory, parent, path)
}
fn sub_agent_rows(path: &std::path::Path) -> Vec<Value> {
    let page = conversation(path, TranscriptAgent::Codex, 100).unwrap();
    serde_json::to_value(page).unwrap()["work"]
        .as_array()
        .unwrap()
        .clone()
}

#[test]
fn codex_sub_agent_rows_name_the_agent_and_open_its_own_rollout_of_the_same_codex_home() {
    let (_home, parent, child) = codex_home_with_sub_agents(|_| {});
    let rows = sub_agent_rows(&parent);
    let states: Vec<_> = rows
        .iter()
        .map(|row| {
            (
                row["title"].as_str().unwrap(),
                row["state"].as_str().unwrap(),
            )
        })
        .collect();
    // The interrupt stops the running sub-agent; the one with a recorded end stays done.
    assert_eq!(
        states,
        [("auth_review", "done"), ("closure_review", "stopped")]
    );
    assert_eq!(rows[0]["subtitle"], "Bacon (reviewer)");
    assert_eq!(rows[0]["childPath"], child.to_string_lossy().as_ref());
    // Its lines name it by the nickname and role its own rollout gives; one without a rollout keeps its path.
    let lines = sub_agent_lines(&conversation(&parent, TranscriptAgent::Codex, 100).unwrap());
    let named: Vec<_> = lines.iter().map(|line| line.1.as_str()).collect();
    assert!(named.contains(&"Bacon (reviewer) \u{b7} /root/auth_review"));
    assert!(named.contains(&"/root/closure_review") && !named.contains(&"/root/auth_review"));
    assert!(!serde_json::to_string(&lines)
        .unwrap()
        .contains("agentThread"));
    // A sub-agent whose rollout is not there has a row and nothing to open.
    assert!(rows[1].get("childPath").is_none() && rows[1].get("subtitle").is_none());
    // The path the row carries is read like any other: only the sub-agent's own messages, not the forked history.
    let own = conversation(&child, TranscriptAgent::Codex, 100).unwrap();
    assert_eq!(codex_text(&own), "No auth issue found in the diff.");
}

#[test]
fn a_rollout_that_does_not_name_the_parent_as_its_spawner_is_not_a_sub_agent_of_it() {
    for tamper in [
        (|meta: &mut Value| {
            meta["payload"]["source"]["subagent"]["thread_spawn"]["parent_thread_id"] =
                json!("99999999-9999-4999-8999-999999999999")
        }) as fn(&mut Value),
        |meta| meta["payload"]["source"] = json!("cli"),
        |meta| meta["payload"]["id"] = json!("99999999-9999-4999-8999-999999999999"),
    ] {
        let (_home, parent, _child) = codex_home_with_sub_agents(tamper);
        let rows = sub_agent_rows(&parent);
        assert!(rows[0].get("childPath").is_none() && rows[0].get("subtitle").is_none());
    }
    // Two rollouts for one thread are ambiguous: neither is opened.
    let (home, parent, child) = codex_home_with_sub_agents(|_| {});
    let other = home.path().join("sessions/2026/01/03");
    fs::create_dir_all(&other).unwrap();
    fs::copy(&child, other.join(child.file_name().unwrap())).unwrap();
    assert!(sub_agent_rows(&parent)[0].get("childPath").is_none());
}

#[cfg(unix)]
#[test]
fn a_symlinked_sub_agent_rollout_is_not_opened() {
    let (home, parent, child) = codex_home_with_sub_agents(|_| {});
    let elsewhere = home.path().join("copy.jsonl");
    fs::rename(&child, &elsewhere).unwrap();
    std::os::unix::fs::symlink(&elsewhere, &child).unwrap();
    assert!(sub_agent_rows(&parent)[0].get("childPath").is_none());
}

fn paginated(mut records: Vec<Value>, start: u64) -> Vec<Value> {
    for (offset, record) in records.iter_mut().enumerate() {
        record["ordinal"] = json!(start + offset as u64);
    }
    records
}
fn codex_fork(directory: &std::path::Path) -> (std::path::PathBuf, std::path::PathBuf, Vec<Value>) {
    let root = directory.join("sessions/2026/01/02");
    fs::create_dir_all(&root).unwrap();
    let parent =
        root.join("rollout-2026-01-02T03-04-05-11111111-1111-4111-8111-111111111111.jsonl");
    let child = root.join("rollout-2026-01-02T03-04-06-22222222-2222-4222-8222-222222222222.jsonl");
    let prefix = paginated(
        vec![
            codex_meta("11111111-1111-4111-8111-111111111111", "paginated"),
            codex_turn("parent"),
            codex_item("parent", "UserMessage", "parent-user", "inherited"),
            codex_item("parent", "AgentMessage", "parent-answer", "retained answer"),
        ],
        0,
    );
    write(&parent, &prefix);
    let cutoff = fs::metadata(&parent).unwrap().len();
    let mut all = prefix;
    all.extend(paginated(
        vec![
            codex_turn("abandoned"),
            codex_item(
                "abandoned",
                "UserMessage",
                "abandoned-user",
                "abandoned suffix",
            ),
        ],
        4,
    ));
    write(&parent, &all);
    let mut meta = codex_meta("33333333-3333-4333-8333-333333333333", "paginated");
    meta["payload"]["history_base"] = json!({"thread_id":"11111111-1111-4111-8111-111111111111","end_ordinal_exclusive":4,"end_byte_offset":cutoff});
    let mut child_item = codex_item("child", "UserMessage", "child-user", "fork question");
    child_item["payload"]["thread_id"] = json!("33333333-3333-4333-8333-333333333333");
    let records = paginated(vec![meta, codex_turn("child"), child_item], 4);
    write(&child, &records);
    (parent, child, records)
}
#[test]
fn codex_fork_and_revert_project_only_the_exact_inherited_prefix_and_stable_thread() {
    let dir = tempfile::tempdir().unwrap();
    let (_, child, _) = codex_fork(dir.path());
    let page = conversation(&child, TranscriptAgent::Codex, 100).unwrap();
    assert_eq!(codex_text(&page), "inherited|retained answer|fork question");
    assert_eq!(
        page.branch_id.as_deref(),
        Some("33333333-3333-4333-8333-333333333333")
    );
    assert_eq!(page.next_offset, fs::metadata(&child).unwrap().len());
}
#[test]
fn codex_subagent_context_is_not_child_conversation_and_attached_projection_is_rejected() {
    let dir = tempfile::tempdir().unwrap();
    let (_, child, mut records) = codex_fork(dir.path());
    records[0]["payload"]["subagent_history_start_ordinal"] = json!(5);
    write(&child, &records);
    assert_eq!(
        codex_text(&conversation(&child, TranscriptAgent::Codex, 100).unwrap()),
        "fork question"
    );
    records[0]["payload"]["attached_thread"] = json!(true);
    write(&child, &records);
    assert!(conversation(&child, TranscriptAgent::Codex, 100).is_err());
}
#[test]
fn codex_side_chat_shows_only_its_own_turns_and_needs_no_parent() {
    // Shape recorded by Codex 0.174.0 `/side`: an attached fork with the boundary in its session record.
    let dir = tempfile::tempdir().unwrap();
    let (parent, child, mut records) = codex_fork(dir.path());
    records[0]["payload"]["attached_thread"] = json!(true);
    records[0]["payload"]["forked_from_ordinal_exclusive"] = json!(4);
    write(&child, &records);
    let read = || codex_text(&conversation(&child, TranscriptAgent::Codex, 100).unwrap());
    assert_eq!(read(), "fork question");
    fs::remove_file(parent).unwrap();
    assert_eq!(read(), "fork question");
}
#[test]
fn codex_review_shows_the_review_threads_work_without_its_prompt() {
    use lazysh_agent::transcript::{conversation_window_large, window::Window};
    // Shape recorded by Codex 0.180.0 `/review`: the review runs on its own thread inside the parent rollout.
    let review = |kind: &str, id: &str, text: &str| {
        let mut record = codex_item("review", kind, id, text);
        record["payload"]["thread_id"] = json!("77777777-7777-4777-8777-777777777777");
        record
    };
    let mode = |kind: &str| {
        codex_event(
            "item_completed",
            json!({"turn_id":"outer","item":{"type":kind,"id":kind}}),
        )
    };
    let mut records = vec![
        codex_meta("11111111-1111-4111-8111-111111111111", "paginated"),
        mode("EnteredReviewMode"),
        codex_turn("review"),
        review("UserMessage", "prompt", "current changes"),
        review("AgentMessage", "work", "reading the diff"),
        mode("ExitedReviewMode"),
        codex_item("outer", "AgentMessage", "result", "no findings"),
    ];
    let (_directory, path) = codex_ordered(records.clone());
    assert_eq!(
        codex_text(&conversation(&path, TranscriptAgent::Codex, 100).unwrap()),
        "reading the diff|no findings"
    );
    // The indexed read of a rollout over the plain bound admits the same records.
    let hidden = codex_record(
        "response_item",
        json!({"type":"hidden","data":"x".repeat(1024 * 1024)}),
    );
    records.splice(1..1, vec![hidden; 17]);
    let (_directory, path) = codex_ordered(records);
    let page = conversation_window_large(
        &path,
        TranscriptAgent::Codex,
        100,
        false,
        &Window::Tail,
        true,
    )
    .unwrap();
    assert_eq!(codex_text(&page), "reading the diff|no findings");
}
#[test]
fn codex_lineage_rejects_missing_ambiguous_cutoff_unknown_mode_and_ordinal_gaps() {
    for case in [
        "missing",
        "ambiguous",
        "byte-cutoff",
        "ordinal-cutoff",
        "unknown-mode",
        "ordinal-gap",
        "missing-ordinal",
        "wrong-thread",
        "missing-turn",
        "invalid-tool-body",
        "missing-tool-name",
        "missing-plan-text",
    ] {
        let dir = tempfile::tempdir().unwrap();
        let (parent, child, mut records) = codex_fork(dir.path());
        match case {
            "missing" => fs::remove_file(&parent).unwrap(),
            "ambiguous" => {
                fs::copy(
                    &parent,
                    parent
                        .with_file_name("rollout-other-11111111-1111-4111-8111-111111111111.jsonl"),
                )
                .unwrap();
            }
            "byte-cutoff" => {
                records[0]["payload"]["history_base"]["end_byte_offset"] = json!(1);
            }
            "ordinal-cutoff" => {
                records[0]["payload"]["history_base"]["end_ordinal_exclusive"] = json!(3);
            }
            "unknown-mode" => {
                records[0]["payload"]["history_mode"] = json!("future");
            }
            "invalid-tool-body" | "missing-tool-name" => {
                records[2]["payload"]["item"]["type"] = json!("FunctionCallOutput");
                records[2]["payload"]["item"]["output"] = if case == "invalid-tool-body" {
                    json!({"unknown":"unsupported"})
                } else {
                    json!("done")
                };
                if case == "invalid-tool-body" {
                    records[2]["payload"]["item"]["name"] = json!("inspect");
                }
            }
            "missing-plan-text" => {
                records[2]["payload"]["item"]["type"] = json!("Plan");
            }
            "wrong-thread" => {
                records[2]["payload"]["thread_id"] = json!("99999999-9999-4999-8999-999999999999");
            }
            "missing-turn" => {
                records[2]["payload"]
                    .as_object_mut()
                    .unwrap()
                    .remove("turn_id");
            }
            "ordinal-gap" => {
                records[1]["ordinal"] = json!(999);
            }
            _ => {
                records[1].as_object_mut().unwrap().remove("ordinal");
            }
        }
        write(&child, &records);
        assert!(
            conversation(&child, TranscriptAgent::Codex, 100).is_err(),
            "accepted {case}"
        );
    }
}
#[test]
fn codex_rollback_counts_empty_and_compaction_only_turns_and_recent_limit_is_explicit() {
    let (_directory, path) = codex_file(&[
        codex_meta("11111111-1111-4111-8111-111111111111", "legacy"),
        codex_turn("one"),
        codex_event("user_message", json!({"message":"keep"})),
        codex_turn("empty"),
        codex_turn("compaction"),
        codex_record("compacted", json!({"message":"PRIVATE"})),
        codex_event("thread_rolled_back", json!({"num_turns":2})),
        codex_turn("last"),
        codex_event("user_message", json!({"message":"last"})),
    ]);
    let page = conversation(&path, TranscriptAgent::Codex, 1).unwrap();
    assert_eq!(codex_text(&page), "last");
    assert!(page.truncated);
    assert!(!page.has_more);
    assert_eq!(
        codex_text(&conversation(&path, TranscriptAgent::Codex, 100).unwrap()),
        "keep|last"
    );
}
#[test]
fn codex_goal_and_compaction_records_become_event_lines_once() {
    let goal = |status: &str, used: u64| {
        codex_event(
            "thread_goal_updated",
            json!({"goal":{"objective":"Fix the build","status":status,"tokensUsed":used}}),
        )
    };
    let (_directory, path) = codex_file(&[
        codex_meta("11111111-1111-4111-8111-111111111111", "legacy"),
        codex_turn("one"),
        goal("active", 0),
        codex_event("user_message", json!({"message":"go"})),
        goal("active", 10),
        goal("paused", 11),
        codex_record("compacted", json!({"message":"PRIVATE"})),
        goal("complete", 12),
    ]);
    let page = conversation(&path, TranscriptAgent::Codex, 100).unwrap();
    let lines: Vec<Value> = page
        .messages
        .iter()
        .map(|message| {
            if message["role"] == "event" {
                json!([message["event"]["kind"], message["event"]["text"]])
            } else {
                json!(message["role"])
            }
        })
        .collect();
    assert_eq!(
        lines,
        vec![
            json!(["goal", "Fix the build"]),
            json!("user"),
            json!(["compacted", ""]),
            json!(["goalMet", "Fix the build"]),
        ]
    );
    assert!(!serde_json::to_string(&page.messages)
        .unwrap()
        .contains("PRIVATE"));
}
#[test]
fn codex_goal_state_survives_paging_and_tracks_updates_and_clear() {
    use lazysh_agent::transcript::{conversation_window_large, window::Window};
    let meta = || codex_meta("11111111-1111-4111-8111-111111111111", "legacy");
    let goal = |objective: &str, status: &str, used: u64| {
        codex_event(
            "thread_goal_updated",
            json!({"goal":{"objective":objective,"status":status,"tokensUsed":used,"tokenBudget":100,"timeUsedSeconds":90}}),
        )
    };
    for large in [false, true] {
        for status in ["active", "paused", "complete", "blocked", "budget_limited"] {
            let (_dir, path) = codex_file(&[
                meta(),
                codex_turn("one"),
                goal("old", "active", 3),
                codex_event("user_message", json!({"message":"first"})),
                goal("new", status, 17),
                codex_event("agent_message", json!({"message":"last"})),
            ]);
            let page = conversation_window_large(
                &path,
                TranscriptAgent::Codex,
                1,
                false,
                &Window::Start,
                large,
            )
            .unwrap();
            let state = &page.session.as_ref().unwrap()["goal"];
            assert_eq!(state["objective"], "new");
            assert_eq!(state["status"], status);
            assert_eq!(state["tokensUsed"], 17);
            assert_eq!(state["tokenBudget"], 100);
        }
        let (_dir, path) = codex_file(&[
            meta(),
            codex_turn("one"),
            goal("old", "active", 3),
            codex_event("thread_goal_cleared", json!({})),
        ]);
        let page = conversation_window_large(
            &path,
            TranscriptAgent::Codex,
            1,
            false,
            &Window::Tail,
            large,
        )
        .unwrap();
        assert!(page
            .session
            .as_ref()
            .is_none_or(|session| session.get("goal").is_none()));
    }
}

#[test]
fn codex_complete_lines_are_followable_without_admitting_a_partial_tail() {
    use std::io::Write;
    let (_directory, path) = codex_file(&[
        codex_meta("11111111-1111-4111-8111-111111111111", "legacy"),
        codex_turn("one"),
        codex_event("user_message", json!({"message":"complete"})),
    ]);
    let complete = fs::metadata(&path).unwrap().len();
    let mut file = fs::OpenOptions::new().append(true).open(&path).unwrap();
    let tail =
        serde_json::to_vec(&codex_event("agent_message", json!({"message":"answer é"}))).unwrap();
    file.write_all(&tail).unwrap();
    let page = conversation(&path, TranscriptAgent::Codex, 100).unwrap();
    assert_eq!(codex_text(&page), "complete");
    assert_eq!(page.next_offset, complete);
    file.write_all(b"\n").unwrap();
    assert_eq!(
        codex_text(&conversation(&path, TranscriptAgent::Codex, 100).unwrap()),
        "complete|answer é"
    );
}

#[test]
fn codex_cli_uses_the_same_recorded_projection_and_rejects_other_reader_options() {
    let (directory, path) = codex_file(&[
        codex_meta("11111111-1111-4111-8111-111111111111", "legacy"),
        codex_turn("one"),
        codex_event("agent_message", json!({"message":"recorded answer"})),
    ]);
    for option in [
        None,
        // The opt-in is admitted for Codex conversations: same text, plus previews only where an image was attached.
        Some("--inline-images"),
        Some("--checkpoint=invalid"),
        Some("--offset=1"),
    ] {
        let mut command = Command::new(env!("CARGO_BIN_EXE_lazysh-agent"));
        command
            .env("LAZYSH_STATE_DIR", directory.path().join("state"))
            .args([
                "transcript",
                "--agent",
                "codex",
                "--view",
                "conversation",
                "--path",
            ])
            .arg(&path);
        if let Some(option) = option {
            command.arg(option);
        }
        let output = command.output().unwrap();
        assert_eq!(
            output.status.success(),
            matches!(option, None | Some("--inline-images")),
            "{option:?}"
        );
        if output.status.success() {
            let page: Value = serde_json::from_slice(&output.stdout).unwrap();
            assert_eq!(page["view"], "active_branch");
            assert_eq!(page["agent"], "codex");
            assert_eq!(page["messages"][0]["blocks"][0]["text"], "recorded answer");
        }
    }
}
#[test]
fn codex_recorded_commands_and_public_summaries_do_not_publish_raw_reasoning_or_media_urls() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("recorded.jsonl");
    let records = paginated(
        vec![
            codex_meta("11111111-1111-4111-8111-111111111111", "paginated"),
            codex_turn("one"),
            codex_event(
                "item_completed",
                json!({"turn_id":"one","item":{"type":"CommandExecution","id":"call-1","command":["false"],"status":"failed","aggregated_output":"original output","exit_code":1}}),
            ),
            codex_event(
                "item_completed",
                json!({"turn_id":"one","item":{"type":"Reasoning","id":"summary","summary_text":["public summary"],"raw_content":["PRIVATE REASONING"]}}),
            ),
            codex_event(
                "item_completed",
                json!({"turn_id":"one","item":{"type":"FunctionCallOutput","id":"call-2","name":"inspect","output":[{"type":"input_text","text":"public result"},{"type":"input_image","image_url":"https://example.invalid/PRIVATE"},{"type":"thinking","thinking":"PRIVATE UNSUPPORTED BLOCK"}]}}),
            ),
            codex_event(
                "item_completed",
                json!({"turn_id":"one","item":{"type":"DynamicToolCall","id":"call-3","tool":"fixture","arguments":{},"content_items":[{"type":"inputText","text":"dynamic result"},{"type":"inputImage","imageUrl":"PRIVATE MEDIA"}],"success":true}}),
            ),
        ],
        0,
    );
    write(&path, &records);
    let page = conversation(&path, TranscriptAgent::Codex, 100).unwrap();
    assert_eq!(page.messages[0]["blocks"][1]["isError"], true);
    let serialized = serde_json::to_string(&page).unwrap();
    assert!(
        serialized.contains("public summary")
            && serialized.contains("public result")
            && serialized.contains("dynamic result")
    );
    assert!(!serialized.contains("PRIVATE") && !serialized.contains("https://"));
}
#[test]
fn codex_reference_never_follows_symlinks_or_unbounded_export_scope() {
    let dir = tempfile::tempdir().unwrap();
    let (parent, child, records) = codex_fork(dir.path());
    let outside = dir.path().join("export.jsonl");
    write(&outside, &records);
    assert!(conversation(&outside, TranscriptAgent::Codex, 100).is_err());
    let traversal = child.parent().unwrap().join("../../../../export.jsonl");
    assert!(
        conversation(&traversal, TranscriptAgent::Codex, 100).is_err(),
        "a lexical sessions ancestor must not expand an outside export's scope"
    );
    #[cfg(unix)]
    {
        let moved = parent.with_extension("retained");
        fs::rename(&parent, &moved).unwrap();
        std::os::unix::fs::symlink(&moved, &parent).unwrap();
        assert!(conversation(&child, TranscriptAgent::Codex, 100).is_err());
        assert!(conversation(&parent, TranscriptAgent::Codex, 100).is_err());
    }
}

#[test]
fn codex_late_tool_completion_stays_in_its_original_turn_when_a_newer_turn_is_rolled_back() {
    let (_directory, path) = codex_file(&[
        codex_meta("11111111-1111-4111-8111-111111111111", "legacy"),
        codex_turn("first"),
        codex_event("user_message", json!({"message":"keep question"})),
        codex_turn("second"),
        codex_event("user_message", json!({"message":"discarded question"})),
        codex_event(
            "exec_command_end",
            json!({"turn_id":"first","call_id":"command-1","command":["printf","done"],"aggregated_output":"command preserved","exit_code":0}),
        ),
        codex_event(
            "mcp_tool_call_end",
            json!({"turn_id":"first","call_id":"mcp-1","invocation":{"tool":"inspect","arguments":{}},"result":{"Ok":{"content":[{"type":"text","text":"mcp preserved"},{"type":"image","data":"PRIVATE MEDIA"}]}}}),
        ),
        codex_event(
            "dynamic_tool_call_response",
            json!({"turn_id":"second","call_id":"dynamic-1","tool":"inspect","arguments":{},"content_items":[{"type":"inputText","text":"discarded result"}],"success":true}),
        ),
        codex_event("thread_rolled_back", json!({"num_turns":1})),
    ]);
    let page = conversation(&path, TranscriptAgent::Codex, 100).unwrap();
    let text = codex_text(&page);
    assert!(
        text.contains("keep question")
            && text.contains("command preserved")
            && text.contains("mcp preserved")
    );
    assert!(!text.contains("discarded") && !text.contains("PRIVATE"));
}

#[test]
fn codex_prefix_chains_have_a_bounded_source_budget() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("sessions/2026/01/02");
    fs::create_dir_all(&root).unwrap();
    let mut previous: Option<(String, u64, u64)> = None;
    for index in 1..=17 {
        let physical = format!("{index:08x}-1111-4111-8111-111111111111");
        let path = root.join(format!("rollout-2026-01-02T03-04-05-{physical}.jsonl"));
        let mut meta = codex_meta("11111111-1111-4111-8111-111111111111", "paginated");
        let start = if let Some((id, end, bytes)) = &previous {
            meta["payload"]["history_base"] =
                json!({"thread_id":id,"end_ordinal_exclusive":end,"end_byte_offset":bytes});
            *end
        } else {
            0
        };
        let turn = format!("turn-{index}");
        let records = paginated(
            vec![
                meta,
                codex_turn(&turn),
                codex_item(
                    &turn,
                    "UserMessage",
                    &format!("user-{index}"),
                    "recorded question",
                ),
            ],
            start,
        );
        write(&path, &records);
        if index == 16 {
            assert_eq!(
                conversation(&path, TranscriptAgent::Codex, 100)
                    .unwrap()
                    .messages
                    .len(),
                16
            );
        }
        if index == 17 {
            assert!(conversation(&path, TranscriptAgent::Codex, 100).is_err());
        }
        previous = Some((physical, start + 3, fs::metadata(&path).unwrap().len()));
    }
}

#[test]
fn codex_item_ids_are_scoped_to_their_turn_for_client_row_identity() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("recorded.jsonl");
    write(
        &path,
        &paginated(
            vec![
                codex_meta("11111111-1111-4111-8111-111111111111", "paginated"),
                codex_turn("one"),
                codex_item("one", "UserMessage", "reused", "first question"),
                codex_event("task_complete", json!({"turn_id":"one"})),
                codex_turn("two"),
                codex_item("two", "UserMessage", "reused", "second question"),
            ],
            0,
        ),
    );
    let page = conversation(&path, TranscriptAgent::Codex, 100).unwrap();
    assert_eq!(codex_text(&page), "first question|second question");
    assert_eq!(
        ids(&page)
            .into_iter()
            .collect::<std::collections::HashSet<_>>()
            .len(),
        2
    );
}

#[test]
fn shared_synthetic_android_codex_conversation_matches_original_messages() {
    let specification = recorded_conversations::specification();
    let expected = recorded_conversations::messages(&specification, "codex");
    let mut records = vec![
        codex_meta(
            specification["codexThreadId"].as_str().unwrap(),
            "paginated",
        ),
        codex_turn("owned"),
    ];
    for message in &expected {
        records.push(codex_item(
            "owned",
            if message["role"] == "user" {
                "UserMessage"
            } else {
                "AgentMessage"
            },
            message["id"].as_str().unwrap(),
            message["text"].as_str().unwrap(),
        ));
    }
    let (_directory, path) = codex_file(&paginated(records, 0));
    let page = conversation(&path, TranscriptAgent::Codex, 50).unwrap();
    assert_eq!(
        page.branch_id.as_deref(),
        specification["codexThreadId"].as_str()
    );
    recorded_conversations::assert_messages(&page.messages, &expected);
}

fn queue_operation(operation: &str, content: &str, at: &str) -> Value {
    json!({"type":"queue-operation","operation":operation,"timestamp":at,"sessionId":"s","content":content})
}
fn queued_text(page: &lazysh_agent::transcript::TranscriptPage) -> Vec<&str> {
    page.queued
        .iter()
        .map(|entry| entry["text"].as_str().unwrap())
        .collect()
}

#[test]
fn prompts_typed_while_the_agent_works_are_queued_until_they_are_taken() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("session.jsonl");
    let mut records = vec![
        message("root", None, "user", "first"),
        queue_operation("enqueue", "then run the tests", "2026-11-11T10:00:00Z"),
        queue_operation("enqueue", "and update the docs", "2026-11-11T10:00:05Z"),
        // Text the harness injects is not something a person typed.
        queue_operation(
            "enqueue",
            "<task-notification>done</task-notification>",
            "2026-11-11T10:00:06Z",
        ),
    ];
    write(&path, &records);
    let page = conversation(&path, TranscriptAgent::Claude, 50).unwrap();
    assert_eq!(
        queued_text(&page),
        ["then run the tests", "and update the docs"]
    );
    assert_eq!(page.queued[0]["timestamp"], "2026-11-11T10:00:00Z");
    // The oldest is taken and shows up as the user's message in the same step.
    records.push(queue_operation(
        "dequeue",
        "then run the tests",
        "2026-11-11T10:00:10Z",
    ));
    records.push(message("taken", Some("root"), "user", "then run the tests"));
    write(&path, &records);
    let page = conversation(&path, TranscriptAgent::Claude, 50).unwrap();
    assert_eq!(queued_text(&page), ["and update the docs"]);
    assert_eq!(ids(&page), ["root", "taken"]);
    // Removing an entry by its text, and emptying the queue.
    records.push(queue_operation("enqueue", "extra", "2026-11-11T10:00:11Z"));
    records.push(queue_operation("remove", "extra", "2026-11-11T10:00:12Z"));
    write(&path, &records);
    assert_eq!(
        queued_text(&conversation(&path, TranscriptAgent::Claude, 50).unwrap()),
        ["and update the docs"]
    );
    records.push(queue_operation("popAll", "", "2026-11-11T10:00:13Z"));
    write(&path, &records);
    let page = conversation(&path, TranscriptAgent::Claude, 50).unwrap();
    assert!(page.queued.is_empty());
    // An empty queue is not serialised, so older clients see the page they always saw.
    assert!(serde_json::to_value(&page).unwrap().get("queued").is_none());
}

#[test]
fn a_long_queue_keeps_its_first_entries_and_bounds_each_text() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("session.jsonl");
    let mut records = vec![message("root", None, "user", "first")];
    for index in 0..30 {
        records.push(queue_operation(
            "enqueue",
            &format!("{index}{}", "世".repeat(3000)),
            "2026-11-11T10:00:00Z",
        ));
    }
    write(&path, &records);
    let page = conversation(&path, TranscriptAgent::Claude, 50).unwrap();
    assert_eq!(page.queued.len(), 20);
    assert!(page.queued[0]["text"].as_str().unwrap().len() <= 4096);
    assert!(page.queued[0]["text"].as_str().unwrap().starts_with("0世"));
}

#[test]
fn history_command_lists_one_folder_and_honors_the_discovery_setting() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("projects");
    let state = directory.path().join("companion-state");
    fs::create_dir_all(root.join("-work-app")).unwrap();
    fs::create_dir_all(root.join("-work-other")).unwrap();
    write(
        &root.join("-work-app/11111111-1111-4111-8111-111111111111.jsonl"),
        &[
            json!({"type":"user","cwd":"/work/app","message":{"content":"SECRET prompt"}}),
            json!({"type":"ai-title","aiTitle":"Fix the build"}),
        ],
    );
    write(
        &root.join("-work-other/22222222-2222-4222-8222-222222222222.jsonl"),
        &[json!({"type":"user","cwd":"/work/other"})],
    );
    let run = |folder: &str| {
        Command::new(env!("CARGO_BIN_EXE_lazysh-agent"))
            .env("LAZYSH_STATE_DIR", &state)
            .args(["history", "--agent", "claude", "--folder", folder, "--root"])
            .arg(&root)
            .output()
            .unwrap()
    };
    let output = run("/work/app");
    assert!(output.status.success());
    let page: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(page["sessions"].as_array().unwrap().len(), 1);
    assert_eq!(page["sessions"][0]["title"], "Fix the build");
    assert_eq!(
        page["sessions"][0]["sessionId"],
        "11111111-1111-4111-8111-111111111111"
    );
    assert!(!String::from_utf8_lossy(&output.stdout).contains("SECRET"));
    assert!(!run("relative/path").status.success());
    // Turning transcript discovery off turns the list off with it.
    let settings = Command::new(env!("CARGO_BIN_EXE_lazysh-agent"))
        .env("LAZYSH_STATE_DIR", &state)
        .args(["settings", "show"])
        .output()
        .unwrap();
    let revision = serde_json::from_slice::<Value>(&settings.stdout).unwrap()["revision"]
        .as_u64()
        .unwrap();
    let off = Command::new(env!("CARGO_BIN_EXE_lazysh-agent"))
        .env("LAZYSH_STATE_DIR", &state)
        .args([
            "settings",
            "update",
            "--expected-revision",
            &revision.to_string(),
            "--transcript-discovery-enabled",
            "false",
            "--recorded-usage-enabled",
            "true",
            "--device-tools-enabled",
            "true",
        ])
        .output()
        .unwrap();
    assert!(
        off.status.success(),
        "{}",
        String::from_utf8_lossy(&off.stderr)
    );
    assert!(!run("/work/app").status.success());
}

#[test]
fn claude_goal_status_follows_its_active_conversation_branch() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("session.jsonl");
    let goal = |id: &str, parent: &str, objective: &str, met: bool| {
        json!({"type":"attachment","uuid":id,"parentUuid":parent,
        "timestamp":"2026-11-11T10:12:00Z", "attachment":{"type":"goal_status","condition":objective,"met":met}})
    };
    for met in [false, true] {
        write(
            &path,
            &[
                message("root", None, "user", "hello"),
                goal("one", "root", "Old goal", false),
                goal("two", "one", "New goal", met),
                message("answer", Some("two"), "assistant", "done"),
            ],
        );
        let page = conversation(&path, TranscriptAgent::Claude, 1).unwrap();
        let state = &page.session.as_ref().unwrap()["goal"];
        assert_eq!(state["objective"], "New goal");
        assert_eq!(state["status"], if met { "complete" } else { "active" });
        assert_eq!(state["updatedAt"], "2026-11-11T10:12:00Z");
    }
}

#[test]
fn claude_page_lists_what_the_session_loaded_without_copying_any_text() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("session.jsonl");
    let attachment = |id: &str, parent: &str, value: Value| json!({"type":"attachment","uuid":id,"parentUuid":parent,"attachment":value});
    write(
        &path,
        &[
            message("root", None, "user", "hello"),
            attachment(
                "a1",
                "root",
                json!({"type":"mcp_instructions_delta","addedNames":["ai-memory"],"addedBlocks":["PRIVATE instructions"]}),
            ),
            attachment(
                "a2",
                "a1",
                json!({"type":"deferred_tools_delta","addedNames":["mcp__ai-memory__memory_query"],"failedMcpServers":[{"name":"codegraph","error":"PRIVATE error"}]}),
            ),
            attachment(
                "a3",
                "a2",
                json!({"type":"skill_listing","isInitial":true,"names":["handoff"],"content":"PRIVATE descriptions"}),
            ),
            attachment(
                "a4",
                "a3",
                json!({"type":"instructions","files":[{"path":"/home/me/.claude/CLAUDE.md","type":"User","content":"PRIVATE rules"}]}),
            ),
            message("answer", Some("a4"), "assistant", "hi"),
        ],
    );
    let page = conversation(&path, TranscriptAgent::Claude, 50).unwrap();
    assert_eq!(
        page.session.as_ref().unwrap()["info"],
        json!({
            "mcp":[{"name":"ai-memory","state":"connected","toolCount":1},{"name":"codegraph","state":"failed"}],
            "skills":["handoff"],
            "instructionFiles":[{"name":".claude/CLAUDE.md","kind":"User"}],
        })
    );
    assert!(!serde_json::to_string(&page.session)
        .unwrap()
        .contains("PRIVATE"));
    // A session with no such records has no `info`.
    write(&path, &[message("root", None, "user", "hello")]);
    assert!(conversation(&path, TranscriptAgent::Claude, 50)
        .unwrap()
        .session
        .is_none());
}
