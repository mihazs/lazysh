//! Native lifecycle adapters observe status; they never answer approvals.
use crate::{field, Agent, Event, Result, SessionState, Waiting};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

pub(crate) fn command_config(agent: &str, events: &[&str], timeout: u16) -> Value {
    let mut hooks = serde_json::Map::new();
    for kind in events {
        hooks.insert((*kind).into(), json!([{"hooks":[{"type":"command","command":format!("lazysh-agent ingest --agent {agent}"),"timeout":timeout}]}]));
    }
    json!({"hooks":hooks})
}

pub fn codex_config() -> Value {
    // SessionEnd and Interrupt have a three-second maximum in Codex.
    command_config(
        "codex",
        &[
            "UserPromptSubmit",
            "PreToolUse",
            "PostToolUse",
            "PermissionRequest",
            "Stop",
            "SessionEnd",
            "Interrupt",
        ],
        3,
    )
}

pub fn gemini_config() -> Value {
    command_config(
        "gemini",
        &[
            "BeforeAgent",
            "BeforeTool",
            "AfterTool",
            "Notification",
            "AfterAgent",
            "SessionEnd",
        ],
        5000,
    )
}

/// Qwen Code reads a timeout of 1000 or more as milliseconds, as releases that only knew milliseconds do.
/// No PreToolUse: it can block a tool call, and observing does not need it.
pub fn qwen_config() -> Value {
    command_config(
        "qwen",
        &[
            "UserPromptSubmit",
            "PostToolUse",
            "PostToolUseFailure",
            "PermissionRequest",
            "Notification",
            "Stop",
            "StopFailure",
            "SessionEnd",
        ],
        5000,
    )
}

pub fn grok_config() -> Value {
    // No PreToolUse: it is the one event that can block a tool call, and the hook adds nothing PostToolUse does not.
    command_config(
        "grok",
        &[
            "UserPromptSubmit",
            "PostToolUse",
            "PostToolUseFailure",
            "Notification",
            "Stop",
            "StopFailure",
            "StopCancelled",
            "SessionEnd",
        ],
        5,
    )
}

/// The sub-agent a Claude Code or Codex report is about: the one whose hook it is, or the one whose result Claude Code's
/// `Agent` tool hands back, which is its last word when its rejected dialog sent no hook. A background launch is not that.
pub(crate) fn child_id<'a>(payload: &'a Value, kind: &str) -> Option<&'a str> {
    let id = payload["agent_id"].as_str().or_else(|| {
        let response = &payload["tool_response"];
        (matches!(kind, "PostToolUse" | "PostToolUseFailure")
            && matches!(payload["tool_name"].as_str(), Some("Agent" | "Task"))
            && response["status"] != "async_launched")
            .then(|| response["agentId"].as_str())
            .flatten()
    });
    id.filter(|id| crate::text(id, 256).is_ok())
}

/// Grok Build also runs the hooks of `~/.claude/settings.json`, so its report can arrive under `--agent claude`.
/// Only Grok sends the camelCase `hookEventName`; such a report belongs to Grok Build, never to a Claude Code session.
pub(crate) fn reporting_agent(agent: Agent, payload: &Value) -> Agent {
    match agent {
        Agent::Claude if payload.get("hookEventName").is_some_and(Value::is_string) => Agent::Grok,
        other => other,
    }
}

/// A Grok Build sub-agent's own events name its type; they are not the session of the pane.
pub(crate) fn grok_subagent(payload: &Value) -> bool {
    !matches!(payload.get("subagentType"), None | Some(Value::Null))
        && payload["subagentType"].as_str() != Some("")
}

pub(crate) fn grok_event(payload: &Value, pane: Option<&str>) -> Result<Option<Event>> {
    if grok_subagent(payload) {
        return Ok(None);
    }
    let kind = payload
        .get("hook_event_name")
        .and_then(Value::as_str)
        .unwrap_or("");
    let (state, summary, waiting) = match kind {
        "UserPromptSubmit" => (SessionState::Working, "Working on your prompt", None),
        "PreToolUse" | "PostToolUse" | "PostToolUseFailure" => (
            SessionState::Working,
            payload
                .get("tool_name")
                .and_then(Value::as_str)
                .filter(|name| !name.is_empty())
                .unwrap_or(kind),
            None,
        ),
        "Stop" => (SessionState::Done, "Turn finished", None),
        "StopCancelled" => (SessionState::Done, "Turn interrupted", None),
        "StopFailure" => (SessionState::NeedsAttention, "Turn failed", None),
        "SessionEnd" => (SessionState::Done, "Session ended", None),
        // `idle_prompt` follows every finished turn, so only a permission prompt or a question means the agent waits.
        "Notification" => match payload.get("notificationType").and_then(Value::as_str) {
            Some("permission_prompt") => (
                SessionState::NeedsAttention,
                "Permission requested",
                Some(Waiting::Approval),
            ),
            // The question card of `ask_user_question` takes typed digits as answers, so the draft must be held.
            Some("elicitation_dialog") => (
                SessionState::NeedsAttention,
                "Answer requested",
                Some(Waiting::Question),
            ),
            _ => return Ok(None),
        },
        _ => return Ok(None),
    };
    Ok(Some(crate::lifecycle_event(
        field(payload, "session_id", 256).or_else(|_| field(payload, "sessionId", 256))?,
        "Grok Build",
        field(payload, "cwd", 4096)?,
        pane,
        (state, summary, waiting),
        (kind == "UserPromptSubmit")
            .then(|| crate::session_title::from_payload(payload))
            .flatten(),
    )))
}

/// Observation hooks never block Antigravity or change its decisions, even when the companion fails.
pub fn antigravity_config() -> Value {
    let command = "lazysh-agent ingest --agent antigravity >/dev/null 2>&1 || :; printf '{}\\n'";
    let stop = "lazysh-agent ingest --agent antigravity >/dev/null 2>&1 || :; printf '{\"decision\":\"\"}\\n'";
    json!({"lazysh":{
        "PreInvocation":[{"type":"command","command":command,"timeout":5}],
        "PostToolUse":[{"matcher":"*","hooks":[{"type":"command","command":command,"timeout":5}]}],
        "Stop":[{"type":"command","command":stop,"timeout":5}]
    }})
}

/// A sub-agent's hooks name its own conversation and, since `agy` 1.6, the root one it works for.
pub(crate) fn antigravity_subagent(payload: &Value) -> bool {
    payload["rootConversationId"]
        .as_str()
        .is_some_and(|root| payload["conversationId"].as_str() != Some(root))
}

pub(crate) fn antigravity_event(payload: &Value, pane: Option<&str>) -> Result<Option<Event>> {
    if antigravity_subagent(payload) {
        return Ok(None);
    }
    // `agy` 1.4.7 names neither the event nor a `cwd`: the event shows in its own fields, the folder in `workspacePaths`.
    let kind = payload
        .get("hookEventName")
        .and_then(Value::as_str)
        .or_else(|| {
            [
                ("fullyIdle", "Stop"),
                ("toolCall", "PostToolUse"),
                ("invocationNum", "PreInvocation"),
            ]
            .into_iter()
            .find_map(|(key, kind)| payload.get(key).map(|_| kind))
        });
    let (state, summary) = match kind {
        Some("PreInvocation" | "PostToolUse") => (SessionState::Working, "Working on your prompt"),
        Some("Stop") => match (
            payload.get("fullyIdle").and_then(Value::as_bool),
            payload.get("terminationReason").and_then(Value::as_str),
        ) {
            (Some(false), _) => (SessionState::Working, "Background work is active"),
            (Some(true), Some("NO_TOOL_CALL")) => (SessionState::Done, "Turn finished"),
            (Some(true), Some("USER_CANCELED")) => (SessionState::Done, "Turn interrupted"),
            (Some(true), Some(_)) => (SessionState::NeedsAttention, "Turn stopped"),
            _ => return Ok(None),
        },
        _ => return Ok(None),
    };
    let cwd = payload.get("cwd").unwrap_or(&payload["workspacePaths"][0]);
    Ok(Some(Event {
        request_id: None,
        session_id: field(payload, "conversationId", 256)?,
        agent: "Antigravity".into(),
        project: field(&json!({ "cwd": cwd }), "cwd", 4096)?,
        state,
        summary: summary.into(),
        pane_id: pane.map(str::to_owned),
        pane_server: None,
        pane_server_instance: None,
        pane_tty: None,
        waiting: None,
        title: None,
        model: crate::session_model::from_payload(payload),
        process: None,
        child_id: None,
    }))
}

pub fn droid_config() -> Value {
    let mut config = command_config(
        "droid",
        &[
            "UserPromptSubmit",
            "PreToolUse",
            "PostToolUse",
            "Notification",
            "Stop",
            "SessionEnd",
        ],
        5,
    );
    config["hooks"].take()
}

fn kimi_fragment(events: &[&str], agent: &str) -> Value {
    let content = events.iter().map(|event| format!("[[hooks]]\nevent = \"{event}\"\ncommand = \"lazysh-agent ingest --agent {agent}\"\ntimeout = 5\n")).collect::<Vec<_>>().join("\n");
    json!({"schemaVersion":1,"format":"toml","filename":"config.toml","content":content})
}

/// Legacy Kimi CLI 1.52 events; kept byte for byte.
pub fn kimi_config() -> Value {
    kimi_fragment(
        &[
            "UserPromptSubmit",
            "PreToolUse",
            "PostToolUse",
            "PostToolUseFailure",
            "Notification",
            "SessionEnd",
        ],
        "kimi",
    )
}

/// Kimi Code 2.4 approval requests only; see `kimi_code`.
pub fn kimi_code_config() -> Value {
    kimi_fragment(&crate::kimi_code::EVENTS, "kimi-code")
}

pub fn copilot_config() -> Value {
    let mut hooks = serde_json::Map::new();
    // Avoid preToolUse's fail-closed observer errors and pre-approval permissionRequest.
    for event in [
        "UserPromptSubmit",
        "PostToolUse",
        "PostToolUseFailure",
        "Stop",
        "SessionEnd",
        "notification",
    ] {
        hooks.insert(event.into(), json!([{"type":"command","exec":"lazysh-agent","args":["ingest","--agent","copilot"],"timeoutSec":5}]));
    }
    json!({"version":1,"hooks":hooks})
}

pub fn opencode_plugin() -> Value {
    json!({"schemaVersion":1,"filename":"lazysh.js","content":include_str!("../hooks/opencode.js")})
}

pub fn cursor_config() -> Value {
    let mut hooks = serde_json::Map::new();
    for event in [
        "beforeSubmitPrompt",
        "postToolUse",
        "postToolUseFailure",
        "afterAgentThought",
        "stop",
        "sessionEnd",
    ] {
        hooks.insert(
            event.into(),
            json!([{"command":"lazysh-agent ingest --agent cursor","timeout":5}]),
        );
    }
    json!({"version":1,"hooks":hooks})
}

pub fn amp_plugin() -> Value {
    json!({"schemaVersion":1,"filename":"lazysh.js","content":include_str!("../hooks/amp.js")})
}

pub(crate) fn cursor_event(payload: &Value, pane: Option<&str>) -> Result<Option<Event>> {
    let kind = payload
        .get("hook_event_name")
        .and_then(Value::as_str)
        .unwrap_or("");
    let (state, summary) = match kind {
        "beforeSubmitPrompt" => (SessionState::Working, "Working on your prompt"),
        "postToolUse" | "postToolUseFailure" | "afterAgentThought" => {
            (SessionState::Working, "Working")
        }
        "stop" => match payload.get("status").and_then(Value::as_str) {
            Some("completed") => (SessionState::Done, "Turn finished"),
            Some("aborted") => (SessionState::Done, "Turn interrupted"),
            Some("error") => (SessionState::NeedsAttention, "Turn failed"),
            _ => return Ok(None),
        },
        "sessionEnd" => (SessionState::Done, "Session ended"),
        _ => return Ok(None),
    };
    let project = match payload.get("cwd") {
        Some(Value::String(_)) => field(payload, "cwd", 4096)?,
        None | Some(Value::Null) => {
            let roots = payload
                .get("workspace_roots")
                .and_then(Value::as_array)
                .ok_or(crate::Error::InvalidEvent)?;
            for root in roots {
                crate::text(root.as_str().ok_or(crate::Error::InvalidEvent)?, 4096)?;
            }
            match roots.len() {
                0 => "Cursor (no workspace)".into(),
                1 => roots[0].as_str().unwrap().into(),
                count => format!("Cursor ({count} workspace roots)"),
            }
        }
        _ => return Err(crate::Error::InvalidEvent),
    };
    let mut event = report(
        field(payload, "conversation_id", 256)?,
        "Cursor CLI",
        project,
        (state, summary),
        pane,
        None,
    );
    if kind == "beforeSubmitPrompt" {
        event.title = crate::session_title::from_payload(payload);
    }
    Ok(Some(event))
}

/// A lifecycle report from the pane a hook runs in; the pane's server is attached later, where its environment is read.
fn report(
    session_id: String,
    agent: &str,
    project: String,
    (state, summary): (SessionState, &str),
    pane: Option<&str>,
    waiting: Option<Waiting>,
) -> Event {
    Event {
        request_id: None,
        session_id,
        agent: agent.into(),
        project,
        state,
        summary: summary.into(),
        pane_id: pane.map(str::to_owned),
        pane_server: None,
        pane_server_instance: None,
        pane_tty: None,
        waiting,
        title: None,
        model: None,
        process: None,
        child_id: None,
    }
}

pub(crate) fn amp_event(payload: &Value, pane: Option<&str>) -> Result<Option<Event>> {
    if payload.get("schemaVersion").and_then(Value::as_u64) != Some(1) {
        return Err(crate::Error::InvalidEvent);
    }
    let (state, summary) = match payload.get("state").and_then(Value::as_str) {
        Some("running") => (SessionState::Working, "Working"),
        Some("awaiting-approval") => (SessionState::NeedsAttention, "Permission requested"),
        Some("idle") => (SessionState::Done, "Turn finished"),
        Some("error") => (SessionState::NeedsAttention, "Turn failed"),
        _ => return Ok(None),
    };
    Ok(Some(report(
        field(payload, "threadId", 256)?,
        "Amp",
        field(payload, "directory", 4096)?,
        (state, summary),
        pane,
        (state == SessionState::NeedsAttention && summary == "Permission requested")
            .then_some(Waiting::Approval),
    )))
}

pub fn cline_plugin() -> Value {
    json!({"schemaVersion":1,"filename":"lazysh.js","scope":"root-only","content":include_str!("../hooks/cline.js")})
}

pub(crate) fn cline_event(payload: &Value, pane: Option<&str>) -> Result<Option<Event>> {
    if payload.get("schemaVersion").and_then(Value::as_u64) != Some(1) {
        return Err(crate::Error::InvalidEvent);
    }
    match payload.get("parentAgentId") {
        None | Some(Value::Null) => {}
        Some(Value::String(parent)) if parent.is_empty() => {}
        Some(Value::String(_)) => return Ok(None),
        _ => return Err(crate::Error::InvalidEvent),
    }
    let agent = field(payload, "agentId", 256)?;
    let conversation = field(payload, "conversationId", 256)?;
    field(payload, "runId", 256)?;
    let (state, summary) = match payload.get("status").and_then(Value::as_str) {
        Some("start") => (SessionState::Working, "Working"),
        Some("completed") => (SessionState::Done, "Turn finished"),
        Some("aborted") => (SessionState::Done, "Turn stopped"),
        Some("failed") => (SessionState::NeedsAttention, "Turn failed"),
        _ => return Ok(None),
    };
    // The first message's id is also in the session file, which ties this report to its conversation.
    let id = match payload.get("messageId") {
        Some(_) => field(payload, "messageId", 256)?,
        // Validated identities exclude NUL, making this native pair unambiguous.
        None => format!(
            "cline:{:x}",
            Sha256::digest(format!("cline-v1\0{agent}\0{conversation}").as_bytes())
        ),
    };
    Ok(Some(report(
        id,
        "Cline CLI",
        field(payload, "directory", 4096)?,
        (state, summary),
        pane,
        None,
    )))
}

// Additive health-only table; never insert an ambiguous Aider notification into sessions.
pub(crate) const AIDER_HEALTH_SCHEMA: &str = "CREATE TABLE IF NOT EXISTS aider_hook_health (
    id INTEGER PRIMARY KEY CHECK(id=1), callbacks INTEGER NOT NULL CHECK(callbacks BETWEEN 1 AND 9007199254740991),
    updated_at INTEGER NOT NULL);";

pub fn aider_config() -> Value {
    json!({"schemaVersion":1,"agent":"Aider","arguments":["--notifications","--notifications-command","lazysh-agent aider-notification"],"callbackCommand":"lazysh-agent aider-notification","sessionAttribution":"unavailable","lifecycleStates":[],"observedCallback":"input_boundary"})
}

impl crate::Store {
    pub fn record_aider_notification(&mut self, now: chrono::DateTime<chrono::Utc>) -> Result<()> {
        self.connection.execute("INSERT INTO aider_hook_health VALUES(1,1,?1) ON CONFLICT(id) DO UPDATE SET callbacks=MIN(callbacks+1,9007199254740991),updated_at=excluded.updated_at", [now.timestamp_millis()])?;
        Ok(())
    }
    pub fn aider_hook_status(&mut self) -> Result<Value> {
        use rusqlite::OptionalExtension;
        let observation: Option<(i64, i64)> = self
            .connection
            .query_row(
                "SELECT callbacks,updated_at FROM aider_hook_health WHERE id=1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        let (count, updated) = match observation {
            Some((count, stamp)) => (
                count,
                Some(
                    chrono::DateTime::from_timestamp_millis(stamp)
                        .ok_or(crate::Error::InvalidEvent)?
                        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
                ),
            ),
            None => (0, None),
        };
        Ok(
            json!({"schemaVersion":1,"agent":"Aider","observedCallback":"input_boundary","sessionAttribution":"unavailable","lifecycleStates":[],"callbackCount":count,"lastObservedAt":updated}),
        )
    }
}

pub(crate) fn opencode_event(payload: &Value, pane: Option<&str>) -> Result<Option<Event>> {
    let kind = payload.get("type").and_then(Value::as_str).unwrap_or("");
    let (state, summary) = match kind {
        "session.status" => match payload
            .pointer("/properties/status/type")
            .and_then(Value::as_str)
        {
            Some("busy") => (SessionState::Working, "Working"),
            Some("retry") => (SessionState::Working, "Retrying"),
            Some("idle") => (SessionState::Done, "Turn finished"),
            _ => return Ok(None),
        },
        "permission.asked" => (SessionState::NeedsAttention, "Permission requested"),
        "question.asked" => (SessionState::NeedsAttention, "Answer requested"),
        "session.deleted" => (SessionState::Done, "Session ended"),
        "session.error" if payload.pointer("/properties/sessionID").is_some() => {
            (SessionState::NeedsAttention, "Session error")
        }
        _ => return Ok(None),
    };
    let mut event = report(
        field(&payload["properties"], "sessionID", 256)?,
        "OpenCode",
        field(payload, "directory", 4096)?,
        (state, summary),
        pane,
        (state == SessionState::NeedsAttention).then_some(if kind == "question.asked" {
            Waiting::Question
        } else if kind == "permission.asked" {
            Waiting::Approval
        } else {
            Waiting::Unknown
        }),
    );
    event.title = payload
        .pointer("/properties/title")
        .and_then(Value::as_str)
        .and_then(crate::Title::prompt);
    // An unusable ID drops only the identity, never the report.
    event.request_id = payload
        .pointer("/properties/requestID")
        .and_then(Value::as_str)
        .filter(|id| crate::text(id, 128).is_ok())
        .map(Into::into);
    Ok(Some(event))
}
