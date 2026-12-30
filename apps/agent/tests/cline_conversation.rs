//! A session recorded from the real Cline CLI 3.0.77 (its TUI, a stand-in key and a local stand-in model; no account).
use lazysh_agent::transcript::{conversation, discover, TranscriptAgent};
use serde_json::{json, Value};
use std::{fs, path::PathBuf};

const RECORDED: &str = include_str!("fixtures/cline-3.0.77-session.messages.json");

fn session(root: &std::path::Path, id: &str, content: &str) -> PathBuf {
    let path = root.join(id).join(format!("{id}.messages.json"));
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(&path, content).unwrap();
    path
}

#[test]
fn a_recorded_session_renders_its_prompts_replies_tools_and_results() {
    let directory = tempfile::tempdir().unwrap();
    let path = session(directory.path(), "recorded", RECORDED);
    let page = conversation(&path, TranscriptAgent::Cline, 50).unwrap();
    let shown: Vec<String> = page
        .messages
        .iter()
        .flat_map(|message| {
            let role = message["role"].as_str().unwrap().to_owned();
            message["blocks"]
                .as_array()
                .unwrap()
                .iter()
                .map(move |block| {
                    let kind = block["type"].as_str().unwrap();
                    let said = match kind {
                        "tool_use" => block["name"].as_str().unwrap(),
                        "tool_result" if block["isError"] == true => "failed",
                        "tool_result" => "ok",
                        _ => block["text"].as_str().unwrap(),
                    };
                    format!("{role} {kind} {said}")
                })
        })
        .collect();
    let thought = "assistant thinking I should look before I answer.";
    let looking = "assistant text Checking the folder.";
    let answer = "assistant text The folder holds `notes.txt`.\n\n- It is **one** file.";
    assert_eq!(
        shown,
        [
            "user text please list the files",
            thought,
            looking,
            "assistant tool_use run_commands",
            "tool tool_result ok",
            "assistant tool_use read_files",
            "tool tool_result ok",
            answer,
            "user text edit the note",
            thought,
            looking,
            "assistant tool_use editor",
            "tool tool_result ok",
            "assistant tool_use run_commands",
            "tool tool_result failed",
            answer,
            "user text ask me",
            thought,
            looking,
            "assistant tool_use ask_question",
            "tool tool_result ok",
            answer,
        ]
    );
    // Per-input results (`run_commands`) and a JSON object in a string (`editor`) both show their `result`.
    assert_eq!(page.messages[2]["blocks"][0]["text"], "notes.txt\n");
    let edited = page.messages[8]["blocks"][0]["text"].as_str().unwrap();
    assert!(edited.starts_with("Edited /home/user/work/notes.txt"));
    // Cline's injected hook context is not shown.
    assert!(!serde_json::to_string(&page)
        .unwrap()
        .contains("hook_context"));
    assert_eq!(page.session, Some(json!({"model":"stand-in"})));
    assert_eq!(page.view, "active_branch");
    // The client's Agent view test renders exactly this page.
    let shown_by_client: Value = serde_json::from_str(include_str!(
        "../../client/src/test/cline-3.0.77-conversation.json"
    ))
    .unwrap();
    assert_eq!(serde_json::to_value(&page).unwrap(), shown_by_client);
}

#[test]
fn the_headless_reminder_is_not_a_prompt_and_a_half_written_file_is_an_error() {
    let directory = tempfile::tempdir().unwrap();
    let mut file: Value = serde_json::from_str(RECORDED).unwrap();
    file["messages"] = json!([
        {"id":"a","role":"user","content":[{"type":"text","text":"<user_input mode=\"yolo\">go</user_input>"}]},
        {"id":"b","role":"user","content":[{"type":"text","text":"[SYSTEM] This run is not complete"}],"metadata":{"userRunSpan":0}},
    ]);
    let path = session(directory.path(), "headless", &file.to_string());
    let page = conversation(&path, TranscriptAgent::Cline, 50).unwrap();
    assert_eq!(page.messages.len(), 1);
    assert_eq!(page.messages[0]["blocks"][0]["text"], "go");
    fs::write(&path, &RECORDED[..RECORDED.len() / 2]).unwrap();
    assert!(conversation(&path, TranscriptAgent::Cline, 50).is_err());
}

#[test]
fn discovery_names_each_lead_session_by_its_first_message() {
    let directory = tempfile::tempdir().unwrap();
    let path = session(directory.path(), "recorded", RECORDED);
    // Neither the session's metadata file nor another file beside it is a conversation.
    fs::write(path.with_file_name("recorded.json"), "{}").unwrap();
    fs::write(path.with_file_name("other.messages.json"), RECORDED).unwrap();
    let found =
        serde_json::to_value(discover(TranscriptAgent::Cline, Some(directory.path()), 10).unwrap())
            .unwrap();
    assert_eq!(found["sessions"].as_array().unwrap().len(), 1);
    assert_eq!(found["sessions"][0]["name"], "recorded");
    assert_eq!(
        found["sessions"][0]["sessionId"],
        "a4700881-5719-4d0c-8210-9b6ad0d3163c"
    );
}
