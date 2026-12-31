//! Cline CLI conversations, reduced for display from a session file
//! (`sessions/<id>/<id>.messages.json`, recorded from 3.0.77).
//!
//! The file is one JSON object whose `messages` are Anthropic-style: text, thinking, `tool_use` and,
//! in the next user message, `tool_result`. Text Cline injected itself (`displayRole: "system"` and
//! the headless `[SYSTEM]` reminder) is not shown.
//!
//! A hook report names no session id, only the messages of its run, so the first message's id ties a
//! report to its file.
use super::session_info::Session;
use super::window::{select, Window};
use super::{block, conversation::capture, Error, Result, TranscriptAgent, TranscriptPage};
use chrono::DateTime;
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

const MAX_TEXT: usize = 32 * 1024;
const MAX_RESULT: usize = 8 * 1024;

fn clip(text: &str, limit: usize) -> String {
    text.chars().take(limit).collect()
}

/// The CLI's own order of overrides for its session directory.
pub(super) fn sessions_root() -> Result<PathBuf> {
    let set = |name: &str| {
        std::env::var_os(name)
            .filter(|value| !value.is_empty())
            .map(PathBuf::from)
    };
    set("CLINE_SESSION_DATA_DIR")
        .or_else(|| {
            set("CLINE_DATA_DIR")
                .or_else(|| {
                    set("CLINE_DIR")
                        .or_else(|| dirs::home_dir().map(|home| home.join(".cline")))
                        .map(|cline| cline.join("data"))
                })
                .map(|data| data.join("sessions"))
        })
        .ok_or(Error::InvalidArgument)
}

/// The lead session's file, named after its directory.
pub(super) fn session_path(path: &Path) -> bool {
    let folder = path.parent().and_then(Path::file_name);
    let session = path
        .file_name()
        .and_then(|name| name.to_str())
        .and_then(|name| name.strip_suffix(".messages.json"));
    session.is_some() && session == folder.and_then(|name| name.to_str())
}

/// The id of the first message, or `None` for a file with no message or one that cannot be read.
pub(super) fn first_message_id(path: &Path) -> Option<String> {
    #[derive(Deserialize)]
    struct Head {
        messages: Vec<Id>,
    }
    #[derive(Deserialize)]
    struct Id {
        id: Option<String>,
    }
    serde_json::from_slice::<Head>(&capture(path).ok()?)
        .ok()?
        .messages
        .into_iter()
        .next()?
        .id
}

/// What the person typed: the CLI wraps it in `<user_input mode="act">`.
fn typed(text: &str) -> &str {
    text.strip_prefix("<user_input")
        .and_then(|rest| rest.split_once('>'))
        .and_then(|(_, rest)| rest.strip_suffix("</user_input>"))
        .unwrap_or(text)
        .trim()
}

/// A tool result is a string, a JSON object in a string, or one object per input (`run_commands`,
/// `read_files`). Returns the text shown and whether any of them failed.
fn result_of(content: &Value) -> (String, bool) {
    let one = |item: &Value| {
        let text = item["result"]
            .as_str()
            .or_else(|| item["text"].as_str())
            .or_else(|| item["error"].as_str())
            .map_or_else(|| item.to_string(), str::to_owned);
        (text, item["success"] == false)
    };
    match content {
        Value::String(text) => match serde_json::from_str::<Value>(text) {
            Ok(object) if object["result"].is_string() => one(&object),
            _ => (text.clone(), false),
        },
        Value::Array(items) => {
            let (texts, failed): (Vec<_>, Vec<_>) = items.iter().map(one).unzip();
            (texts.join("\n"), failed.contains(&true))
        }
        Value::Null => (String::new(), false),
        other => one(other),
    }
}

/// The shown messages one recorded message becomes: its text and tool calls, then its tool results.
fn display(index: usize, message: &Value) -> Vec<Value> {
    let role = message["role"].as_str();
    if role == Some("system") || message["metadata"]["displayRole"] == "system" {
        return Vec::new();
    }
    let user = role == Some("user");
    let id = message["id"]
        .as_str()
        .map_or_else(|| format!("message-{index}"), str::to_owned);
    if !matches!(role, Some("user" | "assistant")) {
        // A role this reader does not know: its name alone, on a line every app version accepts.
        return role
            .and_then(super::unmapped_part)
            .map(|part| json!({"id": id, "role": "assistant", "blocks": [part]}))
            .into_iter()
            .collect();
    }
    let plain;
    let parts = match &message["content"] {
        Value::Array(parts) => parts.as_slice(),
        text => {
            plain = [json!({"type": "text", "text": text})];
            &plain
        }
    };
    let (mut blocks, mut results) = (Vec::new(), Vec::new());
    for part in parts {
        match part["type"].as_str() {
            Some("text") => {
                let raw = part["text"].as_str().unwrap_or("").trim();
                if user && message["metadata"].is_object() && raw.starts_with("[SYSTEM] ") {
                    continue;
                }
                let text = clip(if user { typed(raw) } else { raw }, MAX_TEXT);
                if !text.is_empty() {
                    blocks.push(block("text", text, None, None));
                }
            }
            Some("thinking") => {
                let text = clip(part["thinking"].as_str().unwrap_or("").trim(), MAX_TEXT);
                if !text.is_empty() {
                    blocks.push(block("thinking", text, None, None));
                }
            }
            Some("tool_use") => blocks.push(block(
                "tool_use",
                clip(&part["input"].to_string(), MAX_TEXT),
                part["id"].as_str().map(str::to_owned),
                part["name"].as_str().map(str::to_owned),
            )),
            Some("tool_result") => {
                let (text, failed) = result_of(&part["content"]);
                let mut result = block(
                    "tool_result",
                    clip(&text, MAX_RESULT),
                    part["tool_use_id"].as_str().map(str::to_owned),
                    None,
                );
                result["isError"] = json!(failed || part["is_error"] == true);
                results.push(result);
            }
            Some("image") => blocks.push(block(
                "image",
                "Attachment: view in the host agent terminal".into(),
                None,
                None,
            )),
            Some(kind) => blocks.extend(super::unmapped_part(kind)),
            None => {}
        }
    }
    let at = message["ts"]
        .as_i64()
        .and_then(DateTime::from_timestamp_millis)
        .map(|at| at.to_rfc3339());
    [
        (role.unwrap_or_default(), id.clone(), blocks),
        ("tool", format!("{id}:results"), results),
    ]
    .into_iter()
    .filter(|(_, _, blocks)| !blocks.is_empty())
    .map(|(role, id, blocks)| {
        let mut shown = json!({"id": id, "role": role, "blocks": blocks});
        if let Some(at) = &at {
            shown["timestamp"] = json!(at);
        }
        shown
    })
    .collect()
}

pub(super) fn conversation(path: &Path, limit: u8, window: &Window) -> Result<TranscriptPage> {
    let file: Value = serde_json::from_slice(&capture(path)?).map_err(|_| Error::InvalidEvent)?;
    let messages = file["messages"].as_array().ok_or(Error::InvalidEvent)?;
    let selected = select(
        messages
            .iter()
            .enumerate()
            .flat_map(|(index, message)| display(index, message))
            .collect(),
        window,
        limit,
    )?;
    let mut session = Session::default();
    session.cline(messages);
    Ok(TranscriptPage {
        messages: selected.messages,
        truncated: selected.has_older,
        has_newer: selected.has_newer,
        session: session.into_value(),
        view: "active_branch",
        ..TranscriptPage::empty_conversation(TranscriptAgent::Cline)
    })
}
