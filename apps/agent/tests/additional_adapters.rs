use lazysh_agent::transcript::{discover, read_page, TranscriptAgent};
use serde_json::json;
use std::{
    fs,
    path::{Path, PathBuf},
};

#[path = "support/jsonl.rs"]
mod jsonl;
use jsonl::write as records;

#[test]
fn copilot_persisted_events_skip_deltas_hidden_context_and_subagents() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("events.jsonl");
    records(
        &path,
        &[
            json!({"type":"session.start","data":{"systemPrompt":"SECRET"}}),
            json!({"id":"u","type":"user.message","data":{"content":"Fix it","transformedContent":"SECRET"}}),
            json!({"id":"delta","ephemeral":true,"type":"assistant.message","data":{"content":"DUPLICATE"}}),
            json!({"type":"user.message","data":{"source":"skill-tests","content":"HIDDEN-SKILL"}}),
            json!({"type":"assistant.message","data":{"parentToolCallId":"task1","content":"OTHER-AGENT"}}),
            json!({"id":"think","type":"assistant.reasoning","data":{"content":"Inspect the failing test"}}),
            json!({"id":"call","type":"tool.execution_start","data":{"toolCallId":"c1","toolName":"bash","arguments":{"command":"cargo test"}}}),
            json!({"id":"result","type":"tool.execution_complete","data":{"toolCallId":"c1","success":true,"result":{"content":"short","detailedContent":"all tests pass"}}}),
            json!({"id":"done","parentId":"result","timestamp":"2026-10-24T20:00:00Z","type":"assistant.message","data":{"content":"Fixed","outputTokens":12,"encryptedContent":"SECRET","toolRequests":[{"toolCallId":"c1"}]}}),
        ],
    );
    let page = read_page(&path, TranscriptAgent::Copilot, 0, 50).unwrap();
    assert_eq!(page.messages.len(), 5);
    assert_eq!(page.messages[1]["blocks"][0]["type"], "thinking");
    assert_eq!(page.messages[2]["blocks"][0]["id"], "c1");
    assert_eq!(page.messages[3]["blocks"][0]["text"], "all tests pass");
    assert_eq!(page.messages[4]["usage"]["outputTokens"], 12);
    assert!(page.messages[4]["usage"].get("inputTokens").is_none());
    assert_eq!(page.messages[4]["parentId"], "result");
    let output = serde_json::to_string(&page).unwrap();
    for secret in ["SECRET", "DUPLICATE", "HIDDEN-SKILL", "OTHER-AGENT"] {
        assert!(!output.contains(secret));
    }
}

/// The state files are the ones GitHub Copilot CLI 1.0.129 wrote on `/autopilot` against a local model.
#[test]
fn copilot_goal_follows_the_objective_file_through_set_update_pause_achieve_and_clear() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("events.jsonl");
    let objective = dir.path().join("autopilot-objective.json");
    fs::write(
        &path,
        include_str!("fixtures/copilot-autopilot-events.jsonl"),
    )
    .unwrap();
    let states: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/copilot-goal-states.json")).unwrap();
    let expected: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/copilot-goal-projection.json")).unwrap();
    let goal = |limit: u8| {
        let page = read_page(&path, TranscriptAgent::Copilot, 0, limit).unwrap();
        serde_json::to_value(page).unwrap()["session"]["goal"].clone()
    };
    for step in ["set", "updated", "paused", "achieved"] {
        fs::write(&objective, states[step].to_string()).unwrap();
        assert_eq!(goal(50), expected[step], "{step}");
    }
    // Only the page that reaches the end of the records carries the current state.
    assert!(goal(1).is_null());
    // The autopilot continuation is the harness, not a turn of the user's.
    let page = read_page(&path, TranscriptAgent::Copilot, 0, 50).unwrap();
    assert_eq!(
        page.messages.iter().filter(|m| m["role"] == "user").count(),
        1
    );
    // Not recorded: the two budget limits, as the CLI's source names them.
    for (status, reason) in [("paused", "max_ai_credits"), ("cap_reached", "")] {
        let mut state = states["set"].clone();
        state["current"]["status"] = json!(status);
        state["current"]["pauseReason"] = json!(reason);
        fs::write(&objective, state.to_string()).unwrap();
        assert_eq!(goal(50)["status"], "budget_limited", "{status}");
    }
    for unreadable in ["{", r#"{"version":1,"nextId":2,"current":null}"#] {
        fs::write(&objective, unreadable).unwrap();
        assert!(goal(50).is_null(), "{unreadable}");
    }
    fs::remove_file(&objective).unwrap();
    assert!(goal(50).is_null() && expected["cleared"].is_null());
}

#[test]
fn copilot_record_of_an_unknown_type_is_a_label_only_line_and_bookkeeping_stays_hidden() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("events.jsonl");
    records(
        &path,
        &[
            json!({"type":"session.model_change","data":{"previousModel":"BOOKKEEPING"}}),
            json!({"type":"assistant.turn_start","data":{"turnId":"BOOKKEEPING"}}),
            json!({"type":"tool.execution_progress","data":{"progressMessage":"BOOKKEEPING"}}),
            json!({"id":"warn","timestamp":"2026-10-24T20:00:00Z","type":"session.warning","data":{"message":"PRIVATE"}}),
            json!({"id":"new","type":"mcp.server_status","data":{"name":"PRIVATE"}}),
            json!({"type":"mcp.child","data":{"parentToolCallId":"task1","name":"OTHER-AGENT"}}),
            json!({"id":"bare","type":"abort"}),
            json!({"id":"delta","ephemeral":true,"type":"future.delta","data":{"text":"DUPLICATE"}}),
        ],
    );
    let page = read_page(&path, TranscriptAgent::Copilot, 0, 50).unwrap();
    let lines: Vec<_> = page
        .messages
        .iter()
        .map(|m| {
            (
                m["role"].as_str().unwrap(),
                m["event"]["kind"].as_str().unwrap(),
                m["event"]["text"].as_str().unwrap(),
            )
        })
        .collect();
    assert_eq!(
        lines,
        [
            ("event", "unmapped", "session.warning"),
            ("event", "unmapped", "mcp.server_status"),
            ("event", "unmapped", "abort"),
        ]
    );
    assert_eq!(page.messages[0]["timestamp"], "2026-10-24T20:00:00Z");
    let output = serde_json::to_string(&page).unwrap();
    for secret in ["BOOKKEEPING", "PRIVATE", "OTHER-AGENT", "DUPLICATE"] {
        assert!(!output.contains(secret));
    }
}

#[test]
fn copilot_header_facts_come_from_the_pane_agent_and_never_from_a_sub_agent() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("events.jsonl");
    records(
        &path,
        &[
            json!({"type":"user.message","data":{"content":"go","agentMode":"interactive"}}),
            json!({"type":"assistant.message","data":{"content":"done","model":"gpt-6"}}),
            // The published schema names the permission mode `mode`; 1.0.129 writes `allowAllPermissionMode`.
            json!({"type":"session.permissions_changed","data":{"previousMode":"manual","mode":"assisted"}}),
            json!({"type":"assistant.turn_start","agentId":"child","data":{"agentMode":"autopilot"}}),
            json!({"type":"assistant.message","data":{"content":"child","model":"other","parentToolCallId":"task1"}}),
            json!({"type":"session.mode_changed","ephemeral":true,"data":{"newMode":"plan"}}),
            json!({"type":"user.message","data":{"content":"!ls","agentMode":"shell"}}),
        ],
    );
    let page = read_page(&path, TranscriptAgent::Copilot, 0, 50).unwrap();
    assert_eq!(
        serde_json::to_value(page).unwrap()["session"],
        json!({"mode":"interactive","model":"gpt-6","approval":"assisted"})
    );
}

#[test]
fn qoder_ide_documented_message_and_tool_shapes_preserve_identity() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("qoder.jsonl");
    records(
        &path,
        &[
            json!({"type":"session_meta","sessionId":"q1","data":{"meta_type":"session_info","content":{"mode":"agent"}}}),
            json!({"type":"user","uuid":"u1","message":{"role":"user","content":"Read test.py"}}),
            json!({"type":"assistant","uuid":"a1","message":{"role":"assistant","content":[{"type":"tool_use","id":"call1","name":"read_file","input":{"file_path":"test.py"}}]}}),
            json!({"type":"user","uuid":"u2","message":{"content":[{"type":"tool_result","tool_use_id":"call1","content":"file text","is_error":false}]}}),
        ],
    );
    let page = read_page(&path, TranscriptAgent::QoderIde, 0, 50).unwrap();
    assert_eq!(page.messages.len(), 3);
    assert_eq!(page.messages[1]["id"], "a1");
    assert_eq!(page.messages[1]["blocks"][0]["name"], "read_file");
    assert_eq!(page.messages[2]["blocks"][0]["text"], "file text");
    assert_eq!(serde_json::to_value(page).unwrap()["agent"], "qoder-ide");
}

#[test]
fn kimi_cli_context_filters_metadata_and_normalizes_plaintext_thinking_and_tools() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("context.jsonl");
    records(
        &path,
        &[
            json!({"role":"_system_prompt","content":"SECRET"}),
            json!({"role":"_usage","token_count":1000}),
            json!({"role":"_checkpoint","id":0}),
            json!({"role":"user","content":"Fix test"}),
            json!({"role":"assistant","content":[{"type":"think","think":"Inspect","encrypted":"SECRET"},{"type":"text","text":"Running test"}],"tool_calls":[{"type":"function","id":"call1","function":{"name":"Shell","arguments":"{\"command\":\"cargo test\"}"}}]}),
            json!({"role":"tool","tool_call_id":"call1","content":"passed"}),
            json!({"role":"assistant","partial":true,"content":"UNFINISHED"}),
        ],
    );
    let page = read_page(&path, TranscriptAgent::Kimi, 0, 50).unwrap();
    assert_eq!(page.messages.len(), 3);
    assert_eq!(page.messages[1]["blocks"][0]["type"], "thinking");
    assert_eq!(page.messages[1]["blocks"][2]["id"], "call1");
    assert_eq!(page.messages[2]["blocks"][0]["text"], "passed");
    let output = serde_json::to_string(&page).unwrap();
    assert!(!output.contains("SECRET") && !output.contains("UNFINISHED"));
    assert!(page
        .messages
        .iter()
        .all(|message| message.get("usage").is_none()));
}

fn kimi_state(session: &Path, id: &str) {
    fs::write(session.join("state.json"), json!({"id":id,"version":2,"agents":{"main":{"type":"main","homedir":session.join("agents/main")}}}).to_string()).unwrap();
}
fn kimi_session(session: &Path, id: &str) -> PathBuf {
    fs::create_dir_all(session.join("agents/main")).unwrap();
    kimi_state(session, id);
    let wire = session.join("agents/main/wire.jsonl");
    records(
        &wire,
        &[json!({"type":"metadata","protocol_version":"1.5","min_protocol_version":"1.5"})],
    );
    wire
}
fn no_kimi(root: &Path, path: &Path) {
    let found =
        serde_json::to_value(discover(TranscriptAgent::KimiCode, Some(root), 50).unwrap()).unwrap();
    assert!(found["sessions"].as_array().unwrap().is_empty());
    assert!(read_page(path, TranscriptAgent::KimiCode, 0, 50).is_err());
}

#[test]
fn kimi_code_discovers_and_reads_only_the_matching_main_journal() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let session = root.as_path().join("wd_project/session_123");
    let path = kimi_session(&session, "session_123");
    records(
        &path,
        &[
            json!({"type":"metadata","protocol_version":"1.5","min_protocol_version":"1.5"}),
            json!({"type":"context.append_message","agentId":"main","message":{"role":"user","id":"u1","content":[{"type":"text","text":"Fix it"}],"origin":{"kind":"user"}}}),
            json!({"type":"context.append_message","agentId":"main","message":{"role":"user","content":[{"type":"text","text":"HIDDEN"}],"origin":{"kind":"injection"}}}),
            json!({"type":"context.append_loop_event","agentId":"main","event":{"type":"content.part","uuid":"a1","part":{"type":"text","text":"Fixed"}}}),
            json!({"type":"context.append_loop_event","agentId":"agent-0","event":{"type":"content.part","uuid":"a2","part":{"type":"text","text":"OTHER"}}}),
            json!({"type":"profile.bind","role":"assistant","content":"SECRET"}),
        ],
    );
    let found = serde_json::to_value(
        discover(TranscriptAgent::KimiCode, Some(root.as_path()), 50).unwrap(),
    )
    .unwrap();
    assert_eq!(found["sessions"].as_array().unwrap().len(), 1);
    assert_eq!(found["sessions"][0]["sessionId"], "session_123");
    let page =
        serde_json::to_value(read_page(&path, TranscriptAgent::KimiCode, 0, 50).unwrap()).unwrap();
    let output = page.to_string();
    assert!(output.contains("Fix it") && output.contains("Fixed"));
    assert!(!output.contains("HIDDEN") && !output.contains("OTHER") && !output.contains("SECRET"));
    // A loop event or part the reader does not know shows by name alone; a subagent's stays out.
    records(
        &path,
        &[
            json!({"type":"metadata","protocol_version":"1.5","min_protocol_version":"1.5"}),
            json!({"type":"context.append_loop_event","agentId":"main","event":{"type":"step.begin"}}),
            json!({"type":"context.append_loop_event","agentId":"main","event":{"type":"content.part","part":{"type":"future","future":"SECRET"}}}),
            json!({"type":"context.append_loop_event","agentId":"main","event":{"type":"tool.call","args":"SECRET"}}),
            json!({"type":"context.append_loop_event","agentId":"agent-0","event":{"type":"tool.result"}}),
            json!({"type":"usage.record","agentId":"main"}),
        ],
    );
    let page =
        serde_json::to_value(read_page(&path, TranscriptAgent::KimiCode, 0, 50).unwrap()).unwrap();
    let labels: Vec<_> = page["messages"]
        .as_array()
        .unwrap()
        .iter()
        .map(|message| message["event"]["text"].as_str().unwrap())
        .collect();
    assert_eq!(labels, ["future", "tool.call"]);
    assert!(!page.to_string().contains("SECRET"));
    kimi_state(&session, "session_other");
    no_kimi(root.as_path(), &path);
    fs::write(session.join("state.json"), json!({"id":"session_123","version":2,"agents":{"main":{"type":"main","homedir":root.as_path()}}}).to_string()).unwrap();
    no_kimi(root.as_path(), &path);
    fs::remove_file(session.join("state.json")).unwrap();
    assert!(read_page(&path, TranscriptAgent::KimiCode, 0, 50).is_err());
    kimi_state(&session, "session_123");
    fs::write(
        &path,
        b"{\"type\":\"metadata\",\"protocol_version\":\"9.0\",\"min_protocol_version\":\"9.0\"}\n",
    )
    .unwrap();
    no_kimi(root.as_path(), &path);
    fs::write(&path, b"{\"type\":\"metadata\",\"protocol_version\":\"1.5\",\"min_protocol_version\":\"1.5\"}\n{broken}\n").unwrap();
    assert!(read_page(&path, TranscriptAgent::KimiCode, 0, 50).is_err());
    let mut oversized =
        b"{\"type\":\"metadata\",\"protocol_version\":\"1.5\",\"min_protocol_version\":\"1.5\"}\n"
            .to_vec();
    oversized.extend(vec![b'x'; 256 * 1024 + 1]);
    oversized.push(b'\n');
    fs::write(&path, oversized).unwrap();
    assert!(read_page(&path, TranscriptAgent::KimiCode, 0, 50).is_err());
}

/// Recorded from Kimi Code 2.11.1 against a local stand-in model, with a server that exits at start and one that
/// answers 401 (which the journal does not record); then with only a healthy server.
#[test]
fn kimi_code_shows_a_failed_mcp_server_and_nothing_for_a_healthy_startup() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let path = kimi_session(&root.join("wd_project/session_123"), "session_123");
    let lines = |journal: &str| -> Vec<serde_json::Value> {
        fs::write(&path, journal).unwrap();
        let page = read_page(&path, TranscriptAgent::KimiCode, 0, 50).unwrap();
        assert!(!json!(page.messages).to_string().contains("brokenboom"));
        page.messages
            .into_iter()
            .map(|message| match message["role"].as_str() {
                Some("event") => message["event"].clone(),
                _ => message["role"].clone(),
            })
            .collect()
    };
    assert_eq!(
        lines(include_str!("fixtures/kimi-code-mcp-failed.jsonl")),
        [
            json!({"kind":"mcpFailed","text":"broken"}),
            json!("user"),
            json!("assistant")
        ]
    );
    assert_eq!(
        lines(include_str!("fixtures/kimi-code-mcp-healthy.jsonl")),
        [json!("user"), json!("assistant")]
    );
}

#[test]
fn kimi_code_reports_the_permission_mode_the_journal_last_set() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let path = kimi_session(&root.join("wd_project/session_123"), "session_123");
    let set =
        |agent: &str, mode: &str| json!({"type":"permission.set_mode","agentId":agent,"mode":mode});
    let metadata = json!({"type":"metadata","protocol_version":"1.5","min_protocol_version":"1.5"});
    let prompt = |text: &str| json!({"type":"context.append_message","agentId":"main","message":{"role":"user","content":[{"type":"text","text":text}],"origin":{"kind":"user"}}});
    let mode = |path: &Path, offset: u64| {
        serde_json::to_value(read_page(path, TranscriptAgent::KimiCode, offset, 50).unwrap())
            .unwrap()
    };
    records(&path, &[metadata.clone(), prompt("Hello")]);
    assert!(mode(&path, 0)["session"].is_null());
    records(
        &path,
        &[
            metadata.clone(),
            set("main", "auto"),
            set("agent-0", "yolo"),
            prompt("Hello"),
            set("main", "bad!mode"),
        ],
    );
    let first = mode(&path, 0);
    assert_eq!(first["session"]["mode"], "auto");
    records(
        &path,
        &[
            metadata,
            set("main", "auto"),
            prompt("Hello"),
            set("main", "manual"),
            set("main", "yolo"),
        ],
    );
    let page = mode(&path, 0);
    assert_eq!(page["session"]["mode"], "yolo");
    let tail = page["nextOffset"].as_u64().unwrap();
    assert!(mode(&path, tail)["session"].is_null());
}

#[test]
fn kimi_code_reports_the_model_and_effort_the_main_profile_binds() {
    let dir = tempfile::tempdir().unwrap();
    let path = kimi_session(
        &dir.path()
            .canonicalize()
            .unwrap()
            .join("wd_project/session_123"),
        "session_123",
    );
    let bind = |agent: &str, model: &str, effort: &str| json!({"type":"profile.bind","agentId":agent,"modelAlias":model,"profileName":"agent","thinkingEffort":effort});
    let metadata = json!({"type":"metadata","protocol_version":"1.5","min_protocol_version":"1.5"});
    let page = |path: &Path, offset: u64| {
        serde_json::to_value(read_page(path, TranscriptAgent::KimiCode, offset, 50).unwrap())
            .unwrap()
    };
    records(&path, &[metadata.clone(), bind("agent-0", "other", "high")]);
    assert!(page(&path, 0)["session"].is_null());
    records(
        &path,
        &[
            metadata,
            bind("main", "testkit", "off"),
            bind("main", "k3", "high"),
            bind("main", "bad!model", "low"),
        ],
    );
    let first = page(&path, 0);
    assert_eq!(first["session"]["model"], "k3");
    assert_eq!(first["session"]["effort"], "low");
    assert!(page(&path, first["nextOffset"].as_u64().unwrap())["session"].is_null());
}

#[test]
fn kimi_code_follows_a_model_and_effort_switch_made_in_the_terminal() {
    let dir = tempfile::tempdir().unwrap();
    let path = kimi_session(
        &dir.path().canonicalize().unwrap().join("wd_p/session_123"),
        "session_123",
    );
    // The records Kimi Code 2.11.0 wrote when `/model` then Alt+S picked another model and level mid-session.
    records(
        &path,
        &[
            json!({"type":"metadata","protocol_version":"1.5","min_protocol_version":"1.5"}),
            json!({"type":"profile.bind","agentId":"main","modelAlias":"alpha","profileName":"agent","thinkingEffort":"medium"}),
            json!({"type":"config.update","agentId":"main","modelAlias":"gamma","thinkingEffort":"medium","time":1798078075980_u64}),
            json!({"type":"config.update","agentId":"main","thinkingEffort":"high","time":1798078075986_u64}),
            json!({"type":"config.update","agentId":"agent-0","modelAlias":"other","thinkingEffort":"low"}),
        ],
    );
    let page = read_page(&path, TranscriptAgent::KimiCode, 0, 50).unwrap();
    let session = serde_json::to_value(page).unwrap()["session"].take();
    assert_eq!(session["model"], "gamma");
    assert_eq!(session["effort"], "high");
}

#[test]
fn copilot_follows_a_model_switch_before_the_next_reply() {
    // Recorded from Copilot CLI 1.0.129: one reply on `alpha`, then `/model beta` and nothing sent.
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().canonicalize().unwrap().join("events.jsonl");
    std::fs::write(
        &path,
        include_str!("fixtures/model-change/copilot-1.0.129.jsonl"),
    )
    .unwrap();
    let page = read_page(&path, TranscriptAgent::Copilot, 0, 50).unwrap();
    let session = serde_json::to_value(page).unwrap()["session"].take();
    assert_eq!(session["model"], "beta");
}

#[test]
fn kimi_code_goal_follows_the_journal_through_set_update_pause_achieve_and_clear() {
    let dir = tempfile::tempdir().unwrap();
    let path = kimi_session(&dir.path().join("wd_project/session_123"), "session_123");
    let record = |kind: &str, time: i64, fields: serde_json::Value| {
        let mut record = json!({"type":kind,"agentId":"main","time":time});
        record
            .as_object_mut()
            .unwrap()
            .extend(fields.as_object().unwrap().clone());
        record
    };
    let mut journal =
        vec![json!({"type":"metadata","protocol_version":"1.5","min_protocol_version":"1.5"})];
    // The side record for another agent and a stray update before any goal never change the goal.
    let steps = [
        (
            vec![record("goal.update", 500, json!({"status":"paused"}))],
            None,
        ),
        (
            vec![
                record(
                    "goal.create",
                    1_000,
                    json!({"goalId":"g1","objective":"Ship it","budgetLimits":{"tokenBudget":900}}),
                ),
                json!({"type":"goal.update","agentId":"agent-0","time":1_500,"status":"complete"}),
            ],
            Some(("active", "1970-01-01T00:00:01.000Z", None)),
        ),
        (
            vec![record(
                "goal.update",
                2_000,
                json!({"status":"paused","tokensUsed":300,"wallClockMs":61_500}),
            )],
            Some(("paused", "1970-01-01T00:00:02.000Z", Some((300, 61)))),
        ),
        (
            vec![record(
                "goal.update",
                3_000,
                json!({"status":"active","objective":"Ship it today"}),
            )],
            Some(("active", "1970-01-01T00:00:03.000Z", Some((300, 61)))),
        ),
        (
            vec![record("goal.update", 4_000, json!({"status":"complete"}))],
            Some(("complete", "1970-01-01T00:00:04.000Z", Some((300, 61)))),
        ),
        // Kimi Code clears a goal as soon as it completes: the outcome stays.
        (
            vec![record("goal.clear", 4_001, json!({}))],
            Some(("complete", "1970-01-01T00:00:04.000Z", Some((300, 61)))),
        ),
        (
            vec![record(
                "goal.create",
                5_000,
                json!({"goalId":"g2","objective":"Ship it","budgetLimits":{"tokenBudget":900}}),
            )],
            Some(("active", "1970-01-01T00:00:05.000Z", None)),
        ),
        (vec![record("goal.clear", 5_500, json!({}))], None),
        (
            vec![
                record(
                    "goal.create",
                    6_000,
                    json!({"goalId":"g3","objective":"Again"}),
                ),
                record("forked", 7_000, json!({})),
            ],
            None,
        ),
    ];
    for (added, expected) in steps {
        journal.extend(added);
        records(&path, &journal);
        let page =
            serde_json::to_value(read_page(&path, TranscriptAgent::KimiCode, 0, 50).unwrap())
                .unwrap();
        let goal = &page["session"]["goal"];
        let Some((status, updated, usage)) = expected else {
            assert!(page.get("session").is_none(), "{page}");
            continue;
        };
        assert_eq!(
            (goal["status"].as_str(), goal["updatedAt"].as_str()),
            (Some(status), Some(updated))
        );
        assert_eq!(goal["tokensUsed"].as_u64(), usage.map(|(tokens, _)| tokens));
        assert_eq!(
            goal["timeUsedSeconds"].as_u64(),
            usage.map(|(_, seconds)| seconds)
        );
        assert_eq!(goal["tokenBudget"], 900);
        assert_eq!(
            goal["objective"],
            if status == "active" && usage.is_some() || status == "complete" {
                "Ship it today"
            } else {
                "Ship it"
            }
        );
    }
    // Only the page that reaches the end of the journal reports the goal.
    let message = json!({"type":"context.append_message","agentId":"main","message":{"role":"user","content":[{"type":"text","text":"Go"}],"origin":{"kind":"user"}}});
    journal.extend([
        message.clone(),
        message,
        record(
            "goal.create",
            8_000,
            json!({"goalId":"g3","objective":"Last"}),
        ),
    ]);
    records(&path, &journal);
    let first =
        serde_json::to_value(read_page(&path, TranscriptAgent::KimiCode, 0, 1).unwrap()).unwrap();
    assert!(first["hasMore"].as_bool().unwrap() && first.get("session").is_none());
    // The page that reaches the end reports the goal beside the mode its own records set.
    journal.push(json!({"type":"permission.set_mode","agentId":"main","mode":"auto"}));
    records(&path, &journal);
    let last =
        serde_json::to_value(read_page(&path, TranscriptAgent::KimiCode, 0, 50).unwrap()).unwrap();
    assert_eq!(last["session"]["mode"], "auto");
    assert_eq!(last["session"]["goal"]["objective"], "Last");
}

#[test]
fn kimi_code_discovery_keeps_projects_and_legacy_sessions_separate() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    for (workspace, id) in [("wd_one", "session_first"), ("wd_two", "session_second")] {
        let session = root.as_path().join(workspace).join(id);
        kimi_session(&session, id);
        fs::create_dir_all(session.join("agents/agent-0")).unwrap();
        fs::write(session.join("agents/agent-0/wire.jsonl"), b"private\n").unwrap();
    }
    let legacy = root.as_path().join("old/legacy/context.jsonl");
    fs::create_dir_all(legacy.parent().unwrap()).unwrap();
    fs::write(&legacy, b"{}\n").unwrap();
    let found = serde_json::to_value(
        discover(TranscriptAgent::KimiCode, Some(root.as_path()), 50).unwrap(),
    )
    .unwrap();
    let ids: Vec<_> = found["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["sessionId"].as_str().unwrap())
        .collect();
    assert_eq!(ids.len(), 2);
    for id in ["session_first", "session_second"] {
        assert!(ids.contains(&id));
    }
    let old =
        serde_json::to_value(discover(TranscriptAgent::Kimi, Some(root.as_path()), 50).unwrap())
            .unwrap();
    assert_eq!(old["sessions"].as_array().unwrap().len(), 1);
    assert_eq!(old["sessions"][0]["sessionId"], "legacy");
}

#[test]
fn kimi_code_discovery_honors_its_profile_override() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let session = root
        .as_path()
        .join("profile/sessions/wd_project/session_123");
    kimi_session(&session, "session_123");
    let output = std::process::Command::new(env!("CARGO_BIN_EXE_lazysh-agent"))
        .args(["discover", "--agent", "kimi-code"])
        .env("HOME", root.as_path())
        .env("KIMI_CODE_HOME", root.as_path().join("profile"))
        .env(
            "KIMI_SHARE_DIR",
            root.as_path().join("not-the-code-profile"),
        )
        .output()
        .unwrap();
    assert!(output.status.success());
    let result: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(result["sessions"][0]["sessionId"], "session_123");
}

#[cfg(unix)]
#[test]
fn kimi_code_rejects_symlinked_state_and_journal() {
    use std::os::unix::fs::symlink;
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let session = root.as_path().join("wd_project/session_123");
    let wire = kimi_session(&session, "session_123");
    fs::create_dir(root.join("wd_alias")).unwrap();
    symlink(&session, root.join("wd_alias/session_123")).unwrap();
    assert!(read_page(
        &root.join("wd_alias/session_123/agents/main/wire.jsonl"),
        TranscriptAgent::KimiCode,
        0,
        50
    )
    .is_err());
    let state = root.as_path().join("state.json");
    fs::rename(session.join("state.json"), &state).unwrap();
    symlink(&state, session.join("state.json")).unwrap();
    assert!(read_page(&wire, TranscriptAgent::KimiCode, 0, 50).is_err());
    fs::remove_file(session.join("state.json")).unwrap();
    fs::copy(&state, session.join("state.json")).unwrap();
    fs::remove_file(&wire).unwrap();
    symlink(&state, &wire).unwrap();
    assert!(read_page(&wire, TranscriptAgent::KimiCode, 0, 50).is_err());
    assert!(serde_json::to_value(
        discover(TranscriptAgent::KimiCode, Some(root.as_path()), 50).unwrap()
    )
    .unwrap()["sessions"]
        .as_array()
        .unwrap()
        .is_empty());
}

/// Writes `relative` (and any `others`) under a root of its own and returns that root with what discovery lists in it.
fn discover_layout(
    dir: &Path,
    agent: TranscriptAgent,
    relative: &str,
    others: &[&str],
) -> (PathBuf, serde_json::Value) {
    let root = dir.join(format!("{agent:?}"));
    let path = root.join(relative);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(&path, b"do not parse").unwrap();
    for other in others {
        let other = root.join(other);
        fs::create_dir_all(other.parent().unwrap()).unwrap();
        fs::write(other, b"private debug").unwrap();
    }
    let found = serde_json::to_value(discover(agent, Some(&root), 50).unwrap()).unwrap();
    (path, found)
}

#[test]
fn discovery_only_includes_expected_agent_transcript_files() {
    let dir = tempfile::tempdir().unwrap();
    for (agent, relative, other) in [
        (
            TranscriptAgent::Copilot,
            "session1/events.jsonl",
            "session1/debug.jsonl",
        ),
        (
            TranscriptAgent::Kimi,
            "work/session1/context.jsonl",
            "work/session1/wire.jsonl",
        ),
        (
            TranscriptAgent::QoderIde,
            "project/transcript/session1.jsonl",
            "project/debug.jsonl",
        ),
    ] {
        let (path, found) = discover_layout(dir.path(), agent, relative, &[other]);
        assert_eq!(found["sessions"].as_array().unwrap().len(), 1);
        assert_eq!(found["sessions"][0]["path"], path.to_str().unwrap());
    }
}

/// The Agent view ties a hook-reported session to its records by this id, so it must be exact where it is given
/// and absent everywhere else: a guess from a file name would show another session's records.
#[test]
fn discovery_names_the_session_only_where_the_path_carries_its_id() {
    let dir = tempfile::tempdir().unwrap();
    let droid_id = "00893aaf-19fa-41d2-8238-13269b9b3ca0";
    let droid_file = format!("{droid_id}.jsonl");
    for (agent, relative, expected) in [
        (
            TranscriptAgent::Copilot,
            "session1/events.jsonl",
            Some("session1"),
        ),
        (
            TranscriptAgent::Kimi,
            "work/session1/context.jsonl",
            Some("session1"),
        ),
        (TranscriptAgent::Droid, droid_file.as_str(), Some(droid_id)),
        (
            TranscriptAgent::QwenCode,
            "project/chats/session1.jsonl",
            Some("session1"),
        ),
        (
            TranscriptAgent::QoderIde,
            "project/transcript/session1.jsonl",
            None,
        ),
        (TranscriptAgent::Pi, "project/session1.jsonl", None),
    ] {
        let (_, found) = discover_layout(dir.path(), agent, relative, &[]);
        let sessions = found["sessions"].as_array().unwrap();
        assert_eq!(sessions.len(), 1, "{agent:?}");
        assert_eq!(sessions[0]["sessionId"].as_str(), expected, "{agent:?}");
    }
}

#[test]
fn jcode_snapshot_and_journal_replay_deduplicate_stale_checkpoint_entries() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("session1.json");
    let user = json!({"id":"u1","role":"user","content":[{"type":"text","text":"Fix it"}]});
    let call = json!({"id":"a1","role":"assistant","content":[{"type":"anthropic_thinking","thinking":"Read tests","signature":"SECRET"},{"type":"tool_use","id":"c1","name":"bash","input":{"command":"cargo test"}}],"token_usage":{"input_tokens":12,"output_tokens":5,"cache_read_input_tokens":3}});
    fs::write(
        &path,
        json!({"id":"session1","messages":[user.clone(),call.clone()],"system_prompt":"SECRET"})
            .to_string(),
    )
    .unwrap();
    let result = json!({"id":"u2","role":"user","content":[{"type":"tool_result","tool_use_id":"c1","content":"passed"}]});
    records(
        &dir.path().join("session1.journal.jsonl"),
        &[
            json!({"meta":{"system_prompt":"SECRET"},"append_messages":[user,call]}),
            json!({"meta":{},"append_messages":[result]}),
        ],
    );
    let snapshot_bytes = fs::read(&path).unwrap();
    let first = read_page(&path, TranscriptAgent::Jcode, 0, 2).unwrap();
    assert_eq!(first.messages.len(), 2);
    assert_eq!(first.messages[1]["usage"]["inputTokens"], 12);
    assert_eq!(first.messages[1]["blocks"][0]["type"], "thinking");
    assert!(first.has_more);
    let second = read_page(&path, TranscriptAgent::Jcode, first.next_offset, 50).unwrap();
    assert_eq!(second.messages.len(), 1);
    assert_eq!(second.messages[0]["blocks"][0]["text"], "passed");
    assert!(!second.has_more);
    assert!(!serde_json::to_string(&first).unwrap().contains("SECRET"));
    assert_eq!(fs::read(&path).unwrap(), snapshot_bytes);
    let found =
        serde_json::to_value(discover(TranscriptAgent::Jcode, Some(dir.path()), 50).unwrap())
            .unwrap();
    assert_eq!(found["sessions"].as_array().unwrap().len(), 1);
}

#[test]
fn jcode_rejects_malformed_or_oversized_snapshots_and_retries_partial_journal_tail() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("session.json");
    fs::write(
        &path,
        json!({"messages":[{"id":"u","role":"user","content":[{"type":"text","text":"hello"}]}]})
            .to_string(),
    )
    .unwrap();
    fs::write(dir.path().join("session.journal.jsonl"), b"{\"meta\":").unwrap();
    let page = read_page(&path, TranscriptAgent::Jcode, 0, 50).unwrap();
    assert_eq!(page.messages.len(), 1);
    assert!(!page.has_more);
    fs::write(
        dir.path().join("session.journal.jsonl"),
        b"{\"meta\":{}}\nINVALID\n",
    )
    .unwrap();
    assert!(read_page(&path, TranscriptAgent::Jcode, 0, 50).is_err());
    fs::File::create(&path)
        .unwrap()
        .set_len(16 * 1024 * 1024 + 1)
        .unwrap();
    assert!(read_page(&path, TranscriptAgent::Jcode, 0, 50).is_err());
}

#[test]
fn kimi_code_drops_the_turns_undo_removed_from_a_recorded_session() {
    // Recorded on Kimi Code 2.6.3: three prompts, `/undo 2`, two prompts, `/undo 1`, then the picker.
    let recorded = include_str!("fixtures/kimi-code-undo.jsonl");
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let path = kimi_session(&root.join("wd_project/session_123"), "session_123");
    let read = |journal: &str, offset| {
        fs::write(&path, journal).unwrap();
        serde_json::to_value(read_page(&path, TranscriptAgent::KimiCode, offset, 50).unwrap())
            .unwrap()
    };
    let prompts = |page: &serde_json::Value| -> Vec<String> {
        page["messages"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|message| message["role"] == "user")
            .map(|message| message["blocks"][0]["text"].as_str().unwrap().to_owned())
            .collect()
    };
    let before = &recorded[..recorded.find(r#"{"type":"agent.switched""#).unwrap()];
    let page = read(before, 0);
    assert_eq!(
        prompts(&page),
        ["first prompt", "second prompt", "third prompt"]
    );
    assert!(page["branchId"].is_null());
    let fifth_undone = &recorded[..recorded.rfind(r#"{"type":"agent.switched""#).unwrap()];
    let undone = read(fifth_undone, 0);
    assert_eq!(prompts(&undone), ["first prompt", "fourth prompt"]);
    // A reader following from a cursor learns that what it holds changed, and nothing undone follows.
    let followed = read(fifth_undone, page["nextOffset"].as_u64().unwrap());
    assert_eq!(prompts(&followed), ["fourth prompt"]);
    assert_eq!(followed["branchId"], undone["branchId"]);
    let last = read(recorded, 0);
    assert_eq!(prompts(&last), ["first prompt"]);
    assert_ne!(last["branchId"], undone["branchId"]);
}

#[test]
fn kimi_code_shows_a_recorded_tool_call_result_and_thinking_until_undo_removes_the_turn() {
    // Recorded on Kimi Code 2.11.1 against a scripted model: a prompt that reads a file, one that runs `ls`, `/undo 1`.
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let path = kimi_session(&root.join("wd_project/session_123"), "session_123");
    fs::write(&path, include_str!("fixtures/kimi-code-tools.jsonl")).unwrap();
    let page =
        serde_json::to_value(read_page(&path, TranscriptAgent::KimiCode, 0, 50).unwrap()).unwrap();
    // The client draws this same file (`AgentView.test.tsx`), so the two ends cannot drift apart.
    let golden = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/tests/fixtures/kimi-code-tools.projected.json"
    );
    if std::env::var_os("UPDATE_PROJECTED").is_some() {
        let text = serde_json::to_string_pretty(&page["messages"]).unwrap();
        fs::write(golden, format!("{text}\n")).unwrap();
    }
    let expected: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(golden).unwrap()).unwrap();
    assert_eq!(page["messages"], expected);
}
