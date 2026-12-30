//! Experimental client for a running Rex server: list its terminals, attach one of them in the
//! current terminal, and tell an agent hook which block it runs in. It never starts, stops or changes a server, session or block, and it uses only
//! the methods named here. Contract: `docs/reference/rex-server-api.md` (verified with Rex 1.0.1).
mod filter;
pub use filter::Filter;

use crate::{Error, Result};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::{
    io::{IsTerminal, Read, Write},
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::{net::UnixStream, sync::mpsc};
use tokio_tungstenite::{
    client_async,
    tungstenite::{
        client::IntoClientRequest, http::HeaderValue, protocol::frame::coding::CloseCode,
        Error as Ws, Message,
    },
    WebSocketStream,
};

const CONTROL: &str = "rex.control.v1";
const DATA: &str = "rex.data.terminal.v1";
const API_REVISION: u64 = 31;
const CREATOR: &str = "com.superlogical.terminal";
/// The most screen and scrollback painted on attach; older lines stay on the server.
const MAX_REPLAY: usize = 256 * 1024;
const BLOCK_CLOSED: u16 = 4000;
/// Ctrl+\ as the terminal sends it: plain, kitty keyboard protocol, and modifyOtherKeys.
const DETACH: [&[u8]; 3] = [b"\x1c", b"\x1b[92;5u", b"\x1b[27;5;92~"];

#[derive(clap::Subcommand, Debug)]
pub enum Command {
    /// Print the server's sessions and their terminal blocks as JSON.
    List,
    /// Show and type into one terminal block; Ctrl+\ detaches and leaves it running.
    Attach {
        /// The full block id printed by `rex list`.
        block: String,
    },
}

fn failure(kind: &'static str) -> Error {
    Error::Rex(kind)
}

/// The server's socket: the given path, else where Rex 1.0.1 puts it on Linux.
pub fn socket_path(explicit: Option<PathBuf>) -> Result<PathBuf> {
    if let Some(path) = explicit {
        return Ok(path);
    }
    let set = |name: &str| std::env::var_os(name).filter(|value| !value.is_empty());
    if let Some(directory) = set("REX_RUNTIME_DIR") {
        return Ok(PathBuf::from(directory).join("server.sock"));
    }
    let runtime = set("XDG_RUNTIME_DIR").map(|dir| PathBuf::from(dir).join("rex/server.sock"));
    let state = dirs::home_dir().map(|home| home.join(".local/state/rex/run/server.sock"));
    [runtime, state]
        .into_iter()
        .flatten()
        .find(|path| path.exists())
        .ok_or_else(|| failure("RexUnavailable"))
}

type Socket = WebSocketStream<UnixStream>;

async fn open(socket: &Path, route: &str, protocol: &'static str) -> Result<Socket> {
    let stream = UnixStream::connect(socket)
        .await
        .map_err(|_| failure("RexUnavailable"))?;
    let mut request = format!("ws://localhost{route}")
        .into_client_request()
        .map_err(|_| failure("RexProtocol"))?;
    request
        .headers_mut()
        .insert("Sec-WebSocket-Protocol", HeaderValue::from_static(protocol));
    match client_async(request, stream).await {
        Ok((socket, _)) => Ok(socket),
        Err(Ws::Http(response)) if response.status() == 403 => Err(failure("RexRefused")),
        Err(_) => Err(failure("RexProtocol")),
    }
}

struct Control {
    socket: Socket,
    next: u64,
}

impl Control {
    async fn connect(path: &Path) -> Result<Self> {
        let mut control = Self {
            socket: open(path, "/api/control", CONTROL).await?,
            next: 0,
        };
        control
            .send(json!({"type": "hello", "api_revision": API_REVISION,
                "api_min_revision": API_REVISION,
                "client": {"kind": "cli", "name": "lazysh-agent", "version": env!("CARGO_PKG_VERSION")}}))
            .await?;
        let welcome = control.receive().await?;
        if welcome["type"] != "welcome" || welcome["protocol"] != CONTROL {
            return Err(failure("RexProtocol"));
        }
        Ok(control)
    }

    async fn send(&mut self, message: Value) -> Result<()> {
        self.socket
            .send(Message::text(message.to_string()))
            .await
            .map_err(|_| failure("RexStreamLost"))
    }

    async fn receive(&mut self) -> Result<Value> {
        loop {
            match self.socket.next().await {
                Some(Ok(Message::Text(text))) => {
                    return serde_json::from_str(&text).map_err(|_| failure("RexProtocol"))
                }
                // A revision the server cannot serve closes the connection before the welcome.
                Some(Ok(Message::Close(_))) | None => return Err(failure("RexStreamLost")),
                Some(Ok(_)) => {}
                Some(Err(_)) => return Err(failure("RexStreamLost")),
            }
        }
    }

    /// One request and its response. Requests are never concurrent, so typed text keeps its order.
    async fn call(&mut self, method: &str, payload: Value) -> Result<Value> {
        self.next += 1;
        let id = self.next.to_string();
        self.send(json!({"type": "request", "id": id, "method": method, "payload": payload}))
            .await?;
        loop {
            let mut reply = self.receive().await?;
            if reply["type"] != "response" || reply["id"] != id.as_str() {
                continue;
            }
            return match reply["error"]["code"].as_str() {
                None => Ok(reply["payload"].take()),
                Some("not_found" | "session_not_found") => Err(failure("RexNotFound")),
                Some("refused") => Err(failure("RexRefused")),
                Some(_) => Err(failure("RexRequestFailed")),
            };
        }
    }

    async fn close(mut self) {
        // A close frame ends the client at once, which hands block ownership back.
        let _ = self.socket.close(None).await;
        while matches!(self.socket.next().await, Some(Ok(_))) {}
    }
}

/// `<kind>:<uuid>`, the only shape of id that is sent back to the server or accepted from a person.
fn is_id(value: &str, kind: &str) -> bool {
    value
        .strip_prefix(kind)
        .and_then(|rest| rest.strip_prefix(':'))
        .is_some_and(|id| id.len() == 36 && id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-'))
}

/// Labels are chosen by anyone on the host: no control or direction characters, bounded length.
fn label(value: &Value) -> String {
    value
        .as_str()
        .unwrap_or_default()
        .chars()
        .filter(|&c| {
            !c.is_control()
                && !matches!(c, '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
        .take(200)
        .collect()
}

/// Every session with its terminal blocks; the connection stays attached to none but `keep`'s.
async fn sessions(
    control: &mut Control,
    keep: Option<&str>,
) -> Result<(Vec<Value>, Option<String>)> {
    let listed = control.call("session.list", json!({})).await?;
    let mut all = Vec::new();
    for session in listed["sessions"].as_array().into_iter().flatten() {
        let Some(id) = session["session_id"]
            .as_str()
            .filter(|id| is_id(id, "session"))
        else {
            continue;
        };
        let target = json!({ "session_id": id });
        // A session can end between the listing and here.
        match control.call("session.attach", target.clone()).await {
            Err(Error::Rex("RexNotFound")) => continue,
            attached => attached?,
        };
        let blocks = control.call("session.list_blocks", target.clone()).await?;
        let blocks: Vec<Value> = blocks["blocks"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|block| block["creator_name"] == CREATOR)
            .filter_map(|block| {
                let block_id = block["block_id"].as_str().filter(|id| is_id(id, "block"))?;
                Some(json!({"id": block_id, "label": label(&block["label"]),
                    "placement": label(&block["placement"])}))
            })
            .collect();
        if keep.is_some_and(|keep| blocks.iter().any(|block| block["id"] == keep)) {
            return Ok((all, Some(id.to_owned())));
        }
        control.call("session.detach", target).await?;
        all.push(json!({"id": id, "label": label(&session["label"]), "blocks": blocks}));
    }
    Ok((all, None))
}

pub async fn list(socket: &Path) -> Result<Value> {
    let mut control = Control::connect(socket).await?;
    let result = sessions(&mut control, None).await;
    control.close().await;
    Ok(json!({"schemaVersion": 1, "sessions": result?.0}))
}

#[derive(Debug)]
pub enum Input {
    Bytes(Vec<u8>),
    Resize { columns: u16, rows: u16 },
}

#[derive(Debug, PartialEq, Eq)]
pub enum End {
    /// The person detached or the input ended; the block keeps running.
    Detached,
    /// The block's program exited.
    Exited(i64),
    /// The block or its session was closed.
    Closed,
}

struct Attachment {
    control: Control,
    /// `session_id` and `block_id`, which every block method takes.
    session: String,
    block: String,
}

impl Attachment {
    async fn terminal(&mut self, method: &str, args: Value) -> Result<Value> {
        let payload = json!({"session_id": self.session, "block_id": self.block, "args": args});
        self.control
            .call(&format!("{CREATOR}.{method}"), payload)
            .await
    }

    async fn resize(&mut self, columns: u16, rows: u16) -> Result<()> {
        if columns > 0 && rows > 0 {
            self.terminal("resize", json!({"columns": columns, "rows": rows}))
                .await?;
        }
        Ok(())
    }

    /// The screen and the newest scrollback as escape sequences that redraw them.
    async fn replay(&mut self) -> Result<String> {
        let mut first = self
            .terminal(
                "format",
                json!({"format": "vt", "extra_modes": true, "extra_cursor": true,
                    "extra_keyboard": true, "extra_kitty_keyboard": true,
                    "extra_scrolling_region": true, "extra_style": true, "max_bytes": MAX_REPLAY}),
            )
            .await?;
        let content = match first["content"].take() {
            Value::String(content) => content,
            _ => return Err(failure("RexProtocol")),
        };
        let (Some(id), Some(total)) = (first["id"].as_u64(), first["total"].as_u64()) else {
            return Ok(content);
        };
        let mut offset = total.saturating_sub(MAX_REPLAY as u64);
        let mut tail = String::new();
        while offset < total {
            let part = self
                .terminal(
                    "blob_read",
                    json!({"id": id, "offset": offset, "max_bytes": MAX_REPLAY}),
                )
                .await?;
            let data = part["data"]
                .as_str()
                .ok_or_else(|| failure("RexProtocol"))?;
            if data.is_empty() {
                break;
            }
            offset += data.len() as u64;
            tail.push_str(data);
        }
        // The first part starts with the terminal modes; the tail starts in the middle of a line.
        let start = tail.find('\n').map_or(0, |end| end + 1);
        Ok(format!("{}{}", leading_modes(&content), &tail[start..]))
    }

    /// Opens the block's output stream; returns it with the channel nonce that marks Rex messages.
    async fn stream(&mut self, socket: &Path) -> Result<(Socket, u64)> {
        let ticket = self
            .control
            .call(
                "data.connect",
                json!({"session_id": self.session, "block_id": self.block,
                    "data_ref_id": "terminal", "subprotocol": DATA}),
            )
            .await?;
        let mut hello = vec![1];
        hello.extend(
            base64::Engine::decode(
                &base64::engine::general_purpose::URL_SAFE_NO_PAD,
                ticket["ticket"].as_str().unwrap_or_default(),
            )
            .map_err(|_| failure("RexProtocol"))?,
        );
        let mut data = open(socket, "/api/data", DATA).await?;
        data.send(Message::binary(hello))
            .await
            .map_err(|_| failure("RexStreamLost"))?;
        match data.next().await {
            Some(Ok(Message::Binary(welcome))) if welcome.len() == 32 && welcome[0] == 0x81 => {
                let nonce = u64::from_le_bytes(welcome[24..].try_into().expect("eight bytes"));
                Ok((data, nonce))
            }
            Some(Ok(Message::Binary(reply))) if reply.first() == Some(&0x82) => {
                Err(failure("RexRefused"))
            }
            _ => Err(failure("RexProtocol")),
        }
    }
}

fn leading_modes(content: &str) -> &str {
    let mut end = 0;
    while let Some(rest) = content[end..].strip_prefix("\x1b[") {
        let body = rest.trim_start_matches(|c: char| c == '?' || c == ';' || c.is_ascii_digit());
        let Some(after) = body.strip_prefix(['h', 'l']) else {
            break;
        };
        end = content.len() - after.len();
    }
    &content[..end]
}

/// Text for `terminal.write` from typed bytes, keeping an unfinished UTF-8 character for later.
fn typed(pending: &mut Vec<u8>, bytes: &[u8]) -> String {
    pending.extend_from_slice(bytes);
    let complete = match std::str::from_utf8(pending) {
        Err(error) if error.error_len().is_none() => error.valid_up_to(),
        _ => pending.len(),
    };
    // shortcut: `write` takes text, so bytes that are not UTF-8 (X10 mouse reports) are replaced.
    let text = String::from_utf8_lossy(&pending[..complete]).into_owned();
    pending.drain(..complete);
    text
}

fn detach_at(bytes: &[u8]) -> Option<usize> {
    DETACH
        .iter()
        .filter_map(|key| bytes.windows(key.len()).position(|window| window == *key))
        .min()
}

fn emit(out: &mut impl Write, bytes: &[u8]) -> Result<()> {
    out.write_all(bytes)?;
    Ok(out.flush()?)
}

async fn relay(
    attachment: &mut Attachment,
    data: &mut Socket,
    filter: &mut Filter,
    nonce: u64,
    input: &mut mpsc::Receiver<Input>,
    out: &mut impl Write,
) -> Result<End> {
    // The stream opens with a binary snapshot; program output starts at the first Rex message.
    let marker = format!("\x1b_rex1;{nonce};").into_bytes();
    let mut snapshot: Option<Vec<u8>> = Some(Vec::new());
    let mut unfinished = Vec::new();
    loop {
        tokio::select! {
            message = data.next() => match message {
                Some(Ok(Message::Binary(bytes))) => {
                    let mut visible = Vec::new();
                    let exited = match snapshot.as_mut() {
                        None => filter.push(&bytes, &mut visible),
                        Some(held) => {
                            held.extend_from_slice(&bytes);
                            match held.windows(marker.len()).position(|w| w == marker) {
                                Some(at) => {
                                    let exited = filter.push(&held[at..], &mut visible);
                                    snapshot = None;
                                    exited
                                }
                                None => {
                                    held.drain(..held.len().saturating_sub(marker.len() - 1));
                                    None
                                }
                            }
                        }
                    };
                    emit(out, &visible)?;
                    if let Some(code) = exited {
                        return Ok(End::Exited(code));
                    }
                }
                Some(Ok(Message::Close(Some(frame)))) if frame.code == CloseCode::from(BLOCK_CLOSED) => {
                    return Ok(End::Closed)
                }
                Some(Ok(Message::Ping(_) | Message::Pong(_))) => {}
                _ => return Err(failure("RexStreamLost")),
            },
            // Events are not used; reading keeps pings answered and the server's queue empty.
            message = attachment.control.socket.next() => match message {
                Some(Ok(Message::Close(_))) | Some(Err(_)) | None => {
                    return Err(failure("RexStreamLost"))
                }
                Some(Ok(_)) => {}
            },
            received = input.recv() => match received {
                None => return Ok(End::Detached),
                Some(Input::Resize { columns, rows }) => attachment.resize(columns, rows).await?,
                Some(Input::Bytes(bytes)) => {
                    let detach = detach_at(&bytes);
                    let text = typed(&mut unfinished, &bytes[..detach.unwrap_or(bytes.len())]);
                    if !text.is_empty() {
                        match attachment.terminal("write", json!({ "data": text })).await {
                            // The block closed while the key was on its way.
                            Err(Error::Rex("RexNotFound")) => return Ok(End::Closed),
                            written => written?,
                        };
                    }
                    if detach.is_some() {
                        return Ok(End::Detached);
                    }
                }
            },
        }
    }
}

/// Paints the attached block, then relays it until it ends.
async fn show(
    attachment: &mut Attachment,
    socket: &Path,
    size: Option<(u16, u16)>,
    input: &mut mpsc::Receiver<Input>,
    out: &mut impl Write,
) -> Result<End> {
    if let Some((columns, rows)) = size {
        let claim = json!({"session_id": attachment.session,
            "block_ids": [attachment.block], "mode": "take"});
        attachment.control.call("session.own_block", claim).await?;
        attachment.resize(columns, rows).await?;
    }
    let replay = attachment.replay().await?;
    let (mut data, nonce) = attachment.stream(socket).await?;
    let mut filter = Filter::default();
    filter.set_nonce(nonce);
    let mut painted = b"\x1b[0m\x1b[H\x1b[2J".to_vec();
    filter.push(replay.as_bytes(), &mut painted);
    emit(out, &painted)?;
    let end = relay(attachment, &mut data, &mut filter, nonce, input, out).await;
    let _ = data.close(None).await;
    // Leave the local terminal as a shell expects it, whatever the block's program had set.
    emit(out, filter.reset().as_bytes())?;
    end
}

/// The given terminal block over this connection, or nothing when the server has none with that id.
async fn find(mut control: Control, block: &str) -> Result<Option<Attachment>> {
    let Some(session) = sessions(&mut control, Some(block)).await?.1 else {
        control.close().await;
        return Ok(None);
    };
    Ok(Some(Attachment {
        control,
        session,
        block: block.to_owned(),
    }))
}

/// Where a hook runs, as far as Rex is concerned.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum HookPane {
    /// The hook's terminal is this block's own terminal: `rex:<block id>`.
    Block(String),
    /// No block is named, or the server shows that the hook runs on another terminal.
    Elsewhere,
    /// A block is named and nothing proves or disproves it.
    Unknown,
}

/// `REX_BLOCK` only says where a process tree started: a multiplexer or a detached program started in a block inherits it,
/// and a closed block leaves it behind. So the block is named only when the server still runs it and its program is on the
/// hook's own terminal.
pub(crate) fn hook_pane() -> HookPane {
    let Some(block) = std::env::var("REX_BLOCK")
        .ok()
        .filter(|block| is_id(block, "block"))
    else {
        return HookPane::Elsewhere;
    };
    let ask = || -> Result<Option<Value>> {
        let socket = socket_path(None)?;
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()?;
        // A hook holds up the agent, so a silent server is not waited for.
        runtime.block_on(async {
            tokio::time::timeout(Duration::from_secs(2), process(&socket, &block))
                .await
                .map_err(|_| failure("RexUnavailable"))?
        })
    };
    let (Some(own), Ok(process)) = (crate::pane_tty(), ask()) else {
        return HookPane::Unknown;
    };
    // No such block: the variable is left over.
    let Some(process) = process else {
        return HookPane::Elsewhere;
    };
    let terminal = process["child"]["pid"]
        .as_u64()
        .filter(|_| process["last_exit"].is_null())
        .and_then(|pid| crate::pane_tty::of(u32::try_from(pid).ok()?));
    match terminal {
        Some(terminal) if terminal.device == own.device => HookPane::Block(format!("rex:{block}")),
        Some(_) => HookPane::Elsewhere,
        None => HookPane::Unknown,
    }
}

/// What the server reports about the program of one block, if it has that block.
async fn process(socket: &Path, block: &str) -> Result<Option<Value>> {
    let Some(mut attachment) = find(Control::connect(socket).await?, block).await? else {
        return Ok(None);
    };
    let process = attachment.terminal("process", json!({})).await;
    attachment.control.close().await;
    process.map(Some)
}

/// Attaches one block. With a `size`, this client takes the block's size until it leaves, and Rex
/// then gives it back to the previous owner.
pub async fn attach(
    socket: &Path,
    block: &str,
    size: Option<(u16, u16)>,
    mut input: mpsc::Receiver<Input>,
    out: &mut impl Write,
) -> Result<End> {
    if !is_id(block, "block") {
        return Err(Error::InvalidArgument);
    }
    let Some(mut attachment) = find(Control::connect(socket).await?, block).await? else {
        return Err(failure("RexNotFound"));
    };
    let end = show(&mut attachment, socket, size, &mut input, out).await;
    attachment.control.close().await;
    end
}

/// Raw mode on standard input for as long as this value lives.
struct Raw(libc::termios);

impl Raw {
    fn enable() -> Result<Self> {
        // SAFETY: `termios` is plain data that `tcgetattr` fills in for a file descriptor we own.
        unsafe {
            let mut saved: libc::termios = std::mem::zeroed();
            if libc::tcgetattr(libc::STDIN_FILENO, &mut saved) != 0 {
                return Err(std::io::Error::last_os_error().into());
            }
            let mut raw = saved;
            libc::cfmakeraw(&mut raw);
            if libc::tcsetattr(libc::STDIN_FILENO, libc::TCSANOW, &raw) != 0 {
                return Err(std::io::Error::last_os_error().into());
            }
            Ok(Self(saved))
        }
    }
}

impl Drop for Raw {
    fn drop(&mut self) {
        // SAFETY: restores the settings read from the same descriptor.
        unsafe { libc::tcsetattr(libc::STDIN_FILENO, libc::TCSANOW, &self.0) };
    }
}

fn window_size() -> Option<(u16, u16)> {
    // SAFETY: TIOCGWINSZ writes one `winsize` through the pointer.
    unsafe {
        let mut size: libc::winsize = std::mem::zeroed();
        (libc::ioctl(libc::STDOUT_FILENO, libc::TIOCGWINSZ, &mut size) == 0)
            .then_some((size.ws_col, size.ws_row))
    }
}

async fn attach_here(socket: &Path, block: &str) -> Result<End> {
    use tokio::signal::unix::{signal, SignalKind};
    // Attaching the terminal this runs in would feed its own output back to itself.
    if std::env::var("REX_BLOCK").is_ok_and(|own| own == block) {
        return Err(failure("RexSameBlock"));
    }
    let interactive = std::io::stdin().is_terminal() && std::io::stdout().is_terminal();
    let _raw = interactive.then(Raw::enable).transpose()?;
    let (sender, receiver) = mpsc::channel(16);
    let keys = sender.clone();
    // A thread, because a pending standard input read must not hold up the exit.
    std::thread::spawn(move || {
        let mut buffer = [0; 4096];
        while let Ok(length @ 1..) = std::io::stdin().lock().read(&mut buffer) {
            if keys
                .blocking_send(Input::Bytes(buffer[..length].to_vec()))
                .is_err()
            {
                break;
            }
        }
        // End of input detaches.
        let _ = keys.blocking_send(Input::Bytes(DETACH[0].to_vec()));
    });
    let size = interactive.then(window_size).flatten();
    if interactive {
        let mut changes = signal(SignalKind::window_change())?;
        tokio::spawn(async move {
            while changes.recv().await.is_some() {
                if let Some((columns, rows)) = window_size() {
                    let _ = sender.send(Input::Resize { columns, rows }).await;
                }
            }
        });
    }
    attach(socket, block, size, receiver, &mut std::io::stdout()).await
}

pub fn run(socket: Option<PathBuf>, command: Command) -> Result<()> {
    let socket = socket_path(socket)?;
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    match command {
        Command::List => {
            let listed = runtime.block_on(list(&socket))?;
            writeln!(std::io::stdout(), "{listed}")?;
        }
        Command::Attach { block } => match runtime.block_on(attach_here(&socket, &block))? {
            End::Detached => eprintln!("lazysh-agent: detached; the terminal keeps running"),
            End::Exited(code) => eprintln!("lazysh-agent: the program exited with status {code}"),
            End::Closed => eprintln!("lazysh-agent: the block was closed"),
        },
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn typed_text_keeps_split_characters_and_stops_at_the_detach_key() {
        let mut pending = Vec::new();
        let euro = "a€".as_bytes();
        assert_eq!(typed(&mut pending, &euro[..2]), "a");
        assert_eq!(typed(&mut pending, &euro[2..]), "€");
        assert_eq!(typed(&mut pending, b"\xff!"), "\u{fffd}!");
        assert_eq!(detach_at(b"ab\x1ccd"), Some(2));
        assert_eq!(detach_at(b"x\x1b[92;5u"), Some(1));
        assert_eq!(detach_at(b"\x1b[92u"), None);
    }

    #[test]
    fn only_the_modes_that_open_a_replay_are_repeated_before_its_tail() {
        assert_eq!(
            leading_modes("\x1b[?1049h\x1b[?2004h\x1b[2Ctext"),
            "\x1b[?1049h\x1b[?2004h"
        );
        assert_eq!(leading_modes("plain"), "");
    }
}
