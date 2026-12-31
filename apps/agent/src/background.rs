//! A turn that ended is not a session that finished: Claude Code keeps background shells, monitors, sub-agents and
//! workflows running after `Stop` (#2956). The hooks cannot say so (none fires when a shell or a monitor ends), so the
//! snapshot reads the agent's own records and overlays `working` on a row the hooks left `done`.
//!
//! Evidence, all written by Claude Code 2.1.326:
//! - the session registry `<config>/sessions/<pid>.json`: `status` is `busy`, `waiting`, `idle` or `shell`, and `shell`
//!   is idle with a background shell or monitor that has not finished. It counts only while its process lives
//!   (`procStart` against the live process), so a killed agent leaves nothing behind;
//! - the last `turn_duration` record of the conversation: `pendingBackgroundAgentCount` and `pendingWorkflowCount`, the
//!   agent's own count of sub-agents and workflows still running when the turn ended.
//!
//! The stored hook state is never rewritten: when the evidence is gone the row is what the hooks said.
use crate::{
    agent_models::config_dir,
    live_agents::LiveAgents,
    rejected_dialog::{claude_config_dir, conversation_in, read_tail},
    Event, SessionState, SessionSummary, Snapshot, Title, Waiting,
};
use chrono::{DateTime, Duration, SecondsFormat, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    ffi::OsString,
    fs,
    io::Read,
    path::{Path, PathBuf},
};

const AGENT: &str = "Claude Code";
const COPILOT: &str = "GitHub Copilot CLI";
/// What the conversation tail must hold to find the last `turn_duration`.
const TAIL: u64 = 256 * 1024;
const MAX_ENTRIES: usize = 512;
const MAX_ENTRY_BYTES: u64 = 16 * 1024;
/// A sub-agent or workflow count older than this is not believed.
const PENDING_BOUND: Duration = Duration::hours(24);
/// Without a registry nothing proves the agent still lives, so a count is believed for a short while only.
const UNPROVEN_BOUND: Duration = Duration::minutes(15);
/// Where no process start time can be compared, a registry status older than this is not believed.
#[cfg(all(unix, not(target_os = "linux")))]
const UNVERIFIED_BOUND: Duration = Duration::hours(12);

/// What a session still runs after its turn ended. A count is positive, zero is omitted, and `shells` (background shell
/// commands and monitors together) is a lower bound: the agent reports that some run, not how many.
#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Background {
    #[serde(default, skip_serializing_if = "is_zero")]
    pub agents: u32,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub workflows: u32,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub shells: u32,
}
fn is_zero(count: &u32) -> bool {
    *count == 0
}
impl Background {
    pub(crate) fn is_open(&self) -> bool {
        self.agents != 0 || self.workflows != 0 || self.shells != 0
    }
}

struct Entry {
    session_id: String,
    status: String,
    status_at: Option<DateTime<Utc>>,
    cwd: Option<String>,
    name: Option<String>,
    interactive: bool,
}

/// The live registry entries, or `None` when the agent keeps no registry here (an older Claude Code, another config
/// directory): then nothing proves a process, and only a recent `turn_duration` is believed.
fn registry(root: &Path) -> Option<Vec<Entry>> {
    let entries = fs::read_dir(root.join("sessions")).ok()?;
    Some(
        entries
            .take(MAX_ENTRIES)
            .flatten()
            .filter_map(|entry| read_entry(&entry.path()))
            .collect(),
    )
}

fn read_entry(path: &Path) -> Option<Entry> {
    let pid: u32 = path
        .file_name()?
        .to_str()?
        .strip_suffix(".json")?
        .parse()
        .ok()?;
    let text = read_small(path)?;
    // The agent rewrites the file in place: a torn read is not an entry.
    let record: Value = serde_json::from_str(&text).ok()?;
    let status_at = record["statusUpdatedAt"]
        .as_i64()
        .and_then(DateTime::from_timestamp_millis);
    if !alive(pid, &record["procStart"], status_at) {
        return None;
    }
    Some(Entry {
        session_id: record["sessionId"].as_str()?.to_owned(),
        status: record["status"].as_str()?.to_owned(),
        status_at,
        cwd: record["cwd"].as_str().map(str::to_owned),
        name: record["name"].as_str().map(str::to_owned),
        interactive: record["kind"] == "interactive",
    })
}

/// The start of one of an agent's own small record files.
fn read_small(path: &Path) -> Option<String> {
    let file = crate::transcript::open_transcript(path).ok()?;
    let mut text = String::new();
    file.take(MAX_ENTRY_BYTES).read_to_string(&mut text).ok()?;
    Some(text)
}

/// Whether the process the file names still runs. On Linux `procStart` is field 22 of `/proc/<pid>/stat`, which tells a
/// recycled pid from the agent.
#[cfg(target_os = "linux")]
fn alive(pid: u32, start: &Value, _status_at: Option<DateTime<Utc>>) -> bool {
    let stat = fs::read_to_string(format!("/proc/{pid}/stat")).unwrap_or_default();
    let Some((_, fields)) = stat.rsplit_once(") ") else {
        return false;
    };
    let mut fields = fields.split_whitespace();
    let state = fields.next();
    let started = fields.nth(18);
    state.is_some_and(|state| !matches!(state, "Z" | "X" | "x"))
        && started.is_some()
        && started
            == match start {
                Value::String(text) => Some(text.as_str()),
                _ => None,
            }
}
#[cfg(all(unix, not(target_os = "linux")))]
fn alive(pid: u32, _start: &Value, status_at: Option<DateTime<Utc>>) -> bool {
    // shortcut: no start time to compare off Linux, so the status must be recent; compare it when a platform's format is known.
    let running = i32::try_from(pid).is_ok_and(|pid| {
        // SAFETY: signal 0 only checks that the process exists.
        unsafe {
            libc::kill(pid, 0) == 0
                || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
        }
    });
    running && status_at.is_some_and(|at| Utc::now() - at < UNVERIFIED_BOUND)
}
#[cfg(not(unix))]
fn alive(_pid: u32, _start: &Value, _status_at: Option<DateTime<Utc>>) -> bool {
    false
}

/// The counts of the last `turn_duration` of a conversation, when it is its newest main-thread record: a later record
/// means a turn runs again and the count says nothing, and an unreadable newest line makes the state unknown.
fn pending(
    root: &Path,
    session_id: &str,
    now: DateTime<Utc>,
    bound: Duration,
) -> Option<Background> {
    let bytes = read_tail(&conversation_in(root, session_id)?, TAIL)?;
    for line in String::from_utf8_lossy(&bytes).lines().rev() {
        let record: Value = serde_json::from_str(line).ok()?;
        if record["isSidechain"] == true {
            continue;
        }
        match (record["type"].as_str(), record["subtype"].as_str()) {
            (Some("system"), Some("turn_duration")) => {
                let at = DateTime::parse_from_rfc3339(record["timestamp"].as_str()?).ok()?;
                let count = |key: &str| {
                    u32::try_from(record[key].as_u64().unwrap_or(0)).unwrap_or(u32::MAX)
                };
                return (now - at.with_timezone(&Utc) < bound).then(|| Background {
                    agents: count("pendingBackgroundAgentCount"),
                    workflows: count("pendingWorkflowCount"),
                    shells: 0,
                });
            }
            (Some("user" | "assistant"), _) => return None,
            _ => {}
        }
    }
    None
}

/// What a session whose turn the hooks last reported ended at `reported` still does.
enum Open {
    Background(Background),
    /// A finished task woke the agent and no hook said so yet.
    Resumed,
}

/// The agent's own records about a session, or `None` when they show nothing open or cannot be confirmed.
fn open_work(
    root: &Path,
    registry: Option<&[Entry]>,
    session_id: &str,
    reported: Option<DateTime<Utc>>,
    now: DateTime<Utc>,
) -> Option<Open> {
    let Some(entries) = registry else {
        return pending(root, session_id, now, UNPROVEN_BOUND)
            .filter(Background::is_open)
            .map(Open::Background);
    };
    let entry = entries
        .iter()
        .filter(|entry| entry.session_id == session_id)
        .max_by_key(|entry| entry.status_at)?;
    match entry.status.as_str() {
        "busy" => {
            matches!((entry.status_at, reported), (Some(at), Some(reported)) if at > reported)
                .then_some(Open::Resumed)
        }
        status @ ("idle" | "shell") => {
            let mut open = pending(root, session_id, now, PENDING_BOUND).unwrap_or_default();
            open.shells = u32::from(status == "shell");
            open.is_open().then_some(Open::Background(open))
        }
        _ => None,
    }
}

/// Overlays `working` on every Claude Code row the hooks left `done` while its agent still has work in the background,
/// or has started a turn no hook reported yet (a finished task wakes the agent, and its hooks come only at the first
/// tool call or `Stop`). A row it cannot confirm keeps the state the hooks gave it.
pub fn annotate(snapshot: &mut Snapshot, now: DateTime<Utc>) {
    let Some(root) = claude_config_dir() else {
        return;
    };
    let registry = registry(&root);
    for row in &mut snapshot.sessions {
        let event = &mut row.event;
        // `Session ended` ended its tasks with it.
        if event.agent != AGENT
            || event.state != SessionState::Done
            || event.summary == "Session ended"
        {
            continue;
        }
        let reported = DateTime::parse_from_rfc3339(&row.updated_at)
            .ok()
            .map(|at| at.with_timezone(&Utc));
        match open_work(&root, registry.as_deref(), &event.session_id, reported, now) {
            Some(Open::Background(background)) => {
                event.state = SessionState::Working;
                event.summary = "Working in the background".into();
                row.background = Some(background);
            }
            Some(Open::Resumed) => {
                event.state = SessionState::Working;
                event.summary = "Turn resumed".into();
            }
            None => {}
        }
    }
}

/// Adds a row for each running session that no hook reported (#2541). The only proof used is what the very process
/// the inventory recognized holds: Claude Code's registry file for it (same PID and `/proc` start time), the Codex
/// rollout it keeps open for writing, or the Copilot CLI session lock it keeps open. Nothing is inferred from a name or
/// a directory, and no pane or input target is attached. `limit` still bounds the rows.
pub fn add_discovered(snapshot: &mut Snapshot, live: &LiveAgents, limit: u8) {
    // shortcut: Linux only, where `/proc` shows the proof; read other platforms' records when they are captured.
    if !cfg!(target_os = "linux") {
        return;
    }
    for process in &live.processes {
        let rows = match process.agent.as_str() {
            AGENT => claude_row(process.pid).into_iter().collect(),
            "Codex" => codex_rows(process.pid),
            COPILOT => copilot_rows(process.pid),
            _ => continue,
        };
        for row in rows {
            if !snapshot.sessions.iter().any(|known| {
                known.event.agent == row.event.agent
                    && known.event.session_id == row.event.session_id
            }) {
                snapshot.sessions.push(row);
            }
        }
    }
    // Stable, so stored rows keep their order.
    snapshot
        .sessions
        .sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    snapshot.sessions.truncate(limit.into());
}

/// The directory the process itself was started with through `variable`. Only that variable is taken from its
/// environment, and it never leaves the companion.
fn own_directory(pid: u32, variable: &str) -> Option<PathBuf> {
    let environment = fs::read(format!("/proc/{pid}/environ")).ok()?;
    environment
        .split(|byte| *byte == 0)
        .find_map(|entry| entry.strip_prefix(variable.as_bytes())?.strip_prefix(b"="))
        .and_then(|value| std::str::from_utf8(value).ok())
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
}

fn claude_row(pid: u32) -> Option<SessionSummary> {
    let root = own_directory(pid, "CLAUDE_CONFIG_DIR").or_else(claude_config_dir)?;
    discovered_row(read_entry(
        &root.join("sessions").join(format!("{pid}.json")),
    )?)
}

/// An interactive session with a known state and project; anything else is left out rather than guessed.
fn discovered_row(entry: Entry) -> Option<SessionSummary> {
    if !entry.interactive {
        return None;
    }
    let (state, waiting) = match entry.status.as_str() {
        "busy" | "shell" => (SessionState::Working, None),
        "idle" => (SessionState::Done, None),
        "waiting" => (SessionState::NeedsAttention, Some(Waiting::Unknown)),
        _ => return None,
    };
    unreported(
        AGENT,
        entry.session_id,
        entry.cwd?,
        state,
        waiting,
        entry.status_at?,
        entry.name.as_deref().and_then(Title::vendor),
    )
}

/// Whether any argument the process was started with is one `excluded` names.
fn started_with(process: &Path, excluded: impl Fn(&[u8]) -> bool) -> bool {
    let command = fs::read(process.join("cmdline")).unwrap_or_default();
    command.split(|byte| *byte == 0).any(excluded)
}

/// The descriptors a process has open, each with what it points at.
fn open_files(process: &Path) -> impl Iterator<Item = (PathBuf, OsString)> {
    fs::read_dir(process.join("fd"))
        .into_iter()
        .flatten()
        .take(MAX_ENTRIES)
        .flatten()
        .filter_map(|entry| Some((fs::read_link(entry.path()).ok()?, entry.file_name())))
}

/// The threads a Codex terminal process has open: it appends each to its rollout through a descriptor it keeps.
fn codex_rows(pid: u32) -> Vec<SessionSummary> {
    let process = PathBuf::from(format!("/proc/{pid}"));
    // shortcut: the app server keeps threads loaded after their terminal closed, so it proves no running session;
    // list its threads when it says which of them have a client.
    if started_with(&process, |a| a == b"app-server") {
        return Vec::new();
    }
    let Some(sessions) = own_directory(pid, "CODEX_HOME")
        .or_else(|| config_dir("CODEX_HOME", ".codex"))
        .and_then(|home| fs::canonicalize(home.join("sessions")).ok())
    else {
        return Vec::new();
    };
    open_files(&process)
        .filter_map(|(path, descriptor)| {
            let name = path.file_name()?.to_str()?;
            if !path.starts_with(&sessions)
                || !name.starts_with("rollout-")
                || !name.ends_with(".jsonl")
            {
                return None;
            }
            let info = process.join("fdinfo").join(descriptor);
            writable(&fs::read_to_string(info).ok()?).then(|| codex_row(&path))?
        })
        .collect()
}

/// The sessions a Copilot CLI terminal process has open: it holds `inuse.<pid>.hold` in the directory of each.
fn copilot_rows(pid: u32) -> Vec<SessionSummary> {
    let process = PathBuf::from(format!("/proc/{pid}"));
    // A prompt run or a server for an editor or the SDK is not a session in a terminal.
    if started_with(&process, |a| {
        matches!(
            a,
            b"-p" | b"--prompt" | b"--acp" | b"--headless" | b"--server"
        ) || a.starts_with(b"--prompt=")
    }) {
        return Vec::new();
    }
    let Some(sessions) = own_directory(pid, "COPILOT_HOME")
        .or_else(|| config_dir("COPILOT_HOME", ".copilot"))
        .and_then(|home| fs::canonicalize(home.join("session-state")).ok())
    else {
        return Vec::new();
    };
    let hold = format!("inuse.{pid}.hold");
    open_files(&process)
        .filter_map(|(path, _)| {
            let session = path.parent()?;
            (path.file_name()? == hold.as_str() && session.parent()? == sessions)
                .then(|| copilot_row(session))?
        })
        .collect()
}

fn copilot_row(session: &Path) -> Option<SessionSummary> {
    let workspace = session.join("workspace.yaml");
    let text = read_small(&workspace)?;
    if yaml_value(&text, "last_client_name")? != "github/cli" {
        return None;
    }
    let project = yaml_value(&text, "cwd").filter(|cwd| Path::new(cwd).is_absolute())?;
    // Written from the first prompt on.
    let events = session.join("events.jsonl");
    let (newest, (state, waiting)) = if events.exists() {
        (events.as_path(), tail_state(&events, copilot_state)?)
    } else {
        (workspace.as_path(), (SessionState::Done, None))
    };
    unreported(
        COPILOT,
        session.file_name()?.to_str()?.to_owned(),
        project,
        state,
        waiting,
        fs::metadata(newest).ok()?.modified().ok()?.into(),
        yaml_value(&text, "name").as_deref().and_then(Title::vendor),
    )
}

/// A one-line string of Copilot's `workspace.yaml`, which quotes it only when YAML needs it.
fn yaml_value(text: &str, key: &str) -> Option<String> {
    let value = text
        .lines()
        .find_map(|line| line.strip_prefix(key)?.strip_prefix(": "))?;
    if let Some(quoted) = value.strip_prefix('\'') {
        return Some(quoted.strip_suffix('\'')?.replace("''", "'"));
    }
    match value.chars().next()? {
        '"' => serde_json::from_str(value).ok(),
        '|' | '>' => None,
        _ => Some(value.to_owned()),
    }
}

type State = (SessionState, Option<Waiting>);

/// The state one Copilot event leaves its session in, when it says.
fn copilot_state(record: &Value) -> Option<State> {
    let working = (SessionState::Working, None);
    let waits = |waiting| (SessionState::NeedsAttention, Some(waiting));
    match record["type"].as_str()? {
        "permission.requested" => Some(waits(Waiting::Approval)),
        "permission.completed" => Some(working),
        // Otherwise a sub-agent's records say nothing about the session's turn.
        _ if !record["agentId"].is_null() => None,
        "tool.execution_start" if record["data"]["toolName"] == "ask_user" => {
            Some(waits(Waiting::Question))
        }
        "user.message"
        | "assistant.turn_start"
        | "tool.execution_start"
        | "tool.execution_complete" => Some(working),
        "assistant.turn_end" | "abort" | "session.shutdown" => Some((SessionState::Done, None)),
        _ => None,
    }
}

/// The newest state `of` reads in the tail of a session file. With none there the session is idle, unless the file is
/// longer than the tail: only a running turn writes that much after its start.
fn tail_state(path: &Path, of: impl Fn(&Value) -> Option<State>) -> Option<State> {
    let bytes = read_tail(path, TAIL)?;
    let unsaid = if bytes.len() as u64 == TAIL {
        SessionState::Working
    } else {
        SessionState::Done
    };
    Some(
        String::from_utf8_lossy(&bytes)
            .lines()
            .rev()
            .filter_map(|line| serde_json::from_str(line).ok())
            .find_map(|record| of(&record))
            .unwrap_or((unsaid, None)),
    )
}

/// Whether a `/proc/<pid>/fdinfo` entry is of a descriptor opened for writing; its `flags` are octal.
fn writable(info: &str) -> bool {
    info.lines()
        .find_map(|line| line.strip_prefix("flags:"))
        .and_then(|flags| u32::from_str_radix(flags.trim(), 8).ok())
        .is_some_and(|flags| flags & 3 != 0)
}

/// A thread a person started in the terminal; sub-agents, `codex exec` and editor threads are left out.
fn codex_row(path: &Path) -> Option<SessionSummary> {
    let meta = crate::transcript::codex_session_meta(path)?;
    if meta["source"] != "cli" {
        return None;
    }
    // A rollout records no approval prompt, so a session waiting on one reads as working.
    let (state, _) = tail_state(path, |record| {
        if record["type"] != "event_msg" {
            return None;
        }
        match record["payload"]["type"].as_str()? {
            "task_started" | "turn_started" => Some((SessionState::Working, None)),
            "task_complete" | "turn_complete" | "turn_aborted" => Some((SessionState::Done, None)),
            _ => None,
        }
    })?;
    unreported(
        "Codex",
        meta["id"].as_str()?.to_owned(),
        meta["cwd"].as_str()?.to_owned(),
        state,
        None,
        fs::metadata(path).ok()?.modified().ok()?.into(),
        None,
    )
}

fn unreported(
    agent: &str,
    session_id: String,
    project: String,
    state: SessionState,
    waiting: Option<Waiting>,
    updated_at: DateTime<Utc>,
    title: Option<Title>,
) -> Option<SessionSummary> {
    crate::text(&project, 1024).ok()?;
    crate::reported_history::validate_session_id(&session_id).ok()?;
    let updated_at = updated_at.to_rfc3339_opts(SecondsFormat::Micros, true);
    Some(SessionSummary {
        event: Event {
            session_id,
            agent: agent.into(),
            project,
            state,
            summary: "Running; not reported by hooks".into(),
            pane_id: None,
            request_id: None,
            pane_server: None,
            pane_server_instance: None,
            pane_tty: None,
            waiting,
            title,
            model: None,
            process: None,
            child_id: None,
        },
        waiting_since: waiting.map(|_| updated_at.clone()),
        updated_at,
        event_count: 1,
        background: None,
        live_process: Some(true),
        process_gone: None,
    })
}

/// Whether a Claude Code session whose turn the hooks reported ended at `reported` still has background work or a turn
/// the hooks have not reported: its `done` push is not true yet, so the relay holds it. `root` is Claude Code's
/// configuration directory.
pub fn holds_done(
    root: &Path,
    session_id: &str,
    reported: DateTime<Utc>,
    now: DateTime<Utc>,
) -> bool {
    open_work(
        root,
        registry(root).as_deref(),
        session_id,
        Some(reported),
        now,
    )
    .is_some()
}
