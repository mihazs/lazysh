//! Qwen Code, Crush and OpenClaw, read through the built companion from the files each writes by default.
//! The fixtures are owned sessions; see `fixtures/owned-sessions/README.md`.
#![cfg(unix)]

use rusqlite::Connection;
use serde_json::{json, Value};
use std::{fs, path::Path, process::Command};

fn companion(home: &Path, arguments: &[&str]) -> Value {
    let output = Command::new(env!("CARGO_BIN_EXE_lazysh-agent"))
        .env_clear()
        .env("HOME", home)
        .args(arguments)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    serde_json::from_slice(&output.stdout).unwrap()
}

fn page(home: &Path, agent: &str, session: &Value, offset: &str) -> Value {
    let mut arguments = vec![
        "transcript",
        "--agent",
        agent,
        "--path",
        session["path"].as_str().unwrap(),
        "--offset",
        offset,
    ];
    if agent != "qwen-code" {
        arguments.extend(["--session-id", session["sessionId"].as_str().unwrap()]);
    }
    companion(home, &arguments)
}

fn only_session(home: &Path, agent: &str) -> Value {
    let found = companion(home, &["discover", "--agent", agent]);
    assert_eq!(
        found["sessions"].as_array().unwrap().len(),
        1,
        "{agent}: {found}"
    );
    assert_eq!(found["truncated"], false);
    found["sessions"][0].clone()
}

/// The turns every fixture session holds: a prompt, a reply with a tool call, its result and a final reply.
fn assert_conversation(page: &Value, tool: &str, listing: &str) {
    let messages = page["messages"].as_array().unwrap();
    let roles: Vec<_> = messages.iter().map(|message| &message["role"]).collect();
    assert_eq!(roles, ["user", "assistant", "tool", "assistant"], "{page}");
    assert_eq!(
        messages[0]["blocks"],
        json!([{"type":"text","text":"list the files"}])
    );
    assert_eq!(
        messages[1]["blocks"][0],
        json!({"type":"thinking","text":"I should look at the directory."})
    );
    assert_eq!(messages[1]["blocks"][1]["type"], "tool_use");
    assert_eq!(messages[1]["blocks"][1]["name"], tool);
    assert_eq!(messages[2]["blocks"][0]["type"], "tool_result");
    assert_eq!(messages[2]["blocks"][0]["id"], "call_mock_1");
    assert!(messages[2]["blocks"][0]["text"]
        .as_str()
        .unwrap()
        .contains(listing));
    assert_eq!(
        messages[3]["blocks"][0]["text"],
        "The directory has one file, notes.txt."
    );
    assert_eq!(page["hasMore"], false);
}

#[test]
fn qwen_code_chat_files_are_discovered_and_read_without_injected_turns() {
    let home = lazysh_common::test_support::private_tempdir();
    let chats = home.path().join(".qwen/projects/-work/chats");
    fs::create_dir_all(&chats).unwrap();
    let file = chats.join("22587b28-cd5e-45a6-a5e1-e1fe037d2dc0.jsonl");
    fs::write(
        &file,
        include_str!("fixtures/owned-sessions/qwen-code.jsonl"),
    )
    .unwrap();
    // Neither a project's memory nor a sidecar is a conversation.
    fs::write(chats.join("../meta.jsonl"), "{}\n").unwrap();
    fs::write(chats.join("22587b28.title.json"), "{}").unwrap();

    let session = only_session(home.path(), "qwen-code");
    assert_eq!(session["sessionId"], "22587b28-cd5e-45a6-a5e1-e1fe037d2dc0");
    let first = page(home.path(), "qwen-code", &session, "0");
    assert_conversation(&first, "run_shell_command", "notes.txt");
    assert_eq!(
        first["messages"][1]["usage"],
        json!({"inputTokens":120,"outputTokens":12,"cacheReadTokens":0})
    );

    let injected = json!({"uuid":"n","type":"user","provenance":"system","subtype":"notification","message":{"parts":[{"text":"task done"}]}});
    let failed = json!({"uuid":"f","type":"tool_result","message":{"parts":[{"functionResponse":{"id":"c","name":"read_file","response":{"error":"denied"}}}]}});
    let mut text = fs::read_to_string(&file).unwrap();
    // The last record is still being written.
    text.push_str(&format!("{injected}\n{failed}\n{{\"type\":\"user\""));
    fs::write(&file, text).unwrap();
    let next = page(
        home.path(),
        "qwen-code",
        &session,
        &first["nextOffset"].to_string(),
    );
    assert_eq!(
        next["messages"],
        json!([{"id":"f","role":"tool","blocks":[{"type":"tool_result","id":"c","name":"read_file","text":"denied","isError":true}]}])
    );
    assert_eq!(next["hasMore"], false);
}

#[test]
fn crush_sessions_are_found_through_its_project_list_and_an_unfinished_reply_waits() {
    let home = lazysh_common::test_support::private_tempdir();
    let project = home.path().join("work");
    fs::create_dir_all(project.join(".crush")).unwrap();
    let database = Connection::open(project.join(".crush/crush.db")).unwrap();
    database
        .execute_batch(include_str!("fixtures/owned-sessions/crush.sql"))
        .unwrap();
    database
        .execute_batch("INSERT INTO sessions VALUES ('child','parent','Sub-agent',1,1);")
        .unwrap();
    let data = home.path().join(".local/share/crush");
    fs::create_dir_all(&data).unwrap();
    // A listed project whose database is gone is skipped.
    let projects = json!({"projects":[
        {"path":project,"data_dir":project.join(".crush")},
        {"path":home.path().join("deleted"),"data_dir":".crush"},
    ]});
    fs::write(data.join("projects.json"), projects.to_string()).unwrap();

    let session = only_session(home.path(), "crush");
    assert_eq!(session["name"], "Mock reply.");
    let first = page(home.path(), "crush", &session, "0");
    assert_conversation(&first, "bash", "notes.txt");
    let cursor = first["nextOffset"].to_string();

    let id = session["sessionId"].as_str().unwrap();
    database
        .execute(
            "INSERT INTO messages VALUES ('live',?1,'assistant','[{\"type\":\"text\",\"data\":{\"text\":\"Hal\"}}]','m',1798083970)",
            [id],
        )
        .unwrap();
    let waiting = page(home.path(), "crush", &session, &cursor);
    assert_eq!(waiting["messages"], json!([]));
    assert_eq!(waiting["nextOffset"], first["nextOffset"]);
    database
        .execute(
            "UPDATE messages SET parts='[{\"type\":\"text\",\"data\":{\"text\":\"Half done.\"}},{\"type\":\"finish\",\"data\":{}}]' WHERE id='live'",
            [],
        )
        .unwrap();
    let done = page(home.path(), "crush", &session, &cursor);
    assert_eq!(done["messages"][0]["blocks"][0]["text"], "Half done.");
}

#[test]
fn openclaw_reads_plain_compressed_and_dropped_events_from_each_agent_database() {
    let home = lazysh_common::test_support::private_tempdir();
    let directory = home.path().join(".openclaw/agents/main/agent");
    fs::create_dir_all(&directory).unwrap();
    let database = Connection::open(directory.join("openclaw-agent.sqlite")).unwrap();
    database
        .execute_batch(include_str!("fixtures/owned-sessions/openclaw.sql"))
        .unwrap();

    let session = only_session(home.path(), "openclaw");
    assert_eq!(session["name"], "agent:main:main");
    let first = page(home.path(), "openclaw", &session, "0");
    assert_conversation(&first, "exec", "notes.txt");
    let cursor = first["nextOffset"].to_string();

    let compress = |text: String| {
        let event = json!({"type":"message","id":"big","message":{"role":"assistant","content":[{"type":"text","text":text}]}});
        ruzstd::encoding::compress_to_vec(
            event.to_string().as_bytes(),
            ruzstd::encoding::CompressionLevel::Fastest,
        )
    };
    let id = session["sessionId"].as_str().unwrap();
    let insert = "INSERT INTO transcript_events VALUES (?1,?2,NULL,1798084030000,?3,'message',?4)";
    for (seq, body, role) in [
        (20, Some(compress("compressed reply".into())), "assistant"),
        (21, Some(compress("x".repeat(300 * 1024))), "toolResult"),
        (22, None, "user"),
    ] {
        database
            .execute(insert, rusqlite::params![id, seq, body, role])
            .unwrap();
    }
    let next = page(home.path(), "openclaw", &session, &cursor);
    let messages = next["messages"].as_array().unwrap();
    assert_eq!(messages[0]["blocks"][0]["text"], "compressed reply");
    for (message, role) in messages[1..].iter().zip(["tool", "user"]) {
        assert_eq!(message["role"], role);
        assert!(message["blocks"][0]["text"]
            .as_str()
            .unwrap()
            .starts_with("Not shown:"));
    }
    assert_eq!(next["nextOffset"], 23);
}
