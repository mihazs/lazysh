//! The host browser bridge (#1704, slice 2 of #1254): the relay `lazysh-agent host-browser serve` run on one SSH
//! exec channel per browser, and the commands the viewer pulls its frames with.
//!
//! The commands are shaped like the Devices tool's `device_stream_*`: the renderer starts a browser, pulls one
//! message at a time (back pressure by pull, one outstanding pull), acknowledges a frame after it decoded it,
//! pauses and resumes the screencast, and stops it. Frames reach the renderer as bytes, never base64: a pull
//! answers with the relay's own tag and message (a JSON object or a frame), or one idle byte.
//!
//! Stopping, a lock, a dropped SSH connection and the end of the session all close the channel, and closing the
//! channel ends the relay's browser, its helpers and its profile. One browser runs per session and two per app.
//! A companion that has no `host-browser serve` or has the host browser switch off is named, not retried.
//! Nothing about a page (its address, its title, a frame) is written to a log, app storage or crash report: an
//! error names an operation and a reason.
use crate::{
    app_lock::{AccessLease, Guarded, GuardedError},
    ssh::{self, AppState, Result, SshError},
};
use outbox::Outbox;
use russh::ChannelMsg;
use serde_json::{json, Value};
use std::{collections::HashMap, future::Future, pin::pin, sync::Arc, time::Duration};
use tauri::{ipc::Response, State};
use tokio::{
    sync::{mpsc, watch, Mutex},
    time::{sleep, timeout, Instant},
};
use wire::{Control, Decoder, Message, Viewport};

mod input;
mod outbox;
#[cfg(test)]
mod tests;
mod wire;

type Protected<T> = std::result::Result<Guarded<T>, GuardedError<SshError>>;
/// Printed by the `required_command` wrapper when the host has no `host-browser serve`.
pub(crate) const COMPANION_REQUIRED: &str = "lazysh-host-browser-companion-required-v1";
const SERVE: &str = "lazysh-agent host-browser serve";
/// **Keep profile**: the relay uses the one kept profile and leaves it for **Clear browser data**. An older
/// relay answers the option with a usage error, which the wrapper turns into `CompanionRequired`: a session
/// never silently runs without the profile the user asked to keep.
const KEEP_PROFILE: &str = " --keep-profile";

fn serve_command(keep_profile: bool) -> String {
    format!("{SERVE}{}", if keep_profile { KEEP_PROFILE } else { "" })
}
/// One browser per session, two per app.
const MAX_BROWSERS: usize = 2;
/// A cold browser on a loaded host needs well over a second; the relay itself gives up after 90 s.
const START_TIMEOUT: Duration = Duration::from_secs(120);
const IDLE_PULL: Duration = Duration::from_secs(15);
/// After EOF the relay ends its browser and removes its profile, then exits.
const GRACE: Duration = Duration::from_secs(3);
const STOP_WAIT: Duration = Duration::from_secs(8);
const COMMANDS: usize = 16;
const MAX_ADDRESS: usize = 2048;

/// What the relay's channel delivers.
pub(crate) enum Incoming {
    Data(Vec<u8>),
    Exit(u32),
    End,
}

/// The relay's SSH exec channel: its standard input and output.
pub(crate) trait Exec: Send {
    fn send(&mut self, bytes: &[u8]) -> impl Future<Output = Result<()>> + Send;
    fn next(&mut self) -> impl Future<Output = Incoming> + Send;
    /// End of input, so the relay ends its browser, then the channel's close.
    fn finish(&mut self) -> impl Future<Output = ()> + Send;
}

struct Remote(ssh::OwnedChannel);
impl Exec for Remote {
    async fn send(&mut self, bytes: &[u8]) -> Result<()> {
        Ok(self.0.data(bytes).await?)
    }
    async fn next(&mut self) -> Incoming {
        loop {
            match self.0.wait().await {
                Some(ChannelMsg::Data { data }) => return Incoming::Data(data.to_vec()),
                Some(ChannelMsg::ExitStatus { exit_status }) => return Incoming::Exit(exit_status),
                Some(ChannelMsg::Close) | None => return Incoming::End,
                // The relay's error output can name pages: it is never read.
                _ => {}
            }
        }
    }
    async fn finish(&mut self) {
        let _ = timeout(GRACE, async {
            let _ = self.0.eof().await;
            while !matches!(self.next().await, Incoming::End) {}
        })
        .await;
        let _ = timeout(Duration::from_secs(2), self.0.close()).await;
    }
}

struct Command {
    bytes: Vec<u8>,
    generation: Option<u64>,
}

struct Browser {
    session_id: String,
    cancel: watch::Sender<bool>,
    outbox: Arc<Outbox>,
    commands: mpsc::Sender<Command>,
    generation: u64,
    controlling: bool,
    revoked: watch::Sender<u64>,
    done: watch::Receiver<bool>,
}
impl Browser {
    /// The worker ended, or its owner is gone.
    fn ended(&self) -> bool {
        *self.done.borrow() || self.done.has_changed().is_err()
    }
}

#[derive(Default)]
pub struct HostBrowsers(Mutex<HashMap<String, Browser>>);
impl HostBrowsers {
    pub(crate) async fn cancel_for_lock(&self) {
        let mut browsers = self.0.lock().await;
        for browser in browsers.values() {
            browser.outbox.seal();
            browser.cancel.send_replace(true);
        }
        // The slot stays reserved until the worker confirms that its channel is closed.
        browsers.retain(|_, browser| !browser.ended());
    }

    /// Registers a browser of `session_id` and runs `connect`'s channel for it. Fails when the session
    /// already has one or the app has two.
    pub(crate) async fn spawn<E: Exec + 'static>(
        &self,
        access: AccessLease,
        session_id: String,
        open: Vec<u8>,
        disconnected: watch::Receiver<bool>,
        connect: impl Future<Output = Result<E>> + Send + 'static,
    ) -> Result<String> {
        let mut browsers = self.0.lock().await;
        // A renderer reload can lose its token: a finished browser must not hold a slot until stop.
        browsers.retain(|_, browser| !browser.ended());
        if browsers.len() >= MAX_BROWSERS
            || browsers
                .values()
                .any(|browser| browser.session_id == session_id)
        {
            return Err(SshError::new("busy", "Stop the open host browser first"));
        }
        let token = uuid::Uuid::new_v4().to_string();
        let (cancel, cancelled) = watch::channel(false);
        let (done, finished) = watch::channel(false);
        let (commands, queued) = mpsc::channel(COMMANDS);
        let (revoked, revocations) = watch::channel(0);
        let outbox = Arc::new(Outbox::default());
        access.check()?;
        access.with_current(|| {
            browsers.insert(
                token.clone(),
                Browser {
                    session_id,
                    cancel,
                    outbox: outbox.clone(),
                    commands,
                    generation: 0,
                    controlling: false,
                    revoked,
                    done: finished,
                },
            );
        })?;
        tokio::spawn(async move {
            run(
                connect,
                open,
                (queued, revocations),
                &outbox,
                access,
                cancelled,
                disconnected,
            )
            .await;
            done.send_replace(true);
        });
        Ok(token)
    }

    async fn entry(
        &self,
        session_id: &str,
        id: &str,
    ) -> Result<(Arc<Outbox>, mpsc::Sender<Command>)> {
        self.0
            .lock()
            .await
            .get(id)
            .filter(|browser| browser.session_id == session_id)
            .map(|browser| (browser.outbox.clone(), browser.commands.clone()))
            .ok_or_else(|| SshError::new("invalid_input", "Unknown host browser"))
    }

    /// Queues one client message for the relay.
    async fn tell(&self, session_id: &str, id: &str, message: Value) -> Result<Arc<Outbox>> {
        let (outbox, commands) = self.entry(session_id, id).await?;
        Self::enqueue(&commands, message, None)?;
        Ok(outbox)
    }

    fn enqueue(
        commands: &mpsc::Sender<Command>,
        message: Value,
        generation: Option<u64>,
    ) -> Result<()> {
        commands
            .try_send(Command {
                bytes: wire::encode(&message),
                generation,
            })
            .map_err(|error| match error {
                mpsc::error::TrySendError::Full(_) => {
                    SshError::new("busy", "The host browser is not keeping up")
                }
                mpsc::error::TrySendError::Closed(_) => {
                    SshError::new("disconnected", "The host browser has ended")
                }
            })
    }

    async fn control(&self, session_id: &str, id: &str, on: bool, generation: u64) -> Result<()> {
        let mut browsers = self.0.lock().await;
        let browser = browsers
            .get_mut(id)
            .filter(|browser| browser.session_id == session_id)
            .ok_or_else(|| SshError::new("invalid_input", "Unknown host browser"))?;
        if generation <= browser.generation {
            return Ok(());
        }
        let was_controlling = browser.controlling;
        browser.generation = generation;
        browser.controlling = false;
        if !on || was_controlling {
            browser.revoked.send_replace(generation);
        }
        if on {
            Self::enqueue(
                &browser.commands,
                json!({"type":"control","on":true}),
                Some(generation),
            )?;
            browser.controlling = true;
        }
        Ok(())
    }

    async fn input(&self, session_id: &str, id: &str, input: Value, generation: u64) -> Result<()> {
        let browsers = self.0.lock().await;
        let browser = browsers
            .get(id)
            .filter(|browser| browser.session_id == session_id)
            .ok_or_else(|| SshError::new("invalid_input", "Unknown host browser"))?;
        if !browser.controlling || browser.generation != generation {
            return Err(SshError::new(
                "invalid_input",
                "Host browser control is off",
            ));
        }
        Self::enqueue(&browser.commands, input, Some(generation))
    }
}

/// Why the app, and not the relay, ended a session.
async fn interrupted(
    access: &AccessLease,
    cancel: &mut watch::Receiver<bool>,
    disconnected: &mut watch::Receiver<bool>,
) -> &'static str {
    // A sender that is gone counts as the signal: nothing is left to stop it.
    tokio::select! { biased;
        _ = access.cancelled() => "Stopped",
        _ = cancel.wait_for(|stopped| *stopped) => "Stopped",
        _ = disconnected.wait_for(|gone| *gone) => "Disconnected",
    }
}

/// One browser's whole life: connect, relay until something ends it, close the channel, say why.
async fn run<E: Exec>(
    connect: impl Future<Output = Result<E>>,
    open: Vec<u8>,
    channels: (mpsc::Receiver<Command>, watch::Receiver<u64>),
    outbox: &Outbox,
    access: AccessLease,
    mut cancel: watch::Receiver<bool>,
    mut disconnected: watch::Receiver<bool>,
) {
    let (mut commands, mut revoked) = channels;
    let mut interrupt = pin!(interrupted(&access, &mut cancel, &mut disconnected));
    let mut link = tokio::select! { biased;
        reason = &mut interrupt => {
            outbox.control(Control::closed(reason));
            return;
        }
        linked = connect => match linked {
            Ok(link) => link,
            Err(_) => {
                outbox.control(Control::closed("ConnectFailed"));
                return;
            }
        },
    };
    let ending = tokio::select! { biased;
        reason = &mut interrupt => reason,
        ending = pump(&mut link, open, &mut commands, &mut revoked, outbox) => ending,
    };
    link.finish().await;
    // Ignored when the relay already said why.
    outbox.control(Control::closed(ending));
}

/// Opens the relay's session, then moves its messages to the outbox and the renderer's commands to it. The
/// value is the class that names how it ended, for a relay that did not say.
async fn pump<E: Exec>(
    link: &mut E,
    open: Vec<u8>,
    commands: &mut mpsc::Receiver<Command>,
    revoked: &mut watch::Receiver<u64>,
    outbox: &Outbox,
) -> &'static str {
    if link.send(&open).await.is_err() {
        return "ChannelFailed";
    }
    let required = format!("{COMPANION_REQUIRED}\n");
    let mut decoder = Decoder::default();
    // A stream that starts with anything but a length is a wrapper's text, not the relay.
    let mut text: Option<Vec<u8>> = None;
    let mut started = false;
    let mut began = false;
    let mut exit = None;
    let start = sleep(START_TIMEOUT);
    let mut start = pin!(start);
    loop {
        let incoming = tokio::select! { biased;
            _ = &mut start, if !began => return "StartTimeout",
            changed = revoked.changed() => {
                if changed.is_err() { return "Stopped"; }
                revoked.borrow_and_update();
                if !matches!(timeout(GRACE, link.send(&wire::encode(&json!({"type":"control","on":false})))).await, Ok(Ok(()))) {
                    return "ChannelFailed";
                }
                continue;
            }
            Some(command) = commands.recv() => {
                if command.generation.is_some_and(|generation| generation < *revoked.borrow()) { continue; }
                let sent = tokio::select! { biased;
                    _ = revoked.changed() => return "Stopped",
                    sent = link.send(&command.bytes) => sent,
                };
                if sent.is_err() {
                    return "ChannelFailed";
                }
                continue;
            }
            incoming = link.next() => incoming,
        };
        let bytes = match incoming {
            Incoming::Exit(code) => {
                exit = Some(code);
                continue;
            }
            Incoming::End if text.is_some() => return "ProtocolViolation",
            Incoming::End if exit.is_some_and(|code| code != 0) => return "HostCommandFailed",
            Incoming::End => return "ChannelEnded",
            Incoming::Data(bytes) => bytes,
        };
        if !started {
            let Some(&first) = bytes.first() else {
                continue;
            };
            started = true;
            // A length is below 2^24, so its first byte is zero; the wrapper's marker starts with a letter.
            text = (first != 0).then(Vec::new);
        }
        if let Some(text) = &mut text {
            text.extend_from_slice(&bytes);
            if text.as_slice() == required.as_bytes() {
                return "CompanionRequired";
            }
            if !required.as_bytes().starts_with(text) {
                return "ProtocolViolation";
            }
            continue;
        }
        decoder.push(&bytes);
        loop {
            match decoder.next() {
                Err(_) => return "ProtocolViolation",
                Ok(None) => break,
                Ok(Some(Message::Frame(frame))) => outbox.frame(frame),
                Ok(Some(Message::Control(control))) => {
                    began = true;
                    let closed = matches!(control, Control::Closed { .. });
                    outbox.control(control);
                    if closed {
                        return "ChannelEnded";
                    }
                }
            }
        }
    }
}

fn valid_address(url: &str) -> bool {
    url == "about:blank"
        || ((url.starts_with("http://") || url.starts_with("https://"))
            && url.len() <= MAX_ADDRESS
            && url.bytes().all(|byte| byte.is_ascii_graphic()))
}

#[derive(serde::Deserialize, serde::Serialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum Navigation {
    Navigate { url: String },
    Back {},
    Forward {},
    Reload {},
    Stop {},
    Tabs {},
    ActivateTab { id: String },
    NewTab {},
    CloseTab { id: String },
    AnswerDialog { accept: bool, text: Option<String> },
}
impl Navigation {
    fn valid(&self) -> bool {
        match self {
            Self::Navigate { url } => valid_address(url),
            Self::ActivateTab { id } | Self::CloseTab { id } => !id.is_empty() && id.len() <= 64,
            Self::AnswerDialog { text, .. } => text.as_ref().is_none_or(|text| text.len() <= 4096),
            _ => true,
        }
    }
}

/// Send only an admitted navigation or dialog action to the browser owned by this session.
#[tauri::command]
pub async fn host_browser_navigate(
    access: AccessLease,
    browsers: State<'_, HostBrowsers>,
    session_id: String,
    browser_id: String,
    action: Navigation,
) -> Protected<()> {
    access
        .run(async {
            if !action.valid() {
                return Err(SshError::new(
                    "invalid_input",
                    "Invalid host browser navigation",
                ));
            }
            let message = serde_json::to_value(action)
                .map_err(|_| SshError::new("invalid_input", "Invalid host browser navigation"))?;
            browsers
                .tell(&session_id, &browser_id, message)
                .await
                .map(drop)
        })
        .await
}

/// A browser the user already runs, named only by an id that `host-browser discover` printed (never a port or a
/// path) and the kind it printed with it. `acknowledged` is the user's confirmation of what attaching exposes.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Attach {
    id: String,
    kind: Kind,
    acknowledged: bool,
}
#[derive(Clone, Copy, serde::Deserialize, serde::Serialize, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Chrome,
    Firefox,
}
/// What discovery prints as an id: `chrome-9222`.
pub(crate) fn valid_browser_id(id: &str) -> bool {
    (1..=64).contains(&id.len())
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"-_.".contains(&byte))
}

/// The first message: the page's size, and an address if the caller has one. The relay checks both again. An
/// `attach` reaches the relay only with the user's acknowledgement: never a silent fall back to a managed browser.
fn open_message(viewport: Viewport, url: Option<&str>, attach: Option<&Attach>) -> Result<Vec<u8>> {
    let address = valid_address;
    if !viewport.valid() {
        return Err(SshError::new(
            "invalid_input",
            "The host browser's size is out of range",
        ));
    }
    if url.is_some_and(|url| !address(url)) {
        return Err(SshError::new(
            "invalid_input",
            "The host browser opens only http, https and about:blank addresses",
        ));
    }
    let mut open = json!({"type": "open", "browser": "chrome", "viewport": viewport});
    if let Some(url) = url {
        open["url"] = url.into();
    }
    if let Some(attach) = attach {
        if !attach.acknowledged || !valid_browser_id(&attach.id) {
            return Err(SshError::new(
                "invalid_input",
                "Attaching needs the acknowledgement and an id from discovery",
            ));
        }
        open["browser"] = json!(attach.kind);
        open["attach"] = json!({"id": attach.id, "acknowledged": true});
    }
    Ok(wire::encode(&open))
}

/// Starts a browser on the host and returns its token. The channel opens in the background: the renderer
/// learns how it went from the messages it pulls, `closed` among them. With `attach` the relay uses that browser
/// instead of starting one, and says `awaitingApproval` while the user decides on the host's screen. With `keep_profile` the relay keeps the
/// browser's profile on the host until **Clear browser data**; without it the profile ends with the session.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // Native-injected lease and states plus the typed IPC fields.
pub async fn host_browser_start(
    access: AccessLease,
    state: State<'_, AppState>,
    browsers: State<'_, HostBrowsers>,
    session_id: String,
    viewport: Viewport,
    url: Option<String>,
    keep_profile: Option<bool>,
    attach: Option<Attach>,
) -> Protected<String> {
    access
        .run(async {
            let open = open_message(viewport, url.as_deref(), attach.as_ref())?;
            let serve = serve_command(keep_profile.unwrap_or(false));
            let session = state.session(&session_id).await?;
            let disconnected = session.cancel.subscribe();
            let lease = access.clone();
            let connect = async move {
                let command =
                    crate::companion::required_command(&session, serve, COMPANION_REQUIRED, &lease)
                        .await?;
                let channel = ssh::open_owned_channel(
                    &session.handle,
                    &lease,
                    Instant::now() + Duration::from_secs(10),
                )
                .await?;
                lease.check()?;
                timeout(Duration::from_secs(10), channel.exec(true, command))
                    .await
                    .map_err(|_| SshError::new("timeout", "Starting the host browser timed out"))?
                    .map_err(SshError::from)?;
                Ok(Remote(channel))
            };
            browsers
                .spawn(access.clone(), session_id, open, disconnected, connect)
                .await
        })
        .await
}

/// The next message, as bytes: the relay's tag (1, a JSON object; 2, a frame) and the message without its
/// length, or a single zero byte when nothing came for a while. Fails once the end was read.
#[tauri::command]
pub async fn host_browser_next(
    access: AccessLease,
    browsers: State<'_, HostBrowsers>,
    session_id: String,
    browser_id: String,
) -> Protected<Response> {
    access
        .run(async {
            let (outbox, _) = browsers.entry(&session_id, &browser_id).await?;
            outbox.pull(IDLE_PULL).await.map(Response::new)
        })
        .await
}

/// The renderer decoded frame `sequence`: the relay may send another.
#[tauri::command]
pub async fn host_browser_ack(
    access: AccessLease,
    browsers: State<'_, HostBrowsers>,
    session_id: String,
    browser_id: String,
    sequence: u32,
    decode_ms: Option<u32>,
) -> Protected<()> {
    access
        .run(async {
            let mut ack = json!({"type": "ack", "sequence": sequence});
            if let Some(decode_ms) = decode_ms {
                ack["decodeMs"] = decode_ms.into();
            }
            browsers.tell(&session_id, &browser_id, ack).await.map(drop)
        })
        .await
}

/// Pin the minimal rung for Data saver, or return control to the relay's ladder.
#[tauri::command]
pub async fn host_browser_quality(
    access: AccessLease,
    browsers: State<'_, HostBrowsers>,
    session_id: String,
    browser_id: String,
    data_saver: bool,
) -> Protected<()> {
    access
        .run(async {
            let rung = if data_saver { "minimal" } else { "auto" };
            browsers
                .tell(
                    &session_id,
                    &browser_id,
                    json!({"type": "quality", "rung": rung}),
                )
                .await
                .map(drop)
        })
        .await
}

/// The view is hidden: the relay stops the screencast at the browser and holds nothing.
#[tauri::command]
pub async fn host_browser_pause(
    access: AccessLease,
    browsers: State<'_, HostBrowsers>,
    session_id: String,
    browser_id: String,
) -> Protected<()> {
    access
        .run(async {
            let outbox = browsers
                .tell(&session_id, &browser_id, json!({"type": "pause"}))
                .await?;
            outbox.drop_frames();
            Ok(())
        })
        .await
}

#[tauri::command]
pub async fn host_browser_resume(
    access: AccessLease,
    browsers: State<'_, HostBrowsers>,
    session_id: String,
    browser_id: String,
) -> Protected<()> {
    access
        .run(async {
            browsers
                .tell(&session_id, &browser_id, json!({"type": "resume"}))
                .await
                .map(drop)
        })
        .await
}

/// Control on or off. The relay starts with Control off, never turns it on and refuses input while it is off.
#[tauri::command]
pub async fn host_browser_control(
    access: AccessLease,
    browsers: State<'_, HostBrowsers>,
    session_id: String,
    browser_id: String,
    on: bool,
    generation: u64,
) -> Protected<()> {
    access
        .run(async {
            browsers
                .control(&session_id, &browser_id, on, generation)
                .await
        })
        .await
}

/// One touch, scroll, pinch, key or text of the phone, for the relay to refuse unless Control is on. A message
/// outside the closed set or its bounds is an error here, and nothing is sent.
#[tauri::command]
pub async fn host_browser_input(
    access: AccessLease,
    browsers: State<'_, HostBrowsers>,
    session_id: String,
    browser_id: String,
    input: Value,
    generation: u64,
) -> Protected<()> {
    access
        .run(async {
            if !input::is_input(&input) {
                return Err(SshError::new(
                    "invalid_input",
                    "The host browser input is not a message the relay takes",
                ));
            }
            browsers
                .input(&session_id, &browser_id, input, generation)
                .await
        })
        .await
}

/// Closes the channel, which ends the browser, and waits for the worker to confirm it. Needs no unlocked app:
/// ending a browser is always allowed.
#[tauri::command]
pub async fn host_browser_stop(
    browsers: State<'_, HostBrowsers>,
    session_id: String,
    browser_id: String,
) -> Result<()> {
    let (cancel, mut done) = {
        let entries = browsers.0.lock().await;
        match entries.get(&browser_id) {
            None => return Ok(()),
            Some(browser) if browser.session_id != session_id => {
                return Err(SshError::new(
                    "invalid_input",
                    "The host browser belongs to another session",
                ));
            }
            Some(browser) => (browser.cancel.clone(), browser.done.clone()),
        }
    };
    cancel.send_replace(true);
    // A worker that dropped its sender is as finished as one that said so.
    if !*done.borrow() {
        let waited = timeout(STOP_WAIT, async {
            let _ = done.wait_for(|finished| *finished).await;
        });
        if waited.await.is_err() {
            return Err(SshError::new("timeout", "Host browser cleanup timed out"));
        }
    }
    browsers.0.lock().await.remove(&browser_id);
    Ok(())
}
