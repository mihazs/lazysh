//! The desktop as the relay's second device: it enrolls through the real enrollment routes, reads the
//! encrypted events from a stand-in ntfy topic and opens them, while the phone slot keeps receiving.
use super::push_delivery::Fixture;
use super::*;
use axum::extract::State as AxumState;
use base64::{engine::general_purpose::STANDARD, Engine};
use lazysh_notification_client::{
    ntfy,
    push::{self as desktop, DeviceKeys, EnrollError, Reader as DesktopReader},
    remote::Poller,
};
use std::sync::Mutex as StdMutex;

pub(super) const DESKTOP_ENROLLMENT: &str =
    "1111111111111111111111111111111111111111111111111111111111111111";

/// What ntfy serves for a UnifiedPush topic: the pushed bytes as base64 lines of its JSON stream.
type Topic = Arc<StdMutex<Vec<String>>>;
fn stand_in(topic: &Topic, name: &'static str) -> Router {
    Router::new()
        .route(
            &format!("/{name}/json"),
            get(|AxumState(lines): AxumState<Topic>| async move {
                lines.lock().unwrap().join("\n")
            }),
        )
        .with_state(topic.clone())
}
fn publish(topic: &Topic, wire: &[u8]) {
    let mut lines = topic.lock().unwrap();
    let id = format!("m{}", lines.len());
    let time = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs();
    lines.push(
        serde_json::json!({"id":id,"time":time,"event":"message","topic":"desk",
        "message":STANDARD.encode(wire),"encoding":"base64"})
        .to_string(),
    );
}

pub(super) struct Desktop {
    client: reqwest::Client,
    relay: String,
    ntfy: String,
    endpoint: String,
    _servers: Vec<support::Server>,
}
impl Desktop {
    /// Serves the relay and the ntfy stand-in over verified TLS, and forwards what the relay pushes to the
    /// desktop's endpoint (when `deliver`) into the stand-in topic; the rest is returned for the phone.
    async fn start(
        fixture: &mut Fixture,
        deliver: bool,
    ) -> (Self, tokio::sync::mpsc::Receiver<Vec<u8>>) {
        let topic = Topic::default();
        let ntfy = support::Server::new(stand_in(&topic, "desk")).await;
        let (origin, pem) = (ntfy.origin.clone(), ntfy.pem.clone());
        let (wires, mut pushed) = tokio::sync::mpsc::channel::<Vec<u8>>(16);
        tokio::spawn(async move {
            while let Some(wire) = pushed.recv().await {
                publish(&topic, &wire);
            }
        });
        Self::attach(fixture, &origin, &pem, deliver.then_some(wires), vec![ntfy]).await
    }
    /// Serves the relay over verified TLS beside an ntfy at `ntfy` (trusted through `pem`) that the desktop
    /// reads the topic `desk` from. Whatever the relay pushes to the desktop's endpoint goes to `desktop`
    /// (when set); the rest is returned for the phone.
    pub(super) async fn attach(
        fixture: &mut Fixture,
        ntfy: &str,
        pem: &str,
        desktop: Option<tokio::sync::mpsc::Sender<Vec<u8>>>,
        mut servers: Vec<support::Server>,
    ) -> (Self, tokio::sync::mpsc::Receiver<Vec<u8>>) {
        let relay = support::Server::new(fixture.service.router()).await;
        let client = lazysh_notification_client::client_builder(Some(
            reqwest::Certificate::from_pem(relay.pem.as_bytes()).unwrap(),
        ))
        .add_root_certificate(reqwest::Certificate::from_pem(pem.as_bytes()).unwrap())
        .build()
        .unwrap();
        let (phone_sender, phone) = tokio::sync::mpsc::channel(16);
        let mut received = fixture.take_received();
        tokio::spawn(async move {
            while let Some((path, wire)) = received.recv().await {
                if !path.contains("/up/desk?") {
                    phone_sender.send(wire).await.unwrap();
                } else if let Some(desktop) = &desktop {
                    desktop.send(wire).await.unwrap();
                }
            }
        });
        let this = Self {
            client,
            relay: relay.origin.clone(),
            ntfy: ntfy.into(),
            endpoint: format!("{}/up/desk?up=1", fixture.sink.origin),
            _servers: {
                servers.push(relay);
                servers
            },
        };
        (this, phone)
    }
    pub(super) fn reader(&self) -> ntfy::Reader {
        ntfy::Reader::new(self.client.clone(), &self.ntfy, "desk", "").unwrap()
    }
    pub(super) async fn enroll(
        &self,
        capability: &str,
        keys: DeviceKeys,
        wait: Duration,
    ) -> Result<(desktop::Enrolled, desktop::Receiver), EnrollError> {
        desktop::enroll(
            &self.client,
            &self.relay,
            capability,
            &self.endpoint,
            keys,
            self.reader(),
            wait,
        )
        .await
    }
}
pub(super) async fn add_device(fixture: &Fixture, capability: &str) -> StatusCode {
    call(
        &fixture.service,
        "POST",
        "/v1/admin/push/add-device",
        ADMIN,
        serde_json::json!({"capability":capability}),
    )
    .await
    .0
}

pub(super) async fn phone_receives(
    fixture: &Fixture,
    phone: &mut tokio::sync::mpsc::Receiver<Vec<u8>>,
) -> serde_json::Value {
    let wire = tokio::time::timeout(Duration::from_secs(3), phone.recv()).await;
    fixture.decrypt(wire.unwrap().unwrap())
}

/// The desktop enrolls as the relay's second device beside the phone, then the relay's one event reaches
/// the phone slot and is shown once by the desktop. Returns what the rest of a case needs.
pub(super) async fn enrolled_and_received_once(
    fixture: &mut Fixture,
    desktop: &Desktop,
    phone: &mut tokio::sync::mpsc::Receiver<Vec<u8>>,
    phone_device: &serde_json::Value,
) -> (desktop::Enrolled, DesktopReader, watch::Sender<bool>) {
    source(&fixture.service, SOURCE, "desktop-case").await;
    assert_eq!(
        add_device(fixture, DESKTOP_ENROLLMENT).await,
        StatusCode::OK
    );
    let (enrolled, receiver) = desktop
        .enroll(
            DESKTOP_ENROLLMENT,
            DeviceKeys::generate(),
            Duration::from_secs(10),
        )
        .await
        .unwrap();
    assert_ne!(
        enrolled.binding.device_id.to_string(),
        phone_device["deviceId"]
    );
    let mut reader = DesktopReader::new(desktop.reader(), receiver);
    assert_eq!(
        reader.poll_new().await,
        Ok(0),
        "the topic's history, challenge included, is a baseline"
    );

    let stop = fixture.start_worker();
    let first = enqueue(&fixture.service, SOURCE, &event()).await;
    let phone_event = phone_receives(fixture, phone).await;
    assert_eq!(
        phone_event["receiptId"], first.receipt_id,
        "the phone slot still receives it"
    );
    let mut seen = 0;
    for _ in 0..30 {
        seen += reader.poll_new().await.unwrap();
        if seen > 0 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert_eq!(
        seen, 1,
        "one notification for the desktop's copy of the receipt"
    );
    assert_eq!(
        reader.poll_new().await,
        Ok(0),
        "a polled event is not shown twice"
    );
    (enrolled, reader, stop)
}

#[tokio::test]
async fn the_desktop_enrolls_beside_the_phone_receives_its_events_and_stops_after_revocation() {
    let mut fixture = Fixture::with_format(crate::push::EventFormat::BoundV2).await;
    let phone_device = fixture.activate().await;
    let (desktop, mut phone) = Desktop::start(&mut fixture, true).await;
    let (enrolled, mut reader, stop) =
        enrolled_and_received_once(&mut fixture, &desktop, &mut phone, &phone_device).await;

    desktop::revoke(&desktop.client, &desktop.relay, &enrolled.credential)
        .await
        .unwrap();
    let next = enqueue(&fixture.service, SOURCE, &event()).await;
    let phone_event = phone_receives(&fixture, &mut phone).await;
    assert_eq!(
        phone_event["receiptId"], next.receipt_id,
        "revoking the desktop leaves the phone working"
    );
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(
        reader.poll_new().await,
        Ok(0),
        "nothing more is pushed to the revoked desktop"
    );
    stop.send_replace(true);
}

#[tokio::test]
async fn enrollment_refuses_a_wrong_capability_and_frees_the_slot_when_the_challenge_never_arrives()
{
    let mut fixture = Fixture::with_format(crate::push::EventFormat::BoundV2).await;
    fixture.activate().await;
    let (desktop, _phone) = Desktop::start(&mut fixture, false).await;
    assert_eq!(
        add_device(&fixture, DESKTOP_ENROLLMENT).await,
        StatusCode::OK
    );
    let wrong = "2222222222222222222222222222222222222222222222222222222222222222";
    let refused = desktop
        .enroll(wrong, DeviceKeys::generate(), Duration::from_secs(1))
        .await;
    assert_eq!(refused.err(), Some(EnrollError::Unauthorized));
    let silent = desktop
        .enroll(
            DESKTOP_ENROLLMENT,
            DeviceKeys::generate(),
            Duration::from_secs(1),
        )
        .await;
    assert_eq!(silent.err(), Some(EnrollError::NoChallenge));
    // The half-made slot was revoked, so a new capability can enroll a replacement.
    assert_eq!(
        add_device(
            &fixture,
            "3333333333333333333333333333333333333333333333333333333333333333"
        )
        .await,
        StatusCode::OK
    );
}
