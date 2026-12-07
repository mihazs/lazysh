//! The desktop as a second device of the relay's encrypted Web Push mode (`bound-v2`, RFC 8291).
//!
//! The desktop owns its P-256 key pair and auth secret, enrolls them with the relay's add-device
//! capability, reads the encrypted events from the user's own ntfy topic (UnifiedPush) and opens
//! them. Only a closed schema-v2 envelope for this device and generation, issued inside the relay's
//! 300-second window and not seen before, counts; nothing of its content (alias included) is kept.
use crate::{
    ntfy,
    remote::{public_alias, PollError, Poller},
    Kind,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use reqwest::{Client, Url};
use serde::{Deserialize, Deserializer, Serialize};
use std::{collections::HashMap, time::Duration};
use uuid::Uuid;
use web_push_native::{
    p256::{self, elliptic_curve::sec1::ToEncodedPoint},
    Auth,
};
use zeroize::Zeroizing;

/// The relay's clear and wire limits.
const MAX_CLEAR: usize = 2048;
const MAX_WIRE: usize = 4096;
const MAX_WINDOW: i64 = 300;
/// A clock this far ahead of the server is still accepted, as for the other desktop receivers.
const FUTURE_SECONDS: i64 = 60;
/// Live receipt ids remembered; a full cache refuses new events rather than forgetting one.
const REPLAY_CAPACITY: usize = 128;
const RESPONSE_LIMIT: usize = 4096;

/// This device's own subscription key material. It never leaves the credential store except to
/// register the public key and auth secret with the relay.
pub struct DeviceKeys {
    secret: p256::SecretKey,
    auth: Zeroizing<[u8; 16]>,
}
impl DeviceKeys {
    pub fn generate() -> Self {
        loop {
            let bytes = Zeroizing::new(rand::random::<[u8; 32]>());
            if let Ok(secret) = p256::SecretKey::from_slice(&*bytes) {
                return Self {
                    secret,
                    auth: Zeroizing::new(rand::random()),
                };
            }
        }
    }
    /// The uncompressed public key, unpadded base64url, as the UnifiedPush connector registers it.
    pub fn public_key(&self) -> String {
        URL_SAFE_NO_PAD.encode(self.secret.public_key().to_encoded_point(false).as_bytes())
    }
    fn auth_secret(&self) -> Zeroizing<String> {
        Zeroizing::new(URL_SAFE_NO_PAD.encode(*self.auth))
    }
    /// The private half for the credential store: secret scalar then auth secret, base64url.
    pub fn export(&self) -> Zeroizing<String> {
        let mut bytes = Zeroizing::new(self.secret.to_bytes().to_vec());
        bytes.extend_from_slice(&*self.auth);
        Zeroizing::new(URL_SAFE_NO_PAD.encode(&*bytes))
    }
    pub fn import(value: &str) -> Option<Self> {
        let bytes = Zeroizing::new(URL_SAFE_NO_PAD.decode(value).ok()?);
        let (secret, auth) = bytes.split_at_checked(32)?;
        Some(Self {
            secret: p256::SecretKey::from_slice(secret).ok()?,
            auth: Zeroizing::new(auth.try_into().ok()?),
        })
    }
    fn decrypt(&self, wire: &[u8]) -> Result<Zeroizing<Vec<u8>>, Reject> {
        if wire.len() > MAX_WIRE {
            return Err(Reject::Malformed);
        }
        let clear = web_push_native::decrypt(wire.to_vec(), &self.secret, &Auth::from(*self.auth))
            .map_err(|_| Reject::Undecryptable)?;
        let clear = Zeroizing::new(clear);
        if clear.len() > MAX_CLEAR {
            return Err(Reject::Malformed);
        }
        Ok(clear)
    }
}

/// The relay's identity of this device: its slot and the confirmed enrollment generation.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Binding {
    pub device_id: Uuid,
    pub generation: i64,
}

/// Why an encrypted payload was not accepted as a new event; never any of its content.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reject {
    Undecryptable,
    Malformed,
    WrongDevice,
    Generation,
    FutureDated,
    Expired,
    Replayed,
    Capacity,
}

/// The one thing an accepted event tells the desktop: it is new, and which finite kind it is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Opened {
    pub receipt_id: Uuid,
    pub kind: Kind,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Envelope {
    #[serde(deserialize_with = "version::<2, _>")]
    schema_version: u8,
    device_id: Uuid,
    generation: i64,
    receipt_id: Uuid,
    event_id: Uuid,
    kind: Kind,
    alias: String,
    issued_at: i64,
    expires_at: i64,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ChallengeEnvelope {
    #[serde(deserialize_with = "version::<1, _>")]
    schema_version: u8,
    kind: String,
    device_id: Uuid,
    generation: i64,
    challenge_id: Uuid,
    nonce: String,
}
fn version<'de, const V: u8, D: Deserializer<'de>>(d: D) -> Result<u8, D::Error> {
    if u8::deserialize(d)? == V {
        Ok(V)
    } else {
        Err(serde::de::Error::custom("unsupported schema"))
    }
}

/// Opens the payloads addressed to one enrolled device and remembers the receipts it accepted.
pub struct Receiver {
    keys: DeviceKeys,
    binding: Binding,
    /// Accepted receipt id to its absolute expiry; only unexpired ids are kept.
    seen: HashMap<Uuid, i64>,
}
impl Receiver {
    pub fn new(keys: DeviceKeys, binding: Binding) -> Self {
        Self {
            keys,
            binding,
            seen: HashMap::new(),
        }
    }
    /// Judges one encrypted event against `now` (Unix seconds on the server's clock).
    pub fn open(&mut self, wire: &[u8], now: i64) -> Result<Opened, Reject> {
        let clear = self.keys.decrypt(wire)?;
        let event: Envelope = serde_json::from_slice(&clear).map_err(|_| Reject::Malformed)?;
        let _ = (event.schema_version, event.event_id);
        if event.device_id != self.binding.device_id {
            return Err(Reject::WrongDevice);
        }
        if event.generation != self.binding.generation {
            return Err(Reject::Generation);
        }
        if !public_alias(&event.alias)
            || event.expires_at <= event.issued_at
            || event.expires_at - event.issued_at > MAX_WINDOW
        {
            return Err(Reject::Malformed);
        }
        if event.issued_at > now.saturating_add(FUTURE_SECONDS) {
            return Err(Reject::FutureDated);
        }
        if event.expires_at <= now {
            return Err(Reject::Expired);
        }
        self.seen.retain(|_, expires| *expires > now);
        if self.seen.contains_key(&event.receipt_id) {
            return Err(Reject::Replayed);
        }
        if self.seen.len() >= REPLAY_CAPACITY {
            return Err(Reject::Capacity);
        }
        self.seen.insert(event.receipt_id, event.expires_at);
        Ok(Opened {
            receipt_id: event.receipt_id,
            kind: event.kind,
        })
    }
    /// The enrollment challenge for this device: its id and the nonce that confirms it.
    fn open_challenge(&self, wire: &[u8]) -> Option<(Uuid, Zeroizing<String>)> {
        let clear = self.keys.decrypt(wire).ok()?;
        let challenge: ChallengeEnvelope = serde_json::from_slice(&clear).ok()?;
        let _ = challenge.schema_version;
        (challenge.kind == "challenge"
            && challenge.device_id == self.binding.device_id
            && challenge.generation == self.binding.generation)
            .then(|| (challenge.challenge_id, Zeroizing::new(challenge.nonce)))
    }
}

/// Polls the user's own ntfy topic and reports how many new needs-attention events arrived for
/// this device. Payloads it cannot open are skipped; they carry nothing the desktop may show.
pub struct Reader {
    topic: ntfy::Reader,
    receiver: Receiver,
}
impl Reader {
    pub fn new(topic: ntfy::Reader, receiver: Receiver) -> Self {
        Self { topic, receiver }
    }
}
impl Poller for Reader {
    async fn poll_new(&mut self) -> Result<usize, PollError> {
        let (payloads, now) = self.topic.poll_payloads().await?;
        let now = now.timestamp();
        Ok(payloads
            .iter()
            .filter_map(|wire| self.receiver.open(wire, now).ok())
            .filter(|event| event.kind == Kind::NeedsAttention)
            .count())
    }
}

/// Finite enrollment failure classes; never the relay's text, URL or a credential.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EnrollError {
    /// The capability or credential was refused (expired, already used or revoked).
    Unauthorized,
    /// The relay refused the request as conflicting with its stored enrollment.
    Conflict,
    /// The request or the relay's answer was not what the protocol allows.
    Invalid,
    Unreachable,
    /// The encrypted challenge did not arrive on the topic in time.
    NoChallenge,
}
impl EnrollError {
    pub fn code(self) -> &'static str {
        match self {
            Self::Unauthorized => "unauthorized",
            Self::Conflict => "conflict",
            Self::Invalid => "invalid",
            Self::Unreachable => "unreachable",
            Self::NoChallenge => "no_challenge",
        }
    }
}

/// A confirmed enrollment: what the desktop keeps next to its [`DeviceKeys`].
pub struct Enrolled {
    pub binding: Binding,
    /// The device bearer for later revocation.
    pub credential: Zeroizing<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Bootstrapped {
    device_id: Uuid,
    generation: i64,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Subscribed {
    challenge_id: Uuid,
}

fn relay_url(origin: &str, path: &str) -> Result<Url, EnrollError> {
    crate::https(origin)
        .and_then(|url| {
            Url::parse(&format!("{}{path}", url.as_str().trim_end_matches('/')))
                .map_err(|_| String::new())
        })
        .map_err(|_| EnrollError::Invalid)
}
async fn post<T: serde::de::DeserializeOwned>(
    client: &Client,
    url: Url,
    bearer: &str,
    body: &serde_json::Value,
) -> Result<T, EnrollError> {
    let mut response = client
        .post(url)
        .bearer_auth(bearer)
        .json(body)
        .send()
        .await
        .map_err(|_| EnrollError::Unreachable)?;
    match response.status().as_u16() {
        200 => {}
        401 | 403 => return Err(EnrollError::Unauthorized),
        409 => return Err(EnrollError::Conflict),
        400 | 404 => return Err(EnrollError::Invalid),
        _ => return Err(EnrollError::Unreachable),
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| EnrollError::Unreachable)?
    {
        if bytes.len() + chunk.len() > RESPONSE_LIMIT {
            return Err(EnrollError::Invalid);
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| EnrollError::Invalid)
}

/// Enrolls this desktop in the relay's second device slot with the add-device `capability`: installs a fresh
/// device credential, subscribes `endpoint` (a [`ntfy::up_endpoint`]) with `keys`, reads the encrypted challenge
/// from `topic` within `wait` and confirms it. A failure after the capability was consumed revokes the half-made
/// slot, best effort, so nothing stays pending.
pub async fn enroll(
    client: &Client,
    relay: &str,
    capability: &str,
    endpoint: &str,
    keys: DeviceKeys,
    mut topic: ntfy::Reader,
    wait: Duration,
) -> Result<(Enrolled, Receiver), EnrollError> {
    let credential = crate::secret();
    // The first poll is only a baseline: it checks the topic is readable before the challenge is sent.
    topic
        .poll_payloads()
        .await
        .map_err(|_| EnrollError::Unreachable)?;
    let bootstrapped: Bootstrapped = post(
        client,
        relay_url(relay, "/v1/push/bootstrap")?,
        capability,
        &serde_json::json!({"requestId":Uuid::new_v4(),"credential":credential.as_str()}),
    )
    .await?;
    let binding = Binding {
        device_id: bootstrapped.device_id,
        generation: bootstrapped.generation,
    };
    let receiver = Receiver::new(keys, binding);
    let confirmed = async {
        let subscribed: Subscribed = post(
            client,
            relay_url(relay, "/v1/push/subscription")?,
            &credential,
            &serde_json::json!({"requestId":Uuid::new_v4(),"endpoint":endpoint,
                "p256dh":receiver.keys.public_key(),"auth":receiver.keys.auth_secret().as_str()}),
        )
        .await?;
        let nonce = tokio::time::timeout(wait, async {
            loop {
                let (payloads, _) = topic
                    .poll_payloads()
                    .await
                    .map_err(|_| EnrollError::Unreachable)?;
                let found = payloads.iter().find_map(|wire| {
                    receiver
                        .open_challenge(wire)
                        .filter(|(id, _)| *id == subscribed.challenge_id)
                });
                if let Some((_, nonce)) = found {
                    return Ok::<_, EnrollError>(nonce);
                }
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
        })
        .await
        .map_err(|_| EnrollError::NoChallenge)??;
        post::<serde_json::Value>(
            client,
            relay_url(relay, "/v1/push/confirm")?,
            &credential,
            &serde_json::json!({"challengeId":subscribed.challenge_id,"nonce":nonce.as_str()}),
        )
        .await
    }
    .await;
    if let Err(error) = confirmed {
        let _ = revoke(client, relay, &credential).await;
        return Err(error);
    }
    Ok((
        Enrolled {
            binding,
            credential,
        },
        receiver,
    ))
}

/// Removes this device's subscription from the relay and cancels its pending deliveries. Idempotent.
pub async fn revoke(client: &Client, relay: &str, credential: &str) -> Result<(), EnrollError> {
    post::<serde_json::Value>(
        client,
        relay_url(relay, "/v1/push/revoke")?,
        credential,
        &serde_json::Value::Null,
    )
    .await
    .map(drop)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::remote::testing::serve;
    use axum::http::StatusCode;
    use base64::engine::general_purpose::STANDARD;

    /// 2026-11-14 12:00:00 GMT, the `Date` the stand-in ntfy server sends.
    const NOW: i64 = 1_794_657_600;

    fn binding() -> Binding {
        Binding {
            device_id: Uuid::new_v4(),
            generation: 3,
        }
    }
    fn seal(keys: &DeviceKeys, clear: &serde_json::Value) -> Vec<u8> {
        web_push_native::encrypt(
            serde_json::to_vec(clear).unwrap(),
            &keys.secret.public_key(),
            &Auth::from(*keys.auth),
        )
        .unwrap()
    }
    fn envelope(binding: Binding, issued: i64) -> serde_json::Value {
        serde_json::json!({"schemaVersion":2,"deviceId":binding.device_id,"generation":binding.generation,
            "receiptId":Uuid::new_v4(),"eventId":Uuid::new_v4(),"kind":"needs_attention","alias":"public alias",
            "issuedAt":issued,"expiresAt":issued + 300})
    }
    fn receiver() -> (DeviceKeys, Receiver, Binding) {
        let (keys, binding) = (DeviceKeys::generate(), binding());
        let copy = DeviceKeys::import(&keys.export()).unwrap();
        (keys, Receiver::new(copy, binding), binding)
    }

    #[test]
    fn opens_the_rfc_8291_example_message_with_its_published_keys() {
        // RFC 8291 appendix A: the user agent's private key, auth secret and the encrypted example.
        let [private, auth] = [
            "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94",
            "BTBZMqHH6r4Tts7J_aSIgg",
        ]
        .map(|part| URL_SAFE_NO_PAD.decode(part).unwrap());
        let keys = DeviceKeys::import(&URL_SAFE_NO_PAD.encode([private, auth].concat())).unwrap();
        assert_eq!(
            keys.public_key(),
            "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4"
        );
        let wire = URL_SAFE_NO_PAD
            .decode("DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN")
            .unwrap();
        assert_eq!(
            keys.decrypt(&wire).unwrap().as_slice(),
            b"When I grow up, I want to be a watermelon"
        );
    }

    #[test]
    fn exported_keys_import_unchanged_and_malformed_ones_do_not() {
        let keys = DeviceKeys::generate();
        let copy = DeviceKeys::import(&keys.export()).unwrap();
        assert_eq!(copy.public_key(), keys.public_key());
        assert_eq!(*copy.auth, *keys.auth);
        assert!(DeviceKeys::import("").is_none());
        assert!(DeviceKeys::import(&URL_SAFE_NO_PAD.encode([0u8; 48])).is_none());
        assert!(DeviceKeys::import(&URL_SAFE_NO_PAD.encode([1u8; 47])).is_none());
    }

    #[test]
    fn accepts_one_event_for_this_device_and_never_a_replay() {
        let (keys, mut receiver, binding) = receiver();
        let event = envelope(binding, NOW - 5);
        let wire = seal(&keys, &event);
        let opened = receiver.open(&wire, NOW).unwrap();
        assert_eq!(opened.kind, Kind::NeedsAttention);
        assert_eq!(opened.receipt_id.to_string(), event["receiptId"]);
        assert_eq!(receiver.open(&wire, NOW), Err(Reject::Replayed));
        // The relay retries a receipt as a new encrypted request: the receipt id is what repeats.
        assert_eq!(
            receiver.open(&seal(&keys, &event), NOW + 1),
            Err(Reject::Replayed)
        );
    }

    #[test]
    fn rejects_other_devices_stale_generations_and_the_wrong_time_window() {
        let (keys, mut receiver, binding) = receiver();
        let mut check = |change: &dyn Fn(&mut serde_json::Value), now: i64| {
            let mut event = envelope(binding, NOW);
            change(&mut event);
            receiver.open(&seal(&keys, &event), now).unwrap_err()
        };
        assert_eq!(
            check(&|e| e["deviceId"] = Uuid::new_v4().to_string().into(), NOW),
            Reject::WrongDevice
        );
        assert_eq!(
            check(&|e| e["generation"] = 2.into(), NOW),
            Reject::Generation
        );
        assert_eq!(
            check(&|e| e["generation"] = 4.into(), NOW),
            Reject::Generation
        );
        assert_eq!(check(&|_| {}, NOW + 300), Reject::Expired);
        assert_eq!(check(&|_| {}, NOW - 61), Reject::FutureDated);
        assert_eq!(
            check(&|e| e["expiresAt"] = (NOW + 301).into(), NOW),
            Reject::Malformed
        );
        assert_eq!(
            check(&|e| e["expiresAt"] = NOW.into(), NOW),
            Reject::Malformed
        );
        assert_eq!(
            check(&|e| e["alias"] = "line\nbreak".into(), NOW),
            Reject::Malformed
        );
        assert_eq!(
            check(&|e| e["prompt"] = "must not be here".into(), NOW),
            Reject::Malformed
        );
        assert_eq!(
            check(&|e| e["schemaVersion"] = 3.into(), NOW),
            Reject::Malformed
        );
        assert_eq!(
            check(&|e| e["kind"] = "deploy".into(), NOW),
            Reject::Malformed
        );
        // The same event is fine inside the window and with a clock a little behind the relay's.
        assert!(check_ok(&keys, &mut receiver, binding, NOW - 60));
    }
    fn check_ok(keys: &DeviceKeys, receiver: &mut Receiver, binding: Binding, now: i64) -> bool {
        receiver
            .open(&seal(keys, &envelope(binding, NOW)), now)
            .is_ok()
    }

    #[test]
    fn rejects_what_another_key_sealed_and_anything_over_the_relays_limits() {
        let (keys, mut receiver, binding) = receiver();
        let stranger = DeviceKeys::generate();
        assert_eq!(
            receiver.open(&seal(&stranger, &envelope(binding, NOW)), NOW),
            Err(Reject::Undecryptable)
        );
        assert_eq!(
            receiver.open(b"not encrypted", NOW),
            Err(Reject::Undecryptable)
        );
        assert_eq!(receiver.open(&[0; 4097], NOW), Err(Reject::Malformed));
        let mut padded = envelope(binding, NOW);
        padded["alias"] = "a".repeat(2048).into();
        assert_eq!(
            receiver.open(&seal(&keys, &padded), NOW),
            Err(Reject::Malformed)
        );
    }

    #[test]
    fn a_full_replay_cache_refuses_new_events_until_old_ones_expire() {
        let (keys, mut receiver, binding) = receiver();
        for _ in 0..REPLAY_CAPACITY {
            assert!(check_ok(&keys, &mut receiver, binding, NOW));
        }
        assert!(!check_ok(&keys, &mut receiver, binding, NOW));
        assert!(!check_ok(&keys, &mut receiver, binding, NOW + 299));
        let later = seal(&keys, &envelope(binding, NOW + 300));
        assert!(receiver.open(&later, NOW + 300).is_ok());
    }

    fn line(id: &str, wire: &[u8], age: i64) -> String {
        serde_json::json!({"id":id,"time":NOW - age,"event":"message","topic":"upalerts","message":STANDARD.encode(wire),"encoding":"base64"}).to_string()
    }

    #[tokio::test]
    async fn the_reader_counts_only_new_needs_attention_events_that_open_for_this_device() {
        let (keys, receiver, binding) = receiver();
        let mut working = envelope(binding, NOW - 5);
        working["kind"] = "working".into();
        let attention = seal(&keys, &envelope(binding, NOW - 4));
        let stream = |lines: &[String]| lines.join("\n");
        let history = line("h", &seal(&keys, &envelope(binding, NOW - 100)), 100);
        let first = [
            history.clone(),
            line("w", &seal(&keys, &working), 5),
            line("a", &attention, 4),
            line(
                "x",
                &seal(&DeviceKeys::generate(), &envelope(binding, NOW)),
                3,
            ),
            line("t", b"plain text", 3),
        ];
        let (url, _) = serve(
            "/upalerts/json",
            StatusCode::OK,
            vec![
                stream(std::slice::from_ref(&history)),
                stream(&first),
                // The same ids again, and the same receipt under a new ntfy id.
                stream(&[first.as_slice(), &[line("again", &attention, 2)]].concat()),
            ],
            Some("Sat, 14 Nov 2026 12:00:00 GMT"),
        )
        .await;
        let topic = ntfy::Reader::at(reqwest::Client::new(), url, "upalerts", "").unwrap();
        let mut reader = Reader::new(topic, receiver);
        assert_eq!(reader.poll_new().await, Ok(0), "history is only a baseline");
        assert_eq!(reader.poll_new().await, Ok(1));
        assert_eq!(reader.poll_new().await, Ok(0));
    }
}
