//! The tmux-family protocol the client speaks: tool discovery output, the pane tree, validated action command lines and the
//! server-identity fence, all as pure functions over strings. No I/O, Tauri or SSH stack.
use lazysh_host_base::{quote, Cmd, Result, SshError};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum MultiplexerKind {
    Tmux,
    Rmux,
    Herdr,
    Zellij,
    /// Experimental: one terminal block of a running Rex server, through `lazysh-agent rex` over SSH.
    Rex,
}
impl MultiplexerKind {
    /// tmux and rmux share one command stack: attach, tree, actions and `-L` labels.
    pub fn binary(self) -> Option<crate::tmux_server::Binary> {
        match self {
            Self::Tmux => Some(crate::tmux_server::Binary::Tmux),
            Self::Rmux => Some(crate::tmux_server::Binary::Rmux),
            Self::Herdr | Self::Zellij | Self::Rex => None,
        }
    }
    pub fn is_tmux_family(self) -> bool {
        self.binary().is_some()
    }
}

/// One tmux argument word. tmux parses a trailing semicolon again after the shell, or the
/// process launcher, has split argv.
pub fn tmux_word(value: &str) -> String {
    match value.strip_suffix(';') {
        Some(prefix) => format!("{prefix}\\;"),
        None => value.to_owned(),
    }
}
pub fn tmux_arg(value: &str) -> String {
    quote(&tmux_word(value))
}

/// The server-scoped user option that names one tmux server instance. tmux reuses `$0` and `%0` after a server restart,
/// so a close, rename or resize carries the token its confirmation was read under and tmux itself refuses it on a
/// replacement server (#2044). The token is random per read and set only when unset (`set-option -o`), so concurrent
/// reads converge and a replacement server, which never saw it, differs.
pub const SERVER_TOKEN: &str = "@lazysh_server";
pub fn server_token(value: &str) -> Result<&str> {
    if value.len() == 32
        && value
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
    {
        Ok(value)
    } else {
        Err(SshError::new(
            "invalid_target",
            "Invalid tmux server identity",
        ))
    }
}

/// One tmux command string, the words quoted for the server's own parser (single quotes, `#` doubled for tmux's formats;
/// rmux keeps a name as typed).
pub fn tmux_command_string(binary: crate::tmux_server::Binary, words: &[&str]) -> String {
    words
        .iter()
        .map(|word| format!("'{}'", binary.literal_name(word).replace('\'', "'\\''")))
        .collect::<Vec<_>>()
        .join(" ")
}
/// Runs `inner` only on the tmux server that carries `token`; on any other it fails with "can't find pane" and does
/// nothing. The check and the command are one tmux invocation, so a server replaced in between cannot be targeted.
pub fn fenced(
    binary: crate::tmux_server::Binary,
    token: &str,
    inner: &[&str],
) -> Result<Vec<String>> {
    server_token(token)?;
    Ok(vec![
        "if-shell".into(),
        "-F".into(),
        format!("#{{==:#{{{SERVER_TOKEN}}},{token}}}"),
        tmux_command_string(binary, inner),
        "select-pane -t '%lazysh-stale-server'".into(),
    ])
}

pub const PANE_FORMAT: &str = "#{session_id}\t#{session_name}\t#{window_id}\t#{window_index}\t#{window_name}\t#{window_active}\t#{pane_id}\t#{pane_index}\t#{pane_active}\t#{pane_current_command}\t#{pane_current_path}\t#{@lazysh_server}\t#{pane_width}\t#{pane_height}\t#{pane_title}";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MultiplexerTree {
    pub tmux_available: bool,
    pub herdr_available: bool,
    pub zellij_available: bool,
    pub rmux_available: bool,
    pub tools: Vec<Tool>,
    /// The identity of the tmux server these rows came from (see `SERVER_TOKEN`); destructive actions carry it back.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub server_token: Option<String>,
    pub sessions: Vec<MuxSession>,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Support {
    Full,
    Degraded,
    /// Present but not admitted; `Tool::reason` says why.
    Unsupported,
}
#[derive(Debug, Serialize)]
pub struct Tool {
    pub kind: MultiplexerKind,
    pub version: Option<String>,
    /// Herdr's `herdr api schema` version when the host printed one.
    #[serde(rename = "schemaVersion", skip_serializing_if = "Option::is_none")]
    pub schema_version: Option<u32>,
    pub support: Support,
    pub missing: &'static [&'static str],
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<&'static str>,
}
/// What `rmux capabilities --json` prints about the installed binary; the daemon is never asked.
#[derive(Deserialize)]
pub struct RmuxCapabilities {
    version: String,
    binary_contract_version: u32,
    wire_version: u32,
    public_contract: Vec<String>,
    control_mode: RmuxControlMode,
}
#[derive(Deserialize)]
pub struct RmuxControlMode {
    entrypoint: String,
}
// shortcut: rmux stays Limited until its Jump To control client and confirmed input are verified on a real rmux (#1675).
pub const RMUX_MISSING: &[&str] = &["jump", "confirmedInput"];
// `capture-pane -p -J -S -N` is verified only on the tested 0.10.0.
pub const RMUX_MISSING_HISTORY: &[&str] = &["jump", "confirmedInput", "history"];

pub fn rmux_capabilities(capabilities: &str) -> Option<RmuxCapabilities> {
    serde_json::from_str::<RmuxCapabilities>(capabilities)
        .ok()
        .filter(|rmux| {
            rmux.binary_contract_version == 1
                && rmux
                    .public_contract
                    .iter()
                    .any(|contract| contract == "control-mode")
                && rmux.control_mode.entrypoint == "rmux -C"
                && matches!(rmux.wire_version, 8 | 9)
        })
}

// shortcut: qualify the SSH display format on each new RMUX version before admitting it.
pub fn rmux_has_verified_control(capabilities: &str) -> bool {
    rmux_capabilities(capabilities)
        .is_some_and(|rmux| rmux.version == "0.11.0" && rmux.wire_version == 9)
}

/// The daemon is stale when it refuses the client's wire protocol. Restarting it loads the new protocol.
pub fn rmux_tool(capabilities: &str, daemon: &str) -> Tool {
    let unsupported = |version: Option<String>, reason| Tool {
        kind: MultiplexerKind::Rmux,
        version,
        schema_version: None,
        support: Support::Unsupported,
        missing: &[],
        reason: Some(reason),
    };
    let Some(rmux) = rmux_capabilities(capabilities) else {
        return unsupported(None, "capabilities");
    };
    let version = Some(rmux.version)
        .filter(|v| !v.is_empty() && v.len() <= 64 && !v.chars().any(char::is_control));
    if daemon == "stale" {
        return unsupported(version, "daemonWire");
    }
    let missing = if version.as_deref() == Some("0.10.0") {
        RMUX_MISSING
    } else {
        RMUX_MISSING_HISTORY
    };
    Tool {
        kind: MultiplexerKind::Rmux,
        version,
        schema_version: None,
        support: Support::Degraded,
        missing,
        reason: None,
    }
}

pub fn numbers(value: &str) -> Option<Vec<u32>> {
    value.split('.').map(|part| part.parse().ok()).collect()
}
/// The one table from `(kind, version line)` to support; untested versions stay degraded.
/// Herdr's line carries the host's `herdr api schema` version after a tab; a readable
/// version other than 1 degrades it, an unreadable one keeps the version verdict.
pub fn tool(kind: MultiplexerKind, line: &str) -> Tool {
    if matches!(kind, MultiplexerKind::Rmux) {
        let (capabilities, daemon) = line.rsplit_once('\t').unwrap_or((line, "ok"));
        return rmux_tool(capabilities, daemon);
    }
    let (line, schema_version) = match (kind, line.rsplit_once('\t')) {
        (MultiplexerKind::Herdr, Some((line, schema))) => (line, schema.parse().ok()),
        _ => (line, None),
    };
    let name = match kind {
        MultiplexerKind::Rmux | MultiplexerKind::Rex => unreachable!("not discovered this way"),
        MultiplexerKind::Tmux => "tmux",
        MultiplexerKind::Zellij => "zellij",
        MultiplexerKind::Herdr => "herdr",
    };
    let version = line.trim().strip_prefix(name).map(str::trim);
    let missing: &'static [&'static str] = match kind {
        MultiplexerKind::Rmux | MultiplexerKind::Rex => unreachable!("not discovered this way"),
        MultiplexerKind::Tmux => &["jump", "confirmedInput"],
        // Input to one named pane (`--pane-id`) and the JSON pane list are verified on 0.45.1, 0.46.1 and 0.46.2.
        // 0.46.0 resolves an ended session name to a running longer one, so it stays refused.
        MultiplexerKind::Zellij if matches!(version, Some("0.46.1" | "0.46.2")) => {
            &["rename", "close", "resize", "launch"]
        }
        // `dump-screen --path` (stdout when omitted) exists from 0.45; older Zellij takes a positional path.
        MultiplexerKind::Zellij
            if version
                .and_then(numbers)
                .is_some_and(|v| v.as_slice() >= [0, 45].as_slice()) =>
        {
            &[
                "tree",
                "rename",
                "close",
                "resize",
                "launch",
                "confirmedInput",
            ]
        }
        MultiplexerKind::Zellij => &[
            "tree",
            "rename",
            "close",
            "resize",
            "launch",
            "confirmedInput",
            "history",
        ],
        MultiplexerKind::Herdr => &[
            "create",
            "launch",
            "rename",
            "confirmedInput",
            "restore",
            "history",
        ],
    };
    let full = version.is_some_and(|version| match kind {
        MultiplexerKind::Rmux | MultiplexerKind::Rex => unreachable!("not discovered this way"),
        // `next-3.6` is a tmux development build; a letter suffix is a patch release.
        MultiplexerKind::Tmux => numbers(
            version
                .strip_prefix("next-")
                .unwrap_or(version)
                .trim_end_matches(|c: char| c.is_ascii_lowercase()),
        )
        .is_some_and(|v| v.len() == 2 && (v[0], v[1]) >= (3, 4)),
        MultiplexerKind::Zellij => numbers(version).is_some_and(|v| v == [0, 45, 1]),
        MultiplexerKind::Herdr => {
            numbers(version)
                .is_some_and(|v| v.len() == 3 && v[..2] == [0, 9] && (3..=5).contains(&v[2]))
                && schema_version.is_none_or(|schema| schema == 1)
        }
    });
    Tool {
        kind,
        schema_version,
        version: version
            .filter(|v| !v.is_empty() && v.len() <= 64 && !v.chars().any(char::is_control))
            .map(str::to_owned),
        support: if full {
            Support::Full
        } else {
            Support::Degraded
        },
        missing: if full { &[] } else { missing },
        reason: None,
    }
}
// A Windows OpenSSH login shell (PowerShell or cmd) cannot parse a POSIX command line: multiplexer discovery,
// listener discovery and repository review all report it as `unsupported_host_shell`.
pub fn host_shell(error: SshError) -> SshError {
    let message = error.message();
    if error.kind() == "remote_command_failed"
        && [
            "ParserError",
            "Missing '(' after 'if'",
            "is not recognized as",
            "was unexpected at this time",
        ]
        .iter()
        .any(|marker| message.contains(marker))
    {
        SshError::new(
            "unsupported_host_shell",
            "This host's login shell is not POSIX sh (for example PowerShell or cmd), so lazysh cannot run its POSIX commands there (multiplexers, port discovery and repository review)",
        )
    } else {
        error
    }
}
#[derive(Debug, Serialize)]
pub struct MuxSession {
    pub id: String,
    pub name: String,
    pub windows: Vec<MuxWindow>,
}
#[derive(Debug, Serialize)]
pub struct MuxWindow {
    pub id: String,
    pub index: u32,
    pub name: String,
    pub active: bool,
    pub panes: Vec<MuxPane>,
}
#[derive(Debug, Serialize)]
pub struct MuxPane {
    pub id: String,
    pub index: u32,
    pub active: bool,
    pub command: String,
    pub path: String,
    pub width: u32,
    pub height: u32,
    pub title: String,
}

pub fn id(value: &str, prefix: char) -> Result<()> {
    if !value.starts_with(prefix)
        || value.len() < 2
        || !value[1..].bytes().all(|b| b.is_ascii_digit())
        || value.len() > 20
    {
        return Err(SshError::new(
            "invalid_target",
            "Invalid multiplexer target",
        ));
    }
    Ok(())
}
pub fn validate_text(value: &str, max: usize, message: &str) -> Result<()> {
    if value.is_empty() || value.len() > max || value.chars().any(char::is_control) {
        return Err(SshError::new("invalid_target", message));
    }
    Ok(())
}
pub fn text(value: &str, max: usize) -> Result<()> {
    validate_text(value, max, "Enter nonempty text without control characters")
}

pub fn name(value: &str) -> Result<()> {
    text(value, 200)?;
    if value.contains([':', '.']) {
        return Err(SshError::new(
            "invalid_target",
            "tmux session names cannot contain colons or periods",
        ));
    }
    Ok(())
}

// Version commands only print; none of them starts a server.
// `herdr api schema` prints the installed binary's embedded schema; it never contacts or starts a server.
pub fn probe(tool: &str, version: &str, schema: &str) -> String {
    let (field, value) = if schema.is_empty() {
        ("", String::new())
    } else {
        (
            "\\t%s",
            format!(
                " \"$({tool} {schema} 2>/dev/null | sed -n 's/^schema_version: //p' | head -n 1)\""
            ),
        )
    };
    format!("if command -v {tool} >/dev/null 2>&1; then printf '{tool}\\t1\\t%s{field}\\n' \"$({tool} {version} 2>/dev/null | head -n 1)\"{value}; else printf '{tool}\\t0\\n'; fi")
}

pub fn parse_tree(output: &str) -> Result<MultiplexerTree> {
    let mut lines = output.lines();
    let mut tools = Vec::new();
    let mut available = |kind: MultiplexerKind, name: &str| -> Result<bool> {
        let line = lines.next().unwrap_or_default();
        match line
            .strip_prefix(name)
            .and_then(|rest| rest.strip_prefix('\t'))
        {
            Some("0") => Ok(false),
            Some(found) if found.starts_with("1\t") => {
                tools.push(tool(kind, &found[2..]));
                Ok(true)
            }
            _ => Err(SshError::new(
                "invalid_output",
                "Invalid multiplexer discovery response",
            )),
        }
    };
    let tmux_available = available(MultiplexerKind::Tmux, "tmux")?;
    let herdr_available = available(MultiplexerKind::Herdr, "herdr")?;
    let zellij_available = available(MultiplexerKind::Zellij, "zellij")?;
    let rmux_available = available(MultiplexerKind::Rmux, "rmux")?;
    let mut tree = MultiplexerTree {
        tmux_available,
        herdr_available,
        zellij_available,
        rmux_available,
        tools,
        server_token: None,
        sessions: Vec::new(),
    };
    for (index, line) in lines.enumerate() {
        if index >= 4096 {
            return Err(SshError::new(
                "output_too_large",
                "More than 4096 multiplexer panes",
            ));
        }
        // The title is last and program-set, so a stray tab stays inside it instead of shifting the fields.
        let f = line.splitn(15, '\t').collect::<Vec<_>>();
        if f.len() != 15 {
            return Err(SshError::new(
                "invalid_output",
                "Multiplexer names or paths contain unsupported control characters",
            ));
        }
        id(f[0], '$')?;
        id(f[2], '@')?;
        id(f[6], '%')?;
        // Every row of one read names the same server; an empty token means none could be set.
        if !f[11].is_empty() {
            server_token(f[11])?;
        }
        if index == 0 {
            tree.server_token = (!f[11].is_empty()).then(|| f[11].to_owned());
        } else if tree.server_token.as_deref().unwrap_or("") != f[11] {
            return Err(SshError::new(
                "invalid_output",
                "Inconsistent tmux server identity",
            ));
        }
        let number = |value: &str| {
            value
                .parse::<u32>()
                .map_err(|_| SshError::new("invalid_output", "Invalid multiplexer index"))
        };
        let active = |value| match value {
            "0" => Ok(false),
            "1" => Ok(true),
            _ => Err(SshError::new(
                "invalid_output",
                "Invalid multiplexer active state",
            )),
        };
        let si = tree
            .sessions
            .iter()
            .position(|s| s.id == f[0])
            .unwrap_or_else(|| {
                tree.sessions.push(MuxSession {
                    id: f[0].into(),
                    name: f[1].into(),
                    windows: Vec::new(),
                });
                tree.sessions.len() - 1
            });
        let session = &mut tree.sessions[si];
        let wi = session
            .windows
            .iter()
            .position(|w| w.id == f[2])
            .unwrap_or_else(|| {
                session.windows.push(MuxWindow {
                    id: f[2].into(),
                    index: 0,
                    name: f[4].into(),
                    active: false,
                    panes: Vec::new(),
                });
                session.windows.len() - 1
            });
        let window = &mut session.windows[wi];
        window.index = number(f[3])?;
        window.active = active(f[5])?;
        if window.panes.iter().any(|p| p.id == f[6]) {
            return Err(SshError::new(
                "invalid_output",
                "Duplicate multiplexer pane",
            ));
        }
        window.panes.push(MuxPane {
            id: f[6].into(),
            index: number(f[7])?,
            active: active(f[8])?,
            command: f[9].into(),
            path: f[10].into(),
            width: number(f[12])?,
            height: number(f[13])?,
            title: f[14]
                .chars()
                .filter(|c| !c.is_control())
                .take(200)
                .collect(),
        });
    }
    Ok(tree)
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ResizeDirection {
    Left,
    Right,
    Up,
    Down,
}
#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum TmuxAction {
    CreateSession {
        name: String,
        directory: String,
    },
    RenameSession {
        target: String,
        name: String,
    },
    CreateWindow {
        target: String,
        name: String,
        directory: String,
    },
    RenameWindow {
        target: String,
        name: String,
    },
    CloseWindow {
        target: String,
    },
    SelectWindow {
        target: String,
    },
    SelectPane {
        target: String,
    },
    // The four below carry the `serverToken` of the tree the person acted on (see `SERVER_TOKEN`).
    CloseSession {
        target: String,
        server: String,
    },
    ClosePane {
        target: String,
        server: String,
    },
    RenamePane {
        target: String,
        title: String,
        server: String,
    },
    ResizePane {
        target: String,
        direction: ResizeDirection,
        amount: u32,
        server: String,
    },
    SplitPane {
        target: String,
        horizontal: bool,
        directory: String,
    },
    ZoomPane {
        target: String,
    },
}

pub fn action_cmd(action: &TmuxAction, server: &crate::tmux_server::TmuxServer) -> Result<Cmd> {
    let binary = server.binary();
    // tmux expands `#` in names as a format, so a literal one is doubled; rmux stores a name as typed.
    let word = |value: &str| tmux_word(&binary.literal_name(value));
    let directory = |value: &str| -> Result<String> {
        text(value, 4096)?;
        Ok(tmux_word(&binary.literal_directory(value)))
    };
    let args: Vec<String> = match action {
        TmuxAction::CreateSession {
            name: value,
            directory: path,
        } => {
            name(value)?;
            vec![
                "new-session".into(),
                "-d".into(),
                "-s".into(),
                word(value),
                "-c".into(),
                directory(path)?,
            ]
        }
        TmuxAction::RenameSession {
            target,
            name: value,
        } => {
            id(target, '$')?;
            name(value)?;
            vec![
                "rename-session".into(),
                "-t".into(),
                word(target),
                word(value),
            ]
        }
        TmuxAction::CreateWindow {
            target,
            name: value,
            directory: path,
        } => {
            id(target, '$')?;
            text(value, 200)?;
            vec![
                "new-window".into(),
                "-d".into(),
                "-t".into(),
                word(target),
                "-n".into(),
                word(value),
                "-c".into(),
                directory(path)?,
            ]
        }
        TmuxAction::RenameWindow {
            target,
            name: value,
        } => {
            id(target, '@')?;
            text(value, 200)?;
            vec![
                "rename-window".into(),
                "-t".into(),
                word(target),
                word(value),
            ]
        }
        TmuxAction::CloseWindow { target } => {
            id(target, '@')?;
            vec!["kill-window".into(), "-t".into(), word(target)]
        }
        TmuxAction::SelectWindow { target } => {
            id(target, '@')?;
            vec!["select-window".into(), "-t".into(), word(target)]
        }
        TmuxAction::SelectPane { target } => {
            id(target, '%')?;
            // The pane's window first: select-pane alone marks it active in a window the attached client may not show.
            vec![
                "select-window".into(),
                "-t".into(),
                word(target),
                ";".into(),
                "select-pane".into(),
                "-t".into(),
                word(target),
            ]
        }
        TmuxAction::CloseSession { target, server } => {
            id(target, '$')?;
            fenced(binary, server, &["kill-session", "-t", target])?
        }
        TmuxAction::ClosePane { target, server } => {
            id(target, '%')?;
            fenced(binary, server, &["kill-pane", "-t", target])?
        }
        TmuxAction::RenamePane {
            target,
            title: value,
            server,
        } => {
            id(target, '%')?;
            text(value, 200)?;
            fenced(binary, server, &["select-pane", "-t", target, "-T", value])?
        }
        TmuxAction::ResizePane {
            target,
            direction,
            amount,
            server,
        } => {
            id(target, '%')?;
            if !(1..=500).contains(amount) {
                return Err(SshError::new("invalid_target", "Resize by 1 to 500 cells"));
            }
            let flag = match direction {
                ResizeDirection::Left => "-L",
                ResizeDirection::Right => "-R",
                ResizeDirection::Up => "-U",
                ResizeDirection::Down => "-D",
            };
            fenced(
                binary,
                server,
                &["resize-pane", "-t", target, flag, &amount.to_string()],
            )?
        }
        TmuxAction::SplitPane {
            target,
            horizontal,
            directory: path,
        } => {
            id(target, '%')?;
            vec![
                "split-window".into(),
                "-d".into(),
                if *horizontal { "-h" } else { "-v" }.into(),
                "-t".into(),
                word(target),
                "-c".into(),
                directory(path)?,
            ]
        }
        TmuxAction::ZoomPane { target } => {
            id(target, '%')?;
            vec!["resize-pane".into(), "-Z".into(), "-t".into(), word(target)]
        }
    };
    Ok(server.cmd(&args.iter().map(String::as_str).collect::<Vec<_>>()))
}

/// The current pane of the exact session (`=name:`), wrapped lines joined, newest `lines` of its history.
pub fn history_command(
    session: &str,
    server: &crate::tmux_server::TmuxServer,
    lines: usize,
) -> Result<String> {
    name(session)?;
    Ok(format!(
        "{} capture-pane -p -J -S -{lines} -t {}",
        server.prefix(),
        tmux_arg(&format!("={session}:"))
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tmux_server::TmuxServer;
    const RMUX_CAPABILITIES: &str = r#"{"version":"0.10.0","binary_contract_version":1,"wire_version":8,"public_contract":["cli","json-output","format-tokens","control-mode"],"capabilities":["rpc.detached"],"control_mode":{"entrypoint":"rmux -C"}}"#;
    const TOKEN: &str = "0123456789abcdef0123456789abcdef";
    fn token() -> String {
        TOKEN.into()
    }
    /// What the shell hands tmux: the fence, the inner command quoted for tmux's parser, and the stale-server error.
    fn fence(inner: &str) -> String {
        format!(
            "tmux -u -L default if-shell -F {} {} {}",
            quote(&format!("#{{==:#{{@lazysh_server}},{TOKEN}}}")),
            quote(inner),
            quote("select-pane -t '%lazysh-stale-server'")
        )
    }
    fn action_command_for(action: &TmuxAction, server: &TmuxServer) -> Result<String> {
        Ok(action_cmd(action, server)?.render())
    }
    fn action_command(action: &TmuxAction) -> Result<String> {
        action_command_for(action, &TmuxServer::default())
    }
    #[test]
    fn parses_exact_ids_and_refuses_ambiguous_output() {
        let tree = parse_tree("tmux\t1\ttmux 3.4\nherdr\t0\nzellij\t1\tzellij 0.45.1\nrmux\t0\n$0\twork\t@2\t0\tagent\t1\t%4\t0\t1\tclaude\t/work\t0123456789abcdef0123456789abcdef\t80\t24\tbuild\n$0\twork\t@2\t0\tagent\t1\t%5\t1\t0\tzsh\t/work\t0123456789abcdef0123456789abcdef\t40\t24\ta\tb\x1b[31m\n").unwrap();
        assert_eq!(
            tree.server_token.as_deref(),
            Some("0123456789abcdef0123456789abcdef")
        );
        assert_eq!(tree.sessions[0].windows[0].panes.len(), 2);
        let panes = &tree.sessions[0].windows[0].panes;
        assert_eq!(panes[1].id, "%5");
        assert_eq!(
            (panes[0].width, panes[0].height, panes[0].title.as_str()),
            (80, 24, "build")
        );
        // A program-set title keeps a stray tab and drops control characters; it never shifts the other fields.
        assert_eq!((panes[1].width, panes[1].title.as_str()), (40, "ab[31m"));
        assert!(
            parse_tree("tmux\t1\ttmux 3.4\nherdr\t0\nzellij\t0\nrmux\t0\nmalformed\n").is_err()
        );
        assert!(parse_tree(
            "tmux\t1\ttmux 3.4\nherdr\t0\nzellij\t0\nrmux\t0\n$0\twork\t@2\t0\tagent\t1\t%4x\t0\t1\tzsh\t/work\t\t80\t24\t\n"
        )
        .is_err());
        // One read names one server: a differing or malformed token is refused, an empty one means none was set.
        let row = |token: &str, pane: &str| {
            format!("$0\twork\t@2\t0\tagent\t1\t{pane}\t0\t1\tzsh\t/work\t{token}\t80\t24\tt\n")
        };
        let read = |rows: String| {
            parse_tree(&format!(
                "tmux\t1\ttmux 3.4\nherdr\t0\nzellij\t0\nrmux\t0\n{rows}"
            ))
        };
        let good = "0123456789abcdef0123456789abcdef";
        assert!(read(row("", "%4")).unwrap().server_token.is_none());
        assert!(read(row(good, "%4") + &row("fedcba9876543210fedcba9876543210", "%5")).is_err());
        assert!(read(row(good, "%4") + &row("", "%5")).is_err());
        for bad in [
            "short",
            "0123456789ABCDEF0123456789ABCDEF",
            "0123456789abcdef0123456789abcde'",
        ] {
            assert!(read(row(bad, "%4")).is_err(), "{bad}");
        }
        // The pre-geometry eleven-field rows and a non-numeric size are refused, not guessed.
        for row in [
            "$0\twork\t@2\t0\tagent\t1\t%4\t0\t1\tzsh\t/work",
            "$0\twork\t@2\t0\tagent\t1\t%4\t0\t1\tzsh\t/work\t80\t24\tbuild",
            "$0\twork\t@2\t0\tagent\t1\t%4\t0\t1\tzsh\t/work\t\twide\t24\t",
        ] {
            assert!(
                parse_tree(&format!(
                    "tmux\t1\ttmux 3.4\nherdr\t0\nzellij\t0\nrmux\t0\n{row}\n"
                ))
                .is_err(),
                "{row}"
            );
        }
    }
    #[test]
    fn real_version_outputs_map_to_support_levels() {
        use MultiplexerKind::*;
        for (kind, line, version, support) in [
            (Tmux, "tmux 3.2a", Some("3.2a"), Support::Degraded),
            (Tmux, "tmux 3.3a", Some("3.3a"), Support::Degraded),
            (Tmux, "tmux 3.4", Some("3.4"), Support::Full),
            (Tmux, "tmux 3.5a", Some("3.5a"), Support::Full),
            (Tmux, "tmux next-3.6", Some("next-3.6"), Support::Full),
            (Tmux, "garbage", None, Support::Degraded),
            (Tmux, "", None, Support::Degraded),
            (Zellij, "zellij 0.45.1", Some("0.45.1"), Support::Full),
            (Zellij, "zellij 0.44.3", Some("0.44.3"), Support::Degraded),
            (Zellij, "zellij 0.45.2", Some("0.45.2"), Support::Degraded),
            (Zellij, "zellij 0.46.1", Some("0.46.1"), Support::Degraded),
            (Herdr, "herdr 0.9.3", Some("0.9.3"), Support::Full),
            (Herdr, "herdr 0.9.5", Some("0.9.5"), Support::Full),
            (Herdr, "herdr 0.8.2", Some("0.8.2"), Support::Degraded),
            (Herdr, "herdr \u{1b}[31m0.9.5", None, Support::Degraded),
        ] {
            let tool = tool(kind, line);
            assert_eq!(
                (tool.version.as_deref(), tool.support),
                (version, support),
                "{line}"
            );
            assert_eq!(tool.missing.is_empty(), support == Support::Full, "{line}");
        }
        assert_eq!(tool(Tmux, "tmux 3.2a").missing, ["jump", "confirmedInput"]);
        assert!(tool(Zellij, "zellij 0.44.3")
            .missing
            .contains(&"confirmedInput"));
        assert!(!tool(Zellij, "zellij 0.45.1")
            .missing
            .contains(&"confirmedInput"));
        assert!(tool(Zellij, "zellij 0.46.0").missing.contains(&"tree"));
        for jumps in ["zellij 0.46.1", "zellij 0.46.2"] {
            assert_eq!(
                tool(Zellij, jumps).missing,
                ["rename", "close", "resize", "launch"],
                "{jumps}"
            );
        }
        assert!(tool(Zellij, "zellij 0.46.3").missing.contains(&"tree"));
        for untested in ["zellij 0.45.2", "zellij 0.46.0", "zellij 0.46.3"] {
            assert!(
                tool(Zellij, untested).missing.contains(&"confirmedInput"),
                "{untested}"
            );
        }
        let tree = parse_tree("tmux\t1\ttmux 3.2a\nherdr\t0\nzellij\t1\tzellij 0.45.1\nrmux\t0\n")
            .unwrap();
        assert_eq!(
            serde_json::to_value(&tree).unwrap()["tools"],
            serde_json::json!([
                {"kind":"tmux","version":"3.2a","support":"degraded","missing":["jump","confirmedInput"]},
                {"kind":"zellij","version":"0.45.1","support":"full","missing":[]}
            ])
        );
        // The pre-version format is not accepted as a version-less success.
        assert!(parse_tree("tmux\t1\nherdr\t0\nzellij\t0\nrmux\t0\n").is_err());
    }
    #[test]
    fn non_posix_login_shells_are_reported_as_unsupported_host_shells() {
        let powershell = "At line:1 char:3\r\n+ if command -v tmux >/dev/null 2>&1; then printf 'tmux\\t1\\t%s\\n' ...\r\n+   ~\r\nMissing '(' after 'if' in if statement.\r\n    + CategoryInfo          : ParserError: (:) [], ParentContainsErrorRecordException\r\n    + FullyQualifiedErrorId : NoOpenParenthesisAfterIf";
        let pwsh = "ParserError: \nLine |\n   1 |  if command -v tmux >/dev/null 2>&1; then printf 'tmux\\t1\\t%s\\n' \"$(tmux -V 2>/dev/null | head -n 1)\"; …\n     |    ~\n     | Missing '(' after 'if' in if statement.";
        let cmd = "-v was unexpected at this time.";
        // Listener discovery and repository review start with `if command -v ss` and `GIT_OPTIONAL_LOCKS=0 git`.
        let ps_term = "GIT_OPTIONAL_LOCKS=0 : The term 'GIT_OPTIONAL_LOCKS=0' is not recognized as the name of a cmdlet, function, script file, or operable program.";
        let cmd_term = "'GIT_OPTIONAL_LOCKS' is not recognized as an internal or external command,\r\noperable program or batch file.";
        for message in [powershell, pwsh, cmd, ps_term, cmd_term] {
            assert_eq!(
                host_shell(SshError::new("remote_command_failed", message)).kind(),
                "unsupported_host_shell"
            );
        }
        for error in [
            SshError::new("remote_command_failed", "sh: 1: tmux: Permission denied"),
            SshError::new("timeout", "ParserError"),
        ] {
            let kind = error.kind();
            assert_eq!(host_shell(error).kind(), kind);
        }
    }
    #[test]
    fn only_the_qualified_rmux_release_binds_a_jump_control_client() {
        let wire_nine = RMUX_CAPABILITIES
            .replace("0.10.0", "0.11.0")
            .replace("\"wire_version\":8", "\"wire_version\":9");
        for (capabilities, verified) in [
            (RMUX_CAPABILITIES, false),
            (wire_nine.as_str(), true),
            (&wire_nine.replace("0.11.0", "0.11.1"), false),
            (
                &wire_nine.replace("\"wire_version\":9", "\"wire_version\":8"),
                false,
            ),
            (&wire_nine.replace("rmux -C", "rmux"), false),
        ] {
            assert_eq!(
                rmux_has_verified_control(capabilities),
                verified,
                "{capabilities}"
            );
        }
    }
    #[test]
    fn rmux_is_admitted_by_its_capability_record_and_never_by_a_version_line() {
        use Support::*;
        let no_control_mode = RMUX_CAPABILITIES.replace("control-mode", "cli");
        let wire_nine = RMUX_CAPABILITIES
            .replace("0.10.0", "0.11.0")
            .replace("\"wire_version\":8", "\"wire_version\":9");
        let unknown_wire = wire_nine.replace("\"wire_version\":9", "\"wire_version\":10");
        let contract_two = RMUX_CAPABILITIES.replace(
            "\"binary_contract_version\":1",
            "\"binary_contract_version\":2",
        );
        let not_a_control_client = RMUX_CAPABILITIES.replace("rmux -C", "rmux");
        for (capabilities, daemon, support, version, reason) in [
            (RMUX_CAPABILITIES, "ok", Degraded, Some("0.10.0"), None),
            (
                RMUX_CAPABILITIES,
                "stale",
                Unsupported,
                Some("0.10.0"),
                Some("daemonWire"),
            ),
            (wire_nine.as_str(), "ok", Degraded, Some("0.11.0"), None),
            (
                wire_nine.as_str(),
                "stale",
                Unsupported,
                Some("0.11.0"),
                Some("daemonWire"),
            ),
            (
                unknown_wire.as_str(),
                "ok",
                Unsupported,
                None,
                Some("capabilities"),
            ),
            (
                contract_two.as_str(),
                "ok",
                Unsupported,
                None,
                Some("capabilities"),
            ),
            (
                no_control_mode.as_str(),
                "ok",
                Unsupported,
                None,
                Some("capabilities"),
            ),
            (
                not_a_control_client.as_str(),
                "ok",
                Unsupported,
                None,
                Some("capabilities"),
            ),
            // `rmux -V` prints tmux branding, and an rmux without `capabilities` prints nothing.
            ("tmux 3.4", "ok", Unsupported, None, Some("capabilities")),
            ("", "ok", Unsupported, None, Some("capabilities")),
        ] {
            let tool = tool(MultiplexerKind::Rmux, &format!("{capabilities}\t{daemon}"));
            assert_eq!(
                (tool.support, tool.version.as_deref(), tool.reason),
                (support, version, reason),
                "{capabilities} {daemon}"
            );
            assert_eq!(
                tool.missing.is_empty(),
                support == Unsupported,
                "{capabilities} {daemon}"
            );
        }
        let tree = parse_tree(&format!(
            "tmux\t0\nherdr\t0\nzellij\t0\nrmux\t1\t{RMUX_CAPABILITIES}\tstale\n"
        ))
        .unwrap();
        let tree = serde_json::to_value(&tree).unwrap();
        assert_eq!(tree["rmuxAvailable"], true);
        assert_eq!(
            tree["tools"],
            serde_json::json!([{"kind":"rmux","version":"0.10.0","support":"unsupported","missing":[],"reason":"daemonWire"}])
        );
        let tree = parse_tree(&format!(
            "tmux\t0\nherdr\t0\nzellij\t0\nrmux\t1\t{RMUX_CAPABILITIES}\tok\n"
        ))
        .unwrap();
        assert_eq!(
            serde_json::to_value(&tree).unwrap()["tools"],
            serde_json::json!([{"kind":"rmux","version":"0.10.0","support":"degraded","missing":["jump","confirmedInput"]}])
        );
    }
    #[test]
    fn history_reads_the_exact_sessions_current_pane_with_every_name_literal() {
        let server = crate::tmux_server::TmuxServer::parse(Some("named 'server")).unwrap();
        assert_eq!(
            history_command("work'$(touch nope);", &server, 20000).unwrap(),
            "tmux -u -L 'named '\\''server' capture-pane -p -J -S -20000 -t '=work'\\''$(touch nope);:'"
        );
        for invalid in ["", "a:b", "a.b", "a\nb"] {
            assert!(history_command(invalid, &server, 1).is_err(), "{invalid:?}");
        }
    }
    #[test]
    fn history_is_missing_only_where_the_cli_is_untested_or_older() {
        use MultiplexerKind::*;
        for (kind, line, missing) in [
            (Tmux, "tmux 3.2a", false),
            (Zellij, "zellij 0.45.1", false),
            (Zellij, "zellij 0.46.0", false),
            (Zellij, "zellij 0.44.3", true),
            (Zellij, "zellij", true),
            (Herdr, "herdr 0.9.5", false),
            (Herdr, "herdr 0.8.2", true),
        ] {
            assert_eq!(
                tool(kind, line).missing.contains(&"history"),
                missing,
                "{line}"
            );
        }
        for (version, missing) in [("0.10.0", false), ("0.11.0", true)] {
            let capabilities = RMUX_CAPABILITIES.replace("0.10.0", version);
            assert_eq!(
                tool(Rmux, &format!("{capabilities}\tok"))
                    .missing
                    .contains(&"history"),
                missing,
                "rmux {version}"
            );
        }
    }
    #[test]
    fn layout_actions_run_only_on_the_server_the_confirmation_was_read_from() {
        let command = |action| action_command(&action).unwrap();
        assert_eq!(
            command(TmuxAction::ClosePane {
                target: "%12".into(),
                server: token()
            }),
            fence("'kill-pane' '-t' '%12'")
        );
        assert_eq!(
            command(TmuxAction::CloseSession {
                target: "$3".into(),
                server: token()
            }),
            fence("'kill-session' '-t' '$3'")
        );
        // The title is quoted for tmux's own parser inside the fence: no substitution, no second command, one format level.
        assert_eq!(
            command(TmuxAction::RenamePane {
                target: "%1".into(),
                title: "a'$(touch nope)#{pane_id};".into(),
                server: token()
            }),
            fence("'select-pane' '-t' '%1' '-T' 'a'\\''$(touch nope)##{pane_id};'")
        );
        for (direction, flag) in [
            (ResizeDirection::Left, 'L'),
            (ResizeDirection::Right, 'R'),
            (ResizeDirection::Up, 'U'),
            (ResizeDirection::Down, 'D'),
        ] {
            assert_eq!(
                command(TmuxAction::ResizePane {
                    target: "%1".into(),
                    direction,
                    amount: 5,
                    server: token()
                }),
                fence(&format!("'resize-pane' '-t' '%1' '-{flag}' '5'"))
            );
        }
        let refused = |action| action_command(&action).is_err();
        for bad in ["", "1", "%", "%1;kill-server", "$1", "@1", "%1 %2", "-a"] {
            assert!(
                refused(TmuxAction::ClosePane {
                    target: bad.into(),
                    server: token()
                }),
                "{bad}"
            );
            assert!(
                refused(TmuxAction::RenamePane {
                    target: bad.into(),
                    title: "t".into(),
                    server: token()
                }),
                "{bad}"
            );
            assert!(
                refused(TmuxAction::ResizePane {
                    target: bad.into(),
                    direction: ResizeDirection::Up,
                    amount: 1,
                    server: token()
                }),
                "{bad}"
            );
        }
        // A missing, short, upper-case or quote-carrying token never reaches tmux.
        for bad in [
            "",
            "abc",
            "0123456789ABCDEF0123456789ABCDEF",
            "0123456789abcdef0123456789abcde'",
            "0123456789abcdef0123456789abcdef;",
        ] {
            assert!(
                refused(TmuxAction::ClosePane {
                    target: "%1".into(),
                    server: bad.into()
                }),
                "{bad}"
            );
            assert!(
                refused(TmuxAction::CloseSession {
                    target: "$1".into(),
                    server: bad.into()
                }),
                "{bad}"
            );
        }
        assert!(refused(TmuxAction::CloseSession {
            target: "%1".into(),
            server: token()
        }));
        assert!(refused(TmuxAction::CloseSession {
            target: "$1;x".into(),
            server: token()
        }));
        assert!(refused(TmuxAction::RenamePane {
            target: "%1".into(),
            title: "".into(),
            server: token()
        }));
        assert!(refused(TmuxAction::RenamePane {
            target: "%1".into(),
            title: "a\nb".into(),
            server: token()
        }));
        for amount in [0, 501] {
            assert!(
                refused(TmuxAction::ResizePane {
                    target: "%1".into(),
                    direction: ResizeDirection::Left,
                    amount,
                    server: token()
                }),
                "{amount}"
            );
        }
    }
    #[test]
    fn the_bridge_accepts_only_the_listed_layout_actions_and_directions() {
        let action = |value| serde_json::from_value::<TmuxAction>(value);
        let server = TOKEN;
        assert!(action(
            serde_json::json!({"type":"resizePane","target":"%1","direction":"left","amount":3,"server":server})
        )
        .is_ok());
        assert!(action(
            serde_json::json!({"type":"resizePane","target":"%1","direction":"sideways","amount":3,"server":server})
        )
        .is_err());
        assert!(action(
            serde_json::json!({"type":"resizePane","target":"%1","direction":"left","amount":-1,"server":server})
        )
        .is_err());
        assert!(action(
            serde_json::json!({"type":"closePane","target":"%1","server":server,"force":true})
        )
        .is_err());
        // An action without the server identity cannot be built at all.
        for missing in [
            serde_json::json!({"type":"closePane","target":"%1"}),
            serde_json::json!({"type":"closeSession","target":"$1"}),
            serde_json::json!({"type":"renamePane","target":"%1","title":"x"}),
            serde_json::json!({"type":"resizePane","target":"%1","direction":"left","amount":3}),
        ] {
            assert!(action(missing.clone()).is_err(), "{missing}");
        }
        assert!(action(
            serde_json::json!({"type":"renamePane","target":"%1","title":"x","server":server})
        )
        .is_ok());
        assert!(
            action(serde_json::json!({"type":"closeSession","target":"$1","server":server}))
                .is_ok()
        );
    }
    #[test]
    fn closes_a_window_by_exact_id_and_refuses_anything_else() {
        assert_eq!(
            action_command(&TmuxAction::CloseWindow {
                target: "@12".into()
            })
            .unwrap(),
            "tmux -u -L default kill-window -t @12"
        );
        for bad in ["", "12", "@", "@1;kill-server", "$1", "%1", "@1 @2", "-a"] {
            assert!(
                action_command(&TmuxAction::CloseWindow { target: bad.into() }).is_err(),
                "{bad}"
            );
        }
    }
}
