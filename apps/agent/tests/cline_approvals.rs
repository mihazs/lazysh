//! `cline-approvals` against a stand-in for Cline's local hub. The frames are the ones Cline 3.0.77's hub sent in a
//! sandboxed run of the real CLI (ids shortened).
#[path = "support/process.rs"]
mod process;
use serde_json::{json, Value};
use std::{
    fs, io,
    net::TcpListener,
    path::Path,
    process::{Child, Command, Output, Stdio},
    sync::mpsc::{channel, Receiver, Sender},
    thread,
    time::{Duration, Instant},
};
use tungstenite::{
    handshake::server::{Request, Response},
    Message,
};

const TOKEN: &str = "stand-in-token";
const WAIT: Duration = Duration::from_secs(20);

fn companion(state: &Path) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_lazysh-agent"));
    command
        .env("LAZYSH_STATE_DIR", state)
        .env("CLINE_DATA_DIR", state.join("cline"))
        .env_remove("CLINE_DIR");
    command
}
fn run(state: &Path, args: &[&str]) -> Output {
    process::run(companion(state).args(args), b"")
}
fn discovery(state: &Path, url: &str, protocol: &str, mode: u32) {
    let directory = state.join("cline/locks/hub");
    fs::create_dir_all(&directory).unwrap();
    let path = directory.join("production.json");
    let record = json!({"protocolVersion":protocol,"url":url,"authToken":TOKEN});
    fs::write(&path, record.to_string()).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&path, fs::Permissions::from_mode(mode)).unwrap();
    }
    #[cfg(not(unix))]
    let _ = mode;
}

/// The hub's side of one client connection, plus the companion process that made it.
struct Hub {
    to_client: Sender<Option<Value>>,
    from_client: Receiver<Value>,
    bridge: Child,
}
impl Drop for Hub {
    fn drop(&mut self) {
        let _ = self.bridge.kill();
        let _ = self.bridge.wait();
    }
}
impl Hub {
    fn start(state: &Path, timeout: &str) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("ws://{}/hub", listener.local_addr().unwrap());
        discovery(state, &url, "v1", 0o600);
        let (to_client, outgoing) = channel::<Option<Value>>();
        let (incoming, from_client) = channel();
        thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            let mut socket = tungstenite::accept_hdr(
                stream,
                #[allow(clippy::result_large_err)]
                |request: &Request, mut response: Response| {
                    let offered = request.headers()["Sec-WebSocket-Protocol"].clone();
                    assert_eq!(offered, format!("cline-hub-auth.{TOKEN}").as_str());
                    response
                        .headers_mut()
                        .insert("Sec-WebSocket-Protocol", offered);
                    Ok(response)
                },
            )
            .unwrap();
            socket
                .get_ref()
                .set_read_timeout(Some(Duration::from_millis(20)))
                .unwrap();
            loop {
                while let Ok(frame) = outgoing.try_recv() {
                    let Some(frame) = frame else { return };
                    socket.send(Message::text(frame.to_string())).unwrap();
                }
                match socket.read() {
                    Ok(Message::Text(text)) => {
                        let _ = incoming.send(serde_json::from_str(&text).unwrap());
                    }
                    Ok(_) => {}
                    Err(tungstenite::Error::Io(error))
                        if matches!(
                            error.kind(),
                            io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut
                        ) => {}
                    Err(_) => return,
                }
            }
        });
        let bridge = companion(state)
            .args(["cline-approvals", "--timeout-seconds", timeout])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let hub = Self {
            to_client,
            from_client,
            bridge,
        };
        let register = hub.received();
        assert_eq!(register["envelope"]["command"], "client.register");
        hub.reply(&register, json!({}));
        assert_eq!(hub.received()["kind"], "stream.subscribe");
        hub
    }
    fn received(&self) -> Value {
        self.from_client.recv_timeout(WAIT).unwrap()
    }
    fn send(&self, frame: Value) {
        self.to_client.send(Some(frame)).unwrap();
    }
    fn reply(&self, command: &Value, payload: Value) {
        self.send(json!({"kind":"reply","envelope":{"version":"v1","requestId":command["envelope"]["requestId"],"ok":true,"payload":payload}}));
    }
    fn event(&self, event: &str, session: &str, payload: Value) {
        self.send(json!({"kind":"event","envelope":{"version":"v1","event":event,"sessionId":session,"payload":payload}}));
    }
    fn requested(&self, approval: &str, session: &str, command: &str) {
        self.event("approval.requested", session, json!({"approvalId":approval,"sessionId":session,"agentId":"agent_1","conversationId":"conv_1","iteration":1,"toolCallId":format!("call_{approval}"),"toolName":"run_commands","inputJson":json!({"commands":[command]}).to_string(),"policy":{"autoApprove":false}}));
    }
    /// A pending approval as the hub announces it, plus its answer to the session lookup that follows.
    fn ask(&self, approval: &str, session: &str, command: &str) {
        self.requested(approval, session, command);
        let lookup = self.received();
        assert_eq!(lookup["envelope"]["command"], "session.get");
        self.reply(&lookup, json!({"session":{"sessionId":session,"workspaceRoot":"/work/project","cwd":"/work/project","status":"pending"}}));
    }
    /// The next `approval.respond`, as its payload.
    fn answered(&self) -> Value {
        let command = self.received();
        assert_eq!(command["envelope"]["command"], "approval.respond");
        command["envelope"]["payload"].clone()
    }
    fn silent(&self) {
        assert!(self
            .from_client
            .recv_timeout(Duration::from_millis(600))
            .is_err());
    }
}
fn listed(state: &Path, count: usize) -> Vec<Value> {
    let deadline = Instant::now() + WAIT;
    loop {
        let output = run(state, &["approval-list"]);
        assert!(output.status.success());
        let value: Value = serde_json::from_slice(&output.stdout).unwrap();
        let requests = value["requests"].as_array().unwrap().clone();
        if requests.len() == count {
            return requests;
        }
        assert!(Instant::now() < deadline, "listed {requests:?}");
        thread::sleep(Duration::from_millis(50));
    }
}
fn command_of(request: &Value) -> &str {
    request["toolInput"]["commands"][0].as_str().unwrap()
}
fn resolve(state: &Path, request: &Value, extra: &[&str]) -> bool {
    let session = format!("--session-id={}", request["sessionId"].as_str().unwrap());
    let mut args = vec![
        "approval-resolve",
        "--id",
        request["id"].as_str().unwrap(),
        "--expected-hash",
        request["expectedHash"].as_str().unwrap(),
        &session,
    ];
    args.extend_from_slice(extra);
    run(state, &args).status.success()
}

#[test]
fn each_of_two_waiting_prompts_is_answered_once_under_its_own_approval_id() {
    let state = tempfile::tempdir().unwrap();
    let hub = Hub::start(state.path(), "60");
    hub.ask("approval_one", "session_one", "touch one");
    hub.ask("approval_two", "session_two", "touch two");
    let requests = listed(state.path(), 2);
    let request = |command: &str| {
        requests
            .iter()
            .find(|request| command_of(request) == command)
            .unwrap()
    };
    let (one, two) = (request("touch one"), request("touch two"));
    assert_eq!(one["agent"], "cline");
    assert_eq!(one["sessionId"], "session_one");
    assert_eq!(one["project"], "/work/project");
    assert_eq!(one["toolName"], "run_commands");

    let mut swapped = one.clone();
    swapped["expectedHash"] = two["expectedHash"].clone();
    assert!(!resolve(state.path(), &swapped, &["--decision", "allow"]));
    hub.silent();

    assert!(resolve(
        state.path(),
        two,
        &["--decision", "deny", "--message", "not now"]
    ));
    assert_eq!(
        hub.answered(),
        json!({"approvalId":"approval_two","approved":false,"reason":"not now"})
    );
    assert_eq!(command_of(&listed(state.path(), 1)[0]), "touch one");
    assert!(!resolve(state.path(), two, &["--decision", "allow"]));
    // A repeated announcement of an answered prompt lists and asks nothing.
    hub.requested("approval_two", "session_two", "touch two");
    hub.silent();

    assert!(resolve(state.path(), one, &["--decision", "allow"]));
    assert_eq!(
        hub.answered(),
        json!({"approvalId":"approval_one","approved":true})
    );
    listed(state.path(), 0);
}

#[test]
fn a_prompt_answered_at_the_terminal_or_lost_with_its_pane_takes_no_later_answer() {
    let state = tempfile::tempdir().unwrap();
    let hub = Hub::start(state.path(), "60");
    for (approval, approved) in [("approval_host", true), ("approval_pane_gone", false)] {
        hub.ask(approval, "session_one", "touch marker");
        let request = listed(state.path(), 1).remove(0);
        hub.event(
            "approval.resolved",
            "session_one",
            json!({"approvalId":approval,"approved":approved}),
        );
        listed(state.path(), 0);
        assert!(!resolve(state.path(), &request, &["--decision", "allow"]));
        hub.silent();
    }
}

#[test]
fn an_expired_prompt_is_withdrawn_and_cline_is_told_nothing() {
    let state = tempfile::tempdir().unwrap();
    let hub = Hub::start(state.path(), "2");
    hub.ask("approval_slow", "session_one", "touch marker");
    let request = listed(state.path(), 1).remove(0);
    listed(state.path(), 0);
    assert!(!resolve(state.path(), &request, &["--decision", "allow"]));
    hub.silent();
}

#[test]
fn a_hub_that_goes_away_ends_the_command_and_its_requests() {
    let state = tempfile::tempdir().unwrap();
    let mut hub = Hub::start(state.path(), "60");
    hub.ask("approval_one", "session_one", "touch marker");
    listed(state.path(), 1);
    hub.to_client.send(None).unwrap();
    let deadline = Instant::now() + WAIT;
    while hub.bridge.try_wait().unwrap().is_none() {
        assert!(Instant::now() < deadline);
        thread::sleep(Duration::from_millis(50));
    }
    assert!(!hub.bridge.wait().unwrap().success());
    listed(state.path(), 0);
}

#[test]
fn only_a_private_loopback_hub_of_the_known_protocol_is_connected_to() {
    let state = tempfile::tempdir().unwrap();
    let refused = |reason: &str| {
        let output = run(state.path(), &["cline-approvals"]);
        assert!(!output.status.success());
        let error = String::from_utf8(output.stderr).unwrap();
        assert!(error.contains(reason), "{error}");
        assert!(!error.contains(TOKEN));
    };
    refused("noClineHub");
    // Were any of these accepted, the refusal would be `noClineHub`: nothing listens on the port.
    discovery(state.path(), "ws://192.0.2.1:25463/hub", "v1", 0o600);
    refused("unsafeClineHub");
    discovery(state.path(), "ws://127.0.0.1:9/hub", "v2", 0o600);
    refused("unsupportedClineHub");
    #[cfg(unix)]
    {
        discovery(state.path(), "ws://127.0.0.1:9/hub", "v1", 0o644);
        refused("unsafeClineHub");
    }
}
