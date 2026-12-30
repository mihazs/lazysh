//! Private authority for one original Herdr display. No provider identity is inferred.
use crate::{
    app_lock::AccessLease,
    ssh::{self, AccessResult, AppState, OwnedChannel, Result, SshError, SshHandle},
    tmux_jump::{
        chat::{
            valid_rejected_codex_editor, validate_async_other_observation, AsyncOtherEditor, Input,
            Source,
        },
        HandshakeOutput,
    },
};
use russh::ChannelMsg;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
#[cfg(desktop)]
use std::io;
use std::{
    sync::{
        atomic::{AtomicU8, Ordering},
        Arc,
    },
    time::Duration,
};
use tauri::State;
use tokio::sync::{mpsc, oneshot, watch, Notify};
use zeroize::{Zeroize, Zeroizing};

const LIMIT: usize = 32768;
const FRAME_BODY: usize = 512;
const STARTUP_LIMIT: usize = PREFIX.len() + 9 + FRAME_BODY + 1 + ssh::OUTPUT_WINDOW as usize;
const PREFIX: &[u8] = b"\x1eLAZYSH-GUARD-1:";
const DEADLINE: Duration = Duration::from_secs(3);
const MAX_OPERATION: u64 = (1u64 << 53) - 1;

#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(try_from = "String")]
struct Secret(String);
impl TryFrom<String> for Secret {
    type Error = &'static str;
    fn try_from(value: String) -> std::result::Result<Self, Self::Error> {
        if lazysh_common::valid_sha256(&value) {
            Ok(Self(value))
        } else {
            Err("guard_invalid")
        }
    }
}
impl Drop for Secret {
    fn drop(&mut self) {
        self.0.zeroize();
    }
}

#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Target {
    workspace: String,
    tab: String,
    pane: String,
    terminal: String,
    runtime_generation: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    dialog_process: Option<(String, u32, u32, u64)>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    prompt_process: Option<(String, u32, u32, u64)>,
    viewport: Viewport,
}
#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Viewport {
    x: u16,
    y: u16,
    width: u16,
    height: u16,
}
impl Target {
    fn valid(&self) -> bool {
        let process_valid = lazysh_common::valid_guarded_process(
            self.dialog_process.as_ref(),
            self.prompt_process.as_ref(),
            |agent| matches!(agent.as_str(), "claude" | "codex"),
        );
        process_valid
            && lazysh_common::valid_guarded_target(
                [&self.workspace, &self.tab, &self.pane, &self.terminal],
                self.runtime_generation,
                self.viewport.width,
                self.viewport.height,
            )
    }
    fn proves_source(&self, source: &Source) -> bool {
        self.valid()
            && self
                .dialog_process
                .as_ref()
                .map(|(agent, _, _, _)| agent.as_str())
                == source.dialog_agent()
            && self
                .prompt_process
                .as_ref()
                .is_none_or(|(agent, _, _, _)| source.prompt_agent() == Some(agent.as_str()))
    }
    fn public(&self) -> Destination {
        Destination {
            workspace: self.workspace.clone(),
            tab: self.tab.clone(),
            pane: self.pane.clone(),
            terminal: self.terminal.clone(),
            runtime_generation: self.runtime_generation.to_string(),
            viewport: self.viewport.clone(),
            prompt_runtime: None,
        }
    }

    /// Non-authorizing, opaque identity of the actual staged-prompt process in this
    /// running managed server. It survives display reconnects, not process replacement.
    fn public_prompt(&self, boot: &Secret) -> Destination {
        let mut destination = self.public();
        let identity = self
            .prompt_process
            .as_ref()
            .filter(|_| self.valid())
            .and_then(|process| {
                serde_json::to_vec(&(
                    &self.workspace,
                    &self.tab,
                    &self.pane,
                    &self.terminal,
                    self.runtime_generation,
                    process,
                ))
                .ok()
            });
        if let Some(identity) = identity {
            let mut hash = Sha256::new();
            hash.update(b"lazysh managed prompt runtime v1\0");
            hash.update(boot.0.as_bytes());
            hash.update(identity);
            destination.prompt_runtime = Some(format!("{:x}", hash.finalize()));
        }
        destination
    }
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Destination {
    workspace: String,
    tab: String,
    pane: String,
    terminal: String,
    // A remote u64 must never lose precision in a renderer number.
    runtime_generation: String,
    viewport: Viewport,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    prompt_runtime: Option<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Ticket {
    boot: Secret,
    ticket: Secret,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Owner {
    boot: Secret,
    ownership: Secret,
    last_preparation: u64,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Prepared {
    boot: Secret,
    receipt: Secret,
    target: Target,
    preparation: u64,
    source: String,
}
#[derive(Clone, Copy, Default, Deserialize, PartialEq, Eq, Debug)]
#[serde(deny_unknown_fields)]
struct GuardCapabilities {
    pick_space: bool,
    async_questions: bool,
    advanced_async_questions: bool,
}
impl GuardCapabilities {
    fn valid(self) -> bool {
        !self.advanced_async_questions || self.async_questions
    }
    fn supports(self, input: &Input) -> bool {
        match input {
            Input::EditAsyncOther { .. } => false,
            Input::Pick { space: true, .. } => self.pick_space,
            Input::OpenAsyncQuestion { .. } => self.async_questions,
            Input::TypeAsyncQuestion { seen, .. } => {
                self.async_questions
                    && (!lazysh_common::codex_async_question::async_other_seen(seen)
                        || self.advanced_async_questions)
            }
            Input::NavigateAsyncQuestion { .. }
            | Input::SkipAsyncQuestion { .. }
            | Input::ClearAsyncQuestion { .. } => self.advanced_async_questions,
            _ => true,
        }
    }
    fn reply(self) -> Reply {
        Reply::Capabilities {
            pick_space: self.pick_space,
            async_questions: self.async_questions,
            advanced_async_questions: self.advanced_async_questions,
        }
    }
}
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
enum WireResult {
    Ok {},
    GuardClaimed {
        owner: Owner,
    },
    GuardPrepared {
        guard: Prepared,
    },
    GuardObserved {
        guard: Observed,
    },
    GuardCapabilities {
        capabilities: GuardCapabilities,
    },
    GuardClaudeRewindCapability {
        supported: bool,
    },
    GuardFreshCodexSigninCapability {
        supported: bool,
    },
    GuardBlockingQuestionCapability {
        supported: bool,
    },
    GuardBlockingQuestionPagesCapability {
        supported: bool,
    },
    GuardAsyncOtherCapability {
        supported: bool,
    },
    GuardFreshCodexUpdateSkipCapability {
        supported: bool,
    },
    GuardFreshThemeCapability {
        supported: bool,
    },
    GuardClaudeSettingsTabsCapability {
        supported: bool,
    },
    GuardPromptStreamCapability {
        supported: bool,
    },
    GuardRejectedCodexRecoveryCapability {
        supported: bool,
    },
    GuardRejectedCodexRecovery {
        progress: RecoveryProgress,
    },
    GuardPromptStaged {
        staged_sha256: Option<String>,
    },
    GuardPromptCommitted {
        prompt_sha256: String,
    },
    GuardAsyncOtherObserved {
        editor: Option<AsyncOtherEditor>,
    },
    GuardRejectedCodexObserved {
        editor: Option<RejectedCodexObservation>,
    },
    GuardFirstPromptCapability {
        supported: bool,
    },
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Observed {
    target: Target,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Success {
    id: String,
    result: WireResult,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Failure {
    id: String,
    error: WireError,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WireError {
    code: String,
    message: String,
}
#[derive(Deserialize)]
#[serde(untagged)]
enum Envelope {
    Success(Box<Success>),
    Failure(Failure),
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Fault {
    Invalid,
    Stale,
    Busy,
    Unavailable,
    Uncertain,
    PromptRefused,
    FirstPromptSpent,
    Protocol,
}
impl Fault {
    fn error(self) -> SshError {
        let (kind, message) = match self {
            Self::Invalid => (
                "herdr_chat_invalid",
                "Unsupported Herdr terminal input or context",
            ),
            Self::Stale => (
                "herdr_chat_stale",
                "Inspect and confirm this Herdr destination again",
            ),
            Self::Busy => (
                "herdr_chat_busy",
                "Herdr terminal input is already in progress",
            ),
            Self::PromptRefused => (
                "herdr_chat_prompt_refused",
                "The verified empty editor is no longer available; no prompt was written",
            ),
            Self::FirstPromptSpent => (
                "herdr_chat_first_prompt_spent",
                "This agent process already took its first prompt",
            ),
            Self::Uncertain => (
                "herdr_chat_uncertain",
                "Herdr delivery could not be confirmed; it was not resent",
            ),
            _ => (
                "herdr_chat_unavailable",
                "This display has no usable original Herdr input binding",
            ),
        };
        SshError::new(kind, message)
    }
}
type WireOutcome<T> = std::result::Result<T, Fault>;

fn response(status: Option<u32>, output: &[u8], errors: &[u8]) -> WireOutcome<WireResult> {
    let bytes = match status {
        Some(0) if errors.is_empty() => output,
        Some(1) if output.is_empty() => errors,
        _ => return Err(Fault::Protocol),
    };
    if bytes.len() > LIMIT {
        return Err(Fault::Protocol);
    }
    match serde_json::from_slice::<Envelope>(bytes).map_err(|_| Fault::Protocol)? {
        Envelope::Success(reply) if status == Some(0) && reply.id == "guard" => Ok(reply.result),
        Envelope::Failure(reply)
            if status == Some(1)
                && reply.id == "guard"
                && reply.error.code == reply.error.message =>
        {
            Err(match reply.error.code.as_str() {
                "guard_invalid" => Fault::Invalid,
                "guard_stale" => Fault::Stale,
                "guard_busy" => Fault::Busy,
                "guard_unavailable" => Fault::Unavailable,
                "guard_uncertain" => Fault::Uncertain,
                "guard_prompt_refused" => Fault::PromptRefused,
                "guard_first_prompt_spent" => Fault::FirstPromptSpent,
                _ => Fault::Protocol,
            })
        }
        _ => Err(Fault::Protocol),
    }
}

/// The argument that makes a Herdr client hand its private first frame to the one that owns it.
pub(crate) const GUARDED_ATTACH: &str = "--guarded-attach";
fn command(name: &str, guarded_attach: bool) -> String {
    format!(
        "herdr --session {} {}",
        ssh::quote(name),
        if guarded_attach {
            GUARDED_ATTACH
        } else {
            "api guarded"
        }
    )
}
pub(crate) fn attach_command(name: &str) -> String {
    command(name, true)
}
/// The Mosh startup command, for a host the caller already identified as POSIX.
pub(crate) fn attach_receipt(
    backend: crate::herdr_backend::HerdrBackend,
    name: &str,
) -> Result<String> {
    backend.wrap(
        &format!(
            "herdr --session {} --guarded-attach --startup-fd 3",
            ssh::quote(name)
        ),
        true,
    )
}
fn startup_fd_capability(output: &str) -> bool {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct Capabilities {
        schema_version: u8,
        startup_fd: bool,
    }
    serde_json::from_str::<Capabilities>(output)
        .ok()
        .is_some_and(|value| value.schema_version == 1 && value.startup_fd)
}
pub(crate) async fn require_startup_fd(session: &ssh::Session, lease: &AccessLease) -> Result<()> {
    let output = ssh::exec_bounded(
        session,
        crate::herdr_backend::captured(&session.handle)
            .wrap("herdr --guarded-attach-capabilities", true)?,
        lease,
        DEADLINE,
        256,
        None,
    )
    .await;
    lease.check()?;
    if output
        .ok()
        .is_some_and(|value| startup_fd_capability(&value))
    {
        return Ok(());
    }
    Err(SshError::new("herdr_guard_startup_unsupported", "This guarded Herdr client cannot supply a private Mosh startup receipt. Update the compatible guarded host client or explicitly choose SSH."))
}
#[derive(Serialize)]
struct Request<'a, T> {
    id: &'static str,
    method: &'static str,
    params: &'a T,
}

async fn response_before(
    deadline: tokio::time::Instant,
    work: impl std::future::Future<Output = WireOutcome<WireResult>>,
) -> WireOutcome<WireResult> {
    let result = tokio::time::timeout_at(deadline, work)
        .await
        .unwrap_or(Err(Fault::Uncertain));
    // timeout_at polls a ready inner future first. A resumed worker must still
    // reject a completed response observed at/after its absolute deadline.
    if tokio::time::Instant::now() >= deadline {
        Err(Fault::Uncertain)
    } else {
        result
    }
}

/// Where the guard reaches a Herdr: the SSH host's, or this device's.
#[derive(Clone)]
pub(crate) enum Route {
    Ssh(Arc<SshHandle>),
    #[cfg(desktop)]
    Local(Local),
}
/// Herdr on this device. Only tests carry state: the environment of a private home.
#[cfg(desktop)]
#[derive(Clone, Default)]
pub(crate) struct Local {
    #[cfg(test)]
    pub(crate) env: Vec<(String, String)>,
}

/// One owned exec per RPC. A canceled waiter cannot leave a reusable partial stream.
async fn rpc<T: Serialize>(
    route: &Route,
    name: &str,
    lease: &AccessLease,
    cancel: &mut watch::Receiver<bool>,
    method: &'static str,
    params: &T,
    reply: &mut Option<&mut oneshot::Sender<Result<Reply>>>,
) -> WireOutcome<WireResult> {
    lease.check().map_err(|_| Fault::Stale)?;
    if *cancel.borrow() {
        return Err(Fault::Unavailable);
    }
    let deadline = tokio::time::Instant::now() + DEADLINE;
    let body = Zeroizing::new(
        serde_json::to_vec(&Request {
            id: "guard",
            method,
            params,
        })
        .map_err(|_| Fault::Invalid)?,
    );
    if body.len() > LIMIT {
        return Err(Fault::Invalid);
    }
    // Boxed: every caller embeds this future, and both exchanges inline would overflow the
    // stack of a debug test thread that awaits an attach.
    match route {
        Route::Ssh(handle) => {
            Box::pin(ssh_exchange(
                handle,
                SshRpc {
                    name,
                    method,
                    body: &body,
                },
                lease,
                cancel,
                deadline,
                reply,
            ))
            .await
        }
        #[cfg(desktop)]
        Route::Local(local) => {
            let work = Box::pin(local_exchange(local, name, &body, lease));
            settle(lease, cancel, reply, deadline, work).await
        }
    }
}
struct SshRpc<'a> {
    name: &'a str,
    method: &'static str,
    body: &'a [u8],
}
async fn ssh_exchange(
    handle: &Arc<SshHandle>,
    rpc: SshRpc<'_>,
    lease: &AccessLease,
    cancel: &mut watch::Receiver<bool>,
    deadline: tokio::time::Instant,
    reply: &mut Option<&mut oneshot::Sender<Result<Reply>>>,
) -> WireOutcome<WireResult> {
    // The connection's captured Herdr, never another one, runs every owned RPC.
    let command = crate::herdr_backend::resolve_cached(handle, &command(rpc.name, false))
        .map_err(|_| Fault::Unavailable)?;
    let open = async {
        if rpc.method == "lazysh.guard.prepare" {
            ssh::open_herdr_prepare_channel(handle, lease, deadline).await
        } else {
            ssh::open_owned_channel(handle, lease, deadline).await
        }
    };
    let mut channel = tokio::select! { biased;
        _ = lease.cancelled() => return Err(Fault::Stale),
        _ = cancel.changed() => return Err(Fault::Unavailable),
        _ = abandoned(reply) => return Err(Fault::Stale),
        result = open => result.map_err(|_| Fault::Unavailable)?,
    };
    let work = async {
        lease.check().map_err(|_| Fault::Stale)?;
        channel
            .exec(true, command)
            .await
            .map_err(|_| Fault::Unavailable)?;
        lease.check().map_err(|_| Fault::Stale)?;
        channel.data(rpc.body).await.map_err(|_| Fault::Uncertain)?;
        channel.eof().await.map_err(|_| Fault::Uncertain)?;
        let mut output = Zeroizing::new(Vec::new());
        let mut errors = Zeroizing::new(Vec::new());
        let mut status = None;
        while let Some(message) = channel.wait().await {
            match message {
                ChannelMsg::Data { data } => output.extend_from_slice(&data),
                ChannelMsg::ExtendedData { data, .. } => errors.extend_from_slice(&data),
                ChannelMsg::ExitStatus { exit_status } => status = Some(exit_status),
                ChannelMsg::Close => break,
                _ => {}
            }
            if output.len() + errors.len() > LIMIT {
                return Err(Fault::Protocol);
            }
        }
        response(status, &output, &errors)
    };
    let outcome = settle(lease, cancel, reply, deadline, work).await;
    if outcome.is_err() {
        // Only this owned, private CLI process is signalled, never the display/server.
        let _ =
            tokio::time::timeout(Duration::from_secs(1), channel.signal(russh::Sig::TERM)).await;
    }
    let _ = tokio::time::timeout(Duration::from_secs(2), channel.close()).await;
    outcome
}
/// The exchange ends at the first of: access revoked, session closed, waiter gone, deadline.
async fn settle(
    lease: &AccessLease,
    cancel: &mut watch::Receiver<bool>,
    reply: &mut Option<&mut oneshot::Sender<Result<Reply>>>,
    deadline: tokio::time::Instant,
    work: impl std::future::Future<Output = WireOutcome<WireResult>>,
) -> WireOutcome<WireResult> {
    tokio::select! { biased;
        _ = lease.cancelled() => Err(Fault::Stale),
        _ = cancel.changed() => Err(Fault::Unavailable),
        _ = abandoned(reply) => Err(Fault::Stale),
        result = response_before(deadline, work) => result,
    }
}
/// The same one-shot `herdr api guarded` as a child of this app: argv, never a shell, and the
/// child with its whole tree ends when the exchange does.
#[cfg(desktop)]
async fn local_exchange(
    local: &Local,
    name: &str,
    body: &[u8],
    lease: &AccessLease,
) -> WireOutcome<WireResult> {
    use std::process::Stdio;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    lease.check().map_err(|_| Fault::Stale)?;
    let mut herdr = crate::host::local_command("herdr").await;
    herdr
        .args(["--session", name, "api", "guarded"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(test)]
    herdr.envs(local.env.iter().cloned());
    #[cfg(not(test))]
    let _ = local;
    lease.check().map_err(|_| Fault::Stale)?;
    let (mut child, _tree) =
        lazysh_account_usage::spawn_owned(&mut herdr).map_err(|_| Fault::Unavailable)?;
    let (Some(mut stdin), Some(mut stdout), Some(mut stderr)) =
        (child.stdin.take(), child.stdout.take(), child.stderr.take())
    else {
        return Err(Fault::Unavailable);
    };
    stdin.write_all(body).await.map_err(|_| Fault::Uncertain)?;
    // The end of input ends the request.
    drop(stdin);
    let mut output = Zeroizing::new(Vec::new());
    let mut errors = Zeroizing::new(Vec::new());
    let (mut out, mut err) = (Zeroizing::new([0u8; 4096]), Zeroizing::new([0u8; 4096]));
    let (mut out_open, mut err_open) = (true, true);
    while out_open || err_open {
        tokio::select! {
            read = stdout.read(&mut out[..]), if out_open => match read.map_err(|_| Fault::Uncertain)? {
                0 => out_open = false,
                count => output.extend_from_slice(&out[..count]),
            },
            read = stderr.read(&mut err[..]), if err_open => match read.map_err(|_| Fault::Uncertain)? {
                0 => err_open = false,
                count => errors.extend_from_slice(&err[..count]),
            },
        }
        if output.len() + errors.len() > LIMIT {
            return Err(Fault::Protocol);
        }
    }
    let status = child.wait().await.map_err(|_| Fault::Uncertain)?;
    response(
        status.code().and_then(|code| u32::try_from(code).ok()),
        &output,
        &errors,
    )
}
async fn abandoned(reply: &mut Option<&mut oneshot::Sender<Result<Reply>>>) {
    match reply {
        Some(reply) => reply.closed().await,
        None => std::future::pending().await,
    }
}

#[derive(Serialize)]
struct Probe<'a> {
    boot: &'a str,
    ownership: &'a str,
    preparation: u64,
}
pub(crate) async fn available(session: &ssh::Session, name: &str, lease: &AccessLease) -> bool {
    if crate::herdr_path::admit(session, lease).await.is_err() {
        return false;
    }
    probe(
        &Route::Ssh(session.handle.clone()),
        name,
        lease,
        &mut session.cancel.subscribe(),
    )
    .await
}
/// A managed existing-only attachment must use the no-autostart guard even if
/// the server disappears after preflight. Other attaches retain the stock probe.
pub(crate) async fn for_attach(
    session: &ssh::Session,
    name: &str,
    lease: &AccessLease,
    existing_only: bool,
) -> bool {
    (existing_only && !crate::herdr_backend::captured(&session.handle).is_system())
        || available(session, name, lease).await
}
/// Whether this device's Herdr is the guarded build; `cancel` ends the probe early.
#[cfg(desktop)]
pub(crate) async fn available_local(
    local: Local,
    name: &str,
    lease: &AccessLease,
    cancel: &mut watch::Receiver<bool>,
) -> bool {
    probe(&Route::Local(local), name, lease, cancel).await
}
async fn probe(
    route: &Route,
    name: &str,
    lease: &AccessLease,
    cancel: &mut watch::Receiver<bool>,
) -> bool {
    // The invalid number is rejected before actor lookup/mutation. This is not authority.
    let zero = "0".repeat(64);
    matches!(
        rpc(
            route,
            name,
            lease,
            cancel,
            "lazysh.guard.cancel_preparation",
            &Probe {
                boot: &zero,
                ownership: &zero,
                preparation: 0
            },
            &mut None
        )
        .await,
        Err(Fault::Invalid)
    )
}

fn frame(bytes: &[u8]) -> WireOutcome<Option<(Ticket, usize)>> {
    let matched = bytes.len().min(PREFIX.len());
    if bytes[..matched] != PREFIX[..matched] {
        return Err(Fault::Protocol);
    }
    let start = PREFIX.len() + 9;
    if bytes.len() < start {
        return Ok(None);
    }
    let header = &bytes[PREFIX.len()..PREFIX.len() + 8];
    if bytes[PREFIX.len() + 8] != b':'
        || !header
            .iter()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(byte))
    {
        return Err(Fault::Protocol);
    }
    let size = usize::from_str_radix(
        std::str::from_utf8(header).map_err(|_| Fault::Protocol)?,
        16,
    )
    .map_err(|_| Fault::Protocol)?;
    if size > FRAME_BODY {
        return Err(Fault::Protocol);
    }
    let end = start + size;
    if bytes.len() <= end {
        return Ok(None);
    }
    if bytes[end] != 0x1f {
        return Err(Fault::Protocol);
    }
    Ok(Some((
        serde_json::from_slice(&bytes[start..end]).map_err(|_| Fault::Protocol)?,
        end + 1,
    )))
}

fn extend_startup(buffer: &mut Vec<u8>, data: &[u8]) -> WireOutcome<()> {
    if buffer.len() > STARTUP_LIMIT || data.len() > STARTUP_LIMIT.saturating_sub(buffer.len()) {
        return Err(Fault::Protocol);
    }
    buffer.extend_from_slice(data);
    Ok(())
}

pub(crate) struct Startup {
    boot: Secret,
    ownership: Secret,
    name: String,
}
#[derive(Serialize)]
struct Claim<'a> {
    boot: &'a Secret,
    ticket: &'a Secret,
}
pub(crate) async fn acquire(
    parent: &ssh::Session,
    lease: &AccessLease,
    name: &str,
    channel: &mut OwnedChannel,
    initial: Vec<u8>,
    output: HandshakeOutput,
) -> Result<(Startup, Vec<u8>)> {
    let mut initial = Zeroizing::new(initial);
    if initial.len() > STARTUP_LIMIT {
        return Err(Fault::Protocol.error());
    }
    let mut cancel = parent.cancel.subscribe();
    let stopped = cancel.clone();
    let deadline = tokio::time::Instant::now() + DEADLINE;
    let read = async {
        let mut diagnostics = 0;
        loop {
            if tokio::time::Instant::now() >= deadline {
                return Err(Fault::Unavailable);
            }
            lease.check().map_err(|_| Fault::Stale)?;
            if *stopped.borrow() {
                return Err(Fault::Unavailable);
            }
            if let Some((ticket, used)) = frame(&initial)? {
                initial[..used].zeroize();
                initial.drain(..used);
                return Ok(ticket);
            }
            match channel.wait().await {
                Some(ChannelMsg::Data { data }) => extend_startup(&mut initial, &data)?,
                // The Mosh launcher's detached server can still write stderr after its exit
                // status. That stream is separate from the ticket: drop it, within a bound.
                Some(ChannelMsg::ExtendedData { data, .. })
                    if matches!(output, HandshakeOutput::PrivateReceipt) =>
                {
                    diagnostics += data.len();
                    if diagnostics > STARTUP_LIMIT {
                        return Err(Fault::Protocol);
                    }
                }
                // No stderr/banner/EOF can supply or precede a private stdout ticket.
                Some(
                    ChannelMsg::ExtendedData { .. }
                    | ChannelMsg::Eof
                    | ChannelMsg::Close
                    | ChannelMsg::ExitStatus { .. },
                )
                | None => return Err(Fault::Unavailable),
                _ => {}
            }
        }
    };
    let ticket = tokio::select! { biased;
        _ = lease.cancelled() => Err(Fault::Stale),
        _ = cancel.changed() => Err(Fault::Unavailable),
        result = tokio::time::timeout_at(deadline, read) => result.unwrap_or(Err(Fault::Unavailable)),
    }.map_err(Fault::error)?;
    let startup = claim(
        &Route::Ssh(parent.handle.clone()),
        lease,
        name,
        &mut cancel,
        &ticket,
    )
    .await?;
    Ok((startup, std::mem::take(&mut *initial)))
}
/// The private first frame of a local display, delivered once by [`StartupReader`].
#[cfg(desktop)]
pub(crate) async fn acquire_local(
    local: Local,
    lease: &AccessLease,
    name: &str,
    tickets: oneshot::Receiver<Ticket>,
    cancel: &mut watch::Receiver<bool>,
) -> Result<Startup> {
    let ticket = tokio::select! { biased;
        _ = lease.cancelled() => Err(Fault::Stale),
        _ = cancel.changed() => Err(Fault::Unavailable),
        // A frame that never comes, or a display that ends first, is no ticket.
        result = tokio::time::timeout(DEADLINE, tickets) => match result {
            Ok(Ok(ticket)) => Ok(ticket),
            _ => Err(Fault::Unavailable),
        },
    }
    .map_err(Fault::error)?;
    claim(&Route::Local(local), lease, name, cancel, &ticket).await
}
/// Claims the connection's ownership once; a lost or uncertain claim is never replayed.
async fn claim(
    route: &Route,
    lease: &AccessLease,
    name: &str,
    cancel: &mut watch::Receiver<bool>,
    ticket: &Ticket,
) -> Result<Startup> {
    let owner = rpc(
        route,
        name,
        lease,
        cancel,
        "lazysh.guard.claim",
        &Claim {
            boot: &ticket.boot,
            ticket: &ticket.ticket,
        },
        &mut None,
    )
    .await
    .map_err(Fault::error)?;
    match owner {
        WireResult::GuardClaimed { owner }
            if owner.boot == ticket.boot && owner.last_preparation == 0 =>
        {
            lease.check()?;
            Ok(Startup {
                boot: owner.boot,
                ownership: owner.ownership,
                name: name.into(),
            })
        }
        _ => Err(Fault::Protocol.error()),
    }
}

/// Takes the guard's private first frame off a local display before any byte reaches the
/// terminal. The frame must open the stream; nothing later is ever searched for a ticket.
#[cfg(desktop)]
pub(crate) struct StartupReader<R> {
    inner: R,
    held: Zeroizing<Vec<u8>>,
    /// Present until the frame has been delivered.
    ticket: Option<oneshot::Sender<Ticket>>,
}
#[cfg(desktop)]
impl<R: io::Read> StartupReader<R> {
    pub(crate) fn new(inner: R, ticket: oneshot::Sender<Ticket>) -> Self {
        Self {
            inner,
            held: Zeroizing::default(),
            ticket: Some(ticket),
        }
    }
}
#[cfg(desktop)]
impl<R: io::Read> io::Read for StartupReader<R> {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        loop {
            // WouldBlock and Interrupted pass through; the state survives the retry.
            let read = self.inner.read(out)?;
            if self.ticket.is_none() || read == 0 {
                return Ok(read);
            }
            let refused = |_| io::Error::new(io::ErrorKind::InvalidData, "guard_startup_invalid");
            extend_startup(&mut self.held, &out[..read]).map_err(refused)?;
            let Some((ticket, used)) = frame(&self.held).map_err(refused)? else {
                continue;
            };
            // An earlier read held an incomplete frame, so everything after it is from this one.
            let rest = self.held.len() - used;
            out[..rest].copy_from_slice(&self.held[used..]);
            self.held.zeroize();
            if let Some(sender) = self.ticket.take() {
                let _ = sender.send(ticket);
            }
            if rest > 0 {
                return Ok(rest);
            }
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Action {
    Status,
    Capabilities,
    BlockingQuestionCapability,
    BlockingQuestionPagesCapability,
    AsyncOtherCapability,
    FreshCodexUpdateSkipCapability,
    FreshThemeCapability,
    FreshCodexSigninCapability,
    ClaudeSettingsTabsCapability,
    ClaudeRewindCapability,
    PromptStreamCapability,
    ObserveAsyncOther {
        receipt: String,
        source: Source,
        seen: Vec<String>,
    },
    ObserveRejectedCodex {
        receipt: String,
        source: Source,
        provided: usize,
    },
    Observe {},
    ScrollHistory {
        destination: Destination,
        x: u16,
        y: u16,
        lines: i16,
    },
    #[serde(skip)]
    RetireForView,
    Prepare {
        source: Source,
    },
    Confirm {
        candidate: String,
        source: Source,
    },
    Input {
        receipt: String,
        source: Source,
        operation: u32,
        input: Input,
    },
    Release {
        receipt: String,
    },
}
/// Only the managed host guard can insert into the verified runtime. A dialog answer is a closed set of keys it writes
/// itself, and `pick` and `dismiss` only while the pane still shows the dialog they were read from.
fn guarded_input(input: &Input, source: &Source) -> WireOutcome<()> {
    if source.dialog_agent().is_some() && matches!(input, Input::Pick { space: true, .. }) {
        return Err(Fault::Invalid);
    }
    if source.is_fresh()
        && source.prompt_agent() == Some("codex")
        && matches!(input, Input::DiscardRejectedCodex { .. })
    {
        // Only the spent binding of this managed actor recovers its own first prompt (see `supports_input`).
        return input.validate().map_err(|_| Fault::Invalid);
    }
    match input {
        Input::Pick { across: true, .. } if !source.has_status_tabs() => {
            return Err(Fault::Invalid);
        }
        Input::Send { .. }
        | Input::RequestStop
        | Input::Select { .. }
        | Input::Submit { .. }
        | Input::Pick { .. }
        | Input::OpenAsyncQuestion { .. }
        | Input::TypeAsyncQuestion { .. }
        | Input::NavigateAsyncQuestion { .. }
        | Input::SkipAsyncQuestion { .. }
        | Input::ClearAsyncQuestion { .. }
        | Input::EditAsyncOther { .. }
        | Input::DiscardRejectedCodex { .. }
        | Input::ClaudeRewind { .. }
        | Input::Dismiss { .. } => {}
        // Only Codex's first-run dialog binding types a secret through the guard.
        Input::TypeSecret { .. } if source.dialog_agent() == Some("codex") => {}
        _ if input.is_blocking_question()
            || input.prompt_stage() && source.prompt_agent().is_some() => {}
        Input::Insert { text } if text.len() <= crate::tmux_jump::chat::SEND_MAX => {}
        _ => return Err(Fault::Invalid),
    }
    input.validate_for(source).map_err(|_| Fault::Invalid)
}
impl Action {
    fn validate(&self) -> WireOutcome<()> {
        let token = |value: &str| value.len() == 36 && uuid::Uuid::parse_str(value).is_ok();
        match self {
            Self::Status
            | Self::Capabilities
            | Self::BlockingQuestionCapability
            | Self::BlockingQuestionPagesCapability
            | Self::AsyncOtherCapability
            | Self::FreshCodexUpdateSkipCapability
            | Self::FreshThemeCapability
            | Self::FreshCodexSigninCapability
            | Self::ClaudeSettingsTabsCapability
            | Self::ClaudeRewindCapability
            | Self::PromptStreamCapability
            | Self::Observe {}
            | Self::RetireForView => Ok(()),
            Self::ScrollHistory {
                destination,
                x,
                y,
                lines,
            } => {
                let target = destination.target()?;
                if *lines == 0
                    || lines.unsigned_abs() > 200
                    || u32::from(*x) < u32::from(target.viewport.x)
                    || u32::from(*y) < u32::from(target.viewport.y)
                    || u32::from(*x)
                        >= u32::from(target.viewport.x) + u32::from(target.viewport.width)
                    || u32::from(*y)
                        >= u32::from(target.viewport.y) + u32::from(target.viewport.height)
                {
                    return Err(Fault::Invalid);
                }
                Ok(())
            }
            Self::Prepare { source } => source.validate_managed().map_err(|_| Fault::Invalid),
            Self::Confirm { candidate, source } if token(candidate) => {
                source.validate_managed().map_err(|_| Fault::Invalid)
            }
            Self::Release { receipt } if token(receipt) => Ok(()),
            Self::ObserveAsyncOther {
                receipt,
                source,
                seen,
            } if token(receipt) => {
                validate_async_other_observation(source, seen).map_err(|_| Fault::Invalid)
            }
            Self::ObserveRejectedCodex {
                receipt,
                source,
                provided,
            } if token(receipt) && source.prompt_agent() == Some("codex") && *provided > 0 => {
                source.validate().map_err(|_| Fault::Invalid)
            }
            Self::Input {
                receipt,
                source,
                operation,
                input,
            } if token(receipt) && *operation > 0 && *operation < u32::MAX => {
                source.validate_managed().map_err(|_| Fault::Invalid)?;
                guarded_input(input, source)?;
                Ok(())
            }
            _ => Err(Fault::Invalid),
        }
    }
}
#[derive(Serialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum Reply {
    Observed {
        /// The Herdr server this guarded attachment belongs to, so a caller never reads another server's client location.
        server: String,
        destination: Destination,
    },
    Status {
        available: bool,
    },
    Capabilities {
        pick_space: bool,
        async_questions: bool,
        advanced_async_questions: bool,
    },
    BlockingQuestionCapability {
        supported: bool,
    },
    BlockingQuestionPagesCapability {
        supported: bool,
    },
    FreshCodexUpdateSkipCapability {
        supported: bool,
    },
    AsyncOtherCapability {
        supported: bool,
    },
    FreshThemeCapability {
        supported: bool,
    },
    FreshCodexSigninCapability {
        supported: bool,
    },
    ClaudeSettingsTabsCapability {
        supported: bool,
    },
    ClaudeRewindCapability {
        supported: bool,
    },
    PromptStreamCapability {
        supported: bool,
        discard_rejected_codex: bool,
    },
    AsyncOther {
        editor: Option<AsyncOtherEditor>,
    },
    RejectedCodexObserved {
        editor: Option<RejectedCodexObservation>,
    },
    Prepared {
        candidate: String,
        destination: Destination,
    },
    Bound {
        receipt: String,
        destination: Destination,
        next_operation: u32,
    },
    Delivered {
        next_operation: u32,
        #[serde(skip_serializing_if = "Option::is_none")]
        staged_sha256: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        prompt_sha256: Option<String>,
    },
    Released,
}
struct Bound {
    token: String,
    remote: Secret,
    target: Target,
    source: Source,
    owner: AccessLease,
    next: u32,
    confirmed: bool,
    prompt: Option<PromptTransfer>,
    /// A fresh Codex launch committed its one first prompt through this binding: only an explicit discard of its rejected editor remains.
    fresh_spent: bool,
}
struct Control {
    startup: Startup,
    route: Route,
    preparation: u64,
    bound: Option<Bound>,
    capabilities: GuardCapabilities,
    blocking_notes: bool,
    blocking_pages: bool,
    async_other: bool,
    fresh_codex_signin: bool,
    prompt_stream: bool,
    discard_rejected_codex: bool,
    claude_rewind: bool,
}
#[derive(Serialize)]
struct Prepare<'a> {
    boot: &'a Secret,
    ownership: &'a Secret,
    preparation: u64,
    source: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    dialog_agent: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    prompt_agent: Option<&'static str>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    first_prompt: bool,
}
#[derive(Serialize)]
struct Observe<'a> {
    boot: &'a Secret,
    ownership: &'a Secret,
}
#[derive(Serialize)]
struct ObserveOther<'a> {
    boot: &'a Secret,
    receipt: &'a Secret,
    source: &'a str,
    seen: &'a [String],
}
#[derive(Serialize)]
struct ObserveRejectedCodex<'a> {
    boot: &'a Secret,
    receipt: &'a Secret,
    source: &'a str,
    provided: usize,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct RejectedCodexObservation {
    seen: Vec<String>,
    provided: usize,
    x: usize,
    y: usize,
    width: usize,
}

impl RejectedCodexObservation {
    fn valid(&self, provided: usize) -> bool {
        self.provided == provided
            && valid_rejected_codex_editor(&self.seen, self.provided, self.x, self.y, self.width)
    }
}

#[derive(Serialize)]
struct ScrollHistory<'a> {
    boot: &'a Secret,
    ownership: &'a Secret,
    target: Target,
    x: u16,
    y: u16,
    lines: i16,
}

impl Destination {
    fn target(&self) -> WireOutcome<Target> {
        let generation: u64 = self
            .runtime_generation
            .parse()
            .map_err(|_| Fault::Invalid)?;
        if generation.to_string() != self.runtime_generation
            || self
                .prompt_runtime
                .as_ref()
                .is_some_and(|value| !lazysh_common::valid_sha256(value))
        {
            return Err(Fault::Invalid);
        }
        let target = Target {
            workspace: self.workspace.clone(),
            tab: self.tab.clone(),
            pane: self.pane.clone(),
            terminal: self.terminal.clone(),
            runtime_generation: generation,
            dialog_process: None,
            prompt_process: None,
            viewport: self.viewport.clone(),
        };
        if !target.valid() {
            return Err(Fault::Invalid);
        }
        Ok(target)
    }
}

#[derive(Serialize)]
struct Release<'a> {
    boot: &'a Secret,
    receipt: &'a Secret,
}
/// A new stream identifies the actual agent from the validated source, not an
/// arbitrary renderer-supplied program name. All other wire shapes are unchanged.
#[derive(Serialize)]
#[serde(untagged)]
enum GuardInput<'a> {
    Stage {
        kind: &'static str,
        agent: &'static str,
        text: &'a str,
        start: bool,
        last: bool,
    },
    RejectedCodexRecovery {
        kind: &'static str,
        phase: RecoveryPhase,
        seen: &'a [String],
        provided: usize,
        x: usize,
        y: usize,
        width: usize,
    },
    Ordinary(&'a Input),
}
impl<'a> GuardInput<'a> {
    fn from_source(input: &'a Input, source: &Source) -> WireOutcome<Self> {
        Ok(match input {
            Input::StagePrompt { text, start, last } => Self::Stage {
                kind: "stage_prompt",
                agent: source.prompt_agent().ok_or(Fault::Invalid)?,
                text,
                start: *start,
                last: *last,
            },
            _ => Self::Ordinary(input),
        })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
enum RecoveryPhase {
    Start,
    Clear,
    Verify,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
enum RecoveryProgress {
    Pending,
    Ended,
    Cleared,
}

struct RejectedCodexRecovery {
    phase: RecoveryPhase,
    pending: u8,
}

impl RejectedCodexRecovery {
    fn advance(&mut self, result: WireOutcome<WireResult>) -> WireOutcome<bool> {
        use RecoveryPhase::{Clear, Start, Verify};
        use RecoveryProgress::{Cleared, Ended, Pending};

        let WireResult::GuardRejectedCodexRecovery { progress } = result? else {
            return Err(Fault::Protocol);
        };
        self.phase = match (self.phase, progress) {
            (Start, Pending | Ended) => Clear,
            (Clear, Ended) => Verify,
            (Verify, Cleared) => return Ok(true),
            (Clear | Verify, Pending) => {
                // Pending is the only response that authorizes polling. In Clear
                // it positively reports that the host has not written a byte.
                self.pending += 1;
                // The renderer uses the same bound to validate the returned operation number.
                if self.pending == 16 {
                    return Err(Fault::Uncertain);
                }
                return Ok(false);
            }
            _ => return Err(Fault::Protocol),
        };
        self.pending = 0;
        Ok(false)
    }
}

struct PromptTransfer {
    digest: Sha256,
    sealed: Option<String>,
}

fn acknowledge_prompt(
    transfer: &mut Option<PromptTransfer>,
    input: &Input,
    wire: WireResult,
) -> WireOutcome<(Option<String>, Option<String>)> {
    match (input, wire) {
        (
            Input::StagePrompt { text, start, last },
            WireResult::GuardPromptStaged { staged_sha256 },
        ) => {
            if *start != transfer.is_none() {
                return Err(Fault::Protocol);
            }
            let staged = transfer.get_or_insert_with(|| PromptTransfer {
                digest: Sha256::new(),
                sealed: None,
            });
            if staged.sealed.is_some() {
                return Err(Fault::Protocol);
            }
            staged.digest.update(text.as_bytes());
            let expected = last.then(|| format!("{:x}", staged.digest.clone().finalize()));
            if staged_sha256 != expected {
                return Err(Fault::Protocol);
            }
            staged.sealed = expected.clone();
            Ok((expected, None))
        }
        (Input::CommitPrompt { .. }, WireResult::GuardPromptCommitted { prompt_sha256 }) => {
            let expected = transfer
                .take()
                .and_then(|stage| stage.sealed)
                .ok_or(Fault::Uncertain)?;
            if expected != prompt_sha256 {
                return Err(Fault::Uncertain);
            }
            Ok((None, Some(expected)))
        }
        (Input::CancelPrompt {}, WireResult::Ok {}) if transfer.take().is_some() => {
            Ok((None, None))
        }
        (input, WireResult::Ok {}) if !input.prompt_stage() && transfer.is_none() => {
            Ok((None, None))
        }
        _ => Err(Fault::Protocol),
    }
}

#[derive(Serialize)]
struct SendInput<'a> {
    boot: &'a Secret,
    receipt: &'a Secret,
    source: &'a str,
    operation: u32,
    input: GuardInput<'a>,
}
fn source_hash(source: &Source) -> WireOutcome<String> {
    Ok(format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(source).map_err(|_| Fault::Invalid)?)
    ))
}
impl Control {
    fn supports_rejected_codex(&self, bound: &Bound) -> bool {
        self.discard_rejected_codex
            && bound
                .target
                .prompt_process
                .as_ref()
                .is_some_and(|process| process.0 == "codex")
    }

    fn supports_input(&self, input: &Input) -> bool {
        let spent = self.bound.as_ref().is_some_and(|bound| bound.fresh_spent);
        if matches!(input, Input::DiscardRejectedCodex { .. }) {
            return self.bound.as_ref().is_some_and(|bound| {
                self.supports_rejected_codex(bound) && (!bound.source.is_fresh() || spent)
            });
        }
        // A spent first-prompt binding takes nothing else: no second stage, no dialog key.
        if spent {
            return false;
        }
        if input.prompt_stage() {
            return self.prompt_stream
                && self
                    .bound
                    .as_ref()
                    .is_some_and(|bound| bound.target.prompt_process.is_some());
        }
        if matches!(input, Input::EditAsyncOther { .. })
            || matches!(input, Input::TypeAsyncQuestion { seen, text } if lazysh_common::codex_async_question::async_editor_text_requires_proof(seen, text))
        {
            return self.async_other && self.capabilities.advanced_async_questions;
        }
        // A guard without this proof would refuse the line; the secret is not sent to it at all.
        if matches!(input, Input::TypeSecret { .. }) {
            return self.fresh_codex_signin;
        }
        self.capabilities.supports(input)
            && (self.blocking_notes || !input.is_blocking_question())
            && (self.blocking_pages || !input.requires_blocking_pages())
            && (self.claude_rewind || !matches!(input, Input::ClaudeRewind { .. }))
    }
    fn affects_binding(&self, action: &Action) -> bool {
        match action {
            Action::Prepare { .. } | Action::RetireForView => true,
            Action::Confirm {
                candidate: token, ..
            }
            | Action::Input { receipt: token, .. }
            | Action::Release { receipt: token } => self
                .bound
                .as_ref()
                .is_some_and(|bound| &bound.token == token),
            Action::Status
            | Action::Capabilities
            | Action::BlockingQuestionCapability
            | Action::BlockingQuestionPagesCapability
            | Action::AsyncOtherCapability
            | Action::FreshCodexUpdateSkipCapability
            | Action::FreshThemeCapability
            | Action::FreshCodexSigninCapability
            | Action::ClaudeSettingsTabsCapability
            | Action::ClaudeRewindCapability
            | Action::PromptStreamCapability
            | Action::ObserveAsyncOther { .. }
            | Action::ObserveRejectedCodex { .. }
            | Action::Observe {}
            | Action::ScrollHistory { .. } => false,
        }
    }
    async fn prepare(
        &mut self,
        source: Source,
        lease: &AccessLease,
        cancel: &mut watch::Receiver<bool>,
        reply: &mut Option<&mut oneshot::Sender<Result<Reply>>>,
    ) -> WireOutcome<Bound> {
        source.validate_managed().map_err(|_| Fault::Invalid)?;
        self.bound = None;
        self.preparation = self
            .preparation
            .checked_add(1)
            .filter(|number| *number <= MAX_OPERATION)
            .ok_or(Fault::Stale)?;
        // A read-only probe for a fresh runtime alone: an older guard rejects the unknown field, so it keeps the previous prepare.
        let first_prompt = source.is_fresh()
            && self.prompt_stream
            && matches!(
                rpc(
                    &self.route,
                    &self.startup.name,
                    lease,
                    cancel,
                    "lazysh.guard.first_prompt_capability",
                    &Observe {
                        boot: &self.startup.boot,
                        ownership: &self.startup.ownership,
                    },
                    reply,
                )
                .await,
                Ok(WireResult::GuardFirstPromptCapability { supported: true })
            );
        let source_digest = source_hash(&source)?;
        let params = Prepare {
            boot: &self.startup.boot,
            ownership: &self.startup.ownership,
            preparation: self.preparation,
            source: &source_digest,
            dialog_agent: source.dialog_agent(),
            prompt_agent: if self.prompt_stream {
                source.prompt_agent()
            } else {
                None
            },
            first_prompt,
        };
        let result = rpc(
            &self.route,
            &self.startup.name,
            lease,
            cancel,
            "lazysh.guard.prepare",
            &params,
            reply,
        )
        .await?;
        match result {
            WireResult::GuardPrepared { guard }
                if guard.boot == self.startup.boot
                    && guard.preparation == self.preparation
                    && guard.source == source_digest
                    && guard.target.proves_source(&source)
                    && guard
                        .target
                        .prompt_process
                        .as_ref()
                        .map(|(agent, _, _, _)| agent.as_str())
                        == params.prompt_agent =>
            {
                lease.check().map_err(|_| Fault::Stale)?;
                Ok(Bound {
                    token: uuid::Uuid::new_v4().to_string(),
                    remote: guard.receipt,
                    target: guard.target,
                    source,
                    owner: lease.clone(),
                    next: 1,
                    confirmed: false,
                    prompt: None,
                    fresh_spent: false,
                })
            }
            _ => Err(Fault::Protocol),
        }
    }
    async fn release_bound(
        &mut self,
        expected: Option<&str>,
        cancel: &mut watch::Receiver<bool>,
        reply: &mut Option<&mut oneshot::Sender<Result<Reply>>>,
    ) -> WireOutcome<Reply> {
        if self
            .bound
            .as_ref()
            .is_some_and(|bound| expected.is_none_or(|token| bound.token == token))
        {
            let bound = self.bound.take().ok_or(Fault::Stale)?;
            let params = Release {
                boot: &self.startup.boot,
                receipt: &bound.remote,
            };
            match rpc(
                &self.route,
                &self.startup.name,
                &bound.owner,
                cancel,
                "lazysh.guard.release",
                &params,
                reply,
            )
            .await?
            {
                WireResult::Ok {} => {}
                _ => return Err(Fault::Protocol),
            }
        }
        Ok(Reply::Released)
    }
    async fn action(
        &mut self,
        action: Action,
        lease: &AccessLease,
        cancel: &mut watch::Receiver<bool>,
        reply: &mut Option<&mut oneshot::Sender<Result<Reply>>>,
    ) -> WireOutcome<Reply> {
        match action {
            Action::Status => Ok(Reply::Status { available: true }),
            Action::Capabilities
            | Action::BlockingQuestionCapability
            | Action::BlockingQuestionPagesCapability
            | Action::AsyncOtherCapability
            | Action::FreshCodexUpdateSkipCapability
            | Action::FreshThemeCapability
            | Action::FreshCodexSigninCapability
            | Action::ClaudeSettingsTabsCapability
            | Action::ClaudeRewindCapability
            | Action::PromptStreamCapability => {
                let method = match action {
                    Action::BlockingQuestionCapability => {
                        "lazysh.guard.blocking_question_capability"
                    }
                    Action::BlockingQuestionPagesCapability => {
                        "lazysh.guard.blocking_question_pages_capability"
                    }
                    Action::AsyncOtherCapability => "lazysh.guard.async_other_capability",
                    Action::FreshCodexUpdateSkipCapability => {
                        "lazysh.guard.fresh_codex_update_skip_capability"
                    }
                    Action::FreshThemeCapability => "lazysh.guard.fresh_theme_capability",
                    Action::FreshCodexSigninCapability => {
                        "lazysh.guard.fresh_codex_signin_capability"
                    }
                    Action::ClaudeSettingsTabsCapability => {
                        "lazysh.guard.claude_settings_tabs_capability"
                    }
                    Action::ClaudeRewindCapability => "lazysh.guard.claude_rewind_capability",
                    // Recovery implies streaming; the legacy probe below keeps older hosts working.
                    Action::PromptStreamCapability => {
                        "lazysh.guard.rejected_codex_recovery_capability"
                    }
                    _ => "lazysh.guard.capabilities",
                };
                let params = Observe {
                    boot: &self.startup.boot,
                    ownership: &self.startup.ownership,
                };
                // Only this read-only feature probe tolerates an older or malformed protocol response.
                // It grants no authority and never retires or downgrades the existing ordinary guard.
                let result = rpc(
                    &self.route,
                    &self.startup.name,
                    lease,
                    cancel,
                    method,
                    &params,
                    reply,
                )
                .await;
                if matches!(action, Action::FreshCodexUpdateSkipCapability) {
                    return Ok(Reply::FreshCodexUpdateSkipCapability {
                        supported: matches!(
                            result,
                            Ok(WireResult::GuardFreshCodexUpdateSkipCapability { supported: true })
                        ),
                    });
                }
                if matches!(action, Action::FreshThemeCapability) {
                    return Ok(Reply::FreshThemeCapability {
                        supported: matches!(
                            result,
                            Ok(WireResult::GuardFreshThemeCapability { supported: true })
                        ),
                    });
                }
                if matches!(action, Action::FreshCodexSigninCapability) {
                    self.fresh_codex_signin = matches!(
                        result,
                        Ok(WireResult::GuardFreshCodexSigninCapability { supported: true })
                    );
                    return Ok(Reply::FreshCodexSigninCapability {
                        supported: self.fresh_codex_signin,
                    });
                }
                if matches!(action, Action::ClaudeSettingsTabsCapability) {
                    return Ok(Reply::ClaudeSettingsTabsCapability {
                        supported: matches!(
                            result,
                            Ok(WireResult::GuardClaudeSettingsTabsCapability { supported: true })
                        ),
                    });
                }
                if matches!(action, Action::ClaudeRewindCapability) {
                    self.claude_rewind = matches!(
                        result,
                        Ok(WireResult::GuardClaudeRewindCapability { supported: true })
                    );
                    return Ok(Reply::ClaudeRewindCapability {
                        supported: self.claude_rewind,
                    });
                }
                if matches!(action, Action::PromptStreamCapability) {
                    self.discard_rejected_codex = matches!(
                        result,
                        Ok(WireResult::GuardRejectedCodexRecoveryCapability { supported: true })
                    );
                    self.prompt_stream = self.discard_rejected_codex
                        || matches!(
                            rpc(
                                &self.route,
                                &self.startup.name,
                                lease,
                                cancel,
                                "lazysh.guard.prompt_stream_capability",
                                &params,
                                reply,
                            )
                            .await,
                            Ok(WireResult::GuardPromptStreamCapability { supported: true })
                        );
                    return Ok(Reply::PromptStreamCapability {
                        supported: self.prompt_stream,
                        discard_rejected_codex: self.discard_rejected_codex,
                    });
                }
                if matches!(action, Action::AsyncOtherCapability) {
                    self.async_other = self.capabilities.advanced_async_questions
                        && matches!(
                            result,
                            Ok(WireResult::GuardAsyncOtherCapability { supported: true })
                        );
                    return Ok(Reply::AsyncOtherCapability {
                        supported: self.async_other,
                    });
                }
                if matches!(action, Action::BlockingQuestionPagesCapability) {
                    self.blocking_pages = self.blocking_notes
                        && matches!(
                            result,
                            Ok(WireResult::GuardBlockingQuestionPagesCapability {
                                supported: true
                            })
                        );
                    return Ok(Reply::BlockingQuestionPagesCapability {
                        supported: self.blocking_pages,
                    });
                }
                self.blocking_pages = false;
                if matches!(action, Action::BlockingQuestionCapability) {
                    self.blocking_notes = matches!(
                        result,
                        Ok(WireResult::GuardBlockingQuestionCapability { supported: true })
                    );
                    return Ok(Reply::BlockingQuestionCapability {
                        supported: self.blocking_notes,
                    });
                }
                self.blocking_notes = false;
                self.async_other = false;
                self.capabilities = match result {
                    Ok(WireResult::GuardCapabilities { capabilities }) if capabilities.valid() => {
                        capabilities
                    }
                    _ => GuardCapabilities::default(),
                };
                Ok(self.capabilities.reply())
            }
            Action::ObserveAsyncOther {
                receipt,
                source,
                seen,
            } => {
                if !self.async_other {
                    return Err(Fault::Invalid);
                }
                let bound = self
                    .bound
                    .as_ref()
                    .filter(|bound| {
                        bound.token == receipt && bound.source == source && bound.confirmed
                    })
                    .ok_or(Fault::Stale)?;
                bound.owner.check().map_err(|_| Fault::Stale)?;
                let digest = source_hash(&source)?;
                let params = ObserveOther {
                    boot: &self.startup.boot,
                    receipt: &bound.remote,
                    source: &digest,
                    seen: &seen,
                };
                let result = rpc(
                    &self.route,
                    &self.startup.name,
                    &bound.owner,
                    cancel,
                    "lazysh.guard.observe_async_other",
                    &params,
                    reply,
                )
                .await?;
                bound.owner.check().map_err(|_| Fault::Stale)?;
                lease.check().map_err(|_| Fault::Stale)?;
                match result {
                    WireResult::GuardAsyncOtherObserved { editor } => {
                        Ok(Reply::AsyncOther { editor })
                    }
                    _ => Err(Fault::Protocol),
                }
            }
            Action::ObserveRejectedCodex {
                receipt,
                source,
                provided,
            } => {
                let bound = self
                    .bound
                    .as_ref()
                    .filter(|bound| {
                        bound.token == receipt && bound.source == source && bound.confirmed
                    })
                    .ok_or(Fault::Stale)?;
                if !self.supports_rejected_codex(bound)
                    || bound.prompt.is_some()
                    || bound.source.is_fresh() && !bound.fresh_spent
                {
                    return Err(Fault::Invalid);
                }
                let digest = source_hash(&source)?;
                let params = ObserveRejectedCodex {
                    boot: &self.startup.boot,
                    receipt: &bound.remote,
                    source: &digest,
                    provided,
                };
                let result = rpc(
                    &self.route,
                    &self.startup.name,
                    &bound.owner,
                    cancel,
                    "lazysh.guard.observe_rejected_codex",
                    &params,
                    reply,
                )
                .await;
                bound.owner.check().map_err(|_| Fault::Stale)?;
                lease.check().map_err(|_| Fault::Stale)?;
                let editor = match result {
                    Ok(WireResult::GuardRejectedCodexObserved { editor }) => {
                        editor.filter(|editor| editor.valid(provided))
                    }
                    // An older guard still supplies the display-only screen. Only the observed
                    // result from this dedicated method can grant a recovery proposal.
                    Ok(_) | Err(Fault::Protocol | Fault::Invalid) => None,
                    Err(fault) => return Err(fault),
                };
                Ok(Reply::RejectedCodexObserved { editor })
            }
            Action::Observe {} => {
                let params = Observe {
                    boot: &self.startup.boot,
                    ownership: &self.startup.ownership,
                };
                match rpc(
                    &self.route,
                    &self.startup.name,
                    lease,
                    cancel,
                    "lazysh.guard.observe",
                    &params,
                    reply,
                )
                .await?
                {
                    WireResult::GuardObserved { guard } if guard.target.valid() => {
                        Ok(Reply::Observed {
                            server: self.startup.name.clone(),
                            destination: guard.target.public(),
                        })
                    }
                    _ => Err(Fault::Protocol),
                }
            }
            Action::ScrollHistory {
                destination,
                x,
                y,
                lines,
            } => {
                let params = ScrollHistory {
                    boot: &self.startup.boot,
                    ownership: &self.startup.ownership,
                    target: destination.target()?,
                    x,
                    y,
                    lines,
                };
                match rpc(
                    &self.route,
                    &self.startup.name,
                    lease,
                    cancel,
                    "lazysh.guard.scroll_history",
                    &params,
                    reply,
                )
                .await?
                {
                    WireResult::Ok {} => Ok(Reply::Released),
                    _ => Err(Fault::Protocol),
                }
            }
            Action::Prepare { source } => {
                let bound = self.prepare(source, lease, cancel, reply).await?;
                let response = Reply::Prepared {
                    candidate: bound.token.clone(),
                    destination: bound.target.public_prompt(&self.startup.boot),
                };
                self.bound = Some(bound);
                Ok(response)
            }
            Action::Confirm { candidate, source } => {
                let previous = self
                    .bound
                    .as_ref()
                    .filter(|bound| {
                        bound.token == candidate && bound.source == source && !bound.confirmed
                    })
                    .ok_or(Fault::Stale)?;
                previous.owner.check().map_err(|_| Fault::Stale)?;
                let target = previous.target.clone();
                let original = previous.owner.clone();
                let mut current = self.prepare(source, &original, cancel, reply).await?;
                if current.target != target {
                    return Err(Fault::Stale);
                }
                current.confirmed = true;
                let response = Reply::Bound {
                    receipt: current.token.clone(),
                    destination: current.target.public_prompt(&self.startup.boot),
                    next_operation: 1,
                };
                self.bound = Some(current);
                Ok(response)
            }
            Action::Release { receipt } => self.release_bound(Some(&receipt), cancel, reply).await,
            Action::RetireForView => self.release_bound(None, cancel, reply).await,
            Action::Input {
                receipt,
                source,
                operation,
                input,
            } => {
                if self
                    .bound
                    .as_ref()
                    .is_none_or(|bound| bound.token != receipt)
                {
                    return Err(Fault::Stale);
                }
                if !self.supports_input(&input) {
                    return Err(Fault::Invalid);
                }
                let mut bound = self.bound.take().ok_or(Fault::Stale)?;
                bound.owner.check().map_err(|_| Fault::Stale)?;
                source.validate_managed().map_err(|_| Fault::Invalid)?;
                guarded_input(&input, &source)?;
                if !bound.confirmed || bound.source != source || bound.next != operation {
                    return Err(Fault::Stale);
                }
                let phase_valid = match &input {
                    Input::StagePrompt { start, .. } => {
                        *start == bound.prompt.is_none()
                            && bound
                                .prompt
                                .as_ref()
                                .is_none_or(|stage| stage.sealed.is_none())
                    }
                    Input::CommitPrompt { .. } => bound
                        .prompt
                        .as_ref()
                        .is_some_and(|stage| stage.sealed.is_some()),
                    Input::CancelPrompt {} => bound.prompt.is_some(),
                    _ => bound.prompt.is_none(),
                };
                if !phase_valid {
                    return Err(Fault::Invalid);
                }
                let source_digest = source_hash(&source)?;
                if let Input::DiscardRejectedCodex {
                    seen,
                    provided,
                    x,
                    y,
                    width,
                } = &input
                {
                    let recovery = async {
                        let mut recovery = RejectedCodexRecovery {
                            phase: RecoveryPhase::Start,
                            pending: 0,
                        };
                        loop {
                            if recovery.pending != 0 {
                                tokio::time::sleep(Duration::from_millis(35)).await;
                            }
                            if reply.as_ref().is_some_and(|sender| sender.is_closed()) {
                                return Err(Fault::Uncertain);
                            }
                            let operation = bound.next;
                            bound.next = operation.checked_add(1).ok_or(Fault::Stale)?;
                            let params = SendInput {
                                boot: &self.startup.boot,
                                receipt: &bound.remote,
                                source: &source_digest,
                                operation,
                                input: GuardInput::RejectedCodexRecovery {
                                    kind: "rejected_codex_recovery",
                                    phase: recovery.phase,
                                    seen,
                                    provided: *provided,
                                    x: *x,
                                    y: *y,
                                    width: *width,
                                },
                            };
                            let answer = rpc(
                                &self.route,
                                &self.startup.name,
                                &bound.owner,
                                cancel,
                                "lazysh.guard.input",
                                &params,
                                reply,
                            )
                            .await;
                            if recovery.advance(answer)? {
                                return Ok(());
                            }
                        }
                    };
                    tokio::time::timeout(Duration::from_secs(8), Box::pin(recovery))
                        .await
                        .unwrap_or(Err(Fault::Uncertain))?;
                    bound.owner.check().map_err(|_| Fault::Stale)?;
                    let next_operation = bound.next;
                    let spent = bound.fresh_spent.then(|| bound.token.clone());
                    self.bound = Some(bound);
                    // The cleared first-prompt binding is finished; its launch's first Send stays spent in the renderer.
                    if let Some(token) = spent {
                        let _ = self.release_bound(Some(&token), cancel, reply).await;
                    }
                    return Ok(Reply::Delivered {
                        next_operation,
                        staged_sha256: None,
                        prompt_sha256: None,
                    });
                }
                let committing = matches!(&input, Input::CommitPrompt { .. });
                bound.next = bound.next.checked_add(1).ok_or(Fault::Stale)?;
                let params = SendInput {
                    boot: &self.startup.boot,
                    receipt: &bound.remote,
                    source: &source_digest,
                    operation,
                    input: GuardInput::from_source(&input, &source)?,
                };
                let outcome = rpc(
                    &self.route,
                    &self.startup.name,
                    &bound.owner,
                    cancel,
                    "lazysh.guard.input",
                    &params,
                    reply,
                )
                .await;
                let committed_error = |fault| {
                    if committing && fault != Fault::PromptRefused {
                        Fault::Uncertain
                    } else {
                        fault
                    }
                };
                let (staged_sha256, prompt_sha256) = acknowledge_prompt(
                    &mut bound.prompt,
                    &input,
                    outcome.map_err(committed_error)?,
                )
                .map_err(committed_error)?;
                bound
                    .owner
                    .check()
                    .map_err(|_| committed_error(Fault::Stale))?;
                let next_operation = bound.next;
                let first = committing && bound.source.is_fresh();
                // A guard that can recover keeps the Codex binding as spent until its rejected editor is cleared.
                let parked = first
                    && self.discard_rejected_codex
                    && bound.source.prompt_agent() == Some("codex");
                bound.fresh_spent = parked;
                let spent = (first && !parked).then(|| bound.token.clone());
                self.bound = Some(bound);
                // The first prompt of a fresh runtime is committed once: nothing more is staged through this binding.
                // The commit already happened, so a failed release only leaves the guard's own idle receipt to expire.
                if let Some(token) = spent {
                    let _ = self.release_bound(Some(&token), cancel, reply).await;
                }
                Ok(Reply::Delivered {
                    next_operation,
                    staged_sha256,
                    prompt_sha256,
                })
            }
        }
    }
}

const FREE: u8 = 0;
const EXCLUSIVE: u8 = 1;
const OBSERVING_FRESH: u8 = 2;
#[derive(Clone)]
pub(crate) struct Binding {
    requests: mpsc::Sender<Work>,
    busy: Arc<AtomicU8>,
    released: Arc<Notify>,
}
pub(crate) struct Permit(Arc<AtomicU8>, Arc<Notify>);
impl Drop for Permit {
    fn drop(&mut self) {
        self.0.store(FREE, Ordering::SeqCst);
        self.1.notify_waiters();
    }
}
struct Work {
    action: Action,
    lease: AccessLease,
    reply: oneshot::Sender<Result<Reply>>,
    _permit: Arc<Permit>,
}
pub(crate) fn start(startup: Startup, route: Route, mut cancel: watch::Receiver<bool>) -> Binding {
    let (requests, mut queue) = mpsc::channel::<Work>(1);
    tauri::async_runtime::spawn(async move {
        let mut control = Control {
            startup,
            route,
            preparation: 0,
            bound: None,
            capabilities: GuardCapabilities::default(),
            blocking_notes: false,
            blocking_pages: false,
            async_other: false,
            fresh_codex_signin: false,
            prompt_stream: false,
            discard_rejected_codex: false,
            claude_rewind: false,
        };
        loop {
            if *cancel.borrow() {
                break;
            }
            let work = tokio::select! { biased;
                _ = cancel.changed() => break,
                _ = async { match &control.bound { Some(bound) => bound.owner.cancelled().await, None => std::future::pending().await } } => { control.bound = None; continue; },
                work = queue.recv() => match work { Some(work) => work, None => break },
            };
            let Work {
                action,
                lease,
                mut reply,
                _permit: permit,
            } = work;
            let affects_binding = control.affects_binding(&action);
            if lease.check().is_err() || reply.is_closed() {
                if affects_binding {
                    control.bound = None;
                }
                continue;
            }
            let result = control
                .action(action, &lease, &mut cancel, &mut Some(&mut reply))
                .await;
            let retire = matches!(result, Err(Fault::Protocol));
            // Before the reply: a caller that has it can take the next turn at once.
            drop(permit);
            let published = lease
                .with_current(|| {
                    let cancelled = cancel.borrow();
                    !*cancelled && reply.send(result.map_err(Fault::error)).is_ok()
                })
                .unwrap_or(false);
            if !published && affects_binding {
                control.bound = None;
            }
            if retire {
                break;
            }
        }
    });
    Binding {
        requests,
        busy: Arc::default(),
        released: Arc::default(),
    }
}
/// How long a view change waits for the input turn already in flight before it reports the display busy.
const VIEW_CHANGE_WAIT: Duration = Duration::from_secs(10);
impl Binding {
    async fn call(
        &self,
        lease: &AccessLease,
        cancel: &mut watch::Receiver<bool>,
        action: Action,
    ) -> Result<Reply> {
        let kind = if matches!(
            &action,
            Action::Observe {} | Action::ObserveRejectedCodex { .. }
        ) {
            OBSERVING_FRESH
        } else {
            EXCLUSIVE
        };
        // Passive reads are background polls, so everything else waits its turn behind one; writers
        // still refuse as busy. A refused release would leave the binding held, so it waits for any turn.
        let release = matches!(&action, Action::Release { .. });
        // The reservation is polled first so a free or writer-held turn answers at once.
        let permit = tokio::select! { biased;
            result = self.reserve_waiting(kind, DEADLINE, |owner| release || owner == OBSERVING_FRESH) => result?,
            _ = lease.cancelled() => return Err(Fault::Stale.error()),
            _ = cancel.changed() => return Err(Fault::Unavailable.error()),
        };
        self.call_reserved(lease, cancel, action, permit).await
    }
    fn reserve(&self, kind: u8) -> std::result::Result<Arc<Permit>, u8> {
        self.busy
            .compare_exchange(FREE, kind, Ordering::SeqCst, Ordering::SeqCst)?;
        Ok(Arc::new(Permit(self.busy.clone(), self.released.clone())))
    }
    async fn reserve_waiting(
        &self,
        kind: u8,
        limit: Duration,
        wait_for: impl Fn(u8) -> bool,
    ) -> Result<Arc<Permit>> {
        let wait = async {
            loop {
                // Registered before the check, so a release between the check and the wait is not missed.
                let released = self.released.notified();
                match self.reserve(kind) {
                    Ok(permit) => return Ok(permit),
                    Err(owner) if wait_for(owner) => released.await,
                    Err(_) => return Err(Fault::Busy.error()),
                }
            }
        };
        tokio::time::timeout(limit, wait)
            .await
            .map_err(|_| Fault::Busy.error())?
    }
    async fn call_reserved(
        &self,
        lease: &AccessLease,
        cancel: &mut watch::Receiver<bool>,
        action: Action,
        permit: Arc<Permit>,
    ) -> Result<Reply> {
        let (reply, response) = oneshot::channel();
        lease.with_current(|| {
            if *cancel.borrow() {
                return Err(Fault::Unavailable.error());
            }
            self.requests
                .try_send(Work {
                    action,
                    lease: lease.clone(),
                    reply,
                    _permit: permit,
                })
                .map_err(|_| Fault::Unavailable.error())
        })??;
        tokio::select! { biased;
            _ = lease.cancelled() => Err(Fault::Stale.error()),
            _ = cancel.changed() => Err(Fault::Unavailable.error()),
            response = response => response.map_err(|_| Fault::Unavailable.error())?,
        }
    }
}

/// The guard of an SSH or adopted local session, if it has one, and the session's close signal.
async fn session_binding(
    state: &AppState,
    local: &crate::local::LocalState,
    session_id: &str,
    lease: &AccessLease,
) -> Result<(Option<Binding>, watch::Receiver<bool>)> {
    if session_id.starts_with("local:") {
        return crate::local::herdr_binding(local, session_id, lease)
            .map_err(|_| Fault::Unavailable.error());
    }
    let session = state.session(session_id).await?;
    let binding = session
        .bindings
        .herdr
        .lock()
        .map_err(|_| Fault::Unavailable.error())?
        .clone();
    Ok((binding, session.cancel.subscribe()))
}

/// Keep the input turn reserved until the caller's view command/channel settles.
pub(crate) async fn retire_for_view(
    state: &AppState,
    local: &crate::local::LocalState,
    session_id: &str,
    lease: &AccessLease,
) -> Result<Option<Arc<Permit>>> {
    let (binding, mut cancel) = session_binding(state, local, session_id, lease).await?;
    let Some(binding) = binding else {
        return Ok(None);
    };
    let permit = binding
        .reserve_waiting(EXCLUSIVE, VIEW_CHANGE_WAIT, |_| true)
        .await?;
    binding
        .call_reserved(lease, &mut cancel, Action::RetireForView, permit.clone())
        .await?;
    Ok(Some(permit))
}

#[tauri::command]
pub async fn herdr_chat(
    lease: AccessLease,
    state: State<'_, AppState>,
    local: State<'_, crate::local::LocalState>,
    session_id: String,
    action: Action,
) -> AccessResult<Reply> {
    lease
        .run(chat(&lease, &state, &local, &session_id, action))
        .await
}
pub(crate) async fn chat(
    lease: &AccessLease,
    state: &AppState,
    local: &crate::local::LocalState,
    session_id: &str,
    action: Action,
) -> Result<Reply> {
    lease.check()?;
    action.validate().map_err(Fault::error)?;
    let (binding, mut cancel) = session_binding(state, local, session_id, lease).await?;
    if matches!(action, Action::Status) {
        return Ok(Reply::Status {
            available: binding
                .as_ref()
                .is_some_and(|binding| !binding.requests.is_closed()),
        });
    }
    match binding {
        Some(binding) => binding.call(lease, &mut cancel, action).await,
        None => Err(Fault::Unavailable.error()),
    }
}

#[cfg(test)]
#[path = "herdr_guard_tests.rs"]
mod tests;
