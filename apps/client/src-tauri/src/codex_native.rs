//! An opt-in local Codex app-server session. Only the actor owns its stdio and request IDs.
use crate::{
    app_lock::{AccessLease, Guarded, GuardedError},
    host::{Chunk, CommandStream, Host},
    local::LocalState,
    ssh::{self, AppState, Result, SshError},
};
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    sync::Arc,
    time::Duration,
};
use tauri::State;
use tokio::{
    sync::{mpsc, oneshot, watch, Mutex},
    task::JoinHandle,
};
use uuid::Uuid;

type Protected<T> = std::result::Result<Guarded<T>, GuardedError<SshError>>;
const IO_TIMEOUT: Duration = Duration::from_secs(8);
const MAX_FRAME: usize = 256 * 1024;

// This binary's read-only thread start has executable proof against a project
// that has no trust entry. Gate before disclosing the reviewed directory.
const VERIFIED_USER_AGENT: &str = "lazysh/0.175.0";

fn verified_runtime(result: &Value) -> bool {
    result["platformFamily"] == "unix"
        && result["platformOs"] == "linux"
        && bounded(&result["userAgent"], 1024, false)
            .and_then(|value| value.split_ascii_whitespace().next())
            == Some(VERIFIED_USER_AGENT)
}

fn unavailable() -> SshError {
    SshError::new(
        "codex_native_unavailable",
        "The private Codex session is unavailable",
    )
}
fn stale() -> SshError {
    SshError::new(
        "codex_native_stale",
        "This Codex request is no longer current",
    )
}

#[derive(Default)]
pub struct CodexNativeSessions(Mutex<HashMap<String, Arc<Session>>>);
struct Session {
    host: String,
    generation: u64,
    cwd: String,
    launch: Mutex<Option<Launch>>,
    input: mpsc::Sender<Action>,
    output: Mutex<mpsc::Receiver<Event>>,
    stop: watch::Sender<bool>,
    task: Mutex<Option<JoinHandle<()>>>,
}
struct Launch {
    actions: mpsc::Receiver<Action>,
    events: mpsc::Sender<Event>,
}

impl Session {
    async fn close(&self) {
        self.stop.send_replace(true);
        self.launch.lock().await.take();
        if let Some(mut task) = self.task.lock().await.take() {
            if tokio::time::timeout(Duration::from_secs(3), &mut task)
                .await
                .is_err()
            {
                task.abort();
                let _ = task.await;
            }
        }
    }
}
impl Drop for Session {
    fn drop(&mut self) {
        self.stop.send_replace(true);
    }
}
impl CodexNativeSessions {
    async fn owned(&self, lease: &AccessLease, host: &str, id: &str) -> Result<Arc<Session>> {
        lease.check()?;
        self.0
            .lock()
            .await
            .get(id)
            .filter(|entry| {
                entry.host == host
                    && entry.generation == lease.generation()
                    && !*entry.stop.borrow()
            })
            .cloned()
            .ok_or_else(stale)
    }

    async fn reserve(&self, lease: &AccessLease, host: String, cwd: String) -> Result<Opened> {
        let mut entries = self.0.lock().await;
        entries.retain(|_, entry| !entry.input.is_closed());
        if entries.len() >= 8 || entries.values().any(|entry| entry.host == host) {
            return Err(unavailable());
        }
        let (input, actions) = mpsc::channel(8);
        let (events, output) = mpsc::channel(64);
        let (stop, _) = watch::channel(false);
        let id = Uuid::new_v4().to_string();
        lease
            .with_current(|| {
                entries.insert(
                    id.clone(),
                    Arc::new(Session {
                        host,
                        generation: lease.generation(),
                        cwd,
                        launch: Mutex::new(Some(Launch { actions, events })),
                        input,
                        output: Mutex::new(output),
                        stop,
                        task: Mutex::new(None),
                    }),
                );
                Opened { id }
            })
            .map_err(Into::into)
    }

    async fn remove(&self, id: &str) {
        let entry = self.0.lock().await.remove(id);
        if let Some(entry) = entry {
            entry.close().await;
        }
    }

    pub(crate) async fn cancel_for_lock(&self) {
        let entries = std::mem::take(&mut *self.0.lock().await);
        for (_, entry) in entries {
            entry.close().await;
        }
    }
}

#[derive(Serialize)]
pub struct Opened {
    id: String,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Question {
    id: String,
    header: String,
    question: String,
    options: Vec<OptionLabel>,
    is_other: bool,
    is_secret: bool,
}
#[derive(Clone, Serialize)]
struct OptionLabel {
    label: String,
    description: String,
}
#[derive(Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Event {
    Text {
        text: String,
    },
    Question {
        token: String,
        questions: Vec<Question>,
    },
    QuestionClosed {
        token: String,
    },
    Finished,
    Blocked,
    Closed,
}
type Answers = BTreeMap<String, String>;
enum Action {
    Send(String, oneshot::Sender<Result<()>>),
    Answer(String, Answers, oneshot::Sender<Result<bool>>),
    Stop(oneshot::Sender<Result<()>>),
}

fn valid_text(text: &str, multiline: bool) -> bool {
    !text
        .chars()
        .any(|ch| ch.is_control() && !(multiline && matches!(ch, '\n' | '\t')))
}

fn bounded(value: &Value, max: usize, multiline: bool) -> Option<&str> {
    value
        .as_str()
        .filter(|text| text.len() <= max && valid_text(text, multiline))
}
fn identity(value: &Value) -> Option<&str> {
    bounded(value, 256, false).filter(|text| !text.is_empty())
}
fn request_id(value: &Value) -> bool {
    value.as_i64().is_some() || identity(value).is_some()
}

struct Request {
    id: Value,
    turn: String,
    item: String,
    token: String,
    questions: Vec<Question>,
    submitted: bool,
}

fn read_questions(value: &Value) -> Option<Vec<Question>> {
    let rows = value
        .as_array()
        .filter(|rows| (1..=8).contains(&rows.len()))?;
    let mut ids = HashSet::new();
    rows.iter()
        .map(|row| {
            let id = identity(&row["id"])?;
            if !ids.insert(id) {
                return None;
            }
            let mut labels = HashSet::new();
            let options = match &row["options"] {
                Value::Null => Vec::new(),
                options => options
                    .as_array()
                    .filter(|options| options.len() <= 12)?
                    .iter()
                    .map(|item| {
                        let label = bounded(&item["label"], 512, false)
                            .filter(|label| !label.is_empty())?;
                        if !labels.insert(label) {
                            return None;
                        }
                        Some(OptionLabel {
                            label: label.into(),
                            description: bounded(&item["description"], 2048, true)?.into(),
                        })
                    })
                    .collect::<Option<Vec<_>>>()?,
            };
            let is_other = row["isOther"].as_bool()?;
            let is_secret = row["isSecret"].as_bool()?;
            if options.is_empty() && !is_other {
                return None;
            }
            Some(Question {
                id: id.into(),
                header: bounded(&row["header"], 512, false)?.into(),
                question: bounded(&row["question"], 4096, true)
                    .filter(|text| !text.trim().is_empty())?
                    .into(),
                options,
                is_other,
                is_secret,
            })
        })
        .collect()
}

impl Request {
    fn result(&self, answers: &Answers) -> Option<Value> {
        if answers.len() != self.questions.len() {
            return None;
        }
        let mut result = serde_json::Map::new();
        for q in &self.questions {
            let text = answers.get(&q.id)?;
            if text.len() > 4096
                || !valid_text(text, true)
                || text.trim().is_empty()
                || (!q.is_other && !q.options.iter().any(|o| &o.label == text))
            {
                return None;
            }
            result.insert(q.id.clone(), json!({"answers":[text]}));
        }
        Some(json!({"jsonrpc":"2.0","id":self.id,"result":{"answers":result}}))
    }
}

enum Transport {
    Process(CommandStream),
    #[cfg(test)]
    Fixture(tokio::io::DuplexStream),
}
impl Transport {
    async fn next(&mut self) -> Result<Chunk> {
        match self {
            Self::Process(stream) => stream.next().await,
            #[cfg(test)]
            Self::Fixture(stream) => {
                use tokio::io::AsyncReadExt;
                let mut bytes = vec![0; 4096];
                let len = stream.read(&mut bytes).await.map_err(|_| unavailable())?;
                bytes.truncate(len);
                Ok(if len == 0 {
                    Chunk::Closed
                } else {
                    Chunk::Data(bytes)
                })
            }
        }
    }
    async fn write(&mut self, bytes: &[u8]) -> Result<()> {
        match self {
            Self::Process(stream) => stream.write(bytes).await,
            #[cfg(test)]
            Self::Fixture(stream) => {
                use tokio::io::AsyncWriteExt;
                stream.write_all(bytes).await.map_err(|_| unavailable())
            }
        }
    }
    async fn close(self) {
        match self {
            Self::Process(stream) => stream.close().await,
            #[cfg(test)]
            Self::Fixture(_) => {}
        }
    }
}

struct Wire {
    stream: Transport,
    pending: Vec<u8>,
    scanned: usize,
    echo_limit: usize,
}
impl Wire {
    async fn send(&mut self, value: Value) -> Result<()> {
        let prompt = value["method"] == "turn/start";
        let mut bytes = serde_json::to_vec(&value).map_err(|_| unavailable())?;
        if prompt {
            // The audited server includes the user's exact prompt in item/completed.
            // Give that one echo a budget based on the actual admitted write.
            self.echo_limit = bytes.len().saturating_add(MAX_FRAME);
        }
        bytes.push(b'\n');
        tokio::time::timeout(IO_TIMEOUT, self.stream.write(&bytes))
            .await
            .map_err(|_| unavailable())?
    }

    async fn read(&mut self) -> Result<Value> {
        loop {
            let limit = self.echo_limit.max(MAX_FRAME);
            if let Some(newline) = self.pending[self.scanned..]
                .iter()
                .position(|byte| *byte == b'\n')
            {
                let end = self.scanned + newline;
                if end >= limit {
                    return Err(unavailable());
                }
                let frame: Value =
                    serde_json::from_slice(&self.pending[..end]).map_err(|_| unavailable())?;
                self.pending.drain(..=end);
                self.scanned = 0;
                let user_echo = frame["method"] == "item/completed"
                    && frame["params"]["item"]["type"] == "userMessage"
                    && frame.get("id").is_none();
                if end >= MAX_FRAME {
                    if !user_echo {
                        return Err(unavailable());
                    }
                    self.pending.shrink_to(MAX_FRAME);
                }
                if user_echo {
                    self.echo_limit = 0;
                }
                return Ok(frame);
            }
            if self.pending.len() >= limit {
                return Err(unavailable());
            }
            self.scanned = self.pending.len();
            match self.stream.next().await? {
                Chunk::Data(bytes) => self.pending.extend(bytes),
                Chunk::Other => {}
                Chunk::Closed | Chunk::Failed => return Err(unavailable()),
            }
        }
    }

    async fn start(&mut self, cwd: &str) -> Result<(String, String, Value)> {
        let init = "lazysh-initialize";
        self.send(
            json!({"jsonrpc":"2.0","id":init,"method":"initialize","params":{
                "clientInfo":{"name":"lazysh","version":env!("CARGO_PKG_VERSION")},
                "capabilities":{"experimentalApi":true,"optOutNotificationMethods":["item/started"]}
            }}),
        )
        .await?;
        if !verified_runtime(&self.reply(init).await?) {
            return Err(unavailable());
        }
        self.send(json!({"jsonrpc":"2.0","method":"initialized"}))
            .await?;
        let start = "lazysh-thread-start";
        self.send(
            json!({"jsonrpc":"2.0","id":start,"method":"thread/start","params":{
                "cwd":cwd,"sandbox":"read-only","approvalPolicy":"never"
            }}),
        )
        .await?;
        let result = self.reply(start).await?;
        if result["sandbox"] != json!({"type":"readOnly","networkAccess":false})
            || result["approvalPolicy"] != "never"
        {
            return Err(unavailable());
        }
        let thread = identity(&result["thread"]["id"])
            .ok_or_else(unavailable)?
            .into();
        let model = identity(&result["model"]).ok_or_else(unavailable)?.into();
        let effort = result["reasoningEffort"].clone();
        if !effort.is_null() && identity(&effort).is_none() {
            return Err(unavailable());
        }
        Ok((thread, model, effort))
    }

    async fn reply(&mut self, expected: &str) -> Result<Value> {
        loop {
            let mut frame = self.read().await?;
            if frame["id"] == expected
                && frame.get("method").is_none()
                && frame["result"].is_object()
            {
                return Ok(frame["result"].take());
            }
            if frame.get("id").is_some() {
                return Err(unavailable());
            }
        }
    }
}

struct StartingTurn {
    id: String,
    deadline: tokio::time::Instant,
    accepted: oneshot::Sender<Result<()>>,
}

struct Conversation {
    thread: String,
    model: String,
    effort: Value,
    turn: Option<String>,
    starting: Option<StartingTurn>,
    early: Vec<Value>,
    pending: Option<Request>,
    seen_requests: HashSet<String>,
    interrupting: Option<String>,
}

/// A failed write is reported to the caller and ends the session.
async fn write_and_report<T>(
    wire: &mut Wire,
    value: Value,
    done: oneshot::Sender<Result<T>>,
    written: T,
) -> Result<()> {
    let result = wire.send(value).await;
    let failed = result.is_err();
    let _ = done.send(result.map(|()| written));
    if failed {
        return Err(unavailable());
    }
    Ok(())
}

fn emit(output: &mpsc::Sender<Event>, event: Event) -> Result<()> {
    output.try_send(event).map_err(|_| unavailable())
}
impl Conversation {
    fn block(&mut self, output: &mpsc::Sender<Event>) -> Result<()> {
        self.close_question(output)?;
        emit(output, Event::Blocked)?;
        // An unsupported server request is never resolved by a guessed response.
        // End the owned process so it does not retain a pending request.
        Err(unavailable())
    }

    fn close_question(&mut self, output: &mpsc::Sender<Event>) -> Result<()> {
        if let Some(pending) = self.pending.take() {
            emit(
                output,
                Event::QuestionClosed {
                    token: pending.token,
                },
            )?;
        }
        Ok(())
    }

    fn notification(&mut self, frame: Value, output: &mpsc::Sender<Event>) -> Result<()> {
        let method = frame["method"].as_str().ok_or_else(unavailable)?;
        let p = &frame["params"];
        if method == "serverRequest/resolved" {
            if p["threadId"] == self.thread
                && self
                    .pending
                    .as_ref()
                    .is_some_and(|q| q.id == p["requestId"])
            {
                self.close_question(output)?;
            }
            return Ok(());
        }
        if frame.get("id").is_some() {
            if !request_id(&frame["id"])
                || p["threadId"] != self.thread
                || p["turnId"].as_str() != self.turn.as_deref()
                || self.turn.is_none()
                || self.pending.is_some()
                || method != "item/tool/requestUserInput"
                || p["isBlocking"] != true
            {
                return self.block(output);
            }
            let (Some(item), Some(questions)) =
                (identity(&p["itemId"]), read_questions(&p["questions"]))
            else {
                return self.block(output);
            };
            let key = frame["id"].to_string();
            if self.seen_requests.len() >= 1024 || !self.seen_requests.insert(key) {
                return self.block(output);
            }
            let token = Uuid::new_v4().to_string();
            self.pending = Some(Request {
                id: frame["id"].clone(),
                turn: self.turn.clone().ok_or_else(unavailable)?,
                item: item.into(),
                token: token.clone(),
                questions: questions.clone(),
                submitted: false,
            });
            return emit(output, Event::Question { token, questions });
        }
        match method {
            "item/agentMessage/delta"
                if p["threadId"] == self.thread
                    && p["turnId"].as_str() == self.turn.as_deref()
                    && self.turn.is_some() =>
            {
                let text = bounded(&p["delta"], 64 * 1024, true).ok_or_else(unavailable)?;
                emit(output, Event::Text { text: text.into() })?;
            }
            "item/completed"
                if p["threadId"] == self.thread
                    && p["turnId"].as_str() == self.turn.as_deref()
                    && self.turn.is_some()
                    && p["item"]["type"] == "plan" =>
            {
                // The completed plan is authoritative. Streaming deltas can differ.
                let text = bounded(&p["item"]["text"], MAX_FRAME, true).ok_or_else(unavailable)?;
                emit(
                    output,
                    Event::Text {
                        text: format!("\n\n{text}"),
                    },
                )?;
            }
            "turn/completed"
                if p["threadId"] == self.thread
                    && p["turn"]["id"].as_str() == self.turn.as_deref()
                    && self.turn.is_some() =>
            {
                self.close_question(output)?;
                self.turn = None;
                emit(output, Event::Finished)?;
            }
            _ => {}
        }
        Ok(())
    }

    fn incoming(&mut self, frame: Value, output: &mpsc::Sender<Event>) -> Result<()> {
        // Checked first: the reply can trail its turn and arrive while the next one starts.
        // A refusal means the turn already ended, so either reply settles the request.
        if frame.get("method").is_none()
            && self.interrupting.is_some()
            && frame["id"].as_str() == self.interrupting.as_deref()
        {
            self.interrupting = None;
            return Ok(());
        }
        if let Some(expected) = &self.starting {
            if frame.get("method").is_some() {
                if self.early.len() >= 16 {
                    return Err(unavailable());
                }
                self.early.push(frame);
                return Ok(());
            }
            if frame["id"] != expected.id {
                return Err(unavailable());
            }
            let start = self.starting.take().ok_or_else(unavailable)?;
            if let Some(turn) = identity(&frame["result"]["turn"]["id"]) {
                self.turn = Some(turn.into());
                let _ = start.accepted.send(Ok(()));
                for early in std::mem::take(&mut self.early) {
                    self.notification(early, output)?;
                }
                return Ok(());
            }
            self.early.clear();
            let _ = start.accepted.send(Err(unavailable()));
            return self.block(output);
        }
        self.notification(frame, output)
    }

    async fn action(&mut self, action: Action, wire: &mut Wire) -> Result<()> {
        match action {
            Action::Send(text, done) => {
                if done.is_closed() {
                    return Ok(());
                }
                let valid = valid_text(&text, true) && !text.trim().is_empty();
                if !valid
                    || self.turn.is_some()
                    || self.starting.is_some()
                    || self.pending.is_some()
                {
                    let _ = done.send(Err(stale()));
                    return Ok(());
                }
                let id = format!("lazysh-turn-{}", Uuid::new_v4().simple());
                let deadline = tokio::time::Instant::now() + IO_TIMEOUT;
                let result = wire.send(json!({"jsonrpc":"2.0","id":id,"method":"turn/start","params":{
                    "threadId":self.thread,
                    "input":[{"type":"text","text":text,"textElements":[]}],
                    "collaborationMode":{"mode":"plan","settings":{
                        "model":self.model,"reasoning_effort":self.effort,"developer_instructions":null
                    }}
                }})).await;
                if result.is_err() {
                    let _ = done.send(Err(unavailable()));
                    return Err(unavailable());
                }
                self.starting = Some(StartingTurn {
                    id,
                    deadline,
                    accepted: done,
                });
            }
            Action::Stop(done) => {
                if done.is_closed() {
                    return Ok(());
                }
                let Some(turn) = self.turn.as_ref().filter(|_| self.interrupting.is_none()) else {
                    let _ = done.send(Ok(()));
                    return Ok(());
                };
                let id = format!("lazysh-interrupt-{}", Uuid::new_v4().simple());
                let interrupt = json!({"jsonrpc":"2.0","id":id,"method":"turn/interrupt","params":{
                    "threadId":self.thread,"turnId":turn
                }});
                self.interrupting = Some(id);
                write_and_report(wire, interrupt, done, ()).await?;
            }
            Action::Answer(token, answers, done) => {
                if done.is_closed() {
                    return Ok(());
                }
                let current = self.pending.as_mut().filter(|q| {
                    !q.submitted
                        && q.token == token
                        && Some(q.turn.as_str()) == self.turn.as_deref()
                        && !q.item.is_empty()
                });
                let Some(reply) = current.and_then(|q| {
                    let result = q.result(&answers)?;
                    q.submitted = true;
                    Some(result)
                }) else {
                    let _ = done.send(Ok(false));
                    return Ok(());
                };
                // Consume before the write. A stopped or partially written response is never retried.
                write_and_report(wire, reply, done, true).await?;
            }
        }
        Ok(())
    }
}

async fn run(
    wire: &mut Wire,
    cwd: String,
    ready: oneshot::Sender<Result<()>>,
    mut input: mpsc::Receiver<Action>,
    output: mpsc::Sender<Event>,
) -> Result<()> {
    let started = tokio::time::timeout(IO_TIMEOUT, wire.start(&cwd)).await;
    let (thread, model, effort) = match started {
        Ok(Ok(started)) => started,
        _ => {
            let _ = ready.send(Err(unavailable()));
            return Err(unavailable());
        }
    };
    ready.send(Ok(())).map_err(|_| unavailable())?;
    let mut session = Conversation {
        thread,
        model,
        effort,
        turn: None,
        starting: None,
        early: Vec::new(),
        pending: None,
        seen_requests: HashSet::new(),
        interrupting: None,
    };
    loop {
        let deadline = session.starting.as_ref().map(|turn| turn.deadline);
        tokio::select! {
            biased;
            _ = async {
                match deadline {
                    Some(deadline) => tokio::time::sleep_until(deadline).await,
                    None => std::future::pending().await,
                }
            } => return Err(unavailable()),
            incoming = wire.read() => session.incoming(incoming?, &output)?,
            action = input.recv() => match action {
                Some(action) => session.action(action, wire).await?,
                None => break,
            },
        }
    }
    Ok(())
}

async fn drive(
    mut wire: Wire,
    cwd: String,
    ready: oneshot::Sender<Result<()>>,
    launch: Launch,
    owner: AccessLease,
    closed: watch::Receiver<bool>,
    mut stopping: watch::Receiver<bool>,
) {
    let _ = ssh::until_closed(&owner, closed, async {
        tokio::select! {
            biased;
            _ = stopping.wait_for(|stop| *stop) => Ok(()),
            result = run(&mut wire, cwd, ready, launch.actions, launch.events) => result,
        }
    })
    .await;
    wire.stream.close().await;
}

#[tauri::command]
pub async fn codex_native_open(
    access: AccessLease,
    state: State<'_, AppState>,
    local: State<'_, LocalState>,
    sessions: State<'_, CodexNativeSessions>,
    host_session: String,
    cwd: String,
) -> Protected<Opened> {
    access
        .run(async {
            if !cfg!(all(desktop, target_os = "linux")) || !host_session.starts_with("local:") {
                return Err(unavailable());
            }
            ssh::check_path(&cwd)?;
            let cwd = std::fs::canonicalize(cwd).map_err(|_| unavailable())?;
            let cwd = cwd
                .to_str()
                .filter(|_| cwd.is_dir())
                .ok_or_else(unavailable)?
                .to_owned();
            ssh::check_path(&cwd)?;
            Host::resolve(&state, &local, &host_session, &access).await?;
            sessions.reserve(&access, host_session, cwd).await
        })
        .await
}

#[tauri::command]
pub async fn codex_native_start(
    access: AccessLease,
    state: State<'_, AppState>,
    local: State<'_, LocalState>,
    sessions: State<'_, CodexNativeSessions>,
    host_session: String,
    id: String,
) -> Protected<()> {
    access
        .run(async {
            let entry = sessions.owned(&access, &host_session, &id).await?;
            let host = Host::resolve(&state, &local, &host_session, &access).await?;
            let (ready, started) = oneshot::channel();
            let mut slot = entry.task.lock().await;
            let mut stopping = entry.stop.subscribe();
            if *stopping.borrow() {
                return Err(stale());
            }
            let launch = entry.launch.lock().await.take().ok_or_else(stale)?;
            let owner = access.clone();
            let cwd = entry.cwd.clone();
            let closed = host.closed();
            *slot = Some(tokio::spawn(async move {
                let stream = ssh::until_closed(&owner, closed.clone(), async {
                    tokio::select! {
                        biased;
                        _ = stopping.wait_for(|stop| *stop) => Err(stale()),
                        result = host.owned_codex_stream(&owner) => result,
                    }
                })
                .await;
                let Ok(stream) = stream else {
                    return;
                };
                let wire = Wire {
                    stream: Transport::Process(stream),
                    pending: Vec::new(),
                    scanned: 0,
                    echo_limit: 0,
                };
                drive(wire, cwd, ready, launch, owner, closed, stopping).await;
            }));
            drop(slot);
            if !matches!(started.await, Ok(Ok(()))) {
                sessions.remove(&id).await;
                return Err(unavailable());
            }
            if *entry.stop.borrow() {
                return Err(stale());
            }
            Ok(())
        })
        .await
}

/// Hands one action to the actor that owns this session and waits for its outcome.
async fn request<T>(
    access: &AccessLease,
    sessions: &CodexNativeSessions,
    host_session: &str,
    id: &str,
    action: impl FnOnce(oneshot::Sender<Result<T>>) -> Action,
) -> Protected<T> {
    access
        .run(async {
            let entry = sessions.owned(access, host_session, id).await?;
            let (done, result) = oneshot::channel();
            entry.input.send(action(done)).await.map_err(|_| stale())?;
            result.await.map_err(|_| stale())?
        })
        .await
}

#[tauri::command]
pub async fn codex_native_send(
    access: AccessLease,
    sessions: State<'_, CodexNativeSessions>,
    host_session: String,
    id: String,
    text: String,
) -> Protected<()> {
    request(&access, &sessions, &host_session, &id, |done| {
        Action::Send(text, done)
    })
    .await
}

#[tauri::command]
pub async fn codex_native_answer(
    access: AccessLease,
    sessions: State<'_, CodexNativeSessions>,
    host_session: String,
    id: String,
    token: String,
    answers: Answers,
) -> Protected<bool> {
    request(&access, &sessions, &host_session, &id, |done| {
        Action::Answer(token, answers, done)
    })
    .await
}

#[tauri::command]
pub async fn codex_native_stop(
    access: AccessLease,
    sessions: State<'_, CodexNativeSessions>,
    host_session: String,
    id: String,
) -> Protected<()> {
    request(&access, &sessions, &host_session, &id, Action::Stop).await
}

#[tauri::command]
pub async fn codex_native_next(
    access: AccessLease,
    sessions: State<'_, CodexNativeSessions>,
    host_session: String,
    id: String,
) -> Protected<Event> {
    access
        .run(async {
            let entry = sessions.owned(&access, &host_session, &id).await?;
            let next = entry.output.lock().await.recv().await;
            if let Some(event) = next {
                return Ok(event);
            }
            sessions.remove(&id).await;
            Ok(Event::Closed)
        })
        .await
}

#[tauri::command]
pub async fn codex_native_close(
    access: AccessLease,
    sessions: State<'_, CodexNativeSessions>,
    host_session: String,
    id: String,
) -> Protected<()> {
    access
        .run(async {
            sessions.owned(&access, &host_session, &id).await?;
            sessions.remove(&id).await;
            Ok(())
        })
        .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(stream: tokio::io::DuplexStream) -> Wire {
        Wire {
            stream: Transport::Fixture(stream),
            pending: Vec::new(),
            scanned: 0,
            echo_limit: 0,
        }
    }

    fn fixture_pair() -> (Wire, Wire) {
        let (client, server) = tokio::io::duplex(32 * 1024);
        (fixture(client), fixture(server))
    }

    async fn handshake(server: &mut Wire, sandbox: Value, approval: &str) {
        let init = server.read().await.unwrap();
        assert_eq!(init["method"], "initialize");
        assert_eq!(init["params"]["capabilities"]["experimentalApi"], true);
        server
            .send(json!({"id":init["id"],"result":{
                "userAgent":"lazysh/0.175.0 (fixture)","platformFamily":"unix","platformOs":"linux"
            }}))
            .await
            .unwrap();
        assert_eq!(server.read().await.unwrap()["method"], "initialized");
        let start = server.read().await.unwrap();
        assert_eq!(start["method"], "thread/start");
        assert_eq!(
            start["params"],
            json!({"cwd":"/owned","sandbox":"read-only","approvalPolicy":"never"})
        );
        server.send(json!({"id":start["id"],"result":{"thread":{"id":"thread"},"model":"mock-model","sandbox":sandbox,"approvalPolicy":approval}})).await.unwrap();
    }

    fn question(id: i64, turn: &str) -> Value {
        json!({"method":"item/tool/requestUserInput","id":id,"params":{
            "threadId":"thread","turnId":turn,"itemId": format!("item-{id}"),"isBlocking":true,
            "questions":[{"id":"confirm","header":"Confirm","question":"Proceed?","isOther":true,"isSecret":false,
                "options":[{"label":"Yes","description":"Continue."},{"label":"No","description":"Stop."}]}]
        }})
    }

    async fn answer(input: &mpsc::Sender<Action>, token: &str, text: &str) -> bool {
        let (done, result) = oneshot::channel();
        let answers = Answers::from([("confirm".into(), text.into())]);
        input
            .send(Action::Answer(token.into(), answers, done))
            .await
            .unwrap();
        result.await.unwrap().unwrap()
    }

    async fn form(output: &mut mpsc::Receiver<Event>) -> String {
        let Some(Event::Question { token, questions }) = output.recv().await else {
            panic!("expected question")
        };
        assert_eq!(questions[0].question, "Proceed?");
        token
    }

    async fn resolved(server: &mut Wire, output: &mut mpsc::Receiver<Event>, id: i64, token: &str) {
        server.send(json!({"method":"serverRequest/resolved","params":{"threadId":"thread","requestId":id}})).await.unwrap();
        assert!(
            matches!(output.recv().await, Some(Event::QuestionClosed {token: closed}) if closed == token)
        );
    }

    /// The actor after a verified read-only start, with the server end of its wire.
    async fn running_session() -> (
        Wire,
        mpsc::Sender<Action>,
        mpsc::Receiver<Event>,
        JoinHandle<Result<()>>,
    ) {
        let (mut client, mut server) = fixture_pair();
        let (input, actions) = mpsc::channel(8);
        let (events, output) = mpsc::channel(16);
        let (ready, started) = oneshot::channel();
        let actor =
            tokio::spawn(
                async move { run(&mut client, "/owned".into(), ready, actions, events).await },
            );
        handshake(
            &mut server,
            json!({"type":"readOnly","networkAccess":false}),
            "never",
        )
        .await;
        started.await.unwrap().unwrap();
        (server, input, output, actor)
    }

    #[tokio::test]
    async fn resolved_identical_question_cannot_answer_replacement_on_owned_wire() {
        tokio::time::timeout(Duration::from_secs(3), async {
            let (mut server, input, mut output, actor) = running_session().await;
            let (done, sent) = oneshot::channel();
            let text = "Ask me twice. ".repeat(4096);
            input.send(Action::Send(text.clone(), done)).await.unwrap();
            let start = server.read().await.unwrap();
            assert_eq!(start["params"]["input"][0]["text"], text);
            assert_eq!(start["method"], "turn/start");
            assert_eq!(start["params"]["collaborationMode"]["mode"], "plan");
            server.send(question(0, "turn")).await.unwrap();
            server.send(json!({"id":start["id"],"result":{"turn":{"id":"turn"}}})).await.unwrap();
            sent.await.unwrap().unwrap();
            let a = form(&mut output).await;
            resolved(&mut server, &mut output, 0, &a).await;
            server.send(question(1, "turn")).await.unwrap();
            let b = form(&mut output).await;
            assert_ne!(a, b);
            assert!(!answer(&input, &a, "Yes").await);
            assert!(tokio::time::timeout(Duration::from_millis(25), server.read()).await.is_err());
            assert!(answer(&input, &b, "No").await);
            assert_eq!(server.read().await.unwrap(), json!({"jsonrpc":"2.0","id":1,"result":{"answers":{"confirm":{"answers":["No"]}}}}));
            assert!(!answer(&input, &b, "Yes").await);
            assert!(tokio::time::timeout(Duration::from_millis(25), server.read()).await.is_err());
            resolved(&mut server, &mut output, 1, &b).await;
            server.send(json!({"method":"item/plan/delta","params":{"threadId":"thread","turnId":"turn","itemId":"plan","delta":"Unfinalized"}})).await.unwrap();
            server.send(json!({"method":"item/completed","params":{"threadId":"thread","turnId":"turn","item":{"id":"plan","type":"plan","text":"Final plan"}}})).await.unwrap();
            assert!(matches!(output.recv().await, Some(Event::Text { text }) if text == "\n\nFinal plan"));
            server.send(json!({"method":"turn/completed","params":{"threadId":"thread","turn":{"id":"turn"}}})).await.unwrap();
            assert!(matches!(output.recv().await, Some(Event::Finished)));
            drop(input);
            actor.await.unwrap().unwrap();
        }).await.unwrap();
    }

    async fn stop(input: &mpsc::Sender<Action>) {
        let (done, result) = oneshot::channel();
        input.send(Action::Stop(done)).await.unwrap();
        result.await.unwrap().unwrap();
    }

    async fn start_turn(input: &mpsc::Sender<Action>, server: &mut Wire) -> Value {
        let (done, sent) = oneshot::channel();
        input.send(Action::Send("Go".into(), done)).await.unwrap();
        let start = server.read().await.unwrap();
        assert_eq!(start["method"], "turn/start");
        server
            .send(json!({"id":start["id"],"result":{"turn":{"id":"turn"}}}))
            .await
            .unwrap();
        sent.await.unwrap().unwrap();
        start
    }

    #[tokio::test]
    async fn stop_interrupts_only_the_running_turn_and_its_late_reply_keeps_the_session() {
        tokio::time::timeout(Duration::from_secs(3), async {
            let (mut server, input, mut output, actor) = running_session().await;
            stop(&input).await; // idle: nothing reaches Codex, so turn/start is read next
            start_turn(&input, &mut server).await;
            stop(&input).await;
            stop(&input).await;
            let interrupt = server.read().await.unwrap();
            assert_eq!(interrupt["method"], "turn/interrupt");
            assert_eq!(
                interrupt["params"],
                json!({"threadId":"thread","turnId":"turn"})
            );
            server
                .send(json!({"method":"turn/completed","params":{"threadId":"thread","turn":{"id":"turn","status":"interrupted"}}}))
                .await
                .unwrap();
            assert!(matches!(output.recv().await, Some(Event::Finished)));
            let (done, sent) = oneshot::channel();
            input.send(Action::Send("Next".into(), done)).await.unwrap();
            let next = server.read().await.unwrap();
            assert_eq!(next["method"], "turn/start"); // the repeated stop wrote nothing
            server
                .send(json!({"id":interrupt["id"],"result":{}}))
                .await
                .unwrap();
            server
                .send(json!({"id":next["id"],"result":{"turn":{"id":"second"}}}))
                .await
                .unwrap();
            sent.await.unwrap().unwrap();
            stop(&input).await;
            assert_eq!(server.read().await.unwrap()["params"]["turnId"], "second");
            drop(input);
            actor.await.unwrap().unwrap();
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn closing_a_reservation_discards_its_spawn_permit_and_owner() {
        let authority = crate::app_lock::AccessState::disabled();
        let lease = authority.lease(None).unwrap();
        let sessions = CodexNativeSessions::default();
        let id = sessions
            .reserve(&lease, "local:one".into(), "/owned".into())
            .await
            .unwrap()
            .id;
        assert!(sessions.owned(&lease, "local:two", &id).await.is_err());
        let entry = sessions.owned(&lease, "local:one", &id).await.unwrap();
        assert!(entry.task.lock().await.is_none());
        sessions.remove(&id).await;
        assert!(entry.launch.lock().await.is_none());
        assert!(*entry.stop.borrow());
        assert!(sessions.owned(&lease, "local:one", &id).await.is_err());
        let replacement = sessions
            .reserve(&lease, "local:one".into(), "/owned".into())
            .await
            .unwrap();
        assert_ne!(replacement.id, id);
        authority.replace_renderer().unwrap();
        assert!(sessions
            .owned(&lease, "local:one", &replacement.id)
            .await
            .is_err());
        sessions.cancel_for_lock().await;
    }

    #[tokio::test]
    async fn closing_during_initialize_sends_no_project_or_turn() {
        tokio::time::timeout(Duration::from_secs(2), async {
            let (client, mut server) = fixture_pair();
            let (_input, actions) = mpsc::channel(8);
            let (events, _) = mpsc::channel(16);
            let (ready, started) = oneshot::channel();
            let (stop, stopping) = watch::channel(false);
            let (_host, closed) = watch::channel(false);
            let lease = crate::app_lock::AccessState::disabled()
                .lease(None)
                .unwrap();
            let actor = tokio::spawn(drive(
                client,
                "/owned".into(),
                ready,
                Launch { actions, events },
                lease,
                closed,
                stopping,
            ));
            let init = server.read().await.unwrap();
            assert_eq!(init["method"], "initialize");
            stop.send_replace(true);
            // A reply that was already in flight must not disclose the chosen project.
            let _ = server.send(json!({"id":init["id"],"result":{
                "userAgent":"lazysh/0.175.0 (fixture)","platformFamily":"unix","platformOs":"linux"
            }})).await;
            assert!(started.await.is_err());
            assert!(server.read().await.is_err());
            actor.await.unwrap();
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn an_unverified_runtime_never_receives_the_reviewed_directory() {
        tokio::time::timeout(Duration::from_secs(2), async {
            let (mut client, mut server) = fixture_pair();
            let actor = tokio::spawn(async move { client.start("/owned").await });
            let init = server.read().await.unwrap();
            assert_eq!(init["method"], "initialize");
            assert!(!init.to_string().contains("/owned"));
            server.send(json!({"id":init["id"],"result":{
                "userAgent":"lazysh/0.174.0 (fixture)","platformFamily":"unix","platformOs":"linux"
            }})).await.unwrap();
            assert!(actor.await.unwrap().is_err());
            assert!(server.read().await.is_err());
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn startup_refuses_expanded_sandbox_or_approval_policy_before_a_turn() {
        for (sandbox, approval) in [
            (json!({"type":"dangerFullAccess"}), "never"),
            (
                json!({"type":"readOnly","networkAccess":false}),
                "on-request",
            ),
        ] {
            tokio::time::timeout(Duration::from_secs(2), async {
                let (mut client, mut server) = fixture_pair();
                let actor = tokio::spawn(async move { client.start("/owned").await });
                handshake(&mut server, sandbox, approval).await;
                assert!(actor.await.unwrap().is_err());
                assert!(server.read().await.is_err());
            })
            .await
            .unwrap();
        }
    }

    #[tokio::test]
    async fn unsupported_approval_leaves_without_sending_a_decision() {
        let mut session = Conversation {
            thread: "thread".into(),
            model: "mock-model".into(),
            effort: Value::Null,
            turn: Some("turn".into()),
            starting: None,
            early: Vec::new(),
            pending: None,
            seen_requests: HashSet::new(),
            interrupting: None,
        };
        let (events, mut output) = mpsc::channel(8);
        let approval = json!({"id":5,"method":"item/commandExecution/requestApproval","params":{
            "threadId":"thread","turnId":"turn","itemId":"approval"
        }});
        assert!(session.incoming(approval, &events).is_err());
        assert!(matches!(output.recv().await, Some(Event::Blocked)));
        assert!(session.pending.is_none());
    }

    #[tokio::test]
    async fn only_one_large_user_message_echo_uses_the_larger_budget() {
        tokio::time::timeout(Duration::from_secs(2), async {
            let (mut client, mut server) = fixture_pair();
            let echo = json!({"method":"item/completed","params":{
                "item":{"type":"userMessage","content":[{"type":"text","text":"a".repeat(MAX_FRAME + 100)}]}
            }});
            client.echo_limit = MAX_FRAME * 2;
            let server_task = tokio::spawn(async move {
                server.send(echo.clone()).await.unwrap();
                let _ = server.send(echo).await;
            });
            assert_eq!(client.read().await.unwrap()["params"]["item"]["type"], "userMessage");
            assert_eq!(client.echo_limit, 0);
            assert!(client.read().await.is_err());
            drop(client);
            server_task.await.unwrap();
        }).await.unwrap();
    }
}
