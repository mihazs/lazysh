//! Host setup (#3939): the companion's one `setup` command, as closed commands over the protected SSH channel or on
//! this device. The request is a closed set, the response is parsed strictly and only states the interface needs
//! leave this module: the companion's `detail` names paths in the user's home that nothing here has a use for. A
//! companion that predates `setup` is a typed result, not an error, so the interface can offer to update it.
use super::{hooks::Agent, *};
use crate::{host::Host, local::LocalState};
use serde::de::IgnoredAny;

/// The largest report read: twelve agents with their outcomes stay far below it.
const LIMIT: usize = 128 * 1024;
/// The companion records at most this many agents.
const MAX_HOOKS: usize = 16;
const SKILLS: &str = " --skills";
/// What the usage error of an older `lazysh-agent` (2) or a missing one (126, 127) exits with.
const UNKNOWN_COMMAND: [u32; 3] = [2, 126, 127];

#[derive(Debug, Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    /// Reports every item and the record; changes nothing.
    Check {},
    /// Applies the browser shim and/or the hooks of these detected agents, and records them.
    Apply {
        #[serde(default)]
        shim: bool,
        #[serde(default)]
        hooks: Vec<Agent>,
    },
    /// Re-applies only what the record names and went stale.
    Repair {},
    /// Removes the shim and the recorded hooks and forgets the opt-in; `purge` then also deletes the companion's
    /// own managed directory, which the user confirmed separately.
    Uninstall {
        #[serde(default)]
        purge: bool,
    },
}
impl Request {
    /// The one command line and the `action` its report must carry.
    fn command(&self) -> Result<(String, &'static str)> {
        Ok(match self {
            Self::Check {} => ("lazysh-agent setup --check --json".into(), "check"),
            Self::Repair {} => ("lazysh-agent setup --repair --json".into(), "repair"),
            Self::Uninstall { purge } => (
                format!(
                    "lazysh-agent uninstall --json{}",
                    if *purge { " --purge" } else { "" }
                ),
                "uninstall",
            ),
            Self::Apply { shim, hooks } => {
                let mut names: Vec<&str> = hooks.iter().map(|agent| agent.name()).collect();
                names.sort_unstable();
                names.dedup();
                if (!shim && names.is_empty()) || names.len() > MAX_HOOKS {
                    return Err(error(
                        "invalid_request",
                        "Choose what to set up on this host",
                    ));
                }
                let mut line = String::from("lazysh-agent setup --apply --json");
                if *shim {
                    line += " --shim";
                }
                if !names.is_empty() {
                    line += &format!(" --hooks {}", names.join(" "));
                }
                // The card that asked lists the product skills with these two agents.
                if names.iter().any(|name| matches!(*name, "claude" | "codex")) {
                    line += SKILLS;
                }
                (line, "apply")
            }
        })
    }
}

/// A short word the companion wrote (its version, a closed failure class): bounded, never free text.
#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(try_from = "String")]
pub struct Token(String);
impl TryFrom<String> for Token {
    type Error = &'static str;
    fn try_from(text: String) -> std::result::Result<Self, Self::Error> {
        let word = |c: char| c.is_ascii_alphanumeric() || "._+-".contains(c);
        if (1..=64).contains(&text.len()) && text.chars().all(word) {
            Ok(Self(text))
        } else {
            Err("invalid token")
        }
    }
}

#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ShimState {
    Installed,
    Partial,
    Absent,
    Failed,
    Unsupported,
}
#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum HookState {
    Absent,
    Prepared,
    Configured,
    Removed,
    Installed,
    Conflict,
    Unsupported,
    MissingProfile,
    Failed,
}
#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ShimItem {
    state: ShimState,
    reason: Option<Token>,
    #[serde(default, skip_serializing)]
    detail: Option<IgnoredAny>,
}
#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HookItem {
    agent: Agent,
    state: HookState,
    /// The profile directory to hand to `companion_hooks`, when the agent was detected.
    profile_root: Option<String>,
    #[serde(default, skip_serializing)]
    detail: Option<IgnoredAny>,
}
#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Recorded {
    shim: bool,
    hooks: Vec<Agent>,
}
#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Items {
    /// `None` when this run did not touch the shim.
    shim: Option<ShimItem>,
    hooks: Vec<HookItem>,
}
#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Report {
    schema_version: u8,
    action: String,
    /// The companion's version.
    version: Token,
    /// False when an item did not end as asked; the report still says which.
    complete: bool,
    recorded: Recorded,
    items: Items,
    /// Only an `uninstall --purge` says whether the managed directory was deleted.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    purged: Option<bool>,
}
#[derive(Debug, PartialEq, Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum Outcome {
    /// The host's companion has no `setup` yet: nothing was changed. Update it first.
    CompanionTooOld,
    Report(Report),
}

fn invalid() -> SshError {
    error("invalid_output", "Invalid host setup response")
}
/// `text` as the report of `action`, or why it is not one.
fn parse(text: &str, action: &str) -> Result<Report> {
    if text.len() > LIMIT {
        return Err(error("invalid_output", "Host setup response is too large"));
    }
    let report: Report = serde_json::from_str(text.trim()).map_err(|_| invalid())?;
    let roots_ok = report
        .items
        .hooks
        .iter()
        .filter_map(|row| row.profile_root.as_deref())
        .all(|root| root.len() <= 4096 && !root.chars().any(char::is_control));
    if report.schema_version != 1
        || report.action != action
        || report.recorded.hooks.len() > MAX_HOOKS
        || report.items.hooks.len() > MAX_HOOKS
        || !roots_ok
    {
        return Err(invalid());
    }
    Ok(report)
}
/// What one run of the companion means. An incomplete run exits non-zero after printing its report, which is data.
fn interpret(output: ssh::ExecOutput, action: &str) -> Result<Outcome> {
    if let Ok(text) = std::str::from_utf8(&output.stdout) {
        match parse(text, action) {
            Ok(report) => return Ok(Outcome::Report(report)),
            // Garbage on a successful run is the companion's fault; on a failed one the exit says more.
            Err(error) if output.status == Some(0) => return Err(error),
            Err(_) => {}
        }
    }
    let silent = output.stdout.iter().all(u8::is_ascii_whitespace);
    if silent
        && output
            .status
            .is_some_and(|code| UNKNOWN_COMMAND.contains(&code))
    {
        return Ok(Outcome::CompanionTooOld);
    }
    ssh::check_exit(output.status, &output.stderr)?;
    Err(invalid())
}

/// A companion whose `setup` predates `--skills` answers like one without `setup`: the line without it still
/// sets up everything else.
fn older_line<'a>(outcome: &Outcome, line: &'a str) -> Option<&'a str> {
    line.strip_suffix(SKILLS)
        .filter(|_| *outcome == Outcome::CompanionTooOld)
}

#[tauri::command]
pub async fn companion_setup(
    state: State<'_, AppState>,
    local: State<'_, LocalState>,
    session_id: String,
    request: Request,
    access: AccessLease,
) -> std::result::Result<Guarded<Outcome>, GuardedError<SshError>> {
    access
        .run(async {
            let (line, action) = request.command()?;
            let host = Host::resolve(&state, &local, &session_id, &access).await?;
            // Hooks are bound to the companion's own path, so it runs from a lasting one (see `hooks`).
            let answer = host
                .companion_status_at(&access, line.clone(), true)
                .await?;
            let outcome = interpret(answer, action)?;
            match older_line(&outcome, &line) {
                Some(line) => interpret(
                    host.companion_status_at(&access, line.into(), true).await?,
                    action,
                ),
                None => Ok(outcome),
            }
        })
        .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    fn output(status: u32, stdout: &str, stderr: &str) -> ssh::ExecOutput {
        ssh::ExecOutput {
            status: Some(status),
            stdout: stdout.into(),
            stderr: stderr.into(),
        }
    }
    fn report(action: &str) -> Value {
        json!({
            "schemaVersion": 1, "action": action, "version": "1.2.3", "complete": true,
            "recorded": {"shim": true, "hooks": ["claude"]},
            "items": {
                "shim": {"state": "installed", "detail": {"shims": {"entries": [{"path": "/home/me/.local/bin/xdg-open"}]}}},
                "hooks": [
                    {"agent": "claude", "profileRoot": "/home/me/.claude", "state": "configured", "detail": {"installPlan": "a"}},
                    {"agent": "codex", "state": "missingProfile"}
                ]
            }
        })
    }
    fn parsed(value: &Value, action: &str) -> Result<Report> {
        parse(&value.to_string(), action)
    }

    #[test]
    fn each_request_is_one_fixed_command_line() {
        let request = |value: Value| serde_json::from_value::<Request>(value).unwrap();
        let line = |value: Value| request(value).command().unwrap().0;
        assert_eq!(
            line(json!({"action": "check"})),
            "lazysh-agent setup --check --json"
        );
        assert_eq!(
            line(json!({"action": "repair"})),
            "lazysh-agent setup --repair --json"
        );
        assert_eq!(
            line(json!({"action": "apply", "shim": true})),
            "lazysh-agent setup --apply --json --shim"
        );
        assert_eq!(
            line(json!({"action": "apply", "hooks": ["codex", "kimi-code", "claude", "codex"]})),
            "lazysh-agent setup --apply --json --hooks claude codex kimi-code --skills"
        );
        assert_eq!(
            line(json!({"action": "apply", "hooks": ["gemini"]})),
            "lazysh-agent setup --apply --json --hooks gemini"
        );
        assert_eq!(
            line(json!({"action": "apply", "shim": true, "hooks": ["claude"]})),
            "lazysh-agent setup --apply --json --shim --hooks claude --skills"
        );
        assert_eq!(
            line(json!({"action": "uninstall"})),
            "lazysh-agent uninstall --json"
        );
        assert_eq!(
            line(json!({"action": "uninstall", "purge": true})),
            "lazysh-agent uninstall --json --purge"
        );
    }
    #[test]
    fn a_request_outside_the_closed_set_is_refused() {
        for value in [
            json!({"action": "uninstall", "purge": "yes"}),
            json!({"action": "uninstall", "hooks": ["claude"]}),
            json!({"action": "check", "purge": true}),
            json!({"action": "check", "shim": true}),
            json!({"action": "apply", "hooks": ["claude; id"]}),
            json!({"action": "apply", "agent": "claude"}),
            json!({}),
        ] {
            assert!(serde_json::from_value::<Request>(value).is_err());
        }
        let empty = Request::Apply {
            shim: false,
            hooks: vec![],
        };
        assert_eq!(empty.command().unwrap_err().kind(), "invalid_request");
    }

    #[test]
    fn a_report_keeps_the_states_and_drops_the_hosts_paths() {
        let report = parsed(&report("check"), "check").unwrap();
        let shown = serde_json::to_value(Outcome::Report(report)).unwrap();
        assert_eq!(
            shown,
            json!({
                "status": "report", "schemaVersion": 1, "action": "check", "version": "1.2.3", "complete": true,
                "recorded": {"shim": true, "hooks": ["claude"]},
                "items": {
                    "shim": {"state": "installed", "reason": null},
                    "hooks": [
                        {"agent": "claude", "state": "configured", "profileRoot": "/home/me/.claude"},
                        {"agent": "codex", "state": "missingProfile", "profileRoot": null}
                    ]
                }
            })
        );
    }
    #[test]
    fn a_purged_removal_says_so_and_nothing_else_may_add_fields() {
        let mut value = report("uninstall");
        value["purged"] = json!(true);
        let shown = serde_json::to_value(parsed(&value, "uninstall").unwrap()).unwrap();
        assert_eq!(shown["purged"], true);
        assert!(
            serde_json::to_value(parsed(&report("check"), "check").unwrap())
                .unwrap()
                .get("purged")
                .is_none()
        );
        value["purged"] = json!("yes");
        assert!(parsed(&value, "uninstall").is_err());
    }
    #[test]
    fn a_run_that_left_the_shim_alone_has_no_shim_item() {
        let mut value = report("apply");
        value["items"]["shim"] = Value::Null;
        assert_eq!(parsed(&value, "apply").unwrap().items.shim, None);
    }
    #[test]
    fn a_failed_item_carries_only_its_closed_reason() {
        let mut value = report("apply");
        value["items"]["shim"] = json!({"state": "failed", "reason": "BrowserNoHome"});
        let shown = serde_json::to_value(parsed(&value, "apply").unwrap()).unwrap();
        assert_eq!(shown["items"]["shim"]["reason"], "BrowserNoHome");
        value["items"]["shim"]["reason"] = json!("no home: /home/me");
        assert!(parsed(&value, "apply").is_err());
    }

    #[test]
    fn malformed_or_unknown_responses_are_rejected() {
        let with = |edit: &dyn Fn(&mut Value)| {
            let mut value = report("check");
            edit(&mut value);
            parsed(&value, "check").unwrap_err().kind().to_owned()
        };
        assert_eq!(with(&|v| v["schemaVersion"] = json!(2)), "invalid_output");
        assert_eq!(with(&|v| v["action"] = json!("apply")), "invalid_output");
        assert_eq!(with(&|v| v["extra"] = json!(1)), "invalid_output");
        assert_eq!(with(&|v| v["complete"] = json!("yes")), "invalid_output");
        assert_eq!(with(&|v| v["version"] = json!("1 2")), "invalid_output");
        assert_eq!(
            with(&|v| v["items"]["shim"]["state"] = json!("running")),
            "invalid_output"
        );
        assert_eq!(
            with(&|v| v["items"]["hooks"][0]["agent"] = json!("vim")),
            "invalid_output"
        );
        assert_eq!(
            with(&|v| v["items"]["hooks"][0]["state"] = json!("maybe")),
            "invalid_output"
        );
        assert_eq!(
            with(&|v| v["items"]["hooks"][0]["profileRoot"] = json!("/a\nb")),
            "invalid_output"
        );
        assert_eq!(
            with(&|v| v["recorded"]["hooks"] = json!(vec!["claude"; 17])),
            "invalid_output"
        );
        for text in ["", "not JSON", "[]", "{}", "null"] {
            assert!(parse(text, "check").is_err(), "{text:?}");
        }
        assert!(parse(&" ".repeat(LIMIT + 1), "check").is_err());
    }

    #[test]
    fn a_complete_run_is_a_report() {
        let text = report("apply").to_string();
        let outcome = interpret(output(0, &text, ""), "apply").unwrap();
        assert!(matches!(outcome, Outcome::Report(report) if report.complete));
    }
    #[test]
    fn an_incomplete_run_still_delivers_its_report() {
        let mut value = report("apply");
        value["complete"] = json!(false);
        value["items"]["shim"] = json!({"state": "partial"});
        let outcome = interpret(output(1, &value.to_string(), "SetupIncomplete"), "apply");
        assert!(matches!(outcome.unwrap(), Outcome::Report(report) if !report.complete));
    }
    #[test]
    fn a_companion_without_setup_is_too_old_not_broken() {
        for status in [2, 126, 127] {
            assert_eq!(
                interpret(
                    output(status, "", "unrecognized subcommand 'setup'"),
                    "check"
                )
                .unwrap(),
                Outcome::CompanionTooOld
            );
        }
        assert_eq!(
            serde_json::to_value(Outcome::CompanionTooOld).unwrap(),
            json!({"status": "companionTooOld"})
        );
    }
    #[test]
    fn only_a_refused_skills_flag_is_retried_without_it() {
        let line = "lazysh-agent setup --apply --json --hooks claude --skills";
        assert_eq!(
            older_line(&Outcome::CompanionTooOld, line),
            Some("lazysh-agent setup --apply --json --hooks claude")
        );
        let done = interpret(output(0, &report("apply").to_string(), ""), "apply").unwrap();
        assert_eq!(older_line(&done, line), None);
        assert_eq!(
            older_line(
                &Outcome::CompanionTooOld,
                "lazysh-agent setup --check --json"
            ),
            None
        );
    }
    #[test]
    fn a_failure_without_a_report_stays_an_error() {
        let failed = interpret(
            output(1, "", "lazysh-agent: IoError: operation failed"),
            "check",
        );
        assert_eq!(failed.unwrap_err().kind(), "remote_command_failed");
        // Output that is not a report is never mistaken for "too old", whatever the exit.
        let noisy = interpret(output(2, "usage: lazysh-agent", ""), "check");
        assert_eq!(noisy.unwrap_err().kind(), "remote_command_failed");
        let garbage = interpret(output(0, "welcome back", ""), "check");
        assert_eq!(garbage.unwrap_err().kind(), "invalid_output");
        let wrong = interpret(output(0, &report("check").to_string(), ""), "apply");
        assert_eq!(wrong.unwrap_err().kind(), "invalid_output");
    }
}
