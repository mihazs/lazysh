//! Native receipt-bound SSH/tmux confirmation acceptance, using only an owned synthetic editor.
use super::*;
use crate::claude_rewind_fixture_data as data;
use serde_json::json;

#[tokio::test]
#[ignore = "requires owned OpenSSH, tmux and Python 3"]
async fn real_tmux_claude_rewind_requires_the_exact_hidden_selected_row() {
    let narrow = data::capture("narrow");
    let empty = data::summary_capture("narrow-from");
    // Each admitted key and the bytes the pane reads for it.
    let cases: [(&str, &str, Option<&str>, &[u8]); 4] = [
        (&narrow, "restore_conversation", None, b"\r"),
        (
            &empty,
            "context",
            Some("keep 1"),
            b"\x1b[200~keep 1\x1b[201~",
        ),
        (&empty, "summarize", None, b"\r"),
        (
            &data::summary_capture("narrow-code-clipped"),
            "page_down",
            None,
            b"\x1b[6~",
        ),
    ];
    for (capture, key, text, bytes) in cases {
        for misplaced in [true, false] {
            let probe = probe(capture, key, text, bytes, misplaced);
            timeout(Duration::from_secs(40), probe)
                .await
                .expect("bounded rewind fixture");
        }
    }
}
async fn probe(recorded: &str, key: &str, text: Option<&str>, bytes: &[u8], misplaced: bool) {
    let f = Fixture::new().await;
    let servers = NamedServers::chat_a(&f);
    let program = f.dir.path().join("claude");
    let script = f.dir.path().join("restore.py");
    let capture = f.dir.path().join("screen.txt");
    let log = f.dir.path().join("keys");
    fs::write(&script, include_str!("tmux_claude_rewind.py")).unwrap();
    fs::write(&capture, recorded).unwrap();
    std::os::unix::fs::symlink("/usr/bin/python3", &program).unwrap();
    let start = format!(
        "exec {} {} {} {} {}",
        quote(program.to_str().unwrap()),
        quote(script.to_str().unwrap()),
        quote(capture.to_str().unwrap()),
        quote(log.to_str().unwrap()),
        u8::from(misplaced)
    );
    assert_eq!(servers.recorded_pane("80", "24", &start), "%0");
    wait_for_file(&log).await;
    let (state, app, _access, lease) = chat_fixture_app(f.dir.path().join("rewind-config"));
    let parent = f.neutral(&state, &lease).await;
    let child = chat_fixture_attach(&app, &lease, &parent.session_id, "recorded").await;
    let source = json!({"agent":"claude","path":"/owned/rewind.jsonl","view":"conversation","inlineImages":false});
    let receipt = chat_fixture_bind(&app, &lease, &child, &source).await["receipt"].clone();
    let seen = recorded
        .lines()
        .skip(1)
        .skip_while(|row| row.is_empty())
        .collect::<Vec<_>>();
    let mut action = json!({"kind":"claude_rewind","key":key,"seen":seen});
    if let Some(text) = text {
        action["text"] = json!(text);
    }
    let input =
        json!({"kind":"input","receipt":receipt,"source":source,"operation":1,"input":action});
    let reply = chat_fixture_call(&app, &lease, &child, input).await;
    // A summary's context is pasted, and tmux 3.4 cannot say whether the pane takes a bracketed paste: nothing is written.
    let unprovable = text.is_some()
        && servers.direct(
            "chat-a",
            &["display-message", "-p", "-t", "%0", "#{bracket_paste_flag}"],
        ) != "1";
    if misplaced {
        assert!(reply.unwrap_err().contains("tmux_chat_screen"));
    } else if unprovable {
        assert!(reply.unwrap_err().contains("tmux_chat_context_unavailable"));
    } else {
        assert_eq!(reply.expect(key)["nextOperation"], 2);
    }
    chat_fixture_bytes(&log, if misplaced || unprovable { b"" } else { bytes }).await;
}
