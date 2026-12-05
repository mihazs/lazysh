//! Private first-admission snapshots; legacy wire data remains unchanged.
use crate::{
    push::{EncryptedPush, EventFormat, PushConfig, Subscription},
    ApiError, Receipt,
};
use serde::{Deserialize, Deserializer, Serialize};
use uuid::Uuid;
use zeroize::Zeroizing;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Snapshot {
    schema_version: u8,
    subscription: Subscription,
    device_id: Uuid,
    generation: i64,
    issued_at: i64,
    expires_at: i64,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present_uuid"
    )]
    account_id: Option<Uuid>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present_uuid"
    )]
    source_id: Option<Uuid>,
}

fn present_uuid<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Option<Uuid>, D::Error> {
    Uuid::deserialize(deserializer).map(Some)
}

pub(crate) fn capture(
    config: &PushConfig,
    active: String,
    generation: i64,
    at: i64,
    event_expires: i64,
    binding: Option<(Uuid, Uuid)>,
) -> Result<String, ApiError> {
    capture_for(
        config,
        config.slot_id(),
        active,
        generation,
        at,
        event_expires,
        binding,
    )
}

pub(crate) fn capture_for(
    config: &PushConfig,
    slot: Uuid,
    active: String,
    generation: i64,
    at: i64,
    event_expires: i64,
    binding: Option<(Uuid, Uuid)>,
) -> Result<String, ApiError> {
    if config.event_format() == EventFormat::Legacy {
        return Ok(active);
    }
    let binding = if config.event_format() == EventFormat::BoundV3 {
        Some(binding.ok_or_else(ApiError::storage)?)
    } else {
        None
    };
    let snapshot = Snapshot {
        schema_version: if binding.is_some() { 3 } else { 2 },
        subscription: serde_json::from_str(&active).map_err(|_| ApiError::storage())?,
        device_id: slot,
        generation,
        issued_at: at,
        expires_at: at
            .checked_add(300)
            .ok_or_else(ApiError::storage)?
            .min(event_expires),
        account_id: binding.map(|value| value.0),
        source_id: binding.map(|value| value.1),
    };
    validate(config, slot, &snapshot)?;
    serde_json::to_string(&snapshot).map_err(|_| ApiError::storage())
}

fn validate(config: &PushConfig, slot: Uuid, snapshot: &Snapshot) -> Result<(), ApiError> {
    let bound = match config.event_format() {
        EventFormat::BoundV2 => {
            snapshot.schema_version == 2
                && snapshot.account_id.is_none()
                && snapshot.source_id.is_none()
        }
        EventFormat::BoundV3 => {
            snapshot.schema_version == 3
                && snapshot.account_id.is_some_and(|id| !id.is_nil())
                && snapshot.source_id.is_some_and(|id| !id.is_nil())
        }
        EventFormat::Legacy => false,
    };
    if !bound
        || snapshot.device_id != slot
        || snapshot.generation < 0
        || snapshot.issued_at < 0
        || snapshot.expires_at <= snapshot.issued_at
        || snapshot
            .expires_at
            .checked_sub(snapshot.issued_at)
            .is_none_or(|span| span > 300)
    {
        return Err(ApiError::storage());
    }
    Ok(())
}

pub(crate) fn encrypted(
    config: &PushConfig,
    snapshot: &str,
    receipt: &Receipt,
    at: i64,
    binding: Option<(Uuid, Uuid)>,
) -> Result<Option<EncryptedPush>, ApiError> {
    encrypted_for(
        config,
        config.slot_id(),
        None,
        snapshot,
        receipt,
        at,
        binding,
    )
}

pub(crate) fn encrypted_for(
    config: &PushConfig,
    slot: Uuid,
    generation: Option<i64>,
    snapshot: &str,
    receipt: &Receipt,
    at: i64,
    binding: Option<(Uuid, Uuid)>,
) -> Result<Option<EncryptedPush>, ApiError> {
    let (subscription, body, ttl) = match config.event_format() {
        EventFormat::Legacy => (
            serde_json::from_str(snapshot).map_err(|_| ApiError::storage())?,
            serde_json::json!({"schemaVersion":1,"receiptId":receipt.receipt_id,"eventId":receipt.event_id,"kind":receipt.kind,"alias":receipt.alias}),
            300,
        ),
        EventFormat::BoundV2 | EventFormat::BoundV3 => {
            let snapshot: Snapshot =
                serde_json::from_str(snapshot).map_err(|_| ApiError::storage())?;
            validate(config, slot, &snapshot)?;
            if generation.is_some_and(|expected| expected != snapshot.generation) {
                return Err(ApiError::storage());
            }
            if config.event_format() == EventFormat::BoundV3
                && binding != snapshot.account_id.zip(snapshot.source_id)
            {
                return Err(ApiError::storage());
            }
            if at < snapshot.issued_at {
                return Err(ApiError::storage());
            }
            if at >= snapshot.expires_at {
                return Ok(None);
            }
            let ttl = u32::try_from(snapshot.expires_at - at).map_err(|_| ApiError::storage())?;
            let mut body = serde_json::json!({"schemaVersion":snapshot.schema_version,"deviceId":snapshot.device_id,"generation":snapshot.generation,
                "receiptId":receipt.receipt_id,"eventId":receipt.event_id,"kind":receipt.kind,"alias":receipt.alias,
                "issuedAt":snapshot.issued_at,"expiresAt":snapshot.expires_at});
            if let (Some(account), Some(source)) = (snapshot.account_id, snapshot.source_id) {
                body["accountId"] = serde_json::json!(account);
                body["sourceId"] = serde_json::json!(source);
            }
            (snapshot.subscription, body, ttl)
        }
    };
    let bytes = Zeroizing::new(serde_json::to_vec(&body).map_err(|_| ApiError::storage())?);
    config
        .encrypt(&subscription, &bytes, ttl)
        .map(Some)
        .map_err(|_| ApiError::storage())
}
