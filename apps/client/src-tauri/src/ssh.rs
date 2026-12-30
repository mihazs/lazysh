#[path = "ssh/client_environment.rs"]
mod client_environment;
#[path = "ssh/file_control.rs"]
pub(crate) mod file_control;
#[cfg(any(test, all(debug_assertions, target_os = "android")))]
#[path = "ssh/resize_receipt.rs"]
mod resize_receipt;
#[path = "ssh/upload_path.rs"]
mod upload_path;
use crate::app_lock::{AccessLease, AccessState, Guarded, GuardedError};
use russh::{
    client,
    keys::{HashAlg, PrivateKeyWithHashAlg, PublicKeyOrCertificate},
    ChannelMsg,
};
use russh_sftp::{client::SftpSession, protocol::OpenFlags};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs,
    path::PathBuf,
    sync::{Arc, Mutex as StdMutex},
    time::Duration,
};
use tauri::{ipc::Channel, State};
use tauri_plugin_lazysh_vault::{CredentialOperation, VaultExt};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    sync::{mpsc, watch, Mutex, Semaphore},
    time::timeout,
};
pub(crate) use upload_path::Destination;
#[cfg(desktop)]
pub(crate) use upload_path::{bounded, temporary_name};
use zeroize::Zeroizing;

pub(crate) const FILE_LIMIT: u64 = 1024 * 1024;
pub(crate) const UPLOAD_LIMIT: usize = 10 * 1024 * 1024;
pub(crate) const OP_TIMEOUT: Duration = Duration::from_secs(30);

#[cfg(test)]
pub(crate) mod test_support;
#[cfg(test)]
pub(crate) use tests::{guard_admission_fixture, GuardAdmissionFixture};
#[cfg(all(test, unix))]
#[path = "tmux_jump_fixture.rs"]
mod tmux_jump_fixture;

pub use lazysh_host_base::SshError;
pub(crate) use lazysh_host_base::{ConnectReason, Result};
pub(crate) type AccessResult<T> = std::result::Result<Guarded<T>, GuardedError<SshError>>;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Transport {
    Auto,
    Ssh,
    Mosh,
    Et,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DefaultMultiplexer {
    pub kind: crate::multiplexer::MultiplexerKind,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub backend: Option<crate::herdr_backend::HerdrBackend>,
}

impl DefaultMultiplexer {
    fn validate(&self) -> Result<()> {
        if self.backend.is_some()
            && !matches!(self.kind, crate::multiplexer::MultiplexerKind::Herdr)
        {
            return Err(SshError::new(
                "invalid_host",
                "Only Herdr has a selectable backend",
            ));
        }
        crate::multiplexer::default_entry_command(self.kind, &self.name).map(|_| ())
    }
}
fn deserialize_default_multiplexer<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> std::result::Result<Option<DefaultMultiplexer>, D::Error> {
    let Some(value) = Option::<serde_json::Value>::deserialize(deserializer)? else {
        return Ok(None);
    };
    // A kind added by a newer client imports as no default instead of rejecting the host.
    if value["kind"].is_string()
        && !matches!(
            crate::multiplexer::MultiplexerKind::deserialize(&value["kind"]),
            Ok(kind) if !matches!(kind, crate::multiplexer::MultiplexerKind::Rex)
        )
    {
        return Ok(None);
    }
    let mux = DefaultMultiplexer::deserialize(value).map_err(serde::de::Error::custom)?;
    mux.validate()
        .map_err(|_| serde::de::Error::custom("Invalid default multiplexer"))?;
    Ok(Some(mux))
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Host {
    #[serde(
        default,
        rename = "defaultMultiplexer",
        deserialize_with = "deserialize_default_multiplexer",
        skip_serializing_if = "Option::is_none"
    )]
    pub default_multiplexer: Option<DefaultMultiplexer>,
    /// Defaults whose kind released clients reject; they ignore this field (unknown host fields are skipped).
    #[serde(
        default,
        rename = "defaultMultiplexerNext",
        deserialize_with = "deserialize_default_multiplexer",
        skip_serializing_if = "Option::is_none"
    )]
    pub default_multiplexer_next: Option<DefaultMultiplexer>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transport: Option<Transport>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mosh: Option<crate::mosh::Options>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub et: Option<crate::et::Options>,
    pub id: String,
    pub name: String,
    pub hostname: String,
    pub port: u16,
    pub username: String,
    #[serde(default)]
    pub fingerprint: Option<String>,
    #[serde(
        default,
        rename = "jumpHostId",
        skip_serializing_if = "Option::is_none"
    )]
    pub jump_host_id: Option<String>,
    #[serde(default, rename = "forwardAgent", skip_serializing_if = "is_false")]
    pub forward_agent: bool,
    #[serde(
        default,
        rename = "credentialsStored",
        skip_serializing_if = "is_false"
    )]
    pub credentials_stored: bool,
    #[serde(default, rename = "biometricUnlock", skip_serializing_if = "is_false")]
    pub biometric_unlock: bool,
    #[serde(
        default,
        rename = "clientEnvironment",
        skip_serializing_if = "is_false"
    )]
    pub client_environment: bool,
}
fn is_false(value: &bool) -> bool {
    !value
}
pub(crate) type CredentialBinding<'a> = (
    &'a str,
    u16,
    &'a str,
    Option<&'a str>,
    Option<&'a str>,
    bool,
    bool,
);
impl Host {
    pub(crate) fn credential_binding(&self) -> CredentialBinding<'_> {
        (
            &self.hostname,
            self.port,
            &self.username,
            self.fingerprint.as_deref(),
            self.jump_host_id.as_deref(),
            self.forward_agent,
            self.biometric_unlock,
        )
    }
    pub(crate) fn validate(&self) -> Result<()> {
        for mux in [&self.default_multiplexer, &self.default_multiplexer_next]
            .into_iter()
            .flatten()
        {
            mux.validate()?;
        }
        if let Some(options) = &self.mosh {
            options.validate()?;
        }
        if let Some(options) = &self.et {
            options.validate()?;
        }
        if self.id.is_empty()
            || self.id.len() > 100
            || self.name.trim().is_empty()
            || self.name.len() > 200
            || self.hostname.trim().is_empty()
            || self.hostname.len() > 253
            || self.username.is_empty()
            || self.username.len() > 200
            || self.port == 0
            || [&self.id, &self.name, &self.hostname, &self.username]
                .iter()
                .any(|s| s.chars().any(char::is_control))
        {
            return Err(SshError::new(
                "invalid_host",
                "Enter a host name, address, valid port and username.",
            ));
        }
        Ok(())
    }
    fn identity(&self) -> (&str, u16) {
        (&self.hostname, self.port)
    }
}

struct Config {
    path: PathBuf,
    hosts: Vec<Host>,
    pending: HashMap<String, (String, u16, String)>,
}
impl Config {
    fn persist(&self, hosts: &[Host]) -> Result<()> {
        fs::create_dir_all(
            self.path
                .parent()
                .ok_or_else(|| SshError::new("storage", "Invalid config directory"))?,
        )?;
        let tmp = self
            .path
            .with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
        let bytes = serde_json::to_vec_pretty(hosts)?;
        let result = (|| -> std::io::Result<()> {
            use std::io::Write;
            let mut opts = fs::OpenOptions::new();
            opts.create_new(true).write(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                opts.mode(0o600);
            }
            let mut f = opts.open(&tmp)?;
            f.write_all(&bytes)?;
            f.sync_all()?;
            fs::rename(&tmp, &self.path)?;
            Ok(())
        })();
        if result.is_err() {
            let _ = fs::remove_file(tmp);
        }
        result?;
        Ok(())
    }
}

#[derive(Clone)]
pub struct AppState {
    pub(crate) background: crate::session_background::Controller,
    pub(crate) uploads: crate::attachment_upload::Uploads,
    config: Arc<StdMutex<Config>>,
    sessions: Arc<Mutex<HashMap<String, Arc<Session>>>>,
    retiring: Arc<Mutex<HashMap<String, Arc<Session>>>>,
    credential_locks: Arc<Mutex<HashMap<String, Arc<Mutex<()>>>>>,
    credential_changes: tokio::sync::broadcast::Sender<String>,
}
impl AppState {
    pub fn new(dir: PathBuf) -> std::io::Result<Self> {
        let path = dir.join("hosts.json");
        let hosts = match fs::read(&path) {
            Ok(b) => serde_json::from_slice::<Vec<Host>>(&b)
                .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Vec::new(),
            Err(e) => return Err(e),
        };
        Ok(Self {
            background: Default::default(),
            uploads: Default::default(),
            config: Arc::new(StdMutex::new(Config {
                path,
                hosts,
                pending: HashMap::new(),
            })),
            sessions: Arc::new(Mutex::new(HashMap::new())),
            retiring: Arc::new(Mutex::new(HashMap::new())),
            credential_locks: Arc::new(Mutex::new(HashMap::new())),
            credential_changes: tokio::sync::broadcast::channel(64).0,
        })
    }
    async fn note_credentials_changed(&self, host_id: &str) {
        for session in self.sessions.lock().await.values() {
            if let Some(control) = session.file_control.as_ref() {
                control.note_credentials_changed(host_id);
            }
        }
        let _ = self.credential_changes.send(host_id.to_owned());
    }
    pub(crate) async fn cancel_for_renderer_rebind(&self) -> Vec<String> {
        let cores = crate::terminal_core::close_all();
        let sessions = {
            let mut active = self.sessions.lock().await;
            let mut retiring = self.retiring.lock().await;
            drain_sessions(&mut active, &mut retiring)
        };
        for session in &sessions {
            session.renderer_gone.send_replace(true);
            session.cancel.send_replace(true);
            session.output_credits.close();
            session.handle.forward_agent.close();
        }
        // Cancellation makes each tmux actor end control mode before closing its
        // channel. Disconnecting first would strand the client on tmux < 3.8.
        let bindings = sessions
            .iter()
            .filter_map(|session| {
                session
                    .bindings
                    .tmux
                    .lock()
                    .ok()
                    .and_then(|tmux| tmux.clone())
            })
            .collect::<Vec<_>>();
        let _ = timeout(
            crate::tmux_jump::RETIREMENT,
            futures_util::future::join_all(bindings.iter().map(|binding| binding.retired())),
        )
        .await;
        let mut seen = std::collections::HashSet::new();
        let mut disconnects = tokio::task::JoinSet::new();
        for session in &sessions {
            for handle in session.ssh_handles() {
                if seen.insert(Arc::as_ptr(&handle) as usize) {
                    disconnects.spawn(async move {
                        let _ = timeout(
                            Duration::from_secs(2),
                            handle.disconnect(
                                russh::Disconnect::ByApplication,
                                "Renderer replaced",
                                "en",
                            ),
                        )
                        .await;
                    });
                }
            }
        }
        while disconnects.join_next().await.is_some() {}
        for session in sessions {
            let mut finished = session.finished.subscribe();
            let done = *finished.borrow();
            if !done {
                let _ = finished.wait_for(|done| *done).await;
            }
        }
        self.retiring
            .lock()
            .await
            .retain(|_, session| !*session.renderer_gone.borrow());
        cores
    }
    fn config(&self) -> Result<std::sync::MutexGuard<'_, Config>> {
        self.config
            .lock()
            .map_err(|_| SshError::new("storage", "Host storage lock failed"))
    }
    pub(crate) fn host(&self, id: &str) -> Result<Host> {
        self.config()?
            .hosts
            .iter()
            .find(|h| h.id == id)
            .cloned()
            .ok_or_else(|| SshError::new("missing_host", "Host no longer exists"))
    }
    pub(crate) fn launch_hosts(&self, id: &str) -> std::result::Result<Vec<Host>, String> {
        let config = self
            .config()
            .map_err(|_| crate::desktop_launch::HOST_INVALID)?;
        let find = |id: &str| {
            let mut matches = config.hosts.iter().filter(|host| host.id == id);
            let host = matches.next().ok_or(crate::desktop_launch::HOST_MISSING)?;
            if matches.next().is_some() {
                return Err(crate::desktop_launch::HOST_AMBIGUOUS);
            }
            host.validate()
                .map_err(|_| crate::desktop_launch::HOST_INVALID)?;
            Ok(host.clone())
        };
        let host = find(id)?;
        let mut result = vec![host.clone()];
        if let Some(jump_id) = &host.jump_host_id {
            let jump = find(jump_id)?;
            if jump.id == host.id || jump.jump_host_id.is_some() {
                return Err(crate::desktop_launch::HOST_INVALID.into());
            }
            result.push(jump);
        }
        Ok(result)
    }
    pub(crate) fn sync_snapshot(&self) -> Result<Vec<Host>> {
        Ok(self.config()?.hosts.clone())
    }
    pub(crate) fn sync_add_hosts(
        &self,
        expected: &[Host],
        additions: Vec<Host>,
        enroll_pins: &[Host],
    ) -> Result<()> {
        let mut config = self.config()?;
        if serde_json::to_vec(&config.hosts)? != serde_json::to_vec(expected)? {
            return Err(SshError::new(
                "sync_conflict",
                "Local hosts changed. Fetch and review a new sync preview.",
            ));
        }
        let mut hosts = config.hosts.clone();
        for imported in enroll_pins {
            imported.validate()?;
            let pin = imported.fingerprint.as_ref().ok_or_else(|| {
                SshError::new("sync_conflict", "An imported fingerprint is missing")
            })?;
            if let Some(local) = hosts.iter().find(|h| h.id == imported.id) {
                if local.hostname != imported.hostname
                    || local.port != imported.port
                    || local.username != imported.username
                    || local.jump_host_id != imported.jump_host_id
                    || local.forward_agent != imported.forward_agent
                {
                    return Err(SshError::new(
                        "sync_conflict",
                        "The imported host identity differs from the local profile",
                    ));
                }
            }
            for local in hosts
                .iter_mut()
                .filter(|h| h.identity() == imported.identity())
            {
                if local
                    .fingerprint
                    .as_ref()
                    .is_some_and(|existing| existing != pin)
                {
                    return Err(SshError::new(
                        "sync_conflict",
                        "A local verified fingerprint differs; sync will not replace it",
                    ));
                }
                local.fingerprint = Some(pin.clone());
            }
        }
        for mut host in additions {
            host.validate()?;
            host.biometric_unlock = false;
            if hosts.iter().any(|saved| saved.id == host.id) {
                return Err(SshError::new("sync_conflict", "A sync host already exists"));
            }
            if let Some(saved) = hosts
                .iter()
                .find(|saved| saved.identity() == host.identity())
            {
                if host.fingerprint.is_some() && saved.fingerprint != host.fingerprint {
                    return Err(SshError::new("sync_conflict", "A local host pin differs. Verify that host locally before importing credentials."));
                }
                host.fingerprint = saved.fingerprint.clone();
            }
            host.credentials_stored = false;
            hosts.push(host);
        }
        for host in &hosts {
            crate::routing::validate(host, &hosts)?;
        }
        config.persist(&hosts)?;
        config.hosts = hosts;
        Ok(())
    }
    pub(crate) async fn credential_guard(&self, id: &str) -> crate::vault::CredentialGuard {
        let lock = self
            .credential_locks
            .lock()
            .await
            .entry(id.to_owned())
            .or_default()
            .clone();
        Arc::new(lock.lock_owned().await)
    }
    pub(crate) fn mark_credentials(&self, id: &str, stored: bool) -> Result<()> {
        let mut config = self.config()?;
        let mut hosts = config.hosts.clone();
        let host = hosts
            .iter_mut()
            .find(|host| host.id == id)
            .ok_or_else(|| SshError::new("missing_host", "Host no longer exists"))?;
        host.credentials_stored = stored;
        config.persist(&hosts)?;
        config.hosts = hosts;
        Ok(())
    }
    pub(crate) async fn session(&self, id: &str) -> Result<Arc<Session>> {
        self.sessions
            .lock()
            .await
            .get(id)
            .cloned()
            .filter(|session| !*session.cancel.borrow())
            .ok_or_else(|| SshError::new("disconnected", "Session is disconnected"))
    }
}

#[tauri::command]
pub fn list_hosts(lease: AccessLease, state: State<'_, AppState>) -> AccessResult<Vec<Host>> {
    lease.run_sync(|| Ok(state.config()?.hosts.clone()))
}
// Only offer or select a setup default for the saved host this connection used.
fn setup_host<'a>(hosts: &'a mut [Host], origin: &Host) -> Option<&'a mut Host> {
    hosts.iter_mut().find(|host| {
        host.id == origin.id
            && host.identity() == origin.identity()
            && host.username == origin.username
            && host.jump_host_id == origin.jump_host_id
            && host.fingerprint == origin.fingerprint
            && host.default_multiplexer.is_none()
            && host.default_multiplexer_next.is_none()
    })
}

pub(crate) fn can_select_setup_default(state: &AppState, session: &Session) -> Result<bool> {
    let handle = session.control_handle()?;
    let Some(origin) = handle.origin() else {
        return Ok(false);
    };
    Ok(setup_host(&mut state.config()?.hosts, origin).is_some())
}

pub(crate) fn set_setup_managed_herdr(state: &AppState, origin: &Host) -> Result<bool> {
    let mut config = state.config()?;
    let mut hosts = config.hosts.clone();
    let Some(host) = setup_host(&mut hosts, origin) else {
        return Ok(false);
    };
    host.default_multiplexer = Some(DefaultMultiplexer {
        kind: crate::multiplexer::MultiplexerKind::Herdr,
        name: "main".to_owned(),
        backend: Some(crate::herdr_backend::HerdrBackend::Managed),
    });
    config.persist(&hosts)?;
    config.hosts = hosts;
    Ok(true)
}

#[tauri::command]
pub async fn save_host(
    lease: AccessLease,

    app: tauri::AppHandle,
    state: State<'_, AppState>,
    host: Host,
) -> AccessResult<Host> {
    lease
        .run(async {
            let _guard = state.credential_guard(&host.id).await;
            let state = state.inner().clone();
            crate::vault::credential_worker(_guard, lease.clone(), move || {
                host.validate()?;
                {
                    let config = state.config()?;
                    crate::routing::validate(&host, &config.hosts)?;
                    validate_protection_change(&host, &config.hosts)?;
                }
                if state.host(&host.id).ok().is_some_and(|old| {
                    old.credentials_stored
                        && (old.hostname != host.hostname
                            || old.port != host.port
                            || old.username != host.username
                            || old.jump_host_id != host.jump_host_id
                            || old.forward_agent != host.forward_agent)
                }) {
                    crate::vault::remove(&app, &host.id)
                        .map_err(|message| SshError::new("storage", message))?;
                    state.mark_credentials(&host.id, false)?;
                }
                save_host_inner(&state, host)
            })
            .await
            .map_err(|_| SshError::new("storage", "Host update failed"))?
        })
        .await
}
fn validate_protection_change(host: &Host, hosts: &[Host]) -> Result<()> {
    if hosts.iter().any(|old| {
        old.id == host.id && old.credentials_stored && old.biometric_unlock != host.biometric_unlock
    }) {
        return Err(SshError::new("credential_policy_change", "Forget saved credentials before changing biometric protection. This preserves your saved identity until you explicitly remove it."));
    }
    Ok(())
}
fn save_host_inner(state: &AppState, mut host: Host) -> Result<Host> {
    host.validate()?;
    let mut config = state.config()?;
    crate::routing::validate(&host, &config.hosts)?;
    validate_protection_change(&host, &config.hosts)?;
    host.credentials_stored = config
        .hosts
        .iter()
        .find(|old| old.id == host.id)
        .is_some_and(|old| old.credentials_stored);
    // Pins are native-owned and shared by address/port, never accepted from the UI.
    host.fingerprint = config
        .hosts
        .iter()
        .find(|h| h.identity() == host.identity() && h.fingerprint.is_some())
        .and_then(|h| h.fingerprint.clone());
    let mut hosts = config.hosts.clone();
    if let Some(old) = hosts.iter_mut().find(|h| h.id == host.id) {
        *old = host.clone();
    } else {
        hosts.push(host.clone());
    }
    config.persist(&hosts)?;
    config.hosts = hosts;
    config.pending.remove(&host.id);
    Ok(host)
}
#[tauri::command]
pub async fn delete_host(
    lease: AccessLease,

    app: tauri::AppHandle,
    state: State<'_, AppState>,
    host_id: String,
) -> AccessResult<()> {
    lease
        .run(async {
            let _guard = state.credential_guard(&host_id).await;
            let state = state.inner().clone();
            crate::vault::credential_worker(_guard, lease.clone(), move || {
                delete_host_record(&state, &host_id, |id| crate::vault::remove(&app, id))
            })
            .await
            .map_err(|_| SshError::new("storage", "Host deletion failed"))?
        })
        .await
}
/// Saved credentials leave the OS store before the host record, so a failed
/// removal keeps the host and its `credentialsStored` flag for an explicit retry.
pub(crate) fn delete_host_record(
    state: &AppState,
    host_id: &str,
    remove_credentials: impl FnOnce(&str) -> std::result::Result<(), String>,
) -> Result<()> {
    if state
        .config()?
        .hosts
        .iter()
        .any(|host| host.jump_host_id.as_deref() == Some(host_id))
    {
        return Err(SshError::new(
            "host_in_use",
            "Remove routes using this bastion before deleting it",
        ));
    }
    if state.host(host_id)?.credentials_stored {
        remove_credentials(host_id).map_err(|message| SshError::new("storage", message))?;
    }
    remove_host_metadata(state, host_id)
}
fn remove_host_metadata(state: &AppState, host_id: &str) -> Result<()> {
    let mut config = state.config()?;
    if config
        .hosts
        .iter()
        .any(|host| host.jump_host_id.as_deref() == Some(host_id))
    {
        return Err(SshError::new("host_in_use", "A route now uses this bastion. Remove that route and retry deleting the host; saved credentials may already have been removed."));
    }
    let hosts = config
        .hosts
        .iter()
        .filter(|h| h.id != host_id)
        .cloned()
        .collect::<Vec<_>>();
    config.persist(&hosts)?;
    config.hosts = hosts;
    config.pending.remove(host_id);
    Ok(())
}
#[tauri::command]
pub fn trust_host_key(
    lease: AccessLease,
    state: State<'_, AppState>,
    launch: State<'_, crate::desktop_launch::LaunchState>,
    launch_receipt: Option<String>,
    host_id: String,
    fingerprint: String,
) -> AccessResult<()> {
    lease.run_sync(|| {
        let expected = launch_receipt
            .as_deref()
            .map(|receipt| launch.trust_binding(receipt, &lease, &host_id))
            .transpose()?;
        trust_host_key_inner(&state, host_id, fingerprint.clone(), expected.as_ref())?;
        if let (Some(receipt), Some(expected)) = (launch_receipt.as_deref(), expected) {
            launch.accepted_trust(receipt, &lease, &expected, &fingerprint)?;
        }
        Ok(())
    })
}
fn trust_host_key_inner(
    state: &AppState,
    host_id: String,
    fingerprint: String,
    expected: Option<&Host>,
) -> Result<()> {
    let mut config = state.config()?;
    let host = config
        .hosts
        .iter()
        .find(|h| h.id == host_id)
        .ok_or_else(|| SshError::new("missing_host", "Host no longer exists"))?;
    if expected.is_some_and(|expected| {
        expected.id != host.id || expected.credential_binding() != host.credential_binding()
    }) {
        return Err(SshError::new(
            crate::desktop_launch::HOST_CHANGED,
            crate::desktop_launch::HOST_CHANGED,
        ));
    }
    let pending = config
        .pending
        .get(&host_id)
        .ok_or_else(|| SshError::new("invalid_trust", "Connect first to inspect the server key"))?;
    if pending.0 != host.hostname
        || pending.1 != host.port
        || pending.2 != fingerprint
        || host.fingerprint.is_some()
    {
        return Err(SshError::new(
            "invalid_trust",
            "The host or key changed. Reconnect and verify again.",
        ));
    }
    let identity = (host.hostname.clone(), host.port);
    let mut hosts = config.hosts.clone();
    for h in &mut hosts {
        if h.hostname == identity.0 && h.port == identity.1 {
            h.fingerprint = Some(fingerprint.clone());
        }
    }
    config.persist(&hosts)?;
    config.hosts = hosts;
    config.pending.remove(&host_id);
    Ok(())
}

pub(crate) struct HostVerifier {
    expected: Option<String>,
    observed: Arc<StdMutex<Option<String>>>,
    _jump: Option<Arc<SshHandle>>,
    forward_agent: crate::forward_agent::ForwardAgent,
}
impl client::Handler for HostVerifier {
    type Error = russh::Error;
    async fn check_server_key(
        &mut self,
        key: &PublicKeyOrCertificate,
    ) -> std::result::Result<bool, Self::Error> {
        let fingerprint = key.public_key().fingerprint(HashAlg::Sha256).to_string();
        if let Ok(mut observed) = self.observed.lock() {
            *observed = Some(fingerprint.clone());
        }
        Ok(self.expected.as_ref() == Some(&fingerprint))
    }
    async fn server_channel_open_agent_forward(
        &mut self,
        channel: russh::Channel<client::Msg>,
        reply: client::ChannelOpenHandle,
        _: &mut client::Session,
    ) -> std::result::Result<(), Self::Error> {
        self.forward_agent.accept(channel, reply).await;
        Ok(())
    }
}
pub(crate) struct SshHandle {
    handle: Arc<client::Handle<HostVerifier>>,
    open_slots: Arc<Semaphore>,
    open_wait_slots: Arc<Semaphore>,
    pub(crate) herdr_unix: std::sync::atomic::AtomicU8,
    /// The Herdr this connection runs, fixed on its first Herdr use.
    pub(crate) herdr_backend: crate::herdr_backend::Capture,
    pub(crate) host_probe: crate::companion::HostProbe,
    /// Set once the server refuses the `sftp` subsystem; a new connection asks again.
    sftp_refused: std::sync::atomic::AtomicBool,
    /// Execs started on this connection, so a test can assert how many a user action costs.
    #[cfg(test)]
    pub(crate) execs: std::sync::atomic::AtomicU64,
    open_owner_gone: watch::Sender<bool>,
    forward_agent: crate::forward_agent::ForwardAgent,
    pub(crate) peer_address: Option<std::net::SocketAddr>,
    origin: Option<Host>,
}
impl SshHandle {
    pub(crate) fn agent_forwarding_enabled(&self) -> bool {
        self.forward_agent.enabled()
    }
    /// The saved host this connection was verified against, when it was opened for one.
    pub(crate) fn origin(&self) -> Option<&Host> {
        self.origin.as_ref()
    }
}
impl std::ops::Deref for SshHandle {
    type Target = client::Handle<HostVerifier>;
    fn deref(&self) -> &Self::Target {
        &self.handle
    }
}
impl Drop for SshHandle {
    fn drop(&mut self) {
        self.open_owner_gone.send_replace(true);
        self.forward_agent.close();
    }
}
pub(crate) struct Session {
    pub(crate) handle: Arc<SshHandle>,
    pub(crate) bindings: crate::bindings::Bindings,
    file_control: Option<file_control::Control>,
    /// What names the host process above a Mosh or ET session's shell: the `mosh-server` pid its bootstrap reported, or
    /// the variable its `etterminal` was started with (see `pty_foreground`).
    pub(crate) shell_server: std::sync::OnceLock<String>,
    /// The `LAZYSH_TERMINAL` identifier of a session [`agent_terminal`] started: it shares its connection with other
    /// terminals, and this names which one is its own.
    pub(crate) launched_terminal: std::sync::OnceLock<String>,
    pub(crate) access: AccessState,
    creation: AccessLease,
    adopted: std::sync::atomic::AtomicBool,
    adoption: tokio::sync::Notify,
    input: mpsc::Sender<Input>,
    output_credits: Semaphore,
    output_inflight: StdMutex<u32>,
    /// Set when the native terminal core consumes this session's output instead of the WebView.
    core: crate::terminal_core::CoreSlot,
    /// Reads what the host prints for a sign-in callback on `localhost`.
    auth_hints: crate::auth_hints::SessionHints,
    renderer_gone: watch::Sender<bool>,
    finished: watch::Sender<bool>,
    pub(crate) cancel: watch::Sender<bool>,
    validate_size: fn(u32, u32) -> Result<()>,
}
impl Session {
    /// Queues input for this session's writer, which drops it when the lease is no longer valid.
    pub(crate) fn queue_input(
        &self,
        data: crate::terminal_input::InputSequence,
        lease: AccessLease,
    ) -> bool {
        self.input.try_send(Input::Data(data, lease)).is_ok()
    }
    /// Whether the session's interactive shell runs on this connection: a Mosh or ET shell runs on another one.
    pub(crate) fn shell_on_this_connection(&self) -> bool {
        self.file_control.is_none()
    }
    /// The SSH connection that host-side tunnels open channels on: the retained control
    /// connection of a Mosh session (which may have been restored), else the session's own.
    pub(crate) fn control_handle(&self) -> Result<Arc<SshHandle>> {
        match &self.file_control {
            Some(control) => control.current(),
            None => Ok(self.handle.clone()),
        }
    }
    fn ssh_handles(&self) -> Vec<Arc<SshHandle>> {
        let mut handles = vec![self.handle.clone()];
        if let Some(control) = &self.file_control {
            for current in control.for_shutdown() {
                if !handles.iter().any(|handle| Arc::ptr_eq(&current, handle)) {
                    handles.push(current);
                }
            }
        }
        handles
    }
    async fn close_file_control(&self) {
        for handle in self.ssh_handles().into_iter().skip(1) {
            close_failed_connect(&handle).await;
        }
    }
    fn new(
        handle: Arc<SshHandle>,
        input: mpsc::Sender<Input>,
        cancel: watch::Sender<bool>,
        creation: AccessLease,
        validate_size: fn(u32, u32) -> Result<()>,
    ) -> Self {
        let ssh_port = handle.origin.as_ref().map(|host| host.port);
        Self {
            handle,
            bindings: crate::bindings::Bindings::default(),
            file_control: None,
            shell_server: Default::default(),
            launched_terminal: Default::default(),
            input,
            cancel,
            validate_size,
            output_credits: Semaphore::new(OUTPUT_WINDOW as usize),
            output_inflight: StdMutex::new(0),
            core: Default::default(),
            auth_hints: crate::auth_hints::SessionHints::new(ssh_port),
            renderer_gone: watch::channel(false).0,
            finished: watch::channel(false).0,
            access: creation.state(),
            creation,
            adopted: std::sync::atomic::AtomicBool::new(false),
            adoption: tokio::sync::Notify::new(),
        }
    }
}

/// Register the terminal and, if the renderer offered a core for `events`, route its output there
/// before the first byte is read; the core's credit returns into this session's output window.
async fn register_with_core(
    state: &AppState,
    session: &Arc<Session>,
    events: &Channel<SshEvent>,
) -> Result<String> {
    let core = crate::terminal_core::prepare(events)
        .map_err(|message| SshError::new("native_terminal", message))?;
    let id = register_terminal(state, session).await?;
    if let Some(core) = core {
        attach_core(core, &id, session);
    }
    Ok(id)
}
/// The core's output credit returns to the session's window and its replies and encoded input go
/// to the session's own input queue, which re-checks every lease before a byte reaches the transport.
fn attach_core(core: crate::terminal_core::Prepared, id: &str, session: &Arc<Session>) {
    use crate::terminal_core::{credit_to, input_to};
    core.attach(
        id,
        &session.core,
        credit_to(session, acknowledge),
        input_to(session, queue_core_input),
    );
}
fn queue_core_input(
    session: &Session,
    bytes: Vec<u8>,
    lease: &AccessLease,
) -> std::result::Result<(), String> {
    session
        .input
        .try_send(Input::Data(bytes.into(), lease.clone()))
        .map_err(|error| error.to_string())
}
async fn register_terminal(state: &AppState, session: &Arc<Session>) -> Result<String> {
    let id = uuid::Uuid::new_v4().to_string();
    {
        let mut active = state.sessions.lock().await;
        session
            .creation
            .with_current(|| active.insert(id.clone(), session.clone()))?;
    }
    watch_adoption(state, &id, session);
    Ok(id)
}
async fn retire_session(
    active: &Mutex<HashMap<String, Arc<Session>>>,
    retiring: &Mutex<HashMap<String, Arc<Session>>>,
    id: &str,
    session: &Arc<Session>,
) {
    session.close_file_control().await;
    let mut active = active.lock().await;
    let mut retired = retiring.lock().await;
    active.remove(id);
    if !*session.renderer_gone.borrow() {
        retired.insert(id.to_owned(), session.clone());
    }
}
pub(crate) async fn adoption_revoked(
    adopted: &std::sync::atomic::AtomicBool,
    adoption: &tokio::sync::Notify,
    cancellation: &mut watch::Receiver<bool>,
    creation: &AccessLease,
) -> bool {
    if adopted.load(std::sync::atomic::Ordering::SeqCst) || *cancellation.borrow() {
        return false;
    }
    tokio::select! {biased;
        _=adoption.notified()=>false,
        _=cancellation.changed()=>false,
        _=creation.cancelled()=>!adopted.load(std::sync::atomic::Ordering::SeqCst),
    }
}
pub(crate) fn drain_sessions<T>(
    active: &mut HashMap<String, T>,
    retiring: &mut HashMap<String, T>,
) -> Vec<T> {
    active
        .drain()
        .chain(retiring.drain())
        .map(|(_, session)| session)
        .collect()
}

fn watch_adoption(state: &AppState, id: &str, session: &Arc<Session>) {
    let session = session.clone();
    let sessions = state.sessions.clone();
    let retiring = state.retiring.clone();
    let id = id.to_owned();
    tauri::async_runtime::spawn(async move {
        let mut cancellation = session.cancel.subscribe();
        if adoption_revoked(
            &session.adopted,
            &session.adoption,
            &mut cancellation,
            &session.creation,
        )
        .await
        {
            session.cancel.send_replace(true);
            session.output_credits.close();
            session.core.discard();
            retire_session(&sessions, &retiring, &id, &session).await;
        }
    });
}
fn mark_adopted(session: &Session, request: &AccessLease) -> Result<()> {
    request.check()?;
    if *session.cancel.borrow() {
        return Err(SshError::new("disconnected", "Session closed"));
    }
    session.creation.with_current(|| {
        session
            .adopted
            .store(true, std::sync::atomic::Ordering::SeqCst);
        session.adoption.notify_one();
    })?;
    Ok(())
}
#[tauri::command]
pub async fn adopt_session(
    lease: AccessLease,
    state: State<'_, AppState>,
    local_state: State<'_, crate::local::LocalState>,
    session_id: String,
) -> AccessResult<()> {
    lease
        .run(async {
            let session = state.sessions.lock().await.get(&session_id).cloned();
            if let Some(session) = session {
                mark_adopted(&session, &lease)
            } else if crate::local::adopt(&local_state, &session_id, &lease)? {
                Ok(())
            } else {
                Err(SshError::new("disconnected", "Session is disconnected"))
            }
        })
        .await
}
struct SessionCompletion {
    finished: watch::Sender<bool>,
    armed: bool,
}
impl SessionCompletion {
    fn new(finished: watch::Sender<bool>) -> Self {
        Self {
            finished,
            armed: true,
        }
    }
    fn finish(mut self) {
        self.finished.send_replace(true);
        self.armed = false;
    }
}
impl Drop for SessionCompletion {
    fn drop(&mut self) {
        if self.armed {
            self.finished.send_replace(true);
        }
    }
}
// A cancelled native-start future must not leave its readiness worker running.
struct PendingTerminal {
    session: Arc<Session>,
    armed: bool,
}
impl Drop for PendingTerminal {
    fn drop(&mut self) {
        if self.armed {
            self.session.cancel.send_replace(true);
            self.session.output_credits.close();
            self.session.core.discard();
        }
    }
}
pub(crate) enum Input {
    Data(crate::terminal_input::InputSequence, AccessLease),
    Resize(u32, u32, AccessLease),
}
#[derive(Clone, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
// The core's event stream is built only with the `native-terminal` feature.
#[cfg_attr(not(native_terminal_core), allow(dead_code))]
pub enum SshEvent {
    HostToolsRestored,
    HostToolsStatus,
    PaneFocusChanged,
    Data {
        data: Vec<u8>,
    },
    /// `lost` marks a transport that dropped without the remote ending the session,
    /// so the renderer may reconnect; a remote exit or local close leaves it false.
    Closed {
        message: String,
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        lost: bool,
    },
    /// The host printed a sign-in address whose callback is `localhost` (#1510). A sighting only.
    #[serde(rename = "authHint")]
    AuthHint {
        hint: crate::auth_hints::Hint,
    },
    /// The native core's event stream (#1321), on the Channel the core was opened with, in the shape of the
    /// client's `NativeCoreEvent`: the screen changed (at most once per read of its state, a doorbell to pull a
    /// snapshot), and what the program reported, decoded and bounded by the core.
    Changed,
    Title {
        title: String,
    },
    Bell,
    Cwd {
        path: String,
    },
    Clipboard {
        text: String,
    },
    /// The Mosh display stopped following the transport: `invalid-frame` or `partial-frame` (the client's `TerminalFailure`).
    Failure {
        reason: &'static str,
    },
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Connected {
    pub(crate) session_id: String,
}

#[cfg(test)]
async fn authenticate(
    state: &AppState,
    host: &Host,
    password: Option<String>,
    private_key: Option<String>,
    passphrase: Option<String>,
) -> Result<SshHandle> {
    let credentials = crate::vault::Credentials {
        password,
        private_key,
        passphrase,
    };
    let handle = verified_connection(state, host).await?;
    authenticate_handle(
        handle,
        host,
        credentials.password.clone(),
        credentials.private_key.clone(),
        credentials.passphrase.clone(),
    )
    .await
}

fn connection_error(error: std::io::Error, reason: Option<ConnectReason>) -> SshError {
    SshError::new("ssh_error", error).with_connect_reason(reason)
}

async fn connect_socket(hostname: &str, port: u16) -> Result<tokio::net::TcpStream> {
    let addresses: Vec<_> = tokio::net::lookup_host((hostname, port))
        .await
        .map_err(|error| connection_error(error, Some(ConnectReason::Lookup)))?
        .collect();
    if addresses.is_empty() {
        return Err(connection_error(
            std::io::Error::new(std::io::ErrorKind::NotFound, "No addresses resolved"),
            Some(ConnectReason::Lookup),
        ));
    }
    tokio::net::TcpStream::connect(addresses.as_slice())
        .await
        .map_err(|error| {
            let reason = (error.kind() == std::io::ErrorKind::ConnectionRefused)
                .then_some(ConnectReason::Refused);
            connection_error(error, reason)
        })
}

pub(crate) async fn verified_connection(state: &AppState, host: &Host) -> Result<SshHandle> {
    let stream = timeout(OP_TIMEOUT, connect_socket(&host.hostname, host.port))
        .await
        .map_err(|_| SshError::new("timeout", "SSH connection timed out"))??;
    stream.set_nodelay(true)?;
    let address = stream.peer_addr()?;
    let mut handle = verified_connection_on_stream(state, host, stream, None).await?;
    handle.peer_address = Some(address);
    Ok(handle)
}

/// A silent transport is declared lost after this many unanswered keepalives, so a
/// dead route surfaces within about a minute instead of waiting for TCP to give up.
const KEEPALIVE_INTERVAL: Duration = Duration::from_secs(15);
const KEEPALIVE_MAX: usize = 3;

pub(crate) async fn verified_connection_on_stream<R>(
    state: &AppState,
    host: &Host,
    stream: R,
    jump: Option<Arc<SshHandle>>,
) -> Result<SshHandle>
where
    R: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
{
    let observed = Arc::new(StdMutex::new(None));
    let forward_agent = crate::forward_agent::ForwardAgent::default();
    let verifier = HostVerifier {
        expected: host.fingerprint.clone(),
        observed: observed.clone(),
        _jump: jump,
        forward_agent: forward_agent.clone(),
    };
    let config = Arc::new(client::Config {
        keepalive_interval: Some(KEEPALIVE_INTERVAL),
        keepalive_max: KEEPALIVE_MAX,
        ..Default::default()
    });
    let result = timeout(OP_TIMEOUT, client::connect_stream(config, stream, verifier)).await;
    let handle = match result {
        Ok(Ok(handle)) => handle,
        other => {
            let fingerprint = observed
                .lock()
                .map_err(|_| SshError::new("ssh_error", "Key verification failed"))?
                .clone();
            if let Some(fingerprint) = fingerprint {
                if host.fingerprint.as_ref() != Some(&fingerprint) {
                    let changed = host.fingerprint.is_some();
                    if !changed {
                        let mut config = state.config()?;
                        if config.hosts.iter().any(|h| {
                            h.id == host.id
                                && h.identity() == host.identity()
                                && h.fingerprint.is_none()
                        }) {
                            config.pending.insert(
                                host.id.clone(),
                                (host.hostname.clone(), host.port, fingerprint.clone()),
                            );
                        }
                    }
                    return Err(SshError::new(
                        if changed {
                            "host_key_changed"
                        } else {
                            "unknown_host_key"
                        },
                        if changed {
                            "The server key changed. Connection refused; verify the server independently before replacing this host."
                        } else {
                            "Verify this SHA256 fingerprint with your server before trusting it."
                        },
                    )
                    .with_fingerprint(fingerprint)
                    .for_host(&host.id));
                }
            }
            return match other {
                Ok(Err(e)) => Err(e.into()),
                Err(_) => Err(SshError::new("timeout", "SSH connection timed out")),
                _ => unreachable!(),
            };
        }
    };
    Ok(SshHandle {
        handle: Arc::new(handle),
        open_slots: Arc::new(Semaphore::new(4)),
        open_wait_slots: Arc::new(Semaphore::new(4)),
        herdr_unix: crate::herdr_path::new_cache(),
        herdr_backend: Default::default(),
        host_probe: Default::default(),
        sftp_refused: Default::default(),
        #[cfg(test)]
        execs: Default::default(),
        open_owner_gone: watch::channel(false).0,
        forward_agent,
        peer_address: None,
        origin: host
            .fingerprint
            .as_ref()
            .filter(|expected| {
                observed.lock().ok().and_then(|v| v.clone()).as_ref() == Some(expected)
            })
            .map(|_| host.clone()),
    })
}

#[cfg(test)]
pub(crate) async fn authenticate_handle(
    mut handle: SshHandle,
    host: &Host,
    password: Option<String>,
    private_key: Option<String>,
    passphrase: Option<String>,
) -> Result<SshHandle> {
    authenticate_handle_mut(&mut handle, host, password, private_key, passphrase).await?;
    Ok(handle)
}
async fn authenticate_handle_mut(
    handle: &mut SshHandle,
    host: &Host,
    password: Option<String>,
    private_key: Option<String>,
    passphrase: Option<String>,
) -> Result<()> {
    let password = password.map(Zeroizing::new);
    let private_key = private_key.map(Zeroizing::new);
    let passphrase = passphrase.map(Zeroizing::new);
    if host.forward_agent && private_key.as_ref().is_none_or(|key| key.is_empty()) {
        return Err(SshError::new(
            "forwarding_requires_key",
            "Agent forwarding requires the private key selected for this connection",
        ));
    }
    let transport = Arc::get_mut(&mut handle.handle).ok_or_else(|| {
        SshError::new(
            "connection_in_use",
            "Cannot authenticate a shared SSH transport",
        )
    })?;
    let mut selected_key = None;
    let auth = if let Some(key) = private_key.as_ref().filter(|k| !k.is_empty()) {
        let key = Arc::new(
            crate::identities::decode_identity(key, passphrase.as_ref().map(|s| s.as_str()))
                .map_err(|error| SshError::new(error.kind(), error.message()))?,
        );
        if host.forward_agent {
            selected_key = Some(key.clone());
        }
        let hash = transport.best_supported_rsa_hash().await?.flatten();
        timeout(
            OP_TIMEOUT,
            transport.authenticate_publickey(&host.username, PrivateKeyWithHashAlg::new(key, hash)),
        )
        .await
    } else if let Some(password) = password {
        timeout(
            OP_TIMEOUT,
            transport.authenticate_password(&host.username, password.as_str()),
        )
        .await
    } else {
        return Err(SshError::new(
            "credentials_required",
            "Enter a password or an OpenSSH private key",
        ));
    };
    let auth = auth.map_err(|_| SshError::new("timeout", "SSH authentication timed out"))??;
    if !auth.success() {
        return Err(SshError::new(
            "authentication_failed",
            "Authentication rejected by the server",
        ));
    }
    if let Some(key) = selected_key {
        handle.forward_agent.enable(key);
    }
    Ok(())
}
fn connection_cancelled() -> SshError {
    SshError::new("cancelled", "Connection cancelled")
}
pub(crate) async fn during_connect<T>(
    operation: &CredentialOperation,
    future: impl std::future::Future<Output = Result<T>>,
) -> Result<T> {
    tokio::select! {
        biased;
        _ = operation.cancelled() => Err(connection_cancelled()),
        result = future => { operation.check().map_err(|_| connection_cancelled())?; result }
    }
}
pub(crate) async fn close_failed_connect(handle: &SshHandle) {
    handle.forward_agent.close();
    let _ = timeout(
        Duration::from_secs(2),
        handle.disconnect(
            russh::Disconnect::ByApplication,
            "Connection cancelled or failed",
            "en",
        ),
    )
    .await;
}
struct PendingConnection {
    handle: Option<SshHandle>,
    retained: Option<Arc<dyn Send + Sync>>,
}
impl PendingConnection {
    async fn close(&mut self) {
        if let Some(handle) = self.handle.as_ref() {
            close_failed_connect(handle).await;
        }
        self.handle.take();
    }
    fn take(mut self) -> SshHandle {
        self.handle.take().unwrap()
    }
    async fn authenticate(
        &mut self,
        host: &Host,
        credentials: &crate::vault::Credentials,
        operation: &CredentialOperation,
    ) -> Result<()> {
        let result = during_connect(
            operation,
            authenticate_handle_mut(
                self.handle.as_mut().unwrap(),
                host,
                credentials.password.clone(),
                credentials.private_key.clone(),
                credentials.passphrase.clone(),
            ),
        )
        .await;
        if result.is_err() {
            self.close().await;
        }
        result
    }
}
impl Drop for PendingConnection {
    fn drop(&mut self) {
        if let Some(handle) = self.handle.take() {
            let retained = self.retained.take();
            tauri::async_runtime::spawn(async move {
                let _retained = retained;
                close_failed_connect(&handle).await;
            });
        }
    }
}
pub(crate) async fn authenticate_for_operation(
    handle: SshHandle,
    host: &Host,
    credentials: &crate::vault::Credentials,
    operation: &CredentialOperation,
) -> Result<SshHandle> {
    let mut pending = PendingConnection {
        handle: Some(handle),
        retained: None,
    };
    pending.authenticate(host, credentials, operation).await?;
    Ok(pending.take())
}

async fn locked_connect_host(
    state: &AppState,
    host_id: &str,
    attempt: Option<&crate::desktop_launch::HostAttempt>,
) -> Result<(Host, crate::vault::CredentialGuard)> {
    let guard = state.credential_guard(host_id).await;
    let host = state.host(host_id)?;
    if let Some(attempt) = attempt {
        attempt.check_host(&host)?;
    }
    Ok((host, guard))
}
struct AuthenticatedConnection {
    host: Host,
    _guard: crate::vault::CredentialGuard,
    credentials: crate::vault::Credentials,
    handle: Arc<SshHandle>,
}
#[allow(clippy::too_many_arguments)]
async fn authenticated_connection(
    app: tauri::AppHandle,
    state: &AppState,
    host_id: String,
    entered: crate::vault::Credentials,
    use_saved: bool,
    jump_credentials: Option<crate::vault::Credentials>,
    operation: &CredentialOperation,
    lease: &AccessLease,
    attempt: Option<&crate::desktop_launch::HostAttempt>,
    original: Option<&Host>,
    retained: Option<Arc<dyn Send + Sync>>,
    silent_recovery: bool,
) -> Result<AuthenticatedConnection> {
    let (host, guard) =
        during_connect(operation, locked_connect_host(state, &host_id, attempt)).await?;
    if let Some(original) = original {
        file_control::same_host(original, &host)?;
    }
    if silent_recovery {
        file_control::silent_recovery_host(
            original.ok_or_else(|| {
                SshError::new(
                    "ssh_control_unavailable",
                    "The original verified host is unavailable",
                )
            })?,
            &host,
        )?;
    }
    let handle = during_connect(
        operation,
        crate::routing::verified_target(
            app.clone(),
            state,
            &host,
            jump_credentials,
            operation,
            lease,
            attempt,
        ),
    )
    .await?;
    let mut pending = PendingConnection {
        handle: Some(handle),
        retained,
    };
    let credentials = if use_saved {
        match during_connect(operation, async {
            crate::vault::load_for_operation(
                app,
                host.clone(),
                operation.clone(),
                guard.clone(),
                lease.clone(),
            )
            .await
            .map_err(|message| SshError::new("storage", message))
        })
        .await
        {
            Ok(credentials) => credentials,
            Err(error) => {
                pending.close().await;
                return Err(error);
            }
        }
    } else {
        entered
    };
    pending.authenticate(&host, &credentials, operation).await?;
    Ok(AuthenticatedConnection {
        host,
        _guard: guard,
        credentials,
        handle: Arc::new(pending.take()),
    })
}
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn connect(
    lease: AccessLease,

    app: tauri::AppHandle,
    state: State<'_, AppState>,
    launch: State<'_, crate::desktop_launch::LaunchState>,
    launch_receipt: Option<String>,
    host_id: String,
    password: Option<String>,
    private_key: Option<String>,
    passphrase: Option<String>,
    remember_credentials: Option<bool>,
    use_saved_credentials: Option<bool>,
    jump_credentials: Option<crate::vault::Credentials>,
    cols: u32,
    rows: u32,
    events: Channel<SshEvent>,
) -> AccessResult<Connected> {
    lease
        .run(async {
            let attempt = launch_receipt
                .as_deref()
                .map(|receipt| launch.begin_host(receipt, &lease, &host_id))
                .transpose()?;
            let operation = app.vault().operation();
            let entered = crate::vault::Credentials {
                password,
                private_key,
                passphrase,
            };
            check_size(cols, rows)?;
            let AuthenticatedConnection {
                host,
                _guard,
                credentials,
                handle,
            } = authenticated_connection(
                app.clone(),
                &state,
                host_id.clone(),
                entered,
                use_saved_credentials.unwrap_or(false),
                jump_credentials,
                &operation,
                &lease,
                attempt.as_ref(),
                None,
                None,
                false,
            )
            .await?;
            let (channel, initial) = match during_connect(
                &operation,
                open_terminal_for(&handle, &lease, cols, rows, None),
            )
            .await
            {
                Ok(terminal) => terminal,
                Err(error) => {
                    close_failed_connect(&handle).await;
                    return Err(error);
                }
            };
            if remember_credentials.unwrap_or(false) {
                if operation.check().is_err() {
                    close_failed_connect(&handle).await;
                    return Err(connection_cancelled());
                }
                if let Err(error) = state.mark_credentials(&host_id, true) {
                    let _ = handle
                        .disconnect(
                            russh::Disconnect::ByApplication,
                            "Credential metadata failed",
                            "en",
                        )
                        .await;
                    return Err(error);
                }
                if let Err(message) = crate::vault::save_for_operation(
                    app.clone(),
                    host.clone(),
                    credentials,
                    operation.clone(),
                    _guard.clone(),
                    lease.clone(),
                )
                .await
                {
                    if !host.credentials_stored {
                        let vault_app = app.clone();
                        let vault_host = host_id.clone();
                        let cleanup_guard = _guard.clone();
                        if matches!(
                            tauri::async_runtime::spawn_blocking(move || {
                                let _guard = cleanup_guard;
                                crate::vault::remove(&vault_app, &vault_host)
                            })
                            .await,
                            Ok(Ok(()))
                        ) {
                            let _ = state.mark_credentials(&host_id, false);
                        }
                    }
                    let _ = handle
                        .disconnect(
                            russh::Disconnect::ByApplication,
                            "Credential storage failed",
                            "en",
                        )
                        .await;
                    return Err(SshError::new("storage", message));
                }
            }
            if remember_credentials.unwrap_or(false) {
                state.note_credentials_changed(&host_id).await;
            }
            if operation.check().is_err() {
                close_failed_connect(&handle).await;
                return Err(connection_cancelled());
            }
            if let Some(attempt) = &attempt {
                if let Err(error) = attempt.check_host(&host) {
                    close_failed_connect(&handle).await;
                    return Err(error);
                }
            }
            let connected =
                spawn_terminal(&state, lease.clone(), handle, channel, initial, events).await?;
            if operation.check().is_err() {
                let _ = disconnect_inner(&state, connected.session_id).await;
                return Err(connection_cancelled());
            }
            if let Some(attempt) = attempt {
                attempt.finish();
            }
            Ok(connected)
        })
        .await
}
pub(crate) async fn request_ok(channel: &mut russh::Channel<client::Msg>) -> Result<Vec<u8>> {
    timeout(OP_TIMEOUT, async {
        let mut initial = Vec::new();
        loop {
            match channel.wait().await {
                Some(ChannelMsg::Success) => return Ok(initial),
                Some(ChannelMsg::Data { data }) => {
                    initial.extend_from_slice(&data);
                    if initial.len() > FILE_LIMIT as usize {
                        return Err(SshError::new(
                            "output_too_large",
                            "Initial terminal output exceeds 1 MiB",
                        ));
                    }
                }
                Some(ChannelMsg::Failure)
                | None
                | Some(ChannelMsg::Close)
                | Some(ChannelMsg::Eof) => {
                    return Err(SshError::new(
                        "terminal_rejected",
                        "Server rejected the terminal request",
                    ))
                }
                _ => {}
            }
        }
    })
    .await
    .map_err(|_| SshError::new("timeout", "Terminal request timed out"))?
}
#[allow(clippy::too_many_arguments)]
#[cfg(test)]
async fn start_session(
    state: &AppState,
    host_id: String,
    password: Option<String>,
    private_key: Option<String>,
    passphrase: Option<String>,
    cols: u32,
    rows: u32,
    events: Channel<SshEvent>,
) -> Result<Connected> {
    check_size(cols, rows)?;
    let host = state.host(&host_id)?;
    let handle = Arc::new(authenticate(state, &host, password, private_key, passphrase).await?);
    let (channel, initial) = open_terminal(&handle, cols, rows, None).await?;
    spawn_terminal(
        state,
        AccessState::disabled().lease(None).unwrap(),
        handle,
        channel,
        initial,
        events,
    )
    .await
}
pub(crate) const OUTPUT_WINDOW: u32 = 256 * 1024;
/// A channel must remain close-owned even before a terminal task is registered.
/// russh's raw Channel Drop does not request remote close on retained SSH.
pub(crate) struct OwnedChannel {
    channel: Option<russh::Channel<client::Msg>>,
    closed: std::sync::atomic::AtomicBool,
    retained: Option<Arc<dyn Send + Sync>>,
}
impl From<russh::Channel<client::Msg>> for OwnedChannel {
    fn from(channel: russh::Channel<client::Msg>) -> Self {
        Self {
            channel: Some(channel),
            closed: std::sync::atomic::AtomicBool::new(false),
            retained: None,
        }
    }
}
impl std::ops::Deref for OwnedChannel {
    type Target = russh::Channel<client::Msg>;
    fn deref(&self) -> &Self::Target {
        self.channel.as_ref().unwrap()
    }
}
impl std::ops::DerefMut for OwnedChannel {
    fn deref_mut(&mut self) -> &mut Self::Target {
        self.channel.as_mut().unwrap()
    }
}
impl OwnedChannel {
    pub(crate) fn retain(&mut self, owner: Arc<dyn Send + Sync>) {
        self.retained = Some(owner);
    }
    pub(crate) fn into_stream(mut self) -> russh::ChannelStream<client::Msg> {
        // russh transfers this confirmed channel to ChannelCloseOnDrop.
        self.channel.take().unwrap().into_stream()
    }
    pub(crate) async fn close(&self) -> std::result::Result<(), russh::Error> {
        if self.closed.load(std::sync::atomic::Ordering::SeqCst) {
            return Ok(());
        }
        self.channel.as_ref().unwrap().close().await?;
        self.closed.store(true, std::sync::atomic::Ordering::SeqCst);
        Ok(())
    }
}
impl Drop for OwnedChannel {
    fn drop(&mut self) {
        if !self.closed.load(std::sync::atomic::Ordering::SeqCst) {
            if let Some(channel) = self.channel.take() {
                let retained = self.retained.take();
                tauri::async_runtime::spawn(async move {
                    let _retained = retained;
                    let _ = tokio::time::timeout(Duration::from_secs(3), channel.close()).await;
                });
            }
        }
    }
}
pub(crate) enum ChannelRequest {
    Session,
    HerdrPrepare,
    DirectTcp { host: String, port: u32 },
}
impl ChannelRequest {
    async fn open(
        self,
        transport: &client::Handle<HostVerifier>,
    ) -> std::result::Result<russh::Channel<client::Msg>, russh::Error> {
        match self {
            Self::Session | Self::HerdrPrepare => transport.channel_open_session().await,
            Self::DirectTcp { host, port } => {
                transport
                    .channel_open_direct_tcpip(host, port, "127.0.0.1", 0)
                    .await
            }
        }
    }
}
/// Retain the underlying open until confirmation, even after the caller's
/// deadline. Otherwise russh drops its receiver and ignores a late confirmation.
/// Workers own only the core transport; last SshHandle Drop stops them all.
pub(crate) async fn open_owned_channel(
    handle: &SshHandle,
    lease: &AccessLease,
    deadline: tokio::time::Instant,
) -> Result<OwnedChannel> {
    open_owned(handle, lease, deadline, ChannelRequest::Session).await
}
/// An explicit peer refusal means no exec or guard request was sent. Allow
/// brief session pressure to settle without extending Prepare's deadline.
pub(crate) async fn open_herdr_prepare_channel(
    handle: &SshHandle,
    lease: &AccessLease,
    deadline: tokio::time::Instant,
) -> Result<OwnedChannel> {
    const RETRY_DELAY: Duration = Duration::from_millis(250);
    let open = || open_owned(handle, lease, deadline, ChannelRequest::HerdrPrepare);
    match open().await {
        Err(error)
            if error.kind == "ssh_prepare_open_refused"
                && tokio::time::Instant::now() + RETRY_DELAY < deadline =>
        {
            tokio::time::sleep(RETRY_DELAY).await;
            open().await
        }
        result => result,
    }
}
pub(crate) async fn open_owned_channel_retained(
    handle: &SshHandle,
    lease: &AccessLease,
    deadline: tokio::time::Instant,
    retained: Arc<dyn Send + Sync>,
) -> Result<OwnedChannel> {
    open_owned_retained(
        handle,
        lease,
        deadline,
        ChannelRequest::Session,
        Some(retained),
    )
    .await
}
pub(crate) async fn open_owned(
    handle: &SshHandle,
    lease: &AccessLease,
    deadline: tokio::time::Instant,
    request: ChannelRequest,
) -> Result<OwnedChannel> {
    open_owned_retained(handle, lease, deadline, request, None).await
}
async fn open_owned_retained(
    handle: &SshHandle,
    lease: &AccessLease,
    deadline: tokio::time::Instant,
    request: ChannelRequest,
    mut retained: Option<Arc<dyn Send + Sync>>,
) -> Result<OwnedChannel> {
    lease.check()?;
    if tokio::time::Instant::now() >= deadline {
        return Err(SshError::new("timeout", "Opening SSH channel timed out"));
    }
    let busy = || {
        SshError::new(
        "ssh_open_busy",
        "SSH channel openings await peer confirmation; reconnect if the peer remains unresponsive",
    )
    };
    let permit = match handle.open_slots.clone().try_acquire_owned() {
        Ok(permit) => permit,
        Err(_) => {
            // Absorb a brief burst without releasing quarantined opens or queuing without bound.
            let _waiting = handle.open_wait_slots.try_acquire().map_err(|_| busy())?;
            let admission_deadline =
                deadline.min(tokio::time::Instant::now() + Duration::from_secs(1));
            tokio::select! {biased;
                _ = lease.cancelled() => return Err(SshError::new("cancelled", "SSH channel opening cancelled")),
                result = tokio::time::timeout_at(admission_deadline, handle.open_slots.clone().acquire_owned()) => {
                    result.map_err(|_| busy())?.map_err(|_| busy())?
                }
            }
        }
    };
    lease.check()?;
    if tokio::time::Instant::now() >= deadline {
        return Err(SshError::new("timeout", "Opening SSH channel timed out"));
    }
    let transport = handle.handle.clone();
    let mut owner_gone = handle.open_owner_gone.subscribe();
    let original = lease.clone();
    let (reply, response) = tokio::sync::oneshot::channel();
    tauri::async_runtime::spawn(async move {
        let _permit = permit;
        if *owner_gone.borrow()
            || original.check().is_err()
            || reply.is_closed()
            || tokio::time::Instant::now() >= deadline
        {
            return;
        }
        let prepare = matches!(request, ChannelRequest::HerdrPrepare);
        let result = tokio::select! {biased;
            _=owner_gone.changed()=>return,
            result=request.open(&transport)=>result.map(|channel| {
                let mut channel=OwnedChannel::from(channel);
                if let Some(retained)=retained.take() { channel.retain(retained); }
                channel
            }).map_err(|error| match error {
                russh::Error::ChannelOpenFailure(russh::ChannelOpenFailure::ConnectFailed) if prepare =>
                    SshError::new("ssh_prepare_open_refused", "The SSH peer refused the Prepare channel"),
                error => SshError::from(error),
            }),
        };
        // A rejected/stale/late result drops its already-close-owned channel here.
        let _ = original.with_current(|| {
            let result = if tokio::time::Instant::now() >= deadline {
                drop(result);
                Err(SshError::new("timeout", "Opening SSH channel timed out"))
            } else {
                result
            };
            reply.send(result)
        });
    });
    let channel = tokio::select! {biased;
        _=lease.cancelled()=>Err(SshError::new("cancelled","SSH channel opening cancelled")),
        result=tokio::time::timeout_at(deadline,response)=>result.map_err(|_|SshError::new("timeout","Opening SSH channel timed out"))?.map_err(|_|SshError::new("disconnected","SSH channel opening retired"))?,
    }?;
    // timeout_at polls a ready inner future first. Even a timely confirmation
    // must not permit setup when this caller only resumes after its deadline.
    lease.check()?;
    if tokio::time::Instant::now() >= deadline {
        return Err(SshError::new("timeout", "Opening SSH channel timed out"));
    }
    Ok(channel)
}
#[cfg(test)]
async fn open_terminal(
    handle: &Arc<SshHandle>,
    cols: u32,
    rows: u32,
    command: Option<String>,
) -> Result<(OwnedChannel, Vec<u8>)> {
    open_terminal_for(
        handle,
        &AccessState::disabled().lease(None).unwrap(),
        cols,
        rows,
        command,
    )
    .await
}
async fn open_terminal_for(
    handle: &Arc<SshHandle>,
    creation: &AccessLease,
    cols: u32,
    rows: u32,
    command: Option<String>,
) -> Result<(OwnedChannel, Vec<u8>)> {
    let mut channel =
        open_owned_channel(handle, creation, tokio::time::Instant::now() + OP_TIMEOUT).await?;
    creation.check()?;
    let result = timeout(OP_TIMEOUT, async {
        channel
            .request_pty(true, "xterm-256color", cols, rows, 0, 0, &[])
            .await?;
        let mut initial = request_ok(&mut channel).await?;
        client_environment::request(handle, &channel).await?;
        if handle.forward_agent.enabled() {
            channel.agent_forward(true).await?;
            initial.extend_from_slice(&request_ok(&mut channel).await?);
        }
        if let Some(command) = command {
            channel.exec(true, command).await?;
        } else {
            channel.request_shell(true).await?;
        }
        initial.extend_from_slice(&request_ok(&mut channel).await?);
        Ok::<_, SshError>(initial)
    })
    .await
    .map_err(|_| SshError::new("timeout", "Opening terminal timed out"));
    match result {
        Ok(Ok(initial)) => Ok((channel, initial)),
        other => {
            let _ = timeout(Duration::from_secs(2), channel.close()).await;
            match other {
                Ok(Err(error)) | Err(error) => Err(error),
                _ => unreachable!(),
            }
        }
    }
}
pub(crate) async fn deliver_output(
    access: &AccessState,
    credits: &Semaphore,
    inflight: &StdMutex<u32>,
    cancellation: &mut watch::Receiver<bool>,
    events: &(impl crate::terminal_core::OutputSink + ?Sized),
    data: &[u8],
    owner: Option<(
        &AccessLease,
        &std::sync::atomic::AtomicBool,
        &watch::Sender<bool>,
    )>,
) -> std::result::Result<(), String> {
    let mut remaining = OP_TIMEOUT;
    let mut changes = access.subscribe();
    let mut background = access.background_epoch().map_err(String::from)?;
    loop {
        if *cancellation.borrow() {
            return Err("Terminal closed".into());
        }
        tokio::select! {
            biased;
            _ = cancellation.changed() => return Err("Terminal closed".into()),
            result = access.wait_transport_output() => { result.map_err(String::from)?; }
        }
        let current_background = access.background_epoch().map_err(String::from)?;
        // A background interval can begin and end before this worker is polled.
        if current_background != background {
            background = current_background;
            remaining = OP_TIMEOUT;
        }
        let began = tokio::time::Instant::now();
        let permit = tokio::select! {
            biased;
            _ = cancellation.changed() => return Err("Terminal closed".into()),
            _ = changes.changed() => {
                if access.background_epoch().map_err(String::from)? == background {
                    remaining = remaining.saturating_sub(began.elapsed());
                }
                continue;
            },
            permit = credits.acquire_many(data.len() as u32) => permit.map_err(|_| "Terminal closed")?,
            _ = tokio::time::sleep(remaining) => {
                if access.background_epoch().map_err(String::from)? != background {
                    continue;
                }
                return Err("Terminal stopped consuming output".into());
            },
        };
        remaining = remaining.saturating_sub(began.elapsed());
        // Same authority mutex as lock: no Channel index is created while locked.
        let send = || -> std::result::Result<(), String> {
            if owner.is_some_and(|(_, _, gone)| *gone.borrow()) {
                return Err("Renderer replaced".into());
            }
            *inflight.lock().map_err(|_| "Output accounting failed")? += data.len() as u32;
            events.data(data)
        };
        let sent = match owner {
            Some((creation, adopted, _)) => creation.with_transport_output(adopted, send),
            None => access.with_transport_output(send),
        };
        match sent {
            Ok(result) => {
                result?;
                permit.forget();
                return Ok(());
            }
            Err(_) => {
                drop(permit);
                if owner.is_some_and(|(creation, adopted, _)| {
                    creation.check().is_err() && !adopted.load(std::sync::atomic::Ordering::SeqCst)
                }) {
                    return Err("Session cancelled before adoption".into());
                }
            }
        }
    }
}
pub(crate) async fn close_output(
    access: &AccessState,
    owner: Option<(
        &AccessLease,
        &std::sync::atomic::AtomicBool,
        &watch::Sender<bool>,
    )>,
    events: &(impl crate::terminal_core::OutputSink + ?Sized),
    message: String,
    lost: bool,
) {
    let mut retired = owner.map(|(_, _, gone)| gone.subscribe());
    loop {
        if retired.as_ref().is_some_and(|gone| *gone.borrow()) {
            return;
        }
        tokio::select! {
            biased;
            _ = async { if let Some(gone) = retired.as_mut() { let _ = gone.changed().await; } else { std::future::pending::<()>().await; } } => return,
            result = access.wait_transport_output() => if result.is_err() { return; },
        }
        let send = || {
            if owner.is_some_and(|(_, _, gone)| *gone.borrow()) {
                return Ok(());
            }
            events.closed(message.clone(), lost)
        };
        let sent = match owner {
            Some((creation, adopted, gone)) => {
                if *gone.borrow() {
                    return;
                }
                if creation.check().is_err() && !adopted.load(std::sync::atomic::Ordering::SeqCst) {
                    // The renderer retained this id before an ACK that may have been lost.
                    // Retire the known tab after unlock without replaying an old private error.
                    access.with_transport_output(|| {
                        if *gone.borrow() {
                            return Ok(());
                        }
                        events.closed("Session cancelled before adoption".into(), false)
                    })
                } else {
                    creation.with_transport_output(adopted, send)
                }
            }
            None => access.with_transport_output(send),
        };
        if sent.is_ok() {
            return;
        }
    }
}

async fn send_output(session: &Session, events: &Channel<SshEvent>, data: &[u8]) -> Result<()> {
    // Read before delivery: the scanner follows the host's output even while the renderer is slow.
    let hints = session.auth_hints.scan(data, std::time::SystemTime::now());
    let mut cancellation = session.cancel.subscribe();
    for chunk in data.chunks(16384) {
        deliver_output(
            &session.access,
            &session.output_credits,
            &session.output_inflight,
            &mut cancellation,
            &session.core.route(events),
            chunk,
            Some((&session.creation, &session.adopted, &session.renderer_gone)),
        )
        .await
        .map_err(|error| SshError::new("terminal_output", error))?;
    }
    for hint in hints {
        deliver_hint(session, events, hint);
    }
    Ok(())
}

/// A hint takes the gate terminal output takes. While the app is locked or the renderer is gone it
/// is dropped, not queued: it is a sighting the user can no longer act on.
fn deliver_hint(session: &Session, events: &Channel<SshEvent>, hint: crate::auth_hints::Hint) {
    let _ = session
        .creation
        .with_transport_output(&session.adopted, || {
            if !*session.renderer_gone.borrow() {
                let _ = events.send(SshEvent::AuthHint { hint });
            }
        });
}

pub(crate) fn tmux_focus_events(
    session: &Arc<Session>,
    channel: Channel<SshEvent>,
) -> impl Fn() + Send + 'static {
    let session = Arc::downgrade(session);
    move || {
        let Some(session) = session.upgrade() else {
            return;
        };
        session.core.pane_focus_changed(
            &channel,
            &session.creation,
            &session.adopted,
            &session.renderer_gone,
        );
    }
}

async fn spawn_terminal(
    state: &AppState,
    creation: AccessLease,
    handle: Arc<SshHandle>,
    channel: impl Into<OwnedChannel>,
    initial: Vec<u8>,
    events: Channel<SshEvent>,
) -> Result<Connected> {
    let mut channel = channel.into();
    let background = state
        .background
        .acquire()
        .await
        .map_err(|error| SshError::new("background_execution", error))?;
    let (input, mut rx) = mpsc::channel(32);
    let (cancel, mut cancellation) = watch::channel(false);
    let session = Arc::new(Session::new(handle, input, cancel, creation, check_size));
    let id = register_with_core(state, &session, &events).await?;
    let sessions = state.sessions.clone();
    let retiring = state.retiring.clone();
    let task_id = id.clone();
    tauri::async_runtime::spawn(async move {
        let completion = SessionCompletion::new(session.finished.clone());
        let mut ending = TerminalEnding::default();
        let result:Result<()> = async {
            send_output(&session, &events, &initial).await?;
            let mut pending:Option<(crate::terminal_input::InputSequence,AccessLease)>=None;
            loop {
                tokio::select! {
                    _=cancellation.changed()=>{ending.local=true;break},
                    _=async { match &pending {Some((_,lease))=>lease.cancelled().await,None=>std::future::pending().await} }=>{pending=None;},
                    _=async { match &pending {Some((data,_))=>tokio::time::sleep_until(data.ready_at()).await,None=>std::future::pending().await} }=>{
                        if let Some((data,lease))=&mut pending {
                            if lease.check().is_ok() {
                                let count=data.bytes().len();
                                tokio::select! { biased; _=lease.cancelled()=>{}, result=terminal_io(&session,channel.data(data.bytes()))=>{result?;data.advance(count);} }
                            }
                            if lease.check().is_err() || data.is_empty() {pending=None;}
                        }
                    },
                    message=channel.wait()=> match message {
                        Some(ChannelMsg::Data{data})|Some(ChannelMsg::ExtendedData{data,..}) => send_output(&session,&events,&data).await?,
                        Some(message @ (ChannelMsg::ExitStatus{..}|ChannelMsg::ExitSignal{..}))=>ending.exit(&message),
                        None=>{ending.dropped=true;break},
                        Some(ChannelMsg::Close)=>break,
                        Some(ChannelMsg::Eof)=>{
                            // A host may send EOF ahead of the exit report; wait briefly for it.
                            let _ = timeout(Duration::from_secs(1), async {
                                while ending.exit.is_none() {
                                    match channel.wait().await {
                                        Some(ChannelMsg::Close)|None=>break,
                                        Some(message)=>ending.exit(&message),
                                    }
                                }
                            }).await;
                            break
                        },
                        _=>{}
                    },
                    input=rx.recv(), if pending.is_none()=>match input {
                        Some(Input::Data(data, lease))=>{if !data.is_empty() && lease.check().is_ok() {pending=Some((data,lease));}},
                        Some(Input::Resize(cols,rows, lease))=>{ if lease.check().is_ok() { tokio::select! { biased; _ = lease.cancelled() => {}, result = terminal_io(&session,channel.window_change(cols,rows,0,0)) => {result?;} } } },
                        None=>{ending.local=true;break}
                    }
                }
            }
            Ok(())
        }.await;
        let transport_closed = session.handle.is_closed();
        let lost = ending.lost(transport_closed);
        let reason = ending.reason(transport_closed);
        let _ = session.cancel.send(true);
        let _ = timeout(Duration::from_secs(2), channel.close()).await;
        retire_session(&sessions, &retiring, &task_id, &session).await;
        completion.finish();
        drop(background);
        close_output(
            &session.access,
            Some((&session.creation, &session.adopted, &session.renderer_gone)),
            &events,
            result.err().map(|error| error.message).unwrap_or(reason),
            lost,
        )
        .await;
        retiring.lock().await.remove(&task_id);
    });
    Ok(Connected { session_id: id })
}

/// How one SSH terminal channel ended. Only a transport that went away while the
/// remote never reported an exit, and the user never closed the tab, counts as lost.
#[derive(Default)]
struct TerminalEnding {
    local: bool,
    /// What the host reported about the remote program, as shown to the user.
    exit: Option<String>,
    dropped: bool,
}
impl TerminalEnding {
    fn exit(&mut self, message: &ChannelMsg) {
        match message {
            ChannelMsg::ExitStatus { exit_status } => {
                self.exit = Some(format!(
                    "The remote program exited with status {exit_status}"
                ));
            }
            ChannelMsg::ExitSignal { signal_name, .. } => {
                // A custom signal name is host-controlled text, so it is not repeated.
                self.exit = Some(match signal_name {
                    russh::Sig::Custom(_) => "The remote program was stopped by a signal".into(),
                    name => format!("The remote program was stopped by signal {name:?}"),
                });
            }
            _ => {}
        }
    }
    fn lost(&self, transport_closed: bool) -> bool {
        !self.local && self.exit.is_none() && (self.dropped || transport_closed)
    }
    fn reason(&self, transport_closed: bool) -> String {
        match &self.exit {
            _ if self.local => "Session closed".into(),
            Some(exit) => exit.clone(),
            None if self.lost(transport_closed) => "The connection to the host was lost".into(),
            None => "The host closed the session without an exit status".into(),
        }
    }
}
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn connect_mosh(
    lease: AccessLease,
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    session_id: String,
    options: crate::mosh::Options,
    entry: Option<crate::multiplexer::Entry>,
    cols: u32,
    rows: u32,
    events: Channel<SshEvent>,
) -> AccessResult<Connected> {
    connect_mosh_inner(
        lease,
        state,
        session_id,
        options,
        entry,
        cols,
        rows,
        events,
        Some(app),
    )
    .await
}

#[allow(clippy::too_many_arguments)]
async fn connect_mosh_inner(
    lease: AccessLease,
    state: State<'_, AppState>,
    session_id: String,
    options: crate::mosh::Options,
    entry: Option<crate::multiplexer::Entry>,
    cols: u32,
    rows: u32,
    events: Channel<SshEvent>,
    app: Option<tauri::AppHandle>,
) -> AccessResult<Connected> {
    lease
        .run(async {
            let parent = state.session(&session_id).await?;
            crate::mosh::check_size(cols, rows)?;
            let (bootstrap, startup) = match entry {
                Some(entry) => {
                    let (bootstrap, startup) =
                        crate::mosh::bootstrap_entry(&parent, &lease, options, entry).await?;
                    (bootstrap, Some(startup))
                }
                None => (
                    crate::mosh::bootstrap(&parent, &lease, options).await?,
                    None,
                ),
            };
            #[cfg(any(
                target_os = "linux",
                target_os = "macos",
                target_os = "android",
                target_os = "ios"
            ))]
            {
                let recovery_events = events.clone();
                let server = bootstrap.server;
                let connected = spawn_native_terminal(
                    &state,
                    lease.clone(),
                    parent,
                    events,
                    NativeTerminalKind::Mosh,
                    startup,
                    crate::mosh::check_size,
                    move |access, input, cancel, initial, output, ready| {
                        tauri::async_runtime::spawn_blocking(move || {
                            crate::mosh::run(
                                bootstrap, cols, rows, access, input, cancel, initial, output,
                                ready,
                            )
                        })
                    },
                )
                .await?;
                if let Some(pid) = server {
                    let session = state.session(&connected.session_id).await?;
                    let _ = session.shell_server.set(pid.to_string());
                }
                if let Some(app) = app {
                    let session = state.session(&connected.session_id).await?;
                    file_control::start_automatic(
                        app,
                        state.inner().clone(),
                        connected.session_id.clone(),
                        session,
                        recovery_events,
                    );
                }
                Ok(connected)
            }
            #[cfg(not(any(
                target_os = "linux",
                target_os = "macos",
                target_os = "android",
                target_os = "ios"
            )))]
            {
                let _ = (bootstrap, startup, events, app);
                Err(SshError::new(
                    "mosh_unsupported",
                    "Mosh is not available on this platform",
                ))
            }
        })
        .await
}

pub(crate) enum NativeTerminalKind {
    Mosh,
    EternalTerminal,
    #[cfg(test)]
    Fixture,
}
impl NativeTerminalKind {
    fn name(&self) -> &'static str {
        match self {
            Self::Mosh => "Mosh",
            Self::EternalTerminal => "ET",
            #[cfg(test)]
            Self::Fixture => "fixture",
        }
    }
}
#[allow(clippy::too_many_arguments)]
pub(crate) async fn spawn_native_terminal<Driver>(
    state: &AppState,
    creation: AccessLease,
    parent: Arc<Session>,
    events: Channel<SshEvent>,
    kind: NativeTerminalKind,
    startup: Option<crate::mosh::EntryStartup>,
    validate_size: fn(u32, u32) -> Result<()>,
    driver: Driver,
) -> Result<Connected>
where
    Driver: FnOnce(
        AccessState,
        mpsc::Receiver<Input>,
        watch::Receiver<bool>,
        watch::Receiver<bool>,
        mpsc::Sender<Vec<u8>>,
        tokio::sync::oneshot::Sender<Result<()>>,
    ) -> tauri::async_runtime::JoinHandle<Result<()>>,
{
    let background = state
        .background
        .acquire()
        .await
        .map_err(|error| SshError::new("background_execution", error))?;
    let (input, input_rx) = mpsc::channel(32);
    let (cancel, cancellation) = watch::channel(false);
    let name = kind.name();
    let is_mosh = matches!(kind, NativeTerminalKind::Mosh);
    let entry_requested = startup.is_some();
    let mut session = Session::new(
        parent.handle.clone(),
        input,
        cancel,
        creation,
        validate_size,
    );
    if is_mosh {
        session.file_control = Some(file_control::Control::new(parent.handle.clone()));
    } else if matches!(kind, NativeTerminalKind::EternalTerminal) {
        session.file_control = Some(file_control::Control::commands_only(parent.handle.clone()));
    }
    let session = Arc::new(session);
    let mut pending = PendingTerminal {
        session: session.clone(),
        armed: true,
    };
    let id = register_with_core(state, &session, &events).await?;
    let (output, mut output_rx) = mpsc::channel(1);
    let (ready, response) = tokio::sync::oneshot::channel();
    let initial_cancel = parent.cancel.subscribe();
    let worker = driver(
        session.access.clone(),
        input_rx,
        cancellation,
        initial_cancel,
        output,
        ready,
    );
    let sessions = state.sessions.clone();
    let retiring = state.retiring.clone();
    let control_events = startup.as_ref().map(|_| events.clone());
    let task_id = id.clone();
    let active = session.clone();
    tauri::async_runtime::spawn(async move {
        let completion = SessionCompletion::new(active.finished.clone());
        let mut cancelled = active.cancel.subscribe();
        let delivery = async {
            let mut local = false;
            let result: Result<()> = async {
                loop {
                    if *cancelled.borrow() {
                        local = true;
                        break;
                    }
                    tokio::select! {
                        _ = cancelled.changed() => {local = true; break},
                        item = output_rx.recv() => match item {
                            Some(bytes) => {
                                let _frame = if is_mosh { active.core.begin_mosh_frame().await } else { None };
                                send_output(&active, &events, &bytes).await?;
                            }
                            None => break,
                        }
                    }
                }
                Ok(())
            }
            .await;
            let _ = active.cancel.send(true);
            active.output_credits.close();
            drop(output_rx);
            (result, local)
        };
        let native = async move {
            // The native transport may finish while final output waits for the UI.
            // Its execution reservation must follow the driver, not renderer retirement.
            let _background = background;
            worker
                .await
                .map_err(|_| {
                    SshError::new(
                        "terminal_worker",
                        format!("{name} worker ended unexpectedly"),
                    )
                })
                .and_then(|result| result)
        };
        let ((delivery, local), native) = tokio::join!(delivery, native);
        // Mosh and ET recover from network changes themselves; a worker that still
        // failed without a local close lost its transport.
        let lost = !local
            && native
                .as_ref()
                .is_err_and(|error| error.kind() != "cancelled");
        retire_session(&sessions, &retiring, &task_id, &active).await;
        completion.finish();
        close_output(
            &active.access,
            Some((&active.creation, &active.adopted, &active.renderer_gone)),
            &events,
            delivery
                .and(native)
                .err()
                .map(|error| error.message)
                .unwrap_or_else(|| "Session closed".into()),
            lost,
        )
        .await;
        retiring.lock().await.remove(&task_id);
    });
    let mut parent_cancel = parent.cancel.subscribe();
    let mut child_cancel = session.cancel.subscribe();
    let mut response = response;
    // A failing worker reports its classified error through `ready` and then ends, which also
    // cancels the session. That error must win over the cancel, or Auto cannot fall back to SSH.
    let cancelled =
        |response: &mut tokio::sync::oneshot::Receiver<Result<()>>, text: &str| match response
            .try_recv()
        {
            Ok(Err(error)) => error,
            _ => SshError::new("cancelled", format!("{name} connection {text}")),
        };
    let connected = if *parent_cancel.borrow() {
        Err(SshError::new(
            "cancelled",
            format!("{name} connection was cancelled"),
        ))
    } else if *child_cancel.borrow() {
        Err(cancelled(&mut response, "was cancelled"))
    } else {
        tokio::select! {
            biased;
            _ = parent_cancel.changed() => Err(SshError::new("cancelled", format!("{name} connection was cancelled"))),
            result = async {
                (&mut response).await.map_err(|_| SshError::new("terminal_worker", format!("{name} worker did not complete the connection")))??;
                if let Some((startup, events)) = startup.zip(control_events) { startup.bind(&parent, &session, &session.creation, events).await?; }
                Ok(())
            } => result,
            _ = child_cancel.changed() => Err(cancelled(&mut response, "ended before startup completed")),
        }
    };
    // A ready receipt can complete without yielding. Recheck current cancellation
    // before publishing; watch subscriptions do not report already-seen values.
    let connected = connected.and_then(|()| {
        if *parent.cancel.borrow() || *session.cancel.borrow() {
            Err(SshError::new(
                "cancelled",
                format!("{name} connection was cancelled"),
            ))
        } else {
            Ok(())
        }
    });
    if let Err(error) = connected {
        let _ = session.cancel.send(true);
        session.output_credits.close();
        state.sessions.lock().await.remove(&id);
        return Err(if entry_requested {
            crate::mosh::entry_failed()
        } else {
            error
        });
    }
    pending.armed = false;
    Ok(Connected { session_id: id })
}

async fn terminal_io<F, T>(session: &Session, future: F) -> Result<T>
where
    F: std::future::Future<Output = std::result::Result<T, russh::Error>>,
{
    let mut cancel = session.cancel.subscribe();
    if *cancel.borrow() {
        return Err(SshError::new("disconnected", "Terminal closed"));
    }
    tokio::select! {
        _=cancel.changed()=>Err(SshError::new("disconnected","Terminal closed")),
        result=timeout(OP_TIMEOUT,future)=>result.map_err(|_|SshError::new("timeout","Terminal I/O timed out"))?.map_err(Into::into)
    }
}
#[tauri::command]
pub async fn ack_output(state: State<'_, AppState>, session_id: String, bytes: u32) -> Result<()> {
    let session = state.session(&session_id).await?;
    if session.core.is_attached() {
        return Err(SshError::new(
            "invalid_ack",
            "The native terminal core acknowledges this output",
        ));
    }
    acknowledge(&session, bytes)
}
fn acknowledge(session: &Session, bytes: u32) -> Result<()> {
    let mut outstanding = session
        .output_inflight
        .lock()
        .map_err(|_| SshError::new("ssh_error", "Output accounting failed"))?;
    if bytes == 0 || bytes > *outstanding {
        return Err(SshError::new(
            "invalid_ack",
            "Output acknowledgment exceeds pending data",
        ));
    }
    *outstanding -= bytes;
    session.output_credits.add_permits(bytes as usize);
    Ok(())
}

pub(crate) fn check_size(cols: u32, rows: u32) -> Result<()> {
    if cols == 0 || rows == 0 || cols > 1000 || rows > 1000 {
        return Err(SshError::new(
            "invalid_size",
            "Terminal dimensions must be between 1 and 1000",
        ));
    }
    Ok(())
}
#[tauri::command]
pub async fn write_stdin(
    lease: AccessLease,

    state: State<'_, AppState>,
    session_id: String,
    data: String,
    steps: Option<Vec<String>>,
) -> AccessResult<()> {
    lease
        .run(async {
            let data = crate::terminal_input::InputSequence::parse(data, steps)
                .map_err(|message| SshError::new("input_too_large", message))?;
            state
                .session(&session_id)
                .await?
                .input
                .try_send(Input::Data(data, lease.clone()))
                .map_err(|error| match error {
                    mpsc::error::TrySendError::Full(_) => {
                        SshError::new("backpressure", "Terminal input queue is full")
                    }
                    mpsc::error::TrySendError::Closed(_) => {
                        SshError::new("input_closed", "Terminal input channel is closed")
                    }
                })?;
            Ok(())
        })
        .await
}
#[tauri::command]
pub async fn resize(
    lease: AccessLease,

    state: State<'_, AppState>,
    session_id: String,
    cols: u32,
    rows: u32,
) -> AccessResult<()> {
    #[cfg(all(debug_assertions, target_os = "android"))]
    let receipt = resize_receipt::begin(&session_id, cols, rows);
    let result = lease
        .run(async {
            check_size(cols, rows)?;
            let session = state.session(&session_id).await?;
            (session.validate_size)(cols, rows)?;
            session
                .input
                .send(Input::Resize(cols, rows, lease.clone()))
                .await
                .map_err(|_| SshError::new("disconnected", "Session is disconnected"))?;
            #[cfg(all(debug_assertions, target_os = "android"))]
            resize_receipt::update(receipt, true, None);
            session
                .core
                .resize(cols, rows)
                .map_err(|message| SshError::new("native_terminal", message))?;
            Ok(())
        })
        .await;
    #[cfg(all(debug_assertions, target_os = "android"))]
    resize_receipt::update(receipt, false, Some(result.is_ok()));
    result
}
#[tauri::command]
pub async fn disconnect(state: State<'_, AppState>, session_id: String) -> Result<()> {
    disconnect_inner(&state, session_id).await
}
async fn disconnect_inner(state: &AppState, session_id: String) -> Result<()> {
    let session = { state.sessions.lock().await.remove(&session_id) };
    if let Some(session) = session {
        let _ = session.cancel.send(true);
        session.output_credits.close();
        session.close_file_control().await;
    }
    Ok(())
}

/// How long an SSH connection may take to answer once the network has returned or switched.
const PROBE_TIMEOUT: Duration = Duration::from_secs(8);
/// The renderer sends this when the operating system reports that the network returned or
/// changed, so a terminal on a route that died silently ends now instead of after the keepalives.
#[tauri::command]
pub async fn probe_connections(state: State<'_, AppState>, session_ids: Vec<String>) -> Result<()> {
    probe_connections_inner(&state, &session_ids, PROBE_TIMEOUT).await;
    Ok(())
}
/// Pings each distinct SSH connection behind `session_ids` once. A connection that stays
/// silent past `deadline` is disconnected, which closes its terminals as lost.
pub(crate) async fn probe_connections_inner(
    state: &AppState,
    session_ids: &[String],
    deadline: Duration,
) {
    let mut handles: Vec<Arc<SshHandle>> = Vec::new();
    for id in session_ids.iter().take(64) {
        if let Ok(session) = state.session(id).await {
            if !handles
                .iter()
                .any(|handle| Arc::ptr_eq(handle, &session.handle))
            {
                handles.push(session.handle.clone());
            }
        }
    }
    futures_util::future::join_all(handles.into_iter().map(|handle| async move {
        if !handle.is_closed() && timeout(deadline, handle.send_ping()).await.is_err() {
            close_failed_connect(&handle).await;
        }
    }))
    .await;
}

pub(crate) fn check_path(path: &str) -> Result<()> {
    if path.is_empty() || path.len() > 4096 || path.contains('\0') {
        return Err(SshError::new("invalid_path", "Enter a valid remote path"));
    }
    Ok(())
}
async fn sftp_channel(
    session: &Session,
    lease: &AccessLease,
) -> Result<russh::ChannelStream<client::Msg>> {
    sftp_channel_for(&session.handle, lease).await
}
async fn sftp_channel_for(
    handle: &SshHandle,
    lease: &AccessLease,
) -> Result<russh::ChannelStream<client::Msg>> {
    Ok(open_sftp(handle, lease, None).await?.into_stream())
}
/// OpenSSH keeps the session channel open after refusing a subsystem on it, so the reply
/// is awaited: a refused channel is dropped (closed) and this connection is not asked again.
async fn open_sftp(
    handle: &SshHandle,
    lease: &AccessLease,
    retained: Option<Arc<dyn Send + Sync>>,
) -> Result<OwnedChannel> {
    use std::sync::atomic::Ordering::Relaxed;
    let refused = || {
        SshError::new(
            "sftp_unavailable",
            "The host refused SFTP. Enable the sftp subsystem in its SSH server, then reconnect",
        )
    };
    if handle.sftp_refused.load(Relaxed) {
        return Err(refused());
    }
    let deadline = tokio::time::Instant::now() + OP_TIMEOUT;
    let mut channel =
        open_owned_retained(handle, lease, deadline, ChannelRequest::Session, retained).await?;
    lease.check()?;
    channel.request_subsystem(true, "sftp").await?;
    let reply = async {
        loop {
            match channel.wait().await {
                Some(ChannelMsg::Success) => return Ok(()),
                Some(ChannelMsg::Failure) => {
                    handle.sftp_refused.store(true, Relaxed);
                    return Err(refused());
                }
                None | Some(ChannelMsg::Close | ChannelMsg::Eof) => {
                    return Err(SshError::new(
                        "ssh_error",
                        "The SFTP channel closed while opening",
                    ))
                }
                _ => {}
            }
        }
    };
    tokio::time::timeout_at(deadline, reply)
        .await
        .map_err(|_| SshError::new("timeout", "Opening SFTP timed out"))??;
    Ok(channel)
}
pub(crate) async fn installer_sftp(
    session: &Session,
    lease: &AccessLease,
    stop: watch::Receiver<bool>,
    retained: Arc<dyn Send + Sync>,
) -> Result<russh_sftp::client::RawSftpSession> {
    let channel = open_sftp(&session.handle, lease, Some(retained.clone())).await?;
    let cancellation = || {
        let access = lease.clone();
        let mut disconnected = session.cancel.subscribe();
        let mut stopped = stop.clone();
        Box::pin(async move {
            tokio::select! { biased;
                _=access.cancelled()=>{},
                _=async {if !*disconnected.borrow(){let _=disconnected.changed().await;}}=>{},
                _=async {if !*stopped.borrow(){let _=stopped.changed().await;}}=>{},
            }
        }) as std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send>>
    };
    let stream = crate::sftp_stream::SftpStream::with_cancellation(
        channel.into_stream(),
        cancellation(),
        cancellation(),
        retained,
    );
    let raw = russh_sftp::client::RawSftpSession::new(stream);
    raw.set_timeout(15);
    raw.init().await?;
    Ok(raw)
}
pub(crate) async fn sftp(session: &Session, lease: &AccessLease) -> Result<SftpSession> {
    Ok(SftpSession::new(crate::sftp_stream::SftpStream::new(
        sftp_channel(session, lease).await?,
    ))
    .await?)
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileEntry {
    pub(crate) name: String,
    pub(crate) is_dir: bool,
    pub(crate) size: u64,
}
/// The directory preview bound shared by every host.
pub(crate) fn admit_entry(entries: usize, name_bytes: usize) -> Result<()> {
    if entries >= 10000 || name_bytes > 2 * 1024 * 1024 {
        return Err(SshError::new(
            "directory_too_large",
            "Directory preview is limited to 10000 entries or 2 MiB of names",
        ));
    }
    Ok(())
}
pub(crate) fn sort_entries(entries: &mut [FileEntry]) {
    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then(a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
}
/// Text preview of at most FILE_LIMIT UTF-8 bytes; `bytes` holds up to one byte more.
pub(crate) fn preview_text(bytes: Vec<u8>) -> Result<String> {
    if bytes.len() as u64 > FILE_LIMIT {
        return Err(SshError::new(
            "file_too_large",
            "Text preview is limited to 1 MiB",
        ));
    }
    String::from_utf8(bytes)
        .map_err(|_| SshError::new("binary_file", "This file is not UTF-8 text"))
}
#[tauri::command]
pub async fn list_directory(
    lease: AccessLease,

    state: State<'_, AppState>,
    local: State<'_, crate::local::LocalState>,
    session_id: String,
    path: String,
) -> AccessResult<Vec<FileEntry>> {
    lease
        .run(async {
            check_path(&path)?;
            crate::host::Host::resolve(&state, &local, &session_id, &lease)
                .await?
                .list_dir(&lease, path)
                .await
        })
        .await
}
pub(crate) async fn sftp_list_dir(
    session: &Session,
    lease: &AccessLease,
    path: String,
) -> Result<Vec<FileEntry>> {
    let raw = timeout(OP_TIMEOUT, async {
        let raw = russh_sftp::client::RawSftpSession::new(crate::sftp_stream::SftpStream::new(
            sftp_channel(session, lease).await?,
        ));
        raw.init().await?;
        Ok::<_, SshError>(raw)
    })
    .await
    .map_err(|_| SshError::new("timeout", "Opening SFTP timed out"))??;
    let handle = raw.opendir(path).await?.handle;
    let result = match timeout(OP_TIMEOUT, async {
        let mut entries = Vec::new();
        let mut name_bytes = 0usize;
        loop {
            match raw.readdir(handle.clone()).await {
                Ok(batch) => {
                    for entry in batch.files {
                        if entry.filename == "." || entry.filename == ".." {
                            continue;
                        }
                        name_bytes += entry.filename.len();
                        admit_entry(entries.len(), name_bytes)?;
                        entries.push(FileEntry {
                            name: entry.filename,
                            is_dir: entry.attrs.is_dir(),
                            size: entry.attrs.size.unwrap_or(0),
                        });
                    }
                }
                Err(russh_sftp::client::error::Error::Status(status))
                    if status.status_code == russh_sftp::protocol::StatusCode::Eof =>
                {
                    break
                }
                Err(error) => return Err(error.into()),
            }
        }
        sort_entries(&mut entries);
        Ok(entries)
    })
    .await
    {
        Ok(result) => result,
        Err(_) => Err(SshError::new("timeout", "Directory listing timed out")),
    };
    let _ = timeout(Duration::from_secs(2), raw.close(handle)).await;
    let _ = raw.close_session();
    result
}

/// A home directory the renderer may expand `~` to: absolute, bounded, one line.
pub(crate) fn absolute_home(home: String) -> Result<String> {
    let drive = home
        .as_bytes()
        .get(..2)
        .is_some_and(|prefix| prefix[0].is_ascii_alphabetic() && prefix[1] == b':');
    if (home.starts_with('/') || drive) && home.len() <= 4096 && !home.contains(['\0', '\n']) {
        return Ok(home);
    }
    Err(SshError::new(
        "home_unavailable",
        "The host did not report an absolute home directory",
    ))
}
/// The one place `~` is resolved for host tools: the renderer expands `~` and `$HOME`
/// against this, so Files and terminal file paths agree on the same home.
#[tauri::command]
pub async fn host_home(
    lease: AccessLease,

    state: State<'_, AppState>,
    local: State<'_, crate::local::LocalState>,
    session_id: String,
) -> AccessResult<String> {
    lease
        .run(async {
            crate::host::Host::resolve(&state, &local, &session_id, &lease)
                .await?
                .home(&lease)
                .await
        })
        .await
}
pub(crate) async fn sftp_home(session: &Session, lease: &AccessLease) -> Result<String> {
    timeout(OP_TIMEOUT, async {
        let sftp = sftp(session, lease).await?;
        let home = sftp.canonicalize(".").await;
        let _ = timeout(Duration::from_secs(2), sftp.close()).await;
        absolute_home(home?)
    })
    .await
    .map_err(|_| SshError::new("timeout", "Resolving the home directory timed out"))?
}

#[tauri::command]
pub async fn read_file(
    lease: AccessLease,

    state: State<'_, AppState>,
    local: State<'_, crate::local::LocalState>,
    session_id: String,
    path: String,
) -> AccessResult<String> {
    lease
        .run(async {
            check_path(&path)?;
            crate::host::Host::resolve(&state, &local, &session_id, &lease)
                .await?
                .read_text(&lease, path)
                .await
        })
        .await
}
pub(crate) async fn sftp_read_text(
    session: &Session,
    lease: &AccessLease,
    path: String,
) -> Result<String> {
    timeout(OP_TIMEOUT, async {
        let sftp = sftp(session, lease).await?;
        let file = sftp.open(path).await?;
        let mut bytes = Vec::new();
        file.take(FILE_LIMIT + 1).read_to_end(&mut bytes).await?;
        preview_text(bytes)
    })
    .await
    .map_err(|_| SshError::new("timeout", "Reading file timed out"))?
}
#[cfg(test)]
async fn upload_file(
    lease: AccessLease,
    state: State<'_, AppState>,
    local: State<'_, crate::local::LocalState>,
    session_id: String,
    path: String,
    data: Vec<u8>,
) -> AccessResult<crate::attachment_upload::Uploaded> {
    let reserved = crate::attachment_upload::upload_reserve(
        lease.clone(),
        state.clone(),
        local.clone(),
        session_id.clone(),
        data.len(),
    )
    .await?
    .into_inner()
    .map_err(GuardedError::from)?;
    crate::attachment_upload::upload_file(
        lease,
        state,
        local,
        session_id,
        reserved.upload_id,
        path,
        data,
        None,
    )
    .await
}
// Closing the raw SFTP session drops its close-owned channel even when the
// transfer future is dropped by cancellation, access revocation or timeout.
struct UploadSftp(Option<SftpSession>);
impl Drop for UploadSftp {
    fn drop(&mut self) {
        if let Some(sftp) = self.0.take() {
            tauri::async_runtime::spawn(async move {
                let _ = timeout(Duration::from_secs(2), sftp.close()).await;
            });
        }
    }
}
pub(crate) async fn transfer_file(
    session: &Session,
    lease: &AccessLease,
    destination: Destination,
    data: Vec<u8>,
    ownership: &crate::attachment_upload::Work,
) -> Result<crate::attachment_upload::Uploaded> {
    check_path(match &destination {
        Destination::Path(path) | Destination::Temporary(path) => path,
    })?;
    if data.len() > UPLOAD_LIMIT {
        return Err(SshError::new(
            "file_too_large",
            "Upload is limited to 10 MiB",
        ));
    }
    let handle = session
        .file_control
        .as_ref()
        .map(file_control::Control::current)
        .transpose()?
        .unwrap_or_else(|| session.handle.clone());
    let result = timeout(OP_TIMEOUT, async {
        let stream = crate::sftp_stream::SftpStream::with_cancellation(
            sftp_channel_for(&handle, lease).await?,
            ownership.cancellation(),
            ownership.cancellation(),
            ownership.retention(),
        );
        transfer_sftp(SftpSession::new(stream).await?, destination, data).await
    })
    .await
    .map_err(|_| {
        SshError::new(
            "timeout",
            "Upload timed out; check for a partial remote file",
        )
    })?;
    match result {
        Err(error) if error.kind() == "ssh_error" && handle.is_closed() => {
            lease.check()?;
            Err(SshError::new(
                "ssh_control_closed",
                "The SSH file-transfer connection is closed. Open Connections and connect to this saved host again, then upload from the new connection. If a Mosh terminal is still running, it can stay open. A partial new file may remain; uploads never overwrite existing files.",
            ))
        }
        result => result,
    }
}
pub(crate) async fn transfer_sftp(
    sftp: SftpSession,
    destination: Destination,
    data: Vec<u8>,
) -> Result<crate::attachment_upload::Uploaded> {
    let sftp = UploadSftp(Some(sftp));
    let upload_path::Target { path, private } =
        upload_path::target(sftp.0.as_ref().unwrap(), destination).await?;
    let attributes = russh_sftp::protocol::FileAttributes {
        permissions: private.then_some(PRIVATE_FILE),
        ..russh_sftp::protocol::FileAttributes::empty()
    };
    let mut file = sftp
        .0
        .as_ref()
        .unwrap()
        .open_with_flags_and_attributes(
            path.clone(),
            OpenFlags::CREATE | OpenFlags::EXCLUDE | OpenFlags::WRITE,
            attributes,
        )
        .await?;
    // Confirm privacy before any byte reaches a directory other accounts can list.
    if private {
        if let Err(error) = keep_private(&file).await {
            let _ = file.shutdown().await;
            // Nothing was written yet: remove the empty file this upload created exclusively.
            let removed = sftp.0.as_ref().unwrap().remove_file(path.clone()).await;
            return Err(SshError::new(
                "upload_not_private",
                match removed {
                    Ok(()) => error.message,
                    Err(_) => format!("{}. An empty new file may remain at {path}.", error.message),
                },
            ));
        }
    }
    if let Err(error) = file.write_all(&data).await {
        let _ = file.shutdown().await;
        return Err(SshError::new(
            "upload_failed",
            format!("{error}. A partial new file may remain at {path}."),
        ));
    }
    file.shutdown().await?;
    Ok(crate::attachment_upload::Uploaded { path })
}
const PRIVATE_FILE: u32 = 0o600;
const SHARED_ACCESS: u32 = 0o077;
async fn keep_private(file: &russh_sftp::client::fs::File) -> Result<()> {
    let exposed = |mode: Option<u32>| mode.is_none_or(|mode| mode & SHARED_ACCESS != 0);
    if !exposed(file.metadata().await?.permissions) {
        return Ok(());
    }
    // Some servers ignore open attributes; restrict the new file explicitly.
    file.set_metadata(russh_sftp::protocol::FileAttributes {
        permissions: Some(PRIVATE_FILE),
        ..russh_sftp::protocol::FileAttributes::empty()
    })
    .await?;
    if exposed(file.metadata().await?.permissions) {
        return Err(SshError::new(
            "upload_not_private",
            "The host could not make the temporary attachment private",
        ));
    }
    Ok(())
}
pub(crate) use lazysh_host_base::quote;
pub(crate) async fn exec(
    session: &Session,
    lease: &AccessLease,
    command: String,
) -> Result<String> {
    exec_for_access(session, command, lease).await
}
pub(crate) async fn exec_for_access(
    session: &Session,
    command: String,
    lease: &AccessLease,
) -> Result<String> {
    exec_bounded(
        session,
        command,
        lease,
        OP_TIMEOUT,
        FILE_LIMIT as usize,
        None,
    )
    .await
}
/// `exec_for_access` for a command whose exit status the caller interprets.
pub(crate) async fn exec_for_access_status(
    session: &Session,
    command: String,
    lease: &AccessLease,
) -> Result<ExecOutput> {
    exec_status(
        session,
        command,
        lease,
        OP_TIMEOUT,
        FILE_LIMIT as usize,
        None,
        &mut |_| {},
    )
    .await
}
pub(crate) async fn exec_bounded(
    session: &Session,
    command: String,
    lease: &AccessLease,
    duration: Duration,
    limit: usize,
    retained: Option<Arc<dyn Send + Sync>>,
) -> Result<String> {
    exec_status(
        session,
        command,
        lease,
        duration,
        limit,
        retained,
        &mut |_| {},
    )
    .await?
    .text()
}
/// Runs host work until it settles, app access changes or its session closes.
pub(crate) async fn until_closed<T>(
    lease: &AccessLease,
    mut cancellation: watch::Receiver<bool>,
    work: impl std::future::Future<Output = Result<T>>,
) -> Result<T> {
    lease.check()?;
    if *cancellation.borrow() {
        return Err(SshError::new("disconnected", "Session closed"));
    }
    tokio::select! {
        biased;
        _ = lease.cancelled() => Err(SshError::new("app_locked", "App access changed")),
        _ = cancellation.changed() => Err(SshError::new("disconnected", "Session closed")),
        result = work => result,
    }
}
/// Shared stdout plus stderr budget of a one-shot host command.
pub(crate) fn check_output_budget(used: usize, limit: usize) -> Result<()> {
    if used <= limit {
        return Ok(());
    }
    Err(SshError::new(
        "output_too_large",
        if limit == FILE_LIMIT as usize {
            "Remote command output exceeds 1 MiB"
        } else {
            "Remote command output exceeds its bound"
        },
    ))
}
/// A one-shot host command succeeds only with exit status 0.
pub(crate) fn check_exit(status: Option<u32>, error: &[u8]) -> Result<()> {
    if status == Some(0) {
        return Ok(());
    }
    let message = String::from_utf8_lossy(error);
    Err(SshError::new(
        "remote_command_failed",
        if message.trim().is_empty() {
            format!("Remote command exited with status {status:?}")
        } else {
            message.trim().to_owned()
        },
    ))
}
pub(crate) fn unsupported_large_history_flag(error: &SshError) -> bool {
    error.kind() == "remote_command_failed" && unknown_large_history_flag(error.message())
}
fn unknown_large_history_flag(message: &str) -> bool {
    message.contains("unexpected argument '--allow-large-history'")
}
pub(crate) fn command_text(bytes: Vec<u8>) -> Result<String> {
    String::from_utf8(bytes)
        .map_err(|_| SshError::new("invalid_output", "Remote command did not return UTF-8"))
}
/// What a host command printed and how it ended; a non-zero exit is data here, not an error.
pub(crate) struct ExecOutput {
    pub(crate) status: Option<u32>,
    pub(crate) stdout: Vec<u8>,
    pub(crate) stderr: Vec<u8>,
}
impl ExecOutput {
    pub(crate) fn unsupported_large_history_flag(&self) -> bool {
        self.status == Some(2) && unknown_large_history_flag(&String::from_utf8_lossy(&self.stderr))
    }
    /// The output of a command that had to succeed.
    pub(crate) fn text(self) -> Result<String> {
        check_exit(self.status, &self.stderr)?;
        command_text(self.stdout)
    }

    /// Only the companion's closed error classes may cross this boundary, never host text.
    pub(crate) fn conversation_text(self) -> Result<String> {
        if self.status == Some(0) {
            return command_text(self.stdout);
        }
        for class in ["TooLarge", "InvalidEvent", "InvalidArgument", "IoError"] {
            if self.stderr == format!("lazysh-agent: {class}: operation failed\n").as_bytes() {
                return Err(SshError::new(
                    "remote_command_failed",
                    format!("lazysh-agent: {class}: operation failed"),
                ));
            }
        }
        check_exit(self.status, &[])?;
        unreachable!()
    }
}
/// Runs a host command whose exit status the caller interprets, handing every stdout chunk to
/// `on_stdout` as it arrives. `exec_bounded` stays the only way to run a command that must succeed.
pub(crate) async fn exec_status(
    session: &Session,
    command: String,
    lease: &AccessLease,
    duration: Duration,
    limit: usize,
    retained: Option<Arc<dyn Send + Sync>>,
    on_stdout: &mut (dyn FnMut(&[u8]) + Send),
) -> Result<ExecOutput> {
    exec_status_inner(
        session,
        command,
        lease,
        (duration, limit, retained, false),
        on_stdout,
    )
    .await
}

pub(crate) async fn exec_conversation_status(
    session: &Session,
    command: String,
    lease: &AccessLease,
) -> Result<ExecOutput> {
    exec_status_inner(
        session,
        command,
        lease,
        (OP_TIMEOUT, FILE_LIMIT as usize, None, true),
        &mut |_| {},
    )
    .await
}

async fn exec_status_inner(
    session: &Session,
    command: String,
    lease: &AccessLease,
    (duration, limit, retained, bounded_diagnostic): (
        Duration,
        usize,
        Option<Arc<dyn Send + Sync>>,
        bool,
    ),
    on_stdout: &mut (dyn FnMut(&[u8]) + Send),
) -> Result<ExecOutput> {
    until_closed(lease, session.cancel.subscribe(), async {
        let handle = match &session.file_control {
            Some(control) => control.command_handle()?,
            None => session.handle.clone(),
        };
        let closed = || match &session.file_control {
            Some(control) => control.command_unavailable(),
            None => SshError::new(
                "ssh_host_tools_closed",
                "The host-tools SSH connection is closed",
            ),
        };
        if handle.is_closed() {
            return Err(closed());
        }
        collect(
            &handle,
            command,
            lease,
            (duration, limit),
            retained,
            on_stdout,
            bounded_diagnostic,
        )
        .await
        .and_then(|output| {
            if output.status.is_none() {
                Err(command_indeterminate())
            } else {
                Ok(output)
            }
        })
        .map_err(|error| {
            if error.kind() == "ssh_error" && handle.is_closed() {
                command_indeterminate()
            } else {
                error
            }
        })
    })
    .await
}
fn command_indeterminate() -> SshError {
    SshError::new(
        "ssh_command_indeterminate",
        "The command ended without an exit status; its result is unknown",
    )
}
async fn exec_inner_with_handle(
    handle: &SshHandle,
    command: String,
    lease: &AccessLease,
    duration: Duration,
    limit: usize,
    retained: Option<Arc<dyn Send + Sync>>,
) -> Result<String> {
    collect(
        handle,
        command,
        lease,
        (duration, limit),
        retained,
        &mut |_| {},
        false,
    )
    .await?
    .text()
}
async fn collect(
    handle: &SshHandle,
    command: String,
    lease: &AccessLease,
    (duration, limit): (Duration, usize),
    retained: Option<Arc<dyn Send + Sync>>,
    on_stdout: &mut (dyn FnMut(&[u8]) + Send),
    bounded_diagnostic: bool,
) -> Result<ExecOutput> {
    #[cfg(test)]
    handle
        .execs
        .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let deadline = tokio::time::Instant::now() + duration;
    let mut channel = match retained {
        Some(retained) => open_owned_channel_retained(handle, lease, deadline, retained).await?,
        None => open_owned_channel(handle, lease, deadline).await?,
    };
    let result = timeout(duration, async {
        lease.check()?;
        channel.exec(true, command).await?;
        let mut output = ExecOutput {
            status: None,
            stdout: Vec::new(),
            stderr: Vec::new(),
        };
        while let Some(msg) = channel.wait().await {
            match msg {
                ChannelMsg::Data { data } => {
                    on_stdout(&data);
                    output.stdout.extend_from_slice(&data)
                }
                ChannelMsg::ExtendedData { data, .. } => {
                    if bounded_diagnostic {
                        // Keep one byte beyond any admitted class, so excess text cannot match.
                        capture_diagnostic(&mut output.stderr, &data);
                    } else {
                        output.stderr.extend_from_slice(&data);
                    }
                }
                ChannelMsg::ExitStatus { exit_status } => output.status = Some(exit_status),
                _ => {}
            }
            check_output_budget(
                output.stdout.len()
                    + if bounded_diagnostic {
                        0
                    } else {
                        output.stderr.len()
                    },
                limit,
            )?;
        }
        Ok(output)
    })
    .await
    .map_err(|_| SshError::new("timeout", "Remote command timed out"));
    let _ = timeout(Duration::from_secs(2), channel.close()).await;
    result?
}
fn capture_diagnostic(stderr: &mut Vec<u8>, data: &[u8]) {
    let remaining = 128usize.saturating_sub(stderr.len());
    stderr.extend_from_slice(&data[..data.len().min(remaining)]);
}
#[tauri::command]
pub async fn get_diff(
    lease: AccessLease,

    state: State<'_, AppState>,
    local: State<'_, crate::local::LocalState>,
    session_id: String,
    path: String,
    staged: bool,
) -> AccessResult<String> {
    lease
        .run(async {
            check_path(&path)?;
            let mut argv = vec![
                "git",
                "--no-pager",
                "-C",
                &path,
                "diff",
                "--no-ext-diff",
                "--no-textconv",
            ];
            if staged {
                argv.push("--cached");
            }
            argv.push("--");
            crate::host::Host::resolve_dir(&state, &local, &session_id, &lease, &path)
                .await?
                .run(&lease, &crate::host::Cmd::new(&[], &argv))
                .await
        })
        .await
}
#[tauri::command]
pub async fn agent_snapshot(
    lease: AccessLease,

    state: State<'_, AppState>,
    local: State<'_, crate::local::LocalState>,
    session_id: String,
) -> AccessResult<serde_json::Value> {
    lease
        .run(async {
            let host = crate::host::Host::resolve(&state, &local, &session_id, &lease).await?;
            let text = host
                .companion(&lease, "lazysh-agent snapshot --limit 50".into())
                .await?;
            let mut snapshot = serde_json::from_str(&text)?;
            crate::tmux_jump::chat::retain_attached_server(
                &mut snapshot,
                &session_id,
                &lease,
                &state,
                &local,
            )
            .await?;
            Ok(snapshot)
        })
        .await
}

fn validate_transcript_source(agent: &str, path: &str, offset: u64) -> Result<()> {
    check_path(path)?;
    if !matches!(
        agent,
        "claude"
            | "codex"
            | "pi"
            | "omp"
            | "hermes"
            | "opencode"
            | "copilot"
            | "qoder-ide"
            | "kimi"
            | "kimi-code"
            | "jcode"
            | "droid"
            | "gemini"
            | "cline"
            | "cursor"
            | "omo"
            | "senpi"
            | "devin-atif"
            | "amp-json"
            | "grok-acp"
            | "antigravity-jsonl"
            | "qwen-code"
            | "crush"
            | "openclaw"
    ) || offset > 9_007_199_254_740_991
    {
        return Err(SshError::new(
            "invalid_input",
            "Invalid transcript adapter or cursor",
        ));
    }
    Ok(())
}

fn transcript_command(
    agent: &str,
    path: &str,
    offset: u64,
    checkpoint: Option<&str>,
) -> Result<String> {
    validate_transcript_source(agent, path, offset)?;
    let mut command = format!(
        "lazysh-agent transcript --agent {agent} --path {} --offset {offset} --limit 50",
        quote(path)
    );
    push_checkpoint(&mut command, agent, offset, checkpoint)?;
    Ok(command)
}

fn push_checkpoint(
    command: &mut String,
    agent: &str,
    offset: u64,
    checkpoint: Option<&str>,
) -> Result<()> {
    if agent == "antigravity-jsonl" && offset > 0 && checkpoint.is_none() {
        return Err(SshError::new(
            "invalid_input",
            "Reopen the transcript from zero with a snapshot checkpoint",
        ));
    }
    if let Some(checkpoint) = checkpoint {
        if agent != "antigravity-jsonl"
            || checkpoint.len() > 96
            || !checkpoint
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b) || b == b':' || b == b'v')
        {
            return Err(SshError::new(
                "invalid_input",
                "Invalid transcript checkpoint",
            ));
        }
        command.push_str(&format!(" --checkpoint={}", quote(checkpoint)));
    }
    Ok(())
}

fn transcript_view_command(
    agent: &str,
    path: &str,
    offset: u64,
    checkpoint: Option<&str>,
    view: Option<&str>,
) -> Result<String> {
    let mut command = transcript_command(agent, path, offset, checkpoint)?;
    match view {
        None | Some("records") => {}
        Some("conversation")
            if matches!(
                agent,
                "claude" | "grok-acp" | "opencode" | "codex" | "gemini" | "cline"
            ) && offset == 0 =>
        {
            command.push_str(" --view conversation")
        }
        _ => {
            return Err(SshError::new(
                "invalid_input",
                "Unsupported transcript view",
            ))
        }
    }
    Ok(command)
}

/// Which part of a conversation to read: the newest messages unless one of these is set.
#[derive(Default, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TranscriptWindow {
    before: Option<String>,
    after: Option<String>,
    #[serde(default)]
    from_start: bool,
}

impl TranscriptWindow {
    /// Command-line flags for the companion; a message id is opaque text, so it is quoted and bounded.
    pub(crate) fn flags(&self) -> Result<String> {
        let anchors = [("--before", &self.before), ("--after", &self.after)];
        let set =
            anchors.iter().filter(|(_, id)| id.is_some()).count() + usize::from(self.from_start);
        if set > 1 {
            return Err(SshError::new(
                "invalid_input",
                "Choose one transcript window",
            ));
        }
        let mut flags = String::new();
        for (flag, id) in anchors {
            if let Some(id) = id {
                if id.is_empty() || id.len() > 4096 || id.chars().any(char::is_control) {
                    return Err(SshError::new(
                        "invalid_input",
                        "Invalid transcript message identifier",
                    ));
                }
                flags.push_str(&format!(" {flag}={}", quote(id)));
            }
        }
        if self.from_start {
            flags.push_str(" --from-start");
        }
        Ok(flags)
    }
}

#[derive(Default)]
struct TranscriptFlags {
    checkpointed: bool,
    inline_images: bool,
}

// Keep legacy requests byte-for-byte unchanged unless explicitly opted in.
fn transcript_request_command(
    agent: &str,
    path: &str,
    offset: u64,
    checkpoint: Option<&str>,
    view: Option<&str>,
    transcript_session_id: Option<&str>,
    flags: TranscriptFlags,
) -> Result<String> {
    if agent == "opencode"
        && view == Some("conversation")
        && transcript_session_id
            .is_none_or(|id| id.is_empty() || id.len() > 256 || id.chars().any(char::is_control))
    {
        return Err(SshError::new(
            "invalid_input",
            "Select an OpenCode database session",
        ));
    }
    if !flags.checkpointed && !flags.inline_images {
        return transcript_view_command(agent, path, offset, checkpoint, view);
    }
    let grok_records = agent == "grok-acp" && matches!(view, None | Some("records"));
    let codex_images = agent == "codex" && matches!(view, None | Some("records" | "conversation"));
    let claude_images =
        agent == "claude" && matches!(view, None | Some("records" | "conversation"));
    if transcript_session_id.is_some()
        || (flags.checkpointed && !grok_records)
        || (flags.inline_images && !grok_records && !claude_images && !codex_images)
    {
        return Err(SshError::new(
            "invalid_input",
            "Unsupported checkpointed transcript request",
        ));
    }
    if !flags.checkpointed {
        let command = transcript_view_command(agent, path, offset, checkpoint, view)?;
        return Ok(format!("{command} --inline-images"));
    }
    let mut command = transcript_command(agent, path, offset, None)?;
    let receipt = checkpoint
        .map(|token| {
            lazysh_common::record_checkpoint::RecordCheckpoint::parse(token)
                .filter(|receipt| receipt.next_offset == offset)
                .ok_or_else(|| SshError::new("invalid_input", "Invalid transcript checkpoint"))
        })
        .transpose()?;
    if receipt.is_none() && offset != 0 {
        return Err(SshError::new(
            "invalid_input",
            "Start checkpointed records from zero",
        ));
    }
    command.push_str(" --checkpointed");
    if let Some(receipt) = receipt {
        command.push_str(&format!(" --checkpoint={}", quote(&receipt.to_string())));
    }
    if flags.inline_images {
        command.push_str(" --inline-images");
    }
    Ok(command)
}

async fn transcript_result(
    lease: &AccessLease,
    state: &AppState,
    local: &crate::local::LocalState,
    session_id: &str,
    mut command: String,
    transcript_session_id: Option<String>,
) -> Result<serde_json::Value> {
    if let Some(id) = transcript_session_id {
        if id.is_empty() || id.len() > 4096 || id.chars().any(char::is_control) {
            return Err(SshError::new(
                "invalid_input",
                "Invalid transcript session identifier",
            ));
        }
        command.push_str(&format!(" --session-id={}", quote(&id)));
    }
    let host = crate::host::Host::resolve(state, local, session_id, lease).await?;
    Ok(serde_json::from_str(
        &host.companion(lease, command).await?,
    )?)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn agent_usage(
    lease: AccessLease,

    state: State<'_, AppState>,
    local: State<'_, crate::local::LocalState>,
    session_id: String,
    agent: String,
    path: String,
    offset: u64,
    transcript_session_id: Option<String>,
) -> AccessResult<serde_json::Value> {
    lease
        .run(async {
            validate_transcript_source(&agent, &path, offset)?;
            let command = format!(
                "lazysh-agent usage --agent {agent} --path={} --offset {offset}",
                quote(&path)
            );
            transcript_result(
                &lease,
                &state,
                &local,
                &session_id,
                command,
                transcript_session_id,
            )
            .await
        })
        .await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn agent_transcript(
    lease: AccessLease,

    state: State<'_, AppState>,
    local: State<'_, crate::local::LocalState>,
    session_id: String,
    agent: String,
    path: String,
    offset: u64,
    view: Option<String>,
    checkpoint: Option<String>,
    checkpointed: Option<bool>,
    inline_images: Option<bool>,
    allow_large_history: Option<bool>,
    transcript_session_id: Option<String>,
    window: Option<TranscriptWindow>,
) -> AccessResult<serde_json::Value> {
    lease
        .run(async {
            let mut command = transcript_request_command(
                &agent,
                &path,
                offset,
                checkpoint.as_deref(),
                view.as_deref(),
                transcript_session_id.as_deref(),
                TranscriptFlags {
                    checkpointed: checkpointed.unwrap_or(false),
                    inline_images: inline_images.unwrap_or(false),
                },
            )?;
            let flags = window.unwrap_or_default().flags()?;
            if !flags.is_empty() && view.as_deref() != Some("conversation") {
                return Err(SshError::new(
                    "invalid_input",
                    "Windows read the conversation view",
                ));
            }
            command.push_str(&flags);
            let large = allow_large_history.unwrap_or(false);
            if large && (agent != "codex" || view.as_deref() != Some("conversation")) {
                return Err(SshError::new(
                    "invalid_input",
                    "Large history is only available for Codex conversations",
                ));
            }
            let requested = if large {
                format!("{command} --allow-large-history")
            } else {
                command.clone()
            };
            let result = transcript_result(
                &lease,
                &state,
                &local,
                &session_id,
                requested,
                transcript_session_id.clone(),
            )
            .await;
            match result {
                Err(error) if large && unsupported_large_history_flag(&error) => {
                    transcript_result(
                        &lease,
                        &state,
                        &local,
                        &session_id,
                        command,
                        transcript_session_id,
                    )
                    .await
                }
                other => other,
            }
        })
        .await
}

fn reported_history_command(agent_session_id: &str) -> Result<String> {
    if agent_session_id.trim().is_empty()
        || agent_session_id.len() > 1024
        || agent_session_id.chars().count() > 256
        || agent_session_id.chars().any(char::is_control)
    {
        return Err(SshError::new(
            "invalid_input",
            "Invalid reported agent session identifier",
        ));
    }
    Ok(format!(
        "lazysh-agent reported-history --session-id={}",
        quote(agent_session_id)
    ))
}

#[tauri::command]
pub async fn agent_reported_history(
    lease: AccessLease,
    state: State<'_, AppState>,
    local: State<'_, crate::local::LocalState>,
    session_id: String,
    agent_session_id: String,
) -> AccessResult<serde_json::Value> {
    lease
        .run(async {
            let command = reported_history_command(&agent_session_id)?;
            transcript_result(&lease, &state, &local, &session_id, command, None).await
        })
        .await
}

/// A reported conversation's opaque reference must be a canonical UUID the companion issued.
pub(crate) fn check_reference(reference: &str) -> Result<()> {
    if uuid::Uuid::parse_str(reference)
        .ok()
        .is_none_or(|id| id.to_string() != reference)
    {
        return Err(SshError::new(
            "invalid_input",
            "Invalid transcript reference",
        ));
    }
    Ok(())
}

/// The reply names the conversation by reference only: a host path, or anything else, is refused.
fn reported_reference_reply(
    value: serde_json::Value,
    agent_session_id: &str,
) -> Result<serde_json::Value> {
    let invalid = || SshError::new("invalid_output", "Invalid reported transcript reference");
    let row = value.as_object().ok_or_else(invalid)?;
    let available = match row.get("status").and_then(|status| status.as_str()) {
        Some("available") => true,
        Some("missing" | "ambiguous") => false,
        _ => return Err(invalid()),
    };
    let keys: &[&str] = if available {
        &[
            "schemaVersion",
            "sessionId",
            "status",
            "reference",
            "paneId",
            "reportedAt",
        ]
    } else {
        &["schemaVersion", "sessionId", "status"]
    };
    if row.len() != keys.len()
        || keys.iter().any(|key| !row.contains_key(*key))
        || row["schemaVersion"] != 1
        || row["sessionId"] != agent_session_id
        || (available && check_reference(row["reference"].as_str().unwrap_or_default()).is_err())
    {
        return Err(invalid());
    }
    Ok(value)
}

/// The Agent view's lookup of a reported conversation: a reference the companion issued, never the host path.
#[tauri::command]
pub async fn agent_reported_history_reference(
    lease: AccessLease,
    state: State<'_, AppState>,
    local: State<'_, crate::local::LocalState>,
    session_id: String,
    agent_session_id: String,
) -> AccessResult<serde_json::Value> {
    lease
        .run(async {
            let command = format!(
                "{} --reference",
                reported_history_command(&agent_session_id)?
            );
            let reply =
                transcript_result(&lease, &state, &local, &session_id, command, None).await?;
            reported_reference_reply(reply, &agent_session_id)
        })
        .await
}

fn reported_conversation_command(
    agent: &str,
    reference: &str,
    inline_images: bool,
    allow_large_history: bool,
    window: &TranscriptWindow,
    cursor: (u64, Option<&str>),
) -> Result<String> {
    check_reference(reference)?;
    if !matches!(
        agent,
        "claude" | "codex" | "gemini" | "grok-acp" | "antigravity-jsonl"
    ) || (allow_large_history && agent != "codex")
        || (inline_images && !matches!(agent, "claude" | "codex"))
    {
        return Err(SshError::new(
            "invalid_input",
            "Invalid reported conversation agent",
        ));
    }
    // Antigravity has no conversation view: its records are read on from the checkpointed cursor.
    let (offset, checkpoint) = cursor;
    let records = agent == "antigravity-jsonl";
    if !records && (offset > 0 || checkpoint.is_some()) {
        return Err(SshError::new(
            "invalid_input",
            "Invalid reported conversation cursor",
        ));
    }
    let view = if records { "records" } else { "conversation" };
    let mut command = format!(
        "lazysh-agent transcript --agent {agent} --reference={} --view {view} --limit 50{}{}{}",
        quote(reference),
        if inline_images {
            " --inline-images"
        } else {
            ""
        },
        if allow_large_history {
            " --allow-large-history"
        } else {
            ""
        },
        window.flags()?
    );
    if records {
        command.push_str(&format!(" --offset {offset}"));
        push_checkpoint(&mut command, agent, offset, checkpoint)?;
    }
    Ok(command)
}

/// Reads the conversation a reference names, newest messages unless a window says otherwise.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // Native-injected lease and states plus the typed IPC fields.
pub async fn agent_reported_conversation(
    lease: AccessLease,
    state: State<'_, AppState>,
    local: State<'_, crate::local::LocalState>,
    session_id: String,
    agent: String,
    reference: String,
    inline_images: Option<bool>,
    allow_large_history: Option<bool>,
    window: Option<TranscriptWindow>,
    startup: Option<bool>,
    offset: Option<u64>,
    checkpoint: Option<String>,
) -> AccessResult<serde_json::Value> {
    lease
        .run(async {
            let command = reported_conversation_command(
                &agent,
                &reference,
                inline_images.unwrap_or(false),
                allow_large_history.unwrap_or(false),
                &window.unwrap_or_default(),
                (offset.unwrap_or(0), checkpoint.as_deref()),
            )?;
            if startup.unwrap_or(false) {
                if agent != "claude" {
                    return Err(SshError::new(
                        "invalid_input",
                        "Only a reported Claude startup has a live tmux route",
                    ));
                }
                return crate::tmux_jump::chat::read_startup(
                    &session_id,
                    command,
                    &lease,
                    &state,
                    &local,
                )
                .await;
            }
            transcript_result(&lease, &state, &local, &session_id, command, None).await
        })
        .await
}

#[tauri::command]
pub async fn agent_relay_resolve(
    lease: AccessLease,
    state: State<'_, AppState>,
    local: State<'_, crate::local::LocalState>,
    session_id: String,
    event_id: String,
    account_id: String,
    source_id: String,
) -> AccessResult<Option<RelayEventOwner>> {
    lease
        .run(async {
            let command = relay_resolve_command(&event_id, &account_id, &source_id)?;
            let host = crate::host::Host::resolve(&state, &local, &session_id, &lease).await?;
            // A host without a companion that knows relay events owns none of them. Failing it
            // would stop the app from opening the event on any other connected host.
            Ok(serde_json::from_str(
                &host.companion_required(&lease, command, "null").await?,
            )?)
        })
        .await
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RelayEventOwner {
    agent: String,
    session_id: String,
    pane_id: Option<String>,
    pane_server: Option<String>,
}

fn relay_resolve_command(event_id: &str, account_id: &str, source_id: &str) -> Result<String> {
    for id in [event_id, account_id, source_id] {
        if !uuid::Uuid::parse_str(id).is_ok_and(|parsed| parsed.to_string() == id) {
            return Err(SshError::new(
                "invalid_input",
                "Invalid notification identifier",
            ));
        }
    }
    Ok(format!(
        "lazysh-agent relay resolve --event-id {event_id} --account-id {account_id} --source-id {source_id}"
    ))
}

/// The host command that queues one `multiplexer_failed` relay event under `event_id`.
fn multiplexer_failure_command(event_id: &str) -> Result<String> {
    if !uuid::Uuid::parse_str(event_id).is_ok_and(|parsed| parsed.to_string() == event_id) {
        return Err(SshError::new(
            "invalid_input",
            "Invalid notification identifier",
        ));
    }
    Ok(format!(
        "lazysh-agent relay report-multiplexer-failure --event-id {event_id}"
    ))
}

/// Reports a lost tmux server through the SSH connection that outlives it. The companion deduplicates by
/// `event_id`, so a retry after an unanswered attempt cannot notify twice; it does nothing while relay delivery is off.
pub(crate) fn report_multiplexer_failure(
    handle: Arc<SshHandle>,
    lease: AccessLease,
) -> crate::tmux_jump::ServerLossReport {
    // A command-only view of the connection: the report must not depend on the tab that opened the display.
    let (input, _) = mpsc::channel(1);
    let (cancel, _) = watch::channel(false);
    let commands = Arc::new(Session::new(
        handle,
        input,
        cancel,
        lease.clone(),
        check_size,
    ));
    Box::new(move |event_id| {
        Box::pin(async move {
            for attempt in 0..3 {
                if attempt > 0 {
                    tokio::time::sleep(Duration::from_secs(2)).await;
                }
                let Ok(command) = multiplexer_failure_command(&event_id) else {
                    return;
                };
                if crate::host::Host::Remote(commands.clone())
                    .companion(&lease, command)
                    .await
                    .is_ok()
                {
                    return;
                }
            }
        })
    })
}

#[tauri::command]
pub async fn agent_transcripts(
    lease: AccessLease,

    state: State<'_, AppState>,
    local: State<'_, crate::local::LocalState>,
    session_id: String,
    agent: String,
) -> AccessResult<serde_json::Value> {
    lease
        .run(async {
            if matches!(agent.as_str(), "antigravity-jsonl") {
                return Err(SshError::new(
                    "invalid_input",
                    "This adapter requires an explicitly selected transcript file",
                ));
            }
            if !matches!(
                agent.as_str(),
                "claude"
                    | "codex"
                    | "pi"
                    | "omp"
                    | "hermes"
                    | "opencode"
                    | "copilot"
                    | "qoder-ide"
                    | "kimi"
                    | "kimi-code"
                    | "jcode"
                    | "droid"
                    | "gemini"
                    | "cline"
                    | "cursor"
                    | "omo"
                    | "senpi"
                    | "devin-atif"
                    | "amp-json"
                    | "grok-acp"
                    | "qwen-code"
                    | "crush"
                    | "openclaw"
            ) {
                return Err(SshError::new(
                    "invalid_input",
                    "Unsupported transcript adapter",
                ));
            }
            let host = crate::host::Host::resolve(&state, &local, &session_id, &lease).await?;
            Ok(serde_json::from_str(
                &host
                    .companion(
                        &lease,
                        format!("lazysh-agent discover --agent {agent} --limit 50"),
                    )
                    .await?,
            )?)
        })
        .await
}
fn history_command(agent: &str, folder: &str) -> Result<String> {
    if !matches!(agent, "claude" | "codex") {
        return Err(SshError::new(
            "invalid_input",
            "Unsupported history adapter",
        ));
    }
    if !folder.starts_with('/') || folder.len() > 4096 || folder.chars().any(char::is_control) {
        return Err(SshError::new("invalid_input", "Invalid folder"));
    }
    Ok(format!(
        "lazysh-agent history --agent {agent} --limit 30 --folder {}",
        quote(folder)
    ))
}

/// The earlier sessions of one folder, from the host companion (`lazysh-agent history`).
#[tauri::command]
pub async fn agent_history(
    lease: AccessLease,
    state: State<'_, AppState>,
    local: State<'_, crate::local::LocalState>,
    session_id: String,
    agent: String,
    folder: String,
) -> AccessResult<serde_json::Value> {
    lease
        .run(async {
            let command = history_command(&agent, &folder)?;
            transcript_result(&lease, &state, &local, &session_id, command, None).await
        })
        .await
}
#[derive(Serialize)]
pub struct MuxSession {
    id: String,
    name: String,
    windows: u32,
    attached: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    created: Option<u64>,
}
#[tauri::command]
pub async fn list_multiplexer_sessions(
    lease: AccessLease,

    state: State<'_, AppState>,
    local: State<'_, crate::local::LocalState>,
    session_id: String,
    tmux_server: Option<String>,
    kind: Option<crate::multiplexer::MultiplexerKind>,
) -> AccessResult<Vec<MuxSession>> {
    lease
        .run(async {
            let (host, server) = crate::multiplexer::tmux_target(
                &state,
                &local,
                &session_id,
                tmux_server.as_deref(),
                kind,
                &lease,
            )
            .await?;
            let text = host
                .run(
                    &lease,
                    &server.cmd(&[
                        "list-sessions",
                        "-F",
                        "#{session_id}\t#{session_name}\t#{session_windows}\t#{session_attached}\t#{session_created}",
                    ]),
                )
                .await?;
            Ok(text
                .lines()
                .filter_map(|line| {
                    let f = line.split('\t').collect::<Vec<_>>();
                    if f.len() != 5 {
                        return None;
                    }
                    Some(MuxSession {
                        id: f[0].into(),
                        name: f[1].into(),
                        windows: f[2].parse().ok()?,
                        attached: f[3] != "0",
                        created: f[4].parse().ok(),
                    })
                })
                .collect())
        })
        .await
}
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn attach_tmux(
    lease: AccessLease,

    state: State<'_, AppState>,
    session_id: String,
    tmux_server: Option<String>,
    name: String,
    cols: u32,
    rows: u32,
    events: Channel<SshEvent>,
) -> AccessResult<Connected> {
    lease
        .run(async {
            attach_tmux_inner(
                &state,
                lease.clone(),
                session_id,
                tmux_server,
                name,
                cols,
                rows,
                events,
            )
            .await
        })
        .await
}
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn attach_multiplexer(
    lease: AccessLease,

    state: State<'_, AppState>,
    session_id: String,
    tmux_server: Option<String>,
    kind: crate::multiplexer::MultiplexerKind,
    name: String,
    cols: u32,
    rows: u32,
    events: Channel<SshEvent>,
    create_if_missing: Option<bool>,
    backend: Option<crate::herdr_backend::HerdrBackend>,
) -> AccessResult<Connected> {
    lease
        .run(async {
            // Restoration carries its backend, which this connection captures before anything runs on it.
            if let Some(backend) = backend {
                if matches!(kind, crate::multiplexer::MultiplexerKind::Herdr) {
                    crate::herdr_backend::capture(&state.session(&session_id).await?.handle, backend)?;
                } else if !backend.is_system() {
                    return Err(SshError::new("invalid_target", "Only Herdr has a managed backend"));
                }
            }
            let create = create_if_missing.unwrap_or(false);
            // A saved rmux session lives in its daemon's memory: check it before attaching so a vanished one is reported
            // as such (restore then offers to recreate it) instead of opening a terminal that exits at once.
            if create || matches!(kind, crate::multiplexer::MultiplexerKind::Rmux) {
                check_size(cols, rows)?;
                let parent = state.session(&session_id).await?;
                crate::multiplexer::Entry {
                    kind,
                    name: name.clone(),
                    tmux_server: tmux_server.clone(),
                    create_if_missing: create,
                    backend: None,
                }
                .prepare(&parent, &lease)
                .await?;
            }
            // Both public tmux attachment entry points must establish the same
            // native display binding; frontend routing is not the authority.
            if let Some(binary) = kind.binary() {
                return attach_family_inner(
                    &state,
                    lease.clone(),
                    session_id,
                    tmux_server,
                    binary,
                    name,
                    cols,
                    rows,
                    events,
                )
                .await;
            }
            if tmux_server.is_some() {
                return Err(SshError::new(
                    "invalid_tmux_server",
                    "tmux server context is only valid for tmux and rmux",
                ));
            }
            check_size(cols, rows)?;
            // Existing-only selections must pass the same live-session preflight as reconnect and restore.
            let reattach = (create_if_missing == Some(false))
                .then(|| crate::multiplexer::reattach_entry(kind, &name));
            let ordinary_command = match &reattach {
                Some(entry) => entry.command()?,
                None => crate::multiplexer::attach_command(kind, &name)?,
            };
            let parent = state.session(&session_id).await?;
            if let Some(entry) = &reattach {
                entry.prepare(&parent, &lease).await?;
            }
            let guarded = matches!(kind, crate::multiplexer::MultiplexerKind::Herdr)
                && crate::herdr_guard::for_attach(&parent, &name, &lease, reattach.is_some()).await;
            lease.check()?;
            let mut cancellation = parent.cancel.subscribe();
            if *cancellation.borrow() {
                return Err(SshError::new("disconnected", "Session closed"));
            }
            let command = if guarded { crate::herdr_guard::attach_command(&name) } else { ordinary_command };
            let command = if matches!(kind, crate::multiplexer::MultiplexerKind::Herdr) {
                crate::herdr_backend::resolve(&parent, &lease, &command).await?
            } else if matches!(kind, crate::multiplexer::MultiplexerKind::Rex) {
                crate::companion::command(&parent, command, &lease).await?
            } else { command };
            let (mut channel, initial) = tokio::select! { biased;
                _ = cancellation.changed() => return Err(SshError::new("disconnected", "Session closed")),
                result = open_terminal_for(&parent.handle, &lease, cols, rows, Some(command)) => result?,
            };
            let (startup, initial) = if guarded {
                // A failed/uncertain private start closes this owned channel. Never
                // retry ordinary attachment or expose any unconsumed startup bytes.
                let (startup, initial) = crate::herdr_guard::acquire(&parent, &lease, &name, &mut channel, initial, crate::tmux_jump::HandshakeOutput::Terminal).await?;
                (Some(startup), initial)
            } else { (None, initial) };
            let connected = spawn_terminal(
                &state, lease.clone(), parent.handle.clone(), channel, initial, events,
            ).await?;
            if *cancellation.borrow() {
                disconnect_inner(&state, connected.session_id).await?;
                return Err(SshError::new("disconnected", "Session closed"));
            }
            if let Some(startup) = startup {
                let child = state.session(&connected.session_id).await?;
                *child.bindings.herdr.lock().map_err(|_| SshError::new("herdr_chat_unavailable", "Cannot bind Herdr display"))? =
                    Some(crate::herdr_guard::start(startup, crate::herdr_guard::Route::Ssh(child.handle.clone()), child.cancel.subscribe()));
            }
            Ok(connected)
        })
        .await
}
/// A new terminal on the same SSH connection that runs a launched agent in its folder, for a
/// session without a multiplexer. The command is built from the validated launch request, never
/// taken from the renderer.
#[tauri::command]
pub async fn agent_terminal(
    lease: AccessLease,
    state: State<'_, AppState>,
    session_id: String,
    request: crate::herdr_create::CreateRequest,
    cols: u32,
    rows: u32,
    events: Channel<SshEvent>,
) -> AccessResult<Connected> {
    lease
        .run(async {
            check_size(cols, rows)?;
            let command = crate::herdr_create::terminal_command(&request)?;
            let parent = state.session(&session_id).await?;
            let (channel, initial) =
                open_terminal_for(&parent.handle, &lease, cols, rows, Some(command)).await?;
            let connected = spawn_terminal(
                &state,
                lease.clone(),
                parent.handle.clone(),
                channel,
                initial,
                events,
            )
            .await?;
            // A launch that already ended has no session left to name.
            if let (Some(id), Ok(child)) = (
                request.terminal_id(),
                state.session(&connected.session_id).await,
            ) {
                let _ = child.launched_terminal.set(id.to_owned());
            }
            Ok(connected)
        })
        .await
}
#[allow(clippy::too_many_arguments)]
async fn attach_tmux_inner(
    state: &AppState,
    creation: AccessLease,
    session_id: String,
    tmux_server: Option<String>,
    name: String,
    cols: u32,
    rows: u32,
    events: Channel<SshEvent>,
) -> Result<Connected> {
    let binary = crate::tmux_server::Binary::Tmux;
    attach_family_inner(
        state,
        creation,
        session_id,
        tmux_server,
        binary,
        name,
        cols,
        rows,
        events,
    )
    .await
}
/// Attaches a tmux-family server: tmux gets its Jump To control client, rmux a plain terminal on its labelled server.
#[allow(clippy::too_many_arguments)]
async fn attach_family_inner(
    state: &AppState,
    creation: AccessLease,
    session_id: String,
    tmux_server: Option<String>,
    binary: crate::tmux_server::Binary,
    name: String,
    cols: u32,
    rows: u32,
    events: Channel<SshEvent>,
) -> Result<Connected> {
    check_size(cols, rows)?;
    if name.is_empty() || name.len() > 200 || name.chars().any(char::is_control) {
        return Err(SshError::new(
            "invalid_session",
            "Invalid tmux session name",
        ));
    }
    let parent = state.session(&session_id).await?;
    let server = crate::tmux_server::TmuxServer::parse_for(binary, tmux_server.as_deref())?;
    let marker = format!("LAZYSH_ATTACH_{}", uuid::Uuid::new_v4().simple());
    let command = crate::tmux_jump::attach_command(&name, &marker, &server);
    let (mut channel, mut initial) =
        open_terminal_for(&parent.handle, &creation, cols, rows, Some(command)).await?;
    let identity = crate::tmux_jump::handshake(
        &mut channel,
        &mut initial,
        &marker,
        crate::tmux_jump::HandshakeOutput::Terminal,
    )
    .await;
    let control = match identity {
        Some(identity) if binary == crate::tmux_server::Binary::Tmux => {
            crate::tmux_jump::prepare(&parent.handle, identity, &name, &server, &creation).await
        }
        Some(identity) => {
            crate::tmux_jump::prepare_rmux(&parent, identity, &name, &server, &creation).await
        }
        _ => None,
    };
    let control_events = control.as_ref().map(|_| events.clone());
    // Only tmux's own `%exit` wording is understood; rmux speaks its own protocol.
    let report = (binary == crate::tmux_server::Binary::Tmux)
        .then(|| report_multiplexer_failure(parent.handle.clone(), creation.clone()));
    let connected = spawn_terminal(
        state,
        creation,
        parent.handle.clone(),
        channel,
        initial,
        events,
    )
    .await?;
    let child = state.session(&connected.session_id).await?;
    *child
        .bindings
        .tmux_server
        .lock()
        .map_err(|_| SshError::new("tmux_unavailable", "Cannot bind tmux server"))? = Some(server);
    if let Some((control, events)) = control.zip(control_events) {
        *child
            .bindings
            .tmux
            .lock()
            .map_err(|_| SshError::new("tmux_unavailable", "Cannot bind tmux display"))? =
            Some(crate::tmux_jump::start(
                match report {
                    Some(report) => control.with_server_loss_report(report),
                    None => control,
                }
                .with_focus_changes(tmux_focus_events(&child, events)),
                child.cancel.subscribe(),
            ));
    }
    Ok(connected)
}

#[cfg(test)]
mod tests {
    #[tokio::test]
    async fn connection_failure_reasons_preserve_the_transport_kind() {
        let lookup = super::connect_socket("\0", 22).await.unwrap_err();
        assert_eq!(lookup.kind(), "ssh_error");
        assert_eq!(lookup.connect_reason, Some(super::ConnectReason::Lookup));
        let refused = super::connection_error(
            std::io::Error::from(std::io::ErrorKind::ConnectionRefused),
            Some(super::ConnectReason::Refused),
        );
        let json = serde_json::to_value(refused.for_host("jump")).unwrap();
        assert_eq!(json["kind"], "ssh_error");
        assert_eq!(json["connectReason"], "refused");
        assert_eq!(json["hostId"], "jump");
        let other = super::connection_error(
            std::io::Error::from(std::io::ErrorKind::ConnectionReset),
            None,
        );
        assert!(serde_json::to_value(other)
            .unwrap()
            .get("connectReason")
            .is_none());
    }
    #[test]
    fn relay_resolution_requires_canonical_ids_for_every_argument() {
        use super::relay_resolve_command;
        let event = "f4583e32-ccf0-46cb-9015-1bf5f5eb900d";
        let account = "31baa7eb-2d24-4e36-aceb-a626710b7815";
        let source = "90551809-e90d-4df6-8424-170279e41383";
        assert_eq!(
            relay_resolve_command(event, account, source).unwrap(),
            format!("lazysh-agent relay resolve --event-id {event} --account-id {account} --source-id {source}")
        );
        assert!(relay_resolve_command("$(echo unexpected)", account, source).is_err());
        assert!(relay_resolve_command(event, &account.to_uppercase(), source).is_err());
        assert!(relay_resolve_command(event, account, &source.replace('-', "")).is_err());
    }

    #[test]
    fn conversation_errors_only_expose_exact_known_classes() {
        use super::ExecOutput;
        let result = |stderr: &[u8]| {
            ExecOutput {
                status: Some(1),
                stdout: Vec::new(),
                stderr: stderr.to_vec(),
            }
            .conversation_text()
            .unwrap_err()
            .message()
            .to_owned()
        };
        assert!(result(b"lazysh-agent: TooLarge: operation failed\n").contains("TooLarge"));
        for stderr in [
            b"lazysh-agent: TooLarge: operation failed\nsecret".as_slice(),
            b"secret",
            b"",
        ] {
            let error = result(stderr);
            assert!(error.contains("Remote command exited"));
            assert!(!error.contains("secret"));
        }
        let mut noisy = Vec::new();
        super::capture_diagnostic(&mut noisy, b"lazysh-agent: TooLarge: operation failed\n");
        super::capture_diagnostic(&mut noisy, &vec![b'x'; 2 * 1024 * 1024]);
        assert_eq!(noisy.len(), 128);
        assert!(result(&noisy).contains("Remote command exited"));
    }
    #[cfg(unix)]
    #[path = "account_usage_fixture.rs"]
    mod account_usage_fixture;
    #[cfg(unix)]
    #[path = "acp_fixture.rs"]
    mod acp_fixture;
    #[cfg(target_os = "linux")]
    #[path = "agent_board_fixture.rs"]
    mod agent_board_fixture;
    #[cfg(target_os = "linux")]
    #[path = "agent_board_multiplexer_fixture.rs"]
    mod agent_board_multiplexer_fixture;
    #[cfg(target_os = "linux")]
    #[path = "agent_pane_tap_fixture.rs"]
    mod agent_pane_tap_fixture;
    #[cfg(unix)]
    #[path = "agent_terminal_fixture.rs"]
    mod agent_terminal_fixture;
    #[cfg(unix)]
    #[path = "auth_listeners_fixture.rs"]
    mod auth_listeners_fixture;
    #[cfg(unix)]
    #[path = "auth_signin_fixture.rs"]
    mod auth_signin_fixture;
    #[cfg(unix)]
    #[path = "auth_tunnel_fixture.rs"]
    mod auth_tunnel_fixture;
    #[cfg(unix)]
    #[path = "browser_watch_fixture.rs"]
    mod browser_watch_fixture;
    #[cfg(unix)]
    #[path = "client_environment_fixture.rs"]
    mod client_environment_fixture;
    #[cfg(unix)]
    #[path = "companion_fixture.rs"]
    mod companion_fixture;
    #[cfg(target_os = "linux")]
    #[path = "connection_loss_fixture.rs"]
    mod connection_loss_fixture;
    #[cfg(target_os = "linux")]
    #[path = "connection_parity_fixture.rs"]
    mod connection_parity_fixture;
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[path = "core_output_fixture.rs"]
    mod core_output_fixture;
    #[path = "external_host_fixture.rs"]
    mod external_host_fixture;
    #[cfg(unix)]
    #[path = "file_download_fixture.rs"]
    mod file_download_fixture;
    #[cfg(unix)]
    #[path = "herdr_events_fixture.rs"]
    mod herdr_events_fixture;
    #[cfg(unix)]
    #[path = "host_browser_fixture.rs"]
    mod host_browser_fixture;
    #[path = "host_clipboard_fixture.rs"]
    mod host_clipboard_fixture;
    #[cfg(target_os = "linux")]
    #[path = "host_setup_fixture.rs"]
    mod host_setup_fixture;
    #[cfg(target_os = "linux")]
    #[path = "managed_herdr_fixture.rs"]
    mod managed_herdr_fixture;
    #[path = "owned_sshd.rs"]
    mod owned_sshd;
    #[cfg(unix)]
    #[path = "repository_review_fixture.rs"]
    mod repository_review_fixture;
    #[cfg(unix)]
    #[path = "temporary_attachment_fixture.rs"]
    mod temporary_attachment_fixture;
    #[cfg(unix)]
    #[path = "transcript_image_fixture.rs"]
    mod transcript_image_fixture;
    #[cfg(unix)]
    #[path = "transcript_watch_fixture.rs"]
    mod transcript_watch_fixture;
    #[cfg(unix)]
    #[path = "watch_events.rs"]
    mod watch_events;
    #[cfg(windows)]
    #[path = "windows_openssh_fixture.rs"]
    mod windows_openssh_fixture;
    #[cfg(windows)]
    #[path = "windows_openssh_install_fixture.rs"]
    mod windows_openssh_install_fixture;
    use super::test_support::*;
    fn fixture_state() -> (tempfile::TempDir, AppState) {
        let directory = tempfile::tempdir().unwrap();
        let state = AppState::new(directory.path().into()).unwrap();
        (directory, state)
    }
    fn ed25519_key() -> russh::keys::PrivateKey {
        russh::keys::PrivateKey::random(&mut rand::rng(), russh::keys::Algorithm::Ed25519).unwrap()
    }
    struct TerminalFixture {
        server: TestServer,
        task: tokio::task::JoinHandle<()>,
        directory: tempfile::TempDir,
        state: AppState,
        rx: mpsc::UnboundedReceiver<serde_json::Value>,
        connected: Connected,
    }
    async fn json_terminal_fixture() -> TerminalFixture {
        let (host, server, task) = server(false).await;
        let (directory, state) = fixture_state();
        state.config().unwrap().hosts.push(host.clone());
        let (events, rx) = json_events();
        let connected = password_terminal(&state, &host, events).await;
        TerminalFixture {
            server,
            task,
            directory,
            state,
            rx,
            connected,
        }
    }
    async fn password_handle(state: &AppState, host: &Host) -> Arc<SshHandle> {
        Arc::new(
            authenticate(state, host, Some("test-password".into()), None, None)
                .await
                .unwrap(),
        )
    }
    async fn password_error(state: &AppState, host: &Host) -> SshError {
        authenticate(state, host, Some("test-password".into()), None, None)
            .await
            .err()
            .unwrap()
    }
    async fn key_handle(
        state: &AppState,
        host: &Host,
        key: &russh::keys::PrivateKey,
    ) -> Arc<SshHandle> {
        Arc::new(
            authenticate(
                state,
                host,
                None,
                Some(key.to_openssh(Default::default()).unwrap().to_string()),
                None,
            )
            .await
            .unwrap(),
        )
    }
    async fn password_terminal(
        state: &AppState,
        host: &Host,
        events: Channel<SshEvent>,
    ) -> Connected {
        start_session(
            state,
            host.id.clone(),
            Some("test-password".into()),
            None,
            None,
            80,
            24,
            events,
        )
        .await
        .unwrap()
    }
    async fn finish_session(session: &Session) {
        session.cancel.send_replace(true);
        timeout(Duration::from_secs(3), async {
            while !*session.finished.borrow() {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
    }
    fn metadata_host(id: &str, name: &str) -> Host {
        Host {
            default_multiplexer: None,
            default_multiplexer_next: None,
            transport: None,
            mosh: None,
            et: None,
            id: id.into(),
            name: name.into(),
            hostname: "example.test".into(),
            port: 22,
            username: "user".into(),
            fingerprint: None,
            credentials_stored: false,
            jump_host_id: None,
            forward_agent: false,
            client_environment: false,
            biometric_unlock: false,
        }
    }
    #[test]
    fn managed_herdr_setup_updates_only_the_matching_hosts_empty_default() {
        let (_directory, state) = fixture_state();
        let origin = metadata_host("setup-target", "Original label");
        let mut updated = origin.clone();
        updated.name = "Edited label".into();
        let saved_default = DefaultMultiplexer {
            kind: crate::multiplexer::MultiplexerKind::Tmux,
            name: "existing".into(),
            backend: None,
        };
        updated.default_multiplexer_next = Some(saved_default.clone());
        save_host_inner(&state, updated.clone()).unwrap();
        assert!(!set_setup_managed_herdr(&state, &origin).unwrap());

        updated.default_multiplexer_next = None;
        updated.default_multiplexer = Some(saved_default);
        save_host_inner(&state, updated.clone()).unwrap();
        assert!(!set_setup_managed_herdr(&state, &origin).unwrap());

        updated.default_multiplexer = None;
        save_host_inner(&state, updated.clone()).unwrap();
        let mut other_route = origin.clone();
        other_route.port = 2222;
        assert!(!set_setup_managed_herdr(&state, &other_route).unwrap());
        assert!(set_setup_managed_herdr(&state, &origin).unwrap());
        let actual = serde_json::to_value(state.host(&origin.id).unwrap()).unwrap();
        let mut expected = serde_json::to_value(updated).unwrap();
        expected["defaultMultiplexer"] = serde_json::json!({
            "kind":"herdr","name":"main","backend":"managed",
        });
        assert_eq!(actual, expected);
    }
    fn access_lease() -> crate::app_lock::AccessLease {
        crate::app_lock::AccessState::disabled()
            .lease(None)
            .unwrap()
    }
    use super::*;
    use russh::{server, ChannelId, Pty};
    use std::sync::atomic::{AtomicUsize, Ordering};
    #[tokio::test]
    async fn closing_during_delayed_verification_aborts_transport_before_credentials() {
        let (_directory, state) = fixture_state();
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .unwrap();
        let port = listener.local_addr().unwrap().port();
        let (accepted, ready) = tokio::sync::oneshot::channel();
        let peer = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            accepted.send(()).unwrap();
            // Withhold the SSH identification, so verification cannot finish.
            let mut buffer = [0; 512];
            while stream.read(&mut buffer).await.unwrap() != 0 {}
        });
        let host = Host {
            default_multiplexer: None,
            default_multiplexer_next: None,
            transport: None,
            mosh: None,
            et: None,
            id: "delayed".into(),
            name: "Delayed".into(),
            hostname: "127.0.0.1".into(),
            port,
            username: "user".into(),
            fingerprint: None,
            credentials_stored: false,
            client_environment: false,
            biometric_unlock: true,
            jump_host_id: None,
            forward_agent: false,
        };
        let operations = tauri_plugin_lazysh_vault::CredentialOperations::default();
        let operation = operations.begin();
        let credential_reads = Arc::new(AtomicUsize::new(0));
        let reads = credential_reads.clone();
        let connection = tokio::spawn(async move {
            let handle = during_connect(&operation, verified_connection(&state, &host)).await?;
            reads.fetch_add(1, Ordering::SeqCst);
            close_failed_connect(&handle).await;
            Ok::<_, SshError>(())
        });
        ready.await.unwrap();
        operations.cancel();
        assert_eq!(connection.await.unwrap().unwrap_err().kind, "cancelled");
        assert_eq!(credential_reads.load(Ordering::SeqCst), 0);
        timeout(Duration::from_secs(2), peer)
            .await
            .unwrap()
            .unwrap();
        assert!(operations.begin().check().is_ok());
    }

    #[tokio::test]
    async fn credential_operations_serialize_remember_then_forget_without_blocking_other_hosts() {
        let (_dir, state) = fixture_state();
        let first = state.credential_guard("one").await;
        let other_host = timeout(Duration::from_millis(100), state.credential_guard("two"))
            .await
            .unwrap();
        drop(other_host);
        let saved = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let forgotten = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let task = {
            let state = state.clone();
            let saved = saved.clone();
            let forgotten = forgotten.clone();
            tokio::spawn(async move {
                let _guard = state.credential_guard("one").await;
                assert!(saved.load(Ordering::SeqCst));
                saved.store(false, Ordering::SeqCst);
                forgotten.store(true, Ordering::SeqCst);
            })
        };
        tokio::task::yield_now().await;
        assert!(!forgotten.load(Ordering::SeqCst));
        saved.store(true, Ordering::SeqCst);
        drop(first);
        task.await.unwrap();
        assert!(!saved.load(Ordering::SeqCst));
        assert!(forgotten.load(Ordering::SeqCst));
    }

    #[test]
    fn history_command_lists_one_quoted_folder_for_claude_and_codex_only() {
        assert_eq!(
            history_command("claude", "/work/it's here").unwrap(),
            "lazysh-agent history --agent claude --limit 30 --folder '/work/it'\\''s here'"
        );
        assert!(history_command("codex", "/work").is_ok());
        for (agent, folder) in [
            ("pi", "/work"),
            ("claude", "relative"),
            ("claude", ""),
            ("claude", "/work\n; rm -rf /"),
            ("claude", &format!("/{}", "a".repeat(4096))),
        ] {
            assert!(
                history_command(agent, folder).is_err(),
                "{agent} {folder:?}"
            );
        }
    }

    #[test]
    fn default_multiplexer_is_optional_validated_and_preserved_without_changing_transport_or_credentials(
    ) {
        let base = serde_json::to_value(metadata_host("mux-default", "Default")).unwrap();
        let old: Host = serde_json::from_value(base.clone()).unwrap();
        assert!(old.default_multiplexer.is_none());
        assert!(base.get("defaultMultiplexer").is_none());
        for kind in ["tmux", "herdr", "zellij"] {
            let mut value = base.clone();
            value["transport"] = serde_json::json!("mosh");
            let selected = if kind == "herdr" {
                "named-workspace"
            } else {
                "named 'workspace; literal"
            };
            value["defaultMultiplexer"] = serde_json::json!({"kind":kind,"name":selected});
            if kind == "herdr" {
                value["defaultMultiplexer"]["backend"] = serde_json::json!("managed");
            }
            let host: Host = serde_json::from_value(value).unwrap();
            assert_eq!(old.credential_binding(), host.credential_binding());
            let (dir, state) = fixture_state();
            save_host_inner(&state, host).unwrap();
            let reload = AppState::new(dir.path().into()).unwrap();
            let reloaded = reload.host("mux-default").unwrap();
            assert_eq!(reloaded.transport, Some(Transport::Mosh));
            assert_eq!(
                reloaded.default_multiplexer.as_ref().unwrap().name,
                selected
            );
            assert_eq!(
                reloaded.default_multiplexer.as_ref().unwrap().backend,
                (kind == "herdr").then_some(crate::herdr_backend::HerdrBackend::Managed)
            );
            assert_eq!(
                serde_json::to_value(&reloaded).unwrap()["defaultMultiplexer"]["kind"],
                kind
            );
        }
        let mut future = base.clone();
        future["defaultMultiplexer"] = serde_json::json!({"kind":"future-mux","name":"work"});
        assert!(serde_json::from_value::<Host>(future)
            .unwrap()
            .default_multiplexer
            .is_none());
        // A Rex block id is not a saved default: it reads as none, and saving one is refused.
        let mut rex = base.clone();
        rex["defaultMultiplexer"] =
            serde_json::json!({"kind":"rex","name":"block:00000000-0000-7000-8000-000000000002"});
        assert!(serde_json::from_value::<Host>(rex)
            .unwrap()
            .default_multiplexer
            .is_none());
        assert!(crate::multiplexer::default_entry_command(
            crate::multiplexer::MultiplexerKind::Rex,
            "block:00000000-0000-7000-8000-000000000002",
        )
        .is_err());
        for invalid in [
            serde_json::json!({"kind":7,"name":"work"}),
            serde_json::json!({"kind":"tmux","name":""}),
            serde_json::json!({"kind":"tmux","name":"   "}),
            serde_json::json!({"kind":"tmux","name":"bad.name"}),
            serde_json::json!({"kind":"tmux","name":"bad:name"}),
            serde_json::json!({"kind":"tmux","name":"line\nnext"}),
            serde_json::json!({"kind":"tmux","name":"é".repeat(101)}),
            serde_json::json!({"kind":"zellij","name":"--option"}),
            serde_json::json!({"kind":"herdr","name":"ok","command":"bad"}),
            serde_json::json!({"kind":"herdr","name":"ok","backend":"other"}),
            serde_json::json!({"kind":"tmux","name":"ok","backend":"managed"}),
            serde_json::json!({"kind":"herdr","name":"bad name"}),
            serde_json::json!({"kind":"herdr","name":".."}),
            serde_json::json!({"kind":"herdr","name":"a".repeat(65)}),
        ] {
            let mut value = base.clone();
            value["defaultMultiplexer"] = invalid;
            assert!(serde_json::from_value::<Host>(value.clone()).is_err());
            let (dir, _) = fixture_state();
            fs::write(
                dir.path().join("hosts.json"),
                serde_json::to_vec(&vec![value]).unwrap(),
            )
            .unwrap();
            assert!(AppState::new(dir.path().into()).is_err());
        }
    }

    #[test]
    fn transport_preferences_validate_and_survive_host_reload() {
        let legacy = serde_json::json!({
            "id":"transport-host", "name":"Transport", "hostname":"example.test",
            "port":22, "username":"user"
        });
        let old: Host = serde_json::from_value(legacy.clone()).unwrap();
        assert_eq!(old.transport, None);
        let mut value = legacy;
        value["transport"] = serde_json::json!("auto");
        value["mosh"] =
            serde_json::json!({"serverPath":"mosh-server","portMin":60000,"portMax":61000});
        value["et"] = serde_json::json!({"serverPath":"etterminal","port":2022});
        let host: Host = serde_json::from_value(value.clone()).unwrap();
        let (dir, state) = fixture_state();
        save_host_inner(&state, host).unwrap();
        let reloaded = AppState::new(dir.path().into())
            .unwrap()
            .host("transport-host")
            .unwrap();
        assert_eq!(reloaded.transport, Some(Transport::Auto));
        let saved = serde_json::to_value(reloaded).unwrap();
        assert_eq!(saved["mosh"], value["mosh"]);
        assert_eq!(saved["et"]["port"], 2022);
        for (field, bad) in [
            ("mosh", serde_json::json!({"portMin":0})),
            ("mosh", serde_json::json!({"portMin":1,"portMax":65535})),
            ("et", serde_json::json!({"port":0})),
            ("et", serde_json::json!({"serverPath":"bad\npath"})),
        ] {
            let mut invalid = value.clone();
            invalid[field] = bad;
            let host: Host = serde_json::from_value(invalid).unwrap();
            assert!(save_host_inner(&state, host).is_err());
        }
        value["transport"] = serde_json::json!("unknown");
        assert!(serde_json::from_value::<Host>(value).is_err());
    }

    #[test]
    fn credential_cleanup_metadata_is_native_owned_and_survives_restart() {
        let (dir, state) = fixture_state();
        let mut host = metadata_host("credential-host", "Credentials");
        host.credentials_stored = true;
        let mut host = save_host_inner(&state, host).unwrap();
        assert!(!host.credentials_stored);
        state.mark_credentials(&host.id, true).unwrap();
        host.credentials_stored = false;
        let host = save_host_inner(&state, host).unwrap();
        assert!(host.credentials_stored);
        let reloaded = AppState::new(dir.path().into()).unwrap();
        assert!(reloaded.host(&host.id).unwrap().credentials_stored);
        reloaded.mark_credentials(&host.id, false).unwrap();
        assert!(
            !AppState::new(dir.path().into())
                .unwrap()
                .host(&host.id)
                .unwrap()
                .credentials_stored
        );
    }

    #[test]
    fn biometric_policy_changes_preserve_saved_identities_until_explicit_forget() {
        for initially_protected in [false, true] {
            let (dir, state) = fixture_state();
            let mut host = metadata_host("saved-identity", "Saved identity");
            host.fingerprint = Some("SHA256:verified".into());
            host.biometric_unlock = initially_protected;
            state.config().unwrap().hosts.push(host.clone());
            state.mark_credentials(&host.id, true).unwrap();
            let before = fs::read(dir.path().join("hosts.json")).unwrap();
            let mut changed = host.clone();
            changed.biometric_unlock = !initially_protected;
            changed.name = "Uncommitted edit".into();
            changed.credentials_stored = false;
            let error = save_host_inner(&state, changed.clone()).unwrap_err();
            assert_eq!(error.kind, "credential_policy_change");
            assert!(error.message.contains("Forget saved credentials"));
            assert_eq!(fs::read(dir.path().join("hosts.json")).unwrap(), before);
            let retained = AppState::new(dir.path().into())
                .unwrap()
                .host(&host.id)
                .unwrap();
            assert!(retained.credentials_stored);
            assert_eq!(retained.biometric_unlock, initially_protected);
            assert_eq!(retained.name, "Saved identity");
            state.mark_credentials(&host.id, false).unwrap();
            let saved = save_host_inner(&state, changed).unwrap();
            assert_eq!(saved.biometric_unlock, !initially_protected);
            assert!(!saved.credentials_stored);
        }
    }

    #[tokio::test]
    async fn deleting_bastion_rechecks_dependencies_added_while_vault_removal_is_pending() {
        let (_dir, state) = fixture_state();
        let jump = Host {
            default_multiplexer: None,
            default_multiplexer_next: None,
            transport: None,
            mosh: None,
            et: None,
            id: "jump".into(),
            name: "Jump".into(),
            hostname: "jump.test".into(),
            port: 22,
            username: "user".into(),
            fingerprint: None,
            credentials_stored: false,
            client_environment: false,
            biometric_unlock: false,
            jump_host_id: None,
            forward_agent: false,
        };
        let mut target = Host {
            default_multiplexer: None,
            default_multiplexer_next: None,
            transport: None,
            mosh: None,
            et: None,
            id: "target".into(),
            name: "Target".into(),
            hostname: "target.test".into(),
            ..jump.clone()
        };
        save_host_inner(&state, jump).unwrap();
        save_host_inner(&state, target.clone()).unwrap();
        let (ready, pending) = tokio::sync::oneshot::channel();
        let (resume, resumed) = tokio::sync::oneshot::channel();
        let deletion = {
            let state = state.clone();
            tokio::spawn(async move {
                let _guard = state.credential_guard("jump").await;
                assert!(!state
                    .config()
                    .unwrap()
                    .hosts
                    .iter()
                    .any(|host| host.jump_host_id.as_deref() == Some("jump")));
                ready.send(()).unwrap();
                resumed.await.unwrap();
                remove_host_metadata(&state, "jump")
            })
        };
        pending.await.unwrap();
        {
            let _guard = state.credential_guard("target").await;
            target.jump_host_id = Some("jump".into());
            save_host_inner(&state, target).unwrap();
        }
        resume.send(()).unwrap();
        let error = deletion.await.unwrap().unwrap_err();
        assert_eq!(error.kind, "host_in_use");
        assert!(state.host("jump").is_ok());
        assert_eq!(
            state.host("target").unwrap().jump_host_id.as_deref(),
            Some("jump")
        );
    }

    #[test]
    fn reported_reference_replies_never_carry_a_host_path() {
        let id = "4e0da3cb-f6d1-468c-89fb-52d2602bd310";
        let available = serde_json::json!({"schemaVersion":1,"sessionId":"owned","status":"available","reference":id,"paneId":"%7","reportedAt":"2026-11-09T10:00:00Z"});
        assert_eq!(
            reported_reference_reply(available.clone(), "owned").unwrap(),
            available
        );
        let missing = serde_json::json!({"schemaVersion":1,"sessionId":"owned","status":"missing"});
        assert!(reported_reference_reply(missing.clone(), "owned").is_ok());
        let mut with_path = available.clone();
        with_path["path"] = serde_json::json!("/private/history.jsonl");
        let mut as_reference = available.clone();
        as_reference["reference"] = serde_json::json!("/private/history.jsonl");
        let mut legacy = with_path.clone();
        legacy.as_object_mut().unwrap().remove("reference");
        let mut missing_with_path = missing.clone();
        missing_with_path["path"] = serde_json::json!("/private/history.jsonl");
        for bad in [with_path, as_reference, legacy, missing_with_path] {
            assert!(reported_reference_reply(bad, "owned").is_err());
        }
        assert!(reported_reference_reply(available, "other").is_err());
    }

    #[test]
    fn reported_conversation_commands_name_a_reference_never_a_path() {
        let id = "4e0da3cb-f6d1-468c-89fb-52d2602bd310";
        let tail = TranscriptWindow::default();
        assert_eq!(
            reported_conversation_command("codex", id, false, false, &tail, (0, None)).unwrap(),
            format!("lazysh-agent transcript --agent codex --reference='{id}' --view conversation --limit 50")
        );
        let before = TranscriptWindow {
            before: Some("m'1".into()),
            ..Default::default()
        };
        assert_eq!(
            reported_conversation_command("claude", id, true, false, &before, (0, None)).unwrap(),
            format!("lazysh-agent transcript --agent claude --reference='{id}' --view conversation --limit 50 --inline-images --before='m'\\''1'")
        );
        // Large history and previews are the readers' own: Codex alone has the first, Claude Code and Codex the second.
        assert_eq!(
            reported_conversation_command("codex", id, false, true, &tail, (0, None)).unwrap(),
            format!("lazysh-agent transcript --agent codex --reference='{id}' --view conversation --limit 50 --allow-large-history")
        );
        assert!(
            reported_conversation_command("gemini", id, false, false, &tail, (0, None)).is_ok()
        );
        assert!(
            reported_conversation_command("grok-acp", id, false, false, &tail, (0, None)).is_ok()
        );
        assert!(
            reported_conversation_command("claude", id, false, true, &tail, (0, None)).is_err()
        );
        assert!(
            reported_conversation_command("gemini", id, true, false, &tail, (0, None)).is_err()
        );
        // Antigravity alone reads records, on from a checkpoint; a conversation has no cursor.
        let records = format!("lazysh-agent transcript --agent antigravity-jsonl --reference='{id}' --view records --limit 50");
        let reported =
            |agent, cursor| reported_conversation_command(agent, id, false, false, &tail, cursor);
        assert_eq!(
            reported("antigravity-jsonl", (0, None)).unwrap(),
            format!("{records} --offset 0")
        );
        assert_eq!(
            reported("antigravity-jsonl", (880, Some("v1:880:ab"))).unwrap(),
            format!("{records} --offset 880 --checkpoint='v1:880:ab'")
        );
        for (agent, cursor) in [
            ("antigravity-jsonl", (880, None)),
            ("antigravity-jsonl", (880, Some("v1;id"))),
            ("claude", (880, None)),
            ("claude", (0, Some("v1:880:ab"))),
        ] {
            assert!(reported(agent, cursor).is_err());
        }
        for (agent, reference) in [
            ("claude; touch bad", id),
            ("opencode", id),
            ("claude", "/home/owner/session.jsonl"),
            ("claude", "4E0DA3CB-F6D1-468C-89FB-52D2602BD310"),
        ] {
            assert!(reported_conversation_command(
                agent,
                reference,
                false,
                false,
                &tail,
                (0, None)
            )
            .is_err());
        }
    }

    #[test]
    fn transcript_command_rejects_adapter_injection_and_quotes_paths() {
        assert_eq!(transcript_command("kimi-code", "/host/wire.jsonl", 0, None).unwrap(), "lazysh-agent transcript --agent kimi-code --path '/host/wire.jsonl' --offset 0 --limit 50");
        assert_eq!(transcript_command("grok-acp", "/host/updates.jsonl", 0, None).unwrap(), "lazysh-agent transcript --agent grok-acp --path '/host/updates.jsonl' --offset 0 --limit 50");
        assert!(transcript_command("grok", "/host/updates.jsonl", 0, None).is_err());
        let checkpoint = format!("v1:100:{}", "a".repeat(64));
        assert_eq!(transcript_command("antigravity-jsonl", "/host/transcript.jsonl", 50, Some(&checkpoint)).unwrap(),
            format!("lazysh-agent transcript --agent antigravity-jsonl --path '/host/transcript.jsonl' --offset 50 --limit 50 --checkpoint='{checkpoint}'"));
        assert!(
            transcript_command("antigravity-jsonl", "/host/transcript.jsonl", 50, None).is_err()
        );
        assert!(transcript_command(
            "antigravity-jsonl",
            "/host/transcript.jsonl",
            50,
            Some("v1:100:$(execute)")
        )
        .is_err());
        assert!(
            transcript_command("claude", "/host/transcript.jsonl", 0, Some(&checkpoint)).is_err()
        );
        assert!(transcript_command("claude; touch /tmp/nope", "/a", 0, None).is_err());
        assert!(transcript_command("codex", "/a\0b", 0, None).is_err());
        assert!(transcript_command("codex", "/a", u64::MAX, None).is_err());
        assert_eq!(transcript_command("claude", "/a'b;$(cmd)", 17, None).unwrap(), "lazysh-agent transcript --agent claude --path '/a'\\''b;$(cmd)' --offset 17 --limit 50");
    }

    #[test]
    fn checkpointed_records_guard_requests_before_any_session_or_ssh_work() {
        let hash = "a".repeat(64);
        let token = format!("g1:{hash}:10:20:{hash}");
        for (agent, offset, checkpoint, view, session, enabled, accepted) in [
            ("grok-acp", 0, None, None, None, true, true),
            (
                "grok-acp",
                10,
                Some(token.as_str()),
                Some("records"),
                None,
                true,
                true,
            ),
            ("grok-acp", 0, None, None, None, false, true),
            ("claude", 0, None, None, None, true, false),
            ("antigravity-jsonl", 0, None, None, None, true, false),
            ("grok-acp", 0, None, Some("conversation"), None, true, false),
            ("grok-acp", 0, None, None, Some(""), true, false),
            ("grok-acp", 1, None, None, None, true, false),
            (
                "grok-acp",
                11,
                Some(token.as_str()),
                None,
                None,
                true,
                false,
            ),
            (
                "grok-acp",
                10,
                Some(token.as_str()),
                None,
                None,
                false,
                false,
            ),
            (
                "grok-acp",
                0,
                Some("g1:$(execute)"),
                None,
                None,
                true,
                false,
            ),
        ] {
            let result = transcript_request_command(
                agent,
                "/a'b;$(cmd)",
                offset,
                checkpoint,
                view,
                session,
                TranscriptFlags {
                    checkpointed: enabled,
                    inline_images: false,
                },
            );
            assert_eq!(result.is_ok(), accepted, "{agent} {offset} {enabled}");
            if let Ok(command) = result {
                assert_eq!(command.contains(" --checkpointed"), enabled);
                assert!(command.contains("--path '/a'\\''b;$(cmd)'"));
                if let Some(token) = checkpoint {
                    assert!(command.ends_with(&format!(" --checkpoint='{token}'")));
                }
            }
        }
    }

    #[test]
    fn inline_image_options_are_explicit_and_rejected_before_ssh_for_other_sources() {
        for (agent, view, recorded_id, offset, checkpoint, checkpointed, accepted) in [
            ("grok-acp", None, None, 0, None, false, true),
            ("grok-acp", Some("records"), None, 0, None, false, true),
            ("claude", None, None, 0, None, false, true),
            ("claude", Some("records"), None, 10, None, false, true),
            ("claude", Some("conversation"), None, 0, None, false, true),
            ("claude", Some("conversation"), None, 1, None, false, false),
            ("claude", None, None, 0, Some("invalid"), false, false),
            ("claude", None, None, 0, None, true, false),
            ("claude", None, Some("recording"), 0, None, false, false),
            ("codex", None, None, 0, None, false, true),
            ("codex", Some("records"), None, 10, None, false, true),
            ("codex", Some("conversation"), None, 0, None, true, false),
            ("codex", Some("conversation"), None, 0, None, false, true),
            ("codex", Some("conversation"), None, 1, None, false, false),
            ("codex", None, None, 0, Some("invalid"), false, false),
            ("codex", None, None, 0, None, true, false),
            ("codex", None, Some("recording"), 0, None, false, false),
            ("pi", None, None, 0, None, false, false),
            (
                "grok-acp",
                Some("conversation"),
                None,
                0,
                None,
                false,
                false,
            ),
            ("grok-acp", None, Some("recording"), 0, None, false, false),
        ] {
            let result = transcript_request_command(
                agent,
                "/owned/a'b.png.jsonl",
                offset,
                checkpoint,
                view,
                recorded_id,
                TranscriptFlags {
                    checkpointed,
                    inline_images: true,
                },
            );
            assert_eq!(result.is_ok(), accepted);
            if let Ok(command) = result {
                assert!(command.ends_with(" --inline-images"));
            }
        }
        let hash = "a".repeat(64);
        let token = format!("g1:{hash}:10:20:{hash}");
        let enabled = transcript_request_command(
            "grok-acp",
            "/owned/updates",
            10,
            Some(&token),
            None,
            None,
            TranscriptFlags {
                checkpointed: true,
                inline_images: true,
            },
        )
        .unwrap();
        assert!(enabled.contains(&format!(" --checkpoint='{token}'")));
        assert!(enabled.ends_with(" --inline-images"));
        let legacy = transcript_request_command(
            "grok-acp",
            "/owned/updates",
            0,
            None,
            None,
            None,
            TranscriptFlags::default(),
        )
        .unwrap();
        assert!(!legacy.contains("inline-images"));
    }

    #[test]
    fn transcript_windows_quote_the_message_id_and_admit_one_anchor() {
        let window =
            |json: serde_json::Value| serde_json::from_value::<TranscriptWindow>(json).unwrap();
        assert_eq!(window(serde_json::json!({})).flags().unwrap(), "");
        assert_eq!(
            window(serde_json::json!({"fromStart": true}))
                .flags()
                .unwrap(),
            " --from-start"
        );
        assert_eq!(
            window(serde_json::json!({"before": "a'b;$(x)"}))
                .flags()
                .unwrap(),
            " --before='a'\\''b;$(x)'"
        );
        for bad in [
            serde_json::json!({"before": ""}),
            serde_json::json!({"after": "a\nb"}),
            serde_json::json!({"before": "a", "fromStart": true}),
        ] {
            assert!(window(bad).flags().is_err());
        }
        assert!(
            serde_json::from_value::<TranscriptWindow>(serde_json::json!({"offset": 1})).is_err()
        );
    }

    #[test]
    fn transcript_views_only_admit_proven_conversation_readers_from_zero() {
        for (agent, offset, view, accepted) in [
            ("grok-acp", 0, Some("conversation"), true),
            ("claude", 0, Some("conversation"), true),
            ("opencode", 0, Some("conversation"), true),
            ("opencode", 1, Some("conversation"), false),
            ("grok-acp", 1, Some("conversation"), false),
            ("claude", 1, Some("conversation"), false),
            ("codex", 0, Some("conversation"), true),
            ("codex", 1, Some("conversation"), false),
            ("gemini", 0, Some("conversation"), true),
            ("gemini", 1, Some("conversation"), false),
            ("cline", 0, Some("conversation"), true),
            ("gemini", 0, Some("conversation; execute"), false),
            ("codex", 0, Some("conversation; execute"), false),
            ("antigravity-jsonl", 0, Some("conversation"), false),
            ("grok-acp", 0, Some("conversation; execute"), false),
            ("grok-acp", 7, Some("records"), true),
            ("grok-acp", 7, None, true),
        ] {
            let result = transcript_view_command(agent, "/owned/updates.jsonl", offset, None, view);
            assert_eq!(
                result.is_ok(),
                accepted,
                "agent={agent} offset={offset} view={view:?}"
            );
            match result {
                Ok(command) => assert_eq!(
                    command.ends_with(" --view conversation"),
                    view == Some("conversation")
                ),
                Err(error) => {
                    assert_eq!(error.kind, "invalid_input");
                    assert_eq!(error.message, "Unsupported transcript view");
                }
            }
        }
    }

    #[test]
    fn opencode_conversation_requires_literal_bounded_session_selection() {
        let long = "s".repeat(257);
        for (selector, accepted) in [
            (None, false),
            (Some(""), false),
            (Some("selected\n"), false),
            (Some(long.as_str()), false),
            (Some(" selected "), true),
        ] {
            let command = transcript_request_command(
                "opencode",
                "/owned/opencode.db",
                0,
                None,
                Some("conversation"),
                selector,
                TranscriptFlags::default(),
            );
            assert_eq!(command.is_ok(), accepted, "selector={selector:?}");
        }
    }

    /// The script a `powershell.exe ... -EncodedCommand <base64>` line carries.
    fn decoded_powershell(command: &str) -> Option<String> {
        let encoded = command
            .strip_suffix("; exit $LASTEXITCODE")
            .unwrap_or(command)
            .strip_prefix("powershell.exe ")?
            .rsplit(' ')
            .next()?;
        let bytes =
            base64::Engine::decode(&base64::engine::general_purpose::STANDARD, encoded).unwrap();
        let units = bytes
            .chunks(2)
            .map(|pair| u16::from_le_bytes([pair[0], pair[1]]));
        Some(char::decode_utf16(units).map(|c| c.unwrap()).collect())
    }
    /// Stdout chunks and the exit status of a scripted exec.
    type ScriptedExec = (Vec<Vec<u8>>, Vec<Vec<u8>>, u32);
    #[derive(Clone)]
    struct TestServer {
        /// When set, public-key authentication accepts only this exact key.
        authorized_key: Arc<StdMutex<Option<russh::keys::PublicKey>>>,
        clipboard_mode: Arc<AtomicUsize>,
        legacy_exec: Arc<std::sync::atomic::AtomicBool>,
        /// A Windows OpenSSH server under `cmd.exe`: no `sh`, and `powershell.exe -EncodedCommand` answers.
        windows_probe_exit: Arc<std::sync::atomic::AtomicU32>,
        /// What the managed namespace reader prints on that Windows server.
        windows_namespace: Arc<StdMutex<String>>,
        /// Stdout chunks and exit status the next exec requests answer with.
        scripted_exec: Arc<StdMutex<Option<ScriptedExec>>>,
        /// Answers for the next exec requests, one each, before `scripted_exec` applies.
        exec_sequence: Arc<StdMutex<std::collections::VecDeque<ScriptedExec>>>,
        clipboard_eof: Arc<tokio::sync::Notify>,
        auth_attempts: Arc<AtomicUsize>,
        sizes: Arc<StdMutex<Vec<(u32, u32)>>>,
        reject_pty: bool,
        freeze_window: bool,
        commands: Arc<StdMutex<Vec<String>>>,
        input_data: Arc<StdMutex<Vec<u8>>>,
        executed: Arc<tokio::sync::Notify>,
        closed: Arc<tokio::sync::Notify>,
        tmux_metadata: Arc<std::sync::atomic::AtomicBool>,
        command_channels: Arc<StdMutex<Vec<ChannelId>>>,
        closed_channels: Arc<StdMutex<Vec<ChannelId>>>,
        hold_opens: Arc<std::sync::atomic::AtomicBool>,
        held_opens: Arc<StdMutex<Vec<(ChannelId, server::ChannelOpenHandle)>>>,
        open_started: Arc<tokio::sync::Notify>,
        opening_channel: Arc<StdMutex<Option<ChannelId>>>,
        open_refusals: Arc<StdMutex<Vec<russh::ChannelOpenFailure>>>,
        session_opens: Arc<AtomicUsize>,
        guard_response: Arc<StdMutex<Option<Vec<u8>>>>,
    }
    impl server::Server for TestServer {
        type Handler = Self;
        fn new_client(&mut self, _: Option<std::net::SocketAddr>) -> Self {
            self.clone()
        }
    }
    impl server::Handler for TestServer {
        type Error = russh::Error;
        async fn channel_close(
            &mut self,
            channel: ChannelId,
            _: &mut server::Session,
        ) -> std::result::Result<(), Self::Error> {
            self.closed_channels.lock().unwrap().push(channel);
            self.closed.notify_one();
            Ok(())
        }
        async fn auth_password(
            &mut self,
            user: &str,
            password: &str,
        ) -> std::result::Result<server::Auth, Self::Error> {
            self.auth_attempts.fetch_add(1, Ordering::SeqCst);
            Ok(if user == "tester" && password == "test-password" {
                server::Auth::Accept
            } else {
                server::Auth::reject()
            })
        }
        async fn auth_publickey(
            &mut self,
            user: &str,
            key: &russh::keys::PublicKey,
        ) -> std::result::Result<server::Auth, Self::Error> {
            self.auth_attempts.fetch_add(1, Ordering::SeqCst);
            let authorized = self
                .authorized_key
                .lock()
                .unwrap()
                .as_ref()
                .is_none_or(|expected| expected.key_data() == key.key_data());
            Ok(if user == "tester" && authorized {
                server::Auth::Accept
            } else {
                server::Auth::reject()
            })
        }
        async fn channel_open_session(
            &mut self,
            channel: russh::Channel<server::Msg>,
            reply: server::ChannelOpenHandle,
            _: &mut server::Session,
        ) -> std::result::Result<(), Self::Error> {
            *self.opening_channel.lock().unwrap() = Some(channel.id());
            self.session_opens.fetch_add(1, Ordering::SeqCst);
            let refusal = self.open_refusals.lock().unwrap().pop();
            if let Some(refusal) = refusal {
                reply.reject(refusal).await;
            } else if self.hold_opens.load(Ordering::SeqCst) {
                self.held_opens.lock().unwrap().push((channel.id(), reply));
                self.open_started.notify_one();
            } else {
                reply.accept().await;
            }
            Ok(())
        }
        async fn channel_open_direct_tcpip(
            &mut self,
            channel: russh::Channel<server::Msg>,
            _: &str,
            _: u32,
            _: &str,
            _: u32,
            reply: server::ChannelOpenHandle,
            session: &mut server::Session,
        ) -> std::result::Result<(), Self::Error> {
            self.channel_open_session(channel, reply, session).await
        }
        async fn subsystem_request(
            &mut self,
            channel: ChannelId,
            _name: &str,
            session: &mut server::Session,
        ) -> std::result::Result<(), Self::Error> {
            // Like OpenSSH: refuse, and leave the channel for the client to close.
            session.channel_failure(channel)?;
            Ok(())
        }
        async fn pty_request(
            &mut self,
            channel: ChannelId,
            _: &str,
            cols: u32,
            rows: u32,
            _: u32,
            _: u32,
            _: &[(Pty, u32)],
            session: &mut server::Session,
        ) -> std::result::Result<(), Self::Error> {
            self.sizes.lock().unwrap().push((cols, rows));
            if self.reject_pty {
                session.channel_failure(channel)?;
            } else {
                session.channel_success(channel)?;
            }
            Ok(())
        }
        async fn shell_request(
            &mut self,
            channel: ChannelId,
            session: &mut server::Session,
        ) -> std::result::Result<(), Self::Error> {
            session.channel_success(channel)?;
            session.data(channel, b"ready\r\n".to_vec())?;
            Ok(())
        }
        async fn data(
            &mut self,
            channel: ChannelId,
            data: &[u8],
            session: &mut server::Session,
        ) -> std::result::Result<(), Self::Error> {
            self.input_data.lock().unwrap().extend_from_slice(data);
            // Terminal endings a test asks the host for by typing them.
            if let Some(ending) = data.strip_prefix(b"fixture-end:") {
                session.eof(channel)?;
                match ending {
                    b"status" => session.exit_status_request(channel, 3)?,
                    b"signal" => {
                        session.exit_signal_request(channel, russh::Sig::TERM, false, "", "")?
                    }
                    _ => {}
                }
                session.close(channel)?;
                return Ok(());
            }
            if self.clipboard_mode.load(Ordering::SeqCst) == 0
                && self.guard_response.lock().unwrap().is_none()
            {
                session.data(channel, data.to_vec())?;
            }
            Ok(())
        }
        async fn channel_eof(
            &mut self,
            channel: ChannelId,
            session: &mut server::Session,
        ) -> std::result::Result<(), Self::Error> {
            if let Some(response) = self.guard_response.lock().unwrap().as_ref() {
                session.data(channel, response.clone())?;
                session.exit_status_request(channel, 0)?;
                session.close(channel)?;
                return Ok(());
            }
            let mode = self.clipboard_mode.load(Ordering::SeqCst);
            if mode > 0 {
                self.clipboard_eof.notify_one();
                if mode != 2 {
                    if mode == 3 {
                        session.extended_data(
                            channel,
                            1,
                            b"private clipboard diagnostic".to_vec(),
                        )?;
                    }
                    if mode == 4 {
                        session.data(channel, vec![b'x'; 5000])?;
                    }
                    session.exit_status_request(channel, if mode == 3 { 1 } else { 0 })?;
                    session.eof(channel)?;
                    session.close(channel)?;
                }
            }
            Ok(())
        }
        fn adjust_window(&mut self, _: ChannelId, current: u32) -> u32 {
            if self.freeze_window {
                0
            } else {
                current
            }
        }
        async fn exec_request(
            &mut self,
            channel: ChannelId,
            command: &[u8],
            session: &mut server::Session,
        ) -> std::result::Result<(), Self::Error> {
            let text = String::from_utf8(command.to_vec()).unwrap();
            self.command_channels.lock().unwrap().push(channel);
            self.commands
                .lock()
                .unwrap()
                .push(String::from_utf8(command.to_vec()).unwrap());
            session.channel_success(channel)?;
            let delayed_receipt = match text.as_str() {
                "owned mosh launcher with delayed stderr" => {
                    Some(b"owned-nonce\t123\t/dev/pts/7\n".to_vec())
                }
                "owned guarded Herdr launcher with delayed stderr" => {
                    let body = format!(
                        r#"{{"boot":"{}","ticket":"{}"}}"#,
                        "ab".repeat(32),
                        "cd".repeat(32)
                    );
                    Some(format!("\x1eLAZYSH-GUARD-1:{:08x}:{body}\x1f", body.len()).into_bytes())
                }
                _ => None,
            };
            if let Some(receipt) = delayed_receipt {
                session.exit_status_request(channel, 0)?;
                session.extended_data(channel, 1, b"owned launcher diagnostic\n".to_vec())?;
                session.data(channel, receipt)?;
                session.close(channel)?;
                return Ok(());
            }
            if self.guard_response.lock().unwrap().is_some() {
                return Ok(());
            }
            let scripted = self.exec_sequence.lock().unwrap().pop_front();
            let scripted = scripted.or_else(|| self.scripted_exec.lock().unwrap().clone());
            if let Some((chunks, errors, status)) = scripted {
                for chunk in chunks {
                    session.data(channel, chunk)?;
                }
                for chunk in errors {
                    session.extended_data(channel, 1, chunk)?;
                }
                session.exit_status_request(channel, status)?;
                session.close(channel)?;
                return Ok(());
            }
            let windows_probe_exit = self.windows_probe_exit.load(Ordering::SeqCst);
            if windows_probe_exit != 0 {
                let status = if let Some(script) = decoded_powershell(&text) {
                    let answer = if script.contains("lazysh-windows-v1") {
                        "lazysh-windows-v1\r\nAMD64\r\nS-1-5-21-1-2-3-1001\r\nQzpcVXNlcnNcb3duZWRcQXBwRGF0YVxMb2NhbA==\r\n".to_owned()
                    } else if script.contains("lazysh-windows-managed-v1") {
                        self.windows_namespace.lock().unwrap().clone()
                    } else {
                        "windows-companion-ran\r\n".to_owned()
                    };
                    session.data(channel, answer.into_bytes())?;
                    if script.contains("lazysh-windows-v1") {
                        windows_probe_exit
                    } else {
                        0
                    }
                } else {
                    // What cmd.exe says for a program it cannot find.
                    session.extended_data(
                        channel,
                        1,
                        b"'sh' is not recognized as an internal or external command,\r\n".to_vec(),
                    )?;
                    1
                };
                session.exit_status_request(channel, status)?;
                session.close(channel)?;
                return Ok(());
            }
            if self.legacy_exec.load(Ordering::SeqCst) {
                // An exec-only shell fails both probes: the POSIX one and the Windows one.
                let probe = text.starts_with("sh -c ") || text.starts_with("powershell.exe ");
                if text.starts_with("lazysh-agent herdr-conversation ") {
                    if text.contains("--owned-too-large") {
                        session.extended_data(
                            channel,
                            1,
                            b"lazysh-agent: TooLarge: operation failed\n".to_vec(),
                        )?;
                        session.exit_status_request(channel, 1)?;
                    } else if text.contains("--owned-unrelated") {
                        session.extended_data(channel, 1, b"owned unrelated failure".to_vec())?;
                        session.exit_status_request(channel, 1)?;
                    } else if text.contains("--allow-large-history") {
                        session.extended_data(
                            channel,
                            1,
                            b"error: unexpected argument '--allow-large-history' found\n".to_vec(),
                        )?;
                        session.exit_status_request(channel, 2)?;
                    } else {
                        session.data(channel, b"owned-legacy-response".to_vec())?;
                        session.exit_status_request(channel, 0)?;
                    }
                    session.close(channel)?;
                    return Ok(());
                }
                session.data(
                    channel,
                    if probe {
                        b"sh is not recognized".to_vec()
                    } else {
                        b"owned-legacy-response".to_vec()
                    },
                )?;
                session.exit_status_request(channel, if probe { 127 } else { 0 })?;
                session.close(channel)?;
                return Ok(());
            }
            if self.clipboard_mode.load(Ordering::SeqCst) > 0
                && text == crate::host_clipboard::COMMAND
            {
                self.executed.notify_one();
                return Ok(());
            }
            if self.tmux_metadata.load(Ordering::SeqCst) {
                if let Some(start) = text.find("LAZYSH_ATTACH_") {
                    let marker = &text[start..start + 46];
                    session.data(
                        channel,
                        format!("{marker}\t42\t/dev/pts/42\r\n").into_bytes(),
                    )?;
                }
            } else {
                session.data(channel, b"attached\r\n".to_vec())?;
            }
            self.executed.notify_one();
            Ok(())
        }
        async fn window_change_request(
            &mut self,
            _: ChannelId,
            cols: u32,
            rows: u32,
            _: u32,
            _: u32,
            _: &mut server::Session,
        ) -> std::result::Result<(), Self::Error> {
            self.sizes.lock().unwrap().push((cols, rows));
            Ok(())
        }
    }
    async fn server(reject_pty: bool) -> (Host, TestServer, tokio::task::JoinHandle<()>) {
        server_with_window(reject_pty, false).await
    }
    #[tokio::test]
    async fn stalled_et_bootstrap_closes_its_channel_and_preserves_ssh_control() {
        assert_stalled_bootstrap_cleanup(true).await;
    }
    #[cfg(any(
        target_os = "linux",
        target_os = "macos",
        target_os = "android",
        target_os = "ios"
    ))]
    #[tokio::test]
    async fn stalled_mosh_bootstrap_closes_its_channel_and_preserves_ssh_control() {
        assert_stalled_bootstrap_cleanup(false).await;
    }
    fn adopted_fixture_session(
        handle: Arc<SshHandle>,
        input: mpsc::Sender<Input>,
        cancel: watch::Sender<bool>,
    ) -> Session {
        let mut session = Session::new(handle, input, cancel, access_lease(), check_size);
        session.access = AccessState::disabled();
        session
            .adopted
            .store(true, std::sync::atomic::Ordering::SeqCst);
        session.finished.send_replace(true);
        session
    }
    async fn auxiliary_fixture(
        lease: AccessLease,
    ) -> (
        AppState,
        tempfile::TempDir,
        Host,
        TestServer,
        tokio::task::JoinHandle<()>,
        Arc<Session>,
    ) {
        let (host, server, task) = server(false).await;
        let (directory, state) = fixture_state();
        let handle = password_handle(&state, &host).await;
        let (input, _) = mpsc::channel(1);
        let (cancel, _) = watch::channel(false);
        let session = Arc::new(Session::new(handle, input, cancel, lease, check_size));
        (state, directory, host, server, task, session)
    }
    pub(crate) struct GuardAdmissionFixture {
        pub(crate) session: Arc<Session>,
        server: TestServer,
        task: tokio::task::JoinHandle<()>,
        _directory: tempfile::TempDir,
        _state: AppState,
    }
    impl GuardAdmissionFixture {
        pub(crate) async fn reconnect(&self) -> Arc<SshHandle> {
            password_handle(&self._state, self.session.handle.origin.as_ref().unwrap()).await
        }
        pub(crate) fn respond_to_commands(&self, response: &[u8]) {
            *self.server.scripted_exec.lock().unwrap() =
                Some((vec![response.to_vec()], Vec::new(), 0));
        }
        pub(crate) fn refuse_guard_opens(
            &self,
            refusals: &[russh::ChannelOpenFailure],
            response: &[u8],
        ) {
            *self.server.open_refusals.lock().unwrap() = refusals.iter().rev().cloned().collect();
            *self.server.guard_response.lock().unwrap() = Some(response.to_vec());
        }
        pub(crate) fn guard_exchange_receipt(&self) -> (usize, usize, Vec<u8>) {
            (
                self.server.session_opens.load(Ordering::SeqCst),
                self.private_execs(),
                self.server.input_data.lock().unwrap().clone(),
            )
        }
        pub(crate) fn hold(&self) {
            self.server.hold_opens.store(true, Ordering::SeqCst);
        }
        /// Every exec request now answers with this stdout and exit status.
        pub(crate) fn script_exec(&self, stdout: &str, status: u32) {
            *self.server.scripted_exec.lock().unwrap() =
                Some((vec![stdout.as_bytes().to_vec()], Vec::new(), status));
        }
        /// The next exec requests answer with these, one each.
        pub(crate) fn script_sequence(&self, answers: &[(&str, u32)]) {
            self.server.exec_sequence.lock().unwrap().extend(
                answers
                    .iter()
                    .map(|(out, status)| (vec![out.as_bytes().to_vec()], Vec::new(), *status)),
            );
        }
        /// The server is a Windows OpenSSH host under `cmd.exe` from now on.
        pub(crate) fn windows(&self) {
            self.server.windows_probe_exit.store(42, Ordering::SeqCst);
        }
        pub(crate) fn sent(&self) -> Vec<String> {
            self.server.commands.lock().unwrap().clone()
        }
        pub(crate) fn quiet(&self) {
            self.server.tmux_metadata.store(true, Ordering::SeqCst);
        }
        pub(crate) async fn channel(&self, lease: &AccessLease) -> OwnedChannel {
            open_owned_channel(
                &self.session.handle,
                lease,
                tokio::time::Instant::now() + OP_TIMEOUT,
            )
            .await
            .unwrap()
        }
        pub(crate) async fn opened(&self) {
            timeout(OP_TIMEOUT, self.server.open_started.notified())
                .await
                .unwrap();
        }
        pub(crate) async fn release(&self) {
            release_held_opens(&self.server).await;
        }
        pub(crate) fn private_execs(&self) -> usize {
            self.server
                .commands
                .lock()
                .unwrap()
                .iter()
                .filter(|command| command.ends_with("api guarded"))
                .count()
        }
        pub(crate) async fn closed(&self) {
            let channel = self.server.opening_channel.lock().unwrap().unwrap();
            assert!(observe_channel_close(&self.server, channel).await);
        }
    }
    impl Drop for GuardAdmissionFixture {
        fn drop(&mut self) {
            self.session.cancel.send_replace(true);
            self.task.abort();
        }
    }
    pub(crate) async fn guard_admission_fixture(lease: AccessLease) -> GuardAdmissionFixture {
        let (state, directory, _, server, task, session) = auxiliary_fixture(lease).await;
        GuardAdmissionFixture {
            session,
            server,
            task,
            _directory: directory,
            _state: state,
        }
    }
    async fn release_held_opens(server: &TestServer) {
        server.hold_opens.store(false, Ordering::SeqCst);
        let held = std::mem::take(&mut *server.held_opens.lock().unwrap());
        for (_, reply) in held {
            reply.accept().await;
        }
    }
    async fn observe_channel_close(server: &TestServer, channel: ChannelId) -> bool {
        timeout(Duration::from_secs(3), async {
            while !server.closed_channels.lock().unwrap().contains(&channel) {
                tokio::task::yield_now().await;
            }
        })
        .await
        .is_ok()
    }
    async fn revoke_pending<T>(
        access: &AccessState,
        pending: tokio::task::JoinHandle<std::result::Result<T, GuardedError<SshError>>>,
    ) {
        access.lock().unwrap();
        assert!(pending.await.unwrap().is_err());
        access.authorize(access.generation().unwrap()).unwrap();
    }
    async fn assert_stalled_bootstrap_cleanup(et: bool) {
        let (_state, _dir, _host, server, task, session) = auxiliary_fixture(access_lease()).await;
        let handle = session.handle.clone();
        let bootstrap = tokio::spawn(async move {
            if et {
                crate::et::bootstrap(&session, &access_lease(), crate::et::Options::default())
                    .await
                    .map(|_| ())
            } else {
                crate::mosh::bootstrap(&session, &access_lease(), crate::mosh::Options::default())
                    .await
                    .map(|_| ())
            }
        });
        server.executed.notified().await;
        let clock_guard = tokio::spawn(async {
            loop {
                tokio::task::yield_now().await;
            }
        });
        tokio::time::pause();
        tokio::time::advance(Duration::from_secs(16)).await;
        let error = bootstrap.await.unwrap().err().unwrap();
        assert_eq!(
            error.kind,
            if et { "et_bootstrap" } else { "mosh_bootstrap" }
        );
        assert_eq!(
            error.message,
            if et {
                "ET bootstrap timed out"
            } else {
                "Mosh bootstrap timed out"
            }
        );
        tokio::time::resume();
        timeout(Duration::from_secs(2), server.closed.notified())
            .await
            .expect("timed-out bootstrap must close its SSH channel");
        // ChannelClose must not tear down the retained verified connection.
        let channel = timeout(Duration::from_secs(2), handle.channel_open_session())
            .await
            .unwrap()
            .unwrap();
        channel.close().await.unwrap();
        clock_guard.abort();
        task.abort();
    }
    #[tokio::test]
    async fn forwarding_with_password_authentication_fails_before_sending_credentials() {
        let (mut host, server, task) = server(false).await;
        host.forward_agent = true;
        let (_dir, state) = fixture_state();
        let error = password_error(&state, &host).await;
        assert_eq!(error.kind, "forwarding_requires_key");
        assert_eq!(server.auth_attempts.load(Ordering::SeqCst), 0);
        task.abort();
    }
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[tokio::test]
    async fn mosh_rejects_agent_forwarding_before_bootstrap_commands() {
        let (mut host, server, task) = server(false).await;
        host.forward_agent = true;
        let (_dir, state) = fixture_state();
        let key = ed25519_key();
        let handle = key_handle(&state, &host, &key).await;
        let (input, _) = mpsc::channel(1);
        let (cancel, _) = watch::channel(false);
        let session = adopted_fixture_session(handle, input, cancel);
        let error =
            crate::mosh::bootstrap(&session, &access_lease(), crate::mosh::Options::default())
                .await
                .err()
                .unwrap();
        assert_eq!(error.kind, "mosh_unsupported_forwarding");
        assert!(server.commands.lock().unwrap().is_empty());
        task.abort();
    }
    async fn server_with_window(
        reject_pty: bool,
        freeze_window: bool,
    ) -> (Host, TestServer, tokio::task::JoinHandle<()>) {
        server_with_capacity(
            reject_pty,
            freeze_window,
            if freeze_window { 128 } else { 2097152 },
        )
        .await
    }
    async fn server_with_capacity(
        reject_pty: bool,
        freeze_window: bool,
        window_size: u32,
    ) -> (Host, TestServer, tokio::task::JoinHandle<()>) {
        use server::Server;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let key = ed25519_key();
        let fingerprint = key.public_key().fingerprint(HashAlg::Sha256).to_string();
        let config = Arc::new(server::Config {
            keys: vec![key],
            auth_rejection_time: Duration::from_millis(10),
            auth_rejection_time_initial: Some(Duration::from_millis(10)),
            window_size,
            ..Default::default()
        });
        let host = Host {
            default_multiplexer: None,
            default_multiplexer_next: None,
            transport: None,
            mosh: None,
            et: None,
            id: "test-host".into(),
            name: "Test".into(),
            hostname: "127.0.0.1".into(),
            port: listener.local_addr().unwrap().port(),
            username: "tester".into(),
            fingerprint: Some(fingerprint),
            jump_host_id: None,
            credentials_stored: false,
            client_environment: false,
            biometric_unlock: false,
            forward_agent: false,
        };
        let test_server = TestServer {
            authorized_key: Arc::new(StdMutex::new(None)),
            legacy_exec: Arc::new(std::sync::atomic::AtomicBool::new(false)),
            windows_probe_exit: Arc::new(std::sync::atomic::AtomicU32::new(0)),
            windows_namespace: Arc::new(StdMutex::new(String::new())),
            scripted_exec: Arc::new(StdMutex::new(None)),
            exec_sequence: Default::default(),
            clipboard_mode: Arc::new(AtomicUsize::new(0)),
            clipboard_eof: Arc::new(tokio::sync::Notify::new()),
            auth_attempts: Arc::new(AtomicUsize::new(0)),
            sizes: Arc::new(StdMutex::new(Vec::new())),
            reject_pty,
            freeze_window,
            commands: Arc::new(StdMutex::new(Vec::new())),
            input_data: Arc::new(StdMutex::new(Vec::new())),
            executed: Arc::new(tokio::sync::Notify::new()),
            closed: Arc::new(tokio::sync::Notify::new()),
            tmux_metadata: Arc::new(std::sync::atomic::AtomicBool::new(false)),
            command_channels: Arc::new(StdMutex::new(Vec::new())),
            closed_channels: Arc::new(StdMutex::new(Vec::new())),
            hold_opens: Arc::new(std::sync::atomic::AtomicBool::new(false)),
            held_opens: Arc::new(StdMutex::new(Vec::new())),
            open_started: Arc::new(tokio::sync::Notify::new()),
            opening_channel: Arc::new(StdMutex::new(None)),
            open_refusals: Arc::new(StdMutex::new(Vec::new())),
            session_opens: Arc::new(AtomicUsize::new(0)),
            guard_response: Arc::new(StdMutex::new(None)),
        };
        let mut runner = test_server.clone();
        let task = tokio::spawn(async move {
            runner.run_on_socket(config, &listener).await.unwrap();
        });
        (host, test_server, task)
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn identity_files_and_generated_keys_log_in_only_as_their_exported_public_key() {
        use crate::identities::openssh_keys;
        let (host, server, task) = server(false).await;
        let (_directory, state) = fixture_state();
        state.config().unwrap().hosts.push(host.clone());
        let keys = tempfile::tempdir().unwrap();
        let passphrase = "test-only identity passphrase";
        let path = openssh_keys::generate(
            keys.path(),
            "id_ed25519",
            &["-t", "ed25519"],
            None,
            passphrase,
        );
        let private = fs::read_to_string(&path).unwrap();
        let public = fs::read_to_string(openssh_keys::public_path(&path)).unwrap();
        let authorize = |line: &str| {
            *server.authorized_key.lock().unwrap() =
                Some(russh::keys::PublicKey::from_openssh(line.trim()).unwrap());
        };
        let login = |private_key: String, passphrase: Option<&str>| {
            let passphrase = passphrase.map(str::to_string);
            let (state, host) = (&state, &host);
            async move {
                authenticate(state, host, None, Some(private_key), passphrase)
                    .await
                    .map(|_| ())
            }
        };

        // Import from a file: the server authorizes only the file's `.pub` line.
        authorize(&public);
        login(private.clone(), Some(passphrase)).await.unwrap();
        let generated = crate::identities::generate("generated test passphrase").unwrap();
        assert_eq!(
            login(
                generated.private_key.clone(),
                Some("generated test passphrase")
            )
            .await
            .unwrap_err()
            .kind,
            "authentication_failed"
        );

        // Generate: the exported public key is exactly what the server must authorize.
        authorize(&generated.info.public_key);
        login(
            generated.private_key.clone(),
            Some("generated test passphrase"),
        )
        .await
        .unwrap();
        assert_eq!(
            login(private.clone(), Some(passphrase))
                .await
                .unwrap_err()
                .kind,
            "authentication_failed"
        );

        // Public keys and locked files fail locally with specific errors before any attempt.
        let attempts = server.auth_attempts.load(Ordering::SeqCst);
        for (key, passphrase, kind) in [
            (public.clone(), None, "public_key_identity"),
            (
                generated.info.public_key.clone(),
                None,
                "public_key_identity",
            ),
            (private.clone(), None, "identity_passphrase_required"),
            (private.clone(), Some("incorrect"), "identity_invalid"),
        ] {
            let error = login(key, passphrase).await.unwrap_err();
            assert_eq!(error.kind, kind);
            let body = private.lines().nth(1).unwrap();
            assert!(!error.message.contains("incorrect") && !error.message.contains(body));
        }
        assert_eq!(server.auth_attempts.load(Ordering::SeqCst), attempts);
        task.abort();
    }

    /// An adopted session on a throwaway server, for tests that drive its output window directly.
    async fn output_session() -> (Arc<Session>, tempfile::TempDir, tokio::task::JoinHandle<()>) {
        let (session, _, dir, server_task) = output_session_with_input().await;
        (session, dir, server_task)
    }
    /// [`output_session`] and the receiving end of its input queue.
    async fn output_session_with_input() -> (
        Arc<Session>,
        mpsc::Receiver<Input>,
        tempfile::TempDir,
        tokio::task::JoinHandle<()>,
    ) {
        let (host, _, server_task) = server(false).await;
        let (dir, state) = fixture_state();
        let handle = password_handle(&state, &host).await;
        let (input, queue) = mpsc::channel(32);
        let (cancel, _) = watch::channel(false);
        (
            Arc::new(adopted_fixture_session(handle, input, cancel)),
            queue,
            dir,
            server_task,
        )
    }
    #[tokio::test]
    async fn output_waits_for_consumption_and_rejects_forged_credit() {
        let (session, _dir, server_task) = output_session().await;
        let received = Arc::new(AtomicUsize::new(0));
        let observed = received.clone();
        let events = Channel::new(move |body| {
            if let tauri::ipc::InvokeResponseBody::Json(json) = body {
                let v: serde_json::Value = serde_json::from_str(&json).unwrap();
                observed.fetch_add(v["data"].as_array().unwrap().len(), Ordering::SeqCst);
            }
            Ok(())
        });
        let producer = session.clone();
        let sender = tokio::spawn(async move {
            send_output(&producer, &events, &vec![0; OUTPUT_WINDOW as usize + 16384])
                .await
                .unwrap();
        });
        timeout(Duration::from_secs(3), async {
            while received.load(Ordering::SeqCst) < OUTPUT_WINDOW as usize {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        tokio::time::sleep(Duration::from_millis(20)).await;
        assert!(!sender.is_finished());
        assert!(acknowledge(&session, OUTPUT_WINDOW + 1).is_err());
        assert_eq!(session.output_credits.available_permits(), 0);
        acknowledge(&session, 16384).unwrap();
        timeout(Duration::from_secs(3), sender)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            received.load(Ordering::SeqCst),
            OUTPUT_WINDOW as usize + 16384
        );
        server_task.abort();
    }

    #[tokio::test]
    async fn a_cores_replies_and_input_reach_the_session_input_queue_as_exact_bytes() {
        use crate::terminal_core::fake::ChecksumCore;
        let (session, mut queue, _dir, server_task) = output_session_with_input().await;
        let (_core, prepared, link) = ChecksumCore::linked();
        attach_core(prepared, "fixture-ssh-input", &session);
        let lease = access_lease();
        link.use_lease(&lease);
        let report = [0x1b, b'[', b'M', 0x20, 0xe8, 0x00, 0xff];
        link.write(&report).unwrap();
        let Some(Input::Data(data, queued_lease)) = queue.recv().await else {
            panic!("a data write was queued")
        };
        assert_eq!(data.bytes(), report);
        assert_eq!(queued_lease.generation(), lease.generation());
        drop(queue);
        assert!(
            link.write(b"x").is_err(),
            "a transport whose input is gone refuses"
        );
        crate::terminal_core::close("fixture-ssh-input");
        server_task.abort();
    }

    #[tokio::test]
    async fn a_sign_in_callback_in_the_output_reaches_the_renderer_as_a_hint_beside_the_unchanged_bytes(
    ) {
        let (host, _, server_task) = server(false).await;
        let (_dir, state) = fixture_state();
        let handle = password_handle(&state, &host).await;
        let (input, _) = mpsc::channel(32);
        let (cancel, _) = watch::channel(false);
        let session = adopted_fixture_session(handle, input, cancel);
        let received = Arc::new(StdMutex::new(Vec::<serde_json::Value>::new()));
        let sink = received.clone();
        let events = Channel::new(move |body| {
            if let tauri::ipc::InvokeResponseBody::Json(json) = body {
                sink.lock()
                    .unwrap()
                    .push(serde_json::from_str(&json).unwrap());
            }
            Ok(())
        });
        let callback = "http%3A%2F%2Flocalhost%3A4321%2Fcb";
        let own_port = host.port;
        let text = format!(
            "Open: https://idp.example/a?redirect_uri={callback}&code_challenge=c&state=PRIVATE\r\n\
             Open: https://idp.example/a?redirect_uri=http%3A%2F%2Flocalhost%3A{own_port}%2Fcb\r\n"
        );
        // The transport hands output over in small, arbitrary pieces.
        for piece in text.as_bytes().chunks(5) {
            send_output(&session, &events, piece).await.unwrap();
        }
        let events = received.lock().unwrap().clone();
        let bytes: Vec<u8> = events
            .iter()
            .filter(|event| event["type"] == "data")
            .flat_map(|event| {
                event["data"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|b| b.as_u64().unwrap() as u8)
            })
            .collect();
        assert_eq!(
            bytes,
            text.as_bytes(),
            "the renderer still receives every byte"
        );
        let hints: Vec<_> = events
            .iter()
            .filter(|event| event["type"] == "authHint")
            .collect();
        assert_eq!(
            hints.len(),
            1,
            "the SSH port of the host itself is never a callback: {hints:?}"
        );
        let hint = &hints[0]["hint"];
        assert_eq!(
            (
                hint["port"].clone(),
                hint["path"].clone(),
                hint["idpHost"].clone()
            ),
            (4321.into(), "/cb".into(), "idp.example".into())
        );
        assert!(!hints[0].to_string().contains("PRIVATE"));
        server_task.abort();
    }

    #[tokio::test]
    async fn core_fed_output_is_byte_exact_ordered_bounded_and_credited_after_processing() {
        use crate::terminal_core::fake::{workload, ChecksumCore};
        // SSH, ET and Mosh all deliver through `send_output`, so this covers their shared path.
        let (session, _dir, server_task) = output_session().await;
        let (core, prepared) = ChecksumCore::prepared();
        attach_core(prepared, "fixture-ssh-core", &session);
        let ipc = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let events = counting_events(&ipc);
        let payload = workload(3 * 1024 * 1024);
        send_output(&session, &events, &payload).await.unwrap();
        core.assert_received(&payload, &ipc).await;
        timeout(Duration::from_secs(3), async {
            while *session.output_inflight.lock().unwrap() != 0 {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .unwrap();
        assert_eq!(
            session.output_credits.available_permits(),
            OUTPUT_WINDOW as usize
        );
        assert!(session.core.is_attached());
        crate::terminal_core::close("fixture-ssh-core");
        assert!(core.closed.load(std::sync::atomic::Ordering::SeqCst));
        assert!(crate::terminal_core::live("fixture-ssh-core").is_err());
        server_task.abort();
    }
    #[tokio::test]
    async fn a_native_terminal_that_fails_to_start_frees_the_core_the_renderer_offered() {
        use crate::terminal_core::{self, fake::ChecksumCore};
        let (parent, _dir, server_task) = output_session().await;
        let (_state_dir, state) = fixture_state();
        let (core, prepared) = ChecksumCore::prepared();
        let events = Channel::new(|_| Ok(()));
        terminal_core::offer(&events, Box::new(move |_| Ok(prepared)));
        let result = spawn_native_terminal(
            &state,
            access_lease(),
            parent,
            events,
            NativeTerminalKind::Fixture,
            None,
            check_size,
            |_access, input, _cancel, _initial, output, ready| {
                tauri::async_runtime::spawn(async move {
                    let _ = (input, output);
                    let _ = ready.send(Err(SshError::new("fixture", "the worker could not start")));
                    Ok(())
                })
            },
        )
        .await;
        assert!(result.is_err());
        assert!(state.sessions.lock().await.is_empty());
        assert!(
            core.closed.load(std::sync::atomic::Ordering::SeqCst),
            "the renderer never learns this session's id, so only the failure path can free the core"
        );
        server_task.abort();
    }
    #[tokio::test]
    async fn a_native_worker_that_fails_startup_reports_its_error_not_the_cancel_that_follows() {
        let (parent, _dir, server_task) = output_session().await;
        let (_state_dir, state) = fixture_state();
        // A real worker sends its classified error through `ready` and then ends, which cancels its
        // session; the connect must report that error whether it sees the cancel before it starts
        // waiting or only while waiting, or Auto stops on `cancelled` instead of falling back.
        for fails_while_connect_waits in [false, true] {
            let registry = state.sessions.clone();
            let result = spawn_native_terminal(
                &state,
                access_lease(),
                parent.clone(),
                Channel::new(|_| Ok(())),
                NativeTerminalKind::Fixture,
                None,
                check_size,
                move |_access, input, _cancel, _initial, output, ready| {
                    let child = registry
                        .try_lock()
                        .unwrap()
                        .values()
                        .next()
                        .unwrap()
                        .clone();
                    let mut fail = Some(move || {
                        let _ = ready.send(Err(SshError::new("mosh_closed", "the server ended")));
                        child.cancel.send_replace(true);
                    });
                    if !fails_while_connect_waits {
                        (fail.take().unwrap())();
                    }
                    // The test runtime runs this only once the connect has yielded to wait.
                    tauri::async_runtime::JoinHandle::Tokio(tokio::spawn(async move {
                        let _ = (input, output);
                        if let Some(fail) = fail {
                            fail();
                        }
                        Ok(())
                    }))
                },
            )
            .await;
            assert_eq!(
                result.err().expect("the failed worker was admitted").kind(),
                "mosh_closed",
                "fails_while_connect_waits={fails_while_connect_waits}"
            );
            assert!(state.sessions.lock().await.is_empty());
        }
        server_task.abort();
    }
    /// A Channel that counts what crosses it, with a core offered for it (taken by the next terminal
    /// started with that Channel).
    fn counted_events_with_core() -> (
        Arc<crate::terminal_core::fake::ChecksumCore>,
        Channel<SshEvent>,
        Arc<std::sync::atomic::AtomicUsize>,
    ) {
        let (core, prepared) = crate::terminal_core::fake::ChecksumCore::prepared();
        let ipc = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let events = counting_events(&ipc);
        crate::terminal_core::offer(&events, Box::new(move |_| Ok(prepared)));
        (core, events, ipc)
    }
    #[tokio::test]
    async fn a_russh_terminal_delivers_its_channel_data_to_the_core_byte_exact_and_in_order() {
        use crate::terminal_core::{self, fake::workload};
        let (host, _, server_task) = server(false).await;
        let (_dir, state) = fixture_state();
        let handle = password_handle(&state, &host).await;
        let (channel, initial) = open_terminal(&handle, 80, 24, None).await.unwrap();
        let (core, events, ipc) = counted_events_with_core();
        let creation = access_lease();
        let connected = spawn_terminal(&state, creation.clone(), handle, channel, initial, events)
            .await
            .unwrap();
        let session = state.session(&connected.session_id).await.unwrap();
        // The test server echoes what it is sent: 1 MiB of printable pseudo-random text in 32 KiB
        // writes, so the stream crosses a real russh channel in both directions.
        let text: String = workload(1024 * 1024)
            .iter()
            .map(|byte| (b'!' + byte % 90) as char)
            .collect();
        for piece in text.as_bytes().chunks(32 * 1024) {
            let piece = String::from_utf8(piece.to_vec()).unwrap();
            session
                .input
                .send(Input::Data(piece.into(), creation.clone()))
                .await
                .unwrap();
        }
        let expected = [b"ready\r\n".as_slice(), text.as_bytes()].concat();
        core.assert_received(&expected, &ipc).await;
        terminal_core::close(&connected.session_id);
        let _ = session.cancel.send(true);
        server_task.abort();
    }
    #[tokio::test]
    async fn native_terminal_driver_output_the_mosh_and_et_shape_reaches_the_core_byte_exact() {
        use crate::terminal_core::{self, fake::workload};
        let (parent, _dir, server_task) = output_session().await;
        let (_state_dir, state) = fixture_state();
        let (core, events, ipc) = counted_events_with_core();
        let payload = workload(2 * 1024 * 1024);
        let produced = payload.clone();
        // Mosh and ET drivers hand 16 KiB-bounded chunks to `output`; this one only plays that part.
        let connected = spawn_native_terminal(
            &state,
            access_lease(),
            parent,
            events,
            NativeTerminalKind::Fixture,
            None,
            check_size,
            move |_access, input, mut cancellation, _initial, output, ready| {
                tauri::async_runtime::spawn(async move {
                    let _input = input;
                    ready.send(Ok(())).unwrap();
                    for chunk in produced.chunks(16 * 1024) {
                        output
                            .send(chunk.to_vec())
                            .await
                            .map_err(|_| SshError::new("fixture", "output closed"))?;
                    }
                    // Stay open: a finished driver would add the Closed notice to the Channel count.
                    let _ = cancellation.changed().await;
                    Ok(())
                })
            },
        )
        .await
        .unwrap();
        core.assert_received(&payload, &ipc).await;
        terminal_core::close(&connected.session_id);
        server_task.abort();
    }
    /// Rust-side cost of the data path, host microbenchmark: 64 MiB of 80-column text through
    /// `send_output` to (a) the Channel with an instant renderer that acknowledges every chunk, and
    /// (b) the real core. Wall time and the process's CPU time (user + system, all threads).
    #[cfg(native_terminal_core)]
    #[tokio::test]
    #[ignore = "benchmark: cargo test --features native-terminal --lib bridge_throughput -- --ignored --nocapture"]
    async fn bridge_throughput_channel_versus_core() {
        #[cfg(unix)]
        fn cpu_seconds() -> f64 {
            let mut usage = unsafe { std::mem::zeroed::<libc::rusage>() };
            // SAFETY: usage is a writable rusage for the current process.
            assert_eq!(unsafe { libc::getrusage(libc::RUSAGE_SELF, &mut usage) }, 0);
            let seconds = |t: libc::timeval| t.tv_sec as f64 + t.tv_usec as f64 / 1e6;
            seconds(usage.ru_utime) + seconds(usage.ru_stime)
        }
        #[cfg(windows)]
        fn cpu_seconds() -> f64 {
            use windows_sys::Win32::{
                Foundation::FILETIME,
                System::Threading::{GetCurrentProcess, GetProcessTimes},
            };
            let mut creation = FILETIME::default();
            let mut exit = FILETIME::default();
            let mut kernel = FILETIME::default();
            let mut user = FILETIME::default();
            // SAFETY: the current process pseudo-handle is valid and each output is writable.
            let ok = unsafe {
                GetProcessTimes(
                    GetCurrentProcess(),
                    &mut creation,
                    &mut exit,
                    &mut kernel,
                    &mut user,
                )
            };
            assert_ne!(ok, 0, "{}", std::io::Error::last_os_error());
            let seconds = |time: FILETIME| {
                let ticks = (u64::from(time.dwHighDateTime) << 32) | u64::from(time.dwLowDateTime);
                ticks as f64 / 10_000_000.0
            };
            seconds(kernel) + seconds(user)
        }
        const MIB: usize = 64;
        let payload: Vec<u8> = (0..)
            .flat_map(|n: u32| format!("line {n:08} {}\r\n", "x".repeat(60)).into_bytes())
            .take(MIB * 1024 * 1024)
            .collect();
        for run in 0..3 {
            let (session, _dir, server_task) = output_session().await;
            let acknowledged = session.clone();
            let ipc = Arc::new(std::sync::atomic::AtomicUsize::new(0));
            let counted = ipc.clone();
            let events = Channel::new(move |_| {
                counted.fetch_add(1, Ordering::SeqCst);
                // The renderer is instant: it returns the credit of a full 16 KiB chunk.
                let _ = acknowledge(&acknowledged, 16384);
                Ok(())
            });
            let (wall, cpu) = (std::time::Instant::now(), cpu_seconds());
            send_output(&session, &events, &payload).await.unwrap();
            eprintln!(
                "run {run} channel: {:.0} MiB/s, {:.2} CPU s per {MIB} MiB, {:.0} Channel messages per MiB",
                MIB as f64 / wall.elapsed().as_secs_f64(),
                cpu_seconds() - cpu,
                ipc.load(Ordering::SeqCst) as f64 / MIB as f64,
            );
            let (session, _dir, core_server) = output_session().await;
            let events = Channel::new(|_| Ok(()));
            crate::terminal_core::terminal_core_open(
                access_lease(),
                events.clone(),
                80,
                24,
                None,
                None,
            )
            .await
            .unwrap();
            let prepared = crate::terminal_core::prepare(&events).unwrap().unwrap();
            attach_core(prepared, "bench-core", &session);
            let (wall, cpu) = (std::time::Instant::now(), cpu_seconds());
            send_output(&session, &events, &payload).await.unwrap();
            while *session.output_inflight.lock().unwrap() != 0 {
                tokio::time::sleep(Duration::from_millis(1)).await;
            }
            eprintln!(
                "run {run} core:    {:.0} MiB/s, {:.2} CPU s per {MIB} MiB, 0 Channel messages (every credit returned after VT processing)",
                MIB as f64 / wall.elapsed().as_secs_f64(),
                cpu_seconds() - cpu,
            );
            crate::terminal_core::close("bench-core");
            server_task.abort();
            core_server.abort();
        }
    }
    #[tokio::test]
    async fn a_resize_command_reaches_the_remote_pty_and_the_core_of_a_core_fed_session() {
        use tauri::Manager;
        let (host, server, server_task) = server(false).await;
        let (_dir, state) = fixture_state();
        let handle = password_handle(&state, &host).await;
        let (channel, initial) = open_terminal(&handle, 80, 24, None).await.unwrap();
        let (core, events, _) = counted_events_with_core();
        let connected = spawn_terminal(&state, access_lease(), handle, channel, initial, events)
            .await
            .unwrap();
        let app = tauri::test::mock_app();
        app.manage(state);
        let id = connected.session_id;
        resize(access_lease(), app.state(), id.clone(), 132, 43)
            .await
            .unwrap()
            .into_inner()
            .unwrap();
        assert!(resize(access_lease(), app.state(), id.clone(), 0, 43)
            .await
            .is_err());
        assert_eq!(*core.sizes.lock().unwrap(), [(132, 43)]);
        timeout(Duration::from_secs(5), async {
            while !server.sizes.lock().unwrap().contains(&(132, 43)) {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .expect("the remote PTY was resized too");
        crate::terminal_core::close(&id);
        server_task.abort();
    }
    #[tokio::test(start_paused = true)]
    async fn core_output_respects_the_lock_and_background_gates_like_the_channel() {
        use crate::terminal_core::fake::ChecksumCore;
        let access = unlocked_access();
        let credits = Semaphore::new(16);
        let inflight = StdMutex::new(0);
        let (_cancel, mut cancellation) = watch::channel(false);
        let core = ChecksumCore::new(Arc::new(|_| {}));
        let delivery = deliver_output(
            &access,
            &credits,
            &inflight,
            &mut cancellation,
            &*core,
            b"abc",
            None,
        );
        tokio::pin!(delivery);
        access.lock().unwrap();
        assert_pending(delivery.as_mut()).await;
        assert_eq!(
            core.feeds.load(std::sync::atomic::Ordering::SeqCst),
            0,
            "a locked terminal reaches no core"
        );
        assert_eq!(*inflight.lock().unwrap(), 0);
        access.authorize(access.generation().unwrap()).unwrap();
        assert_pending(delivery.as_mut()).await;
        access.ready(access.generation().unwrap()).unwrap();
        delivery.await.unwrap();
        assert_eq!(core.feeds.load(std::sync::atomic::Ordering::SeqCst), 1);
        assert_eq!(
            *inflight.lock().unwrap(),
            3,
            "credit stays outstanding until the core returns it"
        );
    }
    #[tokio::test]
    async fn tmux_attach_cancellation_closes_display_during_handshake() {
        cancelled_tmux_attach(AttachPause::Handshake).await;
    }
    #[tokio::test]
    async fn tmux_attach_cancellation_closes_display_during_control_preparation() {
        cancelled_tmux_attach(AttachPause::Control).await;
    }
    #[tokio::test]
    async fn tmux_attach_cancellation_closes_late_open_confirmation() {
        cancelled_tmux_attach(AttachPause::Open).await;
    }
    #[derive(Clone, Copy)]
    enum AttachPause {
        Handshake,
        Control,
        Open,
    }
    async fn cancelled_tmux_attach(stage: AttachPause) {
        let (host, server, task) = server(false).await;
        let (_dir, state) = fixture_state();
        state.config().unwrap().hosts.push(host.clone());
        let parent = password_terminal(&state, &host, Channel::new(|_| Ok(()))).await;
        server
            .tmux_metadata
            .store(matches!(stage, AttachPause::Control), Ordering::SeqCst);
        server
            .hold_opens
            .store(matches!(stage, AttachPause::Open), Ordering::SeqCst);
        let access = unlocked_access();
        let creation = ready_lease(&access);
        let worker_state = state.clone();
        let parent_id = parent.session_id.clone();
        let pending = tokio::spawn(async move {
            creation
                .run(attach_tmux_inner(
                    &worker_state,
                    creation.clone(),
                    parent_id,
                    None,
                    "owned".into(),
                    80,
                    24,
                    Channel::new(|_| Ok(())),
                ))
                .await
        });
        let display = if matches!(stage, AttachPause::Open) {
            timeout(Duration::from_secs(3), server.open_started.notified())
                .await
                .unwrap();
            server.opening_channel.lock().unwrap().unwrap()
        } else {
            timeout(Duration::from_secs(3), async {
                while server.commands.lock().unwrap().len()
                    < if matches!(stage, AttachPause::Control) {
                        2
                    } else {
                        1
                    }
                {
                    tokio::task::yield_now().await;
                }
            })
            .await
            .expect("fixture must reach selected attach stage");
            server.command_channels.lock().unwrap()[0]
        };
        revoke_pending(&access, pending).await;
        release_held_opens(&server).await;
        let closed = observe_channel_close(&server, display).await;
        let only_parent = state.sessions.lock().await.len() == 1;
        let parent = state.session(&parent.session_id).await.unwrap();
        let probe = parent.handle.channel_open_session().await;
        if let Ok(channel) = &probe {
            channel.close().await.unwrap();
        }
        parent.cancel.send_replace(true);
        task.abort();
        assert!(
            closed,
            "cancelled unpublished tmux display must request remote close"
        );
        assert!(
            only_parent,
            "cancelled display must never enter the native session registry"
        );
        assert!(
            probe.is_ok(),
            "cleanup must preserve the verified parent SSH transport"
        );
    }
    #[test]
    fn multiplexer_failure_command_requires_a_canonical_event_id() {
        let id = "f4583e32-ccf0-46cb-9015-1bf5f5eb900d";
        assert_eq!(
            multiplexer_failure_command(id).unwrap(),
            format!("lazysh-agent relay report-multiplexer-failure --event-id {id}")
        );
        for bad in [
            "$(echo unexpected)",
            &id.to_uppercase(),
            &id.replace('-', ""),
        ] {
            assert!(multiplexer_failure_command(bad).is_err(), "{bad}");
        }
    }
    #[tokio::test]
    async fn a_lost_tmux_server_is_reported_over_the_surviving_ssh_connection() {
        let lease = access_lease();
        let fixture = guard_admission_fixture(lease.clone()).await;
        // An exec-only host fails the shell probes, so the companion line reaches it unwrapped.
        fixture.server.legacy_exec.store(true, Ordering::SeqCst);
        let id = "f4583e32-ccf0-46cb-9015-1bf5f5eb900d".to_owned();
        timeout(
            Duration::from_secs(10),
            report_multiplexer_failure(fixture.session.handle.clone(), lease)(id.clone()),
        )
        .await
        .expect("the report finishes");
        assert_eq!(
            fixture.server.commands.lock().unwrap().last().unwrap(),
            &format!("lazysh-agent relay report-multiplexer-failure --event-id {id}")
        );
    }
    #[tokio::test]
    async fn failed_posix_probe_preserves_exec_only_legacy_command_bytes() {
        let lease = access_lease();
        let fixture = guard_admission_fixture(lease.clone()).await;
        fixture.server.legacy_exec.store(true, Ordering::SeqCst);
        for original in [
            "lazysh-agent snapshot --limit 50",
            r"lazysh-agent transcript --path 'C:\Users\owned\opaque file.jsonl' --limit 50",
            "lazysh-agent settings show",
        ] {
            let result = crate::companion::exec(&fixture.session, original.into(), &lease)
                .await
                .unwrap();
            assert_eq!(result, "owned-legacy-response");
            assert_eq!(
                fixture
                    .server
                    .commands
                    .lock()
                    .unwrap()
                    .last()
                    .unwrap()
                    .as_bytes(),
                original.as_bytes()
            );
        }
    }

    #[tokio::test]
    async fn herdr_conversation_retries_old_companion_after_an_inconclusive_unix_probe() {
        let lease = access_lease();
        let fixture = guard_admission_fixture(lease.clone()).await;
        fixture.server.legacy_exec.store(true, Ordering::SeqCst);
        let original = "lazysh-agent herdr-conversation --agent codex --session-id owned";
        let result =
            crate::herdr::conversation_read(&fixture.session, original.into(), true, &lease)
                .await
                .unwrap();
        assert_eq!(result, "owned-legacy-response");
        let commands = fixture.server.commands.lock().unwrap().clone();
        assert!(commands[0].starts_with("sh -c "));
        assert!(commands[1].starts_with("powershell.exe "));
        assert_eq!(commands[2], format!("{original} --allow-large-history"));
        assert!(commands[3].starts_with("sh -c "));
        assert!(commands[4].starts_with("powershell.exe "));
        assert_eq!(commands[5], original);

        let before = commands.len();
        let error = crate::herdr::conversation_read(
            &fixture.session,
            format!("{original} --owned-unrelated"),
            true,
            &lease,
        )
        .await
        .unwrap_err();
        assert_eq!(error.message(), "Remote command exited with status Some(1)");
        {
            let commands = fixture.server.commands.lock().unwrap();
            assert_eq!(
                commands.len(),
                before + 3,
                "unrelated failure must not retry"
            );
        }
        let error = crate::herdr::conversation_read(
            &fixture.session,
            format!("{original} --owned-too-large"),
            true,
            &lease,
        )
        .await
        .unwrap_err();
        assert_eq!(error.message(), "lazysh-agent: TooLarge: operation failed");
    }
    #[tokio::test]
    async fn a_windows_host_is_identified_once_after_the_posix_probe_fails_and_runs_encoded_commands(
    ) {
        for probe_exit in [42, 1] {
            let lease = access_lease();
            let fixture = guard_admission_fixture(lease.clone()).await;
            fixture
                .server
                .windows_probe_exit
                .store(probe_exit, Ordering::SeqCst);
            let sent = || fixture.server.commands.lock().unwrap().clone();
            for original in [
                "lazysh-agent snapshot --limit 50",
                r"lazysh-agent transcript --path 'C:\Users\owned\opaque file.jsonl' --limit 50",
            ] {
                let result = crate::companion::exec(&fixture.session, original.into(), &lease)
                    .await
                    .unwrap();
                assert_eq!(result.trim_end(), "windows-companion-ran");
            }
            let sent = sent();
            assert_eq!(
                sent.len(),
                5,
                "one POSIX probe, one Windows probe, one read of the managed namespace, then the two commands"
            );
            assert!(sent[0].starts_with("sh -c "));
            assert!(sent[1..]
                .iter()
                .all(|command| command.starts_with("powershell.exe -NoProfile ")));
            assert!(sent[3..].iter().all(|command| command != &sent[1]
                && !command.contains("snapshot")
                && command.ends_with("; exit $LASTEXITCODE") == (probe_exit == 1)));
            assert!(!crate::companion::positive_unix(&fixture.session, &lease)
                .await
                .unwrap());
            let required = crate::companion::required_command(
                &fixture.session,
                "lazysh-agent account-usage --watch-channel".into(),
                "owned-marker",
                &lease,
            )
            .await
            .unwrap();
            assert!(required.starts_with("powershell.exe "));
            assert_eq!(
                fixture.server.commands.lock().unwrap().len(),
                5,
                "the answer is remembered"
            );
        }
    }
    /// What the managed namespace reader of a Windows server prints when the namespace holds a directory
    /// `directory_to` may reach with `directory_mask`, as the user, the system and the administrators do.
    fn windows_namespace(directory_to: &str, directory_mask: u32) -> String {
        use lazysh_common::windows_acl::{binary_fixture::encode, Ace, Descriptor};
        let user = "S-1-5-21-1-2-3-1001";
        let grant = |sid: &str, mask| Ace {
            sid: sid.into(),
            mask,
            allow: true,
            inherit_only: false,
        };
        let mut aces: Vec<_> = [user, "S-1-5-18", "S-1-5-32-544"]
            .map(|sid| grant(sid, 0x1f_01ff))
            .into();
        let row = |kind: &str, aces: &[Ace]| {
            let descriptor = Descriptor {
                owner: user.into(),
                dacl: Some(aces.to_vec()),
            };
            let bytes = encode(&descriptor);
            let text = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, bytes);
            format!("{kind} {text}\r\n")
        };
        let file = row("f", &aces);
        aces.push(grant(directory_to, directory_mask));
        format!(
            "lazysh-windows-managed-v1\r\n{}{file}",
            row("d", &aces).repeat(3)
        )
    }
    #[tokio::test]
    async fn a_windows_host_runs_its_admitted_managed_companion_by_path_and_keeps_the_path_lookup_when_it_is_refused(
    ) {
        let managed = r"C:\Users\owned\AppData\Local\lazysh\companion\lazysh-agent.exe";
        let lease = access_lease();
        for (namespace, expected) in [
            // Read and run by every user: no foreign change, so admitted.
            (windows_namespace("S-1-1-0", 0x12_00a9), true),
            // Changed by every user: refused, reported and never used.
            (windows_namespace("S-1-1-0", 0x13_01bf), false),
            // Nothing the reader printed means nothing to decide: the PATH lookup stays.
            (String::new(), false),
        ] {
            let fixture = guard_admission_fixture(lease.clone()).await;
            fixture
                .server
                .windows_probe_exit
                .store(42, Ordering::SeqCst);
            *fixture.server.windows_namespace.lock().unwrap() = namespace;
            for original in [
                "lazysh-agent snapshot --limit 50",
                "lazysh-agent snapshot --limit 51",
            ] {
                crate::companion::exec(&fixture.session, original.into(), &lease)
                    .await
                    .unwrap();
            }
            let sent = fixture.server.commands.lock().unwrap().clone();
            assert_eq!(sent.len(), 5, "the namespace is read once per connection");
            let scripts: Vec<_> = sent
                .iter()
                .skip(1)
                .map(|c| decoded_powershell(c).unwrap())
                .collect();
            assert!(scripts[1].contains("lazysh-windows-managed-v1"));
            for script in &scripts[2..] {
                let source = format!("$e=@{{Source='{managed}'}}");
                assert_eq!(script.contains(&source), expected);
                // Either way the PATH lookup is there, as the fallback of a managed file that is gone.
                assert!(script.contains("$e=Get-Command lazysh-agent"));
            }
        }
    }
    #[tokio::test]
    async fn a_windows_ssh_host_discovers_and_manages_hooks_with_its_own_profile_paths() {
        let lease = access_lease();
        let fixture = guard_admission_fixture(lease.clone()).await;
        fixture
            .server
            .windows_probe_exit
            .store(42, Ordering::SeqCst);
        // Identifies the host, which the connection then remembers.
        crate::companion::exec(
            &fixture.session,
            "lazysh-agent snapshot --limit 50".into(),
            &lease,
        )
        .await
        .unwrap();
        *fixture.server.scripted_exec.lock().unwrap() =
            Some((vec![br#"{"supported":true}"#.to_vec()], vec![], 0));
        let host = crate::host::Host::Remote(fixture.session.clone());
        let request = serde_json::from_value(serde_json::json!({
            "agent": "opencode", "action": "status", "profileRoot": r"C:\Users\owned\opencode"
        }))
        .unwrap();
        let sent = || {
            let command = fixture.server.commands.lock().unwrap().last().cloned();
            decoded_powershell(&command.unwrap()).unwrap()
        };
        let discovered = crate::companion::hooks::discover(&host, &lease).await;
        assert_eq!(discovered.unwrap()["supported"], true);
        assert!(sent().contains("'hooks' 'discover'"), "{}", sent());
        let status = crate::companion::hooks::execute(&host, request, &lease).await;
        assert_eq!(status.unwrap()["supported"], true);
        let arguments =
            r"'hooks' 'status' '--agent' 'opencode' '--profile-root' 'C:\Users\owned\opencode'";
        assert!(sent().contains(arguments), "{}", sent());
    }
    #[tokio::test]
    async fn interrupted_command_reports_an_indeterminate_result_without_replaying() {
        let lease = access_lease();
        let fixture = guard_admission_fixture(lease.clone()).await;
        let session = fixture.session.clone();
        let worker = tokio::spawn(async move {
            exec_status(
                &session,
                "owned-mutation".into(),
                &lease,
                Duration::from_secs(5),
                1024,
                None,
                &mut |_| {},
            )
            .await
        });
        timeout(Duration::from_secs(2), fixture.server.executed.notified())
            .await
            .unwrap();
        fixture
            .session
            .handle
            .disconnect(russh::Disconnect::ByApplication, "owned interruption", "")
            .await
            .unwrap();
        let error = worker.await.unwrap().err().unwrap();
        assert_eq!(error.kind(), "ssh_command_indeterminate");
        assert_eq!(
            fixture
                .server
                .commands
                .lock()
                .unwrap()
                .iter()
                .filter(|command| *command == "owned-mutation")
                .count(),
            1
        );
    }
    #[tokio::test]
    async fn exec_status_returns_a_failing_exit_with_streamed_stdout_where_exec_bounded_discards_it(
    ) {
        let lease = access_lease();
        let fixture = guard_admission_fixture(lease.clone()).await;
        let chunks = vec![b"{\"stage\":1}\n{\"sta".to_vec(), b"ge\":2}\n".to_vec()];
        *fixture.server.scripted_exec.lock().unwrap() = Some((chunks.clone(), vec![], 22));
        let mut seen = Vec::new();
        let output = exec_status(
            &fixture.session,
            "owned update".into(),
            &lease,
            Duration::from_secs(5),
            1024,
            None,
            &mut |chunk| seen.extend_from_slice(chunk),
        )
        .await
        .unwrap();
        assert_eq!(output.status, Some(22));
        assert_eq!(output.stdout, chunks.concat());
        assert_eq!(seen, chunks.concat(), "stdout is handed over as it arrives");
        let discarded = exec_bounded(
            &fixture.session,
            "owned update".into(),
            &lease,
            Duration::from_secs(5),
            1024,
            None,
        )
        .await
        .unwrap_err();
        assert_eq!(discarded.kind(), "remote_command_failed");
        let over = exec_status(
            &fixture.session,
            "owned update".into(),
            &lease,
            Duration::from_secs(5),
            8,
            None,
            &mut |_| {},
        )
        .await;
        assert_eq!(over.err().unwrap().kind(), "output_too_large");
    }

    #[tokio::test]
    async fn conversation_status_drains_noisy_stderr_without_losing_capability_marker() {
        let lease = access_lease();
        let fixture = guard_admission_fixture(lease.clone()).await;
        let marker = b"lazysh-herdr-conversation-companion-required\n".to_vec();
        *fixture.server.scripted_exec.lock().unwrap() =
            Some((vec![marker.clone()], vec![vec![b'x'; 16 * 1024]; 80], 0));
        let output = exec_conversation_status(&fixture.session, "owned test".into(), &lease)
            .await
            .unwrap();
        assert_eq!(output.stderr.len(), 128);
        assert_eq!(output.conversation_text().unwrap().as_bytes(), marker);
    }
    #[tokio::test]
    async fn non_unix_herdr_probe_runs_once_per_ssh_handle() {
        let lease = access_lease();
        let fixture = guard_admission_fixture(lease.clone()).await;
        fixture.server.legacy_exec.store(true, Ordering::SeqCst);
        let probes = || fixture.server.commands.lock().unwrap().len();
        assert!(!crate::herdr_path::admit(&fixture.session, &lease)
            .await
            .unwrap());
        assert_eq!(
            probes(),
            2,
            "the first admission asks the POSIX probe, then the Windows one"
        );
        assert!(!crate::herdr_path::admit(&fixture.session, &lease)
            .await
            .unwrap());
        assert_eq!(probes(), 2, "a negative result is reused");
        let reconnected = fixture.reconnect().await;
        assert_eq!(crate::herdr_path::cached(&reconnected), None);
    }
    #[cfg(unix)]
    #[tokio::test]
    async fn one_herdr_backend_is_captured_per_ssh_connection_and_every_call_runs_it() {
        use crate::herdr_backend::{
            capture, captured, choose, resolve, resolve_cached,
            sandbox::Sandbox,
            HerdrBackend::{Managed, System},
        };
        let lease = access_lease();
        let fixture = guard_admission_fixture(lease.clone()).await;
        let sandbox = Sandbox::new(true);
        let command = "herdr --session 'owned' api snapshot";
        let first = &fixture.session;
        crate::herdr_path::mark_unix(&first.handle);
        // Nothing was chosen: the first Herdr use captures the system Herdr, and a later choice is refused.
        let resolved = resolve(first, &lease, command).await.unwrap();
        assert_eq!(
            sandbox.run_wrapped(&resolved),
            ("system --session owned api snapshot\n".into(), true)
        );
        assert_eq!(
            capture(&first.handle, Managed).unwrap_err().kind(),
            "herdr_backend_captured"
        );
        assert_eq!(choose(&first.handle, None).unwrap(), System);
        // A reconnect is a new connection that chooses again. The choice then reaches the session
        // commands and the owned guard RPC channel alike, and the other Herdr is refused.
        let second = fixture.reconnect().await;
        crate::herdr_path::mark_unix(&second);
        assert_eq!(
            captured(&second),
            System,
            "a reconnect does not inherit the capture"
        );
        let fresh = fixture.reconnect().await;
        crate::herdr_path::mark_unix(&fresh);
        assert_eq!(choose(&fresh, Some(Managed)).unwrap(), Managed);
        assert_eq!(choose(&fresh, None).unwrap(), Managed);
        assert_eq!(choose(&fresh, Some(Managed)).unwrap(), Managed);
        assert_eq!(
            choose(&fresh, Some(System)).unwrap_err().kind(),
            "herdr_backend_captured"
        );
        assert_eq!(
            sandbox.run_wrapped(&resolve_cached(&fresh, command).unwrap()),
            ("managed --session owned api snapshot\n".into(), true)
        );
        // Without the Unix probe the managed Herdr never runs, and nothing falls back to the system one.
        let unknown = fixture.reconnect().await;
        capture(&unknown, Managed).unwrap();
        assert_eq!(
            resolve_cached(&unknown, command).unwrap_err().kind(),
            "herdr_managed_unsupported_host"
        );
    }
    #[tokio::test]
    async fn cancelled_exec_closes_late_confirmation() {
        cancelled_auxiliary_open(Auxiliary::Exec).await;
    }
    #[tokio::test]
    async fn cancelled_sftp_closes_late_confirmation() {
        cancelled_auxiliary_open(Auxiliary::Sftp).await;
    }
    #[derive(Clone, Copy)]
    enum Auxiliary {
        Exec,
        Sftp,
        Preview,
        Probe,
        Bastion,
        #[cfg(any(
            target_os = "linux",
            target_os = "macos",
            target_os = "android",
            target_os = "ios"
        ))]
        Mosh,
        Et,
        Device,
    }
    #[tokio::test]
    async fn cancelled_preview_closes_late_confirmation() {
        cancelled_auxiliary_open(Auxiliary::Preview).await;
    }
    #[tokio::test]
    async fn cancelled_probe_closes_late_confirmation() {
        cancelled_auxiliary_open(Auxiliary::Probe).await;
    }
    #[tokio::test]
    async fn cancelled_bastion_closes_late_confirmation() {
        cancelled_auxiliary_open(Auxiliary::Bastion).await;
    }
    #[cfg(any(
        target_os = "linux",
        target_os = "macos",
        target_os = "android",
        target_os = "ios"
    ))]
    #[tokio::test]
    async fn cancelled_mosh_open_closes_late_confirmation() {
        cancelled_auxiliary_open(Auxiliary::Mosh).await;
    }
    #[tokio::test]
    async fn cancelled_et_open_closes_late_confirmation() {
        cancelled_auxiliary_open(Auxiliary::Et).await;
    }
    #[tokio::test]
    async fn cancelled_device_open_closes_late_confirmation() {
        cancelled_auxiliary_open(Auxiliary::Device).await;
    }
    #[tokio::test]
    async fn a_refused_sftp_subsystem_closes_its_channel_and_is_not_asked_again() {
        let lease = access_lease();
        let (_state, _dir, _host, server, task, session) = auxiliary_fixture(lease.clone()).await;
        let opened = server.session_opens.load(Ordering::SeqCst);
        for _ in 0..12 {
            let error = sftp(&session, &lease).await.err().unwrap();
            assert_eq!(error.kind, "sftp_unavailable");
        }
        timeout(Duration::from_secs(2), server.closed.notified())
            .await
            .expect("the refused channel must be closed");
        assert_eq!(server.session_opens.load(Ordering::SeqCst), opened + 1);
        assert_eq!(server.closed_channels.lock().unwrap().len(), 1);
        // The connection still serves other work.
        let deadline = tokio::time::Instant::now() + OP_TIMEOUT;
        open_owned_channel(&session.handle, &lease, deadline)
            .await
            .unwrap();
        task.abort();
    }
    async fn cancelled_auxiliary_open(kind: Auxiliary) {
        let access = unlocked_access();
        let lease = ready_lease(&access);
        let (state, _dir, host, server, task, session) = auxiliary_fixture(lease.clone()).await;
        let handle = session.handle.clone();
        server.hold_opens.store(true, Ordering::SeqCst);
        let original = lease.clone();
        let pending = tokio::spawn(async move {
            original
                .run(async {
                    match kind {
                        Auxiliary::Exec => exec_for_access(&session, "fixture".into(), &original)
                            .await
                            .map(|_| ()),
                        Auxiliary::Sftp => sftp(&session, &original).await.map(|_| ()),
                        Auxiliary::Preview | Auxiliary::Probe => crate::previews::remote_stream(
                            &session.handle,
                            &original,
                            "127.0.0.1",
                            4321,
                            tokio::time::Instant::now()
                                + if matches!(kind, Auxiliary::Probe) {
                                    Duration::from_millis(1500)
                                } else {
                                    Duration::from_secs(15)
                                },
                        )
                        .await
                        .map(|_| ()),
                        Auxiliary::Bastion => crate::routing::through_bastion(
                            &state,
                            &host,
                            session.handle.clone(),
                            &original,
                        )
                        .await
                        .map(|_| ()),
                        #[cfg(any(
                            target_os = "linux",
                            target_os = "macos",
                            target_os = "android",
                            target_os = "ios"
                        ))]
                        Auxiliary::Mosh => crate::mosh::bootstrap(
                            &session,
                            &original,
                            crate::mosh::Options::default(),
                        )
                        .await
                        .map(|_| ()),
                        Auxiliary::Et => {
                            crate::et::bootstrap(&session, &original, crate::et::Options::default())
                                .await
                                .map(|_| ())
                        }
                        Auxiliary::Device => {
                            let (_stop, stopped) = watch::channel(false);
                            let (output, _) =
                                watch::channel(crate::devices::stream::Packet::default());
                            crate::devices::stream::receive(
                                original.clone(),
                                crate::host::Host::Remote(session.clone()),
                                "fixture".into(),
                                "fixture".into(),
                                "android".into(),
                                stopped,
                                output,
                            )
                            .await
                        }
                    }
                })
                .await
        });
        timeout(Duration::from_secs(3), server.open_started.notified())
            .await
            .unwrap();
        let opened = server.opening_channel.lock().unwrap().unwrap();
        revoke_pending(&access, pending).await;
        release_held_opens(&server).await;
        let closed = observe_channel_close(&server, opened).await;
        assert!(
            server.commands.lock().unwrap().is_empty(),
            "a revoked invocation must never dispatch its command after reauthorization"
        );
        let probe = handle.channel_open_session().await.unwrap();
        probe.close().await.unwrap();
        task.abort();
        assert!(
            closed,
            "abandoned auxiliary open must close late peer confirmation while preserving parent"
        );
    }
    #[tokio::test]
    async fn confirmation_after_deadline_cannot_win_a_delayed_caller_poll() {
        delayed_open_poll(true).await;
    }
    #[tokio::test]
    async fn ready_confirmation_cannot_win_a_caller_poll_after_deadline() {
        delayed_open_poll(false).await;
    }
    async fn held_open_fixture() -> (
        (tempfile::TempDir, AppState),
        Arc<SshHandle>,
        TestServer,
        tokio::task::JoinHandle<()>,
    ) {
        let (host, server, task) = server(false).await;
        let fixture = fixture_state();
        let handle = password_handle(&fixture.1, &host).await;
        server.hold_opens.store(true, Ordering::SeqCst);
        (fixture, handle, server, task)
    }

    async fn wait_for_held_opens(server: &TestServer) {
        timeout(Duration::from_secs(3), async {
            while server.held_opens.lock().unwrap().len() != 4 {
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("all four opens must be admitted");
    }
    async fn delayed_open_poll(late_confirmation: bool) {
        use std::{future::Future, task::Poll};
        let (_fixture, handle, server, task) = held_open_fixture().await;
        let lease = access_lease();
        let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
        let mut opening = Box::pin(open_owned(
            &handle,
            &lease,
            deadline,
            ChannelRequest::DirectTcp {
                host: "127.0.0.1".into(),
                port: 4321,
            },
        ));
        std::future::poll_fn(|cx| {
            assert!(opening.as_mut().poll(cx).is_pending());
            Poll::Ready(())
        })
        .await;
        timeout(Duration::from_secs(3), server.open_started.notified())
            .await
            .unwrap();
        let channel = server.opening_channel.lock().unwrap().unwrap();
        // Leave the caller unpolled through its deadline, then let the owned
        // worker receive confirmation. This isolates ready-inner timeout ordering.
        if late_confirmation {
            tokio::time::sleep_until(deadline).await;
        }
        release_held_opens(&server).await;
        timeout(Duration::from_secs(3), async {
            while handle.open_slots.available_permits() != 4 {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        if !late_confirmation {
            tokio::time::sleep_until(deadline).await;
        }
        let worker_closed = !late_confirmation || observe_channel_close(&server, channel).await;
        let result = opening.await;
        let expired = matches!(result, Err(ref error) if error.kind == "timeout");
        drop(result);
        let closed = observe_channel_close(&server, channel).await;
        task.abort();
        assert!(
            expired,
            "a ready confirmation cannot override the original absolute deadline"
        );
        assert!(
            worker_closed,
            "worker must close late confirmation before caller is polled again"
        );
        assert!(closed, "deadline rejection must close the channel");
    }
    #[tokio::test]
    async fn expired_or_revoked_opens_never_reach_the_peer() {
        let access = unlocked_access();
        let original = ready_lease(&access);
        let (_state, _dir, _host, server, task, session) =
            auxiliary_fixture(original.clone()).await;
        let handle = session.handle.clone();
        for direct in [false, true] {
            let request = if direct {
                ChannelRequest::DirectTcp {
                    host: "127.0.0.1".into(),
                    port: 4321,
                }
            } else {
                ChannelRequest::Session
            };
            let result = open_owned(&handle, &original, tokio::time::Instant::now(), request).await;
            assert!(matches!(result, Err(error) if error.kind == "timeout"));
        }
        access.lock().unwrap();
        access.authorize(access.generation().unwrap()).unwrap();
        assert!(
            open_owned_channel(&handle, &original, tokio::time::Instant::now() + OP_TIMEOUT)
                .await
                .is_err()
        );
        assert_eq!(handle.open_slots.available_permits(), 4);
        assert!(server.opening_channel.lock().unwrap().is_none());
        task.abort();
    }
    async fn waiting_open_admission(cancel: bool) {
        use std::{future::Future, task::Poll};
        let (_fixture, handle, server, task) = held_open_fixture().await;
        let access = unlocked_access();
        let lease = ready_lease(&access);
        let mut callers = tokio::task::JoinSet::new();
        for _ in 0..4 {
            let handle = handle.clone();
            let lease = lease.clone();
            callers.spawn(async move {
                open_owned_channel(&handle, &lease, tokio::time::Instant::now() + OP_TIMEOUT).await
            });
        }
        wait_for_held_opens(&server).await;
        let mut fifth = Box::pin(open_owned_channel(
            &handle,
            &lease,
            tokio::time::Instant::now() + OP_TIMEOUT,
        ));
        std::future::poll_fn(|cx| {
            assert!(
                fifth.as_mut().poll(cx).is_pending(),
                "transient channel contention must wait before sending another open"
            );
            Poll::Ready(())
        })
        .await;
        assert_eq!(server.held_opens.lock().unwrap().len(), 4);
        // The fifth caller already holds one waiting slot; fill the remaining three.
        let waiting = handle.open_wait_slots.try_acquire_many(3).unwrap();
        let overflow =
            open_owned_channel(&handle, &lease, tokio::time::Instant::now() + OP_TIMEOUT).await;
        assert!(matches!(overflow, Err(error) if error.kind == "ssh_open_busy"));
        assert_eq!(server.held_opens.lock().unwrap().len(), 4);
        drop(waiting);
        if cancel {
            access.lock().unwrap();
            assert!(fifth.await.is_err());
            assert_eq!(server.held_opens.lock().unwrap().len(), 4);
            release_held_opens(&server).await;
        } else {
            let (_, first) = server.held_opens.lock().unwrap().pop().unwrap();
            first.accept().await;
            let confirm = async {
                wait_for_held_opens(&server).await;
                release_held_opens(&server).await;
            };
            let (result, ()) = tokio::join!(fifth, confirm);
            assert!(
                result.is_ok(),
                "a released slot must admit the waiting caller"
            );
        }
        while let Some(result) = callers.join_next().await {
            assert_eq!(result.unwrap().is_ok(), !cancel);
        }
        task.abort();
    }

    #[tokio::test]
    async fn a_transient_channel_open_waits_for_a_peer_confirmed_slot() {
        waiting_open_admission(false).await;
    }

    #[tokio::test]
    async fn revoked_channel_open_waiter_never_reaches_the_peer() {
        waiting_open_admission(true).await;
    }

    #[tokio::test]
    async fn unconfirmed_channel_capacity_is_quarantined_until_last_owner_drops() {
        let (_fixture, handle, server, task) = held_open_fixture().await;
        let access = unlocked_access();
        let lease = ready_lease(&access);
        let slots = handle.open_slots.clone();
        let core = Arc::downgrade(&handle.handle);
        let mut callers = tokio::task::JoinSet::new();
        for index in 0..4 {
            let handle = handle.clone();
            let lease = lease.clone();
            let allowance = if index == 0 {
                Duration::from_secs(3)
            } else {
                OP_TIMEOUT
            };
            callers.spawn(async move {
                let request = if index % 2 == 0 {
                    ChannelRequest::Session
                } else {
                    ChannelRequest::DirectTcp {
                        host: "127.0.0.1".into(),
                        port: 4321,
                    }
                };
                open_owned(
                    &handle,
                    &lease,
                    tokio::time::Instant::now() + allowance,
                    request,
                )
                .await
            });
        }
        wait_for_held_opens(&server).await;
        tokio::time::pause();
        tokio::time::advance(Duration::from_secs(4)).await;
        let expired = callers.join_next().await.unwrap().unwrap();
        tokio::time::resume();
        assert!(matches!(expired,Err(error) if error.kind=="timeout"));
        assert_eq!(
            slots.available_permits(),
            0,
            "caller deadline cannot discard owned pending opens"
        );
        access.lock().unwrap();
        while let Some(result) = callers.join_next().await {
            assert!(result.unwrap().is_err());
        }
        assert_eq!(
            slots.available_permits(),
            0,
            "caller cancellation cannot release pending-open capacity"
        );
        access.authorize(access.generation().unwrap()).unwrap();
        let fresh = ready_lease(&access);
        let fifth = open_owned_channel(
            &handle,
            &fresh,
            tokio::time::Instant::now() + Duration::from_secs(3),
        )
        .await;
        assert!(matches!(fifth,Err(error) if error.kind=="ssh_open_busy"));
        drop(handle);
        timeout(Duration::from_secs(3), async {
            while slots.available_permits() != 4 || core.upgrade().is_some() {
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("last outer owner must stop pending workers and release the core transport");
        // Release fixture-owned confirmations only after proving worker/core exit.
        let held = std::mem::take(&mut *server.held_opens.lock().unwrap());
        for (_, reply) in held {
            reply.accept().await;
        }
        task.abort();
    }
    #[tokio::test]
    async fn tmux_uses_a_separate_pty_and_preserves_the_parent_shell() {
        use tauri::Manager;
        let (host, server, server_task) = server(false).await;
        let (_dir, state) = fixture_state();
        state.config().unwrap().hosts.push(host.clone());
        let (events, mut rx) = event_channel(|json| json);
        let parent = password_terminal(&state, &host, events).await;
        let app = tauri::test::mock_app();
        app.manage(state.clone());
        // Exercise the generic public entry point too: it must establish the
        // same owned metadata/binding path as attach_tmux, not a bare attach.
        let child = attach_multiplexer(
            access_lease(),
            app.state(),
            parent.session_id.clone(),
            None,
            crate::multiplexer::MultiplexerKind::Tmux,
            "safe'name;touch /tmp/nope".into(),
            80,
            24,
            Channel::new(|_| Ok(())),
            None,
            None,
        )
        .await
        .unwrap()
        .into_inner()
        .unwrap();
        assert_ne!(parent.session_id, child.session_id);
        assert_eq!(state.sessions.lock().await.len(), 2);
        let commands = server.commands.lock().unwrap().clone();
        assert_eq!(commands.len(), 1);
        assert!(commands[0].starts_with("exec sh -c 'stty -echo; printf "));
        assert!(commands[0].contains("LAZYSH_ATTACH_"));
        assert!(commands[0].contains(r"; exec tmux -u -L '\''default'\'' attach-session -t "));
        assert!(commands[0].contains("name;touch /tmp/nope"));
        // Only the answer that lets the attach shell run tmux reaches the new PTY.
        timeout(Duration::from_secs(3), async {
            while *server.input_data.lock().unwrap() != b"\n" {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        let child = state.session(&child.session_id).await.unwrap();
        child.cancel.send(true).unwrap();
        child.output_credits.close();
        timeout(Duration::from_secs(3), async {
            while state.sessions.lock().await.len() != 1 {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        let parent_session = state.session(&parent.session_id).await.unwrap();
        parent_session
            .input
            .send(Input::Data(
                "parent-alive".to_owned().into(),
                access_lease(),
            ))
            .await
            .unwrap();
        timeout(Duration::from_secs(3), async {
            loop {
                let json = rx.recv().await.unwrap();
                let v: serde_json::Value = serde_json::from_str(&json).unwrap();
                if v["type"] == "data" {
                    let bytes = v["data"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .map(|n| n.as_u64().unwrap() as u8)
                        .collect::<Vec<_>>();
                    if bytes == b"parent-alive" {
                        break;
                    }
                }
            }
        })
        .await
        .unwrap();
        parent_session.cancel.send(true).unwrap();
        parent_session.output_credits.close();
        server_task.abort();
    }

    /// Attaches Zellij `notes` as the Sessions panel (`None`) or reconnect and restore (`Some(false)`) do, against a host
    /// whose `list-sessions` and probes answer `listing`; returns the attach result and every command the host received.
    async fn attach_persistent(
        kind: crate::multiplexer::MultiplexerKind,
        create_if_missing: Option<bool>,
        listing: &str,
    ) -> (&'static str, Vec<String>) {
        use tauri::Manager;
        let (host, server, server_task) = server(false).await;
        let (_dir, state) = fixture_state();
        state.config().unwrap().hosts.push(host.clone());
        let (events, _rx) = event_channel(|json| json);
        let parent = password_terminal(&state, &host, events).await;
        *server.scripted_exec.lock().unwrap() =
            Some((vec![listing.as_bytes().to_vec()], Vec::new(), 0));
        server.commands.lock().unwrap().clear();
        let app = tauri::test::mock_app();
        app.manage(state.clone());
        let name = if matches!(kind, crate::multiplexer::MultiplexerKind::Rex) {
            REX_BLOCK
        } else {
            "notes"
        };
        let attached = attach_multiplexer(
            access_lease(),
            app.state(),
            parent.session_id.clone(),
            None,
            kind,
            name.into(),
            80,
            24,
            Channel::new(|_| Ok(())),
            create_if_missing,
            None,
        )
        .await;
        let commands = server.commands.lock().unwrap().clone();
        let outcome = match attached {
            Ok(connected) => {
                // The scripted host may already have closed the terminal.
                if let Ok(child) = state
                    .session(&connected.into_inner().unwrap().session_id)
                    .await
                {
                    child.cancel.send_replace(true);
                    child.output_credits.close();
                }
                "attached"
            }
            Err(error) => error.into_inner().unwrap().kind(),
        };
        server_task.abort();
        (outcome, commands)
    }
    const REX_BLOCK: &str = "block:00000000-0000-7000-8000-000000000002";

    #[tokio::test]
    async fn a_rex_reattach_attaches_only_the_exact_block_the_companion_still_lists() {
        let listing = |block: &str| {
            serde_json::json!({"schemaVersion":1,"sessions":[{"id":"session:00000000-0000-7000-8000-000000000001",
                "label":"work","blocks":[{"id":block,"label":"shell","placement":"placed"}]}]})
            .to_string()
        };
        let other = listing("block:00000000-0000-7000-8000-000000000003");
        let (outcome, commands) = attach_persistent(
            crate::multiplexer::MultiplexerKind::Rex,
            Some(false),
            &other,
        )
        .await;
        assert_eq!(outcome, "multiplexer_unavailable");
        assert!(
            commands
                .iter()
                .all(|command| !command.contains("rex attach")),
            "{commands:?}"
        );
        let (outcome, commands) = attach_persistent(
            crate::multiplexer::MultiplexerKind::Rex,
            Some(false),
            &listing(REX_BLOCK),
        )
        .await;
        assert_eq!(outcome, "attached");
        assert!(
            commands
                .iter()
                .any(|command| command.ends_with(&format!("lazysh-agent rex attach '{REX_BLOCK}'"))),
            "{commands:?}"
        );
    }
    async fn attach_zellij(
        create_if_missing: Option<bool>,
        listing: &str,
    ) -> (&'static str, Vec<String>) {
        attach_persistent(
            crate::multiplexer::MultiplexerKind::Zellij,
            create_if_missing,
            listing,
        )
        .await
    }
    #[tokio::test]
    async fn a_herdr_reattach_refuses_a_missing_session_before_opening_a_terminal() {
        let (outcome, commands) = attach_persistent(
            crate::multiplexer::MultiplexerKind::Herdr,
            Some(false),
            r#"{"sessions":[{"name":"other","running":true}]}"#,
        )
        .await;
        assert_eq!(outcome, "multiplexer_unavailable");
        assert!(
            commands
                .iter()
                .all(|command| !command.contains("--session 'notes'")),
            "{commands:?}"
        );
    }
    #[tokio::test]
    async fn a_herdr_reattach_accepts_a_running_session_and_open_can_create() {
        let (present, _) = attach_persistent(
            crate::multiplexer::MultiplexerKind::Herdr,
            Some(false),
            r#"{"sessions":[{"name":"notes","running":true}]}"#,
        )
        .await;
        assert_eq!(present, "attached");
        let (created, _) = attach_persistent(
            crate::multiplexer::MultiplexerKind::Herdr,
            None,
            r#"{"sessions":[]}"#,
        )
        .await;
        assert_eq!(created, "attached");
    }
    #[tokio::test]
    async fn a_zellij_reattach_needs_the_session_and_never_creates_it() {
        let (outcome, commands) = attach_zellij(Some(false), "other [Created 1m ago] \n").await;
        assert_eq!(
            outcome, "multiplexer_unavailable",
            "a vanished session must fail instead of starting an empty one"
        );
        assert!(
            commands.iter().all(|command| !command.contains("attach")),
            "{commands:?}"
        );
        // A serialized exited session is listed too, and `zellij attach` would resurrect it.
        let (outcome, commands) = attach_zellij(
            Some(false),
            "notes [Created 1h ago] (EXITED - attach to resurrect)\n",
        )
        .await;
        assert_eq!(outcome, "multiplexer_unavailable");
        assert!(
            commands.iter().all(|command| !command.contains("attach")),
            "{commands:?}"
        );
        let (outcome, commands) = attach_zellij(
            Some(false),
            "other [Created 1m ago] \nnotes [Created 2s ago] \n",
        )
        .await;
        assert_eq!(outcome, "attached");
        let attach = commands
            .iter()
            .find(|command| command.contains("attach"))
            .unwrap();
        assert!(attach.ends_with("zellij attach 'notes'"), "{attach}");
    }
    #[tokio::test]
    async fn a_zellij_attach_from_sessions_still_creates_a_new_session() {
        let (outcome, commands) = attach_zellij(None, "").await;
        assert_eq!(outcome, "attached");
        assert!(
            commands
                .iter()
                .any(|command| command.ends_with("zellij attach --create 'notes'")),
            "{commands:?}"
        );
    }

    #[tokio::test]
    async fn terminal_input_distinguishes_full_queue_from_closed_channel() {
        use tauri::Manager;
        let (host, _, server_task) = server(false).await;
        let (_directory, state) = fixture_state();
        let handle = password_handle(&state, &host).await;
        let (input, mut receiver) = mpsc::channel(32);
        let (cancel, _) = watch::channel(false);
        let session = Arc::new(adopted_fixture_session(handle, input, cancel));
        state
            .sessions
            .lock()
            .await
            .insert("owned".into(), session.clone());
        let app = tauri::test::mock_app();
        app.manage(state);
        for _ in 0..32 {
            write_stdin(
                access_lease(),
                app.state(),
                "owned".into(),
                "x".into(),
                None,
            )
            .await
            .unwrap()
            .into_inner()
            .unwrap();
        }
        for (closed, expected_kind, expected_message) in [
            (false, "backpressure", "Terminal input queue is full"),
            (true, "input_closed", "Terminal input channel is closed"),
        ] {
            if closed {
                receiver.close();
            }
            let error = write_stdin(
                access_lease(),
                app.state(),
                "owned".into(),
                "private text".into(),
                None,
            )
            .await
            .err()
            .unwrap()
            .into_inner()
            .unwrap();
            assert_eq!(error.kind, expected_kind);
            assert_eq!(error.message, expected_message);
            assert_eq!(session.input.capacity(), 0);
        }
        drop(receiver);
        app.state::<AppState>().sessions.lock().await.clear();
        server_task.abort();
    }

    #[tokio::test]
    async fn disconnect_interrupts_a_peer_that_stops_granting_write_window() {
        use tauri::Manager;
        let (host, _, server_task) = server_with_window(false, true).await;
        let (_dir, state) = fixture_state();
        state.config().unwrap().hosts.push(host.clone());
        let app = tauri::test::mock_app();
        app.manage(state);
        let (events, mut rx) = event_channel(|json| json);
        let connected = start_session(
            &app.state(),
            host.id.clone(),
            Some("test-password".into()),
            None,
            None,
            80,
            24,
            events,
        )
        .await
        .unwrap();
        write_stdin(
            access_lease(),
            app.state(),
            connected.session_id.clone(),
            "x".repeat(65536),
            None,
        )
        .await
        .unwrap()
        .into_inner()
        .unwrap();
        tokio::time::sleep(Duration::from_millis(30)).await;
        disconnect(app.state(), connected.session_id).await.unwrap();
        timeout(Duration::from_secs(3), async {
            loop {
                let v: serde_json::Value = serde_json::from_str(&rx.recv().await.unwrap()).unwrap();
                if v["type"] == "closed" {
                    break;
                }
            }
        })
        .await
        .unwrap();
        assert!(app.state::<AppState>().sessions.lock().await.is_empty());
        server_task.abort();
    }

    #[tokio::test]
    async fn a_terminal_the_host_ends_says_how_it_ended() {
        let (host, _, server_task) = server(false).await;
        let (_dir, state) = fixture_state();
        for (ending, notice) in [
            ("status", "The remote program exited with status 3"),
            ("signal", "The remote program was stopped by signal TERM"),
            (
                "close",
                "The host closed the session without an exit status",
            ),
        ] {
            let handle = password_handle(&state, &host).await;
            let (channel, initial) = open_terminal(&handle, 80, 24, None).await.unwrap();
            let (tx, mut rx) = mpsc::unbounded_channel();
            let events = Channel::new(move |body| {
                if let tauri::ipc::InvokeResponseBody::Json(json) = body {
                    let _ = tx.send(json);
                }
                Ok(())
            });
            let connected =
                spawn_terminal(&state, access_lease(), handle, channel, initial, events)
                    .await
                    .unwrap();
            let session = state.session(&connected.session_id).await.unwrap();
            let typed = format!("fixture-end:{ending}");
            session
                .input
                .send(Input::Data(typed.into(), access_lease()))
                .await
                .unwrap();
            let closed = timeout(Duration::from_secs(5), async {
                loop {
                    let event: serde_json::Value =
                        serde_json::from_str(&rx.recv().await.unwrap()).unwrap();
                    if event["type"] == "closed" {
                        break event;
                    }
                }
            })
            .await
            .unwrap();
            assert_eq!(closed["message"], notice);
        }
        server_task.abort();
    }

    #[tokio::test]
    async fn launch_changed_saved_endpoint_never_authenticates_replacement_peer() {
        let (host, original, original_task) = server(false).await;
        let (mut replacement, changed, changed_task) = server(false).await;
        replacement.id = "replacement-peer".into();
        let (_dir, state) = fixture_state();
        state
            .config()
            .unwrap()
            .hosts
            .extend([host.clone(), replacement.clone()]);
        let (_access, lease, launch, receipt) = prepared_host_offer(&state, &host.id);
        replacement.id = host.id.clone();
        save_host_inner(&state, replacement).unwrap();
        let attempt = launch.begin_host(&receipt, &lease, &host.id).unwrap();
        let result = match locked_connect_host(&state, &host.id, Some(&attempt)).await {
            Ok((current, _guard)) => {
                authenticate(&state, &current, Some("test-password".into()), None, None)
                    .await
                    .map(drop)
            }
            Err(error) => Err(error),
        };
        original_task.abort();
        changed_task.abort();
        assert_eq!(
            result.err().map(|error| error.kind),
            Some(crate::desktop_launch::HOST_CHANGED)
        );
        assert_eq!(original.auth_attempts.load(Ordering::SeqCst), 0);
        assert_eq!(changed.auth_attempts.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn launch_unknown_key_explicit_trust_retry_keeps_original_frozen_profile() {
        let (mut host, peer, task) = server(false).await;
        let fingerprint = host.fingerprint.take().unwrap();
        let (_dir, state) = fixture_state();
        save_host_inner(&state, host.clone()).unwrap();
        let (_access, lease, launch, receipt) = prepared_host_offer(&state, &host.id);
        let attempt = launch.begin_host(&receipt, &lease, &host.id).unwrap();
        let (current, guard) = locked_connect_host(&state, &host.id, Some(&attempt))
            .await
            .unwrap();
        let error = password_error(&state, &current).await;
        drop(guard);
        drop(attempt);
        assert_eq!(error.kind, "unknown_host_key");
        assert_eq!(peer.auth_attempts.load(Ordering::SeqCst), 0);
        let expected = launch.trust_binding(&receipt, &lease, &host.id).unwrap();
        assert!(trust_host_key_inner(
            &state,
            host.id.clone(),
            "SHA256:forged".into(),
            Some(&expected)
        )
        .is_err());
        trust_host_key_inner(
            &state,
            host.id.clone(),
            fingerprint.clone(),
            Some(&expected),
        )
        .unwrap();
        launch
            .accepted_trust(&receipt, &lease, &expected, &fingerprint)
            .unwrap();
        let retry = launch.begin_host(&receipt, &lease, &host.id).unwrap();
        let (current, guard) = locked_connect_host(&state, &host.id, Some(&retry))
            .await
            .unwrap();
        let handle = authenticate(&state, &current, Some("test-password".into()), None, None)
            .await
            .unwrap();
        drop(handle);
        drop(guard);
        retry.finish();
        task.abort();
        assert_eq!(peer.auth_attempts.load(Ordering::SeqCst), 1);
        assert!(launch.begin_host(&receipt, &lease, &host.id).is_err());
    }

    #[tokio::test]
    async fn launch_waiting_for_credential_guard_cannot_renew_after_reunlock() {
        let (host, peer, task) = server(false).await;
        let (_dir, state) = fixture_state();
        state.config().unwrap().hosts.push(host.clone());
        let (access, lease, launch, receipt) = prepared_host_offer(&state, &host.id);
        let attempt = launch.begin_host(&receipt, &lease, &host.id).unwrap();
        let guard = state.credential_guard(&host.id).await;
        let (result, fresh) = {
            let work = locked_connect_host(&state, &host.id, Some(&attempt));
            tokio::pin!(work);
            assert_pending(work.as_mut()).await;
            access.lock().unwrap();
            access.authorize(access.generation().unwrap()).unwrap();
            let fresh = ready_lease(&access);
            drop(guard);
            (work.await, fresh)
        };
        task.abort();
        assert_eq!(
            result.err().map(|error| error.kind),
            Some(crate::desktop_launch::UNAVAILABLE)
        );
        assert_eq!(peer.auth_attempts.load(Ordering::SeqCst), 0);
        drop(attempt);
        assert!(launch.read(&fresh).unwrap().host_receipt.is_none());
        assert!(launch.begin_host(&receipt, &fresh, &host.id).is_err());
    }

    #[tokio::test]
    async fn untrusted_and_changed_keys_never_receive_credentials() {
        let (mut host, server, task) = server(false).await;
        let expected = host.fingerprint.take().unwrap();
        let (dir, state) = fixture_state();
        save_host_inner(&state, host.clone()).unwrap();
        let error = password_error(&state, &host).await;
        assert_eq!(error.kind, "unknown_host_key");
        assert_eq!(error.fingerprint, Some(expected.clone()));
        assert_eq!(server.auth_attempts.load(Ordering::SeqCst), 0);
        assert!(
            trust_host_key_inner(&state, host.id.clone(), "SHA256:forged".into(), None).is_err()
        );
        trust_host_key_inner(&state, host.id.clone(), expected.clone(), None).unwrap();
        let persisted = AppState::new(dir.path().into())
            .unwrap()
            .host(&host.id)
            .unwrap();
        assert_eq!(persisted.fingerprint, Some(expected));
        let handle = authenticate(&state, &persisted, Some("test-password".into()), None, None)
            .await
            .unwrap();
        assert_eq!(server.auth_attempts.load(Ordering::SeqCst), 1);
        drop(handle);
        let mut changed = persisted;
        changed.fingerprint = Some("SHA256:wrong".into());
        assert_eq!(
            authenticate(&state, &changed, Some("test-password".into()), None, None)
                .await
                .err()
                .unwrap()
                .kind,
            "host_key_changed"
        );
        assert_eq!(server.auth_attempts.load(Ordering::SeqCst), 1);
        task.abort();
    }

    #[test]
    fn ui_cannot_inject_clear_or_change_a_pin() {
        let (_dir, state) = fixture_state();
        let mut host = Host {
            default_multiplexer: None,
            default_multiplexer_next: None,
            transport: None,
            mosh: None,
            et: None,
            id: "one".into(),
            name: "First".into(),
            hostname: "server".into(),
            port: 22,
            username: "me".into(),
            fingerprint: Some("forged".into()),
            jump_host_id: None,
            credentials_stored: false,
            client_environment: false,
            biometric_unlock: false,
            forward_agent: false,
        };
        assert_eq!(
            save_host_inner(&state, host.clone()).unwrap().fingerprint,
            None
        );
        state
            .config()
            .unwrap()
            .pending
            .insert(host.id.clone(), ("server".into(), 22, "observed".into()));
        trust_host_key_inner(&state, host.id.clone(), "observed".into(), None).unwrap();
        host.fingerprint = None;
        assert_eq!(
            save_host_inner(&state, host.clone()).unwrap().fingerprint,
            Some("observed".into())
        );
        host.id = "duplicate".into();
        host.fingerprint = Some("replacement".into());
        assert_eq!(
            save_host_inner(&state, host.clone()).unwrap().fingerprint,
            Some("observed".into())
        );
        host.hostname = "different-server".into();
        assert_eq!(save_host_inner(&state, host).unwrap().fingerprint, None);
    }

    #[tokio::test]
    async fn private_keys_authenticate_and_incorrect_passwords_fail() {
        let (host, _, task) = server(false).await;
        let (_dir, state) = fixture_state();
        let key = ed25519_key();
        let pem = key.to_openssh(Default::default()).unwrap();
        let handle = authenticate(&state, &host, None, Some(pem.to_string()), None)
            .await
            .unwrap();
        drop(handle);
        let error = authenticate(&state, &host, Some("wrong".into()), None, None)
            .await
            .err()
            .unwrap();
        assert_eq!(error.kind, "authentication_failed");
        task.abort();
    }

    #[tokio::test]
    async fn paced_ssh_sequence_retains_queue_order_and_services_output() {
        let TerminalFixture {
            server,
            task,
            directory: _dir,
            state,
            mut rx,
            connected,
        } = json_terminal_fixture().await;
        let session = state.session(&connected.session_id).await.unwrap();
        let sequence = crate::terminal_input::InputSequence::parse(
            String::new(),
            Some(vec!["A".into(), "B".into(), "C".into()]),
        )
        .unwrap();
        session
            .input
            .send(Input::Data(sequence, access_lease()))
            .await
            .unwrap();
        session
            .input
            .send(Input::Data("TAIL".to_owned().into(), access_lease()))
            .await
            .unwrap();
        timeout(Duration::from_secs(3), async {
            let mut output = Vec::new();
            while !output.ends_with(b"ABCTAIL") {
                let event = rx.recv().await.unwrap();
                assert_ne!(event["type"], "closed");
                if let Some(data) = event["data"].as_array() {
                    output.extend(data.iter().map(|v| v.as_u64().unwrap() as u8));
                }
            }
        })
        .await
        .unwrap();
        assert_eq!(*server.input_data.lock().unwrap(), b"ABCTAIL");
        finish_session(&session).await;
        task.abort();
    }
    #[tokio::test]
    async fn revoking_a_paced_ssh_sequence_discards_unsent_steps_even_after_unlock() {
        // A one-byte frozen receive window admits A and deterministically holds B.
        let (host, server, task) = server_with_capacity(false, true, 1).await;
        let (_dir, state) = fixture_state();
        state.config().unwrap().hosts.push(host.clone());
        let access = unlocked_access();
        let lease = access
            .lease(access.status().unwrap().nonce.as_deref())
            .unwrap();
        let revoked = Arc::new(tokio::sync::Notify::new());
        let signal = revoked.clone();
        let owner = access.clone();
        let events = Channel::new(move |body| {
            if let tauri::ipc::InvokeResponseBody::Json(json) = body {
                let event: serde_json::Value = serde_json::from_str(&json).unwrap();
                if event["data"]
                    .as_array()
                    .is_some_and(|data| data.iter().any(|v| v.as_u64() == Some(b'A' as u64)))
                {
                    owner.lock().unwrap();
                    signal.notify_one();
                }
            }
            Ok(())
        });
        let connected = password_terminal(&state, &host, events).await;
        let session = state.session(&connected.session_id).await.unwrap();
        session
            .input
            .send(Input::Data(
                crate::terminal_input::InputSequence::parse(
                    String::new(),
                    Some(vec!["A".into(), "B".into(), "C".into()]),
                )
                .unwrap(),
                lease.clone(),
            ))
            .await
            .unwrap();
        timeout(Duration::from_secs(3), revoked.notified())
            .await
            .unwrap();
        access.authorize(access.generation().unwrap()).unwrap();
        access.ready(access.generation().unwrap()).unwrap();
        assert!(lease.check().is_err());
        session
            .input
            .send(Input::Resize(99, 33, access_lease()))
            .await
            .unwrap();
        timeout(Duration::from_secs(3), async {
            while !server.sizes.lock().unwrap().contains(&(99, 33)) {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        assert_eq!(*server.input_data.lock().unwrap(), b"A");
        finish_session(&session).await;
        task.abort();
    }
    #[tokio::test]
    async fn live_terminal_streams_utf8_resizes_and_cleans_up() {
        let TerminalFixture {
            server,
            task,
            directory: _dir,
            state,
            mut rx,
            connected: result,
        } = json_terminal_fixture().await;
        let session = state.session(&result.session_id).await.unwrap();
        session
            .input
            .send(Input::Data("你好🌍".to_owned().into(), access_lease()))
            .await
            .unwrap();
        session
            .input
            .send(Input::Resize(120, 40, access_lease()))
            .await
            .unwrap();
        let mut bytes = Vec::new();
        timeout(Duration::from_secs(3), async {
            loop {
                let event = rx.recv().await.unwrap();
                if event["type"] == "data" {
                    bytes.extend(
                        event["data"]
                            .as_array()
                            .unwrap()
                            .iter()
                            .map(|v| v.as_u64().unwrap() as u8),
                    );
                    if bytes.ends_with("你好🌍".as_bytes()) {
                        break;
                    }
                }
            }
        })
        .await
        .unwrap();
        assert!(bytes.starts_with(b"ready\r\n"));
        timeout(Duration::from_secs(3), async {
            while !server.sizes.lock().unwrap().contains(&(120, 40)) {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        session.cancel.send(true).unwrap();
        session.output_credits.close();
        timeout(Duration::from_secs(3), async {
            while state.session(&result.session_id).await.is_ok() {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        assert_eq!(server.sizes.lock().unwrap()[0], (80, 24));
        task.abort();
    }

    #[tokio::test]
    async fn server_rejected_pty_does_not_create_a_session() {
        let (host, _, task) = server(true).await;
        let (_dir, state) = fixture_state();
        state.config().unwrap().hosts.push(host.clone());
        let error = start_session(
            &state,
            host.id,
            Some("test-password".into()),
            None,
            None,
            80,
            24,
            Channel::new(|_| Ok(())),
        )
        .await
        .err()
        .unwrap();
        assert_eq!(error.kind, "terminal_rejected");
        assert!(state.sessions.lock().await.is_empty());
        task.abort();
    }
    #[cfg(unix)]
    #[test]
    fn shell_paths_are_single_arguments() {
        let s = quote("a'b; $(touch /tmp/nope)");
        let output = std::process::Command::new("sh")
            .args(["-c", &format!("printf %s {s}")])
            .output()
            .unwrap();
        assert_eq!(output.stdout, b"a'b; $(touch /tmp/nope)");
    }
    #[test]
    fn a_home_directory_must_be_absolute_one_line_and_bounded() {
        for home in [
            "/home/mihazs",
            "/",
            "/home/用户 with space",
            "C:\\Users\\me",
            "/C:/Users/me",
        ] {
            assert_eq!(absolute_home(home.into()).unwrap(), home);
        }
        for home in [
            "",
            ".",
            "home/me",
            "/home/\nme",
            "/home/\0me",
            "C",
            &format!("/{}", "a".repeat(4096)),
        ] {
            assert_eq!(
                absolute_home(home.into()).unwrap_err().kind(),
                "home_unavailable",
                "{home:?}"
            );
        }
    }
    #[test]
    fn dimensions_reject_invalid_or_unbounded_allocations() {
        assert!(check_size(80, 24).is_ok());
        assert!(check_size(0, 24).is_err());
        assert!(check_size(80, u32::MAX).is_err());
    }
    #[test]
    fn corrupt_config_is_not_silently_overwritten() {
        let d = tempfile::tempdir().unwrap();
        fs::write(d.path().join("hosts.json"), b"bad").unwrap();
        assert!(AppState::new(d.path().into()).is_err());
        assert_eq!(fs::read(d.path().join("hosts.json")).unwrap(), b"bad");
    }

    #[test]
    fn ipc_allows_only_the_local_main_window() {
        use tauri::Manager;
        let dir = tempfile::tempdir().unwrap();
        let mut context = tauri::generate_context!(test = true);
        for command in [
            "install_companion",
            "install_companion_from_device",
            "check_companion_update",
            "rollback_companion",
            "install_managed_herdr",
            "managed_herdr_offer",
            "install_setup_managed_herdr",
            "remove_managed_herdr",
            "restore_file_transfer",
            "restore_host_tools",
            "host_home",
            "host_file_stat",
            "host_file_download",
            "host_file_cancel",
            "host_file_deliver",
            "get_companion_settings",
            "update_companion_settings",
            "get_host_browser_settings",
            "update_host_browser_settings",
            "herdr_backend_select",
            "get_notification_policy",
            "update_notification_policy",
            "get_account_quota_policy",
            "update_account_quota_policy",
            "host_browser_clear_data",
            "host_browser_discover",
            "host_browser_navigate",
            "acp_decide",
            "acp_answer_form",
        ] {
            let policy = context.runtime_authority_mut();
            assert!(policy.resolve_access(command, "main", "main", &tauri::ipc::Origin::Local).is_some(), "the documented command must be admitted by the generated local-main policy: {command}");
            assert!(policy
                .resolve_access(command, "other", "other", &tauri::ipc::Origin::Local)
                .is_none());
            for remote in ["https://example.com", "http://127.0.0.1:41234"] {
                assert!(policy
                    .resolve_access(
                        command,
                        "main",
                        "main",
                        &tauri::ipc::Origin::Remote {
                            url: remote.parse().unwrap()
                        }
                    )
                    .is_none());
            }
        }
        let app = tauri::test::mock_builder()
            .plugin(tauri_plugin_lazysh_vault::init())
            .plugin(crate::clipboard::init())
            .invoke_handler(tauri::generate_handler![
                list_hosts,
                crate::acp_sessions::acp_decide,
                crate::acp_sessions::acp_answer_form,
                crate::clipboard::clipboard_read,
                crate::clipboard::clipboard_cancel,
                crate::attachment_upload::upload_cancel,
                crate::attachment_upload::upload_reserve,
                crate::host_clipboard::host_clipboard_copy,
                crate::companion_settings::get_companion_settings,
                crate::companion_settings::update_companion_settings,
                crate::companion_settings::get_host_browser_settings,
                crate::companion_settings::update_host_browser_settings,
                crate::companion_settings::host_browser_clear_data,
                crate::companion_settings::host_browser_discover,
                crate::companion::install_companion,
                crate::companion::install_companion_from_device,
                crate::companion::check_companion_update,
                crate::companion::rollback_companion
            ])
            .build(context)
            .unwrap();
        app.manage(AppState::new(dir.path().into()).unwrap());
        app.manage(crate::local::LocalState::default());
        app.manage(crate::acp_sessions::AcpSessions::default());
        app.vault()
            .access()
            .initialize(false, false, "test".into())
            .unwrap();
        let main = tauri::WebviewWindowBuilder::new(
            &app,
            "main",
            tauri::WebviewUrl::App("index.html".into()),
        )
        .build()
        .unwrap();
        let other = tauri::WebviewWindowBuilder::new(
            &app,
            "other",
            tauri::WebviewUrl::App("index.html".into()),
        )
        .build()
        .unwrap();
        let request =
            |url: &str, command: &str, body: serde_json::Value| tauri::webview::InvokeRequest {
                cmd: command.into(),
                callback: tauri::ipc::CallbackFn(0),
                error: tauri::ipc::CallbackFn(1),
                url: url.parse().unwrap(),
                body: tauri::ipc::InvokeBody::Json(body),
                headers: Default::default(),
                invoke_key: tauri::test::INVOKE_KEY.to_string(),
            };
        let local_url = "http://127.0.0.1:1420";
        let hosts = tauri::test::get_ipc_response(
            &main,
            request(local_url, "list_hosts", serde_json::json!({})),
        )
        .unwrap();
        assert!(hosts.deserialize::<Vec<Host>>().unwrap().is_empty());
        let decision = serde_json::json!({"hostSession":"not-connected","id":"missing","token":"missing","option":"deny"});
        let error =
            tauri::test::get_ipc_response(&main, request(local_url, "acp_decide", decision))
                .unwrap_err();
        assert_eq!(
            error["kind"], "invalid_input",
            "the guarded handler must be reached through the local ACL: {error}"
        );
        let answer = serde_json::json!({"hostSession":"not-connected","id":"missing","token":"missing","action":"decline"});
        let error =
            tauri::test::get_ipc_response(&main, request(local_url, "acp_answer_form", answer))
                .unwrap_err();
        assert_eq!(
            error["kind"], "invalid_input",
            "the local ACL must reach the guarded handler: {error}"
        );
        let cancel = serde_json::json!({"sessionId":"not-connected","uploadId":"unknown-receipt"});
        let reserve = serde_json::json!({"sessionId":"not-connected","size":0});
        let response = tauri::test::get_ipc_response(
            &main,
            request(local_url, "upload_cancel", cancel.clone()),
        )
        .expect("the allowed webview must reach the real cancellation handler");
        assert_eq!(
            response.deserialize::<serde_json::Value>().unwrap()["outcome"],
            "unknown_or_settled"
        );
        let error = tauri::test::get_ipc_response(
            &main,
            request(local_url, "upload_reserve", reserve.clone()),
        )
        .unwrap_err();
        assert_eq!(
            error["kind"], "disconnected",
            "the real reserve handler must return its session error, not an ACL denial: {error}"
        );
        let error = tauri::test::get_ipc_response(
            &main,
            request(local_url, "host_clipboard_copy", cancel.clone()),
        )
        .unwrap_err();
        assert_eq!(
            error["kind"], "disconnected",
            "the real clipboard handler must be reached, not denied by ACL"
        );
        let installer =
            serde_json::json!({"sessionId":"not-connected","progress":"__CHANNEL__:17"});
        let checked = serde_json::json!({"sessionId":"not-connected"});
        let failure = tauri::test::get_ipc_response(
            &main,
            request(local_url, "check_companion_update", checked.clone()),
        )
        .unwrap_err();
        assert_eq!(
            failure["kind"], "disconnected",
            "the real check handler must be reached before session preflight fails"
        );
        let rolled_back = serde_json::json!({"sessionId":"not-connected","expectedPrevious":"1.0.0","progress":"__CHANNEL__:17"});
        for (command, body) in [
            ("install_companion", installer.clone()),
            ("install_companion_from_device", installer.clone()),
            ("rollback_companion", rolled_back.clone()),
        ] {
            let failure = tauri::test::get_ipc_response(&main, request(local_url, command, body))
                .unwrap_err();
            assert_eq!(
                failure["kind"], "disconnected",
                "the real installer handler must accept the Channel/body and reach session preflight: {command}"
            );
            assert!(
                failure.get("phase").is_some_and(serde_json::Value::is_null),
                "preflight rejection must carry the companion-only structured failure phase"
            );
        }
        let clipboard_read = serde_json::json!({"request":{"token":"00000000-0000-4000-8000-000000000001","kind":"text"}});
        let clipboard_cancel = serde_json::json!({"token":"00000000-0000-4000-8000-000000000001"});
        assert!(
            tauri::test::get_ipc_response(
                &main,
                request(
                    local_url,
                    "plugin:lazysh-clipboard|read",
                    clipboard_read.clone()
                )
            )
            .is_err(),
            "private plugin has no renderer read handler"
        );
        assert!(tauri::test::get_ipc_response(
            &main,
            request(local_url, "clipboard_cancel", clipboard_cancel.clone())
        )
        .is_ok());

        let settings = serde_json::json!({"sessionId":"not-connected"});
        let update = serde_json::json!({"sessionId":"not-connected","settings":{"expectedRevision":0,"transcriptDiscoveryEnabled":false,"recordedUsageEnabled":false,"deviceToolsEnabled":false}});
        let browser = serde_json::json!({"sessionId":"not-connected"});
        let browser_update = serde_json::json!({"sessionId":"not-connected","settings":{"expectedRevision":0,"hostBrowserEnabled":false}});
        for (command, body) in [
            ("get_companion_settings", settings.clone()),
            ("update_companion_settings", update.clone()),
            ("get_host_browser_settings", browser.clone()),
            ("update_host_browser_settings", browser_update.clone()),
            ("host_browser_clear_data", browser.clone()),
            ("host_browser_discover", browser.clone()),
        ] {
            let error = tauri::test::get_ipc_response(&main, request(local_url, command, body))
                .unwrap_err();
            assert_eq!(
                error["kind"], "disconnected",
                "the real settings handler must be reached before session admission fails"
            );
        }
        for (command, body) in [
            ("install_companion", installer.clone()),
            ("install_companion_from_device", installer.clone()),
            ("check_companion_update", checked.clone()),
            ("rollback_companion", rolled_back),
            ("get_companion_settings", settings),
            ("update_companion_settings", update),
            ("get_host_browser_settings", browser.clone()),
            ("update_host_browser_settings", browser_update),
            ("host_browser_clear_data", browser.clone()),
            ("host_browser_discover", browser),
            ("list_hosts", serde_json::json!({})),
            ("clipboard_read", clipboard_read),
            ("clipboard_cancel", clipboard_cancel),
            ("upload_cancel", cancel.clone()),
            ("upload_reserve", reserve),
            ("host_clipboard_copy", cancel.clone()),
        ] {
            assert!(tauri::test::get_ipc_response(
                &other,
                request(local_url, command, body.clone())
            )
            .is_err());
            for remote in ["https://example.com", "http://127.0.0.1:41234"] {
                assert!(tauri::test::get_ipc_response(
                    &main,
                    request(remote, command, body.clone())
                )
                .is_err());
            }
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    #[ignore = "requires local OpenSSH sshd; run explicitly for interoperability"]
    async fn openssh_sftp_and_command_interoperability() {
        openssh_interoperability(OpenSshCheck::Files).await;
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[tokio::test]
    #[ignore = "requires local OpenSSH sshd and official mosh-server; run explicitly for interoperability"]
    async fn openssh_mosh_bootstrap_and_control_interoperability() {
        openssh_interoperability(OpenSshCheck::Mosh).await;
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[tokio::test]
    #[ignore = "requires local OpenSSH sshd and official mosh-server; run explicitly for interoperability"]
    async fn openssh_and_mosh_deliver_checksummed_output_to_a_core() {
        openssh_interoperability(OpenSshCheck::CoreOutput).await;
    }

    #[cfg(target_os = "linux")]
    #[tokio::test]
    #[ignore = "requires OpenSSH and official ET_SERVER_BIN/ET_TERMINAL_BIN; run explicitly"]
    async fn openssh_et_bootstrap_and_control_interoperability() {
        openssh_interoperability(OpenSshCheck::Et).await;
    }

    #[cfg(target_os = "linux")]
    #[tokio::test]
    #[ignore = "requires OpenSSH and official ET_SERVER_BIN/ET_TERMINAL_BIN; run explicitly"]
    async fn openssh_et_delivers_checksummed_output_to_a_core() {
        openssh_interoperability(OpenSshCheck::EtCoreOutput).await;
    }

    #[cfg(target_os = "macos")]
    #[tokio::test]
    #[ignore = "writes only an explicitly owned CI Mac pasteboard over temporary OpenSSH"]
    async fn macos_host_clipboard_roundtrip() {
        assert_eq!(
            std::env::var("LAZYSH_TEST_OWNED_MAC_CLIPBOARD").as_deref(),
            Ok("1"),
            "Requires an explicitly owned disposable Mac clipboard, never a user's clipboard"
        );
        openssh_interoperability(OpenSshCheck::Clipboard).await;
    }

    #[cfg(unix)]
    #[tokio::test]
    #[ignore = "requires owned OpenSSH and a current-source companion binary with browser-watch"]
    async fn openssh_browser_watch_delivers_a_launcher_request_and_closes_with_the_channel() {
        openssh_interoperability(OpenSshCheck::BrowserWatch).await;
    }

    #[cfg(target_os = "linux")]
    #[tokio::test]
    #[ignore = "requires owned OpenSSH and a current-source release LAZYSH_TEST_AGENT_BIN with setup"]
    async fn openssh_host_setup_installs_the_shim_and_hooks_once_and_uninstall_restores_the_host() {
        openssh_interoperability(OpenSshCheck::HostSetup).await;
    }

    #[cfg(unix)]
    #[tokio::test]
    #[ignore = "requires owned OpenSSH and current-source LAZYSH_TEST_AGENT_BIN; run explicitly"]
    async fn openssh_recorded_images_preserve_bytes_and_default_off() {
        openssh_interoperability(OpenSshCheck::TranscriptImages).await;
    }

    #[cfg(unix)]
    #[tokio::test]
    #[ignore = "requires owned OpenSSH and a current-source companion binary with transcript-watch"]
    async fn openssh_transcript_watch_streams_appends_and_closes_with_the_channel() {
        openssh_interoperability(OpenSshCheck::TranscriptWatch).await;
    }

    #[cfg(unix)]
    #[tokio::test]
    #[ignore = "requires owned OpenSSH and LAZYSH_TEST_AGENT_BIN"]
    async fn openssh_acp_companion_round_trip_with_synthetic_provider() {
        openssh_interoperability(OpenSshCheck::Acp).await;
    }

    #[cfg(unix)]
    #[tokio::test]
    #[ignore = "requires owned OpenSSH, python3 and a current-source companion binary with browser-watch"]
    async fn openssh_sign_in_completes_through_the_tunnel_with_a_fake_provider_and_fake_clis() {
        openssh_interoperability(OpenSshCheck::SignIn).await;
    }

    #[cfg(unix)]
    #[tokio::test]
    #[ignore = "requires owned OpenSSH and a current-source companion binary with listeners"]
    async fn openssh_auth_listener_check_uses_the_companion_then_falls_back_to_ss() {
        openssh_interoperability(OpenSshCheck::AuthListeners).await;
    }

    #[cfg(unix)]
    #[tokio::test]
    #[ignore = "requires owned OpenSSH, a current-source companion binary with host-browser serve and Chrome or Chromium"]
    async fn openssh_host_browser_streams_a_real_page_and_closing_the_channel_ends_the_browser() {
        if let Some(reason) = host_browser_fixture::unavailable() {
            eprintln!("skipped: {reason}");
            return;
        }
        openssh_interoperability(OpenSshCheck::HostBrowser).await;
    }

    #[cfg(unix)]
    #[tokio::test]
    #[ignore = "requires owned OpenSSH, herdr on PATH and a current-source companion binary with herdr-events"]
    async fn openssh_herdr_events_report_a_blocked_and_a_finished_agent_within_a_bound() {
        openssh_interoperability(OpenSshCheck::HerdrEvents).await;
    }

    #[cfg(unix)]
    #[tokio::test]
    #[ignore = "requires owned OpenSSH and an explicit current-source release companion binary"]
    async fn openssh_companion_install_and_managed_path() {
        openssh_interoperability(OpenSshCheck::CompanionInstall).await;
    }

    #[cfg(unix)]
    #[tokio::test]
    #[ignore = "requires owned OpenSSH and an explicit current-source release companion binary"]
    async fn openssh_companion_install_refuses_an_unsupported_architecture() {
        openssh_interoperability(OpenSshCheck::CompanionUnsupportedArchitecture).await;
    }

    #[cfg(target_os = "linux")]
    #[tokio::test]
    #[ignore = "requires owned OpenSSH"]
    async fn openssh_managed_herdr_installs_and_removes_only_its_own_binary() {
        openssh_interoperability(OpenSshCheck::ManagedHerdr(false)).await;
    }

    #[cfg(target_os = "linux")]
    #[tokio::test]
    #[ignore = "requires owned OpenSSH and explicitly supplied stock and managed Herdr binaries"]
    async fn openssh_managed_herdr_keeps_owned_live_servers() {
        openssh_interoperability(OpenSshCheck::ManagedHerdr(true)).await;
    }

    #[cfg(target_os = "linux")]
    #[tokio::test]
    #[ignore = "requires owned OpenSSH and a current-source companion binary"]
    async fn openssh_agent_board_and_approvals_through_companion_hooks() {
        openssh_interoperability(OpenSshCheck::AgentBoard).await;
    }

    #[cfg(target_os = "linux")]
    #[tokio::test]
    #[ignore = "requires owned OpenSSH, a current-source companion binary and Zellij and Herdr on PATH"]
    async fn openssh_real_zellij_and_herdr_hooks_are_answered_from_the_client_by_exact_pane() {
        openssh_interoperability(OpenSshCheck::AgentMultiplexers).await;
    }

    #[cfg(target_os = "linux")]
    #[tokio::test]
    #[ignore = "requires owned OpenSSH, a current-source companion binary, tmux, Zellij, Herdr and rmux (LAZYSH_TEST_RMUX)"]
    async fn openssh_a_tap_focuses_the_exact_pane_of_a_hook_in_real_tmux_rmux_zellij_and_herdr_panes(
    ) {
        openssh_interoperability(OpenSshCheck::AgentPaneTap).await;
    }

    #[cfg(unix)]
    #[tokio::test]
    #[ignore = "requires owned OpenSSH and a current-source companion binary"]
    async fn openssh_account_usage_channel_cancellation_reaps_workers() {
        openssh_interoperability(OpenSshCheck::AccountUsage).await;
    }

    #[cfg(unix)]
    #[tokio::test]
    #[ignore = "requires owned OpenSSH; run explicitly for interoperability"]
    async fn openssh_attachments_default_to_private_unique_tmp_files() {
        openssh_interoperability(OpenSshCheck::TemporaryAttachments).await;
    }

    #[cfg(unix)]
    #[tokio::test]
    #[ignore = "requires owned OpenSSH; run explicitly for interoperability"]
    async fn openssh_client_environment_reaches_remote_shell() {
        openssh_interoperability(OpenSshCheck::ClientEnvironment).await;
    }

    #[cfg(unix)]
    #[tokio::test]
    #[ignore = "requires owned OpenSSH; run explicitly for interoperability"]
    async fn openssh_agent_terminal_runs_the_agent_in_its_folder() {
        openssh_interoperability(OpenSshCheck::AgentTerminal).await;
    }

    #[cfg(unix)]
    enum OpenSshCheck {
        Files,
        ClientEnvironment,
        AgentTerminal,
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        Mosh,
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        CoreOutput,
        #[cfg(target_os = "linux")]
        Et,
        #[cfg(target_os = "linux")]
        EtCoreOutput,
        #[cfg(target_os = "macos")]
        Clipboard,
        TranscriptImages,
        TranscriptWatch,
        Acp,
        SignIn,
        BrowserWatch,
        AuthListeners,
        HostBrowser,
        HerdrEvents,
        TemporaryAttachments,
        CompanionInstall,
        CompanionUnsupportedArchitecture,
        #[cfg(target_os = "linux")]
        ManagedHerdr(bool),
        #[cfg(target_os = "linux")]
        AgentBoard,
        #[cfg(target_os = "linux")]
        HostSetup,
        #[cfg(target_os = "linux")]
        AgentMultiplexers,
        #[cfg(target_os = "linux")]
        AgentPaneTap,
        AccountUsage,
    }

    #[cfg(unix)]
    fn openssh_tool_environment(
        directory: &std::path::Path,
        binary: PathBuf,
        name: &str,
    ) -> String {
        assert!(binary.is_absolute() && binary.is_file());
        let bin = directory.join("bin");
        fs::create_dir(&bin).unwrap();
        std::os::unix::fs::symlink(fs::canonicalize(binary).unwrap(), bin.join(name)).unwrap();
        // A private HOME must not trigger zsh's interactive first-user setup.
        fs::write(directory.join(".zshrc"), b"").unwrap();
        assert!(!bin.to_str().unwrap().chars().any(char::is_whitespace));
        format!(
            "SetEnv PATH={}:/usr/bin:/bin HOME={} ZDOTDIR={} BASH_ENV=/dev/null ENV=/dev/null\n",
            bin.display(),
            directory.display(),
            directory.display()
        )
    }

    /// Runs the check on a thread with a roomy stack: the debug poll frames of the check and its
    /// fixture alone (about 1.0 and 0.6 MiB for the agent board) fill the 2 MiB of a test thread.
    #[cfg(unix)]
    async fn openssh_interoperability(check: OpenSshCheck) {
        std::thread::Builder::new()
            .stack_size(16 << 20)
            .spawn(move || {
                tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                    .unwrap()
                    .block_on(openssh_check(check))
            })
            .unwrap()
            .join()
            .unwrap_or_else(|panic| std::panic::resume_unwind(panic));
    }

    #[cfg(unix)]
    async fn openssh_check(check: OpenSshCheck) {
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        let mosh = matches!(check, OpenSshCheck::Mosh | OpenSshCheck::CoreOutput);
        #[cfg(not(any(target_os = "linux", target_os = "macos")))]
        let mosh = false;
        #[cfg(target_os = "linux")]
        let et = matches!(check, OpenSshCheck::Et | OpenSshCheck::EtCoreOutput);
        #[cfg(not(target_os = "linux"))]
        let et = false;
        #[cfg(target_os = "macos")]
        let mac_clipboard = matches!(check, OpenSshCheck::Clipboard);
        #[cfg(not(target_os = "macos"))]
        let mac_clipboard = false;
        #[cfg(target_os = "macos")]
        use owned_sshd::Process;
        use tauri::Manager;
        let dir = tempfile::tempdir().unwrap();
        let environment = if mosh {
            let resolved = std::process::Command::new("sh")
                .args(["-c", "command -v mosh-server"])
                .output()
                .unwrap();
            assert!(resolved.status.success());
            let binary =
                fs::canonicalize(String::from_utf8(resolved.stdout).unwrap().trim()).unwrap();
            let version = std::process::Command::new(&binary)
                .arg("--version")
                .output()
                .unwrap();
            assert!(String::from_utf8_lossy(&version.stdout).contains("mosh 1.4.0"));
            openssh_tool_environment(dir.path(), binary, "mosh-server")
        } else if matches!(check, OpenSshCheck::Acp) {
            acp_fixture::environment(dir.path())
        } else if matches!(check, OpenSshCheck::ClientEnvironment) {
            client_environment_fixture::environment(dir.path())
        } else if matches!(check, OpenSshCheck::AgentTerminal) {
            agent_terminal_fixture::environment(dir.path())
        } else if matches!(check, OpenSshCheck::AccountUsage) {
            account_usage_fixture::environment(dir.path())
        } else if matches!(check, OpenSshCheck::HostBrowser) {
            host_browser_fixture::environment(dir.path())
        } else if matches!(
            check,
            OpenSshCheck::CompanionInstall | OpenSshCheck::CompanionUnsupportedArchitecture
        ) {
            companion_fixture::environment(dir.path())
        } else if matches!(check, OpenSshCheck::SignIn) {
            auth_signin_fixture::environment(dir.path())
        } else if matches!(check, OpenSshCheck::HerdrEvents) {
            herdr_events_fixture::environment(dir.path())
        } else if matches!(check, OpenSshCheck::BrowserWatch) {
            browser_watch_fixture::environment(dir.path())
        } else if matches!(
            check,
            OpenSshCheck::TranscriptImages
                | OpenSshCheck::TranscriptWatch
                | OpenSshCheck::AuthListeners
        ) {
            transcript_image_fixture::companion_path(dir.path())
        } else {
            String::new()
        };
        #[cfg(target_os = "linux")]
        let environment = if matches!(check, OpenSshCheck::AgentPaneTap) {
            agent_pane_tap_fixture::environment(dir.path())
        } else if matches!(
            check,
            OpenSshCheck::AgentBoard | OpenSshCheck::AgentMultiplexers
        ) {
            agent_board_fixture::environment(dir.path())
        } else if matches!(check, OpenSshCheck::HostSetup) {
            host_setup_fixture::environment(dir.path())
        } else if matches!(check, OpenSshCheck::ManagedHerdr(_)) {
            companion_fixture::environment(dir.path())
        } else {
            environment
        };
        let key = ed25519_key();
        let user_key = ed25519_key();
        let authorized = dir.path().join("authorized_keys");
        fs::write(&authorized, user_key.public_key().to_openssh().unwrap()).unwrap();
        let port = owned_sshd::free_port();
        let settings = format!(
            "AuthorizedKeysFile {}\nSubsystem sftp internal-sftp -d {}\n{environment}",
            authorized.display(),
            dir.path().display()
        );
        let _sshd = owned_sshd::OwnedSshd::start(dir.path(), port, &key, &settings, &[]).await;
        let state = AppState::new(dir.path().join("config")).unwrap();
        let host = test_support::owned_host("openssh", "OpenSSH fixture", port, &key);
        state.config().unwrap().hosts.push(host.clone());
        let app = tauri::test::mock_app();
        app.manage(state);
        app.manage(crate::local::LocalState::default());
        async fn manual_session(
            state: &AppState,
            host: &Host,
            key: &russh::keys::PrivateKey,
        ) -> Connected {
            start_session(
                state,
                host.id.clone(),
                None,
                Some(key.to_openssh(Default::default()).unwrap().to_string()),
                None,
                80,
                24,
                Channel::new(|_| Ok(())),
            )
            .await
            .unwrap()
        }
        let connected = manual_session(&app.state(), &host, &user_key).await;
        let id = connected.session_id;
        if matches!(check, OpenSshCheck::ClientEnvironment) {
            client_environment_fixture::verify(&app.state(), &host, &user_key).await;
            return;
        }
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        if matches!(check, OpenSshCheck::CoreOutput) {
            core_output_fixture::verify(&app, &id).await;
            return;
        }
        if matches!(check, OpenSshCheck::AgentTerminal) {
            agent_terminal_fixture::verify(&app, &id, dir.path()).await;
            return;
        }
        if matches!(check, OpenSshCheck::AccountUsage) {
            account_usage_fixture::verify(&app, &id, dir.path()).await;
            return;
        }
        if matches!(check, OpenSshCheck::CompanionInstall) {
            companion_fixture::verify(&app, &id, dir.path()).await;
            return;
        }
        if matches!(check, OpenSshCheck::CompanionUnsupportedArchitecture) {
            companion_fixture::unsupported_architecture(&app, &id, dir.path()).await;
            return;
        }
        #[cfg(target_os = "linux")]
        if matches!(check, OpenSshCheck::AgentBoard) {
            agent_board_fixture::verify(&app, &id, dir.path()).await;
            return;
        }
        #[cfg(target_os = "linux")]
        if matches!(check, OpenSshCheck::HostSetup) {
            app.manage(crate::browser_watch::BrowserWatches::default());
            Box::pin(host_setup_fixture::verify(&app, &id, dir.path())).await;
            return;
        }
        if matches!(check, OpenSshCheck::SignIn) {
            Box::pin(auth_signin_fixture::verify(
                &app,
                &host,
                &user_key,
                dir.path(),
            ))
            .await;
            return;
        }
        if matches!(check, OpenSshCheck::AuthListeners) {
            // Boxed: awaiting it inline grows this function's debug frame past a test thread's stack.
            Box::pin(auth_listeners_fixture::verify(&app, &id, dir.path())).await;
            return;
        }
        #[cfg(target_os = "linux")]
        if let OpenSshCheck::ManagedHerdr(live) = check {
            Box::pin(managed_herdr_fixture::verify(&app, &id, dir.path(), live)).await;
            return;
        }
        #[cfg(target_os = "linux")]
        if matches!(check, OpenSshCheck::AgentMultiplexers) {
            Box::pin(agent_board_multiplexer_fixture::verify(
                &app,
                &id,
                dir.path(),
            ))
            .await;
            return;
        }
        #[cfg(target_os = "linux")]
        if matches!(check, OpenSshCheck::AgentPaneTap) {
            Box::pin(agent_pane_tap_fixture::verify(&app, &id, dir.path())).await;
            return;
        }
        if matches!(check, OpenSshCheck::TranscriptImages) {
            transcript_image_fixture::verify(&app, &id, dir.path()).await;
            return;
        }
        if matches!(check, OpenSshCheck::Acp) {
            app.manage(crate::acp_sessions::AcpSessions::default());
            Box::pin(acp_fixture::verify(&app, &id, dir.path())).await;
            return;
        }
        if matches!(check, OpenSshCheck::TranscriptWatch) {
            app.manage(crate::transcript_watch::TranscriptWatches::default());
            transcript_watch_fixture::verify(&app, &id, dir.path()).await;
            return;
        }
        if matches!(check, OpenSshCheck::HostBrowser) {
            app.manage(crate::host_browser::HostBrowsers::default());
            // Boxed: its future would otherwise inflate this check's, and overflow a debug test thread's stack.
            Box::pin(host_browser_fixture::verify(&app, &id, dir.path())).await;
            return;
        }
        if matches!(check, OpenSshCheck::HerdrEvents) {
            app.manage(crate::transcript_watch::TranscriptWatches::default());
            herdr_events_fixture::verify(&app, &id, dir.path()).await;
            return;
        }
        if matches!(check, OpenSshCheck::BrowserWatch) {
            app.manage(crate::browser_watch::BrowserWatches::default());
            browser_watch_fixture::verify(&app, &id, dir.path()).await;

            return;
        }
        if matches!(check, OpenSshCheck::TemporaryAttachments) {
            temporary_attachment_fixture::verify(&app, &id, dir.path()).await;
            return;
        }
        #[cfg(target_os = "linux")]
        if matches!(check, OpenSshCheck::EtCoreOutput) {
            core_output_fixture::verify_et(&app, &id, dir.path()).await;
            return;
        }
        #[cfg(target_os = "linux")]
        if et {
            let forwarding_host = Host {
                forward_agent: true,
                ..host.clone()
            };
            let handle = key_handle(&app.state(), &forwarding_host, &user_key).await;
            let (channel, initial) = open_terminal(&handle, 80, 24, None).await.unwrap();
            let forwarding = spawn_terminal(
                &app.state(),
                AccessState::disabled().lease(None).unwrap(),
                handle,
                channel,
                initial,
                Channel::new(|_| Ok(())),
            )
            .await
            .unwrap();
            let error = crate::et::connect_et_inner(
                None,
                access_lease(),
                app.state(),
                forwarding.session_id.clone(),
                Default::default(),
                80,
                24,
                Channel::new(|_| Ok(())),
            )
            .await
            .err()
            .unwrap()
            .into_inner()
            .unwrap();
            assert_eq!(error.kind, "et_agent_forwarding");
            disconnect(app.state(), forwarding.session_id)
                .await
                .unwrap();
            crate::et::tests::openssh_interoperability(&app, id, dir.path()).await;
            return;
        }
        #[cfg(not(target_os = "linux"))]
        let _ = et;
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        if mosh {
            assert_eq!(
                exec(
                    &app.state::<AppState>().session(&id).await.unwrap(),
                    &access_lease(),
                    "command -v mosh-server".into(),
                )
                .await
                .unwrap()
                .trim(),
                dir.path().join("bin/mosh-server").to_str().unwrap(),
                "remote bootstrap must resolve the fixture's verified Mosh server"
            );
            let udp = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
            let udp_port = udp.local_addr().unwrap().port();
            drop(udp);
            let options =
                serde_json::from_value(serde_json::json!({"portMin":udp_port,"portMax":udp_port}))
                    .unwrap();
            let (events, mut rx) = json_events();
            let connected = connect_mosh_inner(
                access_lease(),
                app.state(),
                id.clone(),
                options,
                None,
                80,
                24,
                events,
                None,
            )
            .await
            .unwrap()
            .into_inner()
            .unwrap();
            let mosh_id = connected.session_id;
            let native_session = app.state::<AppState>().session(&mosh_id).await.unwrap();
            assert!((native_session.validate_size)(512, 256).is_err());
            async fn marker(
                rx: &mut mpsc::UnboundedReceiver<serde_json::Value>,
                session: &Session,
                expected: &str,
            ) {
                timeout(Duration::from_secs(8), async {
                    let mut output = Vec::new();
                    loop {
                        let event = rx.recv().await.unwrap();
                        assert_ne!(event["type"], "closed", "{event}");
                        if let Some(data) = event["data"].as_array() {
                            output.extend(data.iter().map(|value| value.as_u64().unwrap() as u8));
                            assert!(output.len() <= 1024 * 1024);
                            acknowledge(session, data.len() as u32).unwrap();
                        }
                        if String::from_utf8_lossy(&output).contains(expected) {
                            break;
                        }
                    }
                })
                .await
                .unwrap();
            }
            disconnect(app.state(), id).await.unwrap();
            write_stdin(
                access_lease(),
                app.state(),
                mosh_id.clone(),
                String::new(),
                None,
            )
            .await
            .unwrap()
            .into_inner()
            .unwrap();
            write_stdin(
                access_lease(),
                app.state(),
                mosh_id.clone(),
                String::new(),
                Some(vec!["printf 'MOSH_%s_READY\\n' '世界'".into(), "\r".into()]),
            )
            .await
            .unwrap()
            .into_inner()
            .unwrap();
            marker(&mut rx, &native_session, "MOSH_世界_READY").await;
            resize(access_lease(), app.state(), mosh_id.clone(), 120, 40)
                .await
                .unwrap()
                .into_inner()
                .unwrap();
            write_stdin(
                access_lease(),
                app.state(),
                mosh_id.clone(),
                "set -- $(stty size); printf 'MOSH_SIZE_%s_%s\\n' \"$1\" \"$2\"\r".into(),
                None,
            )
            .await
            .unwrap()
            .into_inner()
            .unwrap();
            marker(&mut rx, &native_session, "MOSH_SIZE_40_120").await;
            // The pty proof names the terminal of this session's own shell, below its `mosh-server`.
            #[cfg(target_os = "linux")]
            {
                let file = dir.path().join("mosh-tty.txt");
                write_stdin(
                    access_lease(),
                    app.state(),
                    mosh_id.clone(),
                    format!("tty > '{}'; printf 'MOSH_%s\\n' TTY\r", file.display()),
                    None,
                )
                .await
                .unwrap()
                .into_inner()
                .unwrap();
                marker(&mut rx, &native_session, "MOSH_TTY").await;
                let terminal = crate::pty_foreground::session_terminal(
                    &crate::host::Host::Remote(native_session.clone()),
                    &Default::default(),
                    &mosh_id,
                    &access_lease(),
                )
                .await
                .unwrap()
                .expect("a Mosh session names its terminal");
                assert_eq!(
                    std::fs::read_to_string(file).unwrap().trim(),
                    format!("/dev/{terminal}")
                );
            }
            let file = dir
                .path()
                .join("mosh-control.txt")
                .to_string_lossy()
                .into_owned();
            upload_file(
                access_lease(),
                app.state(),
                app.state(),
                mosh_id.clone(),
                file.clone(),
                b"SSH control remains alive".to_vec(),
            )
            .await
            .unwrap()
            .into_inner()
            .unwrap();
            assert_eq!(
                read_file(
                    access_lease(),
                    app.state(),
                    app.state(),
                    mosh_id.clone(),
                    file
                )
                .await
                .unwrap()
                .into_inner()
                .unwrap(),
                "SSH control remains alive"
            );
            let screenshot = vec![0xa5; 462_702];
            let uploaded = upload_file(
                access_lease(),
                app.state(),
                app.state(),
                mosh_id.clone(),
                "./Screenshot.jpg".into(),
                screenshot.clone(),
            )
            .await
            .unwrap()
            .into_inner()
            .unwrap();
            assert_eq!(fs::read(uploaded.path).unwrap(), screenshot);
            // A sign-in tunnel rides the same retained SSH control connection.
            auth_tunnel_fixture::verify_mosh(&app, &mosh_id, auth_tunnel_fixture::MoshStage::Live)
                .await;
            native_session
                .handle
                .disconnect(
                    russh::Disconnect::ByApplication,
                    "owned side-channel closure",
                    "",
                )
                .await
                .unwrap();
            timeout(Duration::from_secs(2), async {
                while !native_session.handle.is_closed() {
                    tokio::task::yield_now().await;
                }
            })
            .await
            .unwrap();
            auth_tunnel_fixture::verify_mosh(
                &app,
                &mosh_id,
                auth_tunnel_fixture::MoshStage::Closed,
            )
            .await;
            write_stdin(
                access_lease(),
                app.state(),
                mosh_id.clone(),
                "printf 'MOSH_%s_ALIVE\\n' 'SIDECHANNEL'\r".into(),
                None,
            )
            .await
            .unwrap()
            .into_inner()
            .unwrap();
            marker(&mut rx, &native_session, "MOSH_SIDECHANNEL_ALIVE").await;
            let error = upload_file(
                access_lease(),
                app.state(),
                app.state(),
                mosh_id.clone(),
                "./Screenshot-after-close.jpg".into(),
                screenshot.clone(),
            )
            .await
            .unwrap_err()
            .into_inner()
            .unwrap();
            assert_eq!(error.kind(), "ssh_control_closed");
            assert!(error.message.contains("Connections"));
            assert!(error.message.contains("partial new file"));
            assert!(!dir.path().join("Screenshot-after-close.jpg").exists());
            let recovered = manual_session(&app.state(), &host, &user_key).await;
            let recovered_session = app
                .state::<AppState>()
                .session(&recovered.session_id)
                .await
                .unwrap();
            assert!(!Arc::ptr_eq(
                &native_session.handle,
                &recovered_session.handle
            ));
            let recovered_file = upload_file(
                access_lease(),
                app.state(),
                app.state(),
                recovered.session_id.clone(),
                "./Screenshot-after-close.jpg".into(),
                screenshot.clone(),
            )
            .await
            .unwrap()
            .into_inner()
            .unwrap();
            assert_eq!(fs::read(recovered_file.path).unwrap(), screenshot);
            disconnect(app.state(), recovered.session_id).await.unwrap();
            write_stdin(
                access_lease(),
                app.state(),
                mosh_id.clone(),
                "printf 'MOSH_%s_RECOVERED\\n' 'SIDECHANNEL'\r".into(),
                None,
            )
            .await
            .unwrap()
            .into_inner()
            .unwrap();
            marker(&mut rx, &native_session, "MOSH_SIDECHANNEL_RECOVERED").await;
            async fn manual_control(
                state: &AppState,
                host: &Host,
                key: &russh::keys::PrivateKey,
            ) -> Result<AuthenticatedConnection> {
                let guard = state.credential_guard(&host.id).await;
                let current = state.host(&host.id)?;
                file_control::same_host(host, &current)?;
                let handle = key_handle(state, &current, key).await;
                Ok(AuthenticatedConnection {
                    host: current,
                    _guard: guard,
                    credentials: crate::vault::Credentials {
                        password: None,
                        private_key: None,
                        passphrase: None,
                    },
                    handle,
                })
            }
            let operations = tauri_plugin_lazysh_vault::CredentialOperations::default();
            let operation = operations.begin();
            let state = app.state::<AppState>();
            let old_control = native_session
                .file_control
                .as_ref()
                .unwrap()
                .current()
                .unwrap();
            // Immutable identity is checked before any authentication callback.
            state.config().unwrap().hosts[0].fingerprint = Some("SHA256:changed-by-import".into());
            let mismatch = file_control::restore_for(
                file_control::Purpose::Files,
                &state,
                &mosh_id,
                &native_session,
                &access_lease(),
                &operation,
                |_, _| async { panic!("must reject changed host before authentication") },
            )
            .await
            .unwrap_err();
            assert_eq!(mismatch.kind(), "ssh_control_host_changed");
            state.config().unwrap().hosts[0] = host.clone();
            // A pin change that bypasses credential_guard during auth cannot commit.
            let rejected = StdMutex::new(None);
            let late = file_control::restore_for(
                file_control::Purpose::Files,
                &state,
                &mosh_id,
                &native_session,
                &access_lease(),
                &operation,
                |original, _permit| {
                    let state = &state;
                    let key = &user_key;
                    let rejected = &rejected;
                    async move {
                        let auth = manual_control(state, &original, key).await?;
                        *rejected.lock().unwrap() = Some(auth.handle.clone());
                        state.config().unwrap().hosts[0].fingerprint =
                            Some("SHA256:late-import".into());
                        Ok(auth)
                    }
                },
            )
            .await
            .unwrap_err();
            assert_eq!(late.kind(), "ssh_control_host_changed");
            state.config().unwrap().hosts[0] = host.clone();
            let rejected = rejected.lock().unwrap().take().unwrap();
            timeout(Duration::from_secs(2), async {
                while !rejected.is_closed() {
                    tokio::task::yield_now().await;
                }
            })
            .await
            .unwrap();
            assert!(Arc::ptr_eq(
                &old_control,
                &native_session
                    .file_control
                    .as_ref()
                    .unwrap()
                    .current()
                    .unwrap()
            ));
            let sessions_before = state.sessions.lock().await.len();
            // Upload-only recovery must not silently grant remote-command authority.
            // Exercise the real closed-command-to-quota boundary without a provider read.
            app.manage(crate::account_usage::UsageState::default());
            let quota = crate::account_usage::account_usage(
                access_lease(),
                app.state(),
                app.state(),
                app.state(),
                mosh_id.clone(),
            )
            .await
            .unwrap()
            .into_inner()
            .unwrap();
            assert_eq!(quota.state, "disconnected");
            assert_eq!(
                exec_for_access(
                    &native_session,
                    "printf command-control".into(),
                    &access_lease()
                )
                .await
                .unwrap_err()
                .kind(),
                "ssh_host_tools_closed"
            );
            let authenticate_control =
                |original: Host, _permit: Arc<tokio::sync::OwnedSemaphorePermit>| {
                    let state = &state;
                    let key = &user_key;
                    async move { manual_control(state, &original, key).await }
                };
            let restored = file_control::restore_for(
                file_control::Purpose::Files,
                &state,
                &mosh_id,
                &native_session,
                &access_lease(),
                &operation,
                authenticate_control,
            )
            .await
            .unwrap();
            assert_eq!(restored.status, "restored");
            assert_eq!(
                state.sessions.lock().await.len(),
                sessions_before,
                "auth-only restore never creates a terminal"
            );
            assert!(Arc::ptr_eq(
                &native_session,
                &state.session(&mosh_id).await.unwrap()
            ));
            assert!(
                native_session.handle.is_closed(),
                "immutable terminal bootstrap handle stays unchanged"
            );
            let restored_control = native_session
                .file_control
                .as_ref()
                .unwrap()
                .current()
                .unwrap();
            assert!(!Arc::ptr_eq(&old_control, &restored_control));
            let payload = vec![0xa5; 462_702];
            let uploaded = upload_file(
                access_lease(),
                app.state(),
                app.state(),
                mosh_id.clone(),
                "./Screenshot-restored.jpg".into(),
                payload.clone(),
            )
            .await
            .unwrap()
            .into_inner()
            .unwrap();
            assert_eq!(fs::read(uploaded.path).unwrap(), payload);
            assert_eq!(
                exec_for_access(
                    &native_session,
                    "printf command-control".into(),
                    &access_lease()
                )
                .await
                .unwrap_err()
                .kind(),
                "ssh_host_tools_closed"
            );
            assert!(native_session.handle.is_closed());
            assert!(!restored_control.is_closed());
            // The flow follows the restored control connection, not the closed bootstrap one.
            auth_tunnel_fixture::verify_mosh(
                &app,
                &mosh_id,
                auth_tunnel_fixture::MoshStage::Restored,
            )
            .await;

            file_control::restore_for(
                file_control::Purpose::Commands,
                &state,
                &mosh_id,
                &native_session,
                &access_lease(),
                &operation,
                authenticate_control,
            )
            .await
            .unwrap();
            assert_eq!(
                exec_for_access(
                    &native_session,
                    "printf command-control".into(),
                    &access_lease()
                )
                .await
                .unwrap(),
                "command-control"
            );
            let commands = native_session
                .file_control
                .as_ref()
                .unwrap()
                .command_handle()
                .unwrap();
            assert!(!commands.is_closed());
            assert!(!Arc::ptr_eq(&commands, &restored_control));
            assert!(Arc::ptr_eq(
                &restored_control,
                &native_session
                    .file_control
                    .as_ref()
                    .unwrap()
                    .current()
                    .unwrap()
            ));
            assert_eq!(state.sessions.lock().await.len(), sessions_before);
            assert!(upload_file(
                access_lease(),
                app.state(),
                app.state(),
                mosh_id.clone(),
                "./Screenshot.jpg".into(),
                vec![0; 4]
            )
            .await
            .is_err());
            assert_eq!(
                fs::read(dir.path().join("Screenshot.jpg")).unwrap(),
                payload,
                "restore cannot permit overwrite"
            );
            write_stdin(
                access_lease(),
                app.state(),
                mosh_id.clone(),
                "printf 'MOSH_%s_RESTORED\\n' 'SAME_TAB'\r".into(),
                None,
            )
            .await
            .unwrap()
            .into_inner()
            .unwrap();
            marker(&mut rx, &native_session, "MOSH_SAME_TAB_RESTORED").await;

            assert!(
                resize(access_lease(), app.state(), mosh_id.clone(), 512, 256)
                    .await
                    .is_err()
            );
            disconnect(app.state(), mosh_id.clone()).await.unwrap();
            timeout(Duration::from_secs(2), async {
                while !restored_control.is_closed() || !commands.is_closed() {
                    tokio::task::yield_now().await;
                }
            })
            .await
            .unwrap();
            timeout(Duration::from_secs(4), async {
                loop {
                    if rx.recv().await.unwrap()["type"] == "closed" {
                        break;
                    }
                }
            })
            .await
            .unwrap();
            assert!(app.state::<AppState>().session(&mosh_id).await.is_err());
            return;
        }
        #[cfg(not(any(target_os = "linux", target_os = "macos")))]
        let _ = mosh;
        let session = app.state::<AppState>().session(&id).await.unwrap();
        assert_eq!(
            exec(
                &session,
                &access_lease(),
                "if [ -z \"${SSH_AUTH_SOCK-}\" ]; then printf forwarding-disabled; else exit 1; fi"
                    .into()
            )
            .await
            .unwrap(),
            "forwarding-disabled"
        );
        let forwarding_host = Host {
            forward_agent: true,
            ..host.clone()
        };
        let forwarding_handle = key_handle(&app.state(), &forwarding_host, &user_key).await;
        let (forwarding_status, forwarded_output) = owned_sshd::terminal_command(
            &forwarding_handle,
            format!(
                "ssh-add -L && ssh-add -T {}",
                quote(&authorized.to_string_lossy())
            ),
        )
        .await;
        assert_eq!(forwarding_status, Some(0), "{forwarded_output}");
        assert!(forwarded_output.contains(user_key.public_key().to_openssh().unwrap().trim()));
        forwarding_handle
            .disconnect(
                russh::Disconnect::ByApplication,
                "forwarding test complete",
                "en",
            )
            .await
            .unwrap();
        let agent_directory = dir.path().join("agent-workspace");
        fs::create_dir(&agent_directory).unwrap();
        for relative_name in ["relative image' 世界.txt", "literal\\filename.txt"] {
            let relative_upload = upload_file(
                access_lease(),
                app.state(),
                app.state(),
                id.clone(),
                format!("./{relative_name}"),
                b"relative fixture".to_vec(),
            )
            .await
            .unwrap()
            .into_inner()
            .unwrap();
            let expected_destination = fs::canonicalize(dir.path().join(relative_name))
                .unwrap()
                .to_string_lossy()
                .into_owned();
            assert_eq!(
                fs::read(&expected_destination).unwrap(),
                b"relative fixture"
            );
            assert!(!agent_directory.join(relative_name).exists());
            let destination = serde_json::to_value(relative_upload).unwrap();
            assert_eq!(
                destination["path"], expected_destination,
                "upload result must identify the SFTP destination independently of agent CWD"
            );
            let command = format!(
                "cd {} && cat -- {}",
                quote(&agent_directory.to_string_lossy()),
                quote(destination["path"].as_str().unwrap())
            );
            assert_eq!(
                exec_for_access(
                    &app.state::<AppState>().session(&id).await.unwrap(),
                    command,
                    &access_lease()
                )
                .await
                .unwrap(),
                "relative fixture"
            );
        }
        if mac_clipboard {
            #[cfg(not(target_os = "macos"))]
            panic!("system Mac clipboard acceptance requires macOS");
            #[cfg(target_os = "macos")]
            {
                use std::io::Read;
                let destination = dir
                    .path()
                    .join("--clipboard 世界'$(literal).txt")
                    .to_string_lossy()
                    .into_owned();
                let data = b"owned Mac clipboard fixture".to_vec();
                let reserved = crate::attachment_upload::upload_reserve(
                    access_lease(),
                    app.state(),
                    app.state(),
                    id.clone(),
                    data.len(),
                )
                .await
                .unwrap()
                .into_inner()
                .unwrap();
                let uploaded = crate::attachment_upload::upload_file(
                    access_lease(),
                    app.state(),
                    app.state(),
                    id.clone(),
                    reserved.upload_id.clone(),
                    destination,
                    data,
                    None,
                )
                .await
                .unwrap()
                .into_inner()
                .unwrap();
                crate::host_clipboard::host_clipboard_copy(
                    access_lease(),
                    app.state(),
                    id.clone(),
                    reserved.upload_id,
                )
                .await
                .unwrap()
                .into_inner()
                .unwrap();
                // The opt-in test above is CI-owned only. Read back only our own
                // synthetic value, never print unexpected clipboard contents.
                let mut readback = Process(
                    std::process::Command::new("/usr/bin/pbpaste")
                        .env("LC_CTYPE", "UTF-8")
                        .stdout(std::process::Stdio::piped())
                        .stderr(std::process::Stdio::null())
                        .spawn()
                        .unwrap(),
                );
                let stdout = readback.0.stdout.take().unwrap();
                let bytes = std::thread::spawn(move || {
                    let mut bytes = Vec::new();
                    stdout.take(4097).read_to_end(&mut bytes).unwrap();
                    bytes
                });
                timeout(Duration::from_secs(5), async {
                    loop {
                        if let Some(status) = readback.0.try_wait().unwrap() {
                            assert!(
                                status.success(),
                                "owned Mac clipboard readback did not succeed"
                            );
                            break;
                        }
                        tokio::time::sleep(Duration::from_millis(20)).await;
                    }
                })
                .await
                .expect("owned Mac clipboard readback deadline");
                let bytes = bytes.join().unwrap();
                assert!(
                    bytes == uploaded.path.as_bytes(),
                    "owned Mac clipboard must contain exact raw canonical path (observed {} bytes)",
                    bytes.len()
                );
                assert_eq!(
                    fs::read(&uploaded.path).unwrap(),
                    b"owned Mac clipboard fixture"
                );
            }
        }
        // `internal-sftp -d` starts in the fixture directory: home is what SFTP canonicalizes.
        assert_eq!(
            fs::canonicalize(
                host_home(access_lease(), app.state(), app.state(), id.clone())
                    .await
                    .unwrap()
                    .into_inner()
                    .unwrap()
            )
            .unwrap(),
            fs::canonicalize(dir.path()).unwrap()
        );
        let upload = dir
            .path()
            .join("new file' safe.txt")
            .to_string_lossy()
            .into_owned();
        upload_file(
            access_lease(),
            app.state(),
            app.state(),
            id.clone(),
            upload.clone(),
            "hello 世界".as_bytes().to_vec(),
        )
        .await
        .unwrap()
        .into_inner()
        .unwrap();
        assert_eq!(
            read_file(
                access_lease(),
                app.state(),
                app.state(),
                id.clone(),
                upload.clone()
            )
            .await
            .unwrap()
            .into_inner()
            .unwrap(),
            "hello 世界"
        );
        assert!(upload_file(
            access_lease(),
            app.state(),
            app.state(),
            id.clone(),
            upload.clone(),
            b"replacement".to_vec()
        )
        .await
        .is_err());
        assert_eq!(fs::read(&upload).unwrap(), "hello 世界".as_bytes());
        let entries = list_directory(
            access_lease(),
            app.state(),
            app.state(),
            id.clone(),
            dir.path().to_string_lossy().into_owned(),
        )
        .await
        .unwrap()
        .into_inner()
        .unwrap();
        assert!(entries
            .iter()
            .any(|e| e.name == "new file' safe.txt" && !e.is_dir && e.size == 12));
        let large = dir.path().join("large");
        fs::write(&large, vec![0u8; FILE_LIMIT as usize + 1]).unwrap();
        assert_eq!(
            read_file(
                access_lease(),
                app.state(),
                app.state(),
                id.clone(),
                large.to_string_lossy().into_owned()
            )
            .await
            .err()
            .unwrap()
            .into_inner()
            .unwrap()
            .kind,
            "file_too_large"
        );
        let binary = dir.path().join("binary");
        fs::write(&binary, [0xffu8, 0xfe]).unwrap();
        assert_eq!(
            read_file(
                access_lease(),
                app.state(),
                app.state(),
                id.clone(),
                binary.to_string_lossy().into_owned()
            )
            .await
            .err()
            .unwrap()
            .into_inner()
            .unwrap()
            .kind,
            "binary_file"
        );
        let crowded = dir.path().join("crowded");
        fs::create_dir(&crowded).unwrap();
        for i in 0..10001 {
            fs::write(crowded.join(i.to_string()), b"").unwrap();
        }
        assert_eq!(
            list_directory(
                access_lease(),
                app.state(),
                app.state(),
                id.clone(),
                crowded.to_string_lossy().into_owned()
            )
            .await
            .err()
            .unwrap()
            .into_inner()
            .unwrap()
            .kind,
            "directory_too_large"
        );
        let rejected = dir.path().join("rejected-upload");
        assert_eq!(
            upload_file(
                access_lease(),
                app.state(),
                app.state(),
                id.clone(),
                rejected.to_string_lossy().into_owned(),
                vec![0; UPLOAD_LIMIT + 1]
            )
            .await
            .err()
            .unwrap()
            .into_inner()
            .unwrap()
            .kind,
            "file_too_large"
        );
        assert!(!rejected.exists());
        let repo = dir.path().join("repo '$(echo no)");
        fs::create_dir(&repo).unwrap();
        assert!(std::process::Command::new("git")
            .arg("init")
            .arg(&repo)
            .output()
            .unwrap()
            .status
            .success());
        fs::write(repo.join("file.txt"), "before\n").unwrap();
        assert!(std::process::Command::new("git")
            .args(["-C", repo.to_str().unwrap(), "add", "file.txt"])
            .status()
            .unwrap()
            .success());
        fs::write(repo.join("file.txt"), "after\n").unwrap();
        let diff = get_diff(
            access_lease(),
            app.state(),
            app.state(),
            id.clone(),
            repo.to_string_lossy().into_owned(),
            false,
        )
        .await
        .unwrap()
        .into_inner()
        .unwrap();
        assert!(diff.contains("-before"));
        assert!(diff.contains("+after"));
        let staged = get_diff(
            access_lease(),
            app.state(),
            app.state(),
            id.clone(),
            repo.to_string_lossy().into_owned(),
            true,
        )
        .await
        .unwrap()
        .into_inner()
        .unwrap();
        assert!(staged.contains("+before"));
        repository_review_fixture::verify(&app, &id, &repo).await;
        file_download_fixture::verify(&app, &id, dir.path()).await;
        repository_review_fixture::verify_discovery(&app, &id).await;
        app.manage(crate::previews::PreviewState::default());
        let http = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let http_port = http.local_addr().unwrap().port();
        let request = b"GET / HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n";
        let response = b"HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n\r\n";
        let websocket = [0x81, 0x82, 0, 1, 2, 3, b'H', b'i' ^ 1];
        let web_server = tokio::spawn(async move {
            let (mut socket, _) = http.accept().await.unwrap();
            let mut received = vec![0; request.len()];
            socket.read_exact(&mut received).await.unwrap();
            assert_eq!(received, request);
            socket.write_all(response).await.unwrap();
            let mut frame = [0; 8];
            socket.read_exact(&mut frame).await.unwrap();
            assert_eq!(frame, websocket);
            socket.write_all(&[0x81, 2, b'H', b'i']).await.unwrap();
        });
        let preview = crate::previews::start_preview(
            access_lease(),
            app.state(),
            app.state(),
            app.state(),
            id.clone(),
            http_port,
            None,
            None,
        )
        .await
        .unwrap()
        .into_inner()
        .unwrap();
        let preview = serde_json::to_value(preview).unwrap();
        let local_port = preview["localPort"].as_u64().unwrap() as u16;
        assert_ne!(
            local_port, http_port,
            "occupied port must fall back to an unused port"
        );
        let mut browser = tokio::net::TcpStream::connect(("127.0.0.1", local_port))
            .await
            .unwrap();
        browser.write_all(request).await.unwrap();
        let mut received = vec![0; response.len()];
        timeout(Duration::from_secs(3), browser.read_exact(&mut received))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(received, response);
        browser.write_all(&websocket).await.unwrap();
        let mut frame = [0; 4];
        timeout(Duration::from_secs(3), browser.read_exact(&mut frame))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(frame, [0x81, 2, b'H', b'i']);
        web_server.await.unwrap();
        resize(access_lease(), app.state(), id.clone(), 110, 35)
            .await
            .unwrap()
            .into_inner()
            .unwrap();
        write_stdin(
            access_lease(),
            app.state(),
            id.clone(),
            "printf lazysh-interoperability\\n\r".into(),
            None,
        )
        .await
        .unwrap()
        .into_inner()
        .unwrap();
        disconnect(app.state(), id).await.unwrap();
        timeout(Duration::from_secs(2), async {
            while tokio::net::TcpStream::connect(("127.0.0.1", local_port))
                .await
                .is_ok()
            {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
    }
    #[tokio::test(start_paused = true)]
    async fn background_terminal_delivery_pauses_deadline_and_resumes_without_dropped_indices() {
        for (protected, delayed_resume, direct_lock) in [
            (true, false, false),
            (false, false, false),
            (false, true, false),
            (true, false, true),
        ] {
            let access = if protected {
                unlocked_access()
            } else {
                AccessState::disabled()
            };
            let credits = Semaphore::new(0);
            let inflight = StdMutex::new(0);
            let (cancel, mut cancellation) = watch::channel(false);
            let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
            let events = counting_events(&calls);
            let delivery = deliver_output(
                &access,
                &credits,
                &inflight,
                &mut cancellation,
                &events,
                b"abc",
                None,
            );
            tokio::pin!(delivery);
            assert_pending(delivery.as_mut()).await;
            if direct_lock {
                access.lock().unwrap();
            } else {
                access.background().unwrap();
            }
            if !delayed_resume {
                assert_pending(delivery.as_mut()).await;
            }
            tokio::time::advance(OP_TIMEOUT * 2).await;
            if delayed_resume {
                access.foreground().unwrap();
            }
            let observed = timeout(Duration::ZERO, delivery.as_mut()).await;
            assert!(
                observed.is_err(),
                "Background delivery retired while protected={protected}: {observed:?}"
            );
            credits.add_permits(3);
            assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 0);
            assert_eq!(*inflight.lock().unwrap(), 0);
            if !delayed_resume {
                assert_pending(delivery.as_mut()).await;
                access.foreground().unwrap();
            }
            if protected {
                access.authorize(access.generation().unwrap()).unwrap();
                // Native authentication alone does not resume delivery before UI reset ACK.
                assert_pending(delivery.as_mut()).await;
                access.ready(access.generation().unwrap()).unwrap();
            }
            delivery.await.unwrap();
            assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 1);
            assert_eq!(*inflight.lock().unwrap(), 3);
            let mut foreground_cancel = cancel.subscribe();
            let stalled = deliver_output(
                &access,
                &credits,
                &inflight,
                &mut foreground_cancel,
                &events,
                b"x",
                None,
            );
            assert_eq!(
                timeout(OP_TIMEOUT * 2, stalled)
                    .await
                    .expect("Foreground output must retain its deadline")
                    .unwrap_err(),
                "Terminal stopped consuming output"
            );
            access.background().unwrap();
            let mut cancellation = cancel.subscribe();
            let pending = deliver_output(
                &access,
                &credits,
                &inflight,
                &mut cancellation,
                &events,
                b"x",
                None,
            );
            tokio::pin!(pending);
            assert_pending(pending.as_mut()).await;
            cancel.send_replace(true);
            assert!(pending.await.is_err());
            assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 1);
        }
    }
    #[test]
    fn ssh_errors_keep_fingerprints_only_for_the_original_unlocked_generation() {
        let access = unlocked_access();
        let nonce = access.status().unwrap().nonce.unwrap();
        let lease = access.lease(Some(&nonce)).unwrap();
        let mut source = SshError::new("host_key_required", "REMOTE_PRIVATE_STDERR");
        source.fingerprint = Some("SHA256:TEST_PRIVATE_HOST".into());
        source.host_id = Some("private-host".into());
        let error = lease.error(source);
        let current = serde_json::to_value(&error).unwrap();
        assert_eq!(current["kind"], "host_key_required");
        assert_eq!(current["fingerprint"], "SHA256:TEST_PRIVATE_HOST");
        assert_eq!(current["hostId"], "private-host");
        access.lock().unwrap();
        for step in 0..2 {
            let stale = serde_json::to_string(&error).unwrap();
            for private in ["REMOTE_PRIVATE_STDERR", "TEST_PRIVATE_HOST", "private-host"] {
                assert!(!stale.contains(private));
            }
            if step == 0 {
                access.authorize(access.generation().unwrap()).unwrap();
                access.ready(access.generation().unwrap()).unwrap();
            }
        }
    }
    #[tokio::test]
    async fn already_cancelled_native_child_cannot_be_admitted_by_buffered_entry_receipt() {
        let access = super::test_support::unlocked_access();
        let lease = super::test_support::ready_lease(&access);
        let fixture = guard_admission_fixture(lease.clone()).await;
        fixture.quiet();
        let channel = fixture.channel(&lease).await;
        channel.exec(true, "owned private receipt").await.unwrap();
        let startup = crate::mosh::EntryStartup::test_ordinary_receipt(channel);
        let (_directory, state) = fixture_state();
        let registry = state.sessions.clone();
        let captured = Arc::new(std::sync::Mutex::new(None));
        let observed = captured.clone();
        let (release, held) = tokio::sync::oneshot::channel();
        let (events, _receiver) = super::test_support::json_events();
        let result = spawn_native_terminal(
            &state,
            lease,
            fixture.session.clone(),
            events,
            NativeTerminalKind::Fixture,
            Some(startup),
            check_size,
            move |_access, input, _cancel, _initial, output, ready| {
                let child = registry
                    .try_lock()
                    .unwrap()
                    .values()
                    .next()
                    .unwrap()
                    .clone();
                child.cancel.send_replace(true);
                *observed.lock().unwrap() = Some(child);
                ready.send(Ok(())).unwrap();
                tauri::async_runtime::spawn(async move {
                    let _input = input;
                    let _output = output;
                    held.await.unwrap();
                    Ok(())
                })
            },
        )
        .await;
        release.send(()).unwrap();
        let child = captured.lock().unwrap().take().unwrap();
        timeout(Duration::from_secs(2), async {
            let mut finished = child.finished.subscribe();
            while !*finished.borrow_and_update() {
                finished.changed().await.unwrap();
            }
        })
        .await
        .unwrap();
        fixture.closed().await;
        assert!(state.sessions.lock().await.is_empty());
        assert_eq!(
            result.err().expect("cancelled display was admitted").kind(),
            "mosh_entry_startup_failed"
        );
    }
    #[tokio::test]
    async fn naturally_finished_native_worker_releases_background_hold_before_final_output_resumes()
    {
        let TerminalFixture {
            mut state,
            task,
            connected: parent_id,
            directory: _directory,
            ..
        } = json_terminal_fixture().await;
        let (updates, mut background) = mpsc::unbounded_channel();
        state.background =
            crate::session_background::Controller::start(move |revision, sessions| {
                updates.send((revision, sessions > 0)).unwrap();
                async { Ok(()) }
            });
        let parent = state.session(&parent_id.session_id).await.unwrap();
        let access = AccessState::disabled();
        let (finish, finishing) = tokio::sync::oneshot::channel();
        let (ended, worker_ended) = tokio::sync::oneshot::channel();
        let (sent, mut received) = mpsc::unbounded_channel();
        let events = Channel::new(move |body| {
            if let tauri::ipc::InvokeResponseBody::Json(body) = body {
                sent.send(serde_json::from_str::<serde_json::Value>(&body).unwrap())
                    .unwrap();
            }
            Ok(())
        });
        let connected = spawn_native_terminal(
            &state,
            access.lease(None).unwrap(),
            parent.clone(),
            events,
            NativeTerminalKind::Fixture,
            None,
            check_size,
            move |_access, input, _cancel, _initial, output, ready| {
                tauri::async_runtime::spawn(async move {
                    let _input = input;
                    ready.send(Ok(())).unwrap();
                    finishing.await.unwrap();
                    output.send(b"FINAL_NATIVE_FRAME".to_vec()).await.unwrap();
                    ended.send(()).unwrap();
                    Ok(())
                })
            },
        )
        .await
        .unwrap();
        let native = state.session(&connected.session_id).await.unwrap();
        assert_eq!(
            timeout(Duration::from_secs(2), background.recv())
                .await
                .unwrap(),
            Some((1, true))
        );
        access.background().unwrap();
        finish.send(()).unwrap();
        timeout(Duration::from_secs(2), worker_ended)
            .await
            .unwrap()
            .unwrap();
        let released_while_backgrounded =
            timeout(Duration::from_millis(500), background.recv()).await;
        assert!(
            received.try_recv().is_err(),
            "Private final output escaped into the background renderer"
        );
        assert!(
            !*native.finished.borrow(),
            "Renderer retirement must wait for the queued final frame"
        );
        access.foreground().unwrap();
        let mut output = Vec::new();
        let mut closed = 0;
        timeout(Duration::from_secs(2), async {
            while let Some(event) = received.recv().await {
                if event["type"] == "data" {
                    output.extend(
                        event["data"]
                            .as_array()
                            .unwrap()
                            .iter()
                            .map(|byte| byte.as_u64().unwrap() as u8),
                    );
                } else if event["type"] == "closed" {
                    closed += 1;
                    break;
                }
            }
        })
        .await
        .unwrap();
        assert_eq!(output, b"FINAL_NATIVE_FRAME");
        assert_eq!(closed, 1);
        assert!(*native.finished.borrow());
        finish_session(&parent).await;
        task.abort();
        assert!(matches!(released_while_backgrounded, Ok(Some((2, false)))),
            "Finished native worker retained its background hold until UI foreground: {released_while_backgrounded:?}");
    }
    #[tokio::test]
    async fn cancelled_native_start_reaps_unpublished_worker_and_preserves_parent() {
        let (host, _, server_task) = server(false).await;
        let (_directory, mut state) = fixture_state();
        let (background_updates, mut observed_background) = mpsc::unbounded_channel();
        state.background =
            crate::session_background::Controller::start(move |revision, sessions| {
                background_updates.send((revision, sessions > 0)).unwrap();
                async { Ok(()) }
            });
        state.config().unwrap().hosts.push(host.clone());
        let connected = start_session(
            &state,
            host.id,
            Some("test-password".into()),
            None,
            None,
            80,
            24,
            Channel::new(|_| Ok(())),
        )
        .await
        .unwrap();
        let parent = state.session(&connected.session_id).await.unwrap();
        let (began, started) = tokio::sync::oneshot::channel();
        let (done, stopped) = tokio::sync::oneshot::channel();
        let native_access = AccessState::disabled();
        let creation = native_access.lease(None).unwrap();
        let worker_state = state.clone();
        let attempt = tokio::spawn(async move {
            spawn_native_terminal(
                &worker_state,
                creation,
                parent,
                Channel::new(|_| Ok(())),
                NativeTerminalKind::Fixture,
                None,
                check_size,
                move |_access, input, mut cancellation, _initial, output, ready| {
                    tauri::async_runtime::spawn(async move {
                        // Keep producer ownership until cancellation. Dropping output
                        // here would correctly end the session before attempt.abort().
                        let _input = input;
                        let _output = output;
                        let _ready = ready;
                        let _ = began.send(());
                        cancellation.changed().await.unwrap();
                        assert!(*cancellation.borrow());
                        let _ = done.send(());
                        Ok(())
                    })
                },
            )
            .await
        });
        started.await.unwrap();
        assert!(
            !attempt.is_finished(),
            "native fixture ended before cancellation"
        );
        native_access.background().unwrap();
        attempt.abort();
        match attempt.await {
            Err(error) => assert!(error.is_cancelled()),
            Ok(Err(error)) => panic!("native fixture returned before abort: {}", error.kind),
            Ok(Ok(_)) => panic!("native fixture unexpectedly published a connection"),
        }
        timeout(Duration::from_secs(2), stopped)
            .await
            .unwrap()
            .unwrap();
        timeout(Duration::from_secs(2), async {
            while state.sessions.lock().await.len() != 1 {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        assert!(state.session(&connected.session_id).await.is_ok());
        for expected in [(1, true), (2, true), (3, true)] {
            assert_eq!(
                timeout(Duration::from_secs(2), observed_background.recv())
                    .await
                    .unwrap()
                    .unwrap(),
                expected,
            );
        }
        // The worker hold ended even though its Closed event cannot reach the background UI.
        assert_eq!(state.retiring.lock().await.len(), 1);
        native_access.foreground().unwrap();
        let parent = state.session(&connected.session_id).await.unwrap();
        parent.cancel.send_replace(true);
        parent.output_credits.close();
        assert_eq!(
            timeout(Duration::from_secs(2), observed_background.recv())
                .await
                .unwrap()
                .unwrap(),
            (4, false)
        );
        server_task.abort();
    }
    #[tokio::test]
    async fn native_adoption_revokes_unknown_ids_after_response_serialization_but_keeps_owned_sessions(
    ) {
        use tauri::ipc::IpcResponse;
        async fn register(
            state: &AppState,
            handle: Arc<SshHandle>,
            creation: AccessLease,
            attach_core: bool,
        ) -> (
            String,
            Arc<Session>,
            Arc<crate::terminal_core::fake::ChecksumCore>,
        ) {
            let (input, _) = mpsc::channel(1);
            let (cancel, _) = watch::channel(false);
            let session = Arc::new(Session::new(handle, input, cancel, creation, check_size));
            session.finished.send_replace(true);
            let id = uuid::Uuid::new_v4().to_string();
            let (core, prepared) = crate::terminal_core::fake::ChecksumCore::prepared();
            if attach_core {
                prepared.attach(
                    &id,
                    &session.core,
                    Arc::new(|_| {}),
                    Arc::new(|_, _| Ok(())),
                );
            }
            state
                .sessions
                .lock()
                .await
                .insert(id.clone(), session.clone());
            watch_adoption(state, &id, &session);
            (id, session, core)
        }
        let (host, _, server_task) = server(false).await;
        let (_directory, state) = fixture_state();
        state.config().unwrap().hosts.push(host.clone());
        let handle = password_handle(&state, &host).await;
        let access = AccessState::default();
        access.initialize(true, true, "test".into()).unwrap();
        for serialized in [false, true] {
            access.authorize(access.generation().unwrap()).unwrap();
            access.ready(access.generation().unwrap()).unwrap();
            let nonce = access.status().unwrap().nonce.unwrap();
            let creation = access.lease(Some(&nonce)).unwrap();
            let (id, session, core) =
                register(&state, handle.clone(), creation.clone(), true).await;
            let response = creation
                .guard(Connected {
                    session_id: id.clone(),
                })
                .unwrap();
            if serialized {
                response.body().unwrap();
            } else {
                access.lock().unwrap();
                assert!(response.body().is_err());
            }
            if serialized {
                access.lock().unwrap();
            }
            assert!(mark_adopted(&session, &creation).is_err());
            timeout(Duration::from_secs(2), async {
                while state.sessions.lock().await.contains_key(&id) {
                    tokio::task::yield_now().await;
                }
            })
            .await
            .unwrap();
            assert!(*session.cancel.borrow());
            assert!(
                core.closed.load(std::sync::atomic::Ordering::SeqCst),
                "an unadopted session's screen is freed with it"
            );
            access.authorize(access.generation().unwrap()).unwrap();
            let fresh = ready_lease(&access);
            assert!(mark_adopted(&session, &fresh).is_err());
        }
        let creation = access
            .lease(access.status().unwrap().nonce.as_deref())
            .unwrap();
        let (id, session, _) = register(&state, handle, creation.clone(), false).await;
        mark_adopted(&session, &creation).unwrap();
        creation
            .guard(Connected {
                session_id: id.clone(),
            })
            .unwrap()
            .body()
            .unwrap();
        access.lock().unwrap();
        tokio::task::yield_now().await;
        assert!(state.session(&id).await.is_ok());
        assert!(!*session.cancel.borrow());
        let count = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let observed = count.clone();
        let events = Channel::new(move |_| {
            observed.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            Ok(())
        });
        let delivery = send_output(&session, &events, b"owned");
        tokio::pin!(delivery);
        assert_pending(delivery.as_mut()).await;
        assert_eq!(count.load(std::sync::atomic::Ordering::SeqCst), 0);
        access.authorize(access.generation().unwrap()).unwrap();
        access.ready(access.generation().unwrap()).unwrap();
        delivery.await.unwrap();
        assert_eq!(count.load(std::sync::atomic::Ordering::SeqCst), 1);
        server_task.abort();
    }
    #[tokio::test]
    async fn revoked_unadopted_output_cannot_freshen_before_cleanup_watcher_runs() {
        let access = unlocked_access();
        let nonce = access.status().unwrap().nonce.unwrap();
        let creation = access.lease(Some(&nonce)).unwrap();
        let adopted = std::sync::atomic::AtomicBool::new(false);
        let renderer_gone = watch::channel(false).0;
        // Deliberately no cleanup watcher: privacy must hold independently of its scheduling.
        access.lock().unwrap();
        access.authorize(access.generation().unwrap()).unwrap();
        access.ready(access.generation().unwrap()).unwrap();
        let credits = Semaphore::new(16384);
        let inflight = StdMutex::new(0);
        let (_cancel, mut cancellation) = watch::channel(false);
        let (send, mut events_rx) = mpsc::unbounded_channel();
        let events = Channel::new(move |body| {
            if let tauri::ipc::InvokeResponseBody::Json(body) = body {
                let _ = send.send(body);
            }
            Ok(())
        });
        assert!(deliver_output(
            &access,
            &credits,
            &inflight,
            &mut cancellation,
            &events,
            b"OLD_PRIVATE_BYTES",
            Some((&creation, &adopted, &renderer_gone))
        )
        .await
        .is_err());
        assert!(events_rx.try_recv().is_err());
        assert_eq!(*inflight.lock().unwrap(), 0);
        assert_eq!(credits.available_permits(), 16384);
        close_output(
            &access,
            Some((&creation, &adopted, &renderer_gone)),
            &events,
            "OLD_PRIVATE_STDERR".into(),
            true,
        )
        .await;
        let body = events_rx.recv().await.unwrap();
        assert!(!body.contains("PRIVATE"));
        let closed: serde_json::Value = serde_json::from_str(&body).unwrap();
        assert_eq!(closed["type"], "closed");
        assert_eq!(closed["message"], "Session cancelled before adoption");
        // A renderer that never adopted the tab must not start reconnecting it.
        assert!(closed.get("lost").is_none(), "{closed}");
    }
    #[tokio::test]
    async fn renderer_rebind_without_biometric_policy_retires_all_old_transports_and_allows_fresh_session(
    ) {
        use tauri::ipc::IpcResponse;
        let (host, _, server_task) = server(false).await;
        let (_directory, state) = fixture_state();
        state.config().unwrap().hosts.push(host.clone());
        let access = AccessState::disabled();
        let creation = access.lease(None).unwrap();
        let old_events = Arc::new(AtomicUsize::new(0));
        let observed = old_events.clone();
        let handle = password_handle(&state, &host).await;
        let (channel, initial) = open_terminal(&handle, 80, 24, None).await.unwrap();
        let parent = spawn_terminal(
            &state,
            creation.clone(),
            handle,
            channel,
            initial,
            Channel::new(move |_| {
                observed.fetch_add(1, Ordering::SeqCst);
                Ok(())
            }),
        )
        .await
        .unwrap();
        let parent_session = state.session(&parent.session_id).await.unwrap();
        mark_adopted(&parent_session, &creation).unwrap();
        let shutdowns = Arc::new(AtomicUsize::new(0));
        let stopped = shutdowns.clone();
        let observed = old_events.clone();
        let pending_events = Channel::new(move |_| {
            observed.fetch_add(1, Ordering::SeqCst);
            Ok(())
        });
        // The old renderer's native core must not outlive it either.
        let (old_core, prepared) = crate::terminal_core::fake::ChecksumCore::prepared();
        crate::terminal_core::offer(&pending_events, Box::new(move |_| Ok(prepared)));
        let pending = spawn_native_terminal(
            &state,
            creation.clone(),
            parent_session.clone(),
            pending_events,
            NativeTerminalKind::Fixture,
            None,
            check_size,
            move |_access, input, mut cancellation, _initial, output, ready| {
                tauri::async_runtime::spawn(async move {
                    let _input = input;
                    let _output = output;
                    let _ = ready.send(Ok(()));
                    if !*cancellation.borrow() {
                        let _ = cancellation.changed().await;
                    }
                    stopped.fetch_add(1, Ordering::SeqCst);
                    Ok(())
                })
            },
        )
        .await
        .unwrap();
        let pending_session = state.session(&pending.session_id).await.unwrap();
        let pending_id = pending.session_id.clone();
        assert!(crate::terminal_core::live(&pending_id).is_ok());
        creation.guard(pending).unwrap().body().unwrap(); // ACK can be lost in the replaced renderer.
        access.replace_renderer().unwrap();
        assert!(creation.check().is_err());
        let before = old_events.load(Ordering::SeqCst);
        timeout(Duration::from_secs(5), state.cancel_for_renderer_rebind())
            .await
            .unwrap();
        assert!(state.sessions.lock().await.is_empty());
        assert!(state.retiring.lock().await.is_empty());
        assert!(old_core.closed.load(Ordering::SeqCst));
        assert!(crate::terminal_core::live(&pending_id).is_err());
        for session in [&parent_session, &pending_session] {
            assert!(*session.renderer_gone.borrow());
            assert!(*session.cancel.borrow());
            assert!(*session.finished.borrow());
        }
        assert_eq!(shutdowns.load(Ordering::SeqCst), 1);
        state.cancel_for_renderer_rebind().await;
        assert_eq!(shutdowns.load(Ordering::SeqCst), 1);
        assert_eq!(old_events.load(Ordering::SeqCst), before);
        let fresh = replacement_lease(&access);
        let handle = password_handle(&state, &host).await;
        let (channel, initial) = open_terminal(&handle, 80, 24, None).await.unwrap();
        let connected = spawn_terminal(
            &state,
            fresh.clone(),
            handle,
            channel,
            initial,
            Channel::new(|_| Ok(())),
        )
        .await
        .unwrap();
        let live = state.session(&connected.session_id).await.unwrap();
        mark_adopted(&live, &fresh).unwrap();
        assert!(!*live.cancel.borrow());
        assert!(state.session(&connected.session_id).await.is_ok());
        assert_eq!(old_events.load(Ordering::SeqCst), before);
        disconnect_inner(&state, connected.session_id)
            .await
            .unwrap();
        server_task.abort();
    }
}
