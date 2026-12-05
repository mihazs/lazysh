use crate::{
    digest, ApiError, BoundEvent, BoundHostEvent, BoundHostStatus, BoundReceipt, BoundStatus,
    Config, Event, Receipt, Source, Status,
};
use lazysh_common::{
    private_state::{self, SidecarKind},
    service_secrets, storage_filesystem, storage_namespace,
};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use std::{
    fs::File,
    time::{SystemTime, UNIX_EPOCH},
};
use uuid::Uuid;

pub(crate) const CAPACITY: i64 = 1000;
const RETAINED: i64 = 10000;
pub(crate) fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
        .min(i64::MAX as u64) as i64
}
enum SourceProof {
    Id(Uuid),
    Token([u8; 32]),
}
pub(crate) struct Store {
    pub connection: Connection,
    pub push: Option<std::sync::Arc<crate::push::PushConfig>>,
    _lock: File,
}
/// Finite delivery outcome; only Apprise answers can end as partial or rejected.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Delivery {
    Accepted,
    Partial,
    Rejected,
    Retry,
}
impl From<bool> for Delivery {
    fn from(accepted: bool) -> Self {
        if accepted {
            Self::Accepted
        } else {
            Self::Retry
        }
    }
}
pub(crate) struct Job {
    pub receipt: Receipt,
    pub generation: i64,
    pub attempts: i64,
    pub push: Option<crate::push::EncryptedPush>,
    pub push_slot: Option<String>,
}

pub(crate) fn refresh_fanout(connection: &Connection, receipt: &str) -> Result<(), ApiError> {
    let (total, invalid): (i64, i64) = connection.query_row(
        "SELECT count(*),COALESCE(sum(CASE WHEN state NOT IN ('queued','sending','accepted','failed_unknown','cancelled','cancelled_unknown','expired','expired_unknown') OR attempts<0 OR attempts>3 OR may_sent NOT IN (0,1) THEN 1 ELSE 0 END),0) FROM event_push_target WHERE receipt=?1",
        [receipt], |r| Ok((r.get(0)?,r.get(1)?)),
    )?;
    if !(1..=2).contains(&total) || invalid != 0 {
        return Err(ApiError::storage());
    }
    connection.execute("UPDATE events SET state=CASE
        WHEN EXISTS(SELECT 1 FROM event_push_target WHERE receipt=?1 AND state='queued') THEN 'queued'
        WHEN EXISTS(SELECT 1 FROM event_push_target WHERE receipt=?1 AND state='sending') THEN 'sending'
        WHEN NOT EXISTS(SELECT 1 FROM event_push_target WHERE receipt=?1 AND state!='accepted') THEN 'accepted'
        WHEN EXISTS(SELECT 1 FROM event_push_target WHERE receipt=?1 AND state='accepted') THEN 'partial'
        WHEN EXISTS(SELECT 1 FROM event_push_target WHERE receipt=?1 AND state='failed_unknown') THEN 'failed_unknown'
        WHEN EXISTS(SELECT 1 FROM event_push_target WHERE receipt=?1 AND state='cancelled_unknown') THEN 'cancelled_unknown'
        WHEN EXISTS(SELECT 1 FROM event_push_target WHERE receipt=?1 AND state='expired_unknown') THEN 'expired_unknown'
        WHEN EXISTS(SELECT 1 FROM event_push_target WHERE receipt=?1 AND state='expired') THEN 'expired'
        ELSE 'cancelled' END,
        next=COALESCE((SELECT MIN(next) FROM event_push_target WHERE receipt=?1 AND state='queued'),0)
        WHERE receipt=?1 AND state IN ('queued','sending')",[receipt])?;
    Ok(())
}
impl Store {
    pub fn open(config: &Config, replace_target: bool) -> Result<Self, String> {
        if !cfg!(unix) {
            return Err("Notification relay requires verified Unix private storage".into());
        }
        let directory =
            storage_namespace::resolve(&config.directory).map_err(|_| "Unsafe relay namespace")?;
        storage_filesystem::require_local(&directory)
            .map_err(|_| "Relay requires local storage")?;
        storage_namespace::create(&directory).map_err(|_| "Cannot create private relay storage")?;
        service_secrets::private(
            &std::fs::symlink_metadata(&directory).map_err(|_| "Cannot inspect relay storage")?,
            true,
        )?;
        let lock = service_secrets::file(&directory.join(".lock"), true)?;
        lock.try_lock()
            .map_err(|_| "Relay directory already owned")?;
        let path = directory.join("outbox.sqlite3");
        private_state::validate_database(&path).map_err(|_| "Unsafe relay database")?;
        for (suffix, kind) in [
            ("journal", SidecarKind::Journal),
            ("wal", SidecarKind::Wal),
            ("shm", SidecarKind::Shm),
        ] {
            private_state::validate_sidecar(
                &directory.join(format!("outbox.sqlite3-{suffix}")),
                kind,
            )
            .map_err(|_| "Unsafe relay sidecar")?;
        }
        drop(service_secrets::file(&path, true)?);
        let connection = Connection::open_with_flags(
            &path,
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NOFOLLOW,
        )
        .map_err(|_| "Cannot open relay database")?;
        connection
            .busy_timeout(std::time::Duration::from_secs(1))
            .map_err(|_| "Cannot configure relay database")?;
        connection.execute_batch("PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;
            CREATE TABLE IF NOT EXISTS account (id TEXT NOT NULL, admin BLOB NOT NULL, target BLOB NOT NULL, generation INTEGER NOT NULL, enabled INTEGER NOT NULL);
            CREATE TABLE IF NOT EXISTS sources (id TEXT PRIMARY KEY, alias TEXT UNIQUE NOT NULL, token BLOB UNIQUE NOT NULL, active INTEGER NOT NULL);
            CREATE TABLE IF NOT EXISTS events (receipt TEXT PRIMARY KEY, source TEXT NOT NULL, event TEXT NOT NULL, kind TEXT NOT NULL, alias TEXT NOT NULL, generation INTEGER NOT NULL, state TEXT NOT NULL, attempts INTEGER NOT NULL, next INTEGER NOT NULL, expires INTEGER NOT NULL, may_sent INTEGER NOT NULL, UNIQUE(source,event));").map_err(|_| "Cannot initialize relay schema")?;
        let mut store = Self {
            connection,
            push: config.push(),
            _lock: lock,
        };
        crate::push_enrollment::schema(&store.connection)
            .map_err(|_| "Cannot initialize push schema")?;
        store
            .initialize(config, replace_target)
            .map_err(|_| "Relay identity mismatch or storage failure")?;
        Ok(store)
    }
    fn initialize(&mut self, config: &Config, replace_target: bool) -> Result<(), ApiError> {
        let transaction = self.connection.transaction()?;
        let saved: Option<(Vec<u8>, Vec<u8>)> = transaction
            .query_row("SELECT admin,target FROM account", [], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .optional()?;
        if let Some((admin, target)) = saved {
            if admin != config.admin_hash {
                return Err(ApiError::conflict());
            }
            if target != config.target_hash && !replace_target {
                return Err(ApiError::conflict());
            }
            if replace_target {
                transaction.execute("DELETE FROM push_device", [])?;
                transaction.execute("DELETE FROM event_push", [])?;
                transaction.execute("DELETE FROM event_push_target", [])?;
                transaction.execute("DELETE FROM event_push_fanout", [])?;
                transaction.execute(
                    "UPDATE account SET target=?1,generation=generation+1,enabled=0",
                    [config.target_hash.to_vec()],
                )?;
                transaction.execute("UPDATE events SET state=CASE WHEN may_sent=1 THEN 'cancelled_unknown' ELSE 'cancelled' END WHERE state IN ('queued','sending')",[])?;
            }
        } else {
            transaction.execute(
                "INSERT INTO account VALUES(?1,?2,?3,0,0)",
                params![
                    Uuid::new_v4().to_string(),
                    config.admin_hash.to_vec(),
                    config.target_hash.to_vec()
                ],
            )?;
        }
        // An interrupted POST is retryable only with the same persisted target and key.
        transaction.execute("UPDATE events SET state='failed_unknown' WHERE state IN ('queued','sending') AND attempts>=3", [])?;
        transaction.execute("UPDATE events SET state='queued' WHERE state='sending'", [])?;
        transaction.execute("UPDATE event_push_target SET state='failed_unknown' WHERE state IN ('queued','sending') AND attempts>=3", [])?;
        transaction.execute(
            "UPDATE event_push_target SET state='queued' WHERE state='sending'",
            [],
        )?;
        let receipts = {
            let mut query = transaction.prepare("SELECT receipt FROM event_push_fanout")?;
            let rows = query
                .query_map([], |row| row.get::<_, String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            rows
        };
        for receipt in receipts {
            refresh_fanout(&transaction, &receipt)?;
        }
        transaction.commit()?;
        Ok(())
    }
    pub fn status(&self) -> Result<Status, ApiError> {
        Ok(self
            .connection
            .query_row("SELECT id,enabled,generation FROM account", [], |r| {
                Ok(Status {
                    account_id: r.get(0)?,
                    enabled: r.get(1)?,
                    generation: r.get(2)?,
                })
            })?)
    }
    pub fn source(&mut self, source: &Source) -> Result<(), ApiError> {
        if self.connection.query_row(
            "SELECT count(*) FROM push_capabilities WHERE hash=?1",
            [&source.token_hash],
            |r| r.get::<_, i64>(0),
        )? != 0
        {
            return Err(ApiError::conflict());
        }
        if source.account_id != self.status()?.account_id {
            return Err(ApiError::conflict());
        }
        if let Some((alias, hash, active)) = self
            .connection
            .query_row(
                "SELECT alias,token,active FROM sources WHERE id=?1",
                [source.id.to_string()],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, Vec<u8>>(1)?,
                        r.get::<_, bool>(2)?,
                    ))
                },
            )
            .optional()?
        {
            return if alias == source.alias && hash == source.token_hash && active {
                Ok(())
            } else {
                Err(ApiError::conflict())
            };
        }
        if self
            .connection
            .query_row("SELECT count(*) FROM sources", [], |r| r.get::<_, i64>(0))?
            >= 128
        {
            return Err(ApiError::capacity());
        }
        self.connection
            .execute(
                "INSERT INTO sources VALUES(?1,?2,?3,1)",
                params![source.id.to_string(), source.alias, source.token_hash],
            )
            .map_err(|_| ApiError::conflict())?;
        Ok(())
    }
    pub fn authenticate(&self, token: &str) -> Result<Uuid, ApiError> {
        let id: Option<String> = self
            .connection
            .query_row(
                "SELECT id FROM sources WHERE token=?1 AND active=1",
                [digest(token).to_vec()],
                |r| r.get(0),
            )
            .optional()?;
        id.and_then(|s| Uuid::parse_str(&s).ok())
            .ok_or_else(ApiError::unauthorized)
    }
    pub fn policy(&mut self, enabled: bool) -> Result<Status, ApiError> {
        if enabled
            && self.push.is_some()
            && self.connection.query_row(
                "SELECT count(*) FROM push_device WHERE revoked=0 AND active IS NOT NULL",
                [],
                |r| r.get::<_, i64>(0),
            )? != 1
        {
            return Err(ApiError::disabled());
        }
        let transaction = self.connection.transaction()?;
        transaction.execute(
            "UPDATE account SET enabled=?1,generation=generation+1",
            [enabled],
        )?;
        transaction.execute("UPDATE events SET state=CASE WHEN may_sent=1 THEN 'cancelled_unknown' ELSE 'cancelled' END WHERE state IN ('queued','sending')",[])?;
        transaction.commit()?;
        self.status()
    }
    pub fn revoke(&mut self, id: Uuid) -> Result<(), ApiError> {
        let transaction = self.connection.transaction()?;
        transaction.execute("UPDATE sources SET active=0 WHERE id=?1", [id.to_string()])?;
        transaction.execute("UPDATE events SET state=CASE WHEN may_sent=1 THEN 'cancelled_unknown' ELSE 'cancelled' END WHERE source=?1 AND state IN ('queued','sending')",[id.to_string()])?;
        transaction.commit()?;
        Ok(())
    }
    pub fn bound_status(&self, token: &str) -> Result<BoundStatus, ApiError> {
        let source_id = self.authenticate(token)?;
        let status = self.status()?;
        Ok(BoundStatus {
            schema_version: 1,
            account_id: Uuid::parse_str(&status.account_id).map_err(|_| ApiError::storage())?,
            source_id,
            generation: status.generation,
            enabled: status.enabled,
        })
    }
    fn host_events_supported(&self) -> bool {
        self.push
            .as_ref()
            .is_none_or(|config| config.event_format() == crate::push::EventFormat::BoundV3)
    }
    pub fn bound_host_status(&self, token: &str) -> Result<BoundHostStatus, ApiError> {
        let status = self.bound_status(token)?;
        Ok(BoundHostStatus {
            schema_version: 1,
            account_id: status.account_id,
            source_id: status.source_id,
            generation: status.generation,
            enabled: status.enabled,
            supported: self.host_events_supported(),
        })
    }
    pub fn ingest_bound_host(
        &mut self,
        token: &str,
        bound: BoundHostEvent,
    ) -> Result<BoundReceipt, ApiError> {
        // Authenticate before reporting capability or accepting the event.
        self.authenticate(token)?;
        if !bound.valid() {
            return Err(ApiError(
                axum::http::StatusCode::BAD_REQUEST,
                "invalid_bound_event",
            ));
        }
        if !self.host_events_supported() {
            return Err(ApiError(
                axum::http::StatusCode::NOT_IMPLEMENTED,
                "host_events_unsupported",
            ));
        }
        self.admit_bound(
            token,
            bound.event_id,
            bound.kind.as_str(),
            (bound.account_id, bound.source_id, bound.generation),
        )
    }
    pub fn ingest(&mut self, source: Uuid, event: Event) -> Result<Receipt, ApiError> {
        self.ingest_checked(
            SourceProof::Id(source),
            event.event_id,
            event.kind.as_str(),
            None,
        )
        .map(|(receipt, _)| receipt)
    }
    pub fn ingest_bound(
        &mut self,
        token: &str,
        bound: BoundEvent,
    ) -> Result<BoundReceipt, ApiError> {
        if !bound.valid() {
            return Err(ApiError(
                axum::http::StatusCode::BAD_REQUEST,
                "invalid_bound_event",
            ));
        }
        self.admit_bound(
            token,
            bound.event_id,
            bound.kind.as_str(),
            (bound.account_id, bound.source_id, bound.generation),
        )
    }
    fn admit_bound(
        &mut self,
        token: &str,
        event_id: Uuid,
        kind: &str,
        expected: (Uuid, Uuid, i64),
    ) -> Result<BoundReceipt, ApiError> {
        let (receipt, generation) = self.ingest_checked(
            SourceProof::Token(digest(token)),
            event_id,
            kind,
            Some(expected),
        )?;
        Ok(BoundReceipt {
            schema_version: 1,
            account_id: expected.0,
            source_id: expected.1,
            generation,
            receipt,
        })
    }
    fn ingest_checked(
        &mut self,
        proof: SourceProof,
        event_id: Uuid,
        kind: &str,
        expected: Option<(Uuid, Uuid, i64)>,
    ) -> Result<(Receipt, i64), ApiError> {
        let transaction = self.connection.transaction()?;
        let (predicate, identity) = match proof {
            SourceProof::Id(id) => ("id", rusqlite::types::Value::Text(id.to_string())),
            SourceProof::Token(hash) => ("token", rusqlite::types::Value::Blob(hash.to_vec())),
        };
        // Authentication is rechecked in the SAME transaction as bound admission.
        let active: Option<(String, String)> = transaction
            .query_row(
                &format!("SELECT id,alias FROM sources WHERE {predicate}=?1 AND active=1"),
                [identity],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let (source, alias) = active.ok_or_else(ApiError::unauthorized)?;
        let source = Uuid::parse_str(&source).map_err(|_| ApiError::storage())?;
        let bound_account = if let Some(expected) = expected {
            let account: (String, bool, i64) =
                transaction.query_row("SELECT id,enabled,generation FROM account", [], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?))
                })?;
            if source != expected.1
                || Uuid::parse_str(&account.0).map_err(|_| ApiError::storage())? != expected.0
            {
                return Err(ApiError::target_changed());
            }
            Some((account.1, account.2))
        } else {
            None
        };
        let existing: Option<(String, String, i64)> = transaction
            .query_row(
                "SELECT receipt,kind,generation FROM events WHERE source=?1 AND event=?2",
                params![source.to_string(), event_id.to_string()],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        if let Some((id, recorded_kind, generation)) = existing {
            if recorded_kind != kind || expected.is_some_and(|bound| bound.2 != generation) {
                return Err(ApiError::conflict());
            }
            let receipt = Self::receipt_on(&transaction, source, &id)?;
            transaction.commit()?;
            return Ok((receipt, generation));
        }
        let (enabled, generation) = match bound_account {
            Some(account) => account,
            None => transaction.query_row("SELECT enabled,generation FROM account", [], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })?,
        };
        if expected.is_some_and(|bound| bound.2 != generation) {
            return Err(ApiError::target_changed());
        }
        if !enabled {
            return Err(ApiError::disabled());
        }
        let (queued,total):(i64,i64)=transaction.query_row("SELECT sum(CASE WHEN state IN ('queued','sending') THEN 1 ELSE 0 END),count(*) FROM events",[],|r|Ok((r.get::<_,Option<i64>>(0)?.unwrap_or(0),r.get(1)?)))?;
        if queued >= CAPACITY || total >= RETAINED {
            return Err(ApiError::capacity());
        }
        let id = Uuid::new_v4().to_string();
        transaction.execute(
            "INSERT INTO events VALUES(?1,?2,?3,?4,?5,?6,'queued',0,0,?7,0)",
            params![
                id,
                source.to_string(),
                event_id.to_string(),
                kind,
                alias,
                generation,
                now() + 86400
            ],
        )?;
        let receipt = Self::receipt_on(&transaction, source, &id)?;
        transaction.commit()?;
        Ok((receipt, generation))
    }
    pub fn receipt(&self, source: Uuid, id: &str) -> Result<Receipt, ApiError> {
        Self::receipt_on(&self.connection, source, id)
    }
    fn receipt_on(connection: &Connection, source: Uuid, id: &str) -> Result<Receipt, ApiError> {
        connection.query_row("SELECT receipt,event,kind,alias,state,may_sent FROM events WHERE source=?1 AND receipt=?2",params![source.to_string(),id],|r|Ok(Receipt{receipt_id:r.get(0)?,event_id:r.get(1)?,kind:r.get(2)?,alias:r.get(3)?,state:r.get(4)?,may_have_reached_destination:r.get(5)?})).optional()?.ok_or_else(ApiError::not_found)
    }
    pub fn claim(&mut self) -> Result<Option<Job>, ApiError> {
        let at = now();
        let transaction = self.connection.transaction()?;
        let expired_fanouts = {
            let mut query = transaction.prepare("SELECT e.receipt FROM events e JOIN event_push_fanout f ON f.receipt=e.receipt WHERE e.state='queued' AND e.expires<=?1")?;
            let rows = query
                .query_map([at], |row| row.get::<_, String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            rows
        };
        for receipt in expired_fanouts {
            transaction.execute("UPDATE event_push_target SET state=CASE WHEN may_sent=1 THEN 'expired_unknown' ELSE 'expired' END WHERE receipt=?1 AND state='queued'", [&receipt])?;
            refresh_fanout(&transaction, &receipt)?;
        }
        transaction.execute("UPDATE events SET state=CASE WHEN may_sent=1 THEN 'expired_unknown' ELSE 'expired' END WHERE state='queued' AND expires<=?1",[at])?;
        let row:Option<(String,String,i64,i64,i64)>=transaction.query_row("SELECT e.source,e.receipt,e.generation,e.attempts,e.expires FROM events e JOIN sources s ON s.id=e.source JOIN account a ON a.enabled=1 AND a.generation=e.generation WHERE e.state='queued' AND e.attempts<3 AND e.next<=?1 AND s.active=1 ORDER BY e.rowid LIMIT 1",[at],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?))).optional()?;
        let Some((source, id, generation, attempts, event_expires)) = row else {
            transaction.commit()?;
            return Ok(None);
        };
        let receipt = Self::receipt_on(
            &transaction,
            Uuid::parse_str(&source).map_err(|_| ApiError::storage())?,
            &id,
        )?;
        let push = if let Some(config) = &self.push {
            let binding = if config.event_format() == crate::push::EventFormat::BoundV3 {
                let account: String =
                    transaction.query_row("SELECT id FROM account", [], |row| row.get(0))?;
                Some((
                    Uuid::parse_str(&account).map_err(|_| ApiError::storage())?,
                    Uuid::parse_str(&source).map_err(|_| ApiError::storage())?,
                ))
            } else {
                None
            };
            let snapshot: Option<String> = transaction
                .query_row(
                    "SELECT subscription FROM event_push WHERE receipt=?1",
                    [&id],
                    |r| r.get(0),
                )
                .optional()?;
            let fanout: bool = transaction.query_row(
                "SELECT EXISTS(SELECT 1 FROM event_push_fanout WHERE receipt=?1)",
                [&id],
                |r| r.get(0),
            )?;
            let second_active: bool = transaction.query_row(
                "SELECT EXISTS(SELECT 1 FROM push_device WHERE id=2 AND revoked=0 AND active IS NOT NULL)", [], |r| r.get(0),
            )?;
            if fanout || (snapshot.is_none() && second_active) {
                if !fanout {
                    let devices = {
                        let mut query = transaction.prepare("SELECT id,slot,generation,active FROM push_device WHERE revoked=0 AND active IS NOT NULL ORDER BY id")?;
                        let rows = query
                            .query_map([], |r| {
                                Ok((
                                    r.get::<_, i64>(0)?,
                                    r.get::<_, Option<String>>(1)?,
                                    r.get::<_, i64>(2)?,
                                    r.get::<_, String>(3)?,
                                ))
                            })?
                            .collect::<rusqlite::Result<Vec<_>>>()?;
                        rows
                    };
                    for (device_id, slot, device_generation, active) in devices {
                        let slot =
                            crate::push_enrollment::slot_id(config, device_id, slot.as_deref())?;
                        let captured = crate::push_event::capture_for(
                            config,
                            slot,
                            active,
                            device_generation,
                            at,
                            event_expires,
                            binding,
                        )?;
                        transaction.execute(
                            "INSERT INTO event_push_target VALUES(?1,?2,?3,'queued',0,0,0)",
                            params![id, slot.to_string(), captured],
                        )?;
                    }
                    transaction.execute("INSERT INTO event_push_fanout VALUES(?1)", [&id])?;
                }
                let target: Option<(String,String,i64)> = transaction.query_row("SELECT slot,subscription,attempts FROM event_push_target WHERE receipt=?1 AND state='queued' AND next<=?2 ORDER BY slot LIMIT 1",params![id,at],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional()?;
                let Some((slot, captured, target_attempts)) = target else {
                    refresh_fanout(&transaction, &id)?;
                    transaction.commit()?;
                    return Ok(None);
                };
                let slot_id = Uuid::parse_str(&slot).map_err(|_| ApiError::storage())?;
                if slot_id.to_string() != slot {
                    return Err(ApiError::storage());
                }
                let device: Option<(i64, Option<String>, i64)> = if slot_id == config.slot_id() {
                    transaction.query_row("SELECT id,slot,generation FROM push_device WHERE id=1 AND revoked=0 AND active IS NOT NULL",[],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional()?
                } else {
                    transaction.query_row("SELECT id,slot,generation FROM push_device WHERE id=2 AND slot=?1 AND revoked=0 AND active IS NOT NULL",[&slot],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional()?
                };
                let (device_id, stored_slot, device_generation) =
                    device.ok_or_else(ApiError::storage)?;
                if crate::push_enrollment::slot_id(config, device_id, stored_slot.as_deref())?
                    != slot_id
                {
                    return Err(ApiError::storage());
                }
                let Some(wire) = crate::push_event::encrypted_for(
                    config,
                    slot_id,
                    Some(device_generation),
                    &captured,
                    &receipt,
                    at,
                    binding,
                )?
                else {
                    transaction.execute("UPDATE event_push_target SET state=CASE WHEN may_sent=1 THEN 'expired_unknown' ELSE 'expired' END WHERE receipt=?1 AND slot=?2",params![id,slot])?;
                    refresh_fanout(&transaction, &id)?;
                    transaction.commit()?;
                    return Ok(None);
                };
                transaction.execute("UPDATE event_push_target SET state='sending',attempts=attempts+1,may_sent=1 WHERE receipt=?1 AND slot=?2",params![id,slot])?;
                transaction.execute(
                    "UPDATE events SET state='sending',may_sent=1 WHERE receipt=?1",
                    [&id],
                )?;
                transaction.commit()?;
                return Ok(Some(Job {
                    receipt,
                    generation,
                    attempts: target_attempts + 1,
                    push: Some(wire),
                    push_slot: Some(slot),
                }));
            }
            let snapshot = match snapshot {
                Some(value) => value,
                None => {
                    let active: Option<(Option<String>, i64)> = transaction
                        .query_row(
                            "SELECT active,generation FROM push_device WHERE id=1 AND revoked=0",
                            [],
                            |r| Ok((r.get(0)?, r.get(1)?)),
                        )
                        .optional()?;
                    let Some((Some(active), device_generation)) = active else {
                        transaction.commit()?;
                        return Ok(None);
                    };
                    let active = crate::push_event::capture(
                        config,
                        active,
                        device_generation,
                        at,
                        event_expires,
                        binding,
                    )?;
                    transaction
                        .execute("INSERT INTO event_push VALUES(?1,?2)", params![id, active])?;
                    active
                }
            };
            let Some(wire) =
                crate::push_event::encrypted(config, &snapshot, &receipt, at, binding)?
            else {
                transaction.execute("UPDATE events SET state=CASE WHEN may_sent=1 THEN 'expired_unknown' ELSE 'expired' END WHERE receipt=?1",[&id])?;
                transaction.commit()?;
                return Ok(None);
            };
            Some(wire)
        } else {
            None
        };
        // This commit is network admission. A later revoke cannot retract a POST.
        transaction.execute(
            "UPDATE events SET state='sending',attempts=attempts+1,may_sent=1 WHERE receipt=?1",
            [&id],
        )?;
        transaction.commit()?;
        Ok(Some(Job {
            receipt,
            generation,
            attempts: attempts + 1,
            push,
            push_slot: None,
        }))
    }
    pub fn finish(&mut self, job: &Job, outcome: impl Into<Delivery>) -> Result<(), ApiError> {
        let state = match outcome.into() {
            Delivery::Accepted => "accepted",
            Delivery::Partial => "partial",
            Delivery::Rejected => "rejected",
            Delivery::Retry if job.attempts >= 3 => "failed_unknown",
            Delivery::Retry => "queued",
        };
        if let Some(slot) = &job.push_slot {
            let transaction = self.connection.transaction()?;
            transaction.execute("UPDATE event_push_target SET state=?1,next=?2 WHERE receipt=?3 AND slot=?4 AND state='sending' AND EXISTS(SELECT 1 FROM events WHERE receipt=?3 AND generation=?5 AND state='sending')",params![state,now()+2,job.receipt.receipt_id,slot,job.generation])?;
            refresh_fanout(&transaction, &job.receipt.receipt_id)?;
            transaction.commit()?;
            return Ok(());
        }
        self.connection.execute("UPDATE events SET state=?1,next=?2 WHERE receipt=?3 AND generation=?4 AND state='sending'",params![state,now()+2,job.receipt.receipt_id,job.generation])?;
        Ok(())
    }

    pub fn job_active(&self, receipt: &str, slot: Option<&str>) -> Result<bool, ApiError> {
        let active = self.connection.query_row(
            "SELECT state='sending' FROM events WHERE receipt=?1",
            [receipt],
            |r| r.get::<_, bool>(0),
        )?;
        match slot {
            Some(slot) if active => Ok(self.connection.query_row(
                "SELECT state='sending' FROM event_push_target WHERE receipt=?1 AND slot=?2",
                params![receipt, slot],
                |r| r.get(0),
            )?),
            _ => Ok(active),
        }
    }
}
