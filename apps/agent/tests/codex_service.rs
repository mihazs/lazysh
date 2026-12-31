//! The real `lazysh-agent codex-service` against a stand-in for the Codex app-server daemon.
#![cfg(unix)]
#[path = "support/codex_daemon.rs"]
mod codex_daemon;

use serde_json::{json, Value};
use std::{
    path::Path,
    process::{Child, Command, Stdio},
};

const ID: &str = "0199c0de-0000-7000-8000-000000000001";

fn home() -> (tempfile::TempDir, codex_daemon::Daemon) {
    let home = tempfile::tempdir().unwrap();
    let daemon = codex_daemon::Daemon::listen(home.path());
    let day = home.path().join("sessions/2026/12/31");
    std::fs::create_dir_all(&day).unwrap();
    std::fs::write(
        day.join(format!("rollout-2026-12-31T10-00-00-{ID}.jsonl")),
        format!("{{\"type\":\"session_meta\",\"payload\":{{\"id\":\"{ID}\"}}}}\n"),
    )
    .unwrap();
    (home, daemon)
}

fn start(home: &Path, args: &[&str]) -> Child {
    Command::new(env!("CARGO_BIN_EXE_lazysh-agent"))
        .arg("codex-service")
        .args(args)
        .args(["--session-id", ID])
        .env("CODEX_HOME", home)
        .stdout(Stdio::piped())
        .spawn()
        .unwrap()
}

fn output(child: Child) -> Value {
    let output = child.wait_with_output().unwrap();
    assert!(output.status.success());
    serde_json::from_slice(&output.stdout).unwrap()
}

/// The daemon's side of one command up to the replay of `requests` to a turn that holds `items`.
fn serve(daemon: &codex_daemon::Daemon, items: Value, requests: &[Value]) -> codex_daemon::Client {
    let mut client = daemon.accept();
    client.greet(&[ID]);
    let flags = if requests.is_empty() {
        json!([])
    } else {
        json!(["waitingOnApproval"])
    };
    let asked = client.answer(
        "thread/resume",
        json!({"modelProvider":"mock","thread":{"status":{"type":"active","activeFlags":flags}},
            "initialTurnsPage":{"data":[{"id":"t1","status":"inProgress","items":items}]}}),
    );
    // Only a thread the daemon already runs may be joined.
    assert_eq!(asked["modelProvider"], "lazysh-existing-only");
    for request in requests {
        client.send(request.clone());
    }
    client
}

fn command(id: u64, text: &str) -> Value {
    json!({"id":id,"method":"item/commandExecution/requestApproval","params":{
        "threadId":ID,"turnId":"t1","itemId":"c1","command":text,"cwd":"/work",
        "availableDecisions":["accept",{"acceptWithExecpolicyAmendment":{}},"cancel"]}})
}

fn question() -> Value {
    json!({"id":7,"method":"item/tool/requestUserInput","params":{
        "threadId":ID,"turnId":"t1","itemId":"q1","questions":[{"id":"color","header":"Color",
            "question":"Which color?","isOther":true,"options":[{"label":"Red","description":"warm"}]}]}})
}

fn list(home: &Path, daemon: &codex_daemon::Daemon, items: Value, requests: &[Value]) -> Value {
    let child = start(home, &["list"]);
    let _client = serve(daemon, items, requests);
    output(child)
}

/// Reply to the request `listed` showed; the daemon replays `requests`, and resolves what is answered.
fn reply(
    home: &Path,
    daemon: &codex_daemon::Daemon,
    listed: &Value,
    chosen: [&str; 2],
    requests: &[Value],
) -> (Value, Option<Value>) {
    let card = &listed["requests"][0];
    let id = card["id"].to_string();
    let child = start(
        home,
        &[
            "reply",
            "--id",
            &id,
            "--expected-hash",
            card["hash"].as_str().unwrap(),
            chosen[0],
            chosen[1],
        ],
    );
    let mut client = serve(daemon, json!([]), requests);
    let sent = client.read();
    if let Some(sent) = &sent {
        client.send(json!({"method":"serverRequest/resolved","params":{"threadId":ID,"requestId":sent["id"]}}));
    }
    (output(child), sent)
}

fn refused(reason: &str) -> Value {
    json!({"schemaVersion":1,"accepted":false,"reason":reason})
}

#[test]
fn an_approval_is_listed_in_full_and_answered_only_for_the_request_that_was_shown() {
    let (home, daemon) = home();
    let requests = [command(3, "make deploy")];
    let listed = list(home.path(), &daemon, json!([]), &requests);
    assert_eq!(listed["turnId"], "t1");
    let card = &listed["requests"][0];
    assert_eq!((&card["id"], &card["kind"]), (&json!(3), &json!("command")));
    assert_eq!(card["detail"], "make deploy\ncwd: /work");
    // A decision that writes a lasting rule stays in the terminal.
    assert_eq!(card["decisions"], json!(["accept", "cancel"]));

    let answer =
        |chosen, requests: &[Value]| reply(home.path(), &daemon, &listed, chosen, requests);
    let (result, sent) = answer(["--decision", "accept"], &requests);
    assert_eq!(result, json!({"schemaVersion":1,"accepted":true}));
    assert_eq!(
        sent.unwrap(),
        json!({"id":3,"result":{"decision":"accept"}})
    );
    // Answered elsewhere, replaced by another command, or a decision the request does not offer:
    // nothing is sent.
    let replaced = [command(3, "make destroy")];
    for (chosen, requests, reason) in [
        ("accept", &[][..], "gone"),
        ("accept", &replaced[..], "changed"),
        ("decline", &requests[..], "unsupported"),
    ] {
        let (result, sent) = answer(["--decision", chosen], requests);
        assert_eq!((result, sent), (refused(reason), None));
    }
}

#[test]
fn a_question_is_answered_in_the_shape_the_codex_terminal_sends() {
    let (home, daemon) = home();
    let requests = [question()];
    let listed = list(home.path(), &daemon, json!([]), &requests);
    let field = &listed["requests"][0]["fields"][0];
    assert_eq!(field["key"], "color");
    assert_eq!(field["options"][0]["value"], "Red");
    assert_eq!(field["custom"], true);
    for (chosen, answers) in [
        (r#"{"color":"Red"}"#, json!(["Red"])),
        (
            r#"{"color":"teal"}"#,
            json!(["None of the above", "user_note: teal"]),
        ),
    ] {
        let (result, sent) = reply(
            home.path(),
            &daemon,
            &listed,
            ["--answer", chosen],
            &requests,
        );
        assert_eq!(result["accepted"], true);
        assert_eq!(
            sent.unwrap()["result"]["answers"]["color"]["answers"],
            answers
        );
    }
    for chosen in [r#"{}"#, r#"{"other":"Red"}"#, r#"{"color":""}"#] {
        let (result, sent) = reply(
            home.path(),
            &daemon,
            &listed,
            ["--answer", chosen],
            &requests,
        );
        assert_eq!((result, sent), (refused("invalid"), None));
    }
}

#[test]
fn a_file_change_is_offered_only_with_its_diff() {
    let (home, daemon) = home();
    let request = json!({"id":0,"method":"item/fileChange/requestApproval",
        "params":{"threadId":ID,"turnId":"t1","itemId":"f1"}});
    let item = json!([{"type":"fileChange","id":"f1","status":"inProgress",
        "changes":[{"path":"/work/a","kind":{"type":"add"},"diff":"hello\n"}]}]);
    let requests = [request];
    let card = list(home.path(), &daemon, item, &requests)["requests"][0].clone();
    assert_eq!(card["detail"], "add /work/a\nhello\n");
    // Without the item there is no diff to show: the terminal answers.
    let listed = list(home.path(), &daemon, json!([]), &requests);
    assert_eq!(listed["requests"], json!([]));
}

#[test]
fn only_the_named_running_turn_is_interrupted() {
    let (home, daemon) = home();
    let child = start(home.path(), &["interrupt", "--turn-id", "earlier"]);
    let mut client = serve(&daemon, json!([]), &[]);
    assert_eq!(client.read(), None);
    assert_eq!(output(child), refused("idle"));

    let child = start(home.path(), &["interrupt", "--turn-id", "t1"]);
    let mut client = serve(&daemon, json!([]), &[]);
    let asked = client.answer("turn/interrupt", json!({}));
    assert_eq!(asked, json!({"threadId":ID,"turnId":"t1"}));
    assert_eq!(output(child)["accepted"], true);
}

#[test]
fn without_a_daemon_nothing_is_listed() {
    let (home, daemon) = home();
    drop(daemon);
    assert_eq!(
        output(start(home.path(), &["list"])),
        json!({"schemaVersion":1,"service":{"available":false}})
    );
}
