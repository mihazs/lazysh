#[cfg(any(target_os = "linux", target_os = "macos", windows))]
use crate::managed_directory::{open, Directory};
use crate::{Error, Result};
#[cfg(any(target_os = "linux", target_os = "macos", windows))]
use serde_json::{json, Value};
#[cfg(any(target_os = "linux", target_os = "macos", windows))]
use std::io::{BufRead, BufReader, Read, Seek};
use std::{fs::File, path::Path};

/// Bind state and journal to retained, no-follow directories before admitting this session.
#[cfg(any(target_os = "linux", target_os = "macos", windows))]
pub(super) fn open(path: &Path) -> Result<File> {
    let main = path.parent().ok_or(Error::InvalidArgument)?;
    let agents = main.parent().ok_or(Error::InvalidArgument)?;
    let session = agents.parent().ok_or(Error::InvalidArgument)?;
    if path.file_name().is_none_or(|name| name != "wire.jsonl")
        || main.file_name().is_none_or(|name| name != "main")
        || agents.file_name().is_none_or(|name| name != "agents")
    {
        return Err(Error::InvalidArgument);
    }
    let id = session
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|id| id.starts_with("session_") && id.len() <= 256)
        .ok_or(Error::InvalidArgument)?;
    let session_dir = Directory::profile(session)?;
    let agents_dir = session_dir.child("agents", false)?;
    let main_dir = agents_dir.child("main", false)?;
    let state = session_dir.open_file("state.json", open::READ)?;
    let metadata = state.metadata()?;
    if !metadata.is_file() {
        return Err(Error::InvalidArgument);
    }
    super::check_owner(&metadata)?;
    let mut bytes = Vec::new();
    state.take(65_537).read_to_end(&mut bytes)?;
    if bytes.len() > 65_536 {
        return Err(Error::InvalidArgument);
    }
    let state: Value = serde_json::from_slice(&bytes).map_err(|_| Error::InvalidArgument)?;
    if state["version"] != 2 || state["id"] != id || state["agents"]["main"]["type"] != "main" {
        return Err(Error::InvalidArgument);
    }
    let home = state["agents"]["main"]["homedir"]
        .as_str()
        .map(Path::new)
        .ok_or(Error::InvalidArgument)?;
    if !home.is_absolute()
        || !matches!((home.canonicalize(), main.canonicalize()), (Ok(left), Ok(right)) if left == right)
    {
        return Err(Error::InvalidArgument);
    }
    let mut file = main_dir.open_file("wire.jsonl", open::READ)?;
    let metadata = file.metadata()?;
    if !metadata.is_file() {
        return Err(Error::InvalidArgument);
    }
    super::check_owner(&metadata)?;
    let mut header = Vec::new();
    BufReader::new(&mut file)
        .take(65_537)
        .read_until(b'\n', &mut header)?;
    if header.len() > 65_536 || header.last() != Some(&b'\n') {
        return Err(Error::InvalidArgument);
    }
    let header: Value = serde_json::from_slice(&header).map_err(|_| Error::InvalidArgument)?;
    if header["type"] != "metadata"
        || header["protocol_version"] != "1.5"
        || header["min_protocol_version"] != "1.5"
    {
        return Err(Error::InvalidArgument);
    }
    session_dir.check()?;
    agents_dir.check()?;
    main_dir.check()?;
    file.rewind()?;
    Ok(file)
}

#[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
pub(super) fn open(_: &Path) -> Result<File> {
    Err(Error::InvalidArgument)
}

#[cfg(any(target_os = "linux", target_os = "macos", windows))]
/// shortcut: a journal larger than this is not scanned for its goal, so the goal reads as unknown; raise it or index the journal if real sessions outgrow it.
const MAX_GOAL_SCAN: u64 = 64 * 1024 * 1024;

/// The `session` object of a Kimi Code journal: the goal its durable `goal.create`, `goal.update`,
/// `goal.clear` and `forked` records leave, folded the way Kimi's own replay does. Absent is unknown
/// or no goal; an oversized, unreadable or concurrently rewritten journal reports nothing.
#[cfg(any(target_os = "linux", target_os = "macos", windows))]
pub(super) fn session(path: &Path) -> Option<Value> {
    let file = open(path).ok()?;
    if file.metadata().ok()?.len() > MAX_GOAL_SCAN {
        return None;
    }
    let mut reader = BufReader::new(file);
    let mut goal: Option<Value> = None;
    loop {
        let line = super::read_record_line(&mut reader).ok()?;
        if line.is_empty() {
            break;
        }
        if line.last() != Some(&b'\n') {
            break;
        }
        if !(contains(&line, b"goal.") || contains(&line, b"forked")) {
            continue;
        }
        let Ok(record) = serde_json::from_slice::<Value>(&line) else {
            continue;
        };
        if record["agentId"] != "main" {
            continue;
        }
        let at = record["time"]
            .as_i64()
            .and_then(chrono::DateTime::from_timestamp_millis)
            .map(|time| time.to_rfc3339_opts(chrono::SecondsFormat::Millis, true));
        match record["type"].as_str() {
            Some("goal.create") => {
                goal = record["objective"].as_str().map(|objective| {
                    let mut state = json!({"objective": objective, "status": "active"});
                    budget(&mut state, &record);
                    stamp(&mut state, at);
                    state
                });
            }
            Some("goal.update") => {
                if let Some(state) = goal.as_mut() {
                    update(state, &record, at);
                }
            }
            Some("goal.clear" | "forked") => goal = None,
            _ => {}
        }
    }
    let goal = goal.filter(|goal| {
        goal["objective"]
            .as_str()
            .is_some_and(|text| !text.trim().is_empty() && text.len() <= 16_384)
    })?;
    Some(json!({"goal": goal}))
}

#[cfg(any(target_os = "linux", target_os = "macos", windows))]
fn contains(line: &[u8], needle: &[u8]) -> bool {
    line.windows(needle.len()).any(|window| window == needle)
}

#[cfg(any(target_os = "linux", target_os = "macos", windows))]
fn budget(goal: &mut Value, record: &Value) {
    if let Some(tokens) = record["budgetLimits"]["tokenBudget"].as_u64() {
        goal["tokenBudget"] = json!(tokens);
    }
}

#[cfg(any(target_os = "linux", target_os = "macos", windows))]
fn update(goal: &mut Value, record: &Value, at: Option<String>) {
    if let Some(objective) = record["objective"].as_str() {
        goal["objective"] = json!(objective);
    }
    if let Some(status) = record["status"]
        .as_str()
        .filter(|status| ["active", "paused", "blocked", "complete"].contains(status))
    {
        goal["status"] = json!(status);
    }
    if let Some(tokens) = record["tokensUsed"].as_u64() {
        goal["tokensUsed"] = json!(tokens);
    }
    if let Some(millis) = record["wallClockMs"].as_u64() {
        goal["timeUsedSeconds"] = json!(millis / 1000);
    }
    budget(goal, record);
    stamp(goal, at);
}

#[cfg(any(target_os = "linux", target_os = "macos", windows))]
fn stamp(goal: &mut Value, at: Option<String>) {
    if let Some(at) = at {
        goal["updatedAt"] = json!(at);
    }
}

#[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
pub(super) fn session(_: &Path) -> Option<serde_json::Value> {
    None
}
