//! Private single-device enrollment. No endpoint, auth secret or challenge nonce is
//! returned through a public status/receipt. Only encrypted Web Push carries a nonce.
use crate::{
    digest,
    push::{EncryptedPush, PushConfig},
    store::{now, Store},
    token, valid_token, ApiError, Service,
};
use axum::{
    extract::{rejection::JsonRejection, Path, State},
    http::{HeaderMap, StatusCode},
    routing::post,
    Json, Router,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use std::sync::Arc;
use subtle::ConstantTimeEq;
use uuid::Uuid;
use zeroize::Zeroizing;

pub(crate) fn schema(connection: &Connection) -> rusqlite::Result<()> {
    let transaction =
        rusqlite::Transaction::new_unchecked(connection, rusqlite::TransactionBehavior::Immediate)?;
    let exists: bool = transaction.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='push_device')",
        [],
        |r| r.get(0),
    )?;
    if exists {
        let mut columns = transaction.prepare("PRAGMA table_info(push_device)")?;
        let has_slot = columns
            .query_map([], |row| row.get::<_, String>(1))?
            .collect::<rusqlite::Result<Vec<_>>>()?
            .iter()
            .any(|name| name == "slot");
        drop(columns);
        if !has_slot {
            transaction.execute_batch("ALTER TABLE push_device RENAME TO push_device_legacy;
                CREATE TABLE push_device (id INTEGER PRIMARY KEY CHECK(id IN (1,2)), slot TEXT UNIQUE, generation INTEGER NOT NULL, enrollment BLOB NOT NULL, enrollment_expires INTEGER NOT NULL, bootstrap TEXT, credential BLOB, revoked INTEGER NOT NULL, active TEXT, request TEXT, candidate TEXT, challenge TEXT, proof BLOB, expires INTEGER, wire TEXT);
                INSERT INTO push_device (id,generation,enrollment,enrollment_expires,bootstrap,credential,revoked,active,request,candidate,challenge,proof,expires,wire) SELECT id,generation,enrollment,enrollment_expires,bootstrap,credential,revoked,active,request,candidate,challenge,proof,expires,wire FROM push_device_legacy;
                DROP TABLE push_device_legacy;")?;
        }
    }
    transaction.execute_batch("CREATE TABLE IF NOT EXISTS push_device (id INTEGER PRIMARY KEY CHECK(id IN (1,2)), slot TEXT UNIQUE, generation INTEGER NOT NULL, enrollment BLOB NOT NULL, enrollment_expires INTEGER NOT NULL, bootstrap TEXT, credential BLOB, revoked INTEGER NOT NULL, active TEXT, request TEXT, candidate TEXT, challenge TEXT, proof BLOB, expires INTEGER, wire TEXT);
        CREATE TABLE IF NOT EXISTS event_push (receipt TEXT PRIMARY KEY, subscription TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS event_push_fanout (receipt TEXT PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS event_push_target (receipt TEXT NOT NULL, slot TEXT NOT NULL, subscription TEXT NOT NULL, state TEXT NOT NULL, attempts INTEGER NOT NULL, next INTEGER NOT NULL, may_sent INTEGER NOT NULL, PRIMARY KEY(receipt,slot));
        CREATE TABLE IF NOT EXISTS push_capabilities (hash BLOB PRIMARY KEY);")?;
    transaction.commit()
}
pub(crate) fn routes() -> Router<Service> {
    Router::new()
        .route("/v1/admin/push/{action}", post(admin_enrollment))
        .route("/v1/push/bootstrap", post(bootstrap))
        .route("/v1/push/subscription", post(subscribe))
        .route("/v1/push/confirm", post(confirm))
        .route("/v1/push/revoke", post(revoke))
}
fn input<T>(value: Result<Json<T>, JsonRejection>) -> Result<T, ApiError> {
    value
        .map(|Json(value)| value)
        .map_err(|_| ApiError(StatusCode::BAD_REQUEST, "invalid_push_request"))
}
fn config(service: &Service) -> Result<Arc<PushConfig>, ApiError> {
    service.0.config.push().ok_or_else(ApiError::not_found)
}
fn conflict() -> ApiError {
    ApiError(StatusCode::CONFLICT, "push_identity_conflict")
}
pub(crate) fn slot_id(config: &PushConfig, id: i64, slot: Option<&str>) -> Result<Uuid, ApiError> {
    match (id, slot) {
        (1, None) => Ok(config.slot_id()),
        (2, Some(value)) => {
            let slot = Uuid::parse_str(value).map_err(|_| ApiError::storage())?;
            if slot.is_nil() || slot == config.slot_id() || slot.to_string() != value {
                Err(ApiError::storage())
            } else {
                Ok(slot)
            }
        }
        _ => Err(ApiError::storage()),
    }
}
fn checked(value: &str) -> Result<(), ApiError> {
    if valid_token(value) {
        Ok(())
    } else {
        Err(ApiError(StatusCode::BAD_REQUEST, "invalid_push_capability"))
    }
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Begin {
    #[serde(deserialize_with = "crate::push::read_private")]
    capability: Zeroizing<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Bootstrap {
    request_id: Uuid,
    #[serde(deserialize_with = "crate::push::read_private")]
    credential: Zeroizing<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Subscribe {
    request_id: Uuid,
    endpoint: String,
    p256dh: String,
    #[serde(deserialize_with = "crate::push::read_private")]
    auth: Zeroizing<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Confirm {
    challenge_id: Uuid,
    #[serde(deserialize_with = "crate::push::read_private")]
    nonce: Zeroizing<String>,
}
struct BootstrapRow {
    id: i64,
    slot: Option<String>,
    generation: i64,
    enrollment: Vec<u8>,
    enrollment_expires: i64,
    request: Option<String>,
    credential: Option<Vec<u8>>,
    revoked: bool,
}
struct PendingRow {
    request: Option<String>,
    candidate: Option<String>,
    challenge: Option<String>,
    expires: Option<i64>,
    wire: Option<String>,
    active: Option<String>,
}
struct Device {
    id: i64,
    slot: Option<String>,
    generation: i64,
    revoked: bool,
}

async fn admin_enrollment(
    State(service): State<Service>,
    Path(action): Path<String>,
    headers: HeaderMap,
    body: Result<Json<Begin>, JsonRejection>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let mode = match action.as_str() {
        "enrollment" => 0,
        "reset" => 1,
        "add-device" => 2,
        _ => return Err(ApiError::not_found()),
    };
    enrollment(service, headers, input(body)?, mode).await
}
async fn enrollment(
    service: Service,
    headers: HeaderMap,
    body: Begin,
    mode: u8,
) -> Result<Json<serde_json::Value>, ApiError> {
    service.admin(&headers)?;
    let config = config(&service)?;
    if mode == 2 && config.event_format() == crate::push::EventFormat::Legacy {
        return Err(conflict());
    }
    let primary_slot = config.slot_id().to_string();
    checked(&body.capability)?;
    let hash = digest(&body.capability);
    if service.0.config.reserved(&hash) {
        return Err(conflict());
    }
    let (generation,enabled)=service.db(move |store| {
        let tx=store.connection.transaction()?;
        fresh_capability(&tx,&hash)?;
        if tx.query_row("SELECT count(*) FROM sources WHERE token=?1",[hash.to_vec()],|r|r.get::<_,i64>(0))? !=0 { return Err(conflict()); }
        if mode == 2 {
            let previous:Option<bool>=tx.query_row("SELECT revoked FROM push_device WHERE id=2",[],|r|r.get(0)).optional()?;
            if previous == Some(false) { return Err(conflict()); }
            tx.execute("DELETE FROM push_device WHERE id=2",[])?;
            tx.execute("INSERT INTO push_device (id,slot,generation,enrollment,enrollment_expires,revoked) VALUES(2,?1,0,?2,?3,0)",params![Uuid::new_v4().to_string(),hash.to_vec(),now()+600])?;
            tx.execute("INSERT INTO push_capabilities VALUES(?1)",[hash.to_vec()])?;
            let enabled=tx.query_row("SELECT enabled FROM account",[],|r|r.get::<_,bool>(0))?;
            tx.commit()?;
            return Ok((0,enabled));
        }
        let old:Option<(i64,Vec<u8>)>=tx.query_row("SELECT generation,enrollment FROM push_device WHERE id=1",[],|r|Ok((r.get(0)?,r.get(1)?))).optional()?;
        if mode == 0 && old.is_some() { return Err(conflict()); }
        if old.as_ref().is_some_and(|(_,saved)|saved==&hash) { return Err(conflict()); }
        let generation=old.map_or(0,|(generation,_)|generation+1);
        tx.execute("INSERT INTO push_capabilities VALUES(?1)",[hash.to_vec()])?;
        let other_active:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM push_device WHERE id=2 AND revoked=0 AND active IS NOT NULL)",[],|r|r.get(0))?;
        if other_active {
            cancel_device(&tx,&primary_slot,true)?;
        } else {
            tx.execute("DELETE FROM event_push",[])?;
            tx.execute("UPDATE event_push_target SET state=CASE WHEN state IN ('queued','sending') THEN CASE WHEN may_sent=1 THEN 'cancelled_unknown' ELSE 'cancelled' END ELSE state END,subscription=''",[])?;
            tx.execute("UPDATE account SET enabled=0,generation=generation+1",[])?;
            tx.execute("UPDATE events SET state=CASE WHEN may_sent=1 THEN 'cancelled_unknown' ELSE 'cancelled' END WHERE state IN ('queued','sending')",[])?;
        }
        tx.execute("DELETE FROM push_device WHERE id=1",[])?;
        tx.execute("INSERT INTO push_device (id,generation,enrollment,enrollment_expires,revoked) VALUES(1,?1,?2,?3,0)",params![generation,hash.to_vec(),now()+600])?;
        let enabled=tx.query_row("SELECT enabled FROM account",[],|r|r.get::<_,bool>(0))?;
        tx.commit()?;
        Ok((generation,enabled))
    }).await?;
    service.changed();
    Ok(Json(
        serde_json::json!({"enrollmentReady":true,"generation":generation,"expiresInSeconds":600,"enabled":enabled}),
    ))
}

fn cancel_device(connection: &Connection, slot: &str, primary: bool) -> Result<(), ApiError> {
    let receipts = {
        let mut query = connection.prepare(
            "SELECT receipt FROM event_push_target WHERE slot=?1 AND state IN ('queued','sending')",
        )?;
        let rows = query
            .query_map([slot], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        rows
    };
    connection.execute("UPDATE event_push_target SET state=CASE WHEN may_sent=1 THEN 'cancelled_unknown' ELSE 'cancelled' END,subscription='' WHERE slot=?1 AND state IN ('queued','sending')",[slot])?;
    connection.execute(
        "UPDATE event_push_target SET subscription='' WHERE slot=?1",
        [slot],
    )?;
    if primary {
        connection.execute("UPDATE events SET state=CASE WHEN may_sent=1 THEN 'cancelled_unknown' ELSE 'cancelled' END WHERE receipt IN (SELECT receipt FROM event_push) AND state IN ('queued','sending')",[])?;
        connection.execute("DELETE FROM event_push", [])?;
    }
    for receipt in receipts {
        crate::store::refresh_fanout(connection, &receipt)?;
    }
    Ok(())
}
async fn bootstrap(
    State(service): State<Service>,
    headers: HeaderMap,
    body: Result<Json<Bootstrap>, JsonRejection>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let config = config(&service)?;
    let body = input(body)?;
    checked(&body.credential)?;
    if body.request_id.is_nil() {
        return Err(conflict());
    }
    let enrollment = digest(token(&headers)?);
    let credential = digest(&body.credential);
    if service.0.config.reserved(&credential) || credential == enrollment {
        return Err(conflict());
    }
    let config_for_db = config.clone();
    let (slot,generation,confirmed)=service.db(move |store|{
        let tx=store.connection.transaction()?;
        let rows = {
            let mut query=tx.prepare("SELECT id,slot,generation,enrollment,enrollment_expires,bootstrap,credential,revoked FROM push_device ORDER BY id")?;
            let rows=query.query_map([],|r|Ok(BootstrapRow{id:r.get(0)?,slot:r.get(1)?,generation:r.get(2)?,enrollment:r.get(3)?,enrollment_expires:r.get(4)?,request:r.get(5)?,credential:r.get(6)?,revoked:r.get(7)?}))?.collect::<rusqlite::Result<Vec<_>>>()?;
            rows
        };
        let mut row=None;
        for candidate in rows {
            if bool::from(candidate.enrollment.as_slice().ct_eq(&enrollment)) {
                if row.is_some() { return Err(ApiError::storage()); }
                row=Some(candidate);
            }
        }
        let row=row.ok_or_else(ApiError::unauthorized)?;
        if row.revoked || row.enrollment_expires<=now() { return Err(ApiError::unauthorized()); }
        let slot=slot_id(&config_for_db,row.id,row.slot.as_deref())?;
        if let Some(request)=row.request {
            if request!=body.request_id.to_string() || row.credential.as_deref()!=Some(credential.as_slice()) { return Err(conflict()); }
        } else {
            fresh_capability(&tx,&credential)?;
            if tx.query_row("SELECT count(*) FROM sources WHERE token=?1",[credential.to_vec()],|r|r.get::<_,i64>(0))? !=0 { return Err(conflict()); }
            tx.execute("UPDATE push_device SET bootstrap=?1,credential=?2 WHERE id=?3",params![body.request_id.to_string(),credential.to_vec(),row.id])?;
            tx.execute("INSERT INTO push_capabilities VALUES(?1)",[credential.to_vec()])?;
        }
        let confirmed=tx.query_row("SELECT active IS NOT NULL FROM push_device WHERE id=?1",[row.id],|r|r.get::<_,bool>(0))?;
        tx.commit()?;
        Ok((slot,row.generation,confirmed))
    }).await?;
    Ok(Json(
        serde_json::json!({"deviceId":slot,"generation":generation,"publicVapidKey":config.public_key(),"confirmed":confirmed}),
    ))
}
fn fresh_capability(connection: &Connection, hash: &[u8; 32]) -> Result<(), ApiError> {
    if connection.query_row(
        "SELECT count(*) FROM push_capabilities WHERE hash=?1",
        [hash.to_vec()],
        |r| r.get::<_, i64>(0),
    )? != 0
    {
        return Err(conflict());
    }
    if connection.query_row("SELECT count(*) FROM push_capabilities", [], |r| {
        r.get::<_, i64>(0)
    })? >= 256
    {
        return Err(ApiError::capacity());
    }
    Ok(())
}
impl Store {
    fn device(&self, credential: &[u8; 32], allow_revoked: bool) -> Result<Device, ApiError> {
        let mut query = self.connection.prepare("SELECT id,slot,generation,revoked,credential FROM push_device WHERE credential IS NOT NULL ORDER BY id")?;
        let rows = query.query_map([], |row| {
            Ok((
                Device {
                    id: row.get(0)?,
                    slot: row.get(1)?,
                    generation: row.get(2)?,
                    revoked: row.get(3)?,
                },
                row.get::<_, Vec<u8>>(4)?,
            ))
        })?;
        let mut matched = None;
        for row in rows {
            let (device, saved) = row?;
            if bool::from(saved.as_slice().ct_eq(credential)) {
                if matched.is_some() {
                    return Err(ApiError::storage());
                }
                matched = Some(device);
            }
        }
        let device = matched.ok_or_else(ApiError::unauthorized)?;
        if allow_revoked || !device.revoked {
            Ok(device)
        } else {
            Err(ApiError::unauthorized())
        }
    }
}
async fn subscribe(
    State(service): State<Service>,
    headers: HeaderMap,
    body: Result<Json<Subscribe>, JsonRejection>,
) -> Result<Json<serde_json::Value>, ApiError> {
    #[cfg(test)]
    service.0.challenge_push_accepted.start();
    let config = config(&service)?;
    let body = input(body)?;
    if body.request_id.is_nil() {
        return Err(conflict());
    }
    let credential = digest(token(&headers)?);
    // Authenticate before doing any crypto; recheck inside the write transaction.
    service
        .db(move |store| store.device(&credential, false).map(|_| ()))
        .await?;
    let subscription = config
        .subscription(body.endpoint, body.p256dh, body.auth.to_string())
        .map_err(|_| ApiError(StatusCode::BAD_REQUEST, "invalid_push_subscription"))?;
    let candidate =
        Zeroizing::new(serde_json::to_string(&subscription).map_err(|_| ApiError::storage())?);
    let config_for_db = config.clone();
    let (challenge,wire)=service.db(move |store|{
        let device=store.device(&credential,false)?;
        let tx=store.connection.transaction()?;
        let slot=slot_id(&config_for_db,device.id,device.slot.as_deref())?;
        let other_subscriptions = {
            let mut query=tx.prepare("SELECT active,candidate FROM push_device WHERE id!=?1 AND revoked=0")?;
            let rows=query.query_map([device.id],|r|Ok((r.get::<_,Option<String>>(0)?,r.get::<_,Option<String>>(1)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
            rows
        };
        for (active,pending) in other_subscriptions {
            for encoded in [active,pending].into_iter().flatten() {
                let other:crate::push::Subscription=serde_json::from_str(&encoded).map_err(|_|ApiError::storage())?;
                if other.p256dh == subscription.p256dh || bool::from(other.auth.as_bytes().ct_eq(subscription.auth.as_bytes())) { return Err(conflict()); }
            }
        }
        let saved:PendingRow=tx.query_row("SELECT request,candidate,challenge,expires,wire,active FROM push_device WHERE id=?1",[device.id],|r|Ok(PendingRow{request:r.get(0)?,candidate:r.get(1)?,challenge:r.get(2)?,expires:r.get(3)?,wire:r.get(4)?,active:r.get(5)?}))?;
        if saved.request.as_deref()==Some(body.request_id.to_string().as_str()) {
            if saved.candidate.as_deref()!=Some(candidate.as_str()) || saved.expires.unwrap_or(0)<=now() { return Err(conflict()); }
            return Ok((saved.challenge.ok_or_else(ApiError::storage)?,serde_json::from_str::<EncryptedPush>(&saved.wire.ok_or_else(ApiError::storage)?).map_err(|_|ApiError::storage())?));
        }
        if let Some(active)=saved.active {
            let active:crate::push::Subscription=serde_json::from_str(&active).map_err(|_|ApiError::storage())?;
            if active.p256dh!=subscription.p256dh || active.auth.as_str()!=subscription.auth.as_str() { return Err(conflict()); }
        }
        let challenge=Uuid::new_v4().to_string();
        let nonce=crate::secret();
        let plaintext=Zeroizing::new(serde_json::to_vec(&serde_json::json!({"schemaVersion":1,"kind":"challenge","deviceId":slot,"generation":device.generation,"challengeId":challenge,"nonce":nonce.as_str()})).map_err(|_|ApiError::storage())?);
        let wire=config_for_db.encrypt(&subscription,&plaintext,300).map_err(|_|ApiError(StatusCode::BAD_REQUEST,"invalid_push_subscription"))?;
        let encoded=Zeroizing::new(serde_json::to_string(&wire).map_err(|_|ApiError::storage())?);
        tx.execute("UPDATE push_device SET request=?1,candidate=?2,challenge=?3,proof=?4,expires=?5,wire=?6 WHERE id=?7",params![body.request_id.to_string(),candidate.as_str(),challenge,digest(&nonce).to_vec(),now()+300,encoded.as_str(),device.id])?;
        tx.commit()?;
        Ok((challenge,wire))
    }).await?;
    // Admission has committed. Revoke can stop future work, not recall this POST.
    let accepted = config
        .request(&wire, &service.0.client)
        .map_err(|_| ApiError::storage())?
        .send()
        .await
        .is_ok_and(|response| response.status().is_success());
    #[cfg(test)]
    service.0.challenge_push_accepted.finish(accepted);
    Ok(Json(
        serde_json::json!({"challengeId":challenge,"pushServiceAccepted":accepted,"confirmed":false}),
    ))
}
async fn confirm(
    State(service): State<Service>,
    headers: HeaderMap,
    body: Result<Json<Confirm>, JsonRejection>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let config = config(&service)?;
    let body = input(body)?;
    checked(&body.nonce)?;
    let credential = digest(token(&headers)?);
    service.db(move |store|{
        let device=store.device(&credential,false)?;
        slot_id(&config,device.id,device.slot.as_deref())?;
        let tx=store.connection.transaction()?;
        let row:(Option<String>,Option<Vec<u8>>,Option<i64>)=tx.query_row("SELECT challenge,proof,expires FROM push_device WHERE id=?1",[device.id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?;
        let proof=digest(&body.nonce);
        if row.0.as_deref()!=Some(body.challenge_id.to_string().as_str()) || row.2.unwrap_or(0)<=now() || !row.1.is_some_and(|saved|bool::from(saved.as_slice().ct_eq(&proof))) { return Err(conflict()); }
        tx.execute("UPDATE push_device SET active=candidate,request=NULL,candidate=NULL,challenge=NULL,proof=NULL,expires=NULL,wire=NULL WHERE id=?1",[device.id])?;
        tx.commit()?;
        Ok(())
    }).await?;
    service.changed();
    Ok(Json(serde_json::json!({"confirmed":true})))
}
async fn revoke(
    State(service): State<Service>,
    headers: HeaderMap,
) -> Result<Json<serde_json::Value>, ApiError> {
    let config = config(&service)?;
    let credential = digest(token(&headers)?);
    service.db(move |store|{
        // Keep only the hash for idempotent revocation; it grants no enrollment/send authority.
        let device=store.device(&credential,true)?;
        let tx=store.connection.transaction()?;
        let slot=slot_id(&config,device.id,device.slot.as_deref())?.to_string();
        tx.execute("UPDATE push_device SET revoked=1,active=NULL,candidate=NULL,wire=NULL,proof=NULL,challenge=NULL,request=NULL WHERE id=?1",[device.id])?;
        let other_active:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM push_device WHERE revoked=0 AND active IS NOT NULL)",[],|r|r.get(0))?;
        cancel_device(&tx,&slot,device.id==1)?;
        if !other_active && !device.revoked {
            tx.execute("DELETE FROM event_push",[])?;
            tx.execute("UPDATE event_push_target SET state=CASE WHEN state IN ('queued','sending') THEN CASE WHEN may_sent=1 THEN 'cancelled_unknown' ELSE 'cancelled' END ELSE state END,subscription=''",[])?;
            tx.execute("UPDATE account SET enabled=0,generation=generation+1",[])?;
            tx.execute("UPDATE events SET state=CASE WHEN may_sent=1 THEN 'cancelled_unknown' ELSE 'cancelled' END WHERE state IN ('queued','sending')",[])?;
        }
        tx.commit()?;
        Ok(())
    }).await?;
    service.changed();
    Ok(Json(serde_json::json!({"revoked":true})))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};

    const LEGACY_DEVICE: &str = "CREATE TABLE push_device (id INTEGER PRIMARY KEY CHECK(id=1), generation INTEGER NOT NULL, enrollment BLOB NOT NULL, enrollment_expires INTEGER NOT NULL, bootstrap TEXT, credential BLOB, revoked INTEGER NOT NULL, active TEXT, request TEXT, candidate TEXT, challenge TEXT, proof BLOB, expires INTEGER, wire TEXT);";

    #[test]
    fn legacy_single_device_schema_migrates_without_changing_its_identity_or_pending_delivery() {
        let connection = Connection::open_in_memory().unwrap();
        connection.execute_batch(LEGACY_DEVICE).unwrap();
        connection.execute_batch("CREATE TABLE event_push (receipt TEXT PRIMARY KEY, subscription TEXT NOT NULL);
            CREATE TABLE push_capabilities (hash BLOB PRIMARY KEY);
            INSERT INTO push_device VALUES(1,7,X'0102',123,'request',X'0304',0,'active','pending','candidate','challenge',X'0506',456,'wire');
            INSERT INTO event_push VALUES('receipt','snapshot');
            INSERT INTO push_capabilities VALUES(X'0102');").unwrap();
        schema(&connection).unwrap();
        let row: (i64, Option<String>, i64, Vec<u8>, Vec<u8>, String, String) = connection
            .query_row(
                "SELECT id,slot,generation,enrollment,credential,active,wire FROM push_device",
                [],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
                    ))
                },
            )
            .unwrap();
        assert_eq!(
            row,
            (
                1,
                None,
                7,
                vec![1, 2],
                vec![3, 4],
                "active".into(),
                "wire".into()
            )
        );
        assert_eq!(
            connection
                .query_row(
                    "SELECT subscription FROM event_push WHERE receipt='receipt'",
                    [],
                    |r| r.get::<_, String>(0)
                )
                .unwrap(),
            "snapshot"
        );
        assert_eq!(
            connection
                .query_row(
                    "SELECT count(*) FROM push_capabilities WHERE hash=X'0102'",
                    [],
                    |r| r.get::<_, i64>(0)
                )
                .unwrap(),
            1
        );
        connection.execute("INSERT INTO push_device(id,slot,generation,enrollment,enrollment_expires,revoked) VALUES(2,?1,0,X'07',0,0)",[Uuid::new_v4().to_string()]).unwrap();
        schema(&connection).unwrap();
        assert_eq!(
            connection
                .query_row("SELECT count(*) FROM push_device", [], |r| r
                    .get::<_, i64>(0))
                .unwrap(),
            2
        );
    }

    #[test]
    fn concurrent_migration_preserves_a_newly_enrolled_device_slot() {
        static WAITING: AtomicBool = AtomicBool::new(false);
        fn busy(attempt: i32) -> bool {
            WAITING.store(true, Ordering::SeqCst);
            std::thread::sleep(std::time::Duration::from_millis(1));
            attempt < 10_000
        }
        WAITING.store(false, Ordering::SeqCst);
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("migration.sqlite");
        let first = Connection::open(&path).unwrap();
        first.execute_batch(LEGACY_DEVICE).unwrap();
        first.execute_batch("BEGIN IMMEDIATE").unwrap();
        let other = std::thread::spawn(move || {
            let mut connection = Connection::open(path).unwrap();
            connection.busy_handler(Some(busy)).unwrap();
            schema(&connection)
        });
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while !WAITING.load(Ordering::SeqCst) && std::time::Instant::now() < deadline {
            std::thread::sleep(std::time::Duration::from_millis(1));
        }
        assert!(
            WAITING.load(Ordering::SeqCst),
            "second migration did not reach the lock"
        );
        let upgraded = LEGACY_DEVICE
            .replace("CHECK(id=1)", "CHECK(id IN (1,2))")
            .replace("generation INTEGER", "slot TEXT UNIQUE, generation INTEGER");
        first.execute_batch(&format!("DROP TABLE push_device; {upgraded} INSERT INTO push_device(id,slot,generation,enrollment,enrollment_expires,revoked) VALUES(1,NULL,7,X'01',0,0),(2,'second-slot',1,X'02',0,0); COMMIT;")).unwrap();
        other.join().unwrap().unwrap();
        let slot: Option<String> = first
            .query_row("SELECT slot FROM push_device WHERE id=2", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(slot.as_deref(), Some("second-slot"));
        let generation: i64 = first
            .query_row("SELECT generation FROM push_device WHERE id=1", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(generation, 7);
    }
}
