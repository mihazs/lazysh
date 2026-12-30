use crate::app_lock::AccessLease;
use crate::host::{Cmd, Host};
use crate::local::LocalState;
use crate::ssh::{quote, AppState, Result, SshError};
#[cfg(test)]
use lazysh_multiplexer_protocol::tmux::{MuxPane, ResizeDirection};
use serde::{Deserialize, Serialize};
use tauri::State;

// The tmux-family protocol (tool discovery, the pane tree, action command lines, the server fence) lives in
// `lazysh-multiplexer-protocol`; this module keeps the host and Tauri glue around it.
pub(crate) use lazysh_multiplexer_protocol::tmux::{
    action_cmd, history_command, host_shell, parse_tree, probe, rmux_has_verified_control,
    rmux_tool, text, tmux_arg, tmux_word, validate_text, PANE_FORMAT, SERVER_TOKEN,
};
pub use lazysh_multiplexer_protocol::tmux::{
    MultiplexerKind, MultiplexerTree, Support, TmuxAction,
};

#[derive(Debug, Serialize)]
pub struct PersistentSession {
    name: String,
    /// Rex only: the session and block labels, as its `name` is an opaque block id.
    #[serde(skip_serializing_if = "Option::is_none")]
    label: Option<String>,
}
fn fresh_server_token() -> String {
    uuid::Uuid::new_v4().simple().to_string()
}

const HERDR_SESSIONS: &str = "herdr session list --json";
const REX_LIST: &str = "lazysh-agent rex list";

/// `block:<uuid>`, the only Rex id that reaches a command line.
fn is_rex_block(value: &str) -> bool {
    value
        .strip_prefix("block:")
        .is_some_and(|id| id.len() == 36 && id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-'))
}

/// The terminal blocks `lazysh-agent rex list` printed, named by their exact block id.
fn rex_blocks(output: &str) -> Result<Vec<PersistentSession>> {
    #[derive(Deserialize)]
    struct Listed {
        sessions: Vec<Session>,
    }
    #[derive(Deserialize)]
    struct Session {
        label: String,
        blocks: Vec<Block>,
    }
    #[derive(Deserialize)]
    struct Block {
        id: String,
        label: String,
    }
    let mut blocks = Vec::new();
    for session in serde_json::from_str::<Listed>(output)?.sessions {
        for block in session.blocks {
            if !is_rex_block(&block.id) {
                return Err(SshError::new("invalid_output", "Unrecognised Rex listing"));
            }
            let label = [session.label.as_str(), block.label.as_str()]
                .into_iter()
                .filter(|label| !label.is_empty())
                .collect::<Vec<_>>()
                .join(" · ");
            blocks.push(PersistentSession {
                name: block.id,
                label: (!label.is_empty()).then_some(label),
            });
        }
    }
    if blocks.len() > 1000 {
        return Err(SshError::new(
            "output_too_large",
            "More than 1000 multiplexer sessions",
        ));
    }
    Ok(blocks)
}

/// Runs the host companion's listing on the SSH session; Rex is never driven on this device.
async fn rex_list(
    session: &crate::ssh::Session,
    lease: &AccessLease,
) -> Result<Vec<PersistentSession>> {
    let command = crate::companion::command(session, REX_LIST.into(), lease).await?;
    rex_blocks(&crate::ssh::exec_for_access(session, command, lease).await?)
}

pub(crate) fn attach_command(kind: MultiplexerKind, value: &str) -> Result<String> {
    text(value, 200)?;
    Ok(match kind {
        MultiplexerKind::Tmux | MultiplexerKind::Rmux => {
            format!(
                "{} attach-session -t {}",
                crate::tmux_server::TmuxServer::default_for(kind.binary().unwrap_or_default())
                    .prefix(),
                tmux_arg(&format!("={value}"))
            )
        }
        MultiplexerKind::Herdr => format!("herdr --session {}", quote(value)),
        MultiplexerKind::Zellij => {
            if value.starts_with('-') {
                return Err(SshError::new(
                    "invalid_target",
                    "Zellij session names must not begin with a dash",
                ));
            }
            format!("zellij attach --create {}", quote(value))
        }
        MultiplexerKind::Rex => {
            if !is_rex_block(value) {
                return Err(SshError::new(
                    "invalid_target",
                    "Choose a listed Rex terminal",
                ));
            }
            format!("lazysh-agent rex attach {}", quote(value))
        }
    })
}

/// Exit status of the entry preflight when the tool works but the named tmux-family session is gone.
const SESSION_MISSING_STATUS: u32 = 66;
const MANAGED_HERDR_UNAVAILABLE_STATUS: u32 = 67;

/// A connection intention, never a renderer-provided executable or shell command.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Entry {
    pub kind: MultiplexerKind,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tmux_server: Option<String>,
    #[serde(default)]
    pub create_if_missing: bool,
    /// Herdr only: the backend this connection captures; unset keeps whatever it already captured.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub backend: Option<crate::herdr_backend::HerdrBackend>,
}
impl Entry {
    pub(crate) fn server(&self) -> Result<crate::tmux_server::TmuxServer> {
        let Some(binary) = self.kind.binary() else {
            if self.tmux_server.is_some() {
                return Err(SshError::new(
                    "invalid_tmux_server",
                    "tmux server context is only valid for tmux and rmux",
                ));
            }
            return Ok(crate::tmux_server::TmuxServer::default());
        };
        crate::tmux_server::TmuxServer::parse_for(binary, self.tmux_server.as_deref())
    }
    pub(crate) fn validate(&self) -> Result<()> {
        attach_command(self.kind, &self.name)?;
        self.server()?;
        if self.backend.is_some_and(|backend| !backend.is_system())
            && !matches!(self.kind, MultiplexerKind::Herdr)
        {
            return Err(SshError::new(
                "invalid_target",
                "Only Herdr has a managed backend",
            ));
        }
        if self.name.trim().is_empty() {
            return Err(SshError::new(
                "invalid_target",
                "Enter a named multiplexer session",
            ));
        }
        if matches!(self.kind, MultiplexerKind::Herdr)
            && (self.name.len() > 64
                || matches!(self.name.as_str(), "." | "..")
                || !self
                    .name
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-')))
        {
            return Err(SshError::new("invalid_target", "Herdr session names need 1–64 ASCII letters, numbers, periods, underscores or hyphens, excluding . and .."));
        }
        Ok(())
    }
    /// The attach command as argv, for a local PTY to execute with no shell in between.
    pub(crate) fn argv(&self) -> Result<Vec<String>> {
        self.validate()?;
        if self.backend.is_some_and(|backend| !backend.is_system()) {
            return Err(SshError::new(
                "invalid_target",
                "A local session runs the system Herdr",
            ));
        }
        if matches!(self.kind, MultiplexerKind::Rex) {
            return Err(rex_needs_ssh());
        }
        let server = self.server()?;
        let (name, target) = (tmux_word(&self.name), tmux_word(&format!("={}", self.name)));
        let words = match (self.kind, self.create_if_missing) {
            // `-A` attaches the session when it exists and creates it otherwise.
            (MultiplexerKind::Tmux | MultiplexerKind::Rmux, true) => {
                vec![
                    server.binary().name(),
                    "-u",
                    "-L",
                    server.label(),
                    "new-session",
                    "-A",
                    "-s",
                    &name,
                ]
            }
            (MultiplexerKind::Tmux | MultiplexerKind::Rmux, false) => {
                vec![
                    server.binary().name(),
                    "-u",
                    "-L",
                    server.label(),
                    "attach-session",
                    "-t",
                    &target,
                ]
            }
            (MultiplexerKind::Herdr, true) => vec!["herdr", "--session", &self.name],
            // Herdr's hidden `client` mode connects to a running server and never starts one (#3457).
            (MultiplexerKind::Herdr, false) => vec!["herdr", "--session", &self.name, "client"],
            (MultiplexerKind::Zellij, true) => vec!["zellij", "attach", "--create", &self.name],
            (MultiplexerKind::Zellij, false) => vec!["zellij", "attach", &self.name],
            (MultiplexerKind::Rex, _) => return Err(rex_needs_ssh()),
        };
        Ok(words.into_iter().map(str::to_owned).collect())
    }
    pub(crate) fn command(&self) -> Result<String> {
        self.validate()?;
        match self.kind {
            MultiplexerKind::Tmux | MultiplexerKind::Rmux => Ok(format!(
                "{} attach-session -t {}",
                self.server()?.prefix(),
                tmux_arg(&format!("={}", self.name))
            )),
            MultiplexerKind::Zellij if !self.create_if_missing => {
                Ok(format!("zellij attach {}", quote(&self.name)))
            }
            MultiplexerKind::Herdr if !self.create_if_missing => {
                Ok(format!("{} client", attach_command(self.kind, &self.name)?))
            }
            _ => attach_command(self.kind, &self.name),
        }
    }
    fn preflight_command(
        &self,
        backend: crate::herdr_backend::HerdrBackend,
        positive_unix: bool,
    ) -> Result<String> {
        self.validate()?;
        let (tool, version) = match self.kind {
            MultiplexerKind::Tmux => ("tmux", "-V"),
            // rmux is admitted by its capability record, never by `-V` (which prints tmux branding).
            MultiplexerKind::Rmux => ("rmux", "capabilities --json"),
            MultiplexerKind::Herdr => ("herdr", "--version"),
            MultiplexerKind::Zellij => ("zellij", "--version"),
            // `prepare` asks the companion instead, and a saved default cannot name a Rex block.
            MultiplexerKind::Rex => return Err(rex_needs_ssh()),
        };
        let mut command =
            format!("command -v {tool} >/dev/null 2>&1 && {tool} {version} >/dev/null 2>&1");
        if self.kind.is_tmux_family() {
            let server = self.server()?;
            let exists = format!(
                "{} has-session -t {} 2>/dev/null",
                server.prefix(),
                tmux_arg(&format!("={}", self.name))
            );
            if self.create_if_missing {
                let create = action_cmd(
                    &TmuxAction::CreateSession {
                        name: self.name.clone(),
                        directory: ".".into(),
                    },
                    &server,
                )?
                .render();
                command.push_str(&format!(
                    " && ({exists} || {{ {create} >/dev/null 2>&1; {exists}; }})"
                ));
            } else {
                command.push_str(&format!(
                    " && {{ {exists} || exit {SESSION_MISSING_STATUS}; }}"
                ));
            }
        }
        if matches!(self.kind, MultiplexerKind::Herdr) {
            if !backend.is_system() {
                // Only the resolver can emit the unavailable status, independent of the binary's exit code.
                return backend.wrap_or(
                    &format!("{command} || exit 1"),
                    positive_unix,
                    &format!("exit {MANAGED_HERDR_UNAVAILABLE_STATUS}"),
                );
            }
            if positive_unix {
                return backend.wrap(&command, positive_unix);
            }
        }
        Ok(format!("sh -c {}", quote(&command)))
    }
    pub(crate) async fn prepare(
        &self,
        session: &crate::ssh::Session,
        lease: &AccessLease,
    ) -> Result<()> {
        if matches!(self.kind, MultiplexerKind::Rex) {
            self.validate()?;
            let blocks = rex_list(session, lease)
                .await
                .map_err(unavailable_if_failed)?;
            return if blocks.iter().any(|block| block.name == self.name) {
                Ok(())
            } else {
                Err(unavailable())
            };
        }
        let herdr = matches!(self.kind, MultiplexerKind::Herdr);
        let backend = if herdr {
            crate::herdr_backend::choose(&session.handle, self.backend)?
        } else {
            Default::default()
        };
        let positive_unix = herdr && crate::herdr_path::admit(session, lease).await?;
        let preflight = crate::ssh::exec_for_access_status(
            session,
            self.preflight_command(backend, positive_unix)?,
            lease,
        )
        .await
        .map_err(unavailable_if_failed)?;
        match preflight.status {
            Some(0) => {}
            // The daemon of rmux is in memory, so a host or daemon restart leaves its saved sessions gone; the caller may offer to recreate it.
            Some(SESSION_MISSING_STATUS) if self.kind.is_tmux_family() => {
                return Err(SshError::new(
                    "multiplexer_session_missing",
                    format!("The session \"{}\" is not running on this host.", self.name),
                ))
            }
            Some(MANAGED_HERDR_UNAVAILABLE_STATUS) if !backend.is_system() => {
                return Err(SshError::new(
                    "herdr_managed_unavailable",
                    "The managed Herdr is not installed or cannot be used on this host.",
                ))
            }
            _ => return Err(unavailable()),
        }
        if !self.create_if_missing && !self.kind.is_tmux_family() {
            let live = if herdr {
                let output = crate::ssh::exec_for_access(
                    session,
                    backend.wrap(HERDR_SESSIONS, positive_unix)?,
                    lease,
                )
                .await?;
                herdr_live(&output)?
            } else {
                zellij_live(
                    crate::ssh::exec_for_access_status(
                        session,
                        zellij_full_sessions_command().render(),
                        lease,
                    )
                    .await?,
                )?
            };
            if !live.contains(&self.name) {
                return Err(unavailable());
            }
        }
        Ok(())
    }
    /// `prepare` on this device, before a local terminal exists: the tool runs and the named
    /// session can be attached. Argv with no shell in between; a tmux session is checked only
    /// for an attach, as `new-session -A` creates it, and Herdr and Zellij create their own.
    #[cfg(desktop)]
    pub(crate) async fn prepare_local(&self, host: &Host, lease: &AccessLease) -> Result<()> {
        self.validate()?;
        let (tool, version): (_, &[&str]) = match self.kind {
            MultiplexerKind::Tmux => ("tmux", &["-V"]),
            MultiplexerKind::Herdr => ("herdr", &["--version"]),
            MultiplexerKind::Zellij => ("zellij", &["--version"]),
            MultiplexerKind::Rex => return Err(rex_needs_ssh()),
            MultiplexerKind::Rmux if !LOCAL_RMUX => return Err(unavailable()),
            MultiplexerKind::Rmux => ("rmux", &["capabilities", "--json"]),
        };
        let argv = [&[tool], version].concat();
        let probe = Cmd::new(&[], &argv);
        let herdr = matches!(self.kind, MultiplexerKind::Herdr);
        let version = host
            .run(lease, &if herdr { probe.herdr() } else { probe })
            .await
            .map_err(unavailable_if_failed)?;
        if matches!(self.kind, MultiplexerKind::Rmux)
            && rmux_tool(&version, "ok").support == Support::Unsupported
        {
            return Err(unavailable());
        }
        if self.create_if_missing {
            return Ok(());
        }
        let live = match self.kind {
            MultiplexerKind::Tmux | MultiplexerKind::Rmux => {
                let server = self.server()?;
                let target = tmux_word(&format!("={}", self.name));
                let exists = server.probe_cmd(&["has-session", "-t", &target]);
                return host.run(lease, &exists).await.map(drop).map_err(|error| {
                    if matches!(self.kind, MultiplexerKind::Rmux)
                        && error.kind() == "remote_command_failed"
                    {
                        SshError::new(
                            "multiplexer_session_missing",
                            format!("The session \"{}\" is not running on this host.", self.name),
                        )
                    } else {
                        unavailable_if_failed(error)
                    }
                });
            }
            MultiplexerKind::Herdr => herdr_live(
                &host
                    .run(
                        lease,
                        &Cmd::new(&[], &["herdr", "session", "list", "--json"]).herdr(),
                    )
                    .await?,
            )?,
            _ => zellij_live(
                host.run_status(lease, &zellij_full_sessions_command())
                    .await?,
            )?,
        };
        if live.contains(&self.name) {
            Ok(())
        } else {
            Err(unavailable())
        }
    }
}
fn rex_needs_ssh() -> SshError {
    SshError::new("invalid_target", "Rex terminals open over SSH only")
}
fn unavailable() -> SshError {
    SshError::new("multiplexer_unavailable", "Cannot enter the selected multiplexer. Check that it is installed and the named session can be opened.")
}
/// A command that exits non-zero, or cannot start, means the tool or the session is not there;
/// a closed session, a revoked lease or a timeout stays what it is.
fn unavailable_if_failed(error: SshError) -> SshError {
    if error.kind() == "remote_command_failed" {
        unavailable()
    } else {
        error
    }
}
fn herdr_live(output: &str) -> Result<Vec<String>> {
    Ok(persistent_sessions(MultiplexerKind::Herdr, output)?
        .into_iter()
        .map(|target| target.name)
        .collect())
}
/// `--short` also lists a serialized exited session, which `zellij attach` resurrects (#2047).
fn zellij_live(output: crate::ssh::ExecOutput) -> Result<Vec<String>> {
    zellij_live_sessions(&zellij_output(output)?)
}
/// A target that must already exist: reconnect and restore never create it.
pub(crate) fn reattach_entry(kind: MultiplexerKind, value: &str) -> Entry {
    Entry {
        kind,
        name: value.into(),
        tmux_server: None,
        create_if_missing: false,
        backend: None,
    }
}
// Saved defaults create only their explicitly named target in the default namespace.
pub(crate) fn default_entry_command(kind: MultiplexerKind, value: &str) -> Result<String> {
    Entry {
        kind,
        name: value.into(),
        tmux_server: None,
        create_if_missing: true,
        backend: None,
    }
    .preflight_command(Default::default(), false)
}

/// Names of the live and the exited (resurrectable) Zellij sessions. With no session left Zellij prints
/// "No active zellij sessions found." and exits 1, which is an empty list; any other failure stays one.
fn zellij_sessions_command() -> Cmd {
    Cmd::new(
        &[("LC_ALL", "C")],
        &["zellij", "list-sessions", "--short", "--no-formatting"],
    )
}

fn zellij_full_sessions_command() -> Cmd {
    Cmd::new(
        &[("LC_ALL", "C")],
        &["zellij", "list-sessions", "--no-formatting"],
    )
}

/// The names of the sessions whose server is running, from the unshortened listing. Each line is
/// `<name> [Created <age> ago]`, followed by `(EXITED - attach to resurrect)` for a serialized session without a
/// server; an unrecognised line is an error rather than a guess, so reattach fails closed.
pub(crate) fn zellij_live_sessions(output: &str) -> Result<Vec<String>> {
    let mut live = Vec::new();
    for line in output.lines().filter(|line| !line.is_empty()) {
        let Some(at) = line.rfind(" [Created ") else {
            return Err(SshError::new(
                "invalid_output",
                "Unrecognised Zellij session listing",
            ));
        };
        // The marker follows the `]` that closes the zellij-written age, never the name.
        if !line[at..].contains("(EXITED") {
            live.push(line[..at].to_owned());
        }
    }
    Ok(live)
}

fn zellij_output(output: crate::ssh::ExecOutput) -> Result<String> {
    if output.status == Some(1)
        && output.stdout.is_empty()
        && output.stderr == b"No active zellij sessions found.\n"
    {
        return Ok(String::new());
    }
    output.text()
}

pub(crate) fn persistent_sessions(
    kind: MultiplexerKind,
    output: &str,
) -> Result<Vec<PersistentSession>> {
    let names: Vec<String> = match kind {
        MultiplexerKind::Herdr => {
            #[derive(Deserialize)]
            struct Sessions {
                sessions: Vec<HerdrSession>,
            }
            #[derive(Deserialize)]
            struct HerdrSession {
                name: String,
                running: bool,
            }
            serde_json::from_str::<Sessions>(output)?
                .sessions
                .into_iter()
                .filter(|s| s.running)
                .map(|s| s.name)
                .collect()
        }
        MultiplexerKind::Zellij => output.lines().map(str::to_owned).collect(),
        MultiplexerKind::Tmux | MultiplexerKind::Rmux => {
            return Err(SshError::new(
                "invalid_target",
                "Use the tmux workspace tree",
            ))
        }
        MultiplexerKind::Rex => return rex_blocks(output),
    };
    if names.len() > 1000 {
        return Err(SshError::new(
            "output_too_large",
            "More than 1000 multiplexer sessions",
        ));
    }
    names
        .into_iter()
        .map(|value| {
            text(&value, 200)?;
            Ok(PersistentSession {
                name: value,
                label: None,
            })
        })
        .collect()
}

#[tauri::command]
pub async fn multiplexer_sessions(
    state: State<'_, AppState>,
    local: State<'_, LocalState>,
    session_id: String,
    kind: MultiplexerKind,
    access: AccessLease,
) -> crate::ssh::AccessResult<Vec<PersistentSession>> {
    access
        .run(async {
            let host = Host::resolve(&state, &local, &session_id, &access).await?;
            if matches!(kind, MultiplexerKind::Rex) {
                #[allow(irrefutable_let_patterns)] // mobile has only SSH hosts
                let Host::Remote(session) = &host
                else {
                    return Err(rex_needs_ssh());
                };
                return rex_list(session, &access).await;
            }
            let cmd = match kind {
                MultiplexerKind::Herdr => {
                    Cmd::new(&[], &["herdr", "session", "list", "--json"]).herdr()
                }
                MultiplexerKind::Zellij => zellij_sessions_command(),
                MultiplexerKind::Tmux | MultiplexerKind::Rmux => {
                    return Err(SshError::new(
                        "invalid_target",
                        "Use the tmux workspace tree",
                    ))
                }
                MultiplexerKind::Rex => unreachable!("listed through the companion above"),
            };
            let output = if matches!(kind, MultiplexerKind::Zellij) {
                zellij_output(host.run_status(&access, &cmd).await?)?
            } else {
                host.run(&access, &cmd).await?
            };
            persistent_sessions(kind, &output)
        })
        .await
}

/// The platforms whose own rmux build a local session drives.
#[cfg(desktop)]
const LOCAL_RMUX: bool = cfg!(any(target_os = "linux", windows));

/// Report an attachable local rmux only after its bounded capability record is admitted.
#[cfg(desktop)]
pub(crate) async fn local_rmux_available() -> bool {
    use std::process::Stdio;
    use tokio::io::AsyncReadExt;
    if !LOCAL_RMUX || !crate::host::local_program("rmux").await {
        return false;
    }
    let mut command = crate::host::local_command("rmux").await;
    command
        .args(["capabilities", "--json"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let Ok((mut child, _tree)) = lazysh_account_usage::spawn_owned(&mut command) else {
        return false;
    };
    let Some(stdout) = child.stdout.take() else {
        return false;
    };
    let result = tokio::time::timeout(std::time::Duration::from_secs(5), async {
        let mut bytes = Vec::new();
        stdout.take(65537).read_to_end(&mut bytes).await.ok()?;
        if bytes.len() > 65536 || !child.wait().await.ok()?.success() {
            return None;
        }
        String::from_utf8(bytes).ok()
    })
    .await;
    result
        .ok()
        .flatten()
        .is_some_and(|text| rmux_tool(&text, "ok").support != Support::Unsupported)
}

/// The chosen Herdr's probe. A managed Herdr that cannot run here reads as absent, never as the system one.
fn herdr_probe(backend: crate::herdr_backend::HerdrBackend, positive_unix: bool) -> String {
    let absent = "printf 'herdr\\t0\\n'";
    backend
        .wrap_or(
            &probe("herdr", "--version", "api schema"),
            positive_unix,
            &format!("{absent}; exit 0"),
        )
        .unwrap_or_else(|_| absent.into())
}
fn discovery_command(
    server: &crate::tmux_server::TmuxServer,
    backend: crate::herdr_backend::HerdrBackend,
    positive_unix: bool,
) -> String {
    let panes = quote(PANE_FORMAT);
    // rmux is admitted by `capabilities --json`; `-N` and read-only commands never start its daemon. A daemon that refuses this
    // client's protocol is reported as `stale`, which only restarting it fixes.
    let rmux_server = match server.binary() {
        crate::tmux_server::Binary::Rmux => server.clone(),
        crate::tmux_server::Binary::Tmux => {
            crate::tmux_server::TmuxServer::default_for(crate::tmux_server::Binary::Rmux)
        }
    };
    let rmux = rmux_server.probe_prefix();
    let rmux_probe = format!("if command -v rmux >/dev/null 2>&1; then c=$(rmux capabilities --json 2>/dev/null | tr -d '\\r\\n' | head -c 65536); d=ok; if {rmux} list-sessions 2>&1 | grep -Eq 'incompatible protocol|unsupported RMUX wire version'; then d=stale; fi; printf 'rmux\\t1\\t%s\\t%s\\n' \"$c\" \"$d\"; else printf 'rmux\\t0\\n'; fi");
    // Both families name the server first (see `SERVER_TOKEN`), then list its panes; rmux's `-N` never starts a daemon, and where
    // tmux stays quiet about an already named server rmux exits 1, which must not stop the listing.
    let token = fresh_server_token();
    let listing = if matches!(server.binary(), crate::tmux_server::Binary::Rmux) {
        format!("if command -v rmux >/dev/null 2>&1; then {rmux} set-option -s -o -q {SERVER_TOKEN} {token} >/dev/null 2>&1; {rmux} list-panes -a -F {panes} 2>/dev/null || true; fi")
    } else {
        let tmux = server.prefix();
        format!("if command -v tmux >/dev/null 2>&1 && {tmux} has-session 2>/dev/null; then {tmux} set-option -s -o -q {SERVER_TOKEN} {token} && {tmux} list-panes -a -F {panes}; fi")
    };
    format!(
        "{}; {}; {}; {rmux_probe}; {listing}",
        probe("tmux", "-V", ""),
        herdr_probe(backend, positive_unix),
        probe("zellij", "--version", "")
    )
}

#[cfg(test)]
fn action_command_for(
    action: &TmuxAction,
    server: &crate::tmux_server::TmuxServer,
) -> Result<String> {
    Ok(action_cmd(action, server)?.render())
}
#[cfg(test)]
fn action_command(action: &TmuxAction) -> Result<String> {
    action_command_for(action, &crate::tmux_server::TmuxServer::default())
}

/// What a local host runs where the remote one runs `discovery_command`: the same output
/// lines, from PATH lookups and argv instead of a shell script.
#[cfg(desktop)]
pub(crate) async fn local_discovery(
    host: &Host,
    access: &AccessLease,
    server: &crate::tmux_server::TmuxServer,
) -> Result<String> {
    // A failed command means "no": the tool is absent, or tmux has no server. Anything else
    // (a closed session, a revoked lease, a timeout) ends the discovery.
    async fn ran(host: &Host, access: &AccessLease, cmd: &Cmd) -> Result<Option<String>> {
        match host.run(access, cmd).await {
            Ok(output) => Ok(Some(output)),
            Err(error) if error.kind() == "remote_command_failed" => Ok(None),
            Err(error) => Err(error),
        }
    }
    let mut output = String::new();
    let mut tmux = false;
    for (tool, flag) in [
        ("tmux", "-V"),
        ("herdr", "--version"),
        ("zellij", "--version"),
    ] {
        let probe = Cmd::new(&[], &[tool, flag]);
        let probe = if tool == "herdr" {
            probe.herdr()
        } else {
            probe
        };
        // A WSL distribution has its own tools, so it is asked; this device's PATH knows nothing of them. No
        // native Windows tmux exists; it is reached through a WSL target.
        let version = if host.in_wsl() {
            ran(host, access, &probe).await?
        } else if (cfg!(windows) && tool == "tmux") || !crate::host::local_program(tool).await {
            None
        } else {
            Some(ran(host, access, &probe).await?.unwrap_or_default())
        };
        let Some(version) = version else {
            output.push_str(&format!("{tool}\t0\n"));
            continue;
        };
        tmux |= tool == "tmux";
        output.push_str(&format!(
            "{tool}\t1\t{}\n",
            version.lines().next().unwrap_or_default()
        ));
    }
    let rmux = !host.in_wsl() && LOCAL_RMUX && crate::host::local_program("rmux").await;
    if rmux {
        let capabilities = ran(
            host,
            access,
            &Cmd::new(&[], &["rmux", "capabilities", "--json"]),
        )
        .await?
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
        .map(|value| value.to_string())
        .unwrap_or_default();
        let check = host
            .run_status(
                access,
                &Cmd::new(
                    &[],
                    &["rmux", "-u", "-N", "-L", server.label(), "list-sessions"],
                ),
            )
            .await?;
        let diagnostic = format!(
            "{}{}",
            String::from_utf8_lossy(&check.stdout),
            String::from_utf8_lossy(&check.stderr)
        );
        let status = if diagnostic.contains("incompatible protocol")
            || diagnostic.contains("unsupported RMUX wire version")
        {
            "stale"
        } else {
            "ok"
        };
        output.push_str(&format!("rmux\t1\t{capabilities}\t{status}\n"));
    } else {
        output.push_str("rmux\t0\n");
    }
    let available = match server.binary() {
        crate::tmux_server::Binary::Tmux => tmux,
        crate::tmux_server::Binary::Rmux => rmux,
    };
    let has_session = server.probe_cmd(&["has-session"]);
    if available && ran(host, access, &has_session).await?.is_some() {
        let set_token = server.probe_cmd(&[
            "set-option",
            "-s",
            "-o",
            "-q",
            SERVER_TOKEN,
            &fresh_server_token(),
        ]);
        if matches!(server.binary(), crate::tmux_server::Binary::Rmux) {
            ran(host, access, &set_token).await?;
        } else {
            host.run(access, &set_token).await?;
        }
        let panes = server.probe_cmd(&["list-panes", "-a", "-F", PANE_FORMAT]);
        output.push_str(&host.run(access, &panes).await?);
    }
    Ok(output)
}

/// The binary a command's `kind` expects (tmux when absent); a Herdr or Zellij kind is refused.
pub(crate) fn family_binary(
    kind: Option<MultiplexerKind>,
) -> Result<Option<crate::tmux_server::Binary>> {
    kind.map(|kind| {
        kind.binary()
            .ok_or_else(|| SshError::new("invalid_target", "Use the tmux or rmux workspace tree"))
    })
    .transpose()
}

/// The host a tmux-family command runs on and the server it addresses; `kind` names the family (tmux when absent).
pub(crate) async fn tmux_target(
    state: &AppState,
    local: &LocalState,
    session_id: &str,
    requested: Option<&str>,
    kind: Option<MultiplexerKind>,
    access: &AccessLease,
) -> Result<(Host, crate::tmux_server::TmuxServer)> {
    use crate::tmux_server::TmuxServer;
    let binary = family_binary(kind)?;
    let host = Host::resolve(state, local, session_id, access).await?;
    let server = match &host {
        Host::Remote(session) => {
            crate::tmux_server::for_session(&session.bindings, requested, binary)?
        }
        #[cfg(desktop)]
        Host::Local(_) => {
            if !LOCAL_RMUX && binary == Some(crate::tmux_server::Binary::Rmux) {
                return Err(unavailable());
            }
            TmuxServer::attached_or(
                crate::local::tmux_server(local, session_id, access)
                    .map_err(|error| SshError::new("disconnected", error))?,
                requested,
                binary,
            )?
        }
    };
    Ok((host, server))
}

#[tauri::command]
pub async fn multiplexer_tree(
    state: State<'_, AppState>,
    local: State<'_, LocalState>,
    session_id: String,
    tmux_server: Option<String>,
    kind: Option<MultiplexerKind>,
    access: AccessLease,
) -> crate::ssh::AccessResult<MultiplexerTree> {
    access
        .run(async {
            let (host, server) = tmux_target(
                &state,
                &local,
                &session_id,
                tmux_server.as_deref(),
                kind,
                &access,
            )
            .await?;
            let output = match &host {
                Host::Remote(session) => crate::ssh::exec_for_access(
                    session,
                    discovery_command(
                        &server,
                        crate::herdr_backend::captured(&session.handle),
                        crate::herdr_path::admit(session, &access).await?,
                    ),
                    &access,
                )
                .await
                .map_err(host_shell)?,
                #[cfg(desktop)]
                Host::Local(_) => local_discovery(&host, &access, &server).await?,
            };
            let mut tree = parse_tree(&output)?;
            if server.binary() == crate::tmux_server::Binary::Rmux
                && crate::tmux_jump::resolve_binding(&access, &state, &local, &session_id)
                    .await
                    .is_ok_and(|(binding, _)| binding.is_live())
            {
                if let Some(tool) = tree.tools.iter_mut().find(|tool| {
                    matches!(tool.kind, MultiplexerKind::Rmux)
                        && tool.support == Support::Degraded
                        && tool.version.as_deref() == Some("0.11.0")
                }) {
                    tool.missing = &["history"];
                }
            }
            Ok(tree)
        })
        .await
}

#[tauri::command]
pub async fn tmux_action(
    state: State<'_, AppState>,
    local: State<'_, LocalState>,
    session_id: String,
    action: TmuxAction,
    tmux_server: Option<String>,
    kind: Option<MultiplexerKind>,
    access: AccessLease,
) -> crate::ssh::AccessResult<()> {
    access
        .run(async {
            let (host, server) = tmux_target(
                &state,
                &local,
                &session_id,
                tmux_server.as_deref(),
                kind,
                &access,
            )
            .await?;
            host.run(&access, &action_cmd(&action, &server)?).await?;
            Ok(())
        })
        .await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn zellij_reattach_lists_only_sessions_with_a_running_server() {
        let live = zellij_live_sessions(
            "my notes [Created 2s ago] \nold [Created 1h ago] (EXITED - attach to resurrect)\nfake [Created 1s ago] (EXITED - x) [Created 9s ago] \n",
        )
        .unwrap();
        // A name that imitates the marker is still the live session it is: the marker is read after the last age.
        assert_eq!(live, ["my notes", "fake [Created 1s ago] (EXITED - x)"]);
        assert!(zellij_live_sessions("").unwrap().is_empty());
        assert!(zellij_live_sessions("garbage\n").is_err());
    }
    #[test]
    fn rex_takes_only_exact_block_ids_and_never_runs_on_this_device() {
        let block = "block:00000000-0000-7000-8000-000000000002";
        let entry = reattach_entry(MultiplexerKind::Rex, block);
        assert_eq!(
            entry.command().unwrap(),
            format!("lazysh-agent rex attach '{block}'")
        );
        assert!(entry.argv().is_err());
        for name in [
            "shell",
            "block:x; id",
            "session:00000000-0000-7000-8000-000000000001",
        ] {
            assert!(reattach_entry(MultiplexerKind::Rex, name)
                .command()
                .is_err());
        }
        let listed = persistent_sessions(
            MultiplexerKind::Rex,
            &serde_json::json!({"sessions":[{"label":"work","blocks":[{"id":block,"label":""}]}]})
                .to_string(),
        )
        .unwrap();
        assert_eq!(
            serde_json::to_value(listed).unwrap(),
            serde_json::json!([{"name":block,"label":"work"}])
        );
        assert!(persistent_sessions(
            MultiplexerKind::Rex,
            r#"{"sessions":[{"label":"","blocks":[{"id":"-rf","label":""}]}]}"#
        )
        .is_err());
    }
    #[test]
    fn zellij_reattach_quotes_a_hostile_name_and_never_creates() {
        let hostile = "a'$(touch pwned);`id`\"x";
        let command = reattach_entry(MultiplexerKind::Zellij, hostile)
            .command()
            .unwrap();
        assert_eq!(command, "zellij attach 'a'\\''$(touch pwned);`id`\"x'");
        assert!(reattach_entry(MultiplexerKind::Zellij, "-c")
            .command()
            .is_err());
        assert!(reattach_entry(MultiplexerKind::Zellij, "a\nb")
            .command()
            .is_err());
    }
    #[cfg(unix)]
    use std::os::unix::fs::PermissionsExt;
    #[test]
    fn typed_entry_keeps_namespace_and_creation_policy_without_a_command_interface() {
        let entry: Entry = serde_json::from_value(
            serde_json::json!({"kind":"tmux","name":"work 'literal;","tmuxServer":"named 'server"}),
        )
        .unwrap();
        assert!(!entry.create_if_missing);
        let command = entry.command().unwrap();
        assert!(command.contains("tmux -u -L 'named '\\''server'"));
        assert!(entry
            .preflight_command(Default::default(), false)
            .unwrap()
            .contains("has-session"));
        assert!(!entry
            .preflight_command(Default::default(), false)
            .unwrap()
            .contains("new-session"));
        let zellij: Entry =
            serde_json::from_value(serde_json::json!({"kind":"zellij","name":"existing"})).unwrap();
        assert_eq!(zellij.command().unwrap(), "zellij attach 'existing'");
        for invalid in [
            serde_json::json!({"kind":"herdr","name":"work","tmuxServer":"other"}),
            serde_json::json!({"kind":"tmux","name":"work","tmuxServer":"/tmp/socket"}),
            serde_json::json!({"kind":"herdr","name":"../other"}),
            serde_json::json!({"kind":"zellij","name":"--option"}),
        ] {
            assert!(serde_json::from_value::<Entry>(invalid)
                .unwrap()
                .validate()
                .is_err());
        }
        assert!(serde_json::from_value::<Entry>(
            serde_json::json!({"kind":"herdr","name":"work","command":"arbitrary"})
        )
        .is_err());
    }
    #[cfg(unix)]
    #[test]
    fn default_entry_refuses_missing_and_unrunnable_tools_before_attachment() {
        use std::{os::unix::fs::PermissionsExt, process::Command};
        let tools = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink("/bin/sh", tools.path().join("sh")).unwrap();
        for (kind, tool) in [
            (MultiplexerKind::Tmux, "tmux"),
            (MultiplexerKind::Rmux, "rmux"),
            (MultiplexerKind::Herdr, "herdr"),
            (MultiplexerKind::Zellij, "zellij"),
        ] {
            let command = default_entry_command(kind, "literal-session").unwrap();
            let run = || {
                Command::new("/bin/sh")
                    .args(["-c", &command])
                    .env_clear()
                    .env("PATH", tools.path())
                    .output()
                    .unwrap()
            };
            assert!(!run().status.success(), "missing {tool} must fail");
            let binary = tools.path().join(tool);
            std::fs::write(&binary, "#!/bin/sh\nexit 70\n").unwrap();
            std::fs::set_permissions(&binary, std::fs::Permissions::from_mode(0o700)).unwrap();
            assert!(!run().status.success(), "unrunnable {tool} must fail");
            std::fs::remove_file(binary).unwrap();
        }
        assert!(default_entry_command(MultiplexerKind::Tmux, "bad:name").is_err());
        assert!(default_entry_command(MultiplexerKind::Tmux, "bad.name").is_err());
        assert!(default_entry_command(MultiplexerKind::Zellij, "--flag").is_err());
    }
    #[cfg(unix)]
    #[test]
    fn entry_preflight_reports_a_vanished_session_apart_from_an_unusable_tool() {
        use std::{os::unix::fs::PermissionsExt, process::Command};
        let tools = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink("/bin/sh", tools.path().join("sh")).unwrap();
        let entry = Entry {
            kind: MultiplexerKind::Rmux,
            name: "saved".into(),
            tmux_server: Some("lab".into()),
            create_if_missing: false,
            backend: None,
        };
        let command = entry.preflight_command(Default::default(), false).unwrap();
        let status = || {
            Command::new("/bin/sh")
                .args(["-c", &command])
                .env_clear()
                .env("PATH", tools.path())
                .output()
                .unwrap()
                .status
                .code()
        };
        // `command -v` reports a missing tool as 1 in bash and 127 in dash: either one, never "session missing" or success.
        let refused = |code: Option<i32>| matches!(code, Some(code) if code != 0 && code != SESSION_MISSING_STATUS as i32);
        assert!(refused(status()), "no rmux on the host");
        let stub = tools.path().join("rmux");
        let install = |script: &str| {
            std::fs::write(&stub, script).unwrap();
            std::fs::set_permissions(&stub, std::fs::Permissions::from_mode(0o700)).unwrap();
        };
        install("#!/bin/sh\nexit 70\n");
        assert!(refused(status()), "an rmux that fails its capability probe");
        // The stub admits the capability probe and finds the session only while `alive` exists beside it.
        install(
            "#!/bin/sh\ncase \"$*\" in *capabilities*) exit 0;; *has-session*) test -e \"${0%/*}/alive\"; exit $?;; esac\nexit 9\n",
        );
        assert_eq!(status(), Some(SESSION_MISSING_STATUS as i32));
        std::fs::write(tools.path().join("alive"), "").unwrap();
        assert_eq!(status(), Some(0));
    }
    /// Makes the host tools a discovery script may call visible on a `PATH` that holds only stub multiplexers.
    #[cfg(unix)]
    fn link_system_tools(directory: &std::path::Path, names: &[&str]) {
        for name in names {
            let real = std::process::Command::new("/bin/sh")
                .args(["-c", &format!("command -v {name}")])
                .output()
                .unwrap();
            std::os::unix::fs::symlink(
                String::from_utf8(real.stdout).unwrap().trim(),
                directory.join(name),
            )
            .unwrap();
        }
    }
    /// Runs the product discovery script against stub tools and returns the parsed tree and the commands they saw.
    #[cfg(unix)]
    fn discover(tools: &[(&str, &str)]) -> (serde_json::Value, String) {
        use std::{os::unix::fs::PermissionsExt, process::Command};
        let dir = tempfile::tempdir().unwrap();
        let calls = dir.path().join("calls");
        for (name, body) in tools {
            let path = dir.path().join(name);
            std::fs::write(
                &path,
                format!(
                    "#!/bin/sh\nprintf '%s %s\\n' {name} \"$*\" >> {}\n{body}\n",
                    quote(calls.to_str().unwrap())
                ),
            )
            .unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).unwrap();
        }
        link_system_tools(dir.path(), &["sh", "head", "sed"]);
        let output = Command::new("/bin/sh")
            .args([
                "-c",
                &discovery_command(
                    &crate::tmux_server::TmuxServer::default(),
                    Default::default(),
                    false,
                ),
            ])
            .env_clear()
            .env("PATH", dir.path())
            .output()
            .unwrap();
        assert!(output.status.success(), "{output:?}");
        let tree =
            serde_json::to_value(parse_tree(&String::from_utf8(output.stdout).unwrap()).unwrap())
                .unwrap();
        (tree, std::fs::read_to_string(calls).unwrap())
    }
    #[cfg(unix)]
    #[test]
    fn discovery_script_reports_installed_versions_without_starting_a_server() {
        let (tree, calls) = discover(&[
            (
                "tmux",
                "case \"$*\" in -V) echo 'tmux 3.2a';; *has-session*) exit 1;; *) exit 9;; esac",
            ),
            ("zellij", "echo 'zellij 0.45.1'"),
        ]);
        assert_eq!(
            (
                &tree["tmuxAvailable"],
                &tree["herdrAvailable"],
                &tree["zellijAvailable"]
            ),
            (
                &serde_json::json!(true),
                &serde_json::json!(false),
                &serde_json::json!(true)
            )
        );
        assert_eq!(tree["tools"][0]["version"], "3.2a");
        assert_eq!(tree["tools"][0]["support"], "degraded");
        assert_eq!(tree["tools"][1]["support"], "full");
        assert_eq!(
            calls,
            "tmux -V\nzellij --version\ntmux -u -L default has-session\n"
        );
    }
    /// A shell body that answers `herdr --version` like 0.9.5 and `herdr api schema` with `schema`.
    #[cfg(unix)]
    fn herdr_printing(schema: &str) -> String {
        format!("case \"$*\" in --version) echo 'herdr 0.9.5';; 'api schema') {schema};; *) exit 9;; esac")
    }
    #[cfg(unix)]
    #[test]
    fn herdr_api_schema_version_gates_full_support_without_starting_a_server() {
        for (schema, shown, support) in [
            (
                "printf 'Herdr API schema\\nprotocol: 22\\nschema_version: 1\\nschemas: x\\n'",
                Some(1),
                "full",
            ),
            (
                "printf 'Herdr API schema\\nprotocol: 22\\nschema_version: 2\\nschemas: x\\n'",
                Some(2),
                "degraded",
            ),
            // An unreadable schema keeps the version verdict: the issue only degrades a readable mismatch.
            ("exit 2", None, "full"),
            ("printf 'schema_version: new\\n'", None, "full"),
        ] {
            let (tree, calls) = discover(&[("herdr", &herdr_printing(schema))]);
            let herdr = &tree["tools"][0];
            assert_eq!(herdr["version"], "0.9.5", "{schema}");
            assert_eq!(herdr["support"], support, "{schema}");
            assert_eq!(
                herdr.get("schemaVersion"),
                shown.map(Into::into).as_ref(),
                "{schema}"
            );
            assert_eq!(
                herdr["missing"].as_array().unwrap().is_empty(),
                support == "full",
                "{schema}"
            );
            // Only the two print-only commands run: nothing talks to or starts a Herdr server.
            assert_eq!(calls, "herdr --version\nherdr api schema\n", "{schema}");
        }
    }
    #[cfg(unix)]
    #[test]
    #[ignore = "requires LAZYSH_TEST_HERDR_STOCK, the same-run stock Herdr binary"]
    fn real_herdr_api_schema_gates_discovery_support() {
        let binary = std::env::var("LAZYSH_TEST_HERDR_STOCK").unwrap();
        let line = lazysh_common::test_support::successful_output(
            std::process::Command::new(&binary)
                .arg("--version")
                .env_clear(),
        );
        let version = line.lines().next().unwrap().strip_prefix("herdr ").unwrap();
        let real = quote(&binary);
        // The binary is real; the second stub only changes the schema number it prints.
        let changed = format!("if [ \"$1 $2\" = 'api schema' ]; then {real} \"$@\" | sed 's/^schema_version: 1$/schema_version: 2/'; else exec {real} \"$@\"; fi");
        for (body, schema, support) in [
            (format!("exec {real} \"$@\""), 1, "full"),
            (changed, 2, "degraded"),
        ] {
            let (tree, calls) = discover(&[("herdr", &body)]);
            let herdr = &tree["tools"][0];
            eprintln!("real Herdr discovery record: {herdr}");
            assert_eq!(herdr["version"], version);
            assert_eq!(herdr["schemaVersion"], schema);
            assert_eq!(herdr["support"], support);
            assert_eq!(calls, "herdr --version\nherdr api schema\n");
        }
    }
    #[cfg(unix)]
    #[test]
    fn rmux_discovery_never_starts_a_daemon_and_reports_a_stale_one() {
        use std::{os::unix::fs::PermissionsExt, process::Command};
        let tools = tempfile::tempdir().unwrap();
        let calls = tools.path().join("calls");
        let stale = tools.path().join("stale");
        let stub = format!(
            r#"#!/bin/sh
printf '%s\n' "$*" >> {calls}
case "$*" in
  "capabilities --json") printf '{{\n  "version": "0.10.0",\n  "binary_contract_version": 1,\n  "wire_version": 8,\n  "public_contract": ["cli", "control-mode"],\n  "control_mode": {{"entrypoint": "rmux -C"}}\n}}\n';;
  *list-sessions*) if [ -e {stale} ]; then echo 'rmux: unsupported RMUX wire version 7; supported range is 8..=8' >&2; exit 1; fi; echo 'work: 1 windows';;
  *set-option*) ;;
  *list-panes*) printf '$0\twork\t@1\t0\tsh\t1\t%%0\t0\t1\tsh\t/tmp\t\t80\t24\tsh\n';;
  *) exit 9;;
esac
"#,
            calls = quote(calls.to_str().unwrap()),
            stale = quote(stale.to_str().unwrap())
        );
        let path = tools.path().join("rmux");
        std::fs::write(&path, stub).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).unwrap();
        link_system_tools(tools.path(), &["sh", "head", "tr", "grep"]);
        let discover = |server: &crate::tmux_server::TmuxServer| {
            let output = Command::new("/bin/sh")
                .args(["-c", &discovery_command(server, Default::default(), false)])
                .env_clear()
                .env("PATH", tools.path())
                .output()
                .unwrap();
            assert!(output.status.success(), "{output:?}");
            serde_json::to_value(parse_tree(&String::from_utf8(output.stdout).unwrap()).unwrap())
                .unwrap()
        };
        let rmux = crate::tmux_server::TmuxServer::parse_for(
            crate::tmux_server::Binary::Rmux,
            Some("a b"),
        )
        .unwrap();
        let tree = discover(&rmux);
        assert_eq!(
            (&tree["tmuxAvailable"], &tree["rmuxAvailable"]),
            (&serde_json::json!(false), &serde_json::json!(true))
        );
        assert_eq!(tree["tools"][0]["support"], "degraded");
        assert_eq!(tree["sessions"][0]["windows"][0]["panes"][0]["id"], "%0");
        // Browsing a tmux server still probes rmux, in its default namespace.
        let tree = discover(&crate::tmux_server::TmuxServer::default());
        assert_eq!(tree["rmuxAvailable"], true);
        assert_eq!(tree["sessions"], serde_json::json!([]));
        std::fs::write(&stale, "").unwrap();
        let tree = discover(&rmux);
        assert_eq!(tree["tools"][0]["support"], "unsupported");
        assert_eq!(tree["tools"][0]["reason"], "daemonWire");
        let log = std::fs::read_to_string(calls).unwrap();
        let calls = log.lines().collect::<Vec<_>>();
        assert!(calls.contains(&"capabilities --json"));
        for call in calls.iter().filter(|call| **call != "capabilities --json") {
            assert!(
                call.starts_with("-u -N -L "),
                "discovery must never start a daemon: {call}"
            );
            assert!(
                !call.contains("new-session") && !call.contains("attach"),
                "{call}"
            );
        }
        assert!(calls.contains(&"-u -N -L a b list-sessions"));
        assert!(calls
            .iter()
            .any(|call| call.starts_with("-u -N -L a b list-panes -a -F ")));
    }
    #[test]
    fn rmux_reuses_the_tmux_command_stack_with_its_own_binary() {
        let entry: Entry = serde_json::from_value(
            serde_json::json!({"kind":"rmux","name":"work 'literal;","tmuxServer":"named 'server"}),
        )
        .unwrap();
        assert_eq!(
            entry.command().unwrap(),
            "rmux -u -L 'named '\\''server' attach-session -t '=work '\\''literal\\;'"
        );
        let preflight = entry.preflight_command(Default::default(), false).unwrap();
        assert!(preflight.contains("rmux capabilities --json"));
        assert!(!preflight.contains("rmux -V") && !preflight.contains("tmux"));
        assert!(preflight.contains("has-session") && !preflight.contains("new-session"));
        assert_eq!(
            attach_command(MultiplexerKind::Rmux, "work").unwrap(),
            "rmux -u -L 'default' attach-session -t '=work'"
        );
        assert!(default_entry_command(MultiplexerKind::Rmux, "created")
            .unwrap()
            .contains("new-session -d -s"));
        for invalid in [
            serde_json::json!({"kind":"rmux","name":"work","tmuxServer":"/tmp/socket"}),
            serde_json::json!({"kind":"rmux","name":""}),
        ] {
            assert!(serde_json::from_value::<Entry>(invalid)
                .unwrap()
                .validate()
                .is_err());
        }
        let rmux = crate::tmux_server::TmuxServer::parse_for(
            crate::tmux_server::Binary::Rmux,
            Some("lab"),
        )
        .unwrap();
        assert_eq!(
            action_command_for(
                &TmuxAction::SelectWindow {
                    target: "@3".into()
                },
                &rmux
            )
            .unwrap(),
            "rmux -u -L lab select-window -t @3"
        );
        // tmux expands `#` in names, so it is doubled for tmux; rmux stores what it is given.
        let create = TmuxAction::CreateSession {
            name: "a#(b)".into(),
            directory: "/w#1".into(),
        };
        assert_eq!(
            action_command_for(&create, &rmux).unwrap(),
            "rmux -u -L lab new-session -d -s 'a#(b)' -c '#{l:/w##1}'"
        );
        // rmux receives a literal format for each start directory.
        let split = |directory: &str| {
            action_command_for(
                &TmuxAction::SplitPane {
                    target: "%1".into(),
                    horizontal: true,
                    directory: directory.into(),
                },
                &rmux,
            )
            .unwrap()
        };
        assert!(split("/w#{x}##").ends_with("-c '#{l:/w##{x#}####}'"));
        assert!(split("/w#(y)##").ends_with("-c '#{l:/w##(y)####}'"));
        // All three actions use the same literal encoding.
        assert!(action_command_for(&create, &rmux)
            .unwrap()
            .ends_with("-c '#{l:/w##1}'"));
        assert!(action_command(&create)
            .unwrap()
            .ends_with("new-session -d -s 'a##(b)' -c '/w##1'"));
        assert!(persistent_sessions(MultiplexerKind::Rmux, "").is_err());
    }
    #[test]
    fn validates_targets_and_quotes_names_and_format_directories() {
        assert_eq!(
            attach_command(MultiplexerKind::Zellij, "named").unwrap(),
            "zellij attach --create 'named'"
        );
        assert!(attach_command(MultiplexerKind::Zellij, "--bad").is_err());
        let sessions = persistent_sessions(MultiplexerKind::Herdr, r#"{"sessions":[{"name":"running","running":true},{"name":"stopped","running":false}]}"#).unwrap();
        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0].name, "running");
        assert!(action_command(&TmuxAction::SelectPane {
            target: "%1;kill-server".into()
        })
        .is_err());
        assert!(action_command(&TmuxAction::CreateSession {
            name: "x\n".into(),
            directory: ".".into()
        })
        .is_err());
        let command = action_command(&TmuxAction::CreateSession {
            name: "a'$(touch nope)".into(),
            directory: "/work/#(touch nope)".into(),
        })
        .unwrap();
        assert_eq!(
            command,
            "tmux -u -L default new-session -d -s 'a'\\''$(touch nope)' -c '/work/##(touch nope)'"
        );
    }
    /// Kills the isolated tmux server a test started, even when the test panics.
    #[cfg(unix)]
    struct TmuxServer<'a>(&'a crate::host::tests::local::Isolated, String);
    #[cfg(unix)]
    impl Drop for TmuxServer<'_> {
        fn drop(&mut self) {
            let _ = self
                .0
                .command("tmux")
                .args(["-L", &self.1, "kill-server"])
                .output();
        }
    }
    #[cfg(unix)]
    #[tokio::test]
    #[ignore = "requires pinned rmux on PATH; runs an isolated temporary daemon"]
    async fn real_local_session_discovers_rmux_without_starting_a_daemon() {
        use crate::host::tests::local::{lease, ok, Isolated};
        use tauri::Manager;
        let home = Isolated::new();
        let (app, id) = home
            .session_with(&[("RMUX_TMPDIR", home.path().to_str().unwrap())])
            .await;
        let server = format!("ls-{}", uuid::Uuid::new_v4().simple());
        struct Stop<'a>(&'a Isolated, &'a str);
        impl Drop for Stop<'_> {
            fn drop(&mut self) {
                let _ = self
                    .0
                    .command("rmux")
                    .env("RMUX_TMPDIR", self.0.path())
                    .args(["-L", self.1, "kill-server"])
                    .output();
            }
        }
        let _stop = Stop(&home, &server);
        let tree = || {
            ok(multiplexer_tree(
                app.state(),
                app.state(),
                id.clone(),
                Some(server.clone()),
                Some(MultiplexerKind::Rmux),
                lease(),
            ))
        };
        assert!(
            local_rmux_available().await,
            "the pinned capability record must be admitted"
        );
        let empty = tree().await;
        assert!(empty.rmux_available && empty.sessions.is_empty());
        assert!(empty
            .tools
            .iter()
            .any(|tool| matches!(tool.kind, MultiplexerKind::Rmux)
                && tool.support == Support::Degraded));
        assert!(
            !std::fs::read_dir(home.path()).unwrap().any(|entry| entry
                .unwrap()
                .file_name()
                .to_string_lossy()
                .starts_with("rmux-")),
            "discovery started a daemon"
        );
        let status = home
            .command("rmux")
            .env("RMUX_TMPDIR", home.path())
            .args(["-L", &server, "new-session", "-d", "-s", "owned"])
            .status()
            .unwrap();
        assert!(status.success());
        let listed = tree().await;
        assert_eq!(listed.sessions[0].name, "owned");
        let session = listed.sessions[0].id.clone();
        ok(tmux_action(
            app.state(),
            app.state(),
            id.clone(),
            TmuxAction::CreateWindow {
                target: session,
                name: "second".into(),
                directory: home.path().to_str().unwrap().into(),
            },
            Some(server.clone()),
            Some(MultiplexerKind::Rmux),
            lease(),
        ))
        .await;
        assert_eq!(tree().await.sessions[0].windows.len(), 2);
    }
    #[cfg(unix)]
    #[tokio::test]
    #[ignore = "requires tmux on PATH; runs an isolated temporary server"]
    async fn real_local_session_discovers_tmux_and_applies_actions_with_literal_names() {
        use crate::host::tests::local::{lease, ok, Isolated};
        use tauri::Manager;
        let home = Isolated::new();
        let (app, id) = home.session().await;
        let server = format!("ls-{}", uuid::Uuid::new_v4().simple());
        let _server = TmuxServer(&home, server.clone());
        let tree = || {
            ok(multiplexer_tree(
                app.state(),
                app.state(),
                id.clone(),
                Some(server.clone()),
                None,
                lease(),
            ))
        };
        let act = |action| {
            ok(tmux_action(
                app.state(),
                app.state(),
                id.clone(),
                action,
                Some(server.clone()),
                None,
                lease(),
            ))
        };
        // No server runs yet: tmux is found by its PATH lookup and no session is listed.
        let before = tree().await;
        assert!(before.tmux_available && before.sessions.is_empty());
        assert!(before
            .tools
            .iter()
            .any(|tool| matches!(tool.kind, MultiplexerKind::Tmux)));
        // Herdr runs through the same lookup; with no server running it lists no session.
        if before.herdr_available {
            let herdr = ok(multiplexer_sessions(
                app.state(),
                app.state(),
                id.clone(),
                MultiplexerKind::Herdr,
                lease(),
            ))
            .await;
            assert!(herdr.is_empty());
        }
        let work = home.path().join("work dir 'q'");
        std::fs::create_dir(&work).unwrap();
        let directory = work.to_str().unwrap().to_owned();
        let name = "literal 'quote' \"double\" $(touch nope)#(printf bad);".to_owned();
        act(TmuxAction::CreateSession {
            name: name.clone(),
            directory: directory.clone(),
        })
        .await;
        let after = tree().await;
        assert_eq!(after.sessions.len(), 1);
        assert_eq!(after.sessions[0].name, name);
        assert_eq!(after.sessions[0].windows[0].panes[0].path, directory);
        assert!(!home.path().join("nope").exists());
        let (session, pane) = (
            after.sessions[0].id.clone(),
            after.sessions[0].windows[0].panes[0].id.clone(),
        );
        act(TmuxAction::SplitPane {
            target: pane.clone(),
            horizontal: true,
            directory: directory.clone(),
        })
        .await;
        act(TmuxAction::ZoomPane {
            target: pane.clone(),
        })
        .await;
        act(TmuxAction::SelectPane { target: pane }).await;
        act(TmuxAction::CreateWindow {
            target: session.clone(),
            name: "second".into(),
            directory,
        })
        .await;
        act(TmuxAction::RenameSession {
            target: session,
            name: "renamed;".into(),
        })
        .await;
        let tree_now = tree().await;
        let session = &tree_now.sessions[0];
        assert_eq!(
            (session.name.as_str(), session.windows.len()),
            ("renamed;", 2)
        );
        assert_eq!(session.windows[0].panes.len(), 2);
        let window = session.windows[1].id.clone();
        act(TmuxAction::RenameWindow {
            target: window.clone(),
            name: "new #{session_name} title;".into(),
        })
        .await;
        act(TmuxAction::SelectWindow { target: window }).await;
        let tree_now = tree().await;
        assert_eq!(
            tree_now.sessions[0].windows[1].name,
            "new #{session_name} title;"
        );
        assert!(tree_now.sessions[0].windows[1].active);
        let listed = ok(crate::ssh::list_multiplexer_sessions(
            lease(),
            app.state(),
            app.state(),
            id.clone(),
            Some(server.clone()),
            None,
        ))
        .await;
        assert_eq!(listed.len(), 1);
        let listed = serde_json::to_value(&listed[0]).unwrap();
        assert_eq!(
            (&listed["name"], &listed["windows"], &listed["attached"]),
            (&"renamed;".into(), &2.into(), &false.into())
        );
        // The sheet after a row connect shows each session's age.
        assert!(listed["created"]
            .as_u64()
            .is_some_and(|seconds| seconds > 0));
        // Another named server is another namespace: it knows none of these sessions.
        let other = ok(multiplexer_tree(
            app.state(),
            app.state(),
            id.clone(),
            Some("ls-other".into()),
            None,
            lease(),
        ))
        .await;
        assert!(other.sessions.is_empty());
    }
    #[test]
    #[ignore = "requires tmux on PATH; runs an isolated temporary server"]
    fn real_tmux_lifecycle_and_literal_names() {
        lifecycle_and_literal_names(crate::tmux_server::Binary::Tmux);
    }
    #[test]
    #[ignore = "requires the pinned rmux on PATH; runs an isolated temporary daemon"]
    fn real_rmux_lifecycle_and_literal_names() {
        lifecycle_and_literal_names(crate::tmux_server::Binary::Rmux);
    }
    /// Drives product discovery and every `TmuxAction` against a real server; the parsed tree must equal the binary's own `list-panes -a`.
    fn lifecycle_and_literal_names(binary: crate::tmux_server::Binary) {
        use crate::tmux_server::{Binary, TmuxServer};
        use std::process::Command;
        let temp = tempfile::tempdir().unwrap();
        let socket = temp.path().join("tmux.sock");
        let server = TmuxServer::default_for(binary);
        // tmux gets an explicit socket path; rmux resolves `-L` under RMUX_TMPDIR, so the product prefix runs unchanged.
        let scoped = |command: String| {
            let command = match binary {
                Binary::Tmux => command.replacen(
                    "tmux ",
                    &format!("tmux -f /dev/null -S {} ", quote(socket.to_str().unwrap())),
                    1,
                ),
                Binary::Rmux => command,
            };
            let mut process = Command::new("sh");
            process.arg("-c").arg(command).env_remove("TMUX");
            // rmux gets a private home, a plain shell and its own socket directory; the tmux case keeps the environment it always ran in.
            if matches!(binary, Binary::Rmux) {
                process
                    .env_remove("RMUX")
                    .env("HOME", temp.path())
                    .env("SHELL", "/bin/sh")
                    .env("RMUX_TMPDIR", temp.path());
            }
            process
        };
        let run =
            |command: String| lazysh_common::test_support::successful_output(&mut scoped(command));
        let read_tree = || {
            // As a discovery read does: name the server (rmux exits 1 when it is already named), then list its panes.
            run(format!(
                "{} set-option -s -o -q {SERVER_TOKEN} {}{}",
                server.prefix(),
                fresh_server_token(),
                if matches!(binary, Binary::Rmux) {
                    " || true"
                } else {
                    ""
                }
            ));
            let rows = run(format!(
                "{} list-panes -a -F {}",
                server.prefix(),
                quote(PANE_FORMAT)
            ));
            let tree =
                parse_tree(&format!("tmux\t1\t\nherdr\t0\nzellij\t0\nrmux\t0\n{rows}")).unwrap();
            if matches!(binary, Binary::Rmux) {
                let product =
                    parse_tree(&run(discovery_command(&server, Default::default(), false)))
                        .unwrap();
                let product = serde_json::to_value(&product).unwrap();
                // A pane's command changes from the multiplexer to its shell while it starts, and rmux names an unnamed
                // window after that command, so two reads never compare either; an explicit window name is asserted below.
                let stable = |value: serde_json::Value| {
                    let mut sessions = value["sessions"].clone();
                    for session in sessions.as_array_mut().unwrap() {
                        for window in session["windows"].as_array_mut().unwrap() {
                            window["name"] = serde_json::Value::Null;
                            for pane in window["panes"].as_array_mut().unwrap() {
                                pane["command"] = serde_json::Value::Null;
                            }
                        }
                    }
                    sessions
                };
                assert_eq!(
                    stable(product.clone()),
                    stable(serde_json::to_value(&tree).unwrap())
                );
                assert_eq!(product["rmuxAvailable"], true);
                let rmux = product["tools"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|tool| tool["kind"] == "rmux")
                    .unwrap();
                assert_eq!(rmux["support"], "degraded", "{rmux}");
            }
            tree
        };
        struct Server(Binary, std::path::PathBuf, std::path::PathBuf);
        impl Drop for Server {
            fn drop(&mut self) {
                let mut kill = Command::new(self.0.name());
                match self.0 {
                    Binary::Tmux => kill.arg("-S").arg(&self.1),
                    Binary::Rmux => kill.args(["-L", "default"]).env("RMUX_TMPDIR", &self.2),
                };
                let _ = kill.arg("kill-server").output();
            }
        }
        let _server = Server(binary, socket.clone(), temp.path().to_owned());
        let directory = temp.path().to_str().unwrap().to_owned();
        let name = "literal'$(touch nope)#(printf bad);".to_owned();
        run(action_command_for(
            &TmuxAction::CreateSession {
                name: name.clone(),
                directory: directory.clone(),
            },
            &server,
        )
        .unwrap());
        let tree = read_tree();
        assert_eq!(tree.sessions[0].name, name);
        assert!(!temp.path().join("nope").exists());
        let session = tree.sessions[0].id.clone();
        let pane = tree.sessions[0].windows[0].panes[0].id.clone();
        run(action_command_for(
            &TmuxAction::SplitPane {
                target: pane.clone(),
                horizontal: true,
                directory: directory.clone(),
            },
            &server,
        )
        .unwrap());
        run(action_command_for(
            &TmuxAction::ZoomPane {
                target: pane.clone(),
            },
            &server,
        )
        .unwrap());
        run(action_command_for(&TmuxAction::SelectPane { target: pane }, &server).unwrap());
        run(action_command_for(
            &TmuxAction::CreateWindow {
                target: session.clone(),
                name: "second".into(),
                directory,
            },
            &server,
        )
        .unwrap());
        run(action_command_for(
            &TmuxAction::RenameSession {
                target: session,
                name: "renamed".into(),
            },
            &server,
        )
        .unwrap());
        let tree = read_tree();
        assert_eq!(tree.sessions[0].name, "renamed");
        assert_eq!(tree.sessions[0].windows.len(), 2);
        // Selecting a pane that is not in the shown window brings its window forward and makes that pane the active one.
        run(action_command_for(
            &TmuxAction::SplitPane {
                target: tree.sessions[0].windows[1].panes[0].id.clone(),
                horizontal: false,
                directory: temp.path().to_str().unwrap().to_owned(),
            },
            &server,
        )
        .unwrap());
        let tree = read_tree();
        assert!(tree.sessions[0].windows[0].active && !tree.sessions[0].windows[1].active);
        let hidden = tree.sessions[0].windows[1]
            .panes
            .iter()
            .find(|pane| !pane.active)
            .unwrap()
            .id
            .clone();
        run(action_command_for(
            &TmuxAction::SelectPane {
                target: hidden.clone(),
            },
            &server,
        )
        .unwrap());
        let tree = read_tree();
        assert!(!tree.sessions[0].windows[0].active && tree.sessions[0].windows[1].active);
        let shown = tree.sessions[0].windows[1]
            .panes
            .iter()
            .find(|pane| pane.active)
            .unwrap();
        assert_eq!(shown.id, hidden);
        let window = &tree.sessions[0].windows[1].id;
        run(action_command_for(
            &TmuxAction::RenameWindow {
                target: window.clone(),
                name: "new #{session_name} title;".into(),
            },
            &server,
        )
        .unwrap());
        run(action_command_for(
            &TmuxAction::SelectWindow {
                target: window.clone(),
            },
            &server,
        )
        .unwrap());
        let tree = read_tree();
        assert_eq!(
            tree.sessions[0].windows[1].name,
            "new #{session_name} title;"
        );
        let first = tree.sessions[0].windows[0].id.clone();
        run(action_command_for(
            &TmuxAction::CloseWindow {
                target: window.clone(),
            },
            &server,
        )
        .unwrap());
        let tree = read_tree();
        assert_eq!(
            tree.sessions[0]
                .windows
                .iter()
                .map(|w| w.id.clone())
                .collect::<Vec<_>>(),
            vec![first]
        );
        // The window is gone: closing it again fails and takes nothing else with it.
        let again = scoped(
            action_command_for(
                &TmuxAction::CloseWindow {
                    target: window.clone(),
                },
                &server,
            )
            .unwrap(),
        )
        .output()
        .unwrap();
        assert!(!again.status.success());
        assert_eq!(read_tree().sessions[0].windows.len(), 1);
        {
            // History reads the pane's scrollback from the multiplexer, not from a client: line 1 survives 5000 lines.
            run(format!(
                "{} set-option -g history-limit 50000",
                server.prefix()
            ));
            run(action_command_for(
                &TmuxAction::CreateSession {
                    name: "history".into(),
                    directory: temp.path().to_str().unwrap().to_owned(),
                },
                &server,
            )
            .unwrap());
            // `echo &&` puts line 1 on its own row: typed before the shell prints its prompt, a bare `seq` starts on the prompt's row ("$ 1").
            run(format!(
                "{} send-keys -t '=history:' 'echo && seq 1 5000' Enter",
                server.prefix()
            ));
            let history = crate::multiplexer_history::read_numbered_5000(
                || {
                    run(
                        history_command("history", &server, crate::multiplexer_history::MAX_LINES)
                            .unwrap(),
                    )
                },
                None,
            );
            assert!(!history.truncated);
            assert!(history.text.lines().any(|line| line == "1"));
            assert!(history.lines >= 5000);
            // The history session is done: the layout actions below run in the one session the test built.
            run(format!("{} kill-session -t '=history:'", server.prefix()));
        }
        let action_command = |action: &TmuxAction| action_command_for(action, &server);
        // Pane title, geometry and close, each read back from the parsed tree.
        let tree = read_tree();
        let live = || {
            read_tree()
                .server_token
                .expect("the server carries its token")
        };
        let first = &tree.sessions[0].windows[0];
        assert_eq!(first.panes.len(), 2);
        let (left, right) = (first.panes[0].id.clone(), first.panes[1].id.clone());
        // The earlier zoom is still on: undo it so both panes have their own geometry.
        run(action_command(&TmuxAction::ZoomPane {
            target: left.clone(),
        })
        .unwrap());
        run(action_command(&TmuxAction::RenamePane {
            target: left.clone(),
            title: "build #{pane_id} 'x';$(touch nope)".into(),
            server: live(),
        })
        .unwrap());
        let widths = |tree: &MultiplexerTree| {
            let panes = &tree.sessions[0].windows[0].panes;
            (panes[0].width, panes[1].width)
        };
        let before = read_tree();
        assert_eq!(
            before.sessions[0].windows[0].panes[0].title,
            "build #{pane_id} 'x';$(touch nope)"
        );
        assert!(!temp.path().join("nope").exists());
        run(action_command(&TmuxAction::ResizePane {
            target: left,
            direction: ResizeDirection::Right,
            amount: 5,
            server: live(),
        })
        .unwrap());
        let (grown, shrunk) = widths(&read_tree());
        assert_eq!(
            (grown, shrunk),
            (widths(&before).0 + 5, widths(&before).1 - 5)
        );
        run(action_command(&TmuxAction::ClosePane {
            target: right.clone(),
            server: live(),
        })
        .unwrap());
        let panes = read_tree().sessions[0].windows[0].panes.len();
        assert_eq!(panes, 1);
        // A pane that is gone is refused by tmux and nothing else is touched.
        let again = scoped(
            action_command(&TmuxAction::ClosePane {
                target: right,
                server: live(),
            })
            .unwrap(),
        )
        .output()
        .unwrap();
        assert!(!again.status.success());
        let tree = read_tree();
        assert_eq!(tree.sessions[0].windows[0].panes.len(), 1);
        let doomed = tree.sessions[0].id.clone();
        run(action_command(&TmuxAction::CreateSession {
            name: "second".into(),
            directory: temp.path().to_str().unwrap().into(),
        })
        .unwrap());
        run(action_command(&TmuxAction::CloseSession {
            target: doomed,
            server: live(),
        })
        .unwrap());
        let tree = read_tree();
        assert_eq!(
            tree.sessions
                .iter()
                .map(|s| s.name.as_str())
                .collect::<Vec<_>>(),
            ["second"]
        );
        // A directory whose name holds a format, a quote, a trailing `;` or a `#` that is no format is the one a new session, window and split pane start in.
        let panes_start_in =
            |directory: &str, count: usize, select: &dyn Fn(&MultiplexerTree) -> Vec<String>| {
                let expected = vec![directory.to_owned(); count];
                let mut found = select(&read_tree());
                // A new pane reports its directory once its shell has started.
                for _ in 0..50 {
                    if found == expected {
                        break;
                    }
                    std::thread::sleep(std::time::Duration::from_millis(100));
                    found = select(&read_tree());
                }
                assert_eq!(found, expected, "{binary:?}");
            };
        let paths = |panes: &[MuxPane]| {
            panes
                .iter()
                .map(|pane| pane.path.clone())
                .collect::<Vec<_>>()
        };
        let directories = [
            "it's #{x};",
            "w#{pane_id}#(echo hi)##b",
            "no#(echo hi)##format",
            "style#[b]#{literal}## and } trailing ",
        ];
        for (index, odd) in directories.iter().enumerate() {
            let odd = temp.path().canonicalize().unwrap().join(odd);
            std::fs::create_dir(&odd).unwrap();
            let odd = odd.to_str().unwrap().to_owned();
            let label = format!("odd{index}");
            run(action_command_for(
                &TmuxAction::CreateSession {
                    name: label.clone(),
                    directory: odd.clone(),
                },
                &server,
            )
            .unwrap());
            panes_start_in(&odd, 1, &|tree| {
                let session = tree.sessions.iter().find(|session| session.name == label);
                paths(&session.unwrap().windows[0].panes)
            });
            let session = read_tree().sessions[0].id.clone();
            run(action_command_for(
                &TmuxAction::CreateWindow {
                    target: session,
                    name: label.clone(),
                    directory: odd.clone(),
                },
                &server,
            )
            .unwrap());
            let window = |tree: &MultiplexerTree| {
                let window = tree.sessions[0]
                    .windows
                    .iter()
                    .find(|window| window.name == label);
                window
                    .unwrap()
                    .panes
                    .iter()
                    .map(|pane| (pane.id.clone(), pane.path.clone()))
                    .collect::<Vec<_>>()
            };
            run(action_command_for(
                &TmuxAction::SplitPane {
                    target: window(&read_tree())[0].0.clone(),
                    horizontal: true,
                    directory: odd.clone(),
                },
                &server,
            )
            .unwrap());
            panes_start_in(&odd, 2, &|tree| {
                window(tree).into_iter().map(|pane| pane.1).collect()
            });
        }
        // The server is replaced on the same socket: tmux hands out the same ids again, and every action built from
        // the old server's tree is refused without touching the replacement (#2044).
        let stale = live();
        run(format!("{} kill-server", server.prefix()));
        if matches!(binary, Binary::Tmux) {
            // kill-server returns before the old server has exited, and a command sent meanwhile reaches it ("server exited
            // unexpectedly"): wait until nothing answers, so the next one starts the replacement.
            for _ in 0..100 {
                let probe = scoped(format!("{} has-session", server.prefix()))
                    .output()
                    .unwrap();
                if String::from_utf8_lossy(&probe.stderr).contains("no server running") {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
        }
        run(action_command(&TmuxAction::CreateSession {
            name: "replacement".into(),
            directory: temp.path().to_str().unwrap().into(),
        })
        .unwrap());
        let replacement = read_tree();
        // tmux numbers from zero on every server, so these are the ids the first server also used.
        let (old_session, old_pane) = (
            replacement.sessions[0].id.clone(),
            replacement.sessions[0].windows[0].panes[0].id.clone(),
        );
        assert_eq!((old_session.as_str(), old_pane.as_str()), ("$0", "%0"));
        let stale_actions = |token: &str| {
            [
                action_command(&TmuxAction::ClosePane {
                    target: old_pane.clone(),
                    server: token.into(),
                }),
                action_command(&TmuxAction::CloseSession {
                    target: old_session.clone(),
                    server: token.into(),
                }),
                action_command(&TmuxAction::RenamePane {
                    target: old_pane.clone(),
                    title: "stale".into(),
                    server: token.into(),
                }),
                action_command(&TmuxAction::ResizePane {
                    target: old_pane.clone(),
                    direction: ResizeDirection::Left,
                    amount: 1,
                    server: token.into(),
                }),
            ]
            .map(Result::unwrap)
        };
        assert_ne!(replacement.server_token.as_deref(), Some(stale.as_str()));
        for command in stale_actions(&stale) {
            let output = scoped(command.clone()).output().unwrap();
            assert!(!output.status.success(), "{command}");
        }
        let survivors = read_tree();
        assert_eq!(survivors.sessions[0].name, "replacement");
        assert!(!survivors.sessions[0].windows[0].panes[0]
            .title
            .contains("stale"));
        // The same actions with the replacement's own token run.
        for command in stale_actions(&live()).into_iter().take(1) {
            let again = scoped(command).output().unwrap();
            assert!(again.status.success());
        }
        assert!(!scoped(format!("{} has-session", server.prefix()))
            .output()
            .unwrap()
            .status
            .success());
    }

    #[cfg(unix)]
    #[test]
    fn the_chosen_herdr_answers_discovery_preflight_and_listing_and_never_the_other() {
        use crate::herdr_backend::{
            sandbox::Sandbox,
            HerdrBackend::{Managed, System},
        };
        let sandbox = Sandbox::new(true);
        let entry: Entry =
            serde_json::from_value(serde_json::json!({"kind":"herdr","name":"work"})).unwrap();
        for (backend, name) in [(System, "system"), (Managed, "managed")] {
            sandbox.assert_ran(backend, &[entry.preflight_command(backend, true).unwrap()]);
            sandbox.assert_reaches(backend, &[HERDR_SESSIONS]);
            assert_eq!(
                sandbox.run_wrapped(&herdr_probe(backend, true)),
                // The stub prints no schema number, so the schema field is empty.
                (format!("herdr\t1\t{name} --version\t\n"), true)
            );
        }
        // A managed Herdr that is not installed is absent, however good the system one is.
        assert_eq!(
            Sandbox::new(false).run_wrapped(&herdr_probe(Managed, true)),
            ("herdr\t0\n".into(), true)
        );
        assert_eq!(herdr_probe(Managed, false), "printf 'herdr\\t0\\n'");
    }

    #[cfg(unix)]
    #[test]
    fn managed_herdr_preflight_distinguishes_missing_from_a_broken_binary() {
        use crate::herdr_backend::{sandbox::Sandbox, HerdrBackend::Managed};
        use std::process::Command;

        let entry: Entry =
            serde_json::from_value(serde_json::json!({"kind":"herdr","name":"work"})).unwrap();
        let wrapped = entry.preflight_command(Managed, true).unwrap();
        let status = |sandbox: &Sandbox| {
            let mut command = Command::new("/bin/sh");
            sandbox.configure(&mut command);
            command.args(["-c", &wrapped]).status().unwrap().code()
        };
        let missing = Sandbox::new(false);
        assert_eq!(
            status(&missing),
            Some(MANAGED_HERDR_UNAVAILABLE_STATUS as i32)
        );
        assert!(missing.invocations().is_empty());

        let broken = Sandbox::new(true);
        std::fs::write(broken.managed_executable(), "#!/bin/sh\nexit 67\n").unwrap();
        assert_eq!(status(&broken), Some(1));
    }

    #[test]
    fn a_managed_entry_belongs_to_herdr_and_to_ssh_hosts() {
        let entry = |value: serde_json::Value| serde_json::from_value::<Entry>(value).unwrap();
        let managed = entry(serde_json::json!({"kind":"herdr","name":"work","backend":"managed"}));
        assert!(managed.validate().is_ok());
        assert_eq!(managed.argv().unwrap_err().kind(), "invalid_target");
        assert!(
            entry(serde_json::json!({"kind":"herdr","name":"work","backend":"system"}))
                .argv()
                .is_ok()
        );
        for kind in ["tmux", "zellij"] {
            let wrong = entry(serde_json::json!({"kind":kind,"name":"work","backend":"managed"}));
            assert_eq!(wrong.validate().unwrap_err().kind(), "invalid_target");
        }
        let path = serde_json::json!({"kind":"herdr","name":"work","backend":"/opt/herdr"});
        assert!(serde_json::from_value::<Entry>(path).is_err());
    }

    /// Runs the product's Zellij listing the way the SSH exec does: one command string through a POSIX shell.
    #[cfg(unix)]
    fn list_zellij_sessions(
        path: &std::path::Path,
        environment: &[(&str, &std::path::Path)],
    ) -> Result<String> {
        let mut command = std::process::Command::new("sh");
        command
            .arg("-c")
            .arg(zellij_sessions_command().render())
            .env("PATH", path);
        for (key, value) in environment {
            command.env(key, value);
        }
        let output = command.output().unwrap();
        zellij_output(crate::ssh::ExecOutput {
            status: output
                .status
                .code()
                .and_then(|code| u32::try_from(code).ok()),
            stdout: output.stdout,
            stderr: output.stderr,
        })
    }
    #[cfg(unix)]
    #[test]
    fn lists_zellij_sessions_and_reads_a_host_without_any_as_an_empty_list_not_a_failure() {
        let temp = tempfile::tempdir().unwrap();
        let fake = temp.path().join("zellij");
        std::fs::write(
            &fake,
            "#!/bin/sh\ncase \"$(cat \"$FAKE_MODE\")\" in\n live) printf 'one\\ntwo\\n';;\n none) echo 'No active zellij sessions found.' >&2; exit 1;;\n exit1) echo 'configuration invalid' >&2; exit 1;;\n dirty) echo unexpected; echo 'No active zellij sessions found.' >&2; exit 1;;\n *) echo boom >&2; exit 2;;\nesac\n",
        )
        .unwrap();
        std::fs::set_permissions(&fake, std::fs::Permissions::from_mode(0o755)).unwrap();
        let mode = temp.path().join("mode");
        let path = format!("{}:/usr/bin:/bin", temp.path().display());
        let run = |mode_text: &str| {
            std::fs::write(&mode, mode_text).unwrap();
            list_zellij_sessions(
                std::path::Path::new(&path),
                &[("FAKE_MODE", mode.as_path())],
            )
        };
        let live = run("live").unwrap();
        let names: Vec<_> = persistent_sessions(MultiplexerKind::Zellij, &live)
            .unwrap()
            .into_iter()
            .map(|session| session.name)
            .collect();
        assert_eq!(names, ["one", "two"]);
        let none = run("none").unwrap();
        assert!(persistent_sessions(MultiplexerKind::Zellij, &none)
            .unwrap()
            .is_empty());
        let exit1 = run("exit1").unwrap_err();
        assert_eq!(exit1.kind(), "remote_command_failed");
        assert!(exit1.message().contains("configuration invalid"));
        assert!(
            run("dirty").is_err(),
            "no-session text with unexpected stdout is a failure"
        );
        assert!(run("broken").is_err(), "any other failure stays a failure");
        // A PATH holding only a shell: the host has no zellij, wherever the test machine keeps its own.
        let bare = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink("/bin/sh", bare.path().join("sh")).unwrap();
        let missing = list_zellij_sessions(bare.path(), &[]);
        assert!(missing.is_err(), "a host without zellij stays a failure");
    }
    #[cfg(target_os = "linux")]
    #[test]
    #[ignore = "requires zellij on PATH; runs isolated background sessions"]
    fn real_zellij_discovery_lists_live_and_exited_sessions_and_an_empty_list_for_none() {
        use std::process::Command;
        // The IPC socket path may not exceed 107 bytes, so the private tree is short.
        let temp = tempfile::Builder::new()
            .prefix("zd")
            .tempdir_in("/tmp")
            .unwrap();
        let root = temp.path();
        for child in ["rt", "cache", "cfg", "sock", "home"] {
            std::fs::create_dir(root.join(child)).unwrap();
            std::fs::set_permissions(root.join(child), std::fs::Permissions::from_mode(0o700))
                .unwrap();
        }
        std::fs::write(
            root.join("cfg/config.kdl"),
            "show_release_notes false\nshow_startup_tips false\nsession_serialization true\nserialization_interval 1\ndefault_shell \"/bin/sh\"\n",
        )
        .unwrap();
        let zellij = |arguments: &[&str]| {
            let mut command = Command::new("zellij");
            command
                .args(arguments)
                .env("XDG_RUNTIME_DIR", root.join("rt"))
                .env("XDG_CACHE_HOME", root.join("cache"))
                .env("XDG_CONFIG_HOME", root.join("cfg"))
                .env("ZELLIJ_SOCKET_DIR", root.join("sock"))
                .env("HOME", root.join("home"))
                .env("TERM", "xterm-256color")
                .env_remove("ZELLIJ")
                .env_remove("ZELLIJ_SESSION_NAME");
            command.output().unwrap()
        };
        // Servers carry their own socket path on the command line; only ours name this private tree.
        let servers = || -> Vec<i32> {
            let mark = root.join("sock").display().to_string();
            std::fs::read_dir("/proc")
                .unwrap()
                .filter_map(|entry| {
                    let entry = entry.ok()?;
                    let pid: i32 = entry.file_name().to_str()?.parse().ok()?;
                    let line = std::fs::read(entry.path().join("cmdline")).ok()?;
                    String::from_utf8_lossy(&line)
                        .contains(&mark)
                        .then_some(pid)
                })
                .collect()
        };
        struct Servers<'a>(&'a dyn Fn() -> Vec<i32>);
        impl Drop for Servers<'_> {
            fn drop(&mut self) {
                for pid in (self.0)() {
                    unsafe { libc::kill(pid, libc::SIGKILL) };
                }
            }
        }
        let _cleanup = Servers(&servers);
        let list = || {
            let output = list_zellij_sessions(
                std::path::Path::new(&std::env::var("PATH").unwrap()),
                &[
                    ("XDG_RUNTIME_DIR", &root.join("rt")),
                    ("XDG_CACHE_HOME", &root.join("cache")),
                    ("XDG_CONFIG_HOME", &root.join("cfg")),
                    ("ZELLIJ_SOCKET_DIR", &root.join("sock")),
                    ("HOME", &root.join("home")),
                ],
            );
            let output = output.unwrap();
            let mut names: Vec<_> = persistent_sessions(MultiplexerKind::Zellij, &output)
                .unwrap()
                .into_iter()
                .map(|session| session.name)
                .collect();
            names.sort();
            names
        };
        let wait = |description: &str, ready: &dyn Fn() -> bool| {
            for _ in 0..500 {
                if ready() {
                    return;
                }
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            panic!("Zellij did not reach {description}");
        };
        assert!(
            list().is_empty(),
            "a host with Zellij and no session lists nothing"
        );
        // 0.45 names a session's cache directory and server socket after the session, 0.46 after an opaque id.
        let session_dir = |name: &str| {
            let line = format!("name \"{name}\"");
            std::fs::read_dir(root.join("cache/zellij/contract_version_1/session_info"))
                .ok()?
                .filter_map(|entry| Some(entry.ok()?.path()))
                .find(|directory| {
                    std::fs::read_to_string(directory.join("session-metadata.kdl"))
                        .is_ok_and(|kdl| kdl.lines().any(|found| found == line))
                })
        };
        let config = root.join("cfg/config.kdl");
        for name in ["live-one", "exited-one"] {
            let output = zellij(&[
                "--config",
                config.to_str().unwrap(),
                "attach",
                "--create-background",
                name,
            ]);
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
            wait("its session metadata", &|| session_dir(name).is_some());
        }
        // A command pane is what Zellij serializes, so ending the server of a session with one leaves it to resurrect.
        assert!(zellij(&[
            "--session",
            "exited-one",
            "action",
            "new-pane",
            "--",
            "sleep",
            "600"
        ])
        .status
        .success());
        wait("both sessions listed", &|| {
            list() == ["exited-one", "live-one"]
        });
        // Zellij serializes the command pane's layout; ending its server then leaves `exited-one` to resurrect.
        let directory = session_dir("exited-one").unwrap();
        let layout = directory.join("session-layout.kdl");
        wait("a serialized layout", &|| layout.exists());
        let socket = root
            .join("sock/contract_version_1")
            .join(directory.file_name().unwrap());
        let exited: Vec<i32> = servers()
            .into_iter()
            .filter(|pid| {
                std::fs::read(format!("/proc/{pid}/cmdline")).is_ok_and(|line| {
                    line.split(|byte| *byte == 0)
                        .any(|argument| argument == socket.as_os_str().as_encoded_bytes())
                })
            })
            .collect();
        assert!(!exited.is_empty());
        for pid in exited {
            unsafe { libc::kill(pid, libc::SIGKILL) };
        }
        let full_listing = || {
            String::from_utf8_lossy(&zellij(&["list-sessions", "--no-formatting"]).stdout)
                .into_owned()
        };
        wait("exited-one marked exited", &|| {
            full_listing()
                .lines()
                .any(|line| line.starts_with("exited-one") && line.contains("EXITED"))
        });
        assert_eq!(
            list(),
            ["exited-one", "live-one"],
            "an exited session is still listed, and is what an attach would resurrect"
        );
        assert_eq!(
            zellij_live_sessions(&full_listing()).unwrap(),
            ["live-one"],
            "a reattach treats only the session with a running server as live"
        );
    }
}
