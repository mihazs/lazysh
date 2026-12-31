use crate::{Error, Result};
use clap::ValueEnum;
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    fs::File,
    io::{BufRead, BufReader, Read, Seek, SeekFrom},
    path::Path,
};
mod amp_json;
#[cfg(any(target_os = "linux", target_os = "macos"))]
mod anchored_listing;
mod antigravity;
mod atif;
mod claude_large;
mod cline_conversation;
mod codex_children;
mod codex_conversation;
mod codex_large;
mod codex_lineage;
#[cfg(unix)]
mod codex_live;
pub mod codex_service;
mod conversation;
mod cursor;
mod database;
mod discovery;
mod droid;
mod event_adapters;
mod events;
mod gemini_conversation;
pub(crate) use codex_children::session_meta as codex_session_meta;
pub(crate) use gemini_conversation::{
    cancelled_since as gemini_cancelled_since, running_agents as gemini_running_agents,
};
mod grok_acp;
mod grok_checkpoint;
mod grok_conversation;
mod grok_work;
mod herdr_session;
mod history;
mod inline_image;
mod work;
mod workflow;
pub use herdr_session::{
    read_herdr_conversation, read_herdr_conversation_window, read_herdr_conversation_window_large,
};
mod interaction;
mod prompt_receipt;
pub use grok_checkpoint::read_page as read_checkpointed_grok;
mod jcode;
mod kimi_code_journal;
mod opencode_conversation;
mod opencode_work;
pub(crate) use opencode_conversation::running_tasks as opencode_running_tasks;
pub use opencode_conversation::{
    conversation as opencode_conversation, conversation_window as opencode_conversation_window,
};
#[cfg(test)]
mod mutation_observer;
pub mod page_stream;
mod session_info;
pub(crate) use session_info::grok_summary;
mod session_roster;
mod snapshot;
mod source_snapshot;
pub mod watch;
pub mod window;
pub(crate) use conversation::interrupted;
pub use conversation::{
    claude_conversation_images, codex_conversation_images, conversation, conversation_window,
    conversation_window_large,
};
pub use database::read_database_page;
pub use discovery::discover;
pub(crate) use grok_work::{running as grok_running_tasks, updates as grok_updates};
pub use history::{history, vendor_title};
pub(crate) use source_snapshot::SourceSnapshot;
pub(crate) use work::codex_running_agents;

#[cfg(all(test, any(target_os = "linux", target_os = "macos")))]
pub(crate) fn anchored_codex(
    root: &crate::managed_directory::Directory,
    path: &Path,
    limit: u8,
    expected: &SourceSnapshot,
    window: &window::Window,
) -> Result<TranscriptPage> {
    codex_conversation::anchored(root, path, limit, expected, window, false.into())
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn open_anchored_file(directory: &crate::managed_directory::Directory, leaf: &str) -> Result<File> {
    let file = directory.open_file(leaf, libc::O_RDONLY)?;
    let metadata = file.metadata()?;
    if !metadata.is_file() {
        return Err(Error::InvalidArgument);
    }
    check_owner(&metadata)?;
    Ok(file)
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn anchored_capture(
    directory: &crate::managed_directory::Directory,
    leaf: &str,
) -> Result<Vec<u8>> {
    conversation::capture_with_limit(|| open_anchored_file(directory, leaf), 64 * 1024 * 1024)
}

#[cfg(all(test, any(target_os = "linux", target_os = "macos")))]
mod anchored_tests {
    use super::*;
    #[test]
    fn parent_swap_cannot_redirect_a_pinned_transcript_read() {
        let home = tempfile::tempdir().unwrap();
        let base = home.path().canonicalize().unwrap();
        let original = base.join("session");
        let outside = base.join("outside");
        std::fs::create_dir(&original).unwrap();
        std::fs::create_dir(&outside).unwrap();
        std::fs::write(original.join("history.jsonl"), b"original\n").unwrap();
        std::fs::write(outside.join("history.jsonl"), b"outside\n").unwrap();
        let pinned = crate::managed_directory::Directory::profile(&original).unwrap();
        std::fs::rename(&original, base.join("retired")).unwrap();
        std::os::unix::fs::symlink(&outside, &original).unwrap();
        assert_eq!(
            anchored_capture(&pinned, "history.jsonl").unwrap(),
            b"original\n"
        );
        assert!(pinned.check().is_err());
    }
}

const MAX_LINE: u64 = 256 * 1024;
/// A conversation reader takes a record as long as the snapshot: one command, one tool result or one compaction is a single line.
const MAX_RECORD: u64 = lazysh_common::record_checkpoint::MAX_SNAPSHOT;
const MAX_SCAN: u64 = 4 * 1024 * 1024;
const MAX_PAGE: usize = 512 * 1024;

#[derive(Clone, Copy, Debug, ValueEnum, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum TranscriptAgent {
    Claude,
    Codex,
    Pi,
    Omp,
    Hermes,
    Opencode,
    Copilot,
    #[value(name = "qoder-ide")]
    #[serde(rename = "qoder-ide")]
    QoderIde,
    Kimi,
    #[value(name = "kimi-code")]
    #[serde(rename = "kimi-code")]
    KimiCode,
    Jcode,
    Droid,
    Cline,
    Gemini,
    Cursor,
    Omo,
    Senpi,
    #[value(name = "devin-atif")]
    #[serde(rename = "devin-atif")]
    DevinAtif,
    #[value(name = "amp-json")]
    #[serde(rename = "amp-json")]
    AmpJson,
    #[value(name = "grok-acp")]
    #[serde(rename = "grok-acp")]
    GrokAcp,
    #[value(name = "antigravity-jsonl")]
    #[serde(rename = "antigravity-jsonl")]
    AntigravityJsonl,
    #[value(name = "qwen-code")]
    #[serde(rename = "qwen-code")]
    QwenCode,
    Crush,
    #[value(name = "openclaw")]
    #[serde(rename = "openclaw")]
    OpenClaw,
}

impl TranscriptAgent {
    /// Sessions share one SQLite database, so a read names the file and the session id.
    pub fn is_database(self) -> bool {
        matches!(
            self,
            Self::Hermes | Self::Opencode | Self::Crush | Self::OpenClaw
        )
    }
}

#[derive(Clone, Copy, Debug, ValueEnum)]
pub enum TranscriptView {
    Records,
    Conversation,
}
impl std::fmt::Display for TranscriptView {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::Records => "records",
            Self::Conversation => "conversation",
        })
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptPage {
    pub schema_version: u8,
    pub view: &'static str,
    pub agent: TranscriptAgent,
    pub messages: Vec<Value>,
    pub next_offset: u64,
    pub has_more: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub branch_id: Option<String>,
    /// Older messages exist before the first one of this page.
    pub truncated: bool,
    /// Newer messages exist after the last one of this page; absent for the newest page.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub has_newer: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub checkpoint: Option<String>,
    /// Recorded turn state: working, waiting, idle or stopped. Absent is unknown.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub activity: Option<&'static str>,
    /// Messages typed while the agent works and not yet taken, oldest first (Claude Code only).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub queued: Vec<Value>,
    /// Sub-agents, background commands and monitors recorded in the conversation (Claude Code only).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub work: Option<Vec<Value>>,
    /// Model, mode, context and cost as recorded; absent fields are unknown.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session: Option<Value>,
}

impl TranscriptPage {
    /// The conversation of a session that has not written its first message yet.
    pub fn empty_conversation(agent: TranscriptAgent) -> Self {
        Self {
            schema_version: 1,
            view: "active_branch",
            agent,
            messages: Vec::new(),
            next_offset: 0,
            has_more: false,
            branch_id: None,
            truncated: false,
            has_newer: false,
            checkpoint: None,
            activity: None,
            queued: Vec::new(),
            work: None,
            session: None,
        }
    }
}

/// Read record boundaries from an explicitly selected file; never follow image/tool paths.
pub fn read_page(
    path: &Path,
    agent: TranscriptAgent,
    offset: u64,
    limit: u8,
) -> Result<TranscriptPage> {
    read_page_with_checkpoint(path, agent, offset, limit, None)
}

pub fn read_page_with_checkpoint(
    path: &Path,
    agent: TranscriptAgent,
    offset: u64,
    limit: u8,
    checkpoint: Option<&str>,
) -> Result<TranscriptPage> {
    read_page_options(path, agent, offset, limit, checkpoint, false)
}

/// Explicit media admission is separate from legacy paging and only for Grok Records.
pub fn read_grok_images(
    path: &Path,
    offset: u64,
    limit: u8,
    checkpointed: bool,
    checkpoint: Option<&str>,
) -> Result<TranscriptPage> {
    read_inline_images(
        path,
        TranscriptAgent::GrokAcp,
        offset,
        limit,
        checkpointed,
        checkpoint,
    )
}

pub fn read_inline_images(
    path: &Path,
    agent: TranscriptAgent,
    offset: u64,
    limit: u8,
    checkpointed: bool,
    checkpoint: Option<&str>,
) -> Result<TranscriptPage> {
    if !matches!(
        agent,
        TranscriptAgent::Claude | TranscriptAgent::GrokAcp | TranscriptAgent::Codex
    ) || (checkpointed && !matches!(agent, TranscriptAgent::GrokAcp))
    {
        return Err(Error::InvalidArgument);
    }
    if checkpointed {
        grok_checkpoint::read_page_images(path, offset, limit, checkpoint)
    } else {
        read_page_options(path, agent, offset, limit, checkpoint, true)
    }
}

fn read_page_options(
    path: &Path,
    agent: TranscriptAgent,
    offset: u64,
    limit: u8,
    checkpoint: Option<&str>,
    inline_images: bool,
) -> Result<TranscriptPage> {
    if matches!(agent, TranscriptAgent::AntigravityJsonl) {
        return antigravity::read_page(path, offset, limit, checkpoint);
    }
    if checkpoint.is_some() {
        return Err(Error::InvalidArgument);
    }
    if matches!(agent, TranscriptAgent::DevinAtif) {
        return atif::read_page(path, offset, limit);
    }
    if matches!(agent, TranscriptAgent::AmpJson) {
        return amp_json::read_page(path, offset, limit);
    }
    if matches!(agent, TranscriptAgent::Jcode) {
        return jcode::read_page(path, offset, limit);
    }
    if !(1..=100).contains(&limit)
        || agent.is_database()
        || matches!(agent, TranscriptAgent::Gemini | TranscriptAgent::Cline)
    {
        return Err(Error::InvalidArgument);
    }
    let mut file = if matches!(agent, TranscriptAgent::KimiCode) {
        kimi_code_journal::open(path)?
    } else {
        open_transcript(path)?
    };
    let metadata = file.metadata()?;
    seek_record(&mut file, offset, metadata.len())?;
    let mut reader = BufReader::new(file.take(metadata.len() - offset));
    let mut page = read_records(
        &mut reader,
        agent,
        offset,
        metadata.len(),
        limit,
        inline_images,
    )?;
    if matches!(agent, TranscriptAgent::KimiCode) {
        apply_kimi_journal(&mut page, kimi_code_journal::scan(path));
    }
    if matches!(agent, TranscriptAgent::Codex) && !page.has_more {
        database::apply_codex_goal(&mut page, path);
    }
    if matches!(agent, TranscriptAgent::Copilot) && !page.has_more {
        if let Some(goal) = event_adapters::copilot_goal(path) {
            page.session.get_or_insert_with(|| json!({}))["goal"] = goal;
        }
    }
    Ok(page)
}

/// Drops the turns `/undo` removed, names the branch so a reader holding them starts over, names a `Write`
/// that made a new file `create` as the Grok reader does, and adds the
/// goal and, once plan mode was used, the mode, which are the state of the whole journal, to the page that reaches its end.
fn apply_kimi_journal(page: &mut TranscriptPage, journal: kimi_code_journal::Journal) {
    let offset = |message: &Value| {
        message["id"]
            .as_str()
            .and_then(|id| id.strip_prefix("record-")?.parse::<u64>().ok())
    };
    page.messages.retain(|message| {
        !offset(message).is_some_and(|at| journal.undone.iter().any(|range| range.contains(&at)))
    });
    for message in &mut page.messages {
        if offset(message).is_some_and(|at| journal.created.contains(&at)) {
            message["blocks"][0]["name"] = "create".into();
        }
    }
    page.branch_id = journal
        .undone
        .last()
        .map(|range| format!("kimi-undo-{}", range.end));
    if page.has_more {
        return;
    }
    if let Some(goal) = journal.goal {
        page.session.get_or_insert_with(|| json!({}))["goal"] = goal;
    }
    if let Some(mode) = journal.mode {
        page.session.get_or_insert_with(|| json!({}))["mode"] = mode.into();
    }
}

fn read_records(
    reader: &mut impl BufRead,
    agent: TranscriptAgent,
    offset: u64,
    length: u64,
    limit: u8,
    inline_images: bool,
) -> Result<TranscriptPage> {
    let mut next_offset = offset;
    let mut messages = Vec::new();
    let mut output_bytes = 0;
    let mut pending_tail = false;
    let mut session = serde_json::Map::new();
    while next_offset < length
        && next_offset - offset < MAX_SCAN
        && messages.len() < usize::from(limit)
    {
        let line = read_record_line(reader)?;
        let bytes = line.len();
        if line.last() != Some(&b'\n') {
            pending_tail = true;
            break;
        }
        if next_offset - offset + bytes as u64 > MAX_SCAN {
            break;
        }
        if line.iter().all(u8::is_ascii_whitespace) {
            next_offset += bytes as u64;
            continue;
        }
        let record: Value = serde_json::from_slice(&line).map_err(|_| Error::InvalidEvent)?;
        if !record.is_object() {
            return Err(Error::InvalidEvent);
        }
        if matches!(agent, TranscriptAgent::GrokAcp) {
            grok_acp::validate_bounds(&record)?;
        }
        let message = if inline_images {
            normalize_images(&record, agent, next_offset)
        } else {
            normalize(&record, agent, next_offset)
        };
        if let Some(message) = message {
            let size = message_size(&message)?;
            if size > MAX_PAGE {
                return Err(Error::InvalidEvent);
            }
            if output_bytes + size > MAX_PAGE {
                break;
            }
            output_bytes += size;
            messages.push(message);
        }
        match agent {
            TranscriptAgent::KimiCode => event_adapters::kimi_wire_session(&record, &mut session),
            TranscriptAgent::Copilot => event_adapters::copilot_session(&record, &mut session),
            TranscriptAgent::QwenCode => event_adapters::qwen_code_session(&record, &mut session),
            _ => {}
        }
        next_offset += bytes as u64;
    }
    Ok(TranscriptPage {
        schema_version: 1,
        view: "record_stream",
        agent,
        messages,
        next_offset,
        has_more: !pending_tail && next_offset < length,
        branch_id: None,
        truncated: false,
        checkpoint: None,
        has_newer: false,
        activity: None,
        queued: Vec::new(),
        work: None,
        // Only the facts this page's records changed: the reader keeps the earlier ones until a page reports another.
        session: (!session.is_empty()).then_some(Value::Object(session)),
    })
}

pub(crate) fn seek_record(file: &mut File, offset: u64, length: u64) -> Result<()> {
    if offset > length {
        return Err(Error::InvalidArgument);
    }
    if offset > 0 {
        file.seek(SeekFrom::Start(offset - 1))?;
        let mut previous = [0];
        file.read_exact(&mut previous)?;
        if previous != *b"\n" {
            return Err(Error::InvalidArgument);
        }
    }
    Ok(())
}
fn read_record_line(reader: &mut impl BufRead) -> Result<Vec<u8>> {
    read_record_line_bounded(reader, MAX_LINE)
}
fn read_record_line_bounded(reader: &mut impl BufRead, maximum: u64) -> Result<Vec<u8>> {
    let mut line = Vec::new();
    reader.take(maximum + 1).read_until(b'\n', &mut line)?;
    if line.len() as u64 > maximum {
        return Err(Error::InvalidEvent);
    }
    Ok(line)
}
fn message_size(message: &Value) -> Result<usize> {
    validate_message(message)?;
    serde_json::to_vec(message)
        .map(|bytes| bytes.len())
        .map_err(|_| Error::InvalidEvent)
}
fn unchanged_snapshot(path: &Path, before: &SourceSnapshot) -> Result<()> {
    let selected = open_transcript(path)?;
    before.same_file(&selected)?;
    let after = selected.metadata()?;
    if before.len() != after.len() || before.modified()? != after.modified()? {
        return Err(Error::InvalidEvent);
    }
    Ok(())
}
fn validate_message(message: &Value) -> Result<()> {
    if message["blocks"]
        .as_array()
        .is_some_and(|blocks| blocks.len() > 1000)
    {
        return Err(Error::InvalidEvent);
    }
    Ok(())
}

pub(crate) fn open_transcript(path: &Path) -> Result<File> {
    let options = lazysh_common::fs::read_options(false);
    #[cfg(not(unix))]
    if std::fs::symlink_metadata(path)?.file_type().is_symlink() {
        return Err(Error::InvalidArgument);
    }
    let file = options.open(path)?;
    let metadata = file.metadata()?;
    if !metadata.is_file() {
        return Err(Error::InvalidArgument);
    }
    check_owner(&metadata)?;
    Ok(file)
}

fn check_owner(metadata: &std::fs::Metadata) -> Result<()> {
    #[cfg(not(unix))]
    let _ = metadata;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if metadata.uid() != unsafe { libc::geteuid() } {
            return Err(Error::InvalidArgument);
        }
    }
    Ok(())
}

fn copy_usage(output: &mut Value, input: &Value, fields: &[(&str, &str)]) {
    let usage: serde_json::Map<String, Value> = fields
        .iter()
        .filter_map(|(source, target)| {
            input[*source]
                .as_u64()
                .map(|n| ((*target).to_owned(), json!(n)))
        })
        .collect();
    if !usage.is_empty() {
        output["usage"] = Value::Object(usage);
    }
}
fn string(value: &Value, field: &str) -> Option<String> {
    value.get(field)?.as_str().map(str::to_owned)
}
fn block(kind: &str, text: String, id: Option<String>, name: Option<String>) -> Value {
    let mut value = json!({"type":kind,"text":text});
    if let Some(id) = id {
        value["id"] = json!(id);
    }
    if let Some(name) = name {
        value["name"] = json!(name);
    }
    value
}
/// Part types that stay hidden: signatures, encrypted or redacted reasoning, and Claude Code's loaded-tool references.
const QUIET_PARTS: [&str; 10] = [
    "signature",
    "thought_signature",
    "redacted_thinking",
    "redacted_reasoning",
    "encrypted_reasoning",
    "encrypted_content",
    "reasoning.encrypted",
    "openai_reasoning",
    "openai_compaction",
    "tool_reference",
];

/// A part of a type no reader maps, as its label alone. It is an empty text block, so an older app draws nothing for it.
fn unmapped_part(kind: &str) -> Option<Value> {
    let label: String = kind.chars().filter(|c| !c.is_control()).take(120).collect();
    if label.trim().is_empty() || QUIET_PARTS.contains(&kind) {
        return None;
    }
    let mut marker = block("text", String::new(), None, None);
    marker["unmapped"] = json!(label);
    Some(marker)
}

/// One `tool_result` block with the text of `parts`, then the labels of the parts it cannot show.
fn tool_result(parts: Vec<Value>, id: Option<String>, name: Option<String>) -> Vec<Value> {
    let (labels, shown): (Vec<_>, Vec<_>) = parts
        .into_iter()
        .partition(|part| part["unmapped"].is_string());
    let text = shown
        .iter()
        .filter_map(|part| part["text"].as_str())
        .collect::<Vec<_>>()
        .join("\n");
    let mut blocks = vec![block("tool_result", text, id, name)];
    blocks.extend(labels);
    blocks
}
fn content(value: &Value) -> Vec<Value> {
    content_with_errors(value, false, None)
}
fn content_with_errors(
    value: &Value,
    claude_errors: bool,
    image_agent: Option<TranscriptAgent>,
) -> Vec<Value> {
    if let Some(text) = value.as_str() {
        return vec![block("text", text.into(), None, None)];
    }
    value
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|part| {
            let kind = part.get("type")?.as_str()?;
            Some(vec![match kind {
                "text" | "input_text" | "output_text" => {
                    block("text", string(part, "text")?, None, None)
                }
                "thinking" => block("thinking", string(part, "thinking")?, None, None),
                "image" | "input_image" | "image_url" | "file" => {
                    let mut attachment = block(
                        "image",
                        "Attachment: view in the host agent terminal".into(),
                        None,
                        None,
                    );
                    let preview = match (image_agent, kind) {
                        (Some(TranscriptAgent::Claude), "image")
                            if part["source"]["type"] == "base64" =>
                        {
                            part["source"]["media_type"]
                                .as_str()
                                .zip(part["source"]["data"].as_str())
                                .and_then(|(mime, data)| inline_image::admit_base64(mime, data))
                        }
                        (Some(TranscriptAgent::Codex), "input_image") => part["image_url"]
                            .as_str()
                            .and_then(inline_image::admit_data_url),
                        _ => None,
                    };
                    if let Some(preview) = preview {
                        attachment["imagePreview"] = preview;
                    }
                    attachment
                }
                "tool_use" | "toolCall" => block(
                    "tool_use",
                    serde_json::to_string(part.get("input").or_else(|| part.get("arguments"))?)
                        .ok()?,
                    string(part, "id"),
                    string(part, "name"),
                ),
                "tool_result" => {
                    let result_content = if claude_errors {
                        part.get("content").unwrap_or(&Value::Null)
                    } else {
                        part.get("content")?
                    };
                    let mut result =
                        tool_result(content(result_content), string(part, "tool_use_id"), None);
                    if claude_errors {
                        if let Some(is_error) = part["is_error"].as_bool() {
                            result[0]["isError"] = json!(is_error);
                        }
                    }
                    return Some(result);
                }
                kind => unmapped_part(kind)?,
            }])
        })
        .flatten()
        .collect()
}
fn normalize(record: &Value, agent: TranscriptAgent, offset: u64) -> Option<Value> {
    normalize_options(record, agent, offset, false)
}

fn normalize_images(record: &Value, agent: TranscriptAgent, offset: u64) -> Option<Value> {
    if matches!(agent, TranscriptAgent::GrokAcp) {
        grok_acp::normalize_images(record, offset)
    } else {
        normalize_options(record, agent, offset, true)
    }
}

fn normalize_options(
    record: &Value,
    agent: TranscriptAgent,
    offset: u64,
    inline_images: bool,
) -> Option<Value> {
    match agent {
        TranscriptAgent::Copilot => return event_adapters::copilot(record, offset),
        TranscriptAgent::Kimi => return event_adapters::kimi(record, offset),
        TranscriptAgent::KimiCode => return event_adapters::kimi_wire(record, offset),
        TranscriptAgent::Droid => return droid::normalize(record, offset),
        TranscriptAgent::Cursor => return cursor::normalize(record, offset),
        TranscriptAgent::GrokAcp => return grok_acp::normalize(record, offset),
        TranscriptAgent::Pi
        | TranscriptAgent::Omp
        | TranscriptAgent::Omo
        | TranscriptAgent::Senpi
            if !event_adapters::pi_turn(record) =>
        {
            return event_adapters::pi_entry(record, offset)
        }
        TranscriptAgent::QwenCode if !event_adapters::qwen_turn(record) => {
            return event_adapters::qwen_code_entry(record, offset)
        }
        // Qoder IDE writes Claude Code's record shape, so the same record types are bookkeeping.
        TranscriptAgent::QoderIde
            if !matches!(record["type"].as_str(), Some("system" | "session_meta"))
                && events::fallback_candidate(record) =>
        {
            return event_adapters::unknown(record, record["type"].as_str()?, offset)
        }
        _ => {}
    }
    let (role, mut blocks, id, usage) = match agent {
        TranscriptAgent::Pi
        | TranscriptAgent::Omp
        | TranscriptAgent::Omo
        | TranscriptAgent::Senpi => {
            let message = record.get("message")?;
            let role = message["role"].as_str()?;
            let mut blocks = content(message.get("content")?);
            if role == "toolResult" {
                blocks = tool_result(
                    blocks,
                    string(message, "toolCallId"),
                    string(message, "toolName"),
                );
                if matches!(agent, TranscriptAgent::Pi | TranscriptAgent::Senpi) {
                    if let Some(is_error) = message["isError"].as_bool() {
                        blocks[0]["isError"] = json!(is_error);
                    }
                }
            }
            let mut usage = serde_json::Map::new();
            for (source, target) in [
                ("input", "inputTokens"),
                ("output", "outputTokens"),
                ("cacheRead", "cacheReadTokens"),
                ("cacheWrite", "cacheWriteTokens"),
            ] {
                if let Some(count) = message["usage"][source].as_u64() {
                    usage.insert(target.into(), json!(count));
                }
            }
            (
                if role == "toolResult" { "tool" } else { role },
                blocks,
                string(record, "id"),
                usage,
            )
        }
        TranscriptAgent::Hermes
        | TranscriptAgent::Opencode
        | TranscriptAgent::Crush
        | TranscriptAgent::OpenClaw => return None,
        TranscriptAgent::QwenCode => {
            let (role, blocks, usage) = event_adapters::qwen_code(record)?;
            (role, blocks, string(record, "uuid"), usage)
        }
        TranscriptAgent::Claude | TranscriptAgent::QoderIde => {
            if record["isSidechain"] == true
                || record["isMeta"] == true
                || record.get("teamName").is_some_and(|v| !v.is_null())
            {
                return None;
            }
            let role = record["type"].as_str()?;
            if role != "user" && role != "assistant" {
                return None;
            }
            let message = record.get("message")?;
            let blocks = content_with_errors(
                message.get("content")?,
                matches!(agent, TranscriptAgent::Claude),
                (inline_images && matches!(agent, TranscriptAgent::Claude) && role == "user")
                    .then_some(TranscriptAgent::Claude),
            );
            let mut usage = serde_json::Map::new();
            for (source, target) in [
                ("input_tokens", "inputTokens"),
                ("output_tokens", "outputTokens"),
                ("cache_read_input_tokens", "cacheReadTokens"),
                ("cache_creation_input_tokens", "cacheWriteTokens"),
            ] {
                if let Some(count) = message["usage"][source].as_u64() {
                    usage.insert(target.into(), json!(count));
                }
            }
            (role, blocks, string(record, "uuid"), usage)
        }
        TranscriptAgent::Codex => {
            if record["type"] != "response_item" {
                return None;
            }
            let payload = record.get("payload")?;
            let (role, blocks) = match payload["type"].as_str()? {
                "message" => {
                    let role = payload["role"].as_str()?;
                    if role != "user" && role != "assistant" {
                        return None;
                    }
                    (
                        role,
                        content_with_errors(
                            payload.get("content")?,
                            false,
                            (inline_images && role == "user").then_some(TranscriptAgent::Codex),
                        ),
                    )
                }
                "function_call" | "custom_tool_call" => (
                    "assistant",
                    vec![block(
                        "tool_use",
                        string(payload, "arguments").or_else(|| string(payload, "input"))?,
                        string(payload, "call_id"),
                        string(payload, "name"),
                    )],
                ),
                "function_call_output" | "custom_tool_call_output" => (
                    "tool",
                    tool_result(
                        content(payload.get("output")?),
                        string(payload, "call_id"),
                        string(payload, "name"),
                    ),
                ),
                "reasoning" => (
                    "assistant",
                    payload["summary"]
                        .as_array()?
                        .iter()
                        .filter_map(|summary| string(summary, "text"))
                        .map(|text| block("thinking", text, None, None))
                        .collect(),
                ),
                _ => return None,
            };
            (role, blocks, string(payload, "id"), serde_json::Map::new())
        }
        TranscriptAgent::Copilot
        | TranscriptAgent::Kimi
        | TranscriptAgent::KimiCode
        | TranscriptAgent::Droid
        | TranscriptAgent::Cursor => return None,
        TranscriptAgent::Jcode => return None,
        TranscriptAgent::DevinAtif => return None,
        TranscriptAgent::AmpJson => return None,
        TranscriptAgent::GrokAcp | TranscriptAgent::AntigravityJsonl => return None,
        TranscriptAgent::Gemini | TranscriptAgent::Cline => return None,
    };
    if blocks.is_empty() {
        return None;
    }
    if matches!(agent, TranscriptAgent::Claude | TranscriptAgent::Codex) {
        interaction::annotate(agent, &mut blocks);
        interaction::error_card(agent, record, &mut blocks);
    }
    let mut message =
        json!({"id":id.unwrap_or_else(||format!("record-{offset}")),"role":role,"blocks":blocks});
    if let Some(timestamp) = string(record, "timestamp") {
        message["timestamp"] = json!(timestamp);
    }
    if let Some(parent) = string(record, "parentUuid").or_else(|| string(record, "parentId")) {
        message["parentId"] = json!(parent);
    }
    if !usage.is_empty() {
        message["usage"] = json!(usage);
    }
    Some(message)
}
