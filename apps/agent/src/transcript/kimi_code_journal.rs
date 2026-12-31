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
/// shortcut: a journal larger than this is not scanned, so its goal reads as unknown and undone turns stay shown; raise it or index the journal if real sessions outgrow it.
const MAX_SCAN: u64 = 64 * 1024 * 1024;

/// What only a read of the whole journal can tell a page of it.
#[derive(Default)]
pub(super) struct Journal {
    /// The `session.goal` the durable records leave. Absent is unknown or no goal.
    pub goal: Option<Value>,
    /// Plan mode is its own pair of records, apart from the permission mode: once a journal holds one, `plan` while it
    /// is on, else the permission mode it returns to. Absent leaves each page's own `permission.set_mode`.
    pub mode: Option<String>,
    /// Byte ranges of the turns `/undo` removed from the conversation; the records stay in the file.
    pub undone: Vec<std::ops::Range<u64>>,
    /// Byte offsets of the `Write` calls that made a new file. Their results do not say so.
    pub created: std::collections::HashSet<u64>,
}

/// The goal its `goal.create`, `goal.update`, `goal.clear` and `forked` records leave, folded the way
/// Kimi's own replay does, and the turns each `context.undone` record drops: everything from the
/// `turn.prompt` of its `fromTurnId` up to itself. A `file_history.tracked` record with no backup `key`
/// means the file was missing just before the `Write` of the same step. An oversized, unreadable or concurrently
/// rewritten journal reports nothing.
#[cfg(any(target_os = "linux", target_os = "macos", windows))]
pub(super) fn scan(path: &Path) -> Journal {
    read(path).unwrap_or_default()
}

#[cfg(any(target_os = "linux", target_os = "macos", windows))]
fn read(path: &Path) -> Option<Journal> {
    let file = open(path).ok()?;
    if file.metadata().ok()?.len() > MAX_SCAN {
        return None;
    }
    let mut reader = BufReader::new(file);
    let mut goal: Option<Value> = None;
    let mut turns: Vec<(u64, u64)> = Vec::new();
    let mut undone = Vec::new();
    let mut created = std::collections::HashSet::new();
    let mut missing: Vec<String> = Vec::new();
    let mut permission = None;
    let mut plan = None;
    let mut next = 0;
    loop {
        let line = super::read_record_line(&mut reader).ok()?;
        if line.is_empty() {
            break;
        }
        if line.last() != Some(&b'\n') {
            break;
        }
        let offset = next;
        next += line.len() as u64;
        if ![
            &b"goal."[..],
            b"forked",
            b"turn.prompt",
            b"context.undone",
            b"plan_mode.",
            b"permission.set_mode",
            b"file_history.tracked",
            b"step.begin",
            b"\"Write\"",
        ]
        .iter()
        .any(|needle| contains(&line, needle))
        {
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
            Some("turn.prompt") => {
                if let Some(turn) = record["turnId"].as_u64() {
                    turns.push((turn, offset));
                }
            }
            Some("context.undone") => {
                if let Some(from) = record["fromTurnId"].as_u64() {
                    if let Some(&(_, start)) = turns.iter().find(|(turn, _)| *turn >= from) {
                        undone.push(start..offset);
                    }
                }
            }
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
            // Completing a goal records `complete` and then clears it at once; the outcome stays shown, as the other agents'
            // does. A `/goal cancel` only ever clears a goal that has not completed.
            Some("goal.clear") if goal.as_ref().is_some_and(|g| g["status"] == "complete") => {}
            Some("goal.clear" | "forked") => goal = None,
            Some("permission.set_mode") => {
                permission = super::session_info::label(&record["mode"]).map(str::to_owned);
            }
            Some("plan_mode.enter") => plan = Some(true),
            Some("plan_mode.cancel" | "plan_mode.exit") => plan = Some(false),
            // An oversized file also has no backup, but it exists.
            Some("file_history.tracked")
                if record["entry"]["key"].is_null() && record["entry"]["oversize"] != true =>
            {
                missing.extend(record["path"].as_str().map(str::to_owned));
            }
            Some("context.append_loop_event") => {
                let event = &record["event"];
                if event["type"] == "step.begin" {
                    missing.clear();
                } else if event["type"] == "tool.call" && event["name"] == "Write" {
                    // The tracked path is relative to the working folder; the call's may be absolute.
                    let target = event["args"]["path"].as_str().map(Path::new);
                    let at = target
                        .and_then(|target| missing.iter().position(|path| target.ends_with(path)));
                    if let Some(at) = at {
                        missing.swap_remove(at);
                        created.insert(offset);
                    }
                }
            }
            _ => {}
        }
    }
    let goal = goal.filter(|goal| {
        goal["objective"]
            .as_str()
            .is_some_and(|text| !text.trim().is_empty() && text.len() <= 16_384)
    });
    let mode = plan.map(|on| match permission {
        _ if on => "plan".to_owned(),
        Some(permission) => permission,
        None => "default".to_owned(),
    });
    Some(Journal {
        goal,
        mode,
        undone,
        created,
    })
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
pub(super) fn scan(_: &Path) -> Journal {
    Journal::default()
}
