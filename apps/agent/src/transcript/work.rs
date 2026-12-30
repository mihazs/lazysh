//! Sub-agents, background shells and monitors of a Claude Code conversation.
//!
//! Recorded evidence only: a task starts at its `tool_use` (an `Agent`/`Task` call, a `Bash` call with
//! `run_in_background`, a `Monitor`), gets its task id from the launch result, and ends at a result, a
//! `<task-notification>` naming its task or tool-use id, or a `TaskStop` call. A foreground `Bash` call that Claude Code
//! itself moved to the background (its result says so) is a shell from that result. A launch with no recorded end
//! stays `running`; the reader decides from the start time when that is too old to believe.
use super::TranscriptPage;
use serde_json::{json, Map, Value};
use std::{
    collections::{HashMap, HashSet},
    fs::{self, File},
    hash::{Hash, Hasher},
    io::{Read, Seek, SeekFrom},
    path::Path,
};

const MAX_TASKS: usize = 100;
const MAX_EVENTS: usize = 50;
const MAX_TEXT: usize = 2000;

#[derive(Default)]
struct Task {
    id: String,
    kind: &'static str,
    title: String,
    subtitle: Option<String>,
    command: Option<String>,
    state: &'static str,
    task_id: Option<String>,
    started_at: Option<String>,
    ended_at: Option<String>,
    last: Option<String>,
    summary: Option<String>,
    events: Vec<String>,
    timeout_ms: Option<u64>,
    /// From the notice's `<usage>`: a sub-agent's tokens and run time.
    tokens: Option<u64>,
    duration_ms: Option<u64>,
    run_id: Option<String>,
    /// The earlier run a resumed workflow continues, from the call's `resumeFromRunId`; the launch result's run id replaces `run_id` but not this.
    resumed_from: Option<String>,
}

fn clip(text: &str, limit: usize) -> String {
    text.chars().take(limit).collect()
}
fn text(value: &Value) -> Option<String> {
    value
        .as_str()
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(|text| clip(text, MAX_TEXT))
}
/// `name: '…'` of a workflow script's `export const meta`, read from its first 2 KB only.
fn workflow_name(script: &Value) -> String {
    let head: String = script
        .as_str()
        .unwrap_or_default()
        .chars()
        .take(2048)
        .collect();
    head.split("name:")
        .nth(1)
        .and_then(|rest| {
            let rest = rest.trim_start();
            let quote = rest
                .chars()
                .next()
                .filter(|c| matches!(c, '\'' | '"' | '`'))?;
            let name = rest[1..].split(quote).next()?;
            Some(clip(name, 120))
        })
        .filter(|name| !name.trim().is_empty())
        .unwrap_or_else(|| "Workflow".to_owned())
}

/// The title of a `Workflow` call: the inline script's `meta.name`, else the `scriptPath` file name without its
/// extension and Claude Code's `-wf_<run>` suffix, else a named or saved workflow, else `Workflow`.
fn workflow_title(input: &Value) -> String {
    let named = workflow_name(&input["script"]);
    if named != "Workflow" {
        return named;
    }
    let from_path = input["scriptPath"].as_str().and_then(|path| {
        let stem = Path::new(path).file_stem()?.to_str()?;
        Some(stem.split("-wf_").next().unwrap_or(stem))
    });
    from_path
        .into_iter()
        .chain(
            ["workflow", "name"]
                .iter()
                .filter_map(|key| input[*key].as_str()),
        )
        .map(str::trim)
        .find(|name| !name.is_empty())
        .map_or(named, |name| clip(name, 120))
}

fn first_line(text: &str) -> Option<String> {
    text.lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .map(|line| clip(line, 200))
}
fn tag(text: &str, name: &str) -> Option<String> {
    let (open, close) = (format!("<{name}>"), format!("</{name}>"));
    let start = text.find(&open)? + open.len();
    let end = start + text[start..].find(&close)?;
    Some(text[start..end].trim().to_owned())
}
/// The identifier after `marker`.
fn token_after(text: &str, marker: &str) -> Option<String> {
    let rest = text[text.find(marker)? + marker.len()..].trim_start();
    let token: String = rest
        .chars()
        .take_while(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-'))
        .collect();
    (!token.is_empty()).then_some(token)
}
fn result_text(block: &Value) -> String {
    match &block["content"] {
        Value::String(text) => text.clone(),
        Value::Array(parts) => parts
            .iter()
            .filter_map(|part| part["text"].as_str())
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

fn start(block: &Value, at: Option<&str>) -> Option<Task> {
    let input = &block["input"];
    let describe = |fallback: &str| {
        text(&input["description"])
            .or_else(|| input["command"].as_str().and_then(first_line))
            .unwrap_or_else(|| fallback.to_owned())
    };
    let (kind, title, subtitle) = match block["name"].as_str()? {
        name @ ("Agent" | "Task") => (
            "agent",
            text(&input["description"])
                .or_else(|| text(&input["subagent_type"]))
                .unwrap_or_else(|| name.to_owned()),
            text(&input["subagent_type"]),
        ),
        // A foreground call is background work only if its result says Claude Code moved it (see `tasks`).
        "Bash" => ("shell", describe("Bash"), None),
        "Monitor" => ("monitor", describe("Monitor"), None),
        "Workflow" => ("workflow", workflow_title(input), None),
        _ => return None,
    };
    let resumed_from = (kind == "workflow")
        .then(|| text(&input["resumeFromRunId"]))
        .flatten();
    Some(Task {
        id: block["id"].as_str()?.to_owned(),
        kind,
        title,
        subtitle,
        command: if matches!(kind, "agent" | "workflow") {
            None
        } else {
            text(&input["command"])
        },
        state: "running",
        task_id: None,
        started_at: at.map(str::to_owned),
        ended_at: None,
        last: None,
        summary: None,
        events: Vec::new(),
        timeout_ms: input["timeout_ms"].as_u64(),
        tokens: None,
        duration_ms: None,
        // A resumed run is known from the call itself; the launch result overrides it with the run it names.
        run_id: resumed_from.clone(),
        resumed_from,
    })
}

fn finish(task: &mut Task, state: &'static str, at: Option<&str>) {
    task.state = state;
    task.ended_at = at.map(str::to_owned);
}

fn tags(text: &str, name: &str) -> Vec<String> {
    let (open, close) = (format!("<{name}>"), format!("</{name}>"));
    text.split(&open)
        .skip(1)
        .filter_map(|rest| Some(rest[..rest.find(&close)?].trim().to_owned()))
        .collect()
}

/// A notice names its task by tool-use id or by task id; the one Claude Code writes when a session ends names
/// every task it never saw end, one `<task-id>` each.
fn notice(tasks: &mut [Task], index: &HashMap<String, usize>, body: &str, at: Option<&str>) {
    let mut named: Vec<usize> = tag(body, "tool-use-id")
        .and_then(|id| index.get(&id).copied())
        .into_iter()
        .collect();
    if named.is_empty() {
        for id in tags(body, "task-id") {
            named.extend(
                tasks
                    .iter()
                    .position(|task| task.task_id.as_deref() == Some(id.as_str())),
            );
        }
    }
    for position in named {
        settle(&mut tasks[position], body, at);
    }
}

fn settle(task: &mut Task, body: &str, at: Option<&str>) {
    let mut expired = false;
    if let Some(event) = tag(body, "event") {
        expired = task.kind == "monitor" && event.starts_with("[Monitor expired");
        task.last = event.lines().last().and_then(first_line);
        task.events.push(clip(&event, MAX_TEXT));
        if task.events.len() > MAX_EVENTS {
            task.events.remove(0);
        }
    }
    let state = match tag(body, "status").as_deref() {
        Some("completed") => "done",
        Some("failed") => "failed",
        Some("killed" | "stopped" | "cancelled") => "stopped",
        Some(_) => "unknown",
        // A monitor ends at its deadline with an event and no status.
        None if expired => "done",
        None => return,
    };
    finish(task, state, at);
    let usage = |name| tag(body, name).and_then(|value| value.parse().ok());
    (task.tokens, task.duration_ms) = (usage("subagent_tokens"), usage("duration_ms"));
    task.summary = tag(body, "summary").map(|summary| clip(&summary, MAX_TEXT));
    if let Some(last) = tag(body, "result").as_deref().and_then(first_line) {
        task.last = Some(last);
    }
}

/// Tasks in launch order, the newest `MAX_TASKS`.
pub(super) fn tasks<T: std::borrow::Borrow<Value>>(
    records: impl IntoIterator<Item = T>,
) -> Vec<Value> {
    let mut tasks: Vec<Task> = Vec::new();
    let mut index: HashMap<String, usize> = HashMap::new();
    let mut stops: HashMap<String, String> = HashMap::new();
    let mut foreground: HashMap<String, Task> = HashMap::new();
    for value in records {
        let record = value.borrow();
        let at = record["timestamp"].as_str();
        let content = &record["message"]["content"];
        // A notice that arrives while a turn runs is an `attachment` record, not a message (every sub-agent's notices are).
        if let Some(body) = record["attachment"]["prompt"].as_str().filter(|body| {
            record["attachment"]["type"] == "queued_command"
                && body.starts_with("<task-notification>")
        }) {
            notice(&mut tasks, &index, body, at);
        }
        if let Some(body) = content.as_str() {
            if body.starts_with("<task-notification>") {
                notice(&mut tasks, &index, body, at);
            }
            continue;
        }
        for block in content.as_array().into_iter().flatten() {
            match block["type"].as_str() {
                Some("tool_use") => {
                    if let (Some("TaskStop"), Some(id), Some(target)) = (
                        block["name"].as_str(),
                        block["id"].as_str(),
                        block["input"]["task_id"].as_str(),
                    ) {
                        stops.insert(id.to_owned(), target.to_owned());
                    } else if let Some(task) = start(block, at) {
                        if block["name"] == "Bash" && block["input"]["run_in_background"] != true {
                            foreground.insert(task.id.clone(), task);
                        } else {
                            index.insert(task.id.clone(), tasks.len());
                            tasks.push(task);
                        }
                    }
                }
                Some("tool_result") => {
                    if let Some(id) = block["tool_use_id"].as_str() {
                        if let Some(mut task) = foreground.remove(id) {
                            task.task_id = moved_to_background(&result_text(block));
                            if task.task_id.is_some() {
                                index.insert(task.id.clone(), tasks.len());
                                tasks.push(task);
                            }
                        } else {
                            result(&mut tasks, &index, &stops, id, block, at);
                        }
                    }
                }
                Some("text") => {
                    if let Some(body) = block["text"]
                        .as_str()
                        .filter(|body| body.starts_with("<task-notification>"))
                    {
                        notice(&mut tasks, &index, body, at);
                    }
                }
                _ => {}
            }
        }
    }
    let skip = tasks.len().saturating_sub(MAX_TASKS);
    tasks.into_iter().skip(skip).map(render).collect()
}

fn result(
    tasks: &mut [Task],
    index: &HashMap<String, usize>,
    stops: &HashMap<String, String>,
    id: &str,
    block: &Value,
    at: Option<&str>,
) {
    let body = result_text(block);
    let failed = block["is_error"] == true;
    if let Some(target) = stops.get(id).filter(|_| !failed) {
        if let Some(task) = tasks
            .iter_mut()
            .find(|task| task.task_id.as_deref() == Some(target.as_str()))
        {
            finish(task, "stopped", at);
        }
    }
    let Some(&position) = index.get(id) else {
        return;
    };
    let task = &mut tasks[position];
    // A workflow only ever launches here; it ends with its notice.
    let launched = task.kind == "workflow"
        || [
            "Async agent launched",
            "running in background",
            "Monitor started",
        ]
        .iter()
        .any(|marker| body.contains(marker));
    task.task_id = token_after(&body, "agentId:")
        .or_else(|| token_after(&body, "background with ID:"))
        .or_else(|| token_after(&body, "(task "))
        .or_else(|| token_after(&body, "Task ID:"))
        .or(task.task_id.take());
    if let Some(run) = body
        .find("/workflows/wf_")
        .and_then(|at| token_after(&body[at + 11..], ""))
    {
        task.run_id = Some(run);
    }
    // The launch result names the deadline Claude Code applied, which the call's input does not when it is the default.
    if task.kind == "monitor" {
        task.timeout_ms = expires_in(&body).or(task.timeout_ms);
    }
    if failed {
        finish(task, "failed", at);
        task.last = first_line(&body);
    } else if !launched {
        finish(task, "done", at);
        task.last = first_line(&body);
    }
}

/// The task id of a foreground command Claude Code moved to the background (its timeout, 180 s in a sub-agent, or a
/// message that arrived): a line `Command … was moved to the background (ID: x) …` of the result.
fn moved_to_background(body: &str) -> Option<String> {
    body.lines()
        .filter(|line| line.starts_with("Command "))
        .find_map(|line| token_after(line, "was moved to the background (ID:"))
}

/// `expires in 1h 5m 3s` of a monitor's launch result, in milliseconds.
fn expires_in(body: &str) -> Option<u64> {
    let rest = &body[body.find("expires in ")? + "expires in ".len()..];
    let mut total = 0u64;
    let mut seen = false;
    for word in rest.split_whitespace() {
        let word = word.trim_end_matches([',', '.', ')']);
        let unit = match word.chars().last() {
            Some('h') => 3_600_000,
            Some('m') => 60_000,
            Some('s') => 1_000,
            _ => break,
        };
        let Ok(count) = word[..word.len() - 1].parse::<u64>() else {
            break;
        };
        total = total.saturating_add(count.saturating_mul(unit));
        seen = true;
    }
    seen.then_some(total)
}

fn render(task: Task) -> Value {
    let mut out = Map::new();
    out.insert("id".into(), json!(task.id));
    out.insert("kind".into(), json!(task.kind));
    out.insert("title".into(), json!(task.title));
    out.insert("state".into(), json!(task.state));
    out.insert("events".into(), json!(task.events));
    for (key, value) in [
        ("subtitle", task.subtitle),
        ("command", task.command),
        ("taskId", task.task_id),
        ("startedAt", task.started_at),
        ("endedAt", task.ended_at),
        ("last", task.last),
        ("summary", task.summary),
    ] {
        if let Some(value) = value {
            out.insert(key.into(), json!(value));
        }
    }
    for (key, value) in [
        ("timeoutMs", task.timeout_ms),
        ("tokens", task.tokens),
        ("durationMs", task.duration_ms),
    ] {
        if let Some(value) = value {
            out.insert(key.into(), json!(value));
        }
    }
    if let Some(run) = task.run_id {
        out.insert("runId".into(), json!(run));
    }
    if let Some(run) = task.resumed_from {
        out.insert("resumedFromRunId".into(), json!(run));
    }
    Value::Object(out)
}

pub(super) const MAX_CHILDREN: usize = 200;
const MAX_META: u64 = 16 * 1024;
const TAIL: u64 = 64 * 1024;
const MAX_CHILD_WORK_BYTES: u64 = 16 * 1024 * 1024;

/// Change detection for bound child records and known workflow files, without reading their contents.
pub(super) fn sidecar_fingerprint(transcript: &Path, work: Option<&[Value]>) -> u64 {
    if !work.is_some_and(|items| {
        items
            .iter()
            .any(|item| matches!(item["kind"].as_str(), Some("agent" | "workflow")))
    }) {
        return 0;
    }
    fn stamp(hash: &mut impl Hasher, path: &Path) {
        path.hash(hash);
        if let Ok(meta) = fs::symlink_metadata(path) {
            meta.len().hash(hash);
            meta.modified().ok().hash(hash);
            meta.file_type().is_symlink().hash(hash);
            #[cfg(unix)]
            {
                use std::os::unix::fs::MetadataExt;
                (meta.dev(), meta.ino()).hash(hash);
            }
        }
    }
    let mut hash = std::collections::hash_map::DefaultHasher::new();
    let session = transcript.with_extension("");
    let directory = session.join("subagents");
    stamp(&mut hash, &directory);
    let mut entries = fs::read_dir(&directory)
        .into_iter()
        .flatten()
        .flatten()
        .take(MAX_CHILDREN * 2)
        .map(|entry| entry.path())
        .collect::<Vec<_>>();
    entries.sort();
    for entry in entries {
        if entry
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| {
                name.starts_with("agent-")
                    && (name.ends_with(".jsonl") || name.ends_with(".meta.json"))
            })
        {
            stamp(&mut hash, &entry);
        }
    }
    let workflows = session.join("workflows");
    let journals = directory.join("workflows");
    stamp(&mut hash, &workflows);
    stamp(&mut hash, &journals);
    for item in work.into_iter().flatten() {
        let Some(run) = item["runId"]
            .as_str()
            .filter(|id| valid_id(id) && id.starts_with("wf_"))
        else {
            continue;
        };
        stamp(&mut hash, &workflows.join(format!("{run}.json")));
        let folder = journals.join(run);
        stamp(&mut hash, &folder);
        stamp(&mut hash, &folder.join("journal.jsonl"));
        // A running agent's tokens grow in its own file, which changes nothing else.
        if item["state"] == "running" {
            let mut agents = fs::read_dir(&folder)
                .into_iter()
                .flatten()
                .flatten()
                .take(MAX_CHILDREN * 2)
                .map(|entry| entry.path())
                .collect::<Vec<_>>();
            agents.sort();
            for agent in agents {
                stamp(&mut hash, &agent);
            }
        }
    }
    hash.finish()
}

pub(super) fn valid_id(id: &str) -> bool {
    (1..=64).contains(&id.len())
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-'))
}

/// The last assistant text of a sub-agent's own file, read from its tail only.
fn last_line(mut file: File) -> Option<String> {
    let length = file.metadata().ok()?.len();
    file.seek(SeekFrom::Start(length.saturating_sub(TAIL)))
        .ok()?;
    let mut bytes = Vec::new();
    file.take(TAIL).read_to_end(&mut bytes).ok()?;
    String::from_utf8_lossy(&bytes)
        .lines()
        .rev()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .filter(|record| record["type"] == "assistant")
        .find_map(|record| {
            record["message"]["content"]
                .as_array()?
                .iter()
                .filter(|part| part["type"] == "text")
                .find_map(|part| part["text"].as_str().and_then(first_line))
        })
}

/// Ties each sub-agent call to its own conversation: Claude Code writes
/// `<session>/subagents/agent-<id>.jsonl` and `agent-<id>.meta.json` (`toolUseId`, `finished`).
/// The meta file is the evidence that a sub-agent ended, so a call without a recorded result but with
/// `finished: true` is done. Anything unreadable, oversized or not an owned plain file is skipped.
pub(super) fn attach_children(page: &mut TranscriptPage, transcript: &Path) {
    let Some(work) = page.work.as_mut().filter(|work| !work.is_empty()) else {
        return;
    };
    let session = transcript.with_extension("");
    let directory = session.join("subagents");
    let names = fs::read_dir(&directory)
        .into_iter()
        .flatten()
        .flatten()
        .take(MAX_CHILDREN * 2)
        .filter_map(|entry| entry.file_name().into_string().ok())
        .collect();
    attach_from(
        work,
        names,
        |name| super::open_transcript(&directory.join(name)),
        |name| Some(directory.join(name).to_string_lossy().into_owned()),
        |run| super::workflow::tree(&session, run),
    );
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
pub(super) fn attach_children_anchored(
    page: &mut TranscriptPage,
    session: &crate::managed_directory::Directory,
) -> super::Result<()> {
    let Some(work) = page.work.as_mut().filter(|work| !work.is_empty()) else {
        return Ok(());
    };
    let directory = session.child("subagents", false).ok();
    let names = if let Some(directory) = &directory {
        super::anchored_listing::Listing::new(&directory.file)?
            .take(MAX_CHILDREN * 2)
            .collect::<std::io::Result<Vec<_>>>()?
            .into_iter()
            .filter_map(|entry| entry.name.into_string().ok())
            .collect()
    } else {
        Vec::new()
    };
    let mut draft = work.clone();
    attach_from(
        &mut draft,
        names,
        |name| {
            let dir = directory.as_ref().ok_or(super::Error::InvalidArgument)?;
            super::open_anchored_file(dir, name)
        },
        |_| None,
        |run| super::workflow::anchored_tree(session, run),
    );
    if let Some(directory) = &directory {
        directory.check()?;
    }
    session.check()?;
    *work = draft;
    Ok(())
}

fn attach_from(
    work: &mut Vec<Value>,
    names: Vec<String>,
    open: impl Fn(&str) -> super::Result<File>,
    child_path: impl Fn(&str) -> Option<String>,
    tree: impl Fn(&str) -> Option<(Value, Option<&'static str>)>,
) {
    let mut children = Vec::new();
    let mut claims = HashMap::<String, usize>::new();
    for name in names {
        let Some(id) = name
            .strip_prefix("agent-")
            .and_then(|name| name.strip_suffix(".meta.json"))
            .filter(|id| valid_id(id))
        else {
            continue;
        };
        let Ok(file) = open(&name) else {
            continue;
        };
        let mut text = String::new();
        if file.take(MAX_META).read_to_string(&mut text).is_err() {
            continue;
        }
        let Ok(meta) = serde_json::from_str::<Value>(&text) else {
            continue;
        };
        let Some(parent_call) = meta["toolUseId"].as_str() else {
            continue;
        };
        let child = format!("agent-{id}.jsonl");
        if open(&child).is_err() {
            continue;
        }
        *claims.entry(parent_call.to_owned()).or_default() += 1;
        children.push((
            id.to_owned(),
            parent_call.to_owned(),
            meta["finished"] == true,
            child,
        ));
    }
    children.sort_by(|a, b| a.0.cmp(&b.0));
    for (id, call, finished, child) in &children {
        if claims[call] != 1 || work.iter().filter(|item| item["id"] == *call).count() != 1 {
            continue;
        }
        let item = work.iter_mut().find(|item| item["id"] == *call).unwrap();
        if let Some(path) = child_path(child) {
            item["childPath"] = json!(path);
        }
        item["taskId"] = json!(id);
        if let Some(last) = open(child).ok().and_then(last_line) {
            item["last"] = json!(last);
        }
        if *finished && item["state"] == "running" {
            item["state"] = json!("done");
        }
    }
    // Each page retains its parent index and the call that bound it; ambiguous ancestry is rejected below.
    let mut pages = vec![(String::new(), None, String::new(), work.clone())];
    let mut visited = HashSet::new();
    let mut remaining = MAX_CHILD_WORK_BYTES;
    let mut index = 0;
    while index < pages.len() {
        for (id, call, _, child) in &children {
            if claims[call] != 1
                || visited.contains(id)
                || pages[index]
                    .3
                    .iter()
                    .filter(|item| item["kind"] == "agent" && item["id"] == *call)
                    .count()
                    != 1
            {
                continue;
            }
            visited.insert(id.clone());
            let Ok(bytes) = super::conversation::capture_with_limit(|| open(child), remaining)
            else {
                continue;
            };
            remaining -= bytes.len() as u64;
            if let Ok(page) =
                super::conversation::project_claude(bytes, 1, false, &super::window::Window::Tail)
            {
                pages.push((
                    id.clone(),
                    Some(index),
                    call.clone(),
                    page.work.unwrap_or_default(),
                ));
            }
        }
        index += 1;
    }
    let mut counts = HashMap::<String, usize>::new();
    for (_, _, _, items) in &pages {
        for call in items.iter().filter_map(|item| item["id"].as_str()) {
            *counts.entry(call.to_owned()).or_default() += 1;
        }
    }
    let mut accepted = vec![true];
    let mut child_work = Vec::new();
    for (id, parent, call, items) in pages.iter().skip(1) {
        let valid = accepted[parent.unwrap()] && counts.get(call) == Some(&1);
        accepted.push(valid);
        if !valid {
            continue;
        }
        for mut nested in items
            .iter()
            .filter(|item| {
                item["kind"] == "workflow"
                    || (item["state"] == "running"
                        && matches!(item["kind"].as_str(), Some("shell" | "monitor")))
            })
            .cloned()
        {
            let Some(call) = nested["id"].as_str().filter(|call| valid_id(call)) else {
                continue;
            };
            nested["id"] = json!(format!("subagent:{id}:{call}"));
            child_work.push(nested);
        }
    }
    if !child_work.is_empty() {
        work.extend(child_work);
        work.sort_by(|a, b| a["startedAt"].as_str().cmp(&b["startedAt"].as_str()));
        let excess = work.len().saturating_sub(MAX_TASKS);
        work.drain(..excess);
    }
    for item in work.iter_mut().filter(|item| item["kind"] == "workflow") {
        let tree = item["runId"].as_str().and_then(&tree);
        if let Some((tree, finished)) = tree {
            item["workflow"] = tree;
            if let (Some(state), "running") = (finished, item["state"].as_str().unwrap_or_default())
            {
                item["state"] = json!(state);
            }
        }
    }
}

/// Codex sub-agents from the `SubAgentActivity` items of a rollout: `started` launches one and `completed` ends it, both
/// named by the sub-agent's thread. The sub-agent's `FINAL_ANSWER` message to its parent, named by its path, ends it too,
/// which is how most end. `interrupted` stops a running one. Other kinds (`interacted`) and agents never seen starting change nothing, so an agent whose end
/// was not recorded stays `running`, as for Claude Code.
#[derive(Default)]
pub(super) struct CodexAgents {
    tasks: Vec<Task>,
    index: HashMap<String, usize>,
    by_path: HashMap<String, usize>,
}

impl CodexAgents {
    /// A `response_item` of type `agent_message`: the answer a sub-agent sends its parent when it is done.
    pub(super) fn message(&mut self, payload: &Value, at: Option<&str>) {
        let Some(&position) = payload["author"]
            .as_str()
            .and_then(|path| self.by_path.get(path))
        else {
            return;
        };
        let text = payload["content"][0]["text"].as_str().unwrap_or_default();
        if !text.contains("Message Type: FINAL_ANSWER") {
            return;
        }
        let task = &mut self.tasks[position];
        finish(task, "done", at);
        task.last = text.split("Payload:").nth(1).and_then(first_line);
    }

    pub(super) fn observe(&mut self, item: &Value, at: Option<&str>) {
        let (Some(thread), Some(path)) = (
            item["agent_thread_id"].as_str(),
            item["agent_path"].as_str(),
        ) else {
            return;
        };
        match item["kind"].as_str() {
            Some("started") if !self.index.contains_key(thread) => {
                self.index.insert(thread.to_owned(), self.tasks.len());
                self.by_path.insert(path.to_owned(), self.tasks.len());
                self.tasks.push(Task {
                    id: thread.to_owned(),
                    kind: "agent",
                    title: clip(path.rsplit('/').next().unwrap_or(path), 120),
                    state: "running",
                    started_at: at.map(str::to_owned),
                    ..Task::default()
                });
            }
            Some("completed") => {
                if let Some(&position) = self.index.get(thread) {
                    finish(&mut self.tasks[position], "done", at);
                }
            }
            // The parent stopped the sub-agent's turn; only a running one is stopped, a finished one stays as it ended.
            Some("interrupted") => {
                if let Some(task) = self.index.get(thread).map(|&n| &mut self.tasks[n]) {
                    if task.state == "running" {
                        finish(task, "stopped", at);
                    }
                }
            }
            _ => {}
        }
    }

    pub(super) fn into_work(self) -> Option<Vec<Value>> {
        let skip = self.tasks.len().saturating_sub(MAX_TASKS);
        let work: Vec<Value> = self.tasks.into_iter().skip(skip).map(render).collect();
        (!work.is_empty()).then_some(work)
    }
}

/// The thread and launch time (seconds since the epoch) of each Codex sub-agent the records in `bytes` (the tail of a
/// rollout) show launched at or after `since` and not ended. An agent whose start lies before the tail is never seen, so the count is a lower bound; a line cut by the tail
/// is skipped.
pub(crate) fn codex_running_agents(
    bytes: &[u8],
    since: chrono::DateTime<chrono::Utc>,
) -> Vec<(String, f64)> {
    let mut agents = CodexAgents::default();
    for line in String::from_utf8_lossy(bytes).lines() {
        let Ok(record) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        let at = record["timestamp"].as_str();
        match (record["type"].as_str(), record["payload"]["type"].as_str()) {
            (Some("response_item"), Some("agent_message")) => {
                agents.message(&record["payload"], at)
            }
            (Some("event_msg"), Some("item_completed"))
                if record["payload"]["item"]["type"] == "SubAgentActivity" =>
            {
                agents.observe(&record["payload"]["item"], at)
            }
            _ => {}
        }
    }
    agents
        .into_work()
        .into_iter()
        .flatten()
        .filter(|task| task["state"] == "running")
        .filter_map(|task| {
            let at = chrono::DateTime::parse_from_rfc3339(task["startedAt"].as_str()?).ok()?;
            let started = at.timestamp_micros() as f64 / 1_000_000.0;
            (at >= since).then(|| Some((task["id"].as_str()?.to_owned(), started)))?
        })
        .collect()
}
