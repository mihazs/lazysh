//! Owned real SSH/tmux acceptance of the guarded `pick`: a stand-in dialog (`tmux_pick_dialog.sh`) runs in a real pane and a pick is
//! delivered only while the pane, read again right before the key, still shows the dialog the card was read from. No provider,
//! account or WebView.
use super::agent_session::{lines, log_until};
use super::multiline::ready;
use super::*;
use serde_json::{json, Value};
use std::path::Path;

const DIALOG: &str = include_str!("tmux_pick_dialog.sh");
/// The approval prompt Codex 0.167.0 drew in a real tmux pane: the Agent view's recorded corpus.
const APPROVAL: &str = include_str!("../../src/test/agentDialogs/codex-approval.txt");
const ASYNC_TEXT: &str = include_str!("../../src/test/agentDialogs/codex-0.175.0-async-text.txt");
/// The permission prompt OpenCode 2.6.7 drew without its service: it marks the highlighted button by colour alone.
const OPENCODE: &str =
    include_str!("../../src/test/agentDialogs/opencode-2.6.7-permission.ansi.txt");

/// The permission panel at the foot of the recorded screen, colours kept: short enough to be drawn twice in one window.
fn opencode_panel() -> &'static str {
    let head = OPENCODE.find("Permission required").unwrap();
    &OPENCODE[OPENCODE[..head].rfind('\n').unwrap() + 1..]
}

/// The panel's rows as the card reads them (title down to the key hints), without the colour sequences.
fn opencode_rows() -> Vec<String> {
    let mut rows = Vec::new();
    for row in opencode_panel().lines() {
        let mut parts = row.split('\x1b');
        let mut text = parts.next().unwrap().to_owned();
        text.extend(parts.filter_map(|part| part.split_once('m').map(|(_, rest)| rest)));
        rows.push(text.trim_end().to_owned());
        if text.contains("enter confirm") {
            return rows;
        }
    }
    panic!("the recorded panel has no key hints");
}

/// The question panel Grok Build 1.0.116 drew: it marks the highlighted row by colour alone, so its rows read the same wherever the arrows are.
const QUESTION: &str = include_str!("../../src/test/agentDialogs/grok-1.0.116-question.txt");

fn question_rows() -> Vec<String> {
    let rows: Vec<&str> = QUESTION.lines().collect();
    let footer = rows
        .iter()
        .position(|row| row.contains("Enter:submit"))
        .unwrap();
    let top = rows[..footer]
        .iter()
        .rposition(|row| !row.trim_start().starts_with('┃'))
        .unwrap()
        + 1;
    rows[top..=footer]
        .iter()
        .map(|row| row.trim_end().to_owned())
        .collect()
}

/// The approval Kimi Code 2.11.0 drew, and the empty input box its `/undo` is typed into.
const KIMI: &str = include_str!("../../../agent/tests/fixtures/kimi-2.11.0-approval.txt");
const KIMI_IDLE: &str = include_str!("../../src/test/agentDialogs/kimi-code-2.6.3-idle.txt");

/// The approval's rows as the card reads them (question down to the key hint), with the highlight on option `at`.
fn kimi_rows(at: usize) -> Vec<String> {
    let screen = KIMI
        .replace("   ▶ 1.", "     1.")
        .replace(&format!("     {at}. "), &format!("   ▶ {at}. "));
    let rows: Vec<&str> = screen.lines().collect();
    let first = rows
        .iter()
        .position(|row| row.trim() == "▶ Run this command?")
        .unwrap();
    let last = rows
        .iter()
        .position(|row| row.contains("↵ confirm"))
        .unwrap();
    rows[first..=last]
        .iter()
        .map(|row| row.trim_end().to_owned())
        .collect()
}

/// Codex 0.180.0's Session status panel in a real tmux pane, signed in with an API key.
const STATUS: &str = include_str!("../../src/test/agentDialogs/codex-0.180.0-status-api-key.txt");

/// The rows of the dialog as the card reads them (its explaining text down to the footer), with the highlight on option `at`.
fn dialog_rows(screen: &str, at: usize) -> Vec<String> {
    let screen = screen
        .replace("› 1.", "  1.")
        .replace(&format!("  {at}. "), &format!("› {at}. "));
    let rows: Vec<&str> = screen.lines().collect();
    let first = rows
        .iter()
        .position(|row| row.trim() == "Would you like to run the following command?")
        .unwrap();
    let last = rows
        .iter()
        .rposition(|row| row.trim() == "Press enter to confirm or esc to cancel")
        .unwrap();
    rows[first..=last]
        .iter()
        .map(|row| row.trim_end().to_owned())
        .collect()
}
fn pick(
    operation: u32,
    receipt: &Value,
    source: &Value,
    rows: i32,
    enter: bool,
    seen: &[String],
) -> Value {
    json!({"kind":"input","receipt":receipt,"source":source,"operation":operation,
        "input":{"kind":"pick","rows":rows,"enter":enter,"seen":seen}})
}

fn dismiss(operation: u32, receipt: &Value, source: &Value, seen: &[String]) -> Value {
    guarded(operation, receipt, source, "dismiss", seen)
}

/// A key that carries only the dialog block it was read from: `dismiss`, `back` or `next`.
fn guarded(operation: u32, receipt: &Value, source: &Value, kind: &str, seen: &[String]) -> Value {
    json!({"kind":"input","receipt":receipt,"source":source,"operation":operation,
        "input":{"kind":kind,"seen":seen}})
}

#[tokio::test]
#[ignore = "requires owned OpenSSH and tmux 3.4+; fresh-capture pick acceptance"]
async fn real_tmux_pick_is_delivered_only_to_the_dialog_it_was_read_from() {
    for case in [
        "answers",
        "dismiss",
        "pages",
        "twice",
        "replaced",
        "race",
        "overflow",
        "opencode",
        "grok",
        "copy",
        "copy-past-newer-client",
        "kimi",
    ] {
        eprintln!("owned pick case: {case}");
        timeout(Duration::from_secs(40), probe(case))
            .await
            .expect("bounded pick fixture");
    }
}

/// Kimi Code reports nothing about its box, so only the program the pane runs stands between its draft and a shell it left behind.
#[tokio::test]
#[ignore = "requires owned OpenSSH and tmux 3.4+; Kimi Code draft writes reach only a pane that runs kimi"]
async fn real_tmux_kimi_draft_is_written_only_to_a_pane_that_runs_kimi() {
    // 2.11.0 and later run as `kimi-code`.
    for program in ["kimi", "kimi-code", "cat"] {
        let f = Fixture::new().await;
        let servers = NamedServers::chat_a(&f);
        let (stand_in, log) = (f.dir.path().join(program), f.dir.path().join("typed"));
        fs::copy("/bin/cat", &stand_in).unwrap();
        servers.recorded_pane(
            "80",
            "24",
            &format!(
                "stty raw -echo; printf '\\033[?2004hMODE_READY'; exec {} > {}",
                quote(stand_in.to_str().unwrap()),
                quote(log.to_str().unwrap())
            ),
        );
        ready(&servers, "MODE_READY").await;
        let (state, app, _access, lease) = chat_fixture_app(f.dir.path().join("kimi-config"));
        let parent = f.neutral(&state, &lease).await;
        let child = chat_fixture_attach(&app, &lease, &parent.session_id, "recorded").await;
        let source = json!({"agent":"kimi-code","path":"","view":"dialog","inlineImages":false});
        let bound = chat_fixture_bind(&app, &lease, &child, &source).await;
        let write = |operation: u32, input: Value| json!({"kind":"input","receipt":bound["receipt"],"source":source,"operation":operation,"input":input});
        let cleared = chat_fixture_call(
            &app,
            &lease,
            &child,
            write(1, json!({"kind":"clear_input","lines":1,"end":true})),
        )
        .await;
        if program != "cat" {
            cleared.unwrap();
            chat_fixture_call(
                &app,
                &lease,
                &child,
                write(2, json!({"kind":"insert","text":"edited prompt"})),
            )
            .await
            .unwrap();
            chat_fixture_bytes(&log, b"\x05\x15\x15\x15\x1b[200~edited prompt\x1b[201~").await;
        } else {
            assert!(cleared.unwrap_err().contains("tmux_chat_stale"));
            chat_fixture_bytes(&log, b"").await;
        }
    }
}

/// Waits until the dialog log holds `added` after what it held before.
async fn logs(log: &Path, expected: &mut Vec<String>, added: &[&str]) {
    expected.extend(added.iter().map(|line| (*line).to_owned()));
    assert_eq!(log_until(log, expected.len()).await, *expected);
}

/// Replaces the pane's program with `command` and waits until it has drawn a screen that holds `shows`.
async fn respawn(
    servers: &NamedServers<'_>,
    log: &Path,
    expected: &mut Vec<String>,
    command: String,
    shows: &str,
) {
    servers.direct("chat-a", &["respawn-pane", "-k", "-t", "%0", &command]);
    logs(log, expected, &["READY"]).await;
    ready(servers, shows).await;
}

/// A control client attached now, after the terminal's last key and the app's own binding: the newest tmux knows.
async fn newer_client(servers: &NamedServers<'_>) -> Process {
    let client = Process(
        servers
            .command("chat-a")
            .args(["-C", "attach-session", "-t", "recorded"])
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::null())
            .spawn()
            .unwrap(),
    );
    let pid = client.0.id().to_string();
    timeout(Duration::from_secs(5), async {
        while !servers
            .direct("chat-a", &["list-clients", "-F", "#{client_pid}"])
            .lines()
            .any(|line| line == pid)
        {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("the newer control client attaches");
    client
}

async fn probe(case: &str) {
    let f = Fixture::new().await;
    let servers = NamedServers::chat_a(&f);
    let (script, screen, log) = (
        f.dir.path().join("dialog.sh"),
        f.dir.path().join("screen.txt"),
        f.dir.path().join("dialog.log"),
    );
    fs::write(&script, DIALOG).unwrap();
    let recorded = match case {
        "overflow" => ASYNC_TEXT,
        "opencode" => opencode_panel(),
        "grok" => QUESTION,
        "copy" | "copy-past-newer-client" => STATUS,
        "kimi" => KIMI,
        _ => APPROVAL,
    };
    fs::write(&screen, recorded).unwrap();
    // Kimi Code is told apart by the program its pane runs, so its stand-in runs under the name 2.11.0 and later give it.
    let kimi = f.dir.path().join("kimi-code");
    std::os::unix::fs::symlink("/bin/bash", &kimi).unwrap();
    let shell = if case == "kimi" {
        quote(kimi.to_str().unwrap())
    } else {
        "bash".into()
    };
    let start = |copies: usize, screen: &Path| {
        format!(
            "exec {shell} {} {} {} {copies}",
            quote(script.to_str().unwrap()),
            quote(screen.to_str().unwrap()),
            quote(log.to_str().unwrap())
        )
    };
    // The window is 100 columns wide, as the corpus was captured, so no row of the dialog wraps.
    assert_eq!(
        servers.direct(
            "chat-a",
            &[
                "new-session",
                "-d",
                "-x",
                "100",
                "-y",
                "40",
                "-s",
                "recorded",
                "-P",
                "-F",
                "#{pane_id}",
                &start(if case == "twice" { 2 } else { 1 }, &screen)
            ]
        ),
        "%0"
    );
    assert_eq!(log_until(&log, 1).await, ["READY"]);
    let (state, app, _access, lease) = chat_fixture_app(f.dir.path().join("pick-config"));
    let parent = f.neutral(&state, &lease).await;
    // The client is as large as the window the dialog was recorded in (100 columns; tmux keeps one row for its status line), so no row wraps or scrolls away.
    let output = Arc::new(std::sync::Mutex::new(Vec::<u8>::new()));
    let seen_output = output.clone();
    let child = attach_tmux(
        lease.clone(),
        app.state(),
        parent.session_id.clone(),
        Some("chat-a".into()),
        "recorded".into(),
        100,
        40,
        Channel::new(move |body| {
            if let tauri::ipc::InvokeResponseBody::Json(json) = body {
                let event: Value = serde_json::from_str(&json).unwrap();
                if let Some(data) = event["data"].as_array() {
                    seen_output.lock().unwrap().extend(
                        data.iter()
                            .filter_map(|byte| byte.as_u64())
                            .map(|b| b as u8),
                    );
                }
            }
            Ok(())
        }),
    )
    .await
    .unwrap()
    .into_inner()
    .unwrap()
    .session_id;
    chat_fixture_adopt(&app, &lease, &child).await;
    assert_eq!(
        servers.direct(
            "chat-a",
            &[
                "display-message",
                "-p",
                "-t",
                "%0",
                "#{pane_width}x#{pane_height}"
            ]
        ),
        "100x39"
    );
    let source = if case == "opencode" {
        json!({"agent":"opencode","path":"/owned/opencode.db","transcriptSessionId":"ses_owned","view":"conversation","inlineImages":false})
    } else if case == "kimi" {
        json!({"agent":"kimi-code","path":"","view":"dialog","inlineImages":false})
    } else {
        let agent = if case == "grok" { "grok-acp" } else { "codex" };
        json!({"agent":agent,"path":"/owned/rollout.jsonl","view":"conversation","inlineImages":false})
    };
    let bound = chat_fixture_bind(&app, &lease, &child, &source).await;
    let receipt = bound["receipt"].clone();

    let call = |action: Value| chat_fixture_call(&app, &lease, &child, action);
    // What the dialog log holds after a refusal: nothing but what was there before.
    let settled = |expected: Vec<String>| {
        let log = log.clone();
        async move {
            tokio::time::sleep(Duration::from_millis(300)).await;
            assert_eq!(
                lines(&log),
                expected,
                "a refused pick reaches the pane nowhere"
            );
        }
    };
    let refused = |error: Probe<Value>, kind: &str| {
        let error = error.expect_err("the pick must be refused");
        assert!(error.contains(kind), "{error}");
    };
    match case {
        // The card read the real approval prompt: the move reaches the pane, the screen is read back, and only then does Enter.
        "answers" => {
            let moved = call(pick(
                1,
                &receipt,
                &source,
                1,
                false,
                &dialog_rows(APPROVAL, 1),
            ))
            .await
            .unwrap();
            assert_eq!(
                (moved["kind"].as_str(), moved["nextOperation"].as_u64()),
                (Some("delivered"), Some(2))
            );
            assert_eq!(log_until(&log, 2).await, ["READY", "DOWN 2"]);
            ready(&servers, "› 2. Yes, and don't ask again").await;
            call(pick(
                2,
                &receipt,
                &source,
                0,
                true,
                &dialog_rows(APPROVAL, 2),
            ))
            .await
            .unwrap();
            assert_eq!(log_until(&log, 3).await, ["READY", "DOWN 2", "CHOSE 2"]);
            // The dialog is closed now: the card it was read from answers nothing.
            refused(
                call(pick(
                    3,
                    &receipt,
                    &source,
                    0,
                    true,
                    &dialog_rows(APPROVAL, 2),
                ))
                .await,
                "tmux_chat_screen",
            );
            settled(vec!["READY".into(), "DOWN 2".into(), "CHOSE 2".into()]).await;
            refused(
                call(dismiss(3, &receipt, &source, &dialog_rows(APPROVAL, 2))).await,
                "tmux_chat_screen",
            );
            settled(vec!["READY".into(), "DOWN 2".into(), "CHOSE 2".into()]).await;
        }
        "dismiss" => {
            let result = call(dismiss(1, &receipt, &source, &dialog_rows(APPROVAL, 1)))
                .await
                .unwrap();
            assert_eq!(result["nextOperation"], 2);
            assert_eq!(log_until(&log, 2).await, ["READY", "ESC"]);
        }
        // The page keys are guarded like a pick: Left and Right reach the dialog the card was read from, and not one that has been closed.
        "pages" => {
            let seen = dialog_rows(APPROVAL, 1);
            for (operation, kind) in [(1, "back"), (2, "next")] {
                let result = call(guarded(operation, &receipt, &source, kind, &seen))
                    .await
                    .unwrap();
                assert_eq!(result["nextOperation"], operation + 1);
            }
            assert_eq!(log_until(&log, 3).await, ["READY", "LEFT", "RIGHT"]);
            call(pick(3, &receipt, &source, 0, true, &seen))
                .await
                .unwrap();
            assert_eq!(
                log_until(&log, 4).await,
                ["READY", "LEFT", "RIGHT", "CHOSE 1"]
            );
            refused(
                call(guarded(4, &receipt, &source, "back", &seen)).await,
                "tmux_chat_screen",
            );
            settled(vec![
                "READY".into(),
                "LEFT".into(),
                "RIGHT".into(),
                "CHOSE 1".into(),
            ])
            .await;
        }
        // Two prompts that match the card are not one request: nothing is sent, and the destination still stands.
        "twice" => {
            refused(
                call(pick(
                    1,
                    &receipt,
                    &source,
                    1,
                    false,
                    &dialog_rows(APPROVAL, 1),
                ))
                .await,
                "tmux_chat_screen",
            );
            settled(vec!["READY".into()]).await;
            refused(
                call(dismiss(1, &receipt, &source, &dialog_rows(APPROVAL, 1))).await,
                "tmux_chat_screen",
            );
            settled(vec!["READY".into()]).await;
            let stop = call(json!({"kind":"input","receipt":receipt,"source":source,"operation":1,"input":{"kind":"request_stop"}})).await.unwrap();
            assert_eq!(stop["nextOperation"], 2);
            assert_eq!(log_until(&log, 2).await, ["READY", "ESC"]);
        }
        // A pane whose process was replaced, with another command in the same prompt, is not the prompt the card showed.
        "replaced" => {
            let other = f.dir.path().join("other-screen.txt");
            fs::write(&other, APPROVAL.replace("touch note.txt", "rm -rf build")).unwrap();
            servers.direct(
                "chat-a",
                &["respawn-pane", "-k", "-t", "%0", &start(1, &other)],
            );
            assert_eq!(log_until(&log, 2).await, ["READY", "READY"]);
            refused(
                call(pick(
                    1,
                    &receipt,
                    &source,
                    1,
                    false,
                    &dialog_rows(APPROVAL, 1),
                ))
                .await,
                "tmux_chat_screen",
            );
            settled(vec!["READY".into(), "READY".into()]).await;
            // The pane itself gone (another window takes over): the destination is no longer the one confirmed.
            servers.direct(
                "chat-a",
                &["new-window", "-d", "-t", "recorded", &start(1, &screen)],
            );
            assert_eq!(log_until(&log, 3).await, ["READY", "READY", "READY"]);
            servers.direct("chat-a", &["kill-pane", "-t", "%0"]);
            refused(
                call(pick(
                    1,
                    &receipt,
                    &source,
                    1,
                    false,
                    &dialog_rows(APPROVAL, 1),
                ))
                .await,
                "tmux_chat_stale",
            );
            settled(vec!["READY".into(), "READY".into(), "READY".into()]).await;
        }
        // The prompt was answered at the terminal first: the card's pick, which arrives after, sends no key at all.
        "race" => {
            servers.direct("chat-a", &["send-keys", "-t", "%0", "Down", "Enter"]);
            assert_eq!(log_until(&log, 3).await, ["READY", "DOWN 2", "CHOSE 2"]);
            ready(&servers, "You chose option 2").await;
            refused(
                call(pick(
                    1,
                    &receipt,
                    &source,
                    1,
                    false,
                    &dialog_rows(APPROVAL, 1),
                ))
                .await,
                "tmux_chat_screen",
            );
            settled(vec!["READY".into(), "DOWN 2".into(), "CHOSE 2".into()]).await;
        }
        // A follow-up answer that would wrap in this 100-column pane could never be read back and
        // submitted, so not one character of it is typed; the destination still takes a short one.
        "overflow" => {
            let seen: Vec<String> = ASYNC_TEXT.lines().map(str::to_owned).collect();
            let answer = |text: String| {
                json!({"kind":"input","receipt":&receipt,"source":&source,"operation":1,
                    "input":{"kind":"type_async_question","text":text,"seen":&seen}})
            };
            refused(call(answer("a".repeat(96))).await, "tmux_chat_screen");
            settled(vec!["READY".into()]).await;
            let typed = call(answer("a".repeat(95))).await.unwrap();
            assert_eq!(typed["nextOperation"], 2);
        }
        // The recorded OpenCode prompt: its three buttons sit side by side, so the card moves with Right. One case covers two
        // matching prompts, a replaced command, an answer at the terminal first, and then the answer itself.
        "opencode" => {
            let seen = opencode_rows();
            let across = |operation: u32, rows: i32, enter: bool| {
                call(
                    json!({"kind":"input","receipt":&receipt,"source":&source,"operation":operation,
                    "input":{"kind":"pick","rows":rows,"enter":enter,"across":true,"seen":&seen}}),
                )
            };
            let mut expected = vec!["READY".to_owned()];

            // Two matching prompts, then another command in the same prompt: neither is the request the card showed.
            let other = f.dir.path().join("other-screen.txt");
            fs::write(&other, recorded.replace("touch hello.txt", "rm -rf build")).unwrap();
            for (command, shows) in [
                (start(2, &screen), "Permission required"),
                (start(1, &other), "rm -rf build"),
            ] {
                respawn(&servers, &log, &mut expected, command, shows).await;
                refused(across(1, 2, false).await, "tmux_chat_screen");
                settled(expected.clone()).await;
            }

            respawn(
                &servers,
                &log,
                &mut expected,
                start(1, &screen),
                "Permission required",
            )
            .await;
            servers.direct("chat-a", &["send-keys", "-t", "%0", "Enter"]);
            logs(&log, &mut expected, &["CHOSE 1"]).await;
            ready(&servers, "You chose option 1").await;
            refused(across(1, 2, false).await, "tmux_chat_screen");
            settled(expected.clone()).await;

            respawn(
                &servers,
                &log,
                &mut expected,
                start(1, &screen),
                "touch hello.txt",
            )
            .await;
            assert_eq!(across(1, 2, false).await.unwrap()["nextOperation"], 2);
            logs(&log, &mut expected, &["RIGHT", "RIGHT"]).await;
            across(2, 0, true).await.unwrap();
            logs(&log, &mut expected, &["CHOSE 1"]).await;
            ready(&servers, "You chose option 1").await;
            refused(across(3, 0, true).await, "tmux_chat_screen");
            settled(expected).await;
        }
        // The recorded Grok Build question: its rows name no highlight, so the same block guards the move and the Enter.
        "grok" => {
            let seen = question_rows();
            let moved = call(pick(1, &receipt, &source, 1, false, &seen))
                .await
                .unwrap();
            assert_eq!(moved["nextOperation"], 2);
            assert_eq!(log_until(&log, 2).await, ["READY", "DOWN 2"]);
            ready(&servers, "Type your answer here").await;
            call(pick(2, &receipt, &source, 0, true, &seen))
                .await
                .unwrap();
            assert_eq!(log_until(&log, 3).await, ["READY", "DOWN 2", "CHOSE 2"]);
            ready(&servers, "You chose option 2").await;
            refused(
                call(pick(3, &receipt, &source, 0, true, &seen)).await,
                "tmux_chat_screen",
            );
            settled(vec!["READY".into(), "DOWN 2".into(), "CHOSE 2".into()]).await;
        }
        // The recorded Kimi Code approval, on a dialog-only input: it answers only while the pane runs Kimi Code, under the
        // new process name, and the same name opens `/undo` through the atomic guard.
        "kimi" => {
            let mut expected = vec!["READY".to_owned()];
            let other = format!(
                "exec bash {} {} {} 1",
                quote(script.to_str().unwrap()),
                quote(screen.to_str().unwrap()),
                quote(log.to_str().unwrap())
            );
            respawn(&servers, &log, &mut expected, other, "Run this command?").await;
            refused(
                call(pick(1, &receipt, &source, 1, false, &kimi_rows(1))).await,
                "tmux_chat_screen",
            );
            settled(expected.clone()).await;

            respawn(
                &servers,
                &log,
                &mut expected,
                start(1, &screen),
                "Run this command?",
            )
            .await;
            call(pick(1, &receipt, &source, 1, false, &kimi_rows(1)))
                .await
                .unwrap();
            logs(&log, &mut expected, &["DOWN 2"]).await;
            ready(&servers, "▶ 2. Approve for this session").await;
            call(pick(2, &receipt, &source, 0, true, &kimi_rows(2)))
                .await
                .unwrap();
            logs(&log, &mut expected, &["CHOSE 2"]).await;
            ready(&servers, "You chose option 2").await;
            refused(
                call(pick(3, &receipt, &source, 0, true, &kimi_rows(2))).await,
                "tmux_chat_screen",
            );
            settled(expected.clone()).await;

            let idle = f.dir.path().join("idle.txt");
            fs::write(&idle, KIMI_IDLE).unwrap();
            respawn(&servers, &log, &mut expected, start(1, &idle), "│ >").await;
            let rows: Vec<&str> = KIMI_IDLE.lines().map(str::trim_end).collect();
            let top = rows.iter().rposition(|row| row.contains('╭')).unwrap();
            let bottom = rows.iter().rposition(|row| row.contains('╯')).unwrap();
            call(
                json!({"kind":"input","receipt":&receipt,"source":&source,"operation":3,
                "input":{"kind":"rewind","key":"kimi_open","seen":&rows[top..=bottom]}}),
            )
            .await
            .unwrap();
            logs(&log, &mut expected, &["CHOSE 1"]).await;
        }
        // Copy all is one `c` to the panel the card was read from; the app's own terminal receives its OSC 52 write, once,
        // whether it or a control client that attached later was the newest when Codex copied.
        "copy" | "copy-past-newer-client" => {
            let _newer = match case {
                "copy" => None,
                _ => Some(newer_client(&servers).await),
            };
            let seen: Vec<String> = STATUS.lines().map(str::to_owned).collect();
            let copy = |operation| guarded(operation, &receipt, &source, "copy_status", &seen);
            let frames = || {
                output
                    .lock()
                    .unwrap()
                    .windows(5)
                    .filter(|bytes| *bytes == b"\x1b]52;")
                    .count()
            };
            let result = call(copy(1)).await.unwrap();
            assert_eq!(result["nextOperation"], 2);
            assert_eq!(log_until(&log, 2).await, ["READY", "COPY"]);
            timeout(Duration::from_secs(10), async {
                while frames() == 0 {
                    tokio::time::sleep(Duration::from_millis(50)).await;
                }
            })
            .await
            .expect("the copy reaches the attached terminal");
            // The panel now shows the copy result, so the rows the card read before the copy send nothing.
            ready(&servers, "Sent Whole status").await;
            refused(call(copy(2)).await, "tmux_chat_screen");
            settled(vec!["READY".into(), "COPY".into()]).await;
            assert_eq!(frames(), 1, "one clipboard write per Copy all");
        }
        _ => unreachable!(),
    }
}
