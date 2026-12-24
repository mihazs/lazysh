//! Zellij: the validated `zellij action` command lines and the parsers for what `list-tabs`, `list-panes` and `list-clients`
//! print, as pure functions over strings.
use lazysh_host_base::{Cmd, Result, SshError};
use serde::{Deserialize, Serialize};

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
    /// By the terminal pane's number from `list-panes` (`--pane-id terminal_N`), never the focused pane: Zellij ignores the number of a pane that went since the list was read.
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
pub const MAX_RESIZE_STEPS: u32 = 50;
pub fn text(value: &str, max: usize) -> Result<String> {
    crate::tmux::validate_text(value, max, "Invalid Zellij name or path")?;
    Ok(value.to_owned())
}
pub const SPLIT_SHELL: &str = r#"exec "${SHELL:-sh}""#;
pub fn pane_id(target: u32) -> String {
    format!("terminal_{target}")
}
/// `zellij --session=<name> action <args>` as argv; names and paths stay single words.
pub fn session_command(session: &str, args: Vec<String>) -> Result<Cmd> {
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
/// One host call for the Zellij server processes and the clients of session `$1`. It fails when a server started or
/// ended during the read. `[z]` keeps the script's own process line out of the match.
const DISPLAY_PANE: &str = r#"servers() { LC_ALL=C TZ=UTC0 ps -A -ww -o pid= -o lstart= -o args= | grep '[z]ellij --server /'; }
before=$(servers)
clients=$(zellij "--session=$1" action list-clients) || exit 1
[ "$before" = "$(servers)" ] || exit 1
printf '%s\n\n%s\n' "$before" "$clients""#;

pub fn display_pane_command(session: &str) -> Result<Cmd> {
    Ok(Cmd::new(
        &[],
        &["sh", "-c", DISPLAY_PANE, "sh", &text(session, 200)?],
    ))
}

/// The terminal pane this terminal shows, under the Zellij server processes it was read among. Zellij numbers panes
/// from 0 again in a session recreated under the same name, so only the two together name a pane.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct DisplayPane {
    pub generation: String,
    pub pane: u32,
}

/// Reads the output of `display_pane_command`: none unless one client is attached, on a terminal pane (a plugin pane is
/// none), and a server process is listed.
/// The generation is every server's process id and start time: Zellij 0.46 names a server's socket by a random id, so
/// its arguments do not say which session it serves. A recreated session always changes it; another session starting or
/// ending changes it too, which only re-reads a binding.
/// shortcut: two sessions that swap names by renaming change no process; upgrade when Zellij reports its server.
pub fn display_pane(output: &str) -> Option<DisplayPane> {
    let (servers, clients) = output.split_once("\n\n")?;
    // The process id and the five words of its start time.
    let generation = servers
        .lines()
        .flat_map(|line| line.split_whitespace().take(6))
        .collect::<Vec<_>>()
        .join(" ");
    if generation.is_empty() || attached_clients(clients).ok()? != 1 {
        return None;
    }
    Some(DisplayPane {
        generation,
        pane: client_focus(clients)?.1,
    })
}

pub fn command(session: &str, action: &ZellijAction) -> Result<Cmd> {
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
pub fn history_command(session: &str) -> Result<String> {
    Ok(session_command(session, vec!["dump-screen".into(), "--full".into()])?.render())
}
/// One tab of a session as `zellij action list-tabs --json` reports it. `id` is the stable `tab_id` that close and rename address; a Zellij that does not report one leaves it out and the tab can still be selected.
#[derive(Debug, PartialEq, Serialize)]
pub struct ZellijTab {
    pub position: u32,
    pub name: String,
    pub active: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<u32>,
}
pub const MAX_TABS: usize = 1000;
pub fn tabs_command(session: &str) -> Result<Cmd> {
    session_command(session, vec!["list-tabs".into(), "--json".into()])
}
pub fn parse_tabs(output: &str) -> Result<Vec<ZellijTab>> {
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
    pub id: u32,
    pub title: String,
    pub command: String,
    pub tab: String,
    pub focused: bool,
    pub columns: u32,
    pub rows: u32,
}
pub const MAX_PANES: usize = 5000;
pub fn panes_command(session: &str) -> Result<Cmd> {
    session_command(
        session,
        vec!["list-panes".into(), "--json".into(), "--all".into()],
    )
}
pub fn parse_panes(output: &str) -> Result<Vec<ZellijPane>> {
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

/// The clients attached to the session: the rows of `list-clients` below its header.
pub fn attached_clients(listing: &str) -> Result<usize> {
    let unreadable = || {
        SshError::new(
            "zellij_protocol",
            "Zellij returned an unreadable client list",
        )
    };
    // Zellij prints at least the header, even with no client, so no output is not a garbled listing (#3204).
    if listing.trim().is_empty() {
        return Err(SshError::new(
            "zellij_protocol",
            "Zellij returned an empty client list",
        ));
    }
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
        // never lower it: text that looks like a row refuses the jump or is settled by one of the two reads below.
    }
    Ok(count)
}

/// The client count when a command's later line looks like a row: a row prints its pane's command exactly as
/// `list-panes --json --all` reports it, so that text is consumed whole. `None` when a line is left unaccounted for.
pub fn attached_clients_by_command(listing: &str, panes: &str) -> Option<usize> {
    let panes: Vec<serde_json::Value> = serde_json::from_str(panes).ok()?;
    let mut rest = listing.split_once('\n')?.1.trim_start();
    let mut count = 0;
    while !rest.is_empty() {
        let (client, after) = rest.split_once(' ')?;
        client.parse::<u32>().ok()?;
        let (pane, after) = after.trim_start_matches(' ').split_once(' ')?;
        let (kind, id) = pane.split_once('_')?;
        let plugin = match kind {
            "terminal" => false,
            "plugin" => true,
            _ => return None,
        };
        let id: u32 = id.parse().ok()?;
        let after = after.trim_start_matches(' ');
        let command = panes
            .iter()
            .find(|row| row["id"] == id && row["is_plugin"] == plugin)
            .and_then(|row| row["pane_command"].as_str())
            .map(str::trim_end)
            .filter(|command| after.starts_with(command));
        let (tail, next) = after[command.map_or(0, str::len)..]
            .split_once('\n')
            .unwrap_or((&after[command.map_or(0, str::len)..], ""));
        // A row that shows something else (such as `N/A`) is one line; a consumed command must end its line.
        if command.is_some_and(|command| !command.is_empty()) && !tail.trim().is_empty() {
            return None;
        }
        count += 1;
        rest = next.trim_start();
    }
    Some(count)
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JumpClients {
    pub clients: usize,
    pub current_tab: Option<u32>,
    /// The terminal pane focused by the one attached client, read from `list-clients`; the companion's snapshot has none.
    #[serde(default)]
    pub pane: Option<u32>,
}

/// What Jump To shows: the tabs and how many clients are attached. Zellij cannot address a client from the command
/// line, so with more than one the current tab of this terminal is unknown and a jump could move another client (#2046).
#[derive(Debug, Serialize)]
pub struct ZellijJumpTabs {
    pub tabs: Vec<ZellijTab>,
    pub clients: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pane: Option<u32>,
}
pub fn jump_snapshot(mut tabs: Vec<ZellijTab>, attached: JumpClients) -> Result<ZellijJumpTabs> {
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
        pane: attached.pane,
    })
}

/// The client and its focused terminal pane from the first row of `list-clients`.
pub fn client_focus(listing: &str) -> Option<(u32, u32)> {
    let mut row = listing.lines().nth(1)?.split_whitespace();
    let client = row.next()?.parse().ok()?;
    let pane = row.next()?.strip_prefix("terminal_")?.parse().ok()?;
    Some((client, pane))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn names_a_display_pane_only_for_one_client_under_the_server_processes() {
        let server = |pid: u32| {
            format!("  {pid} Thu Dec 24 02:00:54 2026 /usr/bin/zellij --server /run/zellij/contract_version_1/b83e97b086b5")
        };
        let output = |servers: &[String], rows: &str| {
            format!(
                "{}\n\nCLIENT_ID ZELLIJ_PANE_ID RUNNING_COMMAND\n{rows}",
                servers.join("\n")
            )
        };
        let (one, row) = ([server(41)], "1 terminal_3 claude\n");
        assert_eq!(
            display_pane(&output(&one, row)),
            Some(DisplayPane {
                generation: "41 Thu Dec 24 02:00:54 2026".into(),
                pane: 3
            })
        );
        let generation =
            |servers: &[String]| display_pane(&output(servers, row)).unwrap().generation;
        assert_ne!(generation(&one), generation(&[server(97)]));
        assert_ne!(generation(&one), generation(&[server(41), server(97)]));
        for rows in [
            "",
            "1 plugin_0 zellij:strider\n",
            "1 terminal_3 sh\n2 terminal_3 sh\n",
        ] {
            assert_eq!(display_pane(&output(&one, rows)), None, "{rows}");
        }
        assert_eq!(display_pane(&output(&[], row)), None);
        assert_eq!(display_pane("unreadable"), None);
    }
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
    #[test]
    fn a_pane_command_tells_its_row_shaped_line_from_a_second_client() {
        // Captured from stock Zellij 0.45.1 and 0.46.0: one and two displays, the pane's script holding a row-shaped line.
        let script = "bash -c echo one\n1         terminal_0     fake row\n\n  indented  two  \n\ttab\nsleep 300; :";
        let panes = serde_json::json!([
            {"id": 0, "is_plugin": false, "pane_command": "/bin/sh"},
            {"id": 0, "is_plugin": true},
            {"id": 1, "is_plugin": false, "pane_command": script},
        ])
        .to_string();
        let one = format!(
            "CLIENT_ID ZELLIJ_PANE_ID RUNNING_COMMAND\n1         terminal_1     {script}\n"
        );
        let two = format!("{one}2         terminal_0     N/A            \n");
        assert_eq!(attached_clients(&one).unwrap(), 2);
        assert_eq!(attached_clients_by_command(&one, &panes), Some(1));
        assert_eq!(attached_clients_by_command(&two, &panes), Some(2));
        let both = format!("{one}2         terminal_1     {script}\n");
        assert_eq!(attached_clients_by_command(&both, &panes), Some(2));
        // A real row after a command is never swallowed, and nothing unexplained is skipped.
        let real = one.replace(
            "sleep 300; :",
            "sleep 300; :\n2         terminal_0     /bin/sh",
        );
        assert_eq!(attached_clients_by_command(&real, &panes), Some(2));
        let changed = one.replace("sleep 300; :", "sleep 301; :");
        assert_eq!(attached_clients_by_command(&changed, &panes), None);
        let longer = one.replace("sleep 300; :", "sleep 300; : extra");
        assert_eq!(attached_clients_by_command(&longer, &panes), None);
        assert_eq!(attached_clients_by_command(&one, "not json"), None);
    }
    #[test]
    fn an_empty_reply_is_reported_apart_from_an_unreadable_listing() {
        let message = |listing| attached_clients(listing).unwrap_err().message;
        for empty in ["", " \n"] {
            assert_eq!(message(empty), "Zellij returned an empty client list");
        }
        assert_eq!(
            message("not a header\n"),
            "Zellij returned an unreadable client list"
        );
    }
    #[test]
    fn the_verified_current_tab_must_still_exist_in_the_tab_list() {
        let tabs = || {
            parse_tabs(r#"[{"tab_id":1,"position":0,"name":"Old","active":true},{"tab_id":2,"position":1,"name":"Current","active":false}]"#).unwrap()
        };
        let attached = |id| JumpClients {
            pane: None,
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
}
