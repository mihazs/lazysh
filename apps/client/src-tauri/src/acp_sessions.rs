//! Guarded per-host ACP stream handles. No Agent view integration.
use crate::{
    acp_transport::AcpTransport,
    app_lock::{AccessLease, Guarded, GuardedError},
    host::Host,
    local::LocalState,
    ssh::{self, AppState, Result, SshError},
};
use lazysh_common::acp_form::AcpForm;
use serde::Serialize;
use serde_json::{json, Value};
use std::{collections::HashMap, sync::Arc, time::Duration};
use tauri::State;
use tokio::sync::Mutex;

const MAX_FRAME: usize = 64 * 1024;
const MAX_SESSIONS: usize = 4;
// A companion of any version takes this much text in one `prompt` frame.
const WHOLE_PROMPT: usize = MAX_FRAME / 2;
// JSON escapes one byte into at most six, so a part of an eighth of a frame always fits.
const PROMPT_PART: usize = MAX_FRAME / 8;
// An older companion rejects the flag and exits 2, which reads as `PARTS_MISSING`.
const PARTS_PROBE: &str = "lazysh-agent antigravity-acp-stream --prompt-parts --help";
const PARTS_MISSING: &str = "lazysh-acp-prompt-parts-companion-required-v1";
type Protected<T> = std::result::Result<Guarded<T>, GuardedError<SshError>>;

#[derive(Default)]
pub struct AcpSessions(
    Mutex<HashMap<String, Arc<Session>>>,
    Mutex<HashMap<String, ClosedSession>>,
);
struct ClosedSession {
    host: String,
    cwd: String,
    generation: u64,
    provider_session: String,
    permission_enabled: bool,
    expires: tokio::time::Instant,
}

struct Session {
    host: String,
    cwd: String,
    generation: u64,
    provider_session: String,
    stream: AcpTransport,
    pending: Mutex<Vec<u8>>,
    permissions: Mutex<PermissionState>,
    permission_enabled: bool,
    form_enabled: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Opened {
    id: String,
    session_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    entries: Option<Value>,
}

#[derive(Default)]
struct PermissionState {
    active: bool,
    cancelling: bool,
    pending: Option<Permission>,
    settled_token: Option<String>,
    form: Option<FormRequest>,
    settled_form: Option<String>,
}
struct Permission {
    token: String,
    options: Vec<String>,
    deadline: tokio::time::Instant,
}
struct FormRequest {
    schema: AcpForm,
    token: String,
    deadline: tokio::time::Instant,
}

fn bounded_string(value: Option<&Value>, max: usize) -> Option<&str> {
    value?
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= max && !s.chars().any(char::is_control))
}
fn request_identity(request: &Value) -> Result<(String, tokio::time::Instant)> {
    let token = bounded_string(request.get("token"), 64).ok_or_else(invalid)?;
    uuid::Uuid::parse_str(token).map_err(|_| invalid())?;
    let seconds = request
        .get("expiresInSeconds")
        .and_then(Value::as_u64)
        .filter(|s| (1..=60).contains(s))
        .ok_or_else(invalid)?;
    Ok((
        token.to_owned(),
        tokio::time::Instant::now() + Duration::from_secs(seconds),
    ))
}
fn closed_token<'a>(request: &'a Value, reasons: &[&str]) -> Result<&'a str> {
    if !exact_keys(request, &["token", "reason"])
        || !request
            .get("reason")
            .and_then(Value::as_str)
            .is_some_and(|reason| reasons.contains(&reason))
    {
        return Err(invalid());
    }
    bounded_string(request.get("token"), 64).ok_or_else(invalid)
}
impl PermissionState {
    fn available(&self) -> bool {
        self.active
            && !self.cancelling
            && self.pending.is_none()
            && self.settled_token.is_none()
            && self.form.is_none()
            && self.settled_form.is_none()
    }
    fn receipt(&mut self, value: &Value) -> Result<()> {
        let kind = value.get("type").and_then(Value::as_str);
        if matches!(
            kind,
            Some("permission" | "permissionClosed" | "form" | "formClosed")
        ) && !exact_keys(value, &["type", "sessionId", "request"])
        {
            return Err(invalid());
        }
        match kind {
            Some("permission") => {
                if !self.available() {
                    return Err(invalid());
                }
                let request = value.get("request").ok_or_else(invalid)?;
                if !exact_keys(
                    request,
                    &[
                        "token",
                        "title",
                        "toolCallId",
                        "input",
                        "options",
                        "expiresInSeconds",
                    ],
                ) {
                    return Err(invalid());
                }
                let (token, deadline) = request_identity(request)?;
                bounded_string(request.get("title"), 1000).ok_or_else(invalid)?;
                bounded_string(request.get("toolCallId"), 256).ok_or_else(invalid)?;
                let input = request
                    .get("input")
                    .filter(|v| !v.is_null())
                    .ok_or_else(invalid)?;
                if serde_json::to_vec(input).map_err(|_| invalid())?.len() > 8192 {
                    return Err(invalid());
                }
                let options = request
                    .get("options")
                    .and_then(Value::as_array)
                    .filter(|a| !a.is_empty() && a.len() <= 8)
                    .ok_or_else(invalid)?;
                let mut ids = Vec::new();
                for option in options {
                    if !exact_keys(option, &["id", "name", "kind"])
                        || !matches!(
                            option.get("kind").and_then(Value::as_str),
                            Some("allow_once" | "reject_once")
                        )
                    {
                        return Err(invalid());
                    }
                    bounded_string(option.get("name"), 200).ok_or_else(invalid)?;
                    let id = bounded_string(option.get("id"), 200).ok_or_else(invalid)?;
                    if ids.iter().any(|x| x == id) {
                        return Err(invalid());
                    }
                    ids.push(id.to_owned());
                }
                self.pending = Some(Permission {
                    token,
                    options: ids,
                    deadline,
                });
            }
            Some("permissionClosed") => {
                let request = value.get("request").ok_or_else(invalid)?;
                let token = closed_token(request, &["selected", "expired", "cancelled"])?;
                if !self.pending.as_ref().is_some_and(|p| p.token == token)
                    && self.settled_token.as_deref() != Some(token)
                {
                    return Err(invalid());
                }
                self.pending = None;
                self.settled_token = None;
            }
            Some("form") => {
                if !self.available() {
                    return Err(invalid());
                }
                let request = value.get("request").ok_or_else(invalid)?;
                if !exact_keys(
                    request,
                    &[
                        "token",
                        "message",
                        "toolCallId",
                        "schema",
                        "expiresInSeconds",
                    ],
                ) {
                    return Err(invalid());
                }
                let (token, deadline) = request_identity(request)?;
                bounded_string(request.get("message"), 2000).ok_or_else(invalid)?;
                if let Some(tool) = request.get("toolCallId").filter(|v| !v.is_null()) {
                    bounded_string(Some(tool), 256).ok_or_else(invalid)?;
                }
                let schema = request
                    .get("schema")
                    .and_then(AcpForm::parse)
                    .ok_or_else(invalid)?;
                self.form = Some(FormRequest {
                    schema,
                    token,
                    deadline,
                });
            }
            Some("formClosed") => {
                let request = value.get("request").ok_or_else(invalid)?;
                let token = closed_token(
                    request,
                    &[
                        "accept",
                        "decline",
                        "cancel",
                        "cancelled",
                        "expired",
                        "ended",
                    ],
                )?;
                if !self.form.as_ref().is_some_and(|p| p.token == token)
                    && self.settled_form.as_deref() != Some(token)
                {
                    return Err(invalid());
                }
                self.form = None;
                self.settled_form = None;
            }
            Some("finished") => {
                self.active = false;
                self.cancelling = false;
                self.pending = None;
                self.settled_token = None;
                self.form = None;
                self.settled_form = None;
            }
            _ => {}
        }
        Ok(())
    }
    fn take(&mut self, token: &str, option: &str) -> Result<()> {
        if !self.active
            || self.cancelling
            || !self.pending.as_ref().is_some_and(|p| {
                p.token == token
                    && p.deadline > tokio::time::Instant::now()
                    && p.options.iter().any(|o| o == option)
            })
        {
            return Err(invalid());
        }
        self.settled_token = Some(token.to_owned());
        self.pending = None;
        Ok(())
    }
    fn take_form(&mut self, token: &str, action: &str, content: Option<&Value>) -> Result<()> {
        let valid_content = match (action, content) {
            ("accept", Some(value)) => self
                .form
                .as_ref()
                .is_some_and(|form| form.schema.validate(value)),
            ("decline" | "cancel", None) => true,
            _ => false,
        };
        if !self.active
            || self.cancelling
            || !self
                .form
                .as_ref()
                .is_some_and(|p| p.token == token && p.deadline > tokio::time::Instant::now())
        {
            return Err(invalid());
        }
        if !valid_content {
            return Err(SshError::new(
                "invalid_form_answer",
                "Form answer does not match the request",
            ));
        }
        self.settled_form = Some(token.to_owned());
        self.form = None;
        Ok(())
    }
}

fn invalid() -> SshError {
    SshError::new("invalid_input", "Invalid ACP session or frame")
}

impl AcpSessions {
    pub(crate) async fn cancel_for_lock(&self) {
        let mut entries = self.0.lock().await;
        for entry in entries.values() {
            entry.stream.close();
        }
        entries.clear();
        self.1.lock().await.clear();
    }
    #[cfg(test)]
    pub(crate) async fn insert_test(&self, access: &AccessLease, host: &str, stream: AcpTransport) {
        self.insert_test_mode(access, host, stream, false).await;
    }
    #[cfg(test)]
    pub(crate) async fn insert_test_mode(
        &self,
        access: &AccessLease,
        host: &str,
        stream: AcpTransport,
        enabled: bool,
    ) {
        self.0.lock().await.insert(
            "fixture".into(),
            Arc::new(Session {
                host: host.into(),
                cwd: "/owned".into(),
                generation: access.generation(),
                provider_session: "owned-session".into(),
                stream,
                pending: Mutex::new(Vec::new()),
                permissions: Mutex::new(PermissionState::default()),
                permission_enabled: enabled,
                form_enabled: enabled,
            }),
        );
    }
    async fn close(
        &self,
        access: &AccessLease,
        host: &str,
        id: &str,
        remember: bool,
    ) -> Result<Option<u64>> {
        let entry = self.owned(access, host, id).await?;
        let mut permissions = entry.permissions.lock().await;
        let idle = !permissions.active;
        permissions.active = false;
        permissions.pending = None;
        permissions.form = None;
        let mut entries = self.0.lock().await;
        let mut closed = self.1.lock().await;
        let retained_for = access.with_current(|| {
            if entries.remove(id).is_some() && remember && idle {
                let now = tokio::time::Instant::now();
                closed.retain(|_, receipt| receipt.expires > now);
                if closed.len() < MAX_SESSIONS {
                    let lifetime = Duration::from_secs(300);
                    closed.insert(
                        id.to_owned(),
                        ClosedSession {
                            host: entry.host.clone(),
                            cwd: entry.cwd.clone(),
                            generation: entry.generation,
                            provider_session: entry.provider_session.clone(),
                            permission_enabled: entry.permission_enabled,
                            expires: now + lifetime,
                        },
                    );
                    return Some(lifetime.as_secs());
                }
            }
            None
        });
        entry.stream.close();
        Ok(retained_for?)
    }

    async fn take_closed(
        &self,
        access: &AccessLease,
        host: &str,
        cwd: &str,
        id: &str,
    ) -> Result<ClosedSession> {
        let mut closed = self.1.lock().await;
        access.with_current(|| {
            let receipt = closed.get(id).ok_or_else(invalid)?;
            if receipt.host != host
                || receipt.cwd != cwd
                || receipt.generation != access.generation()
                || receipt.expires <= tokio::time::Instant::now()
            {
                return Err(invalid());
            }
            closed.remove(id).ok_or_else(invalid)
        })?
    }

    async fn owned(&self, access: &AccessLease, host: &str, id: &str) -> Result<Arc<Session>> {
        access.check()?;
        let entry = self.0.lock().await.get(id).cloned().ok_or_else(invalid)?;
        if entry.host != host || entry.generation != access.generation() {
            return Err(invalid());
        }
        Ok(entry)
    }
}

async fn frame(stream: &AcpTransport, pending: &mut Vec<u8>) -> Result<Value> {
    loop {
        if let Some(end) = pending.iter().position(|b| *b == b'\n') {
            let bytes: Vec<_> = pending.drain(..=end).collect();
            return serde_json::from_slice(&bytes).map_err(|_| invalid());
        }
        let data = stream
            .next()
            .await?
            .ok_or_else(|| SshError::new("disconnected", "ACP stream closed"))?;
        if pending.len().saturating_add(data.len()) > MAX_FRAME {
            return Err(invalid());
        }
        pending.extend(data);
    }
}

fn exact_keys(value: &Value, expected: &[&str]) -> bool {
    value.as_object().is_some_and(|object| {
        object.len() == expected.len() && expected.iter().all(|key| object.contains_key(*key))
    })
}

fn valid_frame(value: &Value, session: &str) -> bool {
    if value.get("sessionId").and_then(Value::as_str) != Some(session) {
        return false;
    }
    match value.get("type").and_then(Value::as_str) {
        Some("accepted") => {
            exact_keys(value, &["type", "sessionId", "action"])
                && matches!(
                    value.get("action").and_then(Value::as_str),
                    Some("prompt" | "cancel")
                )
        }
        Some("update") => {
            exact_keys(value, &["type", "sessionId", "event"])
                && value.pointer("/event/id").is_none()
                && value.pointer("/event/error").is_none()
                && value.pointer("/event/result").is_none()
                && value.pointer("/event/jsonrpc").and_then(Value::as_str) == Some("2.0")
                && value.pointer("/event/method").and_then(Value::as_str) == Some("session/update")
                && value
                    .pointer("/event/params/sessionId")
                    .and_then(Value::as_str)
                    == Some(session)
                && value
                    .pointer("/event/params/update")
                    .is_some_and(Value::is_object)
        }
        Some("resumed" | "resumeUnavailable") => exact_keys(value, &["type", "sessionId"]),
        Some("replayed") => {
            exact_keys(value, &["type", "sessionId", "entries"])
                && value
                    .get("entries")
                    .and_then(Value::as_array)
                    .is_some_and(|entries| {
                        entries.len() <= 256
                            && entries.iter().all(|entry| {
                                exact_keys(entry, &["role", "text"])
                                    && matches!(
                                        entry.get("role").and_then(Value::as_str),
                                        Some("user" | "agent")
                                    )
                                    && entry.get("text").is_some_and(Value::is_string)
                            })
                    })
        }

        Some("permission" | "permissionClosed" | "form" | "formClosed") => true,
        Some("finished") => {
            exact_keys(value, &["type", "sessionId", "result"])
                && matches!(
                    value.pointer("/result/stopReason").and_then(Value::as_str),
                    Some("end_turn" | "max_tokens" | "max_turn_requests" | "refusal" | "cancelled")
                )
        }
        _ => false,
    }
}

async fn send(stream: &AcpTransport, value: Value) -> Result<()> {
    let mut bytes = serde_json::to_vec(&value).map_err(|_| invalid())?;
    bytes.push(b'\n');
    stream.send(bytes).await
}

async fn handshake(stream: &AcpTransport, start: &Value) -> Result<(Value, Vec<u8>)> {
    send(stream, start.clone()).await?;
    let mut pending = Vec::new();
    let ready = tokio::time::timeout(Duration::from_secs(12), frame(stream, &mut pending))
        .await
        .map_err(|_| SshError::new("timeout", "ACP session did not start"))??;
    Ok((ready, pending))
}

/// Opens with question forms, then without them: a companion too old to know `--forms` ends
/// before its first frame. Returns whether the stream offers forms.
pub(crate) async fn start_stream<F: std::future::Future<Output = Result<AcpTransport>>>(
    open: impl Fn(bool) -> F,
    start: &Value,
) -> Result<(AcpTransport, bool, Value, Vec<u8>)> {
    let mut forms = true;
    loop {
        let stream = open(forms).await?;
        match handshake(&stream, start).await {
            Ok((ready, pending)) => return Ok((stream, forms, ready, pending)),
            Err(error) if forms && error.kind != "timeout" => forms = false,
            Err(error) => return Err(error),
        }
    }
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn acp_open(
    access: AccessLease,
    state: State<'_, AppState>,
    local: State<'_, LocalState>,
    sessions: State<'_, AcpSessions>,
    host_session: String,
    cwd: String,
    permissions: Option<bool>,
    previous: Option<String>,
) -> Protected<Opened> {
    access
        .run(async {
            ssh::check_path(&cwd)?;
            let host = Host::resolve(&state, &local, &host_session, &access).await?;
            let restored = if let Some(previous) = previous {
                Some(
                    sessions
                        .take_closed(&access, &host_session, &cwd, &previous)
                        .await?,
                )
            } else {
                None
            };
            let permissions = restored.as_ref().map_or_else(
                || permissions.unwrap_or(false),
                |receipt| receipt.permission_enabled,
            );
            let mut start = json!({"type":"start","cwd":cwd});
            if let Some(receipt) = &restored {
                start["sessionId"] = json!(receipt.provider_session);
            }
            let (stream, forms, ready, mut pending) = start_stream(
                |forms| AcpTransport::open(&host, &access, permissions, forms),
                &start,
            )
            .await?;
            if !exact_keys(&ready, &["type", "schemaVersion", "sessionId"])
                || ready.get("type").and_then(Value::as_str) != Some("ready")
                || ready.get("schemaVersion").and_then(Value::as_u64) != Some(1)
            {
                return Err(invalid());
            }
            let provider_session = ready
                .get("sessionId")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty() && s.len() <= 4096)
                .ok_or_else(invalid)?
                .to_owned();
            let replayed = if let Some(receipt) = restored {
                if receipt.provider_session != provider_session {
                    return Err(invalid());
                }
                let replay =
                    tokio::time::timeout(Duration::from_secs(5), frame(&stream, &mut pending))
                        .await
                        .map_err(|_| SshError::new("timeout", "ACP history did not load"))??;
                if replay["type"] != "replayed" || !valid_frame(&replay, &provider_session) {
                    return Err(invalid());
                }
                Some(replay["entries"].clone())
            } else {
                None
            };
            let id = uuid::Uuid::new_v4().to_string();
            let entry = Arc::new(Session {
                host: host_session,
                cwd,
                generation: access.generation(),
                provider_session: provider_session.clone(),
                stream,
                pending: Mutex::new(pending),
                permissions: Mutex::new(PermissionState::default()),
                permission_enabled: permissions,
                form_enabled: forms,
            });
            let mut entries = sessions.0.lock().await;
            access.with_current(|| {
                if entries.len() >= MAX_SESSIONS {
                    return Err(SshError::new("busy", "Too many ACP sessions"));
                }
                entries.insert(id.clone(), entry);
                Ok(Opened {
                    id,
                    session_id: provider_session,
                    entries: replayed,
                })
            })?
        })
        .await
}

/// The frames of one prompt: `promptPart` slices ahead of the `prompt` that submits them.
fn prompt_frames(session: &str, mut text: &str) -> Vec<Value> {
    let mut frames = Vec::new();
    if text.len() > WHOLE_PROMPT {
        while text.len() > PROMPT_PART {
            let mut end = PROMPT_PART;
            while !text.is_char_boundary(end) {
                end -= 1;
            }
            let (part, rest) = text.split_at(end);
            frames.push(json!({"type":"promptPart","sessionId":session,"text":part}));
            text = rest;
        }
    }
    frames.push(json!({"type":"prompt","sessionId":session,"text":text}));
    frames
}

#[tauri::command]
pub async fn acp_prompt(
    access: AccessLease,
    state: State<'_, AppState>,
    local: State<'_, LocalState>,
    sessions: State<'_, AcpSessions>,
    host_session: String,
    id: String,
    text: String,
) -> Protected<()> {
    access
        .run(async {
            let entry = sessions.owned(&access, &host_session, &id).await?;
            if text.is_empty() {
                return Err(invalid());
            }
            if text.len() > WHOLE_PROMPT {
                let host = Host::resolve(&state, &local, &host_session, &access).await?;
                let probe = host
                    .companion_required(&access, PARTS_PROBE.into(), PARTS_MISSING)
                    .await?;
                if probe.trim() == PARTS_MISSING {
                    return Err(SshError::new(
                        "companion_outdated",
                        "Update the companion to send this message",
                    ));
                }
            }
            let mut permissions = entry.permissions.lock().await;
            if permissions.active {
                return Err(invalid());
            }
            for frame in prompt_frames(&entry.provider_session, &text) {
                send(&entry.stream, frame).await?;
            }
            permissions.active = true;
            permissions.cancelling = false;
            Ok(())
        })
        .await
}

#[tauri::command]
pub async fn acp_cancel(
    access: AccessLease,
    sessions: State<'_, AcpSessions>,
    host_session: String,
    id: String,
) -> Protected<()> {
    access
        .run(async {
            let entry = sessions.owned(&access, &host_session, &id).await?;
            let mut permissions = entry.permissions.lock().await;
            if let Some(request) = permissions.pending.take() {
                permissions.settled_token = Some(request.token);
            }
            if let Some(request) = permissions.form.take() {
                permissions.settled_form = Some(request.token);
            }
            permissions.cancelling = true;
            send(
                &entry.stream,
                json!({"type":"cancel","sessionId":entry.provider_session}),
            )
            .await
        })
        .await
}

async fn resume(
    sessions: &AcpSessions,
    access: &AccessLease,
    host: &str,
    id: &str,
    history: bool,
) -> Result<()> {
    let entry = sessions.owned(access, host, id).await?;
    let mut request = json!({"type":"resume","sessionId":entry.provider_session});
    if history {
        request["history"] = json!(true);
    }
    send(&entry.stream, request).await
}

#[tauri::command]
pub async fn acp_resume(
    access: AccessLease,
    sessions: State<'_, AcpSessions>,
    host_session: String,
    id: String,
    history: Option<bool>,
) -> Protected<()> {
    access
        .run(resume(
            &sessions,
            &access,
            &host_session,
            &id,
            history.unwrap_or(false),
        ))
        .await
}

#[tauri::command]
pub async fn acp_next(
    access: AccessLease,
    sessions: State<'_, AcpSessions>,
    host_session: String,
    id: String,
) -> Protected<Value> {
    access
        .run(async {
            let entry = sessions.owned(&access, &host_session, &id).await?;
            let mut pending = entry.pending.lock().await;
            let result = match frame(&entry.stream, &mut pending).await {
                Ok(value) if valid_frame(&value, &entry.provider_session) => {
                    let is_permission = matches!(
                        value.get("type").and_then(Value::as_str),
                        Some("permission" | "permissionClosed")
                    );
                    let is_form = matches!(
                        value.get("type").and_then(Value::as_str),
                        Some("form" | "formClosed")
                    );
                    if (is_permission && !entry.permission_enabled)
                        || (is_form && !entry.form_enabled)
                    {
                        Err(invalid())
                    } else {
                        entry
                            .permissions
                            .lock()
                            .await
                            .receipt(&value)
                            .map(|()| value)
                    }
                }
                _ => Err(invalid()),
            };
            if result.is_err() {
                entry.stream.close();
                sessions.0.lock().await.remove(&id);
            }
            result
        })
        .await
}

#[tauri::command]
pub async fn acp_decide(
    access: AccessLease,
    sessions: State<'_, AcpSessions>,
    host_session: String,
    id: String,
    token: String,
    option: String,
) -> Protected<()> {
    access.run(async {
        let entry = sessions.owned(&access, &host_session, &id).await?;
        if !entry.permission_enabled { return Err(invalid()); }
        let mut permissions = entry.permissions.lock().await;
        permissions.take(&token, &option)?;
        if let Err(error) = send(&entry.stream, json!({"type":"decide","sessionId":entry.provider_session,"token":token,"option":option})).await {
            entry.stream.close();
            return Err(error);
        }
        Ok(())
    }).await
}

#[tauri::command]
pub async fn acp_answer_form(
    access: AccessLease,
    sessions: State<'_, AcpSessions>,
    host_session: String,
    id: String,
    token: String,
    action: String,
    content: Option<Value>,
) -> Protected<()> {
    access.run(async {
        let entry = sessions.owned(&access, &host_session, &id).await?;
        if !entry.form_enabled { return Err(invalid()); }
        let mut state = entry.permissions.lock().await;
        state.take_form(&token, &action, content.as_ref())?;
        if let Err(error) = send(&entry.stream, json!({"type":"formAnswer","sessionId":entry.provider_session,"token":token,"action":action,"content":content})).await {
            entry.stream.close();
            return Err(error);
        }
        Ok(())
    }).await
}

#[tauri::command]
pub async fn acp_close(
    access: AccessLease,
    sessions: State<'_, AcpSessions>,
    host_session: String,
    id: String,
    remember: Option<bool>,
) -> Protected<Option<u64>> {
    access
        .run(sessions.close(&access, &host_session, &id, remember.unwrap_or(false)))
        .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app_lock::AccessState;

    async fn retained(sessions: &AcpSessions, access: &AccessLease, expires: tokio::time::Instant) {
        sessions.1.lock().await.insert(
            "receipt".into(),
            ClosedSession {
                host: "host-a".into(),
                cwd: "/owned/project".into(),
                generation: access.generation(),
                provider_session: "provider-session".into(),
                permission_enabled: true,
                expires,
            },
        );
    }

    async fn restore_fixture() -> (AcpSessions, AccessState, AccessLease) {
        let sessions = AcpSessions::default();
        let authority = AccessState::disabled();
        let access = authority.lease(None).unwrap();
        retained(
            &sessions,
            &access,
            tokio::time::Instant::now() + Duration::from_secs(60),
        )
        .await;
        (sessions, authority, access)
    }

    #[test]
    fn long_prompt_splits_into_frames_that_each_fit_and_join_back() {
        let text = |frames: &[Value]| {
            frames
                .iter()
                .map(|frame| frame["text"].as_str().unwrap())
                .collect::<String>()
        };
        let short = "a".repeat(WHOLE_PROMPT);
        assert_eq!(prompt_frames("s", &short).len(), 1);
        // Control characters take six JSON bytes each; `é` straddles a part boundary.
        let long = format!("x{}{}", "é".repeat(WHOLE_PROMPT), "\u{1}".repeat(MAX_FRAME));
        let frames = prompt_frames("s", &long);
        assert_eq!(text(&frames), long);
        assert_eq!(frames.last().unwrap()["type"], "prompt");
        for frame in &frames[..frames.len() - 1] {
            assert_eq!(frame["type"], "promptPart");
        }
        for frame in &frames {
            assert!(serde_json::to_vec(frame).unwrap().len() < MAX_FRAME);
        }
    }

    #[tokio::test]
    async fn restore_receipt_binds_host_and_project_and_is_one_use() {
        let (sessions, _authority, access) = restore_fixture().await;
        assert!(sessions
            .take_closed(&access, "host-b", "/owned/project", "receipt")
            .await
            .is_err());
        assert!(sessions
            .take_closed(&access, "host-a", "/owned/other", "receipt")
            .await
            .is_err());
        assert!(sessions
            .take_closed(&access, "host-a", "/owned/project", "missing")
            .await
            .is_err());
        let receipt = sessions
            .take_closed(&access, "host-a", "/owned/project", "receipt")
            .await
            .unwrap();
        assert_eq!(receipt.provider_session, "provider-session");
        assert!(receipt.permission_enabled);
        assert!(sessions
            .take_closed(&access, "host-a", "/owned/project", "receipt")
            .await
            .is_err());
    }

    #[tokio::test]
    async fn restore_receipt_rejects_expiry_revocation_and_clear() {
        let (sessions, authority, access) = restore_fixture().await;
        retained(&sessions, &access, tokio::time::Instant::now()).await;
        assert!(sessions
            .take_closed(&access, "host-a", "/owned/project", "receipt")
            .await
            .is_err());
        retained(
            &sessions,
            &access,
            tokio::time::Instant::now() + Duration::from_secs(60),
        )
        .await;
        authority.replace_renderer().unwrap();
        assert!(sessions
            .take_closed(&access, "host-a", "/owned/project", "receipt")
            .await
            .is_err());
        authority.finish_renderer_replacement().unwrap();
        let nonce = authority.status().unwrap().nonce.unwrap();
        let replacement = authority.lease(Some(&nonce)).unwrap();
        assert!(sessions
            .take_closed(&replacement, "host-a", "/owned/project", "receipt")
            .await
            .is_err());
        retained(
            &sessions,
            &replacement,
            tokio::time::Instant::now() + Duration::from_secs(60),
        )
        .await;
        sessions.cancel_for_lock().await;
        assert!(sessions
            .take_closed(&replacement, "host-a", "/owned/project", "receipt")
            .await
            .is_err());
    }

    fn permission_frame() -> Value {
        json!({"type":"permission","sessionId":"s","request":{"token":"a4aa62a2-7370-4910-8417-a6bb3bf41929","title":"Read","toolCallId":"t","input":{"path":"/owned"},"options":[{"id":"yes","name":"Allow once","kind":"allow_once"},{"id":"no","name":"Reject once","kind":"reject_once"}],"expiresInSeconds":60}})
    }

    fn start_receipt(frame: &Value, malformed: &Value) -> PermissionState {
        let mut state = PermissionState::default();
        assert!(state.receipt(frame).is_err());
        state.active = true;
        assert!(state.receipt(malformed).is_err());
        state.receipt(frame).unwrap();
        assert!(state.receipt(frame).is_err());
        state
    }
    fn finish_receipt(state: &mut PermissionState, frame: &Value) {
        state.cancelling = true;
        assert!(state.receipt(frame).is_err());
        state.receipt(&json!({"type":"finished"})).unwrap();
        assert!(state.receipt(frame).is_err());
    }

    #[tokio::test]
    async fn permission_gate_requires_active_bounded_receipt_and_one_live_choice() {
        let frame = permission_frame();
        let mut malformed = frame.clone();
        malformed["request"]["options"][0]["name"] = json!("");
        let mut state = start_receipt(&frame, &malformed);
        assert!(state.take("wrong", "yes").is_err());
        assert!(state
            .take(frame["request"]["token"].as_str().unwrap(), "unknown")
            .is_err());
        state
            .take(frame["request"]["token"].as_str().unwrap(), "no")
            .unwrap();
        assert!(state
            .take(frame["request"]["token"].as_str().unwrap(), "yes")
            .is_err());
        state.receipt(&json!({"type":"permissionClosed","sessionId":"s","request":{"token":frame["request"]["token"],"reason":"selected"}})).unwrap();
        state.receipt(&frame).unwrap();
        state.pending.as_mut().unwrap().deadline = tokio::time::Instant::now();
        assert!(state
            .take(frame["request"]["token"].as_str().unwrap(), "yes")
            .is_err());
        state.pending = None;
        finish_receipt(&mut state, &frame);
    }

    #[tokio::test]
    async fn form_receipt_requires_live_turn_and_expires_one_use_authority() {
        let frame = json!({"type":"form","sessionId":"s","request":{"token":"a4aa62a2-7370-4910-8417-a6bb3bf41929","message":"Choose","toolCallId":null,"schema":{"type":"object","properties":{"choice":{"type":"string","enum":["a","b"]},"picks":{"type":"array","items":{"type":"string","enum":["a","b"]},"minItems":1},"contact":{"type":"string","format":"email","pattern":"^[A-Za-z@.]+$"}},"required":["choice","picks"]},"expiresInSeconds":60}});
        let token = frame["request"]["token"].as_str().unwrap();
        let mut malformed = frame.clone();
        malformed["request"]["schema"] = json!("x");
        let mut state = start_receipt(&frame, &malformed);
        assert!(state.take_form("wrong", "decline", None).is_err());
        assert!(state.take_form(token, "accept", None).is_err());
        assert!(state.take_form(token, "decline", Some(&json!({}))).is_err());
        assert!(state
            .take_form(token, "accept", Some(&json!({"choice":"invalid"})))
            .is_err());
        assert!(state.take_form(token, "accept", Some(&json!({}))).is_err());
        assert!(state
            .take_form(
                token,
                "accept",
                Some(&json!({"choice":"b","picks":["a","a"]}))
            )
            .is_err());
        assert!(state
            .take_form(
                token,
                "accept",
                Some(&json!({"choice":"b","picks":["a"],"contact":"invalid"}))
            )
            .is_err());
        state
            .take_form(
                token,
                "accept",
                Some(&json!({"choice":"b","picks":["a"],"contact":"a@example.com"})),
            )
            .unwrap();
        assert!(state.take_form(token, "decline", None).is_err());
        state.receipt(&json!({"type":"formClosed","sessionId":"s","request":{"token":token,"reason":"accept"}})).unwrap();
        state.receipt(&frame).unwrap();
        state.form.as_mut().unwrap().deadline = tokio::time::Instant::now();
        assert!(state.take_form(token, "decline", None).is_err());
        state.form = None;
        finish_receipt(&mut state, &frame);
        assert!(!valid_frame(&frame, "other"));
    }

    #[test]
    fn receipt_validation_rejects_wrong_session_extra_fields_and_request_envelopes() {
        let update = json!({"type":"update","sessionId":"s","event":{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s","update":{}}}});
        assert!(valid_frame(&update, "s"));
        assert!(!valid_frame(&update, "other"));
        let mut extra = update.clone();
        extra["private"] = json!("no");
        assert!(!valid_frame(&extra, "s"));
        let mut request = update;
        request["event"]["id"] = json!(1);
        assert!(!valid_frame(&request, "s"));
        assert!(!valid_frame(
            &json!({"type":"accepted","sessionId":"s","action":"allow"}),
            "s"
        ));
        for kind in ["resumed", "resumeUnavailable"] {
            assert!(valid_frame(&json!({"type":kind,"sessionId":"s"}), "s"));
            assert!(!valid_frame(&json!({"type":kind,"sessionId":"other"}), "s"));
        }
    }
}
