//! Real OpenSSH acceptance: a launched agent runs as the only process of a new terminal session, in its folder.
use super::*;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::sync::Mutex;
use tauri::Manager;

type App = tauri::App<tauri::test::MockRuntime>;

/// A stub `claude` on the login shell's PATH that prints the folder and every argument it was started with.
pub(super) fn environment(directory: &Path) -> String {
    let agent = directory.join("claude-stub");
    fs::write(
        &agent,
        "#!/bin/sh\nif [ \"$1\" = receive ]; then stty raw -echo; printf 'PID:%s:\\n' \"$$\"; exec cat > received; fi\nprintf 'AGENT<%s>' \"$PWD\"\nfor a in \"$@\"; do printf '<%s>' \"$a\"; done\nprintf 'END\\n'\nprintf 'ID<%s>\\n' \"${LAZYSH_TERMINAL-unset}\"\n",
    )
    .unwrap();
    fs::set_permissions(&agent, fs::Permissions::from_mode(0o755)).unwrap();
    openssh_tool_environment(directory, agent, "claude")
}

type Seen = Arc<Mutex<(Vec<u8>, bool)>>;

/// Starts the launched agent's terminal and collects what it prints, and whether it closed.
async fn open(app: &App, id: &str, request: serde_json::Value) -> (String, Seen) {
    let seen = Seen::default();
    let sink = seen.clone();
    let events = Channel::new(move |body| {
        if let tauri::ipc::InvokeResponseBody::Json(text) = body {
            let event: serde_json::Value = serde_json::from_str(&text).unwrap();
            let mut seen = sink.lock().unwrap();
            if event["type"] == "closed" {
                seen.1 = true;
            } else {
                seen.0.extend(
                    event["data"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .map(|b| b.as_u64().unwrap() as u8),
                );
            }
        }
        Ok(())
    });
    let child = agent_terminal(
        access_lease(),
        app.state(),
        id.into(),
        serde_json::from_value(request).unwrap(),
        80,
        24,
        events,
    )
    .await
    .unwrap()
    .into_inner()
    .unwrap()
    .session_id;
    (child, seen)
}

/// What the new terminal printed, until it closed.
async fn run(app: &App, id: &str, request: serde_json::Value) -> (String, String) {
    let (child, seen) = open(app, id, request).await;
    timeout(Duration::from_secs(10), async {
        while !seen.lock().unwrap().1 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("the agent terminal did not close");
    let output = String::from_utf8_lossy(&seen.lock().unwrap().0).into_owned();
    (child, output)
}

pub(super) async fn verify(app: &App, id: &str, directory: &Path) {
    // The folder is made by the app's prepare step, hostile name and all, then the terminal runs the agent in it.
    let folder = directory
        .join("new parent")
        .join("it's $(touch INJECTED1) here");
    let directory_name = folder.to_str().unwrap().to_owned();
    let request = || {
        serde_json::json!({
            "target":{"type":"directory","label":"x","directory":directory_name,"create":true},
            "agent":{"kind":"claude","name":"claude-1a2b","prompt":"say 'hi' $(touch INJECTED2); `x`"},
        })
    };
    let prepared = crate::herdr_create::terminal_launch_prepare(
        access_lease(),
        app.state(),
        app.state(),
        id.into(),
        serde_json::from_value(request()).unwrap(),
    )
    .await
    .unwrap()
    .into_inner()
    .unwrap();
    assert!(folder.is_dir());
    let value = serde_json::to_value(&prepared).unwrap();
    assert_eq!(value["folder"], directory_name);
    assert!(value.get("failure").is_none(), "{value}");

    let (child, output) = run(app, id, request()).await;
    assert!(
        output.contains(&format!(
            "AGENT<{}><say 'hi' $(touch INJECTED2); `x`>END",
            fs::canonicalize(&folder).unwrap().display()
        )),
        "{output:?}"
    );
    // The agent was the terminal's only process: its exit closed the session, and nothing was run as shell syntax.
    assert!(app.state::<AppState>().session(&child).await.is_err());
    for name in ["INJECTED1", "INJECTED2"] {
        assert!(!directory.join(name).exists() && !folder.join(name).exists());
    }
    assert!(!directory.join("new parent").join("INJECTED1").exists());

    // The identifier the app chose reaches the agent's environment, where its hooks read it; a launch without one sets none.
    let terminal = "0123456789abcdef0123456789abcdef";
    let mut identified = request();
    identified["terminalId"] = terminal.into();
    let (_, output) = run(app, id, identified).await;
    assert!(output.contains(&format!("ID<{terminal}>")), "{output:?}");
    let (_, output) = run(app, id, request()).await;
    assert!(output.contains("ID<unset>"), "{output:?}");

    // Resume in a new child, with the original transcript ID and a distinct hook correlation ID.
    let resume = "019a1b2c-3d4e-4f60-8a9b-0c1d2e3f4a5b";
    let resumed_terminal = "fedcba9876543210fedcba9876543210";
    let (resumed_child, output) = run(
        app,
        id,
        serde_json::json!({
            "target":{"type":"directory","label":"x","directory":directory_name},
            "agent":{"kind":"claude","name":"claude-1a2b","resume":resume},
            "terminalId":resumed_terminal,
        }),
    )
    .await;
    assert!(
        output.contains(&format!(
            "AGENT<{}><--resume><{resume}>END",
            fs::canonicalize(&folder).unwrap().display()
        )),
        "{output:?}"
    );
    assert!(
        output.contains(&format!("ID<{resumed_terminal}>")),
        "{output:?}"
    );
    assert_ne!(resumed_child, child);
    assert!(app.state::<AppState>().session(id).await.is_ok());

    #[cfg(target_os = "linux")]
    confirmed_input(app, id, &directory_name).await;

    // A folder that is not there stops the terminal with the shell's own error and no agent output.
    let missing = directory.join("missing");
    let (_, output) = run(
        app,
        id,
        serde_json::json!({
            "target":{"type":"directory","label":"x","directory":missing.to_str().unwrap()},
            "agent":{"kind":"claude","name":"claude-1a2b"},
        }),
    )
    .await;
    assert!(!output.contains("AGENT<"), "{output:?}");
}

/// Confirmed input over SSH (#1422): the launched terminal shares its connection with the parent's shell, and only the
/// agent that is the foreground group of the launched one is typed into.
#[cfg(target_os = "linux")]
async fn confirmed_input(app: &App, id: &str, folder: &str) {
    let request = serde_json::json!({
        "target":{"type":"directory","label":"x","directory":folder},
        "agent":{"kind":"claude","name":"claude-1a2b","prompt":"receive"},
        "terminalId":"00112233445566778899aabbccddeeff",
    });
    let (child, seen) = open(app, id, request).await;
    let pid = timeout(Duration::from_secs(10), async {
        loop {
            let output = String::from_utf8_lossy(&seen.lock().unwrap().0).into_owned();
            if let Some(pid) = output
                .split_once("PID:")
                .and_then(|(_, rest)| rest.split_once(":\n"))
            {
                return pid.0.parse::<u32>().unwrap();
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("the agent did not start");
    let send = |session: String, later: u64| async move {
        let answer = crate::pty_foreground::pty_agent_input(
            app.state(),
            app.state(),
            session,
            crate::pty_foreground::live_agent(pid, later),
            "hello".into(),
            true,
            access_lease(),
        )
        .await
        .unwrap()
        .into_inner()
        .unwrap();
        serde_json::to_value(answer).unwrap()
    };
    // Another start time is another process, and the parent's shell is another terminal.
    assert_eq!(send(child.clone(), 1).await["reason"], "replaced");
    assert_eq!(send(id.to_owned(), 0).await["delivered"], false);
    let answer = send(child.clone(), 0).await;
    assert_eq!(answer["delivered"], true, "{answer}");
    let received = Path::new(folder).join("received");
    timeout(Duration::from_secs(10), async {
        while fs::read(&received).unwrap_or_default() != b"\x1b[200~hello\x1b[201~\r" {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap_or_else(|_| panic!("received {:?}", fs::read(&received)));
    disconnect(app.state(), child).await.unwrap();
}
