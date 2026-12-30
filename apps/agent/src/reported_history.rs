//! Opt-in hook-reported source hints, never live-process or input authority.
use super::*;
use rusqlite::Transaction;

const RETENTION_MILLIS: i64 = 7 * 86400 * 1000;

// Additive table in the existing private database; the frozen v1 sessions table
// must remain writable by older positional writers and legacy-schema fixtures.
pub(crate) const SCHEMA: &str = "CREATE TABLE IF NOT EXISTS claude_reported_history (
    session_id TEXT PRIMARY KEY, path TEXT, pane_id TEXT,
    updated_at INTEGER NOT NULL, ambiguous INTEGER NOT NULL CHECK(ambiguous IN (0,1)));
CREATE TABLE IF NOT EXISTS reported_history_references (
    session_id TEXT PRIMARY KEY, token TEXT NOT NULL UNIQUE, path TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS claude_reported_startups (
    session_id TEXT PRIMARY KEY, pane_id TEXT NOT NULL, pane_server TEXT NOT NULL,
    server_instance TEXT NOT NULL, pid INTEGER NOT NULL, start_time INTEGER NOT NULL,
    uid INTEGER NOT NULL, eligible INTEGER NOT NULL CHECK(eligible IN (0,1)), observed_at INTEGER NOT NULL, claimed INTEGER NOT NULL DEFAULT 0 CHECK(claimed IN (0,1)));";

/// Private evidence of a top-level Claude startup tied to one live tmux pane.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct TmuxStartupScope {
    pub(crate) pane_id: String,
    pub(crate) pane_server: String,
    pub(crate) server_instance: String,
    pub(crate) process: live_agents::ProcessIdentity,
}

impl TmuxStartupScope {
    fn valid(&self) -> bool {
        pane_server::valid_pane(&self.pane_id)
            && pane_server::valid(&self.pane_server)
            && self.pane_server.starts_with("tmux:")
            && lazysh_common::valid_sha256(&self.server_instance)
            && self.process.pid > 1
            && (1..=i64::MAX as u64).contains(&self.process.start_time)
    }
}

#[derive(Debug)]
pub struct ReportedSource {
    session_id: String,
    path: Option<String>,
    pane_id: Option<String>,
    /// The agent the hook belongs to and the multiplexer server of its pane, which a pane id alone does not name.
    agent: &'static str,
    pane_server: Option<String>,
    session_start: bool,
    startup: bool,
    startup_scope: Option<TmuxStartupScope>,
}

impl ReportedSource {
    /// The server of the environment's pane, set by the caller that reads it.
    pub fn with_pane_server(mut self, server: Option<String>) -> Self {
        self.pane_server = server.filter(|_| self.pane_id.is_some());
        self
    }

    /// Capture the scoped association at hook time, even when there is no lifecycle event.
    pub fn observe_tmux_startup(mut self) -> Self {
        if self.session_start {
            self.startup_scope = self.scope(
                crate::pane_server_instance(),
                live_agents::hook_process(self.agent),
            );
        }
        self
    }

    fn scope(
        &self,
        instance: Option<String>,
        process: Option<live_agents::ProcessIdentity>,
    ) -> Option<TmuxStartupScope> {
        if !self.session_start {
            return None;
        }
        let scope = TmuxStartupScope {
            pane_id: self.pane_id.clone()?,
            pane_server: self.pane_server.clone()?,
            server_instance: instance?,
            process: process?,
        };
        scope.valid().then_some(scope)
    }

    /// The agent's own title of this session, read from the transcript the hook named; none for an agent
    /// whose title is not read, and none unless the caller already checked the host's transcript discovery setting.
    pub fn vendor_title(&self, agent: Agent) -> Option<Title> {
        let agent = match agent {
            Agent::Claude => crate::transcript::TranscriptAgent::Claude,
            Agent::Codex => crate::transcript::TranscriptAgent::Codex,
            _ => return None,
        };
        let text = crate::transcript::vendor_title(
            agent,
            &self.session_id,
            self.path.as_deref().map(Path::new),
        )?;
        Title::vendor(&text)
    }

    pub(crate) fn validate(&self) -> Result<()> {
        validate_session_id(&self.session_id)?;
        if self.path.as_deref().is_some_and(|path| !valid_path(path)) {
            return Err(Error::InvalidEvent);
        }
        if self.pane_id.as_ref().is_some_and(|pane| {
            pane.is_empty() || pane.len() > 256 || pane.chars().any(char::is_control)
        }) {
            return Err(Error::InvalidEvent);
        }
        Ok(())
    }
}

fn valid_path(path: &str) -> bool {
    path.len() <= 4096 && Path::new(path).is_absolute() && !path.chars().any(char::is_control)
}

/// The event with the agent's own title in place of the prompt title, when the host allows reading the transcript.
pub fn with_vendor_title(
    event: Option<Event>,
    source: Option<&ReportedSource>,
    agent: Agent,
    discovery_enabled: bool,
) -> Option<Event> {
    event.map(|mut event| {
        let vendor = source
            .filter(|_| discovery_enabled)
            .and_then(|source| source.vendor_title(agent));
        event.title = vendor.or(event.title);
        event
    })
}

pub fn validate_session_id(id: &str) -> Result<()> {
    text(id, 256)?;
    if id.len() > 1024 || id.chars().any(char::is_control) {
        return Err(Error::InvalidEvent);
    }
    Ok(())
}

/// Whether `path` is the step log `agy` keeps for this conversation, under any of its data roots.
fn antigravity_log(path: &str, conversation: &str) -> bool {
    ["transcript.jsonl", "transcript_full.jsonl"]
        .iter()
        .any(|name| {
            Path::new(path).ends_with(
                Path::new("brain")
                    .join(conversation)
                    .join(".system_generated/logs")
                    .join(name),
            )
        })
}

/// Antigravity reports `conversationId` and `transcriptPath` instead. Only a root id equal to the conversation's proves
/// a top-level one, and a path that is not that conversation's own log makes the source ambiguous.
///
/// Claude, Codex and Gemini CLI all report `session_id` with `transcript_path` in their common hook input, and so does
/// Grok Build. Its session file may not exist when the session starts, so any top-level Grok event that names one reports
/// it, and an event without one reports nothing instead of marking the session ambiguous.
pub fn read_hook(
    input: impl Read,
    agent: Agent,
    pane: Option<&str>,
) -> Result<(Option<Event>, Option<ReportedSource>)> {
    if !matches!(
        agent,
        Agent::Antigravity | Agent::Claude | Agent::Codex | Agent::Gemini | Agent::Grok
    ) {
        return Err(Error::InvalidArgument);
    }
    let payload = read_bounded_json(input, MAX_INPUT)?;
    let agent = super::hooks::reporting_agent(agent, &payload);
    let event = normalize(&payload, agent, pane)?;
    let antigravity = matches!(agent, Agent::Antigravity);
    let (path_key, id_key) = if antigravity {
        ("transcriptPath", "conversationId")
    } else {
        ("transcript_path", "session_id")
    };
    let id = payload[id_key].as_str();
    let path = payload[path_key]
        .as_str()
        .filter(|path| valid_path(path))
        .filter(|path| !antigravity || id.is_some_and(|id| antigravity_log(path, id)))
        .map(str::to_owned);
    let (top_level, reports) = if antigravity {
        (
            id.is_some() && payload["rootConversationId"].as_str() == id,
            !payload[path_key].is_null(),
        )
    } else if matches!(agent, Agent::Grok) {
        (!super::hooks::grok_subagent(&payload), path.is_some())
    } else {
        (
            matches!(payload.get("agent_id"), None | Some(Value::Null))
                || payload["agent_id"].as_str() == Some(""),
            matches!(
                payload["hook_event_name"].as_str(),
                // `BeforeAgent` is Gemini CLI's prompt event.
                Some("SessionStart" | "UserPromptSubmit" | "BeforeAgent")
            ),
        )
    };
    let source = if top_level && reports {
        id.filter(|id| validate_session_id(id).is_ok())
            .map(|id| ReportedSource {
                session_id: id.into(),
                // Invalid metadata must never suppress an otherwise valid lifecycle
                // event, or leave an older conflicting path looking authoritative.
                path,
                pane_id: pane
                    .filter(|pane| {
                        !pane.is_empty() && pane.len() <= 256 && !pane.chars().any(char::is_control)
                    })
                    .map(str::to_owned),
                agent: match agent {
                    Agent::Antigravity => "Antigravity",
                    Agent::Claude => "Claude Code",
                    Agent::Codex => "Codex",
                    Agent::Gemini => "Gemini CLI",
                    _ => "Grok Build",
                },
                pane_server: None,
                session_start: matches!(agent, Agent::Claude)
                    && payload["hook_event_name"] == "SessionStart",
                startup: matches!(agent, Agent::Claude)
                    && payload["hook_event_name"] == "SessionStart"
                    && payload["source"] == "startup",
                startup_scope: None,
            })
    } else {
        None
    };
    Ok((event, source))
}

pub(crate) fn retain(connection: &Connection, now: DateTime<Utc>) -> Result<()> {
    connection.execute(
        "DELETE FROM claude_reported_history WHERE updated_at < ?1",
        [now.timestamp_millis().saturating_sub(RETENTION_MILLIS)],
    )?;
    connection.execute("DELETE FROM claude_reported_history WHERE rowid NOT IN (SELECT rowid FROM claude_reported_history ORDER BY updated_at DESC,rowid DESC LIMIT 100)", [])?;
    connection.execute("DELETE FROM reported_history_references WHERE session_id NOT IN (SELECT session_id FROM claude_reported_history)", [])?;
    connection.execute("DELETE FROM claude_reported_startups WHERE session_id NOT IN (SELECT session_id FROM claude_reported_history)", [])?;
    Ok(())
}

pub(crate) fn insert(
    transaction: &Transaction<'_>,
    source: &ReportedSource,
    now: DateTime<Utc>,
) -> Result<()> {
    retain(transaction, now)?;
    if let Some(pane) = &source.pane_id {
        release_pane(
            transaction,
            source.agent,
            pane,
            source.pane_server.as_deref(),
            &source.session_id,
        )?;
    }
    if let Some(path) = source.path.as_deref() {
        let known: Option<(Option<String>, bool)> = transaction
            .query_row(
                "SELECT path,ambiguous FROM claude_reported_history WHERE session_id=?1",
                [&source.session_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        if let Some((Some(previous), false)) = known {
            if rewound_rollout(&previous, path, &source.session_id) {
                transaction.execute("UPDATE claude_reported_history SET path=?2,pane_id=?3,updated_at=?4 WHERE session_id=?1", params![source.session_id, path, source.pane_id, now.timestamp_millis()])?;
                return retain(transaction, now);
            }
        }
    }
    if let Some(scope) = &source.startup_scope {
        // First scope wins for this session id. A replay from another process
        // cannot transfer the association or make an old reference writable.
        transaction.execute(
            "INSERT INTO claude_reported_startups(session_id,pane_id,pane_server,server_instance,pid,start_time,uid,eligible,observed_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)
             ON CONFLICT(session_id) DO UPDATE SET eligible=0 WHERE excluded.eligible=0",
            params![
                source.session_id,
                scope.pane_id,
                scope.pane_server,
                scope.server_instance,
                scope.process.pid,
                scope.process.start_time as i64,
                scope.process.uid,
                source.startup && source.path.is_some(),
                now.timestamp_millis()
            ],
        )?;
    }
    // A conflict stays ambiguous for its retained lifetime, even if another
    // event repeats the original path. Never choose a guessed latest source.
    transaction.execute("INSERT INTO claude_reported_history(session_id,path,pane_id,updated_at,ambiguous) VALUES (?1,?2,?3,?4,?5) ON CONFLICT(session_id) DO UPDATE SET path=CASE WHEN ambiguous=0 AND path=excluded.path THEN path ELSE NULL END,pane_id=CASE WHEN ambiguous=0 AND path=excluded.path THEN excluded.pane_id ELSE NULL END,ambiguous=CASE WHEN ambiguous=1 OR path IS NOT excluded.path THEN 1 ELSE 0 END,updated_at=excluded.updated_at", params![source.session_id, source.path, source.pane_id, now.timestamp_millis(), source.path.is_none()])?;
    retain(transaction, now)
}

/// The thread and the start time of a Codex rollout file name, and whether it is a segment: `rollout-<time>-<thread>.jsonl`
/// is a thread's first file, `rollout-<time>-<thread>_<segment>.jsonl` the one the TUI starts when the conversation is rewound.
fn rollout_name(path: &str) -> Option<(&str, &str, bool)> {
    let name = Path::new(path).file_name()?.to_str()?;
    let rest = name.strip_prefix("rollout-")?.strip_suffix(".jsonl")?;
    let (time, rest) = (rest.get(..19)?, rest.get(20..)?);
    let (thread, segment) = rest
        .split_once('_')
        .map_or((rest, false), |(thread, _)| (thread, true));
    Some((time, thread, segment))
}

/// Whether `next` is the rollout Codex started when it rewound the session that reported `previous`: the same session id in
/// both names, a segment file, and not older. This is the one change of path that is not a conflict, and it is decided from
/// the two names alone: nothing is read from disk and no newest file is guessed.
fn rewound_rollout(previous: &str, next: &str, session_id: &str) -> bool {
    matches!((rollout_name(previous), rollout_name(next)), (Some((before, old, _)), Some((after, new, true))) if old == session_id && new == session_id && after >= before && previous != next)
}

fn checked_reference_path(path: Option<String>) -> Result<PathBuf> {
    let path = path.ok_or(Error::InvalidArgument)?;
    valid_path(&path)
        .then(|| PathBuf::from(path))
        .ok_or(Error::InvalidEvent)
}

impl Store {
    #[cfg(target_os = "linux")]
    pub(crate) fn startup_processes(
        &mut self,
        pane: &str,
        instance: &str,
        now: DateTime<Utc>,
    ) -> Result<Vec<live_agents::ProcessIdentity>> {
        retain(&self.connection, now)?;
        let mut query = self.connection.prepare(
            "SELECT DISTINCT pid,start_time,uid FROM claude_reported_startups
             WHERE pane_id=?1 AND server_instance=?2 AND eligible=1 AND observed_at>=?3 LIMIT 100",
        )?;
        let rows = query.query_map(
            params![
                pane,
                instance,
                now.timestamp_millis().saturating_sub(RETENTION_MILLIS)
            ],
            live_agents::ProcessIdentity::from_store,
        )?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(Into::into)
    }

    /// Resolve one startup for a caller that has just verified the selected tmux
    /// pane and the live foreground agent generation on the companion host.
    fn startup_session(
        connection: &Connection,
        scope: &TmuxStartupScope,
        now: DateTime<Utc>,
    ) -> Result<Option<(String, i64)>> {
        if !scope.valid() {
            return Err(Error::InvalidArgument);
        }
        retain(connection, now)?;
        let mut query = connection.prepare(
            "SELECT p.session_id,p.observed_at
               FROM claude_reported_startups p
               JOIN claude_reported_history h USING (session_id)
              WHERE p.pane_id=?1 AND p.pane_server=?2 AND p.server_instance=?3
                AND p.pid=?4 AND p.start_time=?5 AND p.uid=?6
                AND h.pane_id=p.pane_id AND h.ambiguous=0 AND p.eligible=1
                AND NOT EXISTS (
                    SELECT 1 FROM claude_reported_startups other
                    WHERE other.session_id!=p.session_id AND other.pane_id=p.pane_id
                      AND other.server_instance=p.server_instance AND other.pid=p.pid
                      AND other.start_time=p.start_time AND other.uid=p.uid
                )
                AND NOT EXISTS (
                    SELECT 1 FROM sessions s
                    LEFT JOIN session_pane_server n USING (agent,session_id)
                    LEFT JOIN session_pane_server_instance i USING (agent,session_id)
                    LEFT JOIN session_process x USING (agent,session_id)
                    WHERE (s.session_id=p.session_id AND (
                        s.agent!='Claude Code' OR s.pane_id IS NOT p.pane_id
                        OR n.server IS NOT p.pane_server OR i.instance IS NOT p.server_instance
                        OR x.pid IS NOT p.pid OR x.start_time IS NOT p.start_time OR x.uid IS NOT p.uid
                    )) OR (s.session_id!=p.session_id AND s.pane_id=p.pane_id
                        AND (i.instance=p.server_instance
                             OR (i.instance IS NULL AND n.server IS p.pane_server)))
                )
              LIMIT 2",
        )?;
        let mut rows = query.query(params![
            scope.pane_id,
            scope.pane_server,
            scope.server_instance,
            scope.process.pid,
            scope.process.start_time as i64,
            scope.process.uid
        ])?;
        let first = rows
            .next()?
            .map(|row| Ok::<_, rusqlite::Error>((row.get(0)?, row.get(1)?)))
            .transpose()?;
        Ok(if rows.next()?.is_none() { first } else { None })
    }

    /// The scoped startup and the subsequent lifecycle report share the opaque
    /// reference, so promotion keeps the same conversation identity.
    #[cfg(any(target_os = "linux", test))]
    pub(crate) fn reported_startup_reference(
        &mut self,
        scope: &TmuxStartupScope,
        now: DateTime<Utc>,
    ) -> Result<Option<Value>> {
        Self::startup_session(&self.connection, scope, now)?
            .map(|(id, observed_at)| {
                let mut reply = self.reported_history_reference(&id, now)?;
                if reply["status"] != "available" {
                    return Ok(None);
                }
                reply["reportedAt"] = json!(DateTime::from_timestamp_millis(observed_at)
                    .ok_or(Error::InvalidEvent)?
                    .to_rfc3339_opts(SecondsFormat::Millis, true));
                Ok(Some(reply))
            })
            .transpose()
            .map(Option::flatten)
    }

    #[cfg(target_os = "linux")]
    pub(crate) fn claim_startup(
        &mut self,
        scope: &TmuxStartupScope,
        reference: &str,
        now: DateTime<Utc>,
    ) -> Result<bool> {
        let transaction = self
            .connection
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let Some((id, _)) = Self::startup_session(&transaction, scope, now)? else {
            return Ok(false);
        };
        // Admit one attempt across connections. A competing hook promotion or
        // another connection's attempt prevents this write even after lookup.
        let count = transaction.execute(
            "UPDATE claude_reported_startups AS p SET claimed=1
             WHERE p.session_id=?1 AND p.eligible=1 AND p.claimed=0
               AND EXISTS (
                   SELECT 1 FROM reported_history_references r
                   JOIN claude_reported_history h ON h.session_id=r.session_id AND h.path=r.path
                   WHERE r.session_id=p.session_id AND r.token=?2 AND h.ambiguous=0
                     AND h.pane_id=p.pane_id
               )
               AND NOT EXISTS (SELECT 1 FROM sessions s WHERE s.session_id=p.session_id)",
            params![id, reference],
        )?;
        transaction.commit()?;
        Ok(count == 1)
    }

    /// The ordinary reference reader still requires a lifecycle row. Before that,
    /// a startup token can only be read against the exact verified scope.
    pub(crate) fn reported_startup_reference_path(
        &mut self,
        token: &str,
        scope: &TmuxStartupScope,
        now: DateTime<Utc>,
    ) -> Result<PathBuf> {
        let (id, _) =
            Self::startup_session(&self.connection, scope, now)?.ok_or(Error::InvalidArgument)?;
        let path: Option<String> = self
            .connection
            .query_row(
                "SELECT r.path FROM reported_history_references r
             JOIN claude_reported_history h ON h.session_id=r.session_id AND h.path=r.path
             WHERE r.session_id=?1 AND r.token=?2 AND h.ambiguous=0",
                params![id, token],
                |row| row.get(0),
            )
            .optional()?;
        checked_reference_path(path)
    }

    /// The reported conversation as an opaque reference instead of its host path. A report keeps its
    /// reference until its path changes, so repeated lookups return the same one.
    pub fn reported_history_reference(&mut self, id: &str, now: DateTime<Utc>) -> Result<Value> {
        let mut response = self.reported_history(id, now)?;
        let Some(path) = response["path"].as_str().map(str::to_owned) else {
            return Ok(response);
        };
        self.connection.execute("INSERT INTO reported_history_references(session_id,token,path) VALUES (?1,?2,?3) ON CONFLICT(session_id) DO UPDATE SET token=excluded.token,path=excluded.path WHERE path<>excluded.path", params![id, uuid::Uuid::new_v4().to_string(), path])?;
        let token: String = self.connection.query_row(
            "SELECT token FROM reported_history_references WHERE session_id=?1",
            [id],
            |row| row.get(0),
        )?;
        let fields = response.as_object_mut().ok_or(Error::InvalidEvent)?;
        fields.remove("path");
        fields.insert("reference".into(), json!(token));
        Ok(response)
    }

    /// The transcript a reference names. It refuses, without touching any file, a reference this store
    /// never issued, one whose report changed, expired or became ambiguous, and one of another agent.
    pub fn reported_reference_path(
        &mut self,
        token: &str,
        agent: transcript::TranscriptAgent,
        now: DateTime<Utc>,
    ) -> Result<PathBuf> {
        let label = match agent {
            transcript::TranscriptAgent::Claude => "Claude Code",
            transcript::TranscriptAgent::Codex => "Codex",
            transcript::TranscriptAgent::Gemini => "Gemini CLI",
            transcript::TranscriptAgent::GrokAcp => "Grok Build",
            transcript::TranscriptAgent::AntigravityJsonl => "Antigravity",
            _ => return Err(Error::InvalidArgument),
        };
        retain(&self.connection, now)?;
        // The agent session must be unique, as the client requires before it binds one.
        let path: Option<String> = self.connection.query_row("SELECT r.path FROM reported_history_references r JOIN claude_reported_history h ON h.session_id=r.session_id AND h.path=r.path AND h.ambiguous=0 WHERE r.token=?1 AND (SELECT count(*) FROM sessions s WHERE s.session_id=r.session_id)=1 AND EXISTS (SELECT 1 FROM sessions s WHERE s.session_id=r.session_id AND s.agent=?2)", params![token, label], |row| row.get(0)).optional()?;
        checked_reference_path(path)
    }

    pub fn reported_history(&mut self, id: &str, now: DateTime<Utc>) -> Result<Value> {
        validate_session_id(id)?;
        retain(&self.connection, now)?;
        let row: Option<(Option<String>, Option<String>, i64, bool)> = self.connection.query_row(
            "SELECT path,pane_id,updated_at,ambiguous FROM claude_reported_history WHERE session_id=?1",
            [id],
            |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?)),
        ).optional()?;
        let mut response = json!({"schemaVersion":1,"sessionId":id,"status":"missing"});
        if let Some((path, pane, updated_at, ambiguous)) = row {
            if ambiguous {
                response["status"] = json!("ambiguous");
            } else {
                let source = ReportedSource {
                    session_id: id.into(),
                    path: Some(path.ok_or(Error::InvalidEvent)?),
                    pane_id: pane,
                    agent: "",
                    pane_server: None,
                    session_start: false,
                    startup: false,
                    startup_scope: None,
                };
                source.validate()?;
                response["status"] = json!("available");
                response["path"] = json!(source.path.unwrap());
                response["paneId"] = json!(source.pane_id);
                response["reportedAt"] = json!(DateTime::from_timestamp_millis(updated_at)
                    .ok_or(Error::InvalidEvent)?
                    .to_rfc3339_opts(SecondsFormat::Millis, true));
            }
        }
        Ok(response)
    }
}

pub fn claude_config() -> Value {
    let mut config = super::claude_config();
    let hooks = config["hooks"].as_object_mut().unwrap();
    hooks.insert("SessionStart".into(), json!([{"hooks":[{"type":"command","command":"lazysh-agent ingest --agent claude","timeout":5}]}]));
    flag_reported_history(config, "claude")
}

/// The Codex fragment with each ingest command opted in to reported history.
pub fn codex_config() -> Value {
    flag_reported_history(super::hooks::codex_config(), "codex")
}

/// The Gemini CLI fragment with each ingest command opted in to reported history.
pub fn gemini_config() -> Value {
    flag_reported_history(super::hooks::gemini_config(), "gemini")
}

/// The Grok Build fragment with each ingest command opted in to reported history, and `SessionStart` added for the first report.
pub fn grok_config() -> Value {
    let mut config = super::hooks::grok_config();
    config["hooks"].as_object_mut().unwrap().insert("SessionStart".into(), json!([{"hooks":[{"type":"command","command":"lazysh-agent ingest --agent grok","timeout":5}]}]));
    flag_reported_history(config, "grok")
}

/// The Antigravity hook block with each ingest command opted in to reported history.
pub fn antigravity_config() -> Value {
    let mut config = super::hooks::antigravity_config();
    for event in ["PreInvocation", "PostToolUse", "Stop"] {
        let group = &mut config["lazysh"][event][0];
        // `PostToolUse` alone nests its handlers under a matcher.
        let handler = if group["hooks"].is_array() {
            &mut group["hooks"][0]
        } else {
            group
        };
        let command = handler["command"].as_str().unwrap().replace(
            "--agent antigravity",
            "--agent antigravity --reported-history",
        );
        handler["command"] = command.into();
    }
    config
}

fn flag_reported_history(mut config: Value, agent: &str) -> Value {
    for rows in config["hooks"].as_object_mut().unwrap().values_mut() {
        rows[0]["hooks"][0]["command"] = json!(format!(
            "lazysh-agent ingest --agent {agent} --reported-history"
        ));
    }
    config
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hook(id: &str, path: Value) -> Value {
        json!({"hook_event_name":"UserPromptSubmit","session_id":id,"transcript_path":path,"cwd":"/owned","response":"never stored"})
    }
    fn ingest(store: &mut Store, payload: &Value, at: DateTime<Utc>) {
        let (event, source) = read_hook(
            serde_json::to_vec(payload).unwrap().as_slice(),
            Agent::Claude,
            Some("%7"),
        )
        .unwrap();
        store
            .ingest_with_reported_history(
                event.as_ref(),
                source.as_ref(),
                at,
                crate::notification_policy::Admission::Queue,
            )
            .unwrap();
    }

    #[test]
    fn exact_reported_source_is_opt_in_and_does_not_widen_status_or_relay_data() {
        let directory = tempfile::tempdir().unwrap();
        let now = Utc::now();
        let mut store = Store::open(directory.path()).unwrap();
        let path = directory.path().join("history' 世界$(literal).jsonl ");
        let payload = hook("opaque' id", json!(path));
        let legacy = normalize(&payload, Agent::Claude, Some("%7"))
            .unwrap()
            .unwrap();
        store.ingest(&legacy, now).unwrap();
        assert_eq!(
            store.reported_history("opaque' id", now).unwrap()["status"],
            "missing"
        );
        ingest(&mut store, &payload, now);
        let source = store.reported_history("opaque' id", now).unwrap();
        assert_eq!(source["path"], path.to_str().unwrap());
        assert_eq!(source["paneId"], "%7");
        assert_eq!(source["sessionId"], "opaque' id");
        assert_eq!(source["status"], "available");
        let snapshot = serde_json::to_value(store.snapshot(100, now).unwrap()).unwrap();
        let event = &snapshot["sessions"][0];
        assert_eq!(event["eventCount"], 2);
        assert_eq!(event["summary"], "Working on your prompt");
        let text = snapshot.to_string();
        assert!(
            !text.contains("transcript")
                && !text.contains("literal")
                && !text.contains("never stored")
        );
        let queued: i64 = store
            .connection
            .query_row("SELECT COUNT(*) FROM relay_outbox", [], |row| row.get(0))
            .unwrap();
        assert_eq!(queued, 0);
    }

    #[test]
    fn a_reference_lives_and_dies_with_the_report_it_was_issued_for() {
        let directory = tempfile::tempdir().unwrap();
        let mut store = Store::open(directory.path()).unwrap();
        let now = Utc::now();
        let claude = transcript::TranscriptAgent::Claude;
        ingest(
            &mut store,
            &hook("owned", json!(directory.path().join("a.jsonl"))),
            now,
        );
        let issued = store.reported_history_reference("owned", now).unwrap();
        assert!(issued.get("path").is_none());
        let token = issued["reference"].as_str().unwrap().to_owned();
        assert_eq!(
            store.reported_history_reference("owned", now).unwrap(),
            issued
        );
        assert_eq!(
            store.reported_reference_path(&token, claude, now).unwrap(),
            directory.path().join("a.jsonl")
        );
        // Another agent, an unknown token and an unreported session get nothing.
        for (token, agent) in [
            (token.as_str(), transcript::TranscriptAgent::Codex),
            (token.as_str(), transcript::TranscriptAgent::Opencode),
            ("not-issued", claude),
        ] {
            assert!(store.reported_reference_path(token, agent, now).is_err());
        }
        let missing = store.reported_history_reference("other", now).unwrap();
        assert_eq!(missing["status"], "missing");
        assert!(missing.get("reference").is_none());
        // The report ages out, and so does its reference; a new report gets a new reference.
        let later = now + chrono::Duration::days(8);
        assert!(store
            .reported_reference_path(&token, claude, later)
            .is_err());
        ingest(
            &mut store,
            &hook("owned", json!(directory.path().join("b.jsonl"))),
            later,
        );
        let renewed = store.reported_history_reference("owned", later).unwrap();
        assert_ne!(renewed["reference"], json!(token));
        assert!(store
            .reported_reference_path(&token, claude, later)
            .is_err());
        let count: i64 = store
            .connection
            .query_row(
                "SELECT COUNT(*) FROM reported_history_references",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 1);
    }

    #[test]
    fn malformed_or_unsupported_metadata_never_discards_valid_lifecycle_events() {
        let directory = tempfile::tempdir().unwrap();
        let mut store = Store::open(directory.path()).unwrap();
        let now = Utc::now();
        let invalid = [
            Value::Null,
            json!("relative.jsonl"),
            json!("/owned/\ncontrol"),
            json!(format!("/{}", "x".repeat(4096))),
            json!({"not":"a path"}),
        ];
        for (index, path) in invalid.into_iter().enumerate() {
            let id = format!("session-{index}");
            ingest(&mut store, &hook(&id, path), now);
            let result = store.reported_history(&id, now).unwrap();
            assert_eq!(result["status"], "ambiguous");
            assert!(result.get("path").is_none());
        }
        let mut subordinate = hook(
            "subordinate",
            json!(directory.path().join("subagent.jsonl")),
        );
        subordinate["agent_id"] = json!("child");
        ingest(&mut store, &subordinate, now);
        assert_eq!(
            store.reported_history("subordinate", now).unwrap()["status"],
            "missing"
        );
        assert_eq!(store.snapshot(100, now).unwrap().sessions.len(), 6);
        let leaked: i64 = store
            .connection
            .query_row(
                "SELECT COUNT(*) FROM claude_reported_history WHERE path IS NOT NULL",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(leaked, 0);
    }

    #[test]
    fn conflicting_paths_stay_unavailable_until_retention_expires() {
        let directory = tempfile::tempdir().unwrap();
        let mut store = Store::open(directory.path()).unwrap();
        let now = Utc::now();
        let first = hook("same", json!(directory.path().join("first.jsonl")));
        let second = hook("same", json!(directory.path().join("second.jsonl")));
        ingest(&mut store, &first, now);
        ingest(&mut store, &first, now);
        assert_eq!(
            store.reported_history("same", now).unwrap()["status"],
            "available"
        );
        ingest(&mut store, &second, now);
        ingest(&mut store, &first, now);
        let result = store.reported_history("same", now).unwrap();
        assert_eq!(
            result,
            json!({"schemaVersion":1,"sessionId":"same","status":"ambiguous"})
        );
        let later = now + chrono::Duration::days(8);
        ingest(&mut store, &second, later);
        assert_eq!(
            store.reported_history("same", later).unwrap()["path"],
            second["transcript_path"]
        );
    }

    fn scope(server: char, process_start: u64) -> TmuxStartupScope {
        TmuxStartupScope {
            pane_id: "%7".into(),
            pane_server: "tmux:default".into(),
            server_instance: server.to_string().repeat(64),
            process: live_agents::ProcessIdentity {
                pid: 42,
                start_time: process_start,
                uid: 1000,
            },
        }
    }

    fn ingest_scoped(
        store: &mut Store,
        payload: &Value,
        at: DateTime<Utc>,
        scope: &TmuxStartupScope,
    ) {
        let (mut event, source) = read_hook(
            serde_json::to_vec(payload).unwrap().as_slice(),
            Agent::Claude,
            Some(&scope.pane_id),
        )
        .unwrap();
        let source = source.map(|source| {
            let mut source = source.with_pane_server(Some(scope.pane_server.clone()));
            source.startup_scope =
                source.scope(Some(scope.server_instance.clone()), Some(scope.process));
            source
        });
        if let Some(event) = &mut event {
            event.pane_server = Some(scope.pane_server.clone());
            event.pane_server_instance = Some(scope.server_instance.clone());
            event.process = Some(scope.process);
        }
        store
            .ingest_with_reported_history(
                event.as_ref(),
                source.as_ref(),
                at,
                crate::notification_policy::Admission::Queue,
            )
            .unwrap();
    }

    #[test]
    fn fresh_claude_startup_reference_opens_the_exact_empty_conversation() {
        let directory = tempfile::tempdir().unwrap();
        let mut store = Store::open(directory.path()).unwrap();
        let path = directory.path().join("not-written.jsonl");
        let now = Utc::now();
        let scope = scope('a', 1);
        let mut payload = hook("fresh", json!(&path));
        payload["hook_event_name"] = json!("SessionStart");
        payload["source"] = json!("startup");
        ingest_scoped(&mut store, &payload, now, &scope);
        assert!(store.snapshot(100, now).unwrap().sessions.is_empty());
        let reference = store
            .reported_startup_reference(&scope, now)
            .unwrap()
            .unwrap();
        let token = reference["reference"].as_str().unwrap();
        assert!(reference.get("path").is_none());
        assert_eq!(
            store
                .reported_startup_reference_path(token, &scope, now)
                .unwrap(),
            path
        );
        assert!(store
            .reported_reference_path(token, transcript::TranscriptAgent::Claude, now)
            .is_err());
        #[cfg(target_os = "linux")]
        {
            assert!(store.claim_startup(&scope, token, now).unwrap());
            let mut second = Store::open(directory.path()).unwrap();
            assert!(!second.claim_startup(&scope, token, now).unwrap());
        }
        let later = now + chrono::Duration::milliseconds(2);
        ingest_scoped(&mut store, &hook("fresh", json!(&path)), later, &scope);
        assert_eq!(
            store
                .reported_startup_reference(&scope, later)
                .unwrap()
                .unwrap()["reportedAt"],
            reference["reportedAt"]
        );
        assert_eq!(store.snapshot(100, now).unwrap().sessions.len(), 1);
        assert_eq!(
            store
                .reported_startup_reference(&scope, now)
                .unwrap()
                .unwrap()["reference"],
            token
        );
        assert_eq!(
            store
                .reported_reference_path(token, transcript::TranscriptAgent::Claude, now)
                .unwrap(),
            path
        );
    }

    #[test]
    fn startup_scope_rejects_same_pane_different_server_process_replay_and_clear() {
        let directory = tempfile::tempdir().unwrap();
        let mut store = Store::open(directory.path()).unwrap();
        let now = Utc::now();
        let old = scope('a', 1);
        let replacement = scope('a', 2);
        let foreign = scope('b', 1);
        let startup = |id: &str, source: &str| {
            json!({"hook_event_name":"SessionStart","source":source,
            "session_id":id,"transcript_path":directory.path().join(format!("{id}.jsonl")),"cwd":"/owned"})
        };
        ingest_scoped(&mut store, &startup("a", "startup"), now, &old);
        ingest_scoped(&mut store, &startup("b", "startup"), now, &foreign);
        let reference = store
            .reported_startup_reference(&old, now)
            .unwrap()
            .unwrap();
        let token = reference["reference"].as_str().unwrap();
        assert_eq!(reference["sessionId"], "a");
        assert_eq!(
            store
                .reported_startup_reference(&foreign, now)
                .unwrap()
                .unwrap()["sessionId"],
            "b"
        );
        for other in [&foreign, &replacement] {
            assert!(store
                .reported_startup_reference_path(token, other, now)
                .is_err());
        }
        // Same path and session id replayed from a replacement process cannot transfer authority.
        ingest_scoped(&mut store, &startup("a", "startup"), now, &replacement);
        assert!(store
            .reported_startup_reference(&replacement, now)
            .unwrap()
            .is_none());
        ingest_scoped(&mut store, &startup("after-clear", "clear"), now, &old);
        ingest_scoped(&mut store, &startup("a", "startup"), now, &old);
        assert!(store
            .reported_startup_reference(&old, now)
            .unwrap()
            .is_none());
        assert!(store
            .reported_startup_reference_path(token, &old, now)
            .is_err());
        assert!(store
            .reported_startup_reference(&foreign, now + chrono::Duration::days(8))
            .unwrap()
            .is_none());
    }

    #[test]
    fn association_count_age_and_no_event_session_start_are_bounded() {
        let directory = tempfile::tempdir().unwrap();
        let mut store = Store::open(directory.path()).unwrap();
        let now = Utc::now();
        for index in 0..101 {
            let mut payload = hook(
                &format!("s-{index}"),
                json!(directory.path().join(format!("{index}.jsonl"))),
            );
            payload["hook_event_name"] = json!("SessionStart");
            ingest(
                &mut store,
                &payload,
                now + chrono::Duration::milliseconds(index),
            );
        }
        assert!(store.snapshot(100, now).unwrap().sessions.is_empty());
        assert_eq!(
            store.reported_history("s-0", now).unwrap()["status"],
            "missing"
        );
        assert_eq!(
            store.reported_history("s-100", now).unwrap()["status"],
            "available"
        );
        assert_eq!(
            store
                .reported_history("s-100", now + chrono::Duration::days(8))
                .unwrap()["status"],
            "missing"
        );
    }

    #[test]
    fn new_store_and_legacy_positional_writers_coexist_in_both_directions() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("events.sqlite3");
        let store = Store::open(directory.path()).unwrap();
        store
            .connection
            .execute_batch("DROP TABLE claude_reported_history;")
            .unwrap();
        drop(store);
        let legacy = Connection::open(&path).unwrap();
        legacy.execute_batch(storage_schema::V1_SESSIONS).unwrap();
        let now = Utc::now();
        let write = |connection: &Connection, id: &str| {
            connection.execute("INSERT INTO sessions VALUES ('Claude Code',?1,'/owned','working','legacy',NULL,?2,1)",params![id,now.timestamp_millis() as f64/1000.0]).unwrap();
        };
        write(&legacy, "before-new");
        drop(legacy);
        let mut newer = Store::open(directory.path()).unwrap();
        assert_eq!(
            newer.snapshot(100, now).unwrap().sessions[0]
                .event
                .session_id,
            "before-new"
        );
        drop(newer);
        let legacy = Connection::open(&path).unwrap();
        legacy.execute_batch(storage_schema::V1_SESSIONS).unwrap();
        write(&legacy, "after-new");
        drop(legacy);
        assert_eq!(
            Store::open(directory.path())
                .unwrap()
                .snapshot(100, now)
                .unwrap()
                .sessions
                .len(),
            2
        );
    }
}
