//! Sessions each agent CLI itself recorded while it edited, created, deleted and renamed files
//! (`docs/reference/agent-file-edit-records`). `projected.json` is what the companion sends the Agent view for them;
//! the client draws its file cards from the same file (`AgentToolCard.records.test.tsx`).
#[path = "support/recorded_conversations.rs"]
mod recorded_conversations;

use lazysh_agent::transcript::{
    conversation, opencode_conversation, read_page, TranscriptAgent, TranscriptPage,
};
use rusqlite::params;
use serde_json::{json, Map, Value};
use std::{fs, path::Path};

const DIRECTORY: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/file-edits");

/// OpenCode keeps its session in a database, so the recording holds its `session_message` rows.
fn opencode(records: &str) -> TranscriptPage {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().canonicalize().unwrap().join("opencode.db");
    let db = recorded_conversations::opencode_database(&path, "v2");
    for line in records.lines() {
        let row: Value = serde_json::from_str(line).unwrap();
        db.execute(
            "INSERT INTO session_message VALUES(?1,'selected',?2,?3,?4,?5)",
            params![
                row["id"].as_str(),
                row["type"].as_str(),
                row["seq"].as_i64(),
                row["data"].to_string(),
                row["time_created"].as_i64()
            ],
        )
        .unwrap();
        for (ordinal, part) in row["parts"].as_array().unwrap().iter().enumerate() {
            db.execute(
                "INSERT INTO session_part VALUES(?1,'selected',?2,?3)",
                params![row["id"].as_str(), ordinal as i64, part.to_string()],
            )
            .unwrap();
        }
    }
    opencode_conversation(&path, "selected", 100).unwrap()
}

/// The tool calls and results of one recording, read the way the app reads that agent.
fn tool_blocks(name: &str, agent: TranscriptAgent) -> Value {
    let path = Path::new(DIRECTORY).join(format!("{name}.jsonl"));
    let page = match agent {
        TranscriptAgent::Opencode => opencode(&fs::read_to_string(&path).unwrap()),
        TranscriptAgent::KimiCode => {
            // The journal reader takes only the session layout Kimi Code itself writes.
            let directory = tempfile::tempdir().unwrap();
            let session = directory.path().canonicalize().unwrap().join("session_1");
            fs::create_dir_all(session.join("agents/main")).unwrap();
            let state = json!({"version":2,"id":"session_1","agents":{"main":
                {"type":"main","homedir":session.join("agents/main")}}});
            fs::write(session.join("state.json"), state.to_string()).unwrap();
            let journal = session.join("agents/main/wire.jsonl");
            fs::copy(&path, &journal).unwrap();
            read_page(&journal, agent, 0, 100).unwrap()
        }
        // These have no parsed conversation: the app reads their records.
        TranscriptAgent::Pi | TranscriptAgent::Copilot | TranscriptAgent::Kimi => {
            read_page(&path, agent, 0, 100).unwrap()
        }
        _ => conversation(&path, agent, 100).unwrap(),
    };
    page.messages
        .iter()
        .flat_map(|message| message["blocks"].as_array().unwrap())
        .filter(|block| matches!(block["type"].as_str(), Some("tool_use" | "tool_result")))
        .cloned()
        .collect()
}

#[test]
fn recorded_file_changes_reach_the_agent_view_as_tool_blocks() {
    let projected: Map<String, Value> = [
        ("claude-code", TranscriptAgent::Claude),
        ("codex", TranscriptAgent::Codex),
        ("codex-shell", TranscriptAgent::Codex),
        ("opencode", TranscriptAgent::Opencode),
        ("gemini", TranscriptAgent::Gemini),
        ("kimi-code", TranscriptAgent::KimiCode),
        ("pi", TranscriptAgent::Pi),
        ("copilot-cli", TranscriptAgent::Copilot),
        ("kimi-cli", TranscriptAgent::Kimi),
        ("grok-build", TranscriptAgent::GrokAcp),
    ]
    .into_iter()
    .map(|(name, agent)| (name.to_owned(), tool_blocks(name, agent)))
    .collect();
    let golden = Path::new(DIRECTORY).join("projected.json");
    if std::env::var_os("UPDATE_PROJECTED").is_some() {
        let text = serde_json::to_string_pretty(&projected).unwrap();
        fs::write(&golden, format!("{text}\n")).unwrap();
    }
    let expected: Value = serde_json::from_str(&fs::read_to_string(&golden).unwrap()).unwrap();
    assert_eq!(json!(projected), expected);
}

#[test]
fn recorded_codex_housekeeping_records_draw_no_line() {
    for name in ["codex", "codex-shell"] {
        let path = Path::new(DIRECTORY).join(format!("{name}.jsonl"));
        let records = fs::read_to_string(&path).unwrap();
        for kind in [
            "world_state",
            "thread_settings_applied",
            "token_usage_record",
        ] {
            assert!(records.contains(&format!("\"type\":\"{kind}\"")), "{kind}");
        }
        let page = conversation(&path, TranscriptAgent::Codex, 100).unwrap();
        let lines: Vec<&Value> = page
            .messages
            .iter()
            .filter(|message| message["event"]["kind"] == "unmapped")
            .map(|message| &message["event"]["text"])
            .collect();
        assert!(lines.is_empty(), "{name}: {lines:?}");
    }
}
