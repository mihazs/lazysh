//! Owned real SSH/tmux pane switch behind the identity a terminal reports (#3186); no production helper or provider process.
use super::*;
use serde_json::json;

async fn snapshot(
    app: &tauri::App<tauri::test::MockRuntime>,
    lease: &AccessLease,
    session: &str,
) -> Probe<serde_json::Value> {
    chat_fixture_call(app, lease, session, json!({"kind":"snapshot"}))
        .await
        .map(|reply| reply["destination"].clone())
}

#[tokio::test]
#[ignore = "requires owned OpenSSH and tmux 3.4+; verified pane identity acceptance"]
async fn real_tmux_pane_switch_changes_the_destination_and_a_reused_pane_id_is_a_new_generation() {
    timeout(Duration::from_secs(30), probe())
        .await
        .expect("bounded pane identity fixture");
}

async fn probe() {
    let f = Fixture::new().await;
    let servers = NamedServers::chat_a(&f);
    let session = |name: &str| {
        servers.direct(
            "chat-a",
            &[
                "new-session",
                "-d",
                "-s",
                name,
                "-P",
                "-F",
                "#{pane_id}",
                "sleep 120",
            ],
        )
    };
    assert_eq!(session("recorded"), "%0");
    let second = servers.direct(
        "chat-a",
        &[
            "split-window",
            "-d",
            "-t",
            "%0",
            "-P",
            "-F",
            "#{pane_id}",
            "sleep 120",
        ],
    );
    assert_eq!(second, "%1");
    let (state, app, _access, lease) = chat_fixture_app(f.dir.path().join("pane-config"));
    let parent = f.neutral(&state, &lease).await;
    let child = chat_fixture_attach(&app, &lease, &parent.session_id, "recorded").await;

    let first = snapshot(&app, &lease, &child).await.unwrap();
    assert_eq!(first["paneId"], "%0");
    servers.direct("chat-a", &["select-pane", "-t", &second]);
    let switched = snapshot(&app, &lease, &child).await.unwrap();
    assert_eq!(switched["paneId"], second.as_str());
    // The same display connection keeps its generation and session, so only the pane tells the two reads apart.
    assert_eq!(switched["generation"], first["generation"]);
    assert_eq!(switched["sessionId"], first["sessionId"]);
    assert_eq!(switched["windowId"], first["windowId"]);

    // A server restart reuses `%0`; the new display connection must not read as the old identity.
    // tmux reports the server's own exit as an error, so the status is not the oracle; the new server below is.
    let _ = servers.command("chat-a").arg("kill-server").output();
    timeout(BOUND, async {
        while servers
            .command("chat-a")
            .arg("has-session")
            .output()
            .unwrap()
            .status
            .success()
        {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("owned tmux server stopped");
    assert_eq!(session("recorded"), "%0");
    let reattached = chat_fixture_attach(&app, &lease, &parent.session_id, "recorded").await;
    let reused = snapshot(&app, &lease, &reattached).await.unwrap();
    assert_eq!(reused["paneId"], "%0");
    assert_eq!(reused["sessionId"], first["sessionId"]);
    assert_ne!(reused["generation"], first["generation"]);
    assert_ne!(reused, first);
    assert!(snapshot(&app, &lease, &child).await.is_err());
}
