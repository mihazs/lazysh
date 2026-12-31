use lazysh_agent::transcript::{conversation, read_page, TranscriptAgent};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{fs::OpenOptions, io::Write};
#[path = "support/json_output.rs"]
mod json_output;
#[path = "support/jsonl.rs"]
mod jsonl;
#[path = "support/user_prompts.rs"]
mod user_prompts;
use user_prompts::user_prompts;

fn event(tag: &str, fields: Value) -> Value {
    let mut update = fields;
    update["sessionUpdate"] = json!(tag);
    let method = if matches!(
        tag,
        "rewind_marker"
            | "compaction_checkpoint"
            | "turn_completed"
            | "future_timeline"
            | "goal_updated"
    ) {
        "_x.ai/session/update"
    } else {
        "session/update"
    };
    json!({"timestamp":1,"method":method,"params":{"sessionId":"owned-fixture","update":update}})
}
fn prompt(index: u64, text: &str) -> Value {
    event(
        "user_message_chunk",
        json!({"content":{"type":"text","text":text},"_meta":{"promptIndex":index}}),
    )
}
fn chunk(text: &str) -> Value {
    event(
        "agent_message_chunk",
        json!({"content":{"type":"text","text":text}}),
    )
}
fn run(events: &[Value]) -> Value {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("updates.jsonl");
    jsonl::write(&path, events);
    serde_json::to_value(conversation(&path, TranscriptAgent::GrokAcp, 100).unwrap()).unwrap()
}
#[test]
fn grok_mode_updates_follow_the_active_branch_without_guessing() {
    let mode = |value: &str| event("current_mode_update", json!({"currentModeId":value}));
    assert!(run(&[prompt(0, "start")])["session"].is_null());
    assert_eq!(
        run(&[prompt(0, "start"), mode("plan")])["session"]["mode"],
        "plan"
    );
    assert_eq!(
        run(&[prompt(0, "start"), mode("plan"), mode("default")])["session"]["mode"],
        "default"
    );
    assert_eq!(
        run(&[prompt(0, "start"), mode("ask")])["session"]["mode"],
        "ask"
    );
    assert!(run(&[prompt(0, "start"), mode("plan"), mode("future_mode")])["session"].is_null());
    let rewound = run(&[
        prompt(0, "start"),
        mode("plan"),
        prompt(1, "abandon"),
        mode("default"),
        event("rewind_marker", json!({"target_prompt_index":1})),
    ]);
    assert_eq!(rewound["session"]["mode"], "plan");
}

#[test]
fn grok_goal_updates_follow_the_active_branch_and_clear() {
    let goal = |objective: &str, status: &str| {
        event(
            "goal_updated",
            json!({
                "goal_id":"goal-1", "objective":objective, "status":status, "phase":"executing",
                "tokens_used":42, "token_budget":100, "elapsed_ms":3200
            }),
        )
    };
    let active = run(&[prompt(0, "start"), goal("Ship safely", "active")]);
    assert_eq!(active["session"]["goal"]["objective"], "Ship safely");
    assert_eq!(active["session"]["goal"]["status"], "active");
    assert_eq!(active["session"]["goal"]["tokensUsed"], 42);
    assert_eq!(active["session"]["goal"]["tokenBudget"], 100);
    assert_eq!(
        active["session"]["goal"]["updatedAt"],
        "1970-01-01T00:00:01Z"
    );
    assert_eq!(active["session"]["goal"]["timeUsedSeconds"], 3);
    for (status, expected) in [
        ("user_paused", "paused"),
        ("paused", "paused"),
        ("doom_loop_paused", "paused"),
        ("back_off_paused", "paused"),
        ("no_progress_paused", "paused"),
        ("infra_paused", "paused"),
        ("blocked", "blocked"),
        ("budget_limited", "budget_limited"),
        ("complete", "complete"),
    ] {
        let result = run(&[
            prompt(0, "start"),
            goal("Ship safely", "active"),
            goal("Ship safely", status),
        ]);
        assert_eq!(result["session"]["goal"]["status"], expected);
    }
    let cleared = run(&[
        prompt(0, "start"),
        goal("Ship safely", "active"),
        goal("", "cleared"),
    ]);
    assert!(cleared["session"].is_null());
    for invalid in [
        goal("", "active"),
        goal("Ship safely", "future_status"),
        goal(&"x".repeat(16_385), "active"),
    ] {
        assert!(run(&[prompt(0, "start"), goal("Old", "active"), invalid])["session"].is_null());
    }
    let resumed = run(&[
        prompt(0, "start"),
        goal("Old", "user_paused"),
        goal("New", "active"),
    ]);
    assert_eq!(resumed["session"]["goal"]["objective"], "New");
    assert_eq!(resumed["session"]["goal"]["status"], "active");
    let rewound = run(&[
        prompt(0, "start"),
        goal("Keep", "active"),
        prompt(1, "abandon"),
        goal("Discard", "complete"),
        event("rewind_marker", json!({"target_prompt_index":1})),
    ]);
    assert_eq!(rewound["session"]["goal"]["objective"], "Keep");
    let both = run(&[
        prompt(0, "start"),
        event("current_mode_update", json!({"currentModeId":"plan"})),
        goal("Ship safely", "active"),
    ]);
    assert_eq!(both["session"]["mode"], "plan");
    assert_eq!(both["session"]["goal"]["objective"], "Ship safely");
}

#[test]
fn streamed_chunks_and_tool_replacements_form_one_recorded_timeline() {
    let result = run(&[
        prompt(0, "Inspect "),
        prompt(0, "source"),
        chunk("Hel"),
        chunk("lo"),
        event(
            "tool_call",
            json!({"toolCallId":"t","title":"Read","rawInput":{"path":"never-open"},"status":"pending"}),
        ),
        event(
            "tool_call_update",
            json!({"toolCallId":"t","status":"in_progress","rawOutput":"obsolete"}),
        ),
        event(
            "tool_call_update",
            json!({"toolCallId":"t","title":"Read complete","content":[{"type":"content","content":{"type":"text","text":"final"}}],"status":"completed"}),
        ),
        chunk("Done"),
    ]);
    let messages = result["messages"].as_array().unwrap();
    assert_eq!(messages.len(), 4);
    assert_eq!(messages[0]["blocks"][0]["text"], "Inspect source");
    assert_eq!(messages[1]["blocks"][0]["text"], "Hello");
    assert_eq!(messages[2]["blocks"][0]["name"], "Read complete");
    assert_eq!(messages[2]["blocks"][0]["text"], r#"{"path":"never-open"}"#);
    assert_eq!(messages[2]["blocks"][1]["text"], "final");
    assert_eq!(messages[2]["blocks"][1]["status"], "completed");
    assert_eq!(result["view"], "active_branch");
    assert_eq!(result["truncated"], false);
}
#[test]
fn a_plan_update_becomes_the_shared_plan_card_and_a_replacement_is_a_new_card() {
    let plan = |entries: Value| event("plan", json!({"entries":entries}));
    let result = run(&[
        prompt(0, "Fix it"),
        plan(json!([
            {"content":"Read the module","status":"completed","priority":"high"},
            {"content":"Write the fix","status":"in_progress","priority":"medium"}
        ])),
        plan(json!([
            {"content":"Read the module","status":"completed","priority":"high"},
            {"content":"Write the fix","status":"completed","priority":"medium"}
        ])),
    ]);
    let cards: Vec<Value> = result["messages"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|message| message["blocks"].as_array().unwrap().clone())
        .filter(|block| block["type"] == "tool_use")
        .map(|block| block["card"].clone())
        .collect();
    assert_eq!(cards.len(), 2);
    assert_eq!(cards[1]["kind"], "plan");
    assert_eq!(
        cards[1]["entries"],
        json!([
            {"text":"Read the module","status":"completed"},
            {"text":"Write the fix","status":"completed"}
        ])
    );
    assert_eq!(cards[0]["entries"][1]["status"], "in_progress");
}

#[test]
fn a_plan_with_a_status_the_card_does_not_know_fails_the_conversation_and_keeps_records() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("updates.jsonl");
    jsonl::write(
        &path,
        &[
            prompt(0, "Fix it"),
            event(
                "plan",
                json!({"entries":[{"content":"Write the fix","status":"blocked","priority":"high"}]}),
            ),
        ],
    );
    assert!(conversation(&path, TranscriptAgent::GrokAcp, 100).is_err());
    assert!(read_page(&path, TranscriptAgent::GrokAcp, 0, 100).is_ok());
}

#[test]
fn rewind_removes_abandoned_tool_updates_and_compaction_never_fetches_paths() {
    let result = run(&[
        prompt(0, "first"),
        event(
            "tool_call",
            json!({"toolCallId":"t","title":"Read","status":"pending"}),
        ),
        event(
            "compaction_checkpoint",
            json!({"checkpoint_file":"/forbidden","schema_version":1,"prompt_index_at_compaction":1}),
        ),
        prompt(1, "abandoned"),
        event(
            "tool_call_update",
            json!({"toolCallId":"t","status":"failed"}),
        ),
        event("rewind_marker", json!({"target_prompt_index":1})),
        prompt(1, "replacement"),
        chunk("new branch"),
    ]);
    let encoded = result.to_string();
    assert!(!encoded.contains("abandoned"));
    assert!(!encoded.contains("forbidden"));
    assert!(!encoded.contains("failed"));
    assert!(encoded.contains("pending"));
    assert!(encoded.contains("replacement"));
    assert!(result["branchId"]
        .as_str()
        .unwrap()
        .starts_with("grok-rewind-"));
    let empty = run(&[
        prompt(0, "discard"),
        event("rewind_marker", json!({"target_prompt_index":0})),
    ]);
    assert_eq!(empty["messages"], json!([]));
}
#[test]
fn a_grok_compaction_is_one_event_line_and_thinking_stays_a_thinking_block() {
    let thought = event(
        "agent_thought_chunk",
        json!({"content":{"type":"text","text":"weighing it"}}),
    );
    let checkpoint = event(
        "compaction_checkpoint",
        json!({"checkpoint_file":"compaction_checkpoints/owned.json","schema_version":1,"prompt_index_at_compaction":1}),
    );
    let before = [prompt(0, "first"), thought, checkpoint, prompt(1, "second")];
    let messages = run(&before)["messages"].clone();
    assert_eq!(messages[1]["blocks"][0]["type"], "thinking");
    assert_eq!(messages[2]["role"], "event");
    assert_eq!(messages[2]["event"], json!({"kind":"compacted","text":""}));
    assert_eq!(messages.as_array().unwrap().len(), 4);
    // A rewind to before the compaction takes its line with it.
    let mut rewound = before.to_vec();
    rewound.push(event("rewind_marker", json!({"target_prompt_index":0})));
    assert_eq!(run(&rewound)["messages"], json!([]));
}

#[test]
fn explicit_empty_output_clears_unknown_status_is_not_a_stale_known_status() {
    let result = run(&[
        event(
            "tool_call",
            json!({"toolCallId":"t","title":"Read","status":"pending","content":[{"type":"content","content":{"type":"text","text":"old"}}]}),
        ),
        event(
            "tool_call_update",
            json!({"toolCallId":"t","content":[],"status":"future"}),
        ),
    ]);
    assert_eq!(result["messages"][0]["blocks"].as_array().unwrap().len(), 1);
    assert!(result["messages"][0]["blocks"][0].get("status").is_none());
}
#[test]
fn an_acp_update_the_reader_does_not_know_is_a_labelled_line_without_its_payload() {
    let page = run(&[
        prompt(0, "go"),
        event(
            "plugin_status",
            json!({"content":{"type":"text","text":"PRIVATE"}}),
        ),
        chunk("done"),
    ]);
    let lines: Vec<&Value> = page["messages"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|message| message["role"] == "event")
        .collect();
    assert_eq!(lines.len(), 1);
    assert_eq!(
        lines[0]["event"],
        json!({"kind":"unmapped","text":"plugin_status"})
    );
    assert!(!page.to_string().contains("PRIVATE"));
}

#[test]
fn unsupported_or_ambiguous_history_fails_without_removing_records_fallback() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("updates.jsonl");
    for events in [
        vec![chunk("before"), event("future_timeline", json!({}))],
        vec![
            event(
                "user_message_chunk",
                json!({"content":{"type":"text","text":"legacy"}}),
            ),
            event("rewind_marker", json!({"target_prompt_index":0})),
        ],
        vec![
            prompt(0, "first"),
            event("rewind_marker", json!({"target_prompt_index":9})),
        ],
        vec![event(
            "tool_call_update",
            json!({"toolCallId":"missing","status":"completed"}),
        )],
        vec![prompt(2, "missing prefix")],
        vec![
            event("tool_call", json!({"toolCallId":"t","title":"one"})),
            event("tool_call", json!({"toolCallId":"t","title":"two"})),
        ],
    ] {
        jsonl::write(&path, &events);
        assert!(conversation(&path, TranscriptAgent::GrokAcp, 100).is_err());
        assert!(read_page(&path, TranscriptAgent::GrokAcp, 0, 100).is_ok());
    }
}
#[test]
fn partial_tail_latest_limit_and_mixed_session_are_bounded() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("updates.jsonl");
    jsonl::write(
        &path,
        &[prompt(0, "one"), chunk("answer"), prompt(1, "two")],
    );
    let size = std::fs::metadata(&path).unwrap().len();
    OpenOptions::new()
        .append(true)
        .open(&path)
        .unwrap()
        .write_all(b"{partial")
        .unwrap();
    let page = conversation(&path, TranscriptAgent::GrokAcp, 1).unwrap();
    assert!(page.truncated);
    assert!(!page.has_more);
    assert_eq!(page.next_offset, size);
    assert_eq!(page.messages[0]["blocks"][0]["text"], "two");
    let mut other = chunk("foreign");
    other["params"]["sessionId"] = json!("other");
    jsonl::write(&path, &[prompt(0, "one"), other]);
    assert!(conversation(&path, TranscriptAgent::GrokAcp, 100).is_err());
}

#[test]
fn message_ids_media_hidden_prompts_and_repeated_rewinds_preserve_boundaries() {
    let mut first = chunk("first");
    first["params"]["update"]["messageId"] = json!("00000000-0000-4000-8000-000000000001");
    let mut second = first.clone();
    second["params"]["update"]["content"]["text"] = json!(" second");
    let mut hidden = prompt(0, "private model notification");
    hidden["params"]["update"]["_meta"]["hideFromScrollback"] = json!(true);
    let result = run(&[
        hidden,
        first,
        second,
        event(
            "agent_message_chunk",
            json!({"content":{"type":"image","data":"not-retained","uri":"file:///not-read"}}),
        ),
        prompt(1, "old"),
        event("rewind_marker", json!({"target_prompt_index":1})),
        prompt(1, "old again"),
        event("rewind_marker", json!({"target_prompt_index":1})),
        prompt(1, "kept"),
    ]);
    let encoded = result.to_string();
    for absent in [
        "private model notification",
        "not-retained",
        "not-read",
        "old",
    ] {
        assert!(!encoded.contains(absent));
    }
    assert_eq!(result["messages"][0]["blocks"][0]["text"], "first second");
    assert_eq!(result["messages"][1]["blocks"][0]["type"], "image");
    assert!(encoded.contains("kept"));
}

#[test]
fn reconstruction_enforces_file_record_block_and_assembled_text_limits() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("updates.jsonl");
    for events in [
        vec![chunk(&"x".repeat(150000)), chunk(&"y".repeat(150000))],
        vec![event("agent_message_chunk", json!({"content":{"type":"image"}})); 1001],
        vec![event("turn_completed", json!({})); 100_001],
        vec![chunk(&"z".repeat(262144)), chunk("z")],
    ] {
        jsonl::write(&path, &events);
        assert!(conversation(&path, TranscriptAgent::GrokAcp, 100).is_err());
    }
    OpenOptions::new()
        .write(true)
        .truncate(true)
        .open(&path)
        .unwrap()
        .set_len(16 * 1024 * 1024 + 1)
        .unwrap();
    assert!(conversation(&path, TranscriptAgent::GrokAcp, 100).is_err());
}

#[test]
fn output_budget_keeps_a_truthful_latest_suffix_and_cli_exposes_only_the_requested_view() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("updates.jsonl");
    let mut events = Vec::new();
    for index in 0..8 {
        events.push(prompt(index, "prompt"));
        events.push(chunk(&"x".repeat(100000)));
    }
    jsonl::write(&path, &events);
    let page = conversation(&path, TranscriptAgent::GrokAcp, 100).unwrap();
    assert!(page.truncated);
    assert!(serde_json::to_vec(&page.messages).unwrap().len() < 512 * 1024);
    assert!(page.messages.len() < 16);
    assert_eq!(
        page.messages.last().unwrap()["blocks"][0]["text"]
            .as_str()
            .unwrap()
            .len(),
        100000
    );
    for (extra, expected) in [
        (&[][..], "record_stream"),
        (&["--view", "conversation"][..], "active_branch"),
    ] {
        let output = std::process::Command::new(env!("CARGO_BIN_EXE_lazysh-agent"))
            .args(["transcript", "--agent", "grok-acp", "--path"])
            .arg(&path)
            .args(extra)
            .env("LAZYSH_STATE_DIR", directory.path().join("state"))
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let result: Value = serde_json::from_slice(&output.stdout).unwrap();
        assert_eq!(result["view"], expected);
    }
}

/// One turn of a long log: a prompt, an answer streamed as `words` chunks of one message, the turn's end.
fn streamed_turn(turn: u64, words: u64) -> Vec<Value> {
    let id = format!("00000000-0000-4000-8000-{turn:012}");
    let mut records = vec![prompt(turn, &format!("question {turn}"))];
    for word in 0..words {
        let mut record = chunk(&format!("w{word} "));
        record["params"]["update"]["messageId"] = json!(id);
        records.push(record);
    }
    records.push(event("turn_completed", json!({})));
    records
}
fn answer(words: u64) -> String {
    (0..words).map(|word| format!("w{word} ")).collect()
}
fn cli(path: &std::path::Path, extra: &[&str]) -> Value {
    json_output::decode(
        std::process::Command::new(env!("CARGO_BIN_EXE_lazysh-agent"))
            .args([
                "transcript",
                "--agent",
                "grok-acp",
                "--view",
                "conversation",
            ])
            .arg("--path")
            .arg(path)
            .args(extra)
            .output()
            .unwrap(),
    )
}

#[test]
fn a_log_of_fifty_thousand_streamed_chunks_reads_as_its_messages() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("updates.jsonl");
    let records: Vec<Value> = (0..500).flat_map(|turn| streamed_turn(turn, 100)).collect();
    assert!(records.len() >= 50_000);
    jsonl::write(&path, &records);
    let newest = cli(&path, &["--limit", "100"]);
    let messages = newest["messages"].as_array().unwrap();
    assert_eq!(messages.len(), 100);
    assert_eq!(newest["truncated"], true);
    assert_eq!(messages[99]["blocks"][0]["text"], answer(100));
    assert_eq!(messages[98]["blocks"][0]["text"], "question 499");
}

#[test]
fn rejections_still_fail_visibly_deep_inside_a_long_streamed_log() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("updates.jsonl");
    let long = || -> Vec<Value> { (0..20).flat_map(|turn| streamed_turn(turn, 600)).collect() };
    let mut foreign = chunk("foreign");
    foreign["params"]["sessionId"] = json!("other");
    let mut repeated = chunk("again");
    repeated["params"]["update"]["messageId"] = json!("00000000-0000-4000-8000-000000000000");
    for tail in [
        vec![event("rewind_marker", json!({"target_prompt_index":99}))],
        vec![foreign],
        vec![repeated],
    ] {
        let mut records = long();
        records.extend(tail);
        jsonl::write(&path, &records);
        assert!(conversation(&path, TranscriptAgent::GrokAcp, 100).is_err());
        assert!(read_page(&path, TranscriptAgent::GrokAcp, 0, 100).is_ok());
    }
    let mut records = long();
    records.push(event("rewind_marker", json!({"target_prompt_index":10})));
    records.extend(streamed_turn(10, 3));
    jsonl::write(&path, &records);
    let page = conversation(&path, TranscriptAgent::GrokAcp, 100).unwrap();
    let texts: Vec<&str> = page
        .messages
        .iter()
        .map(|message| message["blocks"][0]["text"].as_str().unwrap())
        .collect();
    assert_eq!(texts.len(), 22);
    assert_eq!(texts[20], "question 10");
    assert_eq!(texts[21], answer(3));
}

#[test]
fn a_rewind_still_cuts_where_a_prompt_began_when_its_chunk_shares_the_previous_message_id() {
    let mut first = prompt(0, "first");
    first["params"]["update"]["messageId"] = json!("00000000-0000-4000-8000-000000000001");
    let mut second = prompt(1, " second");
    second["params"]["update"]["messageId"] = json!("00000000-0000-4000-8000-000000000001");
    let result = run(&[
        first,
        second,
        event("rewind_marker", json!({"target_prompt_index":1})),
    ]);
    assert_eq!(result["messages"].as_array().unwrap().len(), 1);
    assert_eq!(result["messages"][0]["blocks"][0]["text"], "first");
}

/// Grok Build 1.0.116 records every hook it runs in the session file, and a lazysh hook is what binds the pane.
#[test]
fn recorded_hook_runs_leave_the_conversation_readable() {
    let hook = |name: &str| {
        let mut record = event(
            "hook_execution",
            json!({"event_name":name,"runs":[{"name":"global/lazysh","status":{"status":"success","elapsed_ms":12}}]}),
        );
        record["method"] = json!("_x.ai/session/update");
        record
    };
    let page = run(&[
        hook("session_start"),
        hook("user_prompt_submit"),
        prompt(0, "list the folder"),
        chunk("Listed the folder."),
        hook("stop"),
    ]);
    let texts: Vec<_> = page["messages"]
        .as_array()
        .unwrap()
        .iter()
        .map(|message| message["blocks"][0]["text"].as_str().unwrap())
        .collect();
    assert_eq!(texts, ["list the folder", "Listed the folder."]);
}

#[test]
fn the_session_reports_the_model_and_effort_its_record_holds() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("updates.jsonl");
    jsonl::write(&path, &[prompt(0, "question")]);
    assert_eq!(cli(&path, &[])["session"], Value::Null);
    std::fs::write(
        directory.path().join("summary.json"),
        include_str!("fixtures/grok-model/summary-switched.json"),
    )
    .unwrap();
    assert_eq!(
        cli(&path, &[])["session"],
        json!({"model": "fixture-alpha", "effort": "low"})
    );
}

#[test]
fn a_large_agent_or_tool_record_is_shown_clipped_and_the_rest_stays_readable() {
    let large = "héllo 漢字 🚀 line\n".repeat(30_000);
    let of = |tag: &str| event(tag, json!({"content":{"type":"text","text":large}}));
    let tool = |tag: &str, fields: Value| {
        let mut record = event(tag, fields);
        record["params"]["update"]["toolCallId"] = json!("t");
        record
    };
    let output = json!([{"type":"content","content":{"type":"text","text":large}}]);
    for records in [
        vec![of("agent_message_chunk")],
        vec![chunk("before "), of("agent_message_chunk")],
        vec![of("agent_thought_chunk")],
        vec![tool(
            "tool_call",
            json!({"title":large,"rawInput":{"command":large},"content":output,"status":"completed"}),
        )],
        vec![
            tool("tool_call", json!({"title":"Run"})),
            tool(
                "tool_call_update",
                json!({"rawOutput":large,"status":"completed"}),
            ),
        ],
        vec![event(
            "plan",
            json!({"entries":vec![json!({"content":"x".repeat(16_000),"status":"pending","priority":"high"}); 100]}),
        )],
    ] {
        let mut events = vec![prompt(0, "go")];
        events.extend(records);
        events.extend([prompt(1, "next"), chunk("done")]);
        let page = run(&events);
        let messages = page["messages"].as_array().unwrap();
        assert_eq!(messages[0]["blocks"][0]["text"], "go");
        assert_eq!(messages.last().unwrap()["blocks"][0]["text"], "done");
        assert!(page["messages"].to_string().len() < 512 * 1024);
        assert!(messages[1]["blocks"]
            .as_array()
            .unwrap()
            .iter()
            .any(|block| {
                let text = block["text"].as_str().unwrap();
                text.len() <= 262_144 && text.ends_with("more bytes not shown]")
            }));
    }
    // What the same message streams after a large record is still shown.
    let page = run(&[
        prompt(0, "go"),
        of("agent_message_chunk"),
        chunk("tail "),
        chunk("end"),
    ]);
    assert_eq!(page["messages"][1]["blocks"][1]["text"], "tail end");
}

/// Recorded from Grok Build 1.0.122 by `docs/reference/agent-file-edit-records/grok_prompts.py`: prompts typed in the
/// TUI and sent over ACP to a local stand-in model.
#[test]
fn recorded_taken_back_prompts_are_dropped_and_the_goal_prompt_is_its_command() {
    let shown = |records: &str| -> Vec<(String, String)> {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("updates.jsonl");
        std::fs::write(&path, records).unwrap();
        let page = conversation(&path, TranscriptAgent::GrokAcp, 100).unwrap();
        page.messages
            .iter()
            .map(|message| {
                let text = message["blocks"][0]["text"].as_str().unwrap();
                (message["role"].as_str().unwrap().into(), text.into())
            })
            .collect()
    };
    let turns = |expected: &[(&str, &str)]| -> Vec<(String, String)> {
        expected
            .iter()
            .map(|(role, text)| ((*role).into(), (*text).into()))
            .collect()
    };
    // "held one", "held two" and the first goal prompt were cancelled before any reply; "refused four" failed and stays.
    assert_eq!(
        shown(include_str!("fixtures/grok-prompts/tui.jsonl")),
        turns(&[
            ("user", "kept three"),
            ("assistant", "Done."),
            ("user", "refused four"),
            ("user", "kept five"),
            ("assistant", "Done."),
            ("assistant", "Goal resumed."),
            ("user", "/goal Ship the held fix"),
            ("assistant", "Done."),
        ])
    );
    // Several blocks of one prompt stay one message.
    assert_eq!(
        shown(include_str!("fixtures/grok-prompts/acp.jsonl")),
        turns(&[
            ("user", "block one block two "),
            ("assistant", "Done."),
            ("user", "held acp"),
            ("user", "after cancel"),
            ("assistant", "Done."),
        ])
    );
}

#[test]
fn a_captured_1_0_116_rewind_shows_what_the_tui_shows_at_each_step() {
    // Grok Build 1.0.116 wrote this `updates.jsonl` offline against a local stand-in model: three prompts, `/rewind` to
    // the second, then a new prompt. No record was edited.
    let records: Vec<Value> = include_str!("fixtures/grok-rewind.jsonl")
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    let marker = records
        .iter()
        .position(|r| r["params"]["update"]["sessionUpdate"] == "rewind_marker")
        .unwrap();
    let shown = |upto: usize| user_prompts(&run(&records[..upto]));
    assert_eq!(
        shown(marker),
        [
            "first prompt alpha",
            "second prompt bravo",
            "third prompt charlie"
        ]
    );
    assert_eq!(shown(marker + 1), ["first prompt alpha"]);
    assert_eq!(
        shown(records.len()),
        ["first prompt alpha", "replacement prompt delta"]
    );
}

#[test]
fn a_large_prompt_keeps_the_conversation_readable_and_names_its_exact_text() {
    // Grok Build writes a prompt as one record; 1.0.116 was recorded with more than 1 MiB.
    let text = "héllo 漢字 🚀 line\n".repeat(60_000);
    let page = run(&[prompt(0, &text), chunk("ok")]);
    let messages = page["messages"].as_array().unwrap();
    assert_eq!(messages.len(), 2);
    assert_eq!(
        messages[0]["promptSha256"],
        format!("{:x}", Sha256::digest(text.as_bytes()))
    );
    let shown = messages[0]["blocks"][0]["text"].as_str().unwrap();
    assert!(shown.len() <= 262_144 && shown.ends_with("more bytes not shown]"));
    // A prompt recorded in two parts has no single exact text to name.
    let page = run(&[prompt(0, "one "), prompt(0, "two"), chunk("ok")]);
    assert!(page["messages"][0]["promptSha256"].is_null());
    assert_eq!(page["messages"][0]["blocks"][0]["text"], "one two");
}

/// Recorded from Grok Build 1.0.122 against a local stand-in model, two starts of one session with a server that exits
/// at start and one that answers 401; then a start with only a healthy server.
#[test]
fn a_failed_or_sign_in_mcp_server_is_a_line_and_a_healthy_startup_adds_nothing() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("updates.jsonl");
    std::fs::write(&path, include_str!("fixtures/grok-mcp/updates.jsonl")).unwrap();
    let shape = |events: &str| -> Vec<String> {
        std::fs::write(directory.path().join("events.jsonl"), events).unwrap();
        let page = conversation(&path, TranscriptAgent::GrokAcp, 100).unwrap();
        assert!(!json!(page.messages).to_string().contains("handshake"));
        page.messages
            .iter()
            .map(|message| match message["event"]["kind"].as_str() {
                Some(kind) => format!("{kind} {}", message["event"]["text"].as_str().unwrap()),
                None => message["role"].as_str().unwrap().to_owned(),
            })
            .collect()
    };
    let start = ["user", "mcpFailed broken", "mcpSignIn signin", "assistant"];
    assert_eq!(
        shape(include_str!("fixtures/grok-mcp/events.jsonl")),
        [start, start].concat()
    );
    assert_eq!(
        shape(include_str!("fixtures/grok-mcp/events-healthy.jsonl")),
        ["user", "assistant", "user", "assistant"]
    );
}

#[test]
fn a_command_that_exited_non_zero_is_a_failed_shell_call_with_its_exit_code() {
    // The shape Grok Build records: `completed`, with the failure only in `rawOutput.exit_code`.
    let ran = |id: &str, code: i64, said: &str| {
        [
            event(
                "tool_call",
                json!({"toolCallId":id,"title":"run_terminal_command"}),
            ),
            event(
                "tool_call_update",
                json!({"toolCallId":id,"status":"completed","content":[{"type":"content","content":{"type":"text","text":said}}],"rawOutput":{"type":"Bash","exit_code":code}}),
            ),
        ]
    };
    let [a, b] = ran("gone", 1, "rm: missing.txt: No such file\n");
    let [c, d] = ran("fine", 0, "ok\n");
    let page = run(&[prompt(0, "go"), a, b, c, d]);
    for (index, name, status, text) in [
        (
            1,
            "run_terminal_command",
            "failed",
            "Exit code 1\nrm: missing.txt: No such file\n",
        ),
        (2, "run_terminal_command", "completed", "ok\n"),
    ] {
        let blocks = &page["messages"][index]["blocks"];
        assert_eq!(blocks[0]["name"], name);
        assert_eq!(blocks[1]["text"], text);
        for block in [&blocks[0], &blocks[1]] {
            assert_eq!(block["status"], status);
            assert!(block["isError"].is_null());
        }
    }
}
