use crate::app_lock::AccessLease;
use crate::host::{Cmd, CmdExec, Host};
use crate::local::LocalState;
use crate::ssh::{quote, AppState, Result, SshError, FILE_LIMIT, OP_TIMEOUT};
use serde::{Deserialize, Serialize};
use tauri::State;

#[derive(Debug, Deserialize, Serialize)]
pub struct HerdrTree {
    pub workspaces: Vec<Workspace>,
    pub tabs: Vec<Tab>,
    pub panes: Vec<Pane>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agents: Option<Vec<Agent>>,
}
#[derive(Debug, Deserialize, Serialize)]
pub struct Workspace {
    pub workspace_id: String,
    pub label: String,
    pub focused: bool,
    pub agent_status: String,
}
#[derive(Debug, Deserialize, Serialize)]
pub struct Tab {
    pub tab_id: String,
    pub workspace_id: String,
    pub label: String,
    pub number: u32,
    pub focused: bool,
    pub agent_status: String,
}
#[derive(Debug, Deserialize, Serialize)]
pub struct Pane {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub terminal_id: Option<String>,
    pub pane_id: String,
    pub workspace_id: String,
    pub tab_id: String,
    #[serde(default)]
    pub cwd: Option<String>,
    /// The manual label set by `pane rename`; absent while the pane has none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    pub focused: bool,
    pub agent_status: String,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct Agent {
    pub terminal_id: String,
    pub workspace_id: String,
    pub tab_id: String,
    pub pane_id: String,
    pub agent_status: String,
    pub agent: Option<String>,
    pub name: Option<String>,
    #[serde(
        default,
        deserialize_with = "reported_session",
        skip_serializing_if = "Option::is_none"
    )]
    pub agent_session: Option<ReportedSessionRef>,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct ReportedSessionRef {
    source: String,
    agent: String,
    kind: String,
    value: String,
}

// Project only bounded provider IDs; path references and optional private metadata are discarded.
fn reported_session<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> std::result::Result<Option<ReportedSessionRef>, D::Error> {
    let raw = Option::<serde_json::Value>::deserialize(deserializer)?;
    let Some(reference) = raw.and_then(|v| serde_json::from_value::<ReportedSessionRef>(v).ok())
    else {
        return Ok(None);
    };
    let valid = matches!(
        (reference.source.as_str(), reference.agent.as_str()),
        ("herdr:codex", "codex") | ("herdr:claude", "claude") | ("herdr:opencode", "opencode")
    ) && reference.kind == "id"
        && !reference.value.is_empty()
        && reference.value.len() <= 256
        && reference.value.as_bytes()[0].is_ascii_alphanumeric()
        && reference
            .value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
    Ok(valid.then_some(reference))
}

pub(crate) fn text(value: &str, max: usize) -> Result<()> {
    crate::multiplexer::validate_text(value, max, "Invalid Herdr name or path")
}

fn target(value: &str, kind: Option<char>) -> Result<()> {
    if !lazysh_common::valid_herdr_id(value, kind) {
        return Err(SshError::new(
            "invalid_target",
            "Invalid exact Herdr target",
        ));
    }
    Ok(())
}
/// `herdr --session <session> <args…>` as argv: the remote arm renders it into one command
/// line, the local arm runs it directly, so no label or path is ever shell syntax.
fn command(session: &str, args: &[&str]) -> Result<Cmd> {
    text(session, 200)?;
    let mut argv = vec!["herdr", "--session", session];
    argv.extend(args);
    Ok(Cmd::new(&[], &argv).herdr())
}
fn parse(output: &str) -> Result<HerdrTree> {
    #[derive(Deserialize)]
    struct Response {
        result: ResultBody,
    }
    #[derive(Deserialize)]
    struct ResultBody {
        r#type: String,
        snapshot: HerdrTree,
    }
    let value: Response = serde_json::from_str(output)?;
    if value.result.r#type != "session_snapshot" {
        return Err(SshError::new(
            "invalid_output",
            "Unsupported Herdr snapshot",
        ));
    }
    let mut tree = value.result.snapshot;
    if tree.workspaces.len() > 1000
        || tree.tabs.len() > 2000
        || tree.panes.len() > 4096
        || tree
            .agents
            .as_ref()
            .is_some_and(|agents| agents.len() > 4096)
    {
        return Err(SshError::new(
            "output_too_large",
            "Herdr workspace tree is too large",
        ));
    }
    let invalid = || SshError::new("invalid_output", "Invalid Herdr tree metadata");
    let status = |value: &str| matches!(value, "idle" | "working" | "blocked" | "done" | "unknown");
    let mut workspaces = std::collections::HashSet::new();
    for w in &tree.workspaces {
        target(&w.workspace_id, None)?;
        if !workspaces.insert(w.workspace_id.as_str()) || !status(&w.agent_status) {
            return Err(invalid());
        }
    }
    let mut tabs = std::collections::HashMap::new();
    for t in &tree.tabs {
        target(&t.workspace_id, None)?;
        target(&t.tab_id, Some('t'))?;
        if !workspaces.contains(t.workspace_id.as_str())
            || t.tab_id.split_once(':').map(|(workspace, _)| workspace)
                != Some(t.workspace_id.as_str())
            || tabs
                .insert(t.tab_id.as_str(), t.workspace_id.as_str())
                .is_some()
            || !status(&t.agent_status)
        {
            return Err(invalid());
        }
    }
    let mut panes = std::collections::HashMap::new();
    for p in &tree.panes {
        target(&p.workspace_id, None)?;
        target(&p.tab_id, Some('t'))?;
        target(&p.pane_id, Some('p'))?;
        if tabs.get(p.tab_id.as_str()).copied() != Some(p.workspace_id.as_str())
            || p.pane_id.split_once(':').map(|(workspace, _)| workspace)
                != Some(p.workspace_id.as_str())
            || panes.insert(p.pane_id.as_str(), p).is_some()
            || !status(&p.agent_status)
            || p.terminal_id
                .as_ref()
                .is_some_and(|v| text(v, 256).is_err())
            || p.cwd
                .as_ref()
                .is_some_and(|v| v.len() > 4096 || v.chars().any(char::is_control))
        {
            return Err(invalid());
        }
    }
    let mut identities = std::collections::HashSet::new();
    for a in tree.agents.iter().flatten() {
        if !identities.insert((&a.terminal_id, &a.pane_id))
            || text(&a.terminal_id, 256).is_err()
            || !status(&a.agent_status)
            || !panes.get(a.pane_id.as_str()).is_some_and(|p| {
                p.terminal_id.as_deref() == Some(a.terminal_id.as_str())
                    && p.tab_id == a.tab_id
                    && p.workspace_id == a.workspace_id
            })
            || a.agent.as_ref().is_some_and(|v| text(v, 200).is_err())
            || a.name.as_ref().is_some_and(|v| text(v, 64).is_err())
        {
            return Err(invalid());
        }
    }
    // A label is user text (the TUI accepts any); show it bounded and without control characters instead of refusing the tree.
    for p in &mut tree.panes {
        p.label = p
            .label
            .take()
            .map(|label| {
                label
                    .chars()
                    .filter(|c| !c.is_control())
                    .take(200)
                    .collect::<String>()
            })
            .filter(|label| !label.is_empty());
    }
    for agent in tree.agents.iter_mut().flatten() {
        if agent
            .agent_session
            .as_ref()
            .is_some_and(|r| agent.agent.as_deref() != Some(r.agent.as_str()))
        {
            agent.agent_session = None;
        }
    }
    Ok(tree)
}
#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum HerdrAction {
    CreateWorkspace {
        label: String,
        directory: String,
    },
    RenameWorkspace {
        target: String,
        label: String,
    },
    FocusWorkspace {
        target: String,
    },
    CreateTab {
        workspace: String,
        label: String,
        directory: String,
    },
    RenameTab {
        target: String,
        label: String,
    },
    CloseTab {
        target: String,
    },
    FocusTab {
        target: String,
    },
    FocusPane {
        target: String,
    },
    FocusAgent {
        target: String,
    },
    SplitPane {
        target: String,
        horizontal: bool,
        directory: String,
    },
    ZoomPane {
        target: String,
    },
    ClosePane {
        target: String,
    },
    CloseWorkspace {
        target: String,
    },
    RenamePane {
        target: String,
        label: String,
    },
    /// Moves a divider of the pane's split by `amount` percentage points of the split (1 to 50).
    ResizePane {
        target: String,
        direction: ResizeDirection,
        amount: u8,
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
/// The command an action runs; exact pane focus is the one action that is a companion
/// command (`lazysh-agent`) and not a Herdr one.
fn action_command(session: &str, action: &HerdrAction) -> Result<Cmd> {
    match action {
        HerdrAction::CreateWorkspace { label, directory } => {
            text(label, 200)?;
            text(directory, 4096)?;
            command(
                session,
                &[
                    "workspace",
                    "create",
                    "--no-focus",
                    "--label",
                    label,
                    "--cwd",
                    directory,
                ],
            )
        }
        HerdrAction::RenameWorkspace {
            target: value,
            label,
        } => {
            target(value, None)?;
            text(label, 200)?;
            command(session, &["workspace", "rename", value, label])
        }
        HerdrAction::FocusWorkspace { target: value } => {
            target(value, None)?;
            command(session, &["workspace", "focus", value])
        }
        HerdrAction::CreateTab {
            workspace,
            label,
            directory,
        } => {
            target(workspace, None)?;
            text(label, 200)?;
            text(directory, 4096)?;
            command(
                session,
                &[
                    "tab",
                    "create",
                    "--no-focus",
                    "--workspace",
                    workspace,
                    "--label",
                    label,
                    "--cwd",
                    directory,
                ],
            )
        }
        HerdrAction::RenameTab {
            target: value,
            label,
        } => {
            target(value, Some('t'))?;
            text(label, 200)?;
            command(session, &["tab", "rename", value, label])
        }
        HerdrAction::CloseTab { target: value } => {
            target(value, Some('t'))?;
            command(session, &["tab", "close", value])
        }
        HerdrAction::FocusTab { target: value } => {
            target(value, Some('t'))?;
            command(session, &["tab", "focus", value])
        }
        HerdrAction::FocusPane { target: value } => {
            target(value, Some('p'))?;
            text(session, 200)?;
            Ok(Cmd::new(
                &[],
                &[
                    "lazysh-agent",
                    "herdr-focus-pane",
                    "--session",
                    session,
                    "--pane",
                    value,
                ],
            ))
        }
        HerdrAction::FocusAgent { target: value } => {
            target(value, Some('p'))?;
            command(session, &["agent", "focus", value])
        }
        HerdrAction::SplitPane {
            target: value,
            horizontal,
            directory,
        } => {
            target(value, Some('p'))?;
            text(directory, 4096)?;
            command(
                session,
                &[
                    "pane",
                    "split",
                    "--pane",
                    value,
                    "--direction",
                    if *horizontal { "right" } else { "down" },
                    "--cwd",
                    directory,
                    "--no-focus",
                ],
            )
        }
        HerdrAction::ZoomPane { target: value } => {
            target(value, Some('p'))?;
            command(session, &["pane", "zoom", "--pane", value, "--toggle"])
        }
        HerdrAction::ClosePane { target: value } => {
            target(value, Some('p'))?;
            command(session, &["pane", "close", value])
        }
        // Never `--group`: a primary workspace with linked worktree workspaces is refused by Herdr, not widened.
        HerdrAction::CloseWorkspace { target: value } => {
            target(value, None)?;
            command(session, &["workspace", "close", value])
        }
        HerdrAction::RenamePane {
            target: value,
            label,
        } => {
            target(value, Some('p'))?;
            // `pane rename <id> --clear` removes the label, so that exact word is never a label.
            if label == "--clear" {
                return Err(SshError::new(
                    "invalid_target",
                    "Invalid Herdr name or path",
                ));
            }
            text(label, 200)?;
            command(session, &["pane", "rename", value, label])
        }
        HerdrAction::ResizePane {
            target: value,
            direction,
            amount,
        } => {
            target(value, Some('p'))?;
            if !(1..=50).contains(amount) {
                return Err(SshError::new(
                    "invalid_target",
                    "Resize by 1 to 50 percent of the split",
                ));
            }
            command(
                session,
                &[
                    "pane",
                    "resize",
                    "--pane",
                    value,
                    "--direction",
                    match direction {
                        ResizeDirection::Left => "left",
                        ResizeDirection::Right => "right",
                        ResizeDirection::Up => "up",
                        ResizeDirection::Down => "down",
                    },
                    "--amount",
                    &format!("0.{amount:02}"),
                ],
            )
        }
    }
}
/// The newest `lines` rows of one pane (soft wraps joined); Herdr serves at most 1000 of them.
fn history_command(session: &str, pane: &str, lines: usize) -> Result<Cmd> {
    target(pane, Some('p'))?;
    command(
        session,
        &[
            "pane",
            "read",
            pane,
            "--source",
            "recent-unwrapped",
            "--lines",
            &lines.to_string(),
        ],
    )
}
fn focused_pane(tree: &HerdrTree) -> Result<&Pane> {
    tree.panes
        .iter()
        .find(|pane| pane.focused)
        .ok_or_else(|| SshError::new("herdr_target_missing", "Herdr has no focused pane to read"))
}
/// The command that reads the pane Herdr focuses now, resolved from a fresh snapshot of the session.
pub(crate) async fn focused_history_command(
    session: &crate::ssh::Session,
    name: &str,
    lines: usize,
    access: &AccessLease,
) -> Result<String> {
    let tree = read_tree_ssh(session, name, access).await?;
    crate::herdr_backend::resolve(
        session,
        access,
        &history_command(name, &focused_pane(&tree)?.pane_id, lines)?.render(),
    )
    .await
}
/// Herdr reports a stale exact target as one JSON error line on stderr. Both
/// 0.9.3 and 0.9.5 use these codes; 0.9.4+ also returns them for out-of-range
/// workspace numbers instead of crashing the server. Exact pane focus goes
/// through the companion, which reports Herdr's `pane_not_found` as its own class.
/// Closing a primary workspace that has linked worktree workspaces is refused
/// with `workspace_group_close_required`; lazysh never widens that to the group.
pub(crate) fn missing_target(error: SshError) -> SshError {
    #[derive(Deserialize)]
    struct Failure {
        error: Code,
    }
    #[derive(Deserialize)]
    struct Code {
        code: String,
    }
    let code = (error.kind() == "remote_command_failed")
        .then(|| serde_json::from_str::<Failure>(error.message()).ok())
        .flatten()
        .map(|failure| failure.error.code);
    let missing = error.kind() == "remote_command_failed"
        && (error.message() == "lazysh-agent: HerdrFocusMissing: operation failed"
            || matches!(
                code.as_deref(),
                Some(
                    "workspace_not_found" | "tab_not_found" | "pane_not_found" | "agent_not_found"
                )
            ));
    if missing {
        SshError::new(
            "herdr_target_missing",
            "The Herdr workspace, tab or pane no longer exists",
        )
    } else if code.as_deref() == Some("workspace_group_close_required") {
        SshError::new(
            "herdr_group_close_required",
            "The Herdr workspace has linked worktree workspaces; close those first",
        )
    } else {
        error
    }
}

async fn read_tree(host: &Host, name: &str, access: &AccessLease) -> Result<HerdrTree> {
    parse(
        &host
            .run(access, &command(name, &["api", "snapshot"])?)
            .await?,
    )
}
async fn read_tree_ssh(
    session: &crate::ssh::Session,
    name: &str,
    access: &AccessLease,
) -> Result<HerdrTree> {
    parse(
        &session
            .exec_cmd(
                access,
                &command(name, &["api", "snapshot"])?,
                OP_TIMEOUT,
                FILE_LIMIT as usize,
            )
            .await?,
    )
}

fn selected_agent(tree: &HerdrTree, pane: &str, terminal: &str, agent: &str, id: &str) -> bool {
    let Some(rows) = tree.agents.as_ref() else {
        return false;
    };
    let matches: Vec<_> = rows
        .iter()
        .filter(|row| {
            row.agent_session
                .as_ref()
                .is_some_and(|reference| reference.agent == agent && reference.value == id)
        })
        .collect();
    matches.len() == 1
        && matches[0].pane_id == pane
        && matches[0].terminal_id == terminal
        && matches[0].agent.as_deref() == Some(agent)
}

/// Printed instead of a page when the host companion predates `herdr-conversation`.
const CONVERSATION_COMPANION_REQUIRED: &str = "lazysh-herdr-conversation-companion-required";

pub(crate) async fn conversation_read(
    session: &crate::ssh::Session,
    original: String,
    allow_large_history: bool,
    access: &AccessLease,
) -> Result<String> {
    let requested = if allow_large_history {
        format!("{original} --allow-large-history")
    } else {
        original.clone()
    };
    let command = crate::companion::required_command_with_diagnostics(
        session,
        requested,
        CONVERSATION_COMPANION_REQUIRED,
        access,
        true,
    )
    .await?;
    let result = crate::ssh::exec_conversation_status(session, command, access).await?;
    let unsupported = result.unsupported_large_history_flag()
        || std::str::from_utf8(&result.stdout)
            .is_ok_and(|raw| raw.trim() == CONVERSATION_COMPANION_REQUIRED);
    if allow_large_history && unsupported {
        let command = crate::companion::required_command_with_diagnostics(
            session,
            original,
            CONVERSATION_COMPANION_REQUIRED,
            access,
            true,
        )
        .await?;
        crate::ssh::exec_conversation_status(session, command, access)
            .await?
            .conversation_text()
    } else {
        result.conversation_text()
    }
}

/// [`conversation_read`] on the host of a session: a local companion answers the same markers the SSH wrapper does.
async fn conversation_read_on(
    host: &Host,
    original: String,
    allow_large_history: bool,
    access: &AccessLease,
) -> Result<String> {
    match host {
        Host::Remote(session) => {
            conversation_read(session, original, allow_large_history, access).await
        }
        #[cfg(desktop)]
        Host::Local(_) => {
            let requested = if allow_large_history {
                format!("{original} --allow-large-history")
            } else {
                original.clone()
            };
            let raw = host
                .companion_required(access, requested, CONVERSATION_COMPANION_REQUIRED)
                .await?;
            if allow_large_history && raw.trim() == CONVERSATION_COMPANION_REQUIRED {
                host.companion_required(access, original, CONVERSATION_COMPANION_REQUIRED)
                    .await
            } else {
                Ok(raw)
            }
        }
    }
}
fn conversation_page(raw: &str, agent: &str) -> Result<serde_json::Value> {
    if raw.trim() == CONVERSATION_COMPANION_REQUIRED {
        return Err(SshError::new(
            "herdr_conversation_companion_required",
            "Update the companion to read this agent conversation",
        ));
    }
    let page: serde_json::Value = serde_json::from_str(raw)?;
    if page["schemaVersion"] != 1 || page["view"] != "active_branch" || page["agent"] != agent {
        return Err(SshError::new(
            "invalid_output",
            "Invalid agent conversation",
        ));
    }
    Ok(page)
}

/// Display-only identity of an unlinked agent; no transcript means no session authority.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FreshPaneTarget {
    herdr_session: String,
    workspace: String,
    tab: String,
    pane: String,
    terminal: String,
    agent: String,
}
impl FreshPaneTarget {
    fn matches(&self, tree: &HerdrTree) -> bool {
        let mut agents = tree
            .agents
            .iter()
            .flatten()
            .filter(|row| row.pane_id == self.pane);
        let mut panes = tree.panes.iter().filter(|row| row.pane_id == self.pane);
        agents.next().is_some_and(|row| {
            row.workspace_id == self.workspace
                && row.tab_id == self.tab
                && row.terminal_id == self.terminal
                && row.agent.as_deref() == Some(self.agent.as_str())
                && row.agent_session.is_none()
        }) && agents.next().is_none()
            && panes.next().is_some_and(|row| {
                row.workspace_id == self.workspace
                    && row.tab_id == self.tab
                    && row.terminal_id.as_deref() == Some(self.terminal.as_str())
            })
            && panes.next().is_none()
    }
    async fn check(&self, host: &Host, access: &AccessLease) -> Result<()> {
        target(&self.workspace, None)?;
        target(&self.tab, Some('t'))?;
        target(&self.pane, Some('p'))?;
        text(&self.terminal, 256)?;
        if matches!(self.agent.as_str(), "claude" | "codex")
            && self.matches(&read_tree(host, &self.herdr_session, access).await?)
        {
            Ok(())
        } else {
            Err(SshError::new(
                "herdr_target_missing",
                "The fresh agent pane is no longer available",
            ))
        }
    }
}

/// Reads the exact unlinked pane for display, never as authority to dispatch input.
#[tauri::command]
pub async fn herdr_fresh_agent_screen(
    state: State<'_, AppState>,
    local: State<'_, LocalState>,
    session_id: String,
    target: FreshPaneTarget,
    access: AccessLease,
) -> crate::ssh::AccessResult<crate::agent_screen::HostScreen> {
    access
        .run(async {
            let host = Host::resolve(&state, &local, &session_id, &access).await?;
            target.check(&host, &access).await?;
            let output = host
                .run(
                    &access,
                    &command(
                        &target.herdr_session,
                        &[
                            "pane",
                            "read",
                            &target.pane,
                            "--source",
                            "visible",
                            "--format",
                            "ansi",
                        ],
                    )?,
                )
                .await?;
            target.check(&host, &access).await?;
            match &host {
                Host::Remote(session)
                    if !std::sync::Arc::ptr_eq(session, &state.session(&session_id).await?) =>
                {
                    return Err(SshError::new(
                        "herdr_target_missing",
                        "The fresh agent pane changed",
                    ));
                }
                _ => {}
            }
            Ok(crate::agent_screen::HostScreen::parse(&output))
        })
        .await
}

/// The one-shot page reader uses the captured remote or local command owner.
pub(crate) async fn check_selected_host(
    host: &Host,
    name: &str,
    pane: &str,
    terminal: &str,
    agent: &str,
    id: &str,
    access: &AccessLease,
) -> Result<()> {
    check_selection(read_tree(host, name, access), pane, terminal, agent, id).await
}

/// Fails unless the live Herdr tree still names this pane's one agent session.
pub(crate) async fn check_selected(
    session: &crate::ssh::Session,
    name: &str,
    pane: &str,
    terminal: &str,
    agent: &str,
    id: &str,
    access: &AccessLease,
) -> Result<()> {
    check_selection(
        read_tree_ssh(session, name, access),
        pane,
        terminal,
        agent,
        id,
    )
    .await
}

async fn check_selection(
    read: impl std::future::Future<Output = Result<HerdrTree>>,
    pane: &str,
    terminal: &str,
    agent: &str,
    id: &str,
) -> Result<()> {
    target(pane, Some('p'))?;
    text(terminal, 256)?;
    if selected_agent(&read.await?, pane, terminal, agent, id) {
        return Ok(());
    }
    Err(SshError::new(
        "herdr_target_missing",
        "The selected agent session is no longer available",
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HerdrConversationTarget {
    herdr_session: String,
    pane_id: String,
    terminal_id: String,
    agent: String,
    agent_session_id: String,
    window: Option<crate::ssh::TranscriptWindow>,
    #[serde(default)]
    allow_large_history: bool,
}

#[tauri::command]
pub async fn agent_herdr_conversation(
    state: State<'_, AppState>,
    local: State<'_, LocalState>,
    session_id: String,
    target: HerdrConversationTarget,
    access: AccessLease,
) -> crate::ssh::AccessResult<serde_json::Value> {
    let HerdrConversationTarget {
        herdr_session,
        pane_id,
        terminal_id,
        agent,
        agent_session_id,
        window,
        allow_large_history,
    } = target;
    access
        .run(async {
            self::target(&pane_id, Some('p'))?;
            text(&terminal_id, 256)?;
            if !matches!(agent.as_str(), "claude" | "codex")
                || (allow_large_history && agent != "codex")
                || uuid::Uuid::parse_str(&agent_session_id)
                    .ok()
                    .is_none_or(|id| id.to_string() != agent_session_id)
            {
                return Err(SshError::new(
                    "invalid_input",
                    "Invalid agent session reference",
                ));
            }
            let host = Host::resolve(&state, &local, &session_id, &access).await?;
            let command = format!(
                "lazysh-agent herdr-conversation --agent {} --session-id {}",
                quote(&agent),
                quote(&agent_session_id)
            ) + &window.unwrap_or_default().flags()?;
            // The check of the pane and the read of the conversation do not depend on each other, so they overlap; what the
            // check found still decides first, and the tree is read again after the conversation (below).
            let (before, raw) = tokio::join!(
                read_tree(&host, &herdr_session, &access),
                conversation_read_on(&host, command, allow_large_history, &access)
            );
            if !selected_agent(&before?, &pane_id, &terminal_id, &agent, &agent_session_id) {
                return Err(SshError::new(
                    "herdr_target_missing",
                    "The selected agent session is no longer available",
                ));
            }
            let raw = raw?;
            let page = conversation_page(&raw, &agent)?;
            let after = read_tree(&host, &herdr_session, &access).await?;
            // A local session cannot be swapped for another one under the same id; closing it cancels the read.
            let same_session = match &host {
                Host::Remote(session) => {
                    std::sync::Arc::ptr_eq(session, &state.session(&session_id).await?)
                }
                #[cfg(desktop)]
                Host::Local(_) => true,
            };
            if !selected_agent(&after, &pane_id, &terminal_id, &agent, &agent_session_id)
                || !same_session
            {
                return Err(SshError::new(
                    "herdr_target_missing",
                    "The selected agent session changed",
                ));
            }
            Ok(page)
        })
        .await
}
#[tauri::command]
pub async fn herdr_tree(
    state: State<'_, AppState>,
    local: State<'_, LocalState>,
    session_id: String,
    name: String,
    access: AccessLease,
) -> crate::ssh::AccessResult<HerdrTree> {
    access
        .run(async {
            let host = Host::resolve(&state, &local, &session_id, &access).await?;
            read_tree(&host, &name, &access).await
        })
        .await
}
/// Printed instead of the focus reply when the host companion predates `herdr-focus-pane`.
const FOCUS_COMPANION_REQUIRED: &str = "lazysh-herdr-companion-required";

#[tauri::command]
pub async fn herdr_action(
    state: State<'_, AppState>,
    local: State<'_, LocalState>,
    session_id: String,
    name: String,
    action: HerdrAction,
    access: AccessLease,
) -> crate::ssh::AccessResult<()> {
    access
        .run(async {
            let cmd = action_command(&name, &action)?;
            let host = Host::resolve(&state, &local, &session_id, &access).await?;
            let pane = match &action {
                HerdrAction::FocusPane { target } => Some(target.as_str()),
                _ => None,
            };
            let output = match &host {
                Host::Remote(session) => {
                    let command = cmd.render();
                    let command = if pane.is_some() {
                        crate::companion::required_command(session, command, FOCUS_COMPANION_REQUIRED, &access).await?
                    } else {
                        command
                    };
                    let command = crate::herdr_backend::resolve(session, &access, &command).await?;
                    // Closing a tab, pane or workspace moves the view like a focus does, so the input turn bound to the old view is retired first.
                    let moves_view = matches!(
                        action,
                        HerdrAction::FocusWorkspace { .. }
                            | HerdrAction::FocusTab { .. }
                            | HerdrAction::FocusPane { .. }
                            | HerdrAction::FocusAgent { .. }
                            | HerdrAction::CloseTab { .. }
                            | HerdrAction::ClosePane { .. }
                            | HerdrAction::CloseWorkspace { .. }
                    );
                    let retained = if moves_view {
                        crate::herdr_guard::retire_for_view(session, &access)
                            .await?
                            .map(|permit| permit as std::sync::Arc<dyn Send + Sync>)
                    } else {
                        None
                    };
                    crate::ssh::exec_bounded(session, command, &access, OP_TIMEOUT, FILE_LIMIT as usize, retained).await
                }
                // No input guard is bound to a local session yet, so a view change has no turn to retire.
                #[cfg(desktop)]
                Host::Local(_) if pane.is_some() => {
                    host.companion_required(&access, cmd.render(), FOCUS_COMPANION_REQUIRED).await
                }
                #[cfg(desktop)]
                Host::Local(_) => host.run(&access, &cmd).await,
            }
            .map_err(missing_target)?;
            if let Some(pane) = pane {
                #[derive(Deserialize)]
                #[serde(rename_all = "camelCase", deny_unknown_fields)]
                struct Focused {
                    schema_version: u8,
                    status: String,
                    pane_id: String,
                }
                if output.trim() == FOCUS_COMPANION_REQUIRED {
                    return Err(SshError::new("herdr_focus_companion_required","Install or update the companion from Agents for exact Herdr pane navigation"));
                }
                let reply: Focused = serde_json::from_str(&output)?;
                if reply.schema_version != 1 || reply.status != "focused" || reply.pane_id != pane {
                    return Err(SshError::new(
                        "invalid_output",
                        "Invalid exact Herdr focus reply",
                    ));
                }
            }
            Ok(())
        })
        .await
}

#[cfg(test)]
pub(crate) fn isolate_test_socket(command: &mut std::process::Command, home: &std::path::Path) {
    // Explicit sessions derive their socket from the isolated configuration directory.
    command
        .env("XDG_STATE_HOME", home)
        .env("HERDR_SOCKET_PATH", home.join("herdr.sock"));
    for name in [
        "HERDR_CLIENT_SOCKET_PATH",
        "HERDR_SESSION",
        "HERDR_ENV",
        "HERDR_PANE_ID",
        "HERDR_TAB_ID",
        "HERDR_WORKSPACE_ID",
    ] {
        command.env_remove(name);
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn real_fixture_commands_override_the_inherited_herdr_socket() {
        use std::{collections::HashMap, ffi::OsStr, path::Path};

        let home = Path::new("/tmp/lazysh-owned-test");
        let command = RealHerdr::configured(home, "herdr");
        let overrides: HashMap<_, _> = command.get_envs().collect();
        assert_eq!(
            overrides[OsStr::new("HERDR_SOCKET_PATH")],
            Some(home.join("herdr.sock").as_os_str()),
        );
        assert_eq!(
            overrides[OsStr::new("XDG_STATE_HOME")],
            Some(home.as_os_str())
        );
        for name in [
            "HERDR_CLIENT_SOCKET_PATH",
            "HERDR_SESSION",
            "HERDR_ENV",
            "HERDR_PANE_ID",
            "HERDR_TAB_ID",
            "HERDR_WORKSPACE_ID",
        ] {
            assert_eq!(overrides[OsStr::new(name)], None, "{name}");
        }
    }

    use super::*;
    #[cfg(unix)]
    use crate::host::tests::local::{lease, ok, Isolated};
    #[cfg(unix)]
    use tauri::Manager;

    #[test]
    fn conversation_target_requires_exact_ipc_fields() {
        let target = serde_json::json!({"herdrSession":"owned","paneId":"w1:p3","terminalId":"terminal-3","agent":"codex","agentSessionId":"id"});
        assert!(serde_json::from_value::<HerdrConversationTarget>(target.clone()).is_ok());
        let mut opted_in = target.clone();
        opted_in["allowLargeHistory"] = true.into();
        assert!(
            serde_json::from_value::<HerdrConversationTarget>(opted_in)
                .unwrap()
                .allow_large_history
        );
        let mut missing = target.clone();
        missing.as_object_mut().unwrap().remove("terminalId");
        assert!(serde_json::from_value::<HerdrConversationTarget>(missing).is_err());
        let mut extra = target;
        extra["unexpected"] = true.into();
        assert!(serde_json::from_value::<HerdrConversationTarget>(extra).is_err());
    }

    #[test]
    fn old_companion_is_reported_as_an_update_requirement_not_a_parse_failure() {
        let page = r#"{"schemaVersion":1,"view":"active_branch","agent":"claude","messages":[]}"#;
        assert_eq!(
            conversation_page(page, "claude").unwrap()["agent"],
            "claude"
        );
        for wrong in [
            page.replace("claude", "codex"),
            page.replace("active_branch", "record_stream"),
        ] {
            assert_eq!(
                conversation_page(&wrong, "claude").unwrap_err().kind(),
                "invalid_output"
            );
        }
        let old = format!("{CONVERSATION_COMPANION_REQUIRED}\n");
        assert_eq!(
            conversation_page(&old, "claude").unwrap_err().kind(),
            "herdr_conversation_companion_required"
        );
    }

    fn reported_snapshot() -> serde_json::Value {
        serde_json::json!({"result":{"type":"session_snapshot","snapshot":{
            "workspaces":[{"workspace_id":"w1","label":"Owned","focused":true,"agent_status":"working"}],
            "tabs":[{"workspace_id":"w1","tab_id":"w1:t2","label":"Agent","number":1,"focused":true,"agent_status":"working"}],
            "panes":[{"workspace_id":"w1","tab_id":"w1:t2","pane_id":"w1:p3","terminal_id":"terminal-3","focused":true,"agent_status":"working"}],
            "agents":[{"terminal_id":"terminal-3","workspace_id":"w1","tab_id":"w1:t2","pane_id":"w1:p3","agent":"codex","name":null,"agent_status":"working"}]
        }}})
    }
    #[test]
    fn fresh_dialog_capture_requires_the_exact_unlinked_pane_and_agent() {
        let target:FreshPaneTarget=serde_json::from_value(serde_json::json!({"herdrSession":"owned","workspace":"w1","tab":"w1:t2","pane":"w1:p3","terminal":"terminal-3","agent":"codex"})).unwrap();
        let mut snapshot = reported_snapshot();
        assert!(target.matches(&parse(&snapshot.to_string()).unwrap()));
        snapshot["result"]["snapshot"]["agents"][0]["agent"] = "claude".into();
        assert!(!target.matches(&parse(&snapshot.to_string()).unwrap()));
        snapshot["result"]["snapshot"]["agents"][0]["agent"] = "codex".into();
        snapshot["result"]["snapshot"]["panes"][0]["terminal_id"] = "replacement".into();
        assert!(parse(&snapshot.to_string()).is_err()); // Inconsistent tree is rejected before the exact match.
        snapshot["result"]["snapshot"]["agents"][0]["terminal_id"] = "replacement".into();
        assert!(!target.matches(&parse(&snapshot.to_string()).unwrap()));
        snapshot["result"]["snapshot"]["panes"][0]["terminal_id"] = "terminal-3".into();
        snapshot["result"]["snapshot"]["agents"][0]["terminal_id"] = "terminal-3".into();
        snapshot["result"]["snapshot"]["agents"][0]["agent_session"] =
            serde_json::json!({"source":"herdr:codex","agent":"codex","kind":"id","value":"real"});
        assert!(!target.matches(&parse(&snapshot.to_string()).unwrap()));
    }

    #[test]
    fn selected_conversation_requires_one_exact_live_herdr_row() {
        let id = "11111111-1111-4111-8111-111111111111";
        let mut source = reported_snapshot();
        source["result"]["snapshot"]["agents"][0]["agent_session"] =
            serde_json::json!({"source":"herdr:codex","agent":"codex","kind":"id","value":id});
        let tree = parse(&source.to_string()).unwrap();
        assert!(selected_agent(&tree, "w1:p3", "terminal-3", "codex", id));
        assert!(!selected_agent(&tree, "w1:p4", "terminal-3", "codex", id));
        assert!(!selected_agent(&tree, "w1:p3", "replacement", "codex", id));
        assert!(!selected_agent(&tree, "w1:p3", "terminal-3", "claude", id));
        let mut stale = source.clone();
        stale["result"]["snapshot"]["agents"][0]["agent_session"]["value"] =
            "22222222-2222-4222-8222-222222222222".into();
        assert!(!selected_agent(
            &parse(&stale.to_string()).unwrap(),
            "w1:p3",
            "terminal-3",
            "codex",
            id
        ));
        let snapshot = &mut source["result"]["snapshot"];
        let mut second = snapshot["agents"][0].clone();
        second["pane_id"] = "w1:p4".into();
        second["terminal_id"] = "terminal-4".into();
        snapshot["agents"].as_array_mut().unwrap().push(second);
        let mut pane = snapshot["panes"][0].clone();
        pane["pane_id"] = "w1:p4".into();
        pane["terminal_id"] = "terminal-4".into();
        snapshot["panes"].as_array_mut().unwrap().push(pane);
        assert!(!selected_agent(
            &parse(&source.to_string()).unwrap(),
            "w1:p3",
            "terminal-3",
            "codex",
            id
        ));
    }
    #[test]
    fn projects_reported_agents_without_fabricating_events_or_retaining_private_fields() {
        for status in ["idle", "working", "blocked", "done", "unknown"] {
            let mut source = reported_snapshot();
            let agent = &mut source["result"]["snapshot"]["agents"][0];
            agent["agent_status"] = status.into();
            for key in [
                "tokens",
                "state_labels",
                "agent_session",
                "title",
                "terminal_title",
                "display_agent",
            ] {
                agent[key] = serde_json::json!({"private":"not retained"});
            }
            let tree = parse(&source.to_string()).unwrap();
            assert_eq!(tree.agents.as_ref().unwrap()[0].agent_status, status);
            let projected = serde_json::to_value(&tree.agents.as_ref().unwrap()[0]).unwrap();
            assert_eq!(
                projected,
                serde_json::json!({"terminal_id":"terminal-3","workspace_id":"w1","tab_id":"w1:t2","pane_id":"w1:p3","agent":"codex","name":null,"agent_status":status})
            );
            assert!(!serde_json::to_string(&tree)
                .unwrap()
                .contains("not retained"));
        }
    }
    #[test]
    fn projects_only_closed_id_references_and_discards_paths_or_conflicts() {
        for provider in ["codex", "claude", "opencode"] {
            let mut source = reported_snapshot();
            let agent = &mut source["result"]["snapshot"]["agents"][0];
            agent["agent"] = provider.into();
            let reference = serde_json::json!({"source":format!("herdr:{provider}"),"agent":provider,"kind":"id","value":"ID_a-2"});
            agent["agent_session"] = reference.clone();
            agent["agent_session"]["private"] = "discard".into();
            let tree = parse(&source.to_string()).unwrap();
            assert_eq!(
                serde_json::to_value(&tree.agents.as_ref().unwrap()[0].agent_session).unwrap(),
                reference
            );
            for change in [
                serde_json::json!({"kind":"path"}),
                serde_json::json!({"value":"/private/file"}),
                serde_json::json!({"value":"a".repeat(257)}),
                serde_json::json!({"value":"é"}),
                serde_json::json!({"value":""}),
                serde_json::json!({"agent":"other"}),
                serde_json::json!({"source":"private"}),
            ] {
                let mut invalid = source.clone();
                let raw = &mut invalid["result"]["snapshot"]["agents"][0]["agent_session"];
                for (key, value) in change.as_object().unwrap() {
                    raw[key] = value.clone();
                }
                let tree = parse(&invalid.to_string()).unwrap();
                assert!(tree.agents.as_ref().unwrap()[0].agent_session.is_none());
                assert!(!serde_json::to_string(&tree).unwrap().contains("discard"));
            }
            source["result"]["snapshot"]["agents"][0]["agent"] = "other".into();
            assert!(parse(&source.to_string()).unwrap().agents.unwrap()[0]
                .agent_session
                .is_none());
        }
    }
    #[test]
    fn accepts_herdr_public_alphabet_in_snapshots_and_exact_action_targets() {
        for suffix in [
            "Z",
            "2E",
            "2N",
            "C",
            "F",
            "123456789ABCDEFG",
            "HJKMNPQRSTVWXYZ0",
        ] {
            let workspace = format!("w{suffix}");
            let tab = format!("{workspace}:t{suffix}");
            let pane = format!("{workspace}:p{suffix}");
            let mut source = reported_snapshot();
            let snapshot = &mut source["result"]["snapshot"];
            for collection in ["workspaces", "tabs", "panes", "agents"] {
                snapshot[collection][0]["workspace_id"] = workspace.clone().into();
                if collection != "workspaces" {
                    snapshot[collection][0]["tab_id"] = tab.clone().into();
                }
                if matches!(collection, "panes" | "agents") {
                    snapshot[collection][0]["pane_id"] = pane.clone().into();
                }
            }
            let tree = parse(&source.to_string()).unwrap();
            assert_eq!(tree.agents.unwrap()[0].pane_id, pane);
            assert!(target(&workspace, None).is_ok());
            assert!(target(&tab, Some('t')).is_ok());
            assert_eq!(
                action_command(
                    "owned",
                    &HerdrAction::FocusPane {
                        target: pane.clone()
                    }
                )
                .unwrap()
                .render(),
                format!("lazysh-agent herdr-focus-pane --session owned --pane {pane}")
            );
            assert_eq!(
                action_command(
                    "owned",
                    &HerdrAction::FocusAgent {
                        target: pane.clone()
                    }
                )
                .unwrap()
                .render(),
                format!("herdr --session owned agent focus {pane}")
            );
        }
        for suffix in ["I", "L", "O", "U", "a", "é", "-", "_", "1;id", "1:2", ""] {
            assert!(target(&format!("w{suffix}"), None).is_err());
            assert!(target(&format!("w1:p{suffix}"), Some('p')).is_err());
        }
    }
    #[test]
    fn closes_a_tab_by_exact_id_and_refuses_a_workspace_pane_or_injected_id() {
        assert_eq!(
            action_command(
                "owned",
                &HerdrAction::CloseTab {
                    target: "w1:t2".into()
                }
            )
            .unwrap()
            .render(),
            "herdr --session owned tab close w1:t2"
        );
        for bad in ["", "w1", "w1:p2", "w1:t", "t2", "w1:t2;id", "-a"] {
            assert!(
                action_command("owned", &HerdrAction::CloseTab { target: bad.into() }).is_err(),
                "{bad}"
            );
        }
    }
    #[test]
    fn closes_renames_and_resizes_a_pane_by_exact_id_with_a_literal_label() {
        let command = |action| action_command("owned", &action).unwrap().render();
        assert_eq!(
            command(HerdrAction::ClosePane {
                target: "w1:p3".into()
            }),
            "herdr --session owned pane close w1:p3"
        );
        assert_eq!(
            command(HerdrAction::CloseWorkspace {
                target: "w2".into()
            }),
            "herdr --session owned workspace close w2"
        );
        assert_eq!(
            command(HerdrAction::RenamePane {
                target: "w1:p3".into(),
                label: "build 'x' $(touch nope) `id`;".into()
            }),
            "herdr --session owned pane rename w1:p3 'build '\\''x'\\'' $(touch nope) `id`;'"
        );
        for (direction, word, amount, ratio) in [
            (ResizeDirection::Left, "left", 5, "0.05"),
            (ResizeDirection::Right, "right", 50, "0.50"),
            (ResizeDirection::Up, "up", 1, "0.01"),
            (ResizeDirection::Down, "down", 25, "0.25"),
        ] {
            assert_eq!(
                command(HerdrAction::ResizePane {
                    target: "w1:p3".into(),
                    direction,
                    amount
                }),
                format!("herdr --session owned pane resize --pane w1:p3 --direction {word} --amount {ratio}")
            );
        }
    }
    #[test]
    fn refuses_a_workspace_tab_alias_or_injected_id_and_unusable_values_for_the_new_actions() {
        let refused = |action| action_command("owned", &action).is_err();
        for bad in [
            "",
            "w1",
            "w1:t2",
            "p3",
            "w1:p3;id",
            "w1:p3 w1:p4",
            "-a",
            "w1:p",
        ] {
            assert!(
                refused(HerdrAction::ClosePane { target: bad.into() }),
                "close {bad}"
            );
            assert!(
                refused(HerdrAction::RenamePane {
                    target: bad.into(),
                    label: "x".into()
                }),
                "rename {bad}"
            );
            assert!(
                refused(HerdrAction::ResizePane {
                    target: bad.into(),
                    direction: ResizeDirection::Up,
                    amount: 5
                }),
                "resize {bad}"
            );
        }
        for bad in ["", "w1:p3", "w1:t2", "x1", "w1;id", "-a"] {
            assert!(
                refused(HerdrAction::CloseWorkspace { target: bad.into() }),
                "workspace {bad}"
            );
        }
        // Herdr reads a label of exactly `--clear` as "remove the label".
        for label in ["", "--clear", "a\nb", &"x".repeat(201)] {
            assert!(
                refused(HerdrAction::RenamePane {
                    target: "w1:p3".into(),
                    label: label.into()
                }),
                "label {label:?}"
            );
        }
        for amount in [0, 51, 255] {
            assert!(
                refused(HerdrAction::ResizePane {
                    target: "w1:p3".into(),
                    direction: ResizeDirection::Left,
                    amount
                }),
                "amount {amount}"
            );
        }
        let ok = |label: &str| {
            action_command(
                "owned",
                &HerdrAction::RenamePane {
                    target: "w1:p3".into(),
                    label: label.into(),
                },
            )
            .is_ok()
        };
        assert!(ok("--clear-me") && ok("-x") && ok(&"x".repeat(200)));
    }
    #[test]
    fn the_bridge_accepts_only_the_listed_pane_and_workspace_actions_and_directions() {
        let action = |value| serde_json::from_value::<HerdrAction>(value);
        for ok in [
            serde_json::json!({"type":"closePane","target":"w1:p1"}),
            serde_json::json!({"type":"closeWorkspace","target":"w1"}),
            serde_json::json!({"type":"renamePane","target":"w1:p1","label":"x"}),
            serde_json::json!({"type":"resizePane","target":"w1:p1","direction":"down","amount":5}),
        ] {
            assert!(action(ok.clone()).is_ok(), "{ok}");
        }
        for bad in [
            serde_json::json!({"type":"closePane","target":"w1:p1","force":true}),
            serde_json::json!({"type":"closeWorkspace","target":"w1","group":true}),
            serde_json::json!({"type":"renamePane","target":"w1:p1"}),
            serde_json::json!({"type":"resizePane","target":"w1:p1","direction":"sideways","amount":5}),
            serde_json::json!({"type":"resizePane","target":"w1:p1","direction":"left","amount":-1}),
            serde_json::json!({"type":"resizePane","target":"w1:p1","direction":"left","amount":300}),
            serde_json::json!({"type":"resizePane","target":"w1:p1","direction":"left","amount":0.5}),
        ] {
            assert!(action(bad.clone()).is_err(), "{bad}");
        }
    }
    #[test]
    fn shows_a_pane_label_bounded_and_without_control_characters() {
        let label = |value: serde_json::Value| {
            let mut source = reported_snapshot();
            source["result"]["snapshot"]["panes"][0]["label"] = value;
            parse(&source.to_string()).unwrap().panes[0].label.clone()
        };
        assert_eq!(label("build".into()).as_deref(), Some("build"));
        assert_eq!(label("a\nb\u{1b}[31m".into()).as_deref(), Some("ab[31m"));
        assert_eq!(label("x".repeat(300).into()).unwrap().len(), 200);
        assert_eq!(label("\n\t".into()), None);
        assert_eq!(label(serde_json::Value::Null), None);
        let unlabeled = parse(&reported_snapshot().to_string()).unwrap();
        assert_eq!(unlabeled.panes[0].label, None);
        assert!(serde_json::to_value(&unlabeled.panes[0])
            .unwrap()
            .get("label")
            .is_none());
    }
    #[test]
    fn closing_a_workspace_with_linked_worktrees_is_one_recognizable_refusal() {
        // The exact stderr of Herdr 0.9.5 for `workspace close` of a primary workspace with a linked worktree.
        let refusal = r#"{"error":{"code":"workspace_group_close_required","message":"workspace has linked worktree workspaces; use --group (close_group=true in the API) to close the group"},"id":"cli:workspace:close"}"#;
        assert_eq!(
            missing_target(SshError::new("remote_command_failed", refusal)).kind(),
            "herdr_group_close_required"
        );
        // A refusal text from another failure class is not rewritten.
        let other = SshError::new("transport_closed", refusal);
        assert_eq!(missing_target(other).kind(), "transport_closed");
    }
    #[test]
    fn accepts_legacy_snapshots_and_absent_null_or_known_directories() {
        let mut legacy = reported_snapshot();
        legacy["result"]["snapshot"]
            .as_object_mut()
            .unwrap()
            .remove("agents");
        legacy["result"]["snapshot"]["panes"][0]
            .as_object_mut()
            .unwrap()
            .remove("terminal_id");
        let tree = parse(&legacy.to_string()).unwrap();
        assert!(tree.agents.is_none());
        assert!(serde_json::to_value(&tree).unwrap().get("agents").is_none());
        let mut empty = reported_snapshot();
        empty["result"]["snapshot"]["agents"] = serde_json::json!([]);
        let projected = serde_json::to_value(parse(&empty.to_string()).unwrap()).unwrap();
        assert_eq!(projected["agents"], serde_json::json!([]));
        for directory in [
            None,
            Some(serde_json::Value::Null),
            Some(serde_json::json!("/owned/project")),
        ] {
            let mut source = reported_snapshot();
            if let Some(value) = directory.clone() {
                source["result"]["snapshot"]["panes"][0]["cwd"] = value;
            }
            let tree = parse(&source.to_string()).unwrap();
            assert_eq!(
                tree.panes[0].cwd.as_deref(),
                directory.as_ref().and_then(|value| value.as_str())
            );
        }
    }
    #[test]
    fn rejects_inconsistent_agent_and_parent_identity_or_unbounded_metadata() {
        for (path, value) in [
            (
                "/result/snapshot/agents/0/agent_status",
                serde_json::json!("needs_attention"),
            ),
            (
                "/result/snapshot/agents/0/terminal_id",
                serde_json::json!("different-terminal"),
            ),
            (
                "/result/snapshot/agents/0/pane_id",
                serde_json::json!("w1:p99"),
            ),
            (
                "/result/snapshot/agents/0/workspace_id",
                serde_json::json!("w2"),
            ),
            (
                "/result/snapshot/agents/0/tab_id",
                serde_json::json!("w1:t99"),
            ),
            (
                "/result/snapshot/agents/0/agent",
                serde_json::json!("x".repeat(201)),
            ),
            (
                "/result/snapshot/agents/0/name",
                serde_json::json!("x".repeat(65)),
            ),
            (
                "/result/snapshot/agents/0/terminal_id",
                serde_json::json!("x".repeat(257)),
            ),
            (
                "/result/snapshot/agents/0/terminal_id",
                serde_json::json!("terminal\n3"),
            ),
            (
                "/result/snapshot/tabs/0/workspace_id",
                serde_json::json!("w2"),
            ),
            (
                "/result/snapshot/panes/0/tab_id",
                serde_json::json!("w1:t99"),
            ),
        ] {
            let mut source = reported_snapshot();
            *source.pointer_mut(path).unwrap() = value;
            assert!(parse(&source.to_string()).is_err(), "accepted {path}");
        }
        let mut source = reported_snapshot();
        source["result"]["snapshot"]["panes"][0]
            .as_object_mut()
            .unwrap()
            .remove("terminal_id");
        assert!(
            parse(&source.to_string()).is_err(),
            "agent without matching terminal"
        );
    }
    #[test]
    fn rejects_duplicate_tree_identities_and_excess_collection_counts() {
        for key in ["workspaces", "tabs", "panes", "agents"] {
            let mut source = reported_snapshot();
            let rows = source["result"]["snapshot"][key].as_array_mut().unwrap();
            rows.push(rows[0].clone());
            assert!(parse(&source.to_string()).is_err(), "duplicate {key}");
        }
        for (key, count) in [
            ("workspaces", 1001),
            ("tabs", 2001),
            ("panes", 4097),
            ("agents", 4097),
        ] {
            let mut source = reported_snapshot();
            let rows = source["result"]["snapshot"][key].as_array_mut().unwrap();
            rows.resize(count, rows[0].clone());
            assert_eq!(
                parse(&source.to_string()).unwrap_err().kind(),
                "output_too_large",
                "{key}"
            );
        }
    }
    /// Polls until the isolated Herdr server behind `herdr` answers a snapshot.
    fn wait_until_ready(herdr: impl Fn() -> std::process::Command) {
        let ready = (0..100).any(|_| {
            let ready = herdr()
                .args(["--session", "default", "api", "snapshot"])
                .output()
                .unwrap()
                .status
                .success();
            if !ready {
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            ready
        });
        assert!(ready, "isolated Herdr server did not become ready");
    }
    /// One isolated stock Herdr server; `bin` precedes PATH for pane programs.
    struct RealHerdr {
        temp: tempfile::TempDir,
        server: std::process::Child,
    }
    impl RealHerdr {
        fn start() -> Self {
            let temp = tempfile::tempdir().unwrap();
            std::fs::create_dir(temp.path().join("bin")).unwrap();
            // Pin the built-in detection rules; never fetch a newer catalog.
            std::fs::write(
                temp.path().join("config.toml"),
                "[update]\nversion_check = false\nmanifest_check = false\n",
            )
            .unwrap();
            let mut server = Self::configured(temp.path(), "herdr");
            let server = server
                .args(["--session", "default", "server"])
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn()
                .unwrap();
            let herdr = Self { temp, server };
            wait_until_ready(|| herdr.command("herdr"));
            herdr
        }
        fn configured(home: &std::path::Path, program: &str) -> std::process::Command {
            let mut command = std::process::Command::new(program);
            let path = std::env::join_paths(std::iter::once(home.join("bin")).chain(
                std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default()),
            ))
            .unwrap();
            command
                .env("HOME", home)
                .env("ZDOTDIR", home)
                .env("SHELL", "/bin/sh")
                .env("PATH", path)
                .env_remove("ENV")
                .env_remove("BASH_ENV")
                .current_dir(home)
                .env("XDG_CONFIG_HOME", home)
                .env("HERDR_CONFIG_PATH", home.join("config.toml"));
            isolate_test_socket(&mut command, home);
            command
        }
        fn command(&self, program: &str) -> std::process::Command {
            Self::configured(self.temp.path(), program)
        }
        /// The command as the remote arm sends it, run through `sh`.
        fn run(&self, cmd: Cmd) -> String {
            lazysh_common::test_support::successful_output(
                self.command("sh").arg("-c").arg(cmd.render()),
            )
        }
        fn path(&self) -> &std::path::Path {
            self.temp.path()
        }
    }
    impl Drop for RealHerdr {
        fn drop(&mut self) {
            let _ = self.server.kill();
            let _ = self.server.wait();
        }
    }
    #[test]
    #[ignore = "requires herdr on PATH and current-source LAZYSH_TEST_AGENT_BIN; runs an isolated headless server"]
    fn real_herdr_lifecycle_and_tree() {
        let herdr = RealHerdr::start();
        let temp = herdr.path();
        // Exact pane focus runs the companion from the owned `bin` that precedes PATH.
        std::fs::copy(
            std::env::var_os("LAZYSH_TEST_AGENT_BIN")
                .expect("LAZYSH_TEST_AGENT_BIN must name a current-source companion"),
            temp.join("bin").join("lazysh-agent"),
        )
        .unwrap();
        let run = |cmd: Cmd| herdr.run(cmd);
        let session = "default";
        run(action_command(
            session,
            &HerdrAction::CreateWorkspace {
                label: "owned".into(),
                directory: temp.to_str().unwrap().into(),
            },
        )
        .unwrap());
        let snapshot = || parse(&run(command(session, &["api", "snapshot"]).unwrap())).unwrap();
        let tree = snapshot();
        let workspace = tree.workspaces[0].workspace_id.clone();
        let pane = tree.panes[0].pane_id.clone();
        let terminal = tree.panes[0].terminal_id.clone().unwrap();
        let tab = tree.panes[0].tab_id.clone();
        run(command(
            session,
            &[
                "pane",
                "report-agent",
                "--source",
                "lazysh-test",
                "--agent",
                "codex",
                "--state",
                "blocked",
                &pane,
            ],
        )
        .unwrap());
        let reported = snapshot();
        let agents = reported.agents.as_ref().unwrap();
        assert_eq!(agents.len(), 1);
        let agent = &agents[0];
        assert_eq!(agent.agent.as_deref(), Some("codex"));
        assert_eq!(agent.agent_status, "blocked");
        assert_eq!(agent.terminal_id, terminal);
        assert_eq!(agent.workspace_id, workspace);
        assert_eq!(agent.tab_id, tab);
        assert_eq!(agent.pane_id, pane);
        run(command(
            session,
            &[
                "pane",
                "report-agent-session",
                &pane,
                "--source",
                "herdr:codex",
                "--agent",
                "codex",
                "--agent-session-id",
                "lazysh-owned-634",
            ],
        )
        .unwrap());
        let referenced = snapshot();
        let projected = referenced
            .agents
            .as_ref()
            .unwrap()
            .iter()
            .find(|agent| agent.pane_id == pane && agent.terminal_id == terminal)
            .unwrap();
        assert_eq!(
            serde_json::to_value(&projected.agent_session).unwrap(),
            serde_json::json!({"source":"herdr:codex","agent":"codex","kind":"id","value":"lazysh-owned-634"})
        );
        run(action_command(
            session,
            &HerdrAction::FocusAgent {
                target: pane.clone(),
            },
        )
        .unwrap());
        run(action_command(
            session,
            &HerdrAction::ZoomPane {
                target: pane.clone(),
            },
        )
        .unwrap());
        run(action_command(
            session,
            &HerdrAction::SplitPane {
                target: pane,
                horizontal: true,
                directory: temp.to_str().unwrap().into(),
            },
        )
        .unwrap());
        run(action_command(
            session,
            &HerdrAction::RenameWorkspace {
                target: workspace.clone(),
                label: "literal'$(touch nope)".into(),
            },
        )
        .unwrap());
        run(action_command(
            session,
            &HerdrAction::CreateTab {
                workspace: workspace.clone(),
                label: "tab".into(),
                directory: temp.to_str().unwrap().into(),
            },
        )
        .unwrap());
        let tree = snapshot();
        assert_eq!(tree.workspaces[0].label, "literal'$(touch nope)");
        assert_eq!(tree.tabs.len(), 2);
        assert_eq!(tree.panes.len(), 3);
        // The companion's exact `pane.focus` moves focus to a live pane that does not have it,
        // and the real server then reports that pane and its tab as the focused ones.
        let (focus, focus_tab) = tree
            .panes
            .iter()
            .find(|pane| !pane.focused)
            .map(|pane| (pane.pane_id.clone(), pane.tab_id.clone()))
            .unwrap();
        run(action_command(
            session,
            &HerdrAction::FocusPane {
                target: focus.clone(),
            },
        )
        .unwrap());
        let refocused = snapshot();
        let focused: Vec<_> = refocused.panes.iter().filter(|pane| pane.focused).collect();
        assert_eq!(focused.len(), 1);
        assert_eq!(focused[0].pane_id, focus);
        assert!(refocused
            .tabs
            .iter()
            .any(|tab| tab.tab_id == focus_tab && tab.focused));
        let tab = tree.tabs[1].tab_id.clone();
        run(action_command(
            session,
            &HerdrAction::RenameTab {
                target: tab.clone(),
                label: "second".into(),
            },
        )
        .unwrap());
        run(action_command(
            session,
            &HerdrAction::FocusTab {
                target: tab.clone(),
            },
        )
        .unwrap());
        run(action_command(session, &HerdrAction::FocusWorkspace { target: workspace }).unwrap());
        // Closing the second tab leaves the workspace's first tab and its panes untouched.
        let before = snapshot();
        run(action_command(session, &HerdrAction::CloseTab { target: tab }).unwrap());
        let closed = snapshot();
        assert_eq!(closed.tabs.len(), 1);
        assert_eq!(closed.tabs[0].tab_id, before.tabs[0].tab_id);
        assert_eq!(closed.panes.len(), 2);
        run(action_command(
            session,
            &HerdrAction::CreateWorkspace {
                label: "new workspace".into(),
                directory: temp.to_str().unwrap().into(),
            },
        )
        .unwrap());
        let tree = snapshot();
        assert_eq!(tree.workspaces.len(), 2);
        // Stale exact targets fail as one recognizable error and the server survives.
        let refused = |action: &HerdrAction| {
            let output = herdr
                .command("sh")
                .arg("-c")
                .arg(action_command(session, action).unwrap().render())
                .output()
                .unwrap();
            assert!(!output.status.success());
            missing_target(SshError::new(
                "remote_command_failed",
                String::from_utf8(output.stderr).unwrap().trim(),
            ))
        };
        let gone = |kind: char| format!("{}:{kind}999", tree.workspaces[0].workspace_id);
        for action in [
            HerdrAction::FocusWorkspace {
                target: "w999".into(),
            },
            HerdrAction::FocusTab { target: gone('t') },
            HerdrAction::CloseTab { target: gone('t') },
            HerdrAction::FocusPane { target: gone('p') },
            HerdrAction::FocusAgent { target: gone('p') },
            HerdrAction::ZoomPane { target: gone('p') },
            HerdrAction::ClosePane { target: gone('p') },
            HerdrAction::RenamePane {
                target: gone('p'),
                label: "x".into(),
            },
            HerdrAction::ResizePane {
                target: gone('p'),
                direction: ResizeDirection::Left,
                amount: 5,
            },
            HerdrAction::CloseWorkspace {
                target: "w999".into(),
            },
        ] {
            assert_eq!(refused(&action).kind(), "herdr_target_missing");
        }
        assert_eq!(snapshot().workspaces.len(), 2);
        // Rename, resize and close a pane; each result is read from the product, the geometry from `pane layout`.
        let first = tree.workspaces[0].workspace_id.clone();
        let second = tree.workspaces[1].workspace_id.clone();
        let (left, right) = {
            let panes: Vec<_> = tree
                .panes
                .iter()
                .filter(|p| p.workspace_id == first)
                .collect();
            assert_eq!(panes.len(), 2);
            (panes[0].pane_id.clone(), panes[1].pane_id.clone())
        };
        run(action_command(
            session,
            &HerdrAction::RenamePane {
                target: left.clone(),
                label: "build 'x' $(touch nope) #{y};".into(),
            },
        )
        .unwrap());
        let labels = |tree: &HerdrTree| -> Vec<Option<String>> {
            tree.panes
                .iter()
                .filter(|p| p.workspace_id == first)
                .map(|p| p.label.clone())
                .collect()
        };
        assert_eq!(
            labels(&snapshot()),
            [Some("build 'x' $(touch nope) #{y};".to_string()), None]
        );
        assert!(!temp.join("nope").exists());
        // The ratio of the one split of the first workspace's tab, read through `pane layout`.
        let split = || -> (f64, [u64; 2]) {
            let layout: serde_json::Value =
                serde_json::from_str(&run(
                    command(session, &["pane", "layout", "--pane", &left]).unwrap()
                ))
                .unwrap();
            let layout = &layout["result"]["layout"];
            assert_eq!(layout["splits"].as_array().unwrap().len(), 1);
            let width = |pane: &str| {
                layout["panes"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|row| row["pane_id"] == pane)
                    .unwrap()["rect"]["width"]
                    .as_u64()
                    .unwrap()
            };
            (
                layout["splits"][0]["ratio"].as_f64().unwrap(),
                [width(&left), width(&right)],
            )
        };
        let (ratio, widths) = split();
        for (direction, amount) in [(ResizeDirection::Right, 10), (ResizeDirection::Left, 5)] {
            let before = split();
            run(action_command(
                session,
                &HerdrAction::ResizePane {
                    target: left.clone(),
                    direction,
                    amount,
                },
            )
            .unwrap());
            let after = split();
            let signed = if amount == 10 { 0.10 } else { -0.05 };
            assert!(
                (after.0 - (before.0 + signed)).abs() < 0.001,
                "{before:?} {after:?}"
            );
            assert_eq!(after.1[0] + after.1[1], widths[0] + widths[1]);
            assert_eq!(after.1[0] > before.1[0], amount == 10);
        }
        assert!(split().0 > ratio);
        run(action_command(
            session,
            &HerdrAction::ClosePane {
                target: right.clone(),
            },
        )
        .unwrap());
        let closed = snapshot();
        assert!(closed.panes.iter().all(|p| p.pane_id != right));
        assert_eq!(
            closed
                .panes
                .iter()
                .filter(|p| p.workspace_id == first)
                .count(),
            1
        );
        assert_eq!(closed.workspaces.len(), 2);
        assert_eq!(
            refused(&HerdrAction::ClosePane { target: right }).kind(),
            "herdr_target_missing"
        );
        // A primary workspace with a linked worktree workspace is refused, never widened to the group.
        let repository = temp.join("repository");
        std::fs::create_dir(&repository).unwrap();
        let git = |args: &[&str]| {
            lazysh_common::test_support::successful_output(
                std::process::Command::new("git")
                    .args([
                        "-C",
                        repository.to_str().unwrap(),
                        "-c",
                        "user.email=a@b.c",
                        "-c",
                        "user.name=n",
                    ])
                    .args(args),
            )
        };
        git(&["init", "-q"]);
        git(&["commit", "-q", "--allow-empty", "-m", "init"]);
        run(action_command(
            session,
            &HerdrAction::CreateWorkspace {
                label: "primary".into(),
                directory: repository.to_str().unwrap().into(),
            },
        )
        .unwrap());
        let primary = snapshot()
            .workspaces
            .iter()
            .find(|w| w.label == "primary")
            .unwrap()
            .workspace_id
            .clone();
        run(command(
            session,
            &[
                "worktree",
                "create",
                "--workspace",
                &primary,
                "--branch",
                "linked",
                "--path",
                temp.join("linked").to_str().unwrap(),
                "--trust-repository",
                "--no-focus",
            ],
        )
        .unwrap());
        assert_eq!(snapshot().workspaces.len(), 4);
        assert_eq!(
            refused(&HerdrAction::CloseWorkspace { target: primary }).kind(),
            "herdr_group_close_required"
        );
        assert_eq!(snapshot().workspaces.len(), 4);
        // Closing the other workspace removes it and its panes and leaves the first untouched.
        run(action_command(
            session,
            &HerdrAction::CloseWorkspace {
                target: second.clone(),
            },
        )
        .unwrap());
        let tree = snapshot();
        assert!(tree.workspaces.iter().all(|w| w.workspace_id != second));
        assert!(tree.panes.iter().all(|p| p.workspace_id != second));
        assert_eq!(tree.workspaces.len(), 3);
        assert_eq!(
            tree.panes
                .iter()
                .filter(|p| p.workspace_id == first)
                .count(),
            1
        );
        run(command(session, &["server", "stop"]).unwrap());
    }
    // The fake `codex` is a POSIX shell script made executable with a Unix mode.
    #[cfg(unix)]
    #[test]
    #[ignore = "requires herdr on PATH; runs an isolated headless server"]
    fn real_herdr_codex_state_is_detected_and_an_idle_prompt_matches_the_version() {
        use std::os::unix::fs::PermissionsExt;
        let herdr = RealHerdr::start();
        let home = herdr.path();
        // A process named `codex` repaints controlled screen and title text, so
        // stock Herdr applies its own Codex detection rules to a known terminal.
        let script = home.join("bin/codex");
        std::fs::write(
            &script,
            "#!/bin/sh\nlast=\nwhile :; do b=$(cat \"$HOME/body\" 2>/dev/null); \
             if [ \"$b\" != \"$last\" ]; then printf '\\033[2J\\033[H%s\\n' \"$b\"; last=$b; fi; \
             printf '\\033]0;%s\\007' \"$(cat \"$HOME/title\" 2>/dev/null)\"; sleep 0.1; done\n",
        )
        .unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o700)).unwrap();
        let paint = |body: &str, title: &str| {
            for (name, text) in [("body", body), ("title", title)] {
                let staged = home.join(format!("{name}.next"));
                std::fs::write(&staged, text).unwrap();
                std::fs::rename(staged, home.join(name)).unwrap();
            }
        };
        paint("\u{203a} ", "");
        let session = "default";
        herdr.run(
            action_command(
                session,
                &HerdrAction::CreateWorkspace {
                    label: "codex".into(),
                    directory: home.to_str().unwrap().into(),
                },
            )
            .unwrap(),
        );
        let snapshot =
            || parse(&herdr.run(command(session, &["api", "snapshot"]).unwrap())).unwrap();
        let tree = snapshot();
        let workspace = &tree
            .workspaces
            .iter()
            .find(|w| w.label == "codex")
            .unwrap()
            .workspace_id;
        let pane = tree
            .panes
            .iter()
            .find(|p| &p.workspace_id == workspace)
            .unwrap()
            .pane_id
            .clone();
        herdr.run(command(session, &["pane", "run", &pane, "codex"]).unwrap());
        let expect = |status: &str| {
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
            loop {
                let tree = snapshot();
                let agent =
                    tree.agents.unwrap().into_iter().find(|agent| {
                        agent.pane_id == pane && agent.agent.as_deref() == Some("codex")
                    });
                if let Some(agent) = agent.filter(|agent| agent.agent_status == status) {
                    let pane = tree
                        .panes
                        .iter()
                        .find(|p| p.pane_id == agent.pane_id)
                        .unwrap();
                    assert_eq!(pane.agent_status, status);
                    return agent;
                }
                assert!(
                    std::time::Instant::now() < deadline,
                    "Herdr never reported {status} for the codex pane"
                );
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
        };
        // Herdr 0.9.3 has no idle rule for an idle Codex prompt and reports
        // Unknown; 0.9.4 and later settle the same prompt to Idle.
        let version = herdr.run(Cmd::new(&[], &["herdr", "--version"]));
        let idle = if version.trim() == "herdr 0.9.3" {
            "unknown"
        } else {
            "idle"
        };
        expect(idle);
        paint(
            "\u{2022} Working (12s \u{2022} esc to interrupt)\n\n\u{203a} ",
            "",
        );
        expect("working");
        paint("\u{203a} ", "Action Required");
        expect("blocked");
        paint("\u{203a} ", "");
        expect(idle);
        // Herdr's own Codex session report is the exact pane context the client
        // joins with a companion lifecycle report; it never changes Herdr's state.
        herdr.run(
            command(
                session,
                &[
                    "pane",
                    "report-agent-session",
                    &pane,
                    "--source",
                    "herdr:codex",
                    "--agent",
                    "codex",
                    "--agent-session-id",
                    "lazysh-owned-990",
                ],
            )
            .unwrap(),
        );
        let agent = expect(idle);
        assert_eq!(
            serde_json::to_value(&agent.agent_session).unwrap(),
            serde_json::json!({"source":"herdr:codex","agent":"codex","kind":"id","value":"lazysh-owned-990"})
        );
        herdr.run(command(session, &["server", "stop"]).unwrap());
    }
    /// Stops the isolated Herdr server a local-session test started.
    #[cfg(unix)]
    struct LocalServer(std::process::Child);
    #[cfg(unix)]
    impl Drop for LocalServer {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
    #[cfg(unix)]
    #[tokio::test]
    #[ignore = "requires herdr on PATH; runs an isolated headless server"]
    async fn real_local_session_shows_the_tree_focuses_a_tab_and_creates_workspaces_with_literal_names(
    ) {
        let home = Isolated::new();
        let (app, id) = home.session_on_process_path().await;
        // The session's host tools and this server see the same temporary HOME and XDG_CONFIG_HOME.
        let server = home
            .command("herdr")
            .arg("server")
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .unwrap();
        let _server = LocalServer(server);
        wait_until_ready(|| home.command("herdr"));
        let tree = || {
            ok(herdr_tree(
                app.state(),
                app.state(),
                id.clone(),
                "default".into(),
                lease(),
            ))
        };
        let act = |action| {
            ok(herdr_action(
                app.state(),
                app.state(),
                id.clone(),
                "default".into(),
                action,
                lease(),
            ))
        };
        assert!(tree().await.workspaces.is_empty());
        let work = home.path().join("work dir 'q'");
        std::fs::create_dir(&work).unwrap();
        let directory = work.to_str().unwrap().to_owned();
        let label = "literal 'quote' \"double\" $(touch nope)#;";
        let created = ok(crate::herdr_create::herdr_workspace_create(
            app.state(),
            app.state(),
            id.clone(),
            "default".into(),
            serde_json::from_value(serde_json::json!({"target":{"type":"directory","label":label,"directory":directory}})).unwrap(),
            lease(),
        ))
        .await;
        let created = serde_json::to_value(created).unwrap();
        let snapshot = tree().await;
        assert_eq!(snapshot.workspaces.len(), 1);
        assert_eq!(snapshot.workspaces[0].label, label);
        assert_eq!(created["workspaceId"], snapshot.workspaces[0].workspace_id);
        assert_eq!(snapshot.panes[0].cwd.as_deref(), Some(directory.as_str()));
        let workspace = snapshot.workspaces[0].workspace_id.clone();
        act(HerdrAction::CreateTab {
            workspace,
            label: "tab 'two' $(touch nope);".into(),
            directory: directory.clone(),
        })
        .await;
        let snapshot = tree().await;
        assert_eq!(snapshot.tabs.len(), 2);
        assert!(snapshot.tabs[0].focused && !snapshot.tabs[1].focused);
        assert_eq!(snapshot.tabs[1].label, "tab 'two' $(touch nope);");
        act(HerdrAction::FocusTab {
            target: snapshot.tabs[1].tab_id.clone(),
        })
        .await;
        let focused = tree().await;
        assert!(!focused.tabs[0].focused && focused.tabs[1].focused);
        // A stale exact target is one recognizable error and the server survives.
        let gone = herdr_action(
            app.state(),
            app.state(),
            id.clone(),
            "default".into(),
            HerdrAction::FocusWorkspace {
                target: "w999".into(),
            },
            lease(),
        )
        .await
        .unwrap_err();
        assert_eq!(gone.into_inner().unwrap().kind(), "herdr_target_missing");
        assert_eq!(tree().await.tabs.len(), 2);
        assert!(!home.path().join("nope").exists());
    }
    #[test]
    fn maps_only_herdr_missing_target_failures() {
        let failed = |message: &str| SshError::new("remote_command_failed", message);
        for code in [
            "workspace_not_found",
            "tab_not_found",
            "pane_not_found",
            "agent_not_found",
        ] {
            let message = format!(
                r#"{{"error":{{"code":"{code}","message":"gone"}},"id":"cli:workspace:focus"}}"#
            );
            assert_eq!(
                missing_target(failed(&message)).kind(),
                "herdr_target_missing"
            );
        }
        assert_eq!(
            missing_target(failed("lazysh-agent: HerdrFocusMissing: operation failed")).kind(),
            "herdr_target_missing"
        );
        for kept in [
            failed("lazysh-agent: HerdrFocusInvalid: operation failed"),
            failed(r#"{"error":{"code":"server_unavailable","message":"x"},"id":"cli"}"#),
            failed("workspace_not_found"),
            SshError::new(
                "timeout",
                r#"{"error":{"code":"workspace_not_found","message":"x"}}"#,
            ),
        ] {
            let kind = kept.kind();
            assert_eq!(missing_target(kept).kind(), kind);
        }
    }
    #[test]
    fn history_reads_one_exact_pane_of_a_literal_session() {
        assert_eq!(
            history_command("a'$(touch nope)", "w1:p2", 1000).unwrap().render(),
            "herdr --session 'a'\\''$(touch nope)' pane read w1:p2 --source recent-unwrapped --lines 1000"
        );
        for pane in ["", "p1; touch nope", "w1:t2", "$(touch nope)"] {
            assert!(history_command("s", pane, 1).is_err(), "{pane:?}");
        }
    }
    #[test]
    fn history_reads_the_one_focused_pane_and_refuses_a_session_with_none() {
        let mut source = reported_snapshot();
        let tree = parse(&source.to_string()).unwrap();
        assert_eq!(focused_pane(&tree).unwrap().pane_id, "w1:p3");
        source["result"]["snapshot"]["panes"][0]["focused"] = false.into();
        let tree = parse(&source.to_string()).unwrap();
        assert_eq!(
            focused_pane(&tree).unwrap_err().kind(),
            "herdr_target_missing"
        );
    }
    #[test]
    #[ignore = "requires herdr on PATH; runs an isolated headless server"]
    fn real_herdr_history_serves_the_newest_1000_lines_of_the_focused_pane() {
        use crate::multiplexer_history::{read_numbered_5000, HERDR_LINES};
        let herdr = RealHerdr::start();
        let session = "default";
        herdr.run(
            action_command(
                session,
                &HerdrAction::CreateWorkspace {
                    label: "history".into(),
                    directory: herdr.path().to_str().unwrap().into(),
                },
            )
            .unwrap(),
        );
        let tree = parse(&herdr.run(command(session, &["api", "snapshot"]).unwrap())).unwrap();
        let pane = focused_pane(&tree).unwrap().pane_id.clone();
        herdr.run(command(session, &["pane", "run", &pane, "seq 1 5000"]).unwrap());
        let history = read_numbered_5000(
            || herdr.run(history_command(session, &pane, HERDR_LINES).unwrap()),
            Some(HERDR_LINES),
        );
        // Herdr caps `pane read` at 1000 lines, so the view is the newest ones and says it was cut.
        assert!(history.truncated);
        assert!(history.lines <= HERDR_LINES);
        assert!(history.text.lines().any(|line| line == "4999"));
        assert!(!history.text.lines().any(|line| line == "1"));
        herdr.run(command(session, &["server", "stop"]).unwrap());
    }
    #[test]
    fn rejects_nonexact_targets_and_quotes_session_and_labels() {
        assert!(action_command(
            "test",
            &HerdrAction::FocusAgent {
                target: "w1:p2 --current".into()
            }
        )
        .is_err());
        assert!(action_command(
            "test",
            &HerdrAction::FocusAgent {
                target: "w1:t2".into()
            }
        )
        .is_err());
        assert_eq!(
            action_command(
                "a'$(echo x)",
                &HerdrAction::RenameTab {
                    target: "w1:t2".into(),
                    label: "a;$(echo x)".into()
                }
            )
            .unwrap()
            .render(),
            "herdr --session 'a'\\''$(echo x)' tab rename w1:t2 'a;$(echo x)'"
        );
    }

    #[cfg(unix)]
    #[test]
    fn every_action_and_the_tree_read_run_the_chosen_herdr_and_never_the_other() {
        // Exact pane focus runs the companion, which resolves `herdr` from the PATH this wrapper sets.
        let actions = [
            serde_json::json!({"type":"createWorkspace","label":"w","directory":"/tmp"}),
            serde_json::json!({"type":"renameWorkspace","target":"w1","label":"x"}),
            serde_json::json!({"type":"focusWorkspace","target":"w1"}),
            serde_json::json!({"type":"createTab","workspace":"w1","label":"t","directory":"/tmp"}),
            serde_json::json!({"type":"renameTab","target":"w1:t2","label":"x"}),
            serde_json::json!({"type":"closeTab","target":"w1:t2"}),
            serde_json::json!({"type":"focusTab","target":"w1:t2"}),
            serde_json::json!({"type":"focusAgent","target":"w1:p3"}),
            serde_json::json!({"type":"splitPane","target":"w1:p3","horizontal":true,"directory":"/tmp"}),
            serde_json::json!({"type":"zoomPane","target":"w1:p3"}),
        ];
        let mut commands: Vec<String> = actions
            .into_iter()
            .map(|action| {
                action_command("owned", &serde_json::from_value(action).unwrap())
                    .unwrap()
                    .render()
            })
            .collect();
        commands.push(command("owned", &["api", "snapshot"]).unwrap().render());
        crate::herdr_backend::sandbox::assert_both_backends(&commands);
    }
}
