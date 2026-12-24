//! Every records reader shows a record it does not know as a labelled line, and keeps its payload private.
use lazysh_agent::transcript::{read_database_page, read_page, TranscriptAgent};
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
    let database = directory.path().join("state.db");
    rusqlite::Connection::open(&database)
        .unwrap()
        .execute_batch(
            "CREATE TABLE messages(id INTEGER PRIMARY KEY,session_id TEXT,role TEXT,content TEXT,tool_call_id TEXT,tool_calls TEXT,tool_name TEXT,timestamp REAL,active INTEGER DEFAULT 1,compacted INTEGER DEFAULT 0);
             INSERT INTO messages(id,session_id,role,content,timestamp) VALUES(1,'s','system','SECRET',1),(2,'s','plugin','SECRET',1);",
        )
        .unwrap();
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
        let path = directory.path().join("export.json");
        std::fs::write(&path, export.to_string()).unwrap();
        let page = read_page(&path, agent, 0, 50).unwrap();
        assert_eq!(lines(&page.messages), ["notice"], "{agent:?}");
    }
}
