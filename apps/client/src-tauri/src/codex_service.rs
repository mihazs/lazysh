//! Answers the approval or question a Codex turn waits on, and interrupts it, through the host
//! companion's `codex-service` commands, which speak to the app-server daemon the terminal uses.
use crate::{
    app_lock::AccessLease,
    approvals::{companion_json, Reply},
    local::LocalState,
    ssh::{quote, AppState, Result, SshError},
};
use tauri::State;

fn invalid() -> SshError {
    SshError::new("invalid_input", "Invalid Codex service request")
}

/// The thread a command is about.
fn target(agent_session_id: &str) -> Result<String> {
    uuid::Uuid::parse_str(agent_session_id).map_err(|_| invalid())?;
    Ok(format!("--session-id={}", quote(agent_session_id)))
}

/// One decision for an approval, or a JSON object of question id to answer.
fn reply_command(
    agent_session_id: &str,
    id: u32,
    expected_hash: &str,
    decision: Option<&str>,
    answer: Option<&str>,
) -> Result<String> {
    if expected_hash.len() != 64 || !expected_hash.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(invalid());
    }
    let tail = match (decision, answer) {
        (Some(decision @ ("accept" | "acceptForSession" | "decline" | "cancel")), None) => {
            format!("--decision {decision}")
        }
        (None, Some(json))
            if json.len() <= 16 * 1024
                && serde_json::from_str::<serde_json::Map<String, serde_json::Value>>(json)
                    .is_ok() =>
        {
            format!("--answer={}", quote(json))
        }
        _ => return Err(invalid()),
    };
    Ok(format!(
        "lazysh-agent codex-service reply {} --id {id} --expected-hash {} {tail}",
        target(agent_session_id)?,
        quote(expected_hash)
    ))
}

fn interrupt_command(agent_session_id: &str, turn_id: &str) -> Result<String> {
    if !(1..=128).contains(&turn_id.len())
        || !turn_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err(invalid());
    }
    Ok(format!(
        "lazysh-agent codex-service interrupt {} --turn-id={}",
        target(agent_session_id)?,
        quote(turn_id)
    ))
}

#[tauri::command]
pub async fn codex_service_list(
    state: State<'_, AppState>,
    local: State<'_, LocalState>,
    session_id: String,
    agent_session_id: String,
    access: AccessLease,
) -> Reply {
    let command =
        target(&agent_session_id).map(|target| format!("lazysh-agent codex-service list {target}"));
    companion_json(&state, &local, &session_id, command, &access).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn codex_service_reply(
    state: State<'_, AppState>,
    local: State<'_, LocalState>,
    session_id: String,
    agent_session_id: String,
    id: u32,
    expected_hash: String,
    decision: Option<String>,
    answer: Option<String>,
    access: AccessLease,
) -> Reply {
    let command = reply_command(
        &agent_session_id,
        id,
        &expected_hash,
        decision.as_deref(),
        answer.as_deref(),
    );
    companion_json(&state, &local, &session_id, command, &access).await
}

#[tauri::command]
pub async fn codex_service_interrupt(
    state: State<'_, AppState>,
    local: State<'_, LocalState>,
    session_id: String,
    agent_session_id: String,
    turn_id: String,
    access: AccessLease,
) -> Reply {
    let command = interrupt_command(&agent_session_id, &turn_id);
    companion_json(&state, &local, &session_id, command, &access).await
}

#[cfg(test)]
mod tests {
    use super::*;
    const THREAD: &str = "0199c0de-0000-7000-8000-000000000001";
    const HASH: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

    #[test]
    fn a_reply_names_the_exact_request_and_quotes_what_the_person_typed() {
        let command = reply_command(THREAD, 0, HASH, None, Some(r#"{"a":"it's $(bad)"}"#)).unwrap();
        assert_eq!(
            command,
            format!(
                r#"lazysh-agent codex-service reply --session-id='{THREAD}' --id 0 --expected-hash '{HASH}' --answer='{{"a":"it'\''s $(bad)"}}'"#
            )
        );
    }

    #[test]
    fn anything_that_could_reach_another_route_or_shell_word_is_refused() {
        for refused in [
            reply_command("x; id", 0, HASH, Some("accept"), None),
            reply_command(THREAD, 0, "short", Some("accept"), None),
            reply_command(THREAD, 0, HASH, Some("accept; id"), None),
            reply_command(THREAD, 0, HASH, Some("accept"), Some("{}")),
            reply_command(THREAD, 0, HASH, None, Some("[1]")),
            reply_command(THREAD, 0, HASH, None, None),
            interrupt_command(THREAD, "t; id"),
            interrupt_command(THREAD, ""),
        ] {
            assert!(refused.is_err());
        }
    }
}
