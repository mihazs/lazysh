//! Shared independently authored recorded data; not an official CLI capture.
// Each test binary includes this file and uses some of it.
#![allow(dead_code)]
use serde_json::{json, Value};

pub fn specification() -> Value {
    serde_json::from_str(include_str!("../fixtures/recorded-conversations.json")).unwrap()
}

/// A new OpenCode database at `path` with the recorded schema of `version` (`v1` or `v2`).
pub fn opencode_database(path: &std::path::Path, version: &str) -> rusqlite::Connection {
    let db = rusqlite::Connection::open(path).unwrap();
    db.execute_batch(
        specification()["opencodeSchemas"][version]
            .as_str()
            .unwrap(),
    )
    .unwrap();
    db
}

pub fn messages(specification: &Value, kind: &str) -> Vec<Value> {
    specification["messages"]
        .as_array()
        .unwrap()
        .iter()
        .map(|message| {
            let mut value = message.clone();
            value["text"] = json!(format!(
                "{}: {}",
                specification["labels"][kind].as_str().unwrap(),
                message["text"].as_str().unwrap()
            ));
            value
        })
        .collect()
}

pub fn assert_messages(actual: &[Value], expected: &[Value]) {
    assert_eq!(actual.len(), expected.len());
    for (message, original) in actual.iter().zip(expected) {
        assert_eq!(message["role"], original["role"]);
        assert_eq!(
            message["blocks"],
            json!([{"type":"text","text":original["text"]}])
        );
    }
}

/// The `session_message` rows a recording of OpenCode holds, with their parts, filed under `session`.
#[allow(dead_code)]
pub fn opencode_rows(db: &rusqlite::Connection, session: &str, rows: &[Value]) {
    for row in rows {
        db.execute(
            "INSERT INTO session_message VALUES(?1,?2,?3,?4,?5,?6)",
            rusqlite::params![
                row["id"].as_str(),
                session,
                row["type"].as_str(),
                row["seq"].as_i64(),
                row["data"].to_string(),
                row["time_created"].as_i64()
            ],
        )
        .unwrap();
        for (ordinal, part) in row["parts"].as_array().unwrap().iter().enumerate() {
            db.execute(
                "INSERT INTO session_part VALUES(?1,?2,?3,?4)",
                rusqlite::params![
                    row["id"].as_str(),
                    session,
                    ordinal as i64,
                    part.to_string()
                ],
            )
            .unwrap();
        }
    }
}

/// The journal `records` as the session layout Kimi Code itself writes, the only one its reader takes.
#[allow(dead_code)]
pub fn kimi_journal(directory: &std::path::Path, records: &str) -> std::path::PathBuf {
    let session = directory.canonicalize().unwrap().join("session_1");
    std::fs::create_dir_all(session.join("agents/main")).unwrap();
    let state = json!({"version":2,"id":"session_1","agents":{"main":
        {"type":"main","homedir":session.join("agents/main")}}});
    std::fs::write(session.join("state.json"), state.to_string()).unwrap();
    let journal = session.join("agents/main/wire.jsonl");
    std::fs::write(&journal, records).unwrap();
    journal
}
