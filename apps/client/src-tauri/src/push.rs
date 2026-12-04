//! App-facing push commands participate in the same foreground authority.
use crate::app_lock::{AccessLease, Guarded, GuardedError};
use tauri::AppHandle;
use tauri_plugin_lazysh_push::{RegistrationStatus, RemoteTap};
type Result = std::result::Result<Guarded<RegistrationStatus>, GuardedError<String>>;
mod consent;
#[tauri::command]
pub async fn push_take_open(
    access: AccessLease,
    app: AppHandle,
) -> std::result::Result<Guarded<RemoteTap>, GuardedError<String>> {
    access
        .run(tauri_plugin_lazysh_push::take_remote_tap(app))
        .await
}

#[tauri::command]
pub async fn push_ack_open(
    access: AccessLease,
    app: AppHandle,
    receipt_id: String,
) -> std::result::Result<Guarded<()>, GuardedError<String>> {
    access
        .run(tauri_plugin_lazysh_push::ack_remote_tap(app, receipt_id))
        .await
}

#[tauri::command]
pub fn push_registration_status(access: AccessLease, app: AppHandle) -> Result {
    access.run_sync(|| tauri_plugin_lazysh_push::commands::push_registration_status(app))
}
#[tauri::command]
pub async fn push_registration_register(access: AccessLease, app: AppHandle) -> Result {
    access
        .run(tauri_plugin_lazysh_push::commands::push_registration_register(app))
        .await
}
#[tauri::command]
pub async fn push_registration_provider(
    access: AccessLease,
    app: AppHandle,
    provider: String,
) -> Result {
    access
        .run(tauri_plugin_lazysh_push::commands::push_registration_provider(app, provider))
        .await
}
#[tauri::command]
pub async fn push_registration_enroll(access: AccessLease, app: AppHandle) -> Result {
    access
        .run(tauri_plugin_lazysh_push::commands::push_registration_enroll(app))
        .await
}
#[tauri::command]
pub async fn push_registration_disable(access: AccessLease, app: AppHandle) -> Result {
    access
        .run(tauri_plugin_lazysh_push::commands::push_registration_disable(app))
        .await
}
#[tauri::command]
pub async fn push_registration_display(access: AccessLease, app: AppHandle) -> Result {
    let permit = consent::register(access.clone()).map_err(|error| access.error(error))?;
    access
        .run(
            tauri_plugin_lazysh_push::commands::push_registration_display(
                app,
                permit.token.clone(),
            ),
        )
        .await
}
