//! The growing reply of a running Codex turn, read from the app-server daemon its terminal uses (#1611).
//!
//! Codex writes a reply to the rollout only when it is complete; the daemon streams it in parts. This
//! client only reads: it never answers a server request, and it only joins a thread the daemon already
//! runs. Any missing socket, refusal or unknown shape leaves the conversation as the rollout records it.
use super::window::fit;
use base64::Engine;
use serde_json::{json, Value};
use std::{
    io::{self, BufRead, BufReader, Read, Write},
    os::unix::{fs::MetadataExt, net::UnixStream},
    path::Path,
    sync::{Arc, Mutex, MutexGuard},
    time::{Duration, Instant},
};

/// A provider no configuration names. A running thread ignores it on `thread/resume`; a thread that is
/// not running fails to load with it, instead of being started from disk.
const UNLOADABLE_PROVIDER: &str = "lazysh-existing-only";
/// The daemon keeps a connection of this name out of the client identity it sends with the person's
/// model requests; any other name would replace it.
const CLIENT: &str = "codex_app_server_daemon";
const STEP: Duration = Duration::from_secs(2);
const MAX_WIRE: usize = 8 * 1024 * 1024;
/// Replies shown ahead of the rollout; with `MAX_REPLY` they stay inside a frame next to a full page.
const MAX_REPLIES: usize = 2;
// shortcut: a longer reply stops growing here until Codex records it; raise with the frame bound.
const MAX_REPLY: usize = 32 * 1024;

#[derive(Default)]
struct Replies {
    revision: u64,
    /// Message id as the rollout reader writes it, then the text so far.
    texts: Vec<(String, String)>,
    closed: bool,
}

impl Replies {
    /// The text of `item` in `turn`, replaced or extended. The id is the one the rollout reader gives the
    /// recorded message, so the record takes this entry's place.
    fn write(&mut self, turn: &Value, item: &Value, text: &Value, extend: bool) {
        let (Some(turn), Some(item), Some(text)) = (turn.as_str(), item.as_str(), text.as_str())
        else {
            return;
        };
        let id = format!("{}:{turn}{item}", turn.len());
        let index = match self.texts.iter().position(|(known, _)| *known == id) {
            Some(index) => index,
            None => {
                if self.texts.len() == MAX_REPLIES {
                    self.texts.remove(0);
                }
                self.texts.push((id, String::new()));
                self.texts.len() - 1
            }
        };
        let held = &mut self.texts[index].1;
        if !extend {
            held.clear();
        }
        let mut end = text.len().min(MAX_REPLY.saturating_sub(held.len()));
        while !text.is_char_boundary(end) {
            end -= 1;
        }
        held.push_str(&text[..end]);
        self.revision += 1;
    }
}

fn lock(replies: &Mutex<Replies>) -> MutexGuard<'_, Replies> {
    replies
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

#[derive(Default)]
pub(super) struct Live {
    replies: Arc<Mutex<Replies>>,
    stream: Option<UnixStream>,
    attempted: Option<Instant>,
}

impl Live {
    /// Join or leave the daemon for the conversation recorded at `rollout`, and say how often the text
    /// held for it has changed. It is joined only while the rollout says a turn is running.
    pub(super) fn follow(&mut self, rollout: &Path, running: bool) -> u64 {
        if !running {
            // Dropping closes the connection and forgets its text.
            *self = Self::default();
            return 0;
        }
        let lost = self.stream.is_none() || lock(&self.replies).closed;
        if lost && self.attempted.is_none_or(|at| at.elapsed() >= STEP) {
            // A refusal is the ordinary case (no daemon, or a terminal that does not use it).
            self.stream = join(rollout, &self.replies).ok();
            self.attempted = Some(Instant::now());
        }
        lock(&self.replies).revision
    }

    /// Add the replies the rollout has not recorded yet; a recorded one is forgotten for good.
    pub(super) fn append(&self, messages: &mut Vec<Value>) {
        let mut replies = lock(&self.replies);
        replies
            .texts
            .retain(|(id, _)| !messages.iter().any(|message| message["id"] == **id));
        for (id, text) in replies.texts.iter().filter(|(_, text)| !text.is_empty()) {
            let mut message =
                json!({"id":id,"role":"assistant","blocks":[{"type":"text","text":text}]});
            fit(&mut message);
            messages.push(message);
        }
    }
}

impl Drop for Live {
    fn drop(&mut self) {
        if let Some(stream) = &self.stream {
            let _ = stream.shutdown(std::net::Shutdown::Both);
        }
    }
}

fn refused() -> io::Error {
    io::ErrorKind::Unsupported.into()
}

/// Only a paginated rollout records a reply under the id the daemon streams it with; on any other the
/// recorded reply would show a second time.
fn paginated(rollout: &Path) -> io::Result<bool> {
    let mut first = String::new();
    let file = super::open_transcript(rollout).map_err(|_| refused())?;
    BufReader::new(file.take(MAX_WIRE as u64)).read_line(&mut first)?;
    Ok(serde_json::from_str::<Value>(&first)?["payload"]["history_mode"] == "paginated")
}

/// Connect to the daemon of the Codex home that holds `rollout` and subscribe to its thread.
fn join(rollout: &Path, replies: &Arc<Mutex<Replies>>) -> io::Result<UnixStream> {
    // `<home>/sessions/<year>/<month>/<day>/rollout-<time>-<thread>.jsonl`
    let sessions = rollout
        .ancestors()
        .nth(4)
        .filter(|path| path.file_name().is_some_and(|name| name == "sessions"));
    let home = sessions.and_then(Path::parent).ok_or_else(refused)?;
    let thread = rollout
        .file_stem()
        .and_then(|stem| stem.to_str())
        .and_then(|stem| stem.get(stem.len().checked_sub(36)?..))
        .filter(|id| uuid::Uuid::parse_str(id).is_ok())
        .ok_or_else(refused)?
        .to_owned();
    if !paginated(rollout)? {
        return Err(refused());
    }
    // The socket is a link to a short path, as a Unix socket name is bounded.
    let socket = std::fs::canonicalize(home.join("app-server-control/app-server-control.sock"))?;
    // The link's target is in a shared temporary directory: speak only to a socket this user made.
    // SAFETY: geteuid has no preconditions.
    if std::fs::metadata(&socket)?.uid() != unsafe { libc::geteuid() } {
        return Err(refused());
    }
    let mut stream = UnixStream::connect(socket)?;
    stream.set_read_timeout(Some(STEP))?;
    stream.set_write_timeout(Some(STEP))?;
    upgrade(&mut stream)?;
    call(
        &mut stream,
        1,
        "initialize",
        json!({"clientInfo":{"name":CLIENT,"title":"lazysh","version":env!("CARGO_PKG_VERSION")},
            "capabilities":{"experimentalApi":true}}),
    )?;
    send(&mut stream, &json!({"method":"initialized"}))?;
    let loaded = call(&mut stream, 2, "thread/loaded/list", json!({}))?;
    if !loaded["data"]
        .as_array()
        .is_some_and(|ids| ids.iter().any(|id| *id == *thread))
    {
        return Err(refused());
    }
    let resumed = call(
        &mut stream,
        3,
        "thread/resume",
        json!({"threadId":thread,"modelProvider":UNLOADABLE_PROVIDER,"excludeTurns":true,
            "initialTurnsPage":{"limit":1,"itemsView":"full","sortDirection":"desc"}}),
    )?;
    if resumed["modelProvider"] == UNLOADABLE_PROVIDER
        || resumed["thread"]["status"]["type"] != "active"
    {
        return Err(refused());
    }
    {
        let mut held = lock(replies);
        held.closed = false;
        // The reply already under way; a completed one is the rollout's to show.
        let turn = &resumed["initialTurnsPage"]["data"][0];
        for item in turn["items"].as_array().into_iter().flatten() {
            if item["type"] == "agentMessage" && item["completedAtMs"].is_null() {
                held.write(&turn["id"], &item["id"], &item["text"], false);
            }
        }
    }
    stream.set_read_timeout(None)?;
    let mut reader = stream.try_clone()?;
    let replies = replies.clone();
    std::thread::spawn(move || {
        while let Ok(message) = receive(&mut reader) {
            let params = &message["params"];
            // A message with an id is a request to the person's terminal: never answered here.
            if !message["id"].is_null() || params["threadId"] != *thread {
                continue;
            }
            let item = &params["item"];
            match message["method"].as_str() {
                Some("item/agentMessage/delta") => lock(&replies).write(
                    &params["turnId"],
                    &params["itemId"],
                    &params["delta"],
                    true,
                ),
                Some("item/started" | "item/completed") if item["type"] == "agentMessage" => {
                    lock(&replies).write(&params["turnId"], &item["id"], &item["text"], false)
                }
                Some("thread/closed") => break,
                _ => {}
            }
        }
        lock(&replies).closed = true;
    });
    Ok(stream)
}

/// The control socket speaks WebSocket; this is the client's opening handshake.
fn upgrade(stream: &mut UnixStream) -> io::Result<()> {
    let key = base64::engine::general_purpose::STANDARD.encode(uuid::Uuid::new_v4().as_bytes());
    write!(
        stream,
        "GET / HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\
         Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: {key}\r\n\r\n"
    )?;
    let mut head = Vec::new();
    let mut byte = [0];
    while !head.ends_with(b"\r\n\r\n") {
        stream.read_exact(&mut byte)?;
        head.push(byte[0]);
        if head.len() > 4096 {
            return Err(refused());
        }
    }
    head.starts_with(b"HTTP/1.1 101")
        .then_some(())
        .ok_or_else(refused)
}

/// One final client frame. Its mask is zero, which leaves the payload as it is; masking guards
/// against proxies, and a local socket has none.
fn frame(stream: &mut UnixStream, opcode: u8, payload: &[u8]) -> io::Result<()> {
    let mut bytes = vec![0x80 | opcode];
    match u16::try_from(payload.len()) {
        Ok(length @ ..=125) => bytes.push(0x80 | length as u8),
        Ok(length) => {
            bytes.push(0x80 | 126);
            bytes.extend(length.to_be_bytes());
        }
        Err(_) => return Err(refused()),
    }
    bytes.extend([0; 4]);
    bytes.extend(payload);
    stream.write_all(&bytes)
}

fn send(stream: &mut UnixStream, message: &Value) -> io::Result<()> {
    frame(stream, 1, message.to_string().as_bytes())
}

/// The next JSON message, answering pings on the way.
fn receive(stream: &mut UnixStream) -> io::Result<Value> {
    let mut message = Vec::new();
    loop {
        let mut head = [0; 2];
        stream.read_exact(&mut head)?;
        let length = match head[1] & 0x7f {
            126 => {
                let mut bytes = [0; 2];
                stream.read_exact(&mut bytes)?;
                u64::from(u16::from_be_bytes(bytes))
            }
            127 => {
                let mut bytes = [0; 8];
                stream.read_exact(&mut bytes)?;
                u64::from_be_bytes(bytes)
            }
            short => u64::from(short),
        };
        // A server frame is never masked.
        if head[1] & 0x80 != 0 || length > (MAX_WIRE - message.len()) as u64 {
            return Err(refused());
        }
        let mut payload = vec![0; length as usize];
        stream.read_exact(&mut payload)?;
        match head[0] & 0x0f {
            0 | 1 => {
                message.extend(payload);
                if head[0] & 0x80 != 0 {
                    return serde_json::from_slice(&message).map_err(io::Error::from);
                }
            }
            9 => frame(stream, 10, &payload)?,
            10 => {}
            _ => return Err(io::ErrorKind::ConnectionAborted.into()),
        }
    }
}

/// One request and its result; notifications ahead of the response are already part of it.
fn call(stream: &mut UnixStream, id: u64, method: &str, params: Value) -> io::Result<Value> {
    send(stream, &json!({"id":id,"method":method,"params":params}))?;
    for _ in 0..256 {
        let mut message = receive(stream)?;
        if message["id"] == id && message["method"].is_null() {
            return message
                .get_mut("result")
                .map(Value::take)
                .ok_or_else(refused);
        }
    }
    Err(refused())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_long_reply_is_cut_between_characters_and_only_the_newest_replies_are_held() {
        let mut replies = Replies::default();
        let turn = json!("t");
        let long = "a".repeat(MAX_REPLY - 1);
        replies.write(&turn, &json!("m1"), &json!(long), false);
        replies.write(&turn, &json!("m1"), &json!("\u{e9}tail"), true);
        assert_eq!(replies.texts[0].1, long);
        replies.write(&turn, &json!("m2"), &json!("two"), false);
        replies.write(&turn, &json!("m3"), &json!("three"), false);
        let held: Vec<_> = replies.texts.iter().map(|(id, _)| id.as_str()).collect();
        assert_eq!(held, ["1:tm2", "1:tm3"]);
    }
}
