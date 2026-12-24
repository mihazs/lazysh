//! The model and effort the Agent view badge shows follow the newest signal of a session, also right after `/model` in the
//! TUI. The fixtures are real sessions (Claude Code 2.1.326, Codex 0.174.0, Gemini CLI 0.74.1) with the conversation
//! text, ids, paths and instructions removed; every prefix of one is what the companion reads at that moment of the
//! session. The Gemini CLI one ran against a loopback stand-in model.
use lazysh_agent::transcript::{conversation, TranscriptAgent};
use serde_json::{json, Value};
use std::fs;

/// `model` and `effort` of the session read from the first `lines` records of `fixture`.
fn shown(agent: TranscriptAgent, fixture: &str, lines: usize) -> (Value, Value) {
    let text = fs::read_to_string(format!("tests/fixtures/model-change/{fixture}")).unwrap();
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("session.jsonl");
    fs::write(
        &path,
        text.lines().take(lines).collect::<Vec<_>>().join("\n") + "\n",
    )
    .unwrap();
    let session = conversation(&path, agent, 50)
        .unwrap()
        .session
        .unwrap_or(Value::Null);
    (session["model"].clone(), session["effort"].clone())
}

#[test]
fn codex_follows_a_model_change_made_in_the_tui_before_the_next_turn() {
    let codex = |lines| shown(TranscriptAgent::Codex, "codex-0.174.0.jsonl", lines);
    // The first turn: its `turn_context` names `effort` itself, as Codex 0.174 writes it.
    assert_eq!(codex(3), (json!("gpt-6.2-sol"), json!("low")));
    assert_eq!(codex(8), (json!("gpt-6.2-sol"), json!("low")));
    // `/model` and the reasoning level of the dialog: recorded as `thread_settings_applied` at once, with no turn after it.
    assert_eq!(codex(9), (json!("gpt-6.1-terra"), json!("medium")));
    // The next turn's `turn_context` agrees.
    assert_eq!(codex(12), (json!("gpt-6.1-terra"), json!("medium")));
    assert_eq!(codex(16), (json!("gpt-6.1-terra"), json!("medium")));
}

#[test]
fn claude_follows_each_model_and_effort_change_of_the_tui_and_the_next_reply() {
    let claude = |lines| shown(TranscriptAgent::Claude, "claude-2.1.326.jsonl", lines);
    assert_eq!(claude(2), (json!("claude-sonnet-5-5"), json!("medium")));
    // `/model opus` and `/effort high`: the command output names them before any reply.
    assert_eq!(claude(5), (json!("Opus 5.5"), json!("medium")));
    assert_eq!(claude(8), (json!("Opus 5.5"), json!("high")));
    assert_eq!(claude(10), (json!("claude-opus-5-5"), json!("high")));
    // The `/model` dialog, to Sonnet as the saved default and to Fable for this session only.
    assert_eq!(claude(13), (json!("Sonnet 5.5"), json!("high")));
    assert_eq!(claude(16), (json!("Fable 5.2"), json!("high")));
    // The model picker shortcut (Alt+P, to Haiku) writes no record: the next reply is the first one to show it.
    assert_eq!(claude(18), (json!("claude-haiku-5-5"), json!("medium")));
}

#[test]
fn gemini_names_the_model_of_the_newest_reply_and_no_effort() {
    let gemini = |lines| shown(TranscriptAgent::Gemini, "gemini-0.74.1.jsonl", lines);
    assert_eq!(gemini(7), (json!("gemini-3.5-flash-lite"), Value::Null));
    // `/model` to gemini-2.5-pro wrote nothing: the next prompt still reads the old name, its reply the new one.
    assert_eq!(gemini(9), (json!("gemini-3.5-flash-lite"), Value::Null));
    assert_eq!(gemini(11), (json!("gemini-2.5-pro"), Value::Null));
}
