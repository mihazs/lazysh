//! `lazysh-agent rex` against a scripted server (always) and against a real Rex server (ignored;
//! `LAZYSH_REX_BIN=/path/to/rex cargo test -p lazysh-agent --test rex -- --ignored`).
#![cfg(unix)]
#[cfg(target_os = "linux")]
#[path = "support/process.rs"]
mod process;
#[cfg(target_os = "linux")]
#[path = "support/pty.rs"]
mod pty;
#[cfg(target_os = "linux")]
#[path = "support/reports.rs"]
mod reports;
use futures_util::{SinkExt, StreamExt};
use lazysh_agent::rex::{attach, list, End, Input};
use serde_json::{json, Value};
use std::{
    io::Write,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU32, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tokio::{net::UnixListener, sync::mpsc, task::JoinHandle};
use tokio_tungstenite::{
    accept_hdr_async,
    tungstenite::{
        handshake::server::{Request, Response},
        protocol::{frame::coding::CloseCode, CloseFrame},
        Message,
    },
};

#[derive(Clone, Default)]
struct Screen(Arc<Mutex<Vec<u8>>>);

impl Screen {
    fn text(&self) -> String {
        String::from_utf8_lossy(&self.0.lock().unwrap()).into_owned()
    }

    async fn wait_for(&self, needle: &str) {
        let until = Instant::now() + Duration::from_secs(20);
        while !self.text().contains(needle) {
            assert!(Instant::now() < until, "no {needle:?} in {:?}", self.text());
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }
}

impl Write for Screen {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

struct Attached {
    keys: mpsc::Sender<Input>,
    screen: Screen,
    task: JoinHandle<lazysh_agent::Result<End>>,
}

impl Attached {
    fn new(socket: &Path, block: &str, size: Option<(u16, u16)>) -> Self {
        let (keys, input) = mpsc::channel(16);
        let screen = Screen::default();
        let (socket, block, mut out) = (socket.to_owned(), block.to_owned(), screen.clone());
        let task =
            tokio::spawn(async move { attach(&socket, &block, size, input, &mut out).await });
        Self { keys, screen, task }
    }

    async fn type_text(&self, text: &str) {
        self.keys
            .send(Input::Bytes(text.as_bytes().to_vec()))
            .await
            .unwrap();
    }

    async fn end(self) -> Result<End, &'static str> {
        tokio::time::timeout(Duration::from_secs(20), self.task)
            .await
            .expect("the attachment ends")
            .unwrap()
            .map_err(|error| error.class())
    }
}

const SESSION: &str = "session:00000000-0000-7000-8000-000000000001";
const BLOCK: &str = "block:00000000-0000-7000-8000-000000000002";

/// A server that speaks the documented shapes and records every request it was sent.
fn scripted(socket: &Path, output: &'static [u8], close: u16) -> Arc<Mutex<Vec<Value>>> {
    scripted_program(socket, output, close, Default::default())
}

/// `scripted`, whose block's program is the process in `program`.
fn scripted_program(
    socket: &Path,
    output: &'static [u8],
    close: u16,
    program: Arc<AtomicU32>,
) -> Arc<Mutex<Vec<Value>>> {
    let listener = UnixListener::bind(socket).unwrap();
    let requests = Arc::new(Mutex::new(Vec::new()));
    let seen = requests.clone();
    tokio::spawn(async move {
        loop {
            let (stream, _) = listener.accept().await.unwrap();
            let (seen, program) = (seen.clone(), program.clone());
            tokio::spawn(async move {
                let mut route = String::new();
                // The callback's large error type is the library's.
                #[allow(clippy::result_large_err)]
                let callback = |request: &Request, mut response: Response| {
                    route = request.uri().path().to_owned();
                    let protocol = request.headers()["Sec-WebSocket-Protocol"].clone();
                    response
                        .headers_mut()
                        .insert("Sec-WebSocket-Protocol", protocol);
                    Ok(response)
                };
                let mut socket = accept_hdr_async(stream, callback).await.unwrap();
                if route == "/api/data" {
                    let hello = socket.next().await.unwrap().unwrap().into_data();
                    assert_eq!(hello.len(), 17);
                    let mut welcome = vec![0x81; 24];
                    welcome.extend(42u64.to_le_bytes());
                    socket.send(Message::binary(welcome)).await.unwrap();
                    // A snapshot, then the first Rex message split across two frames.
                    for part in [
                        &b"GHOSTSNP\x1b[6n binary\x1b_rex1;4"[..],
                        b"2;{\"type\":\"resize\"}\x1b\\",
                        output,
                    ] {
                        socket.send(Message::binary(part.to_vec())).await.unwrap();
                    }
                    if close != 0 {
                        let frame = CloseFrame {
                            code: CloseCode::from(close),
                            reason: "".into(),
                        };
                        let _ = socket.close(Some(frame)).await;
                    }
                    while let Some(Ok(_)) = socket.next().await {}
                    return;
                }
                while let Some(Ok(message)) = socket.next().await {
                    let Message::Text(text) = message else {
                        continue;
                    };
                    let request: Value = serde_json::from_str(&text).unwrap();
                    seen.lock().unwrap().push(request.clone());
                    let reply = match request["type"].as_str().unwrap() {
                        "hello" => json!({"type": "welcome", "protocol": "rex.control.v1"}),
                        _ => {
                            let payload = match request["method"].as_str().unwrap() {
                                "session.list" => json!({"sessions": [
                                    {"session_id": SESSION, "label": "a\u{1b}[2J\u{202e}\u{9b}b"},
                                    {"session_id": "not an id", "label": "skipped"}]}),
                                "session.list_blocks" => json!({"blocks": [
                                    {"block_id": BLOCK, "label": "shell", "placement": "placed",
                                        "creator_name": "com.superlogical.terminal"},
                                    {"block_id": "block:x\n", "label": "bad id",
                                        "creator_name": "com.superlogical.terminal"},
                                    {"block_id": BLOCK.replace('2', "3"), "label": "tunnel",
                                        "creator_name": "com.superlogical.tunnel"}]}),
                                "com.superlogical.terminal.format" => {
                                    json!({"content": "earlier output\r\n"})
                                }
                                "com.superlogical.terminal.process" => json!({"last_exit": null,
                                    "child": {"pid": program.load(Ordering::SeqCst)}}),
                                "data.connect" => json!({"ticket": "AAECAwQFBgcICQoLDA0ODw"}),
                                _ => json!({}),
                            };
                            // An event before the response must be ignored.
                            let event = json!({"type": "event", "seq": 1, "payload": {}});
                            socket.send(Message::text(event.to_string())).await.unwrap();
                            json!({"type": "response", "id": request["id"], "payload": payload})
                        }
                    };
                    socket.send(Message::text(reply.to_string())).await.unwrap();
                }
            });
        }
    });
    requests
}

fn methods(requests: &Mutex<Vec<Value>>) -> Vec<String> {
    let requests = requests.lock().unwrap();
    requests
        .iter()
        .filter_map(|request| request["method"].as_str())
        .map(|method| method.trim_start_matches("com.superlogical.").to_owned())
        .collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn lists_only_terminal_blocks_and_makes_labels_harmless() {
    let directory = tempfile::tempdir().unwrap();
    let socket = directory.path().join("server.sock");
    let requests = scripted(&socket, b"", 0);
    let listed = list(&socket).await.unwrap();
    assert_eq!(
        listed,
        json!({"schemaVersion": 1, "sessions": [{"id": SESSION, "label": "a[2Jb",
            "blocks": [{"id": BLOCK, "label": "shell", "placement": "placed"}]}]})
    );
    assert_eq!(
        methods(&requests),
        [
            "session.list",
            "session.attach",
            "session.list_blocks",
            "session.detach"
        ]
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn attaches_one_block_types_into_it_and_leaves_it_running() {
    let directory = tempfile::tempdir().unwrap();
    let socket = directory.path().join("server.sock");
    let requests = scripted(&socket, b"live\x1b[6n output", 0);
    let attached = Attached::new(&socket, BLOCK, Some((90, 25)));
    attached.screen.wait_for("live output").await;
    attached
        .keys
        .send(Input::Resize {
            columns: 40,
            rows: 20,
        })
        .await
        .unwrap();
    attached.type_text("ls\r\u{1c}never sent").await;
    let screen = attached.screen.clone();
    assert_eq!(attached.end().await, Ok(End::Detached));
    let shown = screen.text();
    assert!(shown.contains("earlier output"), "{shown:?}");
    assert!(
        !shown.contains("GHOSTSNP") && !shown.contains("rex1;"),
        "{shown:?}"
    );
    // Nothing that ends, closes or creates anything on the server was asked for.
    assert_eq!(
        methods(&requests),
        [
            "session.list",
            "session.attach",
            "session.list_blocks",
            "session.own_block",
            "terminal.resize",
            "terminal.format",
            "data.connect",
            "terminal.resize",
            "terminal.write",
        ]
    );
    let requests = requests.lock().unwrap();
    assert_eq!(requests.last().unwrap()["payload"]["args"]["data"], "ls\r");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_closed_block_an_exit_a_lost_stream_and_a_wrong_id_each_end_distinctly() {
    let exit: &[u8] = b"\x1b_rex1;42;{\"type\":\"child_exited\",\"exit_code\":7}\x1b\\";
    for (output, close, expected) in [
        (&b""[..], 4000, Ok(End::Closed)),
        (exit, 0, Ok(End::Exited(7))),
        (b"", 1013, Err("RexStreamLost")),
    ] {
        let directory = tempfile::tempdir().unwrap();
        let socket = directory.path().join("server.sock");
        scripted(&socket, output, close);
        let attached = Attached::new(&socket, BLOCK, None);
        assert_eq!(attached.end().await, expected);
    }
    let directory = tempfile::tempdir().unwrap();
    let socket = directory.path().join("server.sock");
    assert_eq!(
        Attached::new(&socket, BLOCK, None).end().await,
        Err("RexUnavailable")
    );
    let requests = scripted(&socket, b"", 0);
    let missing = BLOCK.replace('2', "9");
    assert_eq!(
        Attached::new(&socket, &missing, None).end().await,
        Err("RexNotFound")
    );
    assert_eq!(
        Attached::new(&socket, "shell", None).end().await,
        Err("InvalidArgument")
    );
    assert!(!methods(&requests).contains(&"data.connect".to_owned()));
}

struct Server {
    rex: PathBuf,
    directory: tempfile::TempDir,
    process: std::process::Child,
}

impl Server {
    fn start() -> Self {
        Self::start_from(&[])
    }

    /// A server whose own environment carries `inherited`, as one started from another terminal does.
    fn start_from(inherited: &[(&str, &str)]) -> Self {
        let rex = PathBuf::from(std::env::var_os("LAZYSH_REX_BIN").expect("LAZYSH_REX_BIN"));
        // Unix socket paths are limited to 108 bytes, so not the usual long temporary directory.
        let directory = tempfile::Builder::new().tempdir_in("/tmp").unwrap();
        let process = Self::command(&rex, directory.path())
            .envs(inherited.iter().copied())
            .args(["server", "run", "--no-fs", "--restore=false", "--state-dir"])
            .arg(directory.path().join("state"))
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .unwrap();
        let server = Self {
            rex,
            directory,
            process,
        };
        let until = Instant::now() + Duration::from_secs(10);
        while std::os::unix::net::UnixStream::connect(server.socket()).is_err() {
            assert!(Instant::now() < until, "the server starts");
            std::thread::sleep(Duration::from_millis(50));
        }
        server
    }

    fn command(rex: &Path, directory: &Path) -> std::process::Command {
        let mut command = std::process::Command::new(rex);
        command
            .env_clear()
            .env("PATH", "/usr/bin:/bin")
            .env("SHELL", "/bin/sh")
            .env("HOME", directory)
            .env("REX_RUNTIME_DIR", directory);
        command
    }

    fn socket(&self) -> PathBuf {
        self.directory.path().join("server.sock")
    }

    fn rex(&self, args: &[&str]) -> String {
        let output = Self::command(&self.rex, self.directory.path())
            .arg("--autostart=false")
            .args(args)
            .output()
            .unwrap();
        assert!(output.status.success(), "{args:?} {output:?}");
        String::from_utf8(output.stdout).unwrap()
    }

    fn size(&self, block: &str) -> Value {
        serde_json::from_str(&self.rex(&["block", "call", "-b", block, "size"])).unwrap()
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        // SIGTERM lets the server end its terminals.
        unsafe { libc::kill(self.process.id() as i32, libc::SIGTERM) };
        let _ = self.process.wait();
    }
}

fn blocks(listed: &Value) -> Vec<(String, String)> {
    listed["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|session| {
            (
                session["label"].as_str().unwrap().to_owned(),
                session["blocks"][0]["id"].as_str().unwrap().to_owned(),
            )
        })
        .collect()
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs LAZYSH_REX_BIN, the Rex 1.0.1 executable"]
async fn real_server_attach_resize_restore_history_and_cleanup() {
    let server = Server::start();
    let socket = server.socket();
    server.rex(&["new", "work"]);
    server.rex(&["new", "we\u{202e}ird \"two\""]);
    let listing = list(&socket).await.unwrap();
    let other_session = listing["sessions"][1]["id"].as_str().unwrap().to_owned();
    let listed = blocks(&listing);
    assert_eq!(listed[0].0, "work");
    assert_eq!(listed[1].0, "weird \"two\"");
    let (work, other) = (listed[0].1.clone(), listed[1].1.clone());

    // Exact block: typed text reaches `work` only; the program's question is not passed on.
    let first = Attached::new(&socket, &work, Some((120, 40)));
    first
        .type_text("printf '\\033[6n'; echo AB-$((40+2))-é€\r")
        .await;
    first.screen.wait_for("AB-42-é€").await;
    let clients = || server.rex(&["client", "ls", "--all", "--json"]);
    assert!(clients().contains("lazysh-agent"));
    assert!(!first.screen.text().contains("\x1b[6n"));
    assert!(!server
        .rex(&["block", "capture", "-b", &other])
        .contains("AB-42"));

    // A second viewer takes the size and gives it back when it leaves.
    let second = Attached::new(&socket, &work, Some((90, 25)));
    second.screen.wait_for("AB-42-é€").await;
    second.type_text("stty size\r").await;
    second.screen.wait_for("25 90").await;
    second.type_text("\u{1c}").await;
    assert_eq!(second.end().await, Ok(End::Detached));
    let size = server.size(&work);
    assert_eq!(
        (&size["columns"], &size["rows"]),
        (&json!(120), &json!(40)),
        "{size}"
    );

    // Detaching leaves the program running and reattaching repaints what it printed.
    first.type_text("\u{1c}").await;
    assert_eq!(first.end().await, Ok(End::Detached));
    assert!(server.size(&work)["owner"].is_null());
    let again = Attached::new(&socket, &work, Some((80, 24)));
    again.screen.wait_for("AB-42-é€").await;

    // History larger than the replay bound: the newest lines arrive, the oldest stay on the server.
    again
        .type_text("i=0; while [ $i -lt 30000 ]; do echo \"row-$i-é€é€é€\"; i=$((i+1)); done; echo DONE-$((1+1))\r")
        .await;
    again.screen.wait_for("DONE-2").await;
    again.type_text("\u{1c}").await;
    assert_eq!(again.end().await, Ok(End::Detached));
    let bounded = Attached::new(&socket, &work, None);
    bounded.screen.wait_for("DONE-2").await;
    let shown = bounded.screen.text();
    assert!(shown.len() < 300 * 1024, "{}", shown.len());
    assert!(shown.contains("row-29999-é€é€é€\r\n") && !shown.contains("row-0-"));
    assert!(!shown.contains('\u{fffd}'));

    // Program exit, and a session ended by someone else.
    bounded.type_text("exit 3\r").await;
    assert_eq!(bounded.end().await, Ok(End::Exited(3)));
    let doomed = Attached::new(&socket, &other, None);
    doomed.screen.wait_for("\x1b[2J").await;
    tokio::time::sleep(Duration::from_millis(500)).await;
    server.rex(&["kill", &other_session]);
    assert_eq!(doomed.end().await, Ok(End::Closed));
    assert_eq!(
        Attached::new(&socket, &other, None).end().await,
        Err("RexNotFound")
    );

    // Every client this command made is gone again.
    assert!(!clients().contains("lazysh-agent"), "{}", clients());
}

/// Hooks name their block by the terminal they run on, which only Linux lets the companion read.
#[cfg(target_os = "linux")]
mod hooks {
    use super::*;
    use super::{pty, reports};
    use std::process::{Child, Command, Stdio};

    const TERMINAL: &str = "0123456789abcdef0123456789abcdef";

    /// A shell that leads a new terminal and waits for a line before it runs `script`.
    fn shell(script: &str, state: &Path) -> (Child, (i32, i32)) {
        let mut command = Command::new("sh");
        command
            .args(["-c", &format!("read go; {script}")])
            .env("AGENT", env!("CARGO_BIN_EXE_lazysh-agent"))
            .env("LAZYSH_STATE_DIR", state)
            .env("CLAUDE_CONFIG_DIR", state);
        for name in [
            "TMUX_PANE",
            "ZELLIJ_SESSION_NAME",
            "ZELLIJ_PANE_ID",
            "HERDR_ENV",
        ] {
            command.env_remove(name);
        }
        let (master, slave, _) = pty::open();
        pty::lead(&mut command, master, slave);
        command.stdin(Stdio::piped()).stdout(Stdio::null());
        command.stderr(Stdio::piped());
        (command.spawn().unwrap(), (master, slave))
    }

    fn finish(mut child: Child, (master, slave): (i32, i32)) {
        drop(child.stdin.take());
        let output = child.wait_with_output().unwrap();
        pty::close(master, slave);
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    }

    enum Server {
        /// The block's program runs on the hook's own terminal.
        SameTerminal,
        /// The hook runs on a terminal other than the block's, as in a multiplexer started inside it.
        OtherTerminal,
        /// The server has no block with the id the environment names.
        NoSuchBlock,
        NotRunning,
    }

    /// The pane a lifecycle hook reports when it inherits `REX_BLOCK` and, from the server's own environment, the
    /// identifier of a terminal lazysh launched.
    async fn reported(server: Server) -> Value {
        let directory = tempfile::tempdir().unwrap();
        let socket = directory.path().join("server.sock");
        let program = Arc::new(AtomicU32::new(0));
        if !matches!(server, Server::NotRunning) {
            scripted_program(&socket, b"", 0, program.clone());
        }
        let block = match server {
            Server::NoSuchBlock => BLOCK.replace('2', "9"),
            _ => BLOCK.to_owned(),
        };
        let payload = r#"{"hook_event_name":"UserPromptSubmit","session_id":"s1","cwd":"/work"}"#;
        let (mut hook, terminal) = shell(
            &format!(
                "printf '%s' '{payload}' | REX_BLOCK={block} REX_RUNTIME_DIR={} LAZYSH_TERMINAL={TERMINAL} \"$AGENT\" ingest --agent claude",
                directory.path().display()
            ),
            directory.path(),
        );
        let other = matches!(server, Server::OtherTerminal).then(|| shell(":", directory.path()));
        let leader = other.as_ref().map_or(hook.id(), |(child, _)| child.id());
        program.store(leader, Ordering::SeqCst);
        hook.stdin.as_mut().unwrap().write_all(b"\n").unwrap();
        finish(hook, terminal);
        if let Some((child, terminal)) = other {
            finish(child, terminal);
        }
        reports::stored(directory.path())[0]["paneId"].clone()
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_hook_is_bound_to_a_block_only_on_that_blocks_terminal() {
        assert_eq!(reported(Server::SameTerminal).await, format!("rex:{BLOCK}"));
        let launched = json!(format!("lazysh:{TERMINAL}"));
        assert_eq!(reported(Server::OtherTerminal).await, launched);
        assert_eq!(reported(Server::NoSuchBlock).await, launched);
        // Nothing can tell whether the inherited identifier is this terminal's, so no pane is named.
        assert_eq!(reported(Server::NotRunning).await, Value::Null);
    }
}

#[cfg(target_os = "linux")]
#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs LAZYSH_REX_BIN, the Rex 1.0.1 executable"]
async fn real_server_hooks_and_approvals_are_bound_to_the_exact_block() {
    let server = Server::start_from(&[
        ("TMUX_PANE", "%99"),
        ("ZELLIJ_SESSION_NAME", "outer"),
        ("ZELLIJ_PANE_ID", "3"),
        ("HERDR_ENV", "1"),
        ("HERDR_PANE_ID", "w1:p1"),
        ("LAZYSH_TERMINAL", "0123456789abcdef0123456789abcdef"),
    ]);
    let socket = server.socket();
    // Where the account's shell is zsh, one without startup files asks a question that eats the first keys typed.
    std::fs::write(server.directory.path().join(".zshrc"), "").unwrap();
    server.rex(&["new", "work"]);
    server.rex(&["new", "other"]);
    let listed = blocks(&list(&socket).await.unwrap());
    let (work, other) = (listed[0].1.clone(), listed[1].1.clone());
    let state = server.directory.path().join("agent-state");
    let agent = env!("CARGO_BIN_EXE_lazysh-agent");
    let host = |args: &[&str]| {
        std::process::Command::new(agent)
            .args(args)
            .env("LAZYSH_STATE_DIR", &state)
            .env("CLAUDE_CONFIG_DIR", &state)
            .output()
            .unwrap()
    };
    let json_of = |args: &[&str]| -> Value { serde_json::from_slice(&host(args).stdout).unwrap() };

    let typed = Attached::new(&socket, &work, Some((200, 50)));
    let run = |payload: &str, command: &str| {
        format!(
            "printf '%s' '{payload}' | LAZYSH_STATE_DIR={state} CLAUDE_CONFIG_DIR={state} {agent} {command}\r",
            state = state.display()
        )
    };
    typed
        .type_text(&run(
            r#"{"hook_event_name":"UserPromptSubmit","session_id":"s1","cwd":"/work"}"#,
            "ingest --agent claude; echo IN-$((1+1))",
        ))
        .await;
    typed.screen.wait_for("IN-2").await;
    assert_eq!(reports::stored(&state)[0]["paneId"], format!("rex:{work}"));

    let request = run(
        r#"{"hook_event_name":"PermissionRequest","session_id":"s1","cwd":"/work","tool_name":"Bash","tool_input":{"command":"true"}}"#,
        "approval-request --agent claude --timeout-seconds 120",
    );
    let pending = || async {
        let until = Instant::now() + Duration::from_secs(20);
        loop {
            if let Some(request) = json_of(&["approval-list"])["requests"].get(0) {
                return request.clone();
            }
            assert!(Instant::now() < until, "a request is listed");
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    };
    let resolve = |request: &Value, pane: &str| {
        host(&[
            "approval-resolve",
            "--id",
            request["id"].as_str().unwrap(),
            "--expected-hash",
            request["expectedHash"].as_str().unwrap(),
            "--session-id",
            "s1",
            "--decision",
            "allow",
            "--pane-id",
            pane,
        ])
        .status
        .success()
    };
    typed.type_text(&request).await;
    let listed = pending().await;
    assert_eq!(listed["paneId"], format!("rex:{work}"));
    assert!(!resolve(&listed, &format!("rex:{other}")));
    assert!(resolve(&listed, &format!("rex:{work}")));
    typed.screen.wait_for(r#""behavior":"allow""#).await;

    // The block ends while its request waits: the answer is refused.
    typed.type_text(&request).await;
    let stale = pending().await;
    let session = list(&socket).await.unwrap()["sessions"][0]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    server.rex(&["kill", &session]);
    assert_eq!(typed.end().await, Ok(End::Closed));
    let until = Instant::now() + Duration::from_secs(20);
    while json_of(&["approval-list"])["requests"].get(0).is_some() {
        assert!(Instant::now() < until, "the request is withdrawn");
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert!(!resolve(&stale, &format!("rex:{work}")));
}
