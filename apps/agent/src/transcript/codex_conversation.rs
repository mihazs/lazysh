//! Recorded UI history, qualified against Codex 0.166.0. Not model context.
use super::window::{fit, select, Window, MAX_TEXT};
use super::{
    codex_lineage, events, interaction, message_size, Error, Result, TranscriptAgent,
    TranscriptPage, MAX_PAGE,
};
use serde_json::{json, Value};
#[path = "codex_index.rs"]
pub(super) mod index;
use std::{
    collections::{HashMap, HashSet},
    path::Path,
};

#[derive(Default)]
struct Turn {
    id: String,
    explicit: bool,
    messages: Vec<Value>,
    items: HashMap<String, usize>,
    compacted: bool,
}
#[derive(Default)]
struct Projection {
    turns: Vec<Turn>,
    current: Option<Turn>,
}
impl Projection {
    fn finish(&mut self) {
        if let Some(turn) = self.current.take() {
            if turn.explicit || turn.compacted || !turn.messages.is_empty() {
                self.turns.push(turn);
            }
        }
    }
    fn turn(&mut self, id: Option<&str>) -> &mut Turn {
        if let Some(id) = id {
            if self.current.as_ref().is_some_and(|turn| turn.id == id) {
                return self.current.as_mut().unwrap();
            }
            if let Some(index) = self.turns.iter().position(|turn| turn.id == id) {
                return &mut self.turns[index];
            }
            if self.current.is_some() {
                self.finish();
            }
        }
        self.current.get_or_insert_with(|| Turn {
            id: id.unwrap_or("").to_owned(),
            ..Turn::default()
        })
    }
    fn put(&mut self, turn: Option<&str>, mut message: Value) -> Result<()> {
        message_size(&message)?;
        if message["blocks"].as_array().is_some_and(|blocks| {
            blocks.iter().any(|block| {
                ["name", "id"].iter().any(|field| {
                    block[*field]
                        .as_str()
                        .is_some_and(|text| text.len() > MAX_TEXT)
                })
            })
        }) {
            return Err(Error::InvalidEvent);
        }
        fit(&mut message);
        let id = message["id"]
            .as_str()
            .ok_or(Error::InvalidEvent)?
            .to_owned();
        let turn = self.turn(turn);
        if !turn.id.is_empty() {
            let scoped = format!("{}:{}{}", turn.id.len(), turn.id, id);
            if scoped.len() > 4096 {
                return Err(Error::InvalidEvent);
            }
            message["id"] = json!(scoped);
        }
        if let Some(index) = turn.items.get(&id) {
            turn.messages[*index] = message;
        } else {
            turn.items.insert(id, turn.messages.len());
            turn.messages.push(message);
        }
        Ok(())
    }
}
fn text(kind: &str, value: &str) -> Value {
    json!({"type":kind,"text":value})
}
/// The embedded `data:` URL of a user-attached image part; a path or a link is never followed.
fn embedded_image(part: &Value) -> Option<Option<&Value>> {
    matches!(
        part["type"].as_str(),
        Some("image" | "Image" | "input_image" | "inputImage")
    )
    .then(|| part.get("image_url").or_else(|| part.get("url")))
}
/// A placeholder for the attachment, with the bounded preview only when the bytes are an admissible PNG or JPEG.
fn image_block(url: Option<&Value>) -> Value {
    let mut block = json!({"type":"image","text":"Attachment: view in the host agent terminal"});
    if let Some(preview) = url
        .and_then(Value::as_str)
        .and_then(super::inline_image::admit_data_url)
    {
        block["imagePreview"] = preview;
    }
    block
}
fn message(id: &str, role: &str, blocks: Vec<Value>, timestamp: &Value) -> Option<Value> {
    if blocks.is_empty() {
        return None;
    }
    let mut value = json!({"id":id,"role":role,"blocks":blocks});
    if let Some(timestamp) = timestamp.as_str() {
        value["timestamp"] = json!(timestamp);
    }
    Some(value)
}
fn required<'a>(value: &'a Value, field: &str) -> Result<&'a str> {
    value[field]
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= 4096)
        .ok_or(Error::InvalidEvent)
}
fn output_text(value: &Value) -> String {
    if let Some(text) = value.as_str() {
        return text.to_owned();
    }
    value
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|part| {
            matches!(
                part["type"].as_str(),
                Some("input_text" | "output_text" | "text" | "inputText")
            )
            .then(|| part["text"].as_str())
            .flatten()
        })
        .collect::<Vec<_>>()
        .join("\n")
}
/// A Codex `FileChange` item as one patch the Agent view draws as a diff card: `*** Add File:`, `*** Update File:` and
/// `*** Delete File:` blocks whose lines carry the `+`, `-` and context marks. Bounded, so a large new file is cut.
fn file_change_patch(changes: &Value) -> Option<String> {
    const MAX_PATCH: usize = 32 * 1024;
    let mut patch = String::from("*** Begin Patch\n");
    for (path, change) in changes.as_object()? {
        let (verb, body, mark) = match change["type"].as_str()? {
            "add" => ("Add", change["content"].as_str()?, "+"),
            "delete" => ("Delete", change["content"].as_str()?, "-"),
            "update" => ("Update", change["unified_diff"].as_str()?, ""),
            _ => return None,
        };
        patch.push_str(&format!("*** {verb} File: {path}\n"));
        if let Some(moved) = change["move_path"].as_str().filter(|_| verb == "Update") {
            patch.push_str(&format!("*** Move to: {moved}\n"));
        }
        for line in body.lines() {
            patch.push_str(mark);
            patch.push_str(line);
            patch.push('\n');
        }
        if patch.len() > MAX_PATCH {
            let mut cut = MAX_PATCH;
            while !patch.is_char_boundary(cut) {
                cut -= 1;
            }
            patch.truncate(cut);
            patch.push('\n');
            break;
        }
    }
    patch.push_str("*** End Patch");
    Some(patch)
}
/// A recorded Codex argv as the command a person reads. Codex records `[shell, "-lc", script]`: the script is the command,
/// and joining the wrapper to it loses the quoting the Agent view reads the changed files from.
fn command_line(argv: &[Value]) -> String {
    let argv: Vec<_> = argv.iter().filter_map(Value::as_str).collect();
    match argv.as_slice() {
        [shell, "-c" | "-lc", script]
            if matches!(
                shell.rsplit('/').next(),
                Some("sh" | "bash" | "zsh" | "dash")
            ) =>
        {
            (*script).to_owned()
        }
        _ => argv.join(" "),
    }
}
/// A Codex multi-agent item as one event line of the conversation: what the sub-agent's thread did (`SubAgentActivity`) or
/// the multi-agent call the agent made (`CollabAgentToolCall`). Codex encrypts the task and message texts it writes, so a
/// line names the sub-agent, its model and effort and what happened to it, never what was said.
fn sub_agent_line(item: &Value, id: &str, timestamp: &Value) -> Option<Value> {
    if item["type"] == "SubAgentActivity" {
        let kind = match item["kind"].as_str()? {
            "started" => "subAgentStarted",
            "interacted" => "subAgentAsked",
            "completed" => "subAgentCompleted",
            "interrupted" => "subAgentStopped",
            _ => return None,
        };
        let model = ["model", "reasoning_effort"]
            .iter()
            .filter(|_| kind == "subAgentStarted")
            .filter_map(|field| item[*field].as_str())
            .collect::<Vec<_>>()
            .join(" \u{b7} ");
        return Some(events::sub_agent(
            id,
            kind,
            item["agent_path"].as_str(),
            item["agent_thread_id"].as_str(),
            Some(&model),
            timestamp,
        ));
    }
    let kind = match item["tool"]
        .as_str()?
        .to_ascii_lowercase()
        .replace('_', "")
        .as_str()
    {
        "spawnagent" => "subAgentStarted",
        "sendinput" | "sendmessage" | "resumeagent" => "subAgentAsked",
        "wait" | "waitagent" => "subAgentWaited",
        "closeagent" => "subAgentStopped",
        _ => return None,
    };
    // One line per agent the call names: its thread and the state it reported.
    let mut lines: Vec<String> = item["agents_states"]
        .as_object()
        .into_iter()
        .flatten()
        .take(32)
        .map(|(thread, state)| {
            let status = state["status"].as_str().unwrap_or("unknown");
            match state["message"].as_str().and_then(|m| m.lines().next()) {
                Some(line) if !line.is_empty() => format!("{thread}: {status} - {line}"),
                _ => format!("{thread}: {status}"),
            }
        })
        .collect();
    if item["status"] == "failed" {
        lines.insert(0, "failed".to_owned());
    }
    Some(events::sub_agent(
        id,
        kind,
        None,
        None,
        Some(&lines.join("\n")),
        timestamp,
    ))
}
/// A readable payload of Codex agent mail (`Message Type: ...\nPayload:\n<text>`): the parts that are not ciphertext.
fn mail_payload(parts: &Value) -> String {
    parts
        .as_array()
        .into_iter()
        .flatten()
        .filter(|part| part["type"] == "input_text")
        .filter_map(|part| part["text"].as_str()?.split_once("Payload:\n"))
        .map(|(_, payload)| payload.trim())
        .filter(|payload| !payload.starts_with("gAAAA"))
        .collect::<Vec<_>>()
        .join("\n")
}
/// What a `response_item` records of the multi-agent v2 protocol, as an event line: the `collaboration` calls, the output of
/// a wait or a listing (`call_seen`: its call is already a line of the turn), and the mail a sub-agent sends. The parent's own
/// messages to a sub-agent are the calls' lines, so mail from an agent to one below it adds nothing.
fn collab_line(payload: &Value, timestamp: &Value, call_seen: bool) -> Option<Value> {
    let line = |id, kind, agent, detail: Option<&str>| {
        Some(events::sub_agent(id, kind, agent, None, detail, timestamp))
    };
    match payload["type"].as_str()? {
        "function_call" if payload["namespace"] == "collaboration" => {
            let arguments: Value = serde_json::from_str(payload["arguments"].as_str()?).ok()?;
            let id = payload["call_id"].as_str()?;
            let target = |field: &str| arguments[field].as_str();
            match payload["name"].as_str()? {
                "spawn_agent" => line(id, "subAgentStarted", target("task_name"), target("model")),
                "send_message" | "followup_task" => {
                    line(id, "subAgentAsked", target("target"), None)
                }
                "interrupt_agent" | "close_agent" => {
                    line(id, "subAgentStopped", target("target"), None)
                }
                "wait_agent" => line(id, "subAgentWaited", None, None),
                "list_agents" => line(id, "subAgentStatus", None, None),
                _ => None,
            }
        }
        "function_call_output" if call_seen => {
            let output: Value = serde_json::from_str(payload["output"].as_str()?).ok()?;
            let id = payload["call_id"].as_str()?;
            if output["timed_out"].is_boolean() {
                return line(id, "subAgentWaited", output["message"].as_str(), None);
            }
            // `agent_status` is a word, or `{"completed": "<what it answered>"}`.
            let statuses = output["agents"]
                .as_array()?
                .iter()
                .filter_map(|agent| {
                    let name = agent["agent_name"].as_str()?;
                    let state = match &agent["agent_status"] {
                        Value::String(word) => word.clone(),
                        Value::Object(map) => {
                            map.iter().next().map_or_else(String::new, |(word, said)| {
                                let first = said.as_str().and_then(|said| said.lines().next());
                                first.map_or_else(
                                    || word.clone(),
                                    |first| format!("{word} - {first}"),
                                )
                            })
                        }
                        _ => String::new(),
                    };
                    Some(format!("{name}: {state}"))
                })
                .take(32)
                .collect::<Vec<_>>();
            line(id, "subAgentStatus", None, Some(&statuses.join("\n")))
        }
        "agent_message" => {
            let (author, recipient) = (payload["author"].as_str()?, payload["recipient"].as_str()?);
            if recipient.starts_with(&format!("{author}/")) {
                return None;
            }
            let answer = payload["content"][0]["text"]
                .as_str()?
                .contains("Message Type: FINAL_ANSWER");
            line(
                payload["id"].as_str()?,
                if answer {
                    "subAgentAnswered"
                } else {
                    "subAgentSaid"
                },
                Some(author),
                Some(&mail_payload(&payload["content"])),
            )
        }
        _ => None,
    }
}
/// Recorded async questions are history, not authority to answer a client-local live queue.
fn recorded_async_questions(item: &Value) -> Option<Value> {
    if item["type"] != "AgentMessage" || item["delivery"] != "async" {
        return None;
    }
    let id = required(item, "id").ok()?;
    let [part] = item["content"].as_array()?.as_slice() else {
        return None;
    };
    if !matches!(part["type"].as_str(), Some("Text" | "text")) || part["text"].as_str().is_none() {
        return None;
    }
    let questions = item["questions"].as_array()?;
    if !(1..=32).contains(&questions.len()) || id.len() > 256 {
        return None;
    }
    fn text(value: &Value) -> Option<&str> {
        value
            .as_str()
            .filter(|text| !text.trim().is_empty() && text.len() <= 4096)
    }
    let mut result = Vec::with_capacity(questions.len());
    for (index, question) in questions.iter().enumerate() {
        let title = text(&question["title"])?;
        let options = match question.get("options") {
            None | Some(Value::Null) => Vec::new(),
            Some(value) => {
                let values = value.as_array()?;
                if values.len() > 12 {
                    return None;
                }
                values.iter().map(text).collect::<Option<Vec<_>>>()?
            }
        };
        let question_id = serde_json::to_string(&("request_user_input_async", id, index)).ok()?;
        result.push(json!({"id":question_id,"title":title,"options":options}));
    }
    let result = Value::Array(result);
    (serde_json::to_vec(&result).ok()?.len() <= 16 * 1024).then_some(result)
}

/// Legacy compatibility events normally own display text. Async AgentMessage items
/// have their own completed record and no matching ordinary compatibility event.
fn legacy_suppressed_item(event: &Value) -> bool {
    event["type"] == "item_completed"
        && matches!(
            event["item"]["type"].as_str(),
            Some("UserMessage" | "AgentMessage" | "Reasoning")
        )
        && recorded_async_questions(&event["item"]).is_none()
}

pub(super) fn canonical(item: &Value, timestamp: &Value, images: bool) -> Result<Option<Value>> {
    let kind = required(item, "type")?;
    let id = required(item, "id")?;
    let (role, blocks) = match kind {
        "UserMessage" | "AgentMessage" => {
            let parts = item["content"].as_array().ok_or(Error::InvalidEvent)?;
            let mut blocks: Vec<Value> = parts
                .iter()
                .filter_map(|part| {
                    if images && kind == "UserMessage" {
                        if let Some(url) = embedded_image(part) {
                            return Some(image_block(url));
                        }
                    }
                    match part["type"].as_str()? {
                        "text" | "Text" => part["text"].as_str().map(|s| text("text", s)),
                        // Known inputs with nothing of their own to draw.
                        "image" | "local_image" | "localImage" | "skill" | "mention" => None,
                        kind => super::unmapped_part(kind),
                    }
                })
                .collect();
            if blocks.len() == 1 {
                if let Some(questions) = recorded_async_questions(item) {
                    blocks[0]["recordedAsyncQuestions"] = questions;
                }
            }
            (
                if kind == "UserMessage" {
                    "user"
                } else {
                    "assistant"
                },
                blocks,
            )
        }
        "Reasoning" => (
            "assistant",
            item["summary_text"]
                .as_array()
                .ok_or(Error::InvalidEvent)?
                .iter()
                .filter_map(Value::as_str)
                .map(|s| text("thinking", s))
                .collect(),
        ),
        "Plan" => ("assistant", {
            let value = item["text"].as_str().ok_or(Error::InvalidEvent)?;
            if value.is_empty() {
                Vec::new()
            } else {
                vec![json!({"type":"text","text":value,"card":{"kind":"proposed_plan"}})]
            }
        }),
        "WebSearch" => {
            let query: String = item["query"]
                .as_str()
                .ok_or(Error::InvalidEvent)?
                .chars()
                .take(2000)
                .collect();
            (
                "assistant",
                vec![
                    json!({"type":"tool_use","id":id,"name":"WebSearch","text":json!({"query":query}).to_string()}),
                ],
            )
        }
        "CommandExecution" => {
            let command = command_line(item["command"].as_array().ok_or(Error::InvalidEvent)?);
            let mut blocks =
                vec![json!({"type":"tool_use","id":id,"name":"command","text":command})];
            if let Some(output) = item["aggregated_output"].as_str() {
                let failed = matches!(item["status"].as_str(), Some("failed" | "declined"))
                    || item["exit_code"].as_i64().is_some_and(|n| n != 0);
                blocks.push(json!({"type":"tool_result","id":id,"text":output,"isError":failed}));
            }
            ("assistant", blocks)
        }
        "FileChange" => {
            let patch = file_change_patch(&item["changes"]).ok_or(Error::InvalidEvent)?;
            let mut blocks =
                vec![json!({"type":"tool_use","id":id,"name":"apply_patch","text":patch})];
            if let Some(status) = item["status"].as_str() {
                let failed = matches!(status, "failed" | "declined");
                let output = [item["stdout"].as_str(), item["stderr"].as_str()]
                    .into_iter()
                    .flatten()
                    .filter(|part| !part.is_empty())
                    .collect::<Vec<_>>()
                    .join("\n");
                blocks.push(json!({"type":"tool_result","id":id,"text":output,"isError":failed}));
            }
            ("assistant", blocks)
        }
        "FunctionCallOutput" => {
            let name = required(item, "name")?;
            if !item["output"].is_string() && !item["output"].is_array() {
                return Err(Error::InvalidEvent);
            }
            let output = output_text(&item["output"]);
            (
                "tool",
                vec![json!({"type":"tool_result","id":id,"name":name,"text":output})],
            )
        }
        "DynamicToolCall" | "McpToolCall" => {
            let tool = required(item, "tool")?;
            let mut blocks = vec![
                json!({"type":"tool_use","id":id,"name":tool,"text":item["arguments"].to_string()}),
            ];
            let parts = if kind == "DynamicToolCall" {
                &item["content_items"]
            } else {
                &item["result"]["content"]
            };
            let mut output = output_text(parts);
            let error = item["error"]
                .as_str()
                .or_else(|| item["error"]["message"].as_str());
            if let Some(error) = error {
                if !output.is_empty() {
                    output.push('\n');
                }
                output.push_str(error);
            }
            if !parts.is_null() || error.is_some() {
                blocks.push(json!({"type":"tool_result","id":id,"text":output,"isError":error.is_some() || item["success"] == false || item["result"]["isError"] == true}));
            }
            ("assistant", blocks)
        }
        "SubAgentActivity" | "CollabAgentToolCall" => {
            return Ok(sub_agent_line(item, id, timestamp))
        }
        // Compaction has its own record, which draws the line.
        // Compaction and the review mode markers draw nothing of their own, so they never move a turn.
        "ContextCompaction" | "EnteredReviewMode" | "ExitedReviewMode" => return Ok(None),
        // Another item type is a label alone: its payload stays private and gains no approval/stop authority.
        other => return Ok(events::labelled(id, other, "", timestamp)),
    };
    Ok(message(id, role, blocks, timestamp))
}
/// Whether a canonical item belongs in the thread's conversation. `/review` runs on its own thread but records into this
/// rollout, between the two review mode items; its prompt is not something the user sent.
fn admits_item(event: &Value, thread: &str, reviewing: &mut bool) -> Result<bool> {
    let kind = event["item"]["type"].as_str();
    if required(event, "thread_id")? == thread {
        match kind {
            Some("EnteredReviewMode") => *reviewing = true,
            Some("ExitedReviewMode") => *reviewing = false,
            _ => {}
        }
        return Ok(true);
    }
    if !*reviewing {
        return Err(Error::InvalidEvent);
    }
    Ok(kind != Some("UserMessage"))
}

fn canonical_event(event: &Value, timestamp: &Value, images: bool) -> Result<Option<Value>> {
    let item = &event["item"];
    let mut projected = canonical(item, timestamp, images)?;
    if event["type"] == "item_completed" && item["type"] == "UserMessage" {
        if let (Some(message), Some(text)) = (
            projected.as_mut(),
            super::prompt_receipt::single_text(&item["content"], &["text", "Text"]),
        ) {
            super::prompt_receipt::annotate(message, text);
        }
    }
    Ok(projected)
}

fn legacy(event: &Value, key: &str, timestamp: &Value, images: bool) -> Result<Option<Value>> {
    let kind = required(event, "type")?;
    let (role, blocks, id) = match kind {
        "user_message" | "agent_message" => (
            if kind == "user_message" {
                "user"
            } else {
                "assistant"
            },
            event["message"]
                .as_str()
                .map(|s| {
                    let mut blocks = vec![text("text", s)];
                    if images && kind == "user_message" {
                        // A local file is never read: it only says an image was attached.
                        let attached = |key: &str| event[key].as_array().into_iter().flatten();
                        blocks.extend(attached("images").map(|url| image_block(Some(url))));
                        blocks.extend(attached("local_images").map(|_| image_block(None)));
                    }
                    blocks
                })
                .ok_or(Error::InvalidEvent)?,
            key.to_owned(),
        ),
        "agent_reasoning" => (
            "assistant",
            event["text"]
                .as_str()
                .map(|s| vec![text("thinking", s)])
                .ok_or(Error::InvalidEvent)?,
            key.to_owned(),
        ),
        "exec_command_begin" | "exec_command_end" => {
            let id = required(event, "call_id")?;
            let command = event["command"]
                .as_array()
                .map(|args| command_line(args))
                .unwrap_or_default();
            let mut blocks =
                vec![json!({"type":"tool_use","id":id,"name":"command","text":command})];
            if kind == "exec_command_end" {
                let output = event["aggregated_output"].as_str().unwrap_or("");
                blocks.push(json!({"type":"tool_result","id":id,"text":output,"isError":event["exit_code"].as_i64().is_some_and(|n|n != 0)}));
            }
            ("assistant", blocks, format!("command:{id}"))
        }
        "dynamic_tool_call_response" => {
            let mut item = event.clone();
            item["type"] = json!("DynamicToolCall");
            item["id"] = json!(required(event, "call_id")?);
            return canonical(&item, timestamp, images);
        }
        "mcp_tool_call_end" => {
            let item = json!({"type":"McpToolCall","id":required(event,"call_id")?,"tool":event["invocation"]["tool"],"arguments":event["invocation"]["arguments"],"result":event["result"]["Ok"],"error":event["result"]["Err"]});
            return canonical(&item, timestamp, images);
        }
        "web_search_end" => {
            let item =
                json!({"type":"WebSearch","id":required(event,"call_id")?,"query":event["query"]});
            return canonical(&item, timestamp, images);
        }
        "item_completed" => return canonical_event(event, timestamp, images),
        _ => return Ok(None),
    };
    let mut projected = message(&id, role, blocks, timestamp);
    if kind == "user_message"
        && ["images", "local_images", "text_elements"]
            .iter()
            .all(|key| super::prompt_receipt::empty_or_absent(&event[*key]))
    {
        if let (Some(message), Some(text)) = (projected.as_mut(), event["message"].as_str()) {
            super::prompt_receipt::annotate(message, text);
        }
    }
    Ok(projected)
}

/// Records and events the Codex CLI writes for itself (usage, settings, streaming deltas, startup state): never shown, so the
/// fallback below does not flood the view.
const HOUSEKEEPING: &[&str] = &[
    "session_meta",
    "turn_context",
    "inter_agent_communication_metadata",
    "token_count",
    "token_usage_record",
    "thread_settings_applied",
    "world_state",
    "session_configured",
    "context_compacted",
    "turn_diff",
    "shutdown_complete",
    "agent_message_delta",
    "agent_message_content_delta",
    "agent_reasoning_delta",
    "agent_reasoning_raw_content",
    "agent_reasoning_raw_content_delta",
    "agent_reasoning_section_break",
    "reasoning_content_delta",
    "reasoning_raw_content_delta",
    "exec_command_output_delta",
    "mcp_startup_update",
    "mcp_startup_complete",
    "mcp_list_tools_response",
    "list_custom_prompts_response",
    "list_skills_response",
    "get_history_entry_response",
];
/// Top-level record types and `event_msg` types the projections above handle.
const MAPPED: &[&str] = &[
    "response_item",
    "event_msg",
    "compacted",
    "task_started",
    "turn_started",
    "turn_aborted",
    "task_complete",
    "turn_complete",
    "thread_goal_updated",
    "thread_rolled_back",
    "user_message",
    "agent_message",
    "agent_reasoning",
    "exec_command_begin",
    "exec_command_end",
    "dynamic_tool_call_response",
    "mcp_tool_call_end",
    "web_search_end",
    "item_started",
    "item_completed",
];

/// A top-level record or `event_msg` of a type neither mapped nor housekeeping: a label-only line, never its payload.
fn unmapped_record(value: &Value, key: &str) -> Option<Value> {
    let kind = if value["type"] == "event_msg" {
        value["payload"]["type"].as_str()
    } else {
        value["type"].as_str()
    }?;
    if MAPPED.contains(&kind) || HOUSEKEEPING.contains(&kind) {
        return None;
    }
    events::labelled(&format!("unmapped-{key}"), kind, "", &value["timestamp"])
}

/// Track recorded `request_user_input` calls that have no output yet.
fn pending_question(payload: &Value, asked: &mut HashSet<String>) {
    let Some(call) = payload["call_id"].as_str() else {
        return;
    };
    match payload["type"].as_str() {
        Some("function_call")
            if payload["name"]
                .as_str()
                .is_some_and(|name| interaction::awaits_answer(TranscriptAgent::Codex, name)) =>
        {
            asked.insert(call.to_owned());
        }
        Some("function_call_output") => {
            asked.remove(call);
        }
        _ => {}
    }
}

pub(super) fn conversation(
    path: &Path,
    limit: u8,
    images: bool,
    window: &Window,
) -> Result<TranscriptPage> {
    let history = codex_lineage::read(path)?;
    project_with_children(path, history, limit, images, window)
}

pub(super) fn conversation_large(
    path: &Path,
    limit: u8,
    images: bool,
    window: &Window,
) -> Result<TranscriptPage> {
    conversation_with_mode(path, limit, images, window, codex_lineage::ReadMode::Large)
}

pub(super) fn conversation_with_mode(
    path: &Path,
    limit: u8,
    images: bool,
    window: &Window,
    mode: codex_lineage::ReadMode<'_>,
) -> Result<TranscriptPage> {
    let history = codex_lineage::read_large(path, images, mode)?;
    project_with_children(path, history, limit, images, window)
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
pub(super) fn anchored(
    root: &crate::managed_directory::Directory,
    path: &Path,
    limit: u8,
    expected: &super::SourceSnapshot,
    window: &Window,
    mode: codex_lineage::ReadMode<'_>,
) -> Result<TranscriptPage> {
    if !(1..=100).contains(&limit) {
        return Err(Error::InvalidArgument);
    }
    let history = codex_lineage::read_anchored(root, path, expected, mode)?;
    project_with_children(path, history, limit, false, window)
}

fn project_with_children(
    path: &Path,
    history: codex_lineage::History<'_>,
    limit: u8,
    images: bool,
    window: &Window,
) -> Result<TranscriptPage> {
    let mut page = project(history, limit, images, window)?;
    super::codex_children::attach(&mut page, path);
    super::database::apply_codex_goal(&mut page, path);
    Ok(page)
}

fn project(
    history: codex_lineage::History<'_>,
    limit: u8,
    images: bool,
    window: &Window,
) -> Result<TranscriptPage> {
    if history.indexed.is_some() {
        return project_indexed(history, limit, images, window);
    }
    let mut projection = Projection::default();
    let mut activity = None;
    let mut asked = HashSet::new();
    let mut session = super::session_info::Session::default();
    let mut goal_seen: Option<(Option<&str>, Option<&str>)> = None;
    let mut agents = super::work::CodexAgents::default();
    let mut reviewing = false;
    for record in &history.records {
        let value = &record.value;
        session.codex(value);
        if value["type"] == "response_item" {
            // Turn state only: model-context items never become messages here.
            pending_question(&value["payload"], &mut asked);
            if value["payload"]["type"] == "agent_message" {
                agents.message(&value["payload"], value["timestamp"].as_str());
            }
            let payload = &value["payload"];
            let seen = payload["call_id"].as_str().is_some_and(|id| {
                projection
                    .current
                    .as_ref()
                    .is_some_and(|turn| turn.items.contains_key(id))
            });
            if let Some(line) = collab_line(payload, &value["timestamp"], seen) {
                projection.put(None, line)?;
            }
        }
        if value["type"] == "compacted" {
            projection.turn(None).compacted = true;
            let id = format!("compacted-{}", record.key);
            projection.put(None, super::events::compacted(&id, &value["timestamp"]))?;
            continue;
        }
        if let Some(line) = unmapped_record(value, &record.key) {
            projection.put(
                value["payload"]["turn_id"]
                    .as_str()
                    .filter(|id| !id.is_empty()),
                line,
            )?;
            continue;
        }
        if value["type"] != "event_msg" {
            continue;
        }
        let event = &value["payload"];
        if event["type"] == "item_completed" && event["item"]["type"] == "SubAgentActivity" {
            agents.observe(&event["item"], value["timestamp"].as_str());
        }
        match required(event, "type")? {
            "task_started" | "turn_started" => {
                activity = Some("working");
                projection.finish();
                projection.current = Some(Turn {
                    id: required(event, "turn_id")?.to_owned(),
                    explicit: true,
                    ..Turn::default()
                });
                continue;
            }
            "turn_aborted" => {
                activity = Some("stopped");
                asked.clear();
                continue;
            }
            "task_complete" | "turn_complete" => {
                activity = Some("idle");
                asked.clear();
                if event["turn_id"]
                    .as_str()
                    .is_some_and(|id| projection.turns.iter().any(|turn| turn.id == id))
                {
                    continue;
                }
                projection.finish();
                continue;
            }
            "thread_goal_updated" => {
                // Updates repeat while the goal runs; only a new goal or a new status is an event.
                let goal = &event["goal"];
                let key = (goal["objective"].as_str(), goal["status"].as_str());
                if goal_seen != Some(key) {
                    goal_seen = Some(key);
                    let id = format!("goal-{}", record.key);
                    if let Some(message) = super::events::codex_goal(&id, goal, &value["timestamp"])
                    {
                        projection.put(event["turn_id"].as_str(), message)?;
                    }
                }
                continue;
            }
            "thread_rolled_back" => {
                let count = event["num_turns"].as_u64().ok_or(Error::InvalidEvent)?;
                projection.finish();
                projection.turns.truncate(
                    projection
                        .turns
                        .len()
                        .saturating_sub(usize::try_from(count).unwrap_or(usize::MAX)),
                );
                continue;
            }
            "user_message"
                if history.mode == "legacy"
                    && projection.current.as_ref().is_some_and(|turn| {
                        !turn.explicit && !(turn.compacted && turn.messages.is_empty())
                    }) =>
            {
                projection.finish()
            }
            _ => {}
        }
        let projected = if history.mode == "paginated" {
            if !matches!(
                event["type"].as_str(),
                Some("item_started" | "item_completed")
            ) {
                continue;
            }
            required(event, "turn_id")?;
            if !admits_item(event, &record.thread, &mut reviewing)? {
                continue;
            }
            canonical_event(event, &value["timestamp"], images)?
        } else {
            // Legacy compatibility events own display text; response_item is
            // model context and can contain reinjection/private compaction data.
            if legacy_suppressed_item(event) {
                continue;
            }
            legacy(event, &record.key, &value["timestamp"], images)?
        };
        if let Some(message) = projected {
            let turn = event["turn_id"].as_str().filter(|id| !id.is_empty());
            projection.put(turn, message)?;
        }
    }
    projection.finish();
    let all = projection
        .turns
        .into_iter()
        .flat_map(|turn| turn.messages)
        .collect::<Vec<_>>();
    let selected = select(all, window, limit)?;
    history.verify()?;
    Ok(TranscriptPage {
        schema_version: 1,
        view: "active_branch",
        agent: TranscriptAgent::Codex,
        messages: selected.messages,
        next_offset: history.offset,
        has_more: false,
        branch_id: Some(history.thread),
        truncated: selected.has_older,
        has_newer: selected.has_newer,
        checkpoint: None,
        activity: match activity {
            Some("working") if !asked.is_empty() => Some("waiting"),
            other => other,
        },
        queued: Vec::new(),
        work: agents.into_work(),
        session: session.into_value(),
    })
}

/// Materialize only the requested page from a complete bounded index. Every selected
/// record is checked against its indexed hash, then all source prefixes are reverified.
fn project_indexed(
    history: codex_lineage::History<'_>,
    limit: u8,
    images: bool,
    window: &Window,
) -> Result<TranscriptPage> {
    let state = history.indexed.as_ref().ok_or(Error::InvalidEvent)?;
    let indexed = &state.messages;
    let find = |id: &str| {
        indexed
            .iter()
            .position(|item| item.id == id)
            .ok_or(Error::InvalidArgument)
    };
    let (forward, at) = super::window::position(window, indexed.len(), find)?;
    let (mut lo, mut hi) = (at, at);
    let mut bytes = 0;
    let mut messages = std::collections::VecDeque::new();
    while hi - lo < usize::from(limit) {
        let Some(next) = (if forward {
            (hi < indexed.len()).then_some(hi)
        } else {
            lo.checked_sub(1)
        }) else {
            break;
        };
        let item = &indexed[next];
        let record = history.read_indexed_record(&item.key, &item.record_hash)?;
        let message = index::materialize(&record, &item.key, &item.turn_id, item.kind, images)?;
        if message["id"].as_str() != Some(item.id.as_str()) {
            return Err(Error::InvalidEvent);
        }
        let size = message_size(&message)?;
        if bytes + size > MAX_PAGE {
            break;
        }
        bytes += size;
        if forward {
            hi += 1;
            messages.push_back(message);
        } else {
            lo = next;
            messages.push_front(message);
        }
    }
    if lo == hi && (if forward { hi < indexed.len() } else { lo > 0 }) {
        return Err(Error::InvalidEvent);
    }
    history.verify()?;
    Ok(TranscriptPage {
        schema_version: 1,
        view: "active_branch",
        agent: TranscriptAgent::Codex,
        messages: messages.into(),
        next_offset: history.offset,
        has_more: false,
        branch_id: Some(history.thread),
        truncated: lo > 0,
        has_newer: hi < indexed.len(),
        checkpoint: None,
        activity: state.activity,
        queued: Vec::new(),
        work: state.work.clone(),
        session: state.session.clone(),
    })
}
