//! Mirrored editor acceptance through owned SSH/tmux and an isolated Claude fixture.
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
    start_editor_as(f, servers, text, profile, bracketed, false).await
}
/// The editor creates its input log once it has drawn itself.
async fn editor_started(log: &std::path::Path) {
    timeout(BOUND, async {
        while !log.exists() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
}
/// `direct` starts the editor as the pane's own process (argv form, no shell), as `tmux new-window -- claude` does.
async fn start_editor_as(
    f: &Fixture,
    servers: &NamedServers<'_>,
    text: &str,
    profile: &str,
    bracketed: bool,
    direct: bool,
) -> Editor {
    let script = f.dir.path().join("editor.py");
    let program = f.dir.path().join(profile);
    let log = f.dir.path().join("input");
    fs::write(&script, include_str!("tmux_mirrored_prompt.py")).unwrap();
    std::os::unix::fs::symlink("/usr/bin/python3", &program).unwrap();
    let words = [
        program.to_str().unwrap(),
        script.to_str().unwrap(),
        text,
        log.to_str().unwrap(),
        profile,
        if bracketed { "1" } else { "0" },
    ];
    let launch = format!("exec {}", words.map(quote).join(" "));
    let mut command = vec![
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
    ];
    if direct {
        command.push("--");
        command.extend(words);
    } else {
        command.push(&launch);
    }
    assert_eq!(servers.direct("chat-a", &command), "%0");
    editor_started(&log).await;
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

#[tokio::test]
#[ignore = "requires owned OpenSSH, tmux and Python 3"]
async fn real_tmux_clipped_mirror_checks_hidden_rows_before_enter() {
    const UP: &[u8] = b"\x1b[A";
    const DOWN: &[u8] = b"\x1b[B";
    let draft = (0..10)
        .map(|row| format!("owned line {row}"))
        .collect::<Vec<_>>()
        .join("\n");
    let mut scan = UP.repeat(9);
    scan.extend(DOWN.repeat(9));
    let mut checked = scan.clone();
    checked.extend(b"\x05\x01");
    for _ in 0..9 {
        checked.extend(b"\x1b[A\x05\x01");
    }
    checked.extend(DOWN.repeat(9));
    checked.extend(b"\x05\r");
    timeout(
        Duration::from_secs(40),
        probe(&draft, &draft, &draft, &checked),
    )
    .await
    .unwrap();
    let changed = draft.replacen("owned line 0", "changed line", 1);
    timeout(
        Duration::from_secs(40),
        probe(&changed, &draft, &draft, &scan),
    )
    .await
    .unwrap();
}

#[cfg(target_os = "linux")]
#[tokio::test]
#[ignore = "requires owned OpenSSH, tmux, unshare and Claude Code 2.1.326"]
async fn real_tmux_clipped_mirror_submits_once_in_pinned_claude() {
    for (count, case) in [
        (12, PinnedCase::Exact),
        (12, PinnedCase::HiddenChange),
        (24, PinnedCase::Exact),
        (12, PinnedCase::CompetingEdit),
    ] {
        timeout(Duration::from_secs(40), pinned_claude(count, case))
            .await
            .expect("bounded pinned Claude fixture");
    }
}

#[cfg(target_os = "linux")]
#[derive(Clone, Copy, PartialEq, Eq)]
enum PinnedCase {
    Exact,
    HiddenChange,
    CompetingEdit,
}

#[cfg(target_os = "linux")]
async fn pinned_claude(count: usize, case: PinnedCase) {
    let f = Fixture::new().await;
    let servers = NamedServers::chat_a(&f);
    let home = f.dir.path().join("claude-home");
    let project = f.dir.path().join("project");
    fs::create_dir(&home).unwrap();
    fs::create_dir(&project).unwrap();
    let version = std::process::Command::new("/usr/bin/unshare")
        .args(["--user", "--map-root-user", "--net", "/usr/bin/env", "-i"])
        .arg(format!("HOME={}", home.display()))
        .args(["PATH=/usr/bin:/bin", "/usr/bin/claude", "--version"])
        .output()
        .unwrap();
    assert!(version.status.success());
    assert_eq!(
        String::from_utf8_lossy(&version.stdout).trim(),
        "2.1.326 (Claude Code)"
    );
    fs::write(
        home.join(".claude.json"),
        serde_json::to_vec(&json!({"hasCompletedOnboarding":true,"theme":"dark",
            "projects":{(project.to_str().unwrap()):{"hasTrustDialogAccepted":true,"hasCompletedProjectOnboarding":true}}})).unwrap(),
    ).unwrap();
    let launch = format!(
        "exec /usr/bin/unshare --user --map-root-user --net /usr/bin/env -i HOME={} PATH=/usr/bin:/bin TERM=xterm-256color LANG=C.UTF-8 ANTHROPIC_AUTH_TOKEN=fixture-only ANTHROPIC_BASE_URL=http://127.0.0.1:9 DISABLE_AUTOUPDATER=1 CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 /usr/bin/claude --permission-mode default",
        quote(home.to_str().unwrap())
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
                "-c",
                project.to_str().unwrap(),
                "-P",
                "-F",
                "#{pane_id}",
                &launch
            ]
        ),
        "%0"
    );
    let capture = || servers.direct("chat-a", &["capture-pane", "-p", "-t", "%0"]);
    timeout(Duration::from_secs(8), async {
        loop {
            if capture().contains('❯')
                && servers.direct(
                    "chat-a",
                    &[
                        "display-message",
                        "-p",
                        "-t",
                        "%0",
                        "#{pane_current_command}|#{bracket_paste_flag}",
                    ],
                ) == "claude|1"
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(30)).await;
        }
    })
    .await
    .expect("owned Claude finished onboarding");

    let rows = (0..count)
        .map(|row| format!("owned clipped line {row:02} evidence"))
        .collect::<Vec<_>>();
    let draft = rows.join("\n");
    let actual = if case == PinnedCase::HiddenChange {
        draft.replacen("line 00", "line A0", 1)
    } else {
        draft.clone()
    };
    let stride = rows[0].len() + 1;
    let mut from = 0;
    for end in (2..rows.len())
        .step_by(2)
        .map(|row| row * stride + 16)
        .chain([actual.len()])
    {
        servers.direct(
            "chat-a",
            &["set-buffer", "-b", "fixture", "--", &actual[from..end]],
        );
        servers.direct(
            "chat-a",
            &[
                "paste-buffer",
                "-p",
                "-r",
                "-d",
                "-b",
                "fixture",
                "-t",
                "%0",
            ],
        );
        let tail = actual[..end].rsplit('\n').next().unwrap();
        timeout(Duration::from_secs(3), async {
            while !capture().lines().any(|line| line.trim() == tail) {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("owned Claude rendered each paste");
        from = end;
    }
    let (state, app, _access, lease) = chat_fixture_app(f.dir.path().join("mirror-config"));
    let parent = f.neutral(&state, &lease).await;
    let child = chat_fixture_attach(&app, &lease, &parent.session_id, "recorded").await;
    let source = json!({"agent":"claude","path":"/owned/mirror.jsonl","view":"conversation","inlineImages":false});
    let bound = chat_fixture_bind(&app, &lease, &child, &source).await;
    // Attaching the guarded display can change the actual pane height by its status row.
    let screen = timeout(Duration::from_secs(3), async {
        loop {
            let current = capture();
            if current.lines().any(|line| line.starts_with("─── ↑ "))
                && current
                    .lines()
                    .any(|line| line.starts_with("  ⏸ manual mode on"))
            {
                tokio::time::sleep(Duration::from_millis(20)).await;
                if capture() == current {
                    break current;
                }
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("owned Claude redrew the attached clipped editor");
    let start = screen
        .lines()
        .position(|line| line.starts_with("─── ↑ "))
        .expect("owned draft was clipped");
    let seen = screen
        .lines()
        .skip(start)
        .take_while(|line| !line.trim().is_empty())
        .collect::<Vec<_>>();
    let action = json!({"kind":"input","receipt":bound["receipt"],"source":source,"operation":1,"input":{
        "kind":"submit_mirrored_prompt","text":draft,"seen":seen
    }});
    let request = chat_fixture_call(&app, &lease, &child, action);
    let reply = if case == PinnedCase::CompetingEdit {
        let position = || {
            servers.direct(
                "chat-a",
                &[
                    "display-message",
                    "-p",
                    "-t",
                    "%0",
                    "#{cursor_x}|#{cursor_y}",
                ],
            )
        };
        let before = position();
        let edit = async {
            timeout(Duration::from_secs(2), async {
                while position() == before {
                    tokio::time::sleep(Duration::from_millis(2)).await;
                }
            })
            .await
            .expect("the verification moved before the competing input");
            // A separate tmux invocation writes a character into the same owned TUI.
            servers.direct("chat-a", &["send-keys", "-t", "%0", "-l", "--", "X"]);
            timeout(Duration::from_secs(2), async {
                while !capture()
                    .lines()
                    .any(|line| line.contains("owned clipped line") && line.contains('X'))
                {
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            })
            .await
            .expect("Claude rendered the competing input");
        };
        let (reply, ()) = tokio::join!(request, edit);
        reply
    } else {
        request.await
    };
    if case != PinnedCase::Exact {
        assert!(reply.unwrap_err().contains("tmux_chat_screen"));
        assert!(capture().lines().any(|line| line.starts_with("─── ↑ ")));
    } else {
        assert_eq!(reply.unwrap()["nextOperation"], 2);
    }
    let submitted = || {
        let mut messages = Vec::new();
        if let Ok(projects) = fs::read_dir(home.join(".claude/projects")) {
            for project in projects.flatten().filter(|entry| entry.path().is_dir()) {
                for entry in fs::read_dir(project.path()).unwrap().flatten() {
                    if entry.path().extension().is_some_and(|ext| ext == "jsonl") {
                        let text = fs::read_to_string(entry.path()).unwrap();
                        messages.extend(text.lines().filter_map(|line| {
                            let value: serde_json::Value = serde_json::from_str(line).ok()?;
                            (value["type"] == "user").then_some(value["message"]["content"].clone())
                        }));
                    }
                }
            }
        }
        messages
    };
    if case == PinnedCase::Exact {
        timeout(Duration::from_secs(5), async {
            while submitted().is_empty() {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("the isolated Claude recorded one user turn");
    }
    tokio::time::sleep(Duration::from_millis(200)).await;
    let expected = if case == PinnedCase::Exact {
        vec![json!(draft)]
    } else {
        vec![]
    };
    assert_eq!(submitted(), expected);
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
        format!("claude|0|7|{}|80", 1 + actual.lines().count().min(7))
    );
    let receipt = editor.bind().await;
    let rule = "─".repeat(80);
    let hidden = frame.lines().count().saturating_sub(7);
    let first = if hidden == 0 {
        rule.clone()
    } else {
        let marker = format!("─── ↑ {hidden} more ");
        format!("{marker}{}", "─".repeat(80 - marker.chars().count()))
    };
    let seen =
        std::iter::once(first)
            .chain(
                frame.lines().enumerate().skip(hidden).map(|(index, line)| {
                    format!("{}{}", if index == 0 { "❯ " } else { "  " }, line)
                }),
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
        // Codex pads the editor with blank rows, not rules, when the terminal reports its colours.
        ("padded", b"\x05\x15".as_slice()),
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
    let rule = if case == "padded" {
        String::new()
    } else {
        "─".repeat(80)
    };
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
    if case == "normal" || case == "padded" {
        assert_eq!(reply.unwrap()["nextOperation"], 2);
        assert!(editor.call(&receipt, 1, input).await.is_err());
    } else {
        assert!(reply.is_err(), "must not deliver on {case}");
    }
    chat_fixture_bytes(&editor.log, expected).await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(fs::read(&editor.log).unwrap(), expected, "{case}");
}

const FRESH_SEEN: [&str; 4] = [
    "────────────────────────────────────────────────────────────────────────────────",
    "❯",
    "────────────────────────────────────────────────────────────────────────────────",
    "  ⏸ manual mode on",
];
/// The snapshot of a pane that names `pid` as its fresh runtime.
async fn fresh_snapshot(editor: &Editor, pid: u32) -> serde_json::Value {
    let action = json!({"kind":"snapshot"});
    let snapshot = chat_fixture_call(&editor.app, &editor.lease, &editor.child, action)
        .await
        .unwrap();
    assert_eq!(snapshot["freshPid"], pid);
    snapshot
}
/// A refused commit leaves the pane's editor without one byte.
async fn assert_commit_writes_nothing(
    editor: &Editor,
    receipt: &serde_json::Value,
    operation: u32,
    commit: &serde_json::Value,
    log: &std::path::Path,
) {
    assert!(editor
        .call(receipt, operation, commit.clone())
        .await
        .is_err());
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(fs::read(log).unwrap(), b"");
}
fn fresh_source(pid: &str) -> serde_json::Value {
    json!({"agent":"claude","path":"","view":"fresh","inlineImages":false,"panePid":pid.parse::<u32>().unwrap()})
}
/// The first delivered commit ended the authority: a second prompt is stale.
async fn assert_first_prompt_spent(editor: &Editor, receipt: &serde_json::Value, operation: u32) {
    let second = json!({"kind":"stage_prompt","text":"second","start":true,"last":true});
    assert!(editor
        .call(receipt, operation, second)
        .await
        .unwrap_err()
        .contains("tmux_chat_stale"));
}
#[tokio::test]
#[ignore = "requires owned OpenSSH, tmux and Python 3"]
async fn real_tmux_fresh_pane_takes_one_first_prompt_only_from_its_own_process() {
    timeout(Duration::from_secs(90), fresh_probe())
        .await
        .expect("bounded fresh pane fixture");
}
async fn fresh_probe() {
    let f = Fixture::new().await;
    let servers = NamedServers::chat_a(&f);
    let pane_pid = || {
        servers.direct(
            "chat-a",
            &["display-message", "-p", "-t", "%0", "#{pane_pid}"],
        )
    };
    let mut editor = start_editor_as(&f, &servers, "", "claude", true, true).await;
    let pid = pane_pid();
    let call = |action: serde_json::Value| {
        chat_fixture_call(&editor.app, &editor.lease, &editor.child, action)
    };
    let snapshot = fresh_snapshot(&editor, pid.parse().unwrap()).await;
    let try_bind = |source: serde_json::Value| {
        call(json!({"kind":"bind","source":source,"destination":snapshot["destination"]}))
    };
    // Another process id, and a view that carries one without being fresh, never bind.
    for source in [
        fresh_source(&(pid.parse::<u32>().unwrap() + 1).to_string()),
        json!({"agent":"claude","path":"/owned/x.jsonl","view":"conversation","inlineImages":false,"panePid":pid.parse::<u32>().unwrap()}),
    ] {
        assert!(try_bind(source).await.is_err());
    }
    editor.source = fresh_source(&pid);
    // The fresh view takes the three staged-prompt steps and nothing else.
    for refused in [
        json!({"kind":"send","text":"typed"}),
        json!({"kind":"dismiss","seen":FRESH_SEEN}),
    ] {
        let receipt = editor.bind().await;
        assert!(editor.call(&receipt, 1, refused).await.is_err());
    }
    assert_eq!(fs::read(&editor.log).unwrap(), b"");
    let receipt = editor.bind().await;
    if !expect_streaming_mode(&servers, true) {
        // tmux 3.4 cannot prove bracketed paste: a draft beyond one printable line is refused before staging and before any key.
        let refused = editor
            .call(
                &receipt,
                1,
                json!({"kind":"stage_prompt","text":"first\nprompt","start":true,"last":true}),
            )
            .await;
        assert!(refused
            .unwrap_err()
            .contains("tmux_chat_stream_unavailable"));
        assert_eq!(fs::read(&editor.log).unwrap(), b"");
        return;
    }
    let operation = stage_owned_text(&editor, &receipt, "first prompt", true).await;
    let committed = editor
        .call(
            &receipt,
            operation,
            json!({"kind":"commit_prompt","seen":FRESH_SEEN}),
        )
        .await
        .unwrap();
    assert_eq!(committed["nextOperation"], operation + 1);
    let expected = b"\x05\x1b[200~first prompt\x1b[201~\r".to_vec();
    chat_fixture_bytes(&editor.log, &expected).await;
    // The first prompt ended the authority: a second one is stale and writes nothing.
    assert_first_prompt_spent(&editor, &receipt, operation + 1).await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(fs::read(&editor.log).unwrap(), expected);
    assert!(servers
        .direct("chat-a", &["list-buffers", "-F", "#{buffer_name}"])
        .is_empty());

    // A pane respawned with a new process is a new runtime: the old identity binds nothing and the new one is offered afresh.
    let (program, script) = (f.dir.path().join("claude"), f.dir.path().join("editor.py"));
    let again = f.dir.path().join("input.again");
    servers.direct(
        "chat-a",
        &[
            "respawn-pane",
            "-k",
            "-t",
            "%0",
            "--",
            program.to_str().unwrap(),
            script.to_str().unwrap(),
            "",
            again.to_str().unwrap(),
            "claude",
            "1",
        ],
    );
    let replaced = pane_pid();
    assert_ne!(replaced, pid);
    assert!(try_bind(editor.source.clone()).await.is_err());
    editor_started(&again).await;
    assert_eq!(
        call(json!({"kind":"snapshot"})).await.unwrap()["freshPid"],
        replaced.parse::<u32>().unwrap()
    );
    assert!(try_bind(fresh_source(&replaced)).await.is_ok());
}
#[tokio::test]
#[ignore = "requires owned OpenSSH, tmux and Python 3"]
async fn real_tmux_shell_started_pane_has_no_fresh_identity() {
    let f = Fixture::new().await;
    let servers = NamedServers::chat_a(&f);
    let editor = start_editor(&f, &servers, "", "claude", true).await;
    let pid = servers.direct(
        "chat-a",
        &["display-message", "-p", "-t", "%0", "#{pane_pid}"],
    );
    let snapshot = chat_fixture_call(
        &editor.app,
        &editor.lease,
        &editor.child,
        json!({"kind":"snapshot"}),
    )
    .await
    .unwrap();
    assert!(snapshot.get("freshPid").is_none());
    let bound = chat_fixture_call(
        &editor.app,
        &editor.lease,
        &editor.child,
        json!({"kind":"bind","source":fresh_source(&pid),"destination":snapshot["destination"]}),
    )
    .await;
    assert!(bound.unwrap_err().contains("tmux_chat_stale"));
}

/// An agent typed at a shell prompt is that shell's foreground job: its pid is the identity, and a restart in the same shell
/// is another runtime that the earlier binding never writes to. Runs the streamed path, and the one-line path on tmux 3.4.
#[tokio::test]
#[ignore = "requires owned OpenSSH, tmux and Python 3"]
async fn real_tmux_agent_typed_into_a_shell_takes_its_first_prompt_only_as_that_job() {
    timeout(Duration::from_secs(90), shell_job_probe())
        .await
        .expect("bounded shell job fixture");
}
async fn shell_job_probe() {
    let f = Fixture::new().await;
    let servers = NamedServers::chat_a(&f);
    let script = f.dir.path().join("editor.py");
    let program = f.dir.path().join("claude");
    fs::write(&script, include_str!("tmux_mirrored_prompt.py")).unwrap();
    std::os::unix::fs::symlink("/usr/bin/python3", &program).unwrap();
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
            "--",
            "/bin/bash",
            "--noprofile",
            "--norc",
            "-i",
        ],
    );
    let pane =
        |format: &str| servers.direct("chat-a", &["display-message", "-p", "-t", "%0", format]);
    let shell = pane("#{pane_pid}");
    // Starts the editor at the prompt and returns its pid, the terminal's foreground group.
    let type_agent = |log: std::path::PathBuf| {
        let line = [
            program.to_str().unwrap(),
            script.to_str().unwrap(),
            "",
            log.to_str().unwrap(),
            "claude",
            "1",
        ]
        .map(quote)
        .join(" ");
        servers.direct("chat-a", &["send-keys", "-t", "%0", "-l", "--", &line]);
        servers.direct("chat-a", &["send-keys", "-t", "%0", "Enter"]);
        let stat = format!("/proc/{shell}/stat");
        async move {
            editor_started(&log).await;
            let stat = fs::read_to_string(stat).unwrap();
            let fields = stat.rsplit_once(") ").unwrap().1;
            fields.split(' ').nth(5).unwrap().parse::<u32>().unwrap()
        }
    };
    let first = f.dir.path().join("input");
    let job = type_agent(first.clone()).await;
    assert_ne!(job.to_string(), shell);
    let (state, app, _access, lease) = chat_fixture_app(f.dir.path().join("mirror-config"));
    let parent = f.neutral(&state, &lease).await;
    let child = chat_fixture_attach(&app, &lease, &parent.session_id, "recorded").await;
    let mut editor = Editor {
        app,
        _access,
        lease,
        child,
        log: first,
        source: fresh_source(&job.to_string()),
    };
    let snapshot = fresh_snapshot(&editor, job).await;
    let call = |action: serde_json::Value| {
        chat_fixture_call(&editor.app, &editor.lease, &editor.child, action)
    };
    // The shell is not the agent, and the probe leaves no option on the pane.
    assert!(call(
        json!({"kind":"bind","source":fresh_source(&shell),"destination":snapshot["destination"]})
    )
    .await
    .is_err());
    assert_eq!(
        servers.direct("chat-a", &["show-options", "-p", "-t", "%0"]),
        ""
    );

    // The agent is restarted in the same shell between the staged text and its commit: nothing reaches the new one.
    let receipt = editor.bind().await;
    let operation = stage_owned_text(&editor, &receipt, "first prompt", true).await;
    assert_eq!(unsafe { libc::kill(job as i32, libc::SIGKILL) }, 0);
    timeout(BOUND, async {
        while pane("#{pane_current_command}") != "bash" {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    let again = f.dir.path().join("input.again");
    let replaced = type_agent(again.clone()).await;
    assert_ne!(replaced, job);
    let commit = json!({"kind":"commit_prompt","seen":FRESH_SEEN});
    assert_commit_writes_nothing(&editor, &receipt, operation, &commit, &again).await;

    editor.source = fresh_source(&replaced.to_string());
    let receipt = editor.bind().await;
    let operation = stage_owned_text(&editor, &receipt, "first prompt", true).await;
    editor.call(&receipt, operation, commit).await.unwrap();
    let expected: &[u8] = if expect_streaming_mode(&servers, true) {
        b"\x05\x1b[200~first prompt\x1b[201~\r"
    } else {
        b"first prompt\r"
    };
    chat_fixture_bytes(&again, expected).await;
}

/// One fresh pane on tmux 3.4 offered `staged`; the editor shows `editor_text` once printable input arrives.
async fn legacy_first_prompt(
    f: &Fixture,
    servers: &NamedServers<'_>,
    staged: &str,
    editor_text: &str,
) -> (Editor, serde_json::Value, u32) {
    legacy_first_prompt_as(f, servers, staged, editor_text, "claude").await
}
async fn legacy_first_prompt_as(
    f: &Fixture,
    servers: &NamedServers<'_>,
    staged: &str,
    editor_text: &str,
    agent: &str,
) -> (Editor, serde_json::Value, u32) {
    let mut editor = start_editor_as(f, servers, editor_text, agent, true, true).await;
    assert_eq!(
        servers.direct("chat-a", &["display-message", "-p", "#{version}"]),
        "3.4",
        "this case is the pinned tmux 3.4 lane"
    );
    let pid = servers.direct(
        "chat-a",
        &["display-message", "-p", "-t", "%0", "#{pane_pid}"],
    );
    editor.source = fresh_source(&pid);
    editor.source["agent"] = agent.into();
    let receipt = editor.bind().await;
    let operation = match editor
        .call(
            &receipt,
            1,
            json!({"kind":"stage_prompt","text":staged,"start":true,"last":true}),
        )
        .await
    {
        Ok(staged) => staged["nextOperation"].as_u64().unwrap() as u32,
        Err(refused) => {
            // The refusal names the one draft this pane does take.
            assert!(
                refused.contains("tmux_chat_stream_unavailable_one_line"),
                "{refused}"
            );
            0
        }
    };
    (editor, receipt, operation)
}

#[tokio::test]
#[ignore = "requires owned OpenSSH, tmux 3.4 and Python 3"]
async fn real_tmux_legacy_first_prompt_types_one_verified_line_or_refuses() {
    timeout(Duration::from_secs(120), async {
        let commit = json!({"kind":"commit_prompt","seen":FRESH_SEEN});
        let f = Fixture::new().await;
        let servers = NamedServers::chat_a(&f);
        // A printable line is typed, read back with the caret at its End and submitted once.
        let (editor, receipt, operation) =
            legacy_first_prompt(&f, &servers, "first prompt", "").await;
        let committed = editor
            .call(&receipt, operation, commit.clone())
            .await
            .unwrap();
        assert_eq!(committed["nextOperation"], operation + 1);
        chat_fixture_bytes(&editor.log, b"first prompt\r").await;
        assert_first_prompt_spent(&editor, &receipt, operation + 1).await;
        // Anything beyond one bounded printable line stays native, before any staging or key.
        for text in [
            "a\nb",
            "caf\u{e9}",
            "trailing ",
            " leading",
            &"x".repeat(129),
        ] {
            let f = Fixture::new().await;
            let servers = NamedServers::chat_a(&f);
            let (editor, _, operation) = legacy_first_prompt(&f, &servers, text, "").await;
            assert_eq!(operation, 0, "{text:?}");
            assert_eq!(fs::read(&editor.log).unwrap(), b"");
        }
        // Codex: the same line is typed, read back at its End and submitted once.
        let f = Fixture::new().await;
        let servers = NamedServers::chat_a(&f);
        let (editor, receipt, operation) =
            legacy_first_prompt_as(&f, &servers, "first prompt", "", "codex").await;
        let rule = "─".repeat(80);
        editor
            .call(
                &receipt,
                operation,
                json!({"kind":"commit_prompt","seen":[
                    rule,
                    "› Ask Codex to do anything",
                    rule,
                    "  gpt-5.4 default · /owned",
                    "  ← for agents · ? for shortcuts",
                ]}),
            )
            .await
            .unwrap();
        chat_fixture_bytes(&editor.log, b"first prompt\r").await;
        // A line the editor would wrap is refused after staging and before any key.
        let f = Fixture::new().await;
        let servers = NamedServers::chat_a(&f);
        let (editor, receipt, operation) =
            legacy_first_prompt(&f, &servers, &"x".repeat(100), "").await;
        assert!(editor
            .call(&receipt, operation, commit.clone())
            .await
            .is_err());
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!(fs::read(&editor.log).unwrap(), b"");
        // An editor that shows something else after typing never receives Enter.
        let f = Fixture::new().await;
        let servers = NamedServers::chat_a(&f);
        let (editor, receipt, operation) =
            legacy_first_prompt(&f, &servers, "first prompt", "literal:changed").await;
        assert!(editor
            .call(&receipt, operation, commit)
            .await
            .unwrap_err()
            .contains("tmux_chat_uncertain"));
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!(fs::read(&editor.log).unwrap(), b"first prompt");
    })
    .await
    .expect("bounded legacy first prompt fixture");
}
