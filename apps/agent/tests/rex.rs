//! `lazysh-agent rex` against a scripted server (always) and against a real Rex server (ignored;
//! `LAZYSH_REX_BIN=/path/to/rex cargo test -p lazysh-agent --test rex -- --ignored`).
#![cfg(unix)]
use futures_util::{SinkExt, StreamExt};
use lazysh_agent::rex::{attach, list, End, Input};
use serde_json::{json, Value};
use std::{
    io::Write,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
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
    let listener = UnixListener::bind(socket).unwrap();
    let requests = Arc::new(Mutex::new(Vec::new()));
    let seen = requests.clone();
    tokio::spawn(async move {
        loop {
            let (stream, _) = listener.accept().await.unwrap();
            let seen = seen.clone();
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
        let rex = PathBuf::from(std::env::var_os("LAZYSH_REX_BIN").expect("LAZYSH_REX_BIN"));
        // Unix socket paths are limited to 108 bytes, so not the usual long temporary directory.
        let directory = tempfile::Builder::new().tempdir_in("/tmp").unwrap();
        let process = Self::command(&rex, directory.path())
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
