//! Native receipt-bound SSH/tmux confirmation acceptance, using only an owned synthetic editor.
use super::*;
use serde_json::json;
#[path = "claude_rewind_fixture_data.rs"]
mod data;

#[tokio::test]
#[ignore = "requires owned OpenSSH, tmux and Python 3"]
async fn real_tmux_claude_rewind_requires_the_exact_hidden_selected_row() {
    for misplaced in [true, false] {
        timeout(Duration::from_secs(40), probe(misplaced))
            .await
            .expect("bounded rewind fixture");
    }
}
async fn probe(misplaced: bool) {
    let f = Fixture::new().await;
    let servers = NamedServers::chat_a(&f);
    let program = f.dir.path().join("claude");
    let script = f.dir.path().join("restore.py");
    let capture = f.dir.path().join("screen.txt");
    let log = f.dir.path().join("keys");
    let recorded = data::capture("narrow");
    fs::write(&script, include_str!("tmux_claude_rewind.py")).unwrap();
    fs::write(&capture, &recorded).unwrap();
    std::os::unix::fs::symlink("/usr/bin/python3", &program).unwrap();
    let start = format!(
        "exec {} {} {} {} {}",
        quote(program.to_str().unwrap()),
        quote(script.to_str().unwrap()),
        quote(capture.to_str().unwrap()),
        quote(log.to_str().unwrap()),
        u8::from(misplaced)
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
                &start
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
    let (state, app, _access, lease) = chat_fixture_app(f.dir.path().join("rewind-config"));
    let parent = f.neutral(&state, &lease).await;
    let child = chat_fixture_attach(&app, &lease, &parent.session_id, "recorded").await;
    let source = json!({"agent":"claude","path":"/owned/rewind.jsonl","view":"conversation","inlineImages":false});
    let receipt = chat_fixture_bind(&app, &lease, &child, &source).await["receipt"].clone();
    let seen = recorded.lines().skip(1).collect::<Vec<_>>();
    let input = json!({"kind":"input","receipt":receipt,"source":source,"operation":1,"input":{"kind":"claude_rewind","key":"restore_conversation","seen":seen}});
    let reply = chat_fixture_call(&app, &lease, &child, input).await;
    if misplaced {
        assert!(reply.unwrap_err().contains("tmux_chat_screen"));
    } else {
        assert_eq!(reply.unwrap()["nextOperation"], 2);
    }
    chat_fixture_bytes(&log, if misplaced { b"" } else { b"\r" }).await;
}
