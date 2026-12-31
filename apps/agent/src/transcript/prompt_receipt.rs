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

/// Claude Code 2.1.354 records a paste over 800 characters or three lines as exactly one wrapper around the sent text.
fn sole_paste(text: &str) -> Option<&str> {
    let (id, rest) = text
        .strip_prefix("\n\n<pasted_content id=\"")?
        .split_once("\">\n")?;
    rest.strip_suffix(&format!("\n</pasted_content id=\"{id}\">\n"))
}

pub(super) fn digest(text: &str) -> Option<String> {
    let text = sole_paste(text).unwrap_or(text);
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

#[cfg(test)]
mod tests {
    use super::digest;

    #[test]
    fn only_one_whole_paste_wrapper_proves_the_text_inside_it() {
        // The record shape of Claude Code 2.1.354.
        let sent = "one\ntwo\nthree\nfour\n";
        let recorded =
            format!("\n\n<pasted_content id=\"8439\">\n{sent}\n</pasted_content id=\"8439\">\n");
        assert!(digest(sent).is_some());
        assert_eq!(digest(&recorded), digest(sent));
        for other in [
            "<pasted_content id=\"x\">words</pasted_content id=\"x\">".to_owned(),
            recorded.replacen("8439", "1111", 1),
            format!("typed{recorded}"),
            format!("{recorded}{recorded}"),
        ] {
            assert_eq!(digest(&other), None, "{other}");
        }
    }
}
