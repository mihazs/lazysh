//! Native resume lock: the renderer can request access, never grant it.
use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering},
    Arc,
};
use tauri::{AppHandle, Emitter, Manager};
pub use tauri_plugin_lazysh_vault::access::{
    AccessLease, AccessState, AccessStatus, Guarded, GuardedError, HEADER,
};
use tauri_plugin_lazysh_vault::VaultExt;
use tokio::sync::Mutex;
use zeroize::Zeroizing;
const ACCOUNT: &str = "resume-lock-proof-v1";
#[cfg(debug_assertions)]
mod bootstrap;
mod policy;
macro_rules! bootstrap_trace {
    ($app:expr, $stage:ident, $outcome:ident) => {
        #[cfg(debug_assertions)]
        $app.state::<Runtime>()
            .bootstrap
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .record(bootstrap::Stage::$stage, bootstrap::Outcome::$outcome);
    };
}
use policy::{PolicyStore, Proof};
fn policy_store(app: &AppHandle) -> Result<PolicyStore, String> {
    app.path()
        .app_config_dir()
        .map(|directory| PolicyStore::new(directory.join("resume-lock-policy.json")))
        .map_err(|_| "Cannot locate native resume protection policy".into())
}
struct NativeProof<'a> {
    app: &'a AppHandle,
    operation: &'a tauri_plugin_lazysh_vault::CredentialOperation,
}
impl Proof for NativeProof<'_> {
    fn exists(&self) -> Result<bool, String> {
        self.app.vault().exists(ACCOUNT)
    }
    fn create_verified(&self) -> Result<(), String> {
        self.operation.check()?;
        let proof = Zeroizing::new(format!(
            "{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        ));
        self.app
            .vault()
            .set_protected_for(ACCOUNT, &proof, true, self.operation)?;
        self.authenticate()
    }
    fn authenticate(&self) -> Result<(), String> {
        let proof = self
            .app
            .vault()
            .get_protected_for(ACCOUNT, true, self.operation)?
            .map(Zeroizing::new)
            .ok_or("Resume proof is unavailable")?;
        if proof.len() != 64 || !proof.bytes().all(|value| value.is_ascii_hexdigit()) {
            return Err("Resume proof is invalid".into());
        }
        self.operation.check()
    }
    fn remove(&self) -> Result<(), String> {
        self.app.vault().delete(ACCOUNT)
    }
}
#[derive(Default)]
pub struct Runtime {
    #[cfg(debug_assertions)]
    bootstrap: std::sync::Mutex<bootstrap::Snapshot>,
    native: AtomicU64,
    ready: AtomicBool,
    operation: Arc<Mutex<()>>,
    pending: AtomicU64,
    cleaned: tokio::sync::Notify,
    renderer_generation: AtomicU64,
    render_revision: AtomicU64,
    render: Arc<Mutex<()>>,
}
impl Runtime {
    fn renderer_ready(&self, authority: &AccessState, generation: u64) -> bool {
        authority.status().is_ok_and(|status| {
            status.initialized
                && (status.enabled || self.renderer_generation.load(Ordering::SeqCst) == generation)
        })
    }
    fn acknowledge_renderer(&self, authority: &AccessState, generation: u64) -> Result<(), String> {
        authority.ready(generation).map_err(String::from)?;
        self.renderer_generation
            .fetch_max(generation, Ordering::SeqCst);
        Ok(())
    }
}
async fn owned_configuration<T: Send + 'static>(
    guard: tokio::sync::OwnedMutexGuard<()>,
    work: impl std::future::Future<Output = Result<T, String>> + Send + 'static,
) -> Result<T, String> {
    tokio::spawn(async move {
        let _guard = guard;
        work.await
    })
    .await
    .map_err(|_| "Resume configuration stopped unexpectedly".to_owned())?
}
fn configuration_start(
    access: &AccessLease,
    operation: &tauri_plugin_lazysh_vault::CredentialOperation,
) -> Result<(), String> {
    access.check().map_err(String::from)?;
    operation.check()
}
fn repeated_ready_cover(authority: &AccessState) -> Result<Option<bool>, String> {
    let status = authority.status()?;
    Ok(status.initialized.then(|| authority.is_locked()))
}
fn publish(app: &AppHandle) {
    if let Ok(status) = app.vault().access().status() {
        let _ = app.emit("lazysh-app-lock", status);
    }
}
fn view(app: AppHandle, covered: bool) {
    let Ok(generation) = app.vault().access().generation() else {
        return;
    };
    let runtime = app.state::<Runtime>();
    // Disabled policy is not a first-render acknowledgement. Keep the native
    // branded cover until this renderer has actually committed its workspace.
    if !runtime.renderer_ready(app.vault().access(), generation) {
        return;
    }
    let native = runtime.native.load(Ordering::SeqCst);
    let revision = runtime.render_revision.fetch_add(1, Ordering::SeqCst) + 1;
    let render = runtime.render.clone();
    tauri::async_runtime::spawn(async move {
        let _serial = render.lock_owned().await;
        if app
            .state::<Runtime>()
            .render_revision
            .load(Ordering::SeqCst)
            != revision
            || app.vault().access().generation().ok() != Some(generation)
            || app.vault().access().is_locked() != covered
            || !app
                .state::<Runtime>()
                .renderer_ready(app.vault().access(), generation)
        {
            return;
        }
        let _ = tauri::async_runtime::spawn_blocking(move || {
            if let Err(error) = app.vault().resume_view(covered, generation, native) {
                eprintln!("Native resume view update failed: {error}");
            }
        })
        .await;
    });
}
fn failure(app: AppHandle) {
    let native = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _ = native.vault().resume_failure();
    });
    #[cfg(target_os = "macos")]
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
    }
}
async fn await_cleanup(app: &AppHandle) {
    let state = app.state::<Runtime>();
    loop {
        let notified = state.cleaned.notified();
        if state.pending.load(Ordering::SeqCst) == 0 {
            return;
        }
        notified.await;
    }
}

fn revoke(app: &AppHandle) {
    revoke_for(app, false, None);
}
fn revoke_for(app: &AppHandle, replacement: bool, native: Option<u64>) {
    crate::keep_awake::revoke(app);
    let protected = if replacement {
        app.vault()
            .access()
            .replace_renderer_with(|| {
                app.state::<Runtime>()
                    .pending
                    .fetch_add(1, Ordering::SeqCst);
            })
            .is_ok()
    } else {
        app.vault()
            .access()
            .background_with(|enabled| {
                if enabled {
                    app.state::<Runtime>()
                        .pending
                        .fetch_add(1, Ordering::SeqCst);
                }
            })
            .unwrap_or(false)
    };
    if let Some(native) = native {
        app.state::<Runtime>()
            .native
            .fetch_max(native, Ordering::SeqCst);
    }
    // Authority mutation completes before state-specific cancellation acquires its locks.
    let epoch = app.vault().begin_cancellation();
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _ = handle.vault().cancel_authentication_at(epoch);
    });
    if !protected {
        publish(app);
        return;
    }
    app.state::<crate::voice::VoiceState>().cancel_for_lock();
    app.state::<crate::voice::cloud::CloudState>()
        .cancel_for_lock();
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        handle
            .state::<crate::share::ShareState>()
            .cancel_for_lock()
            .await;
        handle
            .state::<crate::sync::SyncState>()
            .cancel_for_lock()
            .await;
        handle
            .state::<crate::devices::DeviceStreams>()
            .cancel_for_lock()
            .await;
        handle
            .state::<crate::host_browser::HostBrowsers>()
            .cancel_for_lock()
            .await;
        if let Some(sessions) = handle.try_state::<crate::acp_sessions::AcpSessions>() {
            sessions.cancel_for_lock().await;
        }
        if let Some(sessions) = handle.try_state::<crate::codex_native::CodexNativeSessions>() {
            sessions.cancel_for_lock().await;
        }
        handle
            .state::<crate::transcript_watch::TranscriptWatches>()
            .cancel_for_lock()
            .await;
        handle
            .state::<crate::browser_watch::BrowserWatches>()
            .cancel_for_lock()
            .await;
        handle
            .state::<crate::previews::PreviewState>()
            .cancel_for_lock()
            .await;
        handle
            .state::<crate::auth_tunnel::AuthTunnelState>()
            .cancel_for_lock()
            .await;
        if replacement {
            let cores = handle
                .state::<crate::ssh::AppState>()
                .cancel_for_renderer_rebind()
                .await;
            handle
                .state::<crate::local::LocalState>()
                .cancel_for_renderer_rebind()
                .await;
            // The old page cannot remove its surfaces after renderer replacement.
            #[cfg(target_os = "android")]
            for id in cores {
                if let Err(error) = crate::native_terminal_surface::native_terminal_surface_remove(
                    handle.clone(),
                    id,
                )
                .await
                {
                    eprintln!("Native surface retirement failed: {error}");
                }
            }
            #[cfg(not(target_os = "android"))]
            let _ = cores;
        }
        let last = handle
            .state::<Runtime>()
            .pending
            .fetch_sub(1, Ordering::SeqCst)
            == 1;
        if last
            && handle
                .vault()
                .access()
                .finish_renderer_replacement_if(|| {
                    handle.state::<Runtime>().pending.load(Ordering::SeqCst) == 0
                })
                .unwrap_or(false)
        {
            publish(&handle);
            view(handle.clone(), handle.vault().access().is_locked());
        }
        handle.state::<Runtime>().cleaned.notify_waiters();
    });
    publish(app);
}
async fn initialize(app: AppHandle) -> Result<(), String> {
    let handle = app.clone();
    bootstrap_trace!(&app, Worker, Running);
    let (capability, enabled) = tauri::async_runtime::spawn_blocking(move || {
        bootstrap_trace!(&handle, Capability, Running);
        let capability = handle.vault().resume_capability().inspect_err(|_| {
            bootstrap_trace!(&handle, Capability, Failed);
        })?;
        bootstrap_trace!(&handle, Capability, Succeeded);
        bootstrap_trace!(&handle, PolicyProof, Running);
        let enabled = if cfg!(any(
            target_os = "android",
            target_os = "ios",
            target_os = "macos"
        )) {
            policy_store(&handle)
                .and_then(|store| {
                    store.initialize(&NativeProof {
                        app: &handle,
                        operation: &handle.vault().operation(),
                    })
                })
                .inspect_err(|_error| {
                    #[cfg(debug_assertions)]
                    handle
                        .state::<Runtime>()
                        .bootstrap
                        .lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner)
                        .policy_failed(_error);
                })?
        } else {
            false
        };
        bootstrap_trace!(&handle, PolicyProof, Succeeded);
        Ok::<_, String>((capability, enabled))
    })
    .await
    .map_err(|_| {
        bootstrap_trace!(&app, Worker, Failed);
        "Cannot initialize resume protection"
    })?
    .inspect_err(|_| {
        bootstrap_trace!(&app, Worker, Failed);
    })?;
    bootstrap_trace!(&app, Worker, Succeeded);
    #[cfg(debug_assertions)]
    eprintln!(
        "Native resume policy resolved: supported={} enabled={enabled}",
        capability.available
    );
    bootstrap_trace!(&app, Authority, Running);
    app.vault()
        .access()
        .initialize(capability.available, enabled, capability.reason)
        .map_err(String::from)
        .inspect_err(|_| {
            bootstrap_trace!(&app, Authority, Failed);
        })?;
    bootstrap_trace!(&app, Authority, Succeeded);
    publish(&app);
    view(app.clone(), enabled);
    #[cfg(target_os = "macos")]
    if let Some(window) = app.get_webview_window("main") {
        window
            .show()
            .map_err(|_| "Cannot show the protected workspace")?;
    }
    Ok(())
}
async fn unlock(
    app: AppHandle,
    expected: u64,
    native: u64,
    operation: tauri_plugin_lazysh_vault::CredentialOperation,
) -> Result<(), String> {
    await_cleanup(&app).await;
    let guard = app
        .state::<Runtime>()
        .operation
        .clone()
        .try_lock_owned()
        .map_err(|_| "Resume authentication is already active")?;
    if app.state::<Runtime>().native.load(Ordering::SeqCst) != native
        || app.vault().access().generation().ok() != Some(expected)
    {
        return Err("Resume authentication belongs to an earlier foreground".into());
    }
    operation.check()?;
    let _guard = guard;
    let handle = app.clone();
    let proof = tauri::async_runtime::spawn_blocking(move || {
        handle
            .vault()
            .get_protected_for(ACCOUNT, true, &operation)
            .map(|v| v.map(Zeroizing::new))
    })
    .await
    .map_err(|_| "Resume authentication failed")??;
    if !proof
        .as_ref()
        .is_some_and(|value| value.len() == 64 && value.bytes().all(|b| b.is_ascii_hexdigit()))
    {
        return Err("Resume proof is missing or invalidated; protection remains locked".into());
    }
    app.vault()
        .access()
        .authorize(expected)
        .map_err(String::from)?;
    publish(&app);
    Ok(())
}
pub fn install(app: &tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let handle = app.handle().clone();
    if !cfg!(any(
        target_os = "android",
        target_os = "ios",
        target_os = "macos"
    )) {
        handle
            .vault()
            .access()
            .initialize(
                false,
                false,
                "Native resume biometrics are unavailable on this platform".into(),
            )
            .map_err(String::from)?;
        return Ok(());
    }
    let callback = handle.clone();
    let events = tauri::ipc::Channel::<serde_json::Value>::new(move |message| {
        if let tauri::ipc::InvokeResponseBody::Json(json) = message {
            if let Ok(value) = serde_json::from_str::<serde_json::Value>(&json) {
                if let (Some(kind), Some(generation)) = (
                    value.get("kind").and_then(|v| v.as_str()),
                    value.get("nativeGeneration").and_then(|v| v.as_u64()),
                ) {
                    let runtime = callback.state::<Runtime>();
                    let observed = runtime.native.load(Ordering::SeqCst);
                    if generation < observed {
                        return Ok(());
                    }
                    match kind {
                        "ready" => {
                            #[cfg(debug_assertions)]
                            {
                                runtime
                                    .bootstrap
                                    .lock()
                                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                                    .ready_received = true;
                            }
                            #[cfg(debug_assertions)]
                            eprintln!("Native resume ready generation={generation}");
                            let first = !runtime.ready.swap(true, Ordering::SeqCst);
                            if !first && generation > observed {
                                revoke(&callback);
                            }
                            runtime.native.fetch_max(generation, Ordering::SeqCst);
                            if first {
                                let handle = callback.clone();
                                tauri::async_runtime::spawn(async move {
                                    if let Err(error) = initialize(handle.clone()).await {
                                        eprintln!("Native resume initialization failed: {error}");
                                        failure(handle.clone());
                                        let _ = handle.emit("lazysh-app-lock-error", error);
                                    }
                                });
                            } else if let Ok(Some(covered)) =
                                repeated_ready_cover(callback.vault().access())
                            {
                                publish(&callback);
                                view(callback.clone(), covered);
                            }
                        }
                        "rebind" => {
                            revoke_for(&callback, true, Some(generation));
                        }
                        "background" => {
                            revoke_for(&callback, false, Some(generation));
                        }
                        "foreground" => {
                            runtime.native.fetch_max(generation, Ordering::SeqCst);
                            let _ = callback.vault().access().foreground();
                            publish(&callback);
                            if callback.vault().access().policy_enabled() == Some(false) {
                                view(callback.clone(), false);
                            }
                        }
                        "unlock" => {
                            let expected =
                                callback.vault().access().generation().unwrap_or(u64::MAX);
                            let operation = callback.vault().operation();
                            let handle = callback.clone();
                            tauri::async_runtime::spawn(async move {
                                if let Err(error) =
                                    unlock(handle.clone(), expected, generation, operation).await
                                {
                                    failure(handle.clone());
                                    let _ = handle.emit("lazysh-app-lock-error", error);
                                }
                            });
                        }
                        _ => {}
                    }
                }
            }
        }
        Ok(())
    });
    bootstrap_trace!(&handle, Registration, Running);
    tauri::async_runtime::spawn_blocking(move || {
        if let Err(error) = handle.vault().register_resume(events) {
            bootstrap_trace!(&handle, Registration, Failed);
            eprintln!("Native resume registration failed: {error}");
            failure(handle.clone());
            let _ = handle.emit("lazysh-app-lock-error", error);
        } else {
            bootstrap_trace!(&handle, Registration, Succeeded);
        }
    });
    Ok(())
}
#[tauri::command]
pub fn app_lock_status(app: AppHandle) -> Result<StatusProjection, String> {
    Ok(StatusProjection {
        status: app.vault().access().status().map_err(String::from)?,
        #[cfg(debug_assertions)]
        debug_bootstrap: app
            .state::<Runtime>()
            .bootstrap
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone(),
    })
}
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusProjection {
    #[serde(flatten)]
    status: AccessStatus,
    #[cfg(debug_assertions)]
    debug_bootstrap: bootstrap::Snapshot,
}
#[tauri::command]
pub async fn app_lock_configure(
    access: AccessLease,
    app: AppHandle,
    enabled: bool,
) -> Result<AccessStatus, String> {
    await_cleanup(&app).await;
    access.check().map_err(String::from)?;
    let guard = app
        .state::<Runtime>()
        .operation
        .clone()
        .try_lock_owned()
        .map_err(|_| "Resume authentication is already active")?;
    let status = app.vault().access().status().map_err(String::from)?;
    if !status.initialized || !status.supported || status.locked {
        return Err("Unlock the app before changing resume protection".into());
    }
    if status.enabled == enabled {
        return Ok(status);
    }
    let operation = app.vault().operation();
    let mut expected = access.generation();
    // This owner survives a dropped IPC caller through policy mutation and reconciliation.
    owned_configuration(guard, async move {
        configuration_start(&access, &operation)?;
        let mut resolved_policy = None;
        let result = async {
            if enabled {
                expected = app
                    .vault()
                    .access()
                    .prepare_enable(expected)
                    .map_err(String::from)?;
                publish(&app);
                let handle = app.clone();
                let native = app.state::<Runtime>().native.load(Ordering::SeqCst);
                tauri::async_runtime::spawn_blocking(move || {
                    handle.vault().resume_view(true, expected, native)
                })
                .await
                .map_err(|_| "Cannot install native privacy cover")??;
            }
            let handle = app.clone();
            // Unknown worker completion remains restrictive; the owner and its operation
            // guard survive caller cancellation through proof and policy commits.
            resolved_policy = Some(true);
            let mutation = tauri::async_runtime::spawn_blocking(move || {
                let store = policy_store(&handle).map_err(|message| policy::ChangeError {
                    message,
                    locked: true,
                })?;
                let proof = NativeProof {
                    app: &handle,
                    operation: &operation,
                };
                if enabled {
                    store.enable(&proof)
                } else {
                    store.disable(&proof)
                }
            })
            .await
            .map_err(|_| "Resume protection update stopped; its commit may have completed")?;
            match mutation {
                Ok(()) => resolved_policy = Some(enabled),
                Err(error) => {
                    resolved_policy = Some(error.locked);
                    return Err(error.message);
                }
            }
            app.vault()
                .access()
                .configure_after_proof(expected, enabled)
                .map_err(String::from)
        }
        .await;
        if let Err(error) = result {
            let handle = app.clone();
            let present = tauri::async_runtime::spawn_blocking(move || {
                let store = policy_store(&handle)?;
                let enabled = match resolved_policy {
                    Some(enabled) => enabled,
                    None => store.initialize(&NativeProof {
                        app: &handle,
                        operation: &handle.vault().operation(),
                    })?,
                };
                if enabled {
                    store.write(true)?;
                }
                Ok::<_, String>(enabled)
            })
            .await
            .ok()
            .and_then(Result::ok)
            .unwrap_or(true);
            app.vault()
                .access()
                .reconcile_policy(present)
                .map_err(String::from)?;
            publish(&app);
            view(app.clone(), present);
            return Err(format!(
                "{error}. The update may have committed; check the current protection state."
            ));
        }
        publish(&app);
        if !enabled {
            view(app.clone(), false);
        }
        app.vault().access().status().map_err(Into::into)
    })
    .await
}
#[tauri::command]
pub fn app_lock_ready(app: AppHandle, generation: String) -> Result<(), String> {
    let generation = generation
        .parse::<u64>()
        .map_err(|_| "Invalid resume generation")?;
    app.state::<Runtime>()
        .acknowledge_renderer(app.vault().access(), generation)?;
    view(app, false);
    Ok(())
}
pub fn admit<R: tauri::Runtime>(invoke: &tauri::ipc::Invoke<R>) -> Result<(), String> {
    if allowed_while_locked(invoke.message.command()) {
        return Ok(());
    }
    let nonce = invoke
        .message
        .headers()
        .get(HEADER)
        .and_then(|value| value.to_str().ok());
    invoke
        .message
        .webview_ref()
        .vault()
        .access()
        .lease(nonce)
        .map(|_| ())
        .map_err(Into::into)
}
pub fn allowed_while_locked(command: &str) -> bool {
    matches!(
        command,
        "app_lock_status"
            | "ui_locale_status"
            | "ui_locale_set"
            | "app_lock_ready"
            | "app_lock_configure"
            | "ack_output"
            | "local_ack"
            | "terminal_core_close"
            | "terminal_core_available"
            | "native_terminal_probe"
            | "screen_reader_active"
            | "native_terminal_surface_remove"
            | "disconnect"
            | "local_disconnect"
            | "clipboard_cancel"
            | "board_keep_awake_release"
            | "stop_preview"
            | "stop_auth_tunnel"
            | "device_stream_stop"
            | "agent_watch_stop"
            | "browser_watch_stop"
            | "voice_cancel"
            | "voice_parakeet_cancel"
            | "voice_download_cancel"
            | "voice_cloud_cancel"
            | "apple_speech_cancel"
            | "share_upload_cancel"
            | "share_thumbnail_cancel"
            | "transport_capabilities"
            | "local_capability"
            | "credential_protection"
            | "voice_model_catalog"
    )
}

#[cfg(test)]
pub(crate) fn ready_fixture_authority(authority: &AccessState) {
    authority
        .initialize(true, true, "synthetic".into())
        .unwrap();
    authority
        .authorize(authority.generation().unwrap())
        .unwrap();
    authority.ready(authority.generation().unwrap()).unwrap();
}
#[cfg(test)]
pub(crate) fn fixture_request(
    cmd: &str,
    headers: tauri::http::HeaderMap,
) -> tauri::webview::InvokeRequest {
    tauri::webview::InvokeRequest {
        cmd: cmd.into(),
        callback: tauri::ipc::CallbackFn(0),
        error: tauri::ipc::CallbackFn(1),
        url: "http://127.0.0.1:1420".parse().unwrap(),
        body: Default::default(),
        headers,
        invoke_key: tauri::test::INVOKE_KEY.into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(debug_assertions)]
    #[test]
    fn bootstrap_policy_errors_are_classified_without_retaining_error_text() {
        for (message, expected) in [
            ("Cannot locate native resume protection policy", "location"),
            (policy::STORAGE, "storage"),
            ("Cannot inspect device credentials", "credentialInspection"),
            ("Device credential service unavailable", "credentialService"),
            (
                "private fixture path and proof must never be captured",
                "other",
            ),
        ] {
            let mut diagnostics = bootstrap::Snapshot::default();
            diagnostics.policy_failed(message);
            diagnostics.policy_failed("later private error");
            let value = serde_json::to_value(diagnostics).unwrap();
            assert_eq!(value["policyFailure"], expected);
            assert_eq!(value["firstFailure"], "policyProof");
            assert!(!value.to_string().contains(message));
            assert!(value.to_string().len() <= 256);
        }
    }
    #[cfg(debug_assertions)]
    #[test]
    fn failed_bootstrap_diagnostics_are_bounded_and_never_grant_authority() {
        use bootstrap::{Outcome, Snapshot, Stage};
        let authority = AccessState::default();
        let mut diagnostics = Snapshot::default();
        diagnostics.record(Stage::Registration, Outcome::Running);
        diagnostics.ready_received = true;
        diagnostics.record(Stage::Capability, Outcome::Succeeded);
        diagnostics.record(Stage::PolicyProof, Outcome::Failed);
        // Ready may be delivered before the register bridge returns. Its later
        // success must not erase the startup failure or expose any authority.
        for _ in 0..10_000 {
            diagnostics.record(Stage::Registration, Outcome::Succeeded);
            diagnostics.record(Stage::PolicyProof, Outcome::Succeeded);
            diagnostics.record(Stage::Worker, Outcome::Failed);
        }
        let serialized = serde_json::to_value(StatusProjection {
            status: authority.status().unwrap(),
            debug_bootstrap: diagnostics,
        })
        .unwrap();
        assert_eq!(serialized["initialized"], false);
        assert_eq!(serialized["locked"], true);
        assert!(serialized.get("nonce").is_none());
        assert_eq!(serialized["debugBootstrap"]["registration"], "succeeded");
        assert_eq!(serialized["debugBootstrap"]["policyProof"], "failed");
        assert_eq!(serialized["debugBootstrap"]["firstFailure"], "policyProof");
        assert!(
            serde_json::to_vec(&serialized["debugBootstrap"])
                .unwrap()
                .len()
                <= 256
        );
        assert!(authority.lease(None).is_err());
    }
    #[tokio::test]
    async fn dropped_configuration_caller_keeps_commit_and_operation_owned() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("policy.json");
        let operations = Arc::new(Mutex::new(()));
        let guard = operations.clone().lock_owned().await;
        let (started, waiting) = tokio::sync::oneshot::channel();
        let (finish, proceed) = tokio::sync::oneshot::channel();
        let policy = PolicyStore::new(path.clone());
        let caller = tokio::spawn(owned_configuration(guard, async move {
            started.send(()).unwrap();
            proceed.await.unwrap();
            tauri::async_runtime::spawn_blocking(move || policy.write(true))
                .await
                .unwrap()
        }));
        waiting.await.unwrap();
        caller.abort();
        assert!(operations.try_lock().is_err());
        finish.send(()).unwrap();
        let _completed = tokio::time::timeout(std::time::Duration::from_secs(2), operations.lock())
            .await
            .unwrap();
        assert!(std::fs::read_to_string(path)
            .unwrap()
            .contains("\"enabled\":true"));
    }
    #[test]
    fn disabled_startup_and_replacement_wait_for_current_renderer_commit() {
        let runtime = Runtime::default();
        let authority = AccessState::disabled();
        let first = authority.generation().unwrap();
        assert!(!runtime.renderer_ready(&authority, first));
        assert!(runtime.acknowledge_renderer(&authority, first - 1).is_err());
        assert!(!runtime.renderer_ready(&authority, first));
        runtime.acknowledge_renderer(&authority, first).unwrap();
        assert!(runtime.renderer_ready(&authority, first));
        authority.background().unwrap();
        authority.foreground().unwrap();
        assert!(runtime.renderer_ready(&authority, first));
        authority.replace_renderer().unwrap();
        assert!(!runtime.renderer_ready(&authority, first));
        authority.finish_renderer_replacement().unwrap();
        authority.foreground().unwrap();
        let replacement = authority.generation().unwrap();
        assert!(runtime.acknowledge_renderer(&authority, first).is_err());
        assert!(!runtime.renderer_ready(&authority, replacement));
        runtime
            .acknowledge_renderer(&authority, replacement)
            .unwrap();
        assert!(runtime.renderer_ready(&authority, replacement));
    }
    #[test]
    fn confirmed_lock_remains_available_before_renderer_acknowledgement() {
        let runtime = Runtime::default();
        let authority = AccessState::default();
        authority.initialize(true, true, "owned".into()).unwrap();
        let generation = authority.generation().unwrap();
        assert!(runtime.renderer_ready(&authority, generation));
        assert!(runtime
            .acknowledge_renderer(&authority, generation)
            .is_err());
        assert!(authority.is_locked());
    }
    #[test]
    fn repeated_native_ready_never_reinitializes_or_unlocks_a_recreated_view() {
        let authority = AccessState::default();
        assert_eq!(repeated_ready_cover(&authority).unwrap(), None);
        ready_fixture_authority(&authority);
        let nonce = authority.status().unwrap().nonce.unwrap();
        assert_eq!(repeated_ready_cover(&authority).unwrap(), Some(false));
        authority.background().unwrap();
        authority.foreground().unwrap();
        assert_eq!(repeated_ready_cover(&authority).unwrap(), Some(true));
        assert!(authority.lease(Some(&nonce)).is_err());
        assert!(authority.status().unwrap().nonce.is_none());
        let disabled = AccessState::disabled();
        disabled.background().unwrap();
        assert_eq!(repeated_ready_cover(&disabled).unwrap(), Some(false));
    }
    #[test]
    fn actual_ipc_admission_rejects_missing_and_old_headers_after_reunlock() {
        let directory = tempfile::tempdir().unwrap();
        let app = tauri::test::mock_builder()
            .plugin(tauri_plugin_lazysh_vault::init())
            .invoke_handler(|invoke: tauri::ipc::Invoke<tauri::test::MockRuntime>| {
                if let Err(error) = admit(&invoke) {
                    invoke.resolver.reject(error);
                    return true;
                }
                let handler: fn(tauri::ipc::Invoke<tauri::test::MockRuntime>) -> bool =
                    tauri::generate_handler![crate::ssh::list_hosts, crate::companion_settings::get_companion_settings, crate::companion_settings::update_companion_settings, crate::companion_settings::get_host_browser_settings, crate::companion_settings::update_host_browser_settings, crate::companion_settings::host_browser_clear_data, crate::companion::install_companion, crate::companion::install_companion_from_device, crate::companion::install_managed_herdr, crate::companion::remove_managed_herdr, crate::companion::managed_herdr_offer, crate::companion::install_setup_managed_herdr, crate::companion::check_companion_update, crate::companion::rollback_companion, crate::companion::hooks::companion_hooks, crate::companion::hooks::companion_hook_discovery, crate::companion::setup::companion_setup, crate::acp_sessions::acp_open, crate::acp_sessions::acp_resume];
                handler(invoke)
            })
            .build(tauri::generate_context!(test = true))
            .unwrap();
        app.manage(crate::ssh::AppState::new(directory.path().into()).unwrap());
        app.manage(crate::local::LocalState::default());
        app.manage(crate::acp_sessions::AcpSessions::default());
        let authority = app.vault().access();
        authority
            .initialize(true, true, "synthetic native IPC".into())
            .unwrap();
        let window = tauri::WebviewWindowBuilder::new(
            &app,
            "main",
            tauri::WebviewUrl::App("index.html".into()),
        )
        .build()
        .unwrap();
        let request = |nonce: Option<&str>| {
            let mut headers = tauri::http::HeaderMap::new();
            if let Some(nonce) = nonce {
                headers.insert("x-lazysh-access", nonce.parse().unwrap());
            }
            fixture_request("list_hosts", headers)
        };
        let protected_requests = |nonce: Option<&str>| {
            let mut read = request(nonce);
            read.cmd = "get_companion_settings".into();
            read.body =
                tauri::ipc::InvokeBody::Json(serde_json::json!({"sessionId":"not-connected"}));
            let mut update = request(nonce);
            update.cmd = "update_companion_settings".into();
            update.body = tauri::ipc::InvokeBody::Json(
                serde_json::json!({"sessionId":"not-connected","settings":{"expectedRevision":0,"transcriptDiscoveryEnabled":false,"recordedUsageEnabled":false,"deviceToolsEnabled":false}}),
            );
            let mut browser = request(nonce);
            browser.cmd = "get_host_browser_settings".into();
            browser.body =
                tauri::ipc::InvokeBody::Json(serde_json::json!({"sessionId":"not-connected"}));
            let mut browser_update = request(nonce);
            browser_update.cmd = "update_host_browser_settings".into();
            browser_update.body = tauri::ipc::InvokeBody::Json(
                serde_json::json!({"sessionId":"not-connected","settings":{"expectedRevision":0,"hostBrowserEnabled":false}}),
            );
            let mut browser_clear = request(nonce);
            browser_clear.cmd = "host_browser_clear_data".into();
            browser_clear.body =
                tauri::ipc::InvokeBody::Json(serde_json::json!({"sessionId":"not-connected"}));
            let mut installer = request(nonce);
            installer.cmd = "install_companion".into();
            installer.body = tauri::ipc::InvokeBody::Json(
                serde_json::json!({"sessionId":"not-connected","progress":"__CHANNEL__:17"}),
            );
            let mut fallback = request(nonce);
            fallback.cmd = "install_companion_from_device".into();
            fallback.body = installer.body.clone();
            let mut check = request(nonce);
            check.cmd = "check_companion_update".into();
            check.body =
                tauri::ipc::InvokeBody::Json(serde_json::json!({"sessionId":"not-connected"}));
            let mut rollback = request(nonce);
            rollback.cmd = "rollback_companion".into();
            rollback.body = tauri::ipc::InvokeBody::Json(
                serde_json::json!({"sessionId":"not-connected","expectedPrevious":"1.0.0","progress":"__CHANNEL__:17"}),
            );
            let mut managed = request(nonce);
            managed.cmd = "install_managed_herdr".into();
            managed.body = installer.body.clone();
            let mut removal = request(nonce);
            removal.cmd = "remove_managed_herdr".into();
            removal.body = check.body.clone();
            let mut offer = request(nonce);
            offer.cmd = "managed_herdr_offer".into();
            offer.body = check.body.clone();
            let mut selection = request(nonce);
            selection.cmd = "install_setup_managed_herdr".into();
            selection.body = installer.body.clone();
            let mut hooks = request(nonce);
            hooks.cmd = "companion_hooks".into();
            hooks.body = tauri::ipc::InvokeBody::Json(
                serde_json::json!({"sessionId":"not-connected","request":{"agent":"codex","action":"status","profileRoot":"/owned/selected"}}),
            );
            let mut discovery = request(nonce);
            discovery.cmd = "companion_hook_discovery".into();
            discovery.body =
                tauri::ipc::InvokeBody::Json(serde_json::json!({"sessionId":"not-connected"}));
            let mut acp = request(nonce);
            acp.cmd = "acp_open".into();
            acp.body = tauri::ipc::InvokeBody::Json(
                serde_json::json!({"hostSession":"not-connected","cwd":"/owned"}),
            );
            let mut setup = request(nonce);
            setup.cmd = "companion_setup".into();
            setup.body = tauri::ipc::InvokeBody::Json(
                serde_json::json!({"sessionId":"not-connected","request":{"action":"check"}}),
            );
            [
                acp,
                read,
                update,
                browser,
                browser_update,
                browser_clear,
                installer,
                fallback,
                check,
                rollback,
                managed,
                removal,
                offer,
                selection,
                hooks,
                discovery,
                setup,
            ]
        };
        let resume_request = |nonce: Option<&str>| {
            let mut value = request(nonce);
            value.cmd = "acp_resume".into();
            value.body = tauri::ipc::InvokeBody::Json(
                serde_json::json!({"hostSession":"not-connected","id":"not-owned"}),
            );
            value
        };
        let rejected = |nonce: Option<&str>| {
            assert!(
                tauri::test::get_ipc_response(&window, resume_request(nonce))
                    .unwrap_err()
                    .is_string()
            );
            for request in protected_requests(nonce) {
                let error = tauri::test::get_ipc_response(&window, request).unwrap_err();
                assert!(
                    error.is_string(),
                    "invalid access must be denied before the protected backend"
                );
            }
        };
        let admitted = |nonce: &str| {
            let resume =
                tauri::test::get_ipc_response(&window, resume_request(Some(nonce))).unwrap_err();
            assert_eq!(resume["kind"], "invalid_input");
            for request in protected_requests(Some(nonce)) {
                let installer = request.cmd.starts_with("install_");
                let error = tauri::test::get_ipc_response(&window, request).unwrap_err();
                if installer {
                    assert!(error.get("phase").is_some_and(serde_json::Value::is_null));
                }
                assert_eq!(
                    error["kind"], "disconnected",
                    "valid access must reach the real protected handler: {error}"
                );
            }
        };
        rejected(None);
        assert!(tauri::test::get_ipc_response(&window, request(None)).is_err());
        authority
            .authorize(authority.generation().unwrap())
            .unwrap();
        let old = authority.status().unwrap().nonce.unwrap();
        admitted(&old);
        assert!(tauri::test::get_ipc_response(&window, request(Some(&old))).is_ok());
        authority.background().unwrap();
        rejected(Some(&old));
        assert!(tauri::test::get_ipc_response(&window, request(Some(&old))).is_err());
        authority.foreground().unwrap();
        authority
            .authorize(authority.generation().unwrap())
            .unwrap();
        rejected(Some(&old));
        rejected(None);
        admitted(authority.status().unwrap().nonce.as_deref().unwrap());
        assert!(tauri::test::get_ipc_response(&window, request(Some(&old))).is_err());
        assert!(tauri::test::get_ipc_response(&window, request(None)).is_err());
        assert!(tauri::test::get_ipc_response(
            &window,
            request(authority.status().unwrap().nonce.as_deref())
        )
        .is_ok());
    }
    #[tokio::test]
    async fn queued_configuration_never_freshens_its_proof_read_after_reunlock() {
        let state = AccessState::default();
        state.initialize(true, true, "synthetic".into()).unwrap();
        state.authorize(state.generation().unwrap()).unwrap();
        let access = state
            .lease(state.status().unwrap().nonce.as_deref())
            .unwrap();
        let operations = tauri_plugin_lazysh_vault::CredentialOperations::default();
        let operation = operations.begin();
        let reads = Arc::new(AtomicU64::new(0));
        let observed = reads.clone();
        let (release, queued) = tokio::sync::oneshot::channel();
        let worker = tokio::spawn(async move {
            queued.await.unwrap();
            configuration_start(&access, &operation)?;
            observed.fetch_add(1, Ordering::SeqCst);
            Ok::<_, String>(())
        });
        state.background().unwrap();
        operations.cancel();
        state.foreground().unwrap();
        state.authorize(state.generation().unwrap()).unwrap();
        release.send(()).unwrap();
        assert!(worker.await.unwrap().is_err());
        assert_eq!(reads.load(Ordering::SeqCst), 0);
    }
}
