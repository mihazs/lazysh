use crate::app_lock::{AccessLease, Guarded, GuardedError};
use crate::host::Host;
use crate::local::LocalState;
use crate::ssh::{AppState, Result, SshError};
use serde::{Deserialize, Serialize};
use tauri::State;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Settings {
    schema_version: u8,
    revision: u64,
    transcript_discovery_enabled: bool,
    recorded_usage_enabled: bool,
    device_tools_enabled: bool,
    /// Whether the companion updates itself when a newer app connects; absent from a companion
    /// that predates `lazysh-agent auto-update`.
    #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
    auto_update: Option<AutoUpdate>,
}
#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Policy {
    Off,
    Notify,
    Install,
}
/// `lazysh-agent auto-update status`. A newer companion may say more; only these fields are used.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AutoUpdate {
    #[serde(skip_serializing)]
    schema_version: u8,
    revision: u64,
    policy: Policy,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AutoUpdateChange {
    expected_revision: u64,
    policy: Policy,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Update {
    expected_revision: u64,
    transcript_discovery_enabled: bool,
    recorded_usage_enabled: bool,
    device_tools_enabled: bool,
    #[serde(default)]
    auto_update: Option<AutoUpdateChange>,
}
/// What `get_companion_settings` answers: the settings, and the feature switches when the companion has them.
#[derive(Serialize)]
pub struct SettingsView {
    #[serde(flatten)]
    settings: Settings,
    features: Option<HostFeatures>,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HostFeatures {
    schema_version: u8,
    revision: u64,
    simulator_streaming_enabled: bool,
    port_scan_enabled: bool,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FeaturesUpdate {
    expected_revision: u64,
    simulator_streaming_enabled: bool,
    port_scan_enabled: bool,
}
const MAX_REVISION: u64 = 9_007_199_254_740_991;
/// Bounded, strict and versioned: the same limits for every settings file the companion answers with.
fn strict<T: serde::de::DeserializeOwned>(
    text: &str,
    header: impl Fn(&T) -> (u8, u64),
) -> Result<T> {
    if text.len() > 4096 {
        return Err(SshError::new(
            "companion_settings",
            "Host settings exceed their limit",
        ));
    }
    let value: T = serde_json::from_str(text)?;
    let (schema_version, revision) = header(&value);
    if schema_version != 1 || revision > MAX_REVISION {
        return Err(SshError::new(
            "companion_settings",
            "Unsupported host settings schema",
        ));
    }
    Ok(value)
}
fn parse(text: &str) -> Result<Settings> {
    strict(text, |settings: &Settings| {
        (settings.schema_version, settings.revision)
    })
}
fn expected_revision(revision: u64) -> Result<u64> {
    if revision >= MAX_REVISION {
        return Err(SshError::new(
            "companion_settings",
            "Invalid settings revision",
        ));
    }
    Ok(revision)
}
fn update_command(settings: &Update) -> Result<String> {
    Ok(format!("lazysh-agent settings update --expected-revision {} --transcript-discovery-enabled {} --recorded-usage-enabled {} --device-tools-enabled {}",expected_revision(settings.expected_revision)?,settings.transcript_discovery_enabled,settings.recorded_usage_enabled,settings.device_tools_enabled))
}
fn parse_features(text: &str) -> Result<HostFeatures> {
    strict(text, |features: &HostFeatures| {
        (features.schema_version, features.revision)
    })
}
fn features_command(update: &FeaturesUpdate) -> Result<String> {
    Ok(format!("lazysh-agent settings features update --expected-revision {} --simulator-streaming-enabled {} --port-scan-enabled {}",expected_revision(update.expected_revision)?,update.simulator_streaming_enabled,update.port_scan_enabled))
}
/// What a companion without `settings features` prints, so an absent or older one reads as "no host switches".
const FEATURES_COMPANION_REQUIRED: &str = "lazysh-host-features-companion-required-v1";
/// `None` when the companion cannot say: the host has none, or an older one. Both switches then count as enabled.
/// This desktop's own companion is the app's version, so it always has them.
async fn read_features(host: &Host, access: &AccessLease) -> Result<Option<HostFeatures>> {
    let line = "lazysh-agent settings features show";
    let session = match host {
        Host::Remote(session) => session,
        #[cfg(desktop)]
        Host::Local(_) => {
            // No local companion (or one without the switches) means no switches: a local session still scans.
            return match host.companion(access, line.into()).await {
                Ok(text) => parse_features(&text).map(Some),
                Err(error) if error.kind() == "remote_command_failed" => Ok(None),
                Err(error) => Err(error),
            };
        }
    };
    let unix = crate::companion::positive_unix(session, access).await?;
    let command = crate::companion::required_command(
        session,
        line.into(),
        FEATURES_COMPANION_REQUIRED,
        access,
    )
    .await?;
    match crate::ssh::exec_for_access(session, command, access).await {
        Ok(text) if text.trim() == FEATURES_COMPANION_REQUIRED => Ok(None),
        Ok(text) => parse_features(&text).map(Some),
        // Only a positively identified Unix host proves that a failing companion is a real error.
        Err(error) if !unix && error.kind() == "remote_command_failed" => Ok(None),
        Err(error) => Err(error),
    }
}
fn parse_auto_update(text: &str) -> Result<AutoUpdate> {
    let value: AutoUpdate = serde_json::from_str(text.trim())?;
    if text.len() > 4096 || value.schema_version != 1 || value.revision > 9_007_199_254_740_991 {
        return Err(SshError::new(
            "companion_settings",
            "Unsupported auto-update response",
        ));
    }
    Ok(value)
}
fn auto_update_command(change: &AutoUpdateChange) -> Result<String> {
    if change.expected_revision >= 9_007_199_254_740_991 {
        return Err(SshError::new(
            "companion_settings",
            "Invalid settings revision",
        ));
    }
    let policy = match change.policy {
        Policy::Off => "off",
        Policy::Notify => "notify",
        Policy::Install => "install",
    };
    Ok(format!(
        "lazysh-agent auto-update set --expected-revision {} --policy {policy}",
        change.expected_revision
    ))
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Schedule {
    schema_version: u8,
    revision: u64,
    policy: Policy,
    channel: Channel,
    interval_hours: u32,
    window: Option<String>,
    timer: Timer,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Channel {
    Stable,
    Prerelease,
}
#[derive(Serialize, Deserialize)]
struct Timer {
    kind: String,
    supported: bool,
    installed: bool,
    enabled: bool,
    drift: bool,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ScheduleChange {
    expected_revision: u64,
    policy: Policy,
    channel: Option<Channel>,
    interval_hours: Option<u32>,
    window: Option<String>,
}
fn valid_window(value: &str) -> bool {
    if value == "none" {
        return true;
    }
    let b = value.as_bytes();
    b.len() == 11
        && b[2] == b':'
        && b[5] == b'-'
        && b[8] == b':'
        && [0, 1, 3, 4, 6, 7, 9, 10]
            .iter()
            .all(|&i| b[i].is_ascii_digit())
        && &value[0..2] < "24"
        && &value[3..5] < "60"
        && &value[6..8] < "24"
        && &value[9..11] < "60"
        && value[0..5] != value[6..11]
}
fn schedule_command(change: &ScheduleChange) -> Result<String> {
    let policy = match change.policy {
        Policy::Off => "off",
        Policy::Notify => "notify",
        Policy::Install => "install",
    };
    let mut command = format!(
        "lazysh-agent auto-update set --expected-revision {} --policy {policy}",
        expected_revision(change.expected_revision)?
    );
    if let Some(channel) = &change.channel {
        command.push_str(match channel {
            Channel::Stable => " --channel stable",
            Channel::Prerelease => " --channel prerelease",
        });
    }
    if let Some(hours) = change.interval_hours {
        if !(1..=720).contains(&hours) {
            return Err(SshError::new(
                "companion_settings",
                "Invalid update interval",
            ));
        }
        command.push_str(&format!(" --interval-hours {hours}"));
    }
    if let Some(window) = &change.window {
        if !valid_window(window) {
            return Err(SshError::new("companion_settings", "Invalid update window"));
        }
        command.push_str(&format!(" --window {window}"));
    }
    Ok(command)
}
fn parse_schedule(text: &str) -> Result<Schedule> {
    if text.len() > 4096 {
        return Err(SshError::new(
            "companion_settings",
            "Unsupported update schedule",
        ));
    }
    let value: Schedule = serde_json::from_str(text)?;
    if value.schema_version != 1
        || value.revision > MAX_REVISION
        || !(1..=720).contains(&value.interval_hours)
        || value
            .window
            .as_deref()
            .is_some_and(|w| w == "none" || !valid_window(w))
        || !matches!(
            value.timer.kind.as_str(),
            "systemd" | "launchd" | "schtasks" | "none"
        )
    {
        return Err(SshError::new(
            "companion_settings",
            "Unsupported update schedule",
        ));
    }
    Ok(value)
}
#[tauri::command]
pub async fn get_companion_schedule(
    state: State<'_, AppState>,
    local: State<'_, LocalState>,
    session_id: String,
    access: AccessLease,
) -> std::result::Result<Guarded<Option<Schedule>>, GuardedError<SshError>> {
    access
        .run(async {
            let host = Host::resolve(&state, &local, &session_id, &access).await?;
            let text = host
                .companion(&access, "lazysh-agent auto-update status".into())
                .await?;
            Ok(parse_schedule(&text).ok())
        })
        .await
}
#[tauri::command]
pub async fn update_companion_schedule(
    state: State<'_, AppState>,
    local: State<'_, LocalState>,
    session_id: String,
    change: ScheduleChange,
    access: AccessLease,
) -> std::result::Result<Guarded<Schedule>, GuardedError<SshError>> {
    access
        .run(async {
            let command = schedule_command(&change)?;
            let host = Host::resolve(&state, &local, &session_id, &access).await?;
            host.companion(&access, command).await?;
            parse_schedule(
                &host
                    .companion(&access, "lazysh-agent auto-update status".into())
                    .await?,
            )
        })
        .await
}
#[tauri::command]
pub async fn set_companion_timer(
    state: State<'_, AppState>,
    local: State<'_, LocalState>,
    session_id: String,
    enabled: bool,
    access: AccessLease,
) -> std::result::Result<Guarded<Schedule>, GuardedError<SshError>> {
    access
        .run(async {
            let host = Host::resolve(&state, &local, &session_id, &access).await?;
            let command = if enabled {
                "lazysh-agent auto-update enable"
            } else {
                "lazysh-agent auto-update disable"
            };
            host.companion(&access, command.into()).await?;
            parse_schedule(
                &host
                    .companion(&access, "lazysh-agent auto-update status".into())
                    .await?,
            )
        })
        .await
}

#[tauri::command]
pub async fn get_companion_settings(
    state: State<'_, AppState>,
    local: State<'_, LocalState>,
    session_id: String,
    access: AccessLease,
) -> std::result::Result<Guarded<SettingsView>, GuardedError<crate::ssh::SshError>> {
    access
        .run(async {
            let host = Host::resolve(&state, &local, &session_id, &access).await?;
            let mut settings = parse(
                &host
                    .companion(&access, "lazysh-agent settings show".into())
                    .await?,
            )?;
            settings.auto_update = current_auto_update(&host, &access).await;
            // Unreadable feature switches must not hide the settings: the panel then offers none.
            let features = read_features(&host, &access).await.unwrap_or(None);
            Ok(SettingsView { settings, features })
        })
        .await
}
/// A companion without `auto-update` fails the command; that is "no such setting", not an error.
async fn current_auto_update(host: &Host, access: &AccessLease) -> Option<AutoUpdate> {
    let text = host
        .companion(access, "lazysh-agent auto-update status".into())
        .await
        .ok()?;
    parse_auto_update(&text).ok()
}

/// A display-only, bounded projection of the companion's update status.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateNotice {
    version: Option<String>,
    available: Option<String>,
}

fn update_notice(text: &str) -> Option<UpdateNotice> {
    if text.len() > 65_536 {
        return None;
    }
    let value: serde_json::Value = serde_json::from_str(text).ok()?;
    if value["schemaVersion"] != 1
        || value["event"] != "result"
        || value["action"] != "status"
        || value["outcome"] != "status"
        || value["exitCode"] != 0
        || !value["error"].is_null()
    {
        return None;
    }
    let version = value["current"]["version"]
        .as_str()
        .filter(|v| lazysh_companion_release::version(v).is_some())
        .map(str::to_owned);
    let check = &value["lastCheck"];
    let available = if matches!(
        value["autoUpdate"]["policy"].as_str(),
        Some("notify" | "install")
    ) && check["available"] == true
        && check.get("error").is_some_and(serde_json::Value::is_null)
    {
        check["latest"].as_str()
            .filter(|v| matches!((version.as_deref().and_then(lazysh_companion_release::version), lazysh_companion_release::version(v)), (Some(current), Some(latest)) if latest > current))
            .map(str::to_owned)
    } else {
        None
    };
    Some(UpdateNotice { version, available })
}

#[tauri::command]
pub async fn companion_update_notice(
    state: State<'_, AppState>,
    local: State<'_, LocalState>,
    session_id: String,
    access: AccessLease,
) -> std::result::Result<Guarded<Option<UpdateNotice>>, GuardedError<SshError>> {
    access
        .run(async {
            let host = Host::resolve(&state, &local, &session_id, &access).await?;
            // Older companions do not have this command; the existing installation flow handles them.
            Ok(host
                .companion(&access, "lazysh-agent update --status --json".into())
                .await
                .ok()
                .and_then(|text| update_notice(&text)))
        })
        .await
}
#[tauri::command]
pub async fn update_companion_settings(
    state: State<'_, AppState>,
    local: State<'_, LocalState>,
    session_id: String,
    settings: Update,
    access: AccessLease,
) -> std::result::Result<Guarded<Settings>, GuardedError<crate::ssh::SshError>> {
    access
        .run(async {
            let command = update_command(&settings)?;
            let change = settings
                .auto_update
                .as_ref()
                .map(auto_update_command)
                .transpose()?;
            let host = Host::resolve(&state, &local, &session_id, &access).await?;
            let mut saved = parse(&host.companion(&access, command).await?)?;
            saved.auto_update = match change {
                Some(command) => Some(parse_auto_update(&host.companion(&access, command).await?)?),
                None => current_auto_update(&host, &access).await,
            };
            Ok(saved)
        })
        .await
}
/// The host's feature switches, or `null` when its companion does not have them.
#[tauri::command]
pub async fn get_host_features(
    state: State<'_, AppState>,
    local: State<'_, LocalState>,
    session_id: String,
    access: AccessLease,
) -> std::result::Result<Guarded<Option<HostFeatures>>, GuardedError<crate::ssh::SshError>> {
    access
        .run(async {
            let host = Host::resolve(&state, &local, &session_id, &access).await?;
            read_features(&host, &access).await
        })
        .await
}
#[tauri::command]
pub async fn update_host_features(
    state: State<'_, AppState>,
    local: State<'_, LocalState>,
    session_id: String,
    features: FeaturesUpdate,
    access: AccessLease,
) -> std::result::Result<Guarded<HostFeatures>, GuardedError<crate::ssh::SshError>> {
    access
        .run(async {
            let command = features_command(&features)?;
            let host = Host::resolve(&state, &local, &session_id, &access).await?;
            parse_features(&host.companion(&access, command).await?)
        })
        .await
}
/// The host browser switch has its own file and revision on the host (`host-browser.json`), so it is read and
/// written by its own commands and never travels with the three switches above.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HostBrowser {
    schema_version: u8,
    revision: u64,
    host_browser_enabled: bool,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HostBrowserUpdate {
    expected_revision: u64,
    host_browser_enabled: bool,
}
fn parse_host_browser(text: &str) -> Result<HostBrowser> {
    strict(text, |settings: &HostBrowser| {
        (settings.schema_version, settings.revision)
    })
}
/// A companion that predates `settings host-browser` (or `host-browser --clear-data`) fails with clap's
/// unknown-subcommand (or unknown-argument) usage error. That is the one failure the panel treats as "update the
/// companion"; every other failure keeps its own text.
fn unsupported_companion(error: SshError) -> SshError {
    if error.kind() == "remote_command_failed"
        && [
            "error: unrecognized subcommand",
            "error: unexpected argument",
        ]
        .iter()
        .any(|usage| error.message().starts_with(usage))
    {
        return SshError::new(
            "host_browser_companion_required",
            "Update the host companion to change the host browser setting",
        );
    }
    error
}
fn host_browser_command(update: Option<&HostBrowserUpdate>) -> Result<String> {
    Ok(match update {
        None => "lazysh-agent settings host-browser show".into(),
        Some(update) => format!(
            "lazysh-agent settings host-browser update --expected-revision {} --host-browser-enabled {}",
            expected_revision(update.expected_revision)?,
            update.host_browser_enabled
        ),
    })
}
async fn run_host_browser(
    state: &AppState,
    local: &LocalState,
    session_id: &str,
    update: Option<&HostBrowserUpdate>,
    access: &AccessLease,
) -> Result<HostBrowser> {
    let command = host_browser_command(update)?;
    let host = Host::resolve(state, local, session_id, access).await?;
    parse_host_browser(
        &host
            .companion(access, command)
            .await
            .map_err(unsupported_companion)?,
    )
}
#[tauri::command]
pub async fn get_host_browser_settings(
    state: State<'_, AppState>,
    local: State<'_, LocalState>,
    session_id: String,
    access: AccessLease,
) -> std::result::Result<Guarded<HostBrowser>, GuardedError<crate::ssh::SshError>> {
    access
        .run(run_host_browser(&state, &local, &session_id, None, &access))
        .await
}
#[tauri::command]
pub async fn update_host_browser_settings(
    state: State<'_, AppState>,
    local: State<'_, LocalState>,
    session_id: String,
    settings: HostBrowserUpdate,
    access: AccessLease,
) -> std::result::Result<Guarded<HostBrowser>, GuardedError<crate::ssh::SshError>> {
    access
        .run(run_host_browser(
            &state,
            &local,
            &session_id,
            Some(&settings),
            &access,
        ))
        .await
}
/// What `lazysh-agent host-browser --clear-data` prints: whether a kept profile existed and was removed.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HostBrowserCleared {
    schema_version: u8,
    cleared: bool,
}
fn parse_cleared(text: &str) -> Result<HostBrowserCleared> {
    strict(text, |cleared: &HostBrowserCleared| {
        (cleared.schema_version, 0)
    })
}
/// **Clear browser data**: removes the profile that Keep profile left on the host. Like the companion's own
/// command it works while the host browser switch is off, and the host refuses it while a browser uses the
/// profile. It sends no value, so there is nothing for the app to store or log.
const CLEAR_DATA: &str = "lazysh-agent host-browser --clear-data";
#[tauri::command]
pub async fn host_browser_clear_data(
    state: State<'_, AppState>,
    local: State<'_, LocalState>,
    session_id: String,
    access: AccessLease,
) -> std::result::Result<Guarded<HostBrowserCleared>, GuardedError<crate::ssh::SshError>> {
    access
        .run(async {
            let host = Host::resolve(&state, &local, &session_id, &access).await?;
            parse_cleared(
                &host
                    .companion(&access, CLEAR_DATA.into())
                    .await
                    .map_err(unsupported_companion)?,
            )
        })
        .await
}
/// What `lazysh-agent host-browser discover` prints: the browsers the user already runs that can be attached to.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HostBrowserDiscovery {
    schema_version: u8,
    browsers: Vec<DiscoveredBrowser>,
}
/// A browser is picked by `id` alone; the companion never prints a port, a path or a process.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct DiscoveredBrowser {
    id: String,
    browser: crate::host_browser::Kind,
    name: String,
}
const DISCOVER: &str = "lazysh-agent host-browser discover";
const MAX_DISCOVERED: usize = 16;
/// Bounded, strict and versioned like every settings answer, and its text fit to show: a longer answer, an
/// unknown field or kind, or an id or name that is not plain text is refused whole, never trimmed.
fn parse_discovery(text: &str) -> Result<HostBrowserDiscovery> {
    let discovery = strict(text, |discovery: &HostBrowserDiscovery| {
        (discovery.schema_version, 0)
    })?;
    let plain = discovery.browsers.len() <= MAX_DISCOVERED
        && discovery.browsers.iter().all(|found| {
            crate::host_browser::valid_browser_id(&found.id)
                && (1..=128).contains(&found.name.chars().count())
                && !found.name.chars().any(char::is_control)
        });
    if !plain {
        return Err(SshError::new(
            "companion_settings",
            "Unsupported host browser discovery",
        ));
    }
    Ok(discovery)
}
/// Lists the browsers the user already runs (Chrome, Chromium, later Firefox). It starts and changes nothing, and
/// the companion refuses it while the host browser switch is off.
#[tauri::command]
pub async fn host_browser_discover(
    state: State<'_, AppState>,
    local: State<'_, LocalState>,
    session_id: String,
    access: AccessLease,
) -> std::result::Result<Guarded<HostBrowserDiscovery>, GuardedError<crate::ssh::SshError>> {
    access
        .run(async {
            let host = Host::resolve(&state, &local, &session_id, &access).await?;
            parse_discovery(
                &host
                    .companion(&access, DISCOVER.into())
                    .await
                    .map_err(unsupported_companion)?,
            )
        })
        .await
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn schedule_commands_validate_untrusted_values_and_never_interpolate_shell_input() {
        let change = |window: Option<&str>, interval_hours| ScheduleChange {
            expected_revision: 3,
            policy: Policy::Install,
            channel: Some(Channel::Stable),
            interval_hours,
            window: window.map(str::to_owned),
        };
        assert_eq!(schedule_command(&change(Some("22:00-06:00"), Some(6))).unwrap(),
            "lazysh-agent auto-update set --expected-revision 3 --policy install --channel stable --interval-hours 6 --window 22:00-06:00");
        for window in [
            "22:00-22:00",
            "25:00-06:00",
            "22:00-06:00;id",
            "éé:00-06:00",
        ] {
            assert!(schedule_command(&change(Some(window), None)).is_err());
        }
        assert!(schedule_command(&change(None, Some(0))).is_err());
        assert!(schedule_command(&change(None, Some(721))).is_err());
        assert!(schedule_command(&change(Some("none"), None)).is_ok());
        let status = r#"{"schemaVersion":1,"revision":3,"policy":"install","channel":"stable","intervalHours":24,"window":null,"timer":{"kind":"systemd","supported":true,"installed":false,"enabled":false,"drift":false}}"#;
        assert!(parse_schedule(status).is_ok());
        assert!(parse_schedule(&status.replace("systemd", "unexpected")).is_err());
        assert!(parse_schedule(&status.replace("24", "0")).is_err());
    }
    #[test]
    fn update_notice_rejects_failed_or_stale_checks() {
        let mut value = serde_json::json!({"schemaVersion":1,"event":"result","action":"status","outcome":"status","exitCode":0,"error":null,"current":{"version":"1.2.3"},"autoUpdate":{"policy":"notify"},"lastCheck":{"available":true,"latest":"1.3.0","error":null}});
        let notice = |v: &serde_json::Value| update_notice(&v.to_string()).unwrap();
        assert_eq!(notice(&value).available.as_deref(), Some("1.3.0"));
        value["lastCheck"]["error"] = serde_json::json!({"kind":"timeout"});
        assert_eq!(notice(&value).available, None);
        value["lastCheck"]["error"] = serde_json::Value::Null;
        value["autoUpdate"]["policy"] = "off".into();
        assert_eq!(notice(&value).available, None);
        value["autoUpdate"]["policy"] = "install".into();
        value["lastCheck"]["latest"] = "1.2.3".into();
        assert_eq!(notice(&value).available, None);
        value["outcome"] = "failed".into();
        assert!(update_notice(&value.to_string()).is_none());
    }
    #[test]
    fn settings_commands_only_format_typed_values_and_require_strict_responses() {
        let update = Update {
            expected_revision: 7,
            transcript_discovery_enabled: false,
            recorded_usage_enabled: true,
            device_tools_enabled: false,
            auto_update: None,
        };
        assert_eq!(update_command(&update).unwrap(),"lazysh-agent settings update --expected-revision 7 --transcript-discovery-enabled false --recorded-usage-enabled true --device-tools-enabled false");
        assert!(parse(r#"{"schemaVersion":1,"revision":1,"transcriptDiscoveryEnabled":false,"recordedUsageEnabled":true,"deviceToolsEnabled":true}"#).is_ok());
        let change = AutoUpdateChange {
            expected_revision: 3,
            policy: Policy::Off,
        };
        assert_eq!(
            auto_update_command(&change).unwrap(),
            "lazysh-agent auto-update set --expected-revision 3 --policy off"
        );
        // A newer companion may report more than the app reads; the app never invents the rest.
        let status = parse_auto_update(
            r#"{"schemaVersion":1,"revision":4,"policy":"install","appUpdate":null,"channel":"stable"}"#,
        )
        .unwrap();
        assert_eq!(
            serde_json::to_value(&status).unwrap(),
            serde_json::json!({"revision":4,"policy":"install"})
        );
        for text in [
            r#"{"schemaVersion":2,"revision":4,"policy":"off"}"#,
            r#"{"schemaVersion":1,"revision":4,"policy":"always"}"#,
            r#"{"schemaVersion":1,"revision":-1,"policy":"off"}"#,
        ] {
            assert!(parse_auto_update(text).is_err(), "{text}");
        }
        for text in [
            r#"{"schemaVersion":2}"#,
            r#"{"schemaVersion":1,"revision":1,"transcriptDiscoveryEnabled":"false","recordedUsageEnabled":true,"deviceToolsEnabled":true}"#,
            r#"{"schemaVersion":1,"revision":1,"transcriptDiscoveryEnabled":false,"recordedUsageEnabled":true,"deviceToolsEnabled":true,"extra":1}"#,
        ] {
            assert!(parse(text).is_err());
        }
    }
    #[test]
    fn feature_commands_only_format_typed_values_and_require_strict_responses() {
        let update = FeaturesUpdate {
            expected_revision: 3,
            simulator_streaming_enabled: false,
            port_scan_enabled: true,
        };
        assert_eq!(features_command(&update).unwrap(),"lazysh-agent settings features update --expected-revision 3 --simulator-streaming-enabled false --port-scan-enabled true");
        assert!(features_command(&FeaturesUpdate {
            expected_revision: MAX_REVISION,
            ..update
        })
        .is_err());
        assert!(parse_features(r#"{"schemaVersion":1,"revision":2,"simulatorStreamingEnabled":false,"portScanEnabled":true}"#).is_ok());
        for text in [
            r#"{"schemaVersion":2,"revision":2,"simulatorStreamingEnabled":false,"portScanEnabled":true}"#,
            r#"{"schemaVersion":1,"revision":2,"simulatorStreamingEnabled":"no","portScanEnabled":true}"#,
            r#"{"schemaVersion":1,"revision":2,"simulatorStreamingEnabled":false,"portScanEnabled":true,"extra":1}"#,
            r#"{"schemaVersion":1,"revision":2,"simulatorStreamingEnabled":false}"#,
        ] {
            assert!(parse_features(text).is_err());
        }
    }
    #[test]
    fn host_browser_commands_only_format_typed_values_and_require_strict_responses() {
        let update = |expected_revision, host_browser_enabled| HostBrowserUpdate {
            expected_revision,
            host_browser_enabled,
        };
        assert_eq!(
            host_browser_command(None).unwrap(),
            "lazysh-agent settings host-browser show"
        );
        assert_eq!(
            host_browser_command(Some(&update(3, true))).unwrap(),
            "lazysh-agent settings host-browser update --expected-revision 3 --host-browser-enabled true"
        );
        assert!(host_browser_command(Some(&update(9_007_199_254_740_991, true))).is_err());
        assert!(parse_host_browser(
            r#"{"schemaVersion":1,"revision":0,"hostBrowserEnabled":false}"#
        )
        .is_ok());
        // Verbatim stdout of `settings host-browser show|update` (keys in the order the companion prints them).
        for printed in [
            r#"{"hostBrowserEnabled":false,"revision":0,"schemaVersion":1}"#,
            r#"{"hostBrowserEnabled":true,"revision":1,"schemaVersion":1}"#,
        ] {
            assert!(parse_host_browser(printed).is_ok(), "{printed}");
        }
        for text in [
            r#"{"schemaVersion":2,"revision":0,"hostBrowserEnabled":false}"#,
            r#"{"schemaVersion":1,"revision":9007199254740992,"hostBrowserEnabled":false}"#,
            r#"{"schemaVersion":1,"revision":0,"hostBrowserEnabled":"false"}"#,
            r#"{"schemaVersion":1,"revision":0}"#,
            // The three switches never travel with this file.
            r#"{"schemaVersion":1,"revision":0,"hostBrowserEnabled":false,"deviceToolsEnabled":true}"#,
        ] {
            assert!(parse_host_browser(text).is_err(), "{text}");
        }
        assert!(parse_host_browser(&" ".repeat(4097)).is_err());
    }
    #[test]
    fn only_the_unknown_subcommand_usage_error_of_an_old_companion_asks_for_an_update() {
        // Verbatim stderr of a released companion 1.1.5 asked for `settings host-browser show`.
        let old = SshError::new(
            "remote_command_failed",
            "error: unrecognized subcommand 'host-browser'\n\nUsage: lazysh-agent settings <COMMAND>\n\nFor more information, try '--help'.",
        );
        assert_eq!(
            unsupported_companion(old).kind(),
            "host_browser_companion_required"
        );
        // A companion with `host-browser` but without `--clear-data`, and one that predates the command.
        for usage in [
            "error: unexpected argument '--clear-data' found\n\nUsage: lazysh-agent host-browser [OPTIONS]",
            "error: unrecognized subcommand 'host-browser'",
        ] {
            assert_eq!(
                unsupported_companion(SshError::new("remote_command_failed", usage)).kind(),
                "host_browser_companion_required"
            );
        }
        for error in [
            SshError::new("remote_command_failed", "SettingsConflict"),
            SshError::new("remote_command_failed", "BrowserProfileInUse"),
            SshError::new("remote_command_failed", "HostBrowserDisabled"),
            SshError::new("disconnected", "error: unrecognized subcommand"),
        ] {
            let kind = error.kind();
            assert_eq!(unsupported_companion(error).kind(), kind);
        }
    }
    #[test]
    fn clear_data_reads_only_the_strict_answer_of_the_companion() {
        // Verbatim stdout of `host-browser --clear-data` (keys in the order the companion prints them).
        for (printed, cleared) in [
            (r#"{"cleared":true,"schemaVersion":1}"#, true),
            (r#"{"cleared":false,"schemaVersion":1}"#, false),
        ] {
            assert_eq!(
                parse_cleared(printed).unwrap().cleared,
                cleared,
                "{printed}"
            );
        }
        for text in [
            r#"{"schemaVersion":2,"cleared":true}"#,
            r#"{"schemaVersion":1,"cleared":"true"}"#,
            r#"{"schemaVersion":1}"#,
            // A path, a count or an address of a profile never reaches the renderer.
            r#"{"schemaVersion":1,"cleared":true,"profile":"/home/user/.local/state/lazysh/host-browser/kept"}"#,
        ] {
            assert!(parse_cleared(text).is_err(), "{text}");
        }
        assert!(parse_cleared(&" ".repeat(4097)).is_err());
    }
    #[test]
    fn discovery_reads_only_the_bounded_strict_answer_of_the_companion() {
        // Verbatim stdout of `host-browser discover` (keys in the order the companion prints them).
        let printed = r#"{"browsers":[{"browser":"chrome","id":"chrome-9222","name":"Google Chrome"}],"schemaVersion":1}"#;
        assert_eq!(
            serde_json::to_value(parse_discovery(printed).unwrap()).unwrap(),
            serde_json::json!({"schemaVersion":1,"browsers":[{"id":"chrome-9222","browser":"chrome","name":"Google Chrome"}]})
        );
        assert!(parse_discovery(r#"{"browsers":[],"schemaVersion":1}"#)
            .unwrap()
            .browsers
            .is_empty());
        let many = |count: usize| {
            let browser = r#"{"id":"chrome-1","browser":"chrome","name":"C"}"#;
            format!(
                r#"{{"schemaVersion":1,"browsers":[{}]}}"#,
                vec![browser; count].join(",")
            )
        };
        assert!(parse_discovery(&many(16)).is_ok());
        assert!(parse_discovery(&many(17)).is_err());
        for text in [
            r#"{"schemaVersion":2,"browsers":[]}"#,
            r#"{"schemaVersion":1}"#,
            r#"{"schemaVersion":1,"browsers":[{"id":"chrome-1","browser":"safari","name":"S"}]}"#,
            // A port, a path or a socket address never reaches the renderer.
            r#"{"schemaVersion":1,"browsers":[{"id":"chrome-1","browser":"chrome","name":"C","port":9222}]}"#,
            r#"{"schemaVersion":1,"browsers":[],"profile":"/home/user/.config/google-chrome"}"#,
            r#"{"schemaVersion":1,"browsers":[{"id":"","browser":"chrome","name":"C"}]}"#,
            r#"{"schemaVersion":1,"browsers":[{"id":"../etc","browser":"chrome","name":"C"}]}"#,
            r#"{"schemaVersion":1,"browsers":[{"id":"chrome-1","browser":"chrome","name":""}]}"#,
            r#"{"schemaVersion":1,"browsers":[{"id":"chrome-1","browser":"chrome","name":"C\u0007"}]}"#,
            r#"{"schemaVersion":1,"browsers":[{"id":"chrome-1","browser":"chrome","name":7}]}"#,
        ] {
            assert!(parse_discovery(text).is_err(), "{text}");
        }
        let long = |field: &str, value: String| {
            parse_discovery(&format!(
                r#"{{"schemaVersion":1,"browsers":[{{"id":"{}","browser":"chrome","name":"{}"}}]}}"#,
                if field == "id" { &value } else { "chrome-1" },
                if field == "name" { &value } else { "C" },
            ))
        };
        assert!(long("id", "a".repeat(65)).is_err());
        assert!(long("name", "n".repeat(129)).is_err());
        assert!(parse_discovery(&" ".repeat(4097)).is_err());
    }
}
