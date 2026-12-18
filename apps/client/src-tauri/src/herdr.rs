use crate::app_lock::AccessLease;
use crate::host::{CmdExec, Host};
use crate::local::LocalState;
use crate::ssh::{quote, AppState, Result, SshError, FILE_LIMIT, OP_TIMEOUT};
#[cfg(test)]
use lazysh_multiplexer_protocol::herdr::ResizeDirection;
use serde::Deserialize;
use tauri::State;

pub(crate) use lazysh_multiplexer_protocol::herdr::{
    action_command, command, focused_pane, history_command, missing_target, parse, selected_agent,
    target, text, HerdrAction, HerdrTree,
};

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
    use crate::host::Cmd;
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

    #[test]
    fn fresh_dialog_capture_requires_the_exact_unlinked_pane_and_agent() {
        let target:FreshPaneTarget=serde_json::from_value(serde_json::json!({"herdrSession":"owned","workspace":"w1","tab":"w1:t2","pane":"w1:p3","terminal":"terminal-3","agent":"codex"})).unwrap();
        let mut snapshot: serde_json::Value = serde_json::from_str(r#"{"result":{"type":"session_snapshot","snapshot":{"workspaces":[{"workspace_id":"w1","label":"Owned","focused":true,"agent_status":"working"}],"tabs":[{"workspace_id":"w1","tab_id":"w1:t2","label":"Agent","number":1,"focused":true,"agent_status":"working"}],"panes":[{"workspace_id":"w1","tab_id":"w1:t2","pane_id":"w1:p3","terminal_id":"terminal-3","focused":true,"agent_status":"working"}],"agents":[{"terminal_id":"terminal-3","workspace_id":"w1","tab_id":"w1:t2","pane_id":"w1:p3","agent":"codex","name":null,"agent_status":"working"}]}}}"#).unwrap();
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
