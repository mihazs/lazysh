//! A permission dialog the person rejects in Claude Code sends no hook (#1795); the snapshot settles the row from the
//! conversation file. The records have the shapes Claude Code 2.1.3xx writes for a rejected tool call: the assistant
//! `tool_use`, a `tool_result` with `is_error` and `toolUseResult: "User rejected tool use"`, then the interruption marker.
#[path = "support/claude_host.rs"]
mod claude_host;
#[path = "support/json_output.rs"]
mod json_output;
#[path = "support/process.rs"]
mod process;
use chrono::Duration;
use claude_host::{append, at, carry_on, queue_operation, sidechain_text, Host, SESSION};
use serde_json::{json, Value};
use std::{fs, io::Write};

fn asks(tool: &str, offset: Duration) -> Value {
    json!({"type":"assistant","isSidechain":false,"timestamp":at(offset),"sessionId":SESSION,
        "message":{"role":"assistant","stop_reason":"tool_use","content":[{"type":"tool_use","id":"toolu_1","name":tool,"input":{}}]}})
}
fn rejection() -> [Value; 2] {
    [
        json!({"type":"user","isSidechain":false,"timestamp":at(Duration::zero()),"sessionId":SESSION,
            "toolUseResult":"User rejected tool use",
            "message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_1","is_error":true,
                "content":"The user doesn't want to proceed with this tool use. The tool use was rejected."}]}}),
        json!({"type":"user","isSidechain":false,"timestamp":at(Duration::zero()),"sessionId":SESSION,
            "message":{"role":"user","content":[{"type":"text","text":"[Request interrupted by user for tool use]"}]}}),
    ]
}

#[test]
fn a_rejected_dialog_stops_the_row_waiting_and_the_next_prompt_moves_it_on() {
    for (tool, wait) in [
        ("Write", "approval"),
        ("AskUserQuestion", "question"),
        ("ExitPlanMode", "plan"),
    ] {
        let host = Host::new();
        host.hook("PermissionRequest", Some(tool));
        host.append(&[asks(tool, Duration::seconds(-1))]);
        let waiting = host.row();
        assert_eq!(
            (waiting["state"].as_str(), waiting["waiting"].as_str()),
            (Some("needs_attention"), Some(wait))
        );

        // The dialog is still open: nothing was said after the request, however often the snapshot is read.
        assert_eq!(host.row()["state"], "needs_attention", "{tool}");

        host.append(&rejection());
        let settled = host.row();
        assert_eq!(settled["state"], "done", "{tool}");
        assert_eq!(settled["summary"], "Turn interrupted");
        assert!(settled.get("waiting").is_none() && settled.get("waitingSince").is_none());
        assert_eq!(settled["paneId"], waiting["paneId"]);
        assert_eq!(
            host.row()["eventCount"],
            settled["eventCount"],
            "settled once"
        );

        host.hook("UserPromptSubmit", None);
        assert_eq!(host.row()["state"], "working");
    }
}

#[test]
fn only_a_rejection_after_the_wait_began_and_with_nothing_said_since_settles_it() {
    let host = Host::new();
    // An earlier turn's rejection, then a new dialog the conversation file has not recorded yet.
    let mut earlier = rejection();
    for record in &mut earlier {
        record["timestamp"] = json!(at(Duration::seconds(-60)));
    }
    host.append(&earlier);
    host.hook("PermissionRequest", Some("Write"));
    assert_eq!(host.row()["state"], "needs_attention");

    // The model asked again after the rejection that came before the request.
    host.append(&[asks("Write", Duration::zero())]);
    assert_eq!(host.row()["state"], "needs_attention");

    // A message after the rejection means the conversation went on, so no dialog is rejected.
    host.append(&rejection());
    host.append(&[carry_on(Duration::zero())]);
    assert_eq!(host.row()["state"], "needs_attention");
}

#[test]
fn a_sub_agents_own_records_and_other_record_types_do_not_hide_the_rejection() {
    let host = Host::new();
    host.hook("PermissionRequest", Some("Bash"));
    host.append(&[asks("Bash", Duration::seconds(-1))]);
    host.append(&rejection());
    host.append(&[
        sidechain_text(Duration::zero()),
        queue_operation(Duration::zero()),
        json!({"type":"system","subtype":"turn_duration","timestamp":at(Duration::zero())}),
    ]);
    assert_eq!(host.row()["state"], "done");
}

#[test]
fn reads_the_end_of_a_long_conversation_file() {
    let host = Host::new();
    host.hook("PermissionRequest", Some("Write"));
    let filler = "x".repeat(8 * 1024);
    let long: Vec<Value> = (0..40)
        .map(|index| json!({"type":"assistant","isSidechain":false,"timestamp":at(Duration::seconds(-1)),
            "message":{"role":"assistant","content":[{"type":"text","text":format!("{index} {filler}")}]}}))
        .collect();
    host.append(&long);
    host.append(&[asks("Write", Duration::seconds(-1))]);
    assert!(fs::metadata(host.conversation()).unwrap().len() > 256 * 1024);
    assert_eq!(host.row()["state"], "needs_attention");
    host.append(&rejection());
    assert_eq!(host.row()["state"], "done");
}

#[test]
fn a_row_without_a_conversation_file_keeps_waiting() {
    let host = Host::new();
    host.hook("PermissionRequest", Some("Write"));
    // The companion cannot tell, so the row stays as the hooks left it.
    assert_eq!(host.row()["state"], "needs_attention");
}

#[test]
fn a_session_id_never_leaves_the_projects_directory() {
    let host = Host::new();
    let payload = json!({"hook_event_name":"PermissionRequest","session_id":"../../escape","cwd":"/work","tool_name":"Write"});
    host.ingest(&payload);
    // `projects/-work/../../escape.jsonl` is this file, with a rejection newer than the request.
    append(&host.config.path().join("escape.jsonl"), &rejection());
    assert_eq!(host.row()["state"], "needs_attention");
}

#[test]
fn incomplete_trailing_record_cannot_settle_an_earlier_rejection() {
    let host = Host::new();
    host.hook("PermissionRequest", Some("Write"));
    host.append(&rejection());
    let mut file = fs::OpenOptions::new()
        .append(true)
        .open(host.conversation())
        .unwrap();
    write!(file, "{{\"type\":\"user\",\"message\":").unwrap();
    file.flush().unwrap();
    assert_eq!(host.row()["state"], "needs_attention");
    writeln!(file, "{{\"role\":\"user\",\"content\":\"carry on\"}}}}").unwrap();
    file.flush().unwrap();
    assert_eq!(host.row()["state"], "needs_attention");
    host.append(&rejection());
    assert_eq!(host.row()["state"], "done");
}

fn interruption(offset: Duration, sidechain: bool) -> Value {
    json!({"type":"user","isSidechain":sidechain,"timestamp":at(offset),"sessionId":SESSION,
        "message":{"role":"user","content":[{"type":"text","text":"[Request interrupted by user]"}]}})
}

// Esc on a running turn sends no hook either (#1956).
#[test]
fn an_interrupted_turn_stops_the_row_working_and_the_next_prompt_moves_it_on() {
    let host = Host::new();
    host.hook("UserPromptSubmit", None);
    host.append(&[asks("Bash", Duration::zero())]);
    assert_eq!(host.row()["state"], "working");

    host.append(&[interruption(Duration::zero(), false)]);
    let settled = host.row();
    assert_eq!(settled["state"], "done");
    assert_eq!(settled["summary"], "Turn interrupted");
    assert_eq!(
        host.row()["eventCount"],
        settled["eventCount"],
        "settled once"
    );

    host.hook("UserPromptSubmit", None);
    assert_eq!(host.row()["state"], "working");
}

#[test]
fn a_working_row_is_settled_only_by_a_main_thread_marker_newer_than_its_last_report() {
    let host = Host::new();
    host.append(&[interruption(Duration::seconds(-60), false)]);
    host.hook("UserPromptSubmit", None);
    // The marker is older than the last report: an earlier turn's interruption.
    assert_eq!(host.row()["state"], "working");

    // A sub-agent's interruption is not the main turn's.
    host.append(&[interruption(Duration::zero(), true)]);
    assert_eq!(host.row()["state"], "working");

    // The conversation went on after the marker: a turn is running.
    host.append(&[
        interruption(Duration::zero(), false),
        asks("Bash", Duration::zero()),
    ]);
    assert_eq!(host.row()["state"], "working");
}

#[test]
fn rejected_claude_question_queues_attention_once() {
    let host = Host::new();
    lazysh_agent::Store::open(host.state.path()).unwrap();
    let db = rusqlite::Connection::open(host.state.path().join("events.sqlite3")).unwrap();
    let account = uuid::Uuid::new_v4().to_string();
    let source = uuid::Uuid::new_v4().to_string();
    let binding = json!({"schemaVersion":1,"origin":"https://relay.invalid","accountId":account,"sourceId":source,"capabilityHash":"a".repeat(64),"caHash":null});
    let config = json!({"schemaVersion":1,"capabilityFile":host.state.path().join("capability"),"caFile":null,"binding":binding.to_string(),"accountId":account,"sourceId":source,"remoteGeneration":1});
    db.execute(
        "INSERT INTO relay_policy VALUES(1,1,1,?1,0)",
        [config.to_string()],
    )
    .unwrap();
    host.hook("PermissionRequest", Some("AskUserQuestion"));
    host.append(&rejection());
    assert_eq!(host.row()["summary"], "Turn interrupted");
    host.row();
    let kinds: Vec<String> = db
        .prepare("SELECT kind FROM relay_outbox ORDER BY rowid")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .map(|row| row.unwrap())
        .collect();
    assert_eq!(kinds, ["needs_attention", "needs_attention"]);
}

// Gemini CLI sends no hook for a rejected dialog either (#5365). The records have the shapes Gemini CLI 0.74.1 writes: the
// scheduled call, the same message with the call cancelled, the notice, then the `$rewindTo` that drops the message.
fn gemini_call(status: &str, offset: Duration) -> Value {
    json!({"id":"g1","timestamp":at(offset),"type":"gemini","content":"",
        "toolCalls":[{"id":"write_file_1","name":"write_file","args":{},"status":status,"timestamp":at(offset)}]})
}
fn gemini_rejection(offset: Duration) -> [Value; 3] {
    [
        gemini_call("cancelled", offset),
        json!({"id":"g2","timestamp":at(offset),"type":"info","content":"Request cancelled."}),
        json!({"$rewindTo":"g1"}),
    ]
}
fn gemini_session(host: &Host) -> std::path::PathBuf {
    let chats = host.config.path().join(".gemini/tmp/work/chats");
    fs::create_dir_all(&chats).unwrap();
    let file = chats.join(format!("session-2026-12-28T10-00-{}.jsonl", &SESSION[..8]));
    append(&file, &[json!({"sessionId":SESSION,"kind":"main"})]);
    file
}
fn gemini_hook(host: &Host, mut payload: Value) {
    payload["session_id"] = json!(SESSION);
    payload["cwd"] = json!("/work");
    let output = process::run(
        &mut host.command(&["ingest", "--agent", "gemini"]),
        payload.to_string().as_bytes(),
    );
    assert!(output.status.success(), "{output:?}");
}
fn gemini_asks(host: &Host) {
    gemini_hook(host, json!({"hook_event_name":"BeforeAgent"}));
    gemini_hook(
        host,
        json!({"hook_event_name":"Notification","notification_type":"ToolPermission"}),
    );
}

#[test]
fn a_rejected_gemini_dialog_stops_the_row_waiting_and_the_next_prompt_moves_it_on() {
    let host = Host::new();
    let session = gemini_session(&host);
    gemini_asks(&host);
    append(&session, &[gemini_call("scheduled", Duration::zero())]);
    // The dialog is still open.
    assert_eq!(host.row()["state"], "needs_attention");

    append(&session, &gemini_rejection(Duration::zero()));
    let settled = host.row();
    assert_eq!(settled["state"], "done");
    assert_eq!(settled["summary"], "Turn interrupted");
    assert!(settled.get("waiting").is_none());
    assert_eq!(
        host.row()["eventCount"],
        settled["eventCount"],
        "settled once"
    );
    let journal = json_output::decode(process::run(
        &mut host.command(&["event-journal", "--limit", "10"]),
        b"",
    ));
    assert_eq!(
        journal["events"].as_array().unwrap().last().unwrap()["reason"],
        "interrupted"
    );

    gemini_hook(&host, json!({"hook_event_name":"BeforeAgent"}));
    assert_eq!(host.row()["state"], "working");
}

#[test]
fn an_earlier_gemini_cancellation_or_one_the_conversation_passed_keeps_the_row_waiting() {
    let host = Host::new();
    let session = gemini_session(&host);
    append(&session, &gemini_rejection(Duration::seconds(-60)));
    gemini_asks(&host);
    assert_eq!(host.row()["state"], "needs_attention");

    append(&session, &gemini_rejection(Duration::zero()));
    append(
        &session,
        &[
            json!({"id":"g3","timestamp":at(Duration::zero()),"type":"user","content":[{"text":"carry on"}]}),
        ],
    );
    assert_eq!(host.row()["state"], "needs_attention");
}

// Esc on a running turn runs no hook either (#5567). Gemini CLI 0.74.1 writes the notice then the `$rewindTo`; with a tool
// still running it cancels the call, runs `AfterTool`, then records the call's result after the notice.
fn gemini_prompt(offset: Duration) -> Value {
    json!({"id":"u1","timestamp":at(offset),"type":"user","content":[{"text":"say hello"}]})
}
fn gemini_interruption(offset: Duration) -> [Value; 2] {
    [
        json!({"id":"g2","timestamp":at(offset),"type":"info","content":"Request cancelled."}),
        json!({"$rewindTo":"u1"}),
    ]
}

#[test]
fn an_interrupted_gemini_turn_settles_the_working_row_and_a_new_prompt_moves_it_on() {
    let host = Host::new();
    let session = gemini_session(&host);
    gemini_hook(&host, json!({"hook_event_name":"BeforeAgent"}));
    append(&session, &[gemini_prompt(Duration::zero())]);
    assert_eq!(host.row()["state"], "working");

    append(&session, &gemini_interruption(Duration::zero()));
    let settled = host.row();
    assert_eq!(settled["state"], "done");
    assert_eq!(settled["summary"], "Turn interrupted");

    // The next prompt's report is newer than the notice the file still ends in.
    std::thread::sleep(std::time::Duration::from_millis(5));
    gemini_hook(&host, json!({"hook_event_name":"BeforeAgent"}));
    assert_eq!(host.row()["state"], "working");
}

#[test]
fn a_gemini_tool_cancelled_while_running_settles_after_its_late_after_tool_report() {
    let host = Host::new();
    let session = gemini_session(&host);
    gemini_hook(
        &host,
        json!({"hook_event_name":"BeforeTool","tool_name":"run_shell_command"}),
    );
    append(&session, &[gemini_call("executing", Duration::zero())]);
    assert_eq!(host.row()["state"], "working");

    let [cancelled, notice, _] = gemini_rejection(Duration::zero());
    append(&session, &[cancelled.clone(), notice]);
    gemini_hook(
        &host,
        json!({"hook_event_name":"AfterTool","tool_name":"run_shell_command"}),
    );
    let result = json!({"id":"u2","timestamp":at(Duration::zero()),"type":"user",
        "content":[{"functionResponse":{"name":"run_shell_command","response":{"error":"[Operation Cancelled]"}}}]});
    append(&session, &[cancelled, result]);
    assert_eq!(host.row()["state"], "done");
}
