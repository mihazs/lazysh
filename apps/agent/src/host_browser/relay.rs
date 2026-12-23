//! The host browser relay: `lazysh-agent host-browser serve` (docs/host-browser.md, "Relay protocol").
//!
//! One SSH exec channel carries the [`wire`] format. The relay starts a Chrome-family browser with a private
//! profile and `--remote-debugging-pipe`, so no socket exists on the host, speaks the DevTools Protocol to it
//! over the pipe, and sends the client only frames, the page's title and address, and its own state. The client
//! never sends a protocol command: commands derived from client messages go through [`allow::command`], and a
//! client message that is not in the closed [`wire::Client`] set is refused and counted.
//!
//! Input reaches the browser only while the client has turned Control on (off at every start), as the few fixed
//! messages of [`input`], each bounded and rate limited. Navigation, tabs and the answer to a page's dialog are
//! not input, so Control does not gate them; each becomes the few allow-listed calls of [`Relay`] and a refused
//! address or operation is counted and dropped like any other message outside the closed set.
//!
//! The browser, its helpers and its profile end with the channel: standard input closing, SIGINT, SIGTERM or
//! SIGHUP, or the browser exiting. Nothing about a page is logged or written to disk.
use super::{
    allow, attach, bidi, browser_command, find_binary, firefox, input,
    ladder::{self, Ladder, Screencast},
    outbox::Outbox,
    profile, settings,
    tabs::{self, Reach, Tab, MAX_TABS, MAX_URL},
    terminate,
    wire::{self, Client, Viewport},
};
use crate::{Error, Result};
use base64::Engine;
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet, VecDeque},
    io::{self, BufRead, BufReader, Read, Write},
    path::Path,
    process::{Child, Command, Stdio},
    sync::{atomic::AtomicBool, mpsc, Arc},
    thread,
    time::{Duration, Instant},
};
pub(super) use tabs::bounded;

/// Chrome 111 added the origin check and the pipe behavior this relay relies on.
const MIN_VERSION: u32 = 111;
/// The first Chromium whose screencast keeps the last frame and bounds the frames in flight (`sendLastFrame`,
/// `maxFramesInFlight`), so that the relay's acknowledgements pace the browser itself.
const NATIVE_PACING_VERSION: u32 = 154;
const OPEN_TIMEOUT: Duration = Duration::from_secs(30);
/// How long an attach waits for the user to allow the connection on the host's screen. The browser sets no limit,
/// and each attempt raises a dialog on the host, so the relay gives up once and never retries.
const APPROVAL_TIMEOUT: Duration = Duration::from_secs(120);
/// How long a detach waits for the browser to have handled its last commands.
const DETACH_WAIT: Duration = Duration::from_secs(2);
/// The client is told it is waiting on the host only when the browser has not answered by then.
const APPROVAL_NOTICE: Duration = Duration::from_millis(750);
// A cold browser on a loaded CI runner needs well over the 1 s a developer machine takes.
const CALL_TIMEOUT: Duration = Duration::from_secs(90);
/// How long one command may wait for a browser to read its pipe before the browser counts as stalled.
const WRITE_TIMEOUT: Duration = Duration::from_secs(5);
/// A screencast frame is base64 of a JPEG of at most [`wire::MAX_JPEG`], inside a JSON object.
const MAX_BROWSER_MESSAGE: u64 = 8 << 20;
pub(super) const MAX_TITLE: usize = 512;
const TITLE_POLL: Duration = Duration::from_secs(1);
/// How long a navigation may run before the client is told it is taking too long.
const LOAD_LIMIT: Duration = Duration::from_secs(15);
/// How often the quality ladder and the idle time are looked at when nothing else wakes the relay.
pub(super) const TICK: Duration = Duration::from_millis(100);

pub struct Serve<'a> {
    /// The companion state directory: where the setting and the profiles live.
    pub state: &'a Path,
    pub binary: Option<&'a Path>,
    /// Pass --no-sandbox, for containers and CI runners that cannot create a sandbox.
    pub no_sandbox: bool,
    /// Use the single kept profile instead of a private one, and leave it for `host-browser --clear-data`.
    pub keep_profile: bool,
    /// How long a hidden view may keep the browser before the session ends with `IdleReleased`.
    pub idle_release: Duration,
}

pub(super) enum Event {
    Client(Vec<u8>),
    ClientGone,
    /// The client broke the framing: an unknown tag, an oversize or zero length.
    Violation,
    Browser(Value),
    BrowserGone,
    Stop,
}

/// Serve one client until it leaves or the browser does. Fails closed, before anything starts, while the host
/// browser switch is off.
pub fn serve(options: &Serve) -> Result<()> {
    let outbox = Arc::new(Outbox::default());
    let (written, done) = mpsc::channel();
    {
        let outbox = outbox.clone();
        thread::spawn(move || {
            let _ = outbox.drain(&mut io::stdout().lock());
            let _ = written.send(());
        });
    }
    let mut detail = None;
    let result = match session(options, &outbox, &mut detail) {
        Err(error) if error.class() == CLIENT_CLOSED => Ok(CLIENT_CLOSED),
        other => other,
    };
    outbox.close(
        result
            .as_ref()
            .map_or_else(|error| error.class(), |reason| reason),
        detail.as_deref(),
    );
    // A client that stopped reading must not hold the exit: the browser is already gone.
    let _ = done.recv_timeout(Duration::from_secs(2));
    result.map(|_| ())
}

pub(super) const CLIENT_CLOSED: &str = "ClientClosed";

/// What a relay may close in a browser that is the user's own: the pages it created, and no other. In a browser it
/// started, every page is its own and nothing is tracked.
#[derive(Default)]
pub(super) struct Owned(Option<BTreeSet<String>>);
impl Owned {
    pub(super) fn users_browser() -> Self {
        Self(Some(BTreeSet::new()))
    }
    /// Whether the browser is the user's own.
    pub(super) fn attached(&self) -> bool {
        self.0.is_some()
    }
    pub(super) fn claim(&mut self, id: &str) {
        if let Some(pages) = self.0.as_mut() {
            pages.insert(id.to_string());
        }
    }
    pub(super) fn release(&mut self, id: &str) {
        if let Some(pages) = self.0.as_mut() {
            pages.remove(id);
        }
    }
    /// A page of the user's own browser that this relay did not create.
    pub(super) fn theirs(&self, id: &str) -> bool {
        self.0.as_ref().is_some_and(|pages| !pages.contains(id))
    }
    /// Every page the relay created and has not closed, once, when the view ends.
    pub(super) fn take(&mut self) -> Option<BTreeSet<String>> {
        self.0.take()
    }
}

/// Ends the browser (its whole process group) when it goes out of scope, on every path.
pub(super) struct Running(pub(super) Child);
impl Drop for Running {
    fn drop(&mut self) {
        terminate(&mut self.0);
    }
}

fn session(
    options: &Serve,
    outbox: &Arc<Outbox>,
    detail: &mut Option<String>,
) -> Result<&'static str> {
    // Before anything else: the switch is off by default and an off switch must start nothing.
    settings::require_enabled(options.state)?;
    let (events, inbox) = mpsc::channel::<Event>();
    spawn_client_reader(events.clone());
    let stop = events.clone();
    // Also covers SIGINT, SIGTERM and SIGHUP through ctrlc's termination feature.
    let _ = ctrlc::set_handler(move || {
        let _ = stop.send(Event::Stop);
    });

    let Client::Open {
        browser,
        headed,
        viewport,
        url,
        attach,
    } = wait_for_open(&inbox)?
    else {
        return Err(Error::Browser("OpenExpected"));
    };
    let url = url.as_deref().unwrap_or("about:blank");
    if !matches!(browser.as_str(), "chrome" | "firefox") {
        return Err(Error::Browser("BrowserUnsupported"));
    }
    if !viewport.valid() {
        return Err(Error::Browser("ViewportInvalid"));
    }
    allow::address(url).map_err(|refusal| Error::Browser(refusal.reason()))?;
    if let Some(request) = attach {
        if !request.acknowledged {
            return Err(Error::Browser("AttachNotAcknowledged"));
        }
        let endpoint = attach::find(&browser, &request.id)?;
        if browser == "firefox" {
            return firefox::attach(&endpoint, viewport, outbox, detail, &events, &inbox);
        }
        return attached(&endpoint, viewport, options, outbox, detail, &events, inbox);
    }
    if browser == "firefox" {
        let open = firefox::Open {
            options,
            headed,
            viewport,
            url,
        };
        return firefox::session(&open, outbox, detail, &events, &inbox);
    }
    let binary = find_binary(options.binary)?;

    // Declared before the browser, so it is released after the browser has ended: removed, unless it is the kept one.
    let profile = profile::create(options.state, options.keep_profile)?;
    let mut command = browser_command(&binary, profile.path(), headed, options.no_sandbox);
    #[cfg(target_os = "linux")]
    // Leave room in Linux's 108-byte socket path for Chromium's temporary subdirectory and SingletonSocket.
    if std::env::var_os("TMPDIR").is_some_and(|path| path.as_encoded_bytes().len() > 56) {
        command.env_remove("TMPDIR");
    }
    command
        .arg("--remote-debugging-pipe")
        // The browser's own messages can name pages, so they are not kept; the reason names the operation.
        .stderr(Stdio::null())
        // The first page is loaded through the protocol, so that a failure to load it is reported like any other.
        .arg("about:blank");
    let Piped {
        child,
        to_browser,
        from_browser,
    } = spawn_piped(&mut command)?;
    let mut browser = Running(child);
    #[cfg(unix)]
    let command_fd = {
        use std::os::fd::AsRawFd;
        to_browser.as_raw_fd()
    };
    #[cfg(unix)]
    let to_browser = DeadlinePipe::new(to_browser, WRITE_TIMEOUT)?;
    spawn_browser_reader(from_browser, events);

    let link = Link {
        cdp: Cdp {
            to_browser: Box::new(to_browser),
            next: 0,
        },
        inbox,
        backlog: VecDeque::new(),
    };
    let mut relay = begin(
        link,
        outbox,
        viewport,
        options.idle_release,
        Owned::default(),
        detail,
    )?;
    if url != "about:blank" {
        relay.navigate(url)?;
    }
    let result = relay.settle().and_then(|()| relay.run());
    // Windows never gets here: `spawn_piped` refuses it, so only Unix keeps a profile through a protocol close.
    #[cfg(unix)]
    {
        // A browser that stopped reading cannot take a close either; the process-group cleanup ends it.
        let stalled = matches!(result, Err(Error::Browser("BrowserStalled")));
        if options.keep_profile
            && !stalled
            && close_kept_browser(&mut relay.link.cdp, command_fd).is_ok()
        {
            let _ = super::wait_for_browser_exit(&mut browser.0, Duration::from_secs(3));
        }
    }
    #[cfg(not(unix))]
    let _ = &mut browser;
    result
}

/// Use the browser the user already runs: nothing is started, its profile and settings are not touched, and the
/// connection ends with the session, leaving the browser and every page that was not opened here as they were.
fn attached(
    endpoint: &attach::Endpoint,
    viewport: Viewport,
    options: &Serve,
    outbox: &Arc<Outbox>,
    detail: &mut Option<String>,
    events: &mpsc::Sender<Event>,
    inbox: mpsc::Receiver<Event>,
) -> Result<&'static str> {
    let mut backlog = VecDeque::new();
    let (reader, writer) = connect_when_allowed(endpoint, outbox, &inbox, &mut backlog)?;
    firefox::spawn_reader(reader, events.clone(), Arc::new(AtomicBool::new(true)));
    let link = Link {
        cdp: Cdp {
            to_browser: Box::new(WebSocketPipe(writer.clone())),
            next: 0,
        },
        inbox,
        backlog,
    };
    let mut relay = match begin(
        link,
        outbox,
        viewport,
        options.idle_release,
        Owned::users_browser(),
        detail,
    ) {
        Ok(relay) => relay,
        Err(error) => {
            writer.close();
            return Err(error);
        }
    };
    let result = relay.settle().and_then(|()| relay.run());
    relay.detach();
    writer.close();
    result
}

/// Open the browser's WebSocket while the client may still leave. A browser in approval mode answers only when the
/// user allows the connection on the host's screen: that is a state the client is told about, not a failure, and it
/// ends once, with a refusal, a timeout or the client leaving, never with a second attempt.
pub(super) fn connect_when_allowed(
    endpoint: &attach::Endpoint,
    outbox: &Outbox,
    inbox: &mpsc::Receiver<Event>,
    backlog: &mut VecDeque<Event>,
) -> Result<(bidi::Reader, bidi::Writer)> {
    let (sender, connected) = mpsc::channel();
    let endpoint = endpoint.clone();
    thread::spawn(move || {
        let _ = sender.send(endpoint.connect());
    });
    let started = Instant::now();
    let mut told = false;
    loop {
        match connected.recv_timeout(Duration::from_millis(25)) {
            Ok(Ok(link)) => return Ok(link),
            Ok(Err(error)) => {
                return Err(Error::Browser(match error.kind() {
                    bidi::REFUSED => "AttachRefused",
                    io::ErrorKind::InvalidData => "BrowserEndpointInvalid",
                    _ => "BrowserEndpointUnreachable",
                }))
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                return Err(Error::Browser("BrowserEndpointUnreachable"))
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
        }
        match inbox.try_recv() {
            Ok(Event::Stop | Event::ClientGone) | Err(mpsc::TryRecvError::Disconnected) => {
                return Err(Error::Browser(CLIENT_CLOSED));
            }
            Ok(Event::Violation) => return Err(Error::Browser("ProtocolViolation")),
            Ok(event) => backlog.push_back(event),
            Err(mpsc::TryRecvError::Empty) => {}
        }
        if !told && started.elapsed() >= APPROVAL_NOTICE {
            told = true;
            outbox.control(json!({"type": "state", "state": "awaitingApproval"}));
        }
        if started.elapsed() >= APPROVAL_TIMEOUT {
            return Err(Error::Browser("AttachApprovalTimeout"));
        }
    }
}

/// The DevTools Protocol over a browser's WebSocket: one text message per command, where the pipe ends each with a
/// NUL byte. [`Cdp::send`] writes a whole message and its NUL at once.
struct WebSocketPipe(bidi::Writer);
impl Write for WebSocketPipe {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        let message = bytes
            .strip_suffix(&[0])
            .and_then(|message| std::str::from_utf8(message).ok())
            .ok_or(io::ErrorKind::InvalidInput)?;
        self.0.send(message)?;
        Ok(bytes.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// Check the browser, deny its downloads, list its pages and start streaming the first, once a link to a browser
/// exists. `owned` is `Some` for a browser the user runs: the pages the relay opens, which are the only ones it
/// may close.
fn begin(
    mut link: Link,
    outbox: &Arc<Outbox>,
    viewport: Viewport,
    idle_release: Duration,
    mut owned: Owned,
    detail: &mut Option<String>,
) -> Result<Relay> {
    let product = link.call("Browser.getVersion", json!({}), None)?["product"]
        .as_str()
        .unwrap_or_default()
        .to_string();
    if major(&product).is_none_or(|major| major < MIN_VERSION) {
        *detail = Some(bounded(&product, 64));
        return Err(Error::Browser("BrowserVersionUnsupported"));
    }
    // Denied before any page can start one, and reported (`eventsEnabled`); the allow-list refuses every other
    // behavior.
    link.call(
        "Browser.setDownloadBehavior",
        json!({"behavior": "deny", "eventsEnabled": true}),
        None,
    )?;
    link.call("Target.setDiscoverTargets", json!({"discover": true}), None)?;
    let targets = link.call("Target.getTargets", json!({}), None)?;
    let mut tabs: Vec<Tab> = targets["targetInfos"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Tab::page)
        .take(MAX_TABS)
        .collect();
    if tabs.is_empty() {
        let tab = link.create_tab()?;
        owned.claim(&tab.id);
        tabs.push(tab);
    }
    let target = tabs[0].id.clone();
    let page_session = link.attach(&target, viewport)?;

    let mut relay = Relay {
        link,
        outbox: outbox.clone(),
        session: page_session,
        target,
        viewport,
        paused: false,
        capture_start: None,
        paused_since: None,
        idle_release,
        ladder: Ladder::new(Instant::now()),
        quality: None,
        control: false,
        limit: input::Limit::new(Instant::now()),
        sequence: 0,
        frames: FramePacer::default(),
        native_pacing: major(&product).is_some_and(|major| major >= NATIVE_PACING_VERSION),
        refused: BTreeMap::new(),
        notices: BTreeMap::new(),
        page: (String::new(), String::new()),
        polled: Instant::now(),
        tabs,
        reach: Reach::default(),
        reach_asked: None,
        loading: false,
        dialog: false,
        sent: Value::Null,
        owned,
        load: None,
    };
    relay.start_screencast()?;
    let mut capabilities = json!({"view": true, "control": true, "navigation": true, "tabs": true});
    if relay.owned.attached() {
        capabilities["attached"] = true.into();
    }
    outbox.control(running_state(&product, viewport, capabilities));
    relay.report_quality();
    relay.send_tabs(false);
    Ok(relay)
}

/// Chrome's protocol close flushes kept storage before exit on builds where SIGTERM does not.
/// This fixed browser-wide command is only available to relay teardown, never through the allow-list.
#[cfg(unix)]
fn close_kept_browser(cdp: &mut Cdp, fd: std::os::fd::RawFd) -> io::Result<()> {
    // SAFETY: cdp still owns this descriptor. Nonblocking mode prevents teardown from waiting
    // on a full pipe, and the process-group cleanup handles any failed close.
    let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
    if flags < 0 || unsafe { libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) } < 0 {
        return Err(io::Error::last_os_error());
    }
    cdp.to_browser
        .write_all(b"{\"id\":0,\"method\":\"Browser.close\"}\0")
}

fn wait_for_open(inbox: &mpsc::Receiver<Event>) -> Result<Client> {
    match inbox.recv_timeout(OPEN_TIMEOUT) {
        Ok(Event::Client(body)) => serde_json::from_slice(&body)
            .map_err(|_| Error::Browser("OpenExpected"))
            .and_then(|client| match client {
                open @ Client::Open { .. } => Ok(open),
                _ => Err(Error::Browser("OpenExpected")),
            }),
        Ok(Event::Violation) => Err(Error::Browser("ProtocolViolation")),
        Ok(Event::Stop | Event::ClientGone) => Err(Error::Browser(CLIENT_CLOSED)),
        Ok(Event::Browser(_) | Event::BrowserGone) | Err(mpsc::RecvTimeoutError::Disconnected) => {
            Err(Error::Browser("OpenExpected"))
        }
        Err(mpsc::RecvTimeoutError::Timeout) => Err(Error::Browser("OpenTimeout")),
    }
}

fn spawn_client_reader(events: mpsc::Sender<Event>) {
    thread::spawn(move || {
        let mut input = io::stdin().lock();
        let last = loop {
            match wire::read(&mut input, wire::MAX_CLIENT) {
                Ok(Some((wire::JSON, body))) => {
                    if events.send(Event::Client(body)).is_err() {
                        return;
                    }
                }
                Ok(Some(_)) => break Event::Violation,
                Err(error) if error.kind() == io::ErrorKind::InvalidData => break Event::Violation,
                Ok(None) | Err(_) => break Event::ClientGone,
            }
        };
        let _ = events.send(last);
    });
}

/// The browser writes one JSON message, then a NUL byte.
fn spawn_browser_reader(from_browser: Box<dyn Read + Send>, events: mpsc::Sender<Event>) {
    thread::spawn(move || {
        let mut reader = BufReader::new(from_browser);
        loop {
            let mut buffer = Vec::new();
            let read = (&mut reader)
                .take(MAX_BROWSER_MESSAGE + 1)
                .read_until(0, &mut buffer);
            if read.is_err() || buffer.last() != Some(&0) {
                break;
            }
            buffer.pop();
            if let Ok(message) = serde_json::from_slice(&buffer) {
                if events.send(Event::Browser(message)).is_err() {
                    return;
                }
            }
        }
        let _ = events.send(Event::BrowserGone);
    });
}

/// The browser's command pipe, written without blocking: a browser that stays alive but stops reading it fails
/// the write with `TimedOut` after `timeout`, instead of holding the relay (and the channel's end) hostage.
#[cfg(unix)]
struct DeadlinePipe {
    pipe: io::PipeWriter,
    timeout: Duration,
}
#[cfg(unix)]
impl DeadlinePipe {
    fn new(pipe: io::PipeWriter, timeout: Duration) -> io::Result<Self> {
        use std::os::fd::AsRawFd;
        let fd = pipe.as_raw_fd();
        // SAFETY: `pipe` owns this descriptor for the whole call.
        let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
        if flags < 0 || unsafe { libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) } < 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(Self { pipe, timeout })
    }
}
#[cfg(unix)]
impl Write for DeadlinePipe {
    /// One deadline covers the whole buffer, so the count is always all of it.
    fn write(&mut self, mut bytes: &[u8]) -> io::Result<usize> {
        use std::os::fd::AsRawFd;
        let (total, deadline) = (bytes.len(), Instant::now() + self.timeout);
        while !bytes.is_empty() {
            match self.pipe.write(bytes) {
                Ok(written) => bytes = &bytes[written..],
                Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
                Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                    let left = deadline.saturating_duration_since(Instant::now());
                    if left.is_zero() {
                        return Err(io::ErrorKind::TimedOut.into());
                    }
                    let mut pollfd = libc::pollfd {
                        fd: self.pipe.as_raw_fd(),
                        events: libc::POLLOUT,
                        revents: 0,
                    };
                    // SAFETY: one valid pollfd; a signal or an error only means the next write decides.
                    unsafe { libc::poll(&mut pollfd, 1, left.as_millis().max(1) as libc::c_int) };
                }
                Err(error) => return Err(error),
            }
        }
        Ok(total)
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// A started browser and the relay's ends of its pipe.
struct Piped {
    child: Child,
    to_browser: io::PipeWriter,
    from_browser: Box<dyn Read + Send>,
}

/// Both pipe ends the browser inherits: it reads commands on fd 3 and writes replies and events on fd 4.
// shortcut: no pipe transport off Unix, so no browser there; Windows hosts are not supported, and the viewer
// says so. Upgrade only if a Windows host is ever required. One signature serves both builds, so the stub
// cannot drift from the real function (it did, and broke the Windows build).
fn spawn_piped(command: &mut Command) -> Result<Piped> {
    #[cfg(not(unix))]
    {
        let _ = command;
        Err(Error::Browser("HostBrowserUnsupported"))
    }
    #[cfg(unix)]
    spawn_piped_unix(command)
}

#[cfg(unix)]
fn spawn_piped_unix(command: &mut Command) -> Result<Piped> {
    use std::os::{
        fd::{AsRawFd, FromRawFd, OwnedFd},
        unix::process::CommandExt,
    };
    // A copy above fd 4, so that a pipe the system happened to number 3 or 4 is not closed by the exec.
    fn above_four(fd: OwnedFd) -> io::Result<OwnedFd> {
        // SAFETY: duplicates a descriptor this function owns; the result is owned straight away.
        let copy = unsafe { libc::fcntl(fd.as_raw_fd(), libc::F_DUPFD_CLOEXEC, 10) };
        if copy < 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(unsafe { OwnedFd::from_raw_fd(copy) })
    }
    let (commands_in, commands_out) = io::pipe()?;
    let (replies_in, replies_out) = io::pipe()?;
    let browser_reads = above_four(OwnedFd::from(commands_in))?;
    let browser_writes = above_four(OwnedFd::from(replies_out))?;
    let (reads, writes) = (browser_reads.as_raw_fd(), browser_writes.as_raw_fd());
    // SAFETY: dup2 and errno are async-signal-safe and the closure touches no memory of the parent.
    unsafe {
        command.pre_exec(move || {
            if libc::dup2(reads, 3) < 0 || libc::dup2(writes, 4) < 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        });
    }
    let child = command.spawn()?;
    // Closing the parent's copies lets the end of the browser's output reach the reader as end of file.
    drop((browser_reads, browser_writes));
    Ok(Piped {
        child,
        to_browser: commands_out,
        from_browser: Box::new(replies_in),
    })
}

/// What the client is told once the page streams: the browser, the page size and what the adapter can do.
pub(super) fn running_state(browser: &str, viewport: Viewport, capabilities: Value) -> Value {
    json!({
        "type": "state",
        "state": "running",
        "browser": browser,
        "viewport": {"width": viewport.width, "height": viewport.height, "scale": viewport.scale},
        "capabilities": capabilities,
    })
}

/// "HeadlessChrome/120.0.6099.109", "Chrome/120.0.6099.109" and "Firefox/160.0" are versions 120 and 160.
pub(super) fn major(product: &str) -> Option<u32> {
    product.split_once('/')?.1.split('.').next()?.parse().ok()
}

struct Cdp {
    to_browser: Box<dyn Write + Send>,
    next: u64,
}
impl Cdp {
    /// Every command passes the allow-list before it is written, whatever asked for it. A refusal here is a
    /// relay bug, never a client's request (the client cannot name a method).
    fn send(&mut self, method: &str, params: Value, session: Option<&str>) -> Result<u64> {
        allow::command(method, &params).map_err(|refusal| Error::Browser(refusal.reason()))?;
        self.next += 1;
        let mut message = json!({"id": self.next, "method": method, "params": params});
        if let Some(session) = session {
            message["sessionId"] = session.into();
        }
        let mut bytes = message.to_string().into_bytes();
        bytes.push(0);
        self.to_browser
            .write_all(&bytes)
            .and_then(|()| self.to_browser.flush())
            // The read end is closed: the browser exited between its last message and this command.
            .map_err(|error| match error.kind() {
                io::ErrorKind::BrokenPipe | io::ErrorKind::ConnectionReset => {
                    Error::Browser("BrowserExited")
                }
                // The browser is alive but has stopped reading: the session ends, and its process group with it.
                io::ErrorKind::TimedOut => Error::Browser("BrowserStalled"),
                _ => error.into(),
            })?;
        Ok(self.next)
    }
}

/// The browser's pipe and the relay's inbox, before the stream starts: calls wait for their reply.
struct Link {
    cdp: Cdp,
    inbox: mpsc::Receiver<Event>,
    /// Everything that arrived while a call waited, handled in order once the stream runs.
    backlog: VecDeque<Event>,
}
impl Link {
    /// Attach to a page and make it ready to show: its events on, its file chooser intercepted (which is how it
    /// is denied: the browser reports it and no file is supplied) and sized like the phone. The session's id.
    fn attach(&mut self, target: &str, viewport: Viewport) -> Result<String> {
        let attached = self.call(
            "Target.attachToTarget",
            json!({"targetId": target, "flatten": true}),
            None,
        )?;
        let session = attached["sessionId"]
            .as_str()
            .ok_or(Error::Browser("BrowserNoPage"))?
            .to_string();
        let on_page = Some(session.as_str());
        self.call("Page.enable", json!({}), on_page)?;
        self.call(
            "Page.setInterceptFileChooserDialog",
            json!({"enabled": true}),
            on_page,
        )?;
        self.call(
            "Emulation.setDeviceMetricsOverride",
            json!({
                "width": viewport.width,
                "height": viewport.height,
                "deviceScaleFactor": viewport.scale,
                "mobile": false,
            }),
            on_page,
        )?;
        Ok(session)
    }

    /// A new blank page.
    fn create_tab(&mut self) -> Result<Tab> {
        let created = self.call("Target.createTarget", json!({"url": "about:blank"}), None)?;
        let page = json!({"targetId": created["targetId"], "type": "page", "url": "about:blank"});
        Tab::page(&page).ok_or(Error::Browser("BrowserNoPage"))
    }

    fn call(&mut self, method: &str, params: Value, session: Option<&str>) -> Result<Value> {
        let id = self.cdp.send(method, params, session)?;
        let mut reply = await_reply(&self.inbox, &mut self.backlog, id)?;
        if reply.get("error").is_some() {
            Err(Error::Browser("BrowserProtocolError"))
        } else {
            Ok(reply["result"].take())
        }
    }
}

/// The browser's reply to call `id`, whatever it says. Everything else that arrives meanwhile is kept in
/// `backlog`, in order, for the loop that handles events; a client that leaves, a broken framing or a browser that
/// exits ends the wait.
pub(super) fn await_reply(
    inbox: &mpsc::Receiver<Event>,
    backlog: &mut VecDeque<Event>,
    id: u64,
) -> Result<Value> {
    let deadline = Instant::now() + CALL_TIMEOUT;
    loop {
        let wait = deadline.saturating_duration_since(Instant::now());
        match inbox.recv_timeout(wait) {
            Ok(Event::Browser(message)) if message["id"] == id => return Ok(message),
            Ok(Event::Stop | Event::ClientGone) => return Err(Error::Browser(CLIENT_CLOSED)),
            Ok(Event::BrowserGone) => return Err(Error::Browser("BrowserExited")),
            Ok(Event::Violation) => return Err(Error::Browser("ProtocolViolation")),
            Ok(other) => backlog.push_back(other),
            Err(_) => return Err(Error::Browser("BrowserStartTimeout")),
        }
    }
}

struct Relay {
    link: Link,
    outbox: Arc<Outbox>,
    session: String,
    target: String,
    viewport: Viewport,
    paused: bool,
    /// The unanswered start request for the currently shown, unpaused capture.
    capture_start: Option<u64>,
    /// When the view was hidden, while it is.
    paused_since: Option<Instant>,
    idle_release: Duration,
    ladder: Ladder,
    /// The rung and whether it is pinned, as last told to the client.
    quality: Option<(ladder::Rung, bool)>,
    /// Whether input reaches the browser. Off when a session starts, and it must be off again whenever the relay
    /// starts the browser anew: a client turns it on, never the relay.
    control: bool,
    limit: input::Limit,
    sequence: u32,
    frames: FramePacer,
    /// Whether the browser holds the last frame and has one in flight, so its acknowledgement is what paces it.
    /// Older browsers send every compositor frame and the relay drops the surplus.
    native_pacing: bool,
    /// Client messages that were refused, by reason and count: never their content.
    refused: BTreeMap<&'static str, u64>,
    /// What the browser refused to do for a page (a download, a file chooser), by kind and count.
    notices: BTreeMap<&'static str, u64>,
    page: (String, String),
    /// When the page's title was last asked for.
    polled: Instant,
    /// The browser's pages, in the order it first reported them; `target` is one of them.
    tabs: Vec<Tab>,
    /// Where back and forward lead from the shown page, as of its last settling.
    reach: Reach,
    /// The id of the history request whose answer is still awaited.
    reach_asked: Option<u64>,
    /// Whether the shown page's main frame is loading.
    loading: bool,
    /// Whether the shown page is waiting for an answer to a dialog.
    dialog: bool,
    /// The `tabs` message the client has, so that a change that is not one is not sent.
    sent: Value,
    /// `Some` when the browser is the user's own: the pages this relay opened, the only ones it closes. Every other
    /// page is the user's, and neither a page limit nor a close request from the client touches it.
    owned: Owned,
    /// The navigation that has not stopped loading yet.
    load: Option<Load>,
}

#[derive(Default)]
struct FramePacer {
    interval: Duration,
    ready: Option<Instant>,
    latest: Option<wire::Frame>,
    /// The browser's id for the capture frame in `latest`, whose acknowledgement waits for its turn to go out.
    /// A restarted capture gets a new pacer, so an acknowledgement never outlives its capture.
    ack: Option<Value>,
}

impl FramePacer {
    fn new(divisor: u32) -> Self {
        let interval = if divisor == 1 {
            Duration::ZERO
        } else {
            Duration::from_secs_f64(f64::from(divisor) / 60.0)
        };
        Self {
            interval,
            ..Self::default()
        }
    }

    fn take(&mut self, now: Instant) -> Option<wire::Frame> {
        if self.ready.is_some_and(|ready| now < ready) {
            return None;
        }
        let frame = self.latest.take()?;
        self.ready = Some(now + self.interval);
        Some(frame)
    }

    fn wait(&self, now: Instant) -> Duration {
        match (&self.latest, self.ready) {
            (Some(_), Some(ready)) => ready.saturating_duration_since(now).min(TICK),
            _ => TICK,
        }
    }
}

/// One navigation the client asked for, until its page stops loading.
struct Load {
    /// The id of the `Page.navigate` call, until its answer arrived.
    call: Option<u64>,
    url: String,
    started: Instant,
    /// What the client was told: nothing yet, that it takes too long, or that it failed.
    told: Told,
}
impl Load {
    fn new(url: &str) -> Self {
        Self {
            call: None,
            url: url.to_string(),
            started: Instant::now(),
            told: Told::Nothing,
        }
    }
}
#[derive(PartialEq)]
enum Told {
    Nothing,
    TimedOut,
    Failed,
}

/// The closed set of reasons a page can fail to load, from the browser's own error text, which is never forwarded.
fn load_failure(error: &str) -> &'static str {
    let name = error.strip_prefix("net::ERR_").unwrap_or(error);
    match name {
        "NAME_NOT_RESOLVED" | "NAME_RESOLUTION_FAILED" => "NameNotResolved",
        "CONNECTION_REFUSED" | "CONNECTION_RESET" | "CONNECTION_CLOSED" | "EMPTY_RESPONSE" => {
            "Refused"
        }
        "ADDRESS_UNREACHABLE"
        | "INTERNET_DISCONNECTED"
        | "NETWORK_CHANGED"
        | "CONNECTION_FAILED" => "Unreachable",
        "CONNECTION_TIMED_OUT" | "TIMED_OUT" => "TimedOut",
        _ if name.starts_with("CERT_") || name.starts_with("SSL_") => "CertificateInvalid",
        _ => "Other",
    }
}
/// Tell the client the rung it sees and whether it is pinned, when that changed since `reported`.
pub(super) fn report_quality(
    ladder: &Ladder,
    reported: &mut Option<(ladder::Rung, bool)>,
    outbox: &Outbox,
) {
    let quality = ladder.rung();
    if *reported != Some(quality) {
        *reported = Some(quality);
        outbox.control(json!({"type": "quality", "rung": quality.0, "pinned": quality.1}));
    }
}

impl Relay {
    /// Start the screencast at what the ladder wants now.
    fn start_screencast(&mut self) -> Result<()> {
        let screencast = self.ladder.apply(Instant::now());
        self.send_screencast(screencast)
    }

    fn send_screencast(&mut self, screencast: Screencast) -> Result<()> {
        // Chromium's frame divisor can discard the only repaint of a static page.
        self.frames = FramePacer::new(screencast.every_nth);
        let size = |css: u32| {
            (css as f32 * self.viewport.scale * screencast.percent as f32 / 100.0).round() as u32
        };
        let mut params = json!({
            "format": "jpeg",
            "quality": screencast.quality,
            "maxWidth": size(self.viewport.width),
            "maxHeight": size(self.viewport.height),
            "everyNthFrame": 1,
        });
        if self.native_pacing {
            // One frame in flight: the browser keeps the newest repaint until the paced acknowledgement.
            params["maxFramesInFlight"] = 1.into();
            params["sendLastFrame"] = true.into();
        }
        let id = self
            .link
            .cdp
            .send("Page.startScreencast", params, Some(&self.session))?;
        self.capture_start = Some(id);
        Ok(())
    }

    /// Move a running screencast to other parameters; the browser takes them at a start.
    fn restart_screencast(&mut self, screencast: Screencast) -> Result<()> {
        self.link
            .cdp
            .send("Page.stopScreencast", json!({}), Some(&self.session))?;
        self.send_screencast(screencast)
    }

    fn report_quality(&mut self) {
        report_quality(&self.ladder, &mut self.quality, &self.outbox);
    }

    /// Handle events until the session ends; the value is the reason it ended.
    fn run(&mut self) -> Result<&'static str> {
        loop {
            // Chrome announces an address change but not a title that the page sets later, and a page that
            // animates keeps the inbox busy, so the poll is on the clock, not on a quiet inbox.
            let now = Instant::now();
            self.offer_frame(now)?;
            if now >= self.polled + TITLE_POLL {
                self.polled = now;
                if !self.paused {
                    self.settle()?;
                }
            }
            if let Some(since) = self.paused_since {
                if now >= since + self.idle_release {
                    return Ok("IdleReleased");
                }
            } else if let Some(screencast) =
                self.ladder.tick(now, || self.outbox.has_pending_frame())
            {
                self.restart_screencast(screencast)?;
            }
            self.report_quality();
            if self
                .load
                .as_ref()
                .is_some_and(|load| load.told == Told::Nothing && now >= load.started + LOAD_LIMIT)
            {
                self.load_failed("TimedOut");
                // Unlike a failure, a page that is only slow may still finish, and then the client hears `loaded`.
                if let Some(load) = self.load.as_mut() {
                    load.told = Told::TimedOut;
                }
            }
            let event = match self.link.backlog.pop_front() {
                Some(event) => event,
                None => match self
                    .link
                    .inbox
                    .recv_timeout(self.frames.wait(Instant::now()))
                {
                    Ok(event) => event,
                    Err(mpsc::RecvTimeoutError::Timeout) => continue,
                    Err(mpsc::RecvTimeoutError::Disconnected) => return Ok(CLIENT_CLOSED),
                },
            };
            if let Some(reason) = self.handle(event)? {
                return Ok(reason);
            }
        }
    }

    fn client(&mut self, body: &[u8]) -> Result<()> {
        match serde_json::from_slice::<Client>(body) {
            Ok(Client::Ack { .. }) => {
                if self.outbox.ack() {
                    self.ladder.delivered();
                }
            }
            Ok(Client::Quality { rung }) => self.ladder.choose(rung, Instant::now()),
            Ok(Client::Pause {}) if !self.paused => {
                self.paused = true;
                self.capture_start = None;
                self.paused_since = Some(Instant::now());
                self.frames.latest = None;
                self.frames.ack = None;
                self.outbox.pause(true);
                self.link
                    .cdp
                    .send("Page.stopScreencast", json!({}), Some(&self.session))?;
                self.outbox
                    .control(json!({"type": "state", "state": "paused"}));
            }
            Ok(Client::Resume {}) if self.paused => {
                self.paused = false;
                self.paused_since = None;
                self.outbox.pause(false);
                self.start_screencast()?;
                self.outbox
                    .control(json!({"type": "state", "state": "running"}));
            }
            Ok(Client::Pause {} | Client::Resume {}) => {}
            Ok(Client::Control { on }) => self.control = on,
            Ok(Client::Navigate { url }) => self.navigate(&url)?,
            Ok(Client::Back {}) => self.travel(self.reach.back)?,
            Ok(Client::Forward {}) => self.travel(self.reach.forward)?,
            Ok(Client::Reload {}) => {
                self.page_call("Page.reload", json!({}))?;
            }
            Ok(Client::Stop {}) => {
                self.page_call("Page.stopLoading", json!({}))?;
            }
            Ok(Client::Tabs {}) => self.send_tabs(true),
            Ok(Client::ActivateTab { id }) => self.activate(&id)?,
            Ok(Client::NewTab {}) => self.new_tab()?,
            Ok(Client::CloseTab { id }) => self.close_tab(&id)?,
            Ok(Client::AnswerDialog { accept, text }) => self.answer(accept, text)?,
            // A second open, or any message outside the closed set: counted, never forwarded.
            Ok(Client::Open { .. }) | Err(_) => self.refuse(allow::Refusal::Unlisted.reason()),
            // What is left is input; `input::commands` refuses a message that is not.
            Ok(message) => self.input(&message)?,
        }
        Ok(())
    }

    /// One input message: refused while Control is off, outside the bounds or in a flood, else its calls in order.
    // shortcut: turning Control off while a button is held leaves the page's button pressed until the next click;
    // upgrade when the viewer can start a drag and switch Control off in the same gesture.
    fn input(&mut self, message: &Client) -> Result<()> {
        if !self.control {
            self.refuse(input::CONTROL_OFF);
            return Ok(());
        }
        match input::commands(message, self.viewport) {
            Err(reason) => self.refuse(reason),
            Ok(_) if !self.limit.admit(message, Instant::now()) => self.refuse(input::RATE_LIMITED),
            Ok(calls) => {
                self.ladder.input(Instant::now());
                for (method, params) in calls {
                    self.link.cdp.send(method, params, Some(&self.session))?;
                }
            }
        }
        Ok(())
    }

    fn refuse(&mut self, reason: &'static str) {
        if let Some(count) = tally(&mut self.refused, reason) {
            self.outbox
                .control(json!({"type": "refused", "reason": reason, "count": count}));
        }
    }

    /// The browser refused to do `kind` for the page: a download or a file chooser, denied before it began.
    fn notice(&mut self, kind: &'static str) {
        if let Some(count) = tally(&mut self.notices, kind) {
            self.outbox
                .control(json!({"type": "notice", "kind": kind, "count": count}));
        }
    }

    /// `Some(reason)` ends the session: the browser has no page left.
    fn browser(&mut self, message: &Value) -> Result<Option<&'static str>> {
        let params = &message["params"];
        match message["method"].as_str() {
            // An event of the shown page.
            Some(method) if message["sessionId"] == self.session.as_str() => {
                self.page_event(method, params)?;
            }
            // Downloads are reported by the browser, not by a page.
            Some("Browser.downloadWillBegin") => self.notice("download"),
            Some("Target.targetCreated") => self.seen(&params["targetInfo"], true)?,
            Some("Target.targetInfoChanged") => self.seen(&params["targetInfo"], false)?,
            Some("Target.targetDestroyed") => {
                let id = params["targetId"].as_str().unwrap_or_default();
                let listed = self.tabs.len();
                self.owned.release(id);
                self.tabs.retain(|tab| tab.id != id);
                if id == self.target {
                    return self.shown_page_gone();
                }
                if self.tabs.len() != listed {
                    self.send_tabs(false);
                }
            }
            Some("Target.detachedFromTarget") if params["sessionId"] == self.session.as_str() => {
                return self.shown_page_gone();
            }
            Some("Target.targetCrashed") if params["targetId"] == self.target.as_str() => {
                return Err(Error::Browser("PageCrashed"));
            }
            _ => self.reply(message)?,
        }
        Ok(None)
    }

    fn page_event(&mut self, method: &str, params: &Value) -> Result<()> {
        match method {
            "Page.screencastFrame" => self.frame(params)?,
            // The main frame of a page has the id of its target (measured on Chromium 157).
            "Page.frameStartedLoading" | "Page.frameStoppedLoading"
                if params["frameId"] == self.target.as_str() =>
            {
                self.loading = method == "Page.frameStartedLoading";
                self.send_tabs(false);
                if !self.loading {
                    // Until the answer to the call is in, this is the stop of the page that was shown before.
                    if self.load.as_ref().is_some_and(|load| load.call.is_none()) {
                        if let Some(load) =
                            self.load.take().filter(|load| load.told != Told::Failed)
                        {
                            drop(load);
                            self.outbox.control(json!({"type": "loaded"}));
                        }
                    }
                    self.settle()?;
                }
            }
            "Page.navigatedWithinDocument" => self.settle()?,
            // A page the browser could not load is replaced by its own error page; this covers a link the page
            // followed, which no `Page.navigate` answer reports.
            "Page.frameNavigated"
                if params["frame"]["id"] == self.target.as_str()
                    && params["frame"]["url"]
                        .as_str()
                        .is_some_and(|url| url.starts_with("chrome-error:")) =>
            {
                let url = params["frame"]["unreachableUrl"]
                    .as_str()
                    .unwrap_or_default();
                // A navigation of the client's own is reported with its reason by the answer to its call.
                if self.load.is_none() {
                    self.load = Some(Load::new(url));
                    self.load_failed("Other");
                }
            }
            "Page.javascriptDialogOpening" => match tabs::dialog(params) {
                Some(dialog) => {
                    self.dialog = true;
                    self.outbox.control(dialog);
                }
                // A dialog the controls cannot show must not leave its page blocked.
                None => {
                    self.page_call("Page.handleJavaScriptDialog", json!({"accept": false}))?;
                }
            },
            "Page.javascriptDialogClosed" => self.dialog_closed(),
            "Page.fileChooserOpened" => self.notice("fileChooser"),
            _ => {}
        }
        Ok(())
    }

    fn reply(&mut self, message: &Value) -> Result<()> {
        if self.capture_start.is_some_and(|id| message["id"] == id) {
            self.capture_start = None;
            if message["error"].is_object() {
                return Err(Error::Browser("CaptureStartRefused"));
            }
        } else if self
            .load
            .as_ref()
            .is_some_and(|load| load.call.is_some_and(|id| message["id"] == id))
        {
            if let Some(load) = self.load.as_mut() {
                load.call = None;
            }
            if let Some(error) = message["result"]["errorText"].as_str() {
                self.load_failed(load_failure(error));
            }
        } else if self.reach_asked.is_some_and(|id| message["id"] == id) {
            self.reach_asked = None;
            self.reach = Reach::of(&message["result"]);
            self.send_tabs(false);
        } else if let Some(infos) = message["result"]["targetInfos"].as_array() {
            // Only pages already listed are updated: one that went away meanwhile stays gone.
            for tab in infos.iter().filter_map(Tab::page) {
                if let Some(listed) = self.tabs.iter_mut().find(|listed| listed.id == tab.id) {
                    *listed = tab;
                }
            }
            if let Some(info) = infos
                .iter()
                .find(|info| info["targetId"] == self.target.as_str())
            {
                self.page(info);
            }
            self.send_tabs(false);
        }
        Ok(())
    }

    /// Load `url` in the shown page. The allow-list refuses anything but `http`, `https` and `about:blank`.
    fn navigate(&mut self, url: &str) -> Result<()> {
        let call = self.page_call("Page.navigate", json!({"url": url}))?;
        self.load = call.map(|call| Load {
            call: Some(call),
            ..Load::new(url)
        });
        Ok(())
    }

    /// Tell the client the shown page did not load, with a reason from the closed set and the address it was given.
    fn load_failed(&mut self, reason: &'static str) {
        let Some(load) = self.load.as_mut() else {
            return;
        };
        load.told = Told::Failed;
        let url = bounded(&load.url, MAX_URL);
        self.outbox
            .control(json!({"type": "loadFailed", "reason": reason, "url": url}));
    }

    /// A call on the shown page. The allow-list is asked first, so that what it refuses (an address that is not
    /// `http`, `https` or `about:blank`) is counted and dropped, not a failure of the relay.
    fn page_call(&mut self, method: &str, params: Value) -> Result<Option<u64>> {
        if let Err(refusal) = allow::command(method, &params) {
            self.refuse(refusal.reason());
            return Ok(None);
        }
        self.link
            .cdp
            .send(method, params, Some(&self.session))
            .map(Some)
    }

    /// Ask for the shown page's history and the pages' titles. Chromium announces a page's title through a target
    /// change for its first page only, not after a later navigation (measured), so they are read again whenever
    /// a page settles.
    fn settle(&mut self) -> Result<()> {
        self.link.cdp.send("Target.getTargets", json!({}), None)?;
        self.reach_asked = self.page_call("Page.getNavigationHistory", json!({}))?;
        Ok(())
    }

    /// Send the tab list and what the controls show about the shown page, when it is not what the client has.
    fn send_tabs(&mut self, force: bool) {
        let tabs = tabs::view(
            &self.tabs,
            &self.target,
            self.reach.back.is_some(),
            self.reach.forward.is_some(),
            self.loading,
        );
        if force || tabs != self.sent {
            self.outbox.tabs(&tabs);
            self.sent = tabs;
        }
    }

    /// A page the browser told us about. A popup that the shown page opened becomes the shown page, like in a
    /// browser, and a page beyond [`MAX_TABS`] is closed again.
    fn seen(&mut self, info: &Value, created: bool) -> Result<()> {
        let Some(tab) = Tab::page(info) else {
            return Ok(());
        };
        let id = tab.id.clone();
        let listed = self.tabs.iter().position(|listed| listed.id == id);
        let popup = created && listed.is_none() && info["openerId"] == self.target.as_str();
        match listed {
            Some(at) => self.tabs[at] = tab,
            None if self.tabs.len() >= MAX_TABS => {
                // Told once, when it is created; the change notices that follow are not a second page. A page of
                // the user's own browser is only left out of the list.
                if created && !self.owned.attached() {
                    self.link
                        .cdp
                        .send("Target.closeTarget", json!({"targetId": id}), None)?;
                }
                return Ok(());
            }
            None => self.tabs.push(tab),
        }
        if id == self.target {
            self.page(info);
        }
        self.send_tabs(false);
        if popup {
            self.show(&id)?;
        }
        Ok(())
    }

    /// Show another page: the shown one is left, and the new one is sized like the phone and starts its frames.
    /// `false` when that page had gone by now.
    // shortcut: each call waits for its answer (up to CALL_TIMEOUT) and client messages queue meanwhile, so a page
    // that hangs while attached stalls the session until the timeout ends it; upgrade to one pending call per step
    // if a hung page is ever seen in practice.
    fn show(&mut self, id: &str) -> Result<bool> {
        // Attach and size the foreground tab so Chrome captures its surface, rather than the
        // previous tab's pixels on the first frame of a newly attached screencast.
        let activated = self
            .link
            .call("Target.activateTarget", json!({"targetId": id}), None);
        let session = match activated.and_then(|_| self.link.attach(id, self.viewport)) {
            Ok(session) => session,
            Err(Error::Browser("BrowserProtocolError")) => {
                self.tabs.retain(|tab| tab.id != id);
                self.send_tabs(false);
                return Ok(false);
            }
            Err(error) => return Err(error),
        };
        // A dialog left open would keep its page blocked for as long as nobody looks at it.
        if self.dialog {
            self.page_call("Page.handleJavaScriptDialog", json!({"accept": false}))?;
            self.dialog_closed();
        }
        self.capture_start = None;
        let left = std::mem::replace(&mut self.session, session);
        self.link
            .cdp
            .send("Page.stopScreencast", json!({}), Some(&left))?;
        if self.owned.attached() {
            // The user's page is not left sized like the phone.
            self.link.cdp.send(
                "Emulation.clearDeviceMetricsOverride",
                json!({}),
                Some(&left),
            )?;
        }
        self.link
            .cdp
            .send("Target.detachFromTarget", json!({"sessionId": left}), None)?;
        self.target = id.to_string();
        (self.reach, self.reach_asked, self.loading) = (Reach::default(), None, false);
        if !self.paused {
            self.start_screencast()?;
        }
        if let Some(tab) = self.tabs.iter().find(|tab| tab.id == id) {
            self.page = (String::new(), String::new());
            let page = (tab.title.clone(), tab.url.clone());
            announce_page(&self.outbox, &mut self.page, &page.0, &page.1);
        }
        self.settle()?;
        self.send_tabs(false);
        Ok(true)
    }

    /// The shown page is gone: another takes the view, or the session ends when the browser has none left.
    fn shown_page_gone(&mut self) -> Result<Option<&'static str>> {
        self.dialog_closed();
        let gone = self.target.clone();
        self.tabs.retain(|tab| tab.id != gone);
        while let Some(next) = self.tabs.last().map(|tab| tab.id.clone()) {
            if self.show(&next)? {
                return Ok(None);
            }
        }
        Ok(Some("PageClosed"))
    }

    fn dialog_closed(&mut self) {
        if std::mem::take(&mut self.dialog) {
            self.outbox.control(json!({"type": "dialogClosed"}));
        }
    }

    fn travel(&mut self, entry: Option<i64>) -> Result<()> {
        if let Some(entry) = entry {
            self.page_call("Page.navigateToHistoryEntry", json!({"entryId": entry}))?;
        }
        Ok(())
    }

    fn activate(&mut self, id: &str) -> Result<()> {
        if id == self.target {
            return Ok(());
        }
        if !self.tabs.iter().any(|tab| tab.id == id) {
            self.refuse(allow::Refusal::Unlisted.reason());
            return Ok(());
        }
        self.show(id).map(|_| ())
    }

    fn new_tab(&mut self) -> Result<()> {
        if self.tabs.len() >= MAX_TABS {
            self.refuse(allow::Refusal::Unlisted.reason());
            return Ok(());
        }
        let tab = self.link.create_tab()?;
        let id = tab.id.clone();
        self.owned.claim(&id);
        self.tabs.push(tab);
        self.show(&id).map(|_| ())
    }

    fn close_tab(&mut self, id: &str) -> Result<()> {
        if self.owned.theirs(id) || !self.tabs.iter().any(|tab| tab.id == id) {
            self.refuse(allow::Refusal::Unlisted.reason());
            return Ok(());
        }
        // A browser keeps a page: the last one is replaced by a blank one first, never left without any.
        if self.tabs.len() == 1 {
            let blank = self.link.create_tab()?;
            self.owned.claim(&blank.id);
            self.tabs.push(blank);
        }
        self.link
            .cdp
            .send("Target.closeTarget", json!({"targetId": id}), None)?;
        Ok(())
    }

    /// Give the user's browser back as it was found: the shown page unsized and no longer streamed, the pages this
    /// relay opened closed, and nothing else touched. Never `Browser.close`. Best effort: the connection closing
    /// ends whatever a failed call leaves.
    fn detach(&mut self) {
        let Some(owned) = self.owned.take() else {
            return;
        };
        let session = Some(self.session.as_str());
        for (method, params) in [
            ("Page.stopScreencast", json!({})),
            ("Emulation.clearDeviceMetricsOverride", json!({})),
        ] {
            let _ = self.link.cdp.send(method, params, session);
        }
        for id in owned {
            let _ = self
                .link
                .cdp
                .send("Target.closeTarget", json!({"targetId": id}), None);
        }
        // Replies come in order, so this one means the browser has handled the rest: a socket closed while it still
        // has our commands unread would be reset and they would be lost.
        let Ok(last) = self.link.cdp.send("Target.getTargets", json!({}), None) else {
            return;
        };
        let deadline = Instant::now() + DETACH_WAIT;
        while let Ok(event) = self
            .link
            .inbox
            .recv_timeout(deadline.saturating_duration_since(Instant::now()))
        {
            match event {
                Event::Browser(reply) if reply["id"] == last => break,
                Event::BrowserGone => break,
                _ => {}
            }
        }
    }

    fn answer(&mut self, accept: bool, text: Option<String>) -> Result<()> {
        let text = text.unwrap_or_default();
        if !self.dialog {
            self.refuse(allow::Refusal::Unlisted.reason());
        } else if text.len() > input::MAX_TEXT {
            self.refuse(input::OUT_OF_RANGE);
        } else {
            self.page_call(
                "Page.handleJavaScriptDialog",
                json!({"accept": accept, "promptText": text}),
            )?;
        }
        Ok(())
    }

    fn frame(&mut self, params: &Value) -> Result<()> {
        let session = &params["sessionId"];
        let Some(frame) = self.decoded(params) else {
            // Nothing to show, and the browser must not stall on it.
            return self.acknowledge(session);
        };
        if self.native_pacing {
            self.frames.ack = Some(session.clone());
        } else {
            // Acknowledged at once: the link's round trip must not throttle the browser; only the newest frame
            // is kept.
            self.acknowledge(session)?;
        }
        self.frames.latest = Some(frame);
        self.offer_frame(Instant::now())
    }

    fn acknowledge(&mut self, session: &Value) -> Result<()> {
        self.link.cdp.send(
            "Page.screencastFrameAck",
            json!({"sessionId": session}),
            Some(&self.session),
        )?;
        Ok(())
    }

    /// The frame of a `Page.screencastFrame` event, unless the relay has no use for it.
    fn decoded(&self, params: &Value) -> Option<wire::Frame> {
        let data = params["data"].as_str()?;
        if self.paused {
            return None;
        }
        // Base64 is a third larger than the bytes it carries.
        if data.len() > wire::MAX_JPEG / 3 * 4 + 4 {
            return None;
        }
        let jpeg = base64::engine::general_purpose::STANDARD
            .decode(data)
            .ok()?;
        if jpeg.len() > wire::MAX_JPEG {
            return None;
        }
        let metadata = &params["metadata"];
        Some(wire::Frame {
            sequence: 0,
            width: metadata["deviceWidth"].as_f64().unwrap_or(0.0) as u16,
            height: metadata["deviceHeight"].as_f64().unwrap_or(0.0) as u16,
            scroll_y: metadata["scrollOffsetY"].as_f64().unwrap_or(0.0) as f32,
            timestamp_ms: (metadata["timestamp"].as_f64().unwrap_or(0.0) * 1000.0) as u64,
            jpeg,
        })
    }

    /// Hand the newest frame to the client when its turn has come, and only then let the browser send the next.
    fn offer_frame(&mut self, now: Instant) -> Result<()> {
        if let Some(mut frame) = self.frames.take(now) {
            self.sequence = self.sequence.wrapping_add(1);
            frame.sequence = self.sequence;
            self.ladder.produced();
            self.outbox.frame(&frame);
            if let Some(session) = self.frames.ack.take() {
                self.acknowledge(&session)?;
            }
        }
        Ok(())
    }

    /// The title and address are untrusted text: bounded here, shown as text only by the client.
    fn page(&mut self, info: &Value) {
        let (title, url) = (
            info["title"].as_str().unwrap_or_default(),
            info["url"].as_str().unwrap_or_default(),
        );
        announce_page(&self.outbox, &mut self.page, title, url);
    }
}

/// Tell the client the page's title and address when they changed since `announced`, bounded: they are untrusted
/// text, shown as text only.
pub(super) fn announce_page(
    outbox: &Outbox,
    announced: &mut (String, String),
    title: &str,
    url: &str,
) {
    let page = (bounded(title, MAX_TITLE), bounded(url, MAX_URL));
    if page != *announced {
        outbox.page(&page.0, &page.1);
        *announced = page;
    }
}

/// What an adapter's loop does with the events that reach it; the meaning of the ones that end the session, and
/// of a client that leaves, is the same for every browser.
pub(super) trait Handler {
    fn client(&mut self, body: &[u8]) -> Result<()>;
    /// A message from the browser; `Some(reason)` ends the session.
    fn browser(&mut self, message: &Value) -> Result<Option<&'static str>>;

    fn handle(&mut self, event: Event) -> Result<Option<&'static str>> {
        match event {
            Event::Stop | Event::ClientGone => Ok(Some(CLIENT_CLOSED)),
            Event::Violation => Err(Error::Browser("ProtocolViolation")),
            Event::BrowserGone => Err(Error::Browser("BrowserExited")),
            Event::Client(body) => self.client(&body).map(|()| None),
            Event::Browser(message) => self.browser(&message),
        }
    }
}
impl Handler for Relay {
    fn client(&mut self, body: &[u8]) -> Result<()> {
        Relay::client(self, body)
    }
    fn browser(&mut self, message: &Value) -> Result<Option<&'static str>> {
        Relay::browser(self, message)
    }
}

/// Count one more of `kind`. It is `Some` for the first and for every doubling after it, which is what the
/// client is told, so a flood stays small.
pub(super) fn tally(counts: &mut BTreeMap<&'static str, u64>, kind: &'static str) -> Option<u64> {
    let count = counts.entry(kind).or_default();
    *count += 1;
    count.is_power_of_two().then_some(*count)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frame_pacing_keeps_the_latest_repaint_until_eligible() {
        let mut pacer = FramePacer::new(6);
        let start = Instant::now();
        let frame = |sequence| wire::Frame {
            sequence,
            width: 1,
            height: 1,
            scroll_y: 0.0,
            timestamp_ms: 0,
            jpeg: Vec::new(),
        };
        pacer.latest = Some(frame(1));
        assert_eq!(pacer.take(start).unwrap().sequence, 1);
        pacer.latest = Some(frame(2));
        assert!(pacer.take(start + Duration::from_millis(20)).is_none());
        pacer.latest = Some(frame(3));
        assert_eq!(
            pacer.wait(start + Duration::from_millis(40)),
            Duration::from_millis(60)
        );
        assert_eq!(
            pacer
                .take(start + Duration::from_millis(100))
                .unwrap()
                .sequence,
            3
        );
        assert_eq!(pacer.wait(start + Duration::from_millis(100)), TICK);

        // A resumed or boosted capture starts without a pending frame or an old deadline.
        pacer.latest = Some(frame(4));
        pacer = FramePacer::new(1);
        assert!(pacer.take(start).is_none());
        for sequence in [5, 6] {
            pacer.latest = Some(frame(sequence));
            assert_eq!(pacer.take(start).unwrap().sequence, sequence);
        }
    }

    #[test]
    fn the_browser_version_is_read_from_its_product_and_never_guessed() {
        for (product, major_version) in [
            ("Chrome/120.0.6099.109", Some(120)),
            ("HeadlessChrome/111.0.5563.64", Some(111)),
            ("Chromium/99", Some(99)),
            ("Chrome", None),
            ("Chrome/x.1", None),
            ("", None),
        ] {
            assert_eq!(major(product), major_version, "{product}");
        }
    }

    // The agent is built for Windows too, where the relay only answers that the host has no browser pipe.
    #[cfg(windows)]
    #[test]
    fn a_windows_host_has_no_browser_pipe_and_says_so() {
        assert!(matches!(
            spawn_piped(&mut Command::new("cmd.exe")),
            Err(Error::Browser("HostBrowserUnsupported"))
        ));
    }

    #[test]
    fn a_write_to_a_browser_that_has_gone_reports_the_browser_exiting() {
        let (reader, writer) = io::pipe().unwrap();
        drop(reader);
        let mut cdp = Cdp {
            to_browser: Box::new(writer),
            next: 0,
        };
        assert!(matches!(
            cdp.send("Page.reload", json!({}), Some("s")),
            Err(Error::Browser("BrowserExited"))
        ));
    }

    #[test]
    fn a_command_to_a_browser_that_has_exited_says_so() {
        // A pipe whose read end is gone, as the browser's is once it has exited.
        let (reader, writer) = io::pipe().unwrap();
        drop(reader);
        let mut cdp = Cdp {
            to_browser: Box::new(writer),
            next: 0,
        };
        let error = cdp.send("Page.reload", json!({}), Some("s")).unwrap_err();
        assert_eq!(error.class(), "BrowserExited");
    }

    #[cfg(unix)]
    #[test]
    fn a_browser_that_stops_reading_its_pipe_ends_the_session_instead_of_blocking_it() {
        let (reader, writer) = io::pipe().unwrap();
        let (done, result) = mpsc::channel();
        thread::spawn(move || {
            let mut cdp = Cdp {
                to_browser: Box::new(
                    DeadlinePipe::new(writer, Duration::from_millis(300)).unwrap(),
                ),
                next: 0,
            };
            let started = Instant::now();
            // Nothing reads: a pipe holds 64 KiB, so a few commands of 20 KiB fill it.
            let outcome = (0..10)
                .map(|_| {
                    cdp.send(
                        "Input.insertText",
                        json!({"text": "a".repeat(20_000)}),
                        Some("s"),
                    )
                })
                .find_map(|sent| sent.err());
            let _ = done.send((outcome.map(|error| error.class()), started.elapsed()));
        });
        let (class, took) = result
            .recv_timeout(Duration::from_secs(10))
            .expect("the write blocked on a browser that stopped reading");
        drop(reader);
        assert_eq!(class, Some("BrowserStalled"));
        assert!(took < Duration::from_secs(5), "{took:?}");
    }

    #[cfg(unix)]
    #[test]
    fn a_browser_that_keeps_reading_gets_every_command_whole() {
        let (mut reader, writer) = io::pipe().unwrap();
        let mut cdp = Cdp {
            to_browser: Box::new(DeadlinePipe::new(writer, Duration::from_secs(5)).unwrap()),
            next: 0,
        };
        let text = "a".repeat(200_000);
        let drain = thread::spawn(move || {
            let mut bytes = Vec::new();
            let mut byte = [0];
            while reader.read_exact(&mut byte).is_ok() {
                bytes.push(byte[0]);
                if byte[0] == 0 {
                    break;
                }
            }
            bytes
        });
        cdp.send("Input.insertText", json!({"text": text}), Some("s"))
            .unwrap();
        let bytes = drain.join().unwrap();
        assert_eq!(bytes.last(), Some(&0));
        assert!(bytes.len() > 200_000);
    }

    #[cfg(unix)]
    #[test]
    fn kept_browser_close_is_fixed_and_does_not_wait_on_a_full_pipe() {
        use std::os::fd::AsRawFd;

        let (mut reader, writer) = io::pipe().unwrap();
        let fd = writer.as_raw_fd();
        let mut cdp = Cdp {
            to_browser: Box::new(writer),
            next: 0,
        };
        assert!(cdp.send("Browser.close", json!({}), None).is_err());
        close_kept_browser(&mut cdp, fd).unwrap();
        let expected = b"{\"id\":0,\"method\":\"Browser.close\"}\0";
        let mut message = vec![0; expected.len()];
        reader.read_exact(&mut message).unwrap();
        assert_eq!(&message, expected);
        let block = [0; 512];
        while cdp.to_browser.write_all(&block).is_ok() {}
        assert_eq!(
            close_kept_browser(&mut cdp, fd).unwrap_err().kind(),
            io::ErrorKind::WouldBlock
        );
    }

    #[test]
    fn the_relay_cannot_send_what_the_allow_list_refuses() {
        let mut cdp = Cdp {
            to_browser: Box::new(io::sink()),
            next: 0,
        };
        for (method, params) in [
            ("Network.getCookies", json!({})),
            ("Runtime.evaluate", json!({"expression": "document.cookie"})),
            ("Browser.setDownloadBehavior", json!({"behavior": "allow"})),
            ("Page.navigate", json!({"url": "file:///etc/passwd"})),
        ] {
            assert!(cdp.send(method, params, None).is_err(), "{method}");
        }
        assert_eq!(cdp.next, 0, "a refused command still took an id");
        assert!(cdp.send("Page.reload", json!({}), Some("s")).is_ok());
    }
}
