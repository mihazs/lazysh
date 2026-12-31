//! Display-owned tmux navigation. The retained channel is the server epoch:
//! interruption retires it; it is never replaced by a fresh CLI connection.
use crate::{
    app_lock::AccessLease,
    ssh::{self, AccessResult, AppState, Result, SshError, SshHandle},
    tmux_server::Binary,
};
use futures_util::future::BoxFuture;
use russh::{client, ChannelMsg};
use serde::Serialize;
use std::{collections::BTreeMap, sync::Arc, time::Duration};
use tauri::State;
use tokio::sync::{mpsc, oneshot, watch};

#[path = "tmux_chat.rs"]
pub(crate) mod chat;

const LIMIT: usize = 1024 * 1024;
/// One row per pane. Names and titles are quoted, control characters are replaced and the pane's title and command are cut to 64 columns,
/// so no program can break the framing or the row budget. tmux's default pane title is the host name: it is not a title.
const TREE: &str = "list-panes -a -F '#{session_id}|#{q;s/#{l:[[:cntrl:]]}/?/:session_name}|#{window_id}|#{window_index}|#{q;s/#{l:[[:cntrl:]]}/?/:window_name}|#{m/r:[[:cntrl:]],#{session_name}}|#{window_zoomed_flag}|#{pane_id}|#{pane_index}|#{?#{==:#{pane_title},#{host}},,#{=64;q;s/#{l:[[:cntrl:]]}/?/:pane_title}}|#{=64;q;s/#{l:[[:cntrl:]]}/?/:pane_current_command}|#{pane_active}'";
const ROWS: usize = 4096;
const DEADLINE: Duration = Duration::from_secs(3);
const HANDSHAKE_LIMIT: usize = 64 * 1024;
/// tmux before 3.8 never releases a control client whose stdout closes while
/// output is queued (tmux/tmux#5444): the client and its server linger forever.
/// Retirement therefore ends control mode on a still-read channel first, so
/// tmux flushes and exits the client, and only then closes the channel.
const DETACH: Duration = Duration::from_millis(500);
/// Upper bound for an actor's retirement: the `%exit` wait plus channel close.
pub(crate) const RETIREMENT: Duration = Duration::from_secs(1);
fn unavailable() -> SshError {
    SshError::new(
        "tmux_unavailable",
        "This display no longer has a verified tmux navigation binding",
    )
}
fn protocol() -> SshError {
    SshError::new(
        "tmux_protocol",
        "Invalid or excessive tmux control response; navigation retired",
    )
}

#[derive(Clone, Debug)]
pub(crate) struct Identity {
    pub(crate) pid: u32,
    pub(crate) tty: String,
}
impl Identity {
    /// The client of a `tmux attach-session` started directly in a local PTY: its PID is the
    /// child's, its terminal the PTY's slave. `None` for a PID or terminal name tmux would not report.
    pub(crate) fn from_pty(pid: u32, tty: &std::path::Path) -> Option<Self> {
        identity(&pid.to_string(), tty.to_str()?)
    }
    /// `checks` expand only for this identity's own, attached client. `&&`, `||` and `==` expand both operands
    /// and `#{L:}` walks every client, also one that has connected but not yet sent its terminal name: tmux up
    /// to 3.7c then copies a NULL `client_tty` and the whole server dies with SIGSEGV (#2321). `#{?}` expands
    /// only the branch it takes, and a client with a session and this PID has finished identifying itself.
    fn only_this_client(&self, checks: &str) -> String {
        format!(
            "#{{?#{{&&:#{{!=:#{{client_session}},}},#{{==:#{{client_pid}},{}}}}},{checks},0}}",
            self.pid
        )
    }
    fn client_condition(&self) -> String {
        self.only_this_client(&format!(
            "#{{&&:#{{==:#{{client_control_mode}},0}},#{{==:#{{client_tty}},{}}}}}",
            self.tty
        ))
    }
    pub(crate) fn guard(&self) -> String {
        format!("#{{==:#{{L:#{{?{},1,}}}},1}}", self.client_condition())
    }
    pub(crate) fn admission(&self) -> String {
        // Verify both loop operators used by navigation and guarded Chat input.
        // Unknown modifiers can expand to nonempty literals on older servers.
        let condition = format!(
            "#{{&&:{},#{{==:#{{client_session}},#{{session_name}}}}}}",
            self.client_condition()
        );
        format!(
            "{}\t#{{==:#{{S:#{{L:#{{?{condition},1,}}}}}},1}}",
            self.guard()
        )
    }
}
#[derive(Clone)]
pub(crate) struct Binding {
    requests: mpsc::Sender<Request>,
    input_busy: Arc<std::sync::atomic::AtomicBool>,
}
struct Request {
    lease: AccessLease,
    action: Action,
    /// Sent when the actor takes the request up: the caller's deadline starts again there.
    started: oneshot::Sender<()>,
    reply: oneshot::Sender<Result<Reply>>,
    _permit: Option<chat::Permit>,
}
enum Action {
    Navigation(Option<Target>),
    Chat(chat::Action),
}
/// What a Jump To row chose: a window, or one exact pane of it. `generation` is the server epoch of the snapshot the row came from.
#[derive(Clone, Debug)]
pub(crate) struct Target {
    generation: String,
    session: String,
    window: String,
    pane: Option<String>,
}
impl Target {
    pub(crate) fn new(
        generation: String,
        session: String,
        window: String,
        pane: Option<String>,
    ) -> Self {
        Self {
            generation,
            session,
            window,
            pane,
        }
    }
    fn valid(&self) -> bool {
        self.generation.len() == 36
            && id(&self.session, b'$')
            && id(&self.window, b'@')
            && self.pane.as_deref().is_none_or(|pane| id(pane, b'%'))
    }
}
fn stale() -> SshError {
    SshError::new("tmux_stale", "Refresh this tmux view before navigating")
}
enum Reply {
    Navigation(Snapshot),
    Chat(chat::Reply),
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Current {
    session_id: String,
    window_id: String,
    pane_id: String,
}
#[derive(Clone, Debug, Serialize)]
pub struct Pane {
    id: String,
    index: u32,
    /// Empty while the pane still has tmux's default title, the host name.
    title: String,
    command: String,
    active: bool,
}
#[derive(Clone, Debug, Serialize)]
pub struct Window {
    id: String,
    index: u32,
    name: String,
    /// A zoomed window shows only its active pane.
    zoomed: bool,
    panes: Vec<Pane>,
}
#[derive(Clone, Debug, Serialize)]
pub struct Session {
    id: String,
    name: String,
    #[serde(rename = "restoreName")]
    restore_name: Option<String>,
    windows: Vec<Window>,
}

#[derive(Clone, Debug, Serialize)]
pub struct Snapshot {
    generation: String,
    current: Current,
    sessions: Vec<Session>,
}

fn id(value: &str, prefix: u8) -> bool {
    value.len() > 1
        && value.len() < 24
        && value.as_bytes()[0] == prefix
        && value[1..].bytes().all(|b| b.is_ascii_digit())
}
fn identity(pid: &str, tty: &str) -> Option<Identity> {
    let pid = pid.parse::<u32>().ok().filter(|p| *p > 0)?;
    if !tty.starts_with("/dev/")
        || tty.len() > 128
        || !tty
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"/_-".contains(&b))
    {
        return None;
    }
    Some(Identity {
        pid,
        tty: tty.into(),
    })
}

/// Only a complete, validated owned frame is removed. Banners, malformed
/// frames, and terminal bytes after the frame are kept byte-for-byte.
fn take_frame(bytes: &mut Vec<u8>, marker: &str) -> Option<Identity> {
    let mut start = 0;
    while let Some(offset) = bytes[start..].iter().position(|b| *b == b'\n') {
        let end = start + offset;
        let line = &bytes[start..end];
        let line = line.strip_suffix(b"\r").unwrap_or(line);
        if let Ok(line) = std::str::from_utf8(line) {
            let fields = line.split('\t').collect::<Vec<_>>();
            if fields.len() == 3 && fields[0] == marker {
                if let Some(found) = identity(fields[1], fields[2]) {
                    bytes.drain(start..=end);
                    return Some(found);
                }
            }
        }
        start = end + 1;
    }
    None
}
pub(crate) fn attach_command(
    name: &str,
    marker: &str,
    server: &crate::tmux_server::TmuxServer,
) -> String {
    attach_with_prefix(name, marker, &server.prefix())
}
pub(crate) fn attach_with_prefix(name: &str, marker: &str, prefix: &str) -> String {
    attach_with_output(name, marker, prefix, false)
}
pub(crate) fn attach_receipt(
    name: &str,
    marker: &str,
    server: &crate::tmux_server::TmuxServer,
) -> String {
    attach_with_output(name, marker, &server.prefix(), true)
}
fn attach_with_output(name: &str, marker: &str, prefix: &str, receipt: bool) -> String {
    startup_command(
        &format!(
            "{} attach-session -t {}",
            prefix,
            crate::multiplexer::tmux_arg(&format!("={name}"))
        ),
        marker,
        receipt,
    )
}
pub(crate) fn receipt_command(command: &str, marker: &str) -> String {
    startup_command(command, marker, true)
}
/// Without a private `receipt`, the shell waits for [`handshake`] to answer before it runs
/// `command`: an attaching tmux flushes terminal output that sshd has not read yet.
pub(crate) fn startup_command(command: &str, marker: &str, receipt: bool) -> String {
    // Keep POSIX metadata syntax inside sh rather than the user's login shell.
    // That process's PID survives exec into the displayed tmux client.
    let (before, after) = if receipt {
        ("", " >&3; exec 3>&-")
    } else {
        ("stty -echo; ", "; read -r _ || exit; stty echo")
    };
    let script =
        format!("{before}printf '{marker}\\t%s\\t%s\\n' \"$$\" \"$(tty)\"{after}; exec {command}");
    format!("exec sh -c {}", ssh::quote(&script))
}
pub(crate) enum HandshakeOutput {
    Terminal,
    PrivateReceipt,
}

#[cfg(test)]
fn handshake_marker_shape(bytes: &[u8], marker: &str) -> &'static str {
    let marker = marker.as_bytes();
    let mut partial = false;
    for line in bytes[..bytes.len().min(HANDSHAKE_LIMIT)].split_inclusive(|byte| *byte == b'\n') {
        if line.starts_with(marker) && line.get(marker.len()) == Some(&b'\t') {
            if line.ends_with(b"\n") {
                return "complete-line";
            }
            partial = true;
        } else if !line.is_empty() && marker.starts_with(line) {
            partial = true;
        }
    }
    if partial {
        "partial"
    } else {
        "absent"
    }
}

pub(crate) async fn handshake(
    channel: &mut russh::Channel<client::Msg>,
    bytes: &mut Vec<u8>,
    marker: &str,
    output: HandshakeOutput,
) -> Option<Identity> {
    #[cfg(test)]
    let (initial_bytes, mut stdout_bytes, mut extended_bytes) = (bytes.len(), 0, 0);
    // A handshake timeout preserves accumulated bytes and the terminal.
    // The caller's close-owned channel handles cancellation of the attachment.
    let result = tokio::time::timeout(DEADLINE, async {
        let mut diagnostics = 0;
        loop {
            if let Some(found) = take_frame(bytes, marker) {
                return Some(found);
            }
            if bytes.len() + diagnostics >= HANDSHAKE_LIMIT {
                return None;
            }
            let message = channel.wait().await;
            #[cfg(test)]
            match &message {
                Some(ChannelMsg::Data { data }) => stdout_bytes += data.len(),
                Some(ChannelMsg::ExtendedData { data, .. }) => extended_bytes += data.len(),
                _ => {}
            }
            match message {
                Some(ChannelMsg::ExtendedData { data, .. })
                    if matches!(output, HandshakeOutput::PrivateReceipt) =>
                {
                    diagnostics += data.len();
                }
                Some(ChannelMsg::Data { data }) | Some(ChannelMsg::ExtendedData { data, .. }) => {
                    bytes.extend_from_slice(&data)
                }
                Some(ChannelMsg::Eof | ChannelMsg::Close | ChannelMsg::ExitStatus { .. })
                | None => return None,
                _ => {}
            }
        }
    })
    .await;
    // Also after a failed handshake, so the terminal is never left waiting on the shell's `read`.
    // A closed channel needs no answer.
    if matches!(output, HandshakeOutput::Terminal) {
        let _ = tokio::time::timeout(DEADLINE, channel.data(&b"\n"[..])).await;
    }
    #[cfg(test)]
    if !matches!(&result, Ok(Some(_))) {
        eprintln!(
            "owned tmux binding stage=handshake outcome={} initial_bytes={initial_bytes} stdout_bytes={stdout_bytes} extended_bytes={extended_bytes} marker={}",
            if result.is_err() {
                "deadline"
            } else {
                "no-identity"
            },
            handshake_marker_shape(bytes, marker),
        );
    }
    result.ok().flatten()
}

/// Reports one lost tmux server by its event UUID.
pub(crate) type ServerLossReport = Box<dyn FnOnce(String) -> BoxFuture<'static, ()> + Send>;
/// The only line that proves the control client lost its server. A plain `%exit` or `%exit detached` ends a clean attach.
fn server_loss_line(line: &[u8]) -> bool {
    line == b"%exit server exited unexpectedly"
}
/// What one read of a control stream produced.
pub(crate) enum Read {
    Data(Vec<u8>),
    /// Flow-control traffic that carries no output.
    Skip,
    /// A message that is not output, such as stderr or an exit status.
    Other,
    /// The peer ended the stream.
    End,
}
/// The byte stream of one tmux control client: an SSH channel or a local child's pipes.
pub(crate) trait Wire: Send {
    /// Starts the command if it is not running yet; returns the bytes read so far.
    fn start(&mut self) -> BoxFuture<'_, Result<Vec<u8>>>;
    fn write<'a>(&'a mut self, bytes: &'a [u8]) -> BoxFuture<'a, Result<()>>;
    /// Ends the write side; tmux leaves control mode on end of input.
    fn eof(&mut self) -> BoxFuture<'_, Result<()>>;
    fn read(&mut self) -> BoxFuture<'_, Read>;
    fn close(&mut self) -> BoxFuture<'_, ()>;
}
struct SshWire {
    channel: ssh::OwnedChannel,
    /// Executed by `start`; fixtures that adopt a running channel have none.
    command: Option<String>,
}
impl Wire for SshWire {
    fn start(&mut self) -> BoxFuture<'_, Result<Vec<u8>>> {
        Box::pin(async {
            if let Some(command) = self.command.take() {
                self.channel.exec(true, command).await?;
            }
            ssh::request_ok(&mut self.channel).await
        })
    }
    fn write<'a>(&'a mut self, bytes: &'a [u8]) -> BoxFuture<'a, Result<()>> {
        Box::pin(async move { Ok(self.channel.data(bytes).await?) })
    }
    fn eof(&mut self) -> BoxFuture<'_, Result<()>> {
        Box::pin(async { Ok(self.channel.eof().await?) })
    }
    fn read(&mut self) -> BoxFuture<'_, Read> {
        Box::pin(async {
            match self.channel.wait().await {
                Some(ChannelMsg::Data { data }) => Read::Data(data.to_vec()),
                Some(ChannelMsg::WindowAdjusted { .. }) => Read::Skip,
                Some(ChannelMsg::Eof | ChannelMsg::Close) | None => Read::End,
                _ => Read::Other,
            }
        })
    }
    fn close(&mut self) -> BoxFuture<'_, ()> {
        Box::pin(async {
            let _ = self.channel.close().await;
        })
    }
}

pub(crate) struct Control {
    wire: Box<dyn Wire>,
    bytes: Vec<u8>,
    identity: Identity,
    binary: Binary,
    generation: String,
    chat: Option<chat::Receipt>,
    focus_changed: Option<Box<dyn Fn() + Send>>,
    /// Told the stable event UUID of a server that tmux itself reported lost.
    server_loss: Option<ServerLossReport>,
    /// tmux said `%exit server exited unexpectedly`: its server connection broke, not a detach.
    server_exited_unexpectedly: bool,
    /// The id of the open `%begin` block. Its lines are command output, such as captured pane text.
    block_output: Option<Vec<u8>>,
    /// A command write may have been interrupted, leaving a partial line.
    partial: bool,
    #[cfg(test)]
    chat_before_dispatch: Option<chat::Gate>,
}
impl Control {
    fn new(wire: Box<dyn Wire>, identity: Identity, binary: Binary) -> Self {
        Self {
            wire,
            bytes: Vec::new(),
            identity,
            binary,
            generation: uuid::Uuid::new_v4().to_string(),
            chat: None,
            focus_changed: None,
            server_loss: None,
            server_exited_unexpectedly: false,
            block_output: None,
            partial: false,
            #[cfg(test)]
            chat_before_dispatch: None,
        }
    }
    pub(crate) fn with_focus_changes(mut self, notify: impl Fn() + Send + 'static) -> Self {
        self.focus_changed = Some(Box::new(notify));
        self
    }
    /// `report` runs once, with a fresh event UUID, when tmux reports its server exited unexpectedly.
    pub(crate) fn with_server_loss_report(mut self, report: ServerLossReport) -> Self {
        self.server_loss = Some(report);
        self
    }
    fn handle_notification(&self, line: &str) -> Result<()> {
        if notification(line)? {
            if let Some(notify) = &self.focus_changed {
                notify();
            }
        }
        Ok(())
    }
    /// Every received line passes here, so that only tmux itself, never command output, can report a lost server.
    fn observe(&mut self, line: &[u8]) {
        let line = line.strip_suffix(b"\r").unwrap_or(line);
        if let Some(id) = &self.block_output {
            let end = line.strip_prefix(b"%end ");
            if end.or_else(|| line.strip_prefix(b"%error ")) == Some(id.as_slice()) {
                self.block_output = None;
            }
        } else if let Some(id) = line.strip_prefix(b"%begin ") {
            self.block_output = Some(id.to_vec());
        } else {
            self.server_exited_unexpectedly |= server_loss_line(line);
        }
    }
    async fn write(&mut self, command: &str) -> Result<()> {
        self.partial = true;
        self.wire.write(format!("{command}\n").as_bytes()).await?;
        self.partial = false;
        Ok(())
    }
    /// End control mode before the channel closes. An empty line detaches; EOF
    /// alone ends control mode without completing an interrupted command line.
    /// Whether tmux reported its server lost before the stream ended.
    async fn detach(mut self) -> bool {
        let _ = tokio::time::timeout(DETACH, async {
            if !self.partial && self.wire.write(b"\n").await.is_err() {
                return;
            }
            if self.wire.eof().await.is_err() {
                return;
            }
            loop {
                while let Some(end) = self.bytes.iter().position(|b| *b == b'\n') {
                    let line = self.bytes.drain(..=end).collect::<Vec<_>>();
                    let line = &line[..line.len() - 1];
                    self.observe(line);
                    let line = line.strip_suffix(b"\r").unwrap_or(line);
                    if line == b"%exit" || line.starts_with(b"%exit ") {
                        return;
                    }
                }
                if self.bytes.len() > 64 * 1024 {
                    self.bytes.clear();
                }
                match self.wire.read().await {
                    Read::Data(data) => self.bytes.extend_from_slice(&data),
                    Read::End => return,
                    Read::Skip | Read::Other => {}
                }
            }
        })
        .await;
        let _ = tokio::time::timeout(RETIREMENT - DETACH, self.wire.close()).await;
        self.server_exited_unexpectedly
    }
    async fn line(&mut self, budget: &mut usize) -> Result<String> {
        loop {
            if let Some(end) = self.bytes.iter().position(|b| *b == b'\n') {
                if end > 64 * 1024 || *budget < end + 1 {
                    return Err(protocol());
                }
                *budget -= end + 1;
                let line = self.bytes.drain(..=end).collect::<Vec<_>>();
                self.observe(&line[..line.len() - 1]);
                return String::from_utf8(line[..line.len() - 1].to_vec()).map_err(|_| protocol());
            }
            if self.bytes.len() > 64 * 1024 {
                return Err(protocol());
            }
            match self.wire.read().await {
                Read::Data(data) => {
                    if data.len() > LIMIT || self.bytes.len() + data.len() > LIMIT {
                        return Err(protocol());
                    }
                    self.bytes.extend_from_slice(&data);
                }
                Read::Skip => {}
                Read::Other | Read::End => return Err(unavailable()),
            }
        }
    }
    async fn block(&mut self, budget: &mut usize) -> Result<Vec<String>> {
        let begin = loop {
            let line = self.line(budget).await?;
            if let Some(rest) = line.strip_prefix("%begin ") {
                if !block_id(rest) {
                    return Err(protocol());
                }
                break rest.to_owned();
            }
            self.handle_notification(&line)?;
        };
        let mut rows = Vec::new();
        loop {
            let line = self.line(budget).await?;
            if line == format!("%end {begin}") {
                return Ok(rows);
            }
            // A command error also retires the actor. Conservatively do not
            // attempt to resynchronize nested command queues after failure.
            if line.starts_with("%error ")
                || line.starts_with("%begin ")
                || line.starts_with("%end ")
                || rows.len() >= ROWS
            {
                return Err(protocol());
            }
            rows.push(line);
        }
    }
    async fn command(&mut self, command: &str, budget: &mut usize) -> Result<Vec<String>> {
        self.write(command).await?;
        self.block(budget).await
    }
    /// tmux hands `load-buffer -w` to the most recently active client: a key that is bound to nothing and never reaches
    /// a pane makes the terminal client that one. Fails on rmux and on a tmux without `send-keys -K`.
    async fn touch_terminal(&mut self, budget: &mut usize) -> Result<()> {
        if self.binary != Binary::Tmux {
            return Err(unavailable());
        }
        let touch = format!("send-keys -K -c {} User999", self.identity.tty);
        self.command(&touch, budget).await.map(drop)
    }
    async fn client_rows(&mut self, format: &str, budget: &mut usize) -> Result<Vec<String>> {
        let command = match self.binary {
            Binary::Tmux => format!("list-clients -F '{format}'"),
            // RMUX list-clients omits window and pane, and its client loop reads them from the command's own session unless
            // a session loop surrounds it: without one, a client that moved to another session is reported where it started.
            Binary::Rmux => format!(
                "display-message -p '#{{S:#{{L:#{{?#{{==:#{{client_session}},#{{session_name}}}},{format};,}}}}}}'"
            ),
        };
        let mut rows = self.command(&command, budget).await?;
        if rows.iter().any(String::is_empty) {
            return Err(protocol());
        }
        if self.binary == Binary::Rmux {
            if rows.len() > 1 {
                return Err(protocol());
            }
            if let Some(row) = rows.pop() {
                rows = row
                    .split_terminator(';')
                    .take(ROWS + 1)
                    .map(str::to_owned)
                    .collect();
            }
        }
        if rows.len() > ROWS {
            return Err(protocol());
        }
        Ok(rows)
    }
    async fn current(&mut self, budget: &mut usize) -> Result<Option<Current>> {
        let rows = self.client_rows("#{client_pid}|#{client_tty}|#{session_id}|#{window_id}|#{client_control_mode}|#{pane_id}", budget).await?;
        let mut found = None;
        for row in rows {
            let f = row.split('|').collect::<Vec<_>>();
            if f.len() != 6 {
                return Err(protocol());
            }
            if f[0] == self.identity.pid.to_string() && f[1] == self.identity.tty && f[4] == "0" {
                if found.is_some() || !id(f[2], b'$') || !id(f[3], b'@') || !id(f[5], b'%') {
                    return Err(protocol());
                }
                found = Some(Current {
                    session_id: f[2].into(),
                    window_id: f[3].into(),
                    pane_id: f[5].into(),
                });
            }
        }
        Ok(found)
    }
    async fn snapshot(&mut self, budget: &mut usize) -> Result<Snapshot> {
        // A window or pane can open between the tree and the client reads; the next read then lists it.
        for _ in 0..3 {
            let rows = self.command(TREE, budget).await?;
            let sessions = parse_tree(&rows)?;
            let current = self.current(budget).await?.ok_or_else(unavailable)?;
            if sessions
                .iter()
                .filter(|s| s.id == current.session_id)
                .flat_map(|s| &s.windows)
                .filter(|w| w.id == current.window_id)
                .any(|w| w.panes.iter().any(|p| p.id == current.pane_id))
            {
                return Ok(Snapshot {
                    generation: self.generation.clone(),
                    current,
                    sessions,
                });
            }
        }
        Err(unavailable())
    }
    async fn jump(&mut self, target: &Target, budget: &mut usize) -> Result<()> {
        let guard = self.identity.guard();
        let marker = format!("LAZYSH_JUMP_{}", uuid::Uuid::new_v4().simple());
        let window = format!("{}:{}", target.session, target.window);
        let destination = match &target.pane {
            None => window,
            Some(pane) => {
                // A pane that closed or moved since the snapshot is a stale row; it must not retire the stream.
                let filter = ssh::quote(&format!("#{{==:#{{pane_id}},{pane}}}"));
                let rows = self
                    .command(
                        &format!("list-panes -a -f {filter} -F '#{{session_id}}|#{{window_id}}'"),
                        budget,
                    )
                    .await?;
                if !rows.contains(&format!("{}|{}", target.session, target.window)) {
                    return Err(SshError::new(
                        "tmux_pane_gone",
                        "That tmux pane is no longer in that window; refresh the view",
                    ));
                }
                format!("{window}.{pane}")
            }
        };
        let action = format!(
            "switch-client -E -c {} -t {}",
            ssh::quote(&self.identity.tty),
            ssh::quote(&destination)
        );
        self.marked_command(&guard, &action, &marker, budget)
            .await?
            .then_some(())
            .ok_or_else(unavailable)
    }
    /// Preserve the same bounded framing for navigation and terminal input.
    /// A negative owned marker is distinct from a malformed/partial stream.
    async fn marked_command(
        &mut self,
        guard: &str,
        action: &str,
        marker: &str,
        budget: &mut usize,
    ) -> Result<bool> {
        let command = guarded_command(guard, action, marker);
        self.marked_dispatch(&command, marker, budget).await
    }
    async fn marked_dispatch(
        &mut self,
        command: &str,
        marker: &str,
        budget: &mut usize,
    ) -> Result<bool> {
        self.write(command).await?;
        for _ in 0..8 {
            let rows = self.block(budget).await?;
            if let Some(completed) = marked_rows(&rows, marker)? {
                return Ok(completed);
            }
        }
        Err(protocol())
    }
}
fn guarded_command(guard: &str, action: &str, marker: &str) -> String {
    format!(
        "if-shell -F {} {{ {action}; display-message -p {} }} {{ display-message -p {} }}",
        ssh::quote(guard),
        ssh::quote(&format!("{marker}:ok")),
        ssh::quote(&format!("{marker}:gone"))
    )
}
fn marked_rows(rows: &[String], marker: &str) -> Result<Option<bool>> {
    if rows == [format!("{marker}:ok")] {
        return Ok(Some(true));
    }
    if rows == [format!("{marker}:gone")] {
        return Ok(Some(false));
    }
    if rows.is_empty() {
        Ok(None)
    } else {
        Err(protocol())
    }
}
fn block_id(s: &str) -> bool {
    let f = s.split(' ').collect::<Vec<_>>();
    f.len() == 3
        && f.iter()
            .all(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
}
fn notification(s: &str) -> Result<bool> {
    if let Some(target) = s.strip_prefix("%session-window-changed ") {
        let parts = target.split(' ').collect::<Vec<_>>();
        return if parts.len() == 2 && id(parts[0], b'$') && id(parts[1], b'@') {
            Ok(true)
        } else {
            Err(protocol())
        };
    }
    // Focus notifications invalidate the display observation. Their payload is
    // never used as destination authority.
    const FOCUS: &[&str] = &[
        "%window-pane-changed ",
        "%client-session-changed ",
        "%client-detached ",
        "%client-discarded ",
        "%window-close ",
        "%unlinked-window-close ",
    ];
    if FOCUS.iter().any(|prefix| s.starts_with(prefix)) {
        return Ok(true);
    }

    const ALLOWED: &[&str] = &[
        "%session-changed ",
        "%session-renamed ",
        "%sessions-changed",
        "%window-add ",
        "%window-renamed ",
        "%unlinked-window-add ",
        "%unlinked-window-renamed ",
        "%layout-change ",
        "%pane-mode-changed ",
        "%paste-buffer-changed ",
        "%paste-buffer-deleted ",
        "%subscription-changed ",
    ];
    if ALLOWED
        .iter()
        .any(|prefix| s == *prefix || s.starts_with(prefix))
    {
        Ok(false)
    } else {
        Err(protocol())
    }
}
fn fields(row: &str) -> Result<Vec<String>> {
    let mut out = vec![String::new()];
    let mut escaped = false;
    for c in row.chars() {
        if c.is_control() {
            return Err(protocol());
        }
        if escaped {
            if !"|&;<>(){}$`\\\"'*?[# =%".contains(c) {
                return Err(protocol());
            }
            out.last_mut().unwrap().push(c);
            escaped = false;
        } else if c == '\\' {
            escaped = true;
        } else if c == '|' {
            out.push(String::new());
        } else {
            out.last_mut().unwrap().push(c);
        }
    }
    if escaped {
        return Err(protocol());
    }
    Ok(out)
}
fn flag(value: &str) -> Result<bool> {
    match value {
        "0" => Ok(false),
        "1" => Ok(true),
        _ => Err(protocol()),
    }
}
fn parse_tree(rows: &[String]) -> Result<Vec<Session>> {
    let mut sessions: BTreeMap<String, Session> = BTreeMap::new();
    for row in rows {
        let f = fields(row)?;
        if f.len() != 12
            || !id(&f[0], b'$')
            || !id(&f[2], b'@')
            || !id(&f[7], b'%')
            || [&f[1], &f[4], &f[9], &f[10]].iter().any(|v| v.len() > 1024)
        {
            return Err(protocol());
        }
        let index = f[3].parse::<u32>().map_err(|_| protocol())?;
        let restore_name = (!flag(&f[5])?
            && !f[1].is_empty()
            && f[1].len() <= 200
            && !f[1].chars().any(char::is_control))
        .then(|| f[1].clone());
        let zoomed = flag(&f[6])?;
        let pane = Pane {
            id: f[7].clone(),
            index: f[8].parse::<u32>().map_err(|_| protocol())?,
            title: f[9].clone(),
            command: f[10].clone(),
            active: flag(&f[11])?,
        };
        let entry = sessions.entry(f[0].clone()).or_insert_with(|| Session {
            id: f[0].clone(),
            name: f[1].clone(),
            restore_name: restore_name.clone(),
            windows: Vec::new(),
        });
        if entry.name != f[1] || entry.restore_name != restore_name {
            return Err(protocol());
        }
        // Every pane of a window repeats the window's fields; they must agree.
        match entry.windows.iter_mut().find(|w| w.id == f[2]) {
            Some(window) => {
                if window.index != index
                    || window.name != f[4]
                    || window.zoomed != zoomed
                    || window
                        .panes
                        .iter()
                        .any(|p| p.id == pane.id || p.index == pane.index)
                {
                    return Err(protocol());
                }
                window.panes.push(pane);
            }
            None => {
                if entry.windows.iter().any(|w| w.index == index) {
                    return Err(protocol());
                }
                entry.windows.push(Window {
                    id: f[2].clone(),
                    index,
                    name: f[4].clone(),
                    zoomed,
                    panes: vec![pane],
                });
            }
        }
    }
    for s in sessions.values_mut() {
        s.windows.sort_by_key(|w| w.index);
        for w in &mut s.windows {
            w.panes.sort_by_key(|p| p.index);
        }
    }
    Ok(sessions.into_values().collect())
}

/// RMUX may still attach as an ordinary terminal when its control mode cannot be qualified.
pub(crate) async fn prepare_rmux(
    parent: &ssh::Session,
    identity: Identity,
    name: &str,
    server: &crate::tmux_server::TmuxServer,
    lease: &AccessLease,
) -> Option<Control> {
    let capabilities = ssh::exec_bounded(
        parent,
        "rmux capabilities --json".into(),
        lease,
        std::time::Duration::from_secs(2),
        65536,
        None,
    )
    .await
    .ok()?;
    if !crate::multiplexer::rmux_has_verified_control(&capabilities) {
        return None;
    }
    prepare(&parent.handle, identity, name, server, lease).await
}
pub(crate) async fn prepare(
    handle: &Arc<SshHandle>,
    identity: Identity,
    name: &str,
    server: &crate::tmux_server::TmuxServer,
    lease: &AccessLease,
) -> Option<Control> {
    prepare_command(
        handle,
        identity,
        format!(
            "{} -C attach-session -f no-output,ignore-size -t {}",
            server.prefix(),
            crate::multiplexer::tmux_arg(&format!("={name}"))
        ),
        lease,
        server.binary(),
    )
    .await
}
pub(crate) async fn prepare_command(
    handle: &Arc<SshHandle>,
    identity: Identity,
    command: String,
    lease: &AccessLease,
    binary: Binary,
) -> Option<Control> {
    let deadline = tokio::time::Instant::now() + DEADLINE;
    let channel = match ssh::open_owned_channel(handle, lease, deadline).await {
        Ok(channel) => channel,
        Err(_error) => {
            #[cfg(test)]
            eprintln!("owned tmux binding stage=channel-open outcome=refused");
            return None;
        }
    };
    let wire = SshWire {
        channel,
        command: Some(command),
    };
    establish(
        Control::new(Box::new(wire), identity, binary),
        lease,
        deadline,
    )
    .await
}
/// A control client that is up and has proven the displayed client is the one it manages.
async fn establish(
    mut control: Control,
    lease: &AccessLease,
    deadline: tokio::time::Instant,
) -> Option<Control> {
    #[cfg(test)]
    let mut stage = "wire-start";
    let operation = async {
        control.bytes = control.wire.start().await?;
        let mut budget = LIMIT;
        #[cfg(test)]
        {
            stage = "initial-block";
        }
        control.block(&mut budget).await?;
        #[cfg(test)]
        {
            stage = "display-identity";
        }
        loop {
            if control.current(&mut budget).await?.is_some() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        #[cfg(test)]
        {
            stage = "admission";
        }
        let admission = control.identity.admission();
        let rows = control
            .command(
                &format!("display-message -p {}", ssh::quote(&admission)),
                &mut budget,
            )
            .await?;
        if rows != ["1\t1"] {
            return Err(unavailable());
        }
        // This control client, newer than the terminal client's last key, would swallow the next copy. Control commands
        // are not activity, so the touch holds (#5526). A refusal keeps the binding: navigation and Chat work without it.
        let _ = control.touch_terminal(&mut budget).await;
        Ok::<_, SshError>(())
    };
    let result = tokio::select! {biased; _=lease.cancelled()=>None, result=tokio::time::timeout_at(deadline,operation)=>Some(result)};
    if !matches!(&result, Some(Ok(Ok(())))) {
        #[cfg(test)]
        {
            let outcome = match &result {
                None => "cancelled",
                Some(Err(_)) => "deadline",
                Some(Ok(Err(error))) => match error.kind() {
                    "tmux_protocol" => "protocol",
                    "tmux_unavailable" => "unavailable",
                    "tmux_stale" => "stale",
                    _ => "other",
                },
                Some(Ok(Ok(()))) => unreachable!(),
            };
            eprintln!("owned tmux binding stage={stage} outcome={outcome}");
        }
        // A rejected binding may already hold an attached control client.
        tauri::async_runtime::spawn(control.detach());
        return None;
    }
    Some(control)
}

pub(crate) fn start(control: Control, cancellation: watch::Receiver<bool>) -> Binding {
    let (requests, rx) = mpsc::channel::<Request>(4);
    spawn_actor(control, cancellation, rx);
    Binding {
        requests,
        input_busy: Arc::default(),
    }
}
fn spawn_actor(
    mut control: Control,
    mut cancellation: watch::Receiver<bool>,
    mut rx: mpsc::Receiver<Request>,
) {
    tauri::async_runtime::spawn(async move {
        let mut idle_budget = LIMIT;
        loop {
            if *cancellation.borrow() {
                break;
            }
            // Drain and validate notifications while idle, detecting server EOF
            // without allowing unbounded unsolicited output or stale responses.
            let request = tokio::select! {biased; _=cancellation.changed()=>break, request=rx.recv()=>match request {Some(r)=>r,None=>break}, line=control.line(&mut idle_budget)=>{match line {Ok(line) if control.handle_notification(&line).is_ok()=>continue,_=>break}}};
            if request.lease.check().is_err() || request.reply.is_closed() {
                if let Action::Chat(action) = &request.action {
                    let mut budget = LIMIT;
                    if !matches!(
                        tokio::time::timeout(
                            DEADLINE,
                            control.chat_abandoned(action, &request.lease, &mut budget)
                        )
                        .await,
                        Ok(Ok(()))
                    ) {
                        break;
                    }
                }
                continue;
            }
            let Request {
                lease,
                action,
                started,
                mut reply,
                _permit,
            } = request;
            let chat_request = matches!(&action, Action::Chat(_));
            if control.binary == Binary::Rmux
                && matches!(&action, Action::Chat(action) if !action.rmux_allowed())
            {
                let _ = reply.send(Err(unavailable()));
                continue;
            }
            let (deadline, mut budget) = bounds(&action);
            let _ = started.send(());
            let operation = async {
                let target = match action {
                    Action::Chat(action) => {
                        return control
                            .chat_action(&lease, action, &mut budget)
                            .await
                            .map(Reply::Chat)
                    }
                    Action::Navigation(target) => target,
                };
                if let Some(target) = target {
                    if target.generation != control.generation || !target.valid() {
                        return Err(stale());
                    }
                    control.retire_chat(&lease, &mut budget).await?;
                    control.jump(&target, &mut budget).await?;
                }
                control.snapshot(&mut budget).await.map(Reply::Navigation)
            };
            // Any interruption may have left a partial write/read. Never reuse
            // that stream, even after unlock or a renderer starts another call.
            let result = tokio::select! { biased; _=cancellation.changed()=>break, _=lease.cancelled()=>break, _=reply.closed()=>break, result=tokio::time::timeout(deadline,operation)=>result.unwrap_or_else(|_|Err(unavailable())) };
            let failed = result.as_ref().is_err_and(|error| {
                // Known local/negative-marker rejections consumed no input and
                // leave the framed stream synchronized. Preserve navigation.
                // A pane that went away was found by a complete read, before any navigation command was sent.
                !(chat_request
                    && matches!(
                        error.kind(),
                        "tmux_chat_invalid"
                            | "tmux_chat_stale"
                            | "tmux_chat_context_unavailable"
                            | "tmux_chat_screen"
                            | "tmux_chat_first_prompt_spent"
                            | "tmux_chat_stream_unavailable"
                            | "tmux_chat_stream_unavailable_one_line"
                    ))
                    && error.kind() != "tmux_pane_gone"
            });
            if lease.check().is_err() || *cancellation.borrow() {
                break;
            }
            drop(_permit);
            let published = lease
                .with_current(|| {
                    let cancelled = cancellation.borrow();
                    if !*cancelled {
                        reply.send(result).is_ok()
                    } else {
                        false
                    }
                })
                .unwrap_or(false);
            // A waiter may close after the select completes but before reply
            // publication. Never leave newly granted/advanced authority behind.
            if chat_request && !published && !failed {
                let mut budget = LIMIT;
                if !matches!(
                    tokio::time::timeout(DEADLINE, control.retire_chat(&lease, &mut budget)).await,
                    Ok(Ok(()))
                ) {
                    break;
                }
            }
            if failed {
                break;
            }
            idle_budget = LIMIT;
        }
        // Pending callers fail when the receiver drops after detaching.
        let report = control.server_loss.take();
        if control.detach().await {
            if let Some(report) = report {
                // Detached from retirement: the report may retry over the surviving SSH connection.
                tauri::async_runtime::spawn(report(uuid::Uuid::new_v4().to_string()));
            }
        }
        drop(rx);
    });
}
pub(crate) async fn request(
    lease: &AccessLease,
    state: &AppState,
    local: &crate::local::LocalState,
    session_id: &str,
    target: Option<Target>,
) -> Result<Snapshot> {
    let (binding, mut cancel) = resolve_binding(lease, state, local, session_id).await?;
    binding.call(lease, &mut cancel, target).await
}

pub(crate) async fn resolve_binding(
    lease: &AccessLease,
    state: &AppState,
    local: &crate::local::LocalState,
    session_id: &str,
) -> Result<(Binding, watch::Receiver<bool>)> {
    lease.check()?;
    let (binding, cancel) = if session_id.starts_with("local:") {
        crate::local::tmux_binding(local, session_id, lease).map_err(|_| unavailable())?
    } else {
        let session = state.session(session_id).await?;
        if *session.cancel.borrow() {
            return Err(unavailable());
        }
        let binding = session
            .bindings
            .tmux
            .lock()
            .map_err(|_| unavailable())?
            .clone()
            .ok_or_else(unavailable)?;
        (binding, session.cancel.subscribe())
    };
    Ok((binding, cancel))
}
impl Binding {
    pub(crate) fn is_live(&self) -> bool {
        !self.requests.is_closed()
    }
    /// Resolves once the actor has ended control mode and closed its channel.
    pub(crate) async fn retired(&self) {
        self.requests.closed().await;
    }
    pub(crate) async fn call(
        &self,
        lease: &AccessLease,
        cancel: &mut watch::Receiver<bool>,
        target: Option<Target>,
    ) -> Result<Snapshot> {
        if *cancel.borrow() {
            return Err(unavailable());
        }
        if target.as_ref().is_some_and(|target| !target.valid()) {
            return Err(stale());
        }
        match self
            .call_action(lease, cancel, Action::Navigation(target), None)
            .await?
        {
            Reply::Navigation(snapshot) => Ok(snapshot),
            _ => Err(protocol()),
        }
    }
    async fn call_action(
        &self,
        lease: &AccessLease,
        cancel: &mut watch::Receiver<bool>,
        action: Action,
        permit: Option<chat::Permit>,
    ) -> Result<Reply> {
        let (started, start) = oneshot::channel();
        let (reply, response) = oneshot::channel();
        let (deadline, _) = bounds(&action);
        lease.with_current(|| {
            // Hold the watch read guard across synchronous queue admission;
            // local send_replace(true) cannot race past this check.
            let cancelled = cancel.borrow();
            if *cancelled {
                return Err(unavailable());
            }
            self.requests
                .try_send(Request {
                    lease: lease.clone(),
                    action,
                    started,
                    reply,
                    _permit: permit,
                })
                .map_err(|_| unavailable())
        })??;
        // Leaving a running operation retires the stream, so the wait behind another request has its own bound.
        let answer = async {
            // A dropped sender means the actor answered or retired without starting: the reply says which.
            let _ = tokio::time::timeout(deadline, start)
                .await
                .map_err(|_| unavailable())?;
            tokio::time::timeout(deadline, response)
                .await
                .map_err(|_| unavailable())?
                .map_err(|_| unavailable())?
        };
        tokio::select! {biased; _=cancel.changed()=>Err(unavailable()), _=lease.cancelled()=>Err(unavailable()), result=answer=>result }
    }
}
fn bounds(action: &Action) -> (Duration, usize) {
    match action {
        Action::Chat(action) => action.walk_bounds(),
        Action::Navigation(_) => None,
    }
    .unwrap_or((DEADLINE, LIMIT))
}
#[cfg(test)]
pub(crate) fn start_with_revoked_queue_fixture(
    control: Control,
    cancellation: watch::Receiver<bool>,
    lease: AccessLease,
) -> (Binding, oneshot::Receiver<Result<Snapshot>>) {
    let (requests, rx) = mpsc::channel(4);
    let (reply, response) = oneshot::channel();
    let (old_reply, response_snapshot) = (reply, response);
    requests
        .try_send(Request {
            lease: lease.clone(),
            action: Action::Navigation(None),
            started: oneshot::channel().0,
            reply: old_reply,
            _permit: None,
        })
        .unwrap_or_else(|_| panic!("empty fixture queue"));
    // Enqueue AND revoke before launching the actual actor loop. A no-await
    // interval on the caller cannot synchronize Tauri's separate runtime.
    lease.state().lock().unwrap();
    spawn_actor(control, cancellation, rx);
    // Preserve the navigation fixture's public result shape.
    let (tx, response) = oneshot::channel();
    tauri::async_runtime::spawn(async move {
        if let Ok(value) = response_snapshot.await {
            let _ = tx.send(value.and_then(|value| match value {
                Reply::Navigation(s) => Ok(s),
                _ => Err(protocol()),
            }));
        }
    });
    (
        Binding {
            requests,
            input_busy: Arc::default(),
        },
        response,
    )
}

/// A local control client: `tmux -C attach-session` on this device, read and written over pipes.
#[cfg(desktop)]
struct ProcessWire {
    child: tokio::process::Child,
    stdin: Option<tokio::process::ChildStdin>,
    stdout: tokio::process::ChildStdout,
    /// Ends every descendant of the child when the wire is dropped.
    _tree: lazysh_account_usage::ProcessTree,
}
#[cfg(desktop)]
impl Wire for ProcessWire {
    fn start(&mut self) -> BoxFuture<'_, Result<Vec<u8>>> {
        Box::pin(async { Ok(Vec::new()) })
    }
    fn write<'a>(&'a mut self, bytes: &'a [u8]) -> BoxFuture<'a, Result<()>> {
        use tokio::io::AsyncWriteExt;
        Box::pin(async move {
            let stdin = self.stdin.as_mut().ok_or_else(unavailable)?;
            stdin.write_all(bytes).await.map_err(|_| unavailable())?;
            stdin.flush().await.map_err(|_| unavailable())
        })
    }
    fn eof(&mut self) -> BoxFuture<'_, Result<()>> {
        Box::pin(async {
            self.stdin = None;
            Ok(())
        })
    }
    fn read(&mut self) -> BoxFuture<'_, Read> {
        use tokio::io::AsyncReadExt;
        Box::pin(async {
            let mut buffer = [0u8; 8192];
            match self.stdout.read(&mut buffer).await {
                Ok(0) | Err(_) => Read::End,
                Ok(read) => Read::Data(buffer[..read].to_vec()),
            }
        })
    }
    fn close(&mut self) -> BoxFuture<'_, ()> {
        Box::pin(async {
            self.stdin = None;
            let _ = self.child.kill().await;
        })
    }
}
/// The command that runs a control client for session `name` on this device, or inside `wsl`, with the
/// environment host commands get; the caller may adjust it before `prepare_local` spawns it.
/// It runs the server's own binary, so an rmux session never reaches a tmux server.
#[cfg(desktop)]
pub(crate) async fn local_control_command(
    name: &str,
    server: &crate::tmux_server::TmuxServer,
    wsl: Option<&crate::local::Wsl>,
) -> tokio::process::Command {
    let target = crate::multiplexer::tmux_word(&format!("={name}"));
    let mut argv = server.argv();
    argv.extend(
        [
            "-C",
            "attach-session",
            "-f",
            "no-output,ignore-size",
            "-t",
            &target,
        ]
        .map(str::to_owned),
    );
    let (mut command, args) = match wsl {
        Some(wsl) => {
            let argv = wsl.argv(&[], &argv);
            (tokio::process::Command::new(&argv[0]), argv[1..].to_vec())
        }
        None => (
            crate::host::local_command(server.binary().name()).await,
            argv[1..].to_vec(),
        ),
    };
    command.args(args);
    command
}
/// Starts `command` as the control client for the displayed client `identity`.
#[cfg(desktop)]
pub(crate) async fn prepare_local(
    mut command: tokio::process::Command,
    identity: Identity,
    lease: &AccessLease,
    binary: Binary,
) -> Option<Control> {
    use std::process::Stdio;
    let deadline = tokio::time::Instant::now() + DEADLINE;
    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    lease.check().ok()?;
    let (mut child, tree) = lazysh_account_usage::spawn_owned(&mut command).ok()?;
    let wire = ProcessWire {
        stdin: child.stdin.take(),
        stdout: child.stdout.take()?,
        child,
        _tree: tree,
    };
    establish(
        Control::new(Box::new(wire), identity, binary),
        lease,
        deadline,
    )
    .await
}

#[cfg(test)]
pub(crate) fn fixture_control(channel: russh::Channel<client::Msg>, identity: Identity) -> Control {
    let wire = SshWire {
        channel: channel.into(),
        command: None,
    };
    Control::new(Box::new(wire), identity, Binary::Tmux)
}
#[tauri::command]
pub async fn tmux_jump_snapshot(
    lease: AccessLease,
    state: State<'_, AppState>,
    local: State<'_, crate::local::LocalState>,
    session_id: String,
) -> AccessResult<Snapshot> {
    lease
        .run(request(&lease, &state, &local, &session_id, None))
        .await
}
#[tauri::command]
#[allow(clippy::too_many_arguments)] // Native-injected lease and states plus the typed IPC fields.
pub async fn tmux_jump(
    lease: AccessLease,
    state: State<'_, AppState>,
    local: State<'_, crate::local::LocalState>,
    session_id: String,
    generation: String,
    target_session_id: String,
    window_id: String,
    pane_id: Option<String>,
) -> AccessResult<Snapshot> {
    lease
        .run(request(
            &lease,
            &state,
            &local,
            &session_id,
            Some(Target::new(
                generation,
                target_session_id,
                window_id,
                pane_id,
            )),
        ))
        .await
}

#[cfg(test)]
mod tests {
    use super::*;
    /// A control stream that delivers the queued chunks and ends once no sender is left.
    struct FakeWire {
        chunks: mpsc::UnboundedReceiver<Vec<u8>>,
        /// Set to answer each tree or client read one second after it is written.
        answers: Option<mpsc::UnboundedSender<Vec<u8>>>,
    }
    impl Wire for FakeWire {
        fn start(&mut self) -> BoxFuture<'_, Result<Vec<u8>>> {
            Box::pin(async { Ok(vec![]) })
        }
        fn write<'a>(&'a mut self, bytes: &'a [u8]) -> BoxFuture<'a, Result<()>> {
            if let Some(answers) = &self.answers {
                let row = if bytes.starts_with(b"list-panes") {
                    "$0|owned|@0|0|shell|0|0|%0|0||sh|1"
                } else {
                    "1|/dev/owned|$0|@0|0|%0"
                };
                let _ = answers.send(format!("%begin 1 2 3\n{row}\n%end 1 2 3\n").into_bytes());
            }
            Box::pin(async { Ok(()) })
        }
        fn eof(&mut self) -> BoxFuture<'_, Result<()>> {
            Box::pin(async { Ok(()) })
        }
        fn read(&mut self) -> BoxFuture<'_, Read> {
            Box::pin(async {
                let Some(chunk) = self.chunks.recv().await else {
                    return Read::End;
                };
                if self.answers.is_some() {
                    tokio::time::sleep(Duration::from_secs(1)).await;
                }
                Read::Data(chunk)
            })
        }
        fn close(&mut self) -> BoxFuture<'_, ()> {
            Box::pin(async {})
        }
    }
    fn fake_control(wire: FakeWire) -> Control {
        let identity = Identity {
            pid: 1,
            tty: "/dev/owned".into(),
        };
        Control::new(Box::new(wire), identity, Binary::Tmux)
    }
    /// The event UUIDs reported after a control stream that produced `output` ended.
    async fn reported_losses(output: Option<&str>, cancelled: bool) -> Vec<String> {
        let (chunk, chunks) = mpsc::unbounded_channel();
        if let Some(text) = output {
            chunk.send(text.as_bytes().to_vec()).unwrap();
        }
        drop(chunk);
        let control = fake_control(FakeWire {
            chunks,
            answers: None,
        });
        let reports = Arc::new(std::sync::Mutex::new(Vec::new()));
        let sink = reports.clone();
        let (_cancel, cancellation) = watch::channel(cancelled);
        let binding = start(
            control.with_server_loss_report(Box::new(move |id| {
                Box::pin(async move { sink.lock().unwrap().push(id) })
            })),
            cancellation,
        );
        // The actor drops its request queue last, after it has scheduled any report.
        tokio::time::timeout(Duration::from_secs(3), binding.requests.closed())
            .await
            .expect("the control actor retires");
        tokio::time::sleep(Duration::from_millis(200)).await;
        let reported = reports.lock().unwrap().clone();
        reported
    }
    #[tokio::test]
    async fn only_an_unexpected_server_exit_reports_one_stable_event() {
        for (output, cancelled, expected) in [
            (Some("%exit server exited unexpectedly\n"), false, true),
            (Some("%exit server exited unexpectedly\r\n"), false, true),
            // tmux's own wording is the evidence, even when the display closed in the same moment.
            (Some("%exit server exited unexpectedly\n"), true, true),
            (Some("%exit\n"), false, false),
            (Some("%exit detached\n"), false, false),
            (Some("%exit\n"), true, false),
            // A transport that ended without the tmux message is not a verified server exit.
            (None, false, false),
            (None, true, false),
            // Pane text inside a command block is not tmux speaking.
            (
                Some("%begin 1 2 3\n%exit server exited unexpectedly\n%end 1 2 3\n"),
                false,
                false,
            ),
            (
                Some("%begin 1 2 3\r\n%end 9 9 9\r\n%exit server exited unexpectedly\r\n"),
                true,
                false,
            ),
            (
                Some("%begin 1 2 3\n%error 1 2 3\n%exit server exited unexpectedly\n"),
                false,
                true,
            ),
        ] {
            let reported = reported_losses(output, cancelled).await;
            assert_eq!(
                reported.len(),
                usize::from(expected),
                "output={output:?} cancelled={cancelled}"
            );
            for id in reported {
                assert!(uuid::Uuid::parse_str(&id).is_ok_and(|parsed| parsed.to_string() == id));
            }
        }
    }
    /// Each read takes two of the three seconds, so the second caller's reply lands four seconds after it asked.
    #[tokio::test]
    async fn a_read_queued_behind_a_slow_one_keeps_the_stream() {
        let access = crate::app_lock::AccessState::default();
        access.initialize(true, true, String::new()).unwrap();
        access.authorize(access.generation().unwrap()).unwrap();
        let lease = crate::ssh::test_support::ready_lease(&access);
        let (answers, chunks) = mpsc::unbounded_channel();
        let control = fake_control(FakeWire {
            chunks,
            answers: Some(answers),
        });
        let (_cancel, cancellation) = watch::channel(false);
        let binding = start(control, cancellation.clone());
        let (mut first, mut second) = (cancellation.clone(), cancellation);
        let (first, second) = tokio::join!(
            binding.call(&lease, &mut first, None),
            binding.call(&lease, &mut second, None),
        );
        assert_eq!(first.unwrap().sessions.len(), 1);
        assert_eq!(second.map(|snapshot| snapshot.sessions.len()).ok(), Some(1));
        assert!(
            binding.is_live(),
            "a queued read retired the control stream"
        );
    }
    #[test]
    fn marked_completion_does_not_misclassify_ambiguous_dispatch_as_safe_rejection() {
        let marker = "OWNED_MARKER";
        assert_eq!(marked_rows(&[], marker).unwrap(), None);
        assert_eq!(
            marked_rows(&[format!("{marker}:ok")], marker).unwrap(),
            Some(true)
        );
        assert_eq!(
            marked_rows(&[format!("{marker}:gone")], marker).unwrap(),
            Some(false)
        );
        for rows in [
            vec![format!("{marker}:ok"), "extra".into()],
            vec![format!("{marker}:gone"), "extra".into()],
            vec![format!("{marker}:unknown")],
            vec!["unrelated".into()],
        ] {
            assert_eq!(
                marked_rows(&rows, marker)
                    .expect_err("ambiguous completion must retire the stream")
                    .kind(),
                "tmux_protocol"
            );
        }
    }
    /// A `TREE` row: the session and window fields, then one pane `index|title|command|active`.
    fn row(
        session: &str,
        cntrl: &str,
        window: &str,
        zoomed: &str,
        pane: &str,
        rest: &str,
    ) -> String {
        format!("$0|{session}|@0|0|{window}|{cntrl}|{zoomed}|{pane}|{rest}")
    }
    #[test]
    fn oversized_labels_never_become_restoration_names() {
        let rows = vec![row(&"a".repeat(201), "0", "shell", "0", "%0", "0|||1")];
        let tree = parse_tree(&rows).unwrap();
        assert!(tree[0].restore_name.is_none());
        for (label, flag, restorable) in [
            ("work?build".to_owned(), "1", false),
            ("work?build".to_owned(), "0", true),
            ("é".repeat(100), "0", true),
            ("é".repeat(101), "0", false),
        ] {
            let tree = parse_tree(&[row(&label, flag, "shell", "0", "%0", "0|||1")]).unwrap();
            assert_eq!(tree[0].restore_name.is_some(), restorable);
            if restorable {
                assert_eq!(tree[0].restore_name.as_deref(), Some(label.as_str()));
            }
        }
    }
    #[cfg(unix)]
    #[test]
    fn terminal_startup_holds_the_command_until_the_marker_is_answered() {
        let command = startup_command("echo attached", "MARK", false);
        let run = |answer: &str| {
            let script = format!("printf '{answer}' | {{ {command}; }}");
            let output = std::process::Command::new("sh")
                .args(["-c", &script])
                .output()
                .unwrap();
            String::from_utf8(output.stdout).unwrap()
        };
        // An unanswered marker never reaches the program that would flush it.
        assert!(!run("").contains("attached"));
        let answered = run("\n");
        assert!(answered.starts_with("MARK\t"));
        assert!(answered.ends_with("attached\n"));
    }

    #[test]
    fn handshake_keeps_banners_and_terminal_bytes() {
        let mut bytes = b"banner\r\nM\t42\t/dev/pts/3\r\n\x1b[2Jhello".to_vec();
        assert_eq!(take_frame(&mut bytes, "M").unwrap().pid, 42);
        assert_eq!(bytes, b"banner\r\n\x1b[2Jhello");
        let mut malformed = b"M\t0\t/dev/pts/3\nhello".to_vec();
        let old = malformed.clone();
        assert!(take_frame(&mut malformed, "M").is_none());
        assert_eq!(malformed, old);
    }
    #[test]
    fn handshake_receipt_distinguishes_missing_partial_and_rejected_marker_lines() {
        let marker = "FRESH";
        assert_eq!(handshake_marker_shape(b"banner\r\n", marker), "absent");
        assert_eq!(handshake_marker_shape(b"banner\r\nFRE", marker), "partial");
        assert_eq!(handshake_marker_shape(b"FRESH\t42", marker), "partial");
        let mut rejected = b"FRESH\t0\t/dev/pts/3\r\n".to_vec();
        assert!(take_frame(&mut rejected, marker).is_none());
        assert_eq!(handshake_marker_shape(&rejected, marker), "complete-line");
        assert_eq!(
            handshake_marker_shape(b"FRESH_OTHER\t42\t/dev/pts/3\n", marker),
            "absent"
        );
        let mut oversized = vec![b'\n'; HANDSHAKE_LIMIT];
        oversized.extend_from_slice(b"FRESH\t42\t/dev/pts/3\n");
        assert_eq!(handshake_marker_shape(&oversized, marker), "absent");
    }
    #[test]
    fn tree_quotes_do_not_create_rows_or_execute_formats() {
        let tree = parse_tree(&[row(
            r"a\|b\ \#{session_name}",
            "0",
            r"x\\y\;\'\$",
            "0",
            "%1",
            r"0|vi\|m\ \#{pane_id}|so\;rt|1",
        )])
        .unwrap();
        assert_eq!(tree[0].name, "a|b #{session_name}");
        assert_eq!(tree[0].windows[0].name, "x\\y;'$");
        assert_eq!(tree[0].windows[0].panes[0].title, "vi|m #{pane_id}");
        assert_eq!(tree[0].windows[0].panes[0].command, "so;rt");
        assert!(parse_tree(&["$0|a|@1|0|line\n%end 1 2 3".into()]).is_err());
        let other_window = "$0|a|@2|1|y|0|0|%2|0|||1";
        let named_other = "$0|b|@2|1|y|0|0|%2|0|||1";
        let first = "$0|a|@1|0|x|0|0|%1|0|||1".to_owned();
        assert!(parse_tree(&[first.clone(), other_window.into()]).is_ok());
        assert!(parse_tree(&[first, named_other.into()]).is_err());
        assert!(!id("$", b'$'));
        assert!(!id("@1; kill-server", b'@'));
        assert!(!id("%1; kill-server", b'%'));
    }
    #[test]
    fn panes_group_under_their_window_in_pane_order_and_zoom_marks_the_window() {
        let rows = |zoomed: &str| {
            [
                format!("$0|work|@1|0|agent|0|{zoomed}|%7|1|vim|vim|0"),
                format!("$0|work|@1|0|agent|0|{zoomed}|%4|0||node|1"),
                "$0|work|@2|1|logs|0|0|%5|0|tail|tail|1".to_owned(),
            ]
        };
        for (zoomed, expected) in [("0", false), ("1", true)] {
            let tree = parse_tree(&rows(zoomed)).unwrap();
            let json = serde_json::to_value(&tree).unwrap();
            let windows = &json[0]["windows"];
            assert_eq!(windows[0]["zoomed"], expected);
            assert_eq!(windows[1]["zoomed"], false);
            let ids = |window: &serde_json::Value| {
                window["panes"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|pane| pane["id"].as_str().unwrap().to_owned())
                    .collect::<Vec<_>>()
            };
            assert_eq!(ids(&windows[0]), ["%4", "%7"]);
            assert_eq!(ids(&windows[1]), ["%5"]);
            // The default title is blank; the command and the active pane are kept.
            assert_eq!(windows[0]["panes"][0]["title"], "");
            assert_eq!(windows[0]["panes"][0]["command"], "node");
            assert_eq!(windows[0]["panes"][0]["active"], true);
            assert_eq!(windows[0]["panes"][1]["active"], false);
        }
    }
    #[test]
    fn rows_that_disagree_about_a_window_or_repeat_a_pane_retire_the_tree() {
        let head = "$0|work|@1|0|agent|0|0";
        for rows in [
            // The window renamed, zoomed or reindexed between two panes of one listing.
            ["$0|work|@1|0|other|0|0|%2|1|||0"],
            ["$0|work|@1|0|agent|0|1|%2|1|||0"],
            ["$0|work|@1|3|agent|0|0|%2|1|||0"],
            // The same pane or pane index twice, a pane that is not an id, a flag that is not 0 or 1.
            ["$0|work|@1|0|agent|0|0|%1|1|||0"],
            ["$0|work|@1|0|agent|0|0|%2|0|||0"],
            ["$0|work|@1|0|agent|0|0|2|1|||0"],
            ["$0|work|@1|0|agent|0|0|%2|1|||2"],
            ["$0|work|@1|0|agent|0|0|%2|1||0"],
        ] {
            let all = [format!("{head}|%1|0|||1"), rows[0].into()];
            assert_eq!(
                parse_tree(&all).expect_err(rows[0]).kind(),
                "tmux_protocol",
                "{}",
                rows[0]
            );
        }
        let title = "t".repeat(1025);
        assert!(parse_tree(&[format!("{head}|%1|0|{title}||1")]).is_err());
    }
    #[test]
    fn a_pane_target_needs_a_pane_id_and_a_window_target_needs_none() {
        let generation = "g".repeat(36);
        let target = |pane: Option<&str>| {
            Target::new(
                generation.clone(),
                "$1".into(),
                "@2".into(),
                pane.map(Into::into),
            )
        };
        assert!(target(None).valid());
        assert!(target(Some("%3")).valid());
        for pane in ["3", "%", "%3; kill-server", "@3", ""] {
            assert!(!target(Some(pane)).valid(), "{pane}");
        }
    }
    #[test]
    fn strict_block_and_notification_framing() {
        assert!(block_id("1 2 3"));
        assert!(!block_id("1 2 3 extra"));
        assert!(!notification("%sessions-changed").unwrap());
        assert!(!notification("%paste-buffer-changed buffer0").unwrap());
        assert!(notification("%session-window-changed $1 @2").unwrap());
        assert!(notification("%window-pane-changed @0 %1").unwrap());
        assert!(notification("%client-session-changed /dev/pts/9 $2 other").unwrap());
        assert!(notification("%client-detached /dev/pts/9").unwrap());
        assert!(notification("%session-window-changed $1 @2 trailing").is_err());
        assert!(notification("%session-window-changed $1 bad").is_err());
        assert!(notification("%end 1 2 3").is_err());
        assert!(notification("%output %1 arbitrary").is_err());
    }
}
