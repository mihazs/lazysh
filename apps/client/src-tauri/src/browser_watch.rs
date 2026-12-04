//! The pages host programs ask to open, as they reach the app (#1514, over the companion's #1512).
//!
//! One long-lived `lazysh-agent browser-watch` exec channel per session. The companion prints one JSON
//! frame per line: `hello`, `open` (a launcher such as `xdg-open` or `$BROWSER` handed it a link),
//! `heartbeat` and `end`. This module reads them, checks every field, and sends the renderer only
//! what it needs: the link, the launcher and the names of the processes that asked. It opens
//! nothing: whether the page may open is the user's choice, made in the renderer, and the page opens
//! through `open_auth_url` once any tunnel it needs runs.
//!
//! The channel ends when the renderer stops it, the session or the app lock ends, the companion says
//! another device attached (`replaced`), or the host goes quiet. A companion that predates the
//! command is reported once and never retried here.
use crate::{
    app_lock::AccessLease,
    companion_watch::{Lines, Next, Protected, Registry},
    links::web_url,
    ssh::{self, AppState, Result, Session, SshError},
};
use serde::Serialize;
use serde_json::Value;
use std::{sync::Arc, time::Duration};
use tauri::{ipc::Channel, State};
use tokio::sync::watch;

/// Printed by the `required_command` wrapper when the host has no `browser-watch`.
pub(crate) const COMPANION_REQUIRED: &str = "lazysh-browser-watch-companion-required-v1";
const COMMAND: &str = "lazysh-agent browser-watch --protocol 1";
/// A frame is a link of at most 4096 bytes and a few short names.
const MAX_LINE: usize = 32 * 1024;
/// The companion sends a heartbeat every 15 s; four missed ones is a dead channel.
const QUIET: Duration = Duration::from_secs(60);
const MAX_WATCHES: usize = 8;

/// One request, with nothing but what the banner shows and the tunnel needs.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenRequest {
    id: String,
    /// `http` or `https`, at most 4096 bytes, no credentials: the same check as every link the app opens.
    url: String,
    launcher: String,
    /// Names of the processes that asked, nearest first. Never arguments.
    chain: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum BrowserEvent {
    /// The companion answered: requests from this host now arrive here.
    Ready,
    Open(OpenRequest),
    /// The host cannot watch: `companion_required` or `unsupported_protocol`. Do not retry.
    Unavailable {
        reason: &'static str,
    },
    /// The channel ended: `replaced` when another device attached later, else `ended` or an error kind.
    Closed {
        reason: String,
    },
}
fn closed(reason: impl ToString) -> BrowserEvent {
    BrowserEvent::Closed {
        reason: reason.to_string(),
    }
}

/// Printable ASCII only, so a process name cannot carry a direction override or a control code into the banner.
fn plain(value: &Value, limit: usize) -> Option<String> {
    let text = value.as_str()?;
    (!text.is_empty()
        && text.len() <= limit
        && text.bytes().all(|byte| (0x20..0x7f).contains(&byte)))
    .then(|| text.to_owned())
}
/// A request the companion made well. Anything else is ignored, so a later companion can add fields.
fn open_request(frame: &Value) -> Option<OpenRequest> {
    Some(OpenRequest {
        id: plain(&frame["id"], 64)?,
        url: web_url(frame["url"].as_str()?).ok()?,
        launcher: plain(&frame["launcher"], 32)?,
        chain: frame["chain"]
            .as_array()
            .map(|names| {
                names
                    .iter()
                    .take(8)
                    .filter_map(|name| plain(name, 64))
                    .collect()
            })
            .unwrap_or_default(),
    })
}

enum Line {
    Event(BrowserEvent),
    Quiet,
}
fn read(line: &[u8]) -> Result<Line> {
    let invalid = || SshError::new("invalid_output", "Invalid browser request");
    if line == COMPANION_REQUIRED.as_bytes() {
        return Ok(Line::Event(BrowserEvent::Unavailable {
            reason: "companion_required",
        }));
    }
    let frame: Value = serde_json::from_slice(line).map_err(|_| invalid())?;
    Ok(match frame["type"].as_str().ok_or_else(invalid)? {
        "hello" if frame["protocol"] != 1 => Line::Event(BrowserEvent::Unavailable {
            reason: "unsupported_protocol",
        }),
        "hello" => Line::Event(BrowserEvent::Ready),
        "open" => open_request(&frame).map_or(Line::Quiet, |request| {
            Line::Event(BrowserEvent::Open(request))
        }),
        "end" => Line::Event(closed(
            frame["reason"]
                .as_str()
                .filter(|reason| {
                    ["replaced", "terminated", "stdin-closed", "failed"].contains(reason)
                })
                .unwrap_or("ended"),
        )),
        // Heartbeats only prove the channel lives; later frame types are not this client's.
        _ => Line::Quiet,
    })
}

fn admit(event: &BrowserEvent, ready: &mut bool) -> Result<()> {
    match event {
        BrowserEvent::Ready => *ready = true,
        BrowserEvent::Open(_) if !*ready => {
            return Err(SshError::new(
                "invalid_output",
                "Browser request arrived before protocol negotiation",
            ))
        }
        _ => {}
    }
    Ok(())
}

pub struct BrowserWatches(Registry);
impl Default for BrowserWatches {
    fn default() -> Self {
        Self(Registry::new(MAX_WATCHES))
    }
}
impl BrowserWatches {
    pub(crate) async fn cancel_for_lock(&self) {
        self.0.cancel_for_lock().await;
    }
}

async fn run(
    access: AccessLease,
    session: Arc<Session>,
    events: Channel<BrowserEvent>,
    cancel: watch::Receiver<bool>,
) -> Result<BrowserEvent> {
    let mut lines = Lines::open(
        &access,
        &session,
        COMMAND.into(),
        COMPANION_REQUIRED,
        cancel,
        QUIET,
        MAX_LINE,
    )
    .await?;
    let outcome = async {
        let mut ready = false;
        loop {
            let line = match lines.next().await? {
                Next::Line(line) => line,
                Next::Over(reason) => return Ok(closed(reason)),
            };
            access.check()?;
            match read(&line)? {
                Line::Quiet => {}
                Line::Event(
                    event @ (BrowserEvent::Unavailable { .. } | BrowserEvent::Closed { .. }),
                ) => return Ok(event),
                Line::Event(event) => {
                    admit(&event, &mut ready)?;
                    events
                        .send(event)
                        .map_err(|_| SshError::new("disconnected", "Browser requests closed"))?;
                }
            }
        }
    }
    .await;
    lines.close().await;
    outcome
}

/// Starts watching a session's host for browser requests; a session has one watch, and a new one replaces it.
#[tauri::command]
pub async fn browser_watch_start(
    access: AccessLease,
    state: State<'_, AppState>,
    watches: State<'_, BrowserWatches>,
    session_id: String,
    events: Channel<BrowserEvent>,
) -> Protected<String> {
    access
        .run(async {
            let session = state.session(&session_id).await?;
            let source_access = access.clone();
            let sent = events.clone();
            watches
                .0
                .start(
                    &access,
                    session_id,
                    events,
                    |cancel| run(source_access, session, sent, cancel),
                    |error| closed(error.kind()),
                )
                .await
        })
        .await
}

#[tauri::command]
pub async fn browser_watch_stop(
    watches: State<'_, BrowserWatches>,
    session_id: String,
    watch_id: String,
) -> Result<()> {
    watches.0.stop(&session_id, &watch_id).await
}

/// Whether the browser shim is installed on a session's host, and whether a device is watching it.
#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShimStatus {
    installed: bool,
    attached: bool,
}
/// `None` when the host's companion has no `browser-shim` yet. Only two facts are kept: the report names paths in the
/// user's home that the renderer has no use for.
fn shim_status(output: &str) -> Result<Option<ShimStatus>> {
    let output = output.trim();
    if output == COMPANION_REQUIRED {
        return Ok(None);
    }
    let invalid = || SshError::new("invalid_output", "Invalid browser shim status");
    let report: Value = serde_json::from_str(output).map_err(|_| invalid())?;
    Ok(Some(ShimStatus {
        installed: report["installed"].as_bool().ok_or_else(invalid)?,
        attached: report["watcher"]["attached"]
            .as_bool()
            .ok_or_else(invalid)?,
    }))
}

#[tauri::command]
pub async fn browser_shim_status(
    access: AccessLease,
    state: State<'_, AppState>,
    session_id: String,
) -> Protected<Option<ShimStatus>> {
    access
        .run(async {
            let session = state.session(&session_id).await?;
            let command = crate::companion::required_command(
                &session,
                "lazysh-agent browser-shim status --json".into(),
                COMPANION_REQUIRED,
                &access,
            )
            .await?;
            shim_status(&ssh::exec_for_access(&session, command, &access).await?)
        })
        .await
}

#[cfg(test)]
mod tests;
