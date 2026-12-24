use super::{block, content, string};
use serde_json::{json, Value};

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
            if data["source"]
                .as_str()
                .is_some_and(|source| source.starts_with("skill-") || source.starts_with("agent-"))
            {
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

/// A record of a type neither mapped nor bookkeeping: a label-only line, its payload stays private.
fn copilot_unmapped(record: &Value, kind: &str, offset: u64) -> Option<Value> {
    let quiet = COPILOT_QUIET.iter().any(|quiet| kind.starts_with(quiet))
        && !COPILOT_NOTICES.contains(&kind);
    let label: String = kind.chars().filter(|c| !c.is_control()).collect();
    (!quiet && !label.trim().is_empty()).then(|| {
        super::events::unmapped_message(
            &string(record, "id").unwrap_or_else(|| format!("record-{offset}")),
            &label,
            "",
            &record["timestamp"],
        )
    })
}

pub(super) fn kimi_wire(record: &Value, offset: u64) -> Option<Value> {
    if record["agentId"] == "main" {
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
        if record["type"] == "context.append_loop_event"
            && record["event"]["type"] == "content.part"
            && record["event"]["part"]["type"] == "text"
        {
            let text = string(&record["event"]["part"], "text")?;
            return Some(
                json!({"id":format!("record-{offset}"),"role":"assistant","blocks":[block("text", text, None, None)]}),
            );
        }
    }
    None
}

/// Session facts the main agent's durable journal records set: the permission mode (`manual`, `auto`, `yolo`)
/// from `permission.set_mode`, and the model alias and thinking effort from `profile.bind`.
pub(super) fn kimi_wire_session(record: &Value, session: &mut serde_json::Map<String, Value>) {
    if record["agentId"] != "main" {
        return;
    }
    let fields: &[(&str, &str)] = match record["type"].as_str() {
        Some("permission.set_mode") => &[("mode", "mode")],
        Some("profile.bind") => &[("model", "modelAlias"), ("effort", "thinkingEffort")],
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
    if !matches!(role, "user" | "assistant" | "tool") || record["partial"] == true {
        return None;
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
        blocks = vec![block(
            "tool_result",
            blocks
                .iter()
                .filter_map(|block| block["text"].as_str())
                .collect::<Vec<_>>()
                .join("\n"),
            string(record, "tool_call_id"),
            string(record, "name"),
        )];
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

/// Qwen Code's chat file: one record per turn with Gemini-shaped `parts`. System records, sidechains and
/// the user turns Qwen injects itself (reminders, notifications) are not conversation.
pub(super) fn qwen_code(
    record: &Value,
) -> Option<(&'static str, Vec<Value>, serde_json::Map<String, Value>)> {
    if record["isSidechain"] == true {
        return None;
    }
    let role = match record["type"].as_str()? {
        "user"
            if matches!(
                record["provenance"].as_str(),
                Some("system" | "goal_runtime")
            ) =>
        {
            return None
        }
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
