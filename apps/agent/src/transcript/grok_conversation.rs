//! Clean-room recorded display reduction, not reconstruction of model context.
use super::window::{fit, select, Window, MAX_TEXT};
use super::{
    grok_acp, open_transcript, read_record_line, read_record_line_bounded, Error, Result,
    TranscriptAgent, TranscriptPage,
};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    io::{BufReader, Read, Seek, SeekFrom},
    path::Path,
};

const MAX_RECONSTRUCTION: usize = 16 * 1024 * 1024;
// Records that start a message, a tool update or a control: the chunks of one streamed message count once.
const MAX_RECORDS: usize = 100_000;

enum Action {
    Chunk(Value, Option<String>),
    Tool(String, Value, bool, u64, String),
    Barrier,
}

pub(super) fn conversation(path: &Path, limit: u8, window: &Window) -> Result<TranscriptPage> {
    let mut file = open_transcript(path)?;
    let before = super::SourceSnapshot::capture(&file)?;
    let size = before.len();
    if size > MAX_RECONSTRUCTION as u64 {
        return Err(Error::InvalidArgument);
    }
    super::unchanged_snapshot(path, &before)?;
    #[cfg(test)]
    let source = super::mutation_observer::ObservedRead(&mut file);
    #[cfg(not(test))]
    let source = &mut file;
    let mut reader = BufReader::new(source.take(size));
    let mut actions = Vec::new();
    let mut boundaries = Vec::new();
    // The event number of the latest prompt block.
    let mut prompt_event = None;
    let mut session = None;
    let mut ambiguous = false;
    let mut offset = 0;
    let mut charged = 0;
    let mut count = 0;
    let mut branch_id = None;
    // Work records with the number of actions before them, so a rewind drops the ones it abandons.
    let mut work = Vec::new();
    let mut modes = Vec::new();
    let mut goals = Vec::new();
    while offset < size {
        // One reply or tool result is one line, so only the whole-file bound above applies to it.
        let line = read_record_line_bounded(&mut reader, MAX_RECONSTRUCTION as u64)?;
        if line.last() != Some(&b'\n') {
            break;
        }
        let position = offset;
        offset += line.len() as u64;
        if line.iter().all(u8::is_ascii_whitespace) {
            continue;
        }
        let record: Value = serde_json::from_slice(&line).map_err(|_| Error::InvalidEvent)?;
        let method = record["method"].as_str().ok_or(Error::InvalidEvent)?;
        if !matches!(method, "session/update" | "_x.ai/session/update") {
            return Err(Error::InvalidEvent);
        }
        let id = record["params"]["sessionId"]
            .as_str()
            .filter(|id| !id.is_empty() && id.len() <= 4096)
            .ok_or(Error::InvalidEvent)?;
        if session.as_deref().is_some_and(|previous| previous != id) {
            return Err(Error::InvalidEvent);
        }
        session = Some(id.to_owned());
        let timestamp = grok_acp::recorded_timestamp(&record).ok_or(Error::InvalidEvent)?;
        grok_acp::validate_bounds(&record)?;
        let update = &record["params"]["update"];
        let tag = update["sessionUpdate"]
            .as_str()
            .ok_or(Error::InvalidEvent)?;
        // A chunk that opens a prompt stays its own action: a rewind cuts the timeline right before it.
        let mut opens_prompt = false;
        let action = if method == "session/update" {
            match tag {
                "user_message_chunk" | "agent_message_chunk" | "agent_thought_chunk" => {
                    let mut key = None;
                    if tag == "user_message_chunk" {
                        if let Some(index) = update["_meta"]["promptIndex"].as_u64() {
                            let event = event_number(&record);
                            if boundaries.last().map(|(last, _)| *last) != Some(index) {
                                if index != boundaries.len() as u64 {
                                    return Err(Error::InvalidEvent);
                                }
                                boundaries.push((index, actions.len()));
                                opens_prompt = true;
                            } else if prompt_event.zip(event).is_some_and(|(a, b)| a + 1 != b) {
                                // Grok Build gives the index of a prompt it took back (cancelled before any reply) to
                                // the next one. Only the blocks of one prompt have consecutive event numbers.
                                take_back(&mut actions[boundaries[boundaries.len() - 1].1..]);
                                opens_prompt = true;
                            }
                            prompt_event = event;
                            key = Some(format!("prompt:{index}"));
                        } else if update["_meta"]["hostTurn"] != true
                            && update["_meta"]["interjection"] != true
                        {
                            ambiguous = true;
                        }
                    }
                    if let Some(id) = update.get("messageId").filter(|id| !id.is_null()) {
                        let id = id.as_str().ok_or(Error::InvalidEvent)?;
                        uuid::Uuid::parse_str(id).map_err(|_| Error::InvalidEvent)?;
                        key = Some(format!("message:{id}"));
                    }
                    let mut message =
                        grok_acp::normalize(&record, position).ok_or(Error::InvalidEvent)?;
                    if tag == "user_message_chunk" {
                        let goal = goals
                            .last()
                            .and_then(|(_, goal): &(_, Option<Value>)| goal.as_ref());
                        if let Some(command) = goal_command(update, goal) {
                            message["blocks"][0]["text"] = json!(command);
                        }
                    }
                    if tag == "user_message_chunk" && update["_meta"]["promptIndex"].is_u64() {
                        // The exact identity of what was submitted, taken before the text is cut.
                        if let Some(sha) = update["content"]["text"]
                            .as_str()
                            .and_then(super::prompt_receipt::digest)
                        {
                            message["promptSha256"] = json!(sha);
                        }
                    }
                    if tag == "user_message_chunk" && update["_meta"]["hideFromScrollback"] == true
                    {
                        Action::Barrier
                    } else {
                        Action::Chunk(message, key)
                    }
                }
                "tool_call" | "tool_call_update" => {
                    let id = update["toolCallId"]
                        .as_str()
                        .filter(|id| !id.is_empty())
                        .ok_or(Error::InvalidEvent)?;
                    let patch = tool_patch(update)?;
                    charged += serde_json::to_vec(&patch)
                        .map_err(|_| Error::InvalidEvent)?
                        .len()
                        + id.len();
                    Action::Tool(id.into(), patch, tag == "tool_call", position, timestamp)
                }
                // The plan card when the entries are the recorded shape; anything else stays the labeled text.
                "plan" => match super::interaction::grok_plan(update)
                    // A card is never cut, so one too large for a block stays the labeled text.
                    .filter(|card| card.to_string().len() <= MAX_TEXT)
                {
                    Some(card) => plan_action(card, position, &timestamp),
                    None => display_action(&record, position, Some(format!("record:{position}")))?,
                },
                "current_mode_update" => {
                    let mode = match update["currentModeId"].as_str() {
                        Some("default") => Some("default"),
                        Some("plan") => Some("plan"),
                        Some("ask") => Some("ask"),
                        _ => None,
                    };
                    modes.push((actions.len(), mode));
                    Action::Barrier
                }
                // Explicit non-conversation ACP snapshots do not change the timeline.
                "available_commands_update"
                | "config_option_update"
                | "session_info_update"
                | "usage_update" => Action::Barrier,
                // ACP's `session/update` only adds to the timeline, so a tag this reader does not know is shown by its name
                // alone; the `_x.ai` events below can rewind it, so those still fail closed.
                _ if tag.len() <= 120 => Action::Chunk(
                    super::events::unmapped_message(
                        &format!("grok-record-{position}"),
                        tag,
                        "",
                        &json!(timestamp),
                    ),
                    Some(format!("record:{position}")),
                ),
                _ => return Err(Error::InvalidEvent),
            }
        } else {
            match tag {
                "rewind_marker" => {
                    let target = update["target_prompt_index"]
                        .as_u64()
                        .ok_or(Error::InvalidEvent)?;
                    if ambiguous {
                        return Err(Error::InvalidEvent);
                    }
                    let cut = boundaries
                        .iter()
                        .find(|(index, _)| *index == target)
                        .map(|(_, cut)| *cut)
                        .ok_or(Error::InvalidEvent)?;
                    actions.truncate(cut);
                    work.retain(|(at, _)| *at < cut);
                    modes.retain(|(at, _)| *at < cut);
                    goals.retain(|(at, _)| *at < cut);
                    boundaries.retain(|(index, _)| *index < target);
                    branch_id = Some(format!("grok-rewind-{position}"));
                    Action::Barrier
                }
                // Sub-agents and background jobs fill the work panel and leave the timeline as it is. A record of these kinds
                // that is not the recorded shape is skipped, and their snapshots and monitor lines repeat what the launch and
                // end records already carry.
                "subagent_spawned" | "subagent_finished" | "task_backgrounded"
                | "task_completed" => {
                    work.extend(
                        super::grok_work::record(tag, update, &timestamp)
                            .map(|record| (actions.len(), record)),
                    );
                    Action::Barrier
                }
                "goal_updated" => {
                    let goal = grok_goal(update, &timestamp);
                    if let Some(value) = &goal {
                        charged += serde_json::to_vec(value)
                            .map_err(|_| Error::InvalidEvent)?
                            .len();
                    }
                    goals.push((actions.len(), goal));
                    Action::Barrier
                }
                "background_tasks" | "monitor_event" => Action::Barrier,
                "plan_kept" => {
                    display_action(&record, position, Some(format!("record:{position}")))?
                }
                // Recorded display keeps the original transcript across model compaction and marks where it happened:
                // one checkpoint is written per finished compaction, manual or automatic. Checkpoint files/paths are
                // deliberately never opened.
                "compaction_checkpoint" => Action::Chunk(
                    super::events::compacted(
                        &format!("grok-record-{position}"),
                        &json!(timestamp),
                    ),
                    Some(format!("record:{position}")),
                ),
                // A retried or failed model request, a hook's note and a recap, as Grok Build 1.0.116 records them.
                "retry_state"
                | "hook_annotation"
                | "session_recap"
                | "auto_compact_started"
                | "auto_compact_completed"
                | "auto_compact_failed"
                | "auto_compact_cancelled"
                | "turn_completed"
                | "response_started"
                | "response_completed"
                | "reasoning_completed"
                | "turn_usage"
                // Grok Build records every hook it runs, and the pane is bound by one of those hooks.
                | "hook_execution"
                | "plan_cleared"
                | "plan_executing" => Action::Barrier,
                // No catch-all: a future timeline-changing event cannot silently pass.
                _ => return Err(Error::InvalidEvent),
            }
        };
        push(&mut actions, action, opens_prompt, &mut charged, &mut count)?;
        if charged > MAX_RECONSTRUCTION {
            return Err(Error::InvalidArgument);
        }
    }
    // Parsed actions own their data; reject a changed source before publishing a view.
    super::unchanged_snapshot(path, &before)?;
    let mut messages = reduce(actions)?;
    mcp_lines(path, &mut messages);
    let selected = select(messages, window, limit)?;
    Ok(TranscriptPage {
        schema_version: 1,
        view: "active_branch",
        agent: TranscriptAgent::GrokAcp,
        messages: selected.messages,
        next_offset: offset,
        has_more: false,
        branch_id,
        truncated: selected.has_older,
        checkpoint: None,
        has_newer: selected.has_newer,
        activity: None,
        queued: Vec::new(),
        work: super::grok_work::tasks(work.into_iter().map(|(_, record)| record)),
        session: {
            let mut session = serde_json::Map::new();
            if let Some(mode) = modes.last().and_then(|(_, mode)| *mode) {
                session.insert("mode".into(), json!(mode));
            }
            if always_approve(path) {
                session.insert("approval".into(), json!("always-approve"));
            }
            if let Some(goal) = goals.last().and_then(|(_, goal)| goal.as_ref()) {
                session.insert("goal".into(), goal.clone());
            }
            if let Some((model, effort)) =
                super::session_info::grok_summary(&path.with_file_name("summary.json"))
            {
                session.insert("model".into(), json!(model));
                if let Some(effort) = effort {
                    session.insert("effort".into(), json!(effort));
                }
            }
            (!session.is_empty()).then_some(Value::Object(session))
        },
    })
}

/// The `N` of a record's `<session>-<N>` event id.
fn event_number(record: &Value) -> Option<u64> {
    let id = record["params"]["_meta"]["eventId"].as_str()?;
    id.rsplit_once('-')?.1.parse().ok()
}

/// Blanks the blocks of a taken-back prompt in place, so the positions that rewinds and work records hold stay valid.
fn take_back(actions: &mut [Action]) {
    for action in actions {
        if matches!(action, Action::Chunk(message, Some(_)) if message["role"] == "user") {
            *action = Action::Barrier;
        }
    }
}

/// `/goal <objective>` records the harness's whole instructions as the user's message; Grok Build shows the command.
fn goal_command(update: &Value, goal: Option<&Value>) -> Option<String> {
    let objective = goal?["objective"].as_str()?;
    update["content"]["text"]
        .as_str()?
        .strip_prefix("<system-reminder>\nA goal has been set: ")?
        .strip_prefix(objective)?
        .starts_with('\n')
        .then(|| format!("/goal {objective}"))
}

/// A line per MCP server that failed or waits for sign-in at a start of the session (1.0.122). `updates.jsonl` never
/// records it; the sibling `events.jsonl` does. A line goes before the first reply of its second or later, so it sits
/// in the turn that follows the start, between the prompt and the reply as Claude Code's does.
/// shortcut: only the first `MAX_RECONSTRUCTION` bytes of `events.jsonl` are read; index it if sessions outgrow that.
fn mcp_lines(path: &Path, messages: &mut Vec<Value>) {
    let Ok(file) = open_transcript(&path.with_file_name("events.jsonl")) else {
        return;
    };
    let mut reader = BufReader::new(file.take(MAX_RECONSTRUCTION as u64));
    let mut offset = 0;
    while let Ok(line) = read_record_line(&mut reader) {
        if line.is_empty() {
            break;
        }
        let position = offset;
        offset += line.len();
        let Ok(event) = serde_json::from_slice::<Value>(&line) else {
            continue;
        };
        if event["type"] != "mcp_server_failed" {
            continue;
        }
        let Some(failure) = super::events::mcp_server(
            &format!("grok-mcp-{position}"),
            &event["server_name"],
            event["error_type"] == "auth_required",
            &event["ts"],
        ) else {
            continue;
        };
        // Compared to the second, the precision of `updates.jsonl`.
        let second = |value: &Value| value.as_str()?.get(..19).map(str::to_owned);
        let at = messages
            .iter()
            .position(|message| {
                !matches!(message["role"].as_str(), Some("user" | "event"))
                    && second(&message["timestamp"]) >= second(&event["ts"])
            })
            .unwrap_or(messages.len());
        messages.insert(at, failure);
    }
}

/// shortcut: only the end of `events.jsonl` is read; every turn repeats the setting, so raise this only if one turn outgrows it.
const EVENTS_TAIL: u64 = 1024 * 1024;

/// Whether Grok Build runs tools without asking (Shift+Tab or `/yolo`, 1.0.116). It is not in `updates.jsonl`: the
/// sibling `events.jsonl` records it at once (`yolo_toggled`) and on every `turn_started`. Unreadable or unrecorded
/// reports nothing, never "asks".
fn always_approve(path: &Path) -> bool {
    let read = || -> Option<bool> {
        let mut file = open_transcript(&path.with_file_name("events.jsonl")).ok()?;
        let length = file.metadata().ok()?.len();
        file.seek(SeekFrom::Start(length.saturating_sub(EVENTS_TAIL)))
            .ok()?;
        let mut tail = Vec::new();
        file.take(EVENTS_TAIL).read_to_end(&mut tail).ok()?;
        tail.split(|byte| *byte == b'\n').rev().find_map(|line| {
            let event: Value = serde_json::from_slice(line).ok()?;
            match event["type"].as_str()? {
                "yolo_toggled" => event["enabled"].as_bool(),
                "turn_started" => event["yolo_mode"].as_bool(),
                _ => None,
            }
        })
    };
    read() == Some(true)
}

fn grok_goal(update: &Value, timestamp: &str) -> Option<Value> {
    let status = match update["status"].as_str()? {
        "active" => "active",
        "user_paused" | "paused" | "doom_loop_paused" | "back_off_paused"
        | "no_progress_paused" | "infra_paused" => "paused",
        "blocked" => "blocked",
        "budget_limited" => "budget_limited",
        "complete" => "complete",
        _ => return None,
    };
    let objective = update["objective"]
        .as_str()
        .filter(|text| !text.trim().is_empty() && text.len() <= 16_384)?;
    let mut goal = json!({"objective": objective, "status": status, "updatedAt": timestamp});
    for (source, target) in [
        ("tokens_used", "tokensUsed"),
        ("token_budget", "tokenBudget"),
    ] {
        if let Some(value) = update[source].as_u64() {
            goal[target] = json!(value);
        }
    }
    if let Some(value) = update["elapsed_ms"].as_u64() {
        goal["timeUsedSeconds"] = json!(value / 1000);
    }
    Some(goal)
}

fn tool_patch(update: &Value) -> Result<Value> {
    let mut patch = json!({});
    for field in ["title", "rawInput", "status"] {
        if let Some(value) = update.get(field).filter(|value| !value.is_null()) {
            patch[field] = match field {
                // A command can be the whole title; this many characters always fit the name bound.
                "title" => json!(value
                    .as_str()
                    .ok_or(Error::InvalidEvent)?
                    .chars()
                    .take(MAX_TEXT / 4)
                    .collect::<String>()),
                "rawInput" => json!(value.to_string()),
                _ => match grok_acp::recorded_status(update) {
                    Some(status) => json!(status),
                    None => Value::Null,
                },
            };
        }
    }
    // The shared diff card reads an edit call's own input: keep the recorded kind and what the recorded diff changed.
    if let Some(kind) = update["kind"].as_str() {
        patch["kind"] = json!(kind);
    }
    if update["content"].is_array() {
        patch["edit"] = edit_call(update);
    }
    if update["rawOutput"]["type"] == "Bash" {
        patch["exit"] = update["rawOutput"]["exit_code"].clone();
    }
    for field in ["content", "rawOutput"] {
        if let Some(value) = update.get(field).filter(|value| !value.is_null()) {
            if field == "content" && !value.is_array() {
                return Err(Error::InvalidEvent);
            }
            let mut selected = json!({});
            selected[field] = value.clone();
            patch[field] = json!(grok_acp::tool_output(
                &selected,
                update["toolCallId"].as_str().ok_or(Error::InvalidEvent)?,
                false
            ));
        }
    }
    Ok(patch)
}

/// The name and input of the shared edit card for content that is exactly one ACP `diff` part, else null: `edit` with
/// `file_path`, `old_string` and `new_string`, or `create` with `file_path` and `content` when Grok says the file is new.
fn edit_call(update: &Value) -> Value {
    let [part] = update["content"].as_array().map_or(&[][..], Vec::as_slice) else {
        return Value::Null;
    };
    let old = match part.get("oldText") {
        None | Some(Value::Null) => Some(""),
        Some(old) => old.as_str(),
    };
    match (
        part["type"].as_str(),
        part["path"].as_str(),
        old,
        part["newText"].as_str(),
    ) {
        (Some("diff"), Some(path), Some(old), Some(new)) => {
            let created = old.is_empty()
                && update["rawOutput"]["EditsApplied"]["tool_output_for_prompt"]
                    .as_str()
                    .is_some_and(|said| said.ends_with("has been created."));
            match created {
                true => {
                    json!({"name":"create","input":json!({"file_path":path,"content":new}).to_string()})
                }
                false => {
                    json!({"name":"edit","input":json!({"file_path":path,"old_string":old,"new_string":new}).to_string()})
                }
            }
        }
        _ => Value::Null,
    }
}

/// A completed `edit` call that carries no diff but whose own input names the file and what it changed
/// (`old_string` and `new_string`, or `content`): the shared edit card reads that input, and the recorded output stays.
fn raw_edit(state: &Value) -> bool {
    let input: Value =
        serde_json::from_str(state["rawInput"].as_str().unwrap_or_default()).unwrap_or_default();
    let text = |key: &str| input[key].is_string();
    state["kind"] == "edit"
        && state["status"] == "completed"
        && text("file_path")
        && (text("old_string") && text("new_string") || text("content"))
}

fn reduce(actions: Vec<Action>) -> Result<Vec<Value>> {
    let mut messages: Vec<Value> = Vec::new();
    let mut tools: HashMap<String, (usize, Value)> = HashMap::new();
    let mut previous: Option<(String, String)> = None;
    let mut closed_keys = HashSet::new();
    for action in actions {
        match action {
            Action::Barrier => previous = None,
            Action::Chunk(message, key) => {
                let role = message["role"]
                    .as_str()
                    .ok_or(Error::InvalidEvent)?
                    .to_owned();
                let explicit_key = key.is_some();
                let key = key.unwrap_or_else(|| format!("unkeyed:{role}"));
                if previous.as_ref() == Some(&(role.clone(), key.clone())) {
                    join(messages.last_mut().ok_or(Error::InvalidEvent)?, &message)?;
                } else {
                    // Grok Build gives the index of a prompt it took back (cancelled, or a resumed goal's) to the next one.
                    if explicit_key
                        && !closed_keys.insert(key.clone())
                        && !key.starts_with("prompt:")
                    {
                        return Err(Error::InvalidEvent);
                    }
                    messages.push(message);
                }
                previous = Some((role, key));
            }
            Action::Tool(id, patch, initial, offset, timestamp) => {
                previous = None;
                if initial {
                    if tools.contains_key(&id) || !patch["title"].is_string() {
                        return Err(Error::InvalidEvent);
                    }
                    tools.insert(id.clone(), (messages.len(), json!({})));
                    messages.push(
                        json!({"id":format!("grok-tool-{offset}"),"role":"assistant","blocks":[],"timestamp":timestamp}),
                    );
                }
                let (_, state) = tools.get_mut(&id).ok_or(Error::InvalidEvent)?;
                for (key, value) in patch.as_object().ok_or(Error::InvalidEvent)? {
                    state[key] = value.clone();
                }
            }
        }
    }
    for (id, (index, state)) in tools {
        // A completed edit whose only output is its diff is the shared diff card, named and shaped as the other agents' edits.
        let edit = Some(&state["edit"]).filter(|edit| {
            edit.is_object() && state["kind"] == "edit" && state["status"] == "completed"
        });
        // Grok titles a command "Execute `…`", which names no tool; one with an exit code is named so its card reads as a shell call.
        let exit = state["exit"].as_i64();
        let mut call = match edit {
            Some(edit) => super::block(
                "tool_use",
                edit["input"].as_str().unwrap_or_default().into(),
                Some(id.clone()),
                edit["name"].as_str().map(Into::into),
            ),
            None => super::block(
                "tool_use",
                state["rawInput"].as_str().unwrap_or_default().into(),
                Some(id.clone()),
                Some(match (raw_edit(&state), exit.is_some()) {
                    (true, _) => "edit".into(),
                    (_, true) => "run_terminal_command".into(),
                    _ => state["title"].as_str().ok_or(Error::InvalidEvent)?.into(),
                }),
            ),
        };
        let mut output = state["content"]
            .as_array()
            .filter(|parts| !parts.is_empty())
            .or_else(|| state["rawOutput"].as_array())
            .filter(|_| edit.is_none())
            .cloned()
            .unwrap_or_default();
        // Grok records a command that exited non-zero as completed. The card reads the code off the output's first line;
        // `isError` is not an option, since clients refuse it from Grok.
        let failed = exit.filter(|code| *code != 0);
        if let (Some(code), Some(first)) = (failed, output.first_mut()) {
            let text = first["text"].as_str().unwrap_or_default();
            first["text"] = json!(format!("Exit code {code}\n{text}"));
        }
        if let Some(status) = failed.map(|_| "failed").or(state["status"].as_str()) {
            call["status"] = json!(status);
            for block in &mut output {
                block["status"] = json!(status);
            }
        }
        let mut blocks = vec![call];
        blocks.extend(output);
        messages[index]["blocks"] = json!(blocks);
        validate_normalized(&messages[index])?;
    }
    messages.iter_mut().for_each(fit);
    Ok(messages)
}

/// Adds one action. The next chunk of a streamed message joins the last action instead of becoming a record of its own,
/// so a long session costs one record and one retained message per message, not one per chunk.
fn push(
    actions: &mut Vec<Action>,
    action: Action,
    opens_prompt: bool,
    charged: &mut usize,
    count: &mut usize,
) -> Result<()> {
    if let Action::Chunk(message, key) = &action {
        if let (false, Some(Action::Chunk(last, last_key))) = (opens_prompt, actions.last_mut()) {
            if last["role"] == message["role"] && last_key == key {
                validate_normalized(message)?;
                *charged += serde_json::to_vec(&message["blocks"])
                    .map_err(|_| Error::InvalidEvent)?
                    .len();
                return join(last, message);
            }
        }
        *charged += normalized_size(message)?;
    }
    *count += 1;
    if *count > MAX_RECORDS {
        return Err(Error::InvalidArgument);
    }
    actions.push(action);
    Ok(())
}

/// The blocks of the next chunk of one message: text and thinking extend the tail block of their kind.
/// A block already over the bound is one large record that `fit` will cut, so nothing is joined to it or as it.
fn join(last: &mut Value, message: &Value) -> Result<()> {
    // A prompt of more than one part has no single exact text.
    if let Some(last) = last.as_object_mut() {
        last.remove("promptSha256");
    }
    let large = |block: &Value| {
        block["text"]
            .as_str()
            .is_some_and(|text| text.len() > MAX_TEXT)
    };
    for block in message["blocks"].as_array().ok_or(Error::InvalidEvent)? {
        let blocks = last["blocks"].as_array_mut().ok_or(Error::InvalidEvent)?;
        if matches!(block["type"].as_str(), Some("text" | "thinking"))
            && !large(block)
            && blocks
                .last()
                .is_some_and(|last| last["type"] == block["type"] && !large(last))
        {
            let tail = blocks.last_mut().ok_or(Error::InvalidEvent)?;
            let Value::String(text) = &mut tail["text"] else {
                return Err(Error::InvalidEvent);
            };
            let addition = block["text"].as_str().ok_or(Error::InvalidEvent)?;
            if text.len() + addition.len() > MAX_TEXT {
                return Err(Error::InvalidEvent);
            }
            text.push_str(addition);
        } else {
            blocks.push(block.clone());
        }
    }
    super::validate_message(last)
}

/// A plan update as one `plan` call carrying the shared plan card, so the plan chip and the card of the turn read it.
fn plan_action(card: Value, position: u64, timestamp: &str) -> Action {
    let mut call = super::block(
        "tool_use",
        String::new(),
        Some(format!("grok-plan-{position}")),
        Some("plan".into()),
    );
    call["card"] = card;
    let message = json!({"id":format!("grok-record-{position}"),"role":"assistant","blocks":[call],"timestamp":timestamp});
    Action::Chunk(message, Some(format!("record:{position}")))
}

fn display_action(record: &Value, position: u64, key: Option<String>) -> Result<Action> {
    let message = grok_acp::normalize(record, position).ok_or(Error::InvalidEvent)?;
    Ok(Action::Chunk(message, key))
}

fn validate_normalized(message: &Value) -> Result<()> {
    for block in message["blocks"].as_array().ok_or(Error::InvalidEvent)? {
        for field in ["id", "name"] {
            if block[field]
                .as_str()
                .is_some_and(|text| text.len() > MAX_TEXT)
            {
                return Err(Error::InvalidEvent);
            }
        }
    }
    super::validate_message(message)
}

fn normalized_size(message: &Value) -> Result<usize> {
    validate_normalized(message)?;
    super::message_size(message)
}

#[cfg(test)]
mod mutation_tests {
    use super::*;
    use std::{
        fs::{self, File},
        io::Write,
    };

    fn record(fill: char) -> Vec<u8> {
        let row = json!({"timestamp":1,"method":"session/update","params":{"sessionId":"owned-capture-fixture","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":fill.to_string().repeat(18000)}}}});
        format!("{row}\n").into_bytes()
    }

    fn changed_capture(case: &'static str) {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("updates.jsonl");
        fs::write(&path, record('Q')).unwrap();
        let selected = path.clone();
        let detached = directory.path().join("detached.jsonl");
        let original_at = fs::metadata(&path).unwrap().modified().unwrap();
        let changed_at = original_at + std::time::Duration::from_secs(2);
        super::super::mutation_observer::set(move || {
            match case {
                "truncate" => fs::write(&selected, b"").unwrap(),
                "rename" => {
                    fs::rename(&selected, detached).unwrap();
                    fs::write(&selected, record('Z')).unwrap();
                }
                "append" => fs::OpenOptions::new()
                    .append(true)
                    .open(&selected)
                    .unwrap()
                    .write_all(&record('Z'))
                    .unwrap(),
                _ => fs::write(&selected, record('Z')).unwrap(),
            }
            // Portable cases have an observably changed timestamp even on
            // coarse clocks; the Unix rename case isolates inode replacement.
            File::options()
                .write(true)
                .open(&selected)
                .unwrap()
                .set_modified(if cfg!(unix) && case == "rename" {
                    original_at
                } else {
                    changed_at
                })
                .unwrap();
        });
        let result = conversation(&path, 50, &Window::Tail);
        super::super::mutation_observer::clear();
        let (rows, mixed) = result
            .as_ref()
            .map(|page| {
                let text = page
                    .messages
                    .first()
                    .and_then(|row| row["blocks"][0]["text"].as_str())
                    .unwrap_or_default();
                (
                    page.messages.len(),
                    text.contains('Q') && text.contains('Z'),
                )
            })
            .unwrap_or_default();
        eprintln!(
            "Grok capture mutation={case} accepted={} rows={rows} mixed_old_new={mixed}",
            result.is_ok()
        );
        assert!(
            result.is_err(),
            "mutated recorded conversation was accepted: {case}"
        );
        assert!(matches!(result.unwrap_err(), Error::InvalidEvent));
    }

    #[test]
    fn truncated_capture_does_not_publish_a_shorter_history() {
        changed_capture("truncate");
    }
    #[test]
    fn renamed_capture_does_not_publish_the_detached_source() {
        changed_capture("rename");
    }
    #[test]
    fn rewritten_capture_does_not_publish_mixed_old_and_new_text() {
        changed_capture("rewrite");
    }

    #[test]
    fn append_during_capture_fails_without_retrying_or_publishing_a_prefix() {
        changed_capture("append");
    }

    #[test]
    fn stable_split_utf8_tail_waits_and_append_before_an_explicit_read_completes_it() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("stable.jsonl");
        let first = record('Q');
        let second = record('é');
        let split = second.iter().position(|byte| *byte == 0xc3).unwrap() + 1;
        let mut bytes = first.clone();
        bytes.extend_from_slice(&second[..split]);
        fs::write(&path, &bytes).unwrap();
        let partial = conversation(&path, 50, &Window::Tail).unwrap();
        assert_eq!(partial.next_offset, first.len() as u64);
        assert_eq!(partial.messages.len(), 1);
        assert!(!partial.has_more);
        assert_eq!(fs::read(&path).unwrap(), bytes);
        fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .unwrap()
            .write_all(&second[split..])
            .unwrap();
        let completed = conversation(&path, 50, &Window::Tail).unwrap();
        assert_eq!(completed.next_offset, (first.len() + second.len()) as u64);
        assert!(completed.messages[0]["blocks"][0]["text"]
            .as_str()
            .unwrap()
            .ends_with(&"é".repeat(18000)));
    }

    #[test]
    fn stable_valid_json_without_newline_is_not_consumed() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("unterminated.jsonl");
        let mut bytes = record('Q');
        bytes.pop();
        fs::write(&path, bytes).unwrap();
        let pending = conversation(&path, 50, &Window::Tail).unwrap();
        assert!(pending.messages.is_empty());
        assert_eq!(pending.next_offset, 0);
        assert!(!pending.has_more);
    }
}
