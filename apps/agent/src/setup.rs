//! `setup` and `uninstall`: one idempotent command over the browser shim and the lifecycle hooks, plus the small
//! record of what the user opted into. Repair and removal touch only what the record names.
use crate::{
    browser::{self, ShimCommand},
    hook_setup::{self, AgentProfile},
    private_json, Error, Result,
};
use clap::{ArgGroup, Args, ValueEnum};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

const FILE: &str = "setup.json";
const LOCK: &str = "setup.lock";
const MAX_HOOKS: usize = 16;

#[derive(Args)]
#[command(group(ArgGroup::new("mode").required(true).args(["check", "apply", "repair"])))]
pub struct SetupArgs {
    /// Report the state of every item and of the record; changes nothing.
    #[arg(long)]
    check: bool,
    /// Apply the selected items (the browser shim when none is selected) and record them.
    #[arg(long)]
    apply: bool,
    /// Re-apply only the recorded items that went stale, as after a companion update.
    #[arg(long)]
    repair: bool,
    /// With `--apply`: the browser shim.
    #[arg(long, requires = "apply")]
    shim: bool,
    /// With `--apply`: lifecycle hooks for these detected agents.
    #[arg(long, value_enum, num_args = 1.., requires = "apply")]
    hooks: Vec<AgentProfile>,
    /// Print the machine-readable report the app reads.
    #[arg(long)]
    pub json: bool,
}
#[derive(Args)]
pub struct UninstallArgs {
    /// Also delete the companion and its leftovers from the managed directory, once everything else is removed.
    #[arg(long)]
    pub purge: bool,
    /// Print the machine-readable report the app reads.
    #[arg(long)]
    pub json: bool,
}

/// What the user opted into, in the companion state directory.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Record {
    schema_version: u8,
    shim: bool,
    hooks: Vec<String>,
    /// The companion version that last ran a repair.
    repaired_version: Option<String>,
}
impl Default for Record {
    fn default() -> Self {
        Self {
            schema_version: 1,
            shim: false,
            hooks: Vec::new(),
            repaired_version: None,
        }
    }
}
impl Record {
    fn load(directory: &Path) -> Result<Self> {
        private_json::read_or_default(directory, FILE, |record: &Self| {
            record.schema_version == 1 && record.hooks.len() <= MAX_HOOKS
        })
    }
    fn consented(&self) -> bool {
        self.shim || !self.hooks.is_empty()
    }
    /// Replace the file under its lock; an empty record removes it.
    fn store(&self, directory: &Path) -> Result<()> {
        let _lock = private_json::lock(directory, LOCK)?.ok_or(Error::Settings("SetupBusy"))?;
        if *self == Self::default() {
            return match std::fs::remove_file(directory.join(FILE)) {
                Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error.into()),
                _ => Ok(()),
            };
        }
        let bytes = serde_json::to_vec(self).map_err(|_| Error::InvalidArgument)?;
        private_json::write(directory, FILE, &bytes)
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Mode {
    Check,
    Apply,
    Remove,
}
/// One item's report row and whether it ended as asked.
type Row = (Value, bool);

fn failed(error: &Error) -> Row {
    let state = if error.class() == "BrowserUnsupported" {
        "unsupported"
    } else {
        "failed"
    };
    (json!({"state": state, "reason": error.class()}), false)
}

fn shim_row(mode: Mode) -> Row {
    let command = match mode {
        Mode::Check => ShimCommand::Status,
        Mode::Apply => ShimCommand::Install,
        Mode::Remove => ShimCommand::Uninstall,
    };
    let report = match browser::shim(command) {
        Ok(report) => report,
        Err(error) => return failed(&error),
    };
    let has = |rows: &Value, state: &str| {
        rows.as_array()
            .into_iter()
            .flatten()
            .any(|row| row["state"] == state)
    };
    let complete = report["complete"] != false;
    let state = match mode {
        Mode::Apply if complete => "installed",
        Mode::Remove if complete => "absent",
        Mode::Check if report["installed"] == true => "installed",
        Mode::Check
            if has(&report["shims"]["entries"], "present")
                || has(&report["startup"], "current") =>
        {
            "partial"
        }
        Mode::Check => "absent",
        _ => "partial",
    };
    (json!({"state": state, "detail": report}), complete)
}

/// Detected agents with managed setup, each with its first existing profile directory.
fn detected() -> Vec<(AgentProfile, PathBuf)> {
    let Ok(found) = hook_setup::run(hook_setup::Command::Discover { schema_version: 6 }) else {
        return Vec::new();
    };
    let rows = found["agents"].as_array().into_iter().flatten();
    rows.filter(|row| row["setup"] == "managed")
        .filter_map(|row| {
            let agent = AgentProfile::from_str(row["agent"].as_str()?, true).ok()?;
            let directory = row["profiles"]
                .as_array()?
                .iter()
                .find(|p| p["state"] == "directory")?;
            Some((agent, PathBuf::from(directory["path"].as_str()?)))
        })
        .collect()
}
impl AgentProfile {
    fn name(self) -> String {
        self.to_possible_value()
            .map(|value| value.get_name().to_owned())
            .unwrap_or_default()
    }
}

fn hook_row(agent: AgentProfile, mode: Mode, found: &[(AgentProfile, PathBuf)]) -> Row {
    let name = agent.name();
    let Some(root) = found
        .iter()
        .find(|(known, _)| known.name() == name)
        .map(|(_, root)| root.clone())
    else {
        return (
            json!({"agent": name, "state": "missingProfile"}),
            mode == Mode::Check,
        );
    };
    let target = || hook_setup::Target {
        agent,
        profile_root: root.clone(),
    };
    let row = |state: &str, extra: Value| {
        let mut row = json!({"agent": name, "profileRoot": root, "state": state});
        row["detail"] = extra;
        row
    };
    let status = match hook_setup::run(hook_setup::Command::Status { target: target() }) {
        Ok(status) => status,
        Err(error) => return (row("failed", json!({"reason": error.class()})), false),
    };
    if status["supported"] == false {
        return (
            row("unsupported", json!({"reason": status["reason"]})),
            mode == Mode::Check,
        );
    }
    let current = status["state"].as_str().unwrap_or("absent");
    if current == "conflict" {
        return (row("conflict", Value::Null), mode == Mode::Check);
    }
    let (plan, wanted) = match mode {
        Mode::Check => {
            return (
                row(current, json!({"installPlan": status["installPlan"]})),
                true,
            )
        }
        Mode::Apply => (&status["installPlan"], "installed"),
        Mode::Remove => (&status["removePlan"], "absent"),
    };
    let Some(expected_plan) = plan.as_str().map(str::to_owned) else {
        return (row("failed", json!({"reason": status["reason"]})), false);
    };
    let command = if mode == Mode::Apply {
        hook_setup::Command::Install {
            target: target(),
            expected_plan,
        }
    } else {
        hook_setup::Command::Remove {
            target: target(),
            expected_plan,
        }
    };
    match hook_setup::run(command) {
        Ok(done) => {
            let ok = done["outcome"]["status"] != "uncertain";
            (
                row(if ok { wanted } else { "failed" }, done["outcome"].clone()),
                ok,
            )
        }
        Err(error) => (row("failed", json!({"reason": error.class()})), false),
    }
}

fn report(action: &str, record: &Record, items: Value, complete: bool) -> Value {
    json!({
        "schemaVersion": 1, "action": action, "version": env!("CARGO_PKG_VERSION"), "complete": complete,
        "recorded": {"shim": record.shim, "hooks": record.hooks}, "items": items,
    })
}

/// Run one `setup` mode. The record is written first so a partial apply stays repairable.
pub fn setup(args: &SetupArgs) -> Result<Value> {
    let directory = crate::state_directory()?;
    let mut record = Record::load(&directory)?;
    if args.check {
        let (shim, _) = shim_row(Mode::Check);
        let found = detected();
        let hooks: Vec<Value> = found
            .iter()
            .map(|(agent, _)| hook_row(*agent, Mode::Check, &found).0)
            .collect();
        return Ok(report(
            "check",
            &record,
            json!({"shim": shim, "hooks": hooks}),
            true,
        ));
    }
    if args.apply {
        let shim = args.shim || args.hooks.is_empty();
        record.shim |= shim;
        for agent in &args.hooks {
            if !record.hooks.contains(&agent.name()) {
                record.hooks.push(agent.name());
            }
        }
        record.store(&directory)?;
        let (shim_report, shim_ok) = if shim {
            shim_row(Mode::Apply)
        } else {
            (Value::Null, true)
        };
        let found = detected();
        let rows: Vec<Row> = args
            .hooks
            .iter()
            .map(|agent| hook_row(*agent, Mode::Apply, &found))
            .collect();
        let complete = shim_ok && rows.iter().all(|(_, ok)| *ok);
        let hooks: Vec<Value> = rows.into_iter().map(|(row, _)| row).collect();
        return Ok(report(
            "apply",
            &record,
            json!({"shim": shim_report, "hooks": hooks}),
            complete,
        ));
    }
    repair(&directory, record)
}

/// Re-apply the recorded items only. A host that never opted in is left exactly as it is.
fn repair(directory: &Path, mut record: Record) -> Result<Value> {
    let (shim, shim_ok) = if record.shim {
        shim_row(Mode::Apply)
    } else {
        (Value::Null, true)
    };
    let found = detected();
    let rows: Vec<Row> = record
        .hooks
        .iter()
        .filter_map(|name| AgentProfile::from_str(name, true).ok())
        .map(|agent| hook_row(agent, Mode::Apply, &found))
        .collect();
    let complete = shim_ok && rows.iter().all(|(_, ok)| *ok);
    let hooks: Vec<Value> = rows.into_iter().map(|(row, _)| row).collect();
    if record.consented() {
        record.repaired_version = Some(env!("CARGO_PKG_VERSION").to_owned());
        record.store(directory)?;
    }
    Ok(report(
        "repair",
        &record,
        json!({"shim": shim, "hooks": hooks}),
        complete,
    ))
}

/// The first `snapshot` of a new companion version repairs the host once; every failure is left for `setup --repair`.
pub fn repair_after_update(directory: &Path) {
    if let Ok(record) = Record::load(directory) {
        if record.consented()
            && record.repaired_version.as_deref() != Some(env!("CARGO_PKG_VERSION"))
        {
            let _ = repair(directory, record);
        }
    }
}

/// Remove exactly the recorded items. What fails stays recorded, so a second run finishes it.
pub fn uninstall(purge: bool) -> Result<Value> {
    let directory = crate::state_directory()?;
    let mut record = Record::load(&directory)?;
    let (shim, mut complete) = if record.shim {
        shim_row(Mode::Remove)
    } else {
        (Value::Null, true)
    };
    record.shim = !complete && record.shim;
    let found = detected();
    let mut hooks = Vec::new();
    for name in std::mem::take(&mut record.hooks) {
        let Ok(agent) = AgentProfile::from_str(&name, true) else {
            continue;
        };
        let (row, ok) = hook_row(agent, Mode::Remove, &found);
        // An agent whose profile is gone has nothing left to remove.
        if !ok && row["state"] != "missingProfile" {
            record.hooks.push(name);
            complete = false;
        }
        hooks.push(row);
    }
    record.repaired_version = None;
    if !record.consented() {
        record = Record::default();
    }
    let mut value = report(
        "uninstall",
        &record,
        json!({"shim": shim, "hooks": hooks}),
        complete,
    );
    value["complete"] = json!(complete);
    record.store(&directory)?;
    // Only a removal that ended as asked deletes the companion, so a failed one can still be finished by it.
    if purge && complete {
        let purged = crate::installation::purge().is_ok();
        value["complete"] = json!(purged);
        value["purged"] = json!(purged);
    } else if purge {
        value["purged"] = json!(false);
    }
    Ok(value)
}

/// A short human summary of a report.
pub fn render(report: &Value) -> String {
    let mut text = format!(
        "{}: {}\n",
        report["action"].as_str().unwrap_or("?"),
        if report["complete"] == true {
            "ok"
        } else {
            "incomplete"
        }
    );
    let shim = &report["items"]["shim"];
    if !shim.is_null() {
        text += &format!(
            "  browser shim: {}\n",
            shim["state"].as_str().unwrap_or("?")
        );
    }
    for hook in report["items"]["hooks"].as_array().into_iter().flatten() {
        text += &format!(
            "  hooks {}: {}\n",
            hook["agent"].as_str().unwrap_or("?"),
            hook["state"].as_str().unwrap_or("?")
        );
    }
    text
}
