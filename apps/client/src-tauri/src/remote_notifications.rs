//! Desktop receive path for the relay's remote "needs you" events: while the app runs and the
//! user has opted in, it polls the user's own Gotify or ntfy server with a read token and shows
//! the generic desktop notification. Off by default; nothing but the closed relay event is read.
use crate::app_lock::{AccessLease, Guarded, GuardedError};
use lazysh_notification_client::{
    ntfy,
    push::{self, Binding, DeviceKeys, EnrollError},
    remote::{watch, PollError, Poller, Provider, Receiver},
};
use serde::{Deserialize, Serialize};
use std::{
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard},
    time::Duration,
};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_lazysh_vault::VaultExt;
use tauri_plugin_notification::{NotificationExt, PermissionState};
use zeroize::{Zeroize, Zeroizing};

type Protected<T> = std::result::Result<Guarded<T>, GuardedError<String>>;
const ACCOUNT: &str = "remote-attention-v1";
const META: &str = "remote-attention.json";
const INTERVAL: Duration = Duration::from_secs(15);
/// How long enrollment waits for the relay's encrypted challenge to come through the user's ntfy topic.
const CHALLENGE_WAIT: Duration = Duration::from_secs(30);

/// The secret half; the origin, the server kind and the on/off switch are not secret and live
/// in [`Meta`]. An ntfy topic name is the secret of a topic that needs no token, so it is kept
/// here; the token is empty for such a topic. Encrypted Web Push also keeps this device's key pair and the
/// relay credential that revokes its slot.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Secret {
    token: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    topic: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    keys: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    credential: String,
}
impl Drop for Secret {
    fn drop(&mut self) {
        self.token.zeroize();
        self.topic.zeroize();
        self.keys.zeroize();
        self.credential.zeroize();
    }
}
/// Where the desktop's second relay device lives: the relay and the slot's confirmed identity. Neither is secret.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Enrollment {
    relay: String,
    binding: Binding,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Meta {
    origin: String,
    enabled: bool,
    /// Absent in settings saved before ntfy, which means Gotify.
    #[serde(default, skip_serializing_if = "Provider::is_gotify")]
    kind: Provider,
    /// Present when the desktop reads the relay's encrypted Web Push events from the ntfy topic at `origin`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    webpush: Option<Enrollment>,
}

#[derive(Default)]
struct Shared {
    task: Option<tauri::async_runtime::JoinHandle<()>>,
    generation: u64,
    error: Option<&'static str>,
}
/// Serializes start, stop and every report of the running poller. The second field is the commit gate: the
/// physical changes to the credential store and the settings file take it, one at a time.
#[derive(Default)]
pub struct RemoteState(Arc<Mutex<Shared>>, Mutex<()>);
fn lock(shared: &Mutex<Shared>) -> MutexGuard<'_, Shared> {
    shared
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}
impl RemoteState {
    fn gate(&self) -> MutexGuard<'_, ()> {
        self.1
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }
    /// Enters a request that starts receiving or changes what is stored. Its ticket stays valid until any
    /// newer request, pause or removal enters, so an older operation that is still running cannot finish
    /// after a newer one: it starts nothing and writes nothing.
    fn request(&self) -> u64 {
        let _gate = self.gate();
        let mut shared = lock(&self.0);
        shared.generation += 1;
        shared.generation
    }
    /// Pause or removal: ends the poller and returns the ticket for the changes that go with it.
    fn stop(&self) -> u64 {
        let _gate = self.gate();
        let mut shared = lock(&self.0);
        shared.generation += 1;
        shared.error = None;
        if let Some(task) = shared.task.take() {
            task.abort();
        }
        shared.generation
    }
    /// Runs `change` (a write to the credential store or the settings file) alone, and only while `ticket`
    /// is still the newest request; `None` when a newer one entered first. A native keychain call cannot be
    /// cancelled once it started, so the gate orders the whole change instead of trying to interrupt it.
    fn commit<T>(&self, ticket: u64, change: impl FnOnce() -> T) -> Option<T> {
        let _gate = self.gate();
        let current = lock(&self.0).generation == ticket;
        current.then(change)
    }
    /// Starts the poller for `ticket`; false, and nothing started, when a newer request or a pause came first.
    fn start(
        &self,
        ticket: u64,
        reader: impl Poller + 'static,
        interval: Duration,
        show: impl Fn() -> Result<(), &'static str> + Send + 'static,
    ) -> bool {
        let mut shared = lock(&self.0);
        if shared.generation != ticket {
            return false;
        }
        if let Some(task) = shared.task.take() {
            task.abort();
        }
        shared.error = None;
        let generation = ticket;
        let state = self.0.clone();
        shared.task = Some(tauri::async_runtime::spawn(async move {
            let report = {
                let state = state.clone();
                move |outcome: Result<usize, PollError>| {
                    let mut shared = lock(&state);
                    if shared.generation != generation {
                        return;
                    }
                    shared.error = outcome.err().map(PollError::code);
                    // Shown under the lock, so a pause that returned can never be followed by one.
                    if outcome.is_ok_and(|events| events > 0) {
                        shared.error = show().err();
                    }
                }
            };
            watch(reader, interval, report).await;
            let mut shared = lock(&state);
            if shared.generation == generation {
                shared.task = None;
            }
        }));
        true
    }
    fn begin(&self, app: &AppHandle, ticket: u64, reader: impl Poller + 'static) -> bool {
        let app = app.clone();
        self.start(ticket, reader, INTERVAL, move || notify(&app))
    }
    fn snapshot(&self) -> (bool, Option<&'static str>) {
        let shared = lock(&self.0);
        (shared.task.is_some(), shared.error)
    }
}

/// The relay's disclosure rule: nothing of the event, not even its alias, reaches the text.
fn notify(app: &AppHandle) -> Result<(), &'static str> {
    if app.notification().permission_state().ok() != Some(PermissionState::Granted) {
        return Err("notification_permission");
    }
    app.notification()
        .builder()
        .title("lazysh · Needs you")
        .body("An agent needs your attention.")
        .action_type_id("lazysh-agent")
        .show()
        .map_err(|_| "notification_failed")
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteStatus {
    supported: bool,
    configured: bool,
    enabled: bool,
    running: bool,
    /// The relay's encrypted Web Push events are read from the ntfy topic, not plain Gotify or ntfy messages.
    webpush: bool,
    origin: Option<String>,
    /// A finite code the interface maps to its own text; never server or OS text.
    error: Option<&'static str>,
}

fn meta_path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_config_dir()
        .map(|directory| directory.join(META))
        .map_err(|_| "storage".to_owned())
}
fn read_meta(path: &Path) -> Result<Option<Meta>, String> {
    match std::fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map(Some)
            .map_err(|_| "storage".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err("storage".into()),
    }
}
fn write_meta(path: &Path, meta: &Meta) -> Result<(), String> {
    let temporary = path.with_extension("tmp");
    let bytes = serde_json::to_vec(meta).map_err(|_| "storage")?;
    std::fs::create_dir_all(path.parent().ok_or("storage")?)
        .and_then(|()| std::fs::write(&temporary, bytes))
        .and_then(|()| std::fs::rename(&temporary, path))
        .map_err(|_| "storage".into())
}
fn status(app: &AppHandle, state: &RemoteState) -> RemoteStatus {
    let meta = if cfg!(desktop) {
        meta_path(app)
            .and_then(|path| read_meta(&path))
            .ok()
            .flatten()
    } else {
        None
    };
    let (running, error) = state.snapshot();
    RemoteStatus {
        supported: cfg!(desktop),
        configured: meta.is_some(),
        enabled: meta.as_ref().is_some_and(|meta| meta.enabled),
        running,
        webpush: meta.as_ref().is_some_and(|meta| meta.webpush.is_some()),
        origin: meta.map(|meta| meta.origin),
        error,
    }
}
#[cfg(feature = "gotify-tls-acceptance")]
static ACCEPTANCE_ROOT: std::sync::OnceLock<std::path::PathBuf> = std::sync::OnceLock::new();

#[cfg(feature = "gotify-tls-acceptance")]
pub fn install_acceptance_root(app: &tauri::App) -> tauri::Result<()> {
    use tauri::Manager;
    let _ = ACCEPTANCE_ROOT.set(app.path().app_config_dir()?.join("gotify-test-ca.pem"));
    Ok(())
}

fn client(origin: &str) -> Result<reqwest::Client, String> {
    #[cfg(feature = "gotify-tls-acceptance")]
    if reqwest::Url::parse(origin)
        .ok()
        .and_then(|url| url.host_str().map(str::to_owned))
        .as_deref()
        == Some("localhost")
    {
        if let Some(pem) = ACCEPTANCE_ROOT
            .get()
            .and_then(|path| std::fs::read(path).ok())
        {
            let root = reqwest::Certificate::from_pem(&pem).map_err(|_| "storage")?;
            return lazysh_notification_client::client_with_root(Some(root))
                .map_err(|_| "storage".into());
        }
    }
    let _ = origin;
    lazysh_notification_client::http_client().map_err(|_| "storage".into())
}
fn failure(error: PollError) -> String {
    error.code().into()
}
fn require_desktop() -> Result<(), String> {
    if cfg!(desktop) {
        Ok(())
    } else {
        Err("unsupported".into())
    }
}
fn read_secret(app: &AppHandle) -> Result<Secret, String> {
    let stored = Zeroizing::new(
        app.vault()
            .get(ACCOUNT)
            .map_err(|_| "storage")?
            .ok_or("credentials")?,
    );
    serde_json::from_str(&stored).map_err(|_| "credentials".into())
}
/// Replaces the saved secret and settings once `ticket` is still the newest request: `None` when a newer
/// request or a pause came first, and its result stands.
async fn save(
    app: &AppHandle,
    ticket: u64,
    secret: &Secret,
    meta: Meta,
) -> Result<Option<Result<(), String>>, &'static str> {
    let stored = Zeroizing::new(serde_json::to_string(secret).map_err(|_| "storage")?);
    let saved = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        saved.state::<RemoteState>().commit(ticket, || {
            saved.vault().set(ACCOUNT, &stored)?;
            write_meta(&meta_path(&saved)?, &meta)
        })
    })
    .await
    .map_err(|_| "storage")
}
/// Reads the saved token and starts the poller; the first poll only records a baseline.
fn resume(app: &AppHandle, state: &RemoteState, ticket: u64, meta: &Meta) -> Result<(), String> {
    let secret = read_secret(app)?;
    let client = client(&meta.origin)?;
    match &meta.webpush {
        None => state.begin(
            app,
            ticket,
            Receiver::open(
                meta.kind,
                client,
                &meta.origin,
                &secret.topic,
                &secret.token,
            )?,
        ),
        Some(enrolled) => state.begin(
            app,
            ticket,
            push_reader(client, &meta.origin, &secret, enrolled.binding)?,
        ),
    };
    Ok(())
}
/// The reader for an enrolled device: the saved key pair opens the events the ntfy topic carries.
fn push_reader(
    client: reqwest::Client,
    origin: &str,
    secret: &Secret,
    binding: Binding,
) -> Result<push::Reader, String> {
    let keys = DeviceKeys::import(&secret.keys).ok_or("credentials")?;
    let topic = ntfy::Reader::new(client, origin, &secret.topic, &secret.token)
        .map_err(|_| "credentials")?;
    Ok(push::Reader::new(topic, push::Receiver::new(keys, binding)))
}

/// Restarts an enabled receiver at launch. Nothing is read from the credential store unless the
/// user opted in, and a damaged settings file never stops the app from starting.
pub fn install(app: &tauri::App) {
    if !cfg!(desktop) {
        return;
    }
    let handle = app.handle().clone();
    // The startup takes its place in the request order now, and reads the settings again under the gate, so
    // a pause or removal that lands before it runs wins.
    let ticket = handle.state::<RemoteState>().request();
    tauri::async_runtime::spawn_blocking(move || {
        let state = handle.state::<RemoteState>();
        let started = state.commit(ticket, || {
            let Ok(Some(meta @ Meta { enabled: true, .. })) =
                meta_path(&handle).and_then(|path| read_meta(&path))
            else {
                return Ok(());
            };
            resume(&handle, &state, ticket, &meta)
        });
        if let Some(Err(code)) = started {
            let mut shared = lock(&state.0);
            if shared.generation == ticket {
                shared.error = Some(if code == "credentials" {
                    "credentials"
                } else {
                    "storage"
                });
            }
        }
    });
}

#[tauri::command]
pub fn remote_notifications_status(
    access: AccessLease,
    app: AppHandle,
    state: State<'_, RemoteState>,
) -> Protected<RemoteStatus> {
    access.run_sync(|| Ok(status(&app, &state)))
}

/// Verifies the credentials with one poll, saves them and starts receiving. `topic` is only
/// read for ntfy, and an ntfy `token` may be empty.
#[tauri::command]
pub async fn remote_notifications_configure(
    access: AccessLease,
    app: AppHandle,
    state: State<'_, RemoteState>,
    kind: Provider,
    origin: String,
    topic: String,
    token: String,
) -> Protected<RemoteStatus> {
    let secret = Secret {
        token,
        topic: if kind == Provider::Ntfy {
            topic.trim().into()
        } else {
            String::new()
        },
        keys: String::new(),
        credential: String::new(),
    };
    access
        .run(async {
            require_desktop()?;
            let ticket = state.request();
            kind.check(&secret.topic, &secret.token)?;
            let url = lazysh_notification_client::https(origin.trim()).map_err(|_| "origin")?;
            let origin = url.as_str().trim_end_matches('/').to_owned();
            let mut reader = Receiver::open(
                kind,
                client(&origin)?,
                &origin,
                &secret.topic,
                &secret.token,
            )
            .map_err(|_| "origin")?;
            reader.poll_new().await.map_err(failure)?;
            let meta = Meta {
                origin,
                enabled: true,
                kind,
                webpush: None,
            };
            if let Some(saved) = save(&app, ticket, &secret, meta).await? {
                saved.map_err(|_: String| "storage")?;
                state.begin(&app, ticket, reader);
            }
            Ok(status(&app, &state))
        })
        .await
}

/// Enrolls this computer as the relay's second device and starts reading its encrypted events from the user's
/// own ntfy topic. `capability` is the relay's single-use add-device capability; it is spent here and never kept.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn remote_notifications_enroll(
    access: AccessLease,
    app: AppHandle,
    state: State<'_, RemoteState>,
    origin: String,
    topic: String,
    token: String,
    relay: String,
    capability: String,
) -> Protected<RemoteStatus> {
    let capability = Zeroizing::new(capability);
    let mut secret = Secret {
        token,
        topic: topic.trim().into(),
        keys: String::new(),
        credential: String::new(),
    };
    access
        .run(async {
            require_desktop()?;
            let ticket = state.request();
            Provider::Ntfy.check(&secret.topic, &secret.token)?;
            if !lazysh_notification_client::valid_token(capability.trim()) {
                return Err("capability".into());
            }
            let [origin, relay] = [origin, relay].map(|address| {
                lazysh_notification_client::https(address.trim())
                    .map(|url| url.as_str().trim_end_matches('/').to_owned())
            });
            let (origin, relay) = (origin.map_err(|_| "origin")?, relay.map_err(|_| "relay")?);
            let endpoint = ntfy::up_endpoint(&origin, &secret.topic).map_err(|_| "origin")?;
            let (ntfy_client, relay_client) = (client(&origin)?, client(&relay)?);
            let open = || {
                ntfy::Reader::new(ntfy_client.clone(), &origin, &secret.topic, &secret.token)
                    .map_err(|_| "origin")
            };
            // Unlike the enrollment's own read, this tells a rejected token or topic from an unreachable server.
            open()?.poll_new().await.map_err(failure)?;
            let keys = DeviceKeys::generate();
            secret.keys = keys.export().to_string();
            let (enrolled, _) = push::enroll(
                &relay_client,
                &relay,
                capability.trim(),
                &endpoint,
                keys,
                open()?,
                CHALLENGE_WAIT,
            )
            .await
            .map_err(|error| match error {
                EnrollError::Unauthorized => "capability",
                other => other.code(),
            })?;
            secret.credential = enrolled.credential.to_string();
            let reader = push_reader(ntfy_client.clone(), &origin, &secret, enrolled.binding)?;
            let meta = Meta {
                origin,
                enabled: true,
                kind: Provider::Ntfy,
                webpush: Some(Enrollment {
                    relay: relay.clone(),
                    binding: enrolled.binding,
                }),
            };
            let committed = save(&app, ticket, &secret, meta).await;
            // A newer request, a pause or a failed save leaves a slot nothing here could ever revoke: give it back.
            if !matches!(committed, Ok(Some(Ok(())))) {
                let _ = push::revoke(&relay_client, &relay, &secret.credential).await;
            }
            if let Some(saved) = committed? {
                saved.map_err(|_: String| "storage")?;
                state.begin(&app, ticket, reader);
            }
            Ok(status(&app, &state))
        })
        .await
}

/// Stops receiving and keeps the saved token, so Resume needs no new entry.
#[tauri::command]
pub async fn remote_notifications_pause(
    access: AccessLease,
    app: AppHandle,
    state: State<'_, RemoteState>,
) -> Protected<RemoteStatus> {
    access
        .run(async {
            require_desktop()?;
            let ticket = state.stop();
            let paused = state.commit(ticket, || {
                let path = meta_path(&app)?;
                if let Some(mut meta) = read_meta(&path)? {
                    meta.enabled = false;
                    write_meta(&path, &meta)?;
                }
                Ok::<(), String>(())
            });
            paused.transpose()?;
            Ok(status(&app, &state))
        })
        .await
}

#[tauri::command]
pub async fn remote_notifications_resume(
    access: AccessLease,
    app: AppHandle,
    state: State<'_, RemoteState>,
) -> Protected<RemoteStatus> {
    access
        .run(async {
            require_desktop()?;
            let ticket = state.request();
            let handle = app.clone();
            let resumed = tauri::async_runtime::spawn_blocking(move || {
                let state = handle.state::<RemoteState>();
                state.commit(ticket, || {
                    let path = meta_path(&handle)?;
                    let meta = read_meta(&path)?.ok_or("credentials")?;
                    resume(&handle, &state, ticket, &meta)?;
                    write_meta(
                        &path,
                        &Meta {
                            enabled: true,
                            ..meta
                        },
                    )
                })
            })
            .await
            .map_err(|_| "storage")?;
            resumed.transpose()?;
            Ok(status(&app, &state))
        })
        .await
}

/// The relay and device credential of an enrolled desktop, read before its saved entry is removed.
fn enrolled_credential(app: &AppHandle) -> Result<Option<(String, Zeroizing<String>)>, String> {
    let Some(Meta {
        webpush: Some(enrolled),
        ..
    }) = read_meta(&meta_path(app)?)?
    else {
        return Ok(None);
    };
    let secret = read_secret(app)?;
    Ok(Some((
        enrolled.relay,
        Zeroizing::new(secret.credential.clone()),
    )))
}
/// A relay that no longer knows the credential has nothing left to revoke.
fn revoked(outcome: Result<(), EnrollError>) -> bool {
    matches!(outcome, Ok(()) | Err(EnrollError::Unauthorized))
}

/// Stops receiving and removes the token and address from this device. The token stays valid
/// at the server until its Gotify client or ntfy token is deleted there. An enrolled desktop also
/// gives its relay slot back; when the relay cannot be reached the removal still happens and the
/// status reports `revoke_failed`.
#[tauri::command]
pub async fn remote_notifications_forget(
    access: AccessLease,
    app: AppHandle,
    state: State<'_, RemoteState>,
) -> Protected<RemoteStatus> {
    access
        .run(async {
            require_desktop()?;
            let ticket = state.stop();
            let reading = app.clone();
            let enrolled = tauri::async_runtime::spawn_blocking(move || {
                enrolled_credential(&reading).ok().flatten()
            })
            .await
            .map_err(|_| "storage")?;
            let released = match enrolled {
                Some((relay, credential)) => {
                    revoked(push::revoke(&client(&relay)?, &relay, &credential).await)
                }
                None => true,
            };
            let removed = app.clone();
            let forgotten = tauri::async_runtime::spawn_blocking(move || {
                removed.state::<RemoteState>().commit(ticket, || {
                    removed.vault().delete(ACCOUNT).map_err(|_| "storage")?;
                    match std::fs::remove_file(meta_path(&removed)?) {
                        Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
                            Err("storage".to_owned())
                        }
                        _ => Ok(()),
                    }
                })
            })
            .await
            .map_err(|_| "storage")?;
            if forgotten.transpose()?.is_some() && !released {
                let mut shared = lock(&state.0);
                if shared.generation == ticket {
                    shared.error = Some("revoke_failed");
                }
            }
            Ok(status(&app, &state))
        })
        .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::share::test_support::{tls_front, tls_proxy};
    use axum::{http::header, response::IntoResponse, routing::get, Router};
    use lazysh_notification_client::gotify::Reader;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[test]
    fn a_committed_resume_can_start_the_receiver() {
        let state = Arc::new(RemoteState::default());
        let ticket = state.request();
        let (sent, received) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let committed = state.commit(ticket, || lock(&state.0).generation);
            sent.send(committed).unwrap();
        });
        assert_eq!(
            received.recv_timeout(Duration::from_secs(1)),
            Ok(Some(ticket))
        );
    }

    #[test]
    fn pause_waits_for_an_admitted_save_to_finish() {
        let state = Arc::new(RemoteState::default());
        let ticket = state.request();
        let (entered, waiting) = std::sync::mpsc::channel();
        let (release, held) = std::sync::mpsc::channel();
        let saving = state.clone();
        let save = std::thread::spawn(move || {
            saving.commit(ticket, || {
                entered.send(()).unwrap();
                held.recv().unwrap();
            })
        });
        waiting.recv().unwrap();
        let (paused, result) = std::sync::mpsc::channel();
        let stopping = state.clone();
        let stop = std::thread::spawn(move || {
            paused.send(stopping.stop()).unwrap();
        });
        let early = result.recv_timeout(Duration::from_millis(100));
        release.send(()).unwrap();
        save.join().unwrap();
        stop.join().unwrap();
        assert!(
            early.is_err(),
            "pause returned while an earlier save was still running"
        );
    }

    #[cfg(feature = "gotify-tls-acceptance")]
    #[tokio::test]
    async fn owned_root_is_limited_to_localhost_and_still_checks_the_certificate() {
        let backend = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let destination = backend.local_addr().unwrap();
        tokio::spawn(async move {
            axum::serve(backend, Router::new().route("/", get(|| async { "ok" })))
                .await
                .unwrap();
        });
        let front = tls_front().await;
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("ca.pem");
        std::fs::write(&path, &front.root_pem).unwrap();
        ACCEPTANCE_ROOT.set(path).unwrap();
        let origin = front.origin.clone();
        tls_proxy(front.listener, front.acceptor, destination);
        assert!(lazysh_notification_client::http_client()
            .unwrap()
            .get(&origin)
            .send()
            .await
            .is_err());
        assert!(client(&origin)
            .unwrap()
            .get(&origin)
            .send()
            .await
            .unwrap()
            .status()
            .is_success());
        let ip_origin = origin.replace("localhost", "127.0.0.1");
        assert!(client(&ip_origin)
            .unwrap()
            .get(&ip_origin)
            .send()
            .await
            .is_err());
        let foreign = tls_front().await;
        let foreign_origin = foreign.origin.clone();
        tls_proxy(foreign.listener, foreign.acceptor, destination);
        assert!(client(&foreign_origin)
            .unwrap()
            .get(&foreign_origin)
            .send()
            .await
            .is_err());
    }

    const SERVER_NOW: &str = "Thu, 01 Jan 2026 00:01:00 GMT";
    fn page(events: &[(u64, &str)]) -> String {
        let messages: Vec<_> = events
            .iter()
            .map(|(id, text)| serde_json::json!({"id":id,"appid":1,"title":"lazysh","message":text,"priority":if text.ends_with("needs_attention") {5} else {2},"date":"2026-01-01T00:00:30Z"}))
            .collect();
        serde_json::json!({"messages":messages}).to_string()
    }
    /// Serves `app` on loopback behind a verified-TLS front and returns a client that trusts it.
    async fn behind_tls(app: Router) -> (reqwest::Client, String) {
        let backend = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let destination = backend.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(backend, app).await.unwrap() });
        let front = tls_front().await;
        let client =
            lazysh_notification_client::client_with_root(Some(front.root.clone())).unwrap();
        tls_proxy(front.listener, front.acceptor, destination);
        (client, front.origin)
    }
    /// An ntfy topic `alerts` serving the lines the test sets, counting every reading.
    fn topic_router(lines: &Arc<Mutex<String>>, requests: &Arc<AtomicUsize>) -> Router {
        let (source, count) = (lines.clone(), requests.clone());
        Router::new().route(
            "/alerts/json",
            get(move || {
                count.fetch_add(1, Ordering::SeqCst);
                let body = source.lock().unwrap().clone();
                async move { (axum::http::StatusCode::OK, body).into_response() }
            }),
        )
    }
    /// A display callback that counts how often a notification would have been shown.
    fn counting() -> (
        Arc<AtomicUsize>,
        impl Fn() -> Result<(), &'static str> + Send + 'static,
    ) {
        let shown = Arc::new(AtomicUsize::new(0));
        let count = shown.clone();
        (shown, move || {
            count.fetch_add(1, Ordering::SeqCst);
            Ok(())
        })
    }
    /// A Gotify server behind verified TLS whose message list the test controls.
    struct Server {
        reader: Reader,
        messages: Arc<Mutex<String>>,
        requests: Arc<AtomicUsize>,
        status: Arc<Mutex<u16>>,
    }
    async fn server() -> Server {
        let messages = Arc::new(Mutex::new(page(&[])));
        let status = Arc::new(Mutex::new(200u16));
        let requests = Arc::new(AtomicUsize::new(0));
        let (list, code, count) = (messages.clone(), status.clone(), requests.clone());
        let app = Router::new().route(
            "/message",
            get(move || {
                count.fetch_add(1, Ordering::SeqCst);
                let (body, code) = (list.lock().unwrap().clone(), *code.lock().unwrap());
                async move {
                    (
                        axum::http::StatusCode::from_u16(code).unwrap(),
                        [(header::DATE, SERVER_NOW)],
                        body,
                    )
                        .into_response()
                }
            }),
        );
        let (client, origin) = behind_tls(app).await;
        let reader = Reader::new(client, &origin, "client-token").unwrap();
        Server {
            reader,
            messages,
            requests,
            status,
        }
    }
    async fn until(mut condition: impl FnMut() -> bool) {
        for _ in 0..400 {
            if condition() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("deadline");
    }

    /// Waits for the first notification, then proves the same event is not shown again.
    async fn shown_once(shown: &AtomicUsize) {
        until(|| shown.load(Ordering::SeqCst) == 1).await;
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert_eq!(
            shown.load(Ordering::SeqCst),
            1,
            "the same event is never shown twice"
        );
    }

    #[tokio::test]
    async fn a_start_requested_before_a_pause_never_polls_after_it() {
        let server = server().await;
        let state = Arc::new(RemoteState::default());
        let ticket = state.request();
        // The pending start is scheduled, then Pause returns, then the start runs.
        let (release, wait) = tokio::sync::oneshot::channel();
        let pending = state.clone();
        let reader = server.reader;
        let worker = tokio::spawn(async move {
            wait.await.unwrap();
            pending.start(ticket, reader, Duration::from_millis(20), || Ok(()))
        });
        state.stop();
        release.send(()).unwrap();
        assert!(!worker.await.unwrap());
        assert_eq!(state.snapshot(), (false, None));
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert_eq!(server.requests.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn a_newer_request_wins_over_an_older_one_that_is_still_running() {
        let server = server().await;
        let state = RemoteState::default();
        let (older, newer) = (state.request(), state.request());
        let rival = Reader::new(
            lazysh_notification_client::http_client().unwrap(),
            "https://gotify.example.com",
            "client-token",
        )
        .unwrap();
        assert!(!state.start(older, rival, Duration::from_millis(20), || Ok(())));
        assert!(state.start(newer, server.reader, Duration::from_millis(20), || Ok(())));
        assert_eq!(state.snapshot(), (true, None));
        state.stop();
    }

    #[test]
    fn a_change_is_refused_after_a_pause_or_a_newer_request_and_changes_never_overlap() {
        let state = Arc::new(RemoteState::default());
        let (resume, other) = (state.request(), state.request());
        assert_eq!(state.commit(resume, || "stale"), None);
        let removal = state.stop();
        assert_eq!(state.commit(other, || "stale"), None);
        let log = Arc::new(Mutex::new(Vec::new()));
        let (first, shared) = (state.request(), log.clone());
        let running = state.clone();
        let started = Arc::new(std::sync::Barrier::new(2));
        let barrier = started.clone();
        let slow = std::thread::spawn(move || {
            running.commit(first, || {
                barrier.wait();
                std::thread::sleep(Duration::from_millis(100));
                shared.lock().unwrap().push("configure");
            })
        });
        started.wait();
        // The removal's ticket is already stale; a newer pause waits for the running change, then writes.
        assert_eq!(state.commit(removal, || ()), None);
        let pause = state.stop();
        assert_eq!(
            state.commit(pause, || log.lock().unwrap().push("pause")),
            Some(())
        );
        assert_eq!(slow.join().unwrap(), Some(()));
        assert_eq!(*log.lock().unwrap(), ["configure", "pause"]);
    }

    #[tokio::test]
    async fn one_generic_alert_per_new_attention_event_and_nothing_after_a_pause() {
        let server = server().await;
        let (shown, show) = counting();
        let state = RemoteState::default();
        state.start(
            state.request(),
            server.reader,
            Duration::from_millis(20),
            show,
        );
        assert_eq!(state.snapshot(), (true, None));
        until(|| server.requests.load(Ordering::SeqCst) >= 2).await;
        assert_eq!(
            shown.load(Ordering::SeqCst),
            0,
            "an empty or old server raises nothing"
        );
        // Working and done events, and a message in any other shape, never alert.
        *server.messages.lock().unwrap() = page(&[(3, "build: done"), (2, "build: working")]);
        let seen = server.requests.load(Ordering::SeqCst);
        until(|| server.requests.load(Ordering::SeqCst) >= seen + 3).await;
        assert_eq!(shown.load(Ordering::SeqCst), 0);
        *server.messages.lock().unwrap() =
            page(&[(4, "build: needs_attention"), (3, "build: done")]);
        shown_once(&shown).await;
        state.stop();
        assert_eq!(state.snapshot(), (false, None));
        // A request sent just before the stop may still reach the server; count only after it landed.
        tokio::time::sleep(Duration::from_millis(100)).await;
        let stopped = server.requests.load(Ordering::SeqCst);
        *server.messages.lock().unwrap() = page(&[(5, "build: needs_attention")]);
        tokio::time::sleep(Duration::from_millis(150)).await;
        assert_eq!(
            server.requests.load(Ordering::SeqCst),
            stopped,
            "a paused receiver contacts nothing"
        );
        assert_eq!(shown.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn a_revoked_token_ends_the_receiver_with_a_finite_code_and_a_blocked_display_is_reported(
    ) {
        let server = server().await;
        let state = RemoteState::default();
        state.start(
            state.request(),
            server.reader,
            Duration::from_millis(20),
            || Err("notification_permission"),
        );
        until(|| server.requests.load(Ordering::SeqCst) >= 1).await;
        *server.messages.lock().unwrap() = page(&[(1, "build: needs_attention")]);
        until(|| state.snapshot().1 == Some("notification_permission")).await;
        *server.status.lock().unwrap() = 401;
        until(|| state.snapshot() == (false, Some("unauthorized"))).await;
        let rejected = server.requests.load(Ordering::SeqCst);
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert_eq!(
            server.requests.load(Ordering::SeqCst),
            rejected,
            "a rejected token is not retried"
        );
    }

    #[test]
    fn saved_settings_hold_no_secret_and_a_damaged_file_is_reported_not_trusted() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("nested").join(META);
        assert!(read_meta(&path).unwrap().is_none());
        let meta = |enabled, kind| Meta {
            origin: "https://push.example.com".into(),
            enabled,
            kind,
            webpush: None,
        };
        write_meta(&path, &meta(true, Provider::Gotify)).unwrap();
        // The Gotify form is unchanged, so settings saved before ntfy still read as Gotify.
        let text = std::fs::read_to_string(&path).unwrap();
        assert_eq!(
            text,
            r#"{"origin":"https://push.example.com","enabled":true}"#
        );
        assert_eq!(read_meta(&path).unwrap().unwrap().kind, Provider::Gotify);
        write_meta(&path, &meta(false, Provider::Ntfy)).unwrap();
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            r#"{"origin":"https://push.example.com","enabled":false,"kind":"ntfy"}"#
        );
        let saved = read_meta(&path).unwrap().unwrap();
        assert!(!saved.enabled && saved.kind == Provider::Ntfy);
        for damaged in [
            "",
            "{",
            r#"{"origin":"x","enabled":true,"token":"secret"}"#,
            r#"{"origin":"x","enabled":true,"topic":"alerts"}"#,
            r#"{"origin":"x","enabled":true,"kind":"webhook"}"#,
        ] {
            std::fs::write(&path, damaged).unwrap();
            assert_eq!(read_meta(&path).err().as_deref(), Some("storage"));
        }
    }

    #[test]
    fn the_credential_record_keeps_the_topic_only_for_ntfy() {
        let gotify = serde_json::to_string(&Secret {
            token: "client-token".into(),
            topic: String::new(),
            keys: String::new(),
            credential: String::new(),
        })
        .unwrap();
        assert_eq!(gotify, r#"{"token":"client-token"}"#);
        let saved: Secret = serde_json::from_str(&gotify).unwrap();
        assert_eq!(
            (saved.token.as_str(), saved.topic.as_str()),
            ("client-token", "")
        );
        let ntfy = serde_json::to_string(&Secret {
            token: String::new(),
            topic: "alerts".into(),
            keys: String::new(),
            credential: String::new(),
        })
        .unwrap();
        let saved: Secret = serde_json::from_str(&ntfy).unwrap();
        assert_eq!((saved.token.as_str(), saved.topic.as_str()), ("", "alerts"));
        assert!(serde_json::from_str::<Secret>(r#"{"token":"t","origin":"x"}"#).is_err());
    }

    #[test]
    fn each_server_kind_rejects_exactly_its_own_bad_credentials() {
        assert_eq!(Provider::Gotify.check("", ""), Err("token"));
        assert_eq!(Provider::Gotify.check("", "with space"), Err("token"));
        assert_eq!(Provider::Gotify.check("", "client-token"), Ok(()));
        assert_eq!(Provider::Ntfy.check("", ""), Err("topic"));
        assert_eq!(Provider::Ntfy.check("a/b", "tk_x"), Err("topic"));
        assert_eq!(Provider::Ntfy.check("alerts", "with space"), Err("token"));
        assert_eq!(Provider::Ntfy.check("alerts", ""), Ok(()));
        assert_eq!(Provider::Ntfy.check("alerts", "tk_x"), Ok(()));
    }

    #[tokio::test]
    async fn an_ntfy_topic_alerts_once_per_new_attention_event_through_the_same_receiver() {
        let now = chrono::Utc::now().timestamp();
        let lines = Arc::default();
        let (client, origin) = behind_tls(topic_router(&lines, &Arc::default())).await;
        let reader = Receiver::open(Provider::Ntfy, client, &origin, "alerts", "").unwrap();
        let event = |id: &str, message: &str| {
            serde_json::json!({"id":id,"time":now,"event":"message","topic":"alerts","title":"lazysh · build","message":message}).to_string() + "\n"
        };
        let (shown, show) = counting();
        let state = RemoteState::default();
        state.start(state.request(), reader, Duration::from_millis(20), show);
        // What is already on the topic when the receiver starts is a baseline.
        *lines.lock().unwrap() = event("old", "An agent needs your attention.");
        tokio::time::sleep(Duration::from_millis(120)).await;
        assert_eq!(shown.load(Ordering::SeqCst), 0);
        *lines.lock().unwrap() = event("old", "An agent needs your attention.")
            + &event("done", "An agent finished.")
            + &event("new", "An agent needs your attention.");
        shown_once(&shown).await;
        state.stop();
    }

    #[test]
    fn an_enrollment_is_saved_beside_the_origin_and_never_with_a_secret() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join(META);
        let binding = Binding {
            device_id: uuid::Uuid::nil(),
            generation: 3,
        };
        write_meta(
            &path,
            &Meta {
                origin: "https://ntfy.example.com".into(),
                enabled: true,
                kind: Provider::Ntfy,
                webpush: Some(Enrollment {
                    relay: "https://relay.example.com".into(),
                    binding,
                }),
            },
        )
        .unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert_eq!(
            text,
            r#"{"origin":"https://ntfy.example.com","enabled":true,"kind":"ntfy","webpush":{"relay":"https://relay.example.com","binding":{"deviceId":"00000000-0000-0000-0000-000000000000","generation":3}}}"#
        );
        assert_eq!(
            read_meta(&path).unwrap().unwrap().webpush.unwrap().binding,
            binding
        );
        std::fs::write(
            &path,
            text.replace(r#""generation":3"#, r#""generation":3,"keys":"x""#),
        )
        .unwrap();
        assert_eq!(read_meta(&path).err().as_deref(), Some("storage"));
    }

    #[test]
    fn the_credential_record_keeps_the_device_keys_and_relay_credential_only_when_enrolled() {
        let keys = DeviceKeys::generate();
        let enrolled = serde_json::to_string(&Secret {
            token: String::new(),
            topic: "alerts".into(),
            keys: keys.export().to_string(),
            credential: "device-bearer".into(),
        })
        .unwrap();
        let saved: Secret = serde_json::from_str(&enrolled).unwrap();
        assert_eq!(saved.credential, "device-bearer");
        assert_eq!(
            DeviceKeys::import(&saved.keys).unwrap().public_key(),
            keys.public_key()
        );
        let binding = Binding {
            device_id: uuid::Uuid::new_v4(),
            generation: 1,
        };
        let client = lazysh_notification_client::http_client().unwrap();
        assert!(push_reader(client.clone(), "https://ntfy.example.com", &saved, binding).is_ok());
        let damaged = Secret {
            token: String::new(),
            topic: "alerts".into(),
            keys: "not keys".into(),
            credential: String::new(),
        };
        assert_eq!(
            push_reader(client, "https://ntfy.example.com", &damaged, binding)
                .err()
                .as_deref(),
            Some("credentials")
        );
    }

    #[test]
    fn only_a_relay_that_has_the_slot_gone_counts_as_released() {
        assert!(revoked(Ok(())));
        assert!(revoked(Err(EnrollError::Unauthorized)));
        assert!(!revoked(Err(EnrollError::Unreachable)));
        assert!(!revoked(Err(EnrollError::Invalid)));
    }

    /// Seals `clear` to the device the way the relay does: RFC 8291 with the device's public key and auth secret.
    fn seal(exported: &str, clear: &serde_json::Value) -> Vec<u8> {
        use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
        let bytes = URL_SAFE_NO_PAD.decode(exported).unwrap();
        let secret = web_push_native::p256::SecretKey::from_slice(&bytes[..32]).unwrap();
        let auth: [u8; 16] = bytes[32..].try_into().unwrap();
        web_push_native::encrypt(
            serde_json::to_vec(clear).unwrap(),
            &secret.public_key(),
            &web_push_native::Auth::from(auth),
        )
        .unwrap()
    }

    #[tokio::test]
    async fn an_enrolled_desktop_alerts_once_per_new_encrypted_event_for_its_own_slot_and_nothing_after_a_pause(
    ) {
        use base64::{engine::general_purpose::STANDARD, Engine};
        let now = chrono::Utc::now().timestamp();
        let keys = DeviceKeys::generate().export().to_string();
        let binding = Binding {
            device_id: uuid::Uuid::new_v4(),
            generation: 2,
        };
        let secret = Secret {
            token: String::new(),
            topic: "alerts".into(),
            keys: keys.clone(),
            credential: String::new(),
        };
        let event = |binding: Binding, kind: &str| {
            seal(
                &keys,
                &serde_json::json!({"schemaVersion":2,"deviceId":binding.device_id,"generation":binding.generation,
                    "receiptId":uuid::Uuid::new_v4(),"eventId":uuid::Uuid::new_v4(),"kind":kind,"alias":"build",
                    "issuedAt":now,"expiresAt":now + 300}),
            )
        };
        let line = |id: &str, wire: &[u8]| {
            serde_json::json!({"id":id,"time":now,"event":"message","topic":"alerts","message":STANDARD.encode(wire),"encoding":"base64"}).to_string() + "\n"
        };
        let (lines, requests) = (Arc::default(), Arc::default());
        let (client, origin) = behind_tls(topic_router(&lines, &requests)).await;
        let reader = push_reader(client, &origin, &secret, binding).unwrap();
        let (shown, show) = counting();
        let state = RemoteState::default();
        state.start(state.request(), reader, Duration::from_millis(20), show);
        // What is on the topic when the receiver starts is only a baseline.
        let old = line("old", &event(binding, "needs_attention"));
        *lines.lock().unwrap() = old.clone();
        let polled = requests.load(Ordering::SeqCst);
        until(|| requests.load(Ordering::SeqCst) >= polled + 3).await;
        assert_eq!(shown.load(Ordering::SeqCst), 0);
        let other = Binding {
            device_id: uuid::Uuid::new_v4(),
            ..binding
        };
        let stale = Binding {
            generation: 1,
            ..binding
        };
        let attention = line("new", &event(binding, "needs_attention"));
        *lines.lock().unwrap() = [
            old,
            line("working", &event(binding, "working")),
            line("other", &event(other, "needs_attention")),
            line("stale", &event(stale, "needs_attention")),
            line("garbage", b"not an encrypted payload"),
            attention.clone(),
            // The same receipt again under a new ntfy id is a retry, not a new event.
            attention.replace("\"new\"", "\"again\""),
        ]
        .concat();
        shown_once(&shown).await;
        state.stop();
        tokio::time::sleep(Duration::from_millis(100)).await;
        let stopped = requests.load(Ordering::SeqCst);
        *lines.lock().unwrap() += &line("later", &event(binding, "needs_attention"));
        tokio::time::sleep(Duration::from_millis(150)).await;
        assert_eq!(
            requests.load(Ordering::SeqCst),
            stopped,
            "a paused receiver contacts nothing"
        );
        assert_eq!(shown.load(Ordering::SeqCst), 1);
    }
}
