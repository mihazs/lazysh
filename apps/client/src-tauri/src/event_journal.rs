//! The host companion's journal of actionable agent events (`lazysh-agent event-journal`): bounded pages of
//! prompt-free lifecycle observations the inbox reads between its snapshot polls. The page is parsed strictly, so
//! nothing the companion did not promise reaches the web view.
use crate::{
    app_lock::{AccessLease, Guarded, GuardedError},
    host::Host,
    local::LocalState,
    ssh::{quote, AppState, Result, SshError},
};
use serde::{Deserialize, Serialize};
use tauri::State;

/// What a missing or too old companion answers instead of a page (see `Host::companion_required`).
const COMPANION_REQUIRED: &str = "lazysh-event-journal-companion-required";
const LIMIT: usize = 1 << 20;
const REASONS: [&str; 10] = [
    "question",
    "approval",
    "plan",
    "menu",
    "attention",
    "interrupted",
    "completion",
    "failed",
    "host_restarted",
    "multiplexer_failed",
];

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Entry {
    cursor: String,
    id: String,
    agent: String,
    session_id: String,
    project: String,
    pane_id: Option<String>,
    pane_server: Option<String>,
    reason: String,
    occurred_at: String,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Page {
    schema_version: u8,
    journal_id: String,
    events: Vec<Entry>,
    next_after: String,
    has_more: bool,
    pruned_through: String,
    gap: bool,
}
/// `unsupported`: the host companion predates the journal, so the caller keeps the snapshot path. `reset`: the
/// cursor does not belong to this host's journal any more (a new state directory), so the caller starts over.
#[derive(Serialize)]
#[serde(untagged)]
pub enum Journal {
    Page(Page),
    Unsupported { unsupported: bool },
    Reset { reset: bool },
}

fn cursor(value: &str) -> bool {
    (1..=18).contains(&value.len()) && value.bytes().all(|byte| byte.is_ascii_digit())
}
/// The time as the companion prints it (`2026-12-07T10:00:00.123456Z`); the app reads it as a date and refuses what it cannot.
fn is_time(value: &str) -> bool {
    (20..=40).contains(&value.len())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || b"-:.TZ+".contains(&byte))
}
fn bounded(value: &str, limit: usize) -> bool {
    value.len() <= limit && !value.chars().any(char::is_control)
}
fn command(after: Option<&str>, journal_id: Option<&str>, limit: Option<u8>) -> Result<String> {
    let invalid = || SshError::new("invalid_input", "Invalid event journal request");
    let limit = limit.unwrap_or(50);
    let after = after.filter(|after| *after != "0");
    if !(1..=100).contains(&limit)
        || after.is_some_and(|after| !cursor(after))
        || journal_id.is_some_and(|id| uuid::Uuid::parse_str(id).is_err())
        || (after.is_some() && journal_id.is_none())
    {
        return Err(invalid());
    }
    Ok(format!("lazysh-agent event-journal --limit {limit}")
        + &after
            .map(|after| format!(" --after {after}"))
            .unwrap_or_default()
        + &journal_id
            .map(|id| format!(" --journal-id {}", quote(id)))
            .unwrap_or_default())
}
fn parse(raw: &str) -> Result<Journal> {
    let invalid = || SshError::new("invalid_output", "Invalid event journal");
    if raw.trim() == COMPANION_REQUIRED {
        return Ok(Journal::Unsupported { unsupported: true });
    }
    let page: Page = (raw.len() <= LIMIT)
        .then(|| serde_json::from_str(raw).ok())
        .flatten()
        .ok_or_else(invalid)?;
    let valid = page.schema_version == 1
        && uuid::Uuid::parse_str(&page.journal_id).is_ok()
        && page.events.len() <= 100
        && cursor(&page.next_after)
        && cursor(&page.pruned_through)
        && page.events.iter().all(|entry| {
            cursor(&entry.cursor)
                && uuid::Uuid::parse_str(&entry.id).is_ok()
                && REASONS.contains(&entry.reason.as_str())
                && bounded(&entry.agent, 80)
                && bounded(&entry.session_id, 4096)
                && bounded(&entry.project, 4096)
                && entry
                    .pane_id
                    .as_deref()
                    .is_none_or(|pane| bounded(pane, 256))
                && entry
                    .pane_server
                    .as_deref()
                    .is_none_or(|server| bounded(server, 256))
                && is_time(&entry.occurred_at)
        });
    if valid {
        Ok(Journal::Page(page))
    } else {
        Err(invalid())
    }
}
/// A cursor that the companion refuses as `InvalidArgument` belongs to another journal (or to one pruned away).
fn refused_cursor(error: &SshError, after: Option<&str>) -> bool {
    after.is_some_and(|after| after != "0")
        && error.kind() == "remote_command_failed"
        && error.message().contains("InvalidArgument")
}

async fn run(
    state: &AppState,
    local: &LocalState,
    session_id: &str,
    after: Option<&str>,
    journal_id: Option<&str>,
    limit: Option<u8>,
    access: &AccessLease,
) -> Result<Journal> {
    let command = command(after, journal_id, limit)?;
    let host = Host::resolve(state, local, session_id, access).await?;
    // A companion older than `--all-reasons` answers it as if the journal were missing (clap exits 2), so it is
    // asked once more without it. shortcut: one extra exec per poll against such a companion until it updates.
    let mut answer = host
        .companion_required(
            access,
            format!("{command} --all-reasons"),
            COMPANION_REQUIRED,
        )
        .await;
    if matches!(&answer, Ok(raw) if raw.trim() == COMPANION_REQUIRED) {
        answer = host
            .companion_required(access, command, COMPANION_REQUIRED)
            .await;
    }
    match answer {
        Ok(raw) => parse(&raw),
        Err(error) if refused_cursor(&error, after) => Ok(Journal::Reset { reset: true }),
        Err(error) => Err(error),
    }
}

/// One page of the host's event journal after `after` of the journal `journal_id` (both from the previous page).
#[tauri::command]
pub async fn companion_event_journal(
    state: State<'_, AppState>,
    local: State<'_, LocalState>,
    session_id: String,
    after: Option<String>,
    journal_id: Option<String>,
    limit: Option<u8>,
    access: AccessLease,
) -> std::result::Result<Guarded<Journal>, GuardedError<SshError>> {
    access
        .run(run(
            &state,
            &local,
            &session_id,
            after.as_deref(),
            journal_id.as_deref(),
            limit,
            &access,
        ))
        .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    const JOURNAL: &str = "b714333f-82b1-4ee0-a383-6fd6dc1eca01";
    fn page(events: Value) -> String {
        json!({"schemaVersion":1,"journalId":JOURNAL,"events":events,"nextAfter":"2","hasMore":false,"prunedThrough":"0","gap":false}).to_string()
    }
    fn entry(reason: &str) -> Value {
        json!({"cursor":"1","id":"0a3c6b3e-2f6e-4b7e-9c1a-6a1b6f1d9e11","agent":"Codex","sessionId":"s","project":"/work","paneId":"%1","paneServer":"tmux:x","reason":reason,"occurredAt":"2026-12-07T10:00:00.123456Z"})
    }

    fn with(key: &str, value: &str) -> Value {
        let mut entry = entry("question");
        entry[key] = json!(value);
        entry
    }

    #[test]
    fn the_command_formats_only_validated_values() {
        assert_eq!(
            command(None, None, None).unwrap(),
            "lazysh-agent event-journal --limit 50"
        );
        assert_eq!(
            command(Some("0"), None, Some(100)).unwrap(),
            "lazysh-agent event-journal --limit 100"
        );
        assert_eq!(
            command(Some("12"), Some(JOURNAL), Some(5)).unwrap(),
            format!("lazysh-agent event-journal --limit 5 --after 12 --journal-id '{JOURNAL}'")
        );
        for (after, journal, limit) in [
            (Some("12"), None, None),
            (Some("1;cmd"), Some(JOURNAL), None),
            (Some("-1"), Some(JOURNAL), None),
            (Some("1234567890123456789"), Some(JOURNAL), None),
            (None, Some("x'; cmd"), None),
            (None, None, Some(0)),
            (None, None, Some(101)),
        ] {
            assert!(
                command(after, journal, limit).is_err(),
                "{after:?} {journal:?} {limit:?}"
            );
        }
    }

    #[test]
    fn a_page_is_read_exactly_as_the_companion_prints_it_and_nothing_else_is() {
        let Journal::Page(read) =
            parse(&page(json!([entry("question"), entry("completion")]))).unwrap()
        else {
            panic!("a page");
        };
        assert_eq!(read.events.len(), 2);
        for reason in [
            "interrupted",
            "failed",
            "host_restarted",
            "multiplexer_failed",
        ] {
            assert!(parse(&page(json!([entry(reason)]))).is_ok(), "{reason}");
        }
        for broken in [
            page(json!([entry("surprise")])),
            page(json!([{"cursor":"1","id":"not-a-uuid"}])),
            page(json!([with("prompt", "secret")])),
            page(json!([with("occurredAt", "yesterday")])),
            page(json!(vec![entry("question"); 101])),
            page(json!([])).replace("\"schemaVersion\":1", "\"schemaVersion\":2"),
            page(json!([])).replace(JOURNAL, "x"),
            page(json!([])).replace("\"nextAfter\":\"2\"", "\"nextAfter\":\"-2\""),
            "not json".into(),
            " ".repeat(LIMIT + 1),
        ] {
            assert!(
                parse(&broken).is_err(),
                "{}",
                &broken[..broken.len().min(120)]
            );
        }
    }

    #[test]
    fn only_the_marker_of_a_missing_or_old_companion_means_unsupported() {
        assert!(matches!(
            parse(&format!("{COMPANION_REQUIRED}\n")).unwrap(),
            Journal::Unsupported { .. }
        ));
        assert!(parse("lazysh-event-journal-companion-required extra").is_err());
    }

    #[test]
    fn only_a_refused_nonzero_cursor_resets_the_journal() {
        let refused = SshError::new(
            "remote_command_failed",
            "lazysh-agent: InvalidArgument: operation failed",
        );
        assert!(refused_cursor(&refused, Some("7")));
        assert!(!refused_cursor(&refused, None));
        assert!(!refused_cursor(&refused, Some("0")));
        assert!(!refused_cursor(
            &SshError::new("disconnected", "InvalidArgument"),
            Some("7")
        ));
        assert!(!refused_cursor(
            &SshError::new("remote_command_failed", "IoError"),
            Some("7")
        ));
    }
}
