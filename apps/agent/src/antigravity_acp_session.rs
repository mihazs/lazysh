//! Internal ACP session ownership; no user-facing session controller is exposed.
use crate::{antigravity_acp_forms::Forms, Error, Result};
use serde_json::{json, Value};
use std::{
    sync::atomic::{AtomicU64, Ordering},
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, ChildStdout, Command},
    sync::mpsc,
    task::JoinHandle,
    time::timeout,
};

const MAX_FRAME: u64 = 64 * 1024;
const BUDGET: Duration = Duration::from_secs(5);
static NEXT_GENERATION: AtomicU64 = AtomicU64::new(1);

fn unavailable() -> Error {
    Error::Installation("AntigravityAcpUnavailable")
}

fn next_generation() -> Result<u64> {
    let mut generation = NEXT_GENERATION.load(Ordering::Relaxed);
    loop {
        let next = generation.checked_add(1).ok_or_else(unavailable)?;
        match NEXT_GENERATION.compare_exchange_weak(
            generation,
            next,
            Ordering::Relaxed,
            Ordering::Relaxed,
        ) {
            Ok(_) => return Ok(generation),
            Err(actual) => generation = actual,
        }
    }
}

/// Identifies one session on one host for one connection lifetime.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Binding {
    host: String,
    generation: u64,
    session_id: String,
}

impl Binding {
    pub(crate) fn session_id(&self) -> &str {
        &self.session_id
    }
}

struct Connection {
    child: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
    pending: Vec<u8>,
    binding: Binding,
}

/// A separately initialized process; it has not attached to any session yet.
pub(crate) struct ResumeCandidate {
    child: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
    load_history: bool,
    discard_history: bool,
}

impl ResumeCandidate {
    pub(crate) async fn prepare(mut command: Command, load_history: bool) -> Result<Option<Self>> {
        let mut child = super::antigravity_acp::spawn(&mut command)?;
        let result = timeout(BUDGET, async {
            let (input, output, capabilities) = initialize(&mut child, false).await?;
            let capability = if load_history { "load" } else { "resume" };
            Ok((input, output, capabilities["sessions"][capability] == true))
        })
        .await
        .map_err(|_| unavailable())
        .and_then(|result| result);
        match result {
            Ok((input, output, true)) => Ok(Some(Self {
                child,
                input,
                output,
                load_history,
                discard_history: false,
            })),
            Ok((_, _, false)) => {
                let _ = child.kill().await;
                let _ = child.wait().await;
                Ok(None)
            }
            Err(error) => {
                let _ = child.kill().await;
                let _ = child.wait().await;
                Err(error)
            }
        }
    }

    /// Load the session but drop what it replays, for history too large to show.
    pub(crate) fn discarding_history(mut self) -> Self {
        self.discard_history = true;
        self
    }

    /// Attach only the ID and cwd retained by the owning companion stream.
    pub(crate) async fn attach(
        mut self,
        owner: &mut SessionOwner,
        previous: &Binding,
        cwd: &str,
    ) -> Result<(Binding, Vec<Value>)> {
        let result = timeout(BUDGET, async {
            let method = if self.load_history { "session/load" } else { "session/resume" };
            write_request(&mut self.input, json!({"jsonrpc":"2.0","id":2,"method":method,"params":{"sessionId":previous.session_id,"cwd":cwd,"mcpServers":[]}})).await?;
            reconnect_response(&mut self.output, &previous.session_id, self.load_history, self.discard_history).await
        }).await.map_err(|_| unavailable()).and_then(|result| result);
        let history = match result {
            Ok(history) => history,
            Err(error) => {
                let _ = self.child.kill().await;
                let _ = self.child.wait().await;
                return Err(error);
            }
        };
        let binding = Binding {
            generation: next_generation()?,
            ..previous.clone()
        };
        owner.connection = Some(Connection {
            child: self.child,
            input: self.input,
            output: self.output,
            pending: Vec::new(),
            binding: binding.clone(),
        });
        Ok((binding, history))
    }
}

async fn reconnect_response(
    output: &mut BufReader<ChildStdout>,
    session: &str,
    load_history: bool,
    discard_history: bool,
) -> Result<Vec<Value>> {
    let mut history = Vec::new();
    let mut bytes = 0;
    // Leave room for the opaque session ID and the companion frame envelope.
    // A discarded replay holds nothing, so only the caller's time budget bounds it.
    let frames = if discard_history { usize::MAX } else { 256 };
    for _ in 0..=frames {
        let message = read_frame(output).await?;
        if message.get("jsonrpc").and_then(Value::as_str) != Some("2.0")
            || message.get("error").is_some()
        {
            return Err(unavailable());
        }
        if message.get("id") == Some(&json!(2))
            && message.get("method").is_none()
            && message.get("result").is_some_and(Value::is_object)
            && message
                .pointer("/result/sessionId")
                .is_none_or(|id| id.as_str() == Some(session))
        {
            return Ok(history);
        }
        if extension_notification(&message) || session_metadata(&message, session) {
            continue;
        }
        if !load_history
            || message.get("id").is_some()
            || message.get("result").is_some()
            || message.get("method").and_then(Value::as_str) != Some("session/update")
            || message.pointer("/params/sessionId").and_then(Value::as_str) != Some(session)
        {
            return Err(unavailable());
        }
        if discard_history {
            continue;
        }
        let update = message.pointer("/params/update").ok_or_else(unavailable)?;
        let role = match update.get("sessionUpdate").and_then(Value::as_str) {
            Some("user_message_chunk") => "user",
            Some("agent_message_chunk") => "agent",
            Some(_) => continue,
            None => return Err(unavailable()),
        };
        let content = update.get("content").ok_or_else(unavailable)?;
        if content.get("type").and_then(Value::as_str) != Some("text") {
            continue;
        }
        let text = content
            .get("text")
            .and_then(Value::as_str)
            .ok_or_else(unavailable)?;
        let entry = json!({"role":role,"text":text});
        bytes += serde_json::to_vec(&entry).map_err(|_| unavailable())?.len() + 1;
        if bytes > 48 * 1024 {
            return Err(unavailable());
        }
        history.push(entry);
    }
    Err(unavailable())
}

/// Owns at most one connection; replacement retires all previous bindings.
#[derive(Default)]
pub struct SessionOwner {
    connection: Option<Connection>,
}

impl SessionOwner {
    /// Start a fresh session in the supplied host's working directory.
    /// The caller owns authentication and must have obtained explicit consent.
    pub async fn start(&mut self, command: Command, host: &str, cwd: &str) -> Result<Binding> {
        self.start_with_forms(command, host, cwd, false).await
    }

    pub(crate) async fn restore(
        &mut self,
        command: Command,
        host: &str,
        cwd: &str,
        session: String,
    ) -> Result<(Binding, Vec<Value>)> {
        if self.connection.is_some()
            || host.is_empty()
            || cwd.is_empty()
            || session.is_empty()
            || session.len() > 4096
        {
            return Err(unavailable());
        }
        let candidate = ResumeCandidate::prepare(command, true)
            .await?
            .ok_or_else(unavailable)?;
        let previous = Binding {
            host: host.to_owned(),
            generation: 0,
            session_id: session,
        };
        candidate.attach(self, &previous, cwd).await
    }

    pub(crate) async fn start_with_forms(
        &mut self,
        mut command: Command,
        host: &str,
        cwd: &str,
        forms: bool,
    ) -> Result<Binding> {
        if forms && !cfg!(any(test, feature = "acp-form-test-fixtures")) {
            return Err(unavailable());
        }
        self.close().await;
        let generation = next_generation()?;
        if host.is_empty() || cwd.is_empty() {
            return Err(unavailable());
        }
        let mut child = super::antigravity_acp::spawn(&mut command)?;
        let result = timeout(BUDGET, async {
            let (mut input, mut output, capabilities) = initialize(&mut child, forms).await?;
            let _ = capabilities;
            write_request(&mut input, json!({"jsonrpc":"2.0","id":2,"method":"session/new","params":{"cwd":cwd,"mcpServers":[]}})).await?;
            let created = response(&mut output, 2).await?;
            let session_id = created.get("result").and_then(|v| v.get("sessionId")).and_then(Value::as_str)
                .filter(|id| !id.is_empty() && id.len() <= 4096).ok_or_else(unavailable)?;
            let binding = Binding { host: host.to_owned(), generation, session_id: session_id.to_owned() };
            Ok((input, output, binding))
        }).await.map_err(|_| unavailable()).and_then(|result| result);
        match result {
            Ok((input, output, binding)) => {
                self.connection = Some(Connection {
                    child,
                    input,
                    output,
                    pending: Vec::new(),
                    binding: binding.clone(),
                });
                Ok(binding)
            }
            Err(error) => {
                let _ = child.kill().await;
                let _ = child.wait().await;
                Err(error)
            }
        }
    }

    /// Receive the next session update only while its binding is current.
    pub async fn next_update(&mut self, binding: &Binding) -> Result<Value> {
        let connection = self
            .connection
            .as_mut()
            .filter(|c| &c.binding == binding)
            .ok_or_else(unavailable)?;
        let result = read_update_frame(&mut connection.output, &mut connection.pending)
            .await
            .and_then(|message| {
                if message.get("jsonrpc").and_then(Value::as_str) != Some("2.0")
                    || message.get("method").and_then(Value::as_str) != Some("session/update")
                    || message.get("id").is_some()
                    || message
                        .get("params")
                        .and_then(|v| v.get("sessionId"))
                        .and_then(Value::as_str)
                        != Some(binding.session_id.as_str())
                    || !message
                        .get("params")
                        .and_then(|v| v.get("update"))
                        .is_some_and(Value::is_object)
                {
                    return Err(unavailable());
                }
                Ok(message)
            });
        if result.is_err() {
            self.close().await;
        }
        result
    }

    /// Transfer this connection to a sequential prompt driver.
    pub fn prompt(&mut self, binding: &Binding, text: &str) -> Result<PromptDriver> {
        self.prompt_with_permissions(binding, text, false)
    }

    pub(crate) fn prompt_with_permissions(
        &mut self,
        binding: &Binding,
        text: &str,
        permissions: bool,
    ) -> Result<PromptDriver> {
        self.prompt_with_options(binding, text, permissions, false)
    }

    pub(crate) fn prompt_with_options(
        &mut self,
        binding: &Binding,
        text: &str,
        permissions: bool,
        forms: bool,
    ) -> Result<PromptDriver> {
        if text.is_empty()
            || text.len() > MAX_FRAME as usize / 2
            || self
                .connection
                .as_ref()
                .is_none_or(|c| &c.binding != binding)
        {
            return Err(unavailable());
        }
        let connection = self.connection.take().ok_or_else(unavailable)?;
        let (commands, command_rx) = mpsc::channel(4);
        let (event_tx, events) = mpsc::channel(32);
        let text = text.to_owned();
        let task = tokio::spawn(async move {
            drive_prompt(connection, text, command_rx, event_tx, permissions, forms).await
        });
        Ok(PromptDriver {
            commands,
            events,
            task,
            turn: 3,
            in_flight: true,
            terminated: false,
        })
    }

    /// End the process and invalidate its binding.
    pub async fn close(&mut self) {
        if let Some(mut connection) = self.connection.take() {
            drop(connection.input);
            let _ = connection.child.kill().await;
            let _ = connection.child.wait().await;
        }
    }
}

/// Events emitted by a prompt on the owned connection.
#[derive(Debug)]
pub enum PromptEvent {
    Update(Value),
    Permission(Value),
    PermissionClosed(Value),
    Form(Value),
    FormClosed(Value),
    Finished(Value),
    Failed,
}

/// Owns the transport task. Dropping it aborts the task and kills its child.
enum DriverCommand {
    Close,
    Prompt {
        id: u64,
        text: String,
    },
    Cancel {
        id: u64,
    },
    Decide {
        id: u64,
        token: String,
        option: String,
    },
    AnswerForm {
        id: u64,
        token: String,
        action: String,
        content: Option<Value>,
    },
}

pub struct PromptDriver {
    commands: mpsc::Sender<DriverCommand>,
    events: mpsc::Receiver<PromptEvent>,
    task: JoinHandle<()>,
    turn: u64,
    in_flight: bool,
    terminated: bool,
}

impl PromptDriver {
    /// Start the next turn only after consuming the preceding terminal event.
    pub fn prompt(&mut self, text: &str) -> Result<()> {
        if self.terminated
            || self.in_flight
            || text.is_empty()
            || text.len() > MAX_FRAME as usize / 2
        {
            return Err(unavailable());
        }
        let id = self.turn.checked_add(1).ok_or_else(unavailable)?;
        self.commands
            .try_send(DriverCommand::Prompt {
                id,
                text: text.to_owned(),
            })
            .map_err(|_| unavailable())?;
        self.turn = id;
        self.in_flight = true;
        Ok(())
    }

    pub(crate) fn idle(&self) -> bool {
        !self.in_flight && !self.terminated
    }

    pub(crate) async fn close(mut self) -> Result<()> {
        timeout(BUDGET, self.commands.send(DriverCommand::Close))
            .await
            .map_err(|_| unavailable())?
            .map_err(|_| unavailable())?;
        timeout(BUDGET, &mut self.task)
            .await
            .map_err(|_| unavailable())?
            .map_err(|_| unavailable())?;
        Ok(())
    }

    /// Request cancellation of the current prompt.
    pub fn cancel(&self) -> Result<()> {
        if self.terminated || !self.in_flight {
            return Err(unavailable());
        }
        self.commands
            .try_send(DriverCommand::Cancel { id: self.turn })
            .map_err(|_| unavailable())
    }

    // Kept internal until a guarded renderer owns and displays the request.
    #[allow(dead_code)]
    pub(crate) fn decide(&self, token: String, option: String) -> Result<()> {
        if self.terminated
            || !self.in_flight
            || uuid::Uuid::parse_str(&token).is_err()
            || option.is_empty()
            || option.len() > 200
            || option.chars().any(char::is_control)
        {
            return Err(unavailable());
        }
        self.commands
            .try_send(DriverCommand::Decide {
                id: self.turn,
                token,
                option,
            })
            .map_err(|_| unavailable())
    }

    pub(crate) fn answer_form(
        &self,
        token: String,
        action: String,
        content: Option<Value>,
    ) -> Result<()> {
        if self.terminated
            || !self.in_flight
            || uuid::Uuid::parse_str(&token).is_err()
            || !matches!(action.as_str(), "accept" | "decline" | "cancel")
            || serde_json::to_vec(&content)
                .ok()
                .is_none_or(|v| v.len() > MAX_FRAME as usize / 2)
        {
            return Err(unavailable());
        }
        self.commands
            .try_send(DriverCommand::AnswerForm {
                id: self.turn,
                token,
                action,
                content,
            })
            .map_err(|_| unavailable())
    }

    /// Wait for a streamed update or the terminal result.
    pub async fn next(&mut self) -> Option<PromptEvent> {
        let event = self.events.recv().await;
        match &event {
            Some(PromptEvent::Finished(_)) => self.in_flight = false,
            Some(PromptEvent::Failed) | None => self.terminated = true,
            _ => {}
        }
        event
    }
}

impl Drop for PromptDriver {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// ACP extension methods start with `_`; a receiver ignores the notifications it does not know.
fn extension_notification(message: &Value) -> bool {
    message.get("id").is_none()
        && message
            .get("method")
            .and_then(Value::as_str)
            .is_some_and(|method| method.starts_with('_'))
}

/// An update about the session rather than a turn, which the agent may send at any time.
fn session_metadata(message: &Value, session: &str) -> bool {
    message.get("id").is_none()
        && message.get("method").and_then(Value::as_str) == Some("session/update")
        && message.pointer("/params/sessionId").and_then(Value::as_str) == Some(session)
        && matches!(
            message
                .pointer("/params/update/sessionUpdate")
                .and_then(Value::as_str),
            Some(
                "available_commands_update"
                    | "current_mode_update"
                    | "config_option_update"
                    | "session_info_update"
                    | "usage_update"
            )
        )
}

fn request_id(message: &Value) -> Result<Value> {
    message
        .get("id")
        .filter(|id| {
            id.as_str()
                .is_some_and(|id| !id.is_empty() && id.len() <= 256)
                || id.is_i64()
                || id.is_u64()
        })
        .cloned()
        .ok_or_else(unavailable)
}

async fn bounded_write(input: &mut ChildStdin, value: Value) -> Result<()> {
    timeout(BUDGET, write_request(input, value))
        .await
        .map_err(|_| unavailable())?
}

async fn send_cancel(connection: &mut Connection) -> Result<()> {
    bounded_write(&mut connection.input, json!({"jsonrpc":"2.0","method":"session/cancel","params":{"sessionId":connection.binding.session_id}})).await
}

async fn send_prompt(connection: &mut Connection, id: u64, text: &str) -> Result<()> {
    bounded_write(&mut connection.input, json!({"jsonrpc":"2.0","id":id,"method":"session/prompt","params":{"sessionId":connection.binding.session_id,"prompt":[{"type":"text","text":text}]}})).await
}

#[cfg(not(test))]
const PERMISSION_TTL: Duration = Duration::from_secs(60);
#[cfg(test)]
const PERMISSION_TTL: Duration = Duration::from_secs(1);
struct PendingPermission {
    id: Value,
    token: String,
    options: Vec<String>,
    deadline: tokio::time::Instant,
}

fn permission(message: &Value, id: Value) -> Option<(PendingPermission, Value)> {
    let tool = message.pointer("/params/toolCall")?.as_object()?;
    let title = tool
        .get("title")?
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= 1000 && !s.chars().any(char::is_control))?;
    let tool_id = tool
        .get("toolCallId")?
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= 256 && !s.chars().any(char::is_control))?;
    let raw = tool
        .get("rawInput")
        .filter(|value| !value.is_null())?
        .clone();
    if serde_json::to_vec(&raw).ok()?.len() > 8192 {
        return None;
    }
    let candidates = message
        .pointer("/params/options")?
        .as_array()
        .filter(|options| !options.is_empty() && options.len() <= 8)?;
    let mut ids = Vec::new();
    let mut options = Vec::new();
    for option in candidates {
        let kind = option.get("kind")?.as_str()?;
        if !matches!(kind, "allow_once" | "reject_once") {
            continue;
        }
        let name = option
            .get("name")?
            .as_str()
            .filter(|s| !s.is_empty() && s.len() <= 200 && !s.chars().any(char::is_control))?;
        let option_id = option
            .get("optionId")?
            .as_str()
            .filter(|s| !s.is_empty() && s.len() <= 200 && !s.chars().any(char::is_control))?;
        if ids.iter().any(|existing| existing == option_id) {
            return None;
        }
        ids.push(option_id.to_owned());
        options.push(json!({"id":option_id,"name":name,"kind":kind}));
    }
    if ids.is_empty() {
        return None;
    }
    let token = uuid::Uuid::new_v4().to_string();
    let display = json!({"token":token,"title":title,"toolCallId":tool_id,"input":raw,"options":options,"expiresInSeconds":PERMISSION_TTL.as_secs()});
    Some((
        PendingPermission {
            id,
            token,
            options: ids,
            deadline: tokio::time::Instant::now() + PERMISSION_TTL,
        },
        display,
    ))
}

async fn cancel_permission(
    connection: &mut Connection,
    events: &mpsc::Sender<PromptEvent>,
    request: PendingPermission,
    reason: &str,
) -> Result<()> {
    bounded_write(
        &mut connection.input,
        json!({"jsonrpc":"2.0","id":request.id,"result":{"outcome":{"outcome":"cancelled"}}}),
    )
    .await?;
    events
        .try_send(PromptEvent::PermissionClosed(
            json!({"token":request.token,"reason":reason}),
        ))
        .map_err(|_| unavailable())
}

async fn close_form(
    connection: &mut Connection,
    events: &mpsc::Sender<PromptEvent>,
    forms: &mut Forms,
    reason: &str,
) -> Result<()> {
    let Some(token) = forms.token().map(str::to_owned) else {
        return Ok(());
    };
    let response = forms.cancel().ok_or_else(unavailable)?;
    bounded_write(&mut connection.input, response).await?;
    events
        .try_send(PromptEvent::FormClosed(
            json!({"token":token,"reason":reason}),
        ))
        .map_err(|_| unavailable())
}

async fn drive_prompt(
    mut connection: Connection,
    text: String,
    mut commands: mpsc::Receiver<DriverCommand>,
    events: mpsc::Sender<PromptEvent>,
    permissions: bool,
    form_enabled: bool,
) {
    let session = connection.binding.session_id.clone();
    let mut active = Some(3_u64);
    let mut cancelled = false;
    let mut cancel_deadline = None;
    let mut pending: Option<PendingPermission> = None;
    let mut forms = Forms::default();
    let outcome: Result<()> = async {
        send_prompt(&mut connection, 3, &text).await?;
        loop {
            tokio::select! {
                _ = async {
                    match cancel_deadline {
                        Some(deadline) => tokio::time::sleep_until(deadline).await,
                        None => std::future::pending().await,
                    }
                } => return Err(unavailable()),
                _ = async {
                    match pending.as_ref() {
                        Some(request) => tokio::time::sleep_until(request.deadline).await,
                        None => std::future::pending().await,
                    }
                } => {
                    send_cancel(&mut connection).await?; cancelled = true;
                    cancel_deadline = Some(tokio::time::Instant::now() + BUDGET);
                    if let Some(request) = pending.take() { cancel_permission(&mut connection, &events, request, "expired").await?; }
                }
                _ = async {
                    match forms.deadline() {
                        Some(deadline) => tokio::time::sleep_until(tokio::time::Instant::from_std(deadline)).await,
                        None => std::future::pending().await,
                    }
                } => {
                    close_form(&mut connection, &events, &mut forms, "expired").await?;
                }
                command = commands.recv() => {
                    match command {
                        Some(DriverCommand::Close) if active.is_none() => return Ok(()),
                        Some(DriverCommand::Cancel { id }) if active == Some(id) => {
                            if !cancelled { send_cancel(&mut connection).await?; cancelled = true; cancel_deadline = Some(tokio::time::Instant::now() + BUDGET); }
                            if let Some(request) = pending.take() { cancel_permission(&mut connection, &events, request, "cancelled").await?; }
                            close_form(&mut connection, &events, &mut forms, "cancelled").await?;
                        }
                        Some(DriverCommand::Cancel { .. }) => {},
                        Some(DriverCommand::Decide { id, token, option }) => {
                            if active == Some(id) && !cancelled && pending.as_ref().is_some_and(|p| p.token == token && p.deadline > tokio::time::Instant::now() && p.options.iter().any(|o| o == &option)) {
                                let request = pending.take().ok_or_else(unavailable)?;
                                tokio::time::timeout_at(request.deadline, bounded_write(&mut connection.input, json!({"jsonrpc":"2.0","id":request.id,"result":{"outcome":{"outcome":"selected","optionId":option}}}))).await.map_err(|_| unavailable())??;
                                events.try_send(PromptEvent::PermissionClosed(json!({"token":token,"reason":"selected"}))).map_err(|_| unavailable())?;
                            }
                        }

                        Some(DriverCommand::AnswerForm { id, token, action, content }) => {
                            if active == Some(id) && !cancelled {
                                let deadline = forms.deadline().map(tokio::time::Instant::from_std);
                                if let (Some(deadline), Some(response)) = (deadline, forms.answer(&session, id, &token, &action, content.as_ref())) {
                                    tokio::time::timeout_at(deadline, bounded_write(&mut connection.input, response)).await.map_err(|_| unavailable())??;
                                    events.try_send(PromptEvent::FormClosed(json!({"token":token,"reason":action}))).map_err(|_| unavailable())?;
                                }
                            }
                        }

                        Some(DriverCommand::Prompt { id, text }) if active.is_none() => {
                            send_prompt(&mut connection, id, &text).await?;
                            active = Some(id);
                            cancelled = false;
                            cancel_deadline = None;
                        }
                        _ => return Err(unavailable()),
                    }
                }
                frame = read_update_frame(&mut connection.output, &mut connection.pending) => {
                    let message = frame?;
                    if message.get("jsonrpc").and_then(Value::as_str) != Some("2.0") { return Err(unavailable()); }
                    match message.get("method").and_then(Value::as_str) {
                        Some(_) if extension_notification(&message) => {}
                        Some(method) if method.starts_with('_') => {
                            let id = request_id(&message)?;
                            bounded_write(&mut connection.input, json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"Method not found"}})).await?;
                        }
                        Some("session/update") if active.is_none() && session_metadata(&message, &session) => {}
                        Some("session/update") if message.get("id").is_none() => {
                            if active.is_none() { return Err(unavailable()); }
                            if message.pointer("/params/sessionId").and_then(Value::as_str) != Some(session.as_str()) || !message.pointer("/params/update").is_some_and(Value::is_object) { return Err(unavailable()); }
                            events.try_send(PromptEvent::Update(message)).map_err(|_| unavailable())?;
                        }
                        Some("session/request_permission") => {
                            if active.is_none() { return Err(unavailable()); }
                            if message.pointer("/params/sessionId").and_then(Value::as_str) != Some(session.as_str()) { return Err(unavailable()); }
                            let id = request_id(&message)?;
                            if permissions && !cancelled && pending.is_none() && forms.deadline().is_none() {
                                if let Some((request, display)) = permission(&message, id.clone()) {
                                    events.try_send(PromptEvent::Permission(display)).map_err(|_| unavailable())?;
                                    pending = Some(request);
                                    continue;
                                }
                            }
                            if !cancelled { send_cancel(&mut connection).await?; cancelled = true; cancel_deadline = Some(tokio::time::Instant::now() + BUDGET); }
                            if let Some(request) = pending.take() { cancel_permission(&mut connection, &events, request, "cancelled").await?; }
                            close_form(&mut connection, &events, &mut forms, "cancelled").await?;
                            bounded_write(&mut connection.input, json!({"jsonrpc":"2.0","id":id,"result":{"outcome":{"outcome":"cancelled"}}})).await?;
                        }
                        Some("elicitation/create") => {
                            if active.is_none() || message.pointer("/params/sessionId").and_then(Value::as_str) != Some(session.as_str()) { return Err(unavailable()); }
                            let id = request_id(&message)?;
                            if form_enabled && !cancelled && pending.is_none() {
                                if let Some(display) = forms.request(&message, &session, active.ok_or_else(unavailable)?) {
                                    events.try_send(PromptEvent::Form(display)).map_err(|_| unavailable())?;
                                    continue;
                                }
                            }
                            bounded_write(&mut connection.input, json!({"jsonrpc":"2.0","id":id,"error":{"code":-32602,"message":"Elicitation is not supported"}})).await?;
                        }
                        Some(_) => return Err(unavailable()),
                        None => {
                            if message.get("id").and_then(Value::as_u64) != active || active.is_none() || message.get("error").is_some() || !message.pointer("/result/stopReason").is_some_and(Value::is_string) { return Err(unavailable()); }
                            let stop = message.pointer("/result/stopReason").and_then(Value::as_str).ok_or_else(unavailable)?;
                            if !matches!(stop, "end_turn" | "max_tokens" | "max_turn_requests" | "refusal" | "cancelled") || (cancelled && stop != "cancelled") { return Err(unavailable()); }
                            if let Some(request) = pending.take() { cancel_permission(&mut connection, &events, request, "ended").await?; }
                            close_form(&mut connection, &events, &mut forms, "ended").await?;
                            events.try_send(PromptEvent::Finished(message)).map_err(|_| unavailable())?;
                            active = None;
                            cancel_deadline = None;
                        }
                    }
                }
            }
        }
    }.await;
    if outcome.is_err() {
        let _ = events.try_send(PromptEvent::Failed);
    }
    drop(connection.input);
    let _ = timeout(BUDGET, connection.child.kill()).await;
    let _ = timeout(BUDGET, connection.child.wait()).await;
}

async fn initialize(
    child: &mut Child,
    forms: bool,
) -> Result<(ChildStdin, BufReader<ChildStdout>, Value)> {
    let mut input = child.stdin.take().ok_or_else(unavailable)?;
    let mut output = BufReader::new(child.stdout.take().ok_or_else(unavailable)?);
    let client_capabilities = if forms {
        json!({"elicitation":{"form":{}}})
    } else {
        json!({})
    };
    write_request(&mut input, json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":client_capabilities,"clientInfo":{"name":"lazysh","version":"1"}}})).await?;
    let capabilities =
        super::antigravity_acp::validate_capabilities(&response(&mut output, 1).await?)?;
    Ok((input, output, capabilities))
}

async fn write_request(input: &mut ChildStdin, value: Value) -> Result<()> {
    let mut bytes = serde_json::to_vec(&value).map_err(|_| unavailable())?;
    bytes.push(b'\n');
    input.write_all(&bytes).await.map_err(|_| unavailable())
}

async fn read_frame(output: &mut BufReader<ChildStdout>) -> Result<Value> {
    let mut line = Vec::new();
    output
        .take(MAX_FRAME + 1)
        .read_until(b'\n', &mut line)
        .await
        .map_err(|_| unavailable())?;
    if line.is_empty() || line.len() as u64 > MAX_FRAME || !line.ends_with(b"\n") {
        return Err(unavailable());
    }
    serde_json::from_slice(&line).map_err(|_| unavailable())
}

// Keep consumed bytes in the connection so dropping a waiting future cannot lose a partial frame.
async fn read_update_frame(
    output: &mut BufReader<ChildStdout>,
    pending: &mut Vec<u8>,
) -> Result<Value> {
    loop {
        let available = output.fill_buf().await.map_err(|_| unavailable())?;
        if available.is_empty() {
            return Err(unavailable());
        }
        let count = available
            .iter()
            .position(|byte| *byte == b'\n')
            .map_or(available.len(), |index| index + 1);
        if pending.len().saturating_add(count) > MAX_FRAME as usize {
            return Err(unavailable());
        }
        pending.extend_from_slice(&available[..count]);
        let complete = pending.last() == Some(&b'\n');
        output.consume(count);
        if complete {
            let frame = std::mem::take(pending);
            return serde_json::from_slice(&frame).map_err(|_| unavailable());
        }
    }
}

async fn response(output: &mut BufReader<ChildStdout>, id: u64) -> Result<Value> {
    loop {
        let message = read_frame(output).await?;
        if message.get("method").is_some() && message.get("id").is_some() {
            // There is no request dispatcher during setup; close rather than
            // leave an agent-initiated request unanswered.
            return Err(unavailable());
        }
        if message.get("id") != Some(&json!(id)) {
            continue;
        }
        if message.get("jsonrpc").and_then(Value::as_str) != Some("2.0")
            || message.get("method").is_some()
            || message.get("error").is_some()
            || !message.get("result").is_some_and(Value::is_object)
        {
            return Err(unavailable());
        }
        return Ok(message);
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    fn fixture(update_session: &str) -> Command {
        let mut command = Command::new("/bin/sh");
        command.arg("-c").arg(format!(r#"
            IFS= read -r init
            printf '%s\n' '{{"jsonrpc":"2.0","id":77,"result":{{}}}}' '{{"jsonrpc":"2.0","id":1,"result":{{"protocolVersion":1}}}}'
            IFS= read -r new
            case "$new" in *'"method":"session/new"'*'"cwd":"/owned"'*) ;; *) exit 1 ;; esac
            printf '%s\n' '{{"jsonrpc":"2.0","id":2,"result":{{"sessionId":"session-a"}}}}'
            printf '%s\n' '{{"jsonrpc":"2.0","method":"session/update","params":{{"sessionId":"{update_session}","update":{{"sessionUpdate":"agent_message_chunk"}}}}}}'
            IFS= read -r keep_open
        "#));
        command
    }

    fn delayed_fixture(delay: &str, partial: bool) -> Command {
        let mut command = Command::new("/bin/sh");
        let prefix = if partial {
            r#"printf '%s' '{"jsonrpc":"2.0",'"#
        } else {
            ":"
        };
        let suffix = if partial {
            r#"'"method":"session/update","params":{"sessionId":"session-a","update":{}}}'"#
        } else {
            r#"'{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"session-a","update":{}}}'"#
        };
        command.arg("-c").arg(format!(
            r#"
            IFS= read -r init
            printf '%s\n' '{{"jsonrpc":"2.0","id":1,"result":{{"protocolVersion":1}}}}'
            IFS= read -r new
            printf '%s\n' '{{"jsonrpc":"2.0","id":2,"result":{{"sessionId":"session-a"}}}}'
            {prefix}
            sleep {delay}
            printf '%s\n' {suffix}
            IFS= read -r keep_open
        "#
        ));
        command
    }

    #[tokio::test]
    async fn update_arrives_after_idle_beyond_handshake_budget() {
        let mut owner = SessionOwner::default();
        let binding = owner
            .start(delayed_fixture("5.2", false), "host-a", "/owned")
            .await
            .unwrap();
        assert!(timeout(Duration::from_secs(8), owner.next_update(&binding))
            .await
            .unwrap()
            .is_ok());
        owner.close().await;
    }

    #[tokio::test]
    async fn cancelled_wait_preserves_partial_frame() {
        let mut owner = SessionOwner::default();
        let binding = owner
            .start(delayed_fixture("0.4", true), "host-a", "/owned")
            .await
            .unwrap();
        assert!(
            timeout(Duration::from_millis(150), owner.next_update(&binding))
                .await
                .is_err()
        );
        assert!(!owner.connection.as_ref().unwrap().pending.is_empty());
        assert!(timeout(Duration::from_secs(2), owner.next_update(&binding))
            .await
            .unwrap()
            .is_ok());
        owner.close().await;
    }

    fn prompt_fixture(body: &str) -> Command {
        let mut command = Command::new("/bin/sh");
        command.arg("-c").arg(format!(r#"
            IFS= read -r init
            case "$init" in *'"clientCapabilities":{{}}'*) ;; *) exit 3 ;; esac
            printf '%s\n' '{{"jsonrpc":"2.0","id":1,"result":{{"protocolVersion":1}}}}'
            IFS= read -r new
            printf '%s\n' '{{"jsonrpc":"2.0","id":2,"result":{{"sessionId":"session-a"}}}}'
            IFS= read -r prompt
            case "$prompt" in *'"method":"session/prompt"'*'"sessionId":"session-a"'*) ;; *) exit 1 ;; esac
            {body}
        "#));
        command
    }

    async fn prompt_driver(body: &str) -> PromptDriver {
        let mut owner = SessionOwner::default();
        let binding = owner
            .start(prompt_fixture(body), "host-a", "/owned")
            .await
            .unwrap();
        owner.prompt(&binding, "first").unwrap()
    }

    async fn event(driver: &mut PromptDriver, seconds: u64) -> PromptEvent {
        timeout(Duration::from_secs(seconds), driver.next())
            .await
            .unwrap()
            .unwrap()
    }

    async fn updates_then_finished(driver: &mut PromptDriver, count: usize) {
        for _ in 0..count {
            assert!(matches!(event(driver, 2).await, PromptEvent::Update(_)));
        }
        assert!(matches!(event(driver, 2).await, PromptEvent::Finished(_)));
    }

    const PERMISSION: &str = r#"printf '%s\n' '{"jsonrpc":"2.0","id":"p1","method":"session/request_permission","params":{"sessionId":"session-a","toolCall":{"toolCallId":"tool-1","title":"Read file","rawInput":{"path":"/owned/file"}},"options":[{"kind":"allow_once","name":"Allow once","optionId":"allow"},{"kind":"reject_once","name":"Reject once","optionId":"deny"}]}}'"#;

    async fn permission_driver(after: &str) -> PromptDriver {
        let script = format!("{PERMISSION}\n{after}");
        let mut owner = SessionOwner::default();
        let binding = owner
            .start(prompt_fixture(&script), "host-a", "/owned")
            .await
            .unwrap();
        owner
            .prompt_with_permissions(&binding, "first", true)
            .unwrap()
    }

    #[tokio::test]
    async fn permission_decision_requires_live_token_and_exact_option() {
        let mut driver = permission_driver(r#"
            IFS= read -r decision
            case "$decision" in *'"id":"p1"'*'"optionId":"deny"'*'"outcome":"selected"'*) ;; *) exit 2 ;; esac
            printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"stopReason":"end_turn"}}'
        "#).await;
        let PromptEvent::Permission(request) = event(&mut driver, 2).await else {
            panic!("permission required")
        };
        assert_eq!(request["input"]["path"], "/owned/file");
        let token = request["token"].as_str().unwrap().to_owned();
        driver
            .decide(uuid::Uuid::new_v4().to_string(), "deny".into())
            .unwrap();
        driver.decide(token.clone(), "invalid".into()).unwrap();
        driver.decide(token.clone(), "deny".into()).unwrap();
        assert!(
            matches!(event(&mut driver, 2).await, PromptEvent::PermissionClosed(value) if value["reason"] == "selected")
        );
        assert!(matches!(
            event(&mut driver, 2).await,
            PromptEvent::Finished(_)
        ));
        assert!(driver.decide(token, "deny".into()).is_err());
    }

    #[tokio::test]
    async fn expiry_and_explicit_cancellation_invalidate_pending_permission() {
        for expired in [false, true] {
            let mut driver = permission_driver(
                r#"
                IFS= read -r cancel
                case "$cancel" in *'"method":"session/cancel"'*) ;; *) exit 2 ;; esac
                IFS= read -r decision
                case "$decision" in *'"id":"p1"'*'"outcome":"cancelled"'*) ;; *) exit 3 ;; esac
                printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"stopReason":"cancelled"}}'
            "#,
            )
            .await;
            let PromptEvent::Permission(request) = event(&mut driver, 2).await else {
                panic!("permission required")
            };
            let token = request["token"].as_str().unwrap().to_owned();
            if !expired {
                driver.cancel().unwrap();
            }
            let reason = if expired { "expired" } else { "cancelled" };
            assert!(
                matches!(event(&mut driver, 3).await, PromptEvent::PermissionClosed(value) if value["reason"] == reason)
            );
            assert!(matches!(
                event(&mut driver, 2).await,
                PromptEvent::Finished(_)
            ));
            assert!(driver.decide(token, "allow".into()).is_err());
        }
    }

    #[test]
    fn permission_requires_bounded_explainable_once_options() {
        let base = json!({"params":{"toolCall":{"toolCallId":"t","title":"Read","rawInput":{"path":"/owned"}},"options":[{"kind":"allow_once","name":"Allow once","optionId":"a"}]}});
        assert!(permission(&base, json!(1)).is_some());
        let mut oversized = base.clone();
        oversized["params"]["toolCall"]["rawInput"] = json!("x".repeat(8193));
        assert!(permission(&oversized, json!(1)).is_none());
        let mut duplicate = base.clone();
        duplicate["params"]["options"] = json!([
            {"kind":"allow_once","name":"Allow","optionId":"same"},
            {"kind":"reject_once","name":"Reject","optionId":"same"}
        ]);
        assert!(permission(&duplicate, json!(1)).is_none());
        for modified in [
            json!({"params":{"toolCall":{"toolCallId":"t","title":"Read"},"options":[{"kind":"allow_once","name":"Allow","optionId":"a"}]}}),
            json!({"params":{"toolCall":{"toolCallId":"t","title":"Read","rawInput":{}},"options":[{"kind":"allow_always","name":"Always","optionId":"a"}]}}),
        ] {
            assert!(permission(&modified, json!(1)).is_none());
        }
    }

    #[tokio::test]
    async fn prompt_cancels_unowned_permission_and_delivers_trailing_update() {
        let mut owner = SessionOwner::default();
        let binding = owner.start(prompt_fixture(r#"
            printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"session-a","update":{"sessionUpdate":"agent_message_chunk"}}}'
            printf '%s\n' '{"jsonrpc":"2.0","id":"permission-1","method":"session/request_permission","params":{"sessionId":"session-a"}}'
            IFS= read -r cancel
            case "$cancel" in *'"method":"session/cancel"'*'"sessionId":"session-a"'*) ;; *) exit 2 ;; esac
            IFS= read -r decision
            case "$decision" in *'"id":"permission-1"'*'"outcome":"cancelled"'*) ;; *) exit 3 ;; esac
            printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"session-a","update":{"sessionUpdate":"tool_call_update"}}}'
            printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"stopReason":"cancelled"}}'
        "#), "host-a", "/owned").await.unwrap();
        let mut driver = owner.prompt(&binding, "hello").unwrap();
        updates_then_finished(&mut driver, 2).await;
    }

    #[tokio::test]
    async fn sequential_turns_reuse_session_with_distinct_request_ids() {
        let mut owner = SessionOwner::default();
        let binding = owner.start(prompt_fixture(r#"
            case "$prompt" in *'"id":3'*) ;; *) exit 2 ;; esac
            printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"stopReason":"end_turn"}}'
            IFS= read -r next
            case "$next" in *'"id":4'*'"method":"session/prompt"'*'"sessionId":"session-a"'*) ;; *) exit 3 ;; esac
            printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"session-a","update":{}}}' '{"jsonrpc":"2.0","id":4,"result":{"stopReason":"end_turn"}}'
            IFS= read -r keep_open
        "#), "host-a", "/owned").await.unwrap();
        let mut driver = owner.prompt(&binding, "first").unwrap();
        assert!(driver.prompt("overlap").is_err());
        updates_then_finished(&mut driver, 0).await;
        assert!(driver.cancel().is_err());
        driver.prompt("second").unwrap();
        updates_then_finished(&mut driver, 1).await;
    }

    #[tokio::test]
    async fn cancelled_turn_does_not_cancel_the_following_turn() {
        let mut driver = prompt_driver(
            r#"
            IFS= read -r cancel
            case "$cancel" in *'"method":"session/cancel"'*) ;; *) exit 2 ;; esac
            printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"stopReason":"cancelled"}}'
            IFS= read -r next
            case "$next" in *'"id":4'*'"method":"session/prompt"'*) ;; *) exit 3 ;; esac
            printf '%s\n' '{"jsonrpc":"2.0","id":4,"result":{"stopReason":"end_turn"}}'
            IFS= read -r keep_open
        "#,
        )
        .await;
        driver.cancel().unwrap();
        updates_then_finished(&mut driver, 0).await;
        driver.prompt("second").unwrap();
        updates_then_finished(&mut driver, 0).await;
    }

    #[tokio::test]
    async fn late_update_while_idle_retires_driver() {
        let mut owner = SessionOwner::default();
        let binding = owner.start(prompt_fixture(r#"
            printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"stopReason":"end_turn"}}' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"session-a","update":{}}}'
            IFS= read -r keep_open
        "#), "host-a", "/owned").await.unwrap();
        let mut driver = owner.prompt(&binding, "first").unwrap();
        updates_then_finished(&mut driver, 0).await;
        assert!(matches!(event(&mut driver, 2).await, PromptEvent::Failed));
        assert!(driver.prompt("second").is_err());
    }

    #[tokio::test]
    async fn session_metadata_while_idle_keeps_the_conversation() {
        let mut driver = prompt_driver(
            r#"
            printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"stopReason":"end_turn"}}'
            for kind in available_commands_update current_mode_update config_option_update session_info_update usage_update; do
                printf '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"session-a","update":{"sessionUpdate":"%s"}}}\n' "$kind"
            done
            printf '%s\n' '{"jsonrpc":"2.0","method":"_vendor/status","params":{}}'
            IFS= read -r next
            printf '%s\n' '{"jsonrpc":"2.0","id":4,"result":{"stopReason":"end_turn"}}'
            IFS= read -r keep_open
        "#,
        )
        .await;
        updates_then_finished(&mut driver, 0).await;
        // Nothing is emitted for idle metadata, and nothing retires the driver.
        assert!(timeout(Duration::from_millis(500), driver.next())
            .await
            .is_err());
        driver.prompt("second").unwrap();
        updates_then_finished(&mut driver, 0).await;
    }

    #[tokio::test]
    async fn extension_messages_do_not_end_a_turn() {
        let mut driver = prompt_driver(
            r#"
            printf '%s\n' '{"jsonrpc":"2.0","method":"_vendor/status","params":{}}' '{"jsonrpc":"2.0","id":"x1","method":"_vendor/ask","params":{}}'
            IFS= read -r refused
            case "$refused" in *'"code":-32601'*'"id":"x1"'*) ;; *) exit 2 ;; esac
            printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"stopReason":"end_turn"}}'
            IFS= read -r keep_open
        "#,
        )
        .await;
        updates_then_finished(&mut driver, 0).await;
    }

    #[tokio::test]
    async fn resume_skips_session_metadata_before_response() {
        let (mut owner, attached) = resume_answered_by(
            r#"'{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"owned","update":{"sessionUpdate":"available_commands_update"}}}' '{"jsonrpc":"2.0","method":"_vendor/status","params":{}}' '{"jsonrpc":"2.0","id":2,"result":{}}'"#,
        )
        .await;
        assert!(attached);
        owner.close().await;
    }

    #[tokio::test]
    async fn stale_prompt_response_cannot_complete_next_turn() {
        let mut driver = prompt_driver(
            r#"
            printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"stopReason":"end_turn"}}'
            IFS= read -r next
            printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"stopReason":"end_turn"}}'
        "#,
        )
        .await;
        updates_then_finished(&mut driver, 0).await;
        driver.prompt("second").unwrap();
        assert!(matches!(event(&mut driver, 2).await, PromptEvent::Failed));
    }

    async fn form_driver(body: &str) -> (PromptDriver, String) {
        let mut owner = SessionOwner::default();
        let binding = owner
            .start(prompt_fixture(body), "host-a", "/owned")
            .await
            .unwrap();
        let mut driver = owner
            .prompt_with_options(&binding, "hello", false, true)
            .unwrap();
        let PromptEvent::Form(request) = event(&mut driver, 2).await else {
            panic!("form required")
        };
        (driver, request["token"].as_str().unwrap().to_owned())
    }

    #[tokio::test]
    async fn form_driver_declines_and_expires_only_owned_active_requests() {
        for expired in [false, true] {
            let (mut driver, token) = form_driver(r#"
                printf '%s\n' '{"jsonrpc":"2.0","id":"q1","method":"elicitation/create","params":{"sessionId":"session-a","mode":"form","message":"Choose","requestedSchema":{"type":"object","properties":{"choice":{"type":"string","enum":["a","b"]}},"required":["choice"]}}}'
                IFS= read -r response
                case "$response" in *'"id":"q1"'*'"action":"decline"'*|*'"id":"q1"'*'"action":"cancel"'*) ;; *) exit 2 ;; esac
                printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"stopReason":"end_turn"}}'
            "#).await;
            if !expired {
                driver
                    .answer_form(uuid::Uuid::new_v4().to_string(), "decline".into(), None)
                    .unwrap();
                driver
                    .answer_form(
                        token.clone(),
                        "accept".into(),
                        Some(json!({"choice":"wrong"})),
                    )
                    .unwrap();
                driver.answer_form(token, "decline".into(), None).unwrap();
            }
            let reason = if expired { "expired" } else { "decline" };
            assert!(
                matches!(event(&mut driver, 3).await, PromptEvent::FormClosed(value) if value["reason"] == reason)
            );
            assert!(matches!(
                event(&mut driver, 2).await,
                PromptEvent::Finished(_)
            ));
        }
    }

    #[tokio::test]
    async fn cancelling_turn_cancels_pending_form_and_invalidates_answer() {
        let (mut driver, token) = form_driver(r#"
            printf '%s\n' '{"jsonrpc":"2.0","id":"q1","method":"elicitation/create","params":{"sessionId":"session-a","mode":"form","message":"Choose","requestedSchema":{"type":"object","properties":{}}}}'
            IFS= read -r cancel
            case "$cancel" in *'"method":"session/cancel"'*) ;; *) exit 2 ;; esac
            IFS= read -r response
            case "$response" in *'"id":"q1"'*'"action":"cancel"'*) ;; *) exit 3 ;; esac
            printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"stopReason":"cancelled"}}'
        "#).await;
        driver.cancel().unwrap();
        assert!(
            matches!(event(&mut driver, 2).await, PromptEvent::FormClosed(value) if value["reason"] == "cancelled")
        );
        assert!(matches!(
            event(&mut driver, 2).await,
            PromptEvent::Finished(_)
        ));
        assert!(driver
            .answer_form(token, "accept".into(), Some(json!({})))
            .is_err());
    }

    #[tokio::test]
    async fn unsupported_elicitation_returns_error_and_accepts_chat_fallback() {
        let mut driver = prompt_driver(r#"
            printf '%s\n' '{"jsonrpc":"2.0","id":"question-1","method":"elicitation/create","params":{"sessionId":"session-a","mode":"form","message":"Choose","requestedSchema":{"type":"object","properties":{}}}}'
            IFS= read -r response
            case "$response" in *'"code":-32602'*'"id":"question-1"'*) ;; *) exit 2 ;; esac
            printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"session-a","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Choose in chat"}}}}' '{"jsonrpc":"2.0","id":3,"result":{"stopReason":"end_turn"}}'
        "#).await;
        assert!(
            matches!(event(&mut driver, 2).await, PromptEvent::Update(value) if value.pointer("/params/update/content/text").and_then(Value::as_str) == Some("Choose in chat"))
        );
        assert!(matches!(
            event(&mut driver, 2).await,
            PromptEvent::Finished(_)
        ));
    }

    #[tokio::test]
    async fn explicit_cancel_waits_for_correlated_terminal_reply() {
        let mut owner = SessionOwner::default();
        let binding = owner.start(prompt_fixture(r#"
            IFS= read -r cancel
            case "$cancel" in *'"method":"session/cancel"'*) ;; *) exit 2 ;; esac
            printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"session-a","update":{}}}' '{"jsonrpc":"2.0","id":3,"result":{"stopReason":"cancelled"}}'
        "#), "host-a", "/owned").await.unwrap();
        let mut driver = owner.prompt(&binding, "hello").unwrap();
        driver.cancel().unwrap();
        updates_then_finished(&mut driver, 1).await;
    }

    #[tokio::test]
    async fn cancel_times_out_when_agent_never_finishes() {
        let mut owner = SessionOwner::default();
        let binding = owner
            .start(
                prompt_fixture("IFS= read -r cancel; IFS= read -r never"),
                "host-a",
                "/owned",
            )
            .await
            .unwrap();
        let mut driver = owner.prompt(&binding, "hello").unwrap();
        driver.cancel().unwrap();
        assert!(matches!(event(&mut driver, 8).await, PromptEvent::Failed));
    }

    #[tokio::test]
    async fn stale_binding_cannot_start_prompt_or_retire_current_session() {
        let mut owner = SessionOwner::default();
        let old = owner
            .start(fixture("session-a"), "host-a", "/owned")
            .await
            .unwrap();
        let current = owner
            .start(fixture("session-a"), "host-a", "/owned")
            .await
            .unwrap();
        assert!(owner.prompt(&old, "hello").is_err());
        assert!(owner.next_update(&current).await.is_ok());
        owner.close().await;
    }

    #[tokio::test]
    async fn prompt_rejects_wrong_response_and_cross_session_update() {
        for body in [
            r#"printf '%s\n' '{"jsonrpc":"2.0","id":4,"result":{"stopReason":"end_turn"}}'"#,
            r#"printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"other","update":{}}}'"#,
            r#"printf '%s\n' '{"jsonrpc":"2.0","id":7,"method":"session/request_permission","params":{"sessionId":"other"}}'"#,
            r#"printf '%s\n' '{"jsonrpc":"2.0","id":7,"method":"elicitation/create","params":{"sessionId":"other","mode":"form"}}'"#,
        ] {
            let mut owner = SessionOwner::default();
            let binding = owner
                .start(prompt_fixture(body), "host-a", "/owned")
                .await
                .unwrap();
            let mut driver = owner.prompt(&binding, "hello").unwrap();
            assert!(matches!(event(&mut driver, 2).await, PromptEvent::Failed));
        }
    }

    /// Resume the owned session against an agent that answers with these frames.
    async fn resume_answered_by(frames: &str) -> (SessionOwner, bool) {
        let mut command = Command::new("/bin/sh");
        command.arg("-c").arg(format!(
            r#"
            IFS= read -r init
            printf '%s\n' '{{"jsonrpc":"2.0","id":1,"result":{{"protocolVersion":1,"agentCapabilities":{{"sessionCapabilities":{{"resume":{{}}}}}}}}}}'
            IFS= read -r resume
            printf '%s\n' {frames}
            IFS= read -r keep_open
        "#
        ));
        let candidate = ResumeCandidate::prepare(command, false)
            .await
            .unwrap()
            .unwrap();
        let previous = Binding {
            host: "host-a".into(),
            generation: 1,
            session_id: "owned".into(),
        };
        let mut owner = SessionOwner::default();
        let attached = candidate
            .attach(&mut owner, &previous, "/owned")
            .await
            .is_ok();
        (owner, attached)
    }

    #[tokio::test]
    async fn resume_rejects_replay_before_response() {
        let (owner, attached) = resume_answered_by(
            r#"'{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"owned","update":{}}}' '{"jsonrpc":"2.0","id":2,"result":{}}'"#,
        )
        .await;
        assert!(!attached);
        assert!(owner.connection.is_none());
    }

    #[tokio::test]
    async fn restores_an_existing_session_on_a_fresh_owner() {
        let mut command = Command::new("/bin/sh");
        command.arg("-c").arg(r#"
IFS= read -r init
printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1,"agentCapabilities":{"loadSession":true}}}'
IFS= read -r load
case "$load" in *'"method":"session/load"'*'"sessionId":"owned"'*) ;; *) exit 2 ;; esac
printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"owned","update":{"sessionUpdate":"user_message_chunk","content":{"type":"text","text":"earlier"}}}}' '{"jsonrpc":"2.0","id":2,"result":{}}'
IFS= read -r prompt
case "$prompt" in *'"method":"session/prompt"'*'"sessionId":"owned"'*) ;; *) exit 3 ;; esac
printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"stopReason":"end_turn"}}'
IFS= read -r end
"#);
        let mut owner = SessionOwner::default();
        let (binding, history) = owner
            .restore(command, "host-a", "/owned", "owned".into())
            .await
            .unwrap();
        assert_eq!(history, vec![json!({"role":"user","text":"earlier"})]);
        let mut driver = owner.prompt(&binding, "continue").unwrap();
        assert!(matches!(
            event(&mut driver, 2).await,
            PromptEvent::Finished(_)
        ));
    }

    #[tokio::test]
    async fn load_rejects_foreign_frames_oversized_history_and_partial_replay() {
        let update = r#"'{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"owned","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"previous"}}}}'"#;
        let done = r#"'{"jsonrpc":"2.0","id":2,"result":{}}'"#;
        for body in [
            format!("printf '%s\\n' {} {done}", update.replace("previous", &"x".repeat(49 * 1024))),
            format!("printf '%s\\n' {} {done}", update.replace("owned", "other")),
            format!("n=0; while [ \"$n\" -lt 257 ]; do printf '%s\\n' {update}; n=$((n+1)); done; printf '%s\\n' {done}"),
            format!("printf '%s\\n' {update}"),
        ] {
            let script = format!(r#"
IFS= read -r init
printf '%s\n' '{{"jsonrpc":"2.0","id":1,"result":{{"protocolVersion":1,"agentCapabilities":{{"loadSession":true}}}}}}'
IFS= read -r load
{body}
"#);
            let mut command = Command::new("/bin/sh");
            command.arg("-c").arg(script);
            let candidate = ResumeCandidate::prepare(command, true).await.unwrap().unwrap();
            let mut owner = SessionOwner::default();
            let previous = Binding { host: "host-a".into(), generation: 1, session_id: "owned".into() };
            assert!(candidate.attach(&mut owner, &previous, "/owned").await.is_err());
            assert!(owner.connection.is_none());
        }
    }

    #[tokio::test]
    async fn binds_session_and_retires_replaced_generation() {
        let mut owner = SessionOwner::default();
        let first = owner
            .start(fixture("session-a"), "host-a", "/owned")
            .await
            .unwrap();
        let update = owner.next_update(&first).await.unwrap();
        assert_eq!(update["params"]["sessionId"], "session-a");
        let second = owner
            .start(fixture("session-a"), "host-a", "/owned")
            .await
            .unwrap();
        assert_ne!(first, second);
        assert!(owner.next_update(&first).await.is_err());
        assert!(owner.next_update(&second).await.is_ok());
        owner.close().await;
        assert!(owner.next_update(&second).await.is_err());
    }

    #[tokio::test]
    async fn bindings_cannot_be_reused_across_owners() {
        let mut first_owner = SessionOwner::default();
        let mut second_owner = SessionOwner::default();
        let first = first_owner
            .start(fixture("session-a"), "host-a", "/owned")
            .await
            .unwrap();
        let second = second_owner
            .start(fixture("session-a"), "host-a", "/owned")
            .await
            .unwrap();
        assert_ne!(first, second);
        assert!(second_owner.next_update(&first).await.is_err());
        assert!(second_owner.next_update(&second).await.is_ok());
        first_owner.close().await;
        second_owner.close().await;
    }

    #[tokio::test]
    async fn rejects_wrong_session_and_invalidates_connection() {
        let mut owner = SessionOwner::default();
        let binding = owner
            .start(fixture("other"), "host-a", "/owned")
            .await
            .unwrap();
        assert!(owner.next_update(&binding).await.is_err());
        assert!(owner.next_update(&binding).await.is_err());
    }

    #[tokio::test]
    async fn eof_after_creation_retires_binding() {
        let mut command = Command::new("/bin/sh");
        command.arg("-c").arg(
            r#"
            IFS= read -r init
            printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1}}'
            IFS= read -r new
            printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{"sessionId":"session-a"}}'
            printf '%s' '{"jsonrpc":"2.0",'
        "#,
        );
        let mut owner = SessionOwner::default();
        let binding = owner.start(command, "host-a", "/owned").await.unwrap();
        assert!(owner.next_update(&binding).await.is_err());
        assert!(owner.connection.is_none());
    }

    #[tokio::test]
    async fn setup_rejects_agent_requests_before_creating_binding() {
        let mut command = Command::new("/bin/sh");
        command.arg("-c").arg(r#"
            IFS= read -r init
            printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1}}'
            IFS= read -r new
            printf '%s\n' '{"jsonrpc":"2.0","id":42,"method":"session/request_permission","params":{"sessionId":"session-a"}}' '{"jsonrpc":"2.0","id":2,"result":{"sessionId":"session-a"}}'
            IFS= read -r keep_open
        "#);
        let mut owner = SessionOwner::default();
        assert!(owner.start(command, "host-a", "/owned").await.is_err());
        assert!(owner.connection.is_none());
    }

    #[tokio::test]
    async fn failed_start_leaves_no_binding_and_can_retry() {
        for script in [
            "exit 0",
            "IFS= read -r line; printf '%s\\n' '{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"protocolVersion\":1},\"error\":{}}'",
            r#"
            IFS= read -r init
            printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1}}'
            IFS= read -r new
            printf '%s\n' '{"jsonrpc":"2.0","id":2,"error":{"code":-32000,"message":"Authentication required"}}'
            IFS= read -r keep_open
        "#,
        ] {
            let mut command = Command::new("/bin/sh");
            command.arg("-c").arg(script);
            let mut owner = SessionOwner::default();
            assert!(matches!(
                owner.start(command, "host-a", "/owned").await,
                Err(Error::Installation("AntigravityAcpUnavailable"))
            ));
            assert!(owner.connection.is_none());
            let binding = owner
                .start(fixture("session-a"), "host-a", "/owned")
                .await
                .unwrap();
            assert_eq!(binding.session_id, "session-a");
        }
    }
}
