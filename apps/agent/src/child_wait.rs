//! A sub-agent's permission dialog belongs to its session's row until that sub-agent moves on (#5651): the root's turn can
//! end, and its tools can run, while the dialog is still open. Claude Code and Codex name the sub-agent (`agent_id`) on its
//! hooks. A prompt, `Interrupt` or `SessionEnd` still moves the whole session on.
use crate::{
    agent_models::{codex::rollout, config_dir},
    notification_policy::Admission,
    rejected_dialog::{read_tail, settle, settling},
    Event, Result, SessionState, Store,
};
use chrono::{DateTime, Utc};
use rusqlite::{params, Transaction};
use serde_json::Value;
use std::borrow::Cow;

// Additive like `session_waiting`: a companion that predates it never reads or writes this table.
pub(crate) const SCHEMA: &str = "CREATE TABLE IF NOT EXISTS session_child_wait (
    agent TEXT NOT NULL, session_id TEXT NOT NULL, child_id TEXT NOT NULL, since REAL NOT NULL,
    root_done INTEGER NOT NULL, PRIMARY KEY (agent,session_id,child_id));";
/// The end of a Codex sub-agent's rollout that is read for the end of its turn.
const TAIL: u64 = 64 * 1024;

/// What `event` writes while sub-agents wait for the user: itself, the finished turn it uncovers, or nothing.
pub(crate) fn admit<'a>(
    transaction: &Transaction<'_>,
    event: &'a Event,
    prior: Option<&str>,
    now: f64,
) -> rusqlite::Result<Option<Cow<'a, Event>>> {
    let session = params![event.agent, event.session_id];
    let (waiting, root_done): (i64, bool) = transaction.query_row(
        "SELECT COUNT(*),COALESCE(MAX(root_done),0) FROM session_child_wait WHERE agent=?1 AND session_id=?2",
        session,
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    let finished = prior == Some(SessionState::Done.as_str());
    let as_reported = Ok(Some(Cow::Borrowed(event)));
    if let Some(child) = &event.child_id {
        if event.state == SessionState::NeedsAttention {
            transaction.execute(
                "INSERT INTO session_child_wait VALUES (?1,?2,?3,?4,?5)
                ON CONFLICT(agent,session_id,child_id) DO UPDATE SET since=excluded.since",
                params![
                    event.agent,
                    event.session_id,
                    child,
                    now,
                    root_done || finished
                ],
            )?;
            return as_reported;
        }
        // shortcut: any later tool report of the sub-agent answers its dialog; match the tool call if one that runs
        // tools in parallel is seen to clear it early.
        let answered = transaction.execute(
            "DELETE FROM session_child_wait WHERE agent=?1 AND session_id=?2 AND child_id=?3",
            params![event.agent, event.session_id, child],
        )? as i64;
        return match (waiting - answered, answered) {
            (1.., _) => Ok(None),
            (_, 1..) if root_done => Ok(Some(Cow::Owned(Event {
                state: SessionState::Done,
                summary: "Turn finished".into(),
                waiting: None,
                ..event.clone()
            }))),
            // A sub-agent's tool never reopens a finished turn: the background overlay shows it while it runs.
            (_, 0) if finished => Ok(None),
            _ => as_reported,
        };
    }
    if waiting == 0 || event.state == SessionState::NeedsAttention {
        return as_reported;
    }
    match (event.state, event.summary.as_str()) {
        (SessionState::Done, "Turn finished") => {
            transaction.execute(
                "UPDATE session_child_wait SET root_done=1 WHERE agent=?1 AND session_id=?2",
                session,
            )?;
            Ok(None)
        }
        (SessionState::Working, summary) if summary != "Working on your prompt" => Ok(None),
        _ => {
            transaction.execute(
                "DELETE FROM session_child_wait WHERE agent=?1 AND session_id=?2",
                session,
            )?;
            as_reported
        }
    }
}

/// Whether the Codex sub-agent's own rollout shows its turn ended, completed or aborted, at or after `since`.
pub(crate) fn turn_ended_since(child: &str, since: f64) -> bool {
    let Some(bytes) = config_dir("CODEX_HOME", ".codex")
        .and_then(|root| rollout(&root, child))
        .and_then(|path| read_tail(&path, TAIL))
    else {
        return false;
    };
    for line in String::from_utf8_lossy(&bytes).lines().rev() {
        let Ok(record) = serde_json::from_str::<Value>(line) else {
            return false;
        };
        match record["payload"]["type"].as_str() {
            Some("task_started" | "turn_started") => return false,
            Some("task_complete" | "turn_complete" | "turn_aborted") => {
                return record["timestamp"]
                    .as_str()
                    .and_then(|time| DateTime::parse_from_rfc3339(time).ok())
                    .is_some_and(|time| time.timestamp_micros() as f64 / 1_000_000.0 >= since)
            }
            _ => {}
        }
    }
    false
}

impl Store {
    /// Codex sends no hook when a sub-agent's dialog is rejected or interrupted, so its rollout answers for it.
    pub(crate) fn settle_child_waits(
        &mut self,
        now: DateTime<Utc>,
        admission: Admission,
    ) -> Result<()> {
        let transaction = self
            .connection
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let waits = transaction
            .prepare("SELECT session_id,project,pane_id,c.since,server,instance,child_id FROM session_child_wait c JOIN sessions USING (agent,session_id) LEFT JOIN session_pane_server USING (agent,session_id) LEFT JOIN session_pane_server_instance USING (agent,session_id) WHERE agent='Codex' AND state='needs_attention'")?
            .query_map([], |row| {
                let (mut event, since) =
                    settling(row, "Codex", SessionState::Working, "Sub-agent turn ended")?;
                event.child_id = row.get(6)?;
                Ok((event, since))
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        settle(transaction, waits, now, admission, |event, since| {
            event
                .child_id
                .as_deref()
                .is_some_and(|child| turn_ended_since(child, since))
        })
    }
}
