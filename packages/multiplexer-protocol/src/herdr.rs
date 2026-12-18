//! Herdr: the validated `herdr --session` command lines, the exact-target rules and the parser for `herdr api snapshot`,
//! as pure functions over strings.
use lazysh_host_base::{Cmd, Result, SshError};
use serde::{Deserialize, Serialize};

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
    pub source: String,
    pub agent: String,
    pub kind: String,
    pub value: String,
}

// Project only bounded provider IDs; path references and optional private metadata are discarded.
pub fn reported_session<'de, D: serde::Deserializer<'de>>(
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

pub fn text(value: &str, max: usize) -> Result<()> {
    crate::tmux::validate_text(value, max, "Invalid Herdr name or path")
}

pub fn target(value: &str, kind: Option<char>) -> Result<()> {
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
pub fn command(session: &str, args: &[&str]) -> Result<Cmd> {
    text(session, 200)?;
    let mut argv = vec!["herdr", "--session", session];
    argv.extend(args);
    Ok(Cmd::new(&[], &argv).herdr())
}
pub fn parse(output: &str) -> Result<HerdrTree> {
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
pub fn action_command(session: &str, action: &HerdrAction) -> Result<Cmd> {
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
pub fn history_command(session: &str, pane: &str, lines: usize) -> Result<Cmd> {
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
pub fn focused_pane(tree: &HerdrTree) -> Result<&Pane> {
    tree.panes
        .iter()
        .find(|pane| pane.focused)
        .ok_or_else(|| SshError::new("herdr_target_missing", "Herdr has no focused pane to read"))
}

/// Herdr reports a stale exact target as one JSON error line on stderr. Both
/// 0.9.3 and 0.9.5 use these codes; 0.9.4+ also returns them for out-of-range
/// workspace numbers instead of crashing the server. Exact pane focus goes
/// through the companion, which reports Herdr's `pane_not_found` as its own class.
/// Closing a primary workspace that has linked worktree workspaces is refused
/// with `workspace_group_close_required`; lazysh never widens that to the group.
pub fn missing_target(error: SshError) -> SshError {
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

pub fn selected_agent(tree: &HerdrTree, pane: &str, terminal: &str, agent: &str, id: &str) -> bool {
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

#[cfg(test)]
mod tests {
    use super::*;
    fn reported_snapshot() -> serde_json::Value {
        serde_json::json!({"result":{"type":"session_snapshot","snapshot":{
            "workspaces":[{"workspace_id":"w1","label":"Owned","focused":true,"agent_status":"working"}],
            "tabs":[{"workspace_id":"w1","tab_id":"w1:t2","label":"Agent","number":1,"focused":true,"agent_status":"working"}],
            "panes":[{"workspace_id":"w1","tab_id":"w1:t2","pane_id":"w1:p3","terminal_id":"terminal-3","focused":true,"agent_status":"working"}],
            "agents":[{"terminal_id":"terminal-3","workspace_id":"w1","tab_id":"w1:t2","pane_id":"w1:p3","agent":"codex","name":null,"agent_status":"working"}]
        }}})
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
}
