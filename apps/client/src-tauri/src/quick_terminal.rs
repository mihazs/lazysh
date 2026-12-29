//! Quick terminal tab: one new tmux window, Herdr tab or Zellij tab that runs one command in a folder.
//!
//! Like the agent launcher, every remote step is an exact argv (see `herdr_create::script`), and the
//! command is the only user-typed shell text and it runs in the tab this call created, never in an
//! existing pane. tmux and Zellij start the tab with the command as its first process (typed keys are
//! lost while a slow shell starts); Herdr has no such start, so the tab is created in the background
//! (`--no-focus`) and `herdr pane run` runs the command in the root pane the reply names. Where the companion can pin
//! the Herdr server, its actor creates the tab instead and can later read that pane back.
use crate::app_lock::AccessLease;
use crate::herdr_create::{
    absolute_path, args, bounded, failed, json, server, text, Failure, Host, OnHost, Output, Remote,
};
use crate::herdr_pane_input::{self, Actor, Launch};
use crate::local::LocalState;
use crate::multiplexer::{tmux_word, Entry, MultiplexerKind};
use crate::quick_terminal_output::{self, Launched, Receipt, Target, IDENTITY};
use crate::ssh::{AppState, Result, Session, SshError};
use crate::tmux_server::Binary;
use serde::{Deserialize, Serialize};
use std::{future::Future, time::Duration};
use tauri::State;

const COMMAND_LIMIT: usize = 4096;
const STEP_TIMEOUT: Duration = Duration::from_secs(20);
/// The first process of a tmux or Zellij tab: the typed command, then an interactive shell so the tab stays.
/// The command is the `$1` of a fixed script, never spliced into it.
const SHELL_SCRIPT: &str = r#"eval "$1"; exec "${SHELL:-sh}""#;

fn invalid(message: &str) -> SshError {
    SshError::new("invalid_target", message)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RunRequest {
    /// The tab's name.
    name: String,
    /// Absolute folder on the host.
    directory: String,
    /// One line of shell text, run by the shell of the new tab.
    command: String,
    /// Herdr only: the workspace that receives the tab.
    #[serde(default)]
    workspace: Option<String>,
}
#[derive(Debug, Serialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Outcome {
    /// The new tab's ID in the multiplexer's own terms (tmux `@3`, Herdr `w1:t2`, Zellij a number).
    #[serde(skip_serializing_if = "Option::is_none")]
    tab: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    failure: Option<Failure>,
    #[serde(skip_serializing_if = "Option::is_none")]
    output_receipt: Option<String>,
    #[serde(skip)]
    output_target: Option<Launched>,
}

fn validate(host: &Host, request: &RunRequest) -> Result<()> {
    if matches!(host, Host::Terminal) {
        return Err(invalid("A terminal session has no tabs"));
    }
    text(&request.name, 200, "Enter a tab name")?;
    absolute_path(&request.directory)?;
    let command = &request.command;
    if command.trim().is_empty()
        || command.len() > COMMAND_LIMIT
        || command.chars().any(char::is_control)
        || command.starts_with('-')
    {
        return Err(invalid(
            "Enter one line of at most 4096 bytes without control characters, not starting with -",
        ));
    }
    if let Host::Herdr(name) = host {
        server(name)?;
        match request.workspace.as_deref() {
            Some(workspace) if lazysh_common::valid_herdr_id(workspace, None) => {}
            _ => return Err(invalid("Choose a Herdr workspace")),
        }
    }
    Ok(())
}

/// The step that creates the tab, and the one that starts the command in it.
fn create_argv(host: &Host, request: &RunRequest, stamp: Option<&str>) -> Vec<String> {
    match host {
        Host::Tmux(session, server) => {
            let script = stamp.map(|stamp| format!(": {stamp} ; {SHELL_SCRIPT}"));
            let mut argv = server.argv();
            argv.extend(args(&[
                "new-window",
                "-d",
                "-P",
                "-F",
                if stamp.is_some() {
                    IDENTITY
                } else {
                    "#{window_id}"
                },
                "-t",
                &tmux_word(&format!("={session}:")),
                "-n",
                &tmux_word(&server.binary().literal_name(&request.name)),
                "-c",
                &tmux_word(&server.binary().literal_directory(&request.directory)),
                "--",
                "sh",
                "-c",
                script.as_deref().unwrap_or(SHELL_SCRIPT),
                "sh",
                &tmux_word(&request.command),
            ]));
            argv
        }
        Host::Herdr(name) => args(&[
            "herdr",
            "--session",
            name,
            "tab",
            "create",
            "--no-focus",
            "--workspace",
            request.workspace.as_deref().unwrap_or_default(),
            "--label",
            &request.name,
            "--cwd",
            &request.directory,
        ]),
        Host::Zellij(session) => args(&[
            "zellij",
            &format!("--session={session}"),
            "action",
            "new-tab",
            &format!("--name={}", request.name),
            &format!("--cwd={}", request.directory),
            "--",
            "sh",
            "-c",
            SHELL_SCRIPT,
            "sh",
            &request.command,
        ]),
        // `validate` refuses a terminal host before any step is built.
        Host::Terminal => vec![],
    }
}
fn run_argvs(host: &Host, pane: &str, command: &str) -> Vec<Vec<String>> {
    match host {
        Host::Tmux(..) | Host::Zellij(_) | Host::Terminal => vec![],
        Host::Herdr(name) => vec![args(&[
            "herdr",
            "--session",
            name,
            "pane",
            "run",
            pane,
            command,
        ])],
    }
}
/// A tmux window ID (`@3`), the only thing `new-window -P -F '#{window_id}'` prints.
fn tmux_window(value: &str) -> bool {
    value.strip_prefix('@').is_some_and(|rest| {
        !rest.is_empty() && rest.len() < 20 && rest.bytes().all(|b| b.is_ascii_digit())
    })
}
/// The new tab's ID and the pane to run in, from the reply of the creating step.
fn created(host: &Host, reply: &str) -> Option<(Option<String>, String)> {
    match host {
        Host::Tmux(..) => {
            let reply = reply.trim();
            let window = reply.split('|').nth(1).unwrap_or(reply);
            tmux_window(window).then(|| (Some(window.to_owned()), String::new()))
        }
        Host::Terminal => None,
        Host::Herdr(_) => {
            let value = json(reply)?;
            let tab = value.pointer("/result/tab/tab_id")?.as_str()?;
            let pane = value.pointer("/result/root_pane/pane_id")?.as_str()?;
            (lazysh_common::valid_herdr_id(tab, Some('t'))
                && lazysh_common::valid_herdr_id(pane, Some('p')))
            .then(|| (Some(tab.to_owned()), pane.to_owned()))
        }
        // Zellij prints the tab's number; an older Zellij prints nothing and the tab still exists.
        Host::Zellij(_) => {
            let line = reply
                .lines()
                .rev()
                .find(|line| !line.trim().is_empty())?
                .trim();
            Some((
                (line.bytes().all(|b| b.is_ascii_digit())).then(|| line.to_owned()),
                String::new(),
            ))
        }
    }
}

/// Creates the tab and runs the command in it. A failure before the tab exists is an error (nothing
/// was created); a later one is reported with the tab, which is kept.
pub(crate) async fn execute(
    remote: &mut impl Remote,
    host: &Host<'_>,
    request: &RunRequest,
    pinned: impl Future<Output = Option<Actor>>,
) -> Result<Outcome> {
    validate(host, request)?;
    if matches!(host, Host::Herdr(_)) {
        if let Some(actor) = pinned.await {
            let workspace = request.workspace.as_deref().unwrap_or_default();
            if let Some(launch) =
                Launch::create(actor, workspace, &request.name, &request.directory).await?
            {
                let (tab, pane) = (Some(launch.tab.clone()), launch.pane.clone());
                let mut outcome = run_in(remote, host, &request.command, tab, &pane).await;
                if outcome.failure.is_none() {
                    outcome.output_target = Some(Launched::herdr(launch));
                }
                return Ok(outcome);
            }
        }
    }
    let stamp = match host {
        Host::Tmux(_, server) if server.binary() == Binary::Tmux => {
            Some(format!("lazysh-{}", uuid::Uuid::new_v4().simple()))
        }
        _ => None,
    };
    let reply = remote
        .run(&create_argv(host, request, stamp.as_deref()), STEP_TIMEOUT)
        .await?;
    if reply.status != 0 {
        return Err(SshError::new("remote_command_failed", failed(&reply)));
    }
    let (tab, pane) = created(host, &reply.text).ok_or_else(|| {
        SshError::new(
            "remote_command_failed",
            bounded(&format!("Unrecognized new tab reply: {}", reply.text)),
        )
    })?;
    let mut outcome = run_in(remote, host, &request.command, tab, &pane).await;
    if let (Host::Tmux(_, server), Some(stamp), None) = (host, stamp, &outcome.failure) {
        outcome.output_target = Target::from_launch(server, stamp, &reply.text).map(Launched::Tmux);
    }
    Ok(outcome)
}

/// Starts the command in the tab that now exists; a failure here keeps the tab.
async fn run_in(
    remote: &mut impl Remote,
    host: &Host<'_>,
    command: &str,
    tab: Option<String>,
    pane: &str,
) -> Outcome {
    for argv in run_argvs(host, pane, command) {
        let problem = match remote.run(&argv, STEP_TIMEOUT).await {
            Ok(Output { status: 0, .. }) => continue,
            Ok(output) => failed(&output),
            Err(error) => bounded(error.message()),
        };
        return Outcome {
            tab,
            failure: Some(Failure {
                stage: "run",
                message: problem,
            }),
            ..Outcome::default()
        };
    }
    Outcome {
        tab,
        ..Outcome::default()
    }
}

/// Selects the tab [`execute`] created. Zellij already focused it when it was created.
pub(crate) async fn focus(remote: &mut impl Remote, host: &Host<'_>, tab: &str) -> Result<()> {
    let argv = match host {
        Host::Tmux(_, server) if tmux_window(tab) => {
            let mut argv = server.argv();
            argv.extend(args(&["select-window", "-t", tab]));
            argv
        }
        Host::Herdr(name) if lazysh_common::valid_herdr_id(tab, Some('t')) => {
            server(name)?;
            args(&["herdr", "--session", name, "tab", "focus", tab])
        }
        Host::Zellij(_) => return Ok(()),
        _ => return Err(invalid("Unsupported tab")),
    };
    let output = remote.run(&argv, STEP_TIMEOUT).await?;
    if output.status == 0 {
        Ok(())
    } else {
        Err(SshError::new("remote_command_failed", failed(&output)))
    }
}

/// Runs `act` against the multiplexer session the terminal is attached to. Herdr runs on this device or on
/// the host like its other commands; tmux and Zellij on the SSH session.
async fn on_session<T>(
    state: &AppState,
    local: &LocalState,
    session_id: &str,
    multiplexer: &Entry,
    access: &AccessLease,
    act: impl AsyncFnOnce(&mut OnHost<'_>, &Host<'_>, Option<&Session>) -> Result<T>,
) -> Result<T> {
    let (session, device) = if matches!(multiplexer.kind, MultiplexerKind::Herdr) {
        (
            None,
            crate::host::Host::resolve(state, local, session_id, access).await?,
        )
    } else {
        let session = state.session(session_id).await?;
        (Some(session.clone()), crate::host::Host::Remote(session))
    };
    let host = Host::of(multiplexer, session.as_deref())?;
    act(
        &mut OnHost {
            host: &device,
            access,
        },
        &host,
        session.as_deref(),
    )
    .await
}

/// Creates a tab in the multiplexer session the terminal is attached to and runs `request.command` in it.
#[tauri::command]
pub async fn terminal_tab_run(
    state: State<'_, AppState>,
    local: State<'_, LocalState>,
    session_id: String,
    multiplexer: Entry,
    request: RunRequest,
    access: AccessLease,
) -> crate::ssh::AccessResult<Outcome> {
    // Where the output receipt goes; a session that is already gone fails below.
    let kept = quick_terminal_output::slot(&state, &local, &session_id, &access)
        .await
        .ok();
    access
        .run(on_session(
            &state,
            &local,
            &session_id,
            &multiplexer,
            &access,
            async |remote, host, _| {
                // Only Herdr needs an actor to be read back; any failure here leaves the launch without output.
                let device = remote.host;
                let pinned = async {
                    match (host, &kept) {
                        (Host::Herdr(name), Some((_, closed))) => {
                            herdr_pane_input::open_on(device, &access, name, closed.clone())
                                .await
                                .ok()
                        }
                        _ => None,
                    }
                };
                let mut outcome = execute(remote, host, &request, pinned).await?;
                if let Some((kept, _)) = &kept {
                    access.with_current(|| {
                        if let Ok(mut slot) = kept.lock() {
                            *slot = outcome.output_target.take().map(|target| {
                                outcome.output_receipt = Some(target.token().to_owned());
                                Receipt {
                                    target,
                                    generation: access.generation(),
                                }
                            });
                        }
                    })?;
                }
                Ok(outcome)
            },
        ))
        .await
}
/// Focuses the tab `terminal_tab_run` created.
#[tauri::command]
pub async fn terminal_tab_focus(
    state: State<'_, AppState>,
    local: State<'_, LocalState>,
    session_id: String,
    multiplexer: Entry,
    tab: String,
    access: AccessLease,
) -> crate::ssh::AccessResult<()> {
    access
        .run(on_session(
            &state,
            &local,
            &session_id,
            &multiplexer,
            &access,
            async |remote, host, _| focus(remote, host, &tab).await,
        ))
        .await
}

#[cfg(test)]
#[path = "quick_terminal_tests.rs"]
mod tests;
