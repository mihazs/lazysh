//! Synthetic editor in an owned real SSH/tmux pane. No account or provider.
use super::*;
use serde_json::json;

#[tokio::test]
#[ignore = "requires owned OpenSSH, tmux and Python 3"]
async fn real_tmux_mirrored_submit_reads_logical_end_before_enter() {
    for (actual, draft, frame, expected) in [
        ("owned mirror", "owned mirror", None, b"\x05\r".as_slice()),
        ("owned mirror ", "owned mirror", None, b"\x05".as_slice()),
        ("changed draft", "owned mirror", None, b"".as_slice()),
        (
            "first answer\nsecond answer",
            "first answer\nsecond answer",
            None,
            b"\x05\x01\x1b[A\x05\x01\x1b[B\x05\r".as_slice(),
        ),
        (
            "first answer \nsecond answer",
            "first answer\nsecond answer",
            None,
            b"\x05\x01\x1b[A\x05".as_slice(),
        ),
        // A hard break shown as if it were a soft wrap must not be sent.
        (
            "first answer\nsecond answer",
            "first answer second answer",
            Some("first answer\nsecond answer"),
            b"\x05\x01".as_slice(),
        ),
    ] {
        timeout(
            Duration::from_secs(40),
            probe(actual, draft, frame.unwrap_or(draft), expected),
        )
        .await
        .expect("bounded mirrored submission fixture");
    }
}

struct Editor {
    app: tauri::App<tauri::test::MockRuntime>,
    _access: AccessState,
    lease: AccessLease,
    child: String,
    log: std::path::PathBuf,
    source: serde_json::Value,
}
impl Editor {
    async fn call(
        &self,
        receipt: &serde_json::Value,
        operation: u32,
        input: serde_json::Value,
    ) -> Probe<serde_json::Value> {
        chat_fixture_call(&self.app,&self.lease,&self.child,json!({"kind":"input","receipt":receipt,"source":self.source,"operation":operation,"input":input})).await
    }
    async fn bind(&self) -> serde_json::Value {
        chat_fixture_bind(&self.app, &self.lease, &self.child, &self.source).await["receipt"]
            .clone()
    }
}
async fn start_editor(
    f: &Fixture,
    servers: &NamedServers<'_>,
    text: &str,
    profile: &str,
    bracketed: bool,
) -> Editor {
    let script = f.dir.path().join("editor.py");
    let program = f.dir.path().join(profile);
    let log = f.dir.path().join("input");
    fs::write(&script, include_str!("tmux_mirrored_prompt.py")).unwrap();
    std::os::unix::fs::symlink("/usr/bin/python3", &program).unwrap();
    let launch = format!(
        "exec {} {} {} {} {} {}",
        quote(program.to_str().unwrap()),
        quote(script.to_str().unwrap()),
        quote(text),
        quote(log.to_str().unwrap()),
        quote(profile),
        u8::from(bracketed)
    );
    assert_eq!(
        servers.direct(
            "chat-a",
            &[
                "new-session",
                "-d",
                "-x",
                "80",
                "-y",
                "24",
                "-s",
                "recorded",
                "-P",
                "-F",
                "#{pane_id}",
                &launch
            ]
        ),
        "%0"
    );
    timeout(BOUND, async {
        while !log.exists() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    let (state, app, _access, lease) = chat_fixture_app(f.dir.path().join("mirror-config"));
    let parent = f.neutral(&state, &lease).await;
    let child = chat_fixture_attach(&app, &lease, &parent.session_id, "recorded").await;
    let source = if profile == "opencode" {
        json!({"agent":profile,"path":"/owned/opencode.db","view":"conversation","inlineImages":false,"transcriptSessionId":"ses_owned_stream"})
    } else {
        json!({"agent":profile,"path":"/owned/mirror.jsonl","view":"conversation","inlineImages":false})
    };
    Editor {
        app,
        _access,
        lease,
        child,
        log,
        source,
    }
}

async fn probe(actual: &str, draft: &str, frame: &str, expected: &[u8]) {
    let f = Fixture::new().await;
    let servers = NamedServers::chat_a(&f);
    let editor = start_editor(&f, &servers, actual, "claude", true).await;
    let meta = servers.direct(
        "chat-a",
        &[
            "display-message",
            "-p",
            "-t",
            "%0",
            "#{pane_current_command}|#{cursor_flag}|#{cursor_x}|#{cursor_y}|#{pane_width}",
        ],
    );
    assert_eq!(
        meta,
        format!("claude|0|7|{}|80", 1 + actual.lines().count())
    );
    let receipt = editor.bind().await;
    let rule = "─".repeat(80);
    let seen = std::iter::once(rule.clone())
        .chain(
            frame
                .lines()
                .enumerate()
                .map(|(index, line)| format!("{}{}", if index == 0 { "❯ " } else { "  " }, line)),
        )
        .chain([rule, "  ⏸ manual mode on".into()])
        .collect::<Vec<_>>();
    let reply = editor
        .call(
            &receipt,
            1,
            json!({"kind":"submit_mirrored_prompt","text":draft,"seen":seen}),
        )
        .await;
    if expected.ends_with(b"\r") {
        assert_eq!(reply.unwrap()["nextOperation"], 2);
    } else {
        assert!(reply.unwrap_err().contains("tmux_chat_screen"));
    }
    chat_fixture_bytes(&editor.log, expected).await;
    // No actor retry can add more bytes after a refusal.
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(fs::read(&editor.log).unwrap(), expected);
}

#[tokio::test]
#[ignore = "requires owned OpenSSH, tmux and Python 3"]
async fn real_tmux_claude_discard_steps_never_send_or_clear_changed_editor() {
    for (text, expected, rejected) in [
        (
            "clear:alpha\nbeta",
            b"\x05\x15\x05\x15\x05\x15".as_slice(),
            false,
        ),
        (
            "clear:[Pasted text #1 +9 lines]",
            b"\x05\x15".as_slice(),
            false,
        ),
        ("clear:change:alpha", b"\x05".as_slice(), true),
    ] {
        let f = Fixture::new().await;
        let servers = NamedServers::chat_a(&f);
        let editor = start_editor(&f, &servers, text, "claude", true).await;
        let receipt = editor.bind().await;
        let rule = "─".repeat(80);
        let mut operation = 1;
        for _ in 0..4 {
            let pane = servers.direct("chat-a", &["capture-pane", "-p", "-t", "%0"]);
            let rows = pane.lines().map(str::trim_end).collect::<Vec<_>>();
            let rules = rows
                .iter()
                .enumerate()
                .filter(|(_, row)| **row == rule)
                .map(|(at, _)| at)
                .collect::<Vec<_>>();
            let [top, bottom] = rules.as_slice() else {
                panic!("expected normal editor: {pane}");
            };
            let seen = rows[*top..=*bottom + 1].to_vec();
            if seen == [rule.as_str(), "❯", rule.as_str(), "  ⏸ manual mode on"] {
                break;
            }
            let reply = editor
                .call(
                    &receipt,
                    operation,
                    json!({"kind":"discard_claude_input_step","seen":seen}),
                )
                .await;
            if rejected {
                assert!(reply.is_err());
                break;
            }
            operation += 1;
            assert_eq!(reply.unwrap()["nextOperation"], operation);
        }
        chat_fixture_bytes(&editor.log, expected).await;
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!(fs::read(&editor.log).unwrap(), expected);
    }
}

#[tokio::test]
#[ignore = "requires owned OpenSSH, tmux and Python 3"]
async fn real_tmux_streams_one_large_prompt_and_cleans_refused_or_cancelled_stages() {
    for (profile, repeat, case) in [
        ("claude", 18, "submit"),
        ("codex", 270, "submit"),
        ("claude", 1, "changed"),
        ("codex", 1, "cancel"),
        ("claude", 1, "target"),
        ("codex", 1, "release"),
        ("claude", 1, "replay"),
        ("claude", 1, "unsealed"),
        ("codex", 1, "unbracketed"),
        ("claude", 1, "mode_changed"),
    ] {
        timeout(Duration::from_secs(90), stream_probe(profile, repeat, case))
            .await
            .expect("bounded streaming fixture");
    }
}
#[tokio::test]
#[ignore = "requires owned OpenSSH, tmux 3.8+ and Python 3"]
async fn real_tmux_opencode_stream_proves_paste_separator_before_one_enter() {
    for (repeat, case, single_line) in [
        (3000, "delivered", false),
        (43875, "delivered", false),
        (14750, "delivered", true),
        (230000, "delivered", true),
        (3000, "wrong-marker", false),
        (3000, "separator-stuck", false),
        (3000, "changed", false),
        (3000, "leading-boundary", false),
        (3000, "trailing-boundary", false),
    ] {
        timeout(Duration::from_secs(90), async {
            let f = Fixture::new().await;
            let servers = NamedServers::chat_a(&f);
            let editor = start_editor(&f, &servers, case, "opencode", true).await;
            assert!(expect_streaming_mode(&servers, true));
            let receipt = editor.bind().await;
            let mut text = if single_line {
                "界α".repeat(repeat)
            } else {
                "synthetic αβγ δ delta\n"
                    .repeat(repeat)
                    .trim_end()
                    .to_owned()
            };
            let boundary = case.ends_with("-boundary");
            if case == "leading-boundary" {
                text.insert_str(0, " \n\t");
            } else if case == "trailing-boundary" {
                text.push_str("\n\t ");
            }
            assert!(text.len() > 64 * 1024);
            let operation = stage_owned_text(&editor, &receipt, &text, true).await;
            assert_eq!(fs::read(&editor.log).unwrap(), b"");
            let capture = servers.direct("chat-a", &["capture-pane", "-p", "-t", "%0"]);
            let rows = capture
                .lines()
                .map(|row| row.trim_end().to_owned())
                .collect::<Vec<_>>();
            let bottom = rows
                .iter()
                .rposition(|row| row.starts_with("  ╹▀"))
                .unwrap();
            let mut seen = rows[bottom - 4..bottom + 2].to_vec();
            seen[1] = "  ┃".into(); // publish the earlier empty block even if the pane changed.
            let result = editor
                .call(
                    &receipt,
                    operation,
                    json!({"kind":"commit_prompt","seen":seen}),
                )
                .await;
            let mut expected = Vec::new();
            if boundary {
                expected.push(5); // logical End only, no paste or submit.
            } else if case != "changed" {
                expected.extend_from_slice(b"\x05\x1b[200~");
                expected.extend_from_slice(text.as_bytes());
                expected.extend_from_slice(b"\x1b[201~");
                if case != "wrong-marker" {
                    expected.push(127);
                }
                if case == "delivered" {
                    expected.push(13);
                }
            }
            if case == "delivered" {
                use sha2::{Digest, Sha256};
                assert_eq!(
                    result.unwrap_or_else(|error| panic!(
                        "{case} lines={single_line} repeat={repeat}: {error}"
                    ))["promptSha256"],
                    format!("{:x}", Sha256::digest(text.as_bytes()))
                );
            } else {
                let error = result.unwrap_err();
                assert!(
                    error.contains(if case == "changed" {
                        "tmux_chat_screen"
                    } else if boundary {
                        "tmux_chat_stream_unavailable"
                    } else {
                        "tmux_chat_uncertain"
                    }),
                    "{case}: {error}"
                );
                if case != "changed" && !boundary {
                    assert!(editor
                        .call(
                            &receipt,
                            operation,
                            json!({"kind":"commit_prompt","seen":seen})
                        )
                        .await
                        .is_err());
                }
            }
            chat_fixture_bytes(&editor.log, &expected).await;
            tokio::time::sleep(Duration::from_millis(100)).await;
            assert_eq!(fs::read(&editor.log).unwrap(), expected, "{case}");
            assert!(servers
                .direct("chat-a", &["list-buffers", "-F", "#{buffer_name}"])
                .is_empty());
        })
        .await
        .expect("bounded owned OpenCode streaming fixture");
    }
}

fn expect_streaming_mode(servers: &NamedServers<'_>, editor_mode: bool) -> bool {
    let enabled = servers.direct(
        "chat-a",
        &["display-message", "-p", "-t", "%0", "#{bracket_paste_flag}"],
    ) == "1";
    if let Ok(expected) = std::env::var("LAZYSH_EXPECT_STREAM_CAPABILITY") {
        assert_eq!(enabled, expected == "1" && editor_mode);
    }
    enabled
}
async fn stage_owned_text(
    editor: &Editor,
    receipt: &serde_json::Value,
    text: &str,
    seal: bool,
) -> u32 {
    let mut offset = 0;
    let mut operation = 1_u32;
    while offset < text.len() {
        let mut end = (offset + 4096).min(text.len());
        while !text.is_char_boundary(end) {
            end -= 1;
        }
        let reply = editor
            .call(
                receipt,
                operation,
                json!({"kind":"stage_prompt","text":&text[offset..end],"start":offset==0,"last":end==text.len()&&seal}),
            )
            .await
            .unwrap();
        operation += 1;
        assert_eq!(reply["nextOperation"], operation);
        if end == text.len() && seal {
            use sha2::{Digest, Sha256};
            assert_eq!(
                reply["stagedSha256"],
                format!("{:x}", Sha256::digest(text.as_bytes()))
            );
        } else {
            assert!(reply.get("stagedSha256").is_none());
        }
        offset = end;
    }
    operation
}

async fn stream_probe(profile: &str, repeat: usize, case: &str) {
    let f = Fixture::new().await;
    let servers = NamedServers::chat_a(&f);
    let editor = start_editor(
        &f,
        &servers,
        if case == "changed" {
            "changed draft"
        } else {
            ""
        },
        profile,
        case != "unbracketed",
    )
    .await;
    let receipt = editor.bind().await;
    let text = format!("{}🌱\n界\t", "x".repeat(4095)).repeat(repeat);
    let flag = expect_streaming_mode(&servers, case != "unbracketed");
    if !flag {
        // Older tmux cannot report the mode: refuse before staging (and before any editor key).
        let rejected = editor
            .call(
                &receipt,
                1,
                json!({"kind":"stage_prompt","text":"owned prompt","start":true,"last":true}),
            )
            .await;
        assert!(rejected
            .unwrap_err()
            .contains("tmux_chat_stream_unavailable"));
        assert_eq!(fs::read(&editor.log).unwrap(), b"");
        assert!(servers
            .direct("chat-a", &["list-buffers", "-F", "#{buffer_name}"])
            .is_empty());
        return;
    }
    let operation = stage_owned_text(&editor, &receipt, &text, case != "unsealed").await;
    assert_eq!(fs::read(&editor.log).unwrap(), b"");
    let buffers = || servers.direct("chat-a", &["list-buffers", "-F", "#{buffer_name}"]);
    assert!(buffers().starts_with("lazysh-"));
    if case == "unsealed" {
        let rule = "─".repeat(80);
        assert!(editor
            .call(
                &receipt,
                operation,
                json!({"kind":"commit_prompt","seen":[rule,"❯",rule,"  ⏸ manual mode on"]})
            )
            .await
            .unwrap_err()
            .contains("tmux_chat_stale"));
        editor
            .call(&receipt, operation, json!({"kind":"cancel_prompt"}))
            .await
            .unwrap();
    } else if case == "cancel" {
        assert!(editor
            .call(
                &receipt,
                operation,
                json!({"kind":"send","text":"interleaved"})
            )
            .await
            .unwrap_err()
            .contains("tmux_chat_stale"));
        assert!(editor
            .call(
                &receipt,
                operation,
                json!({"kind":"stage_prompt","text":"extra","start":false,"last":false})
            )
            .await
            .unwrap_err()
            .contains("tmux_chat_stale"));
        let reply = editor
            .call(&receipt, operation, json!({"kind":"cancel_prompt"}))
            .await
            .unwrap();
        assert_eq!(reply["nextOperation"], operation + 1);
    } else if case == "release" {
        chat_fixture_call(
            &editor.app,
            &editor.lease,
            &editor.child,
            json!({"kind":"release","receipt":receipt}),
        )
        .await
        .unwrap();
    } else if case == "replay" {
        assert!(editor
            .call(
                &receipt,
                operation - 1,
                json!({"kind":"stage_prompt","text":"replay","start":false,"last":false})
            )
            .await
            .unwrap_err()
            .contains("tmux_chat_stale"));
    } else {
        let rule = "─".repeat(80);
        let seen = if profile == "claude" {
            vec![rule.clone(), "❯".into(), rule, "  ⏸ manual mode on".into()]
        } else {
            vec![
                rule.clone(),
                "› Ask Codex to do anything".into(),
                rule,
                "  gpt-5.4 default · /owned".into(),
                "  ← for agents · ? for shortcuts".into(),
            ]
        };
        if case == "target" {
            servers.direct(
                "chat-a",
                &["new-window", "-d", "-t", "recorded", "sleep 30"],
            );
            servers.direct("chat-a", &["select-window", "-t", "recorded:1"]);
        }
        if case == "mode_changed" {
            let pid = servers.direct(
                "chat-a",
                &["display-message", "-p", "-t", "%0", "#{pane_pid}"],
            );
            // This PID belongs to the Python editor just created inside this owned server.
            assert!(pid.parse::<u32>().is_ok_and(|pid| pid > 1));
            assert!(std::process::Command::new("kill")
                .args(["-USR1", &pid])
                .status()
                .unwrap()
                .success());
            timeout(BOUND, async {
                while servers.direct(
                    "chat-a",
                    &["display-message", "-p", "-t", "%0", "#{bracket_paste_flag}"],
                ) != "0"
                {
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            })
            .await
            .unwrap();
        }
        let reply = editor
            .call(
                &receipt,
                operation,
                json!({"kind":"commit_prompt","seen":seen}),
            )
            .await;
        if case == "target" {
            assert!(reply.unwrap_err().contains("tmux_chat_stale"));
        } else if case == "changed" {
            assert!(reply.unwrap_err().contains("tmux_chat_screen"));
        } else if case == "mode_changed" {
            assert!(reply.unwrap_err().contains("tmux_chat_stream_unavailable"));
        } else {
            let receipt = reply.unwrap();
            assert_eq!(receipt["nextOperation"], operation + 1);
            use sha2::{Digest, Sha256};
            assert_eq!(
                receipt["promptSha256"],
                format!("{:x}", Sha256::digest(text.as_bytes()))
            );
            let mut expected = b"\x05\x1b[200~".to_vec();
            expected.extend_from_slice(text.as_bytes());
            expected.extend_from_slice(b"\x1b[201~\r");
            chat_fixture_bytes(&editor.log, &expected).await;
            assert_eq!(fs::read(&editor.log).unwrap(), expected);
        }
    }
    if case != "submit" {
        assert_eq!(fs::read(&editor.log).unwrap(), b"");
    }
    assert!(buffers().is_empty());
}

#[tokio::test]
#[ignore = "requires owned OpenSSH, tmux and Python 3"]
async fn real_tmux_discard_current_rejected_codex_input_reads_before_each_key() {
    for (case, expected) in [
        ("normal", b"\x05\x15".as_slice()),
        ("literal", b"".as_slice()),
        ("changed-before", b"".as_slice()),
        ("changed-after-end", b"\x05".as_slice()),
        ("stuck", b"\x05\x15".as_slice()),
    ] {
        timeout(Duration::from_secs(40), discard_probe(case, expected))
            .await
            .expect("bounded recovery fixture");
    }
}

async fn discard_probe(case: &str, expected: &[u8]) {
    let f = Fixture::new().await;
    let servers = NamedServers::chat_a(&f);
    let editor = start_editor(&f, &servers, &format!("reject:{case}"), "codex", true).await;
    let receipt = editor.bind().await;
    let rule = "─".repeat(80);
    let mut seen = vec![
        "■ Message exceeds the maximum length of 1048576 characters (1106477 provided).".into(),
        rule.clone(),
        "› [Pasted Content 1106477 chars]".into(),
        rule,
        "  gpt-5.4 default · /owned".into(),
    ];
    let height = servers
        .direct(
            "chat-a",
            &["display-message", "-p", "-t", "%0", "#{pane_height}"],
        )
        .parse()
        .unwrap();
    seen.resize(height, String::new());
    if case == "changed-before" {
        seen[0] = "changed confirmation".into();
    }
    let input = json!({"kind":"discard_rejected_codex_input","seen":seen,"provided":1106477,"x":2,"y":2,"width":80});
    let reply = editor.call(&receipt, 1, input.clone()).await;
    if case == "normal" {
        assert_eq!(reply.unwrap()["nextOperation"], 2);
        assert!(editor.call(&receipt, 1, input).await.is_err());
    } else {
        assert!(reply.is_err(), "must not deliver on {case}");
    }
    chat_fixture_bytes(&editor.log, expected).await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(fs::read(&editor.log).unwrap(), expected, "{case}");
}
