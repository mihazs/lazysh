//! Every records reader shows a record it does not know as a labelled line, and keeps its payload private.
use lazysh_agent::transcript::{conversation, read_database_page, read_page, TranscriptAgent};
use serde_json::{json, Value};

#[path = "support/jsonl.rs"]
mod jsonl;

fn read(agent: TranscriptAgent, records: &[Value]) -> Vec<Value> {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("session.jsonl");
    jsonl::write(&path, records);
    let page = read_page(&path, agent, 0, 100).unwrap();
    assert!(!serde_json::to_string(&page).unwrap().contains("SECRET"));
    page.messages
}

/// `label` or `label: detail` of an event line, `role: first block` of a turn.
fn lines(messages: &[Value]) -> Vec<String> {
    messages
        .iter()
        .map(|message| {
            let event = &message["event"];
            match (event["kind"].as_str(), event["detail"].as_str()) {
                (Some("unmapped"), Some(detail)) => {
                    format!("{}: {detail}", event["text"].as_str().unwrap())
                }
                (Some("unmapped"), None) => event["text"].as_str().unwrap().to_owned(),
                (Some(kind), _) => format!("<{kind}>"),
                _ => format!(
                    "{}: {}",
                    message["role"].as_str().unwrap(),
                    message["blocks"][0]["text"].as_str().unwrap()
                ),
            }
        })
        .collect()
}

/// A Hermes session `s` holding one row per role and content.
fn hermes_database(directory: &std::path::Path, rows: &[(&str, &str)]) -> std::path::PathBuf {
    let database = directory.join("state.db");
    let connection = rusqlite::Connection::open(&database).unwrap();
    connection
        .execute_batch("CREATE TABLE messages(id INTEGER PRIMARY KEY,session_id TEXT,role TEXT,content TEXT,tool_call_id TEXT,tool_calls TEXT,tool_name TEXT,timestamp REAL,active INTEGER DEFAULT 1,compacted INTEGER DEFAULT 0);")
        .unwrap();
    for row in rows {
        connection
            .execute(
                "INSERT INTO messages(session_id,role,content,timestamp) VALUES('s',?1,?2,1)",
                [row.0, row.1],
            )
            .unwrap();
    }
    database
}

/// The messages of a one-document export, which must not carry the private payload.
fn read_export(agent: TranscriptAgent, export: &Value) -> Vec<Value> {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("export.json");
    std::fs::write(&path, export.to_string()).unwrap();
    let page = read_page(&path, agent, 0, 50).unwrap();
    assert!(!serde_json::to_string(&page).unwrap().contains("SECRET"));
    page.messages
}

#[test]
fn pi_family_shows_extension_and_shell_entries_and_labels_unknown_ones() {
    for agent in [
        TranscriptAgent::Pi,
        TranscriptAgent::Omp,
        TranscriptAgent::Omo,
        TranscriptAgent::Senpi,
    ] {
        let messages = read(
            agent,
            &[
                json!({"type":"session","version":3,"id":"s"}),
                json!({"type":"model_change","id":"m","modelId":"SECRET"}),
                json!({"type":"custom","id":"c","customType":"ext","data":{"v":"SECRET"}}),
                json!({"type":"custom_message","id":"1","customType":"status","content":"3 files watched","display":true,"details":"SECRET"}),
                json!({"type":"custom_message","id":"2","customType":"context","content":"SECRET","display":false}),
                json!({"type":"message","id":"3","message":{"role":"bashExecution","command":"ls","output":"a.txt","exitCode":0}}),
                json!({"type":"message","id":"4","message":{"role":"custom","customType":"notice","content":[{"type":"text","text":"Reloaded"}],"display":true}}),
                json!({"type":"compaction","id":"5","summary":"SECRET"}),
                json!({"type":"branch_summary","id":"6","summary":"Tried approach A"}),
                json!({"type":"future_panel","id":"7","data":"SECRET"}),
                json!({"type":"message","id":"8","message":{"role":"futureRole","content":"SECRET"}}),
                json!({"type":"message","id":"9","message":{"role":"system","content":"SECRET"}}),
            ],
        );
        assert_eq!(
            lines(&messages),
            [
                "status: 3 files watched",
                "assistant: ls",
                "notice: Reloaded",
                "<compacted>",
                "branch_summary: Tried approach A",
                "future_panel",
                "futureRole",
            ],
            "{agent:?}"
        );
        assert_eq!(messages[1]["blocks"][1]["text"], "a.txt");
        assert!(messages[1]["blocks"][1].get("isError").is_none());
    }
}

#[test]
fn droid_cursor_kimi_and_qoder_label_what_they_do_not_know() {
    assert_eq!(
        lines(&read(
            TranscriptAgent::Droid,
            &[
                json!({"type":"session_start","systemPrompt":"SECRET"}),
                json!({"type":"todo_state","todos":"SECRET"}),
                json!({"type":"compaction_state","summaryText":"SECRET"}),
                json!({"type":"message","message":{"role":"future_role","content":"SECRET"}}),
            ],
        )),
        ["todo_state", "<compacted>", "future_role"]
    );
    assert_eq!(
        lines(&read(
            TranscriptAgent::Cursor,
            &[
                json!({"type":"turn_ended","status":"success"}),
                json!({"type":"plugin_status","text":"SECRET"}),
                json!({"role":"future_role","message":{"content":"SECRET"}}),
                json!({"role":"system","message":{"content":"SECRET"}}),
            ],
        )),
        ["plugin_status", "future_role"]
    );
    assert_eq!(
        lines(&read(
            TranscriptAgent::Kimi,
            &[
                json!({"role":"_system_prompt","content":"SECRET"}),
                json!({"role":"_checkpoint","id":0}),
                json!({"role":"_usage","token_count":1}),
                json!({"role":"notification","content":"SECRET"}),
            ],
        )),
        ["notification"]
    );
    assert_eq!(
        lines(&read(
            TranscriptAgent::QoderIde,
            &[
                json!({"type":"summary","summary":"SECRET"}),
                json!({"type":"session_meta","data":"SECRET"}),
                json!({"type":"plugin_status","content":"SECRET"}),
            ],
        )),
        ["plugin_status"]
    );
}

#[test]
fn hermes_amp_and_jcode_label_a_role_they_do_not_know() {
    let directory = tempfile::tempdir().unwrap();
    let database = hermes_database(
        directory.path(),
        &[("system", "SECRET"), ("plugin", "SECRET")],
    );
    let hermes = read_database_page(&database, TranscriptAgent::Hermes, "s", 0, 50).unwrap();
    assert_eq!(lines(&hermes.messages), ["plugin"]);

    for (agent, export) in [
        (
            TranscriptAgent::AmpJson,
            json!({"id":"T-1","v":1,"messages":[{"messageId":1,"role":"notice","content":"SECRET"}]}),
        ),
        (
            TranscriptAgent::Jcode,
            json!({"messages":[{"id":"1","role":"notice","content":"SECRET"}]}),
        ),
    ] {
        assert_eq!(lines(&read_export(agent, &export)), ["notice"], "{agent:?}");
    }
}

/// Every block of the page, as its unknown-part label, else its type.
fn parts(messages: &[Value]) -> Vec<String> {
    messages
        .iter()
        .flat_map(|message| message["blocks"].as_array().unwrap())
        .map(|block| {
            let part = block["unmapped"].as_str().map(|label| format!("?{label}"));
            part.unwrap_or_else(|| block["type"].as_str().unwrap().to_owned())
        })
        .collect()
}

/// A known text part, a part no reader maps and the private ones, which leave no trace.
fn mixed() -> Value {
    json!([
        {"type":"text","text":"Searching"},
        {"type":"server_tool_use","id":"SECRET","name":"SECRET","input":{"query":"SECRET"}},
        {"type":"redacted_thinking","data":"SECRET"},
        {"type":"encrypted_content","encrypted_content":"SECRET"},
        {"type":"signature","signature":"SECRET"},
    ])
}

const MIXED: [&str; 2] = ["text", "?server_tool_use"];

#[test]
fn jsonl_readers_label_an_unknown_part_inside_a_known_message() {
    for (agent, record) in [
        (
            TranscriptAgent::Claude,
            json!({"type":"assistant","uuid":"a","message":{"content":mixed()}}),
        ),
        (
            TranscriptAgent::QoderIde,
            json!({"type":"assistant","uuid":"a","message":{"content":mixed()}}),
        ),
        (
            TranscriptAgent::Codex,
            json!({"type":"response_item","payload":{"type":"message","role":"assistant","content":mixed()}}),
        ),
        (
            TranscriptAgent::Pi,
            json!({"type":"message","id":"a","message":{"role":"assistant","content":mixed()}}),
        ),
        (
            TranscriptAgent::Omp,
            json!({"type":"message","id":"a","message":{"role":"assistant","content":mixed()}}),
        ),
        (
            TranscriptAgent::Omo,
            json!({"type":"message","id":"a","message":{"role":"assistant","content":mixed()}}),
        ),
        (
            TranscriptAgent::Senpi,
            json!({"type":"message","id":"a","message":{"role":"assistant","content":mixed()}}),
        ),
        (
            TranscriptAgent::Droid,
            json!({"type":"message","id":"a","message":{"role":"assistant","content":mixed()}}),
        ),
        (
            TranscriptAgent::Cursor,
            json!({"role":"assistant","message":{"content":mixed()}}),
        ),
        (
            TranscriptAgent::Kimi,
            json!({"role":"assistant","content":mixed()}),
        ),
    ] {
        assert_eq!(parts(&read(agent, &[record])), MIXED, "{agent:?}");
    }
}

#[test]
fn an_unknown_part_of_a_tool_result_is_labelled_after_it_and_tool_references_stay_quiet() {
    let output = json!([
        {"type":"text","text":"done"},
        {"type":"future_output","data":"SECRET"},
        {"type":"tool_reference","tool_name":"SECRET"},
    ]);
    for (agent, record) in [
        (
            TranscriptAgent::Claude,
            json!({"type":"user","uuid":"u","message":{"content":[{"type":"tool_result","tool_use_id":"c","content":output}]}}),
        ),
        (
            TranscriptAgent::Codex,
            json!({"type":"response_item","payload":{"type":"function_call_output","call_id":"c","output":output}}),
        ),
        (
            TranscriptAgent::Pi,
            json!({"type":"message","id":"a","message":{"role":"toolResult","toolCallId":"c","content":output}}),
        ),
        (
            TranscriptAgent::Kimi,
            json!({"role":"tool","tool_call_id":"c","content":output}),
        ),
    ] {
        let messages = read(agent, &[record]);
        assert_eq!(
            parts(&messages),
            ["tool_result", "?future_output"],
            "{agent:?}"
        );
        assert_eq!(messages[0]["blocks"][0]["text"], "done", "{agent:?}");
    }
}

#[test]
fn a_codex_conversation_labels_an_unknown_part_of_a_message_item() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("rollout.jsonl");
    let id = "11111111-1111-4111-8111-111111111111";
    let item = json!({"type":"AgentMessage","id":"a","content":[
        {"type":"Text","text":"Searching"},
        {"type":"future_part","data":"SECRET"},
        {"type":"encrypted_content","data":"SECRET"},
        {"type":"skill","name":"SECRET"},
    ]});
    let at = "2026-01-02T03:04:05Z";
    jsonl::write(
        &path,
        &[
            json!({"ordinal":0,"timestamp":at,"type":"session_meta","payload":{"id":id,"history_mode":"paginated"}}),
            json!({"ordinal":1,"timestamp":at,"type":"event_msg","payload":{"type":"task_started","turn_id":"t"}}),
            json!({"ordinal":2,"timestamp":at,"type":"event_msg","payload":{"type":"item_completed","thread_id":id,"turn_id":"t","completed_at_ms":1,"item":item}}),
        ],
    );
    let page = conversation(&path, TranscriptAgent::Codex, 50).unwrap();
    assert!(!serde_json::to_string(&page).unwrap().contains("SECRET"));
    assert_eq!(parts(&page.messages), ["text", "?future_part"]);
}

#[test]
fn hermes_amp_and_jcode_label_an_unknown_part() {
    let directory = tempfile::tempdir().unwrap();
    let content = format!("\0json:{}", mixed());
    let database = hermes_database(directory.path(), &[("assistant", &content)]);
    let hermes = read_database_page(&database, TranscriptAgent::Hermes, "s", 0, 50).unwrap();
    assert!(!serde_json::to_string(&hermes).unwrap().contains("SECRET"));
    assert_eq!(parts(&hermes.messages), MIXED);

    for (agent, export) in [
        (
            TranscriptAgent::AmpJson,
            json!({"id":"T-1","v":1,"messages":[{"messageId":1,"role":"assistant","content":mixed()}]}),
        ),
        (
            TranscriptAgent::Jcode,
            json!({"messages":[{"id":"1","role":"assistant","content":mixed()}]}),
        ),
    ] {
        assert_eq!(parts(&read_export(agent, &export)), MIXED, "{agent:?}");
    }
}

#[test]
fn qwen_code_labels_what_it_does_not_know_and_keeps_bookkeeping_hidden() {
    let messages = read(
        TranscriptAgent::QwenCode,
        &[
            json!({"uuid":"1","type":"system","subtype":"ui_telemetry","systemPayload":{"v":"SECRET"}}),
            json!({"uuid":"2","type":"system","subtype":"session_model","systemPayload":{"v":"SECRET"}}),
            json!({"uuid":"3","type":"user","provenance":"system","message":{"parts":[{"text":"SECRET"}]}}),
            json!({"uuid":"4","type":"user","provenance":"system","subtype":"notification","message":{"parts":[{"text":"SECRET"}]},"systemPayload":{"displayText":"Build finished"}}),
            json!({"uuid":"5","type":"system","subtype":"slash_command","systemPayload":{"phase":"invocation","rawCommand":"/stats"}}),
            json!({"uuid":"6","type":"system","subtype":"slash_command","systemPayload":{"phase":"result","outputHistoryItems":[{"type":"info","text":"2 turns"}]}}),
            json!({"uuid":"7","type":"system","subtype":"slash_command","systemPayload":{"phase":"invocation","rawCommand":"SECRET","hiddenInvocation":true}}),
            json!({"uuid":"8","type":"system","subtype":"chat_compression","systemPayload":{"v":"SECRET"}}),
            json!({"uuid":"9","type":"system","subtype":"plugin_panel","systemPayload":{"v":"SECRET"}}),
            json!({"uuid":"10","type":"future_record","data":"SECRET"}),
            json!({"uuid":"11","type":"assistant","message":{"parts":[
                {"text":"Searching"},
                {"executableCode":{"code":"SECRET"}},
                {"thoughtSignature":"SECRET"},
            ]}}),
        ],
    );
    assert_eq!(
        lines(&messages),
        [
            "notification: Build finished",
            "slash_command: /stats",
            "slash_command: 2 turns",
            "<compacted>",
            "plugin_panel",
            "future_record",
            "assistant: Searching",
        ]
    );
    assert_eq!(parts(&messages[6..]), ["text", "?executableCode"]);
}

#[test]
fn a_cline_conversation_labels_an_unknown_part_and_role() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("s/s.messages.json");
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    let session = json!({"messages":[
        {"id":"a","role":"assistant","content":mixed()},
        {"id":"b","role":"user","content":[{"type":"image","source":{"data":"SECRET"}}]},
        {"id":"c","role":"system","content":"SECRET"},
        {"id":"d","role":"plugin","content":"SECRET"},
    ]});
    std::fs::write(&path, session.to_string()).unwrap();
    let page = conversation(&path, TranscriptAgent::Cline, 50).unwrap();
    assert!(!serde_json::to_string(&page).unwrap().contains("SECRET"));
    assert_eq!(
        parts(&page.messages),
        ["text", "?server_tool_use", "image", "?plugin"]
    );
}
