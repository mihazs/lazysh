//! The Agent view's model picker: lists the models an agent offers and switches one through the host companion's
//! `lazysh-agent models` and `set-model`, over the same local or SSH transport as the other companion commands (#3925).
//! Only ids the list returned reach the host, and every value is checked here before it is put in a command line.
use crate::{
    app_lock::AccessLease,
    approvals::{companion_json, Reply},
    local::LocalState,
    ssh::{quote, AppState, Result, SshError},
};
use tauri::State;

const AGENTS: [&str; 13] = [
    "claude",
    "codex",
    "opencode",
    "antigravity",
    "gemini",
    "grok",
    "cline",
    "copilot",
    "kimi",
    "droid",
    "cursor",
    "amp",
    "pi",
];

fn invalid() -> SshError {
    SshError::new("invalid_input", "Invalid model request")
}

fn word(value: &str, max: usize, allowed: impl Fn(u8) -> bool) -> bool {
    (1..=max).contains(&value.len()) && value.bytes().all(allowed)
}

/// ` --name='value'` for a value that is there, nothing otherwise.
fn option(name: &str, value: Option<&str>) -> String {
    value
        .map(|value| format!(" --{name}={}", quote(value)))
        .unwrap_or_default()
}

/// The arguments naming the agent and, when there is one, the pane and session the request is about. A pane is named as the
/// agent's hook report names it: `%7` (with the `tmux:<label>` server it is on), `zellij:<session>:<n>` or `herdr:<session>:<pane>`.
fn target(
    agent: &str,
    pane_id: Option<&str>,
    server: Option<&str>,
    agent_session_id: Option<&str>,
) -> Result<String> {
    let tmux_pane = pane_id.is_some_and(|pane| {
        pane.strip_prefix('%')
            .is_some_and(|rest| word(rest, 12, |b| b.is_ascii_digit()))
    });
    let pane_ok = pane_id.is_none_or(|pane| tmux_pane || lazysh_common::valid_pane_identity(pane));
    let server_ok = server.is_none_or(|server| {
        server.strip_prefix("tmux:").is_some_and(|label| {
            word(label, 64, |b| {
                b.is_ascii_alphanumeric() || b"._-".contains(&b)
            })
        })
    });
    let session_ok = agent_session_id
        .is_none_or(|id| word(id, 128, |b| b.is_ascii_alphanumeric() || b"-_".contains(&b)));
    if !AGENTS.contains(&agent)
        || !pane_ok
        || !server_ok
        || !session_ok
        || (server.is_some() && !tmux_pane)
    {
        return Err(invalid());
    }
    Ok(format!(
        "--agent={agent}{}{}{}",
        option("pane-id", pane_id),
        option("server", server),
        option("session-id", agent_session_id)
    ))
}

/// A model or effort id exactly as `models` listed it: bounded printable text, quoted for the shell.
fn id(value: &str) -> bool {
    word(value, 128, |b| b.is_ascii_graphic())
}

fn list_command(
    agent: &str,
    pane_id: Option<&str>,
    server: Option<&str>,
    agent_session_id: Option<&str>,
) -> Result<String> {
    Ok(format!(
        "lazysh-agent models {}",
        target(agent, pane_id, server, agent_session_id)?
    ))
}

fn set_command(
    agent: &str,
    pane_id: Option<&str>,
    server: Option<&str>,
    agent_session_id: Option<&str>,
    model: Option<&str>,
    effort: Option<&str>,
) -> Result<String> {
    // Effort is per model, so an effort never travels without its model.
    if model.is_none_or(|model| !id(model)) || effort.is_some_and(|effort| !id(effort)) {
        return Err(invalid());
    }
    Ok(format!(
        "lazysh-agent set-model {}{}{}",
        target(agent, pane_id, server, agent_session_id)?,
        option("model", model),
        option("effort", effort)
    ))
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn agent_models_list(
    state: State<'_, AppState>,
    local: State<'_, LocalState>,
    session_id: String,
    agent: String,
    pane_id: Option<String>,
    server: Option<String>,
    agent_session_id: Option<String>,
    access: AccessLease,
) -> Reply {
    let command = list_command(
        &agent,
        pane_id.as_deref(),
        server.as_deref(),
        agent_session_id.as_deref(),
    );
    companion_json(&state, &local, &session_id, command, &access).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn agent_models_set(
    state: State<'_, AppState>,
    local: State<'_, LocalState>,
    session_id: String,
    agent: String,
    pane_id: Option<String>,
    server: Option<String>,
    agent_session_id: Option<String>,
    model: Option<String>,
    effort: Option<String>,
    access: AccessLease,
) -> Reply {
    let command = set_command(
        &agent,
        pane_id.as_deref(),
        server.as_deref(),
        agent_session_id.as_deref(),
        model.as_deref(),
        effort.as_deref(),
    );
    companion_json(&state, &local, &session_id, command, &access).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_list_names_the_agent_and_quotes_what_the_view_knows_of_the_pane() {
        assert_eq!(
            list_command("claude", None, None, None).unwrap(),
            "lazysh-agent models --agent=claude"
        );
        assert_eq!(
            list_command("claude", Some("%7"), Some("tmux:work"), Some("5257b487-48cd")).unwrap(),
            "lazysh-agent models --agent=claude --pane-id='%7' --server='tmux:work' --session-id='5257b487-48cd'"
        );
    }

    #[test]
    fn a_zellij_or_herdr_pane_is_named_by_its_identity_and_quoted_whole() {
        assert_eq!(
            list_command("claude", Some("zellij:my:odd name:12"), None, None).unwrap(),
            "lazysh-agent models --agent=claude --pane-id='zellij:my:odd name:12'"
        );
        assert_eq!(
            set_command("codex", Some("herdr:work:w1:p1"), None, Some("abc-1"), Some("m"), None).unwrap(),
            "lazysh-agent set-model --agent=codex --pane-id='herdr:work:w1:p1' --session-id='abc-1' --model='m'"
        );
    }

    #[test]
    fn a_change_carries_ids_only_and_never_an_effort_without_its_model() {
        assert_eq!(
            set_command("claude", Some("%7"), None, None, Some("claude-opus-5-5"), Some("max")).unwrap(),
            "lazysh-agent set-model --agent=claude --pane-id='%7' --model='claude-opus-5-5' --effort='max'"
        );
        assert!(set_command("claude", Some("%7"), None, None, None, Some("max")).is_err());
        assert!(set_command("claude", Some("%7"), None, None, None, None).is_err());
    }

    #[test]
    fn a_change_for_an_agent_with_a_service_needs_no_pane() {
        assert_eq!(
            set_command("opencode", None, None, Some("ses_9"), Some("openai/gpt-5"), Some("high")).unwrap(),
            "lazysh-agent set-model --agent=opencode --session-id='ses_9' --model='openai/gpt-5' --effort='high'"
        );
    }

    #[test]
    fn anything_that_could_reach_another_command_or_shell_word_is_refused() {
        for refused in [
            list_command("claude; id", None, None, None),
            list_command("unknown", None, None, None),
            list_command("claude", Some("%7;x"), None, None),
            list_command("claude", Some("7"), None, None),
            list_command("claude", None, Some("tmux:work"), None),
            list_command("claude", Some("%7"), Some("zellij:work"), None),
            // A Zellij or Herdr pane names its own session: a tmux server beside it is a mistake, and so is a pane no hook reports.
            list_command("claude", Some("zellij:work:3"), Some("tmux:work"), None),
            list_command("claude", Some("herdr:work:w1:p1"), Some("tmux:work"), None),
            list_command("claude", Some("zellij:work"), None, None),
            list_command("claude", Some("herdr:work:3"), None, None),
            list_command("claude", Some("terminal_3"), None, None),
            list_command(
                "claude",
                Some("lazysh:0123456789abcdef0123456789abcdef"),
                None,
                None,
            ),
            list_command("claude", Some("%7"), Some("tmux:../x"), None),
            list_command("claude", Some("%7"), None, Some("a b")),
            set_command("claude", Some("%7"), None, None, Some("a b"), None),
            set_command("claude", Some("%7"), None, None, Some("x\n"), None),
            set_command(
                "claude",
                Some("%7"),
                None,
                None,
                Some("m"),
                Some(&"e".repeat(129)),
            ),
        ] {
            assert!(refused.is_err());
        }
        // A quote in an id is quoted, never closes the argument.
        assert!(
            set_command("claude", Some("%7"), None, None, Some("it's"), None)
                .unwrap()
                .contains("--model='it'\\''s'")
        );
    }
}
