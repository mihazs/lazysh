//! Sessions each agent CLI itself recorded while it edited, created, deleted and renamed files
//! (`docs/reference/agent-file-edit-records`). `projected.json` is what the companion sends the Agent view for them;
//! the client draws its file cards from the same file (`AgentToolCard.records.test.tsx`).
#[path = "support/recorded_conversations.rs"]
mod recorded_conversations;

use lazysh_agent::transcript::{
    conversation, opencode_conversation, read_page, TranscriptAgent, TranscriptPage,
};
use serde_json::{json, Map, Value};
use std::{fs, path::Path};

const DIRECTORY: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/file-edits");

/// OpenCode keeps its session in a database, so the recording holds its `session_message` rows.
fn opencode(records: &str) -> TranscriptPage {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().canonicalize().unwrap().join("opencode.db");
    let db = recorded_conversations::opencode_database(&path, "v2");
    let rows: Vec<Value> = records
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    recorded_conversations::opencode_rows(&db, "selected", &rows);
    opencode_conversation(&path, "selected", 100).unwrap()
}

/// The tool calls and results of one recording, read the way the app reads that agent.
fn tool_blocks(name: &str, agent: TranscriptAgent) -> Value {
    let path = Path::new(DIRECTORY).join(format!("{name}.jsonl"));
    let page = match agent {
        TranscriptAgent::Opencode => opencode(&fs::read_to_string(&path).unwrap()),
        TranscriptAgent::KimiCode => {
            let directory = tempfile::tempdir().unwrap();
            let records = fs::read_to_string(&path).unwrap();
            let journal = recorded_conversations::kimi_journal(directory.path(), &records);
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
fn only_a_kimi_code_write_of_a_missing_file_is_named_create() {
    let tracked = |path: &str, entry: Value| json!({"type":"file_history.tracked","agentId":"main","path":path,"entry":entry});
    let event =
        |event: Value| json!({"type":"context.append_loop_event","agentId":"main","event":event});
    let step = || event(json!({"type":"step.begin"}));
    let write = |id: &str, path: &str| {
        event(
            json!({"type":"tool.call","toolCallId":id,"name":"Write","args":{"path":path,"content":"x"}}),
        )
    };
    let records = [
        json!({"type":"metadata","protocol_version":"1.5","min_protocol_version":"1.5"}),
        step(),
        tracked("old.txt", json!({"key":"file-history/a@v1"})),
        write("existing", "/proj/old.txt"),
        tracked("big.bin", json!({"key":null,"oversize":true})),
        write("oversize", "/proj/big.bin"),
        // A sub-agent's new file is tracked here, but its call is in the sub-agent's own journal.
        tracked("sub.txt", json!({"key":null})),
        step(),
        write("later", "/proj/sub.txt"),
        tracked("dir/new.txt", json!({"key":null})),
        write("new", "/proj/dir/new.txt"),
    ]
    .map(|record| format!("{record}\n"))
    .concat();
    let directory = tempfile::tempdir().unwrap();
    let journal = recorded_conversations::kimi_journal(directory.path(), &records);
    // The last page starts after the record that says the file was missing.
    let last = records.trim_end().rfind('\n').unwrap() + 1;
    let names = |offset: u64| -> Vec<Value> {
        read_page(&journal, TranscriptAgent::KimiCode, offset, 100)
            .unwrap()
            .messages
            .iter()
            .map(|message| message["blocks"][0]["name"].clone())
            .collect()
    };
    assert_eq!(names(0), ["Write", "Write", "Write", "create"]);
    assert_eq!(names(last as u64), ["create"]);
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
