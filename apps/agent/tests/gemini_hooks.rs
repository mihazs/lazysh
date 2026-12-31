//! A Gemini CLI turn from its hook input to the row and the recorded prompt the Agent view times it from.
#[path = "support/pane.rs"]
mod pane;
#[path = "support/report.rs"]
mod report;
use pane::run;
use report::{ingest, json_of, reported, session};
use serde_json::{json, Value};

/// Recorded from Gemini CLI 0.74.1 (`fixtures/gemini-turns/README.md`): a finished turn, then one interrupted with Esc.
#[test]
fn recorded_gemini_turns_read_working_done_and_interrupted_with_their_start_time() {
    let directory = tempfile::tempdir().unwrap();
    let chat = directory
        .path()
        .join(".gemini/tmp/work/chats/session-2026-12-30T01-29-7cc9a006.jsonl");
    std::fs::create_dir_all(chat.parent().unwrap()).unwrap();
    let recorded = include_str!("fixtures/gemini-turns/session.jsonl");
    let records: Vec<_> = recorded.split_inclusive('\n').collect();
    let hooks: Vec<Value> = include_str!("fixtures/gemini-turns/hooks.jsonl")
        .lines()
        .map(|line| {
            let mut input: Value = serde_json::from_str(line).unwrap();
            input["transcript_path"] = json!(chat);
            input
        })
        .collect();
    let id = hooks[0]["session_id"].as_str().unwrap();
    // What the session file held when a hook ran: everything before the first record holding `next`.
    let written = |next: &str| {
        let end = records.iter().position(|record| record.contains(next));
        std::fs::write(&chat, records[..end.unwrap_or(records.len())].concat()).unwrap();
    };
    // The row's state, the recorded turn state, and the newest prompt's time, which starts the turn clock.
    let read = || {
        let source = reported(directory.path(), id);
        let page = json_of(run(
            directory.path(),
            &[
                "transcript",
                "--agent",
                "gemini",
                "--view",
                "conversation",
                "--path",
                source["path"].as_str().unwrap(),
                "--limit",
                "10",
            ],
            &Value::Null,
        ));
        let prompt = page["messages"]
            .as_array()
            .unwrap()
            .iter()
            .rfind(|message| message["role"] == "user")
            .unwrap()
            .clone();
        json!([
            session(directory.path(), id).unwrap()["state"],
            page["activity"],
            prompt["timestamp"],
        ])
    };

    ingest(directory.path(), "gemini", &hooks[0]);
    written(r#""content":"Fixture reply.""#);
    ingest(directory.path(), "gemini", &hooks[1]);
    assert_eq!(
        read(),
        json!(["working", "working", "2026-12-30T01:29:59.947Z"])
    );

    written("SLOW count");
    ingest(directory.path(), "gemini", &hooks[2]);
    assert_eq!(read(), json!(["done", "idle", "2026-12-30T01:29:59.947Z"]));

    written("Request cancelled.");
    ingest(directory.path(), "gemini", &hooks[3]);
    assert_eq!(
        read(),
        json!(["working", "working", "2026-12-30T01:30:06.937Z"])
    );

    // Esc runs no hook, so the next snapshot settles the row from the records. The row's last report is the replay's,
    // so the recorded "Request cancelled." notice is retimed to follow it.
    let now = chrono::Utc::now().to_rfc3339();
    std::fs::write(&chat, recorded.replace("2026-12-30T01:30:12.941Z", &now)).unwrap();
    // Gemini takes the interrupted prompt out of the conversation, which leaves no turn for a clock to run on.
    assert_eq!(
        read(),
        json!(["done", "stopped", "2026-12-30T01:29:59.947Z"])
    );
    assert_eq!(
        session(directory.path(), id).unwrap()["summary"],
        "Turn interrupted"
    );
}
