use crate::app_lock::AccessLease;
use crate::host::{Cmd, Host};
use crate::local::LocalState;
use crate::ssh::{AppState, Result, SshError};
use serde::{Deserialize, Serialize};
use tauri::State;

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum ZellijAction {
    NewTab {
        name: String,
        directory: String,
    },
    GoToTab {
        index: u32,
    },
    /// By the tab's stable id from `list-tabs`, never by position: a tab that moved or went since the strip read is refused, not guessed.
    CloseTab {
        id: u32,
    },
    RenameTab {
        id: u32,
        name: String,
    },
    /// By the terminal pane's number from `list-panes` (`--pane-id terminal_N`), never the focused pane: a pane that went since the list was read is refused by Zellij.
    ClosePane {
        target: u32,
    },
    RenamePane {
        target: u32,
        name: String,
    },
    /// Moves the pane's divider toward `direction`. A Zellij resize has no cell count (it is a fixed step), so `amount` repeats the step.
    ResizePane {
        target: u32,
        direction: ResizeDirection,
        amount: u32,
    },
    RenameSession {
        name: String,
    },
    /// Ends the whole session and forgets it: every pane and program in it stops.
    CloseSession,
    NextTab,
    PreviousTab,
    NextPane,
    PreviousPane,
    /// The terminal pane a notification names, by the number Zellij exports in `ZELLIJ_PANE_ID`. It takes several host calls (see `focus_pane`), so `zellij_action` runs it and `command` has no single line for it.
    FocusPane {
        pane: u32,
    },
    NewPane {
        horizontal: bool,
        directory: String,
    },
    ZoomPane,
    /// Jump To: a tab by its stable id. `go-to-tab-by-id` names no client, so it is refused unless exactly one client
    /// is attached (#2046); a pane is not a destination because `focus-pane-id` leaves the attached client where it was.
    Jump {
        #[serde(rename = "tabId")]
        tab_id: u32,
    },
}
#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ResizeDirection {
    Left,
    Right,
    Up,
    Down,
}
const MAX_RESIZE_STEPS: u32 = 50;
fn text(value: &str, max: usize) -> Result<String> {
    crate::multiplexer::validate_text(value, max, "Invalid Zellij name or path")?;
    Ok(value.to_owned())
}
const SPLIT_SHELL: &str = r#"exec "${SHELL:-sh}""#;
fn pane_id(target: u32) -> String {
    format!("terminal_{target}")
}
/// `zellij --session=<name> action <args>` as argv; names and paths stay single words.
fn session_command(session: &str, args: Vec<String>) -> Result<Cmd> {
    let mut argv = vec![
        "zellij".to_owned(),
        format!("--session={}", text(session, 200)?),
        "action".to_owned(),
    ];
    argv.extend(args);
    Ok(Cmd::new(
        &[],
        &argv.iter().map(String::as_str).collect::<Vec<_>>(),
    ))
}
fn command(session: &str, action: &ZellijAction) -> Result<Cmd> {
    let args = match action {
        ZellijAction::NewTab { name, directory } => vec![
            "new-tab".into(),
            format!("--name={}", text(name, 200)?),
            format!("--cwd={}", text(directory, 4096)?),
        ],
        ZellijAction::GoToTab { index } => {
            if *index == 0 || *index > 1000 {
                return Err(SshError::new(
                    "invalid_target",
                    "Choose a tab number from 1 to 1000",
                ));
            }
            vec!["go-to-tab".into(), index.to_string()]
        }
        ZellijAction::CloseTab { id } => vec!["close-tab-by-id".into(), id.to_string()],
        // `--` keeps a name that starts with a dash a name, not an option.
        ZellijAction::RenameTab { id, name } => vec![
            "rename-tab-by-id".into(),
            id.to_string(),
            "--".into(),
            text(name, 200)?,
        ],
        ZellijAction::ClosePane { target } => {
            vec!["close-pane".into(), "--pane-id".into(), pane_id(*target)]
        }
        ZellijAction::RenamePane { target, name } => vec![
            "rename-pane".into(),
            "--pane-id".into(),
            pane_id(*target),
            "--".into(),
            text(name, 200)?,
        ],
        ZellijAction::RenameSession { name } => {
            vec!["rename-session".into(), "--".into(), text(name, 200)?]
        }
        ZellijAction::ResizePane {
            target,
            direction,
            amount,
        } => {
            if !(1..=MAX_RESIZE_STEPS).contains(amount) {
                return Err(SshError::new("invalid_target", "Resize by 1 to 50 steps"));
            }
            vec![
                "resize".into(),
                "increase".into(),
                match direction {
                    ResizeDirection::Left => "left",
                    ResizeDirection::Right => "right",
                    ResizeDirection::Up => "up",
                    ResizeDirection::Down => "down",
                }
                .into(),
                "--pane-id".into(),
                pane_id(*target),
            ]
        }
        // Not an `action`. `kill-session` alone leaves a session older than the serialization interval listed as EXITED, so it
        // would come back in the session list and `attach` would resurrect it; `delete-session --force` kills a running
        // session and removes that record. `--` keeps a name that starts with a dash a name.
        ZellijAction::CloseSession => {
            return Ok(Cmd::new(
                &[],
                &[
                    "zellij",
                    "delete-session",
                    "--force",
                    "--",
                    &text(session, 200)?,
                ],
            ))
        }
        ZellijAction::NextTab => vec!["go-to-next-tab".into()],
        ZellijAction::PreviousTab => vec!["go-to-previous-tab".into()],
        ZellijAction::NextPane => vec!["focus-next-pane".into()],
        ZellijAction::PreviousPane => vec!["focus-previous-pane".into()],
        ZellijAction::FocusPane { .. } => {
            return Err(SshError::new(
                "invalid_target",
                "Focus a pane through its own host calls",
            ))
        }
        ZellijAction::NewPane {
            horizontal,
            directory,
        } => {
            let direction = if *horizontal { "right" } else { "down" };
            let directory = text(directory, 4096)?;
            // Zellij 0.45.1 and 0.46.0 apply `--cwd` to a new terminal pane only when it runs a command. The default `.`
            // stays a plain pane (the session's directory); any other directory runs the user's shell as that command,
            // through `sh -c` so the remote login shell (fish included) never parses it.
            let mut args = vec!["new-pane".into(), "--direction".into(), direction.into()];
            if directory != "." {
                args.extend([
                    format!("--cwd={directory}"),
                    "--close-on-exit".into(),
                    "--".into(),
                    "sh".into(),
                    "-c".into(),
                    SPLIT_SHELL.into(),
                ]);
            }
            args
        }
        ZellijAction::ZoomPane => vec!["toggle-fullscreen".into()],
        ZellijAction::Jump { tab_id } => vec!["go-to-tab-by-id".into(), tab_id.to_string()],
    };
    session_command(session, args)
}
/// The whole scrollback of the session's focused pane on stdout; Zellij bounds it with `scroll_buffer_size`.
pub(crate) fn history_command(session: &str) -> Result<String> {
    Ok(session_command(session, vec!["dump-screen".into(), "--full".into()])?.render())
}
/// One tab of a session as `zellij action list-tabs --json` reports it. `id` is the stable `tab_id` that close and rename address; a Zellij that does not report one leaves it out and the tab can still be selected.
#[derive(Debug, PartialEq, Serialize)]
pub struct ZellijTab {
    position: u32,
    name: String,
    active: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    id: Option<u32>,
}
const MAX_TABS: usize = 1000;
fn tabs_command(session: &str) -> Result<Cmd> {
    session_command(session, vec!["list-tabs".into(), "--json".into()])
}
fn parse_tabs(output: &str) -> Result<Vec<ZellijTab>> {
    let invalid = || SshError::new("zellij_protocol", "Zellij returned an unreadable tab list");
    let rows: Vec<serde_json::Value> = serde_json::from_str(output).map_err(|_| invalid())?;
    if rows.len() > MAX_TABS {
        return Err(invalid());
    }
    rows.iter()
        .map(|row| {
            Ok(ZellijTab {
                position: row["position"]
                    .as_u64()
                    .and_then(|position| u32::try_from(position).ok())
                    .filter(|position| (*position as usize) < MAX_TABS)
                    .ok_or_else(invalid)?,
                // A tab name is host-controlled text shown in the strip: drop control characters and bound it.
                name: row["name"]
                    .as_str()
                    .ok_or_else(invalid)?
                    .chars()
                    .filter(|character| !character.is_control())
                    .take(200)
                    .collect(),
                active: row["active"].as_bool().ok_or_else(invalid)?,
                id: row["tab_id"].as_u64().and_then(|id| u32::try_from(id).ok()),
            })
        })
        .collect()
}
/// One terminal pane as `zellij action list-panes --json --all` reports it. `id` is the number `--pane-id terminal_N` takes; plugin panes (the bars) have a separate numbering and are not listed.
#[derive(Debug, PartialEq, Serialize)]
pub struct ZellijPane {
    id: u32,
    title: String,
    command: String,
    tab: String,
    focused: bool,
    columns: u32,
    rows: u32,
}
const MAX_PANES: usize = 5000;
fn panes_command(session: &str) -> Result<Cmd> {
    session_command(
        session,
        vec!["list-panes".into(), "--json".into(), "--all".into()],
    )
}
fn parse_panes(output: &str) -> Result<Vec<ZellijPane>> {
    let invalid = || SshError::new("zellij_protocol", "Zellij returned an unreadable pane list");
    let rows: Vec<serde_json::Value> = serde_json::from_str(output).map_err(|_| invalid())?;
    if rows.len() > MAX_PANES {
        return Err(invalid());
    }
    // Titles, commands and tab names are host-controlled text shown in the panel: drop control characters and bound them.
    let bounded = |value: &serde_json::Value| -> Option<String> {
        Some(
            value
                .as_str()?
                .chars()
                .filter(|character| !character.is_control())
                .take(200)
                .collect(),
        )
    };
    let number = |value: &serde_json::Value| value.as_u64().and_then(|n| u32::try_from(n).ok());
    let mut panes = Vec::new();
    for row in &rows {
        if row["is_plugin"].as_bool().ok_or_else(invalid)? || row["is_suppressed"] == true {
            continue;
        }
        panes.push(ZellijPane {
            id: number(&row["id"]).ok_or_else(invalid)?,
            title: bounded(&row["title"]).ok_or_else(invalid)?,
            command: bounded(&row["pane_command"]).unwrap_or_default(),
            tab: bounded(&row["tab_name"]).unwrap_or_default(),
            focused: row["is_focused"].as_bool().ok_or_else(invalid)?,
            columns: number(&row["pane_columns"]).ok_or_else(invalid)?,
            rows: number(&row["pane_rows"]).ok_or_else(invalid)?,
        });
    }
    Ok(panes)
}
#[tauri::command]
pub async fn zellij_panes(
    state: State<'_, AppState>,
    local: State<'_, LocalState>,
    session_id: String,
    name: String,
    access: AccessLease,
) -> crate::ssh::AccessResult<Vec<ZellijPane>> {
    access
        .run(async {
            let command = panes_command(&name)?;
            let host = Host::resolve(&state, &local, &session_id, &access).await?;
            parse_panes(&host.run(&access, &command).await?)
        })
        .await
}
#[tauri::command]
pub async fn zellij_tabs(
    state: State<'_, AppState>,
    local: State<'_, LocalState>,
    session_id: String,
    name: String,
    access: AccessLease,
) -> crate::ssh::AccessResult<Vec<ZellijTab>> {
    access
        .run(async {
            let command = tabs_command(&name)?;
            let host = Host::resolve(&state, &local, &session_id, &access).await?;
            parse_tabs(&host.run(&access, &command).await?)
        })
        .await
}
/// The clients attached to the session: the rows of `list-clients` below its header.
fn attached_clients(listing: &str) -> Result<usize> {
    let unreadable = || {
        SshError::new(
            "zellij_protocol",
            "Zellij returned an unreadable client list",
        )
    };
    let mut lines = listing.trim().lines();
    if !lines.next().is_some_and(|header| {
        header
            .split_whitespace()
            .eq(["CLIENT_ID", "ZELLIJ_PANE_ID", "RUNNING_COMMAND"])
    }) {
        return Err(unreadable());
    }
    let mut count = 0;
    for row in lines.filter(|line| !line.trim().is_empty()) {
        let mut fields = row.split_whitespace();
        let client = fields.next().and_then(|id| id.parse::<u32>().ok());
        let pane = fields.next().and_then(|id| {
            id.strip_prefix("terminal_")
                .or_else(|| id.strip_prefix("plugin_"))?
                .parse::<u32>()
                .ok()
        });
        if client.is_some() && pane.is_some() {
            count += 1;
        } else if count == 0 {
            return Err(unreadable());
        }
        // A later line that is not a row continues the previous row's running command, which Zellij prints without
        // escaping its newlines (#4959). Every real row has this shape, so a continuation can only raise the count,
        // never lower it: text that looks like a row refuses the jump or is settled by the structured snapshot.
    }
    Ok(count)
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct JumpClients {
    clients: usize,
    current_tab: Option<u32>,
}

async fn jump_clients(host: &Host, access: &AccessLease, name: &str) -> Result<JumpClients> {
    let clients = session_command(name, vec!["list-clients".into()])?;
    let listing = host.run(access, &clients).await?;
    resolve_jump_clients(attached_clients(&listing), async {
        let session = crate::ssh::quote(&format!("--session={name}"));
        host.companion(access, format!("lazysh-agent zellij-clients {session}"))
            .await
    })
    .await
}

async fn resolve_jump_clients(
    legacy: Result<usize>,
    structured: impl std::future::Future<Output = Result<String>>,
) -> Result<JumpClients> {
    if !matches!(legacy, Ok(0 | 1)) {
        // Multiline commands can print extra rows. Relax a refusal only after a
        // structured snapshot for this session has been verified by the companion.
        let verified = structured
            .await
            .ok()
            .and_then(|response| serde_json::from_str::<JumpClients>(&response).ok());
        if let Some(result) =
            verified.filter(|result| (result.clients == 1) == result.current_tab.is_some())
        {
            return Ok(result);
        }
    }
    legacy.map(|clients| JumpClients {
        clients,
        current_tab: None,
    })
}
/// What Jump To shows: the tabs and how many clients are attached. Zellij cannot address a client from the command
/// line, so with more than one the current tab of this terminal is unknown and a jump could move another client (#2046).
#[derive(Debug, Serialize)]
pub struct ZellijJumpTabs {
    tabs: Vec<ZellijTab>,
    clients: usize,
}
fn jump_snapshot(mut tabs: Vec<ZellijTab>, attached: JumpClients) -> Result<ZellijJumpTabs> {
    if let Some(current_tab) = attached.current_tab {
        // The tab list can predate the event. Never enable jumps from a list missing its current tab.
        let id = Some(current_tab);
        if tabs.iter().filter(|tab| tab.id == id).count() != 1 {
            return Err(SshError::new(
                "zellij_protocol",
                "The current Zellij tab changed. Refresh the list.",
            ));
        }
        for tab in &mut tabs {
            tab.active = tab.id == id;
        }
    }
    Ok(ZellijJumpTabs {
        tabs,
        clients: attached.clients,
    })
}
#[tauri::command]
pub async fn zellij_jump_tabs(
    state: State<'_, AppState>,
    local: State<'_, LocalState>,
    session_id: String,
    name: String,
    access: AccessLease,
) -> crate::ssh::AccessResult<ZellijJumpTabs> {
    access
        .run(async {
            let tabs = tabs_command(&name)?;
            let host = Host::resolve(&state, &local, &session_id, &access).await?;
            let tabs = parse_tabs(&host.run(&access, &tabs).await?)?;
            jump_snapshot(tabs, jump_clients(&host, &access, &name).await?)
        })
        .await
}
/// The client and its focused terminal pane from the first row of `list-clients`.
fn client_focus(listing: &str) -> Option<(u32, u32)> {
    let mut row = listing.lines().nth(1)?.split_whitespace();
    let client = row.next()?.parse().ok()?;
    let pane = row.next()?.strip_prefix("terminal_")?.parse().ok()?;
    Some((client, pane))
}
/// Focuses one terminal pane of the attached terminal. Zellij's own `action focus-pane-id` does not: from the command line
/// it moves the focus of the command's own client, which no terminal shows (measured on 0.46.0: the attached client keeps
/// its pane and tab). So this reads the pane's tab, goes to that tab, and steps `focus-next-pane` until the attached client
/// reports the pane, waiting for each change because Zellij applies a command asynchronously.
/// shortcut: the first attached client is the one read, and a tab where `focus-next-pane` does not reach the pane (a zoomed
/// or hidden floating pane) ends in `zellij_pane_unreachable` after one turn of the tab; upgrade when Zellij focuses an
/// attached client's pane from the command line.
async fn focus_pane<F, Fut>(session: &str, pane: u32, run: F) -> Result<()>
where
    F: Fn(Cmd) -> Fut,
    Fut: std::future::Future<Output = Result<String>>,
{
    let call = |args: &[&str]| {
        session_command(session, args.iter().map(|arg| (*arg).to_owned()).collect()).map(&run)
    };
    let focus = || async { Ok::<_, SshError>(client_focus(&call(&["list-clients"])?.await?)) };
    let unreachable = || {
        SshError::new(
            "zellij_pane_unreachable",
            "Zellij could not focus that pane",
        )
    };
    let protocol = || SshError::new("zellij_protocol", "Zellij returned an unreadable pane list");
    let panes = || async { call(&["list-panes", "--json"])?.await };
    let mut listing = panes().await?;
    // A busy Zellij can answer an empty successful read; no action is authorized until a pane list is readable.
    for _ in 0..25 {
        if !listing.trim().is_empty() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        listing = panes().await?;
    }
    let rows: Vec<serde_json::Value> = serde_json::from_str(&listing).map_err(|_| protocol())?;
    let terminals = || {
        rows.iter()
            .filter(|row| row["is_plugin"] == false && row["is_suppressed"] != true)
    };
    let tab_of = |id: u32| {
        terminals()
            .find(|row| row["id"] == id)
            .and_then(|row| row["tab_position"].as_u64())
    };
    let tab = tab_of(pane)
        .ok_or_else(|| SshError::new("zellij_pane_gone", "Zellij has no pane with that number"))?;
    let mut initial = focus().await?;
    for _ in 0..25 {
        if initial.is_some() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        initial = focus().await?;
    }
    let (client, mut now) = initial.ok_or_else(unreachable)?;
    // A successful but empty listing is not movement; wait for the same client on a changed pane in the target tab.
    let moved_in_tab = |before| async move {
        for _ in 0..25 {
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            if let Some((seen_client, now)) = focus().await? {
                if seen_client != client {
                    return Err(unreachable());
                }
                if now != before {
                    return (tab_of(now) == Some(tab))
                        .then_some(now)
                        .ok_or_else(unreachable);
                }
            }
        }
        Err(unreachable())
    };
    if tab_of(now) != Some(tab) {
        // `go-to-tab` counts tabs from 1.
        call(&["go-to-tab", &(tab + 1).to_string()])?.await?;
        now = moved_in_tab(now).await?;
    }
    for _ in 0..terminals().filter(|row| row["tab_position"] == tab).count() {
        if now == pane {
            return Ok(());
        }
        call(&["focus-next-pane"])?.await?;
        now = moved_in_tab(now).await?;
    }
    if now == pane {
        Ok(())
    } else {
        Err(unreachable())
    }
}
#[tauri::command]
pub async fn zellij_action(
    state: State<'_, AppState>,
    local: State<'_, LocalState>,
    session_id: String,
    name: String,
    action: ZellijAction,
    access: AccessLease,
) -> crate::ssh::AccessResult<()> {
    access
        .run(async {
            if let ZellijAction::FocusPane { pane } = action {
                let host = Host::resolve(&state, &local, &session_id, &access).await?;
                return focus_pane(&name, pane, |cmd| {
                    let (host, access) = (&host, &access);
                    async move { host.run(access, &cmd).await }
                })
                .await;
            }
            let command = command(&name, &action);
            let host = Host::resolve(&state, &local, &session_id, &access).await?;
            let command = command?;
            if matches!(action, ZellijAction::Jump { .. }) {
                match jump_clients(&host, &access, &name).await?.clients {
                    1 => {}
                    0 => return Err(SshError::new(
                        "zellij_client_unavailable",
                        "Zellij reports no attached client. Reopen Jump To once your terminal is connected.",
                    )),
                    _ => return Err(SshError::new(
                        "zellij_client_ambiguous",
                        "Another client is attached to this Zellij session, so a tab jump could move it instead of this terminal",
                    )),
                }
            }
            // A Zellij resize has no cell count (it is one fixed step), so `amount` runs the step that many times.
            for _ in 0..match &action {
                ZellijAction::ResizePane { amount, .. } => *amount,
                _ => 1,
            } {
                host.run(&access, &command).await?;
            }
            Ok(())
        })
        .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ssh::quote;
    #[test]
    fn validates_tab_numbers_and_keeps_labels_and_paths_literal() {
        assert!(command("test", &ZellijAction::GoToTab { index: 0 }).is_err());
        assert!(command("test", &ZellijAction::GoToTab { index: 1001 }).is_err());
        assert_eq!(command("a'$(echo x)", &ZellijAction::NewTab { name: "title;$(echo no)".into(), directory: "/a b".into() }).unwrap().render(), "zellij '--session=a'\\''$(echo x)' action new-tab '--name=title;$(echo no)' '--cwd=/a b'");
    }
    #[test]
    fn closes_and_renames_a_tab_by_stable_id_with_a_literal_name() {
        assert_eq!(
            command("work", &ZellijAction::CloseTab { id: 7 })
                .unwrap()
                .render(),
            "zellij '--session=work' action close-tab-by-id 7"
        );
        assert_eq!(
            command(
                "work",
                &ZellijAction::RenameTab {
                    id: 7,
                    name: "-x';$(touch nope)".into()
                }
            )
            .unwrap()
            .render(),
            "zellij '--session=work' action rename-tab-by-id 7 -- '-x'\\'';$(touch nope)'"
        );
        assert!(command(
            "work",
            &ZellijAction::RenameTab {
                id: 7,
                name: "a\nb".into()
            }
        )
        .is_err());
        // A negative or fractional id is not a tab id: the command layer takes only an unsigned integer.
        for bad in [
            r#"{"type":"closeTab","id":-1}"#,
            r#"{"type":"closeTab","id":"1;id"}"#,
            r#"{"type":"closeTab"}"#,
            r#"{"type":"closeTab","id":1,"extra":true}"#,
        ] {
            assert!(serde_json::from_str::<ZellijAction>(bad).is_err(), "{bad}");
        }
    }
    #[test]
    fn closes_renames_and_resizes_one_named_pane_with_literal_text() {
        let hostile = "a'$(touch nope);x";
        let quoted = "'a'\\''$(touch nope);x'";
        let session = "'--session=a'\\''$(touch nope);x'";
        let command = |action| command(hostile, &action).unwrap().render();
        assert_eq!(
            command(ZellijAction::ClosePane { target: 12 }),
            format!("zellij {session} action close-pane --pane-id terminal_12")
        );
        assert_eq!(
            command(ZellijAction::RenamePane {
                target: 3,
                name: "-x';$(touch nope)".into()
            }),
            format!("zellij {session} action rename-pane --pane-id terminal_3 -- '-x'\\'';$(touch nope)'")
        );
        assert_eq!(
            command(ZellijAction::RenameSession {
                name: "-new';$(touch nope)".into()
            }),
            format!("zellij {session} action rename-session -- '-new'\\'';$(touch nope)'")
        );
        assert_eq!(
            command(ZellijAction::CloseSession),
            format!("zellij delete-session --force -- {quoted}")
        );
        // A Zellij resize has no cell count: one command is one step, and `zellij_action` runs it `amount` times.
        let step = |direction: &str| {
            format!("zellij {session} action resize increase {direction} --pane-id terminal_4")
        };
        for (direction, word) in [
            (ResizeDirection::Left, "left"),
            (ResizeDirection::Right, "right"),
            (ResizeDirection::Up, "up"),
            (ResizeDirection::Down, "down"),
        ] {
            assert_eq!(
                command(ZellijAction::ResizePane {
                    target: 4,
                    direction,
                    amount: 1
                }),
                step(word)
            );
        }
        assert_eq!(
            command(ZellijAction::ResizePane {
                target: 4,
                direction: ResizeDirection::Right,
                amount: 3
            }),
            step("right")
        );
        for amount in [0, MAX_RESIZE_STEPS + 1] {
            assert!(
                super::command(
                    "work",
                    &ZellijAction::ResizePane {
                        target: 4,
                        direction: ResizeDirection::Up,
                        amount
                    }
                )
                .is_err(),
                "{amount}"
            );
        }
        for action in [
            ZellijAction::RenamePane {
                target: 1,
                name: "".into(),
            },
            ZellijAction::RenamePane {
                target: 1,
                name: "a\nb".into(),
            },
            ZellijAction::RenameSession { name: "".into() },
            ZellijAction::RenameSession {
                name: "a\nb".into(),
            },
        ] {
            assert!(super::command("work", &action).is_err(), "{action:?}");
        }
        assert!(super::command("a\nb", &ZellijAction::CloseSession).is_err());
        // The bridge takes only an unsigned pane number, the four directions and no extra fields.
        for ok in [
            r#"{"type":"closePane","target":1}"#,
            r#"{"type":"renamePane","target":1,"name":"x"}"#,
            r#"{"type":"resizePane","target":1,"direction":"left","amount":2}"#,
            r#"{"type":"renameSession","name":"x"}"#,
            r#"{"type":"closeSession"}"#,
        ] {
            assert!(serde_json::from_str::<ZellijAction>(ok).is_ok(), "{ok}");
        }
        for bad in [
            r#"{"type":"closePane","target":-1}"#,
            r#"{"type":"closePane","target":"terminal_1;id"}"#,
            r#"{"type":"closePane"}"#,
            r#"{"type":"closePane","target":1,"force":true}"#,
            r#"{"type":"resizePane","target":1,"direction":"sideways","amount":2}"#,
            r#"{"type":"resizePane","target":1,"direction":"left","amount":-1}"#,
        ] {
            assert!(serde_json::from_str::<ZellijAction>(bad).is_err(), "{bad}");
        }
    }
    #[test]
    fn lists_terminal_panes_from_the_json_the_cli_prints_and_refuses_anything_else() {
        let panes = parse_panes(
            r#"[
            {"id":2,"is_plugin":true,"is_suppressed":false,"title":"tab-bar","is_focused":false,"pane_columns":50,"pane_rows":1},
            {"id":0,"is_plugin":false,"is_suppressed":false,"title":"build\u001b[31m","pane_command":"/bin/sh -c make","tab_name":"Tab #1","is_focused":true,"pane_columns":25,"pane_rows":48},
            {"id":1,"is_plugin":false,"title":"Pane #2","is_focused":false,"pane_columns":25,"pane_rows":48},
            {"id":4,"is_plugin":false,"is_suppressed":true,"title":"hidden","is_focused":false,"pane_columns":1,"pane_rows":1}
        ]"#,
        )
        .unwrap();
        assert_eq!(
            panes,
            vec![
                ZellijPane {
                    id: 0,
                    title: "build[31m".into(),
                    command: "/bin/sh -c make".into(),
                    tab: "Tab #1".into(),
                    focused: true,
                    columns: 25,
                    rows: 48
                },
                // A Zellij that reports no command or tab for a pane still lists it.
                ZellijPane {
                    id: 1,
                    title: "Pane #2".into(),
                    command: String::new(),
                    tab: String::new(),
                    focused: false,
                    columns: 25,
                    rows: 48
                },
            ]
        );
        assert_eq!(
            parse_panes(&format!(
                r#"[{{"id":0,"is_plugin":false,"title":"{}","is_focused":true,"pane_columns":1,"pane_rows":1}}]"#,
                "n".repeat(300)
            ))
            .unwrap()[0]
                .title
                .len(),
            200
        );
        for bad in [
            "",
            "{}",
            "[1]",
            r#"[{"id":-1,"is_plugin":false,"title":"a","is_focused":true,"pane_columns":1,"pane_rows":1}]"#,
            r#"[{"id":0,"title":"a","is_focused":true,"pane_columns":1,"pane_rows":1}]"#,
            r#"[{"id":0,"is_plugin":false,"title":3,"is_focused":true,"pane_columns":1,"pane_rows":1}]"#,
            r#"[{"id":0,"is_plugin":false,"title":"a","pane_columns":1,"pane_rows":1}]"#,
            r#"[{"id":0,"is_plugin":false,"title":"a","is_focused":true,"pane_rows":1}]"#,
            r#"[{"id":0,"is_plugin":false,"title":"a","is_focused":true,"pane_columns":"wide","pane_rows":1}]"#,
        ] {
            assert_eq!(
                parse_panes(bad).unwrap_err().kind(),
                "zellij_protocol",
                "{bad}"
            );
        }
        let many = format!(
            "[{}]",
            vec![r#"{"id":0,"is_plugin":true,"title":"a","is_focused":false}"#; MAX_PANES + 1]
                .join(",")
        );
        assert!(parse_panes(&many).is_err());
        assert_eq!(
            panes_command("a'$(touch nope)").unwrap().render(),
            "zellij '--session=a'\\''$(touch nope)' action list-panes --json --all"
        );
    }
    #[test]
    fn history_runs_dump_screen_for_a_hostile_session_name_without_running_the_name() {
        let dir = tempfile::tempdir().unwrap();
        // A relative canary in the shell's own directory: the name must not grow with the platform's temporary path
        // (macOS's is long enough to pass the 200 character limit of a name).
        let canary = dir.path().join("nope");
        let hostile = "a'$(touch nope);`touch nope`;touch nope #\"x y\\".to_owned();
        let command = history_command(&hostile).unwrap();
        // A stub `zellij` prints its argv one word per line, so a name that split into words or ran a substitution shows.
        let out = std::process::Command::new("sh")
            .current_dir(dir.path())
            .arg("-c")
            .arg(format!("zellij() {{ printf '%s\\n' \"$@\"; }}; {command}"))
            .output()
            .unwrap();
        assert_eq!(
            String::from_utf8(out.stdout).unwrap(),
            format!("--session={hostile}\naction\ndump-screen\n--full\n")
        );
        assert!(!canary.exists());
        assert!(history_command("").is_err());
        assert!(history_command("a\nb").is_err());
    }
    #[test]
    fn splits_keep_the_directory_literal_and_never_hand_it_to_the_login_shell() {
        let split = |directory: &str| {
            command(
                "s",
                &ZellijAction::NewPane {
                    horizontal: false,
                    directory: directory.into(),
                },
            )
        };
        assert_eq!(
            split(".").unwrap().render(),
            "zellij '--session=s' action new-pane --direction down"
        );
        assert_eq!(
            split("/a b'$(touch nope)").unwrap().render(),
            r#"zellij '--session=s' action new-pane --direction down '--cwd=/a b'\''$(touch nope)' --close-on-exit -- sh -c 'exec "${SHELL:-sh}"'"#
        );
        assert!(split("").is_err());
    }
    #[test]
    fn lists_tabs_from_the_json_the_cli_prints_and_refuses_anything_else() {
        let tabs = parse_tabs(r#"[{"position":0,"name":"one\u001b[31m","active":false,"viewport_rows":9,"tab_id":4},{"position":1,"name":"two","active":true}]"#).unwrap();
        assert_eq!(
            tabs,
            vec![
                ZellijTab {
                    position: 0,
                    name: "one[31m".into(),
                    active: false,
                    id: Some(4)
                },
                // A Zellij that reports no `tab_id` still lists the tab, which can then be selected but not closed or renamed.
                ZellijTab {
                    position: 1,
                    name: "two".into(),
                    active: true,
                    id: None
                },
            ]
        );
        assert_eq!(
            parse_tabs(&format!(
                r#"[{{"position":0,"name":"{}","active":true}}]"#,
                "n".repeat(300)
            ))
            .unwrap()[0]
                .name
                .len(),
            200
        );
        for bad in [
            "",
            "{}",
            "[1]",
            r#"[{"position":-1,"name":"a","active":true}]"#,
            r#"[{"position":1000,"name":"a","active":true}]"#,
            r#"[{"position":0,"name":3,"active":true}]"#,
            r#"[{"position":0,"name":"a"}]"#,
        ] {
            assert_eq!(
                parse_tabs(bad).unwrap_err().kind(),
                "zellij_protocol",
                "{bad}"
            );
        }
        let many = format!(
            "[{}]",
            vec![r#"{"position":0,"name":"a","active":true}"#; MAX_TABS + 1].join(",")
        );
        assert!(parse_tabs(&many).is_err());
        assert_eq!(
            tabs_command("a'$(touch nope)").unwrap().render(),
            "zellij '--session=a'\\''$(touch nope)' action list-tabs --json"
        );
    }
    #[test]
    fn jumps_to_a_tab_by_id_and_keeps_hostile_session_names_literal() {
        let hostile = "a'$(touch nope);x";
        assert_eq!(
            command(hostile, &ZellijAction::Jump { tab_id: 7 })
                .unwrap()
                .render(),
            "zellij '--session=a'\\''$(touch nope);x' action go-to-tab-by-id 7"
        );
        let typed: ZellijAction = serde_json::from_str(r#"{"type":"jump","tabId":2}"#).unwrap();
        assert_eq!(
            command("s", &typed).unwrap().render(),
            "zellij '--session=s' action go-to-tab-by-id 2"
        );
        for bad in [
            r#"{"type":"jump","tabId":-1}"#,
            r#"{"type":"jump","tabId":"1; id"}"#,
            r#"{"type":"jump","tabId":1,"paneId":5}"#,
            r#"{"type":"jump"}"#,
        ] {
            assert!(serde_json::from_str::<ZellijAction>(bad).is_err(), "{bad}");
        }
    }
    #[test]
    fn counts_the_clients_that_a_tab_jump_could_move() {
        let header = "CLIENT_ID ZELLIJ_PANE_ID RUNNING_COMMAND\n";
        assert_eq!(attached_clients(header).unwrap(), 0);
        assert_eq!(
            attached_clients(&format!("{header}1 terminal_2 bash\n")).unwrap(),
            1
        );
        assert_eq!(
            attached_clients(&format!("{header}1 terminal_2 bash\n2 plugin_1 N/A\n")).unwrap(),
            2
        );
        // A multiline running command continues its row on lines that are not rows (stock Zellij 0.45.1 and 0.46.0).
        assert_eq!(
            attached_clients(&format!(
                "{header}1 terminal_2 bash -c echo one\necho two\nwait; read x\n"
            ))
            .unwrap(),
            1
        );
        assert_eq!(
            attached_clients(&format!(
                "{header}1 terminal_2 sh -c a\nb\n3 terminal_4 sh -c a\nb\n"
            ))
            .unwrap(),
            2
        );
        // Text that looks like a row is counted, so the listing can only refuse a jump, never allow a wrong one.
        assert_eq!(
            attached_clients(&format!(
                "{header}1 terminal_2 sh -c a\n1 terminal_9 fake\n"
            ))
            .unwrap(),
            2
        );
        for malformed in [
            "",
            "unreadable header\nnot a client\n",
            "CLIENT_ID ZELLIJ_PANE_ID RUNNING_COMMAND\nnot a row\n1 terminal_2 bash",
            "CLIENT_ID ZELLIJ_PANE_ID RUNNING_COMMAND\ninvalid terminal_2 bash",
            "CLIENT_ID ZELLIJ_PANE_ID RUNNING_COMMAND\n1",
        ] {
            assert!(
                attached_clients(malformed).is_err(),
                "an unreadable listing cannot authorize a jump: {malformed:?}"
            );
        }
    }
    #[tokio::test]
    async fn a_structured_count_can_resolve_a_multiline_client_listing() {
        let listing = "CLIENT_ID ZELLIJ_PANE_ID RUNNING_COMMAND\n5 terminal_0 sh -c sleep 180\n123 terminal_654 fixture-row-like";
        assert_eq!(attached_clients(listing).unwrap(), 2);
        for count in 0..=2 {
            let current = (count == 1).then_some(7);
            let structured = async {
                Ok(serde_json::json!({"clients": count, "currentTab": current}).to_string())
            };
            let attached = resolve_jump_clients(attached_clients(listing), structured)
                .await
                .unwrap();
            assert_eq!((attached.clients, attached.current_tab), (count, current));
        }
        let unsupported = async { Err(SshError::new("remote_command_failed", "Unsupported")) };
        assert_eq!(
            resolve_jump_clients(attached_clients(listing), unsupported)
                .await
                .unwrap()
                .clients,
            2
        );
        for malformed in [r#"{"clients":1.5}"#, r#"{"clients":1}"#] {
            assert!(resolve_jump_clients(attached_clients("unreadable"), async {
                Ok(malformed.into())
            })
            .await
            .is_err());
        }
        for unambiguous in [0, 1] {
            let unexpected = async { panic!("a conclusive listing needs no extra query") };
            assert_eq!(
                resolve_jump_clients(Ok(unambiguous), unexpected)
                    .await
                    .unwrap()
                    .clients,
                unambiguous
            );
        }
    }

    #[test]
    fn the_verified_current_tab_must_still_exist_in_the_tab_list() {
        let tabs = || {
            parse_tabs(r#"[{"tab_id":1,"position":0,"name":"Old","active":true},{"tab_id":2,"position":1,"name":"Current","active":false}]"#).unwrap()
        };
        let attached = |id| JumpClients {
            clients: 1,
            current_tab: Some(id),
        };
        let verified = jump_snapshot(tabs(), attached(2)).unwrap();
        assert_eq!(
            verified
                .tabs
                .iter()
                .filter(|tab| tab.active)
                .filter_map(|tab| tab.id)
                .collect::<Vec<_>>(),
            [2]
        );
        assert!(jump_snapshot(tabs(), attached(3)).is_err());
    }

    #[test]
    fn navigation_is_fixed_and_keeps_hostile_session_names_literal() {
        for (action, verb) in [
            (ZellijAction::NextTab, "go-to-next-tab"),
            (ZellijAction::PreviousTab, "go-to-previous-tab"),
            (ZellijAction::NextPane, "focus-next-pane"),
            (ZellijAction::PreviousPane, "focus-previous-pane"),
        ] {
            assert_eq!(
                command("a'$(touch nope);x", &action).unwrap().render(),
                format!("zellij '--session=a'\\''$(touch nope);x' action {verb}")
            );
        }
    }
    /// Zellij as `focus_pane` sees it: tabs of terminal panes in `focus-next-pane` order, the attached client's focus, and a command that takes effect only at the second `list-clients` after it (Zellij applies commands asynchronously).
    struct FakeZellij {
        tabs: Vec<Vec<u32>>,
        focus: Vec<usize>,
        active: usize,
        attached: bool,
        client_id: u32,
        missing_while_pending: bool,
        empty_pane_reads: usize,
        empty_client_reads: usize,
        pending: Option<(String, u8)>,
        calls: Vec<String>,
    }
    impl FakeZellij {
        fn new(tabs: Vec<Vec<u32>>) -> Self {
            let focus = vec![0; tabs.len()];
            Self {
                tabs,
                focus,
                active: 0,
                attached: true,
                client_id: 1,
                missing_while_pending: false,
                empty_pane_reads: 0,
                empty_client_reads: 0,
                pending: None,
                calls: Vec::new(),
            }
        }
        fn focused(&self) -> u32 {
            self.tabs[self.active][self.focus[self.active]]
        }
        fn run(&mut self, command: &str) -> Result<String> {
            let verb = command
                .split(" action ")
                .nth(1)
                .expect("an action")
                .to_owned();
            self.calls.push(verb.clone());
            match verb.as_str() {
                "list-panes --json" => {
                    if self.empty_pane_reads > 0 {
                        self.empty_pane_reads -= 1;
                        return Ok(String::new());
                    }
                    let mut rows = vec![
                        r#"{"id":0,"is_plugin":true,"is_suppressed":true,"tab_position":0}"#
                            .to_owned(),
                    ];
                    for (tab, panes) in self.tabs.iter().enumerate() {
                        rows.extend(panes.iter().map(|id| format!(r#"{{"id":{id},"is_plugin":false,"is_suppressed":false,"tab_position":{tab}}}"#)));
                    }
                    Ok(format!("[{}]", rows.join(",")))
                }
                "list-clients" => {
                    if self.empty_client_reads > 0 {
                        self.empty_client_reads -= 1;
                        return Ok("CLIENT_ID  ZELLIJ_PANE_ID RUNNING_COMMAND\n".into());
                    }
                    if let Some((action, wait)) = self.pending.take() {
                        if wait > 0 {
                            self.pending = Some((action, wait - 1));
                            if self.missing_while_pending {
                                return Ok("CLIENT_ID ZELLIJ_PANE_ID RUNNING_COMMAND\n".into());
                            }
                        } else if let Some(index) = action.strip_prefix("go-to-tab ") {
                            self.active = index.parse::<usize>().unwrap() - 1;
                        } else {
                            self.focus[self.active] =
                                (self.focus[self.active] + 1) % self.tabs[self.active].len();
                        }
                    }
                    Ok(if self.attached {
                        format!("CLIENT_ID  ZELLIJ_PANE_ID RUNNING_COMMAND\n{}          terminal_{}     N/A\n", self.client_id, self.focused())
                    } else {
                        "CLIENT_ID  ZELLIJ_PANE_ID RUNNING_COMMAND\n".into()
                    })
                }
                "focus-next-pane" => {
                    self.pending = Some((verb, 1));
                    Ok(String::new())
                }
                _ if verb.starts_with("go-to-tab ") => {
                    self.pending = Some((verb, 1));
                    Ok(String::new())
                }
                other => Err(SshError::new("fake", format!("unexpected {other}"))),
            }
        }
    }
    async fn focus_fake(
        fake: &std::cell::RefCell<FakeZellij>,
        session: &str,
        pane: u32,
    ) -> Result<()> {
        focus_pane(session, pane, |command| {
            let output = fake.borrow_mut().run(&command.render());
            async move { output }
        })
        .await
    }
    #[tokio::test(start_paused = true)]
    async fn focuses_a_pane_in_another_tab_and_in_the_same_tab_with_the_host_taking_its_time() {
        let fake = std::cell::RefCell::new(FakeZellij::new(vec![vec![0, 1], vec![2, 3, 4]]));
        // A hostile session name stays one literal word of every host command.
        focus_fake(&fake, "a'$(touch nope)", 4).await.unwrap();
        assert_eq!((fake.borrow().active, fake.borrow().focused()), (1, 4));
        assert!(fake.borrow().calls.contains(&"go-to-tab 2".to_owned()));
        assert!(!fake
            .borrow()
            .calls
            .iter()
            .any(|call| call.contains("focus-pane-id")));
        focus_fake(&fake, "work", 3).await.unwrap();
        focus_fake(&fake, "work", 1).await.unwrap();
        assert_eq!((fake.borrow().active, fake.borrow().focused()), (0, 1));
        // The pane the attached client already shows is left alone: no command changes the focus.
        let calls = fake.borrow().calls.len();
        focus_fake(&fake, "work", 1).await.unwrap();
        assert_eq!(
            fake.borrow().calls[calls..],
            ["list-panes --json", "list-clients"]
        );
    }
    #[tokio::test(start_paused = true)]
    async fn empty_initial_reads_are_retried_before_sending_a_focus_key() {
        for (empty_pane_reads, empty_client_reads, expected) in [
            (
                1,
                0,
                [
                    "list-panes --json",
                    "list-panes --json",
                    "list-clients",
                    "focus-next-pane",
                ],
            ),
            (
                0,
                1,
                [
                    "list-panes --json",
                    "list-clients",
                    "list-clients",
                    "focus-next-pane",
                ],
            ),
        ] {
            let fake = std::cell::RefCell::new(FakeZellij::new(vec![vec![0, 1]]));
            fake.borrow_mut().empty_pane_reads = empty_pane_reads;
            fake.borrow_mut().empty_client_reads = empty_client_reads;
            focus_fake(&fake, "work", 1).await.unwrap();
            let fake = fake.borrow();
            assert_eq!(fake.focused(), 1);
            assert_eq!(&fake.calls[..4], expected.as_slice());
        }
        let empty = std::cell::RefCell::new(FakeZellij::new(vec![vec![0, 1]]));
        empty.borrow_mut().empty_pane_reads = 100;
        let error = focus_fake(&empty, "work", 1).await.unwrap_err();
        assert_eq!(error.kind(), "zellij_protocol");
        assert_eq!(empty.borrow().calls.len(), 26);
        assert!(empty
            .borrow()
            .calls
            .iter()
            .all(|call| call == "list-panes --json"));
    }

    #[tokio::test(start_paused = true)]
    async fn missing_readback_is_not_a_focus_change_or_permission_for_a_second_key() {
        let fake = std::cell::RefCell::new(FakeZellij::new(vec![vec![0, 1]]));
        fake.borrow_mut().missing_while_pending = true;
        focus_fake(&fake, "work", 1).await.unwrap();
        let fake = fake.borrow();
        assert_eq!(fake.focused(), 1);
        assert_eq!(
            fake.calls
                .iter()
                .filter(|call| *call == "focus-next-pane")
                .count(),
            1
        );
    }
    #[tokio::test(start_paused = true)]
    async fn a_client_that_disappears_or_is_replaced_after_a_focus_key_never_gets_another_key() {
        for replaced in [false, true] {
            let fake = std::cell::RefCell::new(FakeZellij::new(vec![vec![0, 1]]));
            let error = focus_pane("work", 1, |command| {
                let mut fake = fake.borrow_mut();
                let command = command.render();
                let result = fake.run(&command);
                if command.ends_with("action focus-next-pane") {
                    if replaced {
                        fake.client_id = 2;
                    } else {
                        fake.attached = false;
                    }
                }
                async move { result }
            })
            .await
            .unwrap_err();
            assert_eq!(error.kind(), "zellij_pane_unreachable");
            assert_eq!(
                fake.borrow()
                    .calls
                    .iter()
                    .filter(|call| *call == "focus-next-pane")
                    .count(),
                1
            );
        }
    }

    #[tokio::test(start_paused = true)]
    async fn refuses_a_pane_that_has_gone_and_gives_up_on_a_client_that_never_moves() {
        let fake = std::cell::RefCell::new(FakeZellij::new(vec![vec![0, 1], vec![2]]));
        let error = focus_fake(&fake, "work", 9).await.unwrap_err();
        assert_eq!(error.kind(), "zellij_pane_gone");
        assert!(!fake
            .borrow()
            .calls
            .iter()
            .any(|call| call.starts_with("focus") || call.starts_with("go-to")));
        // No attached client reports a pane, so nothing can be focused: the call ends instead of cycling for ever.
        fake.borrow_mut().attached = false;
        let before = fake.borrow().calls.len();
        let error = focus_fake(&fake, "work", 2).await.unwrap_err();
        assert_eq!(error.kind(), "zellij_pane_unreachable");
        assert!(!fake.borrow().calls[before..]
            .iter()
            .any(|call| call.starts_with("focus-") || call.starts_with("go-to-")));
        assert!(
            fake.borrow().calls.len() < 80,
            "{}",
            fake.borrow().calls.len()
        );
        // A pane list that is not JSON is a protocol error, not a guess.
        let error = focus_pane("work", 1, |_| async { Ok("not json".to_owned()) })
            .await
            .unwrap_err();
        assert_eq!(error.kind(), "zellij_protocol");
    }
    #[test]
    fn reads_the_attached_clients_pane_and_takes_no_action_shape_from_the_client() {
        let listing = |row: &str| format!("CLIENT_ID  ZELLIJ_PANE_ID RUNNING_COMMAND\n{row}\n");
        assert_eq!(
            client_focus(&listing("1          terminal_12     N/A")),
            Some((1, 12))
        );
        for bad in [
            "",
            "CLIENT_ID  ZELLIJ_PANE_ID RUNNING_COMMAND\n",
            &listing("not-a-client terminal_12 N/A"),
            &listing("1  plugin_3  N/A"),
            &listing("1  terminal_x  N/A"),
            &listing("1  terminal_-1  N/A"),
        ] {
            assert_eq!(client_focus(bad), None, "{bad:?}");
        }
        // A pane number is an unsigned integer: a name, a negative or a plugin-style id never reaches the host.
        for bad in [
            r#"{"type":"focusPane","pane":-1}"#,
            r#"{"type":"focusPane","pane":"terminal_1;id"}"#,
            r#"{"type":"focusPane"}"#,
            r#"{"type":"focusPane","pane":1,"extra":true}"#,
        ] {
            assert!(serde_json::from_str::<ZellijAction>(bad).is_err(), "{bad}");
        }
        assert!(serde_json::from_str::<ZellijAction>(r#"{"type":"focusPane","pane":7}"#).is_ok());
    }
    /// A fresh 80x24 PTY and the Zellij command to run on it.
    #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
    fn zellij_client() -> (portable_pty::PtyPair, portable_pty::CommandBuilder) {
        let pty = portable_pty::native_pty_system()
            .openpty(portable_pty::PtySize {
                rows: 24,
                cols: 80,
                pixel_width: 0,
                pixel_height: 0,
            })
            .unwrap();
        (pty, portable_pty::CommandBuilder::new("zellij"))
    }
    /// A Zellij session and the client attached to it, torn down even when the test panics.
    #[cfg(unix)]
    struct Attached {
        home: std::path::PathBuf,
        name: String,
        client: Option<Box<dyn portable_pty::Child + Send + Sync>>,
        drain: Option<std::thread::JoinHandle<()>>,
    }
    #[cfg(unix)]
    impl Drop for Attached {
        fn drop(&mut self) {
            let _ = std::process::Command::new("zellij")
                .args(["kill-session", "--", &self.name])
                .env("XDG_RUNTIME_DIR", &self.home)
                .env("XDG_CACHE_HOME", &self.home)
                .env("XDG_CONFIG_HOME", &self.home)
                .env("TMPDIR", &self.home)
                .output();
            if let Some(client) = self.client.as_mut() {
                let _ = client.kill();
                let _ = client.wait();
            }
            if let Some(drain) = self.drain.take() {
                let _ = drain.join();
            }
        }
    }
    /// Retries `probe` for five seconds: Zellij applies actions asynchronously. On a timeout the panic carries `state`,
    /// the session as Zellij reports it then, because a hosted runner failure cannot be reproduced locally (#2252).
    #[cfg(unix)]
    async fn until<T, F: std::future::Future<Output = Option<T>>>(
        what: &str,
        state: impl FnOnce() -> String,
        mut probe: impl FnMut() -> F,
    ) -> T {
        for _ in 0..250 {
            if let Some(found) = probe().await {
                return found;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        panic!("Zellij never reached {what}; session state:\n{}", state());
    }
    /// The clients, tabs and panes Zellij reports for `session`, for a failure message.
    #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
    fn session_state(run: impl Fn(&[&str]) -> std::process::Output, session: &str) -> String {
        ["list-clients", "list-tabs --json", "list-panes --json"]
            .iter()
            .map(|query| {
                let mut args = vec!["--session", session, "action"];
                args.extend(query.split(' '));
                let output = run(&args);
                format!(
                    "{query} ({}): {}{}",
                    output.status,
                    String::from_utf8_lossy(&output.stdout),
                    String::from_utf8_lossy(&output.stderr)
                )
            })
            .collect::<Vec<_>>()
            .join("\n")
    }

    #[cfg(unix)]
    fn owned_zellij_log(home: &std::path::Path) -> std::io::Result<String> {
        use std::io::{Read, Seek, SeekFrom};

        const LIMIT: u64 = 8192;
        // Zellij 0.45.1 roots its normal client/server log in TMPDIR, beneath the real UID.
        let uid = unsafe { libc::getuid() };
        let mut file =
            std::fs::File::open(home.join(format!("zellij-{uid}/zellij-log/zellij.log")))?;
        file.seek(SeekFrom::Start(
            file.metadata()?.len().saturating_sub(LIMIT),
        ))?;
        let mut bytes = Vec::new();
        file.take(LIMIT).read_to_end(&mut bytes)?;
        Ok(String::from_utf8_lossy(&bytes).into_owned())
    }
    #[cfg(unix)]
    #[tokio::test]
    #[ignore = "requires zellij on PATH; runs an isolated temporary session"]
    async fn real_local_session_lists_zellij_sessions_and_switches_tabs() {
        use crate::host::tests::local::{lease, ok, Isolated};
        use crate::multiplexer::MultiplexerKind;
        use std::io::Read;
        use std::sync::{Arc, Mutex};
        use tauri::Manager;
        let home = Isolated::new();
        let tmp = home.path().to_str().unwrap();
        let path = std::env::var("PATH").unwrap();
        let (app, id) = home.session_with(&[("PATH", &path), ("TMPDIR", tmp)]).await;
        let command = || {
            let mut command = home.command("zellij");
            command.env("TMPDIR", tmp);
            command
        };
        let fixture_version = command().arg("--version").output().unwrap();
        assert!(fixture_version.status.success());
        let host = Host::resolve(&app.state(), &app.state(), &id, &lease())
            .await
            .unwrap();
        let host_version = host
            .run(&lease(), &Cmd::new(&[], &["zellij", "--version"]))
            .await
            .unwrap();
        assert_eq!(
            host_version.trim(),
            String::from_utf8_lossy(&fixture_version.stdout).trim(),
            "the real local host and owned Zellij display use the same executable version"
        );
        let name = format!("ls-{}", uuid::Uuid::new_v4().simple());
        let created = command()
            .args(["attach", "--create-background", &name])
            .output()
            .unwrap();
        assert!(created.status.success(), "{created:?}");
        let mut attached = Attached {
            home: home.path().to_path_buf(),
            name: name.clone(),
            client: None,
            drain: None,
        };
        let zellij = |args: &[&str]| command().args(args).output().unwrap();
        let state = || {
            let log = owned_zellij_log(home.path());
            let state = session_state(zellij, &name);
            match log {
                Ok(log) => format!("{state}\nOwned Zellij log tail:\n{log}"),
                Err(error) => format!("{state}\nOwned Zellij log unavailable: {error}"),
            }
        };
        let listed = until("a listed session", state, || async {
            let sessions = ok(crate::multiplexer::multiplexer_sessions(
                app.state(),
                app.state(),
                id.clone(),
                MultiplexerKind::Zellij,
                lease(),
            ))
            .await;
            serde_json::to_value(&sessions)
                .unwrap()
                .as_array()
                .unwrap()
                .iter()
                .any(|row| row["name"] == name)
                .then_some(())
        });
        listed.await;
        // The client gives the headless session focus state: only an attached client has an active tab.
        let (pty, mut builder) = zellij_client();
        builder.args(["attach", &name]);
        for (key, value) in command().get_envs() {
            match value {
                Some(value) => builder.env(key, value),
                None => builder.env_remove(key),
            }
        }
        let mut reader = pty.master.try_clone_reader().unwrap();
        let client = pty.slave.spawn_command(builder).unwrap();
        drop(pty.slave);
        let startup = Arc::new(Mutex::new(Vec::new()));
        let sample = startup.clone();
        let drain = std::thread::spawn(move || {
            let mut bytes = [0; 4096];
            while let Ok(count @ 1..) = reader.read(&mut bytes) {
                let mut sample = sample.lock().unwrap();
                let remaining = 4096 - sample.len();
                sample.extend_from_slice(&bytes[..count.min(remaining)]);
            }
        });
        attached.client = Some(client);
        attached.drain = Some(drain);
        // Zellij lists a session before its client has attached, and only an attached client has an active tab.
        until(
            "an attached client",
            || {
                let exit = attached.client.as_mut().unwrap().try_wait();
                let startup = String::from_utf8_lossy(&startup.lock().unwrap()).into_owned();
                format!(
                    "display client try_wait: {exit:?}; PTY startup: {startup:?}\n{}",
                    state()
                )
            },
            || async {
                let listing = String::from_utf8_lossy(
                    &zellij(&["--session", &name, "action", "list-clients"]).stdout,
                )
                .into_owned();
                (attached_clients(&listing).ok() == Some(1)).then_some(())
            },
        )
        .await;
        // A session that has not reported its tabs yet answers with an unreadable list.
        let tabs = || {
            let answer = Box::pin(zellij_tabs(
                app.state(),
                app.state(),
                id.clone(),
                name.clone(),
                lease(),
            ));
            async move { answer.await.ok().and_then(|tabs| tabs.into_inner().ok()) }
        };
        let act = |action| {
            ok(zellij_action(
                app.state(),
                app.state(),
                id.clone(),
                name.clone(),
                action,
                lease(),
            ))
        };
        let active = |position: u32, count: usize| {
            let tabs = &tabs;
            async move {
                let tabs = tabs().await?;
                (tabs.len() == count
                    && tabs
                        .iter()
                        .any(|tab| tab.active && tab.position == position))
                .then_some(tabs)
            }
        };
        until("the first tab", state, || async {
            tabs().await.filter(|tabs| {
                tabs.len() == 1 && tabs.iter().any(|tab| tab.active && tab.position == 0)
            })
        })
        .await;
        let literal = "literal 'quote' $(touch nope)";
        let directory = home.path().join("tab dir 'q'");
        std::fs::create_dir(&directory).unwrap();
        act(ZellijAction::NewTab {
            name: literal.into(),
            directory: directory.to_str().unwrap().into(),
        })
        .await;
        let tabs_now = until("the new tab", state, || active(1, 2)).await;
        assert_eq!(tabs_now[1].name, literal);
        assert!(!home.path().join("nope").exists());
        act(ZellijAction::GoToTab { index: 1 }).await;
        until("the first tab by number", state, || active(0, 2)).await;
        act(ZellijAction::NextTab).await;
        until("the next tab", state, || active(1, 2)).await;
        act(ZellijAction::PreviousTab).await;
        until("the previous tab", state, || active(0, 2)).await;
        if host_version.trim() == "zellij 0.46.1"
            && std::env::var_os("LAZYSH_TEST_BUNDLE_DIR").is_some()
        {
            let target = tabs_now[1].id.expect("the second tab has a stable id");
            let opened = zellij(&[
                "--session",
                &name,
                "action",
                "new-pane",
                "--",
                "sh",
                "-c",
                "sleep 120\n123 terminal_654 fixture-row-like",
            ]);
            assert!(opened.status.success(), "{opened:?}");
            until("the row-shaped command continuation", state, || async {
                let listing = zellij(&["--session", &name, "action", "list-clients"]);
                (attached_clients(&String::from_utf8_lossy(&listing.stdout)).ok() == Some(2))
                    .then_some(())
            })
            .await;
            let snapshot = ok(zellij_jump_tabs(
                app.state(),
                app.state(),
                id.clone(),
                name.clone(),
                lease(),
            ))
            .await;
            assert_eq!(snapshot.clients, 1);
            assert!(snapshot
                .tabs
                .iter()
                .any(|tab| tab.position == 0 && tab.active));
            act(ZellijAction::Jump { tab_id: target }).await;
            until("the guarded jump with a multiline command", state, || {
                active(1, 2)
            })
            .await;
        }
    }
    #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
    #[test]
    #[ignore = "requires zellij on PATH; runs an isolated temporary session"]
    fn real_zellij_lifecycle_and_actions() {
        use std::io::Read;
        use std::process::Command;
        let temp = tempfile::tempdir().unwrap();
        let name = format!("ls-{}", uuid::Uuid::new_v4().simple());
        let execute = |text: String| {
            Command::new("sh")
                .arg("-c")
                .arg(text)
                .env("XDG_RUNTIME_DIR", temp.path())
                .env("XDG_CACHE_HOME", temp.path())
                .env("XDG_CONFIG_HOME", temp.path())
                .env_remove("ZELLIJ")
                .env_remove("ZELLIJ_SESSION_NAME")
                .env("TERM", "xterm-256color")
                .output()
                .unwrap()
        };
        let run = |text: String| {
            let output = execute(text);
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
            String::from_utf8(output.stdout).unwrap()
        };
        // Shared, so a session the test renames is still the one torn down on a panic.
        struct Server(std::sync::Arc<std::sync::Mutex<String>>, std::path::PathBuf);
        impl Drop for Server {
            fn drop(&mut self) {
                let _ = Command::new("zellij")
                    .args(["delete-session", "--force", "--", &self.0.lock().unwrap()])
                    .env("XDG_RUNTIME_DIR", &self.1)
                    .env("XDG_CACHE_HOME", &self.1)
                    .env("XDG_CONFIG_HOME", &self.1)
                    .output();
            }
        }
        let live_name = std::sync::Arc::new(std::sync::Mutex::new(name.clone()));
        let server = Server(live_name.clone(), temp.path().to_path_buf());
        let layout = temp.path().join("test-layout.kdl");
        std::fs::write(&layout, "layout { pane; }\n").unwrap();
        let config = temp.path().join("config.kdl");
        std::fs::write(
            &config,
            "show_release_notes false\nshow_startup_tips false\n",
        )
        .unwrap();
        let (pty, mut builder) = zellij_client();
        builder.args([
            "--config",
            config.to_str().unwrap(),
            "--layout",
            layout.to_str().unwrap(),
            "attach",
            "--create",
            &name,
        ]);
        for key in ["XDG_RUNTIME_DIR", "XDG_CACHE_HOME", "XDG_CONFIG_HOME"] {
            builder.env(key, temp.path());
        }
        builder.env_remove("ZELLIJ");
        builder.env_remove("ZELLIJ_SESSION_NAME");
        builder.env("TERM", "xterm-256color");
        builder.env("SHELL", "/bin/sh");
        builder.cwd(temp.path());
        struct Client(
            Box<dyn portable_pty::Child + Send + Sync>,
            Option<std::thread::JoinHandle<()>>,
            Option<Server>,
        );
        impl Drop for Client {
            fn drop(&mut self) {
                // Tear down the server before joining its PTY drain, including on panic.
                drop(self.2.take());
                let _ = self.0.kill();
                let _ = self.0.wait();
                if let Some(drain) = self.1.take() {
                    let _ = drain.join();
                }
            }
        }
        let mut reader = pty.master.try_clone_reader().unwrap();
        let child = pty.slave.spawn_command(builder).unwrap();
        drop(pty.slave);
        let (rendered, first_render) = std::sync::mpsc::channel();
        let drain = std::thread::spawn(move || {
            // The client clears the screen only for the server's first render,
            // after the session exists. The search keeps a boundary-spanning tail.
            const CLEAR: &[u8] = b"\x1b[2J";
            let mut tail = Vec::new();
            let mut rendered = Some(rendered);
            let mut bytes = [0u8; 8192];
            while let Ok(count) = reader.read(&mut bytes) {
                if count == 0 {
                    break;
                }
                if rendered.is_some() {
                    tail.extend_from_slice(&bytes[..count]);
                    if tail.windows(CLEAR.len()).any(|window| window == CLEAR) {
                        let _ = rendered.take().unwrap().send(());
                    }
                    tail.drain(..tail.len().saturating_sub(CLEAR.len() - 1));
                }
            }
        });
        let _client = Client(child, Some(drain), Some(server));
        // Zellij 0.45.1 panics if a `list-sessions` probe disconnects from a
        // server that has not created its session yet, so probe only after the
        // attached client's first render.
        first_render
            .recv_timeout(std::time::Duration::from_secs(10))
            .expect("attached Zellij client renders its new session");
        let mut names = String::new();
        for _ in 0..100 {
            let output = execute("zellij list-sessions --short --no-formatting".into());
            names = String::from_utf8(output.stdout).unwrap();
            if names.lines().any(|line| line == name) {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        assert!(names.lines().any(|line| line == name), "{names:?}");
        // Zellij applies CLI actions asynchronously and lists a session before its
        // attached client reports tab state. Observe each state change within a
        // bounded deadline instead of reading it once.
        let wait = |description: &str,
                    probe: &dyn Fn() -> std::result::Result<u64, String>,
                    matches: &dyn Fn(u64) -> bool| {
            let mut last = String::new();
            for _ in 0..500 {
                match probe() {
                    Ok(value) if matches(value) => return value,
                    Ok(value) => last = format!("observed {value}"),
                    Err(error) => last = error,
                }
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            let state = session_state(|args| execute(format!("zellij {}", args.join(" "))), &name);
            panic!("Attached Zellij client did not reach {description}: {last}\nsession state:\n{state}");
        };
        let query = |subcommand: &str| -> std::result::Result<serde_json::Value, String> {
            let output = execute(format!(
                "zellij --session={} action {subcommand} --json",
                quote(&name)
            ));
            if !output.status.success() {
                return Err(String::from_utf8_lossy(&output.stderr).into_owned());
            }
            serde_json::from_slice(&output.stdout)
                .map_err(|error| format!("{error}: {}", String::from_utf8_lossy(&output.stdout)))
        };
        let active_tab = || {
            let tabs = query("list-tabs")?;
            tabs.as_array()
                .and_then(|tabs| tabs.iter().find(|tab| tab["active"] == true))
                .and_then(|tab| tab["position"].as_u64())
                .ok_or_else(|| format!("attached client has no active tab: {tabs}"))
        };
        // The session is listed before its client attaches, and only an attached client has an active tab.
        let attached = || {
            let output = execute(format!(
                "zellij --session={} action list-clients",
                quote(&name)
            ));
            attached_clients(&String::from_utf8_lossy(&output.stdout))
                .map(|count| count as u64)
                .map_err(|error| error.message().to_owned())
        };
        wait("an attached client", &attached, &|clients| clients == 1);
        wait("attached first tab", &active_tab, &|position| position == 0);
        let directory = temp.path().to_str().unwrap().to_owned();
        run(command(
            &name,
            &ZellijAction::NewTab {
                name: "literal'$(touch nope)".into(),
                directory: directory.clone(),
            },
        )
        .unwrap()
        .render());
        wait("new tab focus", &active_tab, &|position| position == 1);
        run(command(&name, &ZellijAction::GoToTab { index: 1 })
            .unwrap()
            .render());
        wait("first tab by index", &active_tab, &|position| position == 0);
        run(command(&name, &ZellijAction::NextTab).unwrap().render());
        wait("next tab", &active_tab, &|position| position == 1);
        run(command(&name, &ZellijAction::PreviousTab).unwrap().render());
        wait("previous tab", &active_tab, &|position| position == 0);
        let focused_pane = || {
            let panes = query("list-panes")?;
            panes
                .as_array()
                .and_then(|panes| {
                    panes.iter().find(|pane| {
                        pane["is_focused"] == true
                            && pane["is_plugin"] == false
                            && pane["tab_position"] == 0
                    })
                })
                .and_then(|pane| pane["id"].as_u64())
                .ok_or_else(|| format!("active tab has no focused terminal pane: {panes}"))
        };
        let first = wait("initial pane focus", &focused_pane, &|_| true);
        // Zellij ignores `--cwd` for a plain terminal pane, so a split in a chosen directory (one with a space, unlike
        // the session's own) is the case that must still start its shell there.
        let split_directory = temp.path().join("split directory");
        std::fs::create_dir(&split_directory).unwrap();
        let split_directory = std::fs::canonicalize(split_directory)
            .unwrap()
            .to_str()
            .unwrap()
            .to_owned();
        let pane_cwd = |id: u64| {
            let panes = query("list-panes")?;
            panes
                .as_array()
                .and_then(|panes| {
                    panes
                        .iter()
                        .find(|pane| pane["is_plugin"] == false && pane["id"] == id)
                })
                .map(|pane| pane["pane_cwd"].as_str().unwrap_or_default().to_owned())
                .ok_or_else(|| format!("no terminal pane {id}: {panes}"))
        };
        let in_directory =
            |id: u64, directory: &str| pane_cwd(id).map(|cwd| u64::from(cwd == directory));
        run(command(
            &name,
            &ZellijAction::NewPane {
                horizontal: true,
                directory: split_directory.clone(),
            },
        )
        .unwrap()
        .render());
        let second = wait("new pane focus", &focused_pane, &|id| id != first);
        wait(
            "split in the chosen directory",
            &|| in_directory(second, &split_directory),
            &|found| found == 1,
        );
        run(command(&name, &ZellijAction::NextPane).unwrap().render());
        wait("next pane focus", &focused_pane, &|id| id == first);
        run(command(&name, &ZellijAction::PreviousPane)
            .unwrap()
            .render());
        wait("previous pane focus", &focused_pane, &|id| id == second);
        // Layout actions, each read back from the panes the product parses. The panes sit side by side here, before the zoom.
        let (first_pane, second_pane) = (first as u32, second as u32);
        let read_panes = |session: &str| -> std::result::Result<Vec<ZellijPane>, String> {
            let output = execute(panes_command(session).unwrap().render());
            if !output.status.success() {
                return Err(String::from_utf8_lossy(&output.stderr).into_owned());
            }
            parse_panes(&String::from_utf8_lossy(&output.stdout))
                .map_err(|error| error.message().to_owned())
        };
        let columns = |id: u32| -> std::result::Result<u64, String> {
            read_panes(&name)?
                .iter()
                .find(|pane| pane.id == id)
                .map(|pane| u64::from(pane.columns))
                .ok_or_else(|| format!("pane {id} is not listed"))
        };
        let (left, right) = (
            wait("first pane geometry", &|| columns(first_pane), &|c| c > 0),
            wait("second pane geometry", &|| columns(second_pane), &|c| c > 0),
        );
        run(command(
            &name,
            &ZellijAction::RenamePane {
                target: first_pane,
                name: "-build';$(touch nope)".into(),
            },
        )
        .unwrap()
        .render());
        let titled = || {
            let panes = read_panes(&name)?;
            if !panes
                .iter()
                .any(|pane| pane.id == first_pane && pane.title == "-build';$(touch nope)")
            {
                return Ok(0);
            }
            // The successful rename snapshot must also prove that the second pane retained focus and its title.
            let focused: Vec<_> = panes
                .iter()
                .filter(|pane| pane.focused && [first_pane, second_pane].contains(&pane.id))
                .map(|pane| pane.id)
                .collect();
            assert_eq!(focused, [second_pane]);
            assert_ne!(
                panes
                    .iter()
                    .find(|pane| pane.id == second_pane)
                    .unwrap()
                    .title,
                "-build';$(touch nope)"
            );
            Ok(1)
        };
        wait("renamed pane by id", &titled, &|found| found == 1);
        // One step moves the divider toward the direction: the first pane widens by what the second loses.
        run(command(
            &name,
            &ZellijAction::ResizePane {
                target: first_pane,
                direction: ResizeDirection::Right,
                amount: 1,
            },
        )
        .unwrap()
        .render());
        let widened = wait("first pane widened", &|| columns(first_pane), &|c| c > left);
        assert_eq!(
            wait("second pane narrowed", &|| columns(second_pane), &|c| c
                < right),
            right - (widened - left)
        );
        // A notification names the pane by number; the attached client (not `list-panes`, which marks a pane focused for the command's own client too) must show it.
        let number = |id: u64| u32::try_from(id).unwrap();
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .build()
            .unwrap();
        let focus_by_number = |pane: u64| {
            runtime.block_on(focus_pane(&name, number(pane), |command| {
                let output = execute(command.render());
                async move {
                    if output.status.success() {
                        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
                    } else {
                        Err(SshError::new(
                            "zellij",
                            String::from_utf8_lossy(&output.stderr),
                        ))
                    }
                }
            }))
        };
        // The attached client reports its focused pane asynchronously after a focus action, so wait for the exact expected pane.
        let attached_pane = |expected: u64| {
            wait(
                "the attached client on the expected pane",
                &|| {
                    client_focus(&run(format!(
                        "zellij --session={} action list-clients",
                        quote(&name)
                    )))
                    .map(|(_, pane)| u64::from(pane))
                    .ok_or_else(|| "no focused pane reported".to_string())
                },
                &|pane| pane == expected,
            )
        };
        focus_by_number(first).unwrap();
        assert_eq!(attached_pane(first), first);
        // A pane that has gone changes nothing.
        assert_eq!(
            focus_by_number(9999).unwrap_err().kind(),
            "zellij_pane_gone"
        );
        assert_eq!(attached_pane(first), first);
        focus_by_number(second).unwrap();
        assert_eq!(attached_pane(second), second);
        run(command(&name, &ZellijAction::ZoomPane).unwrap().render());
        let listed_tabs = || {
            let tabs = run(format!(
                "zellij --session={} action list-tabs --json",
                quote(&name)
            ));
            // The strip's reader accepts the real response; a successful parse is needed for the assertions.
            let listed = parse_tabs(&tabs).map_err(|error| error.message().to_owned())?;
            assert!(tabs.contains("literal'$(touch nope)"));
            assert_eq!(
                listed
                    .iter()
                    .map(|tab| (tab.position, tab.active))
                    .collect::<Vec<_>>(),
                vec![(0, true), (1, false)]
            );
            assert_eq!(listed[1].name, "literal'$(touch nope)");
            // The stable ids are the ones rename and close address.
            assert_ne!(listed[0].id, listed[1].id);
            Ok(u64::from(
                listed[1].id.expect("Zellij lists a stable tab_id"),
            ))
        };
        let second = u32::try_from(wait("readable tab strip", &listed_tabs, &|_| true)).unwrap();
        run(command(
            &name,
            &ZellijAction::RenameTab {
                id: second,
                name: "-renamed';$(touch nope)".into(),
            },
        )
        .unwrap()
        .render());
        let renamed_second = || {
            let tabs = query("list-tabs")?;
            Ok(u64::from(tabs.as_array().is_some_and(|tabs| {
                tabs.iter()
                    .any(|tab| tab["tab_id"] == second && tab["name"] == "-renamed';$(touch nope)")
            })))
        };
        wait("renamed tab by id", &renamed_second, &|found| found == 1);
        // Rename and close act on the tab they name, not the focused one: the first tab is still active.
        assert_eq!(wait("first tab still focused", &active_tab, &|_| true), 0);
        // A pane in another tab is focused too: its tab comes forward with it.
        let other_tab_target = || {
            let panes = query("list-panes")?;
            Ok(panes
                .as_array()
                .and_then(|panes| {
                    panes.iter().find(|pane| {
                        pane["is_plugin"] == false
                            && pane["tab_position"] == 1
                            && pane["is_suppressed"] != true
                    })
                })
                .and_then(|pane| pane["id"].as_u64())
                .expect("the second tab has a terminal pane"))
        };
        let other_tab_pane = wait("other tab target", &other_tab_target, &|_| true);
        focus_by_number(other_tab_pane).unwrap();
        assert_eq!(attached_pane(other_tab_pane), other_tab_pane);
        assert_eq!(wait("focus in another tab", &active_tab, &|_| true), 1);
        focus_by_number(first).unwrap();
        assert_eq!(attached_pane(first), first);
        assert_eq!(
            wait("focus back in the first tab", &active_tab, &|_| true),
            0
        );
        run(command(&name, &ZellijAction::CloseTab { id: second })
            .unwrap()
            .render());
        let tab_count = || {
            Ok(query("list-tabs")?
                .as_array()
                .map_or(0, |tabs| tabs.len() as u64))
        };
        wait("closed tab by id", &tab_count, &|count| count == 1);
        assert_eq!(wait("first tab kept", &active_tab, &|_| true), 0);
        // The tab is gone: Zellij ignores its stable id (it never falls back to a position), so the remaining tab is untouched.
        execute(
            command(&name, &ZellijAction::CloseTab { id: second })
                .unwrap()
                .render(),
        );
        std::thread::sleep(std::time::Duration::from_millis(300));
        let remaining_tab = || {
            let tabs = query("list-tabs")?;
            let tabs = tabs.as_array().expect("readable tab list");
            assert_eq!(tabs.len(), 1);
            assert_eq!(tabs[0]["active"], true);
            assert_eq!(tabs[0]["position"].as_u64(), Some(0));
            Ok(1)
        };
        wait("remaining active tab after no-op", &remaining_tab, &|_| {
            true
        });
        assert!(!temp.path().join("nope").exists());
        // History: the focused pane's scrollback comes from Zellij, so line 1 survives 5000 lines.
        for input in ["write-chars 'seq 1 5000'", "write 10"] {
            run(format!("zellij --session={} action {input}", quote(&name)));
        }
        let history = crate::multiplexer_history::read_numbered_5000(
            || run(history_command(&name).unwrap()),
            None,
        );
        assert!(!history.truncated);
        assert!(history.text.lines().any(|line| line == "1"));
        // Close the second pane by its number: the first stays, with the name it was given.
        run(command(
            &name,
            &ZellijAction::ClosePane {
                target: second_pane,
            },
        )
        .unwrap()
        .render());
        let remaining = || {
            let panes = read_panes(&name)?;
            Ok(
                if panes.len() == 1
                    && panes[0].id == first_pane
                    && panes[0].title == "-build';$(touch nope)"
                {
                    1
                } else {
                    0
                },
            )
        };
        wait("closed pane by number", &remaining, &|found| found == 1);
        // The default `.` adds no directory and no command: Zellij opens a plain pane in the session's directory, not
        // in the focused pane's (the split directory here).
        run(command(
            &name,
            &ZellijAction::NewPane {
                horizontal: false,
                directory: ".".into(),
            },
        )
        .unwrap()
        .render());
        let third = wait("default split focus", &focused_pane, &|id| {
            id != first && id != u64::from(second)
        });
        let session_directory = std::fs::canonicalize(temp.path())
            .unwrap()
            .to_str()
            .unwrap()
            .to_owned();
        wait(
            "default split in the session's directory",
            &|| in_directory(third, &session_directory),
            &|found| found == 1,
        );
        run(command(
            &name,
            &ZellijAction::ClosePane {
                target: third as u32,
            },
        )
        .unwrap()
        .render());
        wait("default split closed", &remaining, &|found| found == 1);
        // A pane that is gone is not guessed at: closing its number again leaves the other pane alone.
        execute(
            command(
                &name,
                &ZellijAction::ClosePane {
                    target: second_pane,
                },
            )
            .unwrap()
            .render(),
        );
        std::thread::sleep(std::time::Duration::from_millis(300));
        assert_eq!(
            wait("readable pane count after no-op", &remaining, &|_| true),
            1
        );
        assert!(!temp.path().join("nope").exists());
        // Rename the session, then close it, each read back from the session list the product parses.
        let sessions = |session_list: &str| -> Vec<String> {
            crate::multiplexer::persistent_sessions(
                crate::multiplexer::MultiplexerKind::Zellij,
                session_list,
            )
            .map(|sessions| {
                serde_json::to_value(sessions)
                    .unwrap()
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|session| session["name"].as_str().unwrap().to_owned())
                    .collect()
            })
            .unwrap()
        };
        let list = || {
            let output = execute("zellij list-sessions --short --no-formatting".into());
            // With no session left Zellij prints that none is active and exits with a failure: an empty list, not an error.
            let stderr = String::from_utf8_lossy(&output.stderr);
            assert!(
                output.status.success() || stderr.contains("No active zellij sessions found"),
                "{stderr}"
            );
            sessions(&String::from_utf8_lossy(&output.stdout))
        };
        let renamed = "-renamed session';$(touch nope)";
        run(command(
            &name,
            &ZellijAction::RenameSession {
                name: renamed.into(),
            },
        )
        .unwrap()
        .render());
        *live_name.lock().unwrap() = renamed.into();
        let mut names = Vec::new();
        for _ in 0..250 {
            names = list();
            if names.iter().any(|session| session == renamed) {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        assert!(names.iter().any(|session| session == renamed), "{names:?}");
        assert!(!names.contains(&name), "{names:?}");
        // The renamed session answers to its new name, and the old one is refused.
        assert_eq!(
            wait(
                "renamed session pane count",
                &|| Ok(read_panes(renamed)?.len() as u64),
                &|_| true
            ),
            1
        );
        assert!(read_panes(&name).is_err());
        run(command(renamed, &ZellijAction::CloseSession)
            .unwrap()
            .render());
        let mut names = vec![renamed.to_owned()];
        for _ in 0..250 {
            names = list();
            if !names.iter().any(|session| session == renamed) {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        assert!(!names.iter().any(|session| session == renamed), "{names:?}");
        assert!(!temp.path().join("nope").exists());
    }
}
