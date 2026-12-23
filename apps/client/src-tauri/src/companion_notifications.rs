//! Host switches the companion keeps in their own file with their own revision, so each is read and written by its
//! own commands and never travels with `settings.json`: the notification policy (nested-agent suppression, quiet
//! while the host desktop is unlocked) and whether the host allows account quota reads.
use crate::{
    app_lock::{AccessLease, Guarded, GuardedError},
    host::Host,
    local::LocalState,
    ssh::{AppState, Result, SshError},
};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use tauri::State;

const MAX_REVISION: u64 = 9_007_199_254_740_991;
const LIMIT: usize = 4096;

/// What differs between two such files: how an answer is checked and how a refusal is told apart.
trait HostPolicy: DeserializeOwned {
    /// The failure kind of an answer or revision this app does not accept.
    const INVALID: &'static str;
    /// The failure kind the panel turns into "update the host companion".
    const COMPANION_REQUIRED: &'static str;
    fn version(&self) -> (u8, u64);
}
impl HostPolicy for Policy {
    const INVALID: &'static str = "notification_policy";
    const COMPANION_REQUIRED: &'static str = "notification_policy_companion_required";
    fn version(&self) -> (u8, u64) {
        (self.schema_version, self.revision)
    }
}
impl HostPolicy for QuotaPolicy {
    const INVALID: &'static str = "account_quota_policy";
    const COMPANION_REQUIRED: &'static str = "account_quota_policy_companion_required";
    fn version(&self) -> (u8, u64) {
        (self.schema_version, self.revision)
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Policy {
    schema_version: u8,
    revision: u64,
    nested_agent_suppression_enabled: bool,
    suppress_while_desktop_unlocked: bool,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PolicyUpdate {
    expected_revision: u64,
    nested_agent_suppression_enabled: bool,
    suppress_while_desktop_unlocked: bool,
}
/// The whole file as `usage-collection` prints it; the collector's own fields are changed by `usage-collector`.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct QuotaPolicy {
    schema_version: u8,
    revision: u64,
    account_quota_enabled: bool,
    collector_enabled: bool,
    collector_interval_minutes: u32,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct QuotaPolicyUpdate {
    expected_revision: u64,
    account_quota_enabled: bool,
}
/// Bounded, strict and versioned, like every other settings file the companion answers with.
fn parse<P: HostPolicy>(text: &str) -> Result<P> {
    let policy = (text.len() <= LIMIT)
        .then(|| serde_json::from_str::<P>(text).ok())
        .flatten()
        .filter(|policy| matches!(policy.version(), (1, 0..=MAX_REVISION)));
    policy.ok_or_else(|| SshError::new(P::INVALID, "Unsupported host policy"))
}
/// A companion that predates the subcommand fails with clap's unknown-subcommand usage error. That is the one
/// failure the panel treats as "update the companion"; every other failure keeps the companion's own text.
fn companion_required<P: HostPolicy>(error: SshError) -> SshError {
    if error.kind() == "remote_command_failed"
        && error
            .message()
            .starts_with("error: unrecognized subcommand")
    {
        return SshError::new(
            P::COMPANION_REQUIRED,
            "Update the host companion to change these switches",
        );
    }
    error
}
fn revision<P: HostPolicy>(expected: u64) -> Result<u64> {
    if expected >= MAX_REVISION {
        return Err(SshError::new(P::INVALID, "Invalid host policy revision"));
    }
    Ok(expected)
}
fn command(update: Option<&PolicyUpdate>) -> Result<String> {
    let Some(update) = update else {
        return Ok("lazysh-agent settings notifications show".into());
    };
    let expected = revision::<Policy>(update.expected_revision)?;
    Ok(format!("lazysh-agent settings notifications update --expected-revision {expected} --nested-agent-suppression-enabled {} --suppress-while-desktop-unlocked {}", update.nested_agent_suppression_enabled, update.suppress_while_desktop_unlocked))
}
fn quota_command(update: Option<&QuotaPolicyUpdate>) -> Result<String> {
    let Some(update) = update else {
        return Ok("lazysh-agent usage-collection show".into());
    };
    let expected = revision::<QuotaPolicy>(update.expected_revision)?;
    Ok(format!("lazysh-agent usage-collection update --expected-revision {expected} --account-quota-enabled {}", update.account_quota_enabled))
}
async fn run<P: HostPolicy>(
    state: &AppState,
    local: &LocalState,
    session_id: &str,
    command: Result<String>,
    access: &AccessLease,
) -> Result<P> {
    let command = command?;
    let host = Host::resolve(state, local, session_id, access).await?;
    parse(
        &host
            .companion(access, command)
            .await
            .map_err(companion_required::<P>)?,
    )
}
#[tauri::command]
pub async fn get_notification_policy(
    state: State<'_, AppState>,
    local: State<'_, LocalState>,
    session_id: String,
    access: AccessLease,
) -> std::result::Result<Guarded<Policy>, GuardedError<SshError>> {
    access
        .run(run(&state, &local, &session_id, command(None), &access))
        .await
}
#[tauri::command]
pub async fn update_notification_policy(
    state: State<'_, AppState>,
    local: State<'_, LocalState>,
    session_id: String,
    policy: PolicyUpdate,
    access: AccessLease,
) -> std::result::Result<Guarded<Policy>, GuardedError<SshError>> {
    access
        .run(run(
            &state,
            &local,
            &session_id,
            command(Some(&policy)),
            &access,
        ))
        .await
}
#[tauri::command]
pub async fn get_account_quota_policy(
    state: State<'_, AppState>,
    local: State<'_, LocalState>,
    session_id: String,
    access: AccessLease,
) -> std::result::Result<Guarded<QuotaPolicy>, GuardedError<SshError>> {
    access
        .run(run(
            &state,
            &local,
            &session_id,
            quota_command(None),
            &access,
        ))
        .await
}
#[tauri::command]
pub async fn update_account_quota_policy(
    state: State<'_, AppState>,
    local: State<'_, LocalState>,
    session_id: String,
    policy: QuotaPolicyUpdate,
    access: AccessLease,
) -> std::result::Result<Guarded<QuotaPolicy>, GuardedError<SshError>> {
    access
        .run(run(
            &state,
            &local,
            &session_id,
            quota_command(Some(&policy)),
            &access,
        ))
        .await
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn commands_only_format_typed_values_and_refuse_an_unrepresentable_revision() {
        let update = |expected_revision| PolicyUpdate {
            expected_revision,
            nested_agent_suppression_enabled: true,
            suppress_while_desktop_unlocked: false,
        };
        assert_eq!(
            command(None).unwrap(),
            "lazysh-agent settings notifications show"
        );
        assert_eq!(
            command(Some(&update(3))).unwrap(),
            "lazysh-agent settings notifications update --expected-revision 3 --nested-agent-suppression-enabled true --suppress-while-desktop-unlocked false"
        );
        assert!(command(Some(&update(MAX_REVISION))).is_err());
    }
    #[test]
    fn the_policy_is_read_only_exactly_as_the_companion_prints_it() {
        // Stdout of `settings notifications show` and `update` (keys in the order the companion prints them).
        for printed in [
            r#"{"nestedAgentSuppressionEnabled":false,"revision":0,"schemaVersion":1,"suppressWhileDesktopUnlocked":false}"#,
            r#"{"nestedAgentSuppressionEnabled":true,"revision":2,"schemaVersion":1,"suppressWhileDesktopUnlocked":true}"#,
        ] {
            assert!(parse::<Policy>(printed).is_ok(), "{printed}");
        }
        for text in [
            r#"{"schemaVersion":2,"revision":0,"nestedAgentSuppressionEnabled":false,"suppressWhileDesktopUnlocked":false}"#,
            r#"{"schemaVersion":1,"revision":9007199254740992,"nestedAgentSuppressionEnabled":false,"suppressWhileDesktopUnlocked":false}"#,
            r#"{"schemaVersion":1,"revision":0,"nestedAgentSuppressionEnabled":"false","suppressWhileDesktopUnlocked":false}"#,
            r#"{"schemaVersion":1,"revision":0,"nestedAgentSuppressionEnabled":false}"#,
            // The three switches never travel with this file.
            r#"{"schemaVersion":1,"revision":0,"nestedAgentSuppressionEnabled":false,"suppressWhileDesktopUnlocked":false,"deviceToolsEnabled":true}"#,
        ] {
            assert!(parse::<Policy>(text).is_err(), "{text}");
        }
        assert!(parse::<Policy>(&" ".repeat(LIMIT + 1)).is_err());
    }
    #[test]
    fn only_the_unknown_subcommand_usage_error_of_an_old_companion_asks_for_an_update() {
        // Verbatim stderr of a companion that predates the subcommand (checked against a build of main before it).
        let old = SshError::new(
            "remote_command_failed",
            "error: unrecognized subcommand 'notifications'\n\nUsage: lazysh-agent settings <COMMAND>\n\nFor more information, try '--help'.",
        );
        assert_eq!(
            companion_required::<Policy>(old).kind(),
            Policy::COMPANION_REQUIRED
        );
        for error in [
            SshError::new("remote_command_failed", "NotificationPolicyConflict"),
            SshError::new("remote_command_failed", "NotificationPolicyBusy"),
            SshError::new("disconnected", "error: unrecognized subcommand"),
        ] {
            let kind = error.kind();
            assert_eq!(companion_required::<Policy>(error).kind(), kind);
        }
    }
    #[test]
    fn the_account_quota_switch_formats_typed_values_and_reads_the_companion_answer_strictly() {
        let update = |expected_revision| QuotaPolicyUpdate {
            expected_revision,
            account_quota_enabled: false,
        };
        assert_eq!(
            quota_command(None).unwrap(),
            "lazysh-agent usage-collection show"
        );
        assert_eq!(
            quota_command(Some(&update(3))).unwrap(),
            "lazysh-agent usage-collection update --expected-revision 3 --account-quota-enabled false"
        );
        assert!(quota_command(Some(&update(MAX_REVISION))).is_err());
        let printed = r#"{"accountQuotaEnabled":true,"collectorEnabled":true,"collectorIntervalMinutes":30,"revision":0,"schemaVersion":1}"#;
        assert!(parse::<QuotaPolicy>(printed).is_ok());
        for text in [
            printed.replace("\"schemaVersion\":1", "\"schemaVersion\":2"),
            printed.replace("\"accountQuotaEnabled\":true,", ""),
            printed.replace('{', "{\"extra\":1,"),
        ] {
            assert!(parse::<QuotaPolicy>(&text).is_err(), "{text}");
        }
    }
}
