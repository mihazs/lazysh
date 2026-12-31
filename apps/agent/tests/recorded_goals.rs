//! `/goal` as the CLIs themselves record it: Claude Code 2.1.354, Codex 0.180.0, OpenCode 2.6.7, Kimi Code 2.11.1 and
//! Grok Build 1.0.122, each driven against a scripted model by
//! `docs/reference/agent-file-edit-records/record.sh <agent>-goal`.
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

/// The conversation a reader takes from a session file holding `records`.
fn conversation_of(records: &str, agent: TranscriptAgent) -> TranscriptPage {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().canonicalize().unwrap();
    // Grok Build's reader takes its updates by name.
    let path = path.join("updates.jsonl");
    fs::write(&path, records).unwrap();
    conversation(&path, agent, 100).unwrap()
}

/// What the session file held when `step` was recorded.
fn so_far(records: &str, step: &Value) -> String {
    let count = usize::try_from(step["records"].as_u64().unwrap()).unwrap();
    records.split_inclusive('\n').take(count).collect()
}

/// The page after each step of a recording that appends to one session file.
fn replay(name: &str, read: impl Fn(&str) -> TranscriptPage) -> Vec<Value> {
    let records = fixture(&format!("{name}.jsonl"));
    json_fixture(&format!("{name}-steps.json"))
        .as_array()
        .unwrap()
        .iter()
        .map(|step| shown(step, &read(&so_far(&records, step))))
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

/// Codex says less in its session file than it keeps in `goals_1.sqlite`, so its recording holds the thread's row after
/// each step too.
fn codex() -> (Vec<Value>, TranscriptPage) {
    let recording = json_fixture("codex-goal.json");
    let records = fixture("codex-goal.jsonl");
    let home = tempfile::tempdir().unwrap();
    let home = home.path().canonicalize().unwrap();
    let day = home.join("sessions/2026/12/31");
    fs::create_dir_all(&day).unwrap();
    let path = day.join("rollout-2026-12-31T00-00-00-goal.jsonl");
    let db = rusqlite::Connection::open(home.join("goals_1.sqlite")).unwrap();
    db.execute_batch("PRAGMA journal_mode=WAL").unwrap();
    db.execute_batch(recording["schema"].as_str().unwrap())
        .unwrap();
    let read = || conversation(&path, TranscriptAgent::Codex, 100).unwrap();
    let steps = recording["steps"]
        .as_array()
        .unwrap()
        .iter()
        .map(|step| {
            fs::write(&path, so_far(&records, step)).unwrap();
            db.execute("DELETE FROM thread_goals", []).unwrap();
            if let Some(row) = step["row"].as_object() {
                let columns: Vec<_> = row.keys().map(String::as_str).collect();
                let marks = vec!["?"; columns.len()].join(",");
                let values = row.values().map(|value| match value {
                    Value::Null => rusqlite::types::Value::Null,
                    Value::String(text) => text.clone().into(),
                    number => number.as_i64().unwrap().into(),
                });
                db.execute(
                    &format!(
                        "INSERT INTO thread_goals({}) VALUES({marks})",
                        columns.join(",")
                    ),
                    rusqlite::params_from_iter(values),
                )
                .unwrap();
            }
            let page = read();
            // The records view shows the same goal.
            let records = read_page(&path, TranscriptAgent::Codex, 0, 100).unwrap();
            assert_eq!(shown(step, &records), shown(step, &page));
            shown(step, &page)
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
        conversation_of(records, TranscriptAgent::GrokAcp)
    });
    let (codex, _) = codex();
    let claude = replay("claude-code-goal", |records| {
        conversation_of(records, TranscriptAgent::Claude)
    });
    // What the client test renders.
    assert_eq!(
        json!({"claude-code": claude, "codex": codex, "opencode": opencode, "kimi-code": kimi, "grok": grok}),
        json_fixture("projection.json")
    );
    // OpenCode's kickoff is one line; the instructions it and its continuations send the model are not turns.
    let text = json!(conversation_page.messages).to_string();
    assert!(text.contains("Goal: Ship the fix"));
    assert!(!text.contains("untrusted_objective"));
}

#[test]
fn a_cleared_claude_code_goal_is_not_announced_as_reached() {
    let page = conversation_of(&fixture("claude-code-goal.jsonl"), TranscriptAgent::Claude);
    let reached: Vec<_> = page
        .messages
        .iter()
        .filter(|message| message["event"]["kind"] == "goalMet")
        .map(|message| message["event"]["text"].as_str().unwrap())
        .collect();
    assert_eq!(reached, ["Ship the release"]);
}
