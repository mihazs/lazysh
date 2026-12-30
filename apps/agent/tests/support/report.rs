//! The companion's hook ingest and the rows it reads back.
use crate::pane::run;
use serde_json::Value;
use std::{path::Path, process::Output};

pub fn json_of(output: Output) -> Value {
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    serde_json::from_slice(&output.stdout).unwrap()
}

pub fn ingest(directory: &Path, agent: &str, payload: &Value) {
    let output = run(
        directory,
        &["ingest", "--agent", agent, "--reported-history"],
        payload,
    );
    assert!(
        output.status.success() && output.stdout.is_empty(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
}

pub fn session(directory: &Path, id: &str) -> Option<Value> {
    let snapshot = json_of(run(directory, &["snapshot"], &Value::Null));
    snapshot["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["sessionId"] == id)
        .cloned()
}

pub fn reported(directory: &Path, id: &str) -> Value {
    json_of(run(
        directory,
        &["reported-history", &format!("--session-id={id}")],
        &Value::Null,
    ))
}
