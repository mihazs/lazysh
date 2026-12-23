#![cfg(unix)]
#[allow(dead_code)]
#[path = "../../notification-service/tests/support/mod.rs"]
mod tls;

use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    routing::post,
    Json, Router,
};
use lazysh_notification_client::client;
use lazysh_notifications::{Config, Service};
use serde_json::{json, Value};
use std::{
    os::unix::fs::PermissionsExt,
    path::PathBuf,
    process::Stdio,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};
use tokio::{
    io::AsyncWriteExt,
    process::Command,
    sync::{Mutex, Semaphore},
};

const ADMIN: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const DESTINATION: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
#[derive(Clone)]
struct Delivery {
    bodies: Arc<Mutex<Vec<Value>>>,
    received: Arc<Semaphore>,
}
async fn destination(
    State(delivery): State<Delivery>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> StatusCode {
    assert_eq!(headers["authorization"], format!("Bearer {DESTINATION}"));
    assert_eq!(
        headers["idempotency-key"],
        body["receiptId"].as_str().unwrap()
    );
    delivery.bodies.lock().await.push(body);
    delivery.received.add_permits(1);
    StatusCode::NO_CONTENT
}
#[derive(Clone)]
struct BoundTap {
    posts: Arc<Mutex<Vec<Value>>>,
    hold_next: Arc<AtomicBool>,
    reject_posts: Arc<AtomicBool>,
    reject_host_posts: Arc<AtomicBool>,
    retry_posts: Arc<AtomicBool>,
    observed: Arc<Semaphore>,
    failed: Arc<Semaphore>,
    times: Arc<Mutex<Vec<tokio::time::Instant>>>,
    committed: Arc<Semaphore>,
    release: Arc<Semaphore>,
}
impl BoundTap {
    fn new() -> Self {
        Self {
            posts: Arc::default(),
            hold_next: Arc::new(AtomicBool::new(false)),
            reject_posts: Arc::new(AtomicBool::new(false)),
            reject_host_posts: Arc::new(AtomicBool::new(false)),
            retry_posts: Arc::new(AtomicBool::new(false)),
            observed: Arc::new(Semaphore::new(0)),
            failed: Arc::new(Semaphore::new(0)),
            times: Arc::default(),
            committed: Arc::new(Semaphore::new(0)),
            release: Arc::new(Semaphore::new(0)),
        }
    }
    async fn wait_committed(&self) {
        tokio::time::timeout(Duration::from_secs(5), self.committed.acquire())
            .await
            .unwrap()
            .unwrap()
            .forget();
    }
    async fn intercept(
        &self,
        mut request: axum::extract::Request,
        next: axum::middleware::Next,
    ) -> axum::response::Response {
        if request.uri().path() == "/v1/bound-host-events"
            && request.method() == axum::http::Method::POST
            && self.reject_host_posts.load(Ordering::SeqCst)
        {
            return axum::response::IntoResponse::into_response(StatusCode::NOT_IMPLEMENTED);
        }
        let bound = request.uri().path() == "/v1/bound-events"
            && request.method() == axum::http::Method::POST;
        if bound {
            let body = std::mem::take(request.body_mut());
            let bytes = axum::body::to_bytes(body, 4096).await.unwrap();
            self.posts
                .lock()
                .await
                .push(serde_json::from_slice(&bytes).unwrap());
            *request.body_mut() = axum::body::Body::from(bytes);
            self.times.lock().await.push(tokio::time::Instant::now());
            self.observed.add_permits(1);
        }
        if bound && self.reject_posts.load(Ordering::SeqCst) {
            return axum::response::IntoResponse::into_response(StatusCode::NOT_FOUND);
        }
        if bound && self.retry_posts.load(Ordering::SeqCst) {
            self.failed.add_permits(1);
            return axum::response::IntoResponse::into_response(StatusCode::SERVICE_UNAVAILABLE);
        }
        let response = next.run(request).await;
        if bound && self.hold_next.swap(false, Ordering::SeqCst) {
            self.committed.add_permits(1);
            let _permit = self.release.acquire().await.unwrap();
        }
        response
    }
}
struct Fixture {
    _root: tempfile::TempDir,
    _destination: tls::Server,
    relay: tls::Server,
    state: PathBuf,
    capability: PathBuf,
    ca: PathBuf,
    client: reqwest::Client,
    service: Service,
    delivery: Delivery,
    tap: BoundTap,
}
impl Fixture {
    async fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        std::fs::set_permissions(root.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
        let delivery = Delivery {
            bodies: Arc::default(),
            received: Arc::new(Semaphore::new(0)),
        };
        let destination = tls::Server::new(
            Router::new()
                .route("/sink", post(destination))
                .with_state(delivery.clone()),
        )
        .await;
        let destination_ca = root.path().join("destination.pem");
        client::write_private(&destination_ca, destination.pem.as_bytes()).unwrap();
        let service = Service::open_with_test_client(
            Config::new(
                root.path().join("relay"),
                ADMIN,
                &format!("{}/sink", destination.origin),
                DESTINATION,
            )
            .unwrap(),
            client::transport(Some(&destination_ca)).unwrap(),
        )
        .unwrap();
        let tap = BoundTap::new();
        let interception = tap.clone();
        let router = service
            .router()
            .layer(axum::middleware::from_fn(move |request, next| {
                let interception = interception.clone();
                async move { interception.intercept(request, next).await }
            }));
        let relay = tls::Server::new(router).await;
        let ca = root.path().join("relay.pem");
        client::write_private(&ca, relay.pem.as_bytes()).unwrap();
        let client = client::transport(Some(&ca)).unwrap();
        let capability = root.path().join("source envelope");
        client::create_source(&client, &relay.origin, ADMIN, "public-worker", &capability)
            .await
            .unwrap();
        let state = root.path().join("agent");
        Self {
            _root: root,
            _destination: destination,
            relay,
            state,
            capability,
            ca,
            client,
            service,
            delivery,
            tap,
        }
    }
    fn command(&self, args: &[&str]) -> Command {
        let mut command = Command::new(env!("CARGO_BIN_EXE_lazysh-agent"));
        command
            .args(args)
            .env("LAZYSH_STATE_DIR", &self.state)
            .env("LAZYSH_RELAY_AUTOSTART", "0")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        command
    }
    async fn run(&self, args: &[&str], payload: Option<Value>) -> Value {
        let mut child = self.command(args).spawn().unwrap();
        let mut input = child.stdin.take().unwrap();
        if let Some(payload) = payload {
            input
                .write_all(&serde_json::to_vec(&payload).unwrap())
                .await
                .unwrap();
        }
        drop(input);
        let output = tokio::time::timeout(Duration::from_secs(8), child.wait_with_output())
            .await
            .unwrap()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let capability = client::read_capability(&self.capability).unwrap();
        for bytes in [&output.stdout, &output.stderr] {
            let text = String::from_utf8_lossy(bytes);
            assert!(!text.contains(ADMIN));
            assert!(!text.contains(&capability.secret));
        }
        if output.stdout.is_empty() {
            Value::Null
        } else {
            serde_json::from_slice(&output.stdout).unwrap()
        }
    }
    async fn ingest(&self, state: &str) {
        self.run(&["ingest","--agent","generic"],Some(json!({"schemaVersion":1,"sessionId":"private-session","agent":"private-agent","project":"ssh://private-host/private-path","state":state,"summary":"private-prompt-transcript","paneId":"%private"}))).await;
    }
    async fn ingest_automatic(&self) {
        let child = self.spawn_automatic_ingest("private-session").await;
        assert!(child.wait_with_output().await.unwrap().status.success());
    }
    async fn spawn_automatic_ingest(&self, session: &str) -> tokio::process::Child {
        let mut command = self.command(&["ingest", "--agent", "generic"]);
        command.env_remove("LAZYSH_RELAY_AUTOSTART");
        let mut child = command.spawn().unwrap();
        let payload = json!({"schemaVersion":1,"sessionId":session,"agent":"private-agent",
            "project":"private-project","state":"needs_attention","summary":"private-prompt"});
        child
            .stdin
            .take()
            .unwrap()
            .write_all(&serde_json::to_vec(&payload).unwrap())
            .await
            .unwrap();
        child
    }
    async fn remote_enable(&self) {
        client::admin_action(
            &self.client,
            &self.relay.origin,
            ADMIN,
            "destination/enable",
        )
        .await
        .unwrap();
    }
    async fn configure(&self, revision: &str) -> Value {
        let mut command = self.command(&[
            "relay",
            "configure",
            "--expected-revision",
            revision,
            "--enable",
            "--capability-file",
        ]);
        command
            .arg(&self.capability)
            .arg("--relay-ca-file")
            .arg(&self.ca);
        child_report(command.spawn().unwrap(), 8).await
    }
    async fn configure_automatic(&self, revision: &str) -> Value {
        let mut command = self.command(&[
            "relay",
            "configure",
            "--expected-revision",
            revision,
            "--enable",
            "--capability-file",
        ]);
        command.env_remove("LAZYSH_RELAY_AUTOSTART");
        command
            .arg(&self.capability)
            .arg("--relay-ca-file")
            .arg(&self.ca);
        child_report(command.spawn().unwrap(), 8).await
    }
    async fn automatic() -> Self {
        let fixture = Self::new().await;
        fixture.remote_enable().await;
        assert_eq!(fixture.configure_automatic("0").await["revision"], 1);
        fixture
    }
    async fn held_flush(&self, args: &[&str]) -> tokio::process::Child {
        self.tap.hold_next.store(true, Ordering::SeqCst);
        let child = self.command(args).spawn().unwrap();
        self.tap.wait_committed().await;
        child
    }
    fn remote_count(&self) -> i64 {
        rusqlite::Connection::open_with_flags(
            self._root.path().join("relay/outbox.sqlite3"),
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        )
        .unwrap()
        .query_row("SELECT count(*) FROM events", [], |r| r.get(0))
        .unwrap()
    }
    async fn ready() -> Self {
        let fixture = Self::new().await;
        fixture.remote_enable().await;
        fixture.configure("0").await;
        fixture.ingest("working").await;
        fixture
    }
    async fn command_output(&self, args: &[&str]) -> std::process::Output {
        tokio::time::timeout(Duration::from_secs(8), self.command(args).output())
            .await
            .unwrap()
            .unwrap()
    }
    async fn wait_status(&self, field: &str, expected: u64) {
        self.wait_status_until(field, expected, Duration::from_secs(6))
            .await;
    }
    /// `budget` is how long the status may sit unchanged, not the total: a loaded runner sends
    /// slowly but steadily, while a sender that stopped leaves the counts frozen and fails here.
    async fn wait_status_until(&self, field: &str, expected: u64, budget: Duration) {
        // A timeout names the last status it read, so a slow runner is told apart from a count that stopped short.
        let mut last = Value::Null;
        let start = tokio::time::Instant::now();
        let mut changed = start;
        let (total, stalled) = loop {
            let status = self.status().await;
            if status[field] == expected {
                return;
            }
            let now = tokio::time::Instant::now();
            if status != last {
                last = status;
                changed = now;
            }
            if now - changed >= budget || now - start >= budget * 5 {
                break (now - start, now - changed);
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        };
        let count = |key: &str| last[key].as_u64();
        panic!(
            "`{field}` did not reach {expected} after {:?}, the status unchanged for {:?}; last={:?}, pending={:?}, recorded={:?}, blocked={:?}, unknown={:?}, capacity failures={:?}; {}",
            total, stalled, count(field), count("pending"), count("retainedRecorded"), count("retainedBlocked"),
            count("retainedUnknown"), count("capacityFailures"), self.delivery_progress()
        );
    }
    async fn sender(&self, revision: &str) -> tokio::process::Child {
        let mut child = self
            .command(&["relay", "run", "--expected-revision", revision])
            .spawn()
            .unwrap();
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                assert!(
                    child.try_wait().unwrap().is_none(),
                    "sender exited before acquiring its drain lock"
                );
                if let Ok(file) = std::fs::File::open(self.state.join("relay-publisher.lock")) {
                    if file.try_lock().is_err() {
                        break;
                    }
                    file.unlock().unwrap();
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        child
    }
    async fn delivery_worker(
        &self,
    ) -> (
        tokio::sync::oneshot::Sender<()>,
        tokio::task::JoinHandle<()>,
    ) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let (shutdown, stop) = tokio::sync::oneshot::channel();
        let service = self.service.clone();
        let worker = tokio::spawn(async move {
            lazysh_notifications::serve(listener, service, async {
                let _ = stop.await;
            })
            .await
            .unwrap()
        });
        (shutdown, worker)
    }
    async fn held_sender(&self) -> tokio::process::Child {
        self.tap.hold_next.store(true, Ordering::SeqCst);
        let child = self.sender("1").await;
        self.tap.wait_committed().await;
        child
    }
    async fn assert_two_identical_posts(&self) {
        let posts = self.tap.posts.lock().await;
        assert_eq!(posts.len(), 2);
        assert_eq!(posts[0], posts[1]);
    }
    async fn assert_two_distinct_posts(&self) {
        let posts = self.tap.posts.lock().await;
        assert_eq!(posts.len(), 2);
        assert_ne!(posts[0]["eventId"], posts[1]["eventId"]);
    }
    async fn status(&self) -> Value {
        self.run(&["relay", "status"], None).await
    }

    fn delivery_progress(&self) -> String {
        let posts = self.tap.posts.try_lock().ok().map(|posts| posts.len());
        let receipts = self
            .delivery
            .bodies
            .try_lock()
            .ok()
            .map(|bodies| bodies.len());
        format!("relay POSTs={posts:?}, destination receipts={receipts:?}")
    }

    /// `budget` is how long each next receipt may take, so a slow runner that keeps delivering passes.
    async fn delivery_within(&self, count: u32, budget: Duration) -> Result<(), String> {
        for received in 0..count {
            let permit = tokio::time::timeout(budget, self.delivery.received.acquire())
                .await
                .map_err(|_| {
                    format!(
                        "destination receipt {} of {count} not observed within {budget:?}; {}",
                        received + 1,
                        self.delivery_progress()
                    )
                })?;
            permit.unwrap().forget();
        }
        Ok(())
    }
}
async fn child_report(child: tokio::process::Child, budget: u64) -> Value {
    let output = tokio::time::timeout(Duration::from_secs(budget), child.wait_with_output())
        .await
        .unwrap()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    serde_json::from_slice(&output.stdout).unwrap()
}
async fn wait_delivery(fixture: &Fixture, count: u32) {
    fixture
        .delivery_within(count, Duration::from_secs(5))
        .await
        .unwrap_or_else(|failure| panic!("{failure}"));
}

async fn wait_for_sender_exit(fixture: &Fixture) {
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if let Ok(file) = std::fs::File::open(fixture.state.join("relay-publisher.lock")) {
                if file.try_lock().is_ok() {
                    file.unlock().unwrap();
                    break;
                }
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();
}

async fn stop_automatic_sender(fixture: &Fixture, revision: &str) {
    fixture
        .run(&["relay", "disable", "--expected-revision", revision], None)
        .await;
    wait_for_sender_exit(fixture).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_unconfigured_host_does_not_start_a_sender() {
    let fixture = Fixture::new().await;
    fixture.ingest_automatic().await;
    assert_eq!(fixture.status().await["pending"], 0);
    assert!(!fixture.state.join("relay-publisher.lock").exists());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn enabling_relay_starts_a_sender_that_delivers_agent_events() {
    let fixture = Fixture::automatic().await;
    let (shutdown, worker) = fixture.delivery_worker().await;
    fixture.ingest("needs_attention").await;
    wait_delivery(&fixture, 1).await;
    fixture.wait_status("retainedRecorded", 1).await;
    let bodies = fixture.delivery.bodies.lock().await;
    assert_eq!(bodies.len(), 1);
    assert_eq!(bodies[0]["kind"], "needs_attention");
    assert!(!bodies[0].to_string().contains("private-"));
    drop(bodies);
    stop_automatic_sender(&fixture, "1").await;
    shutdown_delivery(shutdown, worker).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_agent_report_recovers_an_absent_enabled_sender() {
    let fixture = Fixture::new().await;
    fixture.remote_enable().await;
    fixture.configure("0").await;
    let (shutdown, worker) = fixture.delivery_worker().await;
    fixture.ingest_automatic().await;
    wait_delivery(&fixture, 1).await;
    fixture.wait_status("retainedRecorded", 1).await;
    assert_eq!(
        fixture.delivery.bodies.lock().await[0]["kind"],
        "needs_attention"
    );
    stop_automatic_sender(&fixture, "1").await;
    shutdown_delivery(shutdown, worker).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn concurrent_agent_reports_start_one_sender_and_deliver_each_event_once() {
    const REPORTS: u32 = 6;
    let fixture = Fixture::new().await;
    fixture.remote_enable().await;
    fixture.configure("0").await;
    let (shutdown, worker) = fixture.delivery_worker().await;
    let mut children = Vec::new();
    for n in 0..REPORTS {
        children.push(
            fixture
                .spawn_automatic_ingest(&format!("session-{n}"))
                .await,
        );
    }
    for child in children {
        assert!(child.wait_with_output().await.unwrap().status.success());
    }
    wait_delivery(&fixture, REPORTS).await;
    fixture
        .wait_status("retainedRecorded", u64::from(REPORTS))
        .await;
    // A duplicate sender would have re-delivered a claimed event; give it time to show.
    tokio::time::sleep(Duration::from_millis(500)).await;
    let bodies = fixture.delivery.bodies.lock().await;
    let mut receipts: Vec<_> = bodies.iter().map(|b| b["receiptId"].clone()).collect();
    assert_eq!(receipts.len(), REPORTS as usize);
    receipts.sort_by_key(Value::to_string);
    receipts.dedup();
    assert_eq!(receipts.len(), REPORTS as usize);
    drop(bodies);
    assert_eq!(fixture.tap.posts.lock().await.len(), REPORTS as usize);
    stop_automatic_sender(&fixture, "1").await;
    shutdown_delivery(shutdown, worker).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn reconfiguration_starts_the_new_revision_after_the_old_sender_releases_the_lock() {
    let fixture = Fixture::automatic().await;
    let (shutdown, worker) = fixture.delivery_worker().await;
    // Wait until the first sender actually owns the lock, then change its revision.
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if let Ok(file) = std::fs::File::open(fixture.state.join("relay-publisher.lock")) {
                if file.try_lock().is_err() {
                    break;
                }
                file.unlock().unwrap();
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();
    assert_eq!(fixture.configure_automatic("1").await["revision"], 2);
    fixture.ingest("needs_attention").await;
    wait_delivery(&fixture, 1).await;
    fixture.wait_status("retainedRecorded", 1).await;
    assert_eq!(fixture.remote_count(), 1);
    fixture
        .run(&["relay", "disable", "--expected-revision", "2"], None)
        .await;
    wait_for_sender_exit(&fixture).await;
    shutdown_delivery(shutdown, worker).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn actual_agent_cli_default_off_normalized_transitions_reach_owned_tls_destination() {
    let fixture = Fixture::new().await;
    fixture.ingest("working").await;
    assert_eq!(fixture.status().await["pending"], 0);
    assert_eq!(
        fixture.run(&["relay", "flush"], None).await["stopped"],
        "disabled"
    );
    assert!(!fixture.state.join("relay-publisher.lock").exists());
    fixture.remote_enable().await;
    assert_eq!(fixture.configure("0").await["revision"], 1);
    fixture.ingest("working").await;
    for state in ["needs_attention", "needs_attention", "done"] {
        fixture.ingest(state).await;
    }
    assert_eq!(fixture.status().await["pending"], 2);
    let (shutdown, worker) = fixture.delivery_worker().await;
    let report = fixture.run(&["relay", "flush"], None).await;
    assert_eq!(report["relayRecorded"], 2);
    assert_eq!(fixture.status().await["pending"], 0);
    wait_delivery(&fixture, 2).await;
    let bodies = fixture.delivery.bodies.lock().await;
    assert_eq!(bodies.len(), 2);
    assert_eq!(
        bodies
            .iter()
            .map(|b| b["kind"].as_str().unwrap())
            .collect::<Vec<_>>(),
        ["needs_attention", "done"]
    );
    for body in bodies.iter() {
        assert_eq!(body.as_object().unwrap().len(), 5);
        assert_eq!(body["alias"], "public-worker");
        for field in ["eventId", "receiptId"] {
            uuid::Uuid::parse_str(body[field].as_str().unwrap()).unwrap();
        }
        assert!(!body.to_string().contains("private-"));
    }
    drop(bodies);
    shutdown_delivery(shutdown, worker).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn lost_bound_post_ack_restarts_with_the_same_event_and_original_receipt() {
    let fixture = Fixture::ready().await;
    let child = fixture.held_flush(&["relay", "flush"]).await;
    abort_child(child).await;
    assert_eq!(fixture.status().await["pending"], 1);
    let report = fixture.run(&["relay", "flush"], None).await;
    assert_eq!(report["relayRecorded"], 1);
    fixture.assert_two_identical_posts().await;
    assert_eq!(fixture.status().await["retainedRecorded"], 1);
    assert_eq!(fixture.remote_count(), 1);
    fixture.tap.release.add_permits(1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn held_flush_keeps_exclusive_drain_and_disable_fences_its_late_local_completion() {
    let fixture = Fixture::ready().await;
    let child = fixture.held_flush(&["relay", "flush"]).await;
    let busy = fixture.command_output(&["relay", "flush"]).await;
    assert!(!busy.status.success());
    assert!(String::from_utf8_lossy(&busy.stderr).contains("RelayDrainBusy"));
    let disabled = fixture
        .run(&["relay", "disable", "--expected-revision", "1"], None)
        .await;
    assert_eq!(disabled["revision"], 2);
    assert_eq!(disabled["retainedUnknown"], 1);
    fixture.tap.release.add_permits(1);
    let report = child_report(child, 5).await;
    assert_eq!(report["stopped"], "configuration_changed");
    assert_eq!(report["relayRecorded"], 0);
    fixture.ingest("done").await;
    assert_eq!(fixture.status().await["pending"], 0);
    assert_eq!(fixture.configure("2").await["revision"], 3);
    fixture.ingest("needs_attention").await;
    assert_eq!(
        fixture.run(&["relay", "flush"], None).await["relayRecorded"],
        1
    );
    fixture.assert_two_distinct_posts().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn changed_private_capability_or_ca_bytes_cannot_freshen_queued_work() {
    let fixture = Fixture::ready().await;
    for path in [&fixture.capability, &fixture.ca] {
        let original = std::fs::read(path).unwrap();
        let mut changed = original.clone();
        changed.push(b'\n');
        std::fs::write(path, &changed).unwrap();
        let failed = fixture.command_output(&["relay", "flush"]).await;
        assert!(!failed.status.success());
        assert!(String::from_utf8_lossy(&failed.stderr).contains("RelayBindingMismatch"));
        assert!(fixture.tap.posts.lock().await.is_empty());
        assert_eq!(fixture.status().await["pending"], 1);
        std::fs::write(path, original).unwrap();
    }
    assert_eq!(
        fixture.run(&["relay", "flush"], None).await["relayRecorded"],
        1
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn remote_generation_change_blocks_new_admission_without_refresh_or_unbound_fallback() {
    let fixture = Fixture::ready().await;
    for action in ["destination/disable", "destination/enable"] {
        client::admin_action(&fixture.client, &fixture.relay.origin, ADMIN, action)
            .await
            .unwrap();
    }
    let report = fixture.run(&["relay", "flush"], None).await;
    assert_eq!(report["blocked"], 1);
    assert_eq!(report["lastFailure"], "RelayTargetChanged");
    let status = fixture.status().await;
    assert_eq!(status["retainedBlocked"], 1);
    assert_eq!(status["pending"], 0);
    assert_eq!(fixture.remote_count(), 0);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn dispatch_deadline_preserves_unknown_outcome_and_persisted_retry_ownership() {
    let fixture = Fixture::ready().await;
    let child = fixture
        .held_flush(&["relay", "flush", "--deadline-seconds", "1"])
        .await;
    let report = child_report(child, 4).await;
    assert_eq!(report["stopped"], "deadline");
    assert_eq!(report["relayRecorded"], 0);
    assert_eq!(fixture.status().await["pending"], 1);
    fixture.tap.release.add_permits(1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn relay_downgrade_after_configuration_never_falls_back_to_the_manual_endpoint() {
    let fixture = Fixture::ready().await;
    fixture.tap.reject_posts.store(true, Ordering::SeqCst);
    let report = fixture.run(&["relay", "flush"], None).await;
    assert_eq!(report["blocked"], 1);
    assert_eq!(report["lastFailure"], "RelayBoundProtocolUnsupported");
    assert_eq!(fixture.remote_count(), 0);
    assert_eq!(fixture.status().await["retainedBlocked"], 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn invalid_tls_trust_and_disabled_remote_cannot_enable_local_admission() {
    let fixture = Fixture::new().await;
    // The executable must keep its normal chain verification when no CA is supplied.
    let mut untrusted = fixture.command(&[
        "relay",
        "configure",
        "--expected-revision",
        "0",
        "--enable",
        "--capability-file",
    ]);
    untrusted.arg(&fixture.capability);
    let output = tokio::time::timeout(Duration::from_secs(5), untrusted.output())
        .await
        .unwrap()
        .unwrap();
    assert!(!output.status.success());
    assert_eq!(fixture.status().await["revision"], 0);
    let mut disabled = fixture.command(&[
        "relay",
        "configure",
        "--expected-revision",
        "0",
        "--enable",
        "--capability-file",
    ]);
    disabled
        .arg(&fixture.capability)
        .arg("--relay-ca-file")
        .arg(&fixture.ca);
    let output = tokio::time::timeout(Duration::from_secs(5), disabled.output())
        .await
        .unwrap()
        .unwrap();
    assert!(!output.status.success());
    assert!(String::from_utf8_lossy(&output.stderr).contains("RelayDestinationDisabled"));
    assert_eq!(fixture.status().await["revision"], 0);
    assert!(fixture.tap.posts.lock().await.is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn third_retryable_cli_attempt_reports_terminal_unknown_without_a_fourth_post() {
    let fixture = Fixture::ready().await;
    fixture.tap.retry_posts.store(true, Ordering::SeqCst);
    for attempt in 1..=3 {
        let report = fixture.run(&["relay", "flush"], None).await;
        assert_eq!(report["attempted"], 1);
        assert_eq!(report["retryPending"], u64::from(attempt < 3));
        let status = fixture.status().await;
        assert_eq!(status["pending"], u64::from(attempt < 3));
        assert_eq!(status["retainedUnknown"], u64::from(attempt == 3));
        if attempt < 3 {
            // Wait for the actual persisted two-second retry policy, not a guessed scheduler delay.
            let connection = rusqlite::Connection::open_with_flags(
                fixture.state.join("events.sqlite3"),
                rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
            )
            .unwrap();
            let next: i64 = connection
                .query_row("SELECT next_attempt FROM relay_outbox", [], |r| r.get(0))
                .unwrap();
            let due = std::time::UNIX_EPOCH + Duration::from_secs(next as u64);
            tokio::time::sleep(
                due.duration_since(std::time::SystemTime::now())
                    .unwrap_or_default(),
            )
            .await;
        }
    }
    assert_eq!(fixture.run(&["relay", "flush"], None).await["attempted"], 0);
    let posts = fixture.tap.posts.lock().await;
    assert_eq!(posts.len(), 3);
    assert!(posts.iter().all(|body| body == &posts[0]));
    assert_eq!(fixture.remote_count(), 0);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn termination_signal_finishes_the_original_claim_before_releasing_drain_ownership() {
    let fixture = Fixture::ready().await;
    let child = fixture.held_flush(&["relay", "flush"]).await;
    assert_eq!(
        unsafe { libc::kill(child.id().unwrap() as libc::pid_t, libc::SIGTERM) },
        0
    );
    let report = child_report(child, 4).await;
    assert_eq!(report["stopped"], "cancelled");
    assert_eq!(report["retryPending"], 1);
    assert_eq!(fixture.status().await["pending"], 1);
    fixture.tap.release.add_permits(1);
    // The terminated owner completed its local transaction before another drain can start.
    assert!(fixture
        .command_output(&["relay", "flush"])
        .await
        .status
        .success());
    // A later due retry is allowed; the next drain must never inherit the old owner.
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn dispatch_limit_reports_bounded_stop_and_preserves_the_next_due_event() {
    let fixture = Fixture::ready().await;
    fixture.ingest("needs_attention").await;
    assert_eq!(fixture.status().await["pending"], 2);
    let report = fixture.run(&["relay", "flush", "--limit", "1"], None).await;
    assert_eq!(report["relayRecorded"], 1);
    assert_eq!(report["stopped"], "limit");
    assert_eq!(fixture.status().await["pending"], 1);
    let report = fixture.run(&["relay", "flush"], None).await;
    assert_eq!(report["relayRecorded"], 1);
    assert_eq!(report["stopped"], "drained");
    assert_eq!(fixture.status().await["pending"], 0);
    fixture.assert_two_distinct_posts().await;
}

async fn shutdown_delivery(
    shutdown: tokio::sync::oneshot::Sender<()>,
    worker: tokio::task::JoinHandle<()>,
) {
    shutdown.send(()).unwrap();
    tokio::time::timeout(Duration::from_secs(5), worker)
        .await
        .unwrap()
        .unwrap();
}
async fn child_failure(child: tokio::process::Child, class: &str) {
    let output = tokio::time::timeout(Duration::from_secs(5), child.wait_with_output())
        .await
        .unwrap()
        .unwrap();
    assert!(!output.status.success());
    assert!(String::from_utf8_lossy(&output.stderr).contains(class));
}
async fn abort_child(mut child: tokio::process::Child) {
    child.kill().await.unwrap();
    assert!(!child.wait_with_output().await.unwrap().status.success());
}
async fn stop_sender(child: tokio::process::Child) -> Value {
    assert_eq!(
        unsafe { libc::kill(child.id().unwrap() as libc::pid_t, libc::SIGTERM) },
        0
    );
    child_report(child, 5).await
}
async fn acquire_signal(signal: &Semaphore, count: u32) {
    tokio::time::timeout(Duration::from_secs(6), signal.acquire_many(count))
        .await
        .unwrap()
        .unwrap()
        .forget();
}

#[cfg(target_os = "linux")]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn owned_startup_unit_runs_the_pinned_sender_after_a_restart() {
    use std::os::unix::fs::PermissionsExt;

    let fixture = Fixture::new().await;
    let config = fixture._root.path().join("configuration");
    let tools = fixture._root.path().join("systemd-tools");
    std::fs::create_dir(&tools).unwrap();
    let systemctl = tools.join("systemctl");
    std::fs::write(
        &systemctl,
        "#!/bin/sh\ncase \"$2\" in is-enabled) exit 1;; enable) exit \"${TEST_SYSTEMCTL_ENABLE_STATUS:-0}\";; esac\n",
    )
    .unwrap();
    std::fs::set_permissions(&systemctl, std::fs::Permissions::from_mode(0o700)).unwrap();
    let manager = |args: &[&str]| {
        let mut command = fixture.command(args);
        command.env("XDG_CONFIG_HOME", &config).env("PATH", &tools);
        command
    };
    let enable = ["relay", "startup", "enable", "--expected-revision", "1"];
    let disable = ["relay", "startup", "disable"];
    let unit = config.join("systemd/user/lazysh-agent-relay.service");
    let disabled = manager(&["relay", "startup", "enable", "--expected-revision", "0"])
        .output()
        .await
        .unwrap();
    assert!(!disabled.status.success());
    assert!(String::from_utf8_lossy(&disabled.stderr).contains("RelayDisabled"));
    assert!(!unit.exists());
    fixture.remote_enable().await;
    fixture.configure("0").await;
    assert!(
        !manager(&["relay", "startup", "enable", "--expected-revision", "0"])
            .output()
            .await
            .unwrap()
            .status
            .success()
    );
    let refused = manager(&enable)
        .env("TEST_SYSTEMCTL_ENABLE_STATUS", "1")
        .output()
        .await
        .unwrap();
    assert!(!refused.status.success());
    assert!(!unit.exists(), "failed initial install left a startup unit");

    let output = manager(&enable).output().await.unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let text = std::fs::read_to_string(&unit).unwrap();
    let previous = format!("{text}# prior managed content\n");
    std::fs::write(&unit, &previous).unwrap();
    let refused = manager(&enable)
        .env("TEST_SYSTEMCTL_ENABLE_STATUS", "1")
        .output()
        .await
        .unwrap();
    assert!(!refused.status.success());
    assert_eq!(std::fs::read_to_string(&unit).unwrap(), previous);
    let lock = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(unit.with_extension("lock"))
        .unwrap();
    lock.try_lock().unwrap();
    let busy = manager(&disable).output().await.unwrap();
    assert!(!busy.status.success());
    assert!(String::from_utf8_lossy(&busy.stderr).contains("RelayStartupBusy"));
    assert_eq!(std::fs::read_to_string(&unit).unwrap(), previous);
    lock.unlock().unwrap();
    assert!(text.contains("WantedBy=default.target"));
    match Command::new("systemd-analyze")
        .arg("verify")
        .arg(&unit)
        .output()
        .await
    {
        Ok(output) => assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        ),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => panic!("{error}"),
    }

    assert!(!text.contains(fixture.capability.to_str().unwrap()));

    let (shutdown, delivery) = fixture.delivery_worker().await;
    let previous = fixture.sender("1").await;
    let _ = stop_sender(previous).await;
    fixture.ingest("needs_attention").await;
    let exec = text
        .lines()
        .find_map(|line| line.strip_prefix("ExecStart=\""))
        .unwrap();
    let (exe, args) = exec.split_once("\" ").unwrap();
    let state = text
        .lines()
        .find_map(|line| line.strip_prefix("Environment=\"LAZYSH_STATE_DIR="))
        .and_then(|line| line.strip_suffix('"'))
        .unwrap();
    let sender = Command::new(exe)
        .args(args.split_whitespace())
        .env_clear()
        .env("LAZYSH_STATE_DIR", state)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    wait_delivery(&fixture, 1).await;
    fixture.wait_status("retainedRecorded", 1).await;
    assert_eq!(stop_sender(sender).await["relayRecorded"], 1);
    shutdown_delivery(shutdown, delivery).await;

    assert!(manager(&disable).output().await.unwrap().status.success());
    assert!(!unit.exists());
    std::fs::write(&unit, "[Service]\n").unwrap();
    assert!(!manager(&enable).output().await.unwrap().status.success());
    assert!(!manager(&disable).output().await.unwrap().status.success());
    assert_eq!(std::fs::read_to_string(&unit).unwrap(), "[Service]\n");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn foreground_sender_delivers_new_events_without_manual_flush_and_owns_one_dispatcher() {
    let fixture = Fixture::new().await;
    assert_eq!(
        fixture
            .run(&["relay", "run", "--expected-revision", "0"], None)
            .await["stopped"],
        "disabled"
    );
    assert!(!fixture.state.join("relay-publisher.lock").exists());
    fixture.remote_enable().await;
    fixture.configure("0").await;
    let child = fixture.sender("1").await;
    for args in [
        ["relay", "flush"].as_slice(),
        ["relay", "run", "--expected-revision", "1"].as_slice(),
    ] {
        let output = fixture.command_output(args).await;
        assert!(!output.status.success());
        assert!(String::from_utf8_lossy(&output.stderr).contains("RelayDrainBusy"));
    }
    let (shutdown, worker) = fixture.delivery_worker().await;
    for state in ["working", "working", "needs_attention", "done"] {
        fixture.ingest(state).await;
    }
    wait_delivery(&fixture, 3).await;
    fixture.wait_status("retainedRecorded", 3).await;
    let report = stop_sender(child).await;
    assert_eq!(report["stopped"], "cancelled");
    assert_eq!(report["relayRecorded"], 3);
    assert_eq!(fixture.delivery.bodies.lock().await.len(), 3);
    shutdown_delivery(shutdown, worker).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn idle_sender_never_reads_missing_credentials_or_writes_until_real_due_work() {
    let fixture = Fixture::new().await;
    fixture.remote_enable().await;
    fixture.configure("0").await;
    let saved = fixture.capability.with_extension("saved");
    std::fs::rename(&fixture.capability, &saved).unwrap();
    std::fs::remove_file(&fixture.ca).unwrap();
    let mut child = fixture.sender("1").await;
    let wal = fixture.state.join("events.sqlite3-wal");
    let before = std::fs::metadata(&wal).unwrap();
    // Observe two actual policy ticks: missing files must not cause an idle capture/failure.
    assert!(
        tokio::time::timeout(Duration::from_millis(2300), child.wait())
            .await
            .is_err()
    );
    let after = std::fs::metadata(&wal).unwrap();
    assert_eq!(before.len(), after.len());
    assert_eq!(before.modified().unwrap(), after.modified().unwrap());
    assert!(fixture.tap.posts.lock().await.is_empty());
    // Run's helper checks the saved envelope only for secret-leak assertions, so restore its bytes
    // after admitting the event with the actual executable directly.
    let payload = json!({"schemaVersion":1,"sessionId":"idle","agent":"test","project":"private-project","state":"working","summary":"private-summary"});
    let mut ingest = fixture
        .command(&["ingest", "--agent", "generic"])
        .spawn()
        .unwrap();
    ingest
        .stdin
        .take()
        .unwrap()
        .write_all(&serde_json::to_vec(&payload).unwrap())
        .await
        .unwrap();
    assert!(ingest.wait_with_output().await.unwrap().status.success());
    child_failure(child, "RelayBindingMismatch").await;
    assert!(fixture.tap.posts.lock().await.is_empty());
    std::fs::rename(saved, &fixture.capability).unwrap();
    assert_eq!(fixture.status().await["pending"], 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn held_sender_response_crosses_multiple_policy_ticks_with_exactly_one_post() {
    let fixture = Fixture::ready().await;
    let mut child = fixture.held_sender().await;
    let failure = fixture
        .delivery_within(1, Duration::from_millis(20))
        .await
        .unwrap_err();
    assert!(failure.contains("relay POSTs=Some(1), destination receipts=Some(0)"));
    assert!(!failure.contains("private-"));
    assert!(
        tokio::time::timeout(Duration::from_millis(2300), child.wait())
            .await
            .is_err()
    );
    assert_eq!(fixture.tap.posts.lock().await.len(), 1);
    fixture.tap.release.add_permits(1);
    fixture.wait_status("retainedRecorded", 1).await;
    assert_eq!(stop_sender(child).await["attempted"], 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn transient_failure_delays_all_new_jobs_and_retries_with_the_original_identity() {
    let fixture = Fixture::ready().await;
    fixture.ingest("needs_attention").await;
    fixture.tap.retry_posts.store(true, Ordering::SeqCst);
    let child = fixture.sender("1").await;
    acquire_signal(&fixture.tap.failed, 1).await;
    fixture.tap.retry_posts.store(false, Ordering::SeqCst);
    acquire_signal(&fixture.tap.observed, 2).await;
    let times = fixture.tap.times.lock().await;
    assert!(times[1].duration_since(times[0]) >= Duration::from_secs(2));
    drop(times);
    fixture.wait_status("retainedRecorded", 2).await;
    let report = stop_sender(child).await;
    assert_eq!(report["attempted"], 3);
    assert_eq!(report["relayRecorded"], 2);
    let posts = fixture.tap.posts.lock().await;
    assert_eq!(posts.len(), 3);
    assert_eq!(posts[0], posts[1]);
    assert_ne!(posts[0]["eventId"], posts[2]["eventId"]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn disable_during_held_send_stops_original_worker_and_old_revision_cannot_restart() {
    let fixture = Fixture::ready().await;
    let child = fixture.held_sender().await;
    fixture
        .run(&["relay", "disable", "--expected-revision", "1"], None)
        .await;
    let report = child_report(child, 5).await;
    assert_eq!(report["stopped"], "configuration_changed");
    assert_eq!(report["relayRecorded"], 0);
    assert_eq!(fixture.status().await["retainedUnknown"], 1);
    fixture.tap.release.add_permits(1);
    fixture.configure("2").await;
    let old = fixture
        .command_output(&["relay", "run", "--expected-revision", "1"])
        .await;
    assert!(!old.status.success());
    assert!(String::from_utf8_lossy(&old.stderr).contains("RelayConfigurationConflict"));
    let fresh = fixture.sender("3").await;
    fixture.ingest("done").await;
    fixture.wait_status("retainedRecorded", 1).await;
    assert_eq!(stop_sender(fresh).await["relayRecorded"], 1);
    fixture.assert_two_distinct_posts().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn permanent_relay_rejection_stops_without_claiming_other_original_jobs() {
    let fixture = Fixture::ready().await;
    fixture.ingest("needs_attention").await;
    for action in ["destination/disable", "destination/enable"] {
        client::admin_action(&fixture.client, &fixture.relay.origin, ADMIN, action)
            .await
            .unwrap();
    }
    let child = fixture
        .command(&["relay", "run", "--expected-revision", "1"])
        .spawn()
        .unwrap();
    child_failure(child, "RelayTargetChanged").await;
    let status = fixture.status().await;
    assert_eq!(status["pending"], 1);
    assert_eq!(status["retainedBlocked"], 1);
    assert_eq!(fixture.tap.posts.lock().await.len(), 1);
    assert_eq!(fixture.remote_count(), 0);
    let restarted = fixture
        .command_output(&["relay", "run", "--expected-revision", "1"])
        .await;
    assert!(!restarted.status.success());
    assert_eq!(fixture.tap.posts.lock().await.len(), 1);
    assert!(String::from_utf8_lossy(&restarted.stderr).contains("RelayOperatorActionRequired"));
    assert_eq!(fixture.status().await["pending"], 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn sender_captures_the_original_private_files_again_before_every_actual_claim() {
    for change_ca in [false, true] {
        let fixture = Fixture::ready().await;
        let child = fixture.held_sender().await;
        let path = if change_ca {
            &fixture.ca
        } else {
            &fixture.capability
        };
        let mut bytes = std::fs::read(path).unwrap();
        bytes.push(b'\n');
        std::fs::write(path, bytes).unwrap();
        fixture.ingest("needs_attention").await;
        fixture.tap.release.add_permits(1);
        child_failure(child, "RelayBindingMismatch").await;
        let status = fixture.status().await;
        assert_eq!(status["retainedRecorded"], 1);
        assert_eq!(status["pending"], 1);
        assert_eq!(fixture.tap.posts.lock().await.len(), 1);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn sender_expires_due_rows_without_touching_unavailable_tls_material() {
    let fixture = Fixture::ready().await;
    let connection = rusqlite::Connection::open(fixture.state.join("events.sqlite3")).unwrap();
    connection
        .execute(
            "UPDATE relay_outbox SET expires=?1",
            [chrono::Utc::now().timestamp() - 1],
        )
        .unwrap();
    drop(connection);
    std::fs::remove_file(&fixture.ca).unwrap();
    let child = fixture.sender("1").await;
    fixture.wait_status("pending", 0).await;
    let report = stop_sender(child).await;
    assert_eq!(report["attempted"], 0);
    assert!(fixture.tap.posts.lock().await.is_empty());
    let connection = rusqlite::Connection::open_with_flags(
        fixture.state.join("events.sqlite3"),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )
    .unwrap();
    let (state, attempts): (String, i64) = connection
        .query_row("SELECT state,attempts FROM relay_outbox", [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .unwrap();
    assert_eq!(state, "expired");
    assert_eq!(attempts, 0);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn killed_sender_recovers_the_same_receipt_after_its_fixed_startup_quiet_period() {
    let fixture = Fixture::ready().await;
    let child = fixture.held_sender().await;
    abort_child(child).await;
    fixture.tap.release.add_permits(1);
    let restarted = fixture.sender("1").await;
    fixture.wait_status("retainedRecorded", 1).await;
    assert_eq!(stop_sender(restarted).await["attempted"], 1);
    fixture.assert_two_identical_posts().await;
    let times = fixture.tap.times.lock().await;
    assert!(times[1].duration_since(times[0]) >= Duration::from_secs(2));
    assert_eq!(fixture.remote_count(), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn sender_honors_persisted_retry_ceiling_and_can_deliver_a_later_new_event() {
    let fixture = Fixture::ready().await;
    fixture.tap.retry_posts.store(true, Ordering::SeqCst);
    let mut child = fixture.sender("1").await;
    // This scenario includes the fixed two-second startup and two global retry cooldowns.
    fixture
        .wait_status_until("retainedUnknown", 1, Duration::from_secs(10))
        .await;
    assert_eq!(fixture.status().await["pending"], 0);
    assert!(
        tokio::time::timeout(Duration::from_millis(2300), child.wait())
            .await
            .is_err()
    );
    let posts = fixture.tap.posts.lock().await;
    assert_eq!(posts.len(), 3);
    assert!(posts.iter().all(|p| p == &posts[0]));
    let old = posts[0]["eventId"].clone();
    drop(posts);
    fixture.tap.retry_posts.store(false, Ordering::SeqCst);
    fixture.ingest("done").await;
    fixture.wait_status("retainedRecorded", 1).await;
    assert_eq!(stop_sender(child).await["attempted"], 4);
    let posts = fixture.tap.posts.lock().await;
    assert_eq!(posts.len(), 4);
    assert_ne!(posts[3]["eventId"], old);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn startup_quiet_period_remains_cancellable_and_observes_policy_disable_before_any_post() {
    for disable in [false, true] {
        let fixture = Fixture::ready().await;
        let child = fixture.sender("1").await;
        let report = if disable {
            fixture
                .run(&["relay", "disable", "--expected-revision", "1"], None)
                .await;
            child_report(child, 5).await
        } else {
            stop_sender(child).await
        };
        assert_eq!(
            report["stopped"],
            if disable {
                "configuration_changed"
            } else {
                "cancelled"
            }
        );
        assert_eq!(report["attempted"], 0);
        assert!(fixture.tap.posts.lock().await.is_empty());
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn concurrent_actual_hooks_keep_their_existing_storage_budget_while_sender_owns_the_store() {
    let fixture = Fixture::new().await;
    fixture.remote_enable().await;
    fixture.configure("0").await;
    let child = fixture.sender("1").await;
    let mut hooks = Vec::new();
    for index in 0..17 {
        let mut hook = fixture
            .command(&["ingest", "--agent", "generic"])
            .spawn()
            .unwrap();
        let payload = json!({"schemaVersion":1,"sessionId":format!("owned-{index}"),"agent":"test","project":"private-project","state":"working","summary":"private-summary"});
        hook.stdin
            .take()
            .unwrap()
            .write_all(&serde_json::to_vec(&payload).unwrap())
            .await
            .unwrap();
        hooks.push(hook);
    }
    for hook in hooks {
        let output = tokio::time::timeout(Duration::from_secs(5), hook.wait_with_output())
            .await
            .unwrap()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
    fixture.wait_status("retainedRecorded", 17).await;
    assert_eq!(stop_sender(child).await["attempted"], 17);
    assert_eq!(fixture.status().await["capacityFailures"], 0);
    let posts = fixture.tap.posts.lock().await;
    let ids: std::collections::HashSet<_> = posts
        .iter()
        .map(|p| p["eventId"].as_str().unwrap())
        .collect();
    assert_eq!(ids.len(), 17);
}

#[cfg(target_os = "linux")]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn reconnect_after_a_host_boot_change_delivers_one_private_restart_over_tls() {
    let fixture = Fixture::new().await;
    fixture.remote_enable().await;
    assert_eq!(fixture.configure("0").await["revision"], 1);
    fixture.run(&["snapshot"], None).await;
    fixture.run(&["snapshot"], None).await;
    assert_eq!(fixture.status().await["pending"], 0);

    let db = rusqlite::Connection::open(fixture.state.join("events.sqlite3")).unwrap();
    assert_eq!(
        db.execute(
            "UPDATE relay_boot SET installation=?1,identity=?1",
            ["copied-from-another-installation"],
        )
        .unwrap(),
        1
    );
    drop(db);
    fixture.run(&["snapshot"], None).await;
    assert_eq!(fixture.status().await["pending"], 0);

    let previous = previous_boot(&fixture);
    fixture.run(&["snapshot"], None).await;
    fixture.run(&["snapshot"], None).await;
    assert_eq!(fixture.status().await["pending"], 1);
    let (shutdown, worker) = flush_one(&fixture).await;
    fixture.run(&["snapshot"], None).await;
    assert_eq!(fixture.status().await["pending"], 0);
    assert_eq!(fixture.remote_count(), 1);

    let bodies = fixture.delivery.bodies.lock().await;
    assert_eq!(bodies.len(), 1);
    assert_eq!(bodies[0]["kind"], "host_restarted");
    assert_eq!(bodies[0].as_object().unwrap().len(), 5);
    assert!(!bodies[0].to_string().contains(&previous));
    drop(bodies);
    shutdown_delivery(shutdown, worker).await;
}

/// Delivers the single queued event to the owned destination and waits for its POST.
async fn flush_one(
    fixture: &Fixture,
) -> (
    tokio::sync::oneshot::Sender<()>,
    tokio::task::JoinHandle<()>,
) {
    let delivery = fixture.delivery_worker().await;
    assert_eq!(
        fixture.run(&["relay", "flush"], None).await["relayRecorded"],
        1
    );
    wait_delivery(fixture, 1).await;
    delivery
}

#[cfg(target_os = "linux")]
fn previous_boot(fixture: &Fixture) -> String {
    // Change only the owned database baseline; the next snapshot reads the real kernel ID.
    let previous = "0".repeat(64);
    assert_ne!(
        lazysh_common::boot_identity::current(),
        Some(previous.clone())
    );
    let db = rusqlite::Connection::open(fixture.state.join("events.sqlite3")).unwrap();
    assert_eq!(
        db.execute("UPDATE relay_boot SET identity=?1", [&previous])
            .unwrap(),
        1
    );
    drop(db);
    previous
}

#[cfg(target_os = "linux")]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn unsupported_host_events_do_not_block_existing_agent_delivery() {
    let fixture = Fixture::new().await;
    fixture.remote_enable().await;
    fixture.configure("0").await;
    fixture.run(&["snapshot"], None).await;
    previous_boot(&fixture);
    fixture.run(&["snapshot"], None).await;
    fixture.ingest("needs_attention").await;
    fixture.tap.reject_host_posts.store(true, Ordering::SeqCst);
    assert_eq!(fixture.status().await["pending"], 2);

    let report = fixture.run(&["relay", "flush"], None).await;
    assert_eq!(report["attempted"], 2);
    assert_eq!(report["blocked"], 0);
    assert_eq!(report["relayRecorded"], 1);
    assert_eq!(fixture.remote_count(), 1);
    assert_eq!(fixture.status().await["pending"], 0);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_client_reported_multiplexer_failure_is_delivered_once_over_tls_without_agent_or_pane() {
    let fixture = Fixture::new().await;
    fixture.remote_enable().await;
    fixture.configure("0").await;
    let id = uuid::Uuid::new_v4().to_string();
    for _ in 0..2 {
        fixture
            .run(
                &["relay", "report-multiplexer-failure", "--event-id", &id],
                None,
            )
            .await;
    }
    assert_eq!(fixture.status().await["pending"], 1);
    let (shutdown, worker) = flush_one(&fixture).await;
    let bodies = fixture.delivery.bodies.lock().await;
    assert_eq!(bodies.len(), 1);
    assert_eq!(bodies[0]["kind"], "multiplexer_failed");
    assert_eq!(bodies[0]["eventId"], id);
    assert_eq!(bodies[0].as_object().unwrap().len(), 5);
    drop(bodies);
    shutdown_delivery(shutdown, worker).await;
}

#[cfg(target_os = "linux")]
#[allow(dead_code)]
#[path = "support/reporting_agent.rs"]
mod reporting_agent;

/// A Codex session whose turn ended with a sub-agent open: its `codex` process, reported over the fixture's state.
#[cfg(target_os = "linux")]
fn codex_done_with_open_sub_agent(
    fixture: &Fixture,
    home: &std::path::Path,
    session: &str,
) -> (std::process::Child, PathBuf) {
    let now = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let day = home.join("sessions/2026/12/18");
    std::fs::create_dir_all(&day).unwrap();
    let rollout = day.join(format!("rollout-2026-12-18T00-00-00-{session}.jsonl"));
    let records = include_str!("fixtures/codex-open-subagent.jsonl")
        .replace("{FINISHED_LAUNCH}", &now)
        .replace("{FINISHED_END}", &now)
        .replace("{OPEN_LAUNCH}", &now);
    std::fs::write(&rollout, records).unwrap();
    let directory = home.join(session);
    std::fs::create_dir(&directory).unwrap();
    let stop = json!({"hook_event_name":"Stop","session_id":session,"cwd":"/work/project"});
    let agent = reporting_agent::spawn_with(
        &directory,
        &fixture.state,
        "codex",
        "codex",
        &stop.to_string(),
        &[
            ("CODEX_HOME", home.to_str().unwrap()),
            ("LAZYSH_RELAY_AUTOSTART", "0"),
        ],
    );
    (agent, rollout)
}

/// One `relay flush` by a sender that reads `home`, after making every held push due again.
#[cfg(target_os = "linux")]
async fn flush_due(fixture: &Fixture, home: &std::path::Path) -> Value {
    rusqlite::Connection::open(fixture.state.join("events.sqlite3"))
        .unwrap()
        .execute("UPDATE relay_outbox SET next_attempt=0", [])
        .unwrap();
    let mut command = fixture.command(&["relay", "flush"]);
    command.env("CODEX_HOME", home);
    child_report(command.spawn().unwrap(), 8).await
}

#[cfg(target_os = "linux")]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_done_push_of_a_vendor_session_waits_for_its_open_sub_agent() {
    let fixture = Fixture::new().await;
    fixture.remote_enable().await;
    fixture.configure("0").await;
    let home = tempfile::tempdir().unwrap();
    let end = |mut agent: std::process::Child| {
        agent.kill().unwrap();
        agent.wait().unwrap();
    };

    let (agent, rollout) = codex_done_with_open_sub_agent(
        &fixture,
        home.path(),
        "11111111-1111-4111-8111-111111111111",
    );
    assert_eq!(flush_due(&fixture, home.path()).await["relayRecorded"], 0);
    assert_eq!(fixture.status().await["pending"], 1);
    // The sub-agent finished.
    let records = std::fs::read_to_string(&rollout).unwrap();
    let finished: Vec<&str> = records
        .lines()
        .filter(|line| !line.contains("call_spawn2"))
        .collect();
    std::fs::write(&rollout, finished.join("\n")).unwrap();
    assert_eq!(flush_due(&fixture, home.path()).await["relayRecorded"], 1);
    end(agent);

    // Work still recorded as open, but the process that would finish it is gone.
    let (agent, _) = codex_done_with_open_sub_agent(&fixture, home.path(), "dead-session");
    end(agent);
    assert_eq!(flush_due(&fixture, home.path()).await["relayRecorded"], 1);

    // A record that cannot be read proves nothing.
    let (agent, rollout) =
        codex_done_with_open_sub_agent(&fixture, home.path(), "unreadable-session");
    std::fs::remove_file(rollout).unwrap();
    assert_eq!(flush_due(&fixture, home.path()).await["relayRecorded"], 1);
    end(agent);
    assert_eq!(fixture.status().await["pending"], 0);
}
