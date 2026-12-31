use super::discovery::{DiscoveredSession, Discovery};
use super::{
    block, content, open_transcript, string, Error, Result, TranscriptAgent, TranscriptPage,
    MAX_LINE, MAX_PAGE,
};
use rusqlite::{limits::Limit, Connection, OpenFlags, OptionalExtension};
use serde_json::{json, Value};
use std::{
    io::Read,
    path::{Path, PathBuf},
    time::{Duration, SystemTime},
};

/// What one connection may spend on a read. It meters CPU time, not elapsed time: a thread that a loaded
/// machine leaves waiting for its turn has spent nothing, while a runaway query burns CPU and still trips it.
const QUERY_BUDGET: Duration = Duration::from_secs(2);

#[cfg(unix)]
fn thread_cpu_time() -> Duration {
    let mut now = libc::timespec {
        tv_sec: 0,
        tv_nsec: 0,
    };
    // SAFETY: `now` is a valid out pointer and every unix target supports the per-thread CPU clock.
    unsafe { libc::clock_gettime(libc::CLOCK_THREAD_CPUTIME_ID, &mut now) };
    Duration::new(now.tv_sec as u64, now.tv_nsec as u32)
}
// shortcut: std has no thread CPU clock and this crate has no Win32 thread-times binding, so Windows keeps
// the elapsed-time budget; bind GetThreadTimes if a loaded Windows runner ever trips it.
#[cfg(not(unix))]
fn thread_cpu_time() -> Duration {
    static ORIGIN: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();
    ORIGIN.get_or_init(std::time::Instant::now).elapsed()
}

pub(super) fn open_database(path: &Path) -> Result<Connection> {
    open_database_with_length(path, (MAX_LINE * 2) as i32)
}
/// `length` bounds the longest string or blob the connection reads: a conversation reads a whole tool output as one value.
pub(super) fn open_database_with_length(path: &Path, length: i32) -> Result<Connection> {
    let _file = open_transcript(path)?;
    let mut connection = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY
            | OpenFlags::SQLITE_OPEN_NO_MUTEX
            | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )?;
    connection.busy_timeout(Duration::from_secs(2))?;
    connection.set_limit(Limit::SQLITE_LIMIT_LENGTH, length)?;
    connection.set_limit(Limit::SQLITE_LIMIT_SQL_LENGTH, 65536)?;
    connection.set_limit(Limit::SQLITE_LIMIT_COLUMN, 128)?;
    let started = thread_cpu_time();
    let mut callbacks = 0;
    connection.progress_handler(
        10000,
        Some(move || {
            callbacks += 1;
            callbacks > 1000 || thread_cpu_time().saturating_sub(started) > QUERY_BUDGET
        }),
    )?;
    connection.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN;")?;
    Ok(connection)
}
/// Puts the goal Codex holds for the thread over the one its rollout recorded. The rollout only says what a client asked
/// for: a goal the agent completed with its own tool, and a cleared one, are known to `goals_1.sqlite` alone.
pub(super) fn apply_codex_goal(page: &mut TranscriptPage, rollout: &Path) {
    match codex_goal(rollout) {
        Some(Some(goal)) => page.session.get_or_insert_with(|| json!({}))["goal"] = goal,
        Some(None) => {
            if let Some(Value::Object(session)) = &mut page.session {
                session.remove("goal");
            }
        }
        None => {}
    }
}

/// `None` where the Codex home has no goal database, which leaves the rollout's word; `Some(None)` for a thread without
/// a goal.
// shortcut: a `CODEX_SQLITE_HOME` outside the Codex home is not followed and keeps the rollout's word; read the pane's
// environment if one shows up.
fn codex_goal(rollout: &Path) -> Option<Option<Value>> {
    // `<home>/sessions/<year>/<month>/<day>/rollout-<time>-<thread>.jsonl`
    let sessions = rollout.ancestors().nth(4)?;
    if sessions.file_name()? != "sessions" {
        return None;
    }
    let db = open_database(&sessions.parent()?.join("goals_1.sqlite")).ok()?;
    let thread = super::codex_session_meta(rollout)?["id"]
        .as_str()?
        .to_owned();
    let row = db
        .query_row(
            "SELECT objective,status,token_budget,tokens_used,time_used_seconds,updated_at_ms \
             FROM thread_goals WHERE thread_id=?1 AND length(objective)<=16384 AND length(status)<=64",
            [thread],
            |row| {
                let mut goal = json!({"objective":row.get::<_, String>(0)?,"status":row.get::<_, String>(1)?,
                    "tokensUsed":row.get::<_, i64>(3)?,"timeUsedSeconds":row.get::<_, i64>(4)?});
                if let Some(budget) = row.get::<_, Option<i64>>(2)? {
                    goal["tokenBudget"] = json!(budget);
                }
                if let Some(updated) =
                    chrono::DateTime::<chrono::Utc>::from_timestamp_millis(row.get(5)?)
                {
                    goal["updatedAt"] = json!(updated.to_rfc3339());
                }
                Ok(goal)
            },
        )
        .optional();
    row.ok()
}

fn timestamp(seconds: f64) -> Result<String> {
    if !seconds.is_finite() {
        return Err(Error::InvalidEvent);
    }
    chrono::DateTime::<chrono::Utc>::from_timestamp_millis((seconds * 1000.0) as i64)
        .map(|time| time.to_rfc3339())
        .ok_or(Error::InvalidEvent)
}

pub fn read_database_page(
    path: &Path,
    agent: TranscriptAgent,
    session_id: &str,
    offset: u64,
    limit: u8,
) -> Result<TranscriptPage> {
    if !(1..=100).contains(&limit)
        || session_id.is_empty()
        || session_id.len() > 256
        || offset > i64::MAX as u64
    {
        return Err(Error::InvalidArgument);
    }
    let connection = open_database_with_length(path, database_length(agent))?;
    if matches!(agent, TranscriptAgent::Opencode)
        && super::opencode_conversation::schema(&connection, session_id)
            .is_ok_and(|kind| kind == super::opencode_conversation::Schema::V1)
    {
        return super::opencode_conversation::records(&connection, session_id, offset, limit);
    }
    let sql=match agent {
        TranscriptAgent::Hermes=>"SELECT id,role,content,tool_call_id,tool_calls,tool_name,timestamp FROM messages WHERE session_id=?1 AND id>=?2 AND active=1 AND compacted=0 ORDER BY id LIMIT 201",
        TranscriptAgent::Opencode=>"SELECT seq,id,type,data,time_created FROM session_message WHERE session_id=?1 AND seq>=?2 ORDER BY seq LIMIT 201",
        TranscriptAgent::Crush=>"SELECT rowid,id,role,parts,created_at,EXISTS(SELECT 1 FROM messages later WHERE later.session_id=?1 AND later.rowid>messages.rowid) FROM messages WHERE session_id=?1 AND rowid>=?2 ORDER BY rowid LIMIT 201",
        TranscriptAgent::OpenClaw=>"SELECT seq,event_json,event_zstd,navigation_type,message_role,created_at FROM transcript_events WHERE session_id=?1 AND seq>=?2 ORDER BY seq LIMIT 201",
        _=>return Err(Error::InvalidArgument),
    };
    let mut statement = connection.prepare(sql)?;
    let mut rows = statement.query(rusqlite::params![session_id, offset as i64])?;
    let mut messages = Vec::new();
    let mut next_offset = offset;
    let mut output_bytes = 0;
    let mut has_more = false;
    let mut examined = 0;
    while let Some(row) = rows.next()? {
        if examined == 200 {
            has_more = true;
            break;
        }
        let cursor: u64 = row
            .get::<_, i64>(0)?
            .try_into()
            .map_err(|_| Error::InvalidEvent)?;
        let message = match agent {
            TranscriptAgent::Hermes => hermes_message(row)?,
            TranscriptAgent::Opencode => opencode_message(row)?,
            TranscriptAgent::OpenClaw => openclaw_message(row)?,
            TranscriptAgent::Crush => match crush_message(row)? {
                CrushRow::Message(message) => message,
                // The newest reply is still being written: keep the cursor on it, as on a half-written line.
                CrushRow::Unfinished => break,
            },
            _ => return Err(Error::InvalidArgument),
        };
        if let Some(message) = message {
            let size = super::message_size(&message)?;
            if size > MAX_PAGE {
                return Err(Error::InvalidEvent);
            }
            if messages.len() == usize::from(limit) || output_bytes + size > MAX_PAGE {
                has_more = true;
                break;
            }
            output_bytes += size;
            messages.push(message);
        }
        next_offset = cursor.checked_add(1).ok_or(Error::InvalidEvent)?;
        examined += 1;
    }
    Ok(TranscriptPage {
        schema_version: 1,
        view: "record_stream",
        agent,
        messages,
        next_offset,
        has_more,
        branch_id: None,
        truncated: false,
        checkpoint: None,
        has_newer: false,
        activity: None,
        queued: Vec::new(),
        work: None,
        session: None,
    })
}

fn hermes_message(row: &rusqlite::Row<'_>) -> Result<Option<Value>> {
    let role: String = row.get(1)?;
    if matches!(role.as_str(), "system" | "session_meta") {
        return Ok(None);
    }
    if !matches!(role.as_str(), "user" | "assistant" | "tool") {
        return Ok(super::events::labelled(
            &format!("hermes-{}", row.get::<_, i64>(0)?),
            &role,
            "",
            &json!(timestamp(row.get(6)?)?),
        ));
    }
    let raw: Option<String> = row.get(2)?;
    let decoded = raw
        .as_deref()
        .and_then(|text| text.strip_prefix("\0json:"))
        .map(serde_json::from_str::<Value>)
        .transpose()
        .map_err(|_| Error::InvalidEvent)?;
    let mut blocks =
        content(&decoded.unwrap_or_else(|| raw.map(Value::String).unwrap_or(Value::Null)));
    if role == "tool" {
        blocks = super::tool_result(blocks, row.get(3)?, row.get(5)?);
    }
    if let Some(raw) = row.get::<_, Option<String>>(4)? {
        let calls: Value = serde_json::from_str(&raw).map_err(|_| Error::InvalidEvent)?;
        for call in calls.as_array().ok_or(Error::InvalidEvent)? {
            blocks.push(block(
                "tool_use",
                string(&call["function"], "arguments").unwrap_or_default(),
                string(call, "id"),
                string(&call["function"], "name"),
            ));
        }
    }
    if blocks.is_empty() {
        return Ok(None);
    }
    Ok(Some(
        json!({"id":format!("hermes-{}",row.get::<_,i64>(0)?),"role":role,"blocks":blocks,"timestamp":timestamp(row.get(6)?)?}),
    ))
}
fn opencode_message(row: &rusqlite::Row<'_>) -> Result<Option<Value>> {
    let role: String = row.get(2)?;
    if !matches!(role.as_str(), "user" | "assistant") {
        return Ok(None);
    }
    let raw: String = row.get(3)?;
    let data: Value = serde_json::from_str(&raw).map_err(|_| Error::InvalidEvent)?;
    let mut blocks = Vec::new();
    if role == "user" {
        if let Some(text) = string(&data, "text") {
            blocks.push(block("text", text, None, None));
        }
        if data["files"]
            .as_array()
            .is_some_and(|files| !files.is_empty())
        {
            blocks.push(block(
                "image",
                "Attachments: view in the host agent terminal".into(),
                None,
                None,
            ));
        }
    } else {
        for item in data["content"].as_array().into_iter().flatten() {
            match item["type"].as_str() {
                Some("text") => {
                    if let Some(text) = string(item, "text") {
                        blocks.push(block("text", text, None, None));
                    }
                }
                Some("reasoning") => {
                    if let Some(text) = string(item, "text") {
                        blocks.push(block("thinking", text, None, None));
                    }
                }
                Some("tool") => {
                    if let Some(input) = item["state"].get("input") {
                        let text = input
                            .as_str()
                            .map(str::to_owned)
                            .unwrap_or_else(|| input.to_string());
                        blocks.push(block(
                            "tool_use",
                            text,
                            string(item, "id"),
                            string(item, "name"),
                        ));
                    }
                    if let Some(output) = item["state"].get("content") {
                        let text = content(output)
                            .iter()
                            .filter_map(|part| part["text"].as_str())
                            .collect::<Vec<_>>()
                            .join("\n");
                        blocks.push(block(
                            "tool_result",
                            text,
                            string(item, "id"),
                            string(item, "name"),
                        ));
                    }
                }
                _ => {}
            }
        }
    }
    if blocks.is_empty() {
        return Ok(None);
    }
    let mut message = json!({"id":row.get::<_,String>(1)?,"role":role,"blocks":blocks,"timestamp":timestamp(row.get::<_,i64>(4)? as f64/1000.0)?});
    opencode_usage(&mut message, &data);
    Ok(Some(message))
}

enum CrushRow {
    Message(Option<Value>),
    Unfinished,
}

/// Crush rewrites a reply's row while it streams and appends a `finish` part when the reply ends.
fn crush_message(row: &rusqlite::Row<'_>) -> Result<CrushRow> {
    let role: String = row.get(2)?;
    if !matches!(role.as_str(), "user" | "assistant" | "tool") {
        return Ok(CrushRow::Message(None));
    }
    let parts: Value =
        serde_json::from_str(&row.get::<_, String>(3)?).map_err(|_| Error::InvalidEvent)?;
    let parts = parts.as_array().ok_or(Error::InvalidEvent)?;
    if role == "assistant"
        && !row.get::<_, bool>(5)?
        && !parts.iter().any(|part| part["type"] == "finish")
    {
        return Ok(CrushRow::Unfinished);
    }
    let mut blocks = Vec::new();
    for part in parts {
        let data = &part["data"];
        match part["type"].as_str() {
            Some("text") => {
                if let Some(text) = string(data, "text").filter(|text| !text.is_empty()) {
                    blocks.push(block("text", text, None, None));
                }
            }
            Some("reasoning") => {
                if let Some(text) = string(data, "thinking").filter(|text| !text.is_empty()) {
                    blocks.push(block("thinking", text, None, None));
                }
            }
            Some("tool_call") => blocks.push(block(
                "tool_use",
                string(data, "input").unwrap_or_default(),
                string(data, "id"),
                string(data, "name"),
            )),
            Some("tool_result") => {
                let mut result = block(
                    "tool_result",
                    string(data, "content").unwrap_or_default(),
                    string(data, "tool_call_id"),
                    string(data, "name"),
                );
                if let Some(failed) = data["is_error"].as_bool() {
                    result["isError"] = json!(failed);
                }
                blocks.push(result);
            }
            Some("binary" | "image_url") => blocks.push(block(
                "image",
                "Attachments: view in the host agent terminal".into(),
                None,
                None,
            )),
            _ => {}
        }
    }
    if blocks.is_empty() {
        return Ok(CrushRow::Message(None));
    }
    Ok(CrushRow::Message(Some(
        json!({"id":row.get::<_,String>(1)?,"role":role,"blocks":blocks,"timestamp":timestamp(row.get::<_,i64>(4)? as f64)?}),
    )))
}

/// OpenClaw stores Pi-shaped events, the large ones zstd-compressed, and drops the body of archived ones.
fn openclaw_message(row: &rusqlite::Row<'_>) -> Result<Option<Value>> {
    let kind: Option<String> = row.get(3)?;
    let plain: Option<String> = row.get(1)?;
    if plain.is_none() && kind.as_deref().is_some_and(|kind| kind != "message") {
        return Ok(None);
    }
    let bytes = match plain {
        Some(text) => Some(text.into_bytes()),
        None => match row.get::<_, Option<Vec<u8>>>(2)? {
            Some(compressed) => unzstd(&compressed)?,
            None => None,
        },
    };
    let seq: i64 = row.get(0)?;
    let Some(bytes) = bytes else {
        let role = match row.get::<_, Option<String>>(4)?.as_deref() {
            Some("user") => "user",
            Some("toolResult") => "tool",
            _ => "assistant",
        };
        let notice =
            "Not shown: this record is too large or archived. Open it in OpenClaw on the host.";
        return Ok(Some(
            json!({"id":format!("openclaw-{seq}"),"role":role,"blocks":[block("text", notice.into(), None, None)],"timestamp":timestamp(row.get::<_,i64>(5)? as f64/1000.0)?}),
        ));
    };
    let record: Value = serde_json::from_slice(&bytes).map_err(|_| Error::InvalidEvent)?;
    Ok(super::normalize(&record, TranscriptAgent::Pi, seq as u64))
}

/// `None` when the record is larger than a transcript line may be.
fn unzstd(compressed: &[u8]) -> Result<Option<Vec<u8>>> {
    let decoder =
        ruzstd::decoding::StreamingDecoder::new(compressed).map_err(|_| Error::InvalidEvent)?;
    let mut bytes = Vec::new();
    decoder
        .take(MAX_LINE + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| Error::InvalidEvent)?;
    Ok((bytes.len() as u64 <= MAX_LINE).then_some(bytes))
}

pub(super) fn opencode_usage(message: &mut Value, data: &Value) {
    let mut usage = serde_json::Map::new();
    for (pointer, key) in [
        ("/tokens/input", "inputTokens"),
        ("/tokens/output", "outputTokens"),
        ("/tokens/cache/read", "cacheReadTokens"),
        ("/tokens/cache/write", "cacheWriteTokens"),
    ] {
        if let Some(count) = data.pointer(pointer).and_then(Value::as_u64) {
            usage.insert(key.into(), json!(count));
        }
    }
    if !usage.is_empty() {
        message["usage"] = json!(usage);
    }
}

/// OpenCode's own database under its XDG data directory.
pub(super) fn opencode_database() -> Option<PathBuf> {
    std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .or_else(|| dirs::home_dir().map(|home| home.join(".local/share")))
        .map(|data| data.join("opencode").join("opencode.db"))
}

pub(super) fn discover_database(
    agent: TranscriptAgent,
    root: Option<&Path>,
    limit: u8,
) -> Result<Discovery> {
    let paths = database_paths(agent, root)?;
    let mut discovery = Discovery {
        schema_version: 1,
        agent,
        sessions: Vec::new(),
        truncated: false,
    };
    // One project's unreadable database must not hide the others; a single one still reports its error.
    let several = paths.len() > 1;
    for path in paths {
        match database_sessions(agent, &path, limit) {
            Ok(sessions) => {
                discovery.truncated |= sessions.len() > usize::from(limit);
                discovery.sessions.extend(sessions);
            }
            Err(_) if several => discovery.truncated = true,
            Err(error) => return Err(error),
        }
    }
    discovery
        .sessions
        .sort_by_key(|session| std::cmp::Reverse(session.modified));
    discovery.truncated |= discovery.sessions.len() > usize::from(limit);
    discovery.sessions.truncate(usize::from(limit));
    Ok(discovery)
}

fn database_length(agent: TranscriptAgent) -> i32 {
    // OpenClaw keeps compressed events of up to 4 MiB.
    if matches!(agent, TranscriptAgent::OpenClaw) {
        (MAX_LINE * 17) as i32
    } else {
        (MAX_LINE * 2) as i32
    }
}

fn variable(name: &str) -> Option<PathBuf> {
    std::env::var_os(name)
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
}

/// Crush keeps one database in each project; its global data directory lists the projects.
fn crush_databases() -> Result<Vec<PathBuf>> {
    let data = variable("CRUSH_GLOBAL_DATA")
        .or_else(|| variable("XDG_DATA_HOME").map(|data| data.join("crush")))
        .or_else(|| {
            #[cfg(windows)]
            {
                dirs::data_local_dir().map(|data| data.join("crush"))
            }
            #[cfg(not(windows))]
            {
                dirs::home_dir().map(|home| home.join(".local/share/crush"))
            }
        })
        .ok_or(Error::InvalidArgument)?;
    let index = data.join("projects.json");
    if !index.try_exists()? {
        return Ok(Vec::new());
    }
    let mut bytes = Vec::new();
    open_transcript(&index)?
        .take(MAX_LINE * 4)
        .read_to_end(&mut bytes)?;
    let index: Value = serde_json::from_slice(&bytes).map_err(|_| Error::InvalidEvent)?;
    Ok(index["projects"]
        .as_array()
        .ok_or(Error::InvalidEvent)?
        .iter()
        .filter_map(|project| {
            // `join` keeps an absolute `data_dir` as it is.
            let data = Path::new(project["path"].as_str()?).join(project["data_dir"].as_str()?);
            Some(data.join("crush.db"))
        })
        .take(100)
        .collect())
}

/// One database for each OpenClaw agent under its state directory.
fn openclaw_databases() -> Result<Vec<PathBuf>> {
    let agents = variable("OPENCLAW_STATE_DIR")
        .or_else(|| dirs::home_dir().map(|home| home.join(".openclaw")))
        .ok_or(Error::InvalidArgument)?
        .join("agents");
    if !agents.try_exists()? {
        return Ok(Vec::new());
    }
    let mut paths = Vec::new();
    for entry in std::fs::read_dir(agents)?.take(100) {
        paths.push(entry?.path().join("agent").join("openclaw-agent.sqlite"));
    }
    Ok(paths)
}

fn database_paths(agent: TranscriptAgent, root: Option<&Path>) -> Result<Vec<PathBuf>> {
    let filename = match agent {
        TranscriptAgent::Hermes => "state.db",
        TranscriptAgent::Opencode => "opencode.db",
        TranscriptAgent::Crush => "crush.db",
        TranscriptAgent::OpenClaw => "openclaw-agent.sqlite",
        _ => return Err(Error::InvalidArgument),
    };
    Ok(match root {
        Some(root) if root.is_dir() => vec![root.join(filename)],
        Some(root) => vec![root.to_path_buf()],
        None => match agent {
            TranscriptAgent::Hermes => vec![variable("HERMES_HOME")
                .or_else(|| {
                    #[cfg(windows)]
                    {
                        dirs::data_local_dir().map(|home| home.join("hermes"))
                    }
                    #[cfg(not(windows))]
                    {
                        dirs::home_dir().map(|home| home.join(".hermes"))
                    }
                })
                .ok_or(Error::InvalidArgument)?
                .join(filename)],
            TranscriptAgent::Opencode => {
                vec![opencode_database().ok_or(Error::InvalidArgument)?]
            }
            TranscriptAgent::Crush => crush_databases()?,
            TranscriptAgent::OpenClaw => openclaw_databases()?,
            _ => return Err(Error::InvalidArgument),
        },
    })
}

/// Up to one more than `limit`, so the caller can tell that the list was cut.
fn database_sessions(
    agent: TranscriptAgent,
    path: &Path,
    limit: u8,
) -> Result<Vec<DiscoveredSession>> {
    let mut sessions = Vec::new();
    if !path.try_exists()? {
        return Ok(sessions);
    }
    let path_text = path
        .to_str()
        .filter(|text| text.len() <= 4096)
        .ok_or(Error::InvalidArgument)?;
    let connection = open_database(path)?;
    let opencode_sql = if matches!(agent, TranscriptAgent::Opencode) {
        let v1 = super::opencode_conversation::table(&connection, "session")?;
        let v2 = super::opencode_conversation::table(&connection, "session_v2")?;
        match (v1, v2) {
            (true, true) => "SELECT id,substr(COALESCE(title,id),1,512),time_updated/1000.0 FROM (SELECT id,title,time_updated FROM session_v2 UNION ALL SELECT id,title,time_updated FROM session WHERE NOT EXISTS(SELECT 1 FROM session_v2 WHERE session_v2.id=session.id)) ORDER BY time_updated DESC LIMIT ?1",
            (true, false) => "SELECT id,substr(COALESCE(title,id),1,512),time_updated/1000.0 FROM session ORDER BY time_updated DESC LIMIT ?1",
            (false, true) => "SELECT id,substr(COALESCE(title,id),1,512),time_updated/1000.0 FROM session_v2 ORDER BY time_updated DESC LIMIT ?1",
            _ => return Err(Error::InvalidEvent),
        }
    } else {
        ""
    };
    let sql=match agent {
        TranscriptAgent::Hermes=>"SELECT id,substr(COALESCE(title,id),1,512),COALESCE(last_activity_at,started_at) FROM sessions WHERE hidden=0 ORDER BY COALESCE(last_activity_at,started_at) DESC LIMIT ?1",
        TranscriptAgent::Opencode=>opencode_sql,
        // A sub-agent's or a title request's session has a parent.
        TranscriptAgent::Crush=>"SELECT id,substr(COALESCE(title,id),1,512),updated_at*1.0 FROM sessions WHERE COALESCE(parent_session_id,'')='' ORDER BY updated_at DESC LIMIT ?1",
        TranscriptAgent::OpenClaw=>"SELECT w.session_id,substr(COALESCE(n.label,n.display_name,w.session_key),1,512),COALESCE(w.transcript_updated_at,w.updated_at)/1000.0 FROM session_windows w LEFT JOIN session_nodes n ON n.session_key=w.session_key ORDER BY COALESCE(w.transcript_updated_at,w.updated_at) DESC LIMIT ?1",
        _=>return Err(Error::InvalidArgument),
    };
    let mut statement = connection.prepare(sql)?;
    let mut rows = statement.query([u16::from(limit) + 1])?;
    let metadata = std::fs::metadata(path)?;
    while let Some(row) = rows.next()? {
        let id: String = row.get(0)?;
        if id.is_empty() || id.len() > 256 {
            return Err(Error::InvalidEvent);
        }
        let updated: f64 = row.get(2)?;
        sessions.push(DiscoveredSession {
            path: path_text.into(),
            name: row.get(1)?,
            modified_at: timestamp(updated)?,
            bytes: metadata.len(),
            modified: SystemTime::UNIX_EPOCH + Duration::from_millis((updated * 1000.0) as u64),
            session_id: Some(id),
        });
    }
    Ok(sessions)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A reader that a loaded runner leaves descheduled for longer than the budget is not a runaway query.
    #[cfg(unix)]
    #[test]
    fn a_descheduled_reader_is_not_charged_its_wait_against_the_query_budget() {
        let directory = lazysh_common::test_support::private_tempdir();
        let path = directory.path().join("opencode.db");
        Connection::open(&path)
            .unwrap()
            .execute_batch("CREATE TABLE message(id TEXT)")
            .unwrap();
        let connection = open_database(&path).unwrap();
        // Sleeping spends no CPU, as a starved thread spends none while it waits for its turn.
        std::thread::sleep(QUERY_BUDGET + Duration::from_millis(200));
        // Enough opcodes to reach the progress handler, far fewer than its step budget.
        let counted: i64 = connection
            .query_row(
                "WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<50000) SELECT count(*) FROM n",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(counted, 50000);
    }
}
