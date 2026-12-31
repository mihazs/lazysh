//! The header mode chips over sessions recorded from the real agents, each driven through mode changes
//! (`fixtures/agent-modes/README.md`). Every step reads a prefix of the recording, which is what the companion saw at
//! that moment; the client test `AgentModeChips.test.tsx` draws the same expected values as chips.
use rusqlite::{params, Connection};
use serde_json::{json, Map, Value};
use std::{fs, path::Path, process::Command};

const EXPECTED: &str = include_str!("../../client/src/test/agentModeRecorded.json");

fn fixture(name: &str) -> String {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/agent-modes");
    fs::read_to_string(path.join(name)).unwrap()
}

fn head(name: &str, lines: &Value) -> String {
    let text = fixture(name);
    let lines = lines.as_u64().unwrap() as usize;
    assert!(
        text.lines().count() >= lines,
        "{name} is shorter than the step"
    );
    text.split_inclusive('\n').take(lines).collect()
}

fn chips(state: &Path, agent: &str, path: &Path, extra: &[&str]) -> Value {
    let output = Command::new(env!("CARGO_BIN_EXE_lazysh-agent"))
        .env("LAZYSH_STATE_DIR", state)
        .args(["transcript", "--agent", agent, "--path"])
        .arg(path)
        .args(extra)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{agent}: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    let page: Value = serde_json::from_slice(&output.stdout).unwrap();
    let mut session = Map::new();
    for key in ["mode", "approval", "sandbox"] {
        if let Some(value) = page["session"].get(key) {
            session.insert(key.into(), value.clone());
        }
    }
    Value::Object(session)
}

fn database(path: &Path, rows: &str) {
    let _ = fs::remove_file(path);
    let db = Connection::open(path).unwrap();
    db.execute_batch(
        "CREATE TABLE session_v2(id TEXT PRIMARY KEY,title TEXT,time_updated INTEGER,revert TEXT);
         CREATE TABLE session_inbox(id TEXT,session_id TEXT,type TEXT,delivery TEXT);
         CREATE TABLE session_message(id TEXT PRIMARY KEY,session_id TEXT,type TEXT,seq INTEGER,time_created INTEGER,data TEXT);
         CREATE UNIQUE INDEX seq ON session_message(session_id,seq);
         INSERT INTO session_v2 VALUES('ses_1','recorded',1,NULL);",
    )
    .unwrap();
    for row in rows.lines() {
        let row: Value = serde_json::from_str(row).unwrap();
        db.execute(
            "INSERT INTO session_message VALUES(?1,'ses_1',?2,?3,?4,?5)",
            params![
                format!("msg_{}", row["seq"]),
                row["type"].as_str(),
                row["seq"].as_i64(),
                row["data"]["time"]["created"].as_i64(),
                row["data"].to_string()
            ],
        )
        .unwrap();
    }
}

#[test]
fn each_recorded_agent_reports_its_mode_before_and_after_a_change() {
    let expected: Map<String, Value> = serde_json::from_str(EXPECTED).unwrap();
    assert_eq!(expected.len(), 7);
    for (agent, steps) in &expected {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().canonicalize().unwrap();
        let state = root.join("companion-state");
        for (index, step) in steps.as_array().unwrap().iter().enumerate() {
            let records = &step["records"];
            let path = root.join("session.jsonl");
            let read = match agent.as_str() {
                "claude" | "codex" => {
                    fs::write(&path, head(&format!("{agent}.jsonl"), records)).unwrap();
                    chips(&state, agent, &path, &["--view", "conversation"])
                }
                "copilot" | "qwen-code" => {
                    fs::write(&path, head(&format!("{agent}.jsonl"), records)).unwrap();
                    chips(&state, agent, &path, &[])
                }
                "grok-acp" => {
                    let path = root.join("updates.jsonl");
                    fs::write(&path, head("grok-updates.jsonl", records)).unwrap();
                    fs::write(
                        root.join("events.jsonl"),
                        head("grok-events.jsonl", &step["events"]),
                    )
                    .unwrap();
                    chips(&state, agent, &path, &["--view", "conversation"])
                }
                "kimi-code" => {
                    let session = root.join("wd_proj/session_recorded");
                    let main = session.join("agents/main");
                    fs::create_dir_all(&main).unwrap();
                    fs::write(session.join("state.json"), json!({"id":"session_recorded","version":2,"agents":{"main":{"type":"main","homedir":main}}}).to_string()).unwrap();
                    let path = main.join("wire.jsonl");
                    fs::write(&path, head("kimi-code.jsonl", records)).unwrap();
                    chips(&state, agent, &path, &[])
                }
                "opencode" => {
                    let path = root.join("opencode.db");
                    database(&path, &head("opencode.jsonl", records));
                    chips(
                        &state,
                        agent,
                        &path,
                        &["--view", "conversation", "--session-id", "ses_1"],
                    )
                }
                other => panic!("no recording for {other}"),
            };
            assert_eq!(read, step["session"], "{agent}, step {index}");
        }
    }
}
