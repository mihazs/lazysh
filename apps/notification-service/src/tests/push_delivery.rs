use super::*;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use rusqlite::params;
use std::os::unix::fs::PermissionsExt;
use web_push_native::p256::{self, elliptic_curve::sec1::ToEncodedPoint};
const ENROLLMENT: &str = "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd";
const DEVICE: &str = "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";

pub(super) struct Fixture {
    pub(super) _directory: tempfile::TempDir,
    pub(super) sink: support::Server,
    pub(super) service: Service,
    received: tokio::sync::mpsc::Receiver<(String, Vec<u8>)>,
    key: p256::SecretKey,
    worker: Option<JoinHandle<Result<(), ApiError>>>,
}
impl Fixture {
    async fn new() -> Self {
        Self::with_format(push::EventFormat::Legacy).await
    }
    pub(super) async fn with_format(format: push::EventFormat) -> Self {
        let (sender, received) = tokio::sync::mpsc::channel(16);
        let router = Router::new()
            .route(
                "/up/{slot}",
                post(
                    move |uri: axum::http::Uri, headers: HeaderMap, body: axum::body::Bytes| {
                        let sender = sender.clone();
                        async move {
                            assert_eq!(headers["Content-Encoding"], "aes128gcm");
                            let ttl = headers["TTL"].to_str().unwrap().parse::<u32>().unwrap();
                            match format {
                                push::EventFormat::Legacy => assert_eq!(ttl, 300),
                                push::EventFormat::BoundV2 | push::EventFormat::BoundV3 => {
                                    assert!((1..=300).contains(&ttl))
                                }
                            }
                            assert!(headers["Authorization"]
                                .to_str()
                                .unwrap()
                                .starts_with("vapid t="));
                            assert!(body.len() <= push::MAX_WIRE_BYTES);
                            let redirect = uri.path() == "/up/redirect";
                            sender.send((uri.to_string(), body.to_vec())).await.unwrap();
                            if redirect {
                                (
                                    StatusCode::TEMPORARY_REDIRECT,
                                    [(header::LOCATION, "/up/unexpected")],
                                )
                                    .into_response()
                            } else {
                                StatusCode::CREATED.into_response()
                            }
                        }
                    },
                ),
            )
            .layer(DefaultBodyLimit::max(push::MAX_WIRE_BYTES));
        let sink = support::Server::new(router).await;
        let config = push::PushConfig::generate_with_event_format(
            sink.origin.clone(),
            vec!["127.0.0.1".parse().unwrap()],
            "mailto:test@example.invalid".into(),
            format,
        )
        .unwrap()
        .with_test_root(reqwest::Certificate::from_pem(sink.pem.as_bytes()).unwrap());
        let directory = tempfile::tempdir().unwrap();
        std::fs::set_permissions(directory.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
        let service =
            Service::open(Config::web_push(directory.path().join("state"), ADMIN, config).unwrap())
                .unwrap();
        Self {
            _directory: directory,
            sink,
            service,
            received,
            key: p256::SecretKey::from_slice(&[7; 32]).unwrap(),
            worker: None,
        }
    }
    async fn revoke_device(&self, credential: &str) {
        assert_eq!(
            self.post("/v1/push/revoke", credential, serde_json::Value::Null)
                .await
                .0,
            StatusCode::OK
        );
    }
    async fn status(&self) -> Status {
        self.service.db(|store| store.status()).await.unwrap()
    }
    async fn claim(&self) -> store::Job {
        self.service
            .db(|store| Ok(store.claim()?.unwrap()))
            .await
            .unwrap()
    }
    pub(super) fn start_worker(&mut self) -> watch::Sender<bool> {
        let (stop, receiver) = watch::channel(false);
        let service = self.service.clone();
        self.worker = Some(tokio::spawn(async move { service.worker(receiver).await }));
        stop
    }
    pub(super) fn take_received(&mut self) -> tokio::sync::mpsc::Receiver<(String, Vec<u8>)> {
        std::mem::replace(&mut self.received, tokio::sync::mpsc::channel(1).1)
    }
    pub(super) fn reopen(mut self) -> (tempfile::TempDir, Service) {
        let directory = std::mem::replace(&mut self._directory, tempfile::tempdir().unwrap());
        let config_path = directory.path().join("push.json");
        self.service
            .0
            .config
            .push()
            .unwrap()
            .write(&config_path)
            .unwrap();
        let certificate = self.sink.pem.clone();
        drop(self);
        let config = push::PushConfig::read(&config_path)
            .unwrap()
            .with_test_root(reqwest::Certificate::from_pem(certificate.as_bytes()).unwrap());
        let service =
            Service::open(Config::web_push(directory.path().join("state"), ADMIN, config).unwrap())
                .unwrap();
        (directory, service)
    }
    async fn post(
        &self,
        path: &str,
        token: &str,
        body: serde_json::Value,
    ) -> (StatusCode, serde_json::Value) {
        call(&self.service, "POST", path, token, body).await
    }
    fn subscription(&self, slot: &str, request: Uuid) -> serde_json::Value {
        serde_json::json!({"requestId":request,"endpoint":format!("{}/up/{slot}?cap=A%2fB",self.sink.origin),"p256dh":URL_SAFE_NO_PAD.encode(self.key.public_key().to_encoded_point(false).as_bytes()),"auth":URL_SAFE_NO_PAD.encode([9;16])})
    }
    async fn bootstrap(&self) -> serde_json::Value {
        assert_eq!(
            self.post(
                "/v1/admin/push/enrollment",
                ADMIN,
                serde_json::json!({"capability":ENROLLMENT})
            )
            .await
            .0,
            StatusCode::OK
        );
        let (code, body) = self
            .post(
                "/v1/push/bootstrap",
                ENROLLMENT,
                serde_json::json!({"requestId":Uuid::new_v4(),"credential":DEVICE}),
            )
            .await;
        assert_eq!(code, StatusCode::OK);
        body
    }
    pub(super) fn decrypt(&self, wire: Vec<u8>) -> serde_json::Value {
        let plaintext =
            web_push_native::decrypt(wire, &self.key, &web_push_native::Auth::from([9; 16]))
                .unwrap();
        serde_json::from_slice(&plaintext).unwrap()
    }
    pub(super) async fn message(&mut self) -> (String, serde_json::Value) {
        let (path, wire) = tokio::time::timeout(Duration::from_secs(3), self.received.recv())
            .await
            .unwrap()
            .unwrap();
        (path, self.decrypt(wire))
    }
    async fn confirm(&self, challenge: &serde_json::Value) {
        assert_eq!(self.post("/v1/push/confirm",DEVICE,serde_json::json!({"challengeId":challenge["challengeId"],"nonce":challenge["nonce"]})).await.0,StatusCode::OK);
    }
    pub(super) async fn rotate(&mut self, slot: &str) {
        assert_eq!(
            self.post(
                "/v1/push/subscription",
                DEVICE,
                self.subscription(slot, Uuid::new_v4())
            )
            .await
            .0,
            StatusCode::OK
        );
        let (_, challenge) = self.message().await;
        assert_eq!(challenge["schemaVersion"], 1);
        self.confirm(&challenge).await;
    }
    pub(super) async fn revoke(&self) {
        assert_eq!(
            self.post("/v1/push/revoke", DEVICE, serde_json::Value::Null)
                .await
                .0,
            StatusCode::OK
        );
        assert!(self
            .service
            .db(|store| store.claim())
            .await
            .unwrap()
            .is_none());
    }
    pub(super) async fn activate(&mut self) -> serde_json::Value {
        let bootstrap = self.bootstrap().await;
        let (code, response) = self
            .post(
                "/v1/push/subscription",
                DEVICE,
                self.subscription("first", Uuid::new_v4()),
            )
            .await;
        assert_eq!(code, StatusCode::OK);
        assert_eq!(response["pushServiceAccepted"], true);
        let (_, challenge) = self.message().await;
        self.confirm(&challenge).await;
        enable(&self.service).await;
        bootstrap
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        if let Some(worker) = self.worker.take() {
            worker.abort();
        }
    }
}

const SECOND_ENROLLMENT: &str = "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff";
const SECOND_DEVICE: &str = "abababababababababababababababababababababababababababababababab";

async fn activate_second(fixture: &mut Fixture) -> (serde_json::Value, p256::SecretKey, [u8; 16]) {
    let second_key = p256::SecretKey::from_slice(&[8; 32]).unwrap();
    let second_auth = [10; 16];
    let (status, _) = fixture
        .post(
            "/v1/admin/push/add-device",
            ADMIN,
            serde_json::json!({"capability": SECOND_ENROLLMENT}),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let (status, second) = fixture
        .post(
            "/v1/push/bootstrap",
            SECOND_ENROLLMENT,
            serde_json::json!({"requestId":Uuid::new_v4(),"credential":SECOND_DEVICE}),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let subscription = serde_json::json!({"requestId":Uuid::new_v4(),
        "endpoint":format!("{}/up/second?cap=A%2fB", fixture.sink.origin),
        "p256dh":URL_SAFE_NO_PAD.encode(second_key.public_key().to_encoded_point(false).as_bytes()),
        "auth":URL_SAFE_NO_PAD.encode(second_auth)});
    assert_eq!(
        fixture
            .post("/v1/push/subscription", SECOND_DEVICE, subscription)
            .await
            .0,
        StatusCode::OK
    );
    let (_, challenge_wire) = fixture.received.recv().await.unwrap();
    let challenge: serde_json::Value = serde_json::from_slice(
        &web_push_native::decrypt(
            challenge_wire,
            &second_key,
            &web_push_native::Auth::from(second_auth),
        )
        .unwrap(),
    )
    .unwrap();
    assert_eq!(fixture.post("/v1/push/confirm", SECOND_DEVICE,
        serde_json::json!({"challengeId":challenge["challengeId"],"nonce":challenge["nonce"]})).await.0, StatusCode::OK);
    (second, second_key, second_auth)
}

#[tokio::test]
async fn a_second_device_receives_events_and_its_revocation_preserves_the_first() {
    for format in [push::EventFormat::BoundV2, push::EventFormat::BoundV3] {
        exercise_two_devices(format).await;
    }
}

async fn exercise_two_devices(format: push::EventFormat) {
    let mut fixture = Fixture::with_format(format).await;
    let first = fixture.activate().await;
    let (second, second_key, second_auth) = activate_second(&mut fixture).await;
    assert_ne!(first["deviceId"], second["deviceId"]);
    source(&fixture.service, SOURCE, "two-devices").await;
    let stop = fixture.start_worker();
    let receipt = enqueue(&fixture.service, SOURCE, &event()).await;
    let mut paths = Vec::new();
    for _ in 0..2 {
        let (path, wire) = tokio::time::timeout(Duration::from_secs(3), fixture.received.recv())
            .await
            .unwrap()
            .unwrap();
        let (key, auth, expected_id) = if path.contains("/up/second?") {
            (&second_key, second_auth, &second["deviceId"])
        } else {
            (&fixture.key, [9; 16], &first["deviceId"])
        };
        let payload: serde_json::Value = serde_json::from_slice(
            &web_push_native::decrypt(wire, key, &web_push_native::Auth::from(auth)).unwrap(),
        )
        .unwrap();
        assert_eq!(payload["deviceId"], *expected_id);
        assert_eq!(payload["receiptId"], receipt.receipt_id);
        paths.push(path);
    }
    assert!(paths.iter().any(|path| path.contains("/up/first?")));
    assert!(paths.iter().any(|path| path.contains("/up/second?")));
    assert_eq!(
        fixture
            .post("/v1/push/revoke", SECOND_DEVICE, serde_json::Value::Null)
            .await
            .0,
        StatusCode::OK
    );
    let next = enqueue(&fixture.service, SOURCE, &event()).await;
    let (path, payload) = fixture.message().await;
    assert!(path.contains("/up/first?"));
    assert_eq!(payload["receiptId"], next.receipt_id);
    assert!(
        tokio::time::timeout(Duration::from_millis(250), fixture.received.recv())
            .await
            .is_err()
    );
    stop.send_replace(true);
    fixture.worker.take().unwrap().await.unwrap().unwrap();
}

#[tokio::test]
async fn revoking_a_queued_recipient_does_not_cancel_the_other_admitted_delivery() {
    let mut fixture = Fixture::with_format(push::EventFormat::BoundV2).await;
    let first = fixture.activate().await;
    let (second, _, _) = activate_second(&mut fixture).await;
    let source_id = source(&fixture.service, SOURCE, "revocation").await;
    let before = fixture.status().await;
    let receipt = enqueue(&fixture.service, SOURCE, &event()).await;
    let job = fixture.claim().await;
    let admitted = job.push_slot.as_deref().unwrap();
    let endpoint = job.push.as_ref().unwrap().endpoint.clone();
    let revoked = if admitted == first["deviceId"].as_str().unwrap() {
        SECOND_DEVICE
    } else {
        assert_eq!(admitted, second["deviceId"].as_str().unwrap());
        DEVICE
    };
    fixture.revoke_device(revoked).await;
    let after = fixture.status().await;
    assert!(after.enabled);
    assert_eq!(after.generation, before.generation);
    let active_id = receipt.receipt_id.clone();
    let active_slot = job.push_slot.clone();
    assert!(fixture
        .service
        .db(move |store| store.job_active(&active_id, active_slot.as_deref()))
        .await
        .unwrap());
    fixture
        .service
        .db(move |store| store.finish(&job, true))
        .await
        .unwrap();
    let receipt_id = receipt.receipt_id.clone();
    assert_eq!(
        fixture
            .service
            .db(move |store| store.receipt(source_id, &receipt_id))
            .await
            .unwrap()
            .state,
        "partial"
    );
    let next = enqueue(&fixture.service, SOURCE, &event()).await;
    let job = fixture.claim().await;
    assert_eq!(job.receipt.receipt_id, next.receipt_id);
    assert_eq!(job.push.as_ref().unwrap().endpoint, endpoint);
}

#[tokio::test]
async fn revoking_the_original_device_keeps_the_second_device_enabled() {
    let mut fixture = Fixture::with_format(push::EventFormat::BoundV2).await;
    fixture.activate().await;
    let (second, _, _) = activate_second(&mut fixture).await;
    source(&fixture.service, SOURCE, "secondary-only").await;
    let before = fixture.status().await;
    fixture.revoke_device(DEVICE).await;
    let after = fixture.status().await;
    assert!(after.enabled);
    assert_eq!(after.generation, before.generation);
    let receipt = enqueue(&fixture.service, SOURCE, &event()).await;
    let job = fixture.claim().await;
    assert_eq!(job.receipt.receipt_id, receipt.receipt_id);
    assert_eq!(job.push_slot.as_deref(), second["deviceId"].as_str());
    assert!(job.push.as_ref().unwrap().endpoint.contains("/up/second?"));
}

#[tokio::test]
async fn revoking_an_admitted_recipient_does_not_retry_it_or_cancel_the_other() {
    let mut fixture = Fixture::with_format(push::EventFormat::BoundV2).await;
    let first = fixture.activate().await;
    let (second, _, _) = activate_second(&mut fixture).await;
    let source_id = source(&fixture.service, SOURCE, "in-flight-revocation").await;
    let receipt = enqueue(&fixture.service, SOURCE, &event()).await;
    let job = fixture.claim().await;
    let slot = job.push_slot.clone().unwrap();
    let (credential, surviving) = if slot == first["deviceId"].as_str().unwrap() {
        (DEVICE, second["deviceId"].as_str().unwrap())
    } else {
        assert_eq!(slot, second["deviceId"].as_str().unwrap());
        (SECOND_DEVICE, first["deviceId"].as_str().unwrap())
    };
    let surviving = surviving.to_owned();
    for _ in 0..2 {
        assert_eq!(
            fixture
                .post("/v1/push/revoke", credential, serde_json::Value::Null)
                .await
                .0,
            StatusCode::OK
        );
    }
    let id = receipt.receipt_id.clone();
    let active_slot = slot.clone();
    assert!(!fixture
        .service
        .db(move |store| store.job_active(&id, Some(&active_slot)))
        .await
        .unwrap());
    fixture
        .service
        .db(move |store| store.finish(&job, false))
        .await
        .unwrap();
    let remaining = fixture.claim().await;
    assert_eq!(remaining.push_slot.as_deref(), Some(surviving.as_str()));
    assert_ne!(remaining.push_slot.as_deref(), Some(slot.as_str()));
    fixture
        .service
        .db(move |store| store.finish(&remaining, true))
        .await
        .unwrap();
    let id = receipt.receipt_id.clone();
    let status = fixture
        .service
        .db(move |store| store.receipt(source_id, &id))
        .await
        .unwrap();
    assert_eq!(status.state, "partial");
    assert!(status.may_have_reached_destination);
}

#[tokio::test]
async fn an_interrupted_fanout_retries_the_same_recipient_and_keeps_the_other() {
    let mut fixture = Fixture::with_format(push::EventFormat::BoundV2).await;
    let first = fixture.activate().await;
    let (second, second_key, second_auth) = activate_second(&mut fixture).await;
    let source_id = source(&fixture.service, SOURCE, "restart-fanout").await;
    let receipt = enqueue(&fixture.service, SOURCE, &event()).await;
    let job = fixture.claim().await;
    let slot = job.push_slot.clone().unwrap();
    let (key, auth, remaining) = if slot == first["deviceId"].as_str().unwrap() {
        (
            fixture.key.clone(),
            [9; 16],
            second["deviceId"].as_str().unwrap().to_owned(),
        )
    } else {
        assert_eq!(slot, second["deviceId"].as_str().unwrap());
        (
            second_key,
            second_auth,
            first["deviceId"].as_str().unwrap().to_owned(),
        )
    };
    let wire = job.push.unwrap();
    let payload =
        web_push_native::decrypt(wire.body, &key, &web_push_native::Auth::from(auth)).unwrap();
    let (_directory, service) = fixture.reopen();
    let retry = service
        .db(|store| Ok(store.claim()?.unwrap()))
        .await
        .unwrap();
    assert_eq!(retry.push_slot.as_deref(), Some(slot.as_str()));
    assert_eq!(retry.attempts, 2);
    let retried = retry.push.as_ref().unwrap();
    assert_eq!(retried.endpoint, wire.endpoint);
    assert_eq!(
        web_push_native::decrypt(
            retried.body.clone(),
            &key,
            &web_push_native::Auth::from(auth)
        )
        .unwrap(),
        payload
    );
    service
        .db(move |store| store.finish(&retry, true))
        .await
        .unwrap();
    let next = service
        .db(|store| Ok(store.claim()?.unwrap()))
        .await
        .unwrap();
    assert_eq!(next.push_slot.as_deref(), Some(remaining.as_str()));
    service
        .db(move |store| store.finish(&next, true))
        .await
        .unwrap();
    let id = receipt.receipt_id;
    assert_eq!(
        service
            .db(move |store| store.receipt(source_id, &id))
            .await
            .unwrap()
            .state,
        "accepted"
    );
}

#[tokio::test]
async fn second_enrollment_rejects_untrusted_admin_and_reused_device_credentials() {
    let mut fixture = Fixture::with_format(push::EventFormat::BoundV2).await;
    fixture.activate().await;
    let capability = serde_json::json!({"capability": SECOND_ENROLLMENT});
    assert_eq!(
        fixture
            .post("/v1/admin/push/add-device", DEVICE, capability.clone())
            .await
            .0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        fixture
            .post("/v1/admin/push/add-device", ADMIN, capability)
            .await
            .0,
        StatusCode::OK
    );
    assert_eq!(
        fixture
            .post(
                "/v1/push/bootstrap",
                SECOND_ENROLLMENT,
                serde_json::json!({"requestId":Uuid::new_v4(),"credential":DEVICE})
            )
            .await
            .0,
        StatusCode::CONFLICT
    );
    let (status, _) = fixture
        .post(
            "/v1/push/bootstrap",
            SECOND_ENROLLMENT,
            serde_json::json!({"requestId":Uuid::new_v4(),"credential":SECOND_DEVICE}),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        fixture
            .post(
                "/v1/push/confirm",
                SECOND_DEVICE,
                serde_json::json!({"challengeId":Uuid::new_v4(),"nonce":SECOND_ENROLLMENT})
            )
            .await
            .0,
        StatusCode::CONFLICT
    );
    let state = fixture.status().await;
    assert!(state.enabled);
}

#[tokio::test]
async fn second_device_enrollment_is_bounded_and_rejects_reused_capabilities() {
    let mut fixture = Fixture::with_format(push::EventFormat::BoundV2).await;
    fixture.activate().await;
    activate_second(&mut fixture).await;
    let body = serde_json::json!({"capability":"cdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd"});
    assert_eq!(
        fixture
            .post("/v1/admin/push/add-device", ADMIN, body.clone())
            .await
            .0,
        StatusCode::CONFLICT
    );
    fixture.revoke_device(SECOND_DEVICE).await;
    assert_eq!(
        fixture
            .post(
                "/v1/admin/push/add-device",
                ADMIN,
                serde_json::json!({"capability":SECOND_ENROLLMENT})
            )
            .await
            .0,
        StatusCode::CONFLICT
    );
    assert_eq!(
        fixture
            .post("/v1/admin/push/add-device", ADMIN, body)
            .await
            .0,
        StatusCode::OK
    );
    assert_eq!(
        fixture
            .post(
                "/v1/push/subscription",
                SECOND_DEVICE,
                fixture.subscription("old", Uuid::new_v4())
            )
            .await
            .0,
        StatusCode::UNAUTHORIZED
    );
}

#[tokio::test]
async fn a_second_device_cannot_reuse_the_first_devices_encryption_keys() {
    let mut fixture = Fixture::with_format(push::EventFormat::BoundV2).await;
    fixture.activate().await;
    assert_eq!(
        fixture
            .post(
                "/v1/admin/push/add-device",
                ADMIN,
                serde_json::json!({"capability":SECOND_ENROLLMENT})
            )
            .await
            .0,
        StatusCode::OK
    );
    assert_eq!(
        fixture
            .post(
                "/v1/push/bootstrap",
                SECOND_ENROLLMENT,
                serde_json::json!({"requestId":Uuid::new_v4(),"credential":SECOND_DEVICE})
            )
            .await
            .0,
        StatusCode::OK
    );
    let mut same_public = fixture.subscription("same-public", Uuid::new_v4());
    same_public["auth"] = serde_json::json!(URL_SAFE_NO_PAD.encode([10; 16]));
    let mut same_auth = fixture.subscription("same-auth", Uuid::new_v4());
    let other_key = p256::SecretKey::from_slice(&[8; 32]).unwrap();
    same_auth["p256dh"] = serde_json::json!(
        URL_SAFE_NO_PAD.encode(other_key.public_key().to_encoded_point(false).as_bytes())
    );
    for subscription in [same_public, same_auth] {
        assert_eq!(
            fixture
                .post("/v1/push/subscription", SECOND_DEVICE, subscription)
                .await
                .0,
            StatusCode::CONFLICT
        );
    }
    let (first, second): (bool, bool) = fixture.service.db(|store| Ok(store.connection.query_row(
        "SELECT (SELECT active IS NOT NULL FROM push_device WHERE id=1),(SELECT candidate IS NULL FROM push_device WHERE id=2)",
        [], |r| Ok((r.get(0)?,r.get(1)?)))?)).await.unwrap();
    assert!(first && second);
}

#[tokio::test]
async fn adding_a_second_device_does_not_retarget_an_admitted_retry() {
    let mut fixture = Fixture::with_format(push::EventFormat::BoundV2).await;
    let first = fixture.activate().await;
    source(&fixture.service, SOURCE, "original-target").await;
    let receipt = enqueue(&fixture.service, SOURCE, &event()).await;
    let job = fixture.claim().await;
    assert!(job.push_slot.is_none());
    let original = job.push.as_ref().unwrap().endpoint.clone();
    fixture
        .service
        .db(move |store| store.finish(&job, false))
        .await
        .unwrap();
    let (second, _, _) = activate_second(&mut fixture).await;
    let id = receipt.receipt_id;
    let retry = fixture
        .service
        .db(move |store| {
            store
                .connection
                .execute("UPDATE events SET next=0 WHERE receipt=?1", [&id])?;
            Ok(store.claim()?.unwrap())
        })
        .await
        .unwrap();
    assert!(retry.push_slot.is_none());
    assert_eq!(retry.push.as_ref().unwrap().endpoint, original);
    fixture
        .service
        .db(move |store| store.finish(&retry, true))
        .await
        .unwrap();
    let next = enqueue(&fixture.service, SOURCE, &event()).await;
    let new_job = fixture.claim().await;
    assert_eq!(new_job.receipt.receipt_id, next.receipt_id);
    assert!([first["deviceId"].as_str(), second["deviceId"].as_str()]
        .contains(&new_job.push_slot.as_deref()));
}

#[tokio::test]
async fn revoking_a_source_stops_both_fanout_targets_after_restart() {
    let mut fixture = Fixture::with_format(push::EventFormat::BoundV2).await;
    fixture.activate().await;
    activate_second(&mut fixture).await;
    let source_id = source(&fixture.service, SOURCE, "revoked-source").await;
    let receipt = enqueue(&fixture.service, SOURCE, &event()).await;
    let job = fixture.claim().await;
    fixture
        .service
        .db(move |store| store.revoke(source_id))
        .await
        .unwrap();
    let id = receipt.receipt_id;
    let slot = job.push_slot.clone();
    assert!(!fixture
        .service
        .db(move |store| store.job_active(&id, slot.as_deref()))
        .await
        .unwrap());
    fixture
        .service
        .db(move |store| store.finish(&job, false))
        .await
        .unwrap();
    let (_directory, service) = fixture.reopen();
    assert!(service.db(|store| store.claim()).await.unwrap().is_none());
}

#[tokio::test]
async fn expiry_preserves_a_partial_receipt_when_one_device_already_accepted() {
    let mut fixture = Fixture::with_format(push::EventFormat::BoundV2).await;
    fixture.activate().await;
    activate_second(&mut fixture).await;
    let source_id = source(&fixture.service, SOURCE, "partial-expiry").await;
    let receipt = enqueue(&fixture.service, SOURCE, &event()).await;
    let job = fixture.claim().await;
    fixture
        .service
        .db(move |store| store.finish(&job, true))
        .await
        .unwrap();
    let id = receipt.receipt_id;
    fixture
        .service
        .db(move |store| {
            store
                .connection
                .execute("UPDATE events SET expires=0 WHERE receipt=?1", [&id])?;
            assert!(store.claim()?.is_none());
            assert_eq!(store.receipt(source_id, &id)?.state, "partial");
            Ok(())
        })
        .await
        .unwrap();
}

#[tokio::test]
async fn a_changed_fanout_generation_is_refused_before_retry() {
    let mut fixture = Fixture::with_format(push::EventFormat::BoundV2).await;
    fixture.activate().await;
    activate_second(&mut fixture).await;
    source(&fixture.service, SOURCE, "tampered-generation").await;
    let receipt = enqueue(&fixture.service, SOURCE, &event()).await;
    let job = fixture.claim().await;
    let slot = job.push_slot.clone().unwrap();
    fixture
        .service
        .db(move |store| store.finish(&job, false))
        .await
        .unwrap();
    let id = receipt.receipt_id;
    fixture
        .service
        .db(move |store| {
            let snapshot: String = store.connection.query_row(
                "SELECT subscription FROM event_push_target WHERE receipt=?1 AND slot=?2",
                params![id, slot],
                |r| r.get(0),
            )?;
            let mut value: serde_json::Value = serde_json::from_str(&snapshot).unwrap();
            value["generation"] = serde_json::json!(value["generation"].as_i64().unwrap() + 1);
            store.connection.execute(
                "UPDATE event_push_target SET subscription=?1,next=0 WHERE receipt=?2 AND slot=?3",
                params![value.to_string(), id, slot],
            )?;
            store.connection.execute(
                "UPDATE event_push_target SET next=?1 WHERE receipt=?2 AND slot!=?3",
                params![store::now() + 60, id, slot],
            )?;
            store
                .connection
                .execute("UPDATE events SET next=0 WHERE receipt=?1", [id])?;
            assert!(store.claim().is_err());
            Ok(())
        })
        .await
        .unwrap();
}

#[tokio::test]
async fn resetting_the_first_device_does_not_invalidate_the_second_devices_work() {
    let mut fixture = Fixture::with_format(push::EventFormat::BoundV2).await;
    let first = fixture.activate().await;
    let (second, _, _) = activate_second(&mut fixture).await;
    source(&fixture.service, SOURCE, "reset-primary").await;
    let before = fixture.status().await;
    let receipt = enqueue(&fixture.service, SOURCE, &event()).await;
    let job = fixture.claim().await;
    let first_admitted = job.push_slot.as_deref() == first["deviceId"].as_str();
    let (status, response) = fixture.post("/v1/admin/push/reset", ADMIN,
        serde_json::json!({"capability":"1212121212121212121212121212121212121212121212121212121212121212"})).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(response["enabled"], true);
    let after = fixture.status().await;
    assert_eq!(after.generation, before.generation);
    assert!(after.enabled);
    let slot = job.push_slot.clone();
    let id = receipt.receipt_id.clone();
    let active = fixture
        .service
        .db(move |store| store.job_active(&id, slot.as_deref()))
        .await
        .unwrap();
    assert_eq!(active, !first_admitted);
    fixture
        .service
        .db(move |store| store.finish(&job, !first_admitted))
        .await
        .unwrap();
    if first_admitted {
        let remaining = fixture
            .service
            .db(|store| Ok(store.claim()?.unwrap()))
            .await
            .unwrap();
        assert_eq!(remaining.push_slot.as_deref(), second["deviceId"].as_str());
        fixture
            .service
            .db(move |store| store.finish(&remaining, true))
            .await
            .unwrap();
    }
    let next = enqueue(&fixture.service, SOURCE, &event()).await;
    let remaining = fixture.claim().await;
    assert_eq!(remaining.receipt.receipt_id, next.receipt_id);
    assert_eq!(remaining.push_slot.as_deref(), second["deviceId"].as_str());
}

#[tokio::test]
async fn unconfirmed_challenge_is_redelivered_until_confirmed() {
    let mut fixture = Fixture::new().await;
    fixture.bootstrap().await;
    let subscription = fixture.subscription("first", Uuid::new_v4());
    let (status, _) = fixture
        .post("/v1/push/subscription", DEVICE, subscription)
        .await;
    assert_eq!(status, StatusCode::OK);
    // The distributor was not listening yet and drops the first copy.
    let (_, lost) = fixture.message().await;
    let (_, challenge) = fixture.message().await;
    assert_eq!(challenge, lost);
    fixture.confirm(&challenge).await;
    // Past the next scheduled copy: a confirmed challenge is not sent again.
    assert!(
        tokio::time::timeout(Duration::from_secs(6), fixture.received.recv())
            .await
            .is_err()
    );
}

#[tokio::test]
async fn encrypted_challenge_gates_delivery_and_opaque_endpoint_is_preserved() {
    let mut fixture = Fixture::new().await;
    let bootstrap = fixture.bootstrap().await;
    assert_eq!(bootstrap["confirmed"], false);
    assert_eq!(
        fixture
            .post(
                "/v1/admin/destination/enable",
                ADMIN,
                serde_json::Value::Null
            )
            .await
            .0,
        StatusCode::CONFLICT
    );
    let request = Uuid::new_v4();
    let subscription = fixture.subscription("first", request);
    let (status, response) = fixture
        .post("/v1/push/subscription", DEVICE, subscription.clone())
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        fixture.service.0.challenge_push_accepted.category(),
        "accepted"
    );
    assert!(response.get("nonce").is_none());
    assert!(response.get("endpoint").is_none());
    let (path, challenge) = fixture.message().await;
    assert_eq!(path, "/up/first?cap=A%2fB");
    assert_eq!(challenge["kind"], "challenge");
    assert_eq!(challenge["deviceId"], bootstrap["deviceId"]);
    assert_eq!(challenge["generation"], bootstrap["generation"]);
    assert_ne!(
        fixture
            .post("/v1/push/subscription", DEVICE, serde_json::Value::Null)
            .await
            .0,
        StatusCode::OK
    );
    assert_eq!(
        fixture.service.0.challenge_push_accepted.category(),
        "unknown"
    );
    assert_eq!(
        fixture
            .post("/v1/push/subscription", DEVICE, subscription)
            .await
            .0,
        StatusCode::OK
    );
    assert_eq!(
        fixture.message().await.1,
        challenge,
        "idempotent admission must reuse the encrypted challenge"
    );
    assert_eq!(
        fixture.service.0.challenge_push_accepted.category(),
        "unknown"
    );
    let wrong = serde_json::json!({"challengeId":challenge["challengeId"],"nonce":TARGET});
    assert_eq!(
        fixture.post("/v1/push/confirm", DEVICE, wrong).await.0,
        StatusCode::CONFLICT
    );
    fixture.confirm(&challenge).await;
    let source = source(&fixture.service, SOURCE, "owned-test").await;
    enable(&fixture.service).await;
    let stop = fixture.start_worker();
    let receipt = enqueue(&fixture.service, SOURCE, &event()).await;
    let (path, payload) = fixture.message().await;
    assert_eq!(path, "/up/first?cap=A%2fB");
    assert_eq!(payload["receiptId"], receipt.receipt_id);
    assert_eq!(payload["kind"], "needs_attention");
    assert_eq!(payload["alias"], "owned-test");
    tokio::time::timeout(Duration::from_secs(3), async {
        loop {
            let id = receipt.receipt_id.clone();
            if fixture
                .service
                .db(move |store| store.receipt(source, &id))
                .await
                .unwrap()
                .state
                == "accepted"
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    stop.send_replace(true);
    fixture.worker.take().unwrap().await.unwrap().unwrap();
    let (_, status) = call(
        &fixture.service,
        "GET",
        "/v1/admin/status",
        ADMIN,
        serde_json::Value::Null,
    )
    .await;
    for secret in ["endpoint", "publicVapidKey", "auth", "credential", "nonce"] {
        assert!(status.get(secret).is_none());
    }
}

#[tokio::test]
async fn rotation_cannot_redirect_already_admitted_event_and_revocation_stops_future_claims() {
    let mut fixture = Fixture::new().await;
    fixture.activate().await;
    source(&fixture.service, SOURCE, "rotation").await;
    enqueue(&fixture.service, SOURCE, &event()).await;
    let job = fixture.claim().await;
    let original = job.push.as_ref().unwrap().endpoint.clone();
    fixture
        .service
        .db(move |store| store.finish(&job, false))
        .await
        .unwrap();
    fixture.rotate("rotated").await;
    let retry = fixture
        .service
        .db(|store| {
            store.connection.execute("UPDATE events SET next=0", [])?;
            Ok(store.claim()?.unwrap())
        })
        .await
        .unwrap();
    assert_eq!(retry.push.as_ref().unwrap().endpoint, original);
    fixture
        .service
        .db(move |store| store.finish(&retry, true))
        .await
        .unwrap();
    enqueue(&fixture.service, SOURCE, &event()).await;
    let next = fixture.claim().await;
    assert!(next
        .push
        .as_ref()
        .unwrap()
        .endpoint
        .contains("/up/rotated?"));
    fixture.revoke().await;
    fixture.revoke().await;
    assert_eq!(
        fixture
            .post(
                "/v1/push/subscription",
                DEVICE,
                fixture.subscription("forbidden", Uuid::new_v4())
            )
            .await
            .0,
        StatusCode::UNAUTHORIZED
    );
}

#[tokio::test]
async fn expired_or_reused_capabilities_and_changed_keys_cannot_enroll() {
    let mut fixture = Fixture::new().await;
    fixture.activate().await;
    let mut changed = fixture.subscription("first", Uuid::new_v4());
    changed["auth"] = serde_json::json!(URL_SAFE_NO_PAD.encode([8; 16]));
    assert_eq!(
        fixture
            .post("/v1/push/subscription", DEVICE, changed)
            .await
            .0,
        StatusCode::CONFLICT
    );
    assert_eq!(
        fixture
            .post(
                "/v1/admin/push/reset",
                ADMIN,
                serde_json::json!({"capability":ENROLLMENT})
            )
            .await
            .0,
        StatusCode::CONFLICT
    );
    let fresh = crate::secret();
    assert_eq!(
        fixture
            .post(
                "/v1/admin/push/reset",
                ADMIN,
                serde_json::json!({"capability":fresh.as_str()})
            )
            .await
            .0,
        StatusCode::OK
    );
    assert_eq!(
        fixture
            .post("/v1/push/revoke", DEVICE, serde_json::Value::Null)
            .await
            .0,
        StatusCode::UNAUTHORIZED
    );
    let bootstrap = serde_json::json!({"requestId":Uuid::new_v4(),"credential":DEVICE});
    assert_eq!(
        fixture
            .post("/v1/push/bootstrap", &fresh, bootstrap.clone())
            .await
            .0,
        StatusCode::CONFLICT
    );
    fixture
        .service
        .db(|store| {
            store
                .connection
                .execute("UPDATE push_device SET enrollment_expires=0", [])?;
            Ok(())
        })
        .await
        .unwrap();
    assert_eq!(
        fixture
            .post("/v1/push/bootstrap", &fresh, bootstrap)
            .await
            .0,
        StatusCode::UNAUTHORIZED
    );
}

#[tokio::test]
async fn malformed_metadata_and_unapproved_origins_return_only_finite_errors() {
    let fixture = Fixture::new().await;
    fixture.bootstrap().await;
    let mut wrong = fixture.subscription("first", Uuid::new_v4());
    wrong["endpoint"] =
        serde_json::json!("https://unapproved.invalid/private-endpoint?secret=never-echo");
    let (status, error) = fixture.post("/v1/push/subscription", DEVICE, wrong).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(
        error,
        serde_json::json!({"error":"invalid_push_subscription"})
    );
    let (status, error) = fixture
        .post(
            "/v1/push/bootstrap",
            ENROLLMENT,
            serde_json::json!({"credential":"never-echo","requestId":"never-echo"}),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(error, serde_json::json!({"error":"invalid_push_request"}));
    assert!(fixture
        .service
        .db(|store| Ok(store.connection.query_row(
            "SELECT candidate IS NULL FROM push_device",
            [],
            |r| r.get::<_, bool>(0)
        )?))
        .await
        .unwrap());
}

#[tokio::test]
async fn private_sink_proves_tls_pin_redirect_and_persisted_origin_fail_closed() {
    let mut fixture = Fixture::new().await;
    fixture.bootstrap().await;
    let (_, reply) = fixture
        .post(
            "/v1/push/subscription",
            DEVICE,
            fixture.subscription("redirect", Uuid::new_v4()),
        )
        .await;
    assert_eq!(reply["pushServiceAccepted"], false);
    assert_eq!(
        fixture.service.0.challenge_push_accepted.category(),
        "notAccepted"
    );
    assert_eq!(fixture.message().await.0, "/up/redirect?cap=A%2fB");
    assert!(
        fixture.received.try_recv().is_err(),
        "redirect must not post to the next endpoint"
    );
    let config = push::PushConfig::generate(
        fixture.sink.origin.clone(),
        vec!["127.0.0.1".parse().unwrap()],
        "mailto:test@example.invalid".into(),
    )
    .unwrap();
    let input = fixture.subscription("first", Uuid::new_v4());
    let subscription = config
        .subscription(
            input["endpoint"].as_str().unwrap().into(),
            input["p256dh"].as_str().unwrap().into(),
            input["auth"].as_str().unwrap().into(),
        )
        .unwrap();
    let mut wire = config
        .encrypt(&subscription, b"owned-tls-probe", 300)
        .unwrap();
    assert!(
        config
            .request(&wire, &config.client().unwrap())
            .unwrap()
            .send()
            .await
            .is_err(),
        "system trust must reject the owned untrusted certificate"
    );
    let wrong_pin = push::PushConfig::generate(
        fixture.sink.origin.clone(),
        vec!["127.0.0.2".parse().unwrap()],
        "mailto:test@example.invalid".into(),
    )
    .unwrap()
    .with_test_root(reqwest::Certificate::from_pem(fixture.sink.pem.as_bytes()).unwrap());
    assert!(
        wrong_pin
            .request(&wire, &wrong_pin.client().unwrap())
            .unwrap()
            .send()
            .await
            .is_err(),
        "explicit pins must not fall back to localhost DNS"
    );
    wire.endpoint = "https://unapproved.invalid/secret".into();
    assert!(
        config.request(&wire, &config.client().unwrap()).is_err(),
        "persisted wire must be checked before networking"
    );
    assert!(fixture.received.try_recv().is_err());
}
