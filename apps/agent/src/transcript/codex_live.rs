//! What a running Codex turn is doing, read from the app-server daemon its terminal uses (#1611).
//!
//! Codex writes a reply, a proposed plan, a reasoning summary, a command or a file change to the rollout
//! only when it is complete; the daemon announces it as it starts and streams its text in parts. This
//! reader only reads: it never answers a server request (`codex_service` does, when the person asks),
//! and it only joins a thread the daemon already runs. Any missing socket, refusal or unknown shape leaves the conversation as the rollout records it.
use super::codex_conversation::canonical;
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
/// Items shown ahead of the rollout.
const MAX_ITEMS: usize = 4;
/// What they may add to a frame, so that it stays inside its bound next to a full page.
const MAX_ADDED: usize = 384 * 1024;
// shortcut: a longer text stops growing here until Codex records it; raise with the frame bound.
const MAX_HELD: usize = 32 * 1024;
const MAX_PARTS: usize = 32;

#[derive(Default)]
struct Items {
    revision: u64,
    /// Message id as the rollout reader writes it, then the item in the shape the rollout records it.
    held: Vec<(String, Value)>,
    closed: bool,
}

/// As much of `text` as fits in `room` bytes, cut between characters.
fn clip(text: &str, room: usize) -> &str {
    let mut end = text.len().min(room);
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

/// The end of `text` that fits in `room` bytes, cut between characters.
fn tail(text: &str, room: usize) -> &str {
    let mut start = text.len().saturating_sub(room);
    while !text.is_char_boundary(start) {
        start += 1;
    }
    &text[start..]
}

/// The daemon's list of file changes as the map the rollout records, their text bounded together.
fn file_changes(changes: &Value) -> Option<serde_json::Map<String, Value>> {
    let mut room = MAX_HELD;
    let mut recorded = serde_json::Map::new();
    for change in changes.as_array()?.iter().take(MAX_PARTS) {
        let kind = change["kind"]["type"].as_str()?;
        let moved = &change["kind"]["move_path"];
        let mut diff = change["diff"].as_str()?;
        // The daemon names the new path after the diff; the rollout records it only as `move_path`.
        if let Some(moved) = moved.as_str() {
            diff = diff
                .strip_suffix(&format!("\n\nMoved to: {moved}"))
                .unwrap_or(diff);
        }
        let diff = clip(diff, room);
        room -= diff.len();
        let field = if kind == "update" {
            "unified_diff"
        } else {
            "content"
        };
        let mut file = json!({"type":kind,"move_path":moved});
        file[field] = json!(diff);
        recorded.insert(change["path"].as_str()?.to_owned(), file);
    }
    Some(recorded)
}

/// A daemon item as the rollout will record it, so both read the same. `None` for an item that is not
/// shown ahead of its record.
fn recorded(item: &Value) -> Option<Value> {
    let id = item["id"].as_str()?;
    let held = |value: &Value| clip(value.as_str().unwrap_or_default(), MAX_HELD).to_owned();
    Some(match item["type"].as_str()? {
        "agentMessage" => json!({"type":"AgentMessage","id":id,
            "content":[{"type":"text","text":held(&item["text"])}]}),
        "plan" => json!({"type":"Plan","id":id,"text":held(&item["text"])}),
        "reasoning" => {
            let mut room = MAX_HELD;
            let parts: Vec<&str> = item["summary"]
                .as_array()
                .into_iter()
                .flatten()
                .take(MAX_PARTS)
                .map(|part| {
                    let part = clip(part.as_str().unwrap_or_default(), room);
                    room -= part.len();
                    part
                })
                .collect();
            json!({"type":"Reasoning","id":id,"summary_text":parts})
        }
        "commandExecution" => {
            // The daemon gives one quoted line; the rollout records the argument list.
            let argv: Vec<String> = shlex::split(item["command"].as_str()?)?
                .iter()
                .map(|argument| clip(argument, MAX_HELD).to_owned())
                .collect();
            let mut command = json!({"type":"CommandExecution","id":id,"command":argv});
            // A result marks the call as finished, so a running command's output is held beside it.
            if item["status"] == "inProgress" {
                let output = item["aggregatedOutput"].as_str().unwrap_or_default();
                command["live_output"] = json!(tail(output, MAX_HELD));
            } else {
                command["status"] = item["status"].clone();
                command["exit_code"] = item["exitCode"].clone();
                command["aggregated_output"] = json!(held(&item["aggregatedOutput"]));
            }
            command
        }
        "fileChange" => {
            let changes = file_changes(&item["changes"])?;
            let mut change = json!({"type":"FileChange","id":id,"changes":changes});
            if item["status"] != "inProgress" {
                change["status"] = item["status"].clone();
            }
            change
        }
        _ => return None,
    })
}

impl Items {
    /// Where the item of `turn` named as `item` is held, added as `item` when new. The id is the one the
    /// rollout reader gives the recorded message, so the record takes this entry's place.
    fn slot(&mut self, turn: &Value, item: Value) -> Option<&mut Value> {
        let (turn, id) = (turn.as_str()?, item["id"].as_str()?);
        let id = format!("{}:{turn}{id}", turn.len());
        let index = match self.held.iter().position(|(known, _)| *known == id) {
            Some(index) => index,
            None => {
                if self.held.len() == MAX_ITEMS {
                    self.held.remove(0);
                }
                self.held.push((id, item));
                self.held.len() - 1
            }
        };
        self.revision += 1;
        Some(&mut self.held[index].1)
    }

    /// An item of `turn` as the daemon now has it.
    fn put(&mut self, turn: &Value, item: &Value) {
        if let Some(item) = recorded(item) {
            if let Some(held) = self.slot(turn, item.clone()) {
                *held = item;
            }
        }
    }

    /// More output of the running command `id`; the newest of it is what is held.
    fn output(&mut self, turn: &Value, id: &Value, delta: &Value) {
        let (Some(turn), Some(id), Some(delta)) = (turn.as_str(), id.as_str(), delta.as_str())
        else {
            return;
        };
        let id = format!("{}:{turn}{id}", turn.len());
        let Some((_, item)) = self.held.iter_mut().find(|(known, _)| *known == id) else {
            return;
        };
        // Only a command that is still running has this field.
        let Some(held) = item["live_output"].as_str() else {
            return;
        };
        let grown = format!("{held}{delta}");
        item["live_output"] = json!(tail(&grown, MAX_HELD));
        self.revision += 1;
    }

    /// More text for part `part` of the item `id`, a daemon item of type `kind`.
    fn extend(&mut self, turn: &Value, id: &Value, kind: &str, part: &Value, delta: &Value) {
        let part = usize::try_from(part.as_u64().unwrap_or(0)).unwrap_or(MAX_PARTS);
        let (Some(delta), Some(empty)) = (delta.as_str(), recorded(&json!({"type":kind,"id":id})))
        else {
            return;
        };
        let Some(item) = self.slot(turn, empty).filter(|_| part < MAX_PARTS) else {
            return;
        };
        let mut room = MAX_HELD;
        let text = match kind {
            "agentMessage" => &mut item["content"][0]["text"],
            "plan" => &mut item["text"],
            _ => {
                let Some(parts) = item["summary_text"].as_array_mut() else {
                    return;
                };
                let held: usize = parts.iter().filter_map(Value::as_str).map(str::len).sum();
                if parts.len() <= part {
                    parts.resize(part + 1, json!(""));
                }
                room -= held.min(room);
                room += parts[part].as_str().map_or(0, str::len);
                &mut parts[part]
            }
        };
        let held = text.as_str().unwrap_or_default();
        let grown = format!("{held}{}", clip(delta, room.saturating_sub(held.len())));
        *text = json!(grown);
    }
}

fn lock(items: &Mutex<Items>) -> MutexGuard<'_, Items> {
    items
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

#[derive(Default)]
pub(super) struct Live {
    items: Arc<Mutex<Items>>,
    stream: Option<UnixStream>,
    attempted: Option<Instant>,
}

impl Live {
    /// Join or leave the daemon for the conversation recorded at `rollout`, and say how often the items
    /// held for it have changed. It is joined only while the rollout says a turn is running.
    pub(super) fn follow(&mut self, rollout: &Path, running: bool) -> u64 {
        if !running {
            // Dropping closes the connection and forgets its text.
            *self = Self::default();
            return 0;
        }
        let lost = self.stream.is_none() || lock(&self.items).closed;
        if lost && self.attempted.is_none_or(|at| at.elapsed() >= STEP) {
            // A refusal is the ordinary case (no daemon, or a terminal that does not use it).
            self.stream = join(rollout, &self.items).ok();
            self.attempted = Some(Instant::now());
        }
        lock(&self.items).revision
    }

    /// Add the items the rollout has not recorded yet; a recorded one is forgotten for good.
    pub(super) fn append(&self, messages: &mut Vec<Value>) {
        let mut items = lock(&self.items);
        items
            .held
            .retain(|(id, _)| !messages.iter().any(|message| message["id"] == **id));
        let mut room = MAX_ADDED;
        for (id, item) in &items.held {
            let Ok(Some(mut message)) = canonical(item, &Value::Null, false) else {
                continue;
            };
            if let Some(blocks) = message["blocks"].as_array_mut() {
                // Not a result: an app that does not know the field still shows the command running.
                if let Some(output) = item["live_output"].as_str().filter(|text| !text.is_empty()) {
                    blocks[0]["output"] = json!(output);
                }
                blocks.retain(|block| block["type"] == "tool_result" || block["text"] != "");
                if blocks.is_empty() {
                    continue;
                }
            }
            message["id"] = json!(id);
            if let Some(left) = room.checked_sub(message.to_string().len()) {
                room = left;
                messages.push(message);
            }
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

/// The thread a rollout records.
fn thread_of(rollout: &Path) -> io::Result<String> {
    rollout
        .file_stem()
        .and_then(|stem| stem.to_str())
        .and_then(|stem| stem.get(stem.len().checked_sub(36)?..))
        .filter(|id| uuid::Uuid::parse_str(id).is_ok())
        .map(str::to_owned)
        .ok_or_else(refused)
}

/// Connect to the daemon of the Codex home that holds `rollout` and subscribe to `thread`, only if the
/// daemon is running it. Returns what it said of the thread and its newest turn.
pub(super) fn open(rollout: &Path, thread: &str) -> io::Result<(UnixStream, Value)> {
    // `<home>/sessions/<year>/<month>/<day>/rollout-<time>-<thread>.jsonl`
    let sessions = rollout
        .ancestors()
        .nth(4)
        .filter(|path| path.file_name().is_some_and(|name| name == "sessions"));
    let home = sessions.and_then(Path::parent).ok_or_else(refused)?;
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
    Ok((stream, resumed))
}

/// Subscribe to the thread `rollout` records and hold what its running turn adds.
fn join(rollout: &Path, items: &Arc<Mutex<Items>>) -> io::Result<UnixStream> {
    let thread = thread_of(rollout)?;
    if !paginated(rollout)? {
        return Err(refused());
    }
    let (stream, resumed) = open(rollout, &thread)?;
    {
        let mut held = lock(items);
        held.closed = false;
        // What is already under way; a completed item is the rollout's to show.
        let turn = &resumed["initialTurnsPage"]["data"][0];
        for item in turn["items"].as_array().into_iter().flatten() {
            if item["completedAtMs"].is_null() {
                held.put(&turn["id"], item);
            }
        }
    }
    stream.set_read_timeout(None)?;
    let mut reader = stream.try_clone()?;
    let items = items.clone();
    std::thread::spawn(move || {
        while let Ok(message) = receive(&mut reader) {
            let params = &message["params"];
            // A message with an id is a request to the person's terminal: never answered here.
            if !message["id"].is_null() || params["threadId"] != *thread {
                continue;
            }
            let (turn, id, delta) = (&params["turnId"], &params["itemId"], &params["delta"]);
            let grow = |kind, part| lock(&items).extend(turn, id, kind, part, delta);
            match message["method"].as_str() {
                Some("item/agentMessage/delta") => grow("agentMessage", &Value::Null),
                Some("item/plan/delta") => grow("plan", &Value::Null),
                Some("item/commandExecution/outputDelta") => lock(&items).output(turn, id, delta),
                Some("item/reasoning/summaryTextDelta") => {
                    grow("reasoning", &params["summaryIndex"])
                }
                Some("item/started" | "item/completed") => lock(&items).put(turn, &params["item"]),
                Some("thread/closed") => break,
                _ => {}
            }
        }
        lock(&items).closed = true;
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

pub(super) fn send(stream: &mut UnixStream, message: &Value) -> io::Result<()> {
    frame(stream, 1, message.to_string().as_bytes())
}

/// The next JSON message, answering pings on the way.
pub(super) fn receive(stream: &mut UnixStream) -> io::Result<Value> {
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
pub(super) fn call(
    stream: &mut UnixStream,
    id: u64,
    method: &str,
    params: Value,
) -> io::Result<Value> {
    send(stream, &json!({"id":id,"method":method,"params":params}))?;
    for _ in 0..4096 {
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
    fn a_long_text_is_cut_between_characters_and_only_the_newest_items_are_held() {
        let mut items = Items::default();
        let (turn, none) = (json!("t"), Value::Null);
        let long = "a".repeat(MAX_HELD - 1);
        items.extend(&turn, &json!("m1"), "agentMessage", &none, &json!(long));
        let tail = json!("\u{e9}tail");
        items.extend(&turn, &json!("m1"), "agentMessage", &none, &tail);
        assert_eq!(items.held[0].1["content"][0]["text"], json!(long));
        // The bound is for the whole reasoning item, and a part far out is not made.
        let part = |index: usize| json!(index);
        items.extend(&turn, &json!("r"), "reasoning", &part(0), &json!(long));
        items.extend(&turn, &json!("r"), "reasoning", &part(1), &json!("two"));
        items.extend(
            &turn,
            &json!("r"),
            "reasoning",
            &part(MAX_PARTS),
            &json!("far"),
        );
        assert_eq!(items.held[1].1["summary_text"], json!([long, "t"]));
        for id in ["m2", "m3", "m4"] {
            items.extend(&turn, &json!(id), "plan", &none, &json!(id));
        }
        let held: Vec<_> = items.held.iter().map(|(id, _)| id.as_str()).collect();
        assert_eq!(held, ["1:tr", "1:tm2", "1:tm3", "1:tm4"]);
    }

    #[test]
    fn a_running_command_holds_the_newest_output_and_a_finished_one_takes_none() {
        let mut items = Items::default();
        let turn = json!("t");
        let command = |id: &str, status: &str| json!({"type":"commandExecution","id":id,"command":"make","status":status});
        items.put(&turn, &command("c", "inProgress"));
        items.output(&turn, &json!("c"), &json!("\u{e9}".repeat(MAX_HELD / 2)));
        items.output(&turn, &json!("c"), &json!("end"));
        let held = items.held[0].1["live_output"].as_str().unwrap();
        assert!(held.len() <= MAX_HELD && held.ends_with("\u{e9}end"));
        items.put(&turn, &command("done", "completed"));
        let revision = items.revision;
        items.output(&turn, &json!("done"), &json!("late"));
        items.output(&turn, &json!("unknown"), &json!("x"));
        assert_eq!(items.revision, revision);
        assert_eq!(items.held.len(), 2);
    }
}
