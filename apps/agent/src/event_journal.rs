//! Bounded, prompt-free lifecycle observations. An observation ID is not a provider event ID; a report that repeats a recorded provider request, or else the stored state, is a retry and is not recorded (see `write_event`).
use crate::{Event, Result, SessionState, Store, Waiting};
use chrono::{DateTime, Utc};
use rusqlite::{params, OptionalExtension, Transaction, TransactionBehavior};
use serde::Serialize;

pub(crate) const SCHEMA: &str = "CREATE TABLE IF NOT EXISTS agent_event_journal (
 seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, agent TEXT NOT NULL,
 session_id TEXT NOT NULL, project TEXT NOT NULL, pane_id TEXT, pane_server TEXT,
 reason TEXT NOT NULL, occurred_at REAL NOT NULL);
 CREATE TABLE IF NOT EXISTS agent_event_journal_retention (id INTEGER PRIMARY KEY CHECK(id=1), journal_id TEXT NOT NULL, pruned_through INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS agent_event_journal_request (agent TEXT NOT NULL, session_id TEXT NOT NULL, request_id TEXT NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY (agent,session_id,request_id)) WITHOUT ROWID;";
const MAX_EVENTS: i64 = 2000;
const MAX_AGE: f64 = 7.0 * 86400.0;

pub(crate) fn initialize(tx: &Transaction<'_>) -> Result<()> {
    let existing: Option<String> = tx
        .query_row(
            "SELECT journal_id FROM agent_event_journal_retention WHERE id=1",
            [],
            |r| r.get(0),
        )
        .optional()?;
    if existing.is_none() {
        tx.execute(
            "INSERT INTO agent_event_journal_retention VALUES (1,?1,0)",
            [uuid::Uuid::new_v4().to_string()],
        )?;
    }
    Ok(())
}

fn prune(tx: &Transaction<'_>, now: f64) -> Result<()> {
    let limit: i64 = tx.query_row("SELECT COALESCE((SELECT seq FROM agent_event_journal ORDER BY seq DESC LIMIT 1 OFFSET ?1),0)", [MAX_EVENTS], |r| r.get(0))?;
    let cutoff = now - MAX_AGE;
    let removed: i64 = tx.query_row(
        "SELECT COALESCE(MAX(seq),0) FROM agent_event_journal WHERE occurred_at < ?1 OR seq <= ?2",
        params![cutoff, limit],
        |r| r.get(0),
    )?;
    if removed == 0 {
        return Ok(());
    }
    tx.execute(
        "UPDATE agent_event_journal_retention SET pruned_through=MAX(pruned_through,?1) WHERE id=1",
        [removed],
    )?;
    tx.execute(
        "DELETE FROM agent_event_journal WHERE occurred_at < ?1 OR seq <= ?2",
        params![cutoff, limit],
    )?;
    tx.execute("DELETE FROM agent_event_journal_request WHERE NOT EXISTS (SELECT 1 FROM agent_event_journal j WHERE j.seq=agent_event_journal_request.seq)", [])?;
    Ok(())
}

/// Whether no retained entry records this provider request.
pub(crate) fn unrecorded(tx: &Transaction<'_>, event: &Event, request: &str) -> Result<bool> {
    Ok(tx.query_row(
        "SELECT NOT EXISTS(SELECT 1 FROM agent_event_journal_request WHERE agent=?1 AND session_id=?2 AND request_id=?3)",
        params![event.agent, event.session_id, request],
        |r| r.get(0),
    )?)
}

/// The summaries the hooks give a turn or session that ended in a provider error.
pub(crate) fn failed(state: &str, summary: &str) -> bool {
    state == SessionState::NeedsAttention.as_str()
        && matches!(summary, "Turn failed" | "Session error")
}

/// A host's own event (`host_restarted`, `multiplexer_failed`): it belongs to no agent session.
pub(crate) fn record_host(tx: &Transaction<'_>, id: &str, reason: &str, now: f64) -> Result<()> {
    tx.execute("INSERT OR IGNORE INTO agent_event_journal(id,agent,session_id,project,reason,occurred_at) VALUES (?1,'Host',?1,'',?2,?3)",
        params![id, reason, now])?;
    prune(tx, now)
}

pub(crate) fn record(
    tx: &Transaction<'_>,
    event: &Event,
    waiting: Option<Waiting>,
    interrupted: bool,
    now: f64,
) -> Result<()> {
    let reason = match event.state {
        SessionState::Working => None,
        SessionState::NeedsAttention if failed(event.state.as_str(), &event.summary) => {
            Some("failed")
        }
        SessionState::NeedsAttention => Some(match waiting {
            Some(Waiting::Question) => "question",
            Some(Waiting::Approval) => "approval",
            Some(Waiting::Plan) => "plan",
            Some(Waiting::Menu) => "menu",
            _ => "attention",
        }),
        SessionState::Done if interrupted => Some("interrupted"),
        SessionState::Done => Some("completion"),
    };
    if let Some(reason) = reason {
        tx.execute("INSERT INTO agent_event_journal(id,agent,session_id,project,pane_id,pane_server,reason,occurred_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",
            params![uuid::Uuid::new_v4().to_string(),event.agent,event.session_id,event.project,event.pane_id,event.pane_server,reason,now])?;
        if let (SessionState::NeedsAttention, Some(request)) = (event.state, &event.request_id) {
            tx.execute(
                "INSERT OR REPLACE INTO agent_event_journal_request VALUES (?1,?2,?3,?4)",
                params![
                    event.agent,
                    event.session_id,
                    request,
                    tx.last_insert_rowid()
                ],
            )?;
        }
        prune(tx, now)?;
    }
    Ok(())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JournalEvent {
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

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JournalPage {
    schema_version: u8,
    journal_id: String,
    events: Vec<JournalEvent>,
    next_after: String,
    has_more: bool,
    pruned_through: String,
    gap: bool,
}

impl JournalPage {
    /// An app from before these reasons refuses a whole page that names one: a failed turn reads as plain attention
    /// there, and host events are left out.
    pub fn for_older_apps(mut self) -> Self {
        self.events
            .retain(|event| !matches!(&*event.reason, "host_restarted" | "multiplexer_failed"));
        for event in &mut self.events {
            if event.reason == "failed" {
                event.reason = "attention".into();
            }
        }
        self
    }
}

impl Store {
    /// Read raw observations in ascending order; IDs distinguish stored observations, not provider retries.
    pub fn event_journal(
        &mut self,
        limit: u8,
        after: i64,
        journal_id: Option<&str>,
        now: DateTime<Utc>,
    ) -> Result<JournalPage> {
        if !(1..=100).contains(&limit) || after < 0 {
            return Err(crate::Error::InvalidArgument);
        }
        let tx = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Deferred)?;
        prune(&tx, now.timestamp_micros() as f64 / 1_000_000.0)?;
        let (identity, pruned): (String, i64) = tx.query_row(
            "SELECT journal_id,pruned_through FROM agent_event_journal_retention WHERE id=1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        if (after > 0 && journal_id.is_none()) || journal_id.is_some_and(|id| id != identity) {
            return Err(crate::Error::InvalidArgument);
        }
        let latest: i64 = tx.query_row(
            "SELECT COALESCE((SELECT seq FROM sqlite_sequence WHERE name='agent_event_journal'),0)",
            [],
            |r| r.get(0),
        )?;
        if after > latest {
            return Err(crate::Error::InvalidArgument);
        }
        let mut events = Vec::new();
        let mut next = after;
        let mut more = false;
        {
            let mut statement = tx.prepare("SELECT seq,id,agent,session_id,project,pane_id,pane_server,reason,occurred_at FROM agent_event_journal WHERE seq > ?1 ORDER BY seq LIMIT ?2")?;
            let mut rows = statement.query(params![after, i64::from(limit) + 1])?;
            while let Some(row) = rows.next()? {
                if events.len() == usize::from(limit) {
                    more = true;
                    break;
                }
                next = row.get(0)?;
                let seconds: f64 = row.get(8)?;
                let occurred_at =
                    chrono::DateTime::from_timestamp_micros((seconds * 1_000_000.0).round() as i64)
                        .ok_or(crate::Error::InvalidEvent)?
                        .to_rfc3339_opts(chrono::SecondsFormat::Micros, true);
                events.push(JournalEvent {
                    cursor: next.to_string(),
                    id: row.get(1)?,
                    agent: row.get(2)?,
                    session_id: row.get(3)?,
                    project: row.get(4)?,
                    pane_id: row.get(5)?,
                    pane_server: row.get(6)?,
                    reason: row.get(7)?,
                    occurred_at,
                });
            }
        }
        if !more {
            next = next.max(pruned);
        }
        tx.commit()?;
        Ok(JournalPage {
            schema_version: 1,
            journal_id: identity,
            events,
            next_after: next.to_string(),
            has_more: more,
            pruned_through: pruned.to_string(),
            gap: after < pruned,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Duration;
    use serde_json::{json, Value};

    fn report(state: SessionState, waiting: Option<Waiting>, summary: &str) -> Event {
        Event {
            request_id: None,
            session_id: "owned".into(),
            agent: "Codex".into(),
            project: "/owned/project".into(),
            state,
            summary: summary.into(),
            pane_id: Some("%1".into()),
            pane_server: Some("tmux:owned".into()),
            pane_server_instance: None,
            pane_tty: None,
            waiting,
            title: None,
            model: None,
            process: None,
            child_id: None,
        }
    }

    fn ingest_at(store: &mut Store, state: SessionState, summary: &str, at: DateTime<Utc>) {
        store.ingest(&report(state, None, summary), at).unwrap();
    }

    #[test]
    fn a_failed_turn_is_its_own_reason_once_even_after_a_blocker() {
        let dir = tempfile::tempdir().unwrap();
        let now = Utc::now();
        let mut store = Store::open(dir.path()).unwrap();
        store
            .ingest(
                &report(
                    SessionState::NeedsAttention,
                    Some(Waiting::Approval),
                    "Permission requested",
                ),
                now,
            )
            .unwrap();
        ingest_at(
            &mut store,
            SessionState::NeedsAttention,
            "Session error",
            now + Duration::seconds(1),
        );
        ingest_at(
            &mut store,
            SessionState::NeedsAttention,
            "Session error",
            now + Duration::seconds(2),
        );
        let reasons = |page: JournalPage| -> Vec<String> {
            page.events.into_iter().map(|e| e.reason).collect()
        };
        let page = store.event_journal(10, 0, None, now).unwrap();
        assert_eq!(reasons(page), ["approval", "failed"]);
        let older = store
            .event_journal(10, 0, None, now)
            .unwrap()
            .for_older_apps();
        assert_eq!(reasons(older), ["approval", "attention"]);
    }

    #[test]
    fn observations_survive_reopen_and_paginate_and_a_retry_is_not_a_second_one() {
        let dir = tempfile::tempdir().unwrap();
        let now = Utc::now();
        let mut store = Store::open(dir.path()).unwrap();
        let question = report(
            SessionState::NeedsAttention,
            Some(Waiting::Question),
            "PRIVATE PROMPT",
        );
        store.ingest(&question, now).unwrap();
        // The same report again, with nothing in between, is a retry.
        store.ingest(&question, now + Duration::seconds(1)).unwrap();
        // The agent resumed and asked the same question again: a distinct event.
        ingest_at(
            &mut store,
            SessionState::Working,
            "resumed",
            now + Duration::seconds(2),
        );
        store.ingest(&question, now + Duration::seconds(3)).unwrap();
        ingest_at(
            &mut store,
            SessionState::Done,
            "Turn interrupted",
            now + Duration::seconds(4),
        );
        let first = serde_json::to_value(store.event_journal(2, 0, None, now).unwrap()).unwrap();
        let identity = first["journalId"].as_str().unwrap().to_owned();
        assert_eq!(first["events"].as_array().unwrap().len(), 2);
        let reasons: Vec<_> = store
            .event_journal(10, 0, None, now)
            .unwrap()
            .events
            .into_iter()
            .map(|event| event.reason)
            .collect();
        assert_eq!(reasons, ["question", "question", "interrupted"]);
        assert_ne!(first["events"][0]["id"], first["events"][1]["id"]);
        assert_eq!(first["hasMore"], true);
        assert_eq!(first["gap"], false);
        assert!(!first.to_string().contains("PRIVATE"));
        let cursor = first["nextAfter"].as_str().unwrap().parse().unwrap();
        assert!(store.event_journal(2, cursor, None, now).is_err());
        assert!(store.event_journal(2, cursor, Some("wrong"), now).is_err());
        drop(store);
        let mut store = Store::open(dir.path()).unwrap();
        let second = serde_json::to_value(
            store
                .event_journal(2, cursor, Some(&identity), now)
                .unwrap(),
        )
        .unwrap();
        assert_eq!(second["journalId"], identity);
        assert_eq!(second["events"][0]["reason"], "interrupted");
        assert_eq!(second["hasMore"], false);
        let again = serde_json::to_value(store.event_journal(2, 0, None, now).unwrap()).unwrap();
        assert_eq!(again, first);
        assert!(store.event_journal(0, 0, None, now).is_err());
        assert!(store.event_journal(1, 999, Some(&identity), now).is_err());
    }

    #[test]
    fn a_provider_request_id_tells_a_second_question_from_a_repeated_report() {
        let dir = tempfile::tempdir().unwrap();
        let now = Utc::now();
        let mut store = Store::open(dir.path()).unwrap();
        // The publisher's output for the form IDs OpenCode 2.6.7 sends; it reports nothing between two forms.
        let asked = |id: &str| {
            crate::normalize(
                &json!({"type":"question.asked","directory":"/owned/project","properties":{"sessionID":"ses_owned","requestID":id}}),
                crate::Agent::Opencode,
                None,
            )
            .unwrap()
            .unwrap()
        };
        let mut ingest = |event: &Event| store.ingest(event, now).unwrap();
        ingest(&asked("frm_first"));
        ingest(&asked("frm_first"));
        ingest(&asked("frm_second"));
        // A late copy of the first stays a retry after another report.
        let mut working = asked("frm_first");
        working.state = SessionState::Working;
        working.waiting = None;
        ingest(&working);
        ingest(&asked("frm_first"));
        let page = store.event_journal(10, 0, None, now).unwrap();
        assert_eq!(page.events.len(), 2);
        // Retention drops the identities with their entries.
        store
            .event_journal(10, 0, None, now + Duration::days(8))
            .unwrap();
        let kept: i64 = store
            .connection
            .query_row(
                "SELECT COUNT(*) FROM agent_event_journal_request",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(kept, 0);
    }

    #[test]
    fn retention_reports_gaps_and_advances_an_empty_page() {
        let dir = tempfile::tempdir().unwrap();
        let now = Utc::now();
        let mut store = Store::open(dir.path()).unwrap();
        for _ in 0..=MAX_EVENTS {
            ingest_at(&mut store, SessionState::Working, "working", now);
            ingest_at(&mut store, SessionState::Done, "Turn finished", now);
        }
        let first = serde_json::to_value(store.event_journal(1, 0, None, now).unwrap()).unwrap();
        assert_eq!(first["prunedThrough"], "1");
        assert_eq!(first["gap"], true);
        assert_eq!(first["events"][0]["cursor"], "2");
        let empty = serde_json::to_value(
            store
                .event_journal(1, 0, None, now + Duration::days(8))
                .unwrap(),
        )
        .unwrap();
        assert_eq!(empty["events"], json!([]));
        assert_eq!(empty["nextAfter"], "2001");
        assert_eq!(empty["gap"], true);
        let identity = empty["journalId"].as_str().unwrap();
        let current = serde_json::to_value(
            store
                .event_journal(1, 2001, Some(identity), now + Duration::days(8))
                .unwrap(),
        )
        .unwrap();
        assert_eq!(current["gap"], false);
    }

    #[test]
    fn journal_failure_rolls_back_the_session_update() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = Store::open(dir.path()).unwrap();
        store.connection.execute_batch("CREATE TRIGGER reject_journal BEFORE INSERT ON agent_event_journal BEGIN SELECT RAISE(ABORT, 'owned'); END;").unwrap();
        assert!(store
            .ingest(&report(SessionState::Done, None, "done"), Utc::now())
            .is_err());
        let snapshot: Value =
            serde_json::to_value(store.snapshot(10, Utc::now()).unwrap()).unwrap();
        assert_eq!(snapshot["sessions"], json!([]));
    }

    #[test]
    fn generic_attention_is_not_claimed_to_be_a_blocker() {
        let dir = tempfile::tempdir().unwrap();
        let now = Utc::now();
        let mut store = Store::open(dir.path()).unwrap();
        let unknown = report(
            SessionState::NeedsAttention,
            Some(Waiting::Unknown),
            "private",
        );
        store.ingest(&unknown, now).unwrap();
        let page = serde_json::to_value(store.event_journal(10, 0, None, now).unwrap()).unwrap();
        assert_eq!(page["events"][0]["reason"], "attention");
    }

    #[test]
    fn older_store_is_upgraded_without_losing_the_existing_snapshot() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = Store::open(dir.path()).unwrap();
        store
            .ingest(&report(SessionState::Working, None, "working"), Utc::now())
            .unwrap();
        store
            .connection
            .execute_batch(
                "DROP TABLE agent_event_journal; DROP TABLE agent_event_journal_retention;",
            )
            .unwrap();
        drop(store);
        let mut upgraded = Store::open(dir.path()).unwrap();
        assert_eq!(upgraded.snapshot(10, Utc::now()).unwrap().sessions.len(), 1);
        let page =
            serde_json::to_value(upgraded.event_journal(10, 0, None, Utc::now()).unwrap()).unwrap();
        assert_eq!(page["events"], json!([]));
        assert!(page["journalId"].as_str().is_some());
    }

    #[test]
    fn polling_without_expired_entries_does_not_need_the_writer_lock() {
        let dir = tempfile::tempdir().unwrap();
        let now = Utc::now();
        let mut store = Store::open(dir.path()).unwrap();
        ingest_at(&mut store, SessionState::Done, "done", now);
        let writer = rusqlite::Connection::open(dir.path().join("events.sqlite3")).unwrap();
        writer.execute_batch("BEGIN IMMEDIATE").unwrap();
        let page = store.event_journal(10, 0, None, now);
        writer.execute_batch("ROLLBACK").unwrap();
        assert_eq!(page.unwrap().events.len(), 1);
    }

    /// Runs `operation` again while storage reports the documented busy/locked error: a slow fsync can outlast the 3 s busy budget, which the product then defers to its spool.
    fn retry_busy<T>(mut operation: impl FnMut() -> Result<T>) -> T {
        for _ in 0..20 {
            match operation() {
                Err(crate::Error::Storage(rusqlite::Error::SqliteFailure(code, _)))
                    if matches!(
                        code.code,
                        rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked
                    ) => {}
                other => return other.unwrap(),
            }
        }
        operation().unwrap()
    }

    #[test]
    fn concurrent_writers_keep_each_sessions_observations() {
        let dir = tempfile::tempdir().unwrap();
        drop(Store::open(dir.path()).unwrap());
        let barrier = std::sync::Barrier::new(4);
        std::thread::scope(|scope| {
            let workers: Vec<_> = (0..4)
                .map(|worker| {
                    let barrier = &barrier;
                    let path = dir.path();
                    scope.spawn(move || {
                        let mut store = retry_busy(|| Store::open(path));
                        barrier.wait();
                        for _ in 0..3 {
                            for state in [SessionState::Working, SessionState::Done] {
                                let mut event = report(state, None, "done");
                                event.session_id = format!("worker-{worker}");
                                retry_busy(|| store.ingest(&event, Utc::now()));
                            }
                        }
                    })
                })
                .collect();
            for worker in workers {
                worker.join().unwrap();
            }
        });
        let mut store = Store::open(dir.path()).unwrap();
        let page = store.event_journal(100, 0, None, Utc::now()).unwrap();
        let ids: std::collections::HashSet<_> = page.events.iter().map(|event| &event.id).collect();
        assert_eq!(page.events.len(), 12);
        assert_eq!(ids.len(), 12);
    }

    #[test]
    fn time_based_pruning_marks_an_interior_gap_conservatively() {
        let dir = tempfile::tempdir().unwrap();
        let now = Utc::now();
        let mut store = Store::open(dir.path()).unwrap();
        let old = now - Duration::days(40);
        ingest_at(&mut store, SessionState::Done, "done", now);
        ingest_at(&mut store, SessionState::Working, "working", old);
        ingest_at(&mut store, SessionState::Done, "done", old);
        let page = serde_json::to_value(store.event_journal(10, 0, None, now).unwrap()).unwrap();
        assert_eq!(page["gap"], true);
        assert_eq!(page["prunedThrough"], "2");
        assert_eq!(page["events"][0]["cursor"], "1");
        assert_eq!(page["nextAfter"], "2");
    }
}
