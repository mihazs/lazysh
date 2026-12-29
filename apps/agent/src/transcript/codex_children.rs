//! Ties a Codex sub-agent's work row to its own rollout.
//!
//! Codex writes each sub-agent's conversation to its own `rollout-<time>-<thread>.jsonl` in the same Codex home as its
//! parent's, in a day directory of the spawn day or later. The file is taken only when it is a plain file the user owns
//! whose `session_meta` names that thread and names the parent as the thread that spawned it, so a rollout copied
//! in or renamed to look like a child binds to nothing. Anything unreadable, oversized or ambiguous adds nothing.
use super::{codex_lineage, open_transcript, read_record_line_bounded, TranscriptPage};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::BufReader,
    path::{Path, PathBuf},
};

/// `session_meta` carries the base instructions, which run to tens of kilobytes.
const MAX_META: u64 = 2 * 1024 * 1024;
const MAX_ENTRIES: usize = 50_000;
const MAX_LABEL: usize = 60;

pub(crate) fn session_meta(path: &Path) -> Option<Value> {
    let mut reader = BufReader::new(open_transcript(path).ok()?);
    let line = read_record_line_bounded(&mut reader, MAX_META).ok()?;
    let record: Value = serde_json::from_slice(&line).ok()?;
    (record["type"] == "session_meta").then(|| record["payload"].clone())
}

fn label(value: &Value) -> Option<String> {
    let text = value.as_str()?.trim();
    (!text.is_empty()).then(|| {
        text.chars()
            .filter(|c| !c.is_control())
            .take(MAX_LABEL)
            .collect()
    })
}

/// The numeric day directories of `sessions/` from `from` on, as the Codex layout names them (`YYYY/MM/DD`).
fn day_directories(sessions: &Path, from: Option<[u32; 3]>) -> Vec<PathBuf> {
    let numbers = |directory: &Path| -> Vec<(u32, PathBuf)> {
        let mut found: Vec<_> = fs::read_dir(directory)
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|entry| {
                let number = entry.file_name().to_str()?.parse().ok()?;
                let path = entry.path();
                codex_lineage::directory_owned(&path).ok()?;
                Some((number, path))
            })
            .collect();
        found.sort();
        found
    };
    let mut days = Vec::new();
    for (year, year_path) in numbers(sessions) {
        if from.is_some_and(|from| year < from[0]) {
            continue;
        }
        for (month, month_path) in numbers(&year_path) {
            if from.is_some_and(|from| (year, month) < (from[0], from[1])) {
                continue;
            }
            for (day, day_path) in numbers(&month_path) {
                if from.is_none_or(|from| (year, month, day) >= (from[0], from[1], from[2])) {
                    days.push(day_path);
                }
            }
        }
    }
    days
}

/// `[year, month, day]` of the `sessions/YYYY/MM/DD/` directory a rollout is in.
fn parent_day(rollout: &Path) -> Option<[u32; 3]> {
    let day = rollout.parent()?;
    let month = day.parent()?;
    let year = month.parent()?;
    let number = |path: &Path| path.file_name()?.to_str()?.parse().ok();
    Some([number(year)?, number(month)?, number(day)?])
}

/// The sub-agents the event lines of a page name: `(message position, thread)` for each, the thread known from the line itself or
/// from another line naming the same path. The transient `agentThread` of every line is removed.
fn named_lines(page: &mut TranscriptPage) -> Vec<(usize, String)> {
    let mut threads = HashMap::new();
    for message in &page.messages {
        if let (Some(path), Some(thread)) = (
            message["event"]["text"].as_str(),
            message["event"]["agentThread"].as_str(),
        ) {
            threads.insert(path.to_owned(), thread.to_owned());
        }
    }
    let mut lines = Vec::new();
    for (position, message) in page.messages.iter_mut().enumerate() {
        // `get_mut`, not `["event"]`: indexing a mutable value inserts a null `event` into every message that has none.
        let Some(event) = message.get_mut("event").and_then(Value::as_object_mut) else {
            continue;
        };
        let own = event.remove("agentThread");
        let thread = own
            .as_ref()
            .and_then(Value::as_str)
            .or_else(|| threads.get(event["text"].as_str()?).map(String::as_str));
        if let Some(thread) = thread {
            lines.push((position, thread.to_owned()));
        }
    }
    lines
}

/// Adds `childPath` and a `subtitle` (the nickname and role) to the `agent` rows of a Codex page whose own rollout is
/// found, and puts the nickname and role before the path in the event lines that name a sub-agent. `parent` is the
/// rollout the page was read from.
pub(super) fn attach(page: &mut TranscriptPage, parent: &Path) {
    let Some(thread) = page.branch_id.clone() else {
        return;
    };
    let lines = named_lines(page);
    let rows = |page: &TranscriptPage| -> Vec<String> {
        page.work
            .iter()
            .flatten()
            .filter(|item| item["kind"] == "agent")
            .filter_map(|item| item["id"].as_str().map(str::to_owned))
            .collect()
    };
    let wanted: HashSet<String> = rows(page)
        .into_iter()
        .chain(lines.iter().map(|(_, thread)| thread.clone()))
        .collect();
    if wanted.is_empty() {
        return;
    }
    let Ok(home) = codex_lineage::home(parent) else {
        return;
    };
    // A parent resumed or forked from another thread still lists the sub-agents its source spawned.
    let mut parents = HashSet::from([thread]);
    if let Some(meta) = session_meta(parent) {
        parents.extend(
            ["session_id", "forked_from_id"]
                .iter()
                .filter_map(|key| meta[key].as_str().map(str::to_owned)),
        );
    }
    let from = parent_day(parent);
    let sessions = home.join("sessions");
    let mut found: HashMap<String, PathBuf> = HashMap::new();
    let mut ambiguous = HashSet::new();
    let mut examined = 0;
    'days: for day in day_directories(&sessions, from) {
        let Ok(entries) = fs::read_dir(&day) else {
            continue;
        };
        for entry in entries.flatten() {
            examined += 1;
            if examined > MAX_ENTRIES {
                break 'days;
            }
            let name = entry.file_name();
            let Some(name) = name.to_str().filter(|n| n.starts_with("rollout-")) else {
                continue;
            };
            let Some(id) = wanted
                .iter()
                .find(|id| name.ends_with(&format!("-{id}.jsonl")))
            else {
                continue;
            };
            if found.insert(id.clone(), entry.path()).is_some() {
                ambiguous.insert(id.clone());
            }
        }
    }
    for id in ambiguous {
        found.remove(&id);
    }
    // The rollout and the nickname and role of each sub-agent whose own file names it and the parent.
    let owned = |id: &str| -> Option<(PathBuf, Option<String>)> {
        let path = found.get(id)?;
        let meta = session_meta(path)?;
        let spawn = &meta["source"]["subagent"]["thread_spawn"];
        let by_parent = meta["id"] == id
            && spawn["parent_thread_id"]
                .as_str()
                .is_some_and(|spawned_by| parents.contains(spawned_by));
        if !by_parent {
            return None;
        }
        let nickname = label(&spawn["agent_nickname"]).or_else(|| label(&meta["agent_nickname"]));
        let role = label(&spawn["agent_role"]);
        let subtitle = match (nickname, role) {
            (Some(nickname), Some(role)) => Some(format!("{nickname} ({role})")),
            (nickname, role) => nickname.or(role),
        };
        Some((path.clone(), subtitle))
    };
    for item in page
        .work
        .iter_mut()
        .flatten()
        .filter(|item| item["kind"] == "agent")
    {
        let Some((path, subtitle)) = item["id"].as_str().and_then(owned) else {
            continue;
        };
        item["childPath"] = json!(path.to_string_lossy());
        if let Some(subtitle) = subtitle {
            item["subtitle"] = json!(subtitle);
        }
    }
    for (position, thread) in lines {
        let Some(subtitle) = owned(&thread).and_then(|(_, subtitle)| subtitle) else {
            continue;
        };
        let event = &mut page.messages[position]["event"];
        event["text"] = match event["text"].as_str().filter(|text| !text.is_empty()) {
            Some(path) => json!(format!("{subtitle} \u{b7} {path}")),
            None => json!(subtitle),
        };
    }
}
