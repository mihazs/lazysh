//! One host context for host tools: an SSH session or this desktop device.
//! The remote arm calls the existing SSH code unchanged; the local arm runs argv
//! directly (never a shell string) and reads files with `std::fs`.
#[cfg(desktop)]
use crate::local::{Located, Wsl};
use crate::{
    app_lock::AccessLease,
    local::LocalState,
    ssh::{self, AppState, Destination, FileEntry, Result, SshError, FILE_LIMIT, OP_TIMEOUT},
};
use russh::ChannelMsg;
use serde::Serialize;
#[cfg(desktop)]
use std::path::{Path, PathBuf};
#[cfg(desktop)]
use std::task::{Context, Poll};
use std::{pin::Pin, sync::Arc, time::Duration};
#[cfg(desktop)]
use tokio::io::AsyncWriteExt;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite};

pub(crate) enum Host {
    Remote(Arc<ssh::Session>),
    #[cfg(desktop)]
    Local(LocalHost),
}

pub(crate) use lazysh_host_base::{Cmd, CmdExec};

/// Runs a native-built command on an SSH session: a Herdr command first resolves its owner-checked user install.
impl CmdExec for ssh::Session {
    async fn exec_cmd(
        &self,
        lease: &AccessLease,
        cmd: &Cmd,
        deadline: Duration,
        limit: usize,
    ) -> Result<String> {
        let line = if cmd.is_herdr() {
            crate::herdr_backend::resolve(self, lease, &cmd.render()).await?
        } else {
            cmd.render()
        };
        ssh::exec_bounded(self, line, lease, deadline, limit, None)
            .await
            .map_err(crate::multiplexer::host_shell)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Kind {
    File,
    Directory,
    Other,
}
/// What a path names. For a symbolic link `kind` and `size` describe the target and `link`
/// holds where it points, so a caller can say so before following it.
#[derive(Debug)]
pub(crate) struct FileStat {
    pub(crate) kind: Kind,
    pub(crate) size: u64,
    pub(crate) link: Option<String>,
}
impl FileStat {
    fn new(kind: Kind, size: Option<u64>, link: Option<String>) -> Self {
        Self {
            kind,
            size: size.unwrap_or(0),
            link,
        }
    }
}
/// A regular file opened for reading, with the size of that very file (`None`: unreported).
pub(crate) struct Source {
    pub(crate) reader: Pin<Box<dyn AsyncRead + Send>>,
    pub(crate) size: Option<u64>,
    /// Keeps the SFTP session behind `reader` open.
    _hold: Option<Box<dyn Send>>,
}
impl Source {
    pub(crate) fn new(reader: Pin<Box<dyn AsyncRead + Send>>, size: Option<u64>) -> Self {
        Self {
            reader,
            size,
            _hold: None,
        }
    }
}

/// A connection to a TCP port on the host's loopback.
pub(crate) trait Duplex: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Duplex for T {}
pub(crate) type Stream = Box<dyn Duplex>;
/// What a started long-lived command produced next.
pub(crate) enum Chunk {
    Data(Vec<u8>),
    /// The command ended with a failing exit status.
    Failed,
    /// The command ended and nothing more will arrive.
    Closed,
    /// Transport traffic that carries no output.
    Other,
}
/// A started long-lived command whose stdout is read in chunks. `close` asks it to stop by ending
/// its stdin, then makes sure it is gone.
pub(crate) enum CommandStream {
    Remote(ssh::OwnedChannel),
    #[cfg(desktop)]
    Local(Box<LocalStream>),
}
impl CommandStream {
    pub(crate) async fn remote(
        session: &ssh::Session,
        lease: &AccessLease,
        command: String,
    ) -> Result<Self> {
        let channel = ssh::open_owned_channel(
            &session.handle,
            lease,
            tokio::time::Instant::now() + Duration::from_secs(10),
        )
        .await?;
        let started = async {
            lease.check()?;
            tokio::time::timeout(Duration::from_secs(10), channel.exec(true, command))
                .await
                .map_err(|_| SshError::new("timeout", "Starting device stream timed out"))?
                .map_err(SshError::from)
        }
        .await;
        let stream = Self::Remote(channel);
        match started {
            Ok(()) => Ok(stream),
            Err(error) => {
                stream.close().await;
                Err(error)
            }
        }
    }
    /// The next piece of output; cancel-safe.
    pub(crate) async fn next(&mut self) -> Result<Chunk> {
        match self {
            Self::Remote(channel) => Ok(match channel.wait().await {
                Some(ChannelMsg::Data { data }) => Chunk::Data(data.to_vec()),
                Some(ChannelMsg::ExitStatus { exit_status }) if exit_status != 0 => Chunk::Failed,
                Some(_) => Chunk::Other,
                None => Chunk::Closed,
            }),
            #[cfg(desktop)]
            Self::Local(stream) => stream.next().await,
        }
    }
    /// Send a chunk. The owner must retire the stream if this future is interrupted.
    pub(crate) async fn write(&mut self, data: &[u8]) -> Result<()> {
        match self {
            Self::Remote(channel) => channel.data(data).await.map_err(SshError::from),
            #[cfg(desktop)]
            Self::Local(stream) => stream.stdin.write_all(data).await.map_err(SshError::from),
        }
    }
    /// Ends the command: stdin EOF first, so a companion stops its own children, then removal.
    pub(crate) async fn close(self) {
        match self {
            Self::Remote(channel) => {
                let _ = tokio::time::timeout(Duration::from_secs(2), async {
                    let _ = channel.eof().await;
                    let _ = channel.close().await;
                })
                .await;
            }
            #[cfg(desktop)]
            Self::Local(stream) => stream.close().await,
        }
    }
}

impl Host {
    /// Resolves a session id; `local:` ids need an adopted, live local terminal.
    pub(crate) async fn resolve(
        state: &AppState,
        local: &LocalState,
        id: &str,
        lease: &AccessLease,
    ) -> Result<Self> {
        if id.starts_with("local:") {
            #[cfg(desktop)]
            return crate::local::host_session(local, id, lease)
                .map(|(cancel, wsl)| {
                    Self::Local(LocalHost {
                        cancel,
                        wsl,
                        #[cfg(test)]
                        env: local.test_env(),
                    })
                })
                .map_err(|error| SshError::new("disconnected", error));
            #[cfg(not(desktop))]
            {
                let _ = (local, lease);
                return Err(SshError::new(
                    "disconnected",
                    "Local terminals require the desktop app",
                ));
            }
        }
        Ok(Self::Remote(state.session(id).await?))
    }
    /// This device's own shell, or the WSL distribution `wsl` names. `cancel` ends its commands: a session's close signal,
    /// or, for a check that runs before any local terminal exists, a channel whose sender the caller keeps open.
    #[cfg(desktop)]
    pub(crate) fn device(
        local: &LocalState,
        cancel: tokio::sync::watch::Receiver<bool>,
        wsl: Option<Wsl>,
    ) -> Self {
        #[cfg(not(test))]
        let _ = local;
        Self::Local(LocalHost {
            cancel,
            wsl,
            #[cfg(test)]
            env: local.test_env(),
        })
    }
    /// Resolves a session for a tool that names `dir`; local Windows sessions refuse
    /// UNC and device paths here, before Git could open an SMB share with them, and a WSL
    /// session takes Linux paths only, as `git -C` runs inside the distribution.
    pub(crate) async fn resolve_dir(
        state: &AppState,
        local: &LocalState,
        id: &str,
        lease: &AccessLease,
        dir: &str,
    ) -> Result<Self> {
        let host = Self::resolve(state, local, id, lease).await?;
        #[cfg(desktop)]
        if let Self::Local(local) = &host {
            local.check_dir(dir)?;
        }
        #[cfg(not(desktop))]
        let _ = dir;
        Ok(host)
    }
    /// A one-shot command with the default 30 s deadline and 1 MiB output bound.
    pub(crate) async fn run(&self, lease: &AccessLease, cmd: &Cmd) -> Result<String> {
        self.exec(lease, cmd, OP_TIMEOUT, FILE_LIMIT as usize).await
    }
    /// `run` for a command whose exit status the caller interprets: a non-zero exit is data here.
    pub(crate) async fn run_status(
        &self,
        lease: &AccessLease,
        cmd: &Cmd,
    ) -> Result<ssh::ExecOutput> {
        match self {
            Self::Remote(session) => {
                ssh::exec_for_access_status(session, cmd.render(), lease).await
            }
            #[cfg(desktop)]
            Self::Local(host) => {
                host.exec_status(lease, cmd, OP_TIMEOUT, FILE_LIMIT as usize)
                    .await
            }
        }
    }
    pub(crate) async fn exec(
        &self,
        lease: &AccessLease,
        cmd: &Cmd,
        deadline: Duration,
        limit: usize,
    ) -> Result<String> {
        match self {
            Self::Remote(session) => session.exec_cmd(lease, cmd, deadline, limit).await,
            #[cfg(desktop)]
            Self::Local(host) => host.exec_cmd(lease, cmd, deadline, limit).await,
        }
    }
    /// One `lazysh-agent …` command line, as the companion builders write it, on this host's
    /// companion: resolved over SSH, or run as argv on this device.
    pub(crate) async fn companion(&self, lease: &AccessLease, line: String) -> Result<String> {
        self.companion_at(lease, line, false).await
    }
    /// `companion`, run from a lasting path when `lasting` (hook setup: see `local::stable_command`).
    pub(crate) async fn companion_at(
        &self,
        lease: &AccessLease,
        line: String,
        lasting: bool,
    ) -> Result<String> {
        self.companion_status_at(lease, line, lasting).await?.text()
    }
    /// `companion_at` for a command whose exit status the caller interprets: a non-zero exit is data here.
    pub(crate) async fn companion_status_at(
        &self,
        lease: &AccessLease,
        line: String,
        lasting: bool,
    ) -> Result<ssh::ExecOutput> {
        match self {
            Self::Remote(session) => {
                let command = crate::companion::command(session, line, lease).await?;
                ssh::exec_for_access_status(session, command, lease).await
            }
            #[cfg(desktop)]
            Self::Local(host) => {
                Box::pin(async {
                    let cmd = host.local_companion_command(lease, &line, lasting).await?;
                    host.exec_status(lease, &cmd, OP_TIMEOUT, FILE_LIMIT as usize)
                        .await
                })
                .await
            }
        }
    }
    /// Starts a private Codex protocol process with fixed arguments and no PTY.
    pub(crate) async fn owned_codex_stream(&self, lease: &AccessLease) -> Result<CommandStream> {
        #[cfg(all(desktop, target_os = "linux"))]
        if let Self::Local(host) = self {
            let cmd = Cmd::new(&[], &["codex", "app-server", "--listen", "stdio://"]);
            return Ok(CommandStream::Local(Box::new(
                host.spawn_stream_profile(lease, &cmd, LocalStreamProfile::NativeCodex)
                    .await?,
            )));
        }
        let _ = lease;
        Err(SshError::new(
            "codex_native_unavailable",
            "Native Codex requires a local Linux desktop session",
        ))
    }

    /// Resolve only the fixed startup check run by the verified tmux server's shell.
    pub(crate) async fn tmux_startup_claim(
        &self,
        lease: &AccessLease,
        line: &str,
    ) -> Result<String> {
        match self {
            Self::Remote(session) => {
                crate::companion::linux_startup_command(session, lease, line).await
            }
            #[cfg(desktop)]
            Self::Local(host) if host.wsl.is_some() || cfg!(target_os = "linux") => Ok(host
                .local_companion_command(lease, line, false)
                .await?
                .render()),
            #[cfg(desktop)]
            Self::Local(_) => Err(SshError::new(
                "tmux_unavailable",
                "Startup proof requires Linux tmux",
            )),
        }
    }
    /// Starts one `lazysh-agent …` command line that keeps running: over an owned SSH channel, or
    /// as a child of this device.
    pub(crate) async fn companion_stream(
        &self,
        lease: &AccessLease,
        line: String,
    ) -> Result<CommandStream> {
        match self {
            Self::Remote(session) => {
                let command = crate::companion::command(session, line, lease).await?;
                CommandStream::remote(session, lease, command).await
            }
            #[cfg(desktop)]
            Self::Local(host) => {
                let cmd = host.local_companion_command(lease, &line, false).await?;
                Ok(CommandStream::Local(Box::new(
                    host.spawn_stream(lease, &cmd).await?,
                )))
            }
        }
    }
    /// A companion command line whose answer is `marker` when the companion is missing or too
    /// old to know it (exit status 2, 126 or 127), the way the SSH `required_command` wrapper
    /// answers, so a caller tells "update the companion" from a real failure.
    pub(crate) async fn companion_required(
        &self,
        lease: &AccessLease,
        line: String,
        marker: &str,
    ) -> Result<String> {
        match self {
            Self::Remote(session) => {
                let command =
                    crate::companion::required_command(session, line, marker, lease).await?;
                ssh::exec_for_access(session, command, lease).await
            }
            #[cfg(desktop)]
            Self::Local(host) => {
                Box::pin(async {
                    if host.wsl.is_none() && crate::companion::local::source().await.is_none() {
                        return Ok(marker.to_owned());
                    }
                    let cmd = host.local_companion_command(lease, &line, false).await?;
                    companion_answer(
                        host.exec_status(lease, &cmd, OP_TIMEOUT, FILE_LIMIT as usize)
                            .await?,
                        marker,
                    )
                })
                .await
            }
        }
    }
    /// Raw stdout bytes of a one-shot command with the default bounds.
    pub(crate) async fn run_bytes(&self, lease: &AccessLease, cmd: &Cmd) -> Result<Vec<u8>> {
        match self {
            Self::Remote(session) => {
                ssh::exec(session, lease, format!("{} | od -An -v -tu1", cmd.render()))
                    .await?
                    .split_whitespace()
                    .map(|byte| {
                        byte.parse::<u8>().map_err(|_| {
                            SshError::new("invalid_output", "Invalid command output encoding")
                        })
                    })
                    .collect()
            }
            #[cfg(desktop)]
            Self::Local(host) => host.exec(lease, cmd, OP_TIMEOUT, FILE_LIMIT as usize).await,
        }
    }
    pub(crate) async fn list_dir(
        &self,
        lease: &AccessLease,
        path: String,
    ) -> Result<Vec<FileEntry>> {
        match self {
            Self::Remote(session) => ssh::sftp_list_dir(session, lease, path).await,
            #[cfg(desktop)]
            Self::Local(host) => {
                let path = host.locate(lease, &path).await?;
                host.blocking(lease, move || local_fs::list(&path)).await
            }
        }
    }
    /// The login home directory: SFTP's canonical form of its starting directory over
    /// SSH, the desktop user's home for a local session. Always absolute.
    pub(crate) async fn home(&self, lease: &AccessLease) -> Result<String> {
        match self {
            Self::Remote(session) => ssh::sftp_home(session, lease).await,
            #[cfg(desktop)]
            Self::Local(host) => match &host.wsl {
                // `--cd ~` starts in the distribution user's home.
                Some(_) => {
                    let output = host
                        .exec(lease, &Cmd::new(&[], &["pwd", "-P"]), OP_TIMEOUT, 4096 + 1)
                        .await?;
                    ssh::absolute_home(String::from_utf8_lossy(&output).trim_end().to_owned())
                }
                None => host.blocking(lease, local_fs::home).await,
            },
        }
    }
    /// What `path` is, without reading it; a dangling link is an error.
    pub(crate) async fn stat_file(&self, lease: &AccessLease, path: String) -> Result<FileStat> {
        match self {
            Self::Remote(session) => tokio::time::timeout(OP_TIMEOUT, async {
                let sftp = ssh::sftp(session, lease).await?;
                let found = async {
                    let own = sftp.symlink_metadata(&path).await?;
                    if !own.is_symlink() {
                        return Ok(FileStat::new(kind(&own), own.size, None));
                    }
                    let target = sftp.metadata(&path).await?;
                    // Servers without realpath still report where the link points.
                    let resolved = match sftp.canonicalize(&path).await {
                        Ok(resolved) => resolved,
                        Err(_) => sftp.read_link(&path).await?,
                    };
                    Ok::<_, SshError>(FileStat::new(kind(&target), target.size, Some(resolved)))
                }
                .await;
                let _ = tokio::time::timeout(Duration::from_secs(2), sftp.close()).await;
                found
            })
            .await
            .map_err(|_| SshError::new("timeout", "Reading file information timed out"))?,
            #[cfg(desktop)]
            Self::Local(host) => {
                let path = host.locate(lease, &path).await?;
                let stat = host.blocking(lease, move || local_fs::stat(&path)).await?;
                host.logical(stat)
            }
        }
    }
    /// Opens a regular file for streaming. A symbolic link is followed only when `follow_link`.
    pub(crate) async fn open_file(
        &self,
        lease: &AccessLease,
        path: String,
        follow_link: bool,
    ) -> Result<Source> {
        match self {
            Self::Remote(session) => tokio::time::timeout(OP_TIMEOUT, async {
                let sftp = ssh::sftp(session, lease).await?;
                if !follow_link && sftp.symlink_metadata(&path).await?.is_symlink() {
                    return Err(unconfirmed_link());
                }
                let file = sftp.open(path).await?;
                // The opened handle, not the path, decides: a swapped-in directory or device is refused.
                let attributes = file.metadata().await?;
                if !attributes.is_regular() {
                    return Err(not_regular());
                }
                Ok(Source {
                    _hold: Some(Box::new(sftp)),
                    ..Source::new(Box::pin(file), attributes.size)
                })
            })
            .await
            .map_err(|_| SshError::new("timeout", "Opening the file timed out"))?,
            #[cfg(desktop)]
            Self::Local(host) => {
                let path = host.locate(lease, &path).await?;
                let (file, size) = host
                    .blocking(lease, move || local_fs::open_regular(&path, follow_link))
                    .await?;
                Ok(Source::new(
                    Box::pin(tokio::fs::File::from_std(file)),
                    Some(size),
                ))
            }
        }
    }
    /// UTF-8 text preview limited to 1 MiB.
    pub(crate) async fn read_text(&self, lease: &AccessLease, path: String) -> Result<String> {
        match self {
            Self::Remote(session) => ssh::sftp_read_text(session, lease, path).await,
            #[cfg(desktop)]
            Self::Local(host) => {
                let path = host.locate(lease, &path).await?;
                ssh::preview_text(
                    host.blocking(lease, move || local_fs::read(&path, FILE_LIMIT))
                        .await?,
                )
            }
        }
    }
    /// At most `limit + 1` bytes of a regular file; symbolic links are refused.
    pub(crate) async fn read_regular(
        &self,
        lease: &AccessLease,
        path: String,
        limit: u64,
    ) -> Result<Vec<u8>> {
        match self {
            Self::Remote(session) => tokio::time::timeout(OP_TIMEOUT, async {
                let sftp = ssh::sftp(session, lease).await?;
                let metadata = sftp.symlink_metadata(&path).await?;
                if metadata.is_symlink() || !metadata.is_regular() {
                    return Err(not_regular());
                }
                let file = sftp.open(path).await?;
                let mut bytes = Vec::new();
                file.take(limit + 1).read_to_end(&mut bytes).await?;
                Ok(bytes)
            })
            .await
            .map_err(|_| SshError::new("timeout", "Reading file timed out"))?,
            #[cfg(desktop)]
            Self::Local(host) => {
                let path = host.locate(lease, &path).await?;
                host.blocking(lease, move || local_fs::read(&path, limit))
                    .await
            }
        }
    }
    /// Whether commands run inside a WSL distribution, whose tools (not this device's PATH) are the ones present.
    pub(crate) fn in_wsl(&self) -> bool {
        match self {
            Self::Remote(_) => false,
            #[cfg(desktop)]
            Self::Local(host) => host.wsl.is_some(),
        }
    }
    /// Whether paths the user gives for this host follow Windows' rules: this device when it is Windows and the session is
    /// not inside a WSL distribution (a distribution's paths are POSIX), never an SSH host.
    pub(crate) fn uses_windows_paths(&self) -> bool {
        match self {
            Self::Remote(_) => false,
            #[cfg(desktop)]
            Self::Local(host) => cfg!(windows) && host.wsl.is_none(),
        }
    }
    #[cfg(windows)]
    pub(crate) async fn prepare_windows_agent_folder(
        &self,
        lease: &AccessLease,
        directory: &str,
        create: bool,
    ) -> Result<()> {
        let Self::Local(host) = self else {
            return Err(SshError::new(
                "invalid_target",
                "This launcher requires a Windows session",
            ));
        };
        let cancel = host.cancel.clone();
        let authority = lease.clone();
        let directory = directory.to_owned();
        host.blocking(lease, move || {
            if create {
                let path = local_fs::resolve(&directory)?;
                authority
                    .check()
                    .map_err(|_| SshError::new("app_locked", "App access changed"))?;
                if *cancel.borrow() {
                    return Err(SshError::new("disconnected", "Session closed"));
                }
                std::fs::create_dir_all(path)?;
            }
            crate::local::windows_agent_directory(&directory)
                .map(drop)
                .map_err(|error| SshError::new("invalid_path", error))
        })
        .await
    }
    /// A WSL session's distribution identity, for the installer; any other host is refused.
    pub(crate) async fn wsl_unix(
        &self,
        lease: &AccessLease,
    ) -> Result<crate::companion::resolve::Unix> {
        match self {
            #[cfg(desktop)]
            Self::Local(host) if host.wsl.is_some() => host.linux_identity(lease).await,
            _ => Err(SshError::new(
                "companion_install_unsupported",
                "This installer runs only inside a WSL distribution",
            )),
        }
    }
    /// One fixed command line run as argv in a WSL session's distribution; the exit status is data.
    pub(crate) async fn exec_line(
        &self,
        lease: &AccessLease,
        line: &str,
        deadline: Duration,
        limit: usize,
    ) -> Result<ssh::ExecOutput> {
        match self {
            #[cfg(desktop)]
            Self::Local(host) if host.wsl.is_some() => {
                host.exec_line(lease, line, deadline, limit).await
            }
            _ => Err(SshError::new(
                "companion_install_unsupported",
                "This installer runs only inside a WSL distribution",
            )),
        }
    }
    /// Turns true when the session ends.
    pub(crate) fn closed(&self) -> tokio::sync::watch::Receiver<bool> {
        match self {
            Self::Remote(session) => session.cancel.subscribe(),
            #[cfg(desktop)]
            Self::Local(host) => host.cancel.clone(),
        }
    }
    /// Creates a new file and never replaces one: at an explicit path, or as a private,
    /// uniquely named file in the host's temporary directory.
    pub(crate) async fn create_new(
        &self,
        lease: &AccessLease,
        destination: Destination,
        data: Vec<u8>,
        work: &crate::attachment_upload::Work,
    ) -> Result<crate::attachment_upload::Uploaded> {
        match self {
            Self::Remote(session) => {
                ssh::transfer_file(session, lease, destination, data, work).await
            }
            #[cfg(desktop)]
            Self::Local(host) if host.wsl.is_some() => host
                .wsl_create_new(lease, destination, &data)
                .await
                .map(|path| crate::attachment_upload::Uploaded { path }),
            #[cfg(desktop)]
            Self::Local(host) => host
                .blocking(lease, move || local_fs::create_new(destination, &data))
                .await
                .map(|path| crate::attachment_upload::Uploaded { path }),
        }
    }
    /// A TCP connection to `address:port` on the host's loopback: a direct-tcpip channel
    /// over SSH, a plain connection from this device for a local session, and a relay process
    /// inside a WSL distribution, whose loopback is not this Windows device's.
    pub(crate) async fn connect_tcp(
        &self,
        lease: &AccessLease,
        address: &str,
        port: u16,
        deadline: tokio::time::Instant,
    ) -> Result<Stream> {
        match self {
            Self::Remote(session) => {
                crate::previews::remote_stream(&session.handle, lease, address, port, deadline)
                    .await
                    .map(|stream| Box::new(stream) as Stream)
            }
            #[cfg(desktop)]
            Self::Local(host) if host.wsl.is_some() => {
                host.wsl_connect(lease, address, port, deadline).await
            }
            #[cfg(desktop)]
            Self::Local(host) => {
                ssh::until_closed(lease, host.cancel.clone(), async {
                    let connecting = tokio::net::TcpStream::connect((address, port));
                    let stream = tokio::time::timeout_at(deadline, connecting)
                        .await
                        .map_err(|_| {
                            SshError::new("timeout", "Connecting to the port timed out")
                        })??;
                    Ok(Box::new(stream) as Stream)
                })
                .await
            }
        }
    }
}
/// What a local companion run answers: `marker` for the statuses the SSH wrapper maps to it
/// (not executable, not found, usage error of an older companion), stdout on success.
#[cfg(desktop)]
fn companion_unavailable(status: Option<u32>) -> bool {
    matches!(status, Some(2 | 126 | 127))
}
#[cfg(desktop)]
fn companion_answer(output: ssh::ExecOutput, marker: &str) -> Result<String> {
    if companion_unavailable(output.status) {
        return Ok(marker.to_owned());
    }
    ssh::check_exit(output.status, &output.stderr)?;
    ssh::command_text(output.stdout)
}
fn kind(attributes: &russh_sftp::protocol::FileAttributes) -> Kind {
    if attributes.is_dir() {
        Kind::Directory
    } else if attributes.is_regular() {
        Kind::File
    } else {
        Kind::Other
    }
}
fn unconfirmed_link() -> SshError {
    SshError::new(
        "symlink_unconfirmed",
        "This is a symbolic link. Confirm that you want the file it points to.",
    )
}
fn not_regular() -> SshError {
    SshError::new(
        "not_regular_file",
        "Preview requires a regular file; symbolic links are not followed",
    )
}

/// Creates `$1` with the bytes on stdin and never replaces anything (status 17); `$2` = `private`
/// makes it owner-only before the first byte. Written by a command in the distribution, because a
/// file made through the `\\wsl.localhost` share would not get that mode.
#[cfg(desktop)]
const WSL_CREATE: &str = r#"[ "$2" != private ] || umask 077; set -C; if [ -e "$1" ] || [ -h "$1" ]; then exit 17; fi; cat >"$1""#;
/// Relays stdio to `$1` port `$2` of the distribution and prints `+` once connected. It ends when
/// the server closes, or one second after stdin does.
#[cfg(desktop)]
const WSL_RELAY: &str = r#"exec 3<>"/dev/tcp/$1/$2" || exit 1; printf +; exec 4<&0; cat <&3 & reader=$!; cat <&4 >&3 & writer=$!; wait -n; if kill -0 $reader; then sleep 1; kill $reader; fi; kill $writer; true"#;
/// A connection relayed by a process in the distribution. Shutting down its input ends it.
#[cfg(desktop)]
struct Relay {
    input: Option<tokio::process::ChildStdin>,
    output: tokio::process::ChildStdout,
    _child: tokio::process::Child,
    _tree: lazysh_account_usage::ProcessTree,
}
#[cfg(desktop)]
impl tokio::io::AsyncRead for Relay {
    fn poll_read(
        mut self: Pin<&mut Self>,
        context: &mut Context<'_>,
        buffer: &mut tokio::io::ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.output).poll_read(context, buffer)
    }
}
#[cfg(desktop)]
impl tokio::io::AsyncWrite for Relay {
    fn poll_write(
        mut self: Pin<&mut Self>,
        context: &mut Context<'_>,
        data: &[u8],
    ) -> Poll<std::io::Result<usize>> {
        match self.input.as_mut() {
            Some(input) => Pin::new(input).poll_write(context, data),
            None => Poll::Ready(Err(std::io::ErrorKind::BrokenPipe.into())),
        }
    }
    fn poll_flush(
        mut self: Pin<&mut Self>,
        context: &mut Context<'_>,
    ) -> Poll<std::io::Result<()>> {
        match self.input.as_mut() {
            Some(input) => Pin::new(input).poll_flush(context),
            None => Poll::Ready(Ok(())),
        }
    }
    fn poll_shutdown(
        mut self: Pin<&mut Self>,
        context: &mut Context<'_>,
    ) -> Poll<std::io::Result<()>> {
        if let Some(input) = self.input.as_mut() {
            std::task::ready!(Pin::new(input).poll_flush(context))?;
            self.input = None;
        }
        Poll::Ready(Ok(()))
    }
}
#[cfg(desktop)]
pub(crate) struct LocalHost {
    cancel: tokio::sync::watch::Receiver<bool>,
    /// The distribution a WSL session runs its commands and reads its files in.
    wsl: Option<Wsl>,
    #[cfg(test)]
    env: Vec<(String, String)>,
}
#[cfg(desktop)]
enum LocalStreamProfile {
    Companion,
    #[cfg(target_os = "linux")]
    NativeCodex,
}
/// A local child kept running for its output. Dropping it kills the child and its descendants.
#[cfg(desktop)]
pub(crate) struct LocalStream {
    child: tokio::process::Child,
    stdin: tokio::process::ChildStdin,
    stdout: tokio::process::ChildStdout,
    _tree: lazysh_account_usage::ProcessTree,
}
#[cfg(desktop)]
impl LocalStream {
    async fn next(&mut self) -> Result<Chunk> {
        let mut data = Vec::with_capacity(64 * 1024);
        if self.stdout.read_buf(&mut data).await? > 0 {
            return Ok(Chunk::Data(data));
        }
        Ok(if self.child.wait().await?.success() {
            Chunk::Closed
        } else {
            Chunk::Failed
        })
    }
    pub(crate) fn companion_unavailable(&mut self) -> Result<bool> {
        let status = self.child.try_wait()?.and_then(|status| status.code());
        Ok(companion_unavailable(
            status.and_then(|code| u32::try_from(code).ok()),
        ))
    }
    async fn close(mut self) {
        // End of stdin is how a companion learns to stop the processes it started (they are in
        // groups of their own); only a child that ignores it is killed.
        drop(self.stdin);
        if tokio::time::timeout(Duration::from_secs(2), self.child.wait())
            .await
            .is_err()
        {
            let _ = self.child.kill().await;
        }
    }
}
/// Multiplexer and shell start-up variables a lazysh started inside a multiplexer would leak.
#[cfg(desktop)]
pub(crate) const INHERITED: [&str; 8] = [
    "TMUX",
    "RMUX",
    "ZELLIJ",
    "ZELLIJ_SESSION_NAME",
    "HERDR_SESSION",
    "HERDR_SOCKET_PATH",
    "ENV",
    "BASH_ENV",
];
#[cfg(desktop)]
impl CmdExec for LocalHost {
    async fn exec_cmd(
        &self,
        lease: &AccessLease,
        cmd: &Cmd,
        deadline: Duration,
        limit: usize,
    ) -> Result<String> {
        ssh::command_text(self.exec(lease, cmd, deadline, limit).await?)
    }
}
#[cfg(desktop)]
impl LocalHost {
    /// The data directory a test session keeps its managed files in; this device's own otherwise.
    fn data_dir(&self) -> Option<std::path::PathBuf> {
        #[cfg(test)]
        {
            self.env
                .iter()
                .find(|(name, _)| name == "XDG_DATA_HOME")
                .map(|(_, dir)| dir.into())
        }
        #[cfg(not(test))]
        {
            None
        }
    }
    async fn local_companion_command(
        &self,
        lease: &AccessLease,
        line: &str,
        lasting: bool,
    ) -> Result<Cmd> {
        if self.wsl.is_some() {
            self.wsl_companion_command(lease, line).await
        } else if lasting {
            crate::companion::local::stable_command(line, self.data_dir()).await
        } else {
            crate::companion::local::command(line).await
        }
    }
    /// The positively identified Linux identity of where commands run (this device or the distribution),
    /// read through its own shell.
    pub(crate) async fn linux_identity(
        &self,
        lease: &AccessLease,
    ) -> Result<crate::companion::resolve::Unix> {
        let probe = Cmd::new(&[], &["sh", "-c", crate::companion::resolve::PROBE]);
        let text = ssh::command_text(self.exec(lease, &probe, OP_TIMEOUT, 8192).await?)?;
        crate::companion::resolve::parse(&text)
            .filter(|host| host.os == "linux")
            .ok_or_else(|| {
                SshError::new("remote_command_failed", "Could not identify the Linux host")
            })
    }
    /// Runs a fixed command line (split into argv, never a shell string) in the distribution and
    /// returns its exit status as data, for the installer.
    pub(crate) async fn exec_line(
        &self,
        lease: &AccessLease,
        line: &str,
        deadline: Duration,
        limit: usize,
    ) -> Result<ssh::ExecOutput> {
        let cmd = Cmd::from_argv(crate::companion::words(line)?);
        self.exec_status(lease, &cmd, deadline, limit).await
    }
    /// Resolve the distribution's Linux identity, then use the same checked managed namespace as SSH.
    async fn wsl_companion_command(&self, lease: &AccessLease, line: &str) -> Result<Cmd> {
        let words = crate::companion::words(line)?;
        if words.first().map(String::as_str) != Some("lazysh-agent") || words.len() < 2 {
            return Err(SshError::new(
                "companion_command",
                "Invalid companion command",
            ));
        }
        let original = Cmd::from_argv(words).render();
        let unix = self.linux_identity(lease).await?;
        let resolved = unix.command(&original)?;
        Ok(Cmd::from_argv(crate::companion::words(&resolved)?))
    }
    /// The command with its constant environment, without the multiplexer variables a lazysh
    /// started inside one would leak, on the login PATH and starting in the home directory (as a
    /// relative path means over SSH). The caller chooses stdio and spawns it with `spawn`.
    /// One long-lived `lazysh-agent …` command line on this device as a byte stream. Dropping the
    /// stream ends the command.
    pub(crate) async fn companion_duplex(
        &self,
        lease: &AccessLease,
        line: &str,
    ) -> Result<tokio::io::DuplexStream> {
        let cmd = self.local_companion_command(lease, line, false).await?;
        let mut child = self.spawn_stream(lease, &cmd).await?;
        let (near, far) = tokio::io::duplex(64 * 1024);
        tauri::async_runtime::spawn(async move {
            let (mut read, mut write) = tokio::io::split(far);
            // Either end going away ends the command.
            tokio::select! {
                _ = tokio::io::copy(&mut read, &mut child.stdin) => {}
                _ = tokio::io::copy(&mut child.stdout, &mut write) => {}
            }
            child.close().await;
        });
        Ok(near)
    }
    async fn command(&self, lease: &AccessLease, cmd: &Cmd) -> Result<tokio::process::Command> {
        let wrapped;
        let cmd = match &self.wsl {
            Some(wsl) => {
                // The Windows user's Herdr install directory is not on the distribution's PATH.
                wrapped = Cmd::from_argv(wsl.argv(cmd.env(), cmd.argv()));
                &wrapped
            }
            None => cmd,
        };
        let (program, args) = cmd
            .argv()
            .split_first()
            .ok_or_else(|| SshError::new("invalid_command", "Empty command"))?;
        // Windows keeps the process PATH (`login_path` is None there), which is what is searched.
        let mut command = tokio::process::Command::new(crate::native_program::start(
            cfg!(windows),
            &std::env::var_os("PATH").unwrap_or_default(),
            std::env::var_os("PATHEXT").as_deref(),
            program,
        ));
        command.args(args).envs(cmd.env().iter().copied());
        for name in INHERITED {
            command.env_remove(name);
        }
        lease
            .check()
            .map_err(|_| SshError::new("app_locked", "App access changed"))?;
        let path = ssh::until_closed(lease, self.cancel.clone(), async { Ok(login_path().await) })
            .await
            .map_err(|error| {
                if lease.check().is_err() {
                    SshError::new("app_locked", "App access changed")
                } else {
                    error
                }
            })?;
        let path = if cmd.is_herdr() {
            with_herdr_install(path.cloned(), crate::local::home_dir(), self.data_dir())
        } else {
            path.cloned()
        };
        if let Some(path) = path {
            command.env("PATH", path);
        }
        #[cfg(test)]
        command.envs(self.env.iter().map(|(name, value)| (name, value)));
        if let Some(home) = crate::local::home_dir() {
            command.current_dir(home);
        }
        Ok(command)
    }
    /// Starts it as an owned process tree, only while the session is open and the lease current.
    fn spawn(
        &self,
        lease: &AccessLease,
        command: &mut tokio::process::Command,
    ) -> Result<(tokio::process::Child, lazysh_account_usage::ProcessTree)> {
        lease
            .with_current(|| {
                // Hold the cancellation read guard until spawn completes, so close and
                // lease revocation cannot pass the authority check before the child starts.
                let cancelled = self.cancel.borrow();
                if *cancelled {
                    return Err(SshError::new("disconnected", "Session closed"));
                }
                lazysh_account_usage::spawn_owned(command).map_err(|error| {
                    SshError::new(
                        "remote_command_failed",
                        format!(
                            "Could not start {}: {error}",
                            command.as_std().get_program().to_string_lossy()
                        ),
                    )
                })
            })
            .map_err(|_| SshError::new("app_locked", "App access changed"))?
    }
    async fn exec(
        &self,
        lease: &AccessLease,
        cmd: &Cmd,
        deadline: Duration,
        limit: usize,
    ) -> Result<Vec<u8>> {
        let output = self.exec_status(lease, cmd, deadline, limit).await?;
        ssh::check_exit(output.status, &output.stderr)?;
        Ok(output.stdout)
    }
    /// Boxed: the read buffers and select loop below would otherwise grow the future of every
    /// caller, and with it every remote caller's, until a debug build overflows a 2 MiB stack (#3022).
    pub(crate) async fn exec_status(
        &self,
        lease: &AccessLease,
        cmd: &Cmd,
        deadline: Duration,
        limit: usize,
    ) -> Result<ssh::ExecOutput> {
        Box::pin(self.collect_status(lease, cmd, &[], deadline, limit)).await
    }
    async fn collect_status(
        &self,
        lease: &AccessLease,
        cmd: &Cmd,
        input: &[u8],
        deadline: Duration,
        limit: usize,
    ) -> Result<ssh::ExecOutput> {
        use std::process::Stdio;
        let mut command = self.command(lease, cmd).await?;
        command
            .stdin(if input.is_empty() {
                Stdio::null()
            } else {
                Stdio::piped()
            })
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let (mut child, _tree) = self.spawn(lease, &mut command)?;
        let (Some(mut stdout), Some(mut stderr)) = (child.stdout.take(), child.stderr.take())
        else {
            return Err(SshError::new(
                "remote_command_failed",
                "Command pipes are unavailable",
            ));
        };
        let stdin = child.stdin.take();
        let send = async move {
            match stdin {
                // Dropped here, which is the end of input the command waits for.
                Some(mut stdin) => {
                    stdin.write_all(input).await?;
                    stdin.shutdown().await
                }
                None => Ok(()),
            }
        };
        let result = ssh::until_closed(lease, self.cancel.clone(), async {
            tokio::time::timeout(deadline, async {
                let receive = async {
                    let (mut bytes, mut error) = (Vec::new(), Vec::new());
                    let (mut out, mut err) = ([0u8; 8192], [0u8; 8192]);
                    let (mut out_open, mut err_open) = (true, true);
                    while out_open || err_open {
                        tokio::select! {
                            read = stdout.read(&mut out), if out_open => match read? {
                                0 => out_open = false,
                                n => bytes.extend_from_slice(&out[..n]),
                            },
                            read = stderr.read(&mut err), if err_open => match read? {
                                0 => err_open = false,
                                n => error.extend_from_slice(&err[..n]),
                            },
                        }
                        ssh::check_output_budget(bytes.len() + error.len(), limit)?;
                    }
                    let status = child.wait().await?;
                    Ok::<_, SshError>(ssh::ExecOutput {
                        status: status.code().map(|code| code as u32),
                        stdout: bytes,
                        stderr: error,
                    })
                };
                let (sent, output) = tokio::join!(send, receive);
                let output = output?;
                // A command that failed may leave input unread; a successful one must have had all of it.
                if output.status == Some(0) {
                    sent?;
                }
                Ok(output)
            })
            .await
            .map_err(|_| SshError::new("timeout", "Local command timed out"))?
        })
        .await;
        if result.is_err() {
            // Kill and reap before returning; the tree guard then ends any descendants.
            let _ = child.kill().await;
        }
        result
    }
    /// The native path `path` names: a local path, or one read through the WSL share, where a
    /// Windows drive path first becomes its Linux path with `wslpath`.
    pub(crate) async fn locate(&self, lease: &AccessLease, path: &str) -> Result<PathBuf> {
        let Some(wsl) = &self.wsl else {
            return local_fs::resolve(path);
        };
        Ok(wsl.fs_path(&self.linux(lease, wsl, path).await?))
    }
    /// The distribution's own spelling of `path`.
    async fn linux(&self, lease: &AccessLease, wsl: &Wsl, path: &str) -> Result<String> {
        Ok(match wsl.locate(path)? {
            Located::Linux(linux) => linux,
            Located::Drive(drive) => {
                let cmd = Cmd::new(&[], &["wslpath", "-u", "-a", &drive]);
                wsl.translated(&self.exec(lease, &cmd, OP_TIMEOUT, 4096 + 1).await?)?
            }
        })
    }
    /// `local_fs::create_new` inside the distribution; the path comes back as a Linux path.
    async fn wsl_create_new(
        &self,
        lease: &AccessLease,
        destination: Destination,
        data: &[u8],
    ) -> Result<String> {
        if data.len() > ssh::UPLOAD_LIMIT {
            return Err(SshError::new(
                "file_too_large",
                "Upload is limited to 10 MiB",
            ));
        }
        let (path, mode) = match (destination, &self.wsl) {
            (Destination::Path(path), Some(wsl)) if !path.ends_with(['/', '\\']) => {
                (self.linux(lease, wsl, &path).await?, "shared")
            }
            (Destination::Path(_), _) => {
                return Err(SshError::new("invalid_path", "Enter a file path"))
            }
            (Destination::Temporary(name), _) => {
                (format!("/tmp/{}", ssh::temporary_name(&name)?), "private")
            }
        };
        let cmd = Cmd::new(&[], &["sh", "-c", WSL_CREATE, "sh", &path, mode]);
        let output =
            Box::pin(self.collect_status(lease, &cmd, data, OP_TIMEOUT, FILE_LIMIT as usize))
                .await?;
        if output.status == Some(17) {
            return Err(SshError::new(
                "file_exists",
                "A file already exists there; uploads never replace files",
            ));
        }
        ssh::check_exit(output.status, &output.stderr)?;
        Ok(path)
    }
    /// A connection to the distribution's loopback, opened by a process inside it.
    async fn wsl_connect(
        &self,
        lease: &AccessLease,
        address: &str,
        port: u16,
        deadline: tokio::time::Instant,
    ) -> Result<Stream> {
        let port = port.to_string();
        let cmd = Cmd::new(&[], &["bash", "-c", WSL_RELAY, "bash", address, &port]);
        ssh::until_closed(lease, self.cancel.clone(), async {
            tokio::time::timeout_at(deadline, async {
                let LocalStream {
                    child,
                    stdin,
                    mut stdout,
                    _tree,
                } = self.spawn_stream(lease, &cmd).await?;
                stdout.read_exact(&mut [0]).await.map_err(|_| {
                    SshError::new(
                        "remote_command_failed",
                        "Could not connect to the port in the WSL distribution",
                    )
                })?;
                Ok(Box::new(Relay {
                    input: Some(stdin),
                    output: stdout,
                    _child: child,
                    _tree,
                }) as Stream)
            })
            .await
            .map_err(|_| SshError::new("timeout", "Connecting to the port timed out"))?
        })
        .await
    }
    /// Refuses a directory a tool could not start in: before Git sees it.
    fn check_dir(&self, dir: &str) -> Result<()> {
        match &self.wsl {
            None => local_fs::resolve(dir).map(drop),
            Some(wsl) => match wsl.locate(dir)? {
                Located::Linux(_) => Ok(()),
                Located::Drive(_) => Err(SshError::new(
                    "invalid_path",
                    "Enter an absolute path such as /home/user",
                )),
            },
        }
    }
    /// A link's target as a path of the session: a Linux path in a distribution, and an error
    /// when the link leaves it.
    fn logical(&self, mut stat: FileStat) -> Result<FileStat> {
        if let (Some(wsl), Some(link)) = (&self.wsl, &stat.link) {
            stat.link = Some(wsl.linux_path(Path::new(link)).ok_or_else(|| {
                SshError::new("invalid_path", "The link points outside this WSL target")
            })?);
        }
        Ok(stat)
    }
    /// A child with piped stdin and stdout that keeps running until `LocalStream::close` or the
    /// stream is dropped. Its stderr is discarded: nothing reads it.
    async fn spawn_stream(&self, lease: &AccessLease, cmd: &Cmd) -> Result<LocalStream> {
        self.spawn_stream_profile(lease, cmd, LocalStreamProfile::Companion)
            .await
    }

    async fn spawn_stream_profile(
        &self,
        lease: &AccessLease,
        cmd: &Cmd,
        profile: LocalStreamProfile,
    ) -> Result<LocalStream> {
        use std::process::Stdio;
        let mut command = self.command(lease, cmd).await?;
        match profile {
            LocalStreamProfile::Companion => {}
            #[cfg(target_os = "linux")]
            LocalStreamProfile::NativeCodex => {
                // The selected project enters only the later, read-only protocol request.
                command.current_dir("/");
                for name in [
                    "TMUX_PANE",
                    "RMUX_PANE",
                    "ZELLIJ_PANE_ID",
                    "HERDR_PANE_ID",
                    "HERDR_TAB_ID",
                    "HERDR_WORKSPACE_ID",
                    "HERDR_ENV",
                    "LAZYSH_TERMINAL",
                ] {
                    command.env_remove(name);
                }
            }
        }
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        let (mut child, tree) = self.spawn(lease, &mut command)?;
        let (Some(stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
            return Err(SshError::new(
                "remote_command_failed",
                "Command pipes are unavailable",
            ));
        };
        Ok(LocalStream {
            child,
            stdin,
            stdout,
            _tree: tree,
        })
    }
    async fn blocking<T: Send + 'static>(
        &self,
        lease: &AccessLease,
        work: impl FnOnce() -> Result<T> + Send + 'static,
    ) -> Result<T> {
        ssh::until_closed(lease, self.cancel.clone(), async {
            tokio::time::timeout(OP_TIMEOUT, tokio::task::spawn_blocking(work))
                .await
                .map_err(|_| SshError::new("timeout", "Local file operation timed out"))?
                .map_err(|_| SshError::new("local_io", "Local file operation stopped"))?
        })
        .await
    }
}

/// The login shell's PATH, probed once with a constant command: a GUI start often
/// lacks the user-level tool directories a terminal has. Windows keeps its PATH.
#[cfg(desktop)]
pub(crate) async fn login_path() -> Option<&'static std::ffi::OsString> {
    #[cfg(unix)]
    {
        static PATH: tokio::sync::OnceCell<Option<std::ffi::OsString>> =
            tokio::sync::OnceCell::const_new();
        PATH.get_or_init(probe_login_path).await.as_ref()
    }
    #[cfg(not(unix))]
    {
        None
    }
}
#[cfg(all(desktop, unix))]
async fn probe_login_path() -> Option<std::ffi::OsString> {
    use std::{os::unix::ffi::OsStringExt, process::Stdio};
    const MARKER: &[u8] = b"__LAZYSH_LOGIN_PATH__";
    let shell = portable_pty::CommandBuilder::new_default_prog().get_shell();
    let mut command = tokio::process::Command::new(shell);
    command
        .args(["-lc", "printf '\\n__LAZYSH_LOGIN_PATH__%s\\n' \"$PATH\""])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    for name in INHERITED {
        command.env_remove(name);
    }
    let (child, _tree) = lazysh_account_usage::spawn_owned(&mut command).ok()?;
    let output = tokio::time::timeout(Duration::from_secs(5), child.wait_with_output())
        .await
        .ok()?
        .ok()?;
    let path = output
        .stdout
        .split(|b| *b == b'\n')
        .rev()
        .find_map(|line| line.strip_prefix(MARKER))?;
    (!path.is_empty() && !path.contains(&0)).then(|| std::ffi::OsString::from_vec(path.to_vec()))
}
/// A command for a long-lived local child with the environment host commands get: the login
/// PATH, the home directory as working directory, and none of the multiplexer variables a
/// lazysh started inside a multiplexer would leak.
#[cfg(desktop)]
pub(crate) async fn local_command(program: &str) -> tokio::process::Command {
    let mut command = tokio::process::Command::new(program);
    for name in INHERITED {
        command.env_remove(name);
    }
    if let Some(path) = login_path().await {
        command.env("PATH", path);
    }
    if let Some(home) = crate::local::home_dir() {
        command.current_dir(home);
    }
    command
}
#[cfg(desktop)]
fn executable(program: &str) -> String {
    if cfg!(windows) {
        format!("{program}.exe")
    } else {
        program.to_owned()
    }
}
#[cfg(desktop)]
fn on_path(path: &std::ffi::OsStr, program: &str) -> bool {
    crate::native_program::on_path(
        cfg!(windows),
        path,
        std::env::var_os("PATHEXT").as_deref(),
        program,
    )
}
/// The PATH Herdr runs with: a Herdr on the PATH always wins; otherwise its owner-checked
/// user install directory is appended, as the remote `with_path` wrapper does, and without one the
/// managed Herdr installed on this Linux device (`data` replaces the platform data directory).
#[cfg(desktop)]
pub(crate) fn with_herdr_install(
    path: Option<std::ffi::OsString>,
    home: Option<std::path::PathBuf>,
    data: Option<std::path::PathBuf>,
) -> Option<std::ffi::OsString> {
    let current = path
        .clone()
        .or_else(|| std::env::var_os("PATH"))
        .unwrap_or_default();
    if on_path(&current, "herdr") {
        return path;
    }
    let managed = || {
        cfg!(target_os = "linux")
            .then(|| crate::companion::local::data_dir(data))
            .flatten()
            .and_then(|data| crate::herdr_path::local_managed_dir(&data))
    };
    let Some(install) = home
        .and_then(|home| crate::herdr_path::local_install_dir(&home))
        .or_else(managed)
    else {
        return path;
    };
    let mut directories = std::env::split_paths(&current).collect::<Vec<_>>();
    directories.push(install);
    std::env::join_paths(directories).ok().or(path)
}
/// The PATH local commands receive: the login shell's where it was probed, else the process's.
#[cfg(desktop)]
pub(crate) async fn local_path() -> std::ffi::OsString {
    match login_path().await {
        Some(path) => path.clone(),
        None => std::env::var_os("PATH").unwrap_or_default(),
    }
}
/// Whether `program` resolves on the PATH local commands receive.
#[cfg(desktop)]
pub(crate) async fn local_program(program: &str) -> bool {
    let path = login_path().await.cloned();
    let path = if program == "herdr" {
        with_herdr_install(path, crate::local::home_dir(), None)
    } else {
        path
    };
    on_path(
        &path
            .or_else(|| std::env::var_os("PATH"))
            .unwrap_or_default(),
        program,
    )
}
/// Whether a device tool is a regular file executable by this process. The result is advisory:
/// the file can change before launch, and execution can still fail for other reasons.
#[cfg(desktop)]
fn device_tool(path: &std::path::Path, cwd: &std::path::Path) -> bool {
    #[cfg(windows)]
    if !path.is_absolute()
        && path.components().any(|c| {
            matches!(
                c,
                std::path::Component::Prefix(_) | std::path::Component::RootDir
            )
        })
    {
        return false;
    }
    let path = if path.is_absolute() {
        path.to_owned()
    } else {
        cwd.join(path)
    };
    if !path.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt;
        let Ok(name) = std::ffi::CString::new(path.as_os_str().as_bytes()) else {
            return false;
        };
        // SAFETY: name is a valid, NUL-terminated path; faccessat only reads it.
        unsafe { libc::faccessat(libc::AT_FDCWD, name.as_ptr(), libc::X_OK, libc::AT_EACCESS) == 0 }
    }
    #[cfg(not(unix))]
    {
        true
    }
}
#[cfg(desktop)]
fn device_tool_on_path(program: &str, path: &std::ffi::OsStr, cwd: &std::path::Path) -> bool {
    let name = executable(program);
    std::env::split_paths(path).any(|directory| device_tool(&directory.join(&name), cwd))
}
/// Whether `lazysh-agent devices` finds an Android SDK `adb` on this device, where it looks:
/// under `ANDROID_HOME` or `ANDROID_SDK_ROOT` when either is set (and nowhere else), else the PATH.
#[cfg(desktop)]
fn adb_resolves(
    sdk: Option<std::ffi::OsString>,
    path: &std::ffi::OsStr,
    cwd: &std::path::Path,
) -> bool {
    match sdk {
        Some(root) => device_tool(
            &std::path::Path::new(&root)
                .join("platform-tools")
                .join(executable("adb")),
            cwd,
        ),
        None => device_tool_on_path("adb", path, cwd),
    }
}
/// Whether this device can show host devices: Android through an SDK `adb`, iOS simulators
/// through `xcrun simctl` on macOS.
#[cfg(desktop)]
pub(crate) async fn local_devices() -> bool {
    let path = local_path().await;
    let Ok(parent_cwd) = std::env::current_dir() else {
        return false;
    };
    let cwd = crate::local::home_dir().map_or(parent_cwd.clone(), |home| parent_cwd.join(home));
    adb_resolves(
        std::env::var_os("ANDROID_HOME").or_else(|| std::env::var_os("ANDROID_SDK_ROOT")),
        &path,
        &cwd,
    ) || (cfg!(target_os = "macos") && device_tool_on_path("xcrun", &path, &cwd))
}

/// Polls until process `pid` is gone; false when it still runs after ten seconds.
#[cfg(all(test, desktop))]
pub(crate) async fn process_gone(pid: u32) -> bool {
    for _ in 0..200 {
        #[cfg(unix)]
        let running = unsafe { libc::kill(pid as i32, 0) } == 0;
        #[cfg(windows)]
        let running = std::process::Command::new("tasklist")
            .args(["/FI", &format!("PID eq {pid}"), "/NH", "/FO", "CSV"])
            .output()
            .is_ok_and(|listed| {
                String::from_utf8_lossy(&listed.stdout).contains(&format!("\"{pid}\""))
            });
        if !running {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    false
}

#[cfg(desktop)]
mod local_fs {
    use super::*;
    use std::{fs, io::Read};

    /// Absolute drive or POSIX paths; relative paths resolve under the home directory.
    pub(super) fn resolve(path: &str) -> Result<PathBuf> {
        let path = std::path::Path::new(path);
        let path = if path.is_absolute() {
            path.to_owned()
        } else {
            crate::local::home_dir()
                .ok_or_else(|| SshError::new("invalid_path", "The home directory is unavailable"))?
                .join(path)
        };
        // UNC and device namespaces stay closed; a WSL target reads its own share through `Wsl`.
        #[cfg(windows)]
        if !matches!(path.components().next(), Some(std::path::Component::Prefix(prefix))
            if matches!(prefix.kind(), std::path::Prefix::Disk(_)))
        {
            return Err(SshError::new(
                "invalid_path",
                "Enter a drive path such as C:\\Users",
            ));
        }
        Ok(path)
    }
    pub(super) fn home() -> Result<String> {
        crate::local::home_dir()
            .and_then(|home| home.into_os_string().into_string().ok())
            .ok_or_else(|| SshError::new("home_unavailable", "The home directory is unavailable"))
            .and_then(ssh::absolute_home)
    }
    pub(super) fn list(path: &Path) -> Result<Vec<FileEntry>> {
        let mut entries = Vec::new();
        let mut name_bytes = 0usize;
        for entry in fs::read_dir(path)? {
            let entry = entry?;
            let name = entry.file_name().to_string_lossy().into_owned();
            name_bytes += name.len();
            ssh::admit_entry(entries.len(), name_bytes)?;
            // Entry metadata does not follow symbolic links, like SFTP directory attributes.
            let (is_dir, size) = entry
                .metadata()
                .map(|metadata| (metadata.is_dir(), metadata.len()))
                .unwrap_or((false, 0));
            entries.push(FileEntry { name, is_dir, size });
        }
        ssh::sort_entries(&mut entries);
        Ok(entries)
    }
    pub(super) fn stat(path: &Path) -> Result<FileStat> {
        let own = fs::symlink_metadata(path)?;
        let (metadata, link) = if own.file_type().is_symlink() {
            let resolved = fs::canonicalize(path)?;
            (
                fs::metadata(path)?,
                Some(resolved.to_string_lossy().into_owned()),
            )
        } else {
            (own, None)
        };
        let kind = if metadata.is_dir() {
            Kind::Directory
        } else if metadata.is_file() {
            Kind::File
        } else {
            Kind::Other
        };
        Ok(FileStat::new(kind, Some(metadata.len()), link))
    }
    /// A regular file and its size; a symbolic link is refused unless `follow_link`.
    pub(super) fn open_regular(path: &Path, follow_link: bool) -> Result<(fs::File, u64)> {
        let metadata = fs::symlink_metadata(path)?;
        if metadata.file_type().is_symlink() {
            if !follow_link {
                return Err(unconfirmed_link());
            }
        } else if !metadata.is_file() {
            return Err(not_regular());
        }
        let mut options = fs::OpenOptions::new();
        options.read(true);
        // Refuse a link swapped in after the check, and never block on a FIFO.
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::custom_flags(
            &mut options,
            if follow_link { 0 } else { libc::O_NOFOLLOW } | libc::O_NONBLOCK,
        );
        #[cfg(windows)]
        std::os::windows::fs::OpenOptionsExt::custom_flags(
            &mut options,
            if follow_link { 0 } else { 0x0020_0000 }, // FILE_FLAG_OPEN_REPARSE_POINT
        );
        let file = options.open(path)?;
        let metadata = file.metadata()?;
        if !metadata.is_file() {
            return Err(not_regular());
        }
        Ok((file, metadata.len()))
    }
    /// A new file that never replaces one. Temporary files are owner-only in the shared
    /// temporary directory; the path comes back with `/` separators, as uploads report it.
    pub(super) fn create_new(destination: Destination, data: &[u8]) -> Result<String> {
        use std::io::Write;
        if data.len() > ssh::UPLOAD_LIMIT {
            return Err(SshError::new(
                "file_too_large",
                "Upload is limited to 10 MiB",
            ));
        }
        let (path, private) = match destination {
            Destination::Path(path) => {
                ssh::bounded(&path)?;
                (resolve(&path)?, false)
            }
            Destination::Temporary(name) => (
                temporary_directory().join(ssh::temporary_name(&name)?),
                true,
            ),
        };
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        if private {
            std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        }
        let mut file = options.open(&path).map_err(|error| {
            if error.kind() == std::io::ErrorKind::AlreadyExists {
                SshError::new(
                    "file_exists",
                    "A file already exists there; uploads never replace files",
                )
            } else {
                error.into()
            }
        })?;
        let path = path
            .into_os_string()
            .into_string()
            .map_err(|_| SshError::new("invalid_path", "The file path is not valid UTF-8"))?;
        // Confirm privacy before any byte reaches a directory other accounts can list.
        if private {
            if let Err(error) = keep_private(&file) {
                drop(file);
                // Nothing was written yet: remove the empty file this upload created exclusively.
                return Err(match fs::remove_file(&path) {
                    Ok(()) => error,
                    Err(_) => SshError::new(
                        "upload_not_private",
                        format!(
                            "{}. An empty new file may remain at {path}.",
                            error.message()
                        ),
                    ),
                });
            }
        }
        file.write_all(data).map_err(|error| {
            SshError::new(
                "upload_failed",
                format!("{error}. A partial new file may remain at {path}."),
            )
        })?;
        Ok(if cfg!(windows) {
            path.replace('\\', "/")
        } else {
            path
        })
    }
    fn temporary_directory() -> PathBuf {
        // `/tmp` as on every remote host; Windows uses the per-user %TEMP%.
        #[cfg(unix)]
        if std::path::Path::new("/tmp").is_dir() {
            return PathBuf::from("/tmp");
        }
        std::env::temp_dir()
    }
    /// Restricts a new file to its owner and verifies it. Windows relies on the per-user %TEMP% ACL.
    #[cfg(unix)]
    pub(super) fn keep_private(file: &fs::File) -> Result<()> {
        keep_private_with(file, |file| {
            use std::os::unix::fs::PermissionsExt;
            let _ = file.set_permissions(fs::Permissions::from_mode(0o600));
        })
    }
    /// `restrict` is how the file is made owner-only; a filesystem that ignores it fails the check.
    #[cfg(unix)]
    pub(super) fn keep_private_with(
        file: &fs::File,
        restrict: impl FnOnce(&fs::File),
    ) -> Result<()> {
        use std::os::unix::fs::PermissionsExt;
        let exposed = || {
            file.metadata()
                .map_or(true, |metadata| metadata.permissions().mode() & 0o077 != 0)
        };
        if exposed() {
            restrict(file);
        }
        if exposed() {
            return Err(SshError::new(
                "upload_not_private",
                "This device could not make the temporary attachment private",
            ));
        }
        Ok(())
    }
    #[cfg(not(unix))]
    pub(super) fn keep_private(_: &fs::File) -> Result<()> {
        Ok(())
    }
    pub(super) fn read(path: &Path, limit: u64) -> Result<Vec<u8>> {
        // Previews have always reported a link as "not a regular file".
        let (file, _) = open_regular(path, false).map_err(|error| {
            if error.kind() == "symlink_unconfirmed" {
                not_regular()
            } else {
                error
            }
        })?;
        let mut bytes = Vec::new();
        file.take(limit + 1).read_to_end(&mut bytes)?;
        Ok(bytes)
    }
}

#[cfg(all(test, desktop))]
#[path = "host_tests.rs"]
pub(crate) mod tests;
