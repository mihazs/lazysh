//! What the Claude Code and Copilot CLI screens draw for hooks, skills, loaded files and sub-agents, over sessions
//! recorded from the real CLIs (`docs/reference/agent-activity-records/`, beside what each screen drew). The expected
//! event lines are the `.events.json` files, which the Agent view's own test renders.
use lazysh_agent::transcript::{conversation, read_page, TranscriptAgent, TranscriptPage};
use serde_json::Value;
use std::{fs, path::PathBuf};

fn fixture(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/agent-activity")
        .join(name)
}

fn assert_events(page: TranscriptPage, expected: &str) {
    let events: Vec<Value> = page
        .messages
        .into_iter()
        .filter(|message| message["role"] == "event")
        .map(|message| message["event"].clone())
        .collect();
    let expected: Vec<Value> =
        serde_json::from_str(&fs::read_to_string(fixture(expected)).unwrap()).unwrap();
    assert_eq!(events, expected);
}

#[test]
fn claude_code_hooks_skills_and_loaded_files_show_as_the_screen_draws_them() {
    let path = fixture("claude-code.jsonl");
    let page = conversation(&path, TranscriptAgent::Claude, 100).unwrap();
    assert_events(page, "claude-code.events.json");
}

#[test]
fn copilot_shows_background_sub_agents_and_keeps_hook_and_skill_records_hidden() {
    let path = fixture("copilot-cli.jsonl");
    let page = read_page(&path, TranscriptAgent::Copilot, 0, 100).unwrap();
    assert_events(page, "copilot-cli.events.json");
}
