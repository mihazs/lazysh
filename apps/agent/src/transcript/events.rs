//! Compact event lines for harness records that change what the agent does or says.
//!
//! Chosen by recorded Claude Code shapes: a goal being set or reached, plan mode on and off, the away recap,
//! an MCP server that failed or waits for sign-in, and what the screen draws for hooks, skills and loaded files
//! (`docs/reference/agent-activity-records/`). What the screen does not draw (hook successes, the first skill and tool
//! listings, environment and instruction wrappers, repeated goal checks) stays hidden because it outnumbers the
//! conversation.
//! A record of a type or `system` subtype that is neither mapped nor known housekeeping is shown as an `unmapped`
//! event with the agent's own text, so a feature Claude Code ships before lazysh maps it is never silently dropped.
use serde_json::{json, Value};

const MAX_TEXT: usize = 2000;

fn clip(value: &Value) -> Option<String> {
    value
        .as_str()
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(|text| text.chars().take(MAX_TEXT).collect())
}

/// Record types that are housekeeping, not something the screen shows; they stay hidden.
const QUIET_TYPES: [&str; 14] = [
    "queue-operation",
    "permission-mode",
    "cost-state",
    "worktree-state",
    "file-history-snapshot",
    "summary",
    "last-prompt",
    "custom-title",
    "ai-title",
    "agent-name",
    "agent-color",
    "pr-link",
    "mode",
    "tag",
];
/// `system` subtypes that are mapped elsewhere or are bookkeeping.
const QUIET_SUBTYPES: [&str; 6] = [
    "turn_duration",
    "compact_boundary",
    "stop_hook_summary",
    "away_summary",
    "local_command",
    "api_error",
];

/// A record the fallback may show: an unknown type, or a `system` record of a subtype nothing maps.
/// Only the type and subtype decide, so the kept-record filter and the session-read trim agree with `unmapped`.
pub(super) fn fallback_candidate(record: &Value) -> bool {
    match record["type"].as_str() {
        Some("system") => record["subtype"]
            .as_str()
            .is_none_or(|subtype| !QUIET_SUBTYPES.contains(&subtype)),
        Some("user" | "assistant" | "progress" | "attachment") | None => false,
        Some(kind) => !QUIET_TYPES.contains(&kind),
    }
}

/// The generic card: a labelled event with the record's own text (collapsed in the view), never dropped.
fn unmapped(record: &Value) -> Option<Value> {
    if !fallback_candidate(record) || record["isSidechain"] == true {
        return None;
    }
    let kind = record["type"].as_str()?;
    let label = match record["subtype"].as_str() {
        Some(subtype) => format!("{kind}/{subtype}"),
        None => kind.to_owned(),
    };
    let detail = ["content", "text", "message", "summary", "title"]
        .iter()
        .find_map(|key| clip(&record[*key]));
    // A `system` record without text carries nothing to show.
    if kind == "system" && detail.is_none() {
        return None;
    }
    Some(
        json!({"kind":"unmapped","text":label.chars().take(120).collect::<String>(),"detail":detail}),
    )
}

/// The MCP servers a tools record says failed to connect or wait for sign-in, by name only: the recorded error text
/// stays on the host. A server still starting (`pendingMcpServers`) is part of a healthy startup and stays quiet.
fn mcp_servers(attachment: &Value) -> Option<Value> {
    let listed = |key| {
        let names: Vec<_> = super::session_roster::names(attachment, key).collect();
        clip(&json!(names.join(", ")))
    };
    let sign_in = listed("needsAuthMcpServers");
    let Some(failed) = listed("failedMcpServers") else {
        return sign_in.map(|names| json!({"kind":"mcpSignIn","text":names}));
    };
    let mut event = json!({"kind":"mcpFailed","text":failed});
    if let Some(names) = sign_in {
        event["signIn"] = json!(names);
    }
    Some(event)
}

/// A list of names as one line.
fn names<'a>(names: impl Iterator<Item = &'a Value>) -> Option<String> {
    clip(&json!(names
        .filter_map(Value::as_str)
        .collect::<Vec<_>>()
        .join(", ")))
}

/// What Claude Code draws for a hook. The `Stop` hooks are drawn once per turn from `stop_hook_summary`, so their
/// own error records are not lines of their own.
fn hook(kind: &str, attachment: &Value) -> Option<Value> {
    let name = || clip(&attachment["hookName"]).unwrap_or_default();
    let stop = attachment["hookEvent"] == "Stop";
    let (kind, text, detail) = match kind {
        "hook_system_message" => ("hookMessage", name(), clip(&attachment["content"])),
        "hook_non_blocking_error" if !stop => (
            "hookFailed",
            name(),
            clip(&attachment["stderr"]).or_else(|| clip(&attachment["command"])),
        ),
        "hook_blocking_error" if !stop => (
            "hookProblem",
            name(),
            clip(&attachment["blockingError"]["blockingError"]),
        ),
        "hook_stopped_continuation" if !stop => {
            ("hookStopped", name(), clip(&attachment["message"]))
        }
        // Only a timed-out prompt hook is drawn; other cancelled hooks leave nothing on the screen.
        "hook_cancelled"
            if attachment["hookEvent"] == "UserPromptSubmit" && attachment["timedOut"] == true =>
        {
            ("hookTimedOut", name(), clip(&attachment["command"]))
        }
        "hook_permission_decision" => (
            match attachment["decision"].as_str()? {
                "allow" => "hookAllowed",
                "deny" => "hookDenied",
                _ => return None,
            },
            clip(&attachment["hookEvent"]).unwrap_or_default(),
            None,
        ),
        _ => return None,
    };
    Some(json!({"kind":kind,"text":text,"detail":detail}))
}

/// What Claude Code draws for skills and for files it loads into the conversation.
fn loaded(kind: &str, attachment: &Value) -> Option<Value> {
    let path = || clip(&attachment["displayPath"]);
    let list = |key: &str| names(attachment[key].as_array().into_iter().flatten());
    let (kind, text) = match kind {
        "invoked_skills" => (
            "skillsRestored",
            names(
                attachment["skills"]
                    .as_array()?
                    .iter()
                    .map(|skill| &skill["name"]),
            )?,
        ),
        "dynamic_skill" => {
            return Some(json!({"kind":"skillsLoaded","text":path()?,"detail":list("skillNames")}))
        }
        // The first listing is the session's own and is not drawn; a later one announces new skills.
        "skill_listing" if attachment["isInitial"] == false => ("skillsAvailable", list("names")?),
        "nested_memory" => ("memoryLoaded", path()?),
        "file" => ("fileRead", path()?),
        "directory" => ("folderListed", path()?),
        "compact_file_reference" => ("fileReferenced", path()?),
        _ => return None,
    };
    Some(json!({"kind":kind,"text":text}))
}

/// The `Stop` hooks of one turn, as the one block the screen draws for those that complained or stopped the agent.
fn stop_hooks(record: &Value) -> Option<Value> {
    const FAILED: &str = "Failed with non-blocking status code: ";
    let errors: Vec<&str> = record["hookErrors"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    let stopped = record["preventedContinuation"] == true;
    let kind = if stopped {
        "hookStopped"
    } else if errors.is_empty() {
        return None;
    } else if errors.iter().all(|error| error.starts_with(FAILED)) {
        "hookFailed"
    } else {
        "hookProblem"
    };
    let reason = record["stopReason"].as_str().filter(|_| stopped);
    let detail = reason.into_iter().chain(errors).collect::<Vec<_>>();
    Some(json!({"kind":kind,"text":"Stop","detail":clip(&json!(detail.join("\n")))}))
}

/// One MCP server Grok Build or Kimi Code recorded as not connected, by name only: the recorded error stays on the host.
pub(super) fn mcp_server(
    id: &str,
    name: &Value,
    sign_in: bool,
    timestamp: &Value,
) -> Option<Value> {
    let kind = if sign_in { "mcpSignIn" } else { "mcpFailed" };
    Some(message(
        id,
        json!({"kind":kind,"text":clip(name)?}),
        timestamp,
    ))
}

fn event(record: &Value) -> Option<Value> {
    let attachment = &record["attachment"];
    match (record["type"].as_str()?, record["subtype"].as_str()) {
        ("attachment", _) => match attachment["type"].as_str()? {
            // Each turn re-checks an unmet goal; only its setting and its reaching are events. A `sentinel` record is the
            // command itself, and a met one is `/goal clear`, whose own output says so.
            "goal_status" if attachment["met"] == true && attachment["sentinel"] != true => Some(
                json!({"kind":"goalMet","text":clip(&attachment["condition"]).unwrap_or_default(),"detail":clip(&attachment["reason"])}),
            ),
            "goal_status" if attachment["met"] != true && attachment["sentinel"] == true => {
                Some(json!({"kind":"goal","text":clip(&attachment["condition"])?}))
            }
            "plan_mode" if attachment["isSubAgent"] != true => {
                Some(json!({"kind":"planMode","text":""}))
            }
            "plan_mode_reentry" => Some(json!({"kind":"planMode","text":""})),
            "plan_mode_exit" => Some(json!({"kind":"planModeExit","text":""})),
            "deferred_tools_delta" => mcp_servers(attachment),
            kind => hook(kind, attachment).or_else(|| loaded(kind, attachment)),
        },
        ("system", Some("stop_hook_summary")) => stop_hooks(record),
        ("system", Some("informational")) => {
            let blocked = record["content"]
                .as_str()?
                .strip_prefix("UserPromptSubmit operation blocked by hook:")?;
            Some(
                json!({"kind":"hookProblem","text":"UserPromptSubmit","detail":clip(&json!(blocked))}),
            )
        }
        ("system", Some("away_summary")) => {
            Some(json!({"kind":"recap","text":clip(&record["content"])?}))
        }
        _ => None,
    }
}

/// Claude Code records a slash command and what it printed as `system` records that carry the tags of a `user` record,
/// so they become one: the client draws the command as typed and its output as one line.
fn local_command(record: &Value) -> Option<Value> {
    if record["type"] != "system" || record["isSidechain"] == true || record["isMeta"] == true {
        return None;
    }
    let text = record["content"].as_str()?.to_owned();
    let mut message = json!({"id":record["uuid"].as_str()?,"role":"user","blocks":[super::block("text", text, None, None)]});
    if let Some(timestamp) = record["timestamp"].as_str() {
        message["timestamp"] = json!(timestamp);
    }
    Some(message)
}

/// The message a conversation view shows for a record that is no turn of the chat, or `None` for every other record.
pub(super) fn claude(record: &Value) -> Option<Value> {
    if record["subtype"] == "local_command" {
        return local_command(record);
    }
    let mut event = event(record).or_else(|| unmapped(record))?;
    if event["detail"].is_null() {
        event.as_object_mut()?.remove("detail");
    }
    Some(message(
        record["uuid"].as_str()?,
        event,
        &record["timestamp"],
    ))
}

fn message(id: &str, event: Value, timestamp: &Value) -> Value {
    let mut message = json!({"id":id,"role":"event","blocks":[],"event":event});
    if let Some(timestamp) = timestamp.as_str() {
        message["timestamp"] = json!(timestamp);
    }
    message
}

/// A recorded message of a type the adapter does not map: its type as the label, the text the agent marks for display as the detail.
pub(super) fn unmapped_message(id: &str, kind: &str, display: &str, timestamp: &Value) -> Value {
    let detail = display.trim();
    let mut event = json!({"kind":"unmapped","text":kind.chars().take(120).collect::<String>()});
    if !detail.is_empty() {
        event["detail"] = json!(detail.chars().take(MAX_TEXT).collect::<String>());
    }
    message(id, event, timestamp)
}

/// A records-view or unknown-item fallback: the record's own type or role as the label. `display` is only what the agent marks for the screen.
pub(super) fn labelled(id: &str, kind: &str, display: &str, timestamp: &Value) -> Option<Value> {
    let label: String = kind.chars().filter(|c| !c.is_control()).collect();
    (!label.trim().is_empty()).then(|| unmapped_message(id, &label, display, timestamp))
}

/// The conversation was summarized: a Codex `compacted` record, an OpenCode `compaction` part or a Grok Build checkpoint.
pub(super) fn compacted(id: &str, timestamp: &Value) -> Value {
    message(id, json!({"kind":"compacted","text":""}), timestamp)
}

/// One interaction with a Codex or Copilot sub-agent (`kind` is a `subAgent*` kind): `agent` is its path or the name the call gave it, `detail`
/// what it said or reported. `thread` is a transient `agentThread` the page reader swaps for the nickname and role of the
/// sub-agent's own rollout, then removes.
pub(super) fn sub_agent(
    id: &str,
    kind: &str,
    agent: Option<&str>,
    thread: Option<&str>,
    detail: Option<&str>,
    timestamp: &Value,
) -> Value {
    let text = |value: &str| value.trim().chars().take(MAX_TEXT).collect::<String>();
    let mut event = json!({"kind":kind,"text":agent.map(text).unwrap_or_default()});
    if let Some(detail) = detail.map(text).filter(|detail| !detail.is_empty()) {
        event["detail"] = json!(detail);
    }
    if let Some(thread) = thread {
        event["agentThread"] = json!(thread);
    }
    message(id, event, timestamp)
}

/// Codex `thread_goal_updated`: a goal being set (`active`) or reached (`complete`); other statuses are not shown.
pub(super) fn codex_goal(id: &str, goal: &Value, timestamp: &Value) -> Option<Value> {
    let kind = match goal["status"].as_str()? {
        "active" => "goal",
        "complete" | "completed" => "goalMet",
        _ => return None,
    };
    Some(message(
        id,
        json!({"kind":kind,"text":clip(&goal["objective"])?}),
        timestamp,
    ))
}

/// A record read through a provider session id keeps only the fields an event line needs.
pub(super) fn trim(record: &mut Value) {
    const KEPT: [&str; 20] = [
        "type",
        "met",
        "sentinel",
        "condition",
        "reason",
        "isSubAgent",
        "hookName",
        "stderr",
        "command",
        "failedMcpServers",
        "needsAuthMcpServers",
        "hookEvent",
        "message",
        "blockingError",
        "timedOut",
        "decision",
        "names",
        "isInitial",
        "skillNames",
        "displayPath",
    ];
    if let Some(attachment) = record["attachment"].as_object_mut() {
        // The one `prompt` kept is a background task's notice, which ends its shell, monitor or agent.
        let notice = attachment
            .get("type")
            .is_some_and(|kind| kind == "queued_command")
            && attachment
                .get("prompt")
                .and_then(Value::as_str)
                .is_some_and(|prompt| prompt.starts_with("<task-notification>"));
        // A hook's message is its `content`; a restored skill keeps its name, not its text.
        let message = attachment
            .get("type")
            .is_some_and(|kind| kind == "hook_system_message");
        if let Some(skills) = attachment.get_mut("skills").and_then(Value::as_array_mut) {
            for skill in skills {
                *skill = json!({"name":skill["name"]});
            }
        }
        attachment.retain(|key, _| {
            KEPT.contains(&key.as_str())
                || key == "skills"
                || (notice && key == "prompt")
                || (message && key == "content")
        });
    }
    let shown = matches!(
        record["subtype"].as_str(),
        Some("away_summary" | "local_command")
    );
    if !shown && !fallback_candidate(record) {
        if let Some(object) = record.as_object_mut() {
            object.remove("content");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::{conversation::project_claude_bounded, window::Window, MAX_LINE};

    /// `log` read through the provider session id `s1`, every attachment also carrying output no line may keep.
    fn session_read(log: &str) -> crate::transcript::TranscriptPage {
        let log: String = log
            .lines()
            .map(|line| {
                let mut record: serde_json::Value = serde_json::from_str(line).unwrap();
                record["sessionId"] = "s1".into();
                record["attachment"]["stdout"] = "secret".into();
                format!("{record}\n")
            })
            .collect();
        project_claude_bounded(
            log.into_bytes(),
            100,
            false,
            MAX_LINE,
            10_000,
            Some("s1"),
            &Window::Tail,
        )
        .unwrap()
    }

    #[test]
    fn session_reads_keep_the_mcp_server_names() {
        let page = session_read(include_str!("../../tests/fixtures/claude-mcp-failed.jsonl"));
        assert_eq!(page.messages[1]["event"]["text"], "broken");
        assert_eq!(page.messages[1]["event"]["signIn"], "signin");
    }

    /// Read through a provider session id, non-message records are cut down first; event lines survive that cut
    /// and carry nothing beyond what they show.
    #[test]
    fn session_reads_keep_event_lines_and_drop_the_rest_of_the_record() {
        let page = session_read(include_str!("../../tests/fixtures/claude-events.jsonl"));
        let kinds: Vec<_> = page
            .messages
            .iter()
            .filter(|message| message["role"] == "event")
            .map(|message| message["event"]["kind"].as_str().unwrap().to_owned())
            .collect();
        assert_eq!(
            kinds,
            [
                "goal",
                "planMode",
                "planModeExit",
                "hookFailed",
                "recap",
                "goalMet"
            ]
        );
        assert!(!serde_json::to_string(&page.messages)
            .unwrap()
            .contains("secret"));
    }

    #[test]
    fn session_reads_keep_what_a_slash_command_printed() {
        let log = [
            serde_json::json!({"type":"user","uuid":"u1","sessionId":"s1","message":{"role":"user","content":"Hi"}}),
            serde_json::json!({"type":"system","subtype":"local_command","uuid":"c1","parentUuid":"u1","sessionId":"s1",
                "content":"<local-command-stdout>Total cost: $1</local-command-stdout>"}),
        ]
        .map(|record| format!("{record}\n"))
        .concat();
        let page = project_claude_bounded(
            log.into_bytes(),
            100,
            false,
            MAX_LINE,
            10_000,
            Some("s1"),
            &Window::Tail,
        )
        .unwrap();
        assert_eq!(
            page.messages[1]["blocks"][0]["text"],
            "<local-command-stdout>Total cost: $1</local-command-stdout>"
        );
    }

    /// A notice that arrives mid-turn is an attachment; the session-id read keeps its text, which ends a task.
    #[test]
    fn session_reads_keep_a_task_notice_attachment() {
        let record = |n: usize, prompt: &str| {
            serde_json::json!({"uuid":format!("u{n}"),"parentUuid":(n > 0).then(|| format!("u{}", n - 1)),"type":"attachment",
                "sessionId":"s1","timestamp":format!("2026-11-11T10:0{n}:00Z"),
                "attachment":{"type":"queued_command","prompt":prompt}})
        };
        let launch = serde_json::json!({"uuid":"u0","type":"assistant","sessionId":"s1","timestamp":"2026-11-11T10:00:00Z",
            "message":{"role":"assistant","content":[{"type":"tool_use","id":"b1","name":"Bash","input":{"command":"sleep 9","run_in_background":true}}]}});
        let log = format!(
            "{launch}\n{}\n{}\n",
            record(1, "typed text secret"),
            record(2, "<task-notification>\n<tool-use-id>b1</tool-use-id>\n<status>completed</status>\n</task-notification>"),
        ) + &serde_json::json!({"uuid":"u3","parentUuid":"u2","type":"assistant","sessionId":"s1","timestamp":"2026-11-11T10:03:00Z",
            "message":{"role":"assistant","content":[{"type":"text","text":"Done."}]}}).to_string() + "\n";
        let page = project_claude_bounded(
            log.into_bytes(),
            100,
            false,
            MAX_LINE,
            10_000,
            Some("s1"),
            &Window::Tail,
        )
        .unwrap();
        assert_eq!(page.work.unwrap()[0]["state"], "done");
    }
}
