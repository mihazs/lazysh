//! Exact text identity for a persisted person-authored prompt, before the display page is cut.
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

/// A single plain text value has no ambiguous separator or omitted attachment.
pub(super) fn single_text<'a>(content: &'a Value, kinds: &[&str]) -> Option<&'a str> {
    if let Some(text) = content.as_str() {
        return Some(text);
    }
    let [part] = content.as_array()?.as_slice() else {
        return None;
    };
    if !kinds.contains(&part["type"].as_str()?) || !empty_or_absent(&part["text_elements"]) {
        return None;
    }
    part["text"].as_str()
}

pub(super) fn empty_or_absent(value: &Value) -> bool {
    value.is_null() || value.as_array().is_some_and(Vec::is_empty)
}

pub(super) fn digest(text: &str) -> Option<String> {
    let trimmed = text.trim();
    // Harness context, output, compaction and transformed paste wrappers are not exact prompts.
    if trimmed.is_empty()
        || text.contains("<system-reminder>")
        || text.contains("<pasted_content")
        || [
            "# AGENTS.md instructions for ",
            "[Image: original ",
            "[Request interrupted",
            "This session is being continued from a previous conversation",
            "<system-reminder",
            "<local-command",
            "<environment_context",
            "<codex_internal_context",
            "<user_instructions",
            "<skill",
            "<recommended_plugins",
            "<turn_aborted",
            "<task-notification",
            "<agent-message",
            "<command-name",
            "<command-message",
            "<command-args",
            "<bash-input",
            "<bash-stdout",
            "<bash-stderr",
            "<send_user_message_question_reply",
        ]
        .iter()
        .any(|prefix| trimmed.starts_with(prefix))
    {
        return None;
    }
    Some(format!("{:x}", Sha256::digest(text.as_bytes())))
}

pub(super) fn annotate(message: &mut Value, text: &str) {
    if message["role"] != "user" {
        return;
    }
    let Some([block]) = message["blocks"].as_array().map(Vec::as_slice) else {
        return;
    };
    if block["type"] == "text" && block["text"].as_str() == Some(text) && block["card"].is_null() {
        if let Some(sha) = digest(text) {
            message["promptSha256"] = json!(sha);
        }
    }
}
