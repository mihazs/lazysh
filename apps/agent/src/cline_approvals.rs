//! Answers Cline CLI's tool approvals through the local hub its terminal UI runs sessions on. Cline's hooks cannot
//! carry an Allow, but another client of the hub can: the hub sends a subscriber every pending `approval.requested`
//! and takes one `approval.respond` per approval id, so the first answer wins.
//!
//! `lazysh-agent cline-approvals` is that client. Each pending approval becomes one ordinary listed request
//! (`approval-list`, `approval-resolve`) for as long as the hub still waits on it. The hub's token is read here, on
//! the host, and never leaves this process. Nothing is sent for an expired or unreadable approval, so Cline keeps
//! asking in its terminal.
use crate::{
    approvals::{hold_cline, Pending, Request},
    Error, Result,
};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    fs, io,
    net::{SocketAddr, TcpStream},
    path::{Path, PathBuf},
    time::Duration,
};
use tungstenite::{client::IntoClientRequest, http::HeaderValue, Message, WebSocket};

const TICK: Duration = Duration::from_millis(200);
const CONNECT: Duration = Duration::from_secs(5);
const MAX_DISCOVERY: u64 = 16 * 1024;

fn failed(kind: &'static str) -> Error {
    Error::ClineHub(kind)
}

/// Cline's own data directory: `CLINE_DATA_DIR`, else `data` under `CLINE_DIR` or `~/.cline`.
pub fn data_directory() -> Result<PathBuf> {
    let set = |name| std::env::var_os(name).filter(|value| !value.is_empty());
    if let Some(data) = set("CLINE_DATA_DIR") {
        return Ok(data.into());
    }
    set("CLINE_DIR")
        .map(PathBuf::from)
        .or_else(|| dirs::home_dir().map(|home| home.join(".cline")))
        .map(|directory| directory.join("data"))
        .ok_or_else(|| failed("noClineHub"))
}

struct Endpoint {
    address: SocketAddr,
    url: String,
    token: String,
}

/// The running hub, from the private discovery file it writes. Only a loopback address is ever connected to.
fn discover(data: &Path) -> Result<Endpoint> {
    let path = data.join("locks").join("hub").join("production.json");
    let metadata = fs::symlink_metadata(&path).map_err(|_| failed("noClineHub"))?;
    if !lazysh_common::fs::owner_only(&metadata, false) || metadata.len() > MAX_DISCOVERY {
        return Err(failed("unsafeClineHub"));
    }
    let record: Value =
        serde_json::from_slice(&fs::read(&path)?).map_err(|_| failed("unsafeClineHub"))?;
    if record["protocolVersion"] != "v1" {
        return Err(failed("unsupportedClineHub"));
    }
    let (Some(url), Some(token)) = (record["url"].as_str(), record["authToken"].as_str()) else {
        return Err(failed("unsafeClineHub"));
    };
    let address: SocketAddr = url
        .strip_prefix("ws://")
        .and_then(|rest| rest.split('/').next())
        .and_then(|authority| authority.parse().ok())
        .filter(|address: &SocketAddr| address.ip().is_loopback())
        .ok_or_else(|| failed("unsafeClineHub"))?;
    Ok(Endpoint {
        address,
        url: url.into(),
        token: token.into(),
    })
}

struct Hub {
    socket: WebSocket<TcpStream>,
    client: String,
}
impl Hub {
    fn connect(endpoint: &Endpoint) -> Result<Self> {
        let stream = TcpStream::connect_timeout(&endpoint.address, CONNECT)
            .map_err(|_| failed("noClineHub"))?;
        stream.set_read_timeout(Some(CONNECT))?;
        stream.set_write_timeout(Some(CONNECT))?;
        let mut request = endpoint
            .url
            .as_str()
            .into_client_request()
            .map_err(|_| failed("unsafeClineHub"))?;
        request.headers_mut().insert(
            "Sec-WebSocket-Protocol",
            HeaderValue::from_str(&format!("cline-hub-auth.{}", endpoint.token))
                .map_err(|_| failed("unsafeClineHub"))?,
        );
        let (socket, _) =
            tungstenite::client(request, stream).map_err(|_| failed("clineHubRefused"))?;
        socket.get_ref().set_read_timeout(Some(TICK))?;
        Ok(Self {
            socket,
            client: format!("lazysh-{}", std::process::id()),
        })
    }
    fn send(&mut self, frame: Value) -> Result<()> {
        self.socket
            .send(Message::text(frame.to_string()))
            .map_err(|_| failed("clineHubClosed"))
    }
    fn command(&mut self, id: &str, name: &str, session: &str, payload: Value) -> Result<()> {
        let mut envelope = json!({"version":"v1","command":name,"requestId":id,"clientId":self.client,"payload":payload});
        if !session.is_empty() {
            envelope["sessionId"] = session.into();
        }
        self.send(json!({"kind":"command","envelope":envelope}))
    }
    /// The next frame, or `None` when none arrived within one tick.
    fn receive(&mut self) -> Result<Option<Value>> {
        match self.socket.read() {
            Ok(Message::Text(text)) => Ok(serde_json::from_str(&text).ok()),
            Ok(Message::Close(_)) => Err(failed("clineHubClosed")),
            Ok(_) => Ok(None),
            Err(tungstenite::Error::Io(error))
                if matches!(
                    error.kind(),
                    io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut
                ) =>
            {
                Ok(None)
            }
            Err(_) => Err(failed("clineHubClosed")),
        }
    }
}

/// An approval whose session directory has been asked for.
struct Asked {
    session: String,
    tool: String,
    input: Value,
}

#[derive(Default)]
struct Approvals {
    asked: HashMap<String, Asked>,
    held: HashMap<String, (Pending, Request)>,
    /// Answered, resolved or expired ids: a repeated event never lists one again.
    done: HashSet<String>,
}
impl Approvals {
    fn close(&mut self, id: &str) {
        self.asked.remove(id);
        self.held.remove(id);
        self.done.insert(id.into());
    }
    fn frame(&mut self, hub: &mut Hub, state: &Path, timeout: u16, frame: &Value) -> Result<()> {
        let envelope = &frame["envelope"];
        let payload = &envelope["payload"];
        let text = |value: &Value| value.as_str().unwrap_or_default().to_owned();
        match (frame["kind"].as_str(), envelope["event"].as_str()) {
            (Some("event"), Some("approval.requested")) => {
                let id = text(&payload["approvalId"]);
                let session = text(&payload["sessionId"]);
                if id.is_empty()
                    || id.len() > 256
                    || session.is_empty()
                    || self.done.contains(&id)
                    || self.asked.contains_key(&id)
                    || self.held.contains_key(&id)
                {
                    return Ok(());
                }
                let input = payload["inputJson"]
                    .as_str()
                    .and_then(|input| serde_json::from_str(input).ok())
                    .unwrap_or_default();
                hub.command(
                    &format!("session:{id}"),
                    "session.get",
                    &session,
                    json!({"sessionId":session}),
                )?;
                let tool = text(&payload["toolName"]);
                self.asked.insert(
                    id,
                    Asked {
                        session,
                        tool,
                        input,
                    },
                );
            }
            // Answered in the terminal or by another client, or the terminal is gone.
            (Some("event"), Some("approval.resolved")) => {
                self.close(&text(&payload["approvalId"]));
            }
            _ if frame["kind"] == "reply" => {
                let request = envelope["requestId"].as_str().unwrap_or_default();
                if let Some(id) = request.strip_prefix("session:") {
                    let Some(asked) = self.asked.remove(id) else {
                        return Ok(());
                    };
                    let project = text(&payload["session"]["cwd"]);
                    match hold_cline(
                        state,
                        asked.session,
                        project,
                        asked.tool,
                        asked.input,
                        timeout,
                    ) {
                        Ok(held) => {
                            self.held.insert(id.into(), held);
                        }
                        Err(error) => eprintln!(
                            "A Cline approval stays in its terminal only ({}).",
                            error.class()
                        ),
                    }
                } else if request.starts_with("respond:") && envelope["ok"] != true {
                    eprintln!("Cline did not take an answer: the approval was no longer waiting.");
                }
            }
            _ => {}
        }
        Ok(())
    }
    /// Sends each decision made since the last tick, once, and drops the requests that expired.
    fn answer(&mut self, hub: &mut Hub) -> Result<()> {
        let mut closed = Vec::new();
        for (id, (pending, request)) in &self.held {
            match pending.stored(request)? {
                Some((None, ..)) => continue,
                Some((Some(decision), _, message)) => {
                    let mut answer = json!({"approvalId":id,"approved":decision == "allow"});
                    if let Some(message) = message {
                        answer["reason"] = message.into();
                    }
                    hub.command(
                        &format!("respond:{id}"),
                        "approval.respond",
                        &request.session_id,
                        answer,
                    )?;
                }
                None => {}
            }
            closed.push(id.clone());
        }
        for id in closed {
            self.close(&id);
        }
        Ok(())
    }
}

/// Lists the hub's pending approvals and passes their answers back until the hub goes away.
pub fn watch(state: &Path, data: &Path, timeout: u16) -> Result<()> {
    let mut hub = Hub::connect(&discover(data)?)?;
    let client = hub.client.clone();
    hub.command(
        "register",
        "client.register",
        "",
        json!({"clientId":client,"clientType":"lazysh","displayName":"lazysh"}),
    )?;
    let mut approvals = Approvals::default();
    loop {
        if let Some(frame) = hub.receive()? {
            if frame["envelope"]["requestId"] == "register" {
                if frame["envelope"]["ok"] != true {
                    return Err(failed("clineHubRefused"));
                }
                hub.send(json!({"kind":"stream.subscribe","clientId":client}))?;
                eprintln!("Listing Cline approvals. Stop with Ctrl-C.");
            } else {
                approvals.frame(&mut hub, state, timeout, &frame)?;
            }
        }
        approvals.answer(&mut hub)?;
    }
}
