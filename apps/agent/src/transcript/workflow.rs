//! The progress tree of a Claude Code dynamic workflow (a `Workflow` tool call).
//!
//! Claude Code records it next to the session, outside the main conversation:
//! `<session>/workflows/wf_*.json` (`workflowName`, `status`, `phases[{title}]`, `workflowProgress` with one
//! `workflow_agent` per agent, token and tool counts) and `<session>/subagents/workflows/wf_*/journal.jsonl`
//! (`launched`, `started{agentId,label,phase}`, `result{agentId}`, `failed{agentId}`). The journal is live while a
//! workflow runs; the file is the summary. The format is Claude Code's own: unknown fields are ignored and nothing
//! is shown for a shape that does not match. An agent that started and never ended is `running` only while the
//! workflow itself is not recorded as finished, and `unknown` after. The summary file is written only when a run
//! ends, so until then an agent's tokens and tool calls are read from its own `agent-<id>.jsonl`.
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::Path,
};

const MAX_FILE: u64 = 4 * 1024 * 1024;
const MAX_JOURNAL: u64 = 2 * 1024 * 1024;
const MAX_AGENTS: usize = 200;
const MAX_PHASES: usize = 50;
/// Bytes of agent transcripts read per tree for the figures of agents the summary file does not cover.
const MAX_LIVE_USAGE: u64 = 16 * 1024 * 1024;
/// Longest run argument, return value or error, and per-agent prompt, result or error, sent to the app; longer text ends in `…`.
const MAX_RUN_DETAIL: usize = 1000;
const MAX_AGENT_DETAIL: usize = 300;

fn read(path: &Path, limit: u64) -> Option<String> {
    let mut text = String::new();
    super::open_transcript(path)
        .ok()?
        .take(limit)
        .read_to_string(&mut text)
        .ok()?;
    Some(text)
}
fn short(value: &Value, limit: usize) -> Option<String> {
    value
        .as_str()
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(|text| text.chars().take(limit).collect())
}

/// `value` as bounded text: a string as is, any other JSON as its compact form; `None` for null or empty.
fn detail(value: &Value, limit: usize) -> Option<String> {
    let text = match value {
        Value::Null => return None,
        Value::String(text) => text.trim().to_owned(),
        other => other.to_string(),
    };
    if text.is_empty() {
        return None;
    }
    let mut chars = text.chars();
    let mut bounded: String = chars.by_ref().take(limit).collect();
    if chars.next().is_some() {
        bounded.push('…');
    }
    Some(bounded)
}

#[derive(Default)]
struct Agent {
    label: String,
    phase: Option<String>,
    state: &'static str,
    tokens: Option<u64>,
    tool_calls: Option<u64>,
    duration_ms: Option<u64>,
    last: Option<String>,
    prompt: Option<String>,
    result: Option<String>,
    error: Option<String>,
    attempt: Option<u64>,
    model: Option<String>,
}

/// The agent record for `id`, registered in launch order; `None` past the agent cap.
fn slot<'a>(
    order: &mut Vec<String>,
    agents: &'a mut HashMap<String, Agent>,
    id: &str,
) -> Option<&'a mut Agent> {
    if !agents.contains_key(id) {
        if order.len() >= MAX_AGENTS {
            return None;
        }
        order.push(id.to_owned());
    }
    Some(agents.entry(id.to_owned()).or_default())
}

/// `(tokens, tool calls)` of an agent's own transcript: the context and output tokens of its latest response, as
/// Claude Code totals them, and its distinct tool calls. A file over the remaining budget is read from its tail,
/// which still names the tokens but cannot count the calls.
fn live_usage(mut file: File, budget: &mut u64) -> (Option<u64>, Option<u64>) {
    let Ok(length) = file.metadata().map(|meta| meta.len()) else {
        return (None, None);
    };
    let take = length.min(*budget);
    let mut bytes = Vec::new();
    if file.seek(SeekFrom::Start(length - take)).is_err()
        || file.take(take).read_to_end(&mut bytes).is_err()
    {
        return (None, None);
    }
    *budget -= take;
    let mut tokens = None;
    let mut calls = HashSet::new();
    for record in String::from_utf8_lossy(&bytes)
        .lines()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .filter(|record| record["type"] == "assistant")
    {
        let usage = &record["message"]["usage"];
        if usage.is_object() {
            tokens = Some(
                [
                    "input_tokens",
                    "cache_creation_input_tokens",
                    "cache_read_input_tokens",
                    "output_tokens",
                ]
                .iter()
                .fold(0u64, |sum, key| {
                    sum.saturating_add(usage[key].as_u64().unwrap_or(0))
                }),
            );
        }
        for part in record["message"]["content"]
            .as_array()
            .into_iter()
            .flatten()
        {
            if let Some(id) = part["id"].as_str().filter(|_| part["type"] == "tool_use") {
                calls.insert(id.to_owned());
            }
        }
    }
    (tokens, (take == length).then_some(calls.len() as u64))
}

/// `{name, status, phases[{title,state}], agents[…], totals}` for one run, or `None` when neither file is usable.
pub(super) fn tree(session: &Path, run: &str) -> Option<(Value, Option<&'static str>)> {
    if !super::work::valid_id(run) || !run.starts_with("wf_") {
        return None;
    }
    let file = read(
        &session.join("workflows").join(format!("{run}.json")),
        MAX_FILE,
    );
    let journal = read(
        &session
            .join("subagents/workflows")
            .join(run)
            .join("journal.jsonl"),
        MAX_JOURNAL,
    );
    let own = |id: &str| {
        session
            .join("subagents/workflows")
            .join(run)
            .join(format!("agent-{id}.jsonl"))
    };
    tree_from(
        file,
        journal,
        |id| super::open_transcript(&own(id)).ok(),
        |id| Some(own(id)),
    )
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
pub(super) fn anchored_tree(
    session: &crate::managed_directory::Directory,
    run: &str,
) -> Option<(Value, Option<&'static str>)> {
    if !super::work::valid_id(run) || !run.starts_with("wf_") {
        return None;
    }
    fn contents(
        dir: &crate::managed_directory::Directory,
        name: &str,
        limit: u64,
    ) -> Option<String> {
        let bytes =
            super::conversation::capture_with_limit(|| super::open_anchored_file(dir, name), limit)
                .ok()?;
        dir.check().ok()?;
        String::from_utf8(bytes).ok()
    }
    let file = session
        .child("workflows", false)
        .ok()
        .and_then(|dir| contents(&dir, &format!("{run}.json"), MAX_FILE));
    let folder = session
        .child("subagents", false)
        .ok()
        .and_then(|dir| dir.child("workflows", false).ok())
        .and_then(|dir| dir.child(run, false).ok());
    let journal = folder
        .as_ref()
        .and_then(|dir| contents(dir, "journal.jsonl", MAX_JOURNAL));
    session.check().ok()?;
    let tree = tree_from(
        file,
        journal,
        |id| super::open_anchored_file(folder.as_ref()?, &format!("agent-{id}.jsonl")).ok(),
        |_| None,
    );
    if let Some(folder) = &folder {
        folder.check().ok()?;
    }
    tree
}

fn tree_from(
    file: Option<String>,
    journal: Option<String>,
    open_agent: impl Fn(&str) -> Option<File>,
    child_path: impl Fn(&str) -> Option<std::path::PathBuf>,
) -> Option<(Value, Option<&'static str>)> {
    let file: Option<Value> = file.and_then(|text| serde_json::from_str(&text).ok());
    if file.is_none() && journal.is_none() {
        return None;
    }
    let mut order: Vec<String> = Vec::new();
    let mut agents: HashMap<String, Agent> = HashMap::new();
    for line in journal.iter().flat_map(|text| text.lines()) {
        let Ok(record) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        let Some(id) = record["agentId"]
            .as_str()
            .filter(|id| super::work::valid_id(id))
        else {
            continue;
        };
        let state = match record["type"].as_str() {
            Some("started") => "running",
            Some("result") => "done",
            Some("failed") => "failed",
            _ => continue,
        };
        let Some(agent) = slot(&mut order, &mut agents, id) else {
            continue;
        };
        agent.state = state;
        if state == "done" {
            agent.result = detail(&record["result"], MAX_AGENT_DETAIL).or(agent.result.take());
        }
        if state == "running" {
            agent.label = short(&record["label"], 120).unwrap_or_default();
            agent.phase = short(&record["phase"], 120);
        }
    }
    let progress = file.as_ref().map(|file| &file["workflowProgress"]);
    for entry in progress.and_then(Value::as_array).into_iter().flatten() {
        if entry["type"] != "workflow_agent" {
            continue;
        }
        let Some(id) = entry["agentId"]
            .as_str()
            .filter(|id| super::work::valid_id(id))
        else {
            continue;
        };
        let Some(agent) = slot(&mut order, &mut agents, id) else {
            continue;
        };
        agent.state = match entry["state"].as_str() {
            Some("done") => "done",
            Some("error") => "failed",
            Some("progress" | "start") => "running",
            _ => agent.state,
        };
        if let Some(label) = short(&entry["label"], 120) {
            agent.label = label;
        }
        agent.phase = short(&entry["phaseTitle"], 120).or(agent.phase.take());
        agent.tokens = entry["tokens"].as_u64();
        agent.tool_calls = entry["toolCalls"].as_u64();
        agent.duration_ms = entry["durationMs"].as_u64();
        agent.last = short(&entry["lastToolSummary"], 200)
            .or_else(|| short(&entry["resultPreview"], 200))
            .map(|text| text.lines().next().unwrap_or_default().to_owned());
        agent.prompt = detail(&entry["promptPreview"], MAX_AGENT_DETAIL).or(agent.prompt.take());
        agent.result = detail(&entry["resultPreview"], MAX_AGENT_DETAIL).or(agent.result.take());
        agent.error = detail(&entry["error"], MAX_AGENT_DETAIL);
        agent.attempt = entry["attempt"].as_u64();
        agent.model = short(&entry["model"], 120);
    }
    let finished = match file.as_ref().and_then(|file| file["status"].as_str()) {
        Some("completed") => Some("done"),
        Some("killed") => Some("stopped"),
        Some("failed" | "error") => Some("failed"),
        _ => None,
    };
    // A workflow recorded as finished leaves no agent running: an agent without an end is not confirmed.
    for agent in agents.values_mut() {
        if agent.state == "running" && finished.is_some() {
            agent.state = "unknown";
        }
    }
    // Running agents first, so the budget goes to the figures that still change.
    let mut budget = MAX_LIVE_USAGE;
    let mut unread: Vec<&String> = order
        .iter()
        .filter(|id| agents[*id].tokens.is_none())
        .collect();
    unread.sort_by_key(|id| agents[*id].state != "running");
    for id in unread {
        let Some(file) = open_agent(id) else {
            continue;
        };
        let (tokens, calls) = live_usage(file, &mut budget);
        if let Some(agent) = agents.get_mut(id) {
            agent.tokens = tokens;
            agent.tool_calls = agent.tool_calls.or(calls);
        }
    }
    let rows: Vec<Value> = order
        .iter()
        .map(|id| {
            let agent = &agents[id];
            let mut row = json!({"agentId":id,"label":agent.label,"state":agent.state});
            if let Some(own) = child_path(id).filter(|_| open_agent(id).is_some()) {
                row["childPath"] = json!(own.to_string_lossy());
            }
            for (key, value) in [
                ("phase", agent.phase.as_ref().map(|p| json!(p))),
                ("tokens", agent.tokens.map(|n| json!(n))),
                ("toolCalls", agent.tool_calls.map(|n| json!(n))),
                ("durationMs", agent.duration_ms.map(|n| json!(n))),
                ("last", agent.last.as_ref().map(|l| json!(l))),
                ("prompt", agent.prompt.as_ref().map(|p| json!(p))),
                ("result", agent.result.as_ref().map(|r| json!(r))),
                ("error", agent.error.as_ref().map(|e| json!(e))),
                ("attempt", agent.attempt.map(|n| json!(n))),
                ("model", agent.model.as_ref().map(|m| json!(m))),
            ] {
                if let Some(value) = value {
                    row[key] = value;
                }
            }
            row
        })
        .collect();
    let mut titles: Vec<String> = Vec::new();
    for title in file
        .iter()
        .flat_map(|file| file["phases"].as_array().into_iter().flatten())
        .filter_map(|phase| short(&phase["title"], 120))
        .chain(order.iter().filter_map(|id| agents[id].phase.clone()))
    {
        if !titles.contains(&title) && titles.len() < MAX_PHASES {
            titles.push(title);
        }
    }
    let phases: Vec<Value> = titles
        .iter()
        .map(|title| {
            let states: Vec<&str> = order
                .iter()
                .filter(|id| agents[*id].phase.as_ref() == Some(title))
                .map(|id| agents[id].state)
                .collect();
            let state = if states.contains(&"running") {
                "running"
            } else if states.contains(&"failed") {
                "failed"
            } else if states.contains(&"unknown") {
                "unknown"
            } else if states.is_empty() {
                "pending"
            } else {
                "done"
            };
            json!({"title":title,"state":state})
        })
        .collect();
    let total = |key: &str| {
        file.as_ref()
            .and_then(|file| file[key].as_u64())
            .unwrap_or_else(|| {
                agents
                    .values()
                    .map(|a| {
                        if key == "totalTokens" {
                            a.tokens
                        } else {
                            a.tool_calls
                        }
                        .unwrap_or(0)
                    })
                    .sum()
            })
    };
    // The summary file counts every agent of the run; the rows stop at the cap.
    let count = file
        .as_ref()
        .and_then(|file| file["agentCount"].as_u64())
        .unwrap_or(0)
        .max(order.len() as u64);
    let mut tree = json!({
        "phases": phases, "agents": rows,
        "totals": {"agents": count, "tokens": total("totalTokens"), "toolCalls": total("totalToolCalls")},
    });
    if let Some(name) = file
        .as_ref()
        .and_then(|file| short(&file["workflowName"], 120))
    {
        tree["name"] = json!(name);
    }
    // Run-level facts of the summary file: how it was started, what it returned and where its script is.
    for (key, value) in [
        (
            "args",
            file.as_ref()
                .and_then(|file| detail(&file["args"], MAX_RUN_DETAIL)),
        ),
        (
            "result",
            file.as_ref()
                .and_then(|file| detail(&file["result"], MAX_RUN_DETAIL)),
        ),
        (
            "error",
            file.as_ref()
                .and_then(|file| detail(&file["error"], MAX_RUN_DETAIL)),
        ),
        (
            "scriptPath",
            file.as_ref()
                .and_then(|file| short(&file["scriptPath"], 512)),
        ),
    ] {
        if let Some(value) = value {
            tree[key] = json!(value);
        }
    }
    Some((tree, finished))
}
