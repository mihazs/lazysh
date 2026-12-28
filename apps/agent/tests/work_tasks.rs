//! Sub-agents, background commands and monitors read from a synthetic Claude Code conversation. The record
//! shapes follow the ones Claude Code 2.1.3xx writes (Agent, Bash `run_in_background`, Monitor, TaskStop and
//! `<task-notification>` user records). Recorded workflow fixtures are redacted structural projections; their names,
//! identifiers, paths, text and metrics are synthetic, except `claude-recorded-concurrent-runs.json`: a real Claude Code
//! 2.1.354 session running two throwaway workflows at once, one of which threw, with only its paths rewritten.
use lazysh_agent::transcript::{conversation, TranscriptAgent};
use serde_json::{json, Value};
use std::fs;

struct Log(Vec<Value>);
impl Log {
    fn push(&mut self, kind: &str, minute: u32, content: Value) {
        let n = self.0.len();
        self.0.push(json!({
            "uuid":format!("r{n}"),"parentUuid":(n > 0).then(|| format!("r{}", n - 1)),"type":kind,
            "isSidechain":false,"timestamp":format!("2026-11-11T10:{minute:02}:00Z"),
            "message":{"role":kind,"content":content,"id":format!("m{n}")},
        }));
    }
    fn call(&mut self, minute: u32, id: &str, name: &str, input: Value) {
        self.push(
            "assistant",
            minute,
            json!([{"type":"tool_use","id":id,"name":name,"input":input}]),
        );
    }
    fn result(&mut self, minute: u32, id: &str, text: &str, error: bool) {
        self.push("user", minute, json!([{"type":"tool_result","tool_use_id":id,"content":[{"type":"text","text":text}],"is_error":error}]));
    }
    fn background_agent(&mut self, minute: u32, id: &str, description: &str, agent_id: &str) {
        self.call(
            minute,
            id,
            "Agent",
            json!({"description":description,"run_in_background":true}),
        );
        self.result(
            minute,
            id,
            &format!("Async agent launched successfully.\nagentId: {agent_id}"),
            false,
        );
    }
    fn notice(&mut self, minute: u32, body: &str) {
        self.push(
            "user",
            minute,
            json!(format!("<task-notification>\n{body}\n</task-notification>")),
        );
    }
    fn turn_end(&mut self, minute: u32, pending: u64) {
        let n = self.0.len();
        self.0.push(json!({"uuid":format!("r{n}"),"parentUuid":format!("r{}", n - 1),"type":"system","subtype":"turn_duration",
            "isSidechain":false,"timestamp":format!("2026-11-11T10:{minute:02}:00Z"),"durationMs":1000,"pendingBackgroundAgentCount":pending}));
    }
    fn save(&self, path: &std::path::Path) {
        fs::write(
            path,
            self.0.iter().map(|r| format!("{r}\n")).collect::<String>(),
        )
        .unwrap();
    }
    fn page(&self) -> Value {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("c.jsonl");
        fs::write(
            &path,
            self.0.iter().map(|r| format!("{r}\n")).collect::<String>(),
        )
        .unwrap();
        serde_json::to_value(conversation(&path, TranscriptAgent::Claude, 100).unwrap()).unwrap()
    }
    fn activity(&self) -> Value {
        self.page()["activity"].clone()
    }
    fn work(&self) -> Vec<Value> {
        self.page()["work"].as_array().cloned().unwrap_or_default()
    }
}
fn read_work(path: &std::path::Path) -> Vec<Value> {
    serde_json::to_value(conversation(path, TranscriptAgent::Claude, 100).unwrap()).unwrap()["work"]
        .as_array()
        .unwrap()
        .clone()
}
fn row<'a>(work: &'a [Value], id: &str) -> &'a Value {
    work.iter().find(|task| task["id"] == id).unwrap()
}

#[test]
fn a_sub_agent_runs_until_its_result_and_a_background_one_until_its_notice() {
    let mut log = Log(Vec::new());
    log.push("user", 0, json!("Audit it"));
    log.call(
        1,
        "a1",
        "Agent",
        json!({"description":"Review the diff","subagent_type":"general-purpose"}),
    );
    log.call(
        1,
        "a2",
        "Task",
        json!({"description":"Plan the work","run_in_background":true}),
    );
    log.call(1, "a3", "Agent", json!({"description":"Broken"}));
    let work = log.work();
    assert_eq!(work.len(), 3);
    assert!(work
        .iter()
        .all(|task| task["state"] == "running" && task["kind"] == "agent"));
    assert_eq!(row(&work, "a1")["subtitle"], "general-purpose");

    log.result(3, "a1", "No blockers found.\nSecond line", false);
    log.result(2, "a2", "Async agent launched successfully.\nagentId: a28f3 (internal ID)\nThe agent is working in the background.", false);
    log.result(3, "a3", "Agent crashed", true);
    let work = log.work();
    assert_eq!(row(&work, "a1")["state"], "done");
    assert_eq!(row(&work, "a1")["last"], "No blockers found.");
    assert_eq!(row(&work, "a1")["endedAt"], "2026-11-11T10:03:00Z");
    assert_eq!(
        (
            row(&work, "a2")["state"].clone(),
            row(&work, "a2")["taskId"].clone()
        ),
        (json!("running"), json!("a28f3"))
    );
    assert_eq!(row(&work, "a3")["state"], "failed");

    log.notice(9, "<task-id>a28f3</task-id>\n<status>completed</status>\n<summary>Agent \"Plan the work\" completed</summary>\n<result>Plan is ready\nmore</result>");
    let done = log.work();
    assert_eq!(row(&done, "a2")["state"], "done");
    assert_eq!(row(&done, "a2")["last"], "Plan is ready");
    assert_eq!(
        row(&done, "a2")["summary"],
        "Agent \"Plan the work\" completed"
    );
}

#[test]
fn a_command_claude_code_moves_to_the_background_counts_as_a_running_shell() {
    let mut log = Log(Vec::new());
    log.push("user", 0, json!("Watch CI"));
    log.call(
        1,
        "b1",
        "Bash",
        json!({"command":"gh run watch 1","run_in_background":true}),
    );
    log.result(
        1,
        "b1",
        "Command running in background with ID: bg1. Output is being written to: /tmp/bg1.output",
        false,
    );
    // No `run_in_background`: the harness moved it at its timeout, so the result names a background id.
    log.call(
        2,
        "t1",
        "Bash",
        json!({"command":"cargo test","timeout":600_000}),
    );
    log.result(2, "t1", "running 3 tests\nCommand did not complete within its 600s timeout and was moved to the background (ID: bg2). Output is being written to: /tmp/bg2.output. You will be notified when it completes.", false);
    log.call(2, "t2", "Bash", json!({"command":"sleep 5; echo done"}));
    log.result(2, "t2", "Command was moved to the background (ID: bg3) after running for 180s. Output is being written to: /tmp/bg3.output.", false);
    log.call(
        2,
        "m1",
        "Monitor",
        json!({"description":"PR checks","command":"gh pr checks 1"}),
    );
    log.result(
        2,
        "m1",
        "Monitor started (task mon1, expires in 30m unless the source ends first).",
        false,
    );
    log.call(3, "f1", "Bash", json!({"command":"ls"}));
    log.result(3, "f1", "a", false);
    // Output that merely quotes the wording is not a launch.
    log.call(3, "f2", "Bash", json!({"command":"grep -r moved src"}));
    log.result(
        3,
        "f2",
        "notes.md:3: Command was moved to the background (ID: x1)",
        false,
    );
    let work = log.work();
    let running = |kind: &str| {
        work.iter()
            .filter(|task| task["kind"] == kind && task["state"] == "running")
            .count()
    };
    assert_eq!((running("shell"), running("monitor")), (3, 1), "{work:?}");
    assert_eq!(work.len(), 4, "a foreground command is not background work");
    assert_eq!(row(&work, "t1")["taskId"], "bg2");
    assert_eq!(row(&work, "t1")["command"], "cargo test");
    assert_eq!(row(&work, "t1")["startedAt"], "2026-11-11T10:02:00Z");
    assert_eq!(row(&work, "t2")["taskId"], "bg3");

    log.notice(4, "<task-id>bg2</task-id>\n<tool-use-id>t1</tool-use-id>\n<status>completed</status>\n<summary>Background command \"cargo test\" completed</summary>");
    log.call(5, "s1", "TaskStop", json!({"task_id":"bg3"}));
    log.result(
        5,
        "s1",
        "{\"message\":\"Successfully stopped task: bg3\"}",
        false,
    );
    let work = log.work();
    assert_eq!(row(&work, "t1")["state"], "done");
    assert_eq!(row(&work, "t2")["state"], "stopped");
    assert_eq!(row(&work, "b1")["state"], "running");
}

#[test]
fn background_commands_and_monitors_keep_their_events_and_a_stop_ends_them() {
    let mut log = Log(Vec::new());
    log.push("user", 0, json!("Watch CI"));
    log.call(
        1,
        "b1",
        "Bash",
        json!({"command":"sleep 60; echo hi","description":"Wait for CI","run_in_background":true}),
    );
    log.result(
        1,
        "b1",
        "Command running in background with ID: bg1. Output is being written to: /tmp/bg1.output",
        false,
    );
    log.call(
        2,
        "m1",
        "Monitor",
        json!({"description":"PR checks","command":"gh pr checks 1","timeout_ms":600_000}),
    );
    log.result(
        2,
        "m1",
        "Monitor started (task mon1, expires in 10m unless the source ends first).",
        false,
    );
    log.call(2, "f1", "Bash", json!({"command":"ls"}));
    log.result(2, "f1", "a", false);
    log.notice(3, "<task-id>mon1</task-id>\n<summary>Monitor event: \"PR checks\"</summary>\n<event>lint: pass\ntests: pass</event>");
    let work = log.work();
    assert_eq!(work.len(), 2, "a foreground command is not background work");
    assert_eq!(
        (
            row(&work, "b1")["kind"].clone(),
            row(&work, "b1")["state"].clone(),
            row(&work, "b1")["command"].clone()
        ),
        (json!("shell"), json!("running"), json!("sleep 60; echo hi"))
    );
    assert_eq!(
        row(&work, "m1")["events"],
        json!(["lint: pass\ntests: pass"])
    );
    assert_eq!(row(&work, "m1")["last"], "tests: pass");
    assert_eq!(row(&work, "m1")["timeoutMs"], 600_000);

    log.notice(4, "<task-id>bg1</task-id>\n<tool-use-id>b1</tool-use-id>\n<status>completed</status>\n<summary>Background command \"Wait for CI\" completed (exit code 0)</summary>");
    log.call(5, "s1", "TaskStop", json!({"task_id":"mon1"}));
    log.result(
        5,
        "s1",
        "{\"message\":\"Successfully stopped task: mon1\"}",
        false,
    );
    let work = log.work();
    assert_eq!(row(&work, "b1")["state"], "done");
    assert_eq!(row(&work, "m1")["state"], "stopped");
    assert_eq!(row(&work, "m1")["endedAt"], "2026-11-11T10:05:00Z");
}

#[test]
fn a_monitor_ends_at_its_expiry_notice_and_takes_its_deadline_from_the_launch_result() {
    let mut log = Log(Vec::new());
    log.push("user", 0, json!("Watch"));
    for (call, launch) in [
        (
            "m1",
            "Monitor started (task mon1, expires in 5m unless the source ends first).",
        ),
        (
            "m2",
            "Monitor started (task mon2, expires in 1h 5m 3s unless the source ends first).",
        ),
        (
            "m3",
            "Monitor started (task mon3, persistent until stopped).",
        ),
    ] {
        log.call(1, call, "Monitor", json!({"command":"tail -f log"}));
        log.result(1, call, launch, false);
    }
    log.notice(2, "<task-id>mon1</task-id>\n<event>lint: pass</event>");
    let work = log.work();
    assert_eq!(
        row(&work, "m1")["state"],
        "running",
        "an event does not end a monitor"
    );
    assert_eq!(row(&work, "m1")["timeoutMs"], 300_000);
    assert_eq!(row(&work, "m2")["timeoutMs"], 3_903_000);
    assert!(row(&work, "m3").get("timeoutMs").is_none());

    log.notice(3, "<task-id>mon1</task-id>\n<event>[Monitor expired after 5m with no events delivered]</event>");
    let work = log.work();
    assert_eq!(row(&work, "m1")["state"], "done");
    assert_eq!(row(&work, "m1")["endedAt"], "2026-11-11T10:03:00Z");
    assert_eq!(row(&work, "m1")["events"].as_array().unwrap().len(), 2);
    assert_eq!(row(&work, "m2")["state"], "running");
    assert_eq!(row(&work, "m3")["state"], "running");
}

#[test]
fn a_failed_stop_a_failed_launch_and_an_unknown_notice_are_not_guessed() {
    let mut log = Log(Vec::new());
    log.push("user", 0, json!("Go"));
    log.call(
        1,
        "b1",
        "Bash",
        json!({"command":"make","run_in_background":true}),
    );
    log.result(1, "b1", "spawn failed", true);
    log.call(1, "m1", "Monitor", json!({"command":"tail -f log"}));
    log.result(1, "m1", "Monitor started (task mon1)", false);
    log.call(2, "s1", "TaskStop", json!({"task_id":"mon1"}));
    log.result(2, "s1", "No such task", true);
    let work = log.work();
    assert_eq!(row(&work, "b1")["state"], "failed");
    assert_eq!(row(&work, "b1")["title"], "make");
    assert_eq!(row(&work, "m1")["state"], "running");
    log.notice(3, "<task-id>mon1</task-id>\n<status>timed_out</status>");
    assert_eq!(row(&log.work(), "m1")["state"], "unknown");
    // A notice for a task the conversation never started changes nothing.
    log.notice(4, "<task-id>nope</task-id>\n<status>completed</status>");
    assert_eq!(log.work().len(), 2);
}

#[test]
fn a_finished_sub_agent_carries_its_tokens_and_run_time_and_a_workflow_waits_for_its_notice() {
    let mut log = Log(Vec::new());
    log.push("user", 0, json!("Go"));
    log.background_agent(1, "a1", "Review", "a1x");
    log.call(
        1,
        "w1",
        "Workflow",
        json!({"script":"export const meta = {\n  name: 'ship-release',\n};"}),
    );
    log.result(1, "w1", "Workflow started", false);
    log.notice(5, "<task-id>a1x</task-id>\n<tool-use-id>a1</tool-use-id>\n<status>completed</status>\n<usage><subagent_tokens>131015</subagent_tokens><tool_uses>23</tool_uses><duration_ms>182903</duration_ms></usage>");
    let work = log.work();
    assert_eq!(
        (
            row(&work, "a1")["tokens"].clone(),
            row(&work, "a1")["durationMs"].clone()
        ),
        (json!(131_015), json!(182_903))
    );
    assert_eq!(
        (
            row(&work, "w1")["kind"].clone(),
            row(&work, "w1")["title"].clone(),
            row(&work, "w1")["state"].clone()
        ),
        (json!("workflow"), json!("ship-release"), json!("running"))
    );
}

#[test]
fn the_notice_written_when_a_session_ends_stops_every_task_it_names() {
    let mut log = Log(Vec::new());
    log.push("user", 0, json!("Go"));
    for (call, task) in [("m1", "mon1"), ("m2", "mon2"), ("m3", "mon3")] {
        log.call(1, call, "Monitor", json!({"command":"tail -f log"}));
        log.result(1, call, &format!("Monitor started (task {task})"), false);
    }
    // Claude Code lists the tasks it never saw end, and an internal marker that is not one.
    log.notice(9, "<task-id>mon1</task-id>\n<task-id>mon3</task-id>\n<task-id>__orphan_summary__:shell</task-id>\n<status>stopped</status>\n<summary>2 background shell command tasks didn't finish before the previous session ended.</summary>");
    let work = log.work();
    assert_eq!(
        ["m1", "m2", "m3"].map(|id| row(&work, id)["state"].clone()),
        [json!("stopped"), json!("running"), json!("stopped")]
    );
    assert_eq!(row(&work, "m1")["endedAt"], "2026-11-11T10:09:00Z");
}

#[test]
fn a_conversation_without_background_work_reports_none() {
    let mut log = Log(Vec::new());
    log.push("user", 0, json!("Hi"));
    log.push("assistant", 1, json!([{"type":"text","text":"Hello"}]));
    assert!(log.work().is_empty());
}

#[test]
fn a_finished_turn_with_a_running_background_agent_is_still_working() {
    let mut log = Log(Vec::new());
    log.push("user", 0, json!("Go"));
    log.push(
        "assistant",
        1,
        json!([{"type":"text","text":"Started it."}]),
    );
    log.turn_end(2, 1);
    assert_eq!(log.activity(), "working");
    let mut idle = Log(log.0[..2].to_vec());
    idle.turn_end(2, 0);
    assert_eq!(idle.activity(), "idle");
}

fn side(n: usize, kind: &str, content: Value) -> Value {
    json!({"uuid":format!("c{n}"),"parentUuid":(n > 0).then(|| format!("c{}", n - 1)),"type":kind,"isSidechain":true,
        "agentId":"a1b2","timestamp":format!("2026-11-11T10:{:02}:00Z", n + 2),"message":{"role":kind,"content":content,"id":format!("cm{n}")}})
}

#[test]
fn a_sub_agent_with_its_own_files_gets_its_conversation_and_a_finished_state() {
    let directory = tempfile::tempdir().unwrap();
    let parent = directory.path().join("sess.jsonl");
    let mut log = Log(Vec::new());
    log.push("user", 0, json!("Audit it"));
    log.call(1, "a1", "Agent", json!({"description":"Review the diff"}));
    log.call(1, "a2", "Agent", json!({"description":"Still going"}));
    log.call(1, "a3", "Agent", json!({"description":"No files"}));
    log.save(&parent);
    let folder = directory.path().join("sess/subagents");
    fs::create_dir_all(&folder).unwrap();
    let child: Vec<Value> = vec![
        side(0, "user", json!("Review the diff")),
        side(
            1,
            "assistant",
            json!([{"type":"text","text":"Reading files.\nNo blockers."}]),
        ),
    ];
    fs::write(
        folder.join("agent-a1b2.jsonl"),
        child.iter().map(|r| format!("{r}\n")).collect::<String>(),
    )
    .unwrap();
    fs::write(
        folder.join("agent-a1b2.meta.json"),
        json!({"toolUseId":"a1","parentAgentId":null,"finished":true}).to_string(),
    )
    .unwrap();
    fs::write(folder.join("agent-c3d4.jsonl"), "{}\n").unwrap();
    fs::write(
        folder.join("agent-c3d4.meta.json"),
        json!({"toolUseId":"a2","finished":false}).to_string(),
    )
    .unwrap();
    // A meta file with an id that is not a plain identifier, and one that is not JSON, are ignored.
    fs::write(
        folder.join("agent-..%2Fx.meta.json"),
        json!({"toolUseId":"a3","finished":true}).to_string(),
    )
    .unwrap();
    fs::write(folder.join("agent-zzzz.meta.json"), "not json").unwrap();

    let work = serde_json::to_value(conversation(&parent, TranscriptAgent::Claude, 100).unwrap())
        .unwrap()["work"]
        .as_array()
        .unwrap()
        .clone();
    let first = row(&work, "a1");
    assert_eq!(
        (
            first["state"].clone(),
            first["taskId"].clone(),
            first["last"].clone()
        ),
        (json!("done"), json!("a1b2"), json!("Reading files."))
    );
    let path = first["childPath"].as_str().unwrap();
    assert_eq!(path, folder.join("agent-a1b2.jsonl").to_str().unwrap());
    assert_eq!(row(&work, "a2")["state"], "running");
    assert!(row(&work, "a2").get("childPath").is_some());
    assert!(row(&work, "a3").get("childPath").is_none());

    // The child file read on its own is a conversation, although every record is a sidechain record.
    let page = conversation(std::path::Path::new(path), TranscriptAgent::Claude, 100).unwrap();
    let roles: Vec<_> = page
        .messages
        .iter()
        .map(|m| m["role"].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(roles, ["user", "assistant"]);
    assert_eq!(page.messages[0]["blocks"][0]["text"], "Review the diff");
}

#[test]
fn a_workflow_launched_by_a_bound_subagent_appears_in_the_parent_session() {
    let directory = tempfile::tempdir().unwrap();
    let parent = directory.path().join("sess.jsonl");
    let mut log = Log(Vec::new());
    log.push("user", 0, json!("Review"));
    log.call(1, "parent-call", "Agent", json!({"description":"Review"}));
    log.save(&parent);
    let folder = directory.path().join("sess/subagents");
    fs::create_dir_all(&folder).unwrap();
    let mut orphan = side(
        1,
        "assistant",
        json!([{"type":"tool_use","id":"abandoned","name":"Workflow","input":{"name":"old branch"}}]),
    );
    orphan["uuid"] = json!("orphan");
    orphan["message"]["id"] = json!("orphan-message");
    let child = [
        side(0, "user", json!("Run a workflow")),
        orphan,
        side(
            1,
            "assistant",
            json!([{"type":"tool_use","id":"child-workflow","name":"Workflow","input":{"name":"child review"}}]),
        ),
        side(
            2,
            "user",
            json!([{"type":"tool_result","tool_use_id":"child-workflow","content":"Workflow launched in background. Task ID: child-task\nTranscript dir: /x/sess/subagents/workflows/wf_child"}]),
        ),
    ];
    fs::write(
        folder.join("agent-child1.jsonl"),
        child.iter().map(|r| format!("{r}\n")).collect::<String>(),
    )
    .unwrap();
    fs::write(
        folder.join("agent-child1.meta.json"),
        json!({"toolUseId":"parent-call","finished":false}).to_string(),
    )
    .unwrap();
    fs::write(
        folder.join("agent-unbound.jsonl"),
        child.iter().map(|r| format!("{r}\n")).collect::<String>(),
    )
    .unwrap();
    fs::write(
        folder.join("agent-unbound.meta.json"),
        json!({"toolUseId":"other-call"}).to_string(),
    )
    .unwrap();
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(
            folder.join("agent-child1.jsonl"),
            folder.join("agent-link.jsonl"),
        )
        .unwrap();
        fs::write(
            folder.join("agent-link.meta.json"),
            json!({"toolUseId":"parent-call"}).to_string(),
        )
        .unwrap();
    }
    let run = folder.join("workflows/wf_child");
    fs::create_dir_all(&run).unwrap();
    fs::write(
        run.join("journal.jsonl"),
        "{\"type\":\"started\",\"agentId\":\"worker1\",\"label\":\"reviewer\"}\n",
    )
    .unwrap();

    let work = read_work(&parent);
    let workflows: Vec<_> = work
        .iter()
        .filter(|item| item["kind"] == "workflow")
        .collect();
    assert_eq!(workflows.len(), 1);
    assert_eq!(workflows[0]["title"], "child review");
    assert_eq!(workflows[0]["runId"], "wf_child");
    assert_eq!(workflows[0]["workflow"]["agents"][0]["label"], "reviewer");

    fs::write(
        folder.join("agent-ambiguous.jsonl"),
        child.iter().map(|r| format!("{r}\n")).collect::<String>(),
    )
    .unwrap();
    fs::write(
        folder.join("agent-ambiguous.meta.json"),
        json!({"toolUseId":"parent-call"}).to_string(),
    )
    .unwrap();
    assert!(!read_work(&parent)
        .iter()
        .any(|item| item["kind"] == "workflow"));
}

#[test]
fn a_workflow_from_a_nested_bound_subagent_is_visible() {
    let directory = tempfile::tempdir().unwrap();
    let parent = directory.path().join("sess.jsonl");
    let mut log = Log(Vec::new());
    log.push("user", 0, json!("Review"));
    log.call(1, "root-call", "Agent", json!({"description":"Review"}));
    log.save(&parent);
    let folder = directory.path().join("sess/subagents");
    fs::create_dir_all(&folder).unwrap();
    for (id, call, records) in [
        (
            "child",
            "root-call",
            vec![
                side(0, "user", json!("Review")),
                side(
                    1,
                    "assistant",
                    json!([{"type":"tool_use","id":"nested-call","name":"Agent","input":{"description":"Nested"}}]),
                ),
            ],
        ),
        (
            "grandchild",
            "nested-call",
            vec![
                side(0, "user", json!("Run")),
                side(
                    1,
                    "assistant",
                    json!([{"type":"tool_use","id":"deep-workflow","name":"Workflow","input":{"name":"deep review"}}]),
                ),
            ],
        ),
    ] {
        fs::write(
            folder.join(format!("agent-{id}.meta.json")),
            json!({"toolUseId":call}).to_string(),
        )
        .unwrap();
        fs::write(
            folder.join(format!("agent-{id}.jsonl")),
            records.iter().map(|r| format!("{r}\n")).collect::<String>(),
        )
        .unwrap();
    }
    let work = read_work(&parent);
    assert!(work
        .iter()
        .any(|item| item["kind"] == "workflow" && item["title"] == "deep review"));
    fs::copy(
        folder.join("agent-grandchild.jsonl"),
        folder.join("agent-duplicate.jsonl"),
    )
    .unwrap();
    fs::write(
        folder.join("agent-duplicate.meta.json"),
        json!({"toolUseId":"nested-call"}).to_string(),
    )
    .unwrap();
    assert!(!read_work(&parent)
        .iter()
        .any(|item| item["title"] == "deep review"));
    fs::remove_file(folder.join("agent-duplicate.meta.json")).unwrap();
    fs::remove_file(folder.join("agent-duplicate.jsonl")).unwrap();
    log.call(2, "other-root", "Agent", json!({"description":"Other"}));
    log.save(&parent);
    fs::copy(
        folder.join("agent-child.jsonl"),
        folder.join("agent-other.jsonl"),
    )
    .unwrap();
    fs::write(
        folder.join("agent-other.meta.json"),
        json!({"toolUseId":"other-root"}).to_string(),
    )
    .unwrap();
    assert!(!read_work(&parent)
        .iter()
        .any(|item| item["title"] == "deep review"));
}

#[test]
fn redacted_recorded_launch_forms_preserve_titles_and_run_bindings() {
    let fixture: Value =
        serde_json::from_str(include_str!("fixtures/claude-recorded-launch-forms.json")).unwrap();
    let expected_titles = [
        "inline-review",
        "path-review",
        "resume-review",
        "named-review",
    ];
    for (scenario, title) in fixture["scenarios"]
        .as_array()
        .unwrap()
        .iter()
        .zip(expected_titles)
    {
        let form = scenario["form"].as_str().unwrap();
        let id = format!("call-{form}");
        let mut log = Log(Vec::new());
        log.push("user", 0, json!("Run"));
        log.call(1, &id, "Workflow", scenario["input"].clone());
        let launched = log.work();
        assert_eq!(launched[0]["title"], title);
        assert_eq!(launched[0]["state"], "running");
        if form == "resume" {
            assert_eq!(launched[0]["runId"], scenario["expectedRun"]);
        }
        log.push("user", 2, json!([scenario["result"].clone()]));
        let work = log.work();
        assert_eq!(work.len(), 1);
        assert_eq!(work[0]["title"], title);
        assert_eq!(work[0]["state"], "running");
        assert_eq!(work[0]["runId"], scenario["expectedRun"]);
        assert_eq!(work[0]["taskId"], scenario["expectedTask"]);
        // Only a resumed run names the run it continues.
        assert_eq!(
            work[0].get("resumedFromRunId"),
            (form == "resume").then(|| &scenario["input"]["resumeFromRunId"])
        );
    }
}

#[test]
fn a_redacted_recorded_failed_resume_keeps_its_script_and_run_identity() {
    let fixture: Value =
        serde_json::from_str(include_str!("fixtures/claude-resumed-error.json")).unwrap();
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("sess.jsonl");
    fs::write(
        &path,
        fixture["records"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| format!("{row}\n"))
            .collect::<String>(),
    )
    .unwrap();
    let work = read_work(&path);
    assert_eq!(work.len(), 1);
    assert_eq!(work[0]["kind"], "workflow");
    assert_eq!(work[0]["title"], "review");
    assert_eq!(work[0]["runId"], "wf_recorded");
    assert_eq!(work[0]["state"], "failed");
}

/// Writes the redacted recorded journal under a launched workflow and, when `status` is given,
/// the run's summary file with that terminal status; returns the parent transcript path.
fn recorded_run(directory: &std::path::Path, status: Option<&str>) -> std::path::PathBuf {
    let fixture: Value =
        serde_json::from_str(include_str!("fixtures/claude-stopped-workflow.json")).unwrap();
    let parent = directory.join("sess.jsonl");
    let mut log = Log(Vec::new());
    log.push("user", 0, json!("Run"));
    log.call(1, "workflow-call", "Workflow", json!({"name":"redacted"}));
    log.result(
        2,
        "workflow-call",
        "Transcript dir: /owned/workflows/wf_recorded",
        false,
    );
    log.save(&parent);
    let session = parent.with_extension("");
    let journal = session.join("subagents/workflows/wf_recorded/journal.jsonl");
    fs::create_dir_all(journal.parent().unwrap()).unwrap();
    fs::write(
        &journal,
        fixture["journal"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| format!("{row}\n"))
            .collect::<String>(),
    )
    .unwrap();
    if let Some(status) = status {
        let mut summary = fixture["summary"].clone();
        summary["status"] = json!(status);
        let path = session.join("workflows/wf_recorded.json");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, summary.to_string()).unwrap();
    }
    parent
}

/// Saves a conversation that launched one workflow, `w1`, with this launch result.
fn launched(directory: &std::path::Path, input: Value, result: &str) -> std::path::PathBuf {
    let parent = directory.join("sess.jsonl");
    let mut log = Log(Vec::new());
    log.push("user", 0, json!("Run"));
    log.call(1, "w1", "Workflow", input);
    log.result(1, "w1", result, false);
    log.save(&parent);
    parent
}

fn workflow_row(parent: &std::path::Path) -> Value {
    read_work(parent)
        .into_iter()
        .find(|item| item["kind"] == "workflow")
        .unwrap()
}

fn count_agents(row: &Value, state: &str) -> usize {
    row["workflow"]["agents"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|agent| agent["state"] == state)
        .count()
}

#[test]
fn a_redacted_recorded_stopped_workflow_preserves_agent_order_and_outcomes() {
    let directory = tempfile::tempdir().unwrap();
    let parent = recorded_run(directory.path(), None);
    let active = workflow_row(&parent);
    assert_eq!(active["state"], "running");
    assert_eq!(active["workflow"]["agents"].as_array().unwrap().len(), 27);
    assert_eq!(count_agents(&active, "running"), 1);
    let parent = recorded_run(directory.path(), Some("killed"));
    let row = workflow_row(&parent);
    let expected: Value =
        serde_json::from_str(include_str!("fixtures/claude-stopped-projection.json")).unwrap();
    assert_eq!(row["workflow"], expected);
    assert_eq!(row["state"], "stopped");
    let agents = row["workflow"]["agents"].as_array().unwrap();
    assert_eq!(agents.len(), 27);
    assert_eq!(agents[0]["agentId"], "agent01");
    assert_eq!(agents[26]["agentId"], "agent27");
    assert_eq!(count_agents(&row, "done"), 23);
    assert_eq!(count_agents(&row, "failed"), 3);
    assert_eq!(count_agents(&row, "unknown"), 1);
}

// Structural variant of the recorded stopped run: the observed journal with a `failed` summary.
// No real failed-run recording exists yet, so the summary status spelling is the code's own assumption.
#[test]
fn a_workflow_whose_summary_says_failed_ends_failed_and_keeps_its_agent_outcomes() {
    let directory = tempfile::tempdir().unwrap();
    let row = workflow_row(&recorded_run(directory.path(), Some("failed")));
    assert_eq!(row["state"], "failed");
    assert_eq!(count_agents(&row, "running"), 0);
    assert_eq!(count_agents(&row, "done"), 23);
    assert_eq!(count_agents(&row, "failed"), 3);
    assert_eq!(count_agents(&row, "unknown"), 1);
}

#[test]
fn a_dynamic_workflow_becomes_a_progress_tree_from_its_journal_and_summary_file() {
    let directory = tempfile::tempdir().unwrap();
    let parent = directory.path().join("sess.jsonl");
    let mut log = Log(Vec::new());
    log.push("user", 0, json!("Run the review workflow"));
    log.call(
        1,
        "w1",
        "Workflow",
        json!({"script":"export const meta = {\n  name: 'review-fix',\n  description: 'x'\n}"}),
    );
    log.result(1, "w1", "Workflow launched in background. Task ID: wtask1\nSummary: Review then fix\nTranscript dir: /home/u/.claude/projects/p/sess/subagents/workflows/wf_run1-abc", false);
    log.call(
        2,
        "w2",
        "Workflow",
        json!({"script":"export const meta = { name: \"second\" }"}),
    );
    log.result(2, "w2", "Workflow launched in background. Task ID: wtask2\nTranscript dir: /x/sess/subagents/workflows/wf_run2-def", false);
    log.save(&parent);
    let session = directory.path().join("sess");
    let journal_dir = session.join("subagents/workflows/wf_run1-abc");
    fs::create_dir_all(&journal_dir).unwrap();
    let lines = [
        json!({"type":"launched"}),
        json!({"type":"started","key":"k1","agentId":"aa1","label":"review:#1","phase":"Review"}),
        json!({"type":"started","key":"k2","agentId":"aa2","label":"review:#2","phase":"Review"}),
        json!({"type":"result","key":"k1","agentId":"aa1","result":{"ok":true}}),
        json!({"type":"started","key":"k3","agentId":"aa3","label":"fix:#1","phase":"Fix"}),
        json!({"type":"failed","key":"k2","agentId":"aa2"}),
    ];
    fs::write(
        journal_dir.join("journal.jsonl"),
        lines.iter().map(|l| format!("{l}\n")).collect::<String>(),
    )
    .unwrap();
    fs::write(journal_dir.join("agent-aa1.jsonl"), "{}\n").unwrap();
    let page = |parent: &std::path::Path| {
        serde_json::to_value(conversation(parent, TranscriptAgent::Claude, 100).unwrap()).unwrap()
            ["work"]
            .as_array()
            .unwrap()
            .clone()
    };

    // Running: no summary file yet, so the journal alone decides.
    let work = page(&parent);
    let first = row(&work, "w1");
    assert_eq!(
        (
            first["kind"].clone(),
            first["title"].clone(),
            first["taskId"].clone(),
            first["runId"].clone(),
            first["state"].clone()
        ),
        (
            json!("workflow"),
            json!("review-fix"),
            json!("wtask1"),
            json!("wf_run1-abc"),
            json!("running")
        )
    );
    let tree = &first["workflow"];
    // Without the summary file there is no name to give: the field is absent, never a null the app would refuse.
    assert!(tree.get("name").is_none());
    let states: Vec<_> = tree["agents"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| {
            (
                a["label"].as_str().unwrap().to_owned(),
                a["state"].as_str().unwrap().to_owned(),
            )
        })
        .collect();
    assert_eq!(
        states,
        [
            ("review:#1".to_owned(), "done".to_owned()),
            ("review:#2".to_owned(), "failed".to_owned()),
            ("fix:#1".to_owned(), "running".to_owned())
        ]
    );
    assert_eq!(
        tree["phases"],
        json!([{"title":"Review","state":"failed"},{"title":"Fix","state":"running"}])
    );
    assert_eq!(
        tree["agents"][0]["childPath"],
        journal_dir.join("agent-aa1.jsonl").to_str().unwrap()
    );
    assert!(tree["agents"][1].get("childPath").is_none());
    // A workflow whose files are missing keeps its launch evidence and no tree.
    assert!(row(&work, "w2").get("workflow").is_none());
    assert_eq!(row(&work, "w2")["title"], "second");

    // Killed: the summary file ends the workflow and an agent without an end is not confirmed.
    let summary = json!({"runId":"wf_run1-abc","workflowName":"review-fix","status":"killed","phases":[{"title":"Review"},{"title":"Fix"},{"title":"Report"}],
        "totalTokens":900,"totalToolCalls":12,
        "workflowProgress":[{"type":"workflow_phase","index":1,"title":"Review"},
            {"type":"workflow_agent","agentId":"aa1","label":"review:#1","phaseTitle":"Review","state":"done","tokens":500,"toolCalls":7,"durationMs":3000,"resultPreview":"No findings\nmore"},
            {"type":"workflow_agent","agentId":"aa3","label":"fix:#1","phaseTitle":"Fix","state":"progress","tokens":400,"toolCalls":5,"lastToolSummary":"cargo test"}]});
    fs::create_dir_all(session.join("workflows")).unwrap();
    fs::write(
        session.join("workflows/wf_run1-abc.json"),
        summary.to_string(),
    )
    .unwrap();
    let work = page(&parent);
    let first = row(&work, "w1");
    assert_eq!(first["state"], "stopped");
    let tree = &first["workflow"];
    assert_eq!(tree["name"], "review-fix");
    assert_eq!(
        tree["totals"],
        json!({"agents":3,"tokens":900,"toolCalls":12})
    );
    assert_eq!(tree["agents"][0]["last"], "No findings");
    assert_eq!(tree["agents"][0]["tokens"], 500);
    assert_eq!(tree["agents"][2]["state"], "unknown");
    assert_eq!(tree["agents"][2]["last"], "cargo test");
    assert_eq!(
        tree["phases"][2],
        json!({"title":"Report","state":"pending"})
    );
}

#[test]
fn a_finished_workflow_carries_each_agents_prompt_result_error_and_the_run_arguments_and_return_value(
) {
    let directory = tempfile::tempdir().unwrap();
    let parent = launched(
        directory.path(),
        json!({"script":"export const meta = { name: \"review-fix\" }"}),
        "Workflow launched in background. Task ID: wtask1\nTranscript dir: /x/sess/subagents/workflows/wf_detail-1",
    );
    let session = directory.path().join("sess");
    fs::create_dir_all(session.join("workflows")).unwrap();
    let long = "p".repeat(5000);
    let summary = json!({"runId":"wf_detail-1","workflowName":"review-fix","status":"failed",
        "args":{"mr":"!360"},"result":{"merged":false,"notes":long},"error":"API Error: Can't reach the API server",
        "scriptPath":"/h/sess/workflows/scripts/review-fix-wf_detail-1.js",
        "phases":[{"title":"Review"}],"totalTokens":9,"totalToolCalls":3,
        "workflowProgress":[
            {"type":"workflow_agent","agentId":"aa1","label":"ok","phaseTitle":"Review","state":"done","model":"claude-sonnet-5-5","attempt":1,"promptPreview":"Review !360","resultPreview":{"findings":0}},
            {"type":"workflow_agent","agentId":"aa2","label":"bad","phaseTitle":"Review","state":"error","attempt":2,"promptPreview":long,"error":"ENOTFOUND"}]});
    fs::write(
        session.join("workflows/wf_detail-1.json"),
        summary.to_string(),
    )
    .unwrap();
    let work = serde_json::to_value(conversation(&parent, TranscriptAgent::Claude, 100).unwrap())
        .unwrap()["work"]
        .clone();
    let tree = &row(work.as_array().unwrap(), "w1")["workflow"];
    assert_eq!(tree["args"], r#"{"mr":"!360"}"#);
    assert_eq!(tree["error"], "API Error: Can't reach the API server");
    assert_eq!(
        tree["scriptPath"],
        "/h/sess/workflows/scripts/review-fix-wf_detail-1.js"
    );
    let returned = tree["result"].as_str().unwrap();
    assert!(returned.starts_with(r#"{"merged":false"#) && returned.ends_with('…'));
    assert_eq!(returned.chars().count(), 1001);
    let (ok, bad) = (&tree["agents"][0], &tree["agents"][1]);
    assert_eq!(
        (&ok["prompt"], &ok["result"], &ok["attempt"], &ok["model"]),
        (
            &json!("Review !360"),
            &json!(r#"{"findings":0}"#),
            &json!(1),
            &json!("claude-sonnet-5-5")
        )
    );
    assert_eq!(
        (&bad["state"], &bad["error"], &bad["attempt"]),
        (&json!("failed"), &json!("ENOTFOUND"), &json!(2))
    );
    assert_eq!(bad["prompt"].as_str().unwrap().chars().count(), 301);
}

#[test]
fn a_script_path_or_resumed_workflow_is_titled_by_its_script_and_finds_its_run() {
    let directory = tempfile::tempdir().unwrap();
    let parent = directory.path().join("sess.jsonl");
    let mut log = Log(Vec::new());
    log.push("user", 0, json!("Resume the backlog"));
    log.call(
        1,
        "w1",
        "Workflow",
        json!({"scriptPath":"/h/sess/workflows/scripts/backlog-burner-wf_f8a75d16-658.js","resumeFromRunId":"wf_old-run"}),
    );
    log.result(
        1,
        "w1",
        "Workflow launched in background. Task ID: wtask1",
        false,
    );
    log.call(
        2,
        "w2",
        "Workflow",
        json!({"scriptPath":"/h/sess/workflows/scripts/pr-batch.js"}),
    );
    log.result(
        2,
        "w2",
        "Workflow launched in background. Task ID: wtask2",
        false,
    );
    log.save(&parent);
    let run = directory.path().join("sess/subagents/workflows/wf_old-run");
    fs::create_dir_all(&run).unwrap();
    fs::write(
        run.join("journal.jsonl"),
        format!(
            "{}\n",
            json!({"type":"started","agentId":"aa1","label":"a","phase":"P"})
        ),
    )
    .unwrap();
    let work = read_work(&parent);
    let (first, second) = (row(&work, "w1"), row(&work, "w2"));
    assert_eq!(first["title"], "backlog-burner");
    assert_eq!(first["runId"], "wf_old-run");
    assert_eq!(first["resumedFromRunId"], "wf_old-run");
    assert!(second.get("resumedFromRunId").is_none());
    assert_eq!(first["workflow"]["agents"][0]["state"], "running");
    assert_eq!(second["title"], "pr-batch");
    assert!(second.get("workflow").is_none());
}

/// A notice that arrived while a turn ran, as Claude Code writes it: an `attachment` record, not a message.
fn attached_notice(n: usize, body: &str) -> Value {
    json!({"uuid":format!("c{n}"),"parentUuid":(n > 0).then(|| format!("c{}", n - 1)),"type":"attachment","isSidechain":true,
        "agentId":"a1b2","timestamp":format!("2026-11-11T10:{:02}:00Z", n + 2),
        "attachment":{"type":"queued_command","commandMode":"task-notification",
            "prompt":format!("<task-notification>\n{body}\n</task-notification>")}})
}

/// Redacted from a recorded session: a sub-agent that ran a moved dev-server command, a wait loop that matches
/// itself (`pgrep -f`) and never ends, and monitors; the notices of the ended ones arrived as attachments.
#[test]
fn shells_and_monitors_of_a_sub_agent_count_until_a_notice_delivered_as_an_attachment_ends_them() {
    let directory = tempfile::tempdir().unwrap();
    let parent = directory.path().join("sess.jsonl");
    let mut log = Log(Vec::new());
    log.push("user", 0, json!("Move the icons"));
    log.call(
        1,
        "agent-call",
        "Agent",
        json!({"description":"Move header icons","run_in_background":true}),
    );
    log.result(
        1,
        "agent-call",
        "Async agent launched successfully.\nagentId: a1b2 (internal ID)",
        false,
    );
    log.call(
        2,
        "own",
        "Bash",
        json!({"command":"sleep 600","description":"Own shell","run_in_background":true}),
    );
    log.result(
        2,
        "own",
        "Command running in background with ID: own1. Output is being written to: /t/own1.output",
        false,
    );
    log.notice(9, "<task-id>a1b2</task-id>\n<tool-use-id>agent-call</tool-use-id>\n<status>completed</status>\n<summary>Agent \"Move header icons\" completed</summary>");
    log.save(&parent);
    let folder = directory.path().join("sess/subagents");
    fs::create_dir_all(&folder).unwrap();
    let call = |n: usize, id: &str, name: &str, input: Value| {
        side(
            n,
            "assistant",
            json!([{"type":"tool_use","id":id,"name":name,"input":input}]),
        )
    };
    let result = |n: usize, id: &str, text: &str| {
        side(
            n,
            "user",
            json!([{"type":"tool_result","tool_use_id":id,"content":text}]),
        )
    };
    let child = vec![
        side(0, "user", json!("Move the icons")),
        call(1, "dev", "Bash", json!({"command":"grep dev package.json; npx vite"})),
        result(2, "dev", "Command did not complete within its 120s timeout and was moved to the background (ID: dev1). Output is being written to: /t/dev1.output. You will be notified when it completes."),
        call(3, "wait", "Bash", json!({"command":"until ! pgrep -f \"playwright test\"; do sleep 5; done","run_in_background":true})),
        result(4, "wait", "Command running in background with ID: wait1. Output is being written to: /t/wait1.output"),
        call(5, "m1", "Monitor", json!({"description":"Wait for exit","command":"tail -f /t/wait1.output","timeout_ms":600_000})),
        result(6, "m1", "Monitor started (task mon1, expires in 10m unless the source ends first)."),
        call(7, "m2", "Monitor", json!({"description":"noop","command":"true"})),
        result(8, "m2", "Monitor started (task mon2, expires in 10m unless the source ends first)."),
        attached_notice(9, "<task-id>dev1</task-id>\n<tool-use-id>dev</tool-use-id>\n<status>completed</status>\n<summary>Background command finished</summary>"),
        attached_notice(10, "<task-id>mon2</task-id>\n<tool-use-id>m2</tool-use-id>\n<status>completed</status>\n<summary>Monitor ended</summary>"),
        side(11, "assistant", json!([{"type":"text","text":"Both ended."}])),
    ];
    fs::write(
        folder.join("agent-a1b2.jsonl"),
        child.iter().map(|r| format!("{r}\n")).collect::<String>(),
    )
    .unwrap();
    // The sub-agent has finished; Claude Code still counts the tasks it started that nothing ended.
    fs::write(
        folder.join("agent-a1b2.meta.json"),
        json!({"toolUseId":"agent-call","finished":true}).to_string(),
    )
    .unwrap();

    let work = read_work(&parent);
    let running = |kind: &str| -> Vec<String> {
        let mut ids: Vec<_> = work
            .iter()
            .filter(|t| t["kind"] == kind && t["state"] == "running")
            .map(|t| t["id"].as_str().unwrap().to_owned())
            .collect();
        ids.sort();
        ids
    };
    assert_eq!(running("shell"), ["own", "subagent:a1b2:wait"]);
    assert_eq!(running("monitor"), ["subagent:a1b2:m1"]);
    assert_eq!(row(&work, "subagent:a1b2:wait")["taskId"], "wait1");
    // The moved command and the monitor whose notices arrived as attachments are over, so they are not lifted at all.
    assert_eq!(work.iter().filter(|t| t["kind"] != "agent").count(), 3);
}

/// A conversation over 16 MiB is read from its newest part. Everything launched before that part is still the
/// conversation's background work: a workflow still running when the Agent view opens must not vanish with the old part.
#[test]
fn work_launched_before_the_newest_part_of_a_long_conversation_is_still_listed() {
    let mut log = Log(Vec::new());
    log.push("user", 0, json!("Go"));
    log.background_agent(1, "a1", "Review", "a1x");
    for (minute, id, name, task, run) in [
        (2, "w1", "ship-release", "w1x", "wf_ship-1"),
        (3, "w2", "triage", "w2x", "wf_triage-1"),
    ] {
        log.call(
            minute,
            id,
            "Workflow",
            json!({"script":format!("export const meta = {{\n  name: '{name}',\n}};")}),
        );
        log.result(
            minute,
            id,
            &format!("Workflow launched in background. Task ID: {task}\nTranscript dir: /s/subagents/workflows/{run}\nRun ID: {run}"),
            false,
        );
    }
    log.call(
        4,
        "sh",
        "Bash",
        json!({"command":"sleep 999","run_in_background":true}),
    );
    log.result(
        4,
        "sh",
        "Command running in background with ID: sh1. Output is being written to: /t/sh1.output",
        false,
    );
    // Not background work: a foreground command and a read, whose results are large.
    log.call(5, "fg", "Bash", json!({"command":"ls"}));
    log.result(5, "fg", &"x".repeat(100_000), false);
    for n in 0..90 {
        let kind = if n % 2 == 0 { "assistant" } else { "user" };
        log.push(kind, 6, json!([{"type":"text","text":"y".repeat(200_000)}]));
    }
    log.notice(
        10,
        "<task-id>w2x</task-id>\n<status>completed</status>\n<summary>Triaged</summary>",
    );
    log.push(
        "assistant",
        11,
        json!([{"type":"text","text":"Still working."}]),
    );
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("long.jsonl");
    log.save(&path);
    assert!(fs::metadata(&path).unwrap().len() > 16 * 1024 * 1024);

    let work = read_work(&path);
    let states: Vec<_> = work
        .iter()
        .map(|task| {
            (
                task["id"].as_str().unwrap(),
                task["state"].as_str().unwrap(),
            )
        })
        .collect();
    assert_eq!(
        states,
        [
            ("a1", "running"),
            ("w1", "running"),
            ("w2", "done"),
            ("sh", "running")
        ]
    );
    assert_eq!(row(&work, "w1")["title"], "ship-release");
    assert_eq!(row(&work, "w1")["runId"], "wf_ship-1");
    assert_eq!(row(&work, "w1")["startedAt"], "2026-11-11T10:02:00Z");
}

/// Lays the recorded session out as it stood at `stage`: 0 both runs launched, 1 the failing one ended, 2 both ended.
fn concurrent_runs(directory: &std::path::Path, stage: usize) -> std::path::PathBuf {
    let fixture: Value = serde_json::from_str(include_str!(
        "fixtures/claude-recorded-concurrent-runs.json"
    ))
    .unwrap();
    let lines = |rows: &[Value]| rows.iter().map(|r| format!("{r}\n")).collect::<String>();
    let records = fixture["records"].as_array().unwrap();
    let notices: Vec<usize> = (0..records.len())
        .filter(|&n| records[n]["type"] == "queue-operation")
        .collect();
    let parent = directory.join("sess.jsonl");
    let end = [notices[0], notices[1], records.len()][stage];
    fs::write(&parent, lines(&records[..end])).unwrap();
    let session = parent.with_extension("");
    for (run, recorded) in fixture["runs"].as_object().unwrap() {
        let folder = session.join("subagents/workflows").join(run);
        fs::create_dir_all(&folder).unwrap();
        let ended = stage == 2 || (stage == 1 && recorded["summary"]["status"] == "failed");
        let journal: Vec<Value> = recorded["journal"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|row| ended || row["type"] != "result")
            .cloned()
            .collect();
        fs::write(folder.join("journal.jsonl"), lines(&journal)).unwrap();
        for (id, rows) in recorded["agents"].as_object().unwrap() {
            let rows = rows.as_array().unwrap();
            let written = if ended { rows.len() } else { 1 };
            fs::write(
                folder.join(format!("agent-{id}.jsonl")),
                lines(&rows[..written]),
            )
            .unwrap();
        }
        if ended {
            fs::create_dir_all(session.join("workflows")).unwrap();
            fs::write(
                session.join(format!("workflows/{run}.json")),
                recorded["summary"].to_string(),
            )
            .unwrap();
        }
    }
    parent
}

fn concurrent_work(stage: usize) -> Vec<Value> {
    let directory = tempfile::tempdir().unwrap();
    let mut work = read_work(&concurrent_runs(directory.path(), stage));
    for item in &mut work {
        for agent in item["workflow"]["agents"].as_array_mut().unwrap() {
            agent.as_object_mut().unwrap().remove("childPath");
        }
    }
    work
}

#[test]
fn recorded_concurrent_workflows_each_keep_a_row_and_one_that_throws_ends_failed() {
    let titles = |work: &[Value]| {
        work.iter()
            .map(|item| {
                (
                    item["title"].as_str().unwrap().to_owned(),
                    item["state"].as_str().unwrap().to_owned(),
                )
            })
            .collect::<Vec<_>>()
    };
    let row = |title: &str, state: &str| (title.to_owned(), state.to_owned());
    // Both running: no summary file yet, so the figures come from the agents' own files.
    let launched = concurrent_work(0);
    assert_eq!(
        titles(&launched),
        [
            row("lazysh-live-check", "running"),
            row("lazysh-fail-check", "running")
        ]
    );
    assert_eq!(
        launched[0]["workflow"]["agents"].as_array().unwrap().len(),
        2
    );
    assert_eq!(count_agents(&launched[0], "running"), 2);
    assert_eq!(launched[0]["workflow"]["totals"]["tokens"], 2 * 13_310);
    assert_eq!(launched[0]["workflow"]["totals"]["toolCalls"], 2);
    assert_eq!(launched[1]["workflow"]["totals"]["tokens"], 13_216);
    // The script threw after its only agent finished: the run is failed, the agent stays done.
    let failed = concurrent_work(1);
    assert_eq!(
        titles(&failed),
        [
            row("lazysh-live-check", "running"),
            row("lazysh-fail-check", "failed")
        ]
    );
    assert_eq!(count_agents(&failed[1], "done"), 1);
    assert!(failed[1]["workflow"]["error"]
        .as_str()
        .unwrap()
        .starts_with("Error: planned failure of the live check"));
    let expected: Value =
        serde_json::from_str(include_str!("fixtures/claude-concurrent-projection.json")).unwrap();
    assert_eq!(json!(failed), expected);
    assert_eq!(
        titles(&concurrent_work(2)),
        [
            row("lazysh-live-check", "done"),
            row("lazysh-fail-check", "failed")
        ]
    );
}

// The same four recordings in one conversation; the app's test renders this exact projection.
#[test]
fn recorded_launch_forms_in_one_conversation_keep_one_row_each_in_launch_order() {
    let fixture: Value =
        serde_json::from_str(include_str!("fixtures/claude-recorded-launch-forms.json")).unwrap();
    let mut log = Log(Vec::new());
    log.push("user", 0, json!("Run"));
    for (minute, scenario) in (1..).zip(fixture["scenarios"].as_array().unwrap()) {
        let id = format!("call-{}", scenario["form"].as_str().unwrap());
        log.call(minute, &id, "Workflow", scenario["input"].clone());
        let mut result = scenario["result"].clone();
        result["tool_use_id"] = json!(id);
        log.push("user", minute, json!([result]));
    }
    let expected: Value =
        serde_json::from_str(include_str!("fixtures/claude-launch-forms-projection.json")).unwrap();
    assert_eq!(json!(log.work()), expected);
}

#[test]
fn a_task_stop_on_a_running_workflow_ends_it_by_its_launch_task_id() {
    let mut log = Log(Vec::new());
    log.push("user", 0, json!("Go"));
    log.call(
        1,
        "w1",
        "Workflow",
        json!({"script":"export const meta = { name: 'sweep' }"}),
    );
    log.result(
        1,
        "w1",
        "Workflow launched in background. Task ID: wtask1\nSummary: Sweep",
        false,
    );
    assert_eq!(
        (
            row(&log.work(), "w1")["state"].clone(),
            row(&log.work(), "w1")["taskId"].clone()
        ),
        (json!("running"), json!("wtask1"))
    );
    log.call(2, "s1", "TaskStop", json!({"task_id":"wtask1"}));
    // The result Claude Code writes for a stopped workflow.
    log.result(2, "s1", r#"{"message":"Successfully stopped task: wtask1 (Sweep)","task_id":"wtask1","task_type":"local_workflow"}"#, false);
    assert_eq!(row(&log.work(), "w1")["state"], "stopped");
}

// Redacted from a real run that was stopped with 156 failed agents of 159; only states, counts and structure are kept.
#[test]
fn a_recorded_stopped_workflow_of_159_agents_keeps_every_agent_and_its_outcome() {
    let directory = tempfile::tempdir().unwrap();
    let parent = launched(
        directory.path(),
        json!({"name":"redacted"}),
        "Transcript dir: /owned/workflows/wf_large",
    );
    let summary = parent.with_extension("").join("workflows/wf_large.json");
    fs::create_dir_all(summary.parent().unwrap()).unwrap();
    fs::write(
        &summary,
        include_str!("fixtures/claude-killed-159-agents-summary.json"),
    )
    .unwrap();
    let row = workflow_row(&parent);
    assert_eq!(row["state"], "stopped");
    assert_eq!(row["workflow"]["totals"]["agents"], 159);
    assert_eq!(count_agents(&row, "failed"), 156);
    assert_eq!(count_agents(&row, "done"), 2);
    assert_eq!(count_agents(&row, "unknown"), 1);
    let expected: Value = serde_json::from_str(include_str!(
        "fixtures/claude-killed-159-agents-projection.json"
    ))
    .unwrap();
    assert_eq!(row["workflow"], expected);
}

#[test]
fn a_workflow_past_the_agent_cap_still_totals_every_agent_of_the_run() {
    let directory = tempfile::tempdir().unwrap();
    let parent = launched(
        directory.path(),
        json!({"name":"sweep"}),
        "Transcript dir: /owned/workflows/wf_huge",
    );
    let summary = parent.with_extension("").join("workflows/wf_huge.json");
    fs::create_dir_all(summary.parent().unwrap()).unwrap();
    let agents: Vec<Value> = (0..205)
        .map(|n| json!({"type":"workflow_agent","agentId":format!("a{n}"),"state":"done"}))
        .collect();
    fs::write(
        &summary,
        json!({"status":"completed","agentCount":1000,"workflowProgress":agents}).to_string(),
    )
    .unwrap();
    let row = workflow_row(&parent);
    assert_eq!(row["workflow"]["agents"].as_array().unwrap().len(), 200);
    assert_eq!(row["workflow"]["totals"]["agents"], 1000);
}
