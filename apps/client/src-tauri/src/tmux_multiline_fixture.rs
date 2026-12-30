//! Owned real SSH/tmux paste oracles; no production helper or provider process.
use super::*;
use serde_json::json;

pub(super) async fn ready(servers: &NamedServers<'_>, marker: &str) {
    timeout(BOUND, async {
        while !servers
            .direct("chat-a", &["capture-pane", "-p", "-t", "%0"])
            .contains(marker)
        {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("owned mode output consumed by tmux");
}

#[tokio::test]
#[ignore = "requires owned OpenSSH and tmux 3.4+; exact multiline paste acceptance"]
async fn real_tmux_multiline_modes_hooks_errors_and_lost_ack() {
    for case in [
        "basic",
        "plain",
        "bracketed",
        "insert",
        "insert-plain",
        "insert-stale",
        "tab",
        "maximum",
        "changed",
        "before",
        "after",
        "exited",
        "error",
        "lease",
        "lost",
    ] {
        eprintln!("owned multiline case: {case}");
        timeout(Duration::from_secs(30), probe(case))
            .await
            .expect("bounded multiline fixture");
    }
}

async fn probe(case: &str) {
    let f = Fixture::new().await;
    let servers = NamedServers::chat_a(&f);
    let selected = f.dir.path().join("paste-selected");
    let other = f.dir.path().join("paste-other");
    let insert = case.starts_with("insert");
    let enabled = !matches!(case, "basic" | "plain" | "changed" | "insert-plain");
    let mode = if enabled { "h" } else { "l" };
    let workload = format!(
        "stty raw -echo; printf '\\033[?2004{mode}MODE_READY'; exec cat > {}",
        quote(selected.to_str().unwrap())
    );
    assert_eq!(
        servers.direct(
            "chat-a",
            &[
                "new-session",
                "-d",
                "-s",
                "recorded",
                "-P",
                "-F",
                "#{pane_id}",
                &workload
            ]
        ),
        "%0"
    );
    let other_window = servers.direct(
        "chat-a",
        &[
            "new-window",
            "-d",
            "-t",
            "$0",
            "-P",
            "-F",
            "#{window_id}",
            &format!(
                "stty raw -echo; exec cat > {}",
                quote(other.to_str().unwrap())
            ),
        ],
    );
    ready(&servers, "MODE_READY").await;
    chat_fixture_bytes(&selected, b"").await;
    chat_fixture_bytes(&other, b"").await;
    servers.direct(
        "chat-a",
        &["set-buffer", "-b", "untouched", "owned sentinel"],
    );
    let (state, app, access, lease) = chat_fixture_app(f.dir.path().join("paste-config"));
    let parent = f.neutral(&state, &lease).await;
    let child = chat_fixture_attach(&app, &lease, &parent.session_id, "recorded").await;
    let source = json!({"agent":"claude","path":"/owned/multiline.jsonl","view":"conversation","inlineImages":false});
    let bound = chat_fixture_bind(&app, &lease, &child, &source).await;
    let text = match case {
        "basic" => "a\nb".to_owned(),
        "tab" => "-\tleading tab input".to_owned(),
        "maximum" => format!("{}\n", "界".repeat(1365)),
        _ => "- é\n\t'\";$()#{pane_id}\\ 世界\nlast  ".to_owned(),
    };
    let kind = if insert { "insert" } else { "send" };
    let input = json!({"kind":"input","receipt":bound["receipt"],"source":source,"operation":1,"input":{"kind":kind,"text":text}});
    let native = state.session(&child).await.unwrap();
    let binding = native.bindings.tmux.lock().unwrap().clone().unwrap();
    let version = std::process::Command::new(&f.tmux)
        .arg("-V")
        .output()
        .unwrap();
    assert!(version.status.success() && version.stdout.starts_with(b"tmux 3."));
    eprintln!(
        "owned tmux version: {}",
        String::from_utf8_lossy(&version.stdout).trim()
    );
    let movement = format!("select-window -t $0:{other_window}");
    let delete_owned = format!(
        "run-shell {}",
        quote(&format!(
            "{} -L chat-a delete-buffer -b '#{{hook_flag_b}}'",
            quote(&f.tmux)
        ))
    );
    let hook = match case {
        "before" | "insert-stale" => Some(("after-set-buffer", movement.as_str())),
        "after" => Some(("after-paste-buffer", movement.as_str())),
        "exited" => Some(("after-set-buffer", "kill-pane -t %0")),
        "error" => Some(("after-set-buffer", delete_owned.as_str())),
        "lost" => Some(("after-paste-buffer", "wait-for lazysh-paste-held")),
        _ => None,
    };
    if let Some((name, command)) = hook {
        servers.direct("chat-a", &["set-hook", "-g", name, command]);
    }
    let mut expected = Vec::new();
    if enabled || case == "changed" {
        expected.extend_from_slice(b"\x1b[200~");
    }
    expected.extend_from_slice(text.as_bytes());
    if enabled || case == "changed" {
        expected.extend_from_slice(b"\x1b[201~");
    }
    if case == "lease" {
        let (release, pending) = binding
            .fixture_held_input(&lease, native.cancel.subscribe(), input)
            .await;
        access.lock().unwrap();
        let _ = release.send(());
        assert!(pending.await.unwrap().is_err());
        timeout(BOUND, binding.retired()).await.unwrap();
        assert!(tokio::fs::read(&selected).await.unwrap().is_empty());
    } else if case == "lost" {
        let pending = binding.fixture_call(lease.clone(), native.cancel.subscribe(), input.clone());
        chat_fixture_bytes(&selected, &expected).await;
        pending.abort();
        let _ = pending.await;
        timeout(BOUND, binding.retired()).await.unwrap();
        servers.direct("chat-a", &["wait-for", "-S", "lazysh-paste-held"]);
        assert!(binding
            .fixture_call(lease.clone(), native.cancel.subscribe(), input)
            .await
            .unwrap()
            .is_err());
        let actual = tokio::fs::read(&selected).await.unwrap();
        assert!(actual == expected || actual == [expected.as_slice(), b"\r"].concat());
    } else {
        let result = if case == "changed" {
            let (release, pending) = binding
                .fixture_held_input(&lease, native.cancel.subscribe(), input.clone())
                .await;
            let tty = servers.direct(
                "chat-a",
                &["display-message", "-p", "-t", "%0", "#{pane_tty}"],
            );
            servers.direct(
                "chat-a",
                &[
                    "run-shell",
                    &format!("printf '\\033[?2004hMODE_CHANGED' > {}", quote(&tty)),
                ],
            );
            ready(&servers, "MODE_CHANGED").await;
            release.send(()).unwrap();
            pending
                .await
                .unwrap()
                .map(|reply| serde_json::to_value(reply).unwrap())
                .map_err(|error| format!("{error:?}"))
        } else {
            chat_fixture_call(&app, &lease, &child, input.clone()).await
        };
        match case {
            "before" | "exited" | "insert-plain" | "insert-stale" => {
                assert!(result.unwrap_err().contains("tmux_chat_stale"));
                assert!(tokio::fs::read(&selected).await.unwrap().is_empty());
            }
            "after" | "error" => {
                assert!(result.is_err());
                timeout(BOUND, binding.retired()).await.unwrap();
                chat_fixture_bytes(&selected, if case == "after" { &expected } else { b"" }).await;
                assert!(chat_fixture_call(&app, &lease, &child, input)
                    .await
                    .is_err());
            }
            _ => {
                assert_eq!(
                    result.unwrap(),
                    json!({"kind":"delivered","nextOperation":2})
                );
                if !insert {
                    expected.push(b'\r');
                }
                chat_fixture_bytes(&selected, &expected).await;
                assert!(chat_fixture_call(&app, &lease, &child, input)
                    .await
                    .is_err());
                assert_eq!(tokio::fs::read(&selected).await.unwrap(), expected);
            }
        }
    }
    assert!(tokio::fs::read(&other).await.unwrap().is_empty());
    assert_eq!(
        servers.direct("chat-a", &["list-buffers", "-F", "#{buffer_name}"]),
        "untouched"
    );
    assert_eq!(
        servers.direct("chat-a", &["show-buffer", "-b", "untouched"]),
        "owned sentinel"
    );
    disconnect(app.state(), child).await.unwrap();
    disconnect(app.state(), parent.session_id).await.unwrap();
    assert!(state.sessions.lock().await.is_empty());
}

/// Gemini CLI reads a CR within 30 ms of typed or pasted text as a new line: the oracle records each read and the gap before it.
#[tokio::test]
#[ignore = "requires owned OpenSSH, tmux 3.4+ and python3; Gemini CLI submit and clear keys"]
async fn real_tmux_gemini_takes_its_enter_apart_from_the_text() {
    let f = Fixture::new().await;
    let servers = NamedServers::chat_a(&f);
    let oracle = f.dir.path().join("reads.py");
    let log = f.dir.path().join("reads");
    std::fs::write(
        &oracle,
        "import os, time\nlast = 0\nwhile True:\n    data = os.read(0, 65536)\n    now = time.monotonic()\n    print(int((now - last) * 1000), data.hex(), flush=True)\n    last = now\n",
    )
    .unwrap();
    let workload = format!(
        "stty raw -echo; printf '\\033[?2004hMODE_READY'; exec python3 {} > {}",
        quote(oracle.to_str().unwrap()),
        quote(log.to_str().unwrap())
    );
    servers.direct(
        "chat-a",
        &["new-session", "-d", "-s", "recorded", &workload],
    );
    ready(&servers, "MODE_READY").await;
    let (state, app, _access, lease) = chat_fixture_app(f.dir.path().join("gemini-config"));
    let parent = f.neutral(&state, &lease).await;
    let child = chat_fixture_attach(&app, &lease, &parent.session_id, "recorded").await;
    let source = json!({"agent":"gemini","path":"/owned/gemini.jsonl","view":"conversation","inlineImages":false});
    let bound = chat_fixture_bind(&app, &lease, &child, &source).await;
    let long = "x".repeat(5000);
    let pasted = |text: &str| format!("\x1b[200~{text}\x1b[201~");
    let cases = [
        ("send", "say hello", pasted("say hello")),
        ("send", "two\nlines", pasted("two\nlines")),
        ("send_long", &long, pasted(&long)),
    ];
    let mut operation = 0;
    let mut seen = 0;
    let mut call = |input: serde_json::Value| {
        operation += 1;
        json!({"kind":"input","receipt":bound["receipt"],"source":source,"operation":operation,"input":input})
    };
    // The reads the oracle logged since the last look, once their bytes are as many as expected.
    let mut reads = async |length: usize| {
        timeout(BOUND, async {
            loop {
                let rows = std::fs::read_to_string(&log).unwrap_or_default();
                let new: Vec<(u64, Vec<u8>)> = rows
                    .split_inclusive('\n')
                    .skip(seen)
                    .filter_map(|row| row.strip_suffix('\n')?.split_once(' '))
                    .map(|(gap, hex)| {
                        let bytes = (0..hex.len())
                            .step_by(2)
                            .map(|at| u8::from_str_radix(&hex[at..at + 2], 16).unwrap())
                            .collect();
                        (gap.parse().unwrap(), bytes)
                    })
                    .collect();
                if new.iter().map(|read| read.1.len()).sum::<usize>() >= length {
                    seen += new.len();
                    break new;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("owned terminal reads")
    };
    for (kind, text, written) in cases {
        let input = call(json!({"kind":kind,"text":text}));
        chat_fixture_call(&app, &lease, &child, input)
            .await
            .unwrap();
        let mut got = reads(written.len() + 1).await;
        let (gap, enter) = got.pop().unwrap();
        assert_eq!(enter, b"\r", "Enter is a read of its own");
        assert!(gap > 30, "Enter came {gap} ms after the text");
        let got: Vec<u8> = got.into_iter().flat_map(|read| read.1).collect();
        assert_eq!(got, written.as_bytes());
    }
    let input = call(json!({"kind":"clear_input","lines":2}));
    chat_fixture_call(&app, &lease, &child, input)
        .await
        .unwrap();
    let keys = b"\x15\x7f\x15\x7f\x0b\x0b\x0b\x0b";
    let got: Vec<u8> = reads(keys.len())
        .await
        .into_iter()
        .flat_map(|read| read.1)
        .collect();
    assert_eq!(got, keys);

    // Grok Build's box is written on tmux: Ctrl+E and Ctrl+U empty it, then one bracketed paste with no Enter.
    let source = json!({"agent":"grok-acp","path":"/owned/grok.jsonl","view":"conversation","inlineImages":false});
    let bound = chat_fixture_bind(&app, &lease, &child, &source).await;
    for (operation, input) in [
        (1, json!({"kind":"clear_input","lines":1,"end":true})),
        (2, json!({"kind":"insert","text":"hello there"})),
    ] {
        let input = json!({"kind":"input","receipt":bound["receipt"],"source":source,"operation":operation,"input":input});
        chat_fixture_call(&app, &lease, &child, input)
            .await
            .unwrap();
    }
    let written = format!("\x05\x15\x15\x15{}", pasted("hello there"));
    let got: Vec<u8> = reads(written.len())
        .await
        .into_iter()
        .flat_map(|read| read.1)
        .collect();
    assert_eq!(got, written.as_bytes());
    disconnect(app.state(), child).await.unwrap();
    disconnect(app.state(), parent.session_id).await.unwrap();
}
