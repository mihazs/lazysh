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
        // Kimi Code documents every record type outside its two conversation ones as bookkeeping.
        if record["type"] == "context.append_loop_event" {
            let event = &record["event"];
            let kind = match event["type"].as_str()? {
                "step.begin" | "step.end" => None,
                // A call with its id is drawn as a tool block below; one without stays a label.
                "tool.call" | "tool.result" if event["toolCallId"].is_string() => None,
                "content.part" => event["part"]["type"]
                    .as_str()
                    .filter(|kind| *kind != "text"),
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
