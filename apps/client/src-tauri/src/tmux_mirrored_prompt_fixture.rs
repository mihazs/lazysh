//! Synthetic editor in an owned real SSH/tmux pane. No account or provider.
use super::*;
use serde_json::json;

#[tokio::test]
#[ignore = "requires owned OpenSSH, tmux and Python 3"]
async fn real_tmux_mirrored_submit_reads_logical_end_before_enter() {
    for (text, expected) in [
        ("owned mirror", b"\x05\r".as_slice()),
        ("owned mirror ", b"\x05".as_slice()),
        ("changed draft", b"".as_slice()),
    ] {
        timeout(Duration::from_secs(40), probe(text, expected))
            .await
            .expect("bounded mirrored submission fixture");
    }
}

async fn probe(text: &str, expected: &[u8]) {
    let f = Fixture::new().await;
    let servers = NamedServers::chat_a(&f);
    let script = f.dir.path().join("editor.py");
    let program = f.dir.path().join("claude");
    let log = f.dir.path().join("input");
    fs::write(&script, include_str!("tmux_mirrored_prompt.py")).unwrap();
    std::os::unix::fs::symlink("/usr/bin/python3", &program).unwrap();
    let launch = format!(
        "exec {} {} {} {}",
        quote(program.to_str().unwrap()),
        quote(script.to_str().unwrap()),
        quote(text),
        quote(log.to_str().unwrap())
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
    assert_eq!(meta, "claude|0|7|2|80");
    let source = json!({"agent":"claude","path":"/owned/mirror.jsonl","view":"conversation","inlineImages":false});
    let bound = chat_fixture_bind(&app, &lease, &child, &source).await;
    let rule = "─".repeat(80);
    let action = json!({"kind":"input","receipt":bound["receipt"],"source":source,"operation":1,"input":{
        "kind":"submit_mirrored_prompt","text":"owned mirror",
        "seen":[rule,"❯ owned mirror",rule,"  ⏸ manual mode on"]
    }});
    let reply = chat_fixture_call(&app, &lease, &child, action).await;
    if expected.ends_with(b"\r") {
        assert_eq!(reply.unwrap()["nextOperation"], 2);
    } else {
        assert!(reply.unwrap_err().contains("tmux_chat_screen"));
    }
    chat_fixture_bytes(&log, expected).await;
    // No actor retry can add more bytes after a refusal.
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(fs::read(&log).unwrap(), expected);
}
