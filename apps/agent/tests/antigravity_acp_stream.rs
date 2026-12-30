#![cfg(unix)]
use serde_json::{json, Value};
use std::{fs, os::unix::fs::PermissionsExt, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::Command,
    time::timeout,
};

async fn receive(reader: &mut BufReader<tokio::process::ChildStdout>) -> Value {
    let mut line = String::new();
    assert!(
        timeout(Duration::from_secs(3), reader.read_line(&mut line))
            .await
            .unwrap()
            .unwrap()
            > 0
    );
    serde_json::from_str(&line).unwrap()
}

async fn finish_prompt(
    mut child: tokio::process::Child,
    input: tokio::process::ChildStdin,
    output: &mut BufReader<tokio::process::ChildStdout>,
) {
    assert_eq!(receive(output).await["action"], "prompt");
    assert_eq!(receive(output).await["result"]["stopReason"], "end_turn");
    drop(input);
    assert!(timeout(Duration::from_secs(3), child.wait())
        .await
        .unwrap()
        .unwrap()
        .success());
}

/// Swaps the provider executable the running companion will spawn next.
fn replace_provider(dir: &std::path::Path, script: String) {
    let replacement = dir.join("candidate");
    fs::write(&replacement, script).unwrap();
    fs::set_permissions(&replacement, fs::Permissions::from_mode(0o755)).unwrap();
    fs::rename(replacement, dir.join("agy")).unwrap();
}

async fn start(
    body: &str,
) -> (
    tempfile::TempDir,
    tokio::process::Child,
    tokio::process::ChildStdin,
    BufReader<tokio::process::ChildStdout>,
) {
    start_mode(body, false).await
}

async fn start_mode(
    body: &str,
    permissions: bool,
) -> (
    tempfile::TempDir,
    tokio::process::Child,
    tokio::process::ChildStdin,
    BufReader<tokio::process::ChildStdout>,
) {
    let header = r##"#!/bin/sh
IFS= read -r init
printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1}}'
IFS= read -r new
printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{"sessionId":"owned-session"}}'
"##;
    let flags: &[&str] = if permissions { &["--permissions"] } else { &[] };
    let (dir, child, input, mut output) = spawn(
        &[header, body].concat(),
        flags,
        json!({"type":"start","cwd":"/owned"}),
    )
    .await;
    assert_eq!(
        receive(&mut output).await,
        json!({"type":"ready","schemaVersion":1,"sessionId":"owned-session"})
    );
    (dir, child, input, output)
}

/// Runs the companion stream against `script` as `agy` and sends the start frame.
async fn spawn(
    script: &str,
    flags: &[&str],
    request: Value,
) -> (
    tempfile::TempDir,
    tokio::process::Child,
    tokio::process::ChildStdin,
    BufReader<tokio::process::ChildStdout>,
) {
    let dir = tempfile::tempdir().unwrap();
    let executable = dir.path().join("agy");
    fs::write(&executable, script).unwrap();
    fs::set_permissions(&executable, fs::Permissions::from_mode(0o755)).unwrap();
    let mut command = Command::new(env!("CARGO_BIN_EXE_lazysh-agent"));
    command.arg("antigravity-acp-stream").args(flags);
    let mut child = command
        .env("PATH", dir.path())
        .env("HOME", dir.path())
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let mut input = child.stdin.take().unwrap();
    let output = BufReader::new(child.stdout.take().unwrap());
    input
        .write_all(format!("{request}\n").as_bytes())
        .await
        .unwrap();
    (dir, child, input, output)
}

#[tokio::test]
async fn managed_channel_streams_bound_turns_and_closes_on_eof() {
    let (_dir, child, mut input, mut output) = start_mode(r##"IFS= read -r prompt
case "$prompt" in *'"method":"session/prompt"'*'"sessionId":"owned-session"'*) ;; *) exit 2 ;; esac
printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"owned-session","update":{"sessionUpdate":"agent_message_chunk"}}}'
printf '%s\n' '{"jsonrpc":"2.0","id":"p1","method":"session/request_permission","params":{"sessionId":"owned-session","toolCall":{"toolCallId":"t","title":"Read","rawInput":{"path":"/owned"}},"options":[{"kind":"allow_once","name":"Allow once","optionId":"allow"}]}}'
IFS= read -r cancel
case "$cancel" in *'"method":"session/cancel"'*'"sessionId":"owned-session"'*) ;; *) exit 3 ;; esac
IFS= read -r closed
case "$closed" in *'"id":"p1"'*'"outcome":{"outcome":"cancelled"}'*) ;; *) exit 5 ;; esac
printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"owned-session","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"cancel cleanup"}}}}'
printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"stopReason":"cancelled"}}'
IFS= read -r second
case "$second" in *'"id":4'*'"method":"session/prompt"'*) ;; *) exit 4 ;; esac
printf '%s\n' '{"jsonrpc":"2.0","id":4,"result":{"stopReason":"end_turn"}}'
IFS= read -r end
"##, true).await;
    input
        .write_all(b"{\"type\":\"prompt\",\"sessionId\":\"owned-session\",\"text\":\"hello\"}\n")
        .await
        .unwrap();
    assert_eq!(receive(&mut output).await["action"], "prompt");
    assert_eq!(receive(&mut output).await["type"], "update");
    let request = receive(&mut output).await;
    assert_eq!(request["type"], "permission");
    let token = request["request"]["token"].as_str().unwrap();
    input
        .write_all(b"{\"type\":\"cancel\",\"sessionId\":\"owned-session\"}\n")
        .await
        .unwrap();
    assert_eq!(receive(&mut output).await["action"], "cancel");
    assert_eq!(
        receive(&mut output).await,
        json!({"type":"permissionClosed","sessionId":"owned-session","request":{"token":token,"reason":"cancelled"}})
    );
    let trailing = receive(&mut output).await;
    assert_eq!(trailing["type"], "update");
    assert_eq!(
        trailing["event"]["params"]["update"]["content"]["text"],
        "cancel cleanup"
    );
    assert_eq!(
        receive(&mut output).await["result"]["stopReason"],
        "cancelled"
    );
    input
        .write_all(b"{\"type\":\"prompt\",\"sessionId\":\"owned-session\",\"text\":\"again\"}\n")
        .await
        .unwrap();
    finish_prompt(child, input, &mut output).await;
}

#[tokio::test]
async fn managed_channel_rejects_a_different_session() {
    for request in [
        b"{\"type\":\"prompt\",\"sessionId\":\"other\",\"text\":\"no\"}\n".as_slice(),
        b"{\"type\":\"resume\",\"sessionId\":\"other\"}\n".as_slice(),
    ] {
        let (_dir, mut child, mut input, _output) =
            start("IFS= read -r should_not_arrive\nexit 9\n").await;
        input.write_all(request).await.unwrap();
        assert!(!timeout(Duration::from_secs(3), child.wait())
            .await
            .unwrap()
            .unwrap()
            .success());
    }
}

#[tokio::test]
async fn rejected_history_replay_keeps_the_conversation_open() {
    let chunk = |text: &str| {
        format!(
            r#"'{{"jsonrpc":"2.0","method":"session/update","params":{{"sessionId":"owned-session","update":{{"sessionUpdate":"agent_message_chunk","content":{{"type":"text","text":"{text}"}}}}}}}}'"#
        )
    };
    // A long conversation has more chunks, or more text, than one replay may carry.
    let many = format!(
        "n=0; while [ \"$n\" -lt 300 ]; do printf '%s\\n' {}; n=$((n+1)); done",
        chunk("word")
    );
    let large = format!("printf '%s\\n' {}", chunk(&"x".repeat(49 * 1024)));
    for replay in [many, large] {
        let (dir, child, mut input, mut output) = start("IFS= read -r end\n").await;
        let script = format!(
            r##"#!/bin/sh
IFS= read -r init
printf '%s\n' '{{"jsonrpc":"2.0","id":1,"result":{{"protocolVersion":1,"agentCapabilities":{{"loadSession":true}}}}}}'
IFS= read -r load
{replay}
printf '%s\n' '{{"jsonrpc":"2.0","id":2,"result":{{}}}}'
IFS= read -r prompt
printf '%s\n' '{{"jsonrpc":"2.0","id":3,"result":{{"stopReason":"end_turn"}}}}'
IFS= read -r end
"##
        );
        replace_provider(dir.path(), script);
        input
            .write_all(b"{\"type\":\"resume\",\"sessionId\":\"owned-session\",\"history\":true}\n")
            .await
            .unwrap();
        assert_eq!(
            receive(&mut output).await,
            json!({"type":"resumeUnavailable","sessionId":"owned-session"})
        );
        input
            .write_all(
                b"{\"type\":\"prompt\",\"sessionId\":\"owned-session\",\"text\":\"after\"}\n",
            )
            .await
            .unwrap();
        finish_prompt(child, input, &mut output).await;
    }
}

#[tokio::test]
async fn resume_requires_capability_and_preserves_owned_session() {
    for (history, supported) in [(false, false), (false, true), (true, false), (true, true)] {
        let (dir, child, mut input, mut output) = start(
            r##"printf '%s\n' "$$" > "$HOME/oldpid"
IFS= read -r prompt
printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"stopReason":"end_turn"}}'
IFS= read -r next
printf '%s\n' '{"jsonrpc":"2.0","id":4,"result":{"stopReason":"end_turn"}}'
IFS= read -r end
"##,
        )
        .await;
        input
            .write_all(
                b"{\"type\":\"prompt\",\"sessionId\":\"owned-session\",\"text\":\"before\"}\n",
            )
            .await
            .unwrap();
        assert_eq!(receive(&mut output).await["action"], "prompt");
        assert_eq!(
            receive(&mut output).await["result"]["stopReason"],
            "end_turn"
        );
        let caps = match (history, supported) {
            (true, true) => r#"{"loadSession":true}"#,
            (false, true) => r#"{"sessionCapabilities":{"resume":{}}}"#,
            _ => "{}",
        };
        let method = if history {
            "session/load"
        } else {
            "session/resume"
        };
        let replay = if history {
            r#"printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"owned-session","update":{"sessionUpdate":"user_message_chunk","content":{"type":"text","text":"previous question"}}}}' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"owned-session","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"previous answer"}}}}'"#
        } else {
            ""
        };
        let script = format!(
            r##"#!/bin/sh
IFS= read -r init
printf '%s\n' '{{"jsonrpc":"2.0","id":1,"result":{{"protocolVersion":1,"agentCapabilities":{caps}}}}}'
IFS= read -r resume
IFS= read -r old < "$HOME/oldpid"
if kill -0 "$old" 2>/dev/null; then exit 6; fi
case "$resume" in *'"method":"{method}"'*'"sessionId":"owned-session"'*) ;; *) exit 4 ;; esac
case "$resume" in *'"cwd":"/owned"'*) ;; *) exit 5 ;; esac
{replay}
printf '%s\n' '{{"jsonrpc":"2.0","id":2,"result":{{}}}}'
IFS= read -r prompt
printf '%s\n' '{{"jsonrpc":"2.0","id":3,"result":{{"stopReason":"end_turn"}}}}'
IFS= read -r end
"##
        );
        replace_provider(dir.path(), script);
        let request = json!({"type":"resume","sessionId":"owned-session","history":history});
        input
            .write_all(format!("{request}\n").as_bytes())
            .await
            .unwrap();
        let response = receive(&mut output).await;
        if history && supported {
            assert_eq!(
                response,
                json!({"type":"replayed","sessionId":"owned-session","entries":[
                    {"role":"user","text":"previous question"},{"role":"agent","text":"previous answer"}
                ]})
            );
        } else {
            assert_eq!(
                response["type"],
                if supported {
                    "resumed"
                } else {
                    "resumeUnavailable"
                }
            );
        }
        input
            .write_all(
                b"{\"type\":\"prompt\",\"sessionId\":\"owned-session\",\"text\":\"after\"}\n",
            )
            .await
            .unwrap();
        finish_prompt(child, input, &mut output).await;
    }
}

#[tokio::test]
async fn opt_in_permission_requires_request_token_and_explicit_choice() {
    let (_dir, mut child, mut input, mut output) = start_mode(r##"IFS= read -r prompt
printf '%s\n' '{"jsonrpc":"2.0","id":"p1","method":"session/request_permission","params":{"sessionId":"owned-session","toolCall":{"toolCallId":"t","title":"Read","rawInput":{"path":"/owned"}},"options":[{"kind":"allow_once","name":"Allow once","optionId":"allow"}]}}'
IFS= read -r decision
case "$decision" in *'"id":"p1"'*'"optionId":"allow"'*'"outcome":"selected"'*) ;; *) exit 2 ;; esac
printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"stopReason":"end_turn"}}'
IFS= read -r end
"##, true).await;
    input
        .write_all(b"{\"type\":\"prompt\",\"sessionId\":\"owned-session\",\"text\":\"hi\"}\n")
        .await
        .unwrap();
    assert_eq!(receive(&mut output).await["type"], "accepted");
    let request = receive(&mut output).await;
    assert_eq!(request["request"]["input"]["path"], "/owned");
    assert_eq!(request["request"]["options"][0]["name"], "Allow once");
    let decision = json!({"type":"decide","sessionId":"owned-session","token":request["request"]["token"],"option":"allow"});
    input
        .write_all(format!("{decision}\n").as_bytes())
        .await
        .unwrap();
    assert_eq!(receive(&mut output).await["type"], "permissionClosed");
    assert_eq!(receive(&mut output).await["type"], "finished");
    drop(input);
    assert!(timeout(Duration::from_secs(3), child.wait())
        .await
        .unwrap()
        .unwrap()
        .success());
}

// The `elicitation/create` frame is what `agy` 1.6.4 sent for a two-question `ask_question` call
// (docs/reference/antigravity-acp-questions.md), with the session and call ids replaced.
#[tokio::test]
async fn forms_flag_answers_the_captured_antigravity_question() {
    let (_dir, child, mut input, mut output) = spawn(
        r##"#!/bin/sh
IFS= read -r init
case "$init" in *'"elicitation":{"form":{}}'*) ;; *) exit 2 ;; esac
printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1}}'
IFS= read -r new
printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{"sessionId":"owned-session"}}'
IFS= read -r prompt
printf '%s\n' '{"jsonrpc":"2.0","method":"elicitation/create","params":{"sessionId":"owned-session","toolCallId":"call","mode":"form","message":"The agent has 2 questions.","requestedSchema":{"type":"object","properties":{"q1":{"type":"string","title":"Which colour?","oneOf":[{"const":"1","title":"(Recommended) Red"},{"const":"2","title":"Blue"}]},"q1_other":{"type":"string","title":"Other","description":"Optional free-form answer to: Which colour?"},"q2":{"type":"array","title":"Which sizes?","items":{"anyOf":[{"const":"1","title":"Small"},{"const":"2","title":"Large"}]}},"q2_other":{"type":"string","title":"Other","description":"Optional free-form answer to: Which sizes?"}}}},"id":"1"}'
IFS= read -r answer
case "$answer" in *'"id":"1"'*) ;; *) exit 3 ;; esac
case "$answer" in *'"action":"accept"'*) ;; *) exit 4 ;; esac
case "$answer" in *'"q1":"2"'*'"q1_other":"teal"'*'"q2":["1","2"]'*) ;; *) exit 5 ;; esac
printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"stopReason":"end_turn"}}'
IFS= read -r end
"##,
        &["--forms"],
        json!({"type":"start","cwd":"/owned"}),
    )
    .await;
    assert_eq!(receive(&mut output).await["type"], "ready");
    input
        .write_all(b"{\"type\":\"prompt\",\"sessionId\":\"owned-session\",\"text\":\"ask\"}\n")
        .await
        .unwrap();
    assert_eq!(receive(&mut output).await["type"], "accepted");
    let form = receive(&mut output).await;
    assert_eq!(form["type"], "form");
    let answer = json!({"type":"formAnswer","sessionId":"owned-session","token":form["request"]["token"],"action":"accept","content":{"q1":"2","q1_other":"teal","q2":["1","2"]}});
    input
        .write_all(format!("{answer}\n").as_bytes())
        .await
        .unwrap();
    assert_eq!(receive(&mut output).await["type"], "formClosed");
    assert_eq!(receive(&mut output).await["type"], "finished");
    drop(input);
    let mut child = child;
    assert!(timeout(Duration::from_secs(3), child.wait())
        .await
        .unwrap()
        .unwrap()
        .success());
}

#[tokio::test]
async fn forms_flag_keeps_restoring_a_conversation() {
    let (_dir, _child, _input, mut output) = spawn(
        r##"#!/bin/sh
IFS= read -r init
case "$init" in *'"elicitation":{"form":{}}'*) ;; *) exit 2 ;; esac
printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1,"agentCapabilities":{"loadSession":true}}}'
IFS= read -r load
case "$load" in *'"method":"session/load"'*) ;; *) exit 3 ;; esac
printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{}}'
IFS= read -r end
"##,
        &["--forms"],
        json!({"type":"start","cwd":"/owned","sessionId":"owned-session"}),
    )
    .await;
    assert_eq!(receive(&mut output).await["type"], "ready");
    assert_eq!(receive(&mut output).await["type"], "replayed");
}

#[tokio::test]
async fn prompt_parts_reach_the_provider_as_one_message() {
    // Three 30 KiB parts and a tail: more than any one client frame, in order, then one prompt.
    let (_dir, child, mut input, mut output) = start(
        r##"IFS= read -r prompt
case "$prompt" in *'"text":"Aaaa'*'aaaaBbbbb'*'bbbbCcccc'*'ccccZ"'*) ;; *) exit 2 ;; esac
[ "${#prompt}" -gt 90000 ] || exit 3
printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"stopReason":"end_turn"}}'
IFS= read -r end
"##,
    )
    .await;
    for head in ['a', 'b', 'c'] {
        let text = head.to_uppercase().to_string() + &head.to_string().repeat(30 * 1024);
        let part = json!({"type":"promptPart","sessionId":"owned-session","text":text});
        input
            .write_all(format!("{part}\n").as_bytes())
            .await
            .unwrap();
    }
    input
        .write_all(b"{\"type\":\"prompt\",\"sessionId\":\"owned-session\",\"text\":\"Z\"}\n")
        .await
        .unwrap();
    finish_prompt(child, input, &mut output).await;
}
