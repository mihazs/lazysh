#[path = "support/recorded_conversations.rs"]
mod recorded_conversations;
#[path = "support/user_prompts.rs"]
mod user_prompts;

use lazysh_agent::transcript::{opencode_conversation, read_database_page, TranscriptAgent};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::{fs, process::Command};

#[test]
fn opencode_goal_reads_only_the_selected_session_and_tracks_changes() {
    const PREFIX: &str = "plugin:006f00700065006e0063006f00640065002e0067006f0061006c:session:";
    for v2 in [false, true] {
        let fixture = Fixture::new(v2);
        assert!(fixture.page(50)["session"]["goal"].is_null());
        fixture
            .db
            .execute_batch("CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
            .unwrap();
        let goal = |objective: &str, status: &str| {
            json!({
            "id":"b1d1f8bb-71c6-4d53-923b-f2f959194667", "objective":objective, "status":status,
            "rounds":0, "maxRounds":50, "boot":"72f6e862-ce8b-481a-946f-1c79446ad43b", "updatedAt":1792872000000_i64, "reason":"private reason"
        }).to_string()
        };
        fixture
            .db
            .execute(
                "INSERT INTO kv VALUES (?1,?2)",
                params![format!("{PREFIX}other"), goal("Other secret", "active")],
            )
            .unwrap();
        assert!(fixture.page(50)["session"]["goal"].is_null());
        let key = format!("{PREFIX}selected");
        for status in ["active", "paused", "complete"] {
            fixture
                .db
                .execute(
                    "INSERT OR REPLACE INTO kv VALUES (?1,?2)",
                    params![key, goal("Ship safely", status)],
                )
                .unwrap();
            let page = fixture.page(50);
            assert_eq!(page["session"]["goal"]["objective"], "Ship safely");
            assert_eq!(page["session"]["goal"]["status"], status);
            assert!(!page.to_string().contains("Other secret"));
            assert!(!page.to_string().contains("private reason"));
            assert!(page["session"]["goal"]["updatedAt"].is_string());
        }
        fixture
            .db
            .execute(
                "UPDATE kv SET value=?1 WHERE key=?2",
                params![goal("Old", "unknown"), key],
            )
            .unwrap();
        assert!(fixture.page(50)["session"]["goal"].is_null());
        for invalid in [
            "{broken".to_owned(),
            goal(&"x".repeat(4_001), "active"),
            goal("", "active"),
            "{}".to_owned(),
        ] {
            fixture
                .db
                .execute("UPDATE kv SET value=?1 WHERE key=?2", params![invalid, key])
                .unwrap();
            assert!(fixture.page(50)["session"]["goal"].is_null());
        }
        fixture
            .db
            .execute("DELETE FROM kv WHERE key=?1", [&key])
            .unwrap();
        assert!(fixture.page(50)["session"]["goal"].is_null());
    }
}

struct Fixture {
    _dir: tempfile::TempDir,
    path: std::path::PathBuf,
    db: Connection,
    v2: bool,
}
impl Fixture {
    fn new(v2: bool) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().canonicalize().unwrap().join("opencode.db");
        let db = recorded_conversations::opencode_database(&path, if v2 { "v2" } else { "v1" });
        Self {
            _dir: dir,
            path,
            db,
            v2,
        }
    }
    fn message(&self, id: &str, seq: i64, role: &str, data: Value) {
        if self.v2 {
            self.db
                .execute(
                    "INSERT INTO session_message VALUES(?1,'selected',?2,?3,?4,?3)",
                    params![id, role, seq, data.to_string()],
                )
                .unwrap();
        } else {
            let mut data = data;
            data["role"] = json!(role);
            self.db
                .execute(
                    "INSERT INTO message VALUES(?1,'selected',?2,?3)",
                    params![id, data.to_string(), seq],
                )
                .unwrap();
        }
    }
    fn part(&self, message: &str, ordinal: i64, data: Value) {
        if self.v2 {
            self.db
                .execute(
                    "INSERT INTO session_part VALUES(?1,'selected',?2,?3)",
                    params![message, ordinal, data.to_string()],
                )
                .unwrap();
        } else {
            self.db
                .execute(
                    "INSERT INTO part VALUES(?1,?2,'selected',?3)",
                    params![format!("part_{ordinal:04}"), message, data.to_string()],
                )
                .unwrap();
        }
    }
    fn page(&self, limit: u8) -> Value {
        serde_json::to_value(opencode_conversation(&self.path, "selected", limit).unwrap()).unwrap()
    }
    fn revert(&self, value: Option<Value>) {
        let table = if self.v2 { "session_v2" } else { "session" };
        self.db
            .execute(
                &format!("UPDATE {table} SET revert=?1"),
                [value.map(|v| v.to_string())],
            )
            .unwrap();
    }
}
#[test]
fn exact_open_code_prompt_digest_precedes_display_clipping() {
    use sha2::{Digest, Sha256};
    let text = "owned multiline 界\n".repeat(60_000).trim_end().to_string();
    let hash = format!("{:x}", Sha256::digest(text.as_bytes()));
    for v2 in [false, true] {
        let f = Fixture::new(v2);
        for (id, seq) in [("msg_plain", 1), ("msg_attachment", 2)] {
            let body = if seq == 1 {
                text.as_str()
            } else {
                "attachment prompt"
            };
            if v2 {
                let files = if seq == 1 {
                    json!([])
                } else {
                    json!([{"mime":"text/plain","name":"owned.txt"}])
                };
                f.message(id, seq, "user", json!({"text":body,"files":files}));
            } else {
                f.message(id, seq, "user", json!({}));
                f.part(id, seq * 10, json!({"type":"text","text":body}));
                if seq == 2 {
                    f.part(
                        id,
                        seq * 10 + 1,
                        json!({"type":"file","mime":"text/plain","filename":"owned.txt"}),
                    );
                }
            }
        }
        if v2 {
            f.message(
                "msg_agent",
                3,
                "user",
                json!({"text":"delegation prompt","agents":[{"name":"owned"}],"files":[]}),
            );
        } else {
            f.message("msg_synthetic", 3, "user", json!({}));
            f.part(
                "msg_synthetic",
                30,
                json!({"type":"text","text":"hidden", "synthetic":true}),
            );
            f.part(
                "msg_synthetic",
                31,
                json!({"type":"text","text":"ambiguous"}),
            );
        }
        let page = f.page(50);
        let messages = page["messages"].as_array().unwrap();
        let plain = messages.iter().find(|m| m["id"] == "msg_plain").unwrap();
        assert_eq!(plain["promptSha256"], hash);
        assert!(plain["blocks"][0]["text"].as_str().unwrap().len() < text.len());
        assert!(messages
            .iter()
            .filter(|m| m["id"] != "msg_plain")
            .all(|m| m["promptSha256"].is_null()));
    }
}

fn texts(page: &Value) -> Vec<&str> {
    page["messages"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|m| m["blocks"].as_array().unwrap())
        .filter_map(|p| p["text"].as_str())
        .collect()
}

#[test]
fn subtask_descriptions_are_visible_without_exposing_the_prompt() {
    for v2 in [false, true] {
        let f = Fixture::new(v2);
        f.message(
            "msg_a",
            1,
            if v2 { "assistant" } else { "user" },
            json!({"content":[]}),
        );
        f.part("msg_a", 0, json!({"type":"subtask", "agent":"reviewer", "description":"Review the patch", "prompt":"PRIVATE PROMPT", "command":"PRIVATE COMMAND"}));
        f.part("msg_a", 1, json!({"type":"subtask", "agent":"hidden", "description":"PRIVATE SYNTHETIC", "prompt":"private", "synthetic":true}));
        let page = f.page(50);
        assert_eq!(
            texts(&page),
            ["OpenCode subtask (reviewer): Review the patch"]
        );
        assert!(!page.to_string().contains("PRIVATE"));
    }
    let f = Fixture::new(false);
    f.message("msg_a", 1, "user", json!({}));
    f.part("msg_a", 0, json!({"type":"subtask", "agent":"a\nb", "description":"é".repeat(2100), "prompt":"private"}));
    let page = f.page(50);
    let description = texts(&page)[0]
        .strip_prefix("OpenCode subtask (ab): ")
        .unwrap();
    assert_eq!(description.chars().count(), 2000);
}

#[test]
fn v2_parts_replace_legacy_inline_and_export_only_public_fields() {
    let f = Fixture::new(true);
    f.message("msg_a",1,"user",json!({"text":"question","metadata":{"secret":"private"},"files":[{"name":"diagram.png","mime":"image/png","uri":"media:secret","data":"privatebase64"}]}));
    f.message(
        "msg_b",
        2,
        "assistant",
        json!({"content":[{"type":"text","text":"stale"}],"providerState":{"secret":"private"}}),
    );
    f.part(
        "msg_b",
        0,
        json!({"type":"reasoning","text":"thinking","state":{"secret":"private"}}),
    );
    f.part("msg_b",1,json!({"type":"tool","id":"call","name":"read","providerState":{"secret":"private"},"providerResultState":{"secret":"private"},"state":{"status":"running","input":{"file":"public.rs"},"metadata":{"secret":"private"}}}));
    let page = f.page(50);
    assert_eq!(page["view"], "active_branch");
    assert_eq!(page["branchId"], "selected");
    assert!(!page["hasMore"].as_bool().unwrap());
    assert!(texts(&page).contains(&"question"));
    assert!(texts(&page).contains(&"thinking"));
    let encoded = page.to_string();
    for private in [
        "stale",
        "private",
        "media:",
        "base64",
        "providerState",
        "metadata",
    ] {
        assert!(!encoded.contains(private), "{private}");
    }
    f.db.execute("UPDATE session_part SET data=?1 WHERE ordinal=1",[json!({"type":"tool","id":"call","name":"read","state":{"status":"completed","input":{"file":"public.rs"},"content":[{"type":"text","text":"current result"}]}}).to_string()]).unwrap();
    assert!(texts(&f.page(50)).contains(&"current result"));
}

#[test]
fn v2_queue_filter_revert_clear_and_selected_fork_are_current_projection() {
    let f = Fixture::new(true);
    for (id, n) in [("msg_a", 1), ("msg_b", 2), ("msg_c", 3)] {
        f.message(id, n, "user", json!({"text":id}));
    }
    f.db.execute(
        "INSERT INTO session_inbox VALUES('msg_b','selected','user','queue')",
        [],
    )
    .unwrap();
    f.revert(Some(json!({"messageID":"msg_c","partID":"partial"})));
    assert_eq!(texts(&f.page(50)), ["msg_a"]);
    f.revert(None);
    assert_eq!(texts(&f.page(50)), ["msg_a", "msg_c"]);
    f.db.execute("DELETE FROM session_inbox", []).unwrap();
    assert_eq!(texts(&f.page(50)), ["msg_a", "msg_b", "msg_c"]);
    f.db.execute_batch("INSERT INTO session_v2 VALUES('parent','parent',NULL,1000); INSERT INTO session_message VALUES('msg_parent','parent','user',0,'{\"text\":\"parent secret\"}',0)").unwrap();
    assert!(!f.page(50).to_string().contains("parent secret"));
    f.revert(Some(json!({"messageID":"missing"})));
    assert!(opencode_conversation(&f.path, "selected", 50).is_err());
}

#[test]
fn v1_staged_revert_and_committed_partial_prefix_match_visible_history() {
    let f = Fixture::new(false);
    f.message("msg_a", 1, "user", json!({}));
    f.part("msg_a", 0, json!({"type":"text","text":"first"}));
    f.message("msg_b", 2, "assistant", json!({}));
    f.part("msg_b", 1, json!({"type":"text","text":"prefix"}));
    f.part("msg_b", 2, json!({"type":"text","text":"tail"}));
    f.part(
        "msg_a",
        3,
        json!({"type":"text","text":"synthetic secret","synthetic":true}),
    );
    f.revert(Some(json!({"messageID":"msg_b","partID":"part_0002"})));
    assert_eq!(texts(&f.page(50)), ["first"]);
    f.revert(None);
    assert_eq!(texts(&f.page(50)), ["first", "prefix", "tail"]);
    f.db.execute("DELETE FROM part WHERE id>='part_0002'", [])
        .unwrap();
    assert_eq!(texts(&f.page(50)), ["first", "prefix"]);
}

#[test]
fn empty_bounds_malformed_unknown_and_session_isolation_fail_truthfully() {
    for v2 in [true, false] {
        let f = Fixture::new(v2);
        assert!(f.page(50)["messages"].as_array().unwrap().is_empty());
        assert!(opencode_conversation(&f.path, "missing", 50).is_err());
        assert!(opencode_conversation(&f.path, "selected", 0).is_err());
        f.message("msg_a", 1, "user", json!({"text":"a"}));
        if !v2 {
            f.part("msg_a", 0, json!({"type":"text","text":"a"}));
        }
        f.message(
            "msg_b",
            2,
            "assistant",
            json!({"content":[{"type":"text","text":"b"}]}),
        );
        if !v2 {
            f.part("msg_b", 1, json!({"type":"text","text":"b"}));
        }
        let page = f.page(1);
        assert_eq!(texts(&page), ["b"]);
        assert_eq!(page["truncated"], true);
        // An unknown part no longer fails the read: it shows by its type only, never by its private fields.
        if v2 {
            f.part("msg_b", 0, json!({"type":"future","private":"secret"}));
        } else {
            f.part("msg_b", 2, json!({"type":"future","private":"secret"}));
        }
        let page = f.page(50);
        let last = page["messages"].as_array().unwrap().len() - 1;
        assert_eq!(
            page["messages"][last]["event"],
            json!({"kind":"unmapped","text":"future"})
        );
        assert!(!page.to_string().contains("secret"));
        // A known part of a malformed shape still fails closed.
        f.part(
            "msg_b",
            3,
            json!({"type":"tool","id":"call","state":{"status":"bogus"}}),
        );
        assert!(opencode_conversation(&f.path, "selected", 50).is_err());
    }
}

#[test]
fn recorded_unknown_parts_and_roles_show_as_labelled_lines_in_both_database_formats() {
    let recorded: Value =
        serde_json::from_str(include_str!("fixtures/opencode-unknown-parts.json")).unwrap();
    for v2 in [false, true] {
        let f = Fixture::new(v2);
        let rows = &recorded[if v2 { "v2" } else { "v1" }];
        for row in rows["messages"].as_array().unwrap() {
            let seq = row[if v2 { "seq" } else { "time" }].as_i64().unwrap();
            let role = if v2 {
                row["role"].as_str().unwrap()
            } else {
                row["data"]["role"].as_str().unwrap()
            };
            f.message(row["id"].as_str().unwrap(), seq, role, row["data"].clone());
        }
        for (ordinal, part) in rows["parts"].as_array().into_iter().flatten().enumerate() {
            f.part(
                part["message"].as_str().unwrap(),
                ordinal as i64,
                part["data"].clone(),
            );
        }
        let page = f.page(50);
        let shown: Vec<_> = page["messages"]
            .as_array()
            .unwrap()
            .iter()
            .map(|m| {
                let event = &m["event"];
                if event.is_null() {
                    m["blocks"][0]["text"].clone()
                } else {
                    event["text"].clone()
                }
            })
            .collect();
        let expected = if v2 {
            json!([
                "Run the build",
                "Building.",
                "plugin-status",
                "plugin-banner"
            ])
        } else {
            json!([
                "Run the build",
                "Building.",
                "plugin-status",
                "plugin-status",
                "plugin-panel"
            ])
        };
        assert_eq!(json!(shown), expected, "v2={v2}");
        assert!(!page.to_string().contains("PRIVATE"));
    }
}

#[test]
fn records_view_keeps_a_record_with_unknown_parts_whole_and_pages_on() {
    let f = Fixture::new(false);
    f.message("msg_a", 1, "assistant", json!({}));
    f.part("msg_a", 0, json!({"type":"text","text":"a"}));
    f.part("msg_a", 1, json!({"type":"future","private":"secret"}));
    f.message("msg_b", 2, "assistant", json!({}));
    f.part("msg_b", 2, json!({"type":"text","text":"b"}));
    let read = |offset| {
        read_database_page(&f.path, TranscriptAgent::Opencode, "selected", offset, 1).unwrap()
    };
    // The first record has two lines; alone it still comes whole at limit 1 so the cursor advances.
    let first = read(0);
    assert_eq!(first.messages.len(), 2);
    assert_eq!(
        first.messages[1]["event"],
        json!({"kind":"unmapped","text":"future"})
    );
    assert!(first.has_more);
    let second = read(first.next_offset);
    assert_eq!(second.messages[0]["blocks"][0]["text"], "b");
    assert!(!serde_json::to_string(&first).unwrap().contains("secret"));
}

#[test]
fn wal_snapshot_reads_committed_rows_without_mutating_database() {
    let f = Fixture::new(true);
    f.db.execute_batch("PRAGMA journal_mode=WAL").unwrap();
    f.message("msg_a", 1, "user", json!({"text":"committed"}));
    let before = fs::read(&f.path).unwrap();
    let wal = fs::read(f.path.with_extension("db-wal")).unwrap();
    f.db.execute_batch("BEGIN; UPDATE session_message SET data='{\"text\":\"uncommitted\"}'")
        .unwrap();
    assert_eq!(texts(&f.page(50)), ["committed"]);
    assert_eq!(fs::read(&f.path).unwrap(), before);
    assert_eq!(fs::read(f.path.with_extension("db-wal")).unwrap(), wal);
    f.db.execute_batch("ROLLBACK").unwrap();
}

#[test]
fn cli_requires_database_session_and_conversation_offset_zero() {
    let f = Fixture::new(true);
    f.message("msg_a", 1, "user", json!({"text":"visible"}));
    let run = |extra: &[&str]| {
        Command::new(env!("CARGO_BIN_EXE_lazysh-agent"))
            .args([
                "transcript",
                "--agent",
                "opencode",
                "--path",
                f.path.to_str().unwrap(),
                "--view",
                "conversation",
            ])
            .args(extra)
            .output()
            .unwrap()
    };
    let ok = run(&["--session-id", "selected"]);
    assert!(
        ok.status.success(),
        "{}",
        String::from_utf8_lossy(&ok.stderr)
    );
    assert_eq!(
        texts(&serde_json::from_slice::<Value>(&ok.stdout).unwrap()),
        ["visible"]
    );
    for args in [
        vec![],
        vec!["--session-id", "selected", "--offset", "1"],
        vec!["--session-id", "selected", "--inline-images"],
        vec!["--session-id", "selected", "--checkpoint", "x"],
    ] {
        assert!(!run(&args).status.success());
    }
}

#[cfg(unix)]
#[test]
fn symlink_sources_are_rejected() {
    let f = Fixture::new(true);
    let alias = f._dir.path().join("link.db");
    std::os::unix::fs::symlink(&f.path, &alias).unwrap();
    assert!(opencode_conversation(&alias, "selected", 50).is_err());
}

#[test]
fn a_tool_output_of_megabytes_is_cut_so_the_session_still_opens() {
    // SQLite refused a value over 512 KiB, which hid the whole session; a part is now read whole and its text cut to fit a page.
    let big = "o".repeat(2_000_000);
    let call = |name: &str, state: Value| json!({"type":"tool","id":"call","callID":"call","name":name,"tool":name,"state":state});
    for v2 in [true, false] {
        let f = Fixture::new(v2);
        f.message(
            "msg_a",
            1,
            "user",
            if v2 {
                json!({"text":"read the log"})
            } else {
                json!({})
            },
        );
        f.message("msg_b", 2, "assistant", json!({"content":[]}));
        f.message(
            "msg_c",
            3,
            "user",
            if v2 {
                json!({"text":"after the big output"})
            } else {
                json!({})
            },
        );
        if !v2 {
            f.part("msg_a", 0, json!({"type":"text","text":"read the log"}));
            f.part(
                "msg_c",
                2,
                json!({"type":"text","text":"after the big output"}),
            );
        }
        f.part("msg_b", 1, call("read", json!({"status":"completed","input":{"file":"log"},"output":big,"content":[{"type":"text","text":big}]})));
        let page = f.page(50);
        assert!(texts(&page).contains(&"after the big output"), "v2={v2}");
        assert!(page.to_string().contains("more bytes not shown"), "v2={v2}");
        assert!(page.to_string().len() < 512 * 1024, "v2={v2}");
    }
}

#[test]
fn tool_failures_with_only_files_keep_error_on_a_result_and_private_error_opaque() {
    let f = Fixture::new(true);
    f.message("msg_a", 1, "assistant", json!({"content":[]}));
    f.part(
        "msg_a",
        0,
        json!({"type":"tool","id":"call","name":"read","state":{
            "status":"error","input":{},"error":{"secret":"private"},
            "content":[{"type":"file","mime":"image/png","name":"capture.png","uri":"private"}]
        }}),
    );
    let page = f.page(50);
    let blocks = page["messages"][0]["blocks"].as_array().unwrap();
    assert_eq!(blocks.len(), 3);
    assert_eq!(blocks[1]["type"], "image");
    assert!(blocks[1].get("isError").is_none());
    assert_eq!(blocks[2]["type"], "tool_result");
    assert_eq!(blocks[2]["isError"], true);
    assert_eq!(blocks[2]["text"], "Tool failed; error details unavailable.");
    assert!(!page.to_string().contains("private"));
}

#[test]
fn empty_failed_responses_remain_visible_and_recorded_usage_is_preserved() {
    for (v2, error, reason) in [
        (
            false,
            json!({"name":"APIError","data":{"responseHeaders":{"authorization":"private"}}}),
            "provider",
        ),
        (
            true,
            json!({"type":"api","message":"failure","response":{"body":"private"}}),
            "provider",
        ),
        (
            true,
            json!({"type":"provider.auth","status":401,"message":"private","response":{"body":"private"}}),
            "authentication",
        ),
        (
            true,
            json!({"type":"unmapped","message":"private"}),
            "unknown",
        ),
    ] {
        let f = Fixture::new(v2);
        f.message(
            "msg_a",
            1,
            "assistant",
            json!({"content":[],
                "error":error,
                "tokens":{"input":15,"output":3,"cache":{"read":9,"write":2}}
            }),
        );
        let page = f.page(50);
        let failure = &page["messages"][0]["blocks"][0];
        assert_eq!(failure["type"], "text");
        assert_eq!(
            failure["text"],
            "Agent response failed; error details unavailable."
        );
        assert_eq!(failure["responseFailure"], reason);
        assert!(failure.get("isError").is_none());
        assert_eq!(
            page["messages"][0]["usage"],
            json!({"inputTokens":15,"outputTokens":3,"cacheReadTokens":9,"cacheWriteTokens":2})
        );
        assert!(!page.to_string().contains("private"));
        assert!(!page.to_string().contains("authorization"));
    }
}

#[test]
fn malformed_tool_inputs_cannot_silently_hide_invocations() {
    for input in [Value::Null, json!([]), json!(42), json!("unfinished")] {
        let f = Fixture::new(true);
        let state = json!({"status":"running","input":input});
        let content = json!({"type":"tool","id":"call","name":"read","state":state});
        f.message("msg_a", 1, "assistant", json!({"content":[content]}));
        assert!(opencode_conversation(&f.path, "selected", 50).is_err());
        assert!(opencode_conversation(&f.path, "selected\n", 50).is_err());
    }
}

#[test]
fn shared_synthetic_android_conversation_matches_both_database_formats() {
    let specification = recorded_conversations::specification();
    for v2 in [false, true] {
        let fixture = Fixture::new(v2);
        let kind = if v2 { "v2" } else { "v1" };
        let expected = recorded_conversations::messages(&specification, kind);
        for (index, message) in expected.iter().enumerate() {
            let id = message["id"].as_str().unwrap();
            fixture.message(
                id,
                index as i64,
                message["role"].as_str().unwrap(),
                json!({"text":message["text"]}),
            );
            fixture.part(
                id,
                index as i64,
                json!({"type":"text","text":message["text"]}),
            );
        }
        let session = specification["opencodeSessions"][kind].as_str().unwrap();
        fixture
            .db
            .execute(
                &format!(
                    "UPDATE {} SET id=?1",
                    if v2 { "session_v2" } else { "session" }
                ),
                [session],
            )
            .unwrap();
        for table in if v2 {
            ["session_message", "session_part"]
        } else {
            ["message", "part"]
        } {
            fixture
                .db
                .execute(&format!("UPDATE {table} SET session_id=?1"), [session])
                .unwrap();
        }
        let page = serde_json::to_value(opencode_conversation(&fixture.path, session, 50).unwrap())
            .unwrap();
        assert_eq!(page["branchId"], session);
        recorded_conversations::assert_messages(page["messages"].as_array().unwrap(), &expected);
    }
}

#[test]
fn task_calls_become_sub_agents_in_the_work_list_and_a_plain_session_has_none() {
    let f = Fixture::new(false);
    f.message("msg_a", 1, "user", json!({"time":{"created":1}}));
    f.message(
        "msg_b",
        2,
        "assistant",
        json!({"time":{"created":2,"completed":3},"finish":"stop"}),
    );
    f.part("msg_b", 0, json!({"type":"tool","tool":"read","callID":"r1","state":{"status":"completed","input":{"filePath":"a.rs"},"output":"x"}}));
    assert!(f.page(50)["work"].is_null());
    f.part("msg_b", 1, json!({"type":"tool","tool":"task","callID":"c1","state":{"status":"completed","input":{"description":"Map config","subagent_type":"explore"},"output":"done","metadata":{"sessionId":"ses_child"},"time":{"start":1_785_941_702_000_i64,"end":1_785_941_762_000_i64}}}));
    f.part("msg_b", 2, json!({"type":"tool","tool":"task","callID":"c2","state":{"status":"completed","input":{"description":"Research","run_in_background":true},"output":"Background task launched.","metadata":{"backgroundTaskId":"bg_1"},"time":{"start":1_785_941_703_000_i64}}}));
    f.part("msg_b", 3, json!({"type":"tool","tool":"background_output","callID":"o1","state":{"status":"completed","input":{"task_id":"bg_1"},"output":"Task ID: bg_1\nStatus: completed\n"}}));
    let page = f.page(50);
    let work = page["work"].as_array().unwrap();
    let rows: Vec<_> = work
        .iter()
        .map(|t| {
            (
                t["title"].as_str().unwrap(),
                t["subtitle"].as_str(),
                t["state"].as_str().unwrap(),
                t["taskId"].as_str().unwrap(),
            )
        })
        .collect();
    assert_eq!(
        rows,
        [
            ("Map config", Some("explore"), "done", "ses_child"),
            ("Research", None, "done", "bg_1")
        ]
    );
    assert_eq!(work[0]["startedAt"], "2026-08-05T14:55:02Z");
    // The tool calls stay in the conversation next to the work list.
    assert!(page["messages"].to_string().contains("Map config"));
}

#[test]
fn a_compaction_is_one_event_line_and_a_step_or_patch_marker_stays_silent() {
    // V1 records a compaction as a user message holding one `compaction` part; V2 as a message of the `compaction` role.
    for v2 in [false, true] {
        let f = Fixture::new(v2);
        f.message(
            "msg_a",
            1,
            "user",
            json!({"time":{"created":1}, "text":"Build it"}),
        );
        if v2 {
            f.message("msg_b", 2, "compaction", json!({"time":{"created":2_000}}));
        } else {
            f.message("msg_b", 2, "user", json!({"time":{"created":2_000}}));
            f.part(
                "msg_b",
                0,
                json!({"type":"compaction","auto":true,"overflow":false}),
            );
            // Markers of a step and of the files it changed show nothing: the tool cards already say what ran.
            f.message(
                "msg_c",
                3,
                "assistant",
                json!({"time":{"created":3,"completed":4},"finish":"stop"}),
            );
            f.part("msg_c", 1, json!({"type":"step-start"}));
            f.part(
                "msg_c",
                2,
                json!({"type":"patch","hash":"abc","files":["/work/a.rs"]}),
            );
            f.part("msg_c", 3, json!({"type":"step-finish","reason":"stop"}));
        }
        let page = f.page(50);
        let events: Vec<_> = page["messages"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|message| message["role"] == "event")
            .map(|message| {
                (
                    message["id"].as_str().unwrap(),
                    message["event"]["kind"].as_str().unwrap(),
                )
            })
            .collect();
        assert_eq!(events, [("msg_b", "compacted")], "v2 {v2}");
        assert!(!page.to_string().contains("/work/a.rs"), "v2 {v2}");
    }
}

#[test]
fn a_v2_database_without_a_part_table_reads_its_inline_parts_and_lists_their_sub_agents() {
    // OpenCode 2.2 has no `session_part`: the parts of a message stay in its `content`, and reminders are user text.
    let f = Fixture::new(true);
    f.db.execute_batch("DROP TABLE session_part").unwrap();
    f.message("msg_a", 1, "user", json!({"text":"question"}));
    f.message("msg_b", 2, "assistant", json!({"content":[
        {"type":"text","text":"working"},
        {"type":"tool","id":"call_1","name":"task","state":{"status":"completed","input":{"description":"Research","subagent_type":"librarian","run_in_background":true},"output":"Background task launched.","metadata":{"backgroundTaskId":"bg_9"},"time":{"start":1_785_941_702_000_i64}}}]}));
    let running = f.page(50);
    assert!(texts(&running).contains(&"working"));
    assert_eq!(running["work"][0]["state"], "running");
    f.message("msg_c", 3, "user", json!({"text":"<system-reminder>\n[BACKGROUND TASK COMPLETED]\n\n**Completed:**\n- `bg_9`: Research\n</system-reminder>"}));
    assert_eq!(f.page(50)["work"][0]["state"], "done");
}

#[test]
fn the_footer_facts_come_from_the_assistant_messages_and_stay_absent_when_unrecorded() {
    for v2 in [true, false] {
        let f = Fixture::new(v2);
        f.message(
            "msg_a",
            1,
            "user",
            json!({"text":"hi","time":{"created":1}}),
        );
        // V2 names the model under `model.id`, V1 as `modelID`; both record the agent, cost and token counts.
        let named = |model: &str, cost: f64, tokens: Value| {
            let mut data = json!({"agent":"plan","cost":cost,"tokens":tokens});
            if v2 {
                data["model"] = json!({"id":model,"providerID":"opencode"});
                data["content"] = json!([]);
            } else {
                data["modelID"] = json!(model);
                data["path"] = json!({"cwd":"/work/app/","root":"/work"});
            }
            data
        };
        f.message(
            "msg_b",
            2,
            "assistant",
            named(
                "big-pickle",
                0.25,
                json!({"input":100,"output":10,"reasoning":5,"cache":{"read":50,"write":3}}),
            ),
        );
        f.message(
            "msg_c",
            3,
            "assistant",
            named(
                "big-pickle",
                0.5,
                json!({"input":0,"output":0,"reasoning":0,"cache":{"read":0,"write":0}}),
            ),
        );
        if v2 {
            f.db.execute_batch("ALTER TABLE session_v2 ADD COLUMN directory TEXT; UPDATE session_v2 SET directory='/work/app'").unwrap();
        }
        // The newest reply is still streaming and has no tokens yet: the context in use is the reply before it.
        assert_eq!(
            f.page(50)["session"],
            json!({"model":"big-pickle","mode":"plan","usage":{"usedTokens":168},"cost":{"usd":0.75},"folder":"app"}),
            "v2={v2}"
        );
    }
    // A conversation that records none of it has no `session`, not a zeroed one.
    let f = Fixture::new(true);
    f.message("msg_a", 1, "user", json!({"text":"hi"}));
    f.message("msg_b", 2, "assistant", json!({"content":[]}));
    assert!(f.page(50).get("session").is_none());
}

#[test]
fn the_effort_is_the_variant_the_newest_reply_ran_with_and_never_an_older_replys() {
    let f = Fixture::new(true);
    f.message("msg_a", 1, "user", json!({"text":"hi"}));
    let reply = |model: Value| json!({"agent":"build","model":model,"content":[]});
    f.message(
        "msg_b",
        2,
        "assistant",
        reply(json!({"id":"gpt-5","providerID":"openai","variant":"xhigh"})),
    );
    assert_eq!(f.page(50)["session"]["effort"], "xhigh");
    // Default settings carry no variant: the chip shows no effort rather than the one before the switch.
    f.message(
        "msg_c",
        3,
        "assistant",
        reply(json!({"id":"gpt-5","providerID":"openai"})),
    );
    let session = &f.page(50)["session"];
    assert_eq!(session["model"], "gpt-5");
    assert!(session.get("effort").is_none());
}

#[test]
fn a_recorded_session_shows_each_replys_variant_and_none_for_a_default_run() {
    // OpenCode 2.6.7 against a loopback stand-in model: a default run, `#high`, then another model without a variant.
    let rows: Vec<Value> =
        serde_json::from_str(include_str!("fixtures/model-change/opencode-2.6.7.json")).unwrap();
    let f = Fixture::new(true);
    let mut shown = Vec::new();
    for (seq, row) in (1..).zip(&rows) {
        let kind = row["type"].as_str().unwrap();
        f.message(&format!("msg_{seq}"), seq, kind, row["data"].clone());
        if kind == "assistant" {
            let session = f.page(50)["session"].clone();
            shown.push((session["model"].clone(), session["effort"].clone()));
        }
    }
    assert_eq!(
        shown,
        [
            (json!("stand-in-a"), Value::Null),
            (json!("stand-in-a"), json!("high")),
            (json!("stand-in-b"), Value::Null),
        ]
    );
}

#[test]
fn a_captured_2_6_7_undo_and_redo_show_what_the_tui_shows() {
    let recorded: Value =
        serde_json::from_str(include_str!("fixtures/opencode-revert.json")).unwrap();
    let f = Fixture::new(true);
    for row in recorded["messages"].as_array().unwrap() {
        f.message(
            row["id"].as_str().unwrap(),
            row["seq"].as_i64().unwrap(),
            row["type"].as_str().unwrap(),
            row["data"].clone(),
        );
    }
    for part in recorded["parts"].as_array().unwrap() {
        f.part(
            part["message"].as_str().unwrap(),
            part["ordinal"].as_i64().unwrap(),
            part["data"].clone(),
        );
    }
    let all = [
        "first prompt alpha",
        "please change the file",
        "third prompt charlie",
    ];
    // `/redo` clears the column again, so it reads like the state before `/undo`.
    for (state, shown) in [
        (None, 3),
        (Some("undoneOnce"), 2),
        (Some("undoneTwice"), 1),
        (None, 3),
        (Some("undoneAgain"), 2),
    ] {
        f.revert(state.map(|state| recorded["revert"][state].clone()));
        assert_eq!(
            user_prompts::user_prompts(&f.page(50)),
            all[..shown],
            "{state:?}"
        );
    }
}
