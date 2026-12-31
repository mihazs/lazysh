use super::{block, content, string};
use serde_json::{json, Value};
use std::{io::Read, path::Path};

/// Copilot record types, and prefixes of them, that are bookkeeping: they stay hidden instead of showing as `unmapped`.
const COPILOT_QUIET: [&str; 9] = [
    "session.",
    "hook.",
    "subagent.",
    "system.",
    "skill.",
    "assistant.turn_",
    "assistant.usage",
    "assistant.intent",
    "tool.",
];
/// Notices the `session.` prefix would otherwise hide.
const COPILOT_NOTICES: [&str; 3] = ["session.error", "session.warning", "session.info"];

static NULL: Value = Value::Null;

pub(super) fn copilot(record: &Value, offset: u64) -> Option<Value> {
    if record["ephemeral"] == true {
        return None;
    }
    let data = record.get("data").unwrap_or(&NULL);
    if data["parentToolCallId"]
        .as_str()
        .is_some_and(|id| !id.is_empty())
    {
        return None;
    }
    let (role, blocks) = match record["type"].as_str()? {
        "user.message" => {
            // `autopilot` is the harness continuing an objective, with no text of its own.
            if data["source"].as_str().is_some_and(|source| {
                source == "autopilot"
                    || source.starts_with("skill-")
                    || source.starts_with("agent-")
            }) {
                return None;
            }
            let mut blocks = vec![block("text", string(data, "content")?, None, None)];
            if data["attachments"]
                .as_array()
                .is_some_and(|attachments| !attachments.is_empty())
            {
                blocks.push(block(
                    "image",
                    "Attachments: view in the host agent terminal".into(),
                    None,
                    None,
                ));
            }
            ("user", blocks)
        }
        "assistant.message" => (
            "assistant",
            vec![block("text", string(data, "content")?, None, None)],
        ),
        "assistant.reasoning" => (
            "assistant",
            vec![block("thinking", string(data, "content")?, None, None)],
        ),
        "tool.execution_start" => (
            "assistant",
            vec![block(
                "tool_use",
                data.get("arguments")
                    .map(Value::to_string)
                    .unwrap_or_default(),
                string(data, "toolCallId"),
                string(data, "toolName"),
            )],
        ),
        "tool.execution_complete" => {
            let text = string(&data["result"], "detailedContent")
                .or_else(|| string(&data["result"], "content"))
                .or_else(|| string(&data["error"], "message"))?;
            (
                "tool",
                vec![block("tool_result", text, string(data, "toolCallId"), None)],
            )
        }
        "system.notification" => return copilot_agent_notice(record, offset),
        kind => return copilot_unmapped(record, kind, offset),
    };
    let mut message = json!({"id":string(record,"id").unwrap_or_else(||format!("record-{offset}")),"role":role,"blocks":blocks});
    if let Some(timestamp) = string(record, "timestamp") {
        message["timestamp"] = json!(timestamp);
    }
    if let Some(parent) = string(record, "parentId") {
        message["parentId"] = json!(parent);
    }
    if record["type"] == "assistant.message" {
        if let Some(tokens) = data["outputTokens"].as_u64() {
            message["usage"] = json!({"outputTokens":tokens});
        }
    }
    Some(message)
}

/// The line Copilot draws when a background sub-agent finishes, goes idle or fails; its other notifications stay hidden.
fn copilot_agent_notice(record: &Value, offset: u64) -> Option<Value> {
    let notice = &record["data"]["kind"];
    let kind = match (notice["type"].as_str()?, notice["status"].as_str()) {
        ("agent_completed", Some("failed")) => "subAgentFailed",
        ("agent_completed" | "agent_idle", _) => "subAgentCompleted",
        _ => return None,
    };
    let name = string(notice, "description").or_else(|| string(notice, "displayName"))?;
    let agent = match string(notice, "agentType") {
        Some(role) => format!("{name} ({role})"),
        None => name,
    };
    Some(super::events::sub_agent(
        &string(record, "id").unwrap_or_else(|| format!("record-{offset}")),
        kind,
        Some(&agent),
        None,
        string(notice, "prompt").as_deref(),
        &record["timestamp"],
    ))
}

/// The autopilot objective of a Copilot session, from the state file beside its `events.jsonl`. The file
/// holds the current objective only and is deleted when that is cleared; an unreadable one reads as none.
pub(super) fn copilot_goal(events: &Path) -> Option<Value> {
    let file = super::open_transcript(&events.with_file_name("autopilot-objective.json")).ok()?;
    let state: Value = serde_json::from_reader(file.take(super::MAX_LINE)).ok()?;
    let current = &state["current"];
    let objective = string(current, "objective").filter(|text| !text.trim().is_empty())?;
    let status = match (current["status"].as_str()?, current["pauseReason"].as_str()) {
        ("cap_reached", _) | ("paused", Some("max_ai_credits")) => "budget_limited",
        (status, _) => status,
    };
    let mut goal = json!({"objective":objective,"status":status});
    if let Some(updated) = string(current, "updatedAt") {
        goal["updatedAt"] = json!(updated);
    }
    if let Some(tokens) = current["tokenCount"].as_u64() {
        goal["tokensUsed"] = json!(tokens);
    }
    Some(goal)
}

/// A record of a type neither mapped nor bookkeeping: a label-only line, its payload stays private.
fn copilot_unmapped(record: &Value, kind: &str, offset: u64) -> Option<Value> {
    let quiet = COPILOT_QUIET.iter().any(|quiet| kind.starts_with(quiet))
        && !COPILOT_NOTICES.contains(&kind);
    (!quiet).then(|| unknown(record, kind, offset)).flatten()
}

/// A label-only line for a record type or role this reader does not know; its payload stays private.
pub(super) fn unknown(record: &Value, kind: &str, offset: u64) -> Option<Value> {
    labelled(record, kind, "", offset)
}

fn labelled(record: &Value, kind: &str, display: &str, offset: u64) -> Option<Value> {
    super::events::labelled(
        &string(record, "id").unwrap_or_else(|| format!("record-{offset}")),
        kind,
        display,
        &record["timestamp"],
    )
}

/// Pi-family entry types that only store state (the last two are OMP's); the screen shows nothing for them.
const PI_QUIET: [&str; 15] = [
    "session",
    "title",
    "session_info",
    "session_init",
    "label",
    "custom",
    "model_change",
    "model_usage",
    "model_preset",
    "thinking_level_change",
    "sampling_change",
    "service_tier_change",
    "credential_pin",
    "mode_change",
    "ttsr_injection",
];

/// Whether a Pi, OMP, OmO or Senpi entry is a turn of the conversation, which the shared message reader takes.
pub(super) fn pi_turn(record: &Value) -> bool {
    record["type"] == "message"
        && matches!(
            record["message"]["role"].as_str(),
            Some("user" | "assistant" | "toolResult")
        )
}

/// Every other Pi-family entry: what the screen shows (an extension's message, a shell command typed with `!`,
/// a compaction or branch summary) and a label for anything this reader does not know.
pub(super) fn pi_entry(record: &Value, offset: u64) -> Option<Value> {
    let id = string(record, "id").unwrap_or_else(|| format!("record-{offset}"));
    match record["type"].as_str()? {
        "message" => {
            let message = &record["message"];
            match message["role"].as_str()? {
                "system" | "developer" => None,
                "bashExecution" => shell(record, id, "bash", "command"),
                "pythonExecution" => shell(record, id, "python", "code"),
                "custom" | "hookMessage" => extension_message(record, message, offset),
                role => unknown(record, role, offset),
            }
        }
        "custom_message" => extension_message(record, record, offset),
        "compaction" => Some(super::events::compacted(&id, &record["timestamp"])),
        kind @ "branch_summary" => labelled(record, kind, record["summary"].as_str()?, offset),
        kind if PI_QUIET.contains(&kind) => None,
        kind => unknown(record, kind, offset),
    }
}

/// A command the person ran from the agent's prompt, as the tool call and result the screen draws.
fn shell(record: &Value, id: String, name: &str, input: &str) -> Option<Value> {
    let message = &record["message"];
    let call = block(
        "tool_use",
        string(message, input)?,
        Some(id.clone()),
        Some(name.into()),
    );
    let mut output = string(message, "output").unwrap_or_default();
    // The app accepts no error flag on this turn, so a failure is stated in the output.
    if let Some(code) = message["exitCode"].as_i64().filter(|code| *code != 0) {
        output.push_str(&format!("\nExit code: {code}"));
    }
    let result = block("tool_result", output, Some(id.clone()), None);
    let mut turn = json!({"id":id,"role":"assistant","blocks":[call, result]});
    if let Some(timestamp) = string(record, "timestamp") {
        turn["timestamp"] = json!(timestamp);
    }
    Some(turn)
}

/// An extension's message: shown with its text only when the extension marked it `display`.
fn extension_message(record: &Value, message: &Value, offset: u64) -> Option<Value> {
    if message["display"] != true {
        return None;
    }
    let text = content(message.get("content")?)
        .iter()
        .filter_map(|part| part["text"].as_str())
        .collect::<Vec<_>>()
        .join("\n");
    let label = message["customType"].as_str().unwrap_or("custom_message");
    labelled(record, label, &text, offset)
}

pub(super) fn kimi_wire(record: &Value, offset: u64) -> Option<Value> {
    if record["agentId"] == "main" {
        // 2.11.1 writes one per server that did not start; a first start that only needs sign-in writes none.
        if record["type"] == "mcp.server_failed" {
            let id = format!("record-{offset}");
            return super::events::mcp_server(&id, &record["serverName"], false, &NULL);
        }
        // Kimi Code documents every record type outside its two conversation ones as bookkeeping.
        if record["type"] == "context.append_loop_event" {
            let event = &record["event"];
            let kind = match event["type"].as_str()? {
                "step.begin" | "step.end" => None,
                // A call with its id is drawn as a tool block below; one without stays a label.
                "tool.call" | "tool.result" if event["toolCallId"].is_string() => None,
                "content.part" => event["part"]["type"]
                    .as_str()
                    .filter(|kind| !matches!(*kind, "text" | "think")),
                kind => Some(kind),
            };
            if let Some(kind) = kind {
                return unknown(record, kind, offset);
            }
        }
        if record["type"] == "context.append_message"
            && record["message"]["role"] == "user"
            && record["message"]["origin"]["kind"] == "user"
        {
            let blocks: Vec<_> = record["message"]["content"]
                .as_array()?
                .iter()
                .filter(|part| part["type"] == "text")
                .filter_map(|part| string(part, "text").map(|text| block("text", text, None, None)))
                .collect();
            return (!blocks.is_empty())
                .then(|| json!({"id":format!("record-{offset}"),"role":"user","blocks":blocks}));
        }
        if record["type"] == "context.append_loop_event" {
            let event = &record["event"];
            let (role, block) = match event["type"].as_str()? {
                "content.part" => {
                    // A text or thinking part, each with its words in the field named after it.
                    let part = &event["part"];
                    let (kind, field) = match part["type"].as_str()? {
                        "text" => ("text", "text"),
                        "think" => ("thinking", "think"),
                        _ => return None,
                    };
                    ("assistant", block(kind, string(part, field)?, None, None))
                }
                "tool.call" => (
                    "assistant",
                    block(
                        "tool_use",
                        event["args"].to_string(),
                        string(event, "toolCallId"),
                        string(event, "name"),
                    ),
                ),
                "tool.result" => {
                    // A string, or content parts (a tool that returns an image).
                    let output = content(&event["result"]["output"])
                        .iter()
                        .filter_map(|part| part["text"].as_str())
                        .collect::<Vec<_>>()
                        .join("\n");
                    let mut result =
                        block("tool_result", output, string(event, "toolCallId"), None);
                    if event["result"]["isError"] == true {
                        result["isError"] = json!(true);
                    }
                    ("tool", result)
                }
                _ => return None,
            };
            let mut message = json!({"id":format!("record-{offset}"),"role":role,"blocks":[block]});
            super::window::fit(&mut message);
            return Some(message);
        }
    }
    None
}

/// Session facts Copilot CLI's event log records (1.0.129): the agent mode (`interactive`, `plan`, `autopilot`) from
/// `session.mode_changed` and each prompt and turn, the permission mode (`manual`, `assisted`, `allow-all`) from
/// `session.permissions_changed`, and the model of the newest reply or `/model` switch. Sub-agent events report nothing about the pane.
pub(super) fn copilot_session(record: &Value, session: &mut serde_json::Map<String, Value>) {
    let data = &record["data"];
    if record["ephemeral"] == true
        || !record["agentId"].is_null()
        || data["parentToolCallId"]
            .as_str()
            .is_some_and(|id| !id.is_empty())
    {
        return;
    }
    let mut set = |name: &str, value: &Value| {
        if let Some(value) = super::session_info::label(value) {
            session.insert(name.to_owned(), json!(value));
        }
    };
    let mode = |value: &Value| {
        matches!(value.as_str(), Some("interactive" | "plan" | "autopilot"))
            .then(|| value.clone())
            .unwrap_or_default()
    };
    match record["type"].as_str() {
        // The model that answered, as for the other agents.
        Some("assistant.message") => set("model", &data["model"]),
        // `/model` records the switch at once, before any reply.
        Some("session.model_change") => set("model", &data["newModel"]),
        Some("session.mode_changed") => set("mode", &data["newMode"]),
        Some("user.message" | "assistant.turn_start") => set("mode", &mode(&data["agentMode"])),
        // 1.0.129 writes `allowAllPermissionMode`; its published schema names the field `mode`.
        Some("session.permissions_changed") => match data["allowAllPermissionMode"].as_str() {
            Some("on") => set("approval", &json!("allow-all")),
            Some("off") => set("approval", &json!("manual")),
            _ => set("approval", &data["mode"]),
        },
        _ => {}
    }
}

/// Session facts the main agent's durable journal records set: the permission mode (`manual`, `auto`, `yolo`)
/// from `permission.set_mode`, and the model alias and thinking effort from `profile.bind` and from `config.update`, which a
/// `/model` switch writes with only what changed.
pub(super) fn kimi_wire_session(record: &Value, session: &mut serde_json::Map<String, Value>) {
    if record["agentId"] != "main" {
        return;
    }
    let fields: &[(&str, &str)] = match record["type"].as_str() {
        Some("permission.set_mode") => &[("mode", "mode")],
        Some("profile.bind" | "config.update") => {
            &[("model", "modelAlias"), ("effort", "thinkingEffort")]
        }
        _ => return,
    };
    for (name, key) in fields {
        if let Some(value) = super::session_info::label(&record[*key]) {
            session.insert((*name).to_owned(), json!(value));
        }
    }
}

pub(super) fn kimi(record: &Value, offset: u64) -> Option<Value> {
    let role = record["role"].as_str()?;
    if record["partial"] == true {
        return None;
    }
    if !matches!(role, "user" | "assistant" | "tool") {
        // `_checkpoint`, `_usage` and `_system_prompt` are the context file's own bookkeeping.
        return (role != "system" && !role.starts_with('_'))
            .then(|| unknown(record, role, offset))
            .flatten();
    }
    let raw = record.get("content")?;
    let mut blocks = Vec::new();
    if let Some(parts) = raw.as_array() {
        for part in parts {
            if part["type"] == "think" {
                if let Some(text) = string(part, "think") {
                    blocks.push(block("thinking", text, None, None));
                }
            } else {
                blocks.extend(content(&json!([part])));
            }
        }
    } else {
        blocks = content(raw);
    }
    if role == "tool" {
        blocks = super::tool_result(
            blocks,
            string(record, "tool_call_id"),
            string(record, "name"),
        );
    }
    for call in record["tool_calls"].as_array().into_iter().flatten() {
        blocks.push(block(
            "tool_use",
            string(&call["function"], "arguments").unwrap_or_default(),
            string(call, "id"),
            string(&call["function"], "name"),
        ));
    }
    if blocks.is_empty() {
        return None;
    }
    Some(json!({"id":format!("record-{offset}"),"role":role,"blocks":blocks}))
}

/// Qwen Code's approval mode (`plan`, `default`, `auto-edit`, `auto`, `yolo`): each prompt records it, and its
/// permission snapshot records it again when it changes inside a turn, as after an approved plan.
pub(super) fn qwen_code_session(record: &Value, session: &mut serde_json::Map<String, Value>) {
    if record["isSidechain"] == true {
        return;
    }
    let snapshot = &record["message"]["parts"][0]["partMetadata"]["qwen-code:permission-context"];
    let prompt = &record["executionContext"]["approvalMode"];
    if let Some(mode) =
        super::session_info::label(prompt).or_else(|| super::session_info::label(snapshot))
    {
        session.insert("mode".to_owned(), json!(mode));
    }
}

/// Qwen Code's chat file: one record per turn with Gemini-shaped `parts`. System records, sidechains and
/// the user turns Qwen injects itself (reminders, notifications) are not conversation.
/// A record of the chat itself; `qwen_code_entry` reads every other one.
pub(super) fn qwen_turn(record: &Value) -> bool {
    match record["type"].as_str() {
        Some("assistant" | "tool_result") => true,
        Some("user") => !matches!(
            record["provenance"].as_str(),
            Some("system" | "goal_runtime")
        ),
        _ => false,
    }
}

/// `system` subtypes Qwen Code writes that its reopened conversation does not draw (0.33.1). It draws `slash_command`,
/// `at_command`, `goal_state` and `rewind`, which are left out here so that they show.
const QWEN_QUIET: [&str; 33] = [
    "agent_bootstrap",
    "agent_launch_prompt",
    "agent_session_ready",
    "attribution_snapshot",
    "background_notification_delivery",
    "background_task_completed",
    "branch_checkpoint",
    "custom_title",
    "file_history_snapshot",
    "generated_ui_state",
    "goal_turn_end",
    "input_rejected",
    "memory_catalog_snapshot",
    "microcompaction",
    "omni_recall",
    "parent_session",
    "permission_context_snapshot",
    "session_approval_mode",
    "session_artifact_event",
    "session_artifact_snapshot",
    "session_automatic_memory",
    "session_clear",
    "session_execution_engine",
    "session_model",
    "session_recording_degraded",
    "session_source",
    "session_sources_snapshot",
    "session_workflow_mode",
    "tool_loop_end",
    "turn_attempt",
    "turn_result",
    "ui_telemetry",
    "user_text_elements",
];

/// Every other Qwen Code record: a label for what the screen may show and this reader does not map, with the
/// text the record carries for the screen.
pub(super) fn qwen_code_entry(record: &Value, offset: u64) -> Option<Value> {
    if record["isSidechain"] == true {
        return None;
    }
    let payload = &record["systemPayload"];
    match (record["type"].as_str()?, record["subtype"].as_str()) {
        // Injected turns are hidden, except the notices the screen draws.
        ("user", Some(kind @ ("notification" | "cron"))) => {
            labelled(record, kind, payload["displayText"].as_str()?, offset)
        }
        ("user", _) => None,
        ("system", Some("chat_compression")) => Some(super::events::compacted(
            &format!("record-{offset}"),
            &record["timestamp"],
        )),
        ("system", Some(kind @ "slash_command")) => {
            // The command as typed, then whatever it printed.
            let shown = match payload["phase"].as_str() {
                Some("invocation") if payload["hiddenInvocation"] != true => {
                    payload["rawCommand"].as_str()?.to_owned()
                }
                Some("result") => {
                    let items = payload["outputHistoryItems"].as_array()?;
                    if items.is_empty() {
                        return None;
                    }
                    let texts = items.iter().filter_map(|item| item["text"].as_str());
                    texts.collect::<Vec<_>>().join("\n")
                }
                _ => return None,
            };
            labelled(record, kind, &shown, offset)
        }
        ("system", Some(kind)) if !QWEN_QUIET.contains(&kind) => unknown(record, kind, offset),
        ("system", _) => None,
        (kind, _) => unknown(record, kind, offset),
    }
}

pub(super) fn qwen_code(
    record: &Value,
) -> Option<(&'static str, Vec<Value>, serde_json::Map<String, Value>)> {
    if record["isSidechain"] == true {
        return None;
    }
    let role = match record["type"].as_str()? {
        "user" => "user",
        "assistant" => "assistant",
        "tool_result" => "tool",
        _ => return None,
    };
    let mut blocks = Vec::new();
    for part in record["message"]["parts"].as_array()? {
        if let Some(call) = part.get("functionCall") {
            blocks.push(block(
                "tool_use",
                call["args"].to_string(),
                string(call, "id"),
                string(call, "name"),
            ));
        } else if let Some(reply) = part.get("functionResponse") {
            let response = &reply["response"];
            let failed = response.get("error").is_some();
            let text = string(response, if failed { "error" } else { "output" })
                .unwrap_or_else(|| response.to_string());
            let mut result = block(
                "tool_result",
                text,
                string(reply, "id"),
                string(reply, "name"),
            );
            if failed {
                result["isError"] = json!(true);
            }
            blocks.push(result);
        } else if let Some(text) = string(part, "text") {
            let kind = if part["thought"] == true {
                "thinking"
            } else {
                "text"
            };
            blocks.push(block(kind, text, None, None));
        } else if part.get("inlineData").is_some() || part.get("fileData").is_some() {
            blocks.push(block(
                "image",
                "Attachments: view in the host agent terminal".into(),
                None,
                None,
            ));
        } else if let Some(kind) = part.as_object().and_then(|part| {
            // A part names its kind by its key.
            part.keys().find(|key| {
                !matches!(
                    key.as_str(),
                    "thought" | "thoughtSignature" | "partMetadata"
                )
            })
        }) {
            blocks.extend(super::unmapped_part(kind));
        }
    }
    let mut usage = serde_json::Map::new();
    for (source, target) in [
        ("promptTokenCount", "inputTokens"),
        ("candidatesTokenCount", "outputTokens"),
        ("cachedContentTokenCount", "cacheReadTokens"),
    ] {
        if let Some(count) = record["usageMetadata"][source].as_u64() {
            usage.insert(target.into(), json!(count));
        }
    }
    Some((role, blocks, usage))
}
