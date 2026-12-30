use super::*;
use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};

const SCHEMA:&str="
CREATE TABLE IF NOT EXISTS relay_policy (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1),
 revision INTEGER NOT NULL CHECK(revision>=1 AND revision<=9007199254740991),
 enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), config TEXT,
 capacity_failures INTEGER NOT NULL CHECK(capacity_failures>=0));
CREATE TABLE IF NOT EXISTS relay_outbox (
 id TEXT PRIMARY KEY, revision INTEGER NOT NULL, config TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('working','needs_attention','done','host_restarted','multiplexer_failed')),
 created INTEGER NOT NULL, expires INTEGER NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('queued','sending','recorded','blocked','failed_unknown','expired','expired_unknown','cancelled','cancelled_unknown')),
 attempts INTEGER NOT NULL CHECK(attempts>=0 AND attempts<=3),
 next_attempt INTEGER NOT NULL, may_sent INTEGER NOT NULL CHECK(may_sent IN (0,1)), receipt TEXT);
CREATE INDEX IF NOT EXISTS relay_due ON relay_outbox(state,next_attempt);
CREATE TABLE IF NOT EXISTS relay_event_owner (
 event_id TEXT PRIMARY KEY, agent TEXT NOT NULL, session_id TEXT NOT NULL,
 pane_id TEXT, pane_server TEXT);
CREATE TABLE IF NOT EXISTS relay_boot (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1),
 revision INTEGER NOT NULL, installation TEXT NOT NULL, identity TEXT NOT NULL);

";
pub(crate) fn initialize(connection: &Connection) -> Result<()> {
    let old_outbox = connection
        .query_row(
            "SELECT sql FROM sqlite_schema WHERE type='table' AND name='relay_outbox'",
            [],
            |r| r.get::<_, String>(0),
        )
        .optional()?
        .is_some_and(|sql| !sql.contains("'multiplexer_failed'"));
    if old_outbox {
        // The enclosing schema transaction preserves pending rows and their FIFO order.
        connection.execute_batch("DROP INDEX IF EXISTS relay_due; ALTER TABLE relay_outbox RENAME TO relay_outbox_previous;")?;
    }
    connection.execute_batch(SCHEMA)?;
    if old_outbox {
        connection.execute_batch("INSERT INTO relay_outbox SELECT * FROM relay_outbox_previous ORDER BY rowid; DROP TABLE relay_outbox_previous;")?;
    }
    Ok(())
}
pub(super) fn policy(connection: &Connection) -> Result<Policy> {
    let row = connection
        .query_row(
            "SELECT revision,enabled,config,capacity_failures FROM relay_policy WHERE singleton=1",
            [],
            |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, bool>(1)?,
                    r.get::<_, Option<String>>(2)?,
                    r.get::<_, i64>(3)?,
                ))
            },
        )
        .optional()?;
    let Some((revision, enabled, config, capacity_failures)) = row else {
        return Ok(Policy {
            revision: 0,
            enabled: false,
            config: None,
            capacity_failures: 0,
        });
    };
    if revision <= 0 || revision > MAX_REVISION as i64 || (enabled && config.is_none()) {
        return Err(invalid());
    }
    if capacity_failures < 0 {
        return Err(invalid());
    }
    if let Some(ref config) = config {
        Configuration::decode(config)?;
    }
    Ok(Policy {
        revision,
        enabled,
        config,
        capacity_failures,
    })
}
pub(super) fn status(connection: &Connection) -> Result<RelayStatus> {
    let policy = policy(connection)?;
    let config = policy
        .config
        .as_deref()
        .map(Configuration::decode)
        .transpose()?;
    let (pending,recorded,unknown,blocked):(i64,i64,i64,i64)=connection.query_row("SELECT coalesce(sum(state IN ('queued','sending')),0),coalesce(sum(state='recorded'),0),coalesce(sum(state IN ('failed_unknown','expired_unknown','cancelled_unknown')),0),coalesce(sum(state='blocked'),0) FROM relay_outbox",[],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?)))?;
    Ok(RelayStatus {
        schema_version: 1,
        supported: cfg!(unix),
        revision: policy.revision as u64,
        configured: config.is_some(),
        enabled: policy.enabled,
        account_id: config.as_ref().map(|c| c.account_id.clone()),
        source_id: config.as_ref().map(|c| c.source_id.clone()),
        remote_generation: config.as_ref().map(|c| c.remote_generation),
        pending: pending as u64,
        retained_recorded: recorded as u64,
        retained_blocked: blocked as u64,
        retained_unknown: unknown as u64,
        capacity_failures: policy.capacity_failures as u64,
    })
}
pub(super) fn change(
    connection: &mut Connection,
    expected: u64,
    config: Option<Configuration>,
    enabled: bool,
) -> Result<RelayStatus> {
    if expected >= MAX_REVISION {
        return Err(invalid());
    }
    let encoded = config.as_ref().map(Configuration::encode).transpose()?;
    if enabled && encoded.is_none() {
        return Err(invalid());
    }
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let current = policy(&transaction)?;
    if current.revision != expected as i64 {
        return Err(Error::Relay("RelayConfigurationConflict"));
    }
    let revision = (expected + 1) as i64;
    // A revision is the local generation. Old rows keep their original configuration.
    transaction.execute("UPDATE relay_outbox SET state=CASE WHEN may_sent=1 THEN 'cancelled_unknown' ELSE 'cancelled' END WHERE state IN ('queued','sending')",[])?;
    transaction.execute("INSERT INTO relay_policy VALUES(1,?1,?2,?3,?4) ON CONFLICT(singleton) DO UPDATE SET revision=excluded.revision,enabled=excluded.enabled,config=excluded.config",params![revision,enabled,encoded.or(current.config),current.capacity_failures])?;
    trim_terminal(&transaction)?;
    transaction.commit()?;
    status(connection)
}
fn trim_terminal(connection: &Connection) -> Result<()> {
    connection.execute("DELETE FROM relay_outbox WHERE state NOT IN ('queued','sending') AND rowid NOT IN (SELECT rowid FROM relay_outbox WHERE state NOT IN ('queued','sending') ORDER BY rowid DESC LIMIT ?1)",[TERMINAL_LIMIT])?;
    connection.execute(
        "DELETE FROM relay_event_owner WHERE event_id NOT IN (SELECT id FROM relay_outbox)",
        [],
    )?;
    Ok(())
}
pub(crate) fn admit_transition(
    transaction: &Transaction<'_>,
    kind: Kind,
    event: &crate::Event,
    changed: bool,
    now: i64,
) -> Result<()> {
    if !changed {
        return Ok(());
    }
    let policy = policy(transaction)?;
    if !policy.enabled {
        return Ok(());
    }
    let config = policy.config.ok_or_else(invalid)?;
    // A held `done` the session has since moved past (a resumed turn, a newer report) is not true any more.
    transaction.execute(
        "UPDATE relay_outbox SET state='cancelled' WHERE state='queued' AND kind='done' AND may_sent=0 AND next_attempt>created AND id IN (SELECT event_id FROM relay_event_owner WHERE agent=?1 AND session_id=?2)",
        params![event.agent, event.session_id],
    )?;
    let Some(event_id) = enqueue(
        transaction,
        &uuid::Uuid::new_v4().to_string(),
        policy.revision,
        &config,
        kind.as_str(),
        now,
    )?
    else {
        return Ok(());
    };
    transaction.execute(
        "INSERT INTO relay_event_owner VALUES (?1,?2,?3,?4,?5)",
        params![
            event_id,
            event.agent,
            event.session_id,
            event.pane_id,
            event.pane_server
        ],
    )?;
    Ok(())
}

fn enqueue(
    transaction: &Transaction<'_>,
    event_id: &str,
    revision: i64,
    config: &str,
    kind: &str,
    now: i64,
) -> Result<Option<String>> {
    let pending: i64 = transaction.query_row(
        "SELECT count(*) FROM relay_outbox WHERE state IN ('queued','sending')",
        [],
        |r| r.get(0),
    )?;
    if pending >= PENDING_LIMIT {
        transaction.execute(
            "UPDATE relay_policy SET capacity_failures=capacity_failures+1 WHERE singleton=1",
            [],
        )?;
        return Ok(None);
    }
    trim_terminal(transaction)?;
    transaction.execute(
        "INSERT INTO relay_outbox VALUES(?1,?2,?3,?4,?5,?6,'queued',0,0,0,NULL)",
        params![event_id, revision, config, kind, now, now + TTL_SECONDS],
    )?;
    if matches!(kind, "host_restarted" | "multiplexer_failed") {
        crate::event_journal::record_host(transaction, event_id, kind, now as f64)?;
    }
    Ok(Some(event_id.to_owned()))
}

pub(super) fn observe_boot(
    connection: &mut Connection,
    installation: &str,
    identity: &str,
    now: i64,
) -> Result<()> {
    let needs_observation: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM relay_policy p WHERE p.enabled=1 AND NOT EXISTS(SELECT 1 FROM relay_boot b WHERE b.revision=p.revision AND b.installation=?1 AND b.identity=?2))",
        params![installation, identity],
        |r| r.get(0),
    )?;
    if !needs_observation {
        return Ok(());
    }
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let policy = policy(&transaction)?;
    if policy.enabled {
        let previous: Option<String> = transaction
            .query_row(
                "SELECT identity FROM relay_boot WHERE singleton=1 AND revision=?1 AND installation=?2",
                params![policy.revision, installation],
                |r| r.get(0),
            )
            .optional()?;
        if previous.as_deref() == Some(identity) {
            return Ok(());
        }
        if previous.is_some()
            && enqueue(
                &transaction,
                &uuid::Uuid::new_v4().to_string(),
                policy.revision,
                policy.config.as_deref().ok_or_else(invalid)?,
                HostKind::HostRestarted.as_str(),
                now,
            )?
            .is_none()
        {
            transaction.commit()?;
            return Ok(());
        }
        transaction.execute(
            "INSERT INTO relay_boot VALUES(1,?1,?2,?3) ON CONFLICT(singleton) DO UPDATE SET revision=excluded.revision,installation=excluded.installation,identity=excluded.identity",
            params![policy.revision, installation, identity],
        )?;
    }
    transaction.commit()?;
    Ok(())
}

/// Queues a multiplexer failure a connected client verified, under the UUID the client chose, so a
/// repeated report of the same failure (a retry, a second display) is admitted once.
pub(super) fn report_multiplexer_failure(
    connection: &mut Connection,
    event_id: &str,
    now: i64,
) -> Result<()> {
    let uuid = uuid::Uuid::parse_str(event_id).map_err(|_| invalid())?;
    if uuid.is_nil() || uuid.to_string() != event_id {
        return Err(invalid());
    }
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let policy = policy(&transaction)?;
    if policy.enabled {
        let kind: Option<String> = transaction
            .query_row(
                "SELECT kind FROM relay_outbox WHERE id=?1",
                [event_id],
                |r| r.get(0),
            )
            .optional()?;
        match kind.as_deref() {
            Some("multiplexer_failed") => {}
            Some(_) => return Err(invalid()),
            None => {
                enqueue(
                    &transaction,
                    event_id,
                    policy.revision,
                    policy.config.as_deref().ok_or_else(invalid)?,
                    HostKind::MultiplexerFailed.as_str(),
                    now,
                )?;
            }
        }
    }
    transaction.commit()?;
    Ok(())
}

pub(super) fn resolve_owner(
    connection: &Connection,
    event_id: &str,
    account_id: &str,
    source_id: &str,
    now: i64,
) -> Result<Option<super::RelayEventOwner>> {
    for id in [event_id, account_id, source_id] {
        if uuid::Uuid::parse_str(id)
            .map(|value| value.to_string() != id)
            .unwrap_or(true)
        {
            return Err(invalid());
        }
    }
    let current = policy(connection)?;
    if !current.enabled {
        return Ok(None);
    }
    let Some(config) = current
        .config
        .as_deref()
        .map(Configuration::decode)
        .transpose()?
    else {
        return Ok(None);
    };
    if config.account_id != account_id || config.source_id != source_id {
        return Ok(None);
    }
    let owner = connection.query_row(
        "SELECT o.agent,o.session_id,o.pane_id,o.pane_server FROM relay_event_owner o JOIN relay_outbox b ON b.id=o.event_id JOIN sessions s ON s.agent=o.agent AND s.session_id=o.session_id LEFT JOIN session_pane_server p ON p.agent=s.agent AND p.session_id=s.session_id WHERE b.id=?1 AND b.revision=?2 AND b.expires>?3 AND s.pane_id IS o.pane_id AND p.server IS o.pane_server",
        params![event_id,current.revision,now],
        |row| Ok(super::RelayEventOwner {agent:row.get(0)?,session_id:row.get(1)?,pane_id:row.get(2)?,pane_server:row.get(3)?}),
    ).optional()?;
    if owner.is_some() {
        return Ok(owner);
    }
    // A host event names no session: the placeholder sends the tap to any open connection of this host.
    let host = connection
        .query_row(
            "SELECT id FROM relay_outbox WHERE id=?1 AND revision=?2 AND expires>?3 AND kind IN ('host_restarted','multiplexer_failed')",
            params![event_id, current.revision, now],
            |row| row.get::<_, String>(0),
        )
        .optional()?;
    Ok(host.map(|id| super::RelayEventOwner {
        agent: "Host".into(),
        session_id: id,
        pane_id: None,
        pane_server: None,
    }))
}
/// How long a `done` push waits, and is looked at again, while its session still runs background work.
const HOLD_RECHECK: i64 = 20;
/// The longest a `done` push is held: a monitor or a dev server can run for days, and the person is told then.
const HOLD_LIMIT: i64 = 3600;
/// Whether the `done` push `id` is not true yet: the agent's own records say its session still runs background work
/// (or, for Claude Code, a turn no hook reported) as of the turn the push reports. A push with no such evidence is sent.
fn held(
    connection: &Connection,
    id: &str,
    created: i64,
    now: i64,
    holds: &dyn Fn(&str, &str, i64, i64) -> bool,
) -> Result<bool> {
    if now - created >= HOLD_LIMIT {
        return Ok(false);
    }
    let owner: Option<(String, String)> = connection
        .query_row(
            "SELECT agent,session_id FROM relay_event_owner WHERE event_id=?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    Ok(owner.is_some_and(|(agent, session)| holds(&agent, &session, created, now)))
}
/// `claim` as the sender runs it: each agent's own records decide which `done` pushes wait.
pub(super) fn claim(connection: &mut Connection, revision: i64, now: i64) -> Result<Option<Job>> {
    let processes = crate::session_processes(connection)?;
    claim_with(
        connection,
        revision,
        now,
        &|agent, session, created, now| {
            let at = |seconds| chrono::DateTime::from_timestamp(seconds, 0);
            let Some(now) = at(now) else { return false };
            if agent == "Claude Code" {
                return crate::rejected_dialog::claude_config_dir()
                    .zip(at(created))
                    .is_some_and(|(root, created)| {
                        crate::background::holds_done(&root, session, created, now)
                    });
            }
            processes
                .iter()
                .find(|claim| claim.agent == agent && claim.session_id == session)
                .is_some_and(|claim| crate::vendor_background::holds_done(claim, now))
        },
    )
}
pub(super) fn claim_with(
    connection: &mut Connection,
    revision: i64,
    now: i64,
    holds: &dyn Fn(&str, &str, i64, i64) -> bool,
) -> Result<Option<Job>> {
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let current = policy(&transaction)?;
    if !current.enabled || current.revision != revision {
        transaction.commit()?;
        return Ok(None);
    }
    recover(&transaction, revision, now)?;
    let row = loop {
        let row:Option<(String,String,String,i64,i64)>=transaction.query_row("SELECT id,config,kind,attempts,created FROM relay_outbox WHERE revision=?1 AND state='queued' AND next_attempt<=?2 AND attempts<?3 ORDER BY rowid LIMIT 1",params![revision,now,RETRY_LIMIT],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?))).optional()?;
        match row {
            // A push already tried is a retry, never held again; the bump moves a held one out of this query.
            Some((id, _, kind, 0, created))
                if kind == "done" && held(&transaction, &id, created, now, holds)? =>
            {
                transaction.execute(
                    "UPDATE relay_outbox SET next_attempt=?1 WHERE id=?2",
                    params![now + HOLD_RECHECK, id],
                )?;
            }
            row => break row,
        }
    };
    let Some((id, config, kind, attempts, _)) = row else {
        trim_terminal(&transaction)?;
        transaction.commit()?;
        return Ok(None);
    };
    if current.config.as_deref() != Some(config.as_str()) {
        return Err(invalid());
    }
    let config = Configuration::decode(&config)?;
    let kind = match kind.as_str() {
        "working" => JobKind::Agent(Kind::Working),
        "needs_attention" => JobKind::Agent(Kind::NeedsAttention),
        "done" => JobKind::Agent(Kind::Done),
        "host_restarted" => JobKind::Host(HostKind::HostRestarted),
        "multiplexer_failed" => JobKind::Host(HostKind::MultiplexerFailed),
        _ => return Err(invalid()),
    };
    transaction.execute(
        "UPDATE relay_outbox SET state='sending',attempts=attempts+1,may_sent=1 WHERE id=?1",
        [&id],
    )?;
    trim_terminal(&transaction)?;
    transaction.commit()?;
    Ok(Some(Job {
        id,
        revision,
        config,
        kind,
        attempts: attempts + 1,
    }))
}
fn recover(transaction: &Connection, revision: i64, now: i64) -> Result<()> {
    transaction.execute("UPDATE relay_outbox SET state='failed_unknown' WHERE state IN ('queued','sending') AND attempts>=?1",[RETRY_LIMIT])?;
    transaction.execute("UPDATE relay_outbox SET state=CASE WHEN may_sent=1 THEN 'expired_unknown' ELSE 'expired' END WHERE state IN ('queued','sending') AND expires<=?1",[now])?;
    // A lost process may have admitted a POST. Its stable UUID is retained for reconciliation.
    transaction.execute(
        "UPDATE relay_outbox SET state='queued' WHERE state='sending' AND revision=?1",
        [revision],
    )?;
    Ok(())
}

pub(super) fn has_blocked(connection: &Connection, revision: i64) -> Result<bool> {
    Ok(connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM relay_outbox WHERE revision=?1 AND state='blocked')",
        [revision],
        |r| r.get(0),
    )?)
}
pub(super) struct Schedule {
    pub maintenance: bool,
    pub next_attempt: Option<i64>,
}
pub(super) fn schedule(connection: &Connection, revision: i64, now: i64) -> Result<Schedule> {
    let (maintenance,next_attempt)=connection.query_row(
        "SELECT coalesce(max(state='sending' OR attempts>=3 OR expires<=?2),0),min(CASE WHEN state='queued' AND attempts<3 AND expires>?2 THEN next_attempt END) FROM relay_outbox WHERE revision=?1 AND state IN ('queued','sending')",
        params![revision,now],|r|Ok((r.get(0)?,r.get(1)?)))?;
    Ok(Schedule {
        maintenance,
        next_attempt,
    })
}
pub(super) fn maintain(connection: &mut Connection, revision: i64, now: i64) -> Result<()> {
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let current = policy(&transaction)?;
    if current.enabled && current.revision == revision {
        recover(&transaction, revision, now)?;
        trim_terminal(&transaction)?;
    }
    transaction.commit()?;
    Ok(())
}

pub(super) enum Completion<'a> {
    Recorded(&'a str),
    Retry,
    Blocked,
    Unsupported,
}
pub(super) fn finish(
    connection: &mut Connection,
    job: &Job,
    outcome: Completion<'_>,
    now: i64,
) -> Result<bool> {
    let (state, receipt) = match outcome {
        Completion::Recorded(id) => ("recorded", Some(id)),
        Completion::Retry if job.attempts < RETRY_LIMIT => ("queued", None),
        Completion::Retry => ("failed_unknown", None),
        Completion::Blocked => ("blocked", None),
        Completion::Unsupported => ("cancelled", None),
    };
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let changed=transaction.execute("UPDATE relay_outbox SET state=?1,next_attempt=?2,receipt=?3 WHERE id=?4 AND revision=?5 AND attempts=?6 AND state='sending'",params![state,now+2,receipt,job.id,job.revision,job.attempts])?;
    trim_terminal(&transaction)?;
    transaction.commit()?;
    Ok(changed == 1)
}
