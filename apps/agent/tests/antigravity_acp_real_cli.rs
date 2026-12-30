#![cfg(unix)]
//! The companion's ACP stream against the real Antigravity CLI, without an account: CI downloads the
//! pinned release and names it in `LAZYSH_TEST_ANTIGRAVITY_CLI`. Only the model is a loopback stand-in.
// `finish` waits for a print-mode turn; this channel outlives its turns.
#[allow(dead_code)]
#[path = "support/loopback_model.rs"]
mod loopback_model;

use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines},
    process::{Child, ChildStdin, ChildStdout, Command},
    time::timeout,
};

const BUDGET: Duration = Duration::from_secs(60);
/// Only a command that ran prints this: the requested command line spells it as arithmetic.
const OUTPUT: &str = "ran-42";

/// Asks for one command when the newest request says to run it, and otherwise ends the turn.
fn gateway(received: Arc<Mutex<Vec<Value>>>) -> String {
    loopback_model::serve(move |request, body| {
        if request.starts_with("GET ") {
            let models = json!({"object":"list","data":[{"id":"stand-in","object":"model"}]});
            return ("application/json", models.to_string());
        }
        if request.contains("countTokens") {
            return ("application/json", r#"{"totalTokens":1}"#.into());
        }
        let asked: Value = serde_json::from_str(body).unwrap();
        received.lock().unwrap().push(asked.clone());
        // The newest request or command result decides; a restored conversation adds notices of its own.
        let latest = asked["contents"].as_array().and_then(|all| {
            all.iter()
                .rev()
                .map(Value::to_string)
                .find(|said| said.contains("USER_REQUEST") || said.contains("functionResponse"))
        });
        let part = if asked.get("tools").is_some()
            && latest.is_some_and(|said| {
                said.contains("run the command") && !said.contains("functionResponse")
            }) {
            json!({"functionCall":{"name":"run_command","args":{
                "CommandLine":"echo ran-$((6*7))","WaitMsBeforeAsync":5000,"toolSummary":"Echo"}}})
        } else {
            json!({"text":"ok"})
        };
        let reply = json!({"candidates":[{"content":{"role":"model","parts":[part]},"finishReason":"STOP","index":0}],"modelVersion":"stand-in"});
        ("text/event-stream", format!("data: {reply}\n\n"))
    })
}

/// An empty home and project whose `agy` is the release CI names.
fn owned_root() -> (tempfile::TempDir, PathBuf) {
    let cli = std::env::var_os("LAZYSH_TEST_ANTIGRAVITY_CLI").unwrap();
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    for name in ["bin", "home", "project"] {
        std::fs::create_dir(root.join(name)).unwrap();
    }
    std::os::unix::fs::symlink(cli, root.join("bin/agy")).unwrap();
    (dir, root)
}

/// One client channel: a companion process and the conversation it opened.
struct Channel {
    child: Child,
    input: ChildStdin,
    output: Lines<BufReader<ChildStdout>>,
    session: String,
}

impl Channel {
    /// Starts a conversation, or restores `session` on a new channel.
    async fn open(root: &Path, gateway: &str, session: Option<&str>) -> Self {
        let mut child = Command::new(env!("CARGO_BIN_EXE_lazysh-agent"))
            .args(["antigravity-acp-stream", "--permissions"])
            .env_clear()
            .env(
                "PATH",
                format!("{}:/usr/bin:/bin", root.join("bin").display()),
            )
            .env("HOME", root.join("home"))
            .env("AGY_LLM_GATEWAY_URL", gateway)
            .env("AGY_LLM_GATEWAY_API_KEY", "stand-in")
            // Anything but the loopback gateway goes to a closed port.
            .env("HTTPS_PROXY", "http://127.0.0.1:9")
            .env("HTTP_PROXY", "http://127.0.0.1:9")
            .env("NO_PROXY", "127.0.0.1")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .current_dir(root.join("project"))
            .spawn()
            .unwrap();
        let input = child.stdin.take().unwrap();
        let output = BufReader::new(child.stdout.take().unwrap()).lines();
        let mut channel = Self {
            child,
            input,
            output,
            session: String::new(),
        };
        let mut start = json!({"type":"start","cwd":root.join("project")});
        if let Some(session) = session {
            start["sessionId"] = session.into();
        }
        channel.write(start).await;
        channel.session = channel.until("ready").await.0["sessionId"]
            .as_str()
            .unwrap()
            .to_owned();
        channel
    }

    async fn write(&mut self, frame: Value) {
        self.input
            .write_all(format!("{frame}\n").as_bytes())
            .await
            .unwrap();
    }

    /// Sends a request about this channel's conversation.
    async fn ask(&mut self, mut frame: Value) {
        frame["sessionId"] = self.session.clone().into();
        self.write(frame).await;
    }

    /// Sends `text` in slices of at most 8 KiB, as the app does, and waits for the turn to end.
    async fn prompt_in_parts(&mut self, mut text: &str) {
        while text.len() > 8 * 1024 {
            let (part, rest) = text.split_at(text.floor_char_boundary(8 * 1024));
            self.ask(json!({"type":"promptPart","text":part})).await;
            text = rest;
        }
        self.ask(json!({"type":"prompt","text":text})).await;
        let (finished, before) = self.until("finished").await;
        assert_eq!(finished["result"]["stopReason"], "end_turn", "{before}");
    }

    /// The next frame of `kind`, and the text of every frame before it.
    async fn until(&mut self, kind: &str) -> (Value, String) {
        let mut before = String::new();
        loop {
            let line = timeout(BUDGET, self.output.next_line())
                .await
                .unwrap_or_else(|_| panic!("no {kind} frame after {before}"))
                .unwrap()
                .unwrap_or_else(|| panic!("the channel ended before {kind}: {before}"));
            let frame: Value = serde_json::from_str(&line).unwrap();
            if frame["type"] == kind {
                return (frame, before);
            }
            before.push_str(&line);
        }
    }

    /// Prompts for the command and waits for the CLI to ask whether it may run.
    async fn request_command(&mut self, text: &str) -> Value {
        self.ask(json!({"type":"prompt","text":text})).await;
        self.until("permission").await.0["request"]["token"].clone()
    }

    async fn decide(&mut self, token: Value, option: &str) -> String {
        self.ask(json!({"type":"decide","token":token,"option":option}))
            .await;
        let (finished, before) = self.until("finished").await;
        assert_eq!(finished["result"]["stopReason"], "end_turn", "{before}");
        before
    }

    /// The `(role, text)` pairs of a history replay.
    async fn replayed(&mut self) -> Vec<(String, String)> {
        let frame = self.until("replayed").await.0;
        frame["entries"]
            .as_array()
            .unwrap()
            .iter()
            .map(|entry| {
                let text = |key: &str| entry[key].as_str().unwrap().to_owned();
                (text("role"), text("text"))
            })
            .collect()
    }

    /// The client goes away; the companion must end on its own.
    async fn shut_down(self) {
        let Self {
            mut child, input, ..
        } = self;
        drop(input);
        assert!(timeout(BUDGET, child.wait())
            .await
            .unwrap()
            .unwrap()
            .success());
    }
}

#[tokio::test]
#[ignore = "needs a real Antigravity CLI"]
async fn the_real_antigravity_cli_keeps_a_conversation_over_the_companion_stream() {
    let (_dir, root) = owned_root();
    let gateway = gateway(Arc::default());
    let mut first = Channel::open(&root, &gateway, None).await;

    // A refused command does not run; an allowed one does.
    let token = first.request_command("run the command, first").await;
    let refused = first.decide(token, "deny").await;
    assert!(!refused.contains(OUTPUT), "{refused}");
    let token = first.request_command("run the command, again").await;
    let allowed = first.decide(token, "allow").await;
    assert!(allowed.contains(OUTPUT), "{allowed}");

    // A second conversation on the same host runs while the first one waits for its answer.
    let waiting = first.request_command("run the command, meanwhile").await;
    let mut second = Channel::open(&root, &gateway, None).await;
    assert_ne!(second.session, first.session);
    let token = second.request_command("run the command, elsewhere").await;
    assert_ne!(token, waiting);
    second.decide(token, "allow").await;
    second.shut_down().await;

    // Canceling closes the pending request, and the conversation takes the next prompt.
    first.ask(json!({"type":"cancel"})).await;
    let closed = first.until("permissionClosed").await.0;
    assert_eq!(closed["request"]["reason"], "cancelled");
    let (finished, before) = first.until("finished").await;
    assert_eq!(finished["result"]["stopReason"], "cancelled", "{before}");
    assert!(!before.contains(OUTPUT), "{before}");

    // Reconnect keeps the conversation; reload replays it.
    first.ask(json!({"type":"resume"})).await;
    first.until("resumed").await;
    first.ask(json!({"type":"resume","history":true})).await;
    let history = first.replayed().await;
    for said in [
        ("user", "run the command, first"),
        ("user", "run the command, again"),
        ("agent", "ok"),
    ] {
        assert!(
            history.contains(&(said.0.into(), said.1.into())),
            "{history:?}"
        );
    }
    assert!(!history.iter().any(|(_, text)| text.contains("elsewhere")));

    // The client disappears with a request open, then restores the conversation on a new channel.
    first.request_command("run the command, abandoned").await;
    let session = first.session.clone();
    first.shut_down().await;
    let mut restored = Channel::open(&root, &gateway, Some(&session)).await;
    assert_eq!(restored.session, session);
    let history = restored.replayed().await;
    assert!(
        history.contains(&("user".into(), "run the command, again".into())),
        "{history:?}"
    );
    let token = restored.request_command("run the command, restored").await;
    let allowed = restored.decide(token, "allow").await;
    assert!(allowed.contains(OUTPUT), "{allowed}");
    restored.shut_down().await;
}

/// Exactly `bytes` of numbered multiline Unicode that starts and ends with text.
fn long_message(name: &str, bytes: usize) -> String {
    let mut text = String::new();
    for line in 0.. {
        if text.len() >= bytes {
            break;
        }
        text.push_str(&format!(
            "{name} {line}: caf\u{e9} \u{6f22} \u{1f600} \"q\" \\ $HOME\n"
        ));
    }
    text.truncate(text.floor_char_boundary(bytes - 4));
    let padding = ".".repeat(bytes - text.len());
    text + &padding
}

/// The app sends a message over one frame as `promptPart` slices and then `prompt` (#5494). This pins
/// how much of it the model receives: the app holds Send above 191,000 bytes because of this cut.
#[tokio::test]
#[ignore = "needs a real Antigravity CLI"]
async fn the_real_antigravity_cli_reads_a_prompt_sent_in_parts_whole_up_to_its_cut() {
    let (_dir, root) = owned_root();
    let received: Arc<Mutex<Vec<Value>>> = Arc::default();
    let mut channel = Channel::open(&root, &gateway(received.clone()), None).await;
    let fits = long_message("fits", 191_000);
    let over = long_message("over", 200_000);
    let holds = |text: &str| {
        received.lock().unwrap().iter().any(|asked| {
            asked["contents"].as_array().is_some_and(|all| {
                all.iter()
                    .filter_map(|content| content["parts"].as_array())
                    .flatten()
                    .any(|part| {
                        part["text"]
                            .as_str()
                            .is_some_and(|said| said.contains(text))
                    })
            })
        })
    };
    // The second turn carries the first one only as the conversation's history.
    for (prompt, expected) in [(fits.as_str(), &fits), ("and then this", &fits)] {
        received.lock().unwrap().clear();
        channel.prompt_in_parts(prompt).await;
        assert!(
            holds(expected),
            "the model did not receive the whole message"
        );
    }
    received.lock().unwrap().clear();
    channel.prompt_in_parts(&over).await;
    assert!(!holds(&over), "the CLI no longer cuts a long message");
    assert!(holds(&over[..over.floor_char_boundary(191_000)]));
    channel.shut_down().await;
}
