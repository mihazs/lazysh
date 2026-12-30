//! `/goal` as the CLIs themselves record it: OpenCode 2.6.7, Kimi Code 2.11.1 and Grok Build 1.0.122, each driven
//! against a scripted model by `docs/reference/agent-file-edit-records/record.sh <agent>-goal`.
#[path = "support/recorded_conversations.rs"]
mod recorded_conversations;

use lazysh_agent::transcript::{
    conversation, opencode_conversation, read_page, TranscriptAgent, TranscriptPage,
};
use rusqlite::params;
use serde_json::{json, Value};
use std::{fs, path::Path};

const DIRECTORY: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/goals");

fn fixture(name: &str) -> String {
    fs::read_to_string(Path::new(DIRECTORY).join(name)).unwrap()
}

fn json_fixture(name: &str) -> Value {
    serde_json::from_str(&fixture(name)).unwrap()
}

fn shown(step: &Value, page: &TranscriptPage) -> Value {
    json!({"step": step["step"], "goal": page.session.as_ref().map(|session| session["goal"].clone())})
}

/// The page after each step of a recording that appends to one session file.
fn replay(name: &str, read: impl Fn(&str) -> TranscriptPage) -> Vec<Value> {
    let records = fixture(&format!("{name}.jsonl"));
    json_fixture(&format!("{name}-steps.json"))
        .as_array()
        .unwrap()
        .iter()
        .map(|step| {
            let count = usize::try_from(step["records"].as_u64().unwrap()).unwrap();
            let so_far: String = records.split_inclusive('\n').take(count).collect();
            shown(step, &read(&so_far))
        })
        .collect()
}

/// OpenCode keeps its goal in one database row, so its recording holds that row after each step.
fn opencode() -> (Vec<Value>, TranscriptPage) {
    let recording = json_fixture("opencode-goal.json");
    // The shared schema's session stands in for the recorded one.
    let key = recording["key"]
        .as_str()
        .unwrap()
        .replace(recording["session"].as_str().unwrap(), "selected");
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().canonicalize().unwrap().join("opencode.db");
    let db = recorded_conversations::opencode_database(&path, "v2");
    db.execute_batch("CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
        .unwrap();
    recorded_conversations::opencode_rows(
        &db,
        "selected",
        recording["messages"].as_array().unwrap(),
    );
    let read = || opencode_conversation(&path, "selected", 100).unwrap();
    let steps = recording["steps"]
        .as_array()
        .unwrap()
        .iter()
        .map(|step| {
            match step["value"].as_str() {
                Some(value) => db.execute(
                    "INSERT OR REPLACE INTO kv VALUES(?1,?2)",
                    params![key, value],
                ),
                None => db.execute("DELETE FROM kv", []),
            }
            .unwrap();
            shown(step, &read())
        })
        .collect();
    (steps, read())
}

#[test]
fn recorded_goals_follow_set_update_pause_achieve_and_clear() {
    let (opencode, conversation_page) = opencode();
    let kimi = replay("kimi-code-goal", |records| {
        let directory = tempfile::tempdir().unwrap();
        let journal = recorded_conversations::kimi_journal(directory.path(), records);
        read_page(&journal, TranscriptAgent::KimiCode, 0, 100).unwrap()
    });
    let grok = replay("grok-goal", |records| {
        let directory = tempfile::tempdir().unwrap();
        let path = directory
            .path()
            .canonicalize()
            .unwrap()
            .join("updates.jsonl");
        fs::write(&path, records).unwrap();
        conversation(&path, TranscriptAgent::GrokAcp, 100).unwrap()
    });
    // What the client test renders.
    assert_eq!(
        json!({"opencode": opencode, "kimi-code": kimi, "grok": grok}),
        json_fixture("projection.json")
    );
    // OpenCode's kickoff is one line; the instructions it and its continuations send the model are not turns.
    let text = json!(conversation_page.messages).to_string();
    assert!(text.contains("Goal: Ship the fix"));
    assert!(!text.contains("untrusted_objective"));
}
