use crate::{
    app_lock::AccessLease,
    herdr_create::{args, OnHost, Remote},
    host::Host,
    ssh::{AccessResult, AppState, Result, SshError},
    tmux_server::TmuxServer,
};
use serde::Serialize;
use std::time::Duration;
use tauri::State;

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

#[derive(Clone)]
pub(crate) struct Receipt {
    pub(super) target: Target,
    pub(super) generation: u64,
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
    session_id: String,
    receipt: String,
    access: AccessLease,
) -> AccessResult<QuickOutput> {
    access
        .run(async {
            let session = state.session(&session_id).await?;
            let target = {
                let current = session
                    .bindings
                    .quick_output
                    .lock()
                    .map_err(|_| unavailable())?;
                current
                    .as_ref()
                    .filter(|current| {
                        current.target.token == receipt && current.generation == access.generation()
                    })
                    .ok_or_else(unavailable)?
                    .target
                    .clone()
            };
            let host = Host::Remote(session.clone());
            let output = target
                .read(&mut OnHost {
                    host: &host,
                    access: &access,
                })
                .await?;
            if !std::sync::Arc::ptr_eq(&session, &state.session(&session_id).await?) {
                return Err(unavailable());
            }
            // A newer launch or renewed renderer must not get an older command's capture.
            access.with_current(|| {
                let current = session
                    .bindings
                    .quick_output
                    .lock()
                    .map_err(|_| unavailable())?;
                if *session.cancel.borrow()
                    || !current
                        .as_ref()
                        .is_some_and(|current| current.target.token == receipt)
                {
                    return Err(unavailable());
                }
                Ok(output)
            })?
        })
        .await
}
