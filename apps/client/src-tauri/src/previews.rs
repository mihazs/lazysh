use crate::app_lock::{AccessLease, Guarded, GuardedError};
pub(crate) type Protected<T> = std::result::Result<Guarded<T>, GuardedError<crate::ssh::SshError>>;
#[cfg(desktop)]
use crate::host::Cmd;
use crate::host::Host;
use crate::ssh::{AppState, Result, SshError};
use serde::Serialize;
use std::{collections::HashMap, future::Future, sync::Arc, task::Poll, time::Duration};
use tauri::State;
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    net::TcpListener,
    sync::{watch, Mutex, Semaphore},
    task::JoinSet,
    time::timeout,
};

mod proxy;

const MAX_FORWARDS: usize = 16;
const MAX_PER_SESSION: usize = 4;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    id: String,
    remote_port: u16,
    remote_address: String,
    local_port: u16,
    url: String,
    picker_token: Option<String>,
}
struct Forward {
    session_id: String,
    preview: Preview,
    stop: watch::Sender<bool>,
    finished: watch::Receiver<bool>,
}
#[derive(Clone, Default)]
pub struct PreviewState(Arc<Mutex<HashMap<String, Forward>>>);
impl PreviewState {
    /// Whether a preview of this app already listens on `port` of the device loopback.
    pub(crate) async fn uses_local_port(&self, port: u16) -> bool {
        let forwards = self.0.lock().await;
        forwards.values().any(|f| f.preview.local_port == port)
    }
    pub(crate) async fn cancel_for_lock(&self) {
        let forwards = self.0.lock().await;
        for forward in forwards.values() {
            forward.stop.send_replace(true);
        }
    }
}

#[tauri::command]
#[allow(clippy::too_many_arguments)] // Native-injected lease and states plus the typed IPC fields.
pub async fn start_preview(
    access: AccessLease,
    state: State<'_, AppState>,
    local: State<'_, crate::local::LocalState>,
    previews: State<'_, PreviewState>,
    session_id: String,
    remote_port: u16,
    remote_address: Option<String>,
    annotations: Option<bool>,
) -> Protected<Preview> {
    access
        .run(async {
            if remote_port == 0 {
                return Err(SshError::new(
                    "invalid_port",
                    "Enter a port from 1 to 65535",
                ));
            }
            let remote_address = remote_address.unwrap_or_else(|| "127.0.0.1".into());
            if remote_address != "127.0.0.1" && remote_address != "::1" {
                return Err(SshError::new(
                    "invalid_address",
                    "Previews can connect only to host loopback addresses",
                ));
            }
            let host = Arc::new(Host::resolve(&state, &local, &session_id, &access).await?);
            let mut forwards = previews.0.lock().await;
            if forwards.len() >= MAX_FORWARDS
                || forwards
                    .values()
                    .filter(|f| f.session_id == session_id)
                    .count()
                    >= MAX_PER_SESSION
            {
                return Err(SshError::new(
                    "preview_limit",
                    "Close a preview before opening another",
                ));
            }
            // Keep the remote port when free, so dev-server redirects retain their port. A local
            // dev server owns its port (perhaps on another address family), so a local preview
            // always takes a fresh one and never rebinds it.
            let listener = match TcpListener::bind((
                std::net::Ipv4Addr::LOCALHOST,
                if matches!(*host, Host::Remote(_)) {
                    remote_port
                } else {
                    0
                },
            ))
            .await
            {
                Ok(listener) => listener,
                Err(_) => TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0)).await?,
            };
            let local_port = listener.local_addr()?.port();
            let id = uuid::Uuid::new_v4().to_string();
            let preview = Preview {
                id: id.clone(),
                remote_port,
                remote_address: remote_address.clone(),
                local_port,
                url: format!("http://127.0.0.1:{local_port}/"),
                picker_token: annotations
                    .unwrap_or(false)
                    .then(|| uuid::Uuid::new_v4().to_string()),
            };
            let picker_token = preview.picker_token.clone();
            let (stop, stopped) = watch::channel(false);
            let (finished, completion) = watch::channel(false);
            access.check()?;
            access.with_current(|| {
                forwards.insert(
                    id.clone(),
                    Forward {
                        session_id,
                        preview: preview.clone(),
                        stop,
                        finished: completion,
                    },
                );
            })?;
            drop(forwards);
            let store = previews.0.clone();
            let cancelled = host.closed();
            let worker_access = access.clone();
            tauri::async_runtime::spawn(async move {
                let remote_host = if remote_address == "::1" {
                    format!("[::1]:{remote_port}")
                } else {
                    format!("127.0.0.1:{remote_port}")
                };
                let connect_access = worker_access.clone();
                let connect = move || {
                    let host = host.clone();
                    let remote_address = remote_address.clone();
                    let access = connect_access.clone();
                    async move {
                        access.check()?;
                        host.connect_tcp(
                            &access,
                            &remote_address,
                            remote_port,
                            tokio::time::Instant::now() + Duration::from_secs(15),
                        )
                        .await
                    }
                };
                tokio::select! { biased;
                    _ = worker_access.cancelled() => {},
                    _ = async { if let Some(token) = picker_token {
                    proxy::listener(listener, cancelled, stopped, token, remote_host, connect)
                        .await;
                } else {
                    relay_listener(listener, cancelled, stopped, connect).await;
                }} => {},
                }
                store.lock().await.remove(&id);
                let _ = finished.send(true);
            });
            Ok(preview)
        })
        .await
}

pub(crate) async fn remote_stream(
    handle: &crate::ssh::SshHandle,
    access: &AccessLease,
    address: &str,
    port: u16,
    deadline: tokio::time::Instant,
) -> Result<russh::ChannelStream<russh::client::Msg>> {
    // A session confirms at most four channel openings at a time. A page or a
    // discovery probe burst opens more, so wait for a free opening within this
    // stream's own deadline instead of failing the extra connections.
    const BUSY_RETRY: Duration = Duration::from_millis(20);
    loop {
        match crate::ssh::open_owned(
            handle,
            access,
            deadline,
            crate::ssh::ChannelRequest::DirectTcp {
                host: address.into(),
                port: u32::from(port),
            },
        )
        .await
        {
            Ok(channel) => {
                access.check()?;
                return Ok(channel.into_stream());
            }
            Err(error)
                if error.kind() == "ssh_open_busy"
                    && tokio::time::Instant::now() + BUSY_RETRY < deadline =>
            {
                tokio::time::sleep(BUSY_RETRY).await;
            }
            Err(error) => return Err(error),
        }
    }
}

// One owner enforces the connection cap and drains all children before returning.
pub(crate) async fn serve_connections<F, Fut>(
    listener: TcpListener,
    mut cancelled: watch::Receiver<bool>,
    mut stopped: watch::Receiver<bool>,
    accept: F,
) where
    F: Fn(tokio::net::TcpStream) -> Fut,
    Fut: Future<Output = ()> + Send + 'static,
{
    let slots = Arc::new(Semaphore::new(16));
    let mut connections = JoinSet::new();
    if *cancelled.borrow() || *stopped.borrow() {
        return;
    }
    loop {
        tokio::select! {
            _ = cancelled.changed() => break,
            _ = stopped.changed() => break,
            Some(_) = connections.join_next(), if !connections.is_empty() => {},
            accepted = listener.accept() => {
                let Ok((local, _)) = accepted else { break };
                let Ok(slot) = slots.clone().try_acquire_owned() else { continue };
                let connection = accept(local);
                connections.spawn(async move { let _slot = slot; connection.await; });
            }
        }
    }
    drop(listener);
    connections.abort_all();
    while connections.join_next().await.is_some() {}
}

async fn relay_listener<F, Fut, S>(
    listener: TcpListener,
    cancelled: watch::Receiver<bool>,
    stopped: watch::Receiver<bool>,
    connect: F,
) where
    F: Fn() -> Fut,
    Fut: Future<Output = Result<S>> + Send + 'static,
    S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    serve_connections(listener, cancelled, stopped, move |mut local| {
        let connection = connect();
        async move {
            let Ok(Ok(mut remote)) = timeout(Duration::from_secs(15), connection).await else {
                return;
            };
            // Bound abandoned sockets while allowing dev-server WebSocket sessions.
            let _ = timeout(
                Duration::from_secs(3600),
                tokio::io::copy_bidirectional(&mut local, &mut remote),
            )
            .await;
        }
    })
    .await;
}

#[tauri::command]
pub async fn list_previews(
    access: AccessLease,
    state: State<'_, AppState>,
    local: State<'_, crate::local::LocalState>,
    previews: State<'_, PreviewState>,
    session_id: String,
) -> Protected<Vec<Preview>> {
    access
        .run(async {
            Host::resolve(&state, &local, &session_id, &access).await?;
            Ok(previews
                .0
                .lock()
                .await
                .values()
                .filter(|f| f.session_id == session_id)
                .map(|f| f.preview.clone())
                .collect())
        })
        .await
}

#[tauri::command]
pub async fn stop_preview(
    previews: State<'_, PreviewState>,
    session_id: String,
    preview_id: String,
) -> Result<()> {
    let forward = previews
        .0
        .lock()
        .await
        .get(&preview_id)
        .filter(|forward| forward.session_id == session_id)
        .map(|forward| (forward.stop.clone(), forward.finished.clone()));
    if let Some((stop, mut finished)) = forward {
        let _ = stop.send(true);
        if !*finished.borrow() {
            timeout(Duration::from_secs(2), finished.changed())
                .await
                .map_err(|_| SshError::new("timeout", "Preview shutdown did not finish"))?
                .map_err(|_| {
                    SshError::new(
                        "preview_closed",
                        "Preview worker ended without confirming shutdown",
                    )
                })?;
        }
    }
    Ok(())
}

#[derive(Serialize)]
pub struct Listener {
    pub(crate) port: u16,
    pub(crate) address: String,
    pub(crate) process: Option<String>,
    pub(crate) pid: Option<u32>,
    http: Option<bool>,
    framework: Option<Framework>,
}
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Framework {
    NextJs,
}

#[derive(Serialize)]
struct HttpProbe {
    http: bool,
    framework: Option<Framework>,
}

/// Lists the loopback and wildcard listeners in `ss -ltnp` or `lsof -F pcn` output.
pub(crate) fn parse_listeners(text: &str) -> Vec<Listener> {
    let mut listeners = Vec::new();
    let mut process = None;
    let mut pid = None;
    for line in text.lines().take(4096) {
        if let Some(value) = line.strip_prefix('p') {
            pid = value.parse::<u32>().ok();
            process = None;
            continue;
        }
        if let Some(value) = line.strip_prefix('c') {
            process = safe_process(value);
            continue;
        }
        let lsof = line.starts_with('n');
        let address = if let Some(value) = line.strip_prefix('n') {
            value.trim()
        } else if let Some(value) = line.split_whitespace().nth(3) {
            value
        } else {
            continue;
        };
        let ss_process = line
            .split("users:((\"")
            .nth(1)
            .and_then(|tail| tail.split('"').next())
            .and_then(safe_process);
        let ss_pid = line
            .split(",pid=")
            .nth(1)
            .and_then(|tail| tail.split([',', ')']).next())
            .and_then(|value| value.parse().ok());
        let (process, pid) = if lsof {
            (process.clone(), pid)
        } else {
            (ss_process, ss_pid)
        };
        if !add_listener(&mut listeners, address, process, pid) {
            break;
        }
    }
    listeners.sort_by_key(|entry| entry.port);
    listeners
}
#[cfg_attr(not(desktop), allow(dead_code))]
/// Lists the TCP listeners in `netstat -ano` output (`TCP <local> <foreign> <state> <pid>`).
/// The state word is localized, so a listener is a TCP row whose foreign port is 0.
fn parse_netstat(text: &str) -> Vec<Listener> {
    let mut listeners = Vec::new();
    for line in text.lines().take(4096) {
        let mut columns = line.split_whitespace();
        let (Some("TCP"), Some(local), Some(foreign)) =
            (columns.next(), columns.next(), columns.next())
        else {
            continue;
        };
        if foreign.ends_with(":0")
            && !add_listener(
                &mut listeners,
                local,
                None,
                columns.last().and_then(|pid| pid.parse().ok()),
            )
        {
            break;
        }
    }
    listeners.sort_by_key(|entry| entry.port);
    listeners
}
/// Adds the listener at `address` (`host:port`) unless it is neither loopback nor wildcard
/// or already listed. False once the list is full.
fn add_listener(
    listeners: &mut Vec<Listener>,
    address: &str,
    process: Option<String>,
    pid: Option<u32>,
) -> bool {
    let Some((host, port)) = address.rsplit_once(':') else {
        return true;
    };
    let Ok(port) = port.parse::<u16>() else {
        return true;
    };
    if port == 0
        || !matches!(
            host,
            "127.0.0.1" | "0.0.0.0" | "*" | "[::]" | "[::1]" | "::" | "::1"
        )
    {
        return true;
    }
    if !listeners
        .iter()
        .any(|entry| entry.port == port && entry.address == host)
    {
        listeners.push(Listener {
            port,
            address: host.to_owned(),
            process,
            pid,
            http: None,
            framework: None,
        });
    }
    listeners.len() < 256
}
fn safe_process(value: &str) -> Option<String> {
    (!value.is_empty() && value.len() <= 256 && !value.chars().any(char::is_control))
        .then(|| value.to_owned())
}

const LISTENERS: &str = "if command -v ss >/dev/null 2>&1; then ss -H -ltnp; else lsof -nP -iTCP -sTCP:LISTEN -F pcn; fi";

/// Every loopback-reachable TCP listener the host shows this user, from `ss` or else `lsof`.
pub(crate) async fn host_listeners(
    session: &crate::ssh::Session,
    access: &AccessLease,
) -> Result<Vec<Listener>> {
    let text = crate::ssh::exec_for_access(session, LISTENERS.into(), access)
        .await
        .map_err(crate::multiplexer::host_shell)?;
    Ok(parse_listeners(&text))
}

#[tauri::command]
pub async fn discover_preview_ports(
    access: AccessLease,
    state: State<'_, AppState>,
    local: State<'_, crate::local::LocalState>,
    session_id: String,
    allow_ports: Option<Vec<u16>>,
    probe_http: Option<bool>,
) -> Protected<Vec<Listener>> {
    access.run(async {
    if allow_ports
        .as_ref()
        .is_some_and(|ports| ports.len() > 1024 || ports.contains(&0))
    {
        return Err(SshError::new(
            "invalid_ports",
            "Choose at most 1024 ports from 1 to 65535",
        ));
    }
    let host = Arc::new(Host::resolve(&state, &local, &session_id, &access).await?);
    if allow_ports.as_ref().is_some_and(Vec::is_empty) {
        return Ok(Vec::new());
    }
    access.check()?;
    let listeners: Vec<_> = listening(&host, &access).await?
        .into_iter()
        .filter(|listener| {
            allow_ports
                .as_ref()
                .is_none_or(|ports| ports.contains(&listener.port))
        })
        .collect();
    if !probe_http.unwrap_or(false) {
        return Ok(listeners);
    }
    let mut tasks = JoinSet::new();
    let mut result = Vec::new();
    for mut listener in listeners {
        if tasks.len() == 16 {
            if let Some(Ok(row)) = tasks.join_next().await {
                result.push(row);
            }
        }
        let host = host.clone();
        let worker_access = access.clone();
        tasks.spawn(async move {
            let address = if listener.address.contains(':') { "::1" } else { "127.0.0.1" };
            let mut cancel = host.closed();
            let port = listener.port;
            let probe = async {
                worker_access.check()?;
                let stream = host.connect_tcp(&worker_access, address, port, tokio::time::Instant::now() + Duration::from_millis(1500)).await?;
                read_http_status(stream, address, port).await
            };
            let observed = if *cancel.borrow() { None } else {
                tokio::select! {
                    _ = cancel.changed() => None,
                    _ = worker_access.cancelled() => None,
                    result = timeout(Duration::from_millis(1500), probe) => result.ok().and_then(std::result::Result::ok),
                }
            };
            listener.http = Some(observed.as_ref().is_some_and(|probe| probe.http));
            listener.framework = observed.and_then(|probe| probe.framework);
            listener
        });
    }
    while let Some(Ok(row)) = tasks.join_next().await {
        result.push(row);
    }
    if *host.closed().borrow() {
        return Err(SshError::new("disconnected", "Session is disconnected"));
    }
    result.sort_by_key(|row| row.port);
    Ok(result)

    }).await
}

/// The host's TCP listeners: the remote shell line over SSH, argv on this device
/// (`ss` or `lsof`, `netstat` on Windows) parsed here. A WSL target lists its distribution's.
async fn listening(host: &Host, access: &AccessLease) -> Result<Vec<Listener>> {
    match host {
        Host::Remote(session) => host_listeners(session, access).await,
        #[cfg(desktop)]
        Host::Local(_) if host.in_wsl() => Ok(parse_listeners(
            &host
                .run(access, &Cmd::new(&[], &["sh", "-c", LISTENERS]))
                .await?,
        )),
        #[cfg(desktop)]
        Host::Local(_) if cfg!(windows) => Ok(parse_netstat(
            &host
                .run(access, &Cmd::new(&[], &["netstat", "-ano"]))
                .await?,
        )),
        #[cfg(desktop)]
        Host::Local(_) => {
            let ss = Cmd::new(&[], &["ss", "-H", "-ltnp"]);
            let lsof = Cmd::new(&[], &["lsof", "-nP", "-iTCP", "-sTCP:LISTEN", "-F", "pcn"]);
            let command = if crate::host::local_program("ss").await {
                ss
            } else {
                lsof
            };
            Ok(parse_listeners(&host.run(access, &command).await?))
        }
    }
}

async fn read_http_status<S: AsyncRead + AsyncWrite + Unpin>(
    mut stream: S,
    address: &str,
    port: u16,
) -> Result<HttpProbe> {
    let address = if address.contains(':') {
        format!("[{address}]")
    } else {
        address.to_owned()
    };
    stream
        .write_all(
            format!("HEAD / HTTP/1.1\r\nHost: {address}:{port}\r\nConnection: close\r\n\r\n")
                .as_bytes(),
        )
        .await?;
    let mut status = [0; 12];
    stream.read_exact(&mut status).await?;
    let http = status.starts_with(b"HTTP/1.0 ") || status.starts_with(b"HTTP/1.1 ");
    let http = http && status[9..].iter().all(u8::is_ascii_digit);
    let framework = if http {
        available_framework(&mut stream, &status).await
    } else {
        None
    };
    Ok(HttpProbe { http, framework })
}

// Optional metadata must never wait beyond the already-successful status probe.
// Read one byte at a time to stop exactly at the header boundary, before any body.
async fn available_framework<S: AsyncRead + Unpin>(
    stream: &mut S,
    status: &[u8],
) -> Option<Framework> {
    let mut headers = Vec::from(status);
    let mut byte = [0];
    while headers.len() < 8192 {
        let available = {
            let mut read = std::pin::pin!(stream.read(&mut byte));
            std::future::poll_fn(|cx| Poll::Ready(read.as_mut().poll(cx))).await
        };
        match available {
            Poll::Ready(Ok(1)) => headers.push(byte[0]),
            _ => return None,
        }
        if headers.ends_with(b"\r\n\r\n") {
            let text = std::str::from_utf8(&headers).ok()?;
            let mut powered_by = None;
            for (index, field) in text
                .split("\r\n")
                .skip(1)
                .filter(|line| !line.is_empty())
                .enumerate()
            {
                if index >= 64 {
                    return None;
                }
                let (name, value) = field.split_once(':')?;
                let name = hyper::header::HeaderName::from_bytes(name.as_bytes()).ok()?;
                hyper::header::HeaderValue::from_bytes(value.as_bytes()).ok()?;
                if name == "x-powered-by" {
                    if powered_by.is_some() {
                        return None;
                    }
                    powered_by = Some(value.trim_matches([' ', '\t']));
                }
            }
            return powered_by
                .filter(|value| value.eq_ignore_ascii_case("Next.js"))
                .map(|_| Framework::NextJs);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpStream;
    #[tokio::test]
    async fn lock_signals_all_preview_workers() {
        let state = PreviewState::default();
        let mut signals = Vec::new();
        for index in 0..2 {
            let (stop, stopped) = watch::channel(false);
            let (_done, finished) = watch::channel(false);
            signals.push(stopped);
            state.0.lock().await.insert(
                index.to_string(),
                Forward {
                    session_id: format!("session-{index}"),
                    preview: Preview {
                        id: index.to_string(),
                        remote_port: 3000,
                        remote_address: "127.0.0.1".into(),
                        local_port: 12345,
                        url: "http://127.0.0.1:12345".into(),
                        picker_token: None,
                    },
                    stop,
                    finished,
                },
            );
        }
        state.cancel_for_lock().await;
        assert!(signals.iter().all(|signal| *signal.borrow()));
    }

    #[tokio::test]
    async fn explicit_http_probe_uses_head_and_checks_the_status_line() {
        for (response, expected) in [
            (b"HTTP/1.1 200 OK\r\n\r\n".as_slice(), true),
            (b"HTTP/1.0 404 Not Found\r\n\r\n".as_slice(), true),
            (b"SSH-2.0-OpenSSH_10\r\n".as_slice(), false),
            (b"HTTP/1.1 xyz Bad\r\n\r\n".as_slice(), false),
        ] {
            let (client, mut server) = tokio::io::duplex(1024);
            let peer = tokio::spawn(async move {
                let mut request = [0; 512];
                let count = server.read(&mut request).await.unwrap();
                assert_eq!(
                    &request[..count],
                    b"HEAD / HTTP/1.1\r\nHost: [::1]:3000\r\nConnection: close\r\n\r\n"
                );
                server.write_all(response).await.unwrap();
            });
            assert_eq!(
                read_http_status(client, "::1", 3000).await.unwrap().http,
                expected
            );
            peer.await.unwrap();
        }
    }

    #[tokio::test(start_paused = true)]
    async fn probe_reports_only_a_bounded_explicit_nextjs_header() {
        let oversized = format!(
            "HTTP/1.1 200 OK\r\nX-Powered-By: Next.js\r\nX-Padding: {}\r\n\r\n",
            "a".repeat(8192)
        );
        let fields = format!(
            "HTTP/1.1 200 OK\r\nX-Powered-By: Next.js\r\n{}\r\n",
            "X-Extra: value\r\n".repeat(64)
        );
        for (response, expected) in [
            (
                "HTTP/1.1 200 OK\r\nX-Powered-By: Next.js\r\n\r\n",
                Some(Framework::NextJs),
            ),
            (
                "HTTP/1.1 404 Missing\r\nx-POWERED-by:\tNext.js \t\r\n\r\n",
                Some(Framework::NextJs),
            ),
            ("HTTP/1.1 200 OK\r\nX-Powered-By: Express\r\n\r\n", None),
            (
                "HTTP/1.1 200 OK\r\nX-Powered-By: Next.js\r\nX-Powered-By: Express\r\n\r\n",
                None,
            ),
            (
                "HTTP/1.1 200 OK\r\nX-Powered-By: Next.js\r\nX-Powered-By: Next.js\r\n\r\n",
                None,
            ),
            (
                "HTTP/1.1 200 OK\r\nX-Powered-By: Next.js\r\n bad: folding\r\n\r\n",
                None,
            ),
            (
                "HTTP/1.1 200 OK\r\nX-Powered-By: Next.js\r\nBad-Header: bad\0value\r\n\r\n",
                None,
            ),
            (
                "HTTP/1.1 200 OK\r\nContent-Length: 30\r\n\r\nX-Powered-By: Next.js\r\n\r\n",
                None,
            ),
            // Keep the peer alive: neither partial headers nor a status-only peer may add a wait.
            ("HTTP/1.1 200 OK\r\nX-Powered-By: Next.js\r\n", None),
            ("HTTP/1.1 200 ", None),
            (oversized.as_str(), None),
            (fields.as_str(), None),
        ] {
            let (client, mut server) = tokio::io::duplex(response.len() + 512);
            server.write_all(response.as_bytes()).await.unwrap();
            let before = tokio::time::Instant::now();
            let probe = timeout(
                Duration::from_millis(1),
                read_http_status(client, "127.0.0.1", 3000),
            )
            .await
            .unwrap()
            .unwrap();
            assert!(probe.http);
            assert_eq!(
                tokio::time::Instant::now(),
                before,
                "header hints must never wait"
            );
            assert_eq!(probe.framework, expected);
        }
    }

    #[tokio::test]
    async fn closing_a_preview_requires_the_owning_session() {
        use tauri::Manager;
        let app = tauri::test::mock_app();
        let previews = PreviewState::default();
        let (stop, stopped) = watch::channel(false);
        let (completion, finished) = watch::channel(false);
        previews.0.lock().await.insert(
            "one".into(),
            Forward {
                session_id: "owner".into(),
                preview: Preview {
                    id: "one".into(),
                    remote_port: 3000,
                    remote_address: "127.0.0.1".into(),
                    local_port: 41234,
                    url: "http://127.0.0.1:41234/".into(),
                    picker_token: None,
                },
                stop,
                finished,
            },
        );
        app.manage(previews.clone());
        stop_preview(app.state(), "other".into(), "one".into())
            .await
            .unwrap();
        assert!(!*stopped.borrow());
        assert_eq!(previews.0.lock().await.len(), 1);
        let mut closing = Box::pin(stop_preview(app.state(), "owner".into(), "one".into()));
        let result =
            std::future::poll_fn(|context| std::task::Poll::Ready(closing.as_mut().poll(context)))
                .await;
        assert!(
            result.is_pending(),
            "stop must wait for the owning worker to confirm teardown"
        );
        assert!(*stopped.borrow());
        previews.0.lock().await.remove("one");
        completion.send(true).unwrap();
        closing.await.unwrap();
        assert!(previews.0.lock().await.is_empty());
    }

    #[test]
    fn listener_process_fields_follow_ss_and_lsof_records() {
        let rows = parse_listeners("LISTEN 0 4096 127.0.0.1:5173 0.0.0.0:* users:((\"node\",pid=4312,fd=21))\np843\ncVite dev server\nn*:3000\nn[::1]:3000\np100\ncother\nn10.0.0.1:8080");
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0].process.as_deref(), Some("Vite dev server"));
        assert_eq!(rows[0].pid, Some(843));
        assert_eq!(rows[2].process.as_deref(), Some("node"));
        assert_eq!(rows[2].pid, Some(4312));
    }

    #[test]
    fn listener_discovery_accepts_only_loopback_reachable_addresses() {
        let rows = parse_listeners("LISTEN 0 128 127.0.0.1:5173 0.0.0.0:*\nLISTEN 0 128 10.0.0.8:9000 0.0.0.0:*\nn*:3000\nn[::1]:8000\nn*:3000\nn*:0\nn*:70000");
        assert_eq!(
            rows.iter().map(|v| v.port).collect::<Vec<_>>(),
            [3000, 5173, 8000]
        );
    }

    #[test]
    fn netstat_listeners_are_found_by_their_empty_foreign_port_whatever_the_language() {
        let rows = parse_netstat("\nActive Connections\n\n  Proto  Local Address          Foreign Address        State           PID\n  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       1136\n  TCP    127.0.0.1:5173         0.0.0.0:0              ABH\u{d6}REN         4242\n  TCP    [::1]:3000             [::]:0                 ESCUCHANDO      77\n  TCP    [::]:3000              [::]:0                 LISTENING       77\n  TCP    127.0.0.1:5173         127.0.0.1:50321        ESTABLISHED     4242\n  TCP    10.0.0.8:9000          0.0.0.0:0              LISTENING       9\n  UDP    0.0.0.0:5353           *:*                                    1256\n");
        assert_eq!(
            rows.iter()
                .map(|row| (row.port, row.address.as_str(), row.pid))
                .collect::<Vec<_>>(),
            [
                (135, "0.0.0.0", Some(1136)),
                (3000, "[::1]", Some(77)),
                (3000, "[::]", Some(77)),
                (5173, "127.0.0.1", Some(4242)),
            ]
        );
    }

    async fn relay_fixture(
        remote: std::net::SocketAddr,
    ) -> (
        std::net::SocketAddr,
        watch::Sender<bool>,
        watch::Sender<bool>,
        tokio::task::JoinHandle<()>,
    ) {
        let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
            .await
            .unwrap();
        let address = listener.local_addr().unwrap();
        let (cancel, cancelled) = watch::channel(false);
        let (stop, stopped) = watch::channel(false);
        let relay = tokio::spawn(relay_listener(
            listener,
            cancelled,
            stopped,
            move || async move { Ok(TcpStream::connect(remote).await?) },
        ));
        (address, cancel, stop, relay)
    }
    #[tokio::test]
    async fn relay_limits_connections_and_stop_closes_the_listener() {
        let remote = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
            .await
            .unwrap();
        let remote_address = remote.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let mut streams = Vec::new();
            for _ in 0..16 {
                let (mut stream, _) = remote.accept().await.unwrap();
                stream.write_all(&[1]).await.unwrap();
                streams.push(stream);
            }
            std::future::pending::<()>().await;
        });
        let (address, _cancel, stop, relay) = relay_fixture(remote_address).await;
        let mut clients = Vec::new();
        for _ in 0..16 {
            let mut client = TcpStream::connect(address).await.unwrap();
            let mut byte = [0];
            timeout(Duration::from_secs(2), client.read_exact(&mut byte))
                .await
                .unwrap()
                .unwrap();
            assert_eq!(byte, [1]);
            clients.push(client);
        }
        let mut overflow = TcpStream::connect(address).await.unwrap();
        assert_eq!(
            timeout(Duration::from_secs(2), overflow.read(&mut [0]))
                .await
                .unwrap()
                .unwrap(),
            0
        );
        stop.send(true).unwrap();
        timeout(Duration::from_secs(2), relay)
            .await
            .unwrap()
            .unwrap();
        for client in &mut clients {
            assert_eq!(
                timeout(Duration::from_secs(2), client.read(&mut [0]))
                    .await
                    .unwrap()
                    .unwrap(),
                0
            );
        }
        server.abort();
    }

    #[tokio::test]
    async fn loopback_relay_carries_http_and_websocket_bytes_and_cancels_active_streams() {
        let remote = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
            .await
            .unwrap();
        let remote_address = remote.local_addr().unwrap();
        let echo = tokio::spawn(async move {
            let (mut stream, _) = remote.accept().await.unwrap();
            let mut bytes = [0; 1024];
            loop {
                let count = stream.read(&mut bytes).await.unwrap();
                if count == 0 {
                    break;
                }
                stream.write_all(&bytes[..count]).await.unwrap();
            }
        });
        let (address, cancel, _stop, relay) = relay_fixture(remote_address).await;
        assert!(address.ip().is_loopback());
        let mut client = TcpStream::connect(address).await.unwrap();
        for message in [
            b"GET / HTTP/1.1\r\nUpgrade: websocket\r\n\r\n".as_slice(),
            &[0x81, 0x82, 0, 1, 2, 3, 4, 5],
        ] {
            client.write_all(message).await.unwrap();
            let mut received = vec![0; message.len()];
            timeout(Duration::from_secs(2), client.read_exact(&mut received))
                .await
                .unwrap()
                .unwrap();
            assert_eq!(received, message);
        }
        cancel.send(true).unwrap();
        timeout(Duration::from_secs(2), relay)
            .await
            .unwrap()
            .unwrap();
        let mut remaining = Vec::new();
        timeout(Duration::from_secs(2), client.read_to_end(&mut remaining))
            .await
            .unwrap()
            .unwrap();
        timeout(Duration::from_secs(2), echo)
            .await
            .unwrap()
            .unwrap();
    }
}
