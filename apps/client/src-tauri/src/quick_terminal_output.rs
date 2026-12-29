use crate::{
    app_lock::AccessLease,
    herdr_create::{args, OnHost, Remote},
    herdr_pane_input::Launch,
    host::Host,
    local::LocalState,
    ssh::{AccessResult, AppState, Result, SshError},
    tmux_server::TmuxServer,
};
use serde::Serialize;
use std::{
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::State;
use tokio::sync::watch;

pub(super) const IDENTITY: &str =
    "#{session_id}|#{window_id}|#{pane_id}|#{pid}|#{start_time}|#{pane_pid}";
const CHECK: &str =
    "#{session_id}|#{window_id}|#{pane_id}|#{pid}|#{start_time}|#{pane_pid}|#{pane_start_command}";
const TIMEOUT: Duration = Duration::from_secs(5);
const OUTPUT_BYTES: usize = 16 * 1024;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Target {
    pub(super) token: String,
    server: TmuxServer,
    pane: String,
    identity: String,
}
impl Target {
    pub(super) fn from_launch(server: &TmuxServer, token: String, reply: &str) -> Option<Self> {
        let fields: Vec<_> = reply.trim().split('|').collect();
        let [session, window, pane, pid, started, process] = fields.as_slice() else {
            return None;
        };
        let positive = |field: &str| field.parse::<u64>().is_ok_and(|value| value > 0);
        if !tagged(session, '$')
            || !tagged(window, '@')
            || !tagged(pane, '%')
            || ![pid, started, process]
                .into_iter()
                .all(|field| positive(field))
        {
            return None;
        }
        Some(Self {
            token,
            server: server.clone(),
            pane: (*pane).into(),
            identity: reply.trim().into(),
        })
    }

    async fn verify(&self, remote: &mut impl Remote) -> Result<()> {
        let mut command = self.server.argv();
        command.extend(args(&["display-message", "-p", "-t", &self.pane, CHECK]));
        let read = remote.run(&command, TIMEOUT).await?;
        if read.status != 0 {
            return Err(unavailable());
        }
        let Some(start_command) = read
            .text
            .trim()
            .strip_prefix(&self.identity)
            .and_then(|rest| rest.strip_prefix('|'))
        else {
            return Err(unavailable());
        };
        if !start_command
            .split_ascii_whitespace()
            .any(|part| part.trim_matches(['\'', '"']) == self.token)
        {
            return Err(unavailable());
        }
        Ok(())
    }

    pub(super) async fn read(&self, remote: &mut impl Remote) -> Result<QuickOutput> {
        self.verify(remote).await?;
        let mut command = self.server.argv();
        command.extend(args(&[
            "capture-pane",
            "-p",
            "-J",
            "-S",
            "-199",
            "-t",
            &self.pane,
        ]));
        let captured = remote.run(&command, TIMEOUT).await?;
        self.verify(remote).await?;
        if captured.status != 0 {
            return Err(unavailable());
        }
        let text: String = captured
            .text
            .chars()
            .filter(|character| !character.is_control() || matches!(character, '\n' | '\t'))
            .collect();
        let mut start = text.len().saturating_sub(OUTPUT_BYTES);
        while !text.is_char_boundary(start) {
            start += 1;
        }
        Ok(QuickOutput {
            text: text[start..].to_owned(),
            truncated: start > 0 || text.lines().count() >= 200,
        })
    }
}

fn tagged(value: &str, prefix: char) -> bool {
    value
        .strip_prefix(prefix)
        .is_some_and(|id| id.parse::<u32>().is_ok())
}

/// The pane one launch can be read back from.
#[derive(Clone)]
pub(crate) enum Launched {
    Tmux(Target),
    Herdr(Arc<(String, Launch)>),
}
impl Launched {
    pub(super) fn herdr(launch: Launch) -> Self {
        Self::Herdr(Arc::new((uuid::Uuid::new_v4().to_string(), launch)))
    }
    pub(super) fn token(&self) -> &str {
        match self {
            Self::Tmux(target) => &target.token,
            Self::Herdr(launch) => &launch.0,
        }
    }
    pub(super) async fn read(&self, remote: &mut impl Remote) -> Result<QuickOutput> {
        match self {
            Self::Tmux(target) => target.read(remote).await,
            Self::Herdr(launch) => {
                let read = launch.1.read().await.ok_or_else(unavailable)?;
                Ok(QuickOutput {
                    text: read.text,
                    truncated: read.truncated,
                })
            }
        }
    }
}
// Two launches are the same only when they carry the same receipt.
impl PartialEq for Launched {
    fn eq(&self, other: &Self) -> bool {
        self.token() == other.token()
    }
}
impl Eq for Launched {}
impl std::fmt::Debug for Launched {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Launched")
    }
}

#[derive(Clone)]
pub(crate) struct Receipt {
    pub(super) target: Launched,
    pub(super) generation: u64,
}
/// Where a session keeps the receipt of its latest launch.
pub(crate) type Slot = Arc<Mutex<Option<Receipt>>>;
/// The receipt slot of session `id`, on this device or over SSH, and the session's close signal.
pub(super) async fn slot(
    state: &AppState,
    local: &LocalState,
    id: &str,
    lease: &AccessLease,
) -> Result<(Slot, watch::Receiver<bool>)> {
    if id.starts_with("local:") {
        return crate::local::quick_output(local, id, lease)
            .map_err(|error| SshError::new("disconnected", error));
    }
    let session = state.session(id).await?;
    Ok((
        session.bindings.quick_output.clone(),
        session.cancel.subscribe(),
    ))
}
#[derive(Serialize)]
pub struct QuickOutput {
    text: String,
    truncated: bool,
}
fn unavailable() -> SshError {
    SshError::new(
        "quick_output_unavailable",
        "The original command pane is no longer available",
    )
}

#[tauri::command]
pub async fn terminal_tab_output(
    state: State<'_, AppState>,
    local: State<'_, LocalState>,
    session_id: String,
    receipt: String,
    access: AccessLease,
) -> AccessResult<QuickOutput> {
    access
        .run(async {
            let (kept, closed) = slot(&state, &local, &session_id, &access).await?;
            let target = {
                let current = kept.lock().map_err(|_| unavailable())?;
                current
                    .as_ref()
                    .filter(|current| {
                        current.target.token() == receipt
                            && current.generation == access.generation()
                    })
                    .ok_or_else(unavailable)?
                    .target
                    .clone()
            };
            let host = Host::resolve(&state, &local, &session_id, &access).await?;
            let output = target
                .read(&mut OnHost {
                    host: &host,
                    access: &access,
                })
                .await?;
            if !Arc::ptr_eq(&kept, &slot(&state, &local, &session_id, &access).await?.0) {
                return Err(unavailable());
            }
            // A newer launch or renewed renderer must not get an older command's capture.
            access.with_current(|| {
                let current = kept.lock().map_err(|_| unavailable())?;
                if *closed.borrow()
                    || !current
                        .as_ref()
                        .is_some_and(|current| current.target.token() == receipt)
                {
                    return Err(unavailable());
                }
                Ok(output)
            })?
        })
        .await
}
