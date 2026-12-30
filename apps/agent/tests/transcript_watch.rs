//! The long-lived `transcript-watch` stream through the real executable.
#[path = "support/binary.rs"]
mod binary;
#[cfg(unix)]
#[path = "support/codex_daemon.rs"]
mod codex_daemon;
#[path = "support/jsonl.rs"]
mod jsonl;
#[path = "support/process.rs"]
mod process;
#[path = "support/recorded_conversations.rs"]
mod recorded_conversations;

use rusqlite::params;
use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader, Write},
    path::Path,
    process::{Child, ChildStdin, Command, Stdio},
    sync::mpsc::{self, Receiver},
    time::{Duration, Instant},
};

const ID: &str = "11111111-1111-4111-8111-111111111111";

struct Watch {
    child: Child,
    stdin: Option<ChildStdin>,
    lines: Receiver<Value>,
}
impl Watch {
    fn start(args: &[&str], envs: &[(&str, &Path)]) -> Self {
        let mut command = Command::new(binary::path());
        command.arg("transcript-watch").args(args);
        for (key, value) in envs {
            command.env(key, value);
        }
        let mut child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let stdout = child.stdout.take().unwrap();
        let (sender, lines) = mpsc::channel();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                let _ = sender.send(serde_json::from_str(&line).unwrap());
            }
        });
        let stdin = child.stdin.take();
        Self {
            child,
            stdin,
            lines,
        }
    }
    /// Any frame, a heartbeat included, within the 20 s of silence after which the app calls the channel
    /// dead. A heartbeat can be late by one projection, and the 17 MiB one takes 3 to 6 s in a debug build.
    fn next(&self) -> Value {
        self.lines
            .recv_timeout(Duration::from_secs(20))
            .expect("a frame")
    }
    /// The next frame of `kind`; heartbeats and other frames on the way do not extend the wait.
    fn next_of(&self, kind: &str) -> Value {
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            let frame = self
                .lines
                .recv_timeout(deadline.saturating_duration_since(Instant::now()))
                .unwrap_or_else(|_| panic!("no {kind} frame within 10 s"));
            if frame["type"] == kind {
                return frame;
            }
        }
    }
}

fn record(id: &str, parent: Option<&str>, role: &str, text: &str) -> Value {
    json!({"type":role,"uuid":id,"parentUuid":parent,"sessionId":ID,"message":{"content":text}})
}
fn append(path: &Path, record: &Value) {
    let mut file = std::fs::OpenOptions::new().append(true).open(path).unwrap();
    writeln!(file, "{record}").unwrap();
}

fn write_nested_workflow(folder: &Path, watch: &Watch) {
    std::fs::write(
        folder.join("agent-grandchild.meta.json"),
        json!({"toolUseId":"nested-agent"}).to_string(),
    )
    .unwrap();
    let deep = json!({"type":"assistant","uuid":"g1","parentUuid":"g0","message":{"content":[{"type":"tool_use","id":"deep-workflow","name":"Workflow","input":{"name":"deep review"}}]}});
    jsonl::write(
        &folder.join("agent-grandchild.jsonl"),
        &[record("g0", None, "user", "go"), deep],
    );
    let delta = watch.next_of("delta");
    assert!(delta["work"]
        .as_array()
        .unwrap()
        .iter()
        .any(|item| item["title"] == "deep review"));
}

#[test]
fn an_append_reaches_the_stream_within_one_interval_and_closing_stdin_ends_it() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("session.jsonl");
    jsonl::write(&path, &[record("m0", None, "user", "hello")]);
    let mut watch = Watch::start(
        &["--agent", "claude", "--path", path.to_str().unwrap()],
        &[],
    );
    let hello = watch.next();
    assert_eq!(
        (hello["type"].as_str(), hello["protocol"].as_u64()),
        (Some("hello"), Some(1))
    );
    assert_eq!(hello["intervalMs"], 250);
    let snapshot = watch.next();
    assert_eq!(snapshot["type"], "snapshot");
    assert_eq!(
        snapshot["entries"][0]["message"]["blocks"][0]["text"],
        "hello"
    );
    let appended = Instant::now();
    append(&path, &record("m1", Some("m0"), "assistant", "answer"));
    let delta = watch.next_of("delta");
    let latency = appended.elapsed();
    eprintln!("append to delta latency: {latency:?}");
    assert_eq!(delta["upserts"][0]["id"], "m1");
    assert!(latency < Duration::from_secs(2));
    drop(watch.stdin.take());
    let status = watch.child.wait().unwrap();
    assert!(status.success());
}

#[test]
fn a_child_workflow_reaches_the_real_stream_without_a_parent_write() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("session.jsonl");
    let parent = json!({"type":"assistant","uuid":"m1","parentUuid":"m0","message":{"content":[{"type":"tool_use","id":"parent","name":"Agent","input":{"description":"Review"}}]}});
    jsonl::write(&path, &[record("m0", None, "user", "go"), parent]);
    let folder = path.with_extension("").join("subagents");
    std::fs::create_dir_all(&folder).unwrap();
    let child = folder.join("agent-child1.jsonl");
    jsonl::write(&child, &[record("c0", None, "user", "review")]);
    std::fs::write(
        folder.join("agent-child1.meta.json"),
        json!({"toolUseId":"parent"}).to_string(),
    )
    .unwrap();
    let mut watch = Watch::start(
        &["--agent", "claude", "--path", path.to_str().unwrap()],
        &[],
    );
    watch.next_of("hello");
    watch.next_of("snapshot");
    let call = json!({"type":"assistant","uuid":"c1","parentUuid":"c0","message":{"content":[{"type":"tool_use","id":"nested","name":"Workflow","input":{"name":"child review"}}]}});
    let result = json!({"type":"user","uuid":"c2","parentUuid":"c1","message":{"content":[{"type":"tool_result","tool_use_id":"nested","content":"Transcript dir: /x/workflows/wf_child"}]}});
    let mut file = std::fs::OpenOptions::new()
        .append(true)
        .open(&child)
        .unwrap();
    write!(file, "{call}\n{result}\n").unwrap();
    let delta = watch.next_of("delta");
    assert!(delta["work"]
        .as_array()
        .unwrap()
        .iter()
        .any(|item| item["title"] == "child review"));
    let journal = folder.join("workflows/wf_child/journal.jsonl");
    std::fs::create_dir_all(journal.parent().unwrap()).unwrap();
    std::fs::write(
        journal,
        "{\"type\":\"started\",\"agentId\":\"worker1\",\"label\":\"reviewer\"}\n",
    )
    .unwrap();
    let delta = watch.next_of("delta");
    let workflow = delta["work"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["kind"] == "workflow")
        .unwrap();
    assert_eq!(workflow["workflow"]["agents"][0]["label"], "reviewer");
    // The running agent's own file is the only write: its tokens still reach the stream.
    jsonl::write(
        &folder.join("workflows/wf_child/agent-worker1.jsonl"),
        &[
            json!({"type":"assistant","message":{"content":[],"usage":{"input_tokens":2,"output_tokens":40}}}),
        ],
    );
    let delta = watch.next_of("delta");
    let tokens = delta["work"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["kind"] == "workflow")
        .unwrap()["workflow"]["totals"]["tokens"]
        .clone();
    assert_eq!(tokens, 42);
    let summary = path.with_extension("").join("workflows/wf_child.json");
    std::fs::create_dir_all(summary.parent().unwrap()).unwrap();
    std::fs::write(summary, "{\"status\":\"completed\"}").unwrap();
    let delta = watch.next_of("delta");
    assert_eq!(
        delta["work"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["kind"] == "workflow")
            .unwrap()["state"],
        "done"
    );
    let nested_agent = json!({"type":"assistant","uuid":"c3","parentUuid":"c2","message":{"content":[{"type":"tool_use","id":"nested-agent","name":"Agent","input":{"description":"Nested"}}]}});
    writeln!(file, "{nested_agent}").unwrap();
    write_nested_workflow(&folder, &watch);
    drop(watch.stdin.take());
    assert!(watch.child.wait().unwrap().success());
}

fn codex_legacy_watch_file(turn: &str, prompt: &str) -> (tempfile::TempDir, std::path::PathBuf) {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("rollout.jsonl");
    jsonl::write(
        &path,
        &[
            json!({"type":"session_meta","payload":{"id":ID,"history_mode":"legacy"}}),
            json!({"type":"event_msg","payload":{"type":"task_started","turn_id":turn}}),
            json!({"type":"event_msg","payload":{"type":"user_message","message":prompt}}),
        ],
    );
    (directory, path)
}

#[test]
fn codex_one_shot_page_keeps_the_same_message_cursor_as_the_live_tail() {
    let (_directory, path) = codex_legacy_watch_file("one", "earlier prompt");
    append(
        &path,
        &json!({"type":"event_msg","payload":{"type":"task_started","turn_id":"two"}}),
    );
    append(
        &path,
        &json!({"type":"event_msg","payload":{"type":"user_message","message":"latest prompt"}}),
    );
    let read = |before: Option<&str>| {
        let mut args = vec![
            "--agent",
            "codex",
            "--path",
            path.to_str().unwrap(),
            "--limit",
            "1",
            "--allow-large-history",
            "--once-page",
        ];
        if let Some(id) = before {
            args.extend(["--before", id]);
        }
        let mut watch = Watch::start(&args, &[]);
        let hello = watch.next();
        assert_eq!(hello["type"], "hello");
        assert_eq!(hello["mode"], "page");
        let page = watch.next_of("page")["page"].clone();
        assert_eq!(
            watch.lines.recv_timeout(Duration::from_secs(5)),
            Err(mpsc::RecvTimeoutError::Disconnected),
        );
        assert!(watch.child.wait().unwrap().success());
        page
    };
    let latest = read(None);
    assert_eq!(latest["messages"][0]["blocks"][0]["text"], "latest prompt");
    assert_eq!(latest["truncated"], true);
    let older = read(latest["messages"][0]["id"].as_str());
    assert_eq!(older["messages"][0]["blocks"][0]["text"], "earlier prompt");
    assert_eq!(older["hasNewer"], true);
}

#[test]
fn codex_watch_publishes_recorded_async_questions_without_pending_activity() {
    let (_directory, path) = codex_legacy_watch_file("turn", "initial prompt");
    let mut watch = Watch::start(
        &[
            "--agent",
            "codex",
            "--path",
            path.to_str().unwrap(),
            "--interval-ms",
            "50",
        ],
        &[],
    );
    watch.next_of("hello");
    watch.next_of("snapshot");
    append(
        &path,
        &json!({"type":"event_msg","payload":{"type":"item_completed","turn_id":"turn","item":{
            "type":"AgentMessage","id":"owned-call","delivery":"async","content":[{"type":"Text","text":"Which color?\n- Red"}],
            "questions":[{"title":"Which color?","options":["Red"]}]
        }}}),
    );
    let delta = watch.next_of("delta");
    let message = delta["upserts"]
        .as_array()
        .and_then(|messages| {
            messages
                .iter()
                .map(|entry| &entry["message"])
                .find(|m| m["blocks"][0]["recordedAsyncQuestions"].is_array())
        })
        .unwrap_or_else(|| panic!("Missing recorded question in synthetic delta: {delta}"));
    assert_eq!(
        message["blocks"][0]["recordedAsyncQuestions"][0]["title"],
        "Which color?"
    );
    assert_ne!(delta["activity"], "waiting");
    assert!(message["blocks"][0].get("card").is_none());
    drop(watch.stdin.take());
    assert!(watch.child.wait().unwrap().success());
}

#[test]
fn codex_watch_crosses_the_size_limit_without_admitting_a_partial_record() {
    let (_directory, path) = codex_legacy_watch_file("one", "before crossing");
    let mut watch = Watch::start(
        &[
            "--agent",
            "codex",
            "--path",
            path.to_str().unwrap(),
            "--interval-ms",
            "50",
            "--allow-large-history",
        ],
        &[],
    );
    watch.next_of("hello");
    let initial = watch.next_of("snapshot");
    assert_ne!(initial["earlierOmitted"], true);
    assert!(initial.to_string().contains("before crossing"));

    {
        let mut file = std::fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .unwrap();
        let padding = "x".repeat(1024 * 1024);
        for _ in 0..17 {
            writeln!(
                file,
                "{}",
                json!({"type":"event_msg","payload":{"type":"token_count","padding":padding}})
            )
            .unwrap();
        }
        writeln!(
            file,
            "{}",
            json!({"type":"event_msg","payload":{"type":"user_message","message":"after crossing"}})
        )
        .unwrap();
    }
    let mut received_after = false;
    let crossing_deadline = Instant::now() + Duration::from_secs(30);
    while !received_after {
        assert!(
            Instant::now() < crossing_deadline,
            "missing post-crossing message"
        );
        let frame = watch.next();
        assert_ne!(frame["type"], "end", "watch ended while crossing the limit");
        assert_ne!(frame["earlierOmitted"], true);
        received_after |= frame.to_string().contains("after crossing");
    }
    let output = Command::new(binary::path())
        .args([
            "transcript",
            "--agent",
            "codex",
            "--path",
            path.to_str().unwrap(),
            "--view",
            "conversation",
            "--allow-large-history",
        ])
        .output()
        .unwrap();
    assert!(output.status.success());
    let page: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_ne!(page["earlierOmitted"], true);
    let page_text = page.to_string();
    assert!(page_text.contains("before crossing"));
    assert!(page_text.contains("after crossing"));

    let record =
        json!({"type":"event_msg","payload":{"type":"agent_message","message":"completed append"}})
            .to_string();
    let split = record.len() / 2;
    {
        let mut file = std::fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .unwrap();
        file.write_all(&record.as_bytes()[..split]).unwrap();
    }
    let deadline = Instant::now() + Duration::from_millis(800);
    while let Ok(frame) = watch
        .lines
        .recv_timeout(deadline.saturating_duration_since(Instant::now()))
    {
        assert!(!frame.to_string().contains("completed append"));
        assert_ne!(frame["earlierOmitted"], true);
        assert_ne!(frame["type"], "end", "watch ended on an incomplete record");
        if Instant::now() >= deadline {
            break;
        }
    }
    {
        let mut file = std::fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .unwrap();
        file.write_all(&record.as_bytes()[split..]).unwrap();
        file.write_all(b"\n").unwrap();
    }
    loop {
        let frame = watch.next();
        assert_ne!(
            frame["type"], "end",
            "watch ended after completing the record"
        );
        assert_ne!(frame["earlierOmitted"], true);
        if frame.to_string().contains("completed append") {
            break;
        }
    }
    drop(watch.stdin.take());
    assert!(watch.child.wait().unwrap().success());

    let mut old = Watch::start(
        &[
            "--agent",
            "codex",
            "--path",
            path.to_str().unwrap(),
            "--interval-ms",
            "50",
        ],
        &[],
    );
    old.next_of("hello");
    assert_eq!(old.next_of("end")["reason"], "TooLarge");
    assert!(!old.child.wait().unwrap().success());
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
#[test]
fn selected_claude_session_streams_workflow_progress_without_parent_writes() {
    let home = tempfile::tempdir().unwrap();
    let project = home.path().join("projects/one");
    std::fs::create_dir_all(&project).unwrap();
    let path = project.join(format!("{ID}.jsonl"));
    let call = json!({"type":"assistant","uuid":"m1","parentUuid":"m0","sessionId":ID,"message":{"content":[{"type":"tool_use","id":"w1","name":"Workflow","input":{"name":"review"}}]}});
    let result = json!({"type":"user","uuid":"m2","parentUuid":"m1","sessionId":ID,"message":{"content":[{"type":"tool_result","tool_use_id":"w1","content":"Transcript dir: /x/workflows/wf_owned"}]}});
    jsonl::write(&path, &[record("m0", None, "user", "go"), call, result]);
    let mut watch = Watch::start(
        &[
            "--agent",
            "claude",
            "--session-id",
            ID,
            "--interval-ms",
            "50",
        ],
        &[("CLAUDE_CONFIG_DIR", home.path())],
    );
    watch.next_of("hello");
    let snapshot = watch.next_of("snapshot");
    assert_eq!(snapshot["work"][0]["title"], "review");
    let journal = path
        .with_extension("")
        .join("subagents/workflows/wf_owned/journal.jsonl");
    std::fs::create_dir_all(journal.parent().unwrap()).unwrap();
    std::fs::write(
        &journal,
        "{\"type\":\"started\",\"agentId\":\"worker\",\"label\":\"reviewer\"}\n",
    )
    .unwrap();
    let delta = watch.next_of("delta");
    assert_eq!(
        delta["work"][0]["workflow"]["agents"][0]["label"],
        "reviewer"
    );
    let summary = path.with_extension("").join("workflows/wf_owned.json");
    std::fs::create_dir_all(summary.parent().unwrap()).unwrap();
    std::fs::write(&summary, "{\"status\":\"completed\"}").unwrap();
    let delta = watch.next_of("delta");
    assert_eq!(delta["work"][0]["state"], "done");
    let agent = json!({"type":"assistant","uuid":"m3","parentUuid":"m2","sessionId":ID,"message":{"content":[{"type":"tool_use","id":"parent-agent","name":"Agent","input":{"description":"Delegate"}}]}});
    append(&path, &agent);
    watch.next_of("delta");
    let subagents = path.with_extension("").join("subagents");
    std::fs::write(
        subagents.join("agent-child.meta.json"),
        json!({"toolUseId":"parent-agent"}).to_string(),
    )
    .unwrap();
    let child_workflow = json!({"type":"assistant","uuid":"c1","parentUuid":"c0","message":{"content":[{"type":"tool_use","id":"child-workflow","name":"Workflow","input":{"name":"child review"}},{"type":"tool_use","id":"nested-agent","name":"Agent","input":{"description":"Nested"}}]}});
    jsonl::write(
        &subagents.join("agent-child.jsonl"),
        &[record("c0", None, "user", "review"), child_workflow],
    );
    let delta = watch.next_of("delta");
    assert!(delta["work"]
        .as_array()
        .unwrap()
        .iter()
        .any(|item| item["title"] == "child review"));
    let child_result = json!({"type":"user","uuid":"c2","parentUuid":"c1","message":{"content":[{"type":"tool_result","tool_use_id":"child-workflow","content":"Transcript dir: /x/workflows/wf_nested"}]}});
    append(&subagents.join("agent-child.jsonl"), &child_result);
    let delta = watch.next_of("delta");
    assert!(delta["work"]
        .as_array()
        .unwrap()
        .iter()
        .any(|item| item["runId"] == "wf_nested"));
    let nested_journal = subagents.join("workflows/wf_nested/journal.jsonl");
    std::fs::create_dir_all(nested_journal.parent().unwrap()).unwrap();
    std::fs::write(
        nested_journal,
        "{\"type\":\"started\",\"agentId\":\"nested-worker\",\"label\":\"nested reviewer\"}\n",
    )
    .unwrap();
    let delta = watch.next_of("delta");
    assert!(delta["work"]
        .as_array()
        .unwrap()
        .iter()
        .any(|item| item["workflow"]["agents"][0]["label"] == "nested reviewer"));
    write_nested_workflow(&subagents, &watch);
    #[cfg(unix)]
    {
        std::fs::remove_file(&summary).unwrap();
        let run = journal.parent().unwrap();
        let retired = run.with_file_name("retired");
        std::fs::rename(run, retired).unwrap();
        let outside = home.path().join("outside");
        std::fs::create_dir(&outside).unwrap();
        std::fs::write(
            outside.join("journal.jsonl"),
            "{\"type\":\"started\",\"agentId\":\"worker\",\"label\":\"outside-secret\"}\n",
        )
        .unwrap();
        std::os::unix::fs::symlink(outside, run).unwrap();
        let mut removed = false;
        for _ in 0..3 {
            let delta = watch.next_of("delta");
            assert!(!delta.to_string().contains("outside-secret"));
            if delta["work"][0].get("workflow").is_none() {
                removed = true;
                break;
            }
        }
        assert!(removed);
    }
    drop(watch.stdin.take());
    assert!(watch.child.wait().unwrap().success());
}

#[test]
fn a_provider_session_id_is_resolved_inside_the_agent_data_root_only() {
    let home = tempfile::tempdir().unwrap();
    let project = home.path().join("projects/one");
    std::fs::create_dir_all(&project).unwrap();
    jsonl::write(
        &project.join(format!("{ID}.jsonl")),
        &[record("m0", None, "user", "hello")],
    );
    let args = [
        "--agent",
        "claude",
        "--session-id",
        ID,
        "--interval-ms",
        "50",
    ];
    #[allow(unused_mut)]
    let mut watch = Watch::start(&args, &[("CLAUDE_CONFIG_DIR", home.path())]);
    watch.next_of("hello");
    assert_eq!(watch.next_of("snapshot")["branchId"], "m0");
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    {
        let path = project.join(format!("{ID}.jsonl"));
        let agent = json!({"type":"assistant","uuid":"m1","parentUuid":"m0","sessionId":ID,"message":{"content":[{"type":"tool_use","id":"parent","name":"Agent","input":{"description":"delegate"}}]}});
        append(&path, &agent);
        watch.next_of("delta");
        let folder = path.with_extension("").join("subagents");
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(
            folder.join("agent-child.meta.json"),
            json!({"toolUseId":"parent"}).to_string(),
        )
        .unwrap();
        let workflow = json!({"type":"assistant","uuid":"c1","parentUuid":"c0","message":{"content":[{"type":"tool_use","id":"wf","name":"Workflow","input":{"name":"agent-only"}}]}});
        jsonl::write(
            &folder.join("agent-child.jsonl"),
            &[record("c0", None, "user", "go"), workflow],
        );
        let delta = watch.next_of("delta");
        assert!(delta["work"]
            .as_array()
            .unwrap()
            .iter()
            .any(|item| item["title"] == "agent-only"));
        drop(watch.stdin.take());
        assert!(watch.child.wait().unwrap().success());
    }
    let other = tempfile::tempdir().unwrap();
    std::fs::create_dir(other.path().join("projects")).unwrap();
    let mut refused = Watch::start(&args, &[("CLAUDE_CONFIG_DIR", other.path())]);
    refused.next_of("hello");
    assert_eq!(refused.next_of("end")["reason"], "InvalidArgument");
    assert!(!refused.child.wait().unwrap().success());
}

#[test]
fn a_reference_streams_the_reported_conversation_and_a_foreign_one_streams_nothing() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("session.jsonl");
    jsonl::write(&path, &[record("m0", None, "user", "hello")]);
    let state = directory.path().join("state");
    let companion = |args: &[&str], input: &Value, state: &Path| {
        process::run(
            Command::new(binary::path())
                .args(args)
                .env("LAZYSH_STATE_DIR", state)
                .env("TMUX_PANE", "%7"),
            input.to_string().as_bytes(),
        )
    };
    let payload = json!({"hook_event_name":"UserPromptSubmit","session_id":"owned","cwd":"/owned","transcript_path":path});
    assert!(companion(
        &["ingest", "--agent", "claude", "--reported-history"],
        &payload,
        &state
    )
    .status
    .success());
    let lookup = companion(
        &["reported-history", "--reference", "--session-id", "owned"],
        &Value::Null,
        &state,
    );
    let reply: Value = serde_json::from_slice(&lookup.stdout).unwrap();
    let token = reply["reference"].as_str().unwrap();
    let args = [
        "--agent",
        "claude",
        "--reference",
        token,
        "--interval-ms",
        "50",
    ];
    let watch = Watch::start(&args, &[("LAZYSH_STATE_DIR", &state)]);
    watch.next_of("hello");
    assert_eq!(
        watch.next_of("snapshot")["entries"][0]["message"]["blocks"][0]["text"],
        "hello"
    );
    let foreign = directory.path().join("foreign-state");
    let refused = Command::new(binary::path())
        .arg("transcript-watch")
        .args(args)
        .env("LAZYSH_STATE_DIR", &foreign)
        .output()
        .unwrap();
    assert!(!refused.status.success() && refused.stdout.is_empty());
    let other_agent = Command::new(binary::path())
        .args(["transcript-watch", "--agent", "codex", "--reference", token])
        .env("LAZYSH_STATE_DIR", &state)
        .output()
        .unwrap();
    assert!(!other_agent.status.success() && other_agent.stdout.is_empty());
}

#[test]
fn an_older_or_conflicting_invocation_is_a_usage_error_with_exit_code_two() {
    let run = |args: &[&str]| {
        Command::new(binary::path())
            .args(args)
            .output()
            .unwrap()
            .status
            .code()
    };
    assert_eq!(run(&["transcript-watch", "--agent", "claude"]), Some(2));
    assert_eq!(
        run(&[
            "transcript-watch",
            "--agent",
            "claude",
            "--path",
            "a",
            "--session-id",
            ID
        ]),
        Some(2)
    );
    assert_eq!(
        run(&[
            "transcript-watch",
            "--agent",
            "claude",
            "--path",
            "a",
            "--protocol",
            "2"
        ]),
        Some(2)
    );
    for other in [["--path", "a"], ["--session-id", ID]] {
        let mut args = vec!["transcript-watch", "--agent", "claude", "--reference", ID];
        args.extend(other);
        assert_eq!(run(&args), Some(2));
    }
}

#[test]
fn previews_of_attached_images_ride_the_stream_only_when_asked_for_and_only_for_a_named_file() {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let png = include_bytes!("../../client/e2e/fixtures/recorded-images/regions.png");
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("session.jsonl");
    let with_image = json!({"type":"user","uuid":"m0","parentUuid":null,"message":{"content":[
        {"type":"text","text":"look"},
        {"type":"image","source":{"type":"base64","media_type":"image/png","data":STANDARD.encode(png)}}
    ]}});
    jsonl::write(&path, &[with_image]);
    let first_blocks = |extra: &[&str]| {
        let mut args = vec!["--agent", "claude", "--path", path.to_str().unwrap()];
        args.extend_from_slice(extra);
        let watch = Watch::start(&args, &[]);
        watch.next_of("hello");
        watch.next_of("snapshot")["entries"][0]["message"]["blocks"].clone()
    };
    let plain = first_blocks(&[]);
    assert!(plain[1].get("imagePreview").is_none());
    let admitted = first_blocks(&["--inline-images"]);
    assert_eq!(admitted[1]["imagePreview"]["mimeType"], "image/png");
    assert_eq!(admitted[1]["imagePreview"]["width"], 32);
    // A provider session id has no named file to read previews from: refused, nothing streamed.
    let status = Command::new(binary::path())
        .args([
            "transcript-watch",
            "--agent",
            "claude",
            "--session-id",
            ID,
            "--inline-images",
        ])
        .output()
        .unwrap();
    assert!(!status.status.success());
}

#[test]
fn an_opencode_write_reaches_the_stream_while_its_rows_still_sit_in_the_write_ahead_log() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().canonicalize().unwrap().join("opencode.db");
    let db = recorded_conversations::opencode_database(&path, "v2");
    // Write-ahead logging with no checkpoint, as a running OpenCode: new rows move the log, not the file.
    db.pragma_update(None, "journal_mode", "WAL").unwrap();
    db.pragma_update(None, "wal_autocheckpoint", 0).unwrap();
    let message = |id: &str, seq: i64, role: &str, data: Value| {
        db.execute(
            "INSERT INTO session_message VALUES(?1,'selected',?2,?3,?4,?3)",
            params![id, role, seq, data.to_string()],
        )
        .unwrap();
    };
    message("msg_a", 1, "user", json!({"text":"question"}));
    let file = std::fs::metadata(&path).unwrap();
    let mut watch = Watch::start(
        &[
            "--agent",
            "opencode",
            "--path",
            path.to_str().unwrap(),
            "--database-session",
            "selected",
        ],
        &[],
    );
    assert_eq!(watch.next_of("hello")["agent"], "opencode");
    let snapshot = watch.next_of("snapshot");
    assert_eq!(snapshot["branchId"], "selected");
    assert_eq!(snapshot["entries"][0]["id"], "msg_a");
    message(
        "msg_b",
        2,
        "assistant",
        json!({"content":[{"type":"text","text":"answer"}]}),
    );
    let appended = Instant::now();
    let delta = watch.next_of("delta");
    assert_eq!(delta["upserts"][0]["id"], "msg_b");
    assert_eq!(
        delta["upserts"][0]["message"]["blocks"][0]["text"],
        "answer"
    );
    assert!(appended.elapsed() < Duration::from_secs(2));
    let after = std::fs::metadata(&path).unwrap();
    assert_eq!(
        (file.len(), file.modified().unwrap()),
        (after.len(), after.modified().unwrap()),
        "the row must have reached the stream through the log alone"
    );
    drop(watch.stdin.take());
    assert!(watch.child.wait().unwrap().success());
}

#[test]
fn opencode_goal_only_updates_and_clearing_reach_the_live_stream() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().canonicalize().unwrap().join("opencode.db");
    let db = recorded_conversations::opencode_database(&path, "v2");
    db.pragma_update(None, "journal_mode", "WAL").unwrap();
    db.pragma_update(None, "wal_autocheckpoint", 0).unwrap();
    db.execute_batch("CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
        .unwrap();
    let mut watch = Watch::start(
        &[
            "--agent",
            "opencode",
            "--path",
            path.to_str().unwrap(),
            "--database-session",
            "selected",
        ],
        &[],
    );
    watch.next_of("hello");
    assert!(watch.next_of("snapshot")["session"].is_null());
    let key = "plugin:006f00700065006e0063006f00640065002e0067006f0061006c:session:selected";
    let mut goal = json!({"id":"b1d1f8bb-71c6-4d53-923b-f2f959194667", "objective":"Ship safely", "status":"active", "rounds":0, "maxRounds":50, "boot":"72f6e862-ce8b-481a-946f-1c79446ad43b", "updatedAt":1792872000000_i64});
    db.execute(
        "INSERT INTO kv VALUES (?1,?2)",
        params![key, goal.to_string()],
    )
    .unwrap();
    let active = watch.next_of("delta");
    assert_eq!(active["session"]["goal"]["status"], "active");
    assert!(active["upserts"].as_array().unwrap().is_empty());
    goal["status"] = json!("paused");
    db.execute(
        "UPDATE kv SET value=?1 WHERE key=?2",
        params![goal.to_string(), key],
    )
    .unwrap();
    assert_eq!(
        watch.next_of("delta")["session"]["goal"]["status"],
        "paused"
    );
    db.execute("DELETE FROM kv WHERE key=?1", [key]).unwrap();
    assert!(watch.next_of("delta")["session"].is_null());
    drop(watch.stdin.take());
    assert!(watch.child.wait().unwrap().success());
}

#[test]
fn an_opencode_stream_needs_its_database_session_and_no_other_agent_takes_one() {
    let run = |args: &[&str]| {
        Command::new(binary::path())
            .arg("transcript-watch")
            .args(args)
            .output()
            .unwrap()
    };
    // Without a session the database cannot be read; a Claude Code file has none to name.
    assert!(!run(&["--agent", "opencode", "--path", "a"])
        .status
        .success());
    assert_eq!(
        run(&[
            "--agent",
            "claude",
            "--path",
            "a",
            "--database-session",
            "s"
        ])
        .status
        .code(),
        Some(1)
    );
    assert_eq!(
        run(&[
            "--agent",
            "opencode",
            "--session-id",
            ID,
            "--database-session",
            "s"
        ])
        .status
        .code(),
        Some(2)
    );
}

#[test]
fn claude_watch_keeps_streaming_while_the_transcript_crosses_the_size_limit() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("session.jsonl");
    let filler = "x".repeat(200 * 1024);
    let chain = |from: usize, to: usize| -> Vec<Value> {
        (from..to)
            .map(|n| {
                let parent = (n > 0).then(|| format!("m{}", n - 1));
                record(&format!("m{n}"), parent.as_deref(), "user", &filler)
            })
            .collect()
    };
    // 70 records of 200 KiB stay under the 16 MiB bound; 90 are over it.
    jsonl::write(&path, &chain(0, 70));
    let mut watch = Watch::start(
        &["--agent", "claude", "--path", path.to_str().unwrap()],
        &[],
    );
    watch.next_of("snapshot");
    for message in chain(70, 90) {
        append(&path, &message);
    }
    assert!(std::fs::metadata(&path).unwrap().len() > 16 * 1024 * 1024);
    append(&path, &record("last", Some("m89"), "assistant", "crossed"));
    loop {
        let frame = watch.next();
        assert_ne!(
            frame["type"], "end",
            "watch ended when the bound was crossed"
        );
        if frame.to_string().contains("crossed") {
            break;
        }
    }
    drop(watch.stdin.take());
    assert!(watch.child.wait().unwrap().success());
}

#[cfg(unix)]
fn codex_item(ordinal: u64, kind: &str, id: &str, text: &str) -> Value {
    json!({"ordinal":ordinal,"type":"event_msg","payload":{"type":"item_completed","thread_id":ID,"turn_id":"t1",
        "item":{"type":kind,"id":id,"content":[{"type":"text","text":text}]}}})
}

/// A Codex rollout with a running turn, in a home whose daemon the test plays.
#[cfg(unix)]
fn running_codex_turn() -> (tempfile::TempDir, codex_daemon::Daemon, std::path::PathBuf) {
    let home = tempfile::tempdir().unwrap();
    let daemon = codex_daemon::Daemon::listen(home.path());
    let day = home.path().join("sessions/2026/12/23");
    std::fs::create_dir_all(&day).unwrap();
    let path = day.join(format!("rollout-2026-12-23T10-00-00-{ID}.jsonl"));
    jsonl::write(
        &path,
        &[
            json!({"ordinal":0,"type":"session_meta","payload":{"id":ID,"history_mode":"paginated"}}),
            json!({"ordinal":1,"type":"event_msg","payload":{"type":"task_started","turn_id":"t1"}}),
            codex_item(2, "UserMessage", "u1", "go"),
        ],
    );
    (home, daemon, path)
}

/// Let the watcher join a running thread whose turn holds `items`, and return what it asked with.
#[cfg(unix)]
fn resume(client: &mut codex_daemon::Client, items: Value) -> Value {
    client.answer(
        "thread/resume",
        json!({"modelProvider":"mock","thread":{"status":{"type":"active"}},
            "initialTurnsPage":{"data":[{"id":"t1","items":items}]}}),
    )
}

#[cfg(unix)]
fn watch_codex(path: &Path) -> Watch {
    let watch = Watch::start(&["--agent", "codex", "--path", path.to_str().unwrap()], &[]);
    watch.next_of("hello");
    let snapshot = watch.next_of("snapshot");
    assert_eq!(snapshot["entries"].as_array().unwrap().len(), 1);
    watch
}

/// A watch that has joined the running turn, its daemon holding `items`.
#[cfg(unix)]
fn joined_codex_turn(
    items: Value,
) -> (
    tempfile::TempDir,
    Watch,
    codex_daemon::Client,
    std::path::PathBuf,
) {
    let (home, daemon, path) = running_codex_turn();
    let watch = watch_codex(&path);
    let mut client = daemon.accept();
    client.greet(&[ID]);
    resume(&mut client, items);
    (home, watch, client, path)
}

#[cfg(unix)]
fn entry(frame: &Value) -> (&str, u64, &str) {
    let upsert = &frame["upserts"][0];
    (
        upsert["id"].as_str().unwrap(),
        upsert["rev"].as_u64().unwrap(),
        upsert["message"]["blocks"][0]["text"].as_str().unwrap(),
    )
}

#[cfg(unix)]
#[test]
fn a_reply_the_codex_daemon_streams_grows_in_place_until_the_rollout_records_it() {
    let (_home, daemon, path) = running_codex_turn();
    let watch = watch_codex(&path);
    let mut client = daemon.accept();
    client.greet(&["other", ID]);
    let asked = resume(
        &mut client,
        json!([
            {"type":"agentMessage","id":"done","text":"an earlier reply","completedAtMs":1},
            {"type":"agentMessage","id":"m1","text":"Hel","completedAtMs":null}]),
    );
    // The guard that keeps a thread nobody runs from being started from disk.
    assert_eq!(asked["modelProvider"], "lazysh-existing-only");
    assert_eq!(asked["threadId"], ID);
    let delta = watch.next_of("delta");
    assert_eq!(entry(&delta), ("2:t1m1", 1, "Hel"));
    // An approval asked of the terminal reaches every client of the thread.
    client.send(
        json!({"id":0,"method":"item/commandExecution/requestApproval","params":{"threadId":ID}}),
    );
    client.send(json!({"method":"item/agentMessage/delta","params":{"threadId":"other","turnId":"t1","itemId":"m1","delta":"not this thread"}}));
    client.send(json!({"method":"item/agentMessage/delta","params":{"threadId":ID,"turnId":"t1","itemId":"m1","delta":"lo"}}));
    assert_eq!(entry(&watch.next_of("delta")), ("2:t1m1", 2, "Hello"));
    append(&path, &codex_item(3, "AgentMessage", "m1", "Hello there"));
    let recorded = watch.next_of("delta");
    assert_eq!(entry(&recorded), ("2:t1m1", 3, "Hello there"));
    assert_eq!(recorded["upserts"].as_array().unwrap().len(), 1);
    append(
        &path,
        &json!({"ordinal":4,"type":"event_msg","payload":{"type":"task_complete","turn_id":"t1"}}),
    );
    let idle = watch.next_of("delta");
    assert_eq!(idle["activity"], "idle");
    // The turn is over: the watcher leaves, having said nothing to the approval.
    assert_eq!(client.read(), None);
}

#[cfg(unix)]
#[test]
fn a_command_a_reasoning_summary_and_a_plan_show_while_the_codex_daemon_runs_them() {
    let (_home, watch, mut client, _path) = joined_codex_turn(json!([
        {"type":"commandExecution","id":"c1","command":"/usr/bin/zsh -lc 'make test'","status":"inProgress",
            "aggregatedOutput":"half","completedAtMs":null}]));
    // A running command has no result: its output so far is beside the call, which reads as running.
    let delta = watch.next_of("delta");
    let command = &delta["upserts"][0]["message"];
    assert_eq!(command["id"], "2:t1c1");
    assert_eq!(
        command["blocks"],
        json!([{"type":"tool_use","id":"c1","name":"command","text":"make test","output":"half"}])
    );
    client.send(json!({"method":"item/commandExecution/outputDelta","params":{"threadId":ID,"turnId":"t1","itemId":"c1","delta":" done"}}));
    assert_eq!(
        watch.next_of("delta")["upserts"][0]["message"]["blocks"][0]["output"],
        "half done"
    );
    client.send(json!({"method":"item/completed","params":{"threadId":ID,"turnId":"t1","item":{
        "type":"commandExecution","id":"c1","command":"/usr/bin/zsh -lc 'make test'","status":"failed","exitCode":2,"aggregatedOutput":"boom"}}}));
    assert_eq!(
        watch.next_of("delta")["upserts"][0]["message"]["blocks"][1],
        json!({"type":"tool_result","id":"c1","text":"boom","isError":true})
    );
    client.send(json!({"method":"item/reasoning/summaryTextDelta","params":{"threadId":ID,"turnId":"t1","itemId":"r1","summaryIndex":0,"delta":"Thinking"}}));
    assert_eq!(
        watch.next_of("delta")["upserts"][0]["message"]["blocks"],
        json!([{"type":"thinking","text":"Thinking"}])
    );
    client.send(json!({"method":"item/plan/delta","params":{"threadId":ID,"turnId":"t1","itemId":"p1","delta":"# Plan"}}));
    assert_eq!(
        watch.next_of("delta")["upserts"][0]["message"]["blocks"],
        json!([{"type":"text","text":"# Plan","card":{"kind":"proposed_plan"}}])
    );
}

#[cfg(unix)]
#[test]
fn a_file_change_the_codex_daemon_holds_for_approval_shows_its_diff_as_the_rollout_will() {
    let (_home, watch, mut client, path) = joined_codex_turn(json!([]));
    // As Codex 0.180.0 sends it: an added file's text as its diff, a move named after the diff.
    let item = |status: &str| {
        json!({"type":"fileChange","id":"f1","status":status,"changes":[
            {"path":"/w/new.txt","kind":{"type":"add"},"diff":"hello\n"},
            {"path":"/w/old.txt","kind":{"type":"update","move_path":"/w/moved.txt"},
                "diff":"@@ -1 +1 @@\n-a\n+b\n\n\nMoved to: /w/moved.txt"}]})
    };
    client.send(json!({"method":"item/started","params":{"threadId":ID,"turnId":"t1","item":item("inProgress")}}));
    let running = watch.next_of("delta")["upserts"][0]["message"].clone();
    let patch = "*** Begin Patch\n*** Add File: /w/new.txt\n+hello\n*** Update File: /w/old.txt\n\
        *** Move to: /w/moved.txt\n@@ -1 +1 @@\n-a\n+b\n*** End Patch";
    assert_eq!(
        running["blocks"],
        json!([{"type":"tool_use","id":"f1","name":"apply_patch","text":patch}])
    );
    append(
        &path,
        &json!({"ordinal":3,"type":"event_msg","payload":{"type":"item_completed","thread_id":ID,"turn_id":"t1",
            "item":{"type":"FileChange","id":"f1","status":"declined","changes":{
                "/w/new.txt":{"type":"add","content":"hello\n"},
                "/w/old.txt":{"type":"update","unified_diff":"@@ -1 +1 @@\n-a\n+b\n","move_path":"/w/moved.txt"}}}}}),
    );
    let recorded = watch.next_of("delta");
    let upserts = recorded["upserts"].as_array().unwrap();
    assert_eq!(upserts.len(), 1);
    assert_eq!(upserts[0]["id"], running["id"]);
    assert_eq!(upserts[0]["message"]["blocks"][0], running["blocks"][0]);
    assert_eq!(upserts[0]["message"]["blocks"][1]["isError"], true);
}

#[cfg(unix)]
#[test]
fn a_thread_the_codex_daemon_does_not_run_is_never_resumed() {
    let (_home, daemon, path) = running_codex_turn();
    let watch = watch_codex(&path);
    let mut client = daemon.accept();
    client.greet(&["other"]);
    assert_eq!(client.read(), None);
    append(
        &path,
        &codex_item(3, "AgentMessage", "m1", "from the rollout"),
    );
    assert_eq!(
        entry(&watch.next_of("delta")),
        ("2:t1m1", 1, "from the rollout")
    );
}

#[cfg(unix)]
#[test]
fn a_codex_daemon_that_refuses_the_resume_leaves_the_conversation_as_recorded() {
    let (_home, daemon, path) = running_codex_turn();
    let watch = watch_codex(&path);
    let mut client = daemon.accept();
    client.greet(&[ID]);
    let request = client.read().unwrap();
    client
        .send(json!({"id":request["id"],"error":{"code":-32600,"message":"no longer configured"}}));
    assert_eq!(client.read(), None);
    append(
        &path,
        &json!({"ordinal":3,"type":"event_msg","payload":{"type":"task_complete","turn_id":"t1"}}),
    );
    let delta = watch.next_of("delta");
    assert_eq!(delta["activity"], "idle");
    assert_eq!(delta["upserts"].as_array().unwrap().len(), 0);
}
