use crate::{
    notification_policy::{self, Admission, Environment, Reason},
    Error, Result, Store, MAX_INPUT,
};
use chrono::{SecondsFormat, Utc};
use clap::ValueEnum;
use rusqlite::{params, OptionalExtension, TransactionBehavior};
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions, TryLockError},
    io::Read,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

const MAX_TOOL_INPUT: usize = 16 * 1024;
const MAX_RESULTS: u16 = 500;
/// Unix time in milliseconds inside SQLite, on any SQLite version.
const NOW_MILLIS: &str = "CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)";
const MAX_PENDING: i64 = 32;
const MAX_OPTIONS: usize = 8;
const MAX_MESSAGE: usize = 500;
const DESTINATIONS: [&str; 4] = [
    "session",
    "localSettings",
    "projectSettings",
    "userSettings",
];
/// `bypassPermissions` is never offered from a phone.
const MODES: [&str; 5] = ["default", "auto", "acceptEdits", "dontAsk", "plan"];

#[derive(Clone, Copy, PartialEq, ValueEnum)]
pub enum ApprovalAgent {
    Claude,
    Codex,
    Copilot,
}
impl ApprovalAgent {
    fn name(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::Copilot => "copilot",
        }
    }
    fn lifecycle(self) -> crate::Agent {
        match self {
            Self::Claude => crate::Agent::Claude,
            Self::Codex => crate::Agent::Codex,
            Self::Copilot => crate::Agent::Copilot,
        }
    }
    /// Copilot's native hook payload is camelCase and names its event in `hookName`; Claude's and Codex's are
    /// snake_case with `hook_event_name`.
    fn keys(self) -> HookKeys {
        match self {
            Self::Copilot => HookKeys {
                event: ("hookName", "permissionRequest"),
                session: "sessionId",
                tool: "toolName",
                input: "toolInput",
            },
            _ => HookKeys {
                event: ("hook_event_name", "PermissionRequest"),
                session: "session_id",
                tool: "tool_name",
                input: "tool_input",
            },
        }
    }
    /// A stored name; a row written before `agent` existed is Claude's.
    fn stored(name: Option<&str>) -> Option<Self> {
        Self::value_variants()
            .iter()
            .copied()
            .find(|agent| agent.name() == name.unwrap_or("claude"))
    }
}
struct HookKeys {
    event: (&'static str, &'static str),
    session: &'static str,
    tool: &'static str,
    input: &'static str,
}
#[derive(Clone, Copy, ValueEnum)]
pub enum Decision {
    Allow,
    Deny,
}
impl Decision {
    fn value(self) -> &'static str {
        match self {
            Self::Allow => "allow",
            Self::Deny => "deny",
        }
    }
}
/// What a resolver answers: allow (optionally with one of the request's own `options`) or deny (optionally with a
/// message the agent reads). The option is an index, never a client-supplied permission update.
#[derive(Clone, Copy)]
pub struct Answer<'a> {
    pub decision: Decision,
    pub option: Option<u8>,
    pub message: Option<&'a str>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    pub id: String,
    pub expected_hash: String,
    pub agent: &'static str,
    pub session_id: String,
    pub project: String,
    pub pane_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pane_server: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pane_server_instance: Option<String>,
    pub tool_name: String,
    pub tool_input: Value,
    /// The permission updates Claude suggested ("allow and remember"), validated and rebuilt field by field.
    /// Part of the request hash; absent when Claude suggested none.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub options: Vec<Value>,
    /// The `CLAUDE_CONFIG_DIR` or `CODEX_HOME` the hook's agent signs in from. Part of the request hash; a listing
    /// replaces it with the account usage entry that reads it, so the path never leaves the host.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub account_dir: Option<String>,
    pub created_at: String,
    pub expires_at: String,
}

struct ApprovalStore {
    store: Store,
    directory: PathBuf,
}
impl ApprovalStore {
    fn open(directory: &Path) -> Result<Self> {
        let directory = directory.join("approvals");
        let mut store = Store::open(&directory)?;
        store
            .connection
            .set_limit(rusqlite::limits::Limit::SQLITE_LIMIT_LENGTH, 64 * 1024)?;
        store.connection.execute_batch(
            "PRAGMA secure_delete=ON;
            CREATE TABLE IF NOT EXISTS approvals (
                id TEXT PRIMARY KEY, hash TEXT NOT NULL, session_id TEXT NOT NULL,
                project TEXT NOT NULL, pane_id TEXT, tool_name TEXT NOT NULL,
                tool_input TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL,
                decision TEXT CHECK(decision IN ('allow','deny')),
                options TEXT, option INTEGER, message TEXT, agent TEXT);",
        )?;
        // One immediate transaction, so a hook and a list opening the old store together add each column once.
        let transaction = store
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        for column in [
            "options TEXT",
            "option INTEGER",
            "message TEXT",
            "agent TEXT",
            "pane_server TEXT",
            "pane_server_instance TEXT",
            "account_dir TEXT",
        ] {
            let name = column.split(' ').next().unwrap_or_default();
            let present: i64 = transaction.query_row(
                "SELECT COUNT(*) FROM pragma_table_info('approvals') WHERE name=?1",
                [name],
                |row| row.get(0),
            )?;
            if present == 0 {
                transaction.execute_batch(&format!("ALTER TABLE approvals ADD COLUMN {column}"))?;
            }
        }
        transaction.commit()?;
        // Every way a request ends deletes its row (answer consumed, deadline, ended hook), so the result is recorded
        // there, without the tool input or a deny message. It names columns the migration above adds.
        store.connection.execute_batch(&format!(
            "CREATE TABLE IF NOT EXISTS approval_results (
                id TEXT NOT NULL, hash TEXT NOT NULL, agent TEXT NOT NULL, session_id TEXT NOT NULL,
                project TEXT NOT NULL, pane_id TEXT, tool_name TEXT NOT NULL, result TEXT NOT NULL,
                ended INTEGER NOT NULL);
            CREATE TRIGGER IF NOT EXISTS approval_result AFTER DELETE ON approvals BEGIN
                INSERT INTO approval_results VALUES (OLD.id, OLD.hash, COALESCE(OLD.agent,'claude'),
                    OLD.session_id, OLD.project, OLD.pane_id, OLD.tool_name,
                    COALESCE(OLD.decision, CASE WHEN OLD.expires <= {NOW_MILLIS} THEN 'expired' ELSE 'withdrawn' END),
                    {NOW_MILLIS});
                DELETE FROM approval_results WHERE rowid <= last_insert_rowid() - {MAX_RESULTS};
            END;"
        ))?;
        Ok(Self { store, directory })
    }
    fn lease_path(&self, id: &str) -> PathBuf {
        self.directory.join(format!("{id}.lease"))
    }
    fn clean(&mut self) -> Result<()> {
        let now = Utc::now().timestamp_millis();
        let ids: Vec<(String, i64)> = self
            .store
            .connection
            .prepare("SELECT id,expires FROM approvals LIMIT 64")?
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect::<std::result::Result<_, _>>()?;
        for (id, expires) in ids {
            if !valid_id(&id) {
                return Err(Error::InvalidEvent);
            }
            if expires <= now || !waiting(&self.lease_path(&id))? {
                self.store
                    .connection
                    .execute("DELETE FROM approvals WHERE id=?1", [&id])?;
                let _ = fs::remove_file(self.lease_path(&id));
            }
        }
        Ok(())
    }
}

fn valid_id(id: &str) -> bool {
    uuid::Uuid::parse_str(id).is_ok_and(|parsed| parsed.to_string() == id)
}
fn request_hash(request: &Request) -> Result<String> {
    let mut immutable = request.clone();
    immutable.expected_hash.clear();
    Ok(format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(&immutable).map_err(|_| Error::InvalidEvent)?)
    ))
}
fn lease_options(create: bool) -> OpenOptions {
    let mut options = OpenOptions::new();
    options.read(true).write(true).create_new(create);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600).custom_flags(libc::O_NOFOLLOW);
    }
    options
}
fn waiting(path: &Path) -> Result<bool> {
    let file = match lease_options(false).open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(error.into()),
    };
    if !file.metadata()?.is_file() {
        return Err(Error::InvalidEvent);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if file.metadata()?.nlink() != 1 {
            return Err(Error::InvalidEvent);
        }
    }
    match file.try_lock() {
        Ok(()) => Ok(false),
        Err(TryLockError::WouldBlock) => Ok(true),
        Err(TryLockError::Error(error)) => Err(error.into()),
    }
}
fn string(payload: &Value, key: &str, max: usize) -> Result<String> {
    let value = payload
        .get(key)
        .and_then(Value::as_str)
        .ok_or(Error::InvalidEvent)?;
    crate::text(value, max)?;
    Ok(value.into())
}
fn rule(value: &Value) -> Option<Value> {
    let name = value.get("toolName")?.as_str()?;
    crate::text(name, 256).ok()?;
    match value.get("ruleContent") {
        None | Some(Value::Null) => Some(json!({"toolName":name})),
        Some(content) => {
            let content = content.as_str()?;
            crate::text(content, 2048).ok()?;
            Some(json!({"toolName":name,"ruleContent":content}))
        }
    }
}
/// One of Claude's `permission_suggestions`, rebuilt from fields we understand. Rules that allow, a mode other than
/// bypass and added directories are offered; anything else (deny and ask rules, removals, unknown types) is dropped.
fn suggestion(entry: &Value) -> Option<Value> {
    let destination = entry.get("destination")?.as_str()?;
    if !DESTINATIONS.contains(&destination) {
        return None;
    }
    match entry.get("type")?.as_str()? {
        "addRules" if entry.get("behavior")?.as_str()? == "allow" => {
            let rules: Vec<Value> = entry
                .get("rules")?
                .as_array()?
                .iter()
                .map(rule)
                .collect::<Option<_>>()?;
            (1..=MAX_OPTIONS).contains(&rules.len()).then(|| json!({"type":"addRules","rules":rules,"behavior":"allow","destination":destination}))
        }
        "setMode" => {
            let mode = entry.get("mode")?.as_str()?;
            MODES
                .contains(&mode)
                .then(|| json!({"type":"setMode","mode":mode,"destination":destination}))
        }
        "addDirectories" => {
            let directories: Vec<&str> = entry
                .get("directories")?
                .as_array()?
                .iter()
                .map(Value::as_str)
                .collect::<Option<_>>()?;
            (1..=MAX_OPTIONS).contains(&directories.len())
                .then(|| directories.iter().all(|path| crate::text(path, 4096).is_ok()))
                .filter(|valid| *valid)
                .map(|_| json!({"type":"addDirectories","directories":directories,"destination":destination}))
        }
        _ => None,
    }
}
fn hook_request(
    input: impl Read,
    agent: ApprovalAgent,
    pane: Option<&str>,
    timeout: u16,
) -> Result<Request> {
    if !(1..=600).contains(&timeout) {
        return Err(Error::InvalidArgument);
    }
    let payload = crate::read_bounded_json(input, MAX_INPUT)?;
    let keys = agent.keys();
    if payload.get(keys.event.0).and_then(Value::as_str) != Some(keys.event.1) {
        return Err(Error::InvalidEvent);
    }
    let session_id = string(&payload, keys.session, 256)?;
    let project = string(&payload, "cwd", 4096)?;
    let tool_name = string(&payload, keys.tool, 256)?;
    let tool_input = payload
        .get(keys.input)
        .filter(|value| value.is_object())
        .ok_or(Error::InvalidEvent)?
        .clone();
    // Only Claude suggests permission updates; Codex refuses a decision that carries one and Copilot takes none.
    let options = payload
        .get("permission_suggestions")
        .and_then(Value::as_array)
        .filter(|_| agent == ApprovalAgent::Claude)
        .map(|entries| {
            entries
                .iter()
                .filter_map(suggestion)
                .take(MAX_OPTIONS)
                .collect()
        })
        .unwrap_or_default();
    let pane_id = pane.map(str::to_owned);
    if pane_id
        .as_deref()
        .is_some_and(|pane| !lazysh_common::valid_pane_identity(pane))
    {
        return Err(Error::InvalidEvent);
    }
    new_request(
        agent.name(),
        session_id,
        project,
        pane_id,
        tool_name,
        tool_input,
        options,
        timeout,
    )
}
#[allow(clippy::too_many_arguments)]
fn new_request(
    agent: &'static str,
    session_id: String,
    project: String,
    pane_id: Option<String>,
    tool_name: String,
    tool_input: Value,
    options: Vec<Value>,
    timeout: u16,
) -> Result<Request> {
    if serde_json::to_vec(&tool_input)
        .map_err(|_| Error::InvalidEvent)?
        .len()
        > MAX_TOOL_INPUT
    {
        return Err(Error::InvalidEvent);
    }
    let now = Utc::now();
    let mut request = Request {
        id: uuid::Uuid::new_v4().to_string(),
        expected_hash: String::new(),
        agent,
        session_id,
        project,
        pane_id,
        pane_server: None,
        pane_server_instance: None,
        tool_name,
        tool_input,
        options,
        account_dir: None,
        created_at: now.to_rfc3339_opts(SecondsFormat::Millis, true),
        expires_at: (now + chrono::Duration::seconds(i64::from(timeout)))
            .to_rfc3339_opts(SecondsFormat::Millis, true),
    };
    request.expected_hash = request_hash(&request)?;
    Ok(request)
}

/// The agent name of a request Cline's hub holds; it has no hook, so it is not an [`ApprovalAgent`].
const CLINE: &str = "cline";
/// A listed request for one tool call Cline's hub is asking about. It lasts while the returned [`Pending`] does.
pub(crate) fn hold_cline(
    directory: &Path,
    session_id: String,
    project: String,
    tool_name: String,
    tool_input: Value,
    timeout: u16,
) -> Result<(Pending, Request)> {
    crate::text(&session_id, 256)?;
    crate::text(&project, 4096)?;
    crate::text(&tool_name, 256)?;
    if !tool_input.is_object() {
        return Err(Error::InvalidEvent);
    }
    let request = new_request(
        CLINE,
        session_id,
        project,
        None,
        tool_name,
        tool_input,
        Vec::new(),
        timeout,
    )?;
    Ok((hold(directory, &request)?, request))
}

pub(crate) struct Pending {
    store: ApprovalStore,
    id: String,
    lease: Option<File>,
}
impl Drop for Pending {
    fn drop(&mut self) {
        let _ = self
            .store
            .store
            .connection
            .execute("DELETE FROM approvals WHERE id=?1", [&self.id]);
        self.lease.take();
        let _ = fs::remove_file(self.store.lease_path(&self.id));
    }
}

fn hold(directory: &Path, request: &Request) -> Result<Pending> {
    let mut store = ApprovalStore::open(directory)?;
    store.clean()?;
    let lease = lease_options(true).open(store.lease_path(&request.id))?;
    let mut pending = Pending {
        store,
        id: request.id.clone(),
        lease: Some(lease),
    };
    pending
        .lease
        .as_ref()
        .ok_or(Error::InvalidEvent)?
        .try_lock()
        .map_err(|_| Error::InvalidEvent)?;
    let transaction = pending
        .store
        .store
        .connection
        .transaction_with_behavior(TransactionBehavior::Immediate)?;
    let count: i64 =
        transaction.query_row("SELECT COUNT(*) FROM approvals", [], |row| row.get(0))?;
    if count >= MAX_PENDING {
        return Err(Error::InvalidEvent);
    }
    let created = chrono::DateTime::parse_from_rfc3339(&request.created_at)
        .map_err(|_| Error::InvalidEvent)?
        .timestamp_millis();
    let expires = chrono::DateTime::parse_from_rfc3339(&request.expires_at)
        .map_err(|_| Error::InvalidEvent)?
        .timestamp_millis();
    transaction.execute(
        "INSERT INTO approvals(id,hash,session_id,project,pane_id,tool_name,tool_input,created,expires,options,agent,pane_server,pane_server_instance,account_dir) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14)",
        params![
            request.id,
            request.expected_hash,
            request.session_id,
            request.project,
            request.pane_id,
            request.tool_name,
            serde_json::to_string(&request.tool_input).map_err(|_| Error::InvalidEvent)?,
            created,
            expires,
            (!request.options.is_empty())
                .then(|| serde_json::to_string(&request.options))
                .transpose()
                .map_err(|_| Error::InvalidEvent)?,
            request.agent,
            request.pane_server,
            request.pane_server_instance,
            request.account_dir
        ],
    )?;
    transaction.commit()?;
    Ok(pending)
}

/// A request's `decision`, `option` and `message` columns.
type Stored = (Option<String>, Option<i64>, Option<String>);
impl Pending {
    /// The answer columns of the request, or `None` when it is gone, changed or past its expiry.
    pub(crate) fn stored(&self, request: &Request) -> Result<Option<Stored>> {
        Ok(self
            .store
            .store
            .connection
            .query_row(
                "SELECT decision,option,message FROM approvals WHERE id=?1 AND hash=?2 AND expires>?3",
                params![
                    request.id,
                    request.expected_hash,
                    Utc::now().timestamp_millis()
                ],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()?)
    }
}

/// The board report for a session held by this hook. Copilot's lifecycle adapter ignores `permissionRequest` on
/// purpose (it fires before Copilot's own rules, so it proves no prompt), but this hook does hold the tool call until
/// someone answers or the deadline passes, so the session really is waiting.
fn waiting_event(request: &Request, agent: ApprovalAgent) -> Result<Option<crate::Event>> {
    // The board names the panes its lifecycle hooks name (tmux, Zellij), so a Herdr pane stays out of its rows.
    let board_pane = request
        .pane_id
        .as_deref()
        .filter(|pane| !pane.starts_with("herdr:"));
    if agent != ApprovalAgent::Copilot {
        let payload = json!({"session_id":request.session_id,"cwd":request.project,"hook_event_name":"PermissionRequest","tool_name":request.tool_name});
        return crate::normalize(&payload, agent.lifecycle(), board_pane);
    }
    Ok(Some(crate::Event {
        request_id: None,
        session_id: request.session_id.clone(),
        agent: "GitHub Copilot CLI".into(),
        project: request.project.clone(),
        state: crate::SessionState::NeedsAttention,
        summary: request.tool_name.clone(),
        pane_id: board_pane.map(str::to_owned),
        pane_server: None,
        pane_server_instance: None,
        pane_tty: None,
        title: None,
        model: None,
        waiting: Some(crate::Waiting::for_tool(Some(&request.tool_name))),
        process: None,
        child_id: None,
    }))
}

/// Waits for the user's decision on one permission request, or `None` when the hook gives no decision: Codex and Copilot
/// then ask in their own terminal prompt. When the notification policy says another agent started this one, its prompt
/// is not the user's: the event is recorded without a relay notification, no approval is taken and nothing is returned,
/// so the agent decides on its own.
pub fn request(
    directory: &Path,
    input: impl Read,
    agent: ApprovalAgent,
    pane: Option<&str>,
    timeout: u16,
    environment: &dyn Environment,
) -> Result<Option<Value>> {
    let mut request = hook_request(input, agent, pane, timeout)?;
    request.account_dir = crate::approval_account::directory(agent);
    if pane == std::env::var("TMUX_PANE").ok().as_deref()
        && pane.is_some_and(crate::pane_server::valid_pane)
    {
        if let (Some(server), Some(instance)) =
            (crate::pane_server(), crate::pane_server_instance())
        {
            if server.starts_with("tmux:")
                && crate::pane_server::valid(&server)
                && lazysh_common::valid_sha256(&instance)
            {
                request.pane_server = Some(server);
                request.pane_server_instance = Some(instance);
            }
        }
    }
    request.expected_hash = request_hash(&request)?;
    let admission = notification_policy::admission(directory, agent.lifecycle(), environment);
    if admission == Admission::Skip(Reason::NestedAgent) {
        record(directory, &request, agent, pane, admission)?;
        return Ok(None);
    }
    let pending = hold(directory, &request)?;
    record(directory, &request, agent, pane, admission)?;
    let _ = crate::relay::ensure_sender(directory, false);
    let deadline = Instant::now() + Duration::from_secs(u64::from(timeout));
    let answer = loop {
        if Instant::now() >= deadline {
            break None;
        }
        match pending.stored(&request)? {
            Some((Some(decision), option, message)) => break Some((decision, option, message)),
            None => break None,
            Some(_) => std::thread::sleep(Duration::from_millis(100)),
        }
    };
    let decision = match answer {
        Some((decision, option, _)) if decision == "allow" => {
            // The index was bounds-checked against these same options when it was resolved.
            let update = option
                .and_then(|index| usize::try_from(index).ok())
                .and_then(|index| request.options.get(index));
            match update {
                Some(update) => json!({"behavior":"allow","updatedPermissions":[update]}),
                None => json!({"behavior":"allow"}),
            }
        }
        Some((_, _, Some(message))) => json!({"behavior":"deny","message":message}),
        // Codex and Copilot run their terminal prompt only after the hook returns, so an expired request must not hide
        // it behind a denial.
        None if agent != ApprovalAgent::Claude => return Ok(None),
        _ => json!({"behavior":"deny","message":"Permission denied or expired in lazysh."}),
    };
    // Copilot reads the decision at the top level of the output; Claude Code and Codex nest it.
    Ok(Some(if agent == ApprovalAgent::Copilot {
        decision
    } else {
        json!({"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":decision}})
    }))
}
fn record(
    directory: &Path,
    request: &Request,
    agent: ApprovalAgent,
    pane: Option<&str>,
    admission: Admission,
) -> Result<()> {
    if let Some(mut event) = waiting_event(request, agent)? {
        // The pane is the environment's own, so is its server; ingesting none would clear the label an earlier report recorded.
        event.process = crate::live_agents::hook_process(&event.agent);
        event.pane_server = crate::pane_server().filter(|_| event.pane_id.as_deref() == pane);
        event.pane_server_instance = event
            .pane_server
            .as_ref()
            .and_then(|_| crate::pane_server_instance());
        Store::open(directory)?.ingest_with_reported_history(
            Some(&event),
            None,
            Utc::now(),
            admission,
        )?;
    }
    Ok(())
}

/// A stored Unix millisecond column as the RFC 3339 text the client reads.
fn timestamp(row: &rusqlite::Row, column: usize) -> rusqlite::Result<String> {
    Ok(chrono::DateTime::from_timestamp_millis(row.get(column)?)
        .ok_or(rusqlite::Error::InvalidQuery)?
        .to_rfc3339_opts(SecondsFormat::Millis, true))
}

/// The store a bounded listing reads, with ended requests already removed.
fn readable(directory: &Path, limit: u16, maximum: u16) -> Result<ApprovalStore> {
    if !(1..=maximum).contains(&limit) {
        return Err(Error::InvalidArgument);
    }
    let mut store = ApprovalStore::open(directory)?;
    store.clean()?;
    Ok(store)
}

pub fn list(directory: &Path, limit: u8) -> Result<Value> {
    let store = readable(directory, u16::from(limit), 20)?;
    let mut statement = store.store.connection.prepare("SELECT id,hash,session_id,project,pane_id,tool_name,tool_input,created,expires,options,agent,pane_server,pane_server_instance,account_dir FROM approvals WHERE decision IS NULL AND expires>?1 ORDER BY created,id LIMIT ?2")?;
    let rows = statement.query_map(params![Utc::now().timestamp_millis(), limit], |row| {
        let tool_input: String = row.get(6)?;
        let options: Option<String> = row.get(9)?;
        let agent: Option<String> = row.get(10)?;
        let request = Request {
            id: row.get(0)?,
            expected_hash: row.get(1)?,
            agent: match agent.as_deref() {
                Some(CLINE) => CLINE,
                other => ApprovalAgent::stored(other)
                    .ok_or(rusqlite::Error::InvalidQuery)?
                    .name(),
            },
            session_id: row.get(2)?,
            project: row.get(3)?,
            pane_id: row.get(4)?,
            pane_server: row.get(11)?,
            pane_server_instance: row.get(12)?,
            tool_name: row.get(5)?,
            tool_input: serde_json::from_str(&tool_input)
                .map_err(|_| rusqlite::Error::InvalidQuery)?,
            options: options
                .map(|options| serde_json::from_str(&options))
                .transpose()
                .map_err(|_| rusqlite::Error::InvalidQuery)?
                .unwrap_or_default(),
            account_dir: row.get(13)?,
            created_at: timestamp(row, 7)?,
            expires_at: timestamp(row, 8)?,
        };
        if request.pane_server.is_some() != request.pane_server_instance.is_some()
            || request.pane_server.as_deref().is_some_and(|server| {
                !server.starts_with("tmux:") || !crate::pane_server::valid(server)
            })
            || request
                .pane_server_instance
                .as_deref()
                .is_some_and(|instance| {
                    !lazysh_common::valid_sha256(instance)
                        || request
                            .pane_id
                            .as_deref()
                            .is_none_or(|pane| !crate::pane_server::valid_pane(pane))
                })
            || request_hash(&request).map_err(|_| rusqlite::Error::InvalidQuery)?
                != request.expected_hash
        {
            return Err(rusqlite::Error::InvalidQuery);
        }
        Ok(request)
    })?;
    let requests: Vec<Request> = rows.collect::<std::result::Result<_, _>>()?;
    let mut requests = serde_json::to_value(requests).map_err(|_| Error::InvalidEvent)?;
    // An empty `options` is still listed: it tells the client this companion also takes `--message`.
    for request in requests.as_array_mut().into_iter().flatten() {
        request["options"] = request.get("options").cloned().unwrap_or_else(|| json!([]));
        crate::approval_account::publish(request);
    }
    Ok(json!({"schemaVersion":1,"requests":requests}))
}

/// An answer that reached an agent without a waiting hook, so no deleted row records it.
pub(crate) struct Ended<'a> {
    pub id: &'a str,
    pub hash: &'a str,
    pub agent: &'a str,
    pub session_id: &'a str,
    pub project: &'a str,
    pub pane_id: Option<&'a str>,
    pub tool_name: &'a str,
    pub result: &'a str,
}

pub(crate) fn record_result(directory: &Path, ended: &Ended) -> Result<()> {
    let connection = ApprovalStore::open(directory)?.store.connection;
    connection.execute(
        &format!("INSERT INTO approval_results VALUES (?1,?2,?3,?4,?5,?6,?7,?8,{NOW_MILLIS})"),
        params![
            ended.id,
            ended.hash,
            ended.agent,
            ended.session_id,
            ended.project,
            ended.pane_id,
            ended.tool_name,
            ended.result
        ],
    )?;
    connection.execute(
        "DELETE FROM approval_results WHERE rowid <= last_insert_rowid() - ?1",
        [MAX_RESULTS],
    )?;
    Ok(())
}

/// The project the hooks reported for a session, empty when no report names it.
pub(crate) fn project_of(state: &Path, agent: &str, session_id: &str) -> Result<String> {
    Ok(Store::open(state)?
        .snapshot(100, Utc::now())?
        .sessions
        .into_iter()
        .find(|row| row.event.agent == agent && row.event.session_id == session_id)
        .map(|row| row.event.project)
        .unwrap_or_default())
}

/// Records an approval dialog the client answered by typing into its pane, which neither a hook nor a service saw.
/// `hash` names the prompt the client read; its text is never sent.
pub fn record_dialog(
    directory: &Path,
    agent: &str,
    session_id: &str,
    pane_id: Option<&str>,
    hash: &str,
    decision: Decision,
) -> Result<Value> {
    let reported = match agent {
        "claude" => "Claude Code",
        "codex" => "Codex",
        "opencode" => "OpenCode",
        _ => return Err(Error::InvalidArgument),
    };
    crate::text(session_id, 256)?;
    if hash.len() != 64
        || !hash.bytes().all(|c| c.is_ascii_hexdigit())
        || pane_id.is_some_and(|pane| !lazysh_common::valid_pane_identity(pane))
    {
        return Err(Error::InvalidArgument);
    }
    record_result(
        directory,
        &Ended {
            id: &uuid::Uuid::new_v4().to_string(),
            hash: &hash.to_ascii_lowercase(),
            agent,
            session_id,
            project: &project_of(directory, reported, session_id)?,
            pane_id,
            tool_name: "dialog",
            result: decision.value(),
        },
    )?;
    Ok(json!({"schemaVersion":1,"recorded":true}))
}

/// How the latest requests of this host ended, newest first: `allow` or `deny` (an accepted answer, which does not prove
/// the tool ran), `answer` (an accepted OpenCode question), `expired`, or `withdrawn` (the hook ended unanswered).
pub fn history(directory: &Path, limit: u16) -> Result<Value> {
    let store = readable(directory, limit, MAX_RESULTS)?;
    let mut statement = store.store.connection.prepare("SELECT id,hash,agent,session_id,project,pane_id,tool_name,result,ended FROM approval_results ORDER BY rowid DESC LIMIT ?1")?;
    let results = statement
        .query_map([limit], |row| {
            Ok(json!({
                "id": row.get::<_, String>(0)?,
                "expectedHash": row.get::<_, String>(1)?,
                "agent": row.get::<_, String>(2)?,
                "sessionId": row.get::<_, String>(3)?,
                "project": row.get::<_, String>(4)?,
                "paneId": row.get::<_, Option<String>>(5)?,
                "toolName": row.get::<_, String>(6)?,
                "result": row.get::<_, String>(7)?,
                "endedAt": timestamp(row, 8)?,
            }))
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Ok(json!({"schemaVersion":1,"results":results}))
}

pub fn resolve(
    directory: &Path,
    id: &str,
    hash: &str,
    session_id: &str,
    pane_id: Option<&str>,
    answer: Answer,
) -> Result<Value> {
    if !valid_id(id) || hash.len() != 64 || !hash.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err(Error::InvalidArgument);
    }
    crate::text(session_id, 256)?;
    if pane_id.is_some_and(|pane| !lazysh_common::valid_pane_identity(pane)) {
        return Err(Error::InvalidArgument);
    }
    // An option belongs to an allow and a message to a deny; neither is ever both.
    let allow = matches!(answer.decision, Decision::Allow);
    if (answer.option.is_some() && !allow) || (answer.message.is_some() && allow) {
        return Err(Error::InvalidArgument);
    }
    if let Some(message) = answer.message {
        if crate::text(message, MAX_MESSAGE).is_err() {
            return Err(Error::InvalidArgument);
        }
    }
    let mut store = ApprovalStore::open(directory)?;
    store.clean()?;
    if !waiting(&store.lease_path(id))? {
        return Err(Error::InvalidEvent);
    }
    if let Some(option) = answer.option {
        // Options are immutable and covered by the hash, so checking them before the update is race-free.
        let options: Option<String> = store
            .store
            .connection
            .query_row(
                "SELECT options FROM approvals WHERE id=?1 AND hash=?2 AND session_id=?3 AND pane_id IS ?4",
                params![id, hash, session_id, pane_id],
                |row| row.get(0),
            )
            .optional()?
            .flatten();
        let count = options
            .and_then(|options| serde_json::from_str::<Vec<Value>>(&options).ok())
            .map_or(0, |options| options.len());
        if usize::from(option) >= count {
            return Err(Error::InvalidEvent);
        }
    }
    let changed = store.store.connection.execute("UPDATE approvals SET decision=?1,option=?7,message=?8 WHERE id=?2 AND hash=?3 AND session_id=?4 AND pane_id IS ?5 AND decision IS NULL AND expires>?6", params![answer.decision.value(), id, hash, session_id, pane_id, Utc::now().timestamp_millis(), answer.option, answer.message])?;
    if changed != 1 {
        return Err(Error::InvalidEvent);
    }
    Ok(json!({"schemaVersion":1,"accepted":true}))
}

pub fn config(agent: ApprovalAgent) -> Value {
    // Codex and Copilot hold their terminal prompt until the hook returns, so they wait less than Claude (which shows
    // both at once).
    let seconds = if agent == ApprovalAgent::Claude {
        300
    } else {
        120
    };
    if agent == ApprovalAgent::Copilot {
        // Shell-free, like `copilot-config`; the lowercase key is the event name Copilot sends `hookName` for.
        return json!({"version":1,"hooks":{"permissionRequest":[{"type":"command","exec":"lazysh-agent","args":["approval-request","--agent","copilot","--timeout-seconds",seconds.to_string()],"timeoutSec":seconds + 10}]}});
    }
    let command = format!(
        "lazysh-agent approval-request --agent {} --timeout-seconds {seconds}",
        agent.name()
    );
    json!({"hooks":{"PermissionRequest":[{"matcher":"*","hooks":[{"type":"command","command":command,"timeout":seconds + 10}]}]}})
}
