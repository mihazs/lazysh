//! Fixture-only Jump To investigation. No product API, helper installation or IPC.
use super::*;
use crate::tmux_jump::Target;
use std::{
    io::Read,
    os::unix::fs::PermissionsExt,
    process::{Child, Command, Stdio},
};
use tauri::Manager;

const BOUND: Duration = Duration::from_secs(3);
type Probe<T> = std::result::Result<T, String>;

#[path = "tmux_agent_session_fixture.rs"]
mod agent_session;
#[path = "tmux_claude_rewind_fixture.rs"]
mod claude_rewind;
#[path = "tmux_mirrored_prompt_fixture.rs"]
mod mirrored_prompt;
#[path = "tmux_multiline_fixture.rs"]
mod multiline;
#[path = "tmux_pane_identity_fixture.rs"]
mod pane_identity;
#[path = "tmux_pick_fixture.rs"]
mod pick_screen;
#[path = "tmux_retirement_fixture.rs"]
mod retirement;
#[cfg(target_os = "linux")]
#[path = "tmux_shutdown_fixture.rs"]
mod shutdown;
#[path = "tmux_teardown_diagnostics.rs"]
mod teardown;
use retirement::retire_transport;

#[path = "herdr_guard_fixture.rs"]
mod herdr_guard;
#[path = "herdr_pane_input_fixture.rs"]
mod herdr_pane_input;

fn fixture_key() -> russh::keys::PrivateKey {
    russh::keys::PrivateKey::random(&mut rand::rng(), russh::keys::Algorithm::Ed25519).unwrap()
}
fn unlocked_authority() -> (AccessState, AccessLease) {
    let access = AccessState::default();
    access.initialize(true, true, String::new()).unwrap();
    access.authorize(access.generation().unwrap()).unwrap();
    let lease = crate::ssh::test_support::ready_lease(&access);
    (access, lease)
}

struct Process(Child);
impl Drop for Process {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}
// Observe only caller-established owned PIDs; never discover or signal host processes.
async fn retired_process(pid: i32) -> std::result::Result<(), tokio::time::error::Elapsed> {
    timeout(BOUND, async {
        while unsafe { libc::kill(pid, 0) } == 0 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert_eq!(
            std::io::Error::last_os_error().raw_os_error(),
            Some(libc::ESRCH)
        );
    })
    .await
}
struct Fixture {
    dir: tempfile::TempDir,
    daemon: Process,
    handle: Option<Arc<SshHandle>>,
    user_key: zeroize::Zeroizing<String>,
    host: Host,
    tmux: String,
    environment: Vec<(&'static str, String)>,
}
impl Fixture {
    async fn new() -> Self {
        Self::with_herdr(None).await
    }
    async fn with_herdr(herdr: Option<&std::path::Path>) -> Self {
        Self::with_mosh_mode(herdr, false).await
    }
    async fn with_mosh_mode(herdr: Option<&std::path::Path>, mosh: bool) -> Self {
        Self::with_mosh_mode_and_user_install(herdr, mosh, false).await
    }
    async fn with_mosh_mode_and_user_install(
        herdr: Option<&std::path::Path>,
        mosh: bool,
        user_install: bool,
    ) -> Self {
        Self::with_environment(herdr, mosh, user_install, Vec::new()).await
    }
    /// `extra` is added to the environment the owned sshd gives every remote command; a `PATH` entry is put in front.
    async fn with_environment(
        herdr: Option<&std::path::Path>,
        mosh: bool,
        user_install: bool,
        extra: Vec<(&'static str, String)>,
    ) -> Self {
        let dir = if user_install {
            tempfile::tempdir_in("/tmp").unwrap()
        } else {
            tempfile::tempdir().unwrap()
        };
        let tmux = std::env::var("LAZYSH_TEST_TMUX").unwrap_or_else(|_| "tmux".into());
        let tmux_path = std::path::Path::new(&tmux)
            .parent()
            .filter(|path| !path.as_os_str().is_empty())
            .map(|path| format!("{}:/usr/bin:/bin", path.display()))
            .unwrap_or_else(|| "/usr/bin:/bin".into());
        let mut environment = vec![
            ("HOME", dir.path().display().to_string()),
            ("ZDOTDIR", dir.path().display().to_string()),
            ("TMUX_TMPDIR", dir.path().display().to_string()),
            ("PATH", tmux_path),
        ];
        if let Some(binary) = herdr {
            assert!(
                binary.is_absolute(),
                "Herdr fixture binary must be absolute"
            );
            if user_install {
                let local_bin = dir.path().join(".local/bin");
                fs::create_dir_all(&local_bin).unwrap();
                fs::copy(binary, local_bin.join("herdr")).unwrap();
                fs::set_permissions(local_bin.join("herdr"), fs::Permissions::from_mode(0o700))
                    .unwrap();
            } else {
                environment
                    .last_mut()
                    .unwrap()
                    .1
                    .insert_str(0, &format!("{}:", binary.parent().unwrap().display()));
            }
            for (key, child) in [
                ("XDG_CONFIG_HOME", "config-home"),
                ("XDG_CACHE_HOME", "cache-home"),
                ("XDG_STATE_HOME", "state-home"),
                ("XDG_RUNTIME_DIR", "runtime"),
                ("XDG_DATA_HOME", "data-home"),
                ("TMPDIR", "tmp"),
                ("ZELLIJ_SOCKET_DIR", "zellij-sockets"),
            ] {
                let path = dir.path().join(child);
                fs::create_dir(&path).unwrap();
                fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
                environment.push((key, path.display().to_string()));
            }
        }
        if mosh {
            environment.push(("MOSH_SERVER_NETWORK_TMOUT", "20".into()));
        }
        for (key, value) in extra {
            match environment
                .iter_mut()
                .find(|(name, _)| *name == key && key == "PATH")
            {
                Some(path) => path.1.insert_str(0, &format!("{value}:")),
                None => environment.push((key, value)),
            }
        }
        assert!(
            environment.iter().all(|(_, value)| !value
                .chars()
                .any(|c| c.is_whitespace() || c == '"' || c == '\\')),
            "owned sshd fixture paths must be plain configuration tokens"
        );
        let settings = environment
            .iter()
            .map(|(key, value)| format!("{key}={value}"))
            .collect::<Vec<_>>()
            .join(" ");
        let state = AppState::new(dir.path().join("config")).unwrap();
        let host_key = fixture_key();
        let user_key = fixture_key();
        let host_file = dir.path().join("host_key");
        fs::write(
            &host_file,
            host_key.to_openssh(Default::default()).unwrap().as_bytes(),
        )
        .unwrap();
        fs::set_permissions(&host_file, fs::Permissions::from_mode(0o600)).unwrap();
        let authorized = dir.path().join("authorized_keys");
        fs::write(&authorized, user_key.public_key().to_openssh().unwrap()).unwrap();
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        let config = dir.path().join("sshd_config");
        // Use isolated HOME/ZDOTDIR; identity comes from the owned exec frame,
        // never a user prompt, process-list timing or guessed newest client.
        fs::write(&config, format!("ListenAddress 127.0.0.1\nPort {port}\nHostKey {}\nAuthorizedKeysFile {}\nPidFile {}\nPasswordAuthentication no\nKbdInteractiveAuthentication no\nUsePAM no\nStrictModes no\nLogLevel ERROR\nSetEnv {settings}\n", host_file.display(), authorized.display(), dir.path().join("sshd.pid").display())).unwrap();
        let sshd = Command::new("sh")
            .args(["-c", "command -v sshd"])
            .output()
            .unwrap();
        assert!(sshd.status.success());
        let sshd = String::from_utf8(sshd.stdout).unwrap();
        assert!(sshd.trim().starts_with('/'));
        let mut launcher = if mosh {
            // The existing foreground owner now also supervises daemonizing Mosh/tmux
            // inside one private PID namespace, including assertion-failure cleanup.
            let groups = fs::read_to_string("/etc/group").unwrap();
            let mut count = 0;
            let groups = groups
                .lines()
                .map(|row| {
                    if row.starts_with("tty:") {
                        count += 1;
                        let mut fields = row.split(':').map(str::to_owned).collect::<Vec<_>>();
                        fields[2] = unsafe { libc::getgid() }.to_string();
                        fields.join(":")
                    } else {
                        row.to_owned()
                    }
                })
                .collect::<Vec<_>>()
                .join("\n");
            assert_eq!(count, 1);
            let path = dir.path().join("private-groups");
            fs::write(&path, groups + "\n").unwrap();
            let mut launcher = Command::new("bwrap");
            launcher.args([
                "--die-with-parent",
                "--unshare-user",
                "--unshare-pid",
                "--dev-bind",
                "/",
                "/",
                "--proc",
                "/proc",
            ]);
            if user_install {
                // Give the owned fixture a namespace-local trusted /tmp parent.
                launcher
                    .args(["--tmpfs", "/tmp", "--bind"])
                    .arg(dir.path())
                    .arg(dir.path());
            }
            launcher
                .args(["--ro-bind"])
                .arg(path)
                .args(["/etc/group", "--"])
                .arg(sshd.trim());
            launcher
        } else {
            Command::new(sshd.trim())
        };
        let mut daemon = Process(
            launcher
                .args(["-D", "-e", "-f"])
                .arg(config)
                .stdout(Stdio::null())
                .stderr(Stdio::piped())
                .spawn()
                .unwrap(),
        );
        timeout(BOUND, async {
            loop {
                if let Some(status) = daemon.0.try_wait().unwrap() {
                    let mut stderr = String::new();
                    daemon
                        .0
                        .stderr
                        .take()
                        .unwrap()
                        .take(8192)
                        .read_to_string(&mut stderr)
                        .unwrap();
                    panic!("owned sshd exited {status}: {stderr}");
                }
                if tokio::net::TcpStream::connect(("127.0.0.1", port))
                    .await
                    .is_ok()
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        let host = crate::ssh::test_support::owned_host(
            "tmux-probe",
            "Owned tmux fixture",
            port,
            &host_key,
        );
        let handle = Arc::new(
            authenticate(
                &state,
                &host,
                None,
                Some(user_key.to_openssh(Default::default()).unwrap().to_string()),
                None,
            )
            .await
            .unwrap(),
        );
        Self {
            dir,
            daemon,
            handle: Some(handle),
            user_key: zeroize::Zeroizing::new(
                user_key.to_openssh(Default::default()).unwrap().to_string(),
            ),
            host,
            tmux,
            environment,
        }
    }
    fn handle(&self) -> &Arc<SshHandle> {
        self.handle
            .as_ref()
            .expect("fixture connection has been taken")
    }
    async fn fresh_handle(&self, state: &AppState) -> Arc<SshHandle> {
        Arc::new(
            authenticate(
                state,
                &self.host,
                None,
                Some(self.user_key.to_string()),
                None,
            )
            .await
            .unwrap(),
        )
    }
    async fn neutral(&self, state: &AppState, lease: &AccessLease) -> Connected {
        let (channel, initial) =
            open_terminal_for(self.handle(), lease, 80, 24, Some("exec sleep 120".into()))
                .await
                .unwrap();
        spawn_terminal(
            state,
            lease.clone(),
            self.handle().clone(),
            channel,
            initial,
            Channel::new(|_| Ok(())),
        )
        .await
        .unwrap()
    }
    async fn stop_listener(&mut self) {
        self.daemon.0.kill().unwrap();
        self.daemon.0.wait().unwrap();
        assert!(
            tokio::net::TcpStream::connect(("127.0.0.1", self.host.port))
                .await
                .is_err()
        );
    }
    fn prepare_launch(
        &self,
        state: &AppState,
        lease: &AccessLease,
        mux: &str,
    ) -> (
        crate::desktop_launch::LaunchState,
        String,
        crate::desktop_launch::PreparedHost,
    ) {
        let intent = crate::desktop_launch::parse(
            ["lazysh", "--host", &self.host.id, "--mux", mux].map(std::ffi::OsString::from),
            || panic!("remote fixture must not inspect cwd"),
        )
        .unwrap();
        let launch = crate::desktop_launch::LaunchState::new(intent);
        let receipt = launch.read(lease).unwrap().host_receipt.unwrap();
        let prepared = launch.prepare_host(state, &receipt, lease).unwrap();
        (launch, receipt, prepared)
    }
    fn socket(&self) -> PathBuf {
        self.dir.path().join("tmux.sock")
    }
    fn prefix(&self) -> String {
        format!(
            "{} -u -f /dev/null -S {}",
            quote(&self.tmux),
            quote(self.socket().to_str().unwrap())
        )
    }
    fn local_command(&self, args: &[&str]) -> Command {
        let mut command = Command::new(&self.tmux);
        command
            .arg("-u")
            .arg("-f")
            .arg("/dev/null")
            .arg("-S")
            .arg(self.socket())
            .args(args)
            .env_remove("TMUX")
            .env("HOME", self.dir.path())
            .env("ZDOTDIR", self.dir.path())
            .env("SHELL", "/bin/sh")
            .env_remove("ENV")
            .env_remove("BASH_ENV");
        command
    }
    fn local(&self, args: &[&str]) -> String {
        let output = self.local_command(args).output().unwrap();
        assert!(
            output.status.success(),
            "owned tmux: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8(output.stdout).unwrap().trim().to_owned()
    }
    /// Kills the owned server and returns only once its process is gone, so that a following command starts a
    /// replacement instead of reaching the dying server ("server exited unexpectedly").
    fn kill_server(&self) {
        let pid: i32 = self
            .local(&["display-message", "-p", "#{pid}"])
            .parse()
            .unwrap();
        lazysh_common::test_support::killed_server(&mut self.local_command(&["kill-server"]));
        let started = std::time::Instant::now();
        while unsafe { libc::kill(pid, 0) } == 0 {
            assert!(
                started.elapsed() < BOUND,
                "owned tmux server {pid} did not exit after kill-server"
            );
            std::thread::sleep(Duration::from_millis(10));
        }
    }
    async fn display(&self, session: &str) -> Display {
        self.display_with_prefix(session, "").await
    }
    async fn display_with_prefix(&self, session: &str, prefix: &str) -> Display {
        let marker = format!("LAZYSH_ATTACH_{}", uuid::Uuid::new_v4().simple());
        let attach = format!("{} attach-session -t {}", self.prefix(), quote(session));
        let command = format!(
            "{prefix}{}",
            crate::tmux_jump::startup_command(&attach, &marker, false)
        );
        let (mut channel, mut bytes) = open_terminal(self.handle(), 80, 24, Some(command))
            .await
            .unwrap();
        // The terminal can emit output before the nonce frame; use the same bounded,
        // exact-marker and PID/TTY validation as the product attachment.
        let started = std::time::Instant::now();
        let Some(frame) = crate::tmux_jump::handshake(
            &mut channel,
            &mut bytes,
            &marker,
            crate::tmux_jump::HandshakeOutput::Terminal,
        )
        .await
        else {
            // The handshake ends on its deadline, on a closed channel or on 64 KiB without the frame; show which.
            panic!(
                "owned attach identity frame missing or invalid after {:?} for {session}; received {} bytes: {:?}",
                started.elapsed(),
                bytes.len(),
                String::from_utf8_lossy(&bytes[..bytes.len().min(2048)])
            );
        };
        assert!(
            frame.tty.len() < 128,
            "owned attach TTY exceeds fixture bound"
        );
        let identity = Identity {
            pid: frame.pid,
            tty: frame.tty,
            live: Arc::new(std::sync::atomic::AtomicBool::new(true)),
        };
        Display { channel, identity }
    }
    async fn control(&self, session: &str) -> Control {
        let mut channel = self.handle().channel_open_session().await.unwrap();
        channel
            .exec(
                true,
                format!(
                    "{} -C attach-session -f no-output,ignore-size -t {}",
                    self.prefix(),
                    quote(session)
                ),
            )
            .await
            .unwrap();
        let initial = request_ok(&mut channel).await.unwrap();
        let mut control = Control {
            channel,
            bytes: initial,
            dead: false,
            jumps_sent: 0,
        };
        control.block().await.expect("initial control attachment");
        control
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = Command::new(&self.tmux)
            .arg("-S")
            .arg(self.socket())
            .arg("kill-server")
            .output();
        let _ = self.daemon.0.kill();
    }
}
#[derive(Clone, Debug)]
struct Identity {
    pid: u32,
    tty: String,
    live: Arc<std::sync::atomic::AtomicBool>,
}
struct Display {
    channel: OwnedChannel,
    identity: Identity,
}
impl Display {
    async fn close(&mut self) {
        self.identity
            .live
            .store(false, std::sync::atomic::Ordering::SeqCst);
        let _ = self.channel.eof().await;
        let _ = self.channel.close().await;
    }
}
struct Control {
    channel: russh::Channel<client::Msg>,
    bytes: Vec<u8>,
    dead: bool,
    jumps_sent: usize,
}
impl Control {
    async fn line(&mut self) -> Probe<String> {
        if self.dead {
            return Err("control closed".into());
        }
        loop {
            if let Some(end) = self.bytes.iter().position(|b| *b == b'\n') {
                let line = self.bytes.drain(..=end).collect::<Vec<_>>();
                return String::from_utf8(line[..line.len() - 1].to_vec())
                    .map_err(|_| "invalid control UTF8".into());
            }
            if self.bytes.len() > 64 * 1024 {
                self.dead = true;
                return Err("control frame exceeded bound".into());
            }
            match timeout(BOUND, self.channel.wait()).await {
                Ok(Some(ChannelMsg::Data { data })) => self.bytes.extend_from_slice(&data),
                Ok(Some(ChannelMsg::Eof | ChannelMsg::Close)) | Ok(None) => {
                    self.dead = true;
                    return Err("control closed".into());
                }
                Err(_) => {
                    self.dead = true;
                    return Err("control timeout".into());
                }
                _ => {}
            }
        }
    }
    async fn block(&mut self) -> Probe<Vec<String>> {
        let begin = loop {
            let line = self.line().await?;
            if let Some(rest) = line.strip_prefix("%begin ") {
                break rest.to_owned();
            }
            if line.starts_with("%exit") {
                self.dead = true;
                return Err("control exited".into());
            }
        };
        let mut lines = Vec::new();
        let mut size = 0;
        loop {
            let line = self.line().await?;
            if line == format!("%end {begin}") {
                return Ok(lines);
            }
            if line == format!("%error {begin}") {
                return Err(format!("tmux error: {}", lines.join(" | ")));
            }
            size += line.len();
            if size > 64 * 1024 {
                self.dead = true;
                return Err("control response exceeded bound".into());
            }
            lines.push(line);
        }
    }
    async fn request(&mut self, command: String) -> Probe<Vec<String>> {
        if self.dead {
            return Err("control closed".into());
        }
        self.channel
            .data(format!("{command}\n").as_bytes())
            .await
            .map_err(|e| e.to_string())?;
        self.block().await
    }
    async fn find_position(&mut self, client: &Identity) -> Probe<Option<(String, String)>> {
        let rows = self
            .request(
                "list-clients -F '#{client_pid}|#{client_tty}|#{session_id}|#{window_id}'".into(),
            )
            .await?;
        let pid = client.pid.to_string();
        let mut found = None;
        for line in rows {
            let f = line.split('|').collect::<Vec<_>>();
            if f.len() != 4 {
                return Err("malformed client inventory".into());
            }
            if f[0] == pid && f[1] == client.tty {
                if found.is_some() {
                    return Err("ambiguous display identity".into());
                }
                found = Some((f[2].to_owned(), f[3].to_owned()));
            }
        }
        Ok(found)
    }
    async fn position(&mut self, client: &Identity) -> Probe<(String, String)> {
        self.find_position(client)
            .await?
            .ok_or("display identity absent".into())
    }
    async fn wait_display(&mut self, client: &Identity, present: bool) -> Probe<()> {
        // Readiness is exact PID+TTY registration, not an age/name heuristic.
        // This performs no mutation and has one absolute three-second bound.
        timeout(BOUND, async {
            loop {
                let found = self.find_position(client).await?.is_some();
                if self.dead {
                    return Err("control closed during registration".into());
                }
                if found == present {
                    return Ok(());
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .map_err(|_| "exact display registration timed out".to_owned())?
    }
    async fn jump(&mut self, client: &Identity, session: &str, window: &str) -> Probe<()> {
        if !client.live.load(std::sync::atomic::Ordering::SeqCst) {
            return Err("local display ownership revoked".into());
        }
        assert!(session.starts_with('$') && session[1..].bytes().all(|b| b.is_ascii_digit()));
        assert!(window.starts_with('@') && window[1..].bytes().all(|b| b.is_ascii_digit()));
        let marker = format!("LAZYSH_JUMP_{}", uuid::Uuid::new_v4().simple());
        let guard = crate::tmux_jump::Identity {
            pid: client.pid,
            tty: client.tty.clone(),
        }
        .guard();
        // -F is a synchronous format test: no shell job/yield between validation
        // and the inserted switch. All data here is validated PID/TTY/$ID/@ID.
        let command=format!("if-shell -F {} {{ switch-client -E -c {} -t {}; display-message -p {} }} {{ display-message -p {} }}",quote(&guard),quote(&client.tty),quote(&format!("{session}:{window}")),quote(&format!("{marker}:ok")),quote(&format!("{marker}:gone")));
        if self.dead {
            return Err("control closed".into());
        }
        self.jumps_sent += 1;
        self.channel
            .data(format!("{command}\n").as_bytes())
            .await
            .map_err(|e| e.to_string())?;
        for _ in 0..8 {
            let rows = self.block().await?;
            if rows.iter().any(|v| v == &format!("{marker}:ok")) {
                return Ok(());
            }
            if rows.iter().any(|v| v == &format!("{marker}:gone")) {
                return Err("display identity absent".into());
            }
        }
        Err("navigation completion absent".into())
    }
    async fn close(&mut self) {
        let _ = self.channel.close().await;
        self.dead = true;
    }
    async fn ended(&mut self) {
        let result = self.block().await;
        assert!(result.is_err());
        assert!(self.dead);
    }
}

async fn jump_probe() {
    let f = Fixture::new().await;
    let alpha = f.local(&[
        "new-session",
        "-d",
        "-s",
        "alpha",
        "-P",
        "-F",
        "#{session_id}:#{window_id}",
    ]);
    let beta = f.local(&[
        "new-session",
        "-d",
        "-s",
        "beta",
        "-P",
        "-F",
        "#{session_id}:#{window_id}",
    ]);
    let (a, aw) = alpha.split_once(':').unwrap();
    let (b, bw) = beta.split_once(':').unwrap();
    let mut display = f.display(a).await;
    let mut control = f.control(a).await;
    control.wait_display(&display.identity, true).await.unwrap();
    assert_eq!(
        control.position(&display.identity).await.unwrap(),
        (a.into(), aw.into())
    );
    let process = Command::new("ps")
        .args(["-p", &display.identity.pid.to_string(), "-o", "comm="])
        .output()
        .unwrap();
    assert!(process.status.success());
    assert!(
        String::from_utf8_lossy(&process.stdout).contains("tmux"),
        "exec must preserve shell PID as the real tmux client"
    );
    control.jump(&display.identity, b, bw).await.unwrap();
    assert_eq!(
        control.position(&display.identity).await.unwrap(),
        (b.into(), bw.into())
    );

    // A name replacement must never retarget a snapshot's numeric identity.
    f.local(&["rename-session", "-t", b, "renamed-beta"]);
    let replacement = f.local(&[
        "new-session",
        "-d",
        "-s",
        "beta",
        "-P",
        "-F",
        "#{session_id}:#{window_id}",
    ]);
    assert_ne!(replacement, beta);
    control.jump(&display.identity, b, bw).await.unwrap();
    assert_eq!(control.position(&display.identity).await.unwrap().0, b);

    // Delete/recreate the same window index: reject the old @ID explicitly.
    let old = f.local(&[
        "new-window",
        "-d",
        "-t",
        b,
        "-n",
        "replace",
        "-P",
        "-F",
        "#{window_id}",
    ]);
    let index = f.local(&["display-message", "-p", "-t", &old, "#{window_index}"]);
    f.local(&["kill-window", "-t", &old]);
    let fresh = f.local(&[
        "new-window",
        "-d",
        "-t",
        &format!("{b}:{index}"),
        "-n",
        "replace",
        "-P",
        "-F",
        "#{window_id}",
    ]);
    assert_ne!(old, fresh);
    assert!(control.jump(&display.identity, b, &old).await.is_err());
    assert_eq!(control.position(&display.identity).await.unwrap().1, bw);

    let stale = f.local(&[
        "new-session",
        "-d",
        "-s",
        "gone",
        "-P",
        "-F",
        "#{session_id}",
    ]);
    f.local(&["kill-session", "-t", &stale]);
    let fresh_session = f.local(&[
        "new-session",
        "-d",
        "-s",
        "gone",
        "-P",
        "-F",
        "#{session_id}:#{window_id}",
    ]);
    assert!(!fresh_session.starts_with(&format!("{stale}:")));
    assert!(control
        .jump(
            &display.identity,
            &stale,
            fresh_session.split_once(':').unwrap().1
        )
        .await
        .is_err());
    assert_eq!(control.position(&display.identity).await.unwrap().0, b);

    // A detached display's binding must not operate on a new SSH display.
    let old_identity = display.identity.clone();
    old_identity
        .live
        .store(false, std::sync::atomic::Ordering::SeqCst);
    let sent = control.jumps_sent;
    assert!(control.jump(&old_identity, a, aw).await.is_err());
    assert_eq!(
        control.jumps_sent, sent,
        "local cancellation must reject BEFORE wire dispatch"
    );
    assert!(
        control.position(&old_identity).await.is_ok(),
        "local cancellation is independent of remote client exit"
    );
    display.close().await;
    control.wait_display(&old_identity, false).await.unwrap();
    let mut next = f.display(a).await;
    control.wait_display(&next.identity, true).await.unwrap();
    assert_ne!(old_identity.pid, next.identity.pid);
    assert!(control.jump(&old_identity, b, bw).await.is_err());
    let stale_remote = Identity {
        pid: old_identity.pid,
        tty: next.identity.tty.clone(),
        live: Arc::new(std::sync::atomic::AtomicBool::new(true)),
    };
    assert!(
        control.jump(&stale_remote, b, bw).await.is_err(),
        "server-side guard must reject old PID even with replacement client's exact TTY"
    );
    assert_eq!(control.position(&next.identity).await.unwrap().0, a);
    control.jump(&next.identity, b, bw).await.unwrap();
    assert_eq!(control.position(&next.identity).await.unwrap().0, b);

    control.close().await;
    let closed_sent = control.jumps_sent;
    assert!(control.jump(&next.identity, a, aw).await.is_err());
    assert_eq!(
        control.jumps_sent, closed_sent,
        "retired control cannot dispatch"
    );
    assert_eq!(
        f.local(&["display-message", "-p", "-t", b, "#{window_id}"]),
        bw
    );
    let mut pinned = f.control(a).await;
    assert!(pinned.position(&next.identity).await.is_ok());
    f.kill_server();
    pinned.ended().await;
    let reused = f.local(&[
        "new-session",
        "-d",
        "-s",
        "alpha",
        "-P",
        "-F",
        "#{session_id}:#{window_id}",
    ]);
    assert_eq!(
        reused, alpha,
        "server restart should reuse numeric IDs in this fixture"
    );
    assert!(
        next.identity.live.load(std::sync::atomic::Ordering::SeqCst),
        "exercise server revocation independently of local display cancellation"
    );
    let retired_sent = pinned.jumps_sent;
    assert!(pinned.jump(&next.identity, a, aw).await.is_err());
    assert_eq!(
        pinned.jumps_sent, retired_sent,
        "dead retained peer must never reopen against replacement IDs"
    );
    assert_eq!(f.local(&["list-clients", "-F", "#{client_pid}"]), "");
    next.close().await;
    eprintln!("tmux prototype: exec PID+TTY verified; exact session/window selection; name/index replacement rejected; detached display guard rejected; control closure and restart/ID reuse fail closed");
}

#[tokio::test]
#[ignore = "requires owned local OpenSSH sshd and tmux 3.4+"]
async fn real_tmux_display_accepts_output_before_owned_identity() {
    let fixture = Fixture::new().await;
    let session = fixture.local(&[
        "new-session",
        "-d",
        "-s",
        "owned",
        "-P",
        "-F",
        "#{session_id}",
    ]);
    let mut display = fixture
        .display_with_prefix("owned", "printf 'owned banner\\n'; ")
        .await;
    let mut control = fixture.control("owned").await;
    control.wait_display(&display.identity, true).await.unwrap();
    assert_eq!(
        control.position(&display.identity).await.unwrap().0,
        session
    );
    control.close().await;
    display.close().await;
    fixture.kill_server();
}

/// tmux up to 3.7c copies a NULL `client_tty` and the whole server dies with SIGSEGV when `#{L:}` walks a client that has
/// connected but not yet sent its terminal name (#2321). A socket connection that sends nothing is such a client; the
/// guards must still tell the original display from every other client and leave the server standing.
#[test]
#[ignore = "requires tmux 3.4 to 3.7c (LAZYSH_TEST_TMUX); a connected client that has not identified itself"]
fn real_tmux_jump_guards_skip_a_client_that_has_not_identified_itself() {
    use crate::tmux_jump::{chat::input_guard, Identity};
    use portable_pty::{native_pty_system, CommandBuilder, PtySize};
    let dir = tempfile::tempdir().unwrap();
    let socket = dir.path().join("tmux.sock");
    let tmux = std::env::var("LAZYSH_TEST_TMUX").unwrap_or_else(|_| "tmux".into());
    let command = || {
        let mut command = Command::new(&tmux);
        command
            .args(["-u", "-f", "/dev/null", "-S"])
            .arg(&socket)
            .env_remove("TMUX")
            .env("HOME", dir.path())
            .env("SHELL", "/bin/sh");
        command
    };
    let run = |args: &[&str]| {
        let output = command().args(args).output().unwrap();
        let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
        assert!(output.status.success(), "tmux {args:?} failed: {stderr}");
        String::from_utf8(output.stdout)
            .unwrap()
            .trim_end()
            .to_owned()
    };
    fn until(what: &str, mut done: impl FnMut() -> bool) {
        for _ in 0..200 {
            if done() {
                return;
            }
            std::thread::sleep(Duration::from_millis(25));
        }
        panic!("timed out waiting for {what}");
    }
    run(&["new-session", "-d", "-s", "owned", "sleep 300"]);
    let ids = run(&[
        "display-message",
        "-p",
        "-t",
        "owned",
        "#{session_id}|#{window_id}|#{pane_id}",
    ]);
    let [session, window, pane] = ids.split('|').collect::<Vec<_>>()[..] else {
        panic!("unexpected ids {ids}");
    };
    // The original display: a real `tmux attach-session` in its own PTY, whose PID and terminal are its identity.
    let pty = native_pty_system()
        .openpty(PtySize {
            rows: 24,
            cols: 80,
            pixel_width: 0,
            pixel_height: 0,
        })
        .unwrap();
    let mut attach = CommandBuilder::new(&tmux);
    attach.args(["-u", "-f", "/dev/null", "-S"]);
    attach.arg(&socket);
    attach.args(["attach-session", "-t", "owned"]);
    attach.env_remove("TMUX");
    attach.env("HOME", dir.path());
    attach.env("SHELL", "/bin/sh");
    // A runner without TERM makes the client exit with "missing or unsuitable terminal".
    attach.env("TERM", "xterm-256color");
    let mut display = pty.slave.spawn_command(attach).unwrap();
    drop(pty.slave);
    let mut screen = pty.master.try_clone_reader().unwrap();
    std::thread::spawn(move || std::io::copy(&mut screen, &mut std::io::sink()));
    let pid = display.process_id().unwrap();
    let tty = pty.master.tty_name().unwrap();
    until("the display to attach", || {
        let exit = display.try_wait().unwrap();
        assert!(
            exit.is_none(),
            "the display exited before it attached: {exit:?}"
        );
        run(&["list-clients", "-F", "#{client_pid}"])
            .lines()
            .any(|row| row == pid.to_string())
    });
    let identity = Identity::from_pty(pid, &tty).unwrap();
    // Connected, silent and kept open for the rest of the probe; `L:` counts it with the display and this command's client.
    let _unidentified = std::os::unix::net::UnixStream::connect(&socket).unwrap();
    until(
        "the server to walk the silent client (tmux 3.8 no longer does)",
        || run(&["display-message", "-p", "#{L:x}"]) == "xxx",
    );
    assert_eq!(run(&["display-message", "-p", &identity.guard()]), "1");
    assert_eq!(
        run(&["display-message", "-p", &identity.admission()]),
        "1\t1"
    );
    assert_eq!(
        run(&[
            "display-message",
            "-p",
            &input_guard(&identity, session, window, pane, false, None, None, None)
        ]),
        "1"
    );
    // Still a guard: another PID or another terminal is not the original display.
    for other in [
        Identity::from_pty(pid + 1, &tty),
        Identity::from_pty(pid, std::path::Path::new("/dev/pts/999999")),
    ] {
        let other = other.unwrap();
        assert_eq!(run(&["display-message", "-p", &other.guard()]), "0");
        assert_eq!(
            run(&[
                "display-message",
                "-p",
                &input_guard(&other, session, window, pane, false, None, None, None)
            ]),
            "0"
        );
    }
    assert!(run(&["list-sessions", "-F", "#{session_name}"])
        .lines()
        .any(|name| name == "owned"));
    display.kill().ok();
    run(&["kill-server"]);
}

#[tokio::test]
#[ignore = "requires owned local OpenSSH sshd and tmux 3.4+; fixture-only prototype"]
async fn real_tmux_jump_identity_guard_and_replacement() {
    timeout(Duration::from_secs(30), jump_probe())
        .await
        .expect("bounded owned SSH/tmux experiment");
}

#[tokio::test]
#[ignore = "requires owned local OpenSSH sshd and tmux 3.4+; product actor acceptance"]
async fn real_tmux_jump_product_actor_labels_and_leases() {
    timeout(Duration::from_secs(30), product_actor_probe())
        .await
        .expect("bounded product actor fixture");
}
/// An owned terminal attached to the tmux session `alpha` after running `banner`, with its verified identity.
async fn attach_alpha(
    f: &Fixture,
    banner: &str,
) -> (OwnedChannel, Vec<u8>, crate::tmux_jump::Identity, String) {
    let marker = format!("LAZYSH_ATTACH_{}", uuid::Uuid::new_v4().simple());
    let command = crate::tmux_jump::attach_with_prefix("alpha", &marker, &f.prefix());
    let (mut channel, mut initial) =
        open_terminal(f.handle(), 80, 24, Some(format!("{banner}{command}")))
            .await
            .unwrap();
    let identity = crate::tmux_jump::handshake(
        &mut channel,
        &mut initial,
        &marker,
        crate::tmux_jump::HandshakeOutput::Terminal,
    )
    .await
    .unwrap();
    (channel, initial, identity, marker)
}
async fn product_actor_probe() {
    let f = Fixture::new().await;
    let a = f.local(&[
        "new-session",
        "-d",
        "-s",
        "alpha",
        "-P",
        "-F",
        "#{session_id}",
    ]);
    let hostile = "a|b #{session_name} \\ ; ' $ %end 1 2 3 界";
    let b = f.local(&[
        "new-session",
        "-d",
        "-s",
        &hostile.replace("#", "##"),
        "-P",
        "-F",
        "#{session_id}:#{window_id}",
    ]);
    let (bid, bwid) = b.split_once(':').unwrap();
    let long_name = "a".repeat(201);
    let long_id = f.local(&[
        "new-session",
        "-d",
        "-s",
        &long_name,
        "-P",
        "-F",
        "#{session_id}",
    ]);
    assert_eq!(
        f.local(&[
            "display-message",
            "-p",
            "-t",
            &a,
            "#{m/r:[[:cntrl:]],work\tbuild}"
        ]),
        "1"
    );
    assert_eq!(
        f.local(&[
            "display-message",
            "-p",
            "-t",
            &a,
            "#{s/#{l:[[:cntrl:]]}/?/:#{l:work\tbuild}}"
        ]),
        "work?build"
    );
    let expected_name = f.local(&["display-message", "-p", "-t", bid, "#{session_name}"]);
    assert!(expected_name.contains("a|b #{session_name}"));
    let window_name = "next|\\tab; '#{pane_id}'";
    f.local(&["rename-window", "-t", bwid, &window_name.replace("#", "##")]);
    let expected_window = f.local(&["display-message", "-p", "-t", bwid, "#{window_name}"]);
    let (channel, initial, identity, marker) =
        attach_alpha(&f, "printf 'owned startup banner\\r\\n'; ").await;
    assert!(String::from_utf8_lossy(&initial).contains("owned startup banner"));
    assert!(!String::from_utf8_lossy(&initial).contains(&marker));
    let (access, lease) = unlocked_authority();
    let control = crate::tmux_jump::prepare_command(
        f.handle(),
        identity.clone(),
        format!(
            "{} -C attach-session -f no-output,ignore-size -t {}",
            f.prefix(),
            quote(&a)
        ),
        &lease,
        crate::tmux_server::Binary::Tmux,
    )
    .await
    .unwrap();
    let (focus, mut changes) = mpsc::unbounded_channel();
    let control = control.with_focus_changes(move || {
        let _ = focus.send(());
    });
    let (cancel, mut cancellation) = watch::channel(false);
    let (binding, queued) = crate::tmux_jump::start_with_revoked_queue_fixture(
        control,
        cancellation.clone(),
        lease.clone(),
    );
    assert!(queued.await.is_err());
    access.authorize(access.generation().unwrap()).unwrap();
    let lease = crate::ssh::test_support::ready_lease(&access);
    let snapshot = binding.call(&lease, &mut cancellation, None).await.unwrap();
    let json = serde_json::to_value(snapshot).unwrap();
    let target = json["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["id"] == bid)
        .unwrap();
    assert_eq!(target["name"], expected_name);
    assert_eq!(target["restoreName"], expected_name);
    let oversized = json["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["id"] == long_id)
        .unwrap();
    assert_eq!(oversized["name"], long_name);
    assert!(oversized["restoreName"].is_null());
    assert_eq!(target["windows"][0]["name"], expected_window);
    while changes.try_recv().is_ok() {}
    let selected = f.local(&[
        "new-window",
        "-t",
        &a,
        "-n",
        "window-notification",
        "-P",
        "-F",
        "#{window_id}",
    ]);
    assert_eq!(
        timeout(BOUND, changes.recv()).await.unwrap(),
        Some(()),
        "the idle control actor did not invalidate the display observation"
    );
    let notified =
        serde_json::to_value(binding.call(&lease, &mut cancellation, None).await.unwrap()).unwrap();
    assert_eq!(notified["current"]["windowId"], selected);
    let generation = json["generation"].as_str().unwrap().to_owned();
    // The completed snapshot leaves no outstanding I/O. An idle actor may
    // survive locking; the separate partial-response case below must retire.
    access.lock().unwrap();
    assert!(binding
        .call(
            &lease,
            &mut cancellation,
            Some(Target::new(
                generation.clone(),
                bid.into(),
                bwid.into(),
                None
            ))
        )
        .await
        .is_err());
    access.authorize(access.generation().unwrap()).unwrap();
    let fresh = crate::ssh::test_support::ready_lease(&access);
    let moved = binding
        .call(
            &fresh,
            &mut cancellation,
            Some(Target::new(generation, bid.into(), bwid.into(), None)),
        )
        .await
        .unwrap();
    let moved = serde_json::to_value(moved).unwrap();
    assert_eq!(moved["current"]["sessionId"], bid);
    assert_eq!(moved["current"]["windowId"], bwid);
    cancel.send_replace(true);
    assert!(binding.call(&fresh, &mut cancellation, None).await.is_err());
    timeout(BOUND, binding.retired()).await.unwrap();
    timeout(BOUND, async {
        while f
            .local(&["list-clients", "-F", "#{client_control_mode}"])
            .lines()
            .any(|line| line == "1")
        {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("retired actor must close its remote control client while SSH stays connected");

    let retained = crate::tmux_jump::prepare_command(
        f.handle(),
        identity.clone(),
        format!(
            "{} -C attach-session -f no-output,ignore-size -t {}",
            f.prefix(),
            quote(&a)
        ),
        &fresh,
        crate::tmux_server::Binary::Tmux,
    )
    .await
    .unwrap();
    let (_epoch_cancel, mut epoch_cancel) = watch::channel(false);
    let retained = crate::tmux_jump::start(retained, epoch_cancel.clone());
    let prior = serde_json::to_value(
        retained
            .call(&fresh, &mut epoch_cancel, None)
            .await
            .unwrap(),
    )
    .unwrap();
    f.kill_server();
    timeout(BOUND, retained.retired()).await.unwrap();
    let reused = f.local(&[
        "new-session",
        "-d",
        "-s",
        "alpha",
        "-P",
        "-F",
        "#{session_id}",
    ]);
    assert_eq!(
        reused, a,
        "fixture must reuse session identity on server replacement"
    );
    assert!(retained
        .call(
            &fresh,
            &mut epoch_cancel,
            Some(Target::new(
                prior["generation"].as_str().unwrap().into(),
                reused,
                "@0".into(),
                None
            ))
        )
        .await
        .is_err());
    assert_eq!(f.local(&["list-clients", "-F", "#{client_pid}"]), "");

    // A partial command response must never be reused after a lease is
    // revoked. The owned remote fixture marks that it sent the prefix;
    // there is no arbitrary sleep or mutation retry to arrange the race.
    let phase = f.dir.path().join("partial-control-ready");
    let command=format!("IFS= read -r request; printf '%s\\n' '%begin 1 2 3'; printf partial; printf ready > {}; IFS= read -r next",quote(phase.to_str().unwrap()));
    let mut stub = f.handle().channel_open_session().await.unwrap();
    stub.exec(true, command).await.unwrap();
    request_ok(&mut stub).await.unwrap();
    let (_stub_cancel, mut stub_cancellation) = watch::channel(false);
    let partial = crate::tmux_jump::start(
        crate::tmux_jump::fixture_control(stub, identity),
        stub_cancellation.clone(),
    );
    let caller = partial.clone();
    let old = fresh.clone();
    let pending =
        tokio::spawn(async move { caller.call(&old, &mut stub_cancellation, None).await });
    timeout(BOUND, async {
        while !phase.exists() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .unwrap();
    access.lock().unwrap();
    assert!(pending.await.unwrap().is_err());
    timeout(BOUND, partial.retired()).await.unwrap();
    access.authorize(access.generation().unwrap()).unwrap();
    let fresh = crate::ssh::test_support::ready_lease(&access);
    let (_live, mut live) = watch::channel(false);
    assert!(partial.call(&fresh, &mut live, None).await.is_err());
    let _ = channel.eof().await;
    let _ = channel.close().await;
}

#[tokio::test]
#[ignore = "requires owned local OpenSSH sshd and tmux 3.4+; in-pane clipboard copy acceptance"]
async fn real_tmux_jump_bound_control_keeps_in_pane_clipboard_copies() {
    timeout(Duration::from_secs(30), clipboard_probe())
        .await
        .expect("bounded clipboard fixture");
}
/// `load-buffer -w` in the pane reaches the attached terminal as one OSC 52, whichever client was used last (#5526).
async fn clipboard_probe() {
    let f = Fixture::new().await;
    // Each line the pane reads is copied as Codex copies inside tmux.
    let copier = format!(
        "while read -r line; do printf %s \"$line\" | {} load-buffer -w -; done",
        f.prefix()
    );
    let alpha = f.local(&[
        "new-session",
        "-d",
        "-s",
        "alpha",
        "-P",
        "-F",
        "#{session_id}",
        &copier,
    ]);
    let (mut channel, mut output, identity, _) = attach_alpha(&f, "").await;
    let (_access, lease) = unlocked_authority();
    // Attached after the terminal, so this is now the newest client.
    let control = crate::tmux_jump::prepare_command(
        f.handle(),
        identity,
        format!(
            "{} -C attach-session -f no-output,ignore-size -t {}",
            f.prefix(),
            quote(&alpha)
        ),
        &lease,
        crate::tmux_server::Binary::Tmux,
    )
    .await
    .unwrap();
    let (_cancel, mut cancellation) = watch::channel(false);
    let binding = crate::tmux_jump::start(control, cancellation.clone());

    // Without a key from the terminal: the input arrives as the Agent view sends it, beside the terminal.
    f.local(&["send-keys", "-t", "alpha", "before-any-key", "Enter"]);
    read_copy(&mut channel, &mut output, "before-any-key").await;
    // The visible terminal was used last.
    channel.data(&b"after-terminal-key\r"[..]).await.unwrap();
    read_copy(&mut channel, &mut output, "after-terminal-key").await;
    // The control client was used last.
    binding.call(&lease, &mut cancellation, None).await.unwrap();
    f.local(&["send-keys", "-t", "alpha", "after-control-command", "Enter"]);
    read_copy(&mut channel, &mut output, "after-control-command").await;

    while let Ok(Some(message)) = timeout(Duration::from_millis(500), channel.wait()).await {
        if let ChannelMsg::Data { data } = message {
            output.extend_from_slice(&data);
        }
    }
    assert_eq!(
        count(&output, b"\x1b]52;"),
        3,
        "one clipboard write per copy"
    );
    for copied in [
        "before-any-key",
        "after-terminal-key",
        "after-control-command",
    ] {
        assert_eq!(count(&output, &clipboard_end(copied)), 1, "{copied}");
    }
}
fn clipboard_end(copied: &str) -> Vec<u8> {
    use base64::Engine;
    format!(
        ";{}\x07",
        base64::engine::general_purpose::STANDARD.encode(copied)
    )
    .into_bytes()
}
fn count(bytes: &[u8], needle: &[u8]) -> usize {
    bytes.windows(needle.len()).filter(|w| *w == needle).count()
}
async fn read_copy(channel: &mut OwnedChannel, output: &mut Vec<u8>, copied: &str) {
    let end = clipboard_end(copied);
    timeout(BOUND, async {
        while count(output, &end) == 0 {
            if let ChannelMsg::Data { data } = channel.wait().await.expect("terminal stays open") {
                output.extend_from_slice(&data);
            }
        }
    })
    .await
    .unwrap_or_else(|_| panic!("the copy {copied:?} never reached the terminal"));
}

#[tokio::test]
#[ignore = "requires owned local OpenSSH sshd and tmux 3.4+; pane-level Jump To acceptance"]
async fn real_tmux_jump_pane_exact_target() {
    timeout(Duration::from_secs(30), pane_target_probe())
        .await
        .expect("bounded pane Jump To fixture");
}
/// The product commands against a real tmux server: the tree lists every pane, and choosing a pane
/// moves the displayed client to that exact pane, in any window or session.
async fn pane_target_probe() {
    use serde_json::{json, Value};
    let f = Fixture::new().await;
    let servers = NamedServers {
        fixture: &f,
        names: vec!["chat-a".into()],
    };
    let tmux = |args: &[&str]| servers.direct("chat-a", args);
    // work: @0 with %0 %1, and @1 "build" with %2 %3 where %2 is zoomed. other: $1 @2 %4.
    // `exec` so a pane runs sleep itself: a plain command can leave it on the `sh` tmux started it with.
    let sleep = "exec sleep 120";
    tmux(&["new-session", "-d", "-s", "work", sleep]);
    tmux(&["split-window", "-d", "-t", "%0", sleep]);
    tmux(&["new-window", "-d", "-t", "$0", "-n", "build", sleep]);
    tmux(&["split-window", "-d", "-t", "%2", sleep]);
    tmux(&["resize-pane", "-Z", "-t", "%2"]);
    tmux(&["new-session", "-d", "-s", "other", sleep]);
    // A pane reports the forked `tmux` as its command until the child has exec'd into sleep.
    timeout(BOUND, async {
        while tmux(&["list-panes", "-a", "-F", "#{pane_current_command}"])
            .lines()
            .any(|command| command != "sleep")
        {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("every pane must be running sleep");
    let (state, app, _access, lease) = chat_fixture_app(f.dir.path().join("pane-config"));
    let parent = f.neutral(&state, &lease).await;
    let display = chat_fixture_attach(&app, &lease, &parent.session_id, "work").await;
    // The window, session and pane the displayed (not the control) client shows, as tmux itself reports them.
    let shown = || {
        let rows = tmux(&[
            "list-clients",
            "-F",
            "#{client_control_mode}|#{session_id}|#{window_id}|#{pane_id}",
        ]);
        let shown = rows
            .lines()
            .filter_map(|row| row.strip_prefix("0|"))
            .collect::<Vec<_>>();
        assert_eq!(shown.len(), 1, "{rows}");
        shown[0].to_owned()
    };
    let read = || async {
        let snapshot = crate::tmux_jump::tmux_jump_snapshot(
            lease.clone(),
            app.state(),
            app.state(),
            display.clone(),
        )
        .await
        .unwrap()
        .into_inner()
        .unwrap();
        serde_json::to_value(snapshot).unwrap()
    };
    let go = |generation: &Value, session: &str, window: &str, pane: Option<&str>| {
        crate::tmux_jump::tmux_jump(
            lease.clone(),
            app.state(),
            app.state(),
            display.clone(),
            generation.as_str().unwrap().into(),
            session.into(),
            window.into(),
            pane.map(Into::into),
        )
    };
    let tree = read().await;
    assert_eq!(shown(), "$0|@0|%0");
    assert_eq!(
        tree["current"],
        json!({"sessionId": "$0", "windowId": "@0", "paneId": "%0"})
    );
    let windows = &tree["sessions"][0]["windows"];
    let panes = |window: &Value| {
        window["panes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|pane| {
                (
                    pane["id"].as_str().unwrap().to_owned(),
                    pane["active"].as_bool().unwrap(),
                )
            })
            .collect::<Vec<_>>()
    };
    assert_eq!(
        panes(&windows[0]),
        [("%0".into(), true), ("%1".into(), false)]
    );
    // The zoomed window shows only its active pane, and that is the one it keeps marking active.
    assert_eq!(
        panes(&windows[1]),
        [("%2".into(), true), ("%3".into(), false)]
    );
    assert_eq!(
        (windows[0]["zoomed"].clone(), windows[1]["zoomed"].clone()),
        (json!(false), json!(true))
    );
    // A pane still on tmux's default title (the host name) has none; the running command names it.
    assert_eq!(windows[0]["panes"][0]["title"], "");
    assert_eq!(windows[0]["panes"][0]["command"], "sleep");
    let generation = &tree["generation"];
    // Another pane of the shown window.
    let moved = serde_json::to_value(
        go(generation, "$0", "@0", Some("%1"))
            .await
            .unwrap()
            .into_inner()
            .unwrap(),
    )
    .unwrap();
    assert_eq!(shown(), "$0|@0|%1");
    assert_eq!(moved["current"]["paneId"], "%1");
    assert_eq!(
        panes(&moved["sessions"][0]["windows"][0]),
        [("%0".into(), false), ("%1".into(), true)]
    );
    // A hidden pane of another window brings that window forward, and un-zooms it so the pane shows.
    let moved = serde_json::to_value(
        go(generation, "$0", "@1", Some("%3"))
            .await
            .unwrap()
            .into_inner()
            .unwrap(),
    )
    .unwrap();
    assert_eq!(shown(), "$0|@1|%3");
    assert_eq!(
        moved["current"],
        json!({"sessionId": "$0", "windowId": "@1", "paneId": "%3"})
    );
    assert_eq!(moved["sessions"][0]["windows"][1]["zoomed"], false);
    assert_eq!(
        tmux(&["display-message", "-p", "-t", "@1", "#{window_zoomed_flag}"]),
        "0"
    );
    // A pane of another session.
    let moved = serde_json::to_value(
        go(generation, "$1", "@2", Some("%4"))
            .await
            .unwrap()
            .into_inner()
            .unwrap(),
    )
    .unwrap();
    assert_eq!(shown(), "$1|@2|%4");
    assert_eq!(moved["current"]["sessionId"], "$1");
    // A window row, with no pane, still lands on that window's active pane.
    let moved = serde_json::to_value(
        go(generation, "$0", "@0", None)
            .await
            .unwrap()
            .into_inner()
            .unwrap(),
    )
    .unwrap();
    assert_eq!(shown(), "$0|@0|%1");
    assert_eq!(moved["current"]["paneId"], "%1");
    // A pane that is not in that window, or no longer exists, is refused without moving the client or retiring the binding.
    for (window, pane) in [("@0", "%3"), ("@1", "%99")] {
        let refused = go(generation, "$0", window, Some(pane))
            .await
            .unwrap_err()
            .into_inner()
            .unwrap();
        assert_eq!(refused.kind(), "tmux_pane_gone");
        assert_eq!(shown(), "$0|@0|%1");
    }
    tmux(&["kill-pane", "-t", "%1"]);
    let refused = go(generation, "$0", "@0", Some("%1"))
        .await
        .unwrap_err()
        .into_inner()
        .unwrap();
    assert_eq!(refused.kind(), "tmux_pane_gone");
    // A forged pane id never reaches tmux.
    let forged = go(generation, "$0", "@0", Some("%0; kill-server"))
        .await
        .unwrap_err()
        .into_inner()
        .unwrap();
    assert_eq!(forged.kind(), "tmux_stale");
    let after = read().await;
    assert_eq!(
        after["current"],
        json!({"sessionId": "$0", "windowId": "@0", "paneId": "%0"})
    );
    assert_eq!(
        panes(&after["sessions"][0]["windows"][0]),
        [("%0".into(), true)]
    );
    assert_eq!(shown(), "$0|@0|%0");
    disconnect(app.state(), display).await.unwrap();
}

#[tokio::test]
#[ignore = "requires owned local OpenSSH sshd and tmux 3.2a; unsupported client-loop acceptance"]
async fn real_tmux_unsupported_client_loops_keep_terminal_without_binding() {
    timeout(Duration::from_secs(30), async {
        let f = Fixture::new().await;
        let session = f.local(&[
            "new-session",
            "-d",
            "-s",
            "unsupported",
            "-P",
            "-F",
            "#{session_id}",
        ]);
        let mut display = f.display(&session).await;
        let identity = crate::tmux_jump::Identity {
            pid: display.identity.pid,
            tty: display.identity.tty.clone(),
        };
        // Real 3.2 expands an unknown loop into a truthy literal even when its
        // predicate is false. Neither that literal nor the real tuple is safe.
        assert_eq!(f.local(&["display-message", "-p", "#{L:#{?0,1,}}"]), "L:");
        assert_eq!(f.local(&["display-message", "-p", &identity.guard()]), "0");
        let lease = AccessState::disabled().lease(None).unwrap();
        let control = crate::tmux_jump::prepare_command(
            f.handle(),
            identity,
            format!(
                "{} -C attach-session -f no-output,ignore-size -t {}",
                f.prefix(),
                quote(&session)
            ),
            &lease,
            crate::tmux_server::Binary::Tmux,
        )
        .await;
        assert!(
            control.is_none(),
            "unsupported loops must not publish navigation or Chat authority"
        );
        let mut observed = f.control(&session).await;
        observed
            .wait_display(&display.identity, true)
            .await
            .unwrap();
        f.local(&[
            "send-keys",
            "-t",
            &session,
            "printf '%s%s\\n' OWNED_TERMINAL_ STILL_USABLE",
            "Enter",
        ]);
        timeout(BOUND, async {
            let mut bytes = Vec::new();
            loop {
                match display.channel.wait().await {
                    Some(ChannelMsg::Data { data }) => {
                        bytes.extend_from_slice(&data);
                        assert!(bytes.len() < 64 * 1024);
                        if bytes
                            .windows(b"OWNED_TERMINAL_STILL_USABLE".len())
                            .any(|w| w == b"OWNED_TERMINAL_STILL_USABLE")
                        {
                            break;
                        }
                    }
                    Some(ChannelMsg::WindowAdjusted { .. }) => {}
                    _ => panic!("ordinary terminal retired by unsupported navigation"),
                }
            }
        })
        .await
        .expect("ordinary terminal remains usable");
        observed.close().await;
        display.close().await;
    })
    .await
    .expect("bounded unsupported-loop fixture");
}

#[tokio::test]
#[ignore = "requires owned local OpenSSH sshd; native negative control-stream acceptance"]
async fn real_tmux_jump_malformed_stream_and_absolute_deadline() {
    timeout(Duration::from_secs(30), malformed_stream_probe())
        .await
        .expect("bounded malformed-stream fixture");
}
async fn malformed_stream_probe() {
    let f = Fixture::new().await;
    let lease = AccessState::disabled().lease(None).unwrap();
    // Establishment diagnostics must also cover an invalid initial control block, before any binding exists.
    let refused = crate::tmux_jump::prepare_command(
        f.handle(),
        crate::tmux_jump::Identity {
            pid: 1,
            tty: "/dev/pts/1".into(),
        },
        "printf '%s\\n' '%begin 1 2 3' '%end 1 2 4'".into(),
        &lease,
        crate::tmux_server::Binary::Tmux,
    )
    .await;
    assert!(
        refused.is_none(),
        "a malformed initial block must never bind a display"
    );
    let cases=[
        "IFS= read -r request; printf '%s\\n' '%begin 1 2 3' '$0|bad|@0|0|x' '%end 1 2 4'",
        "IFS= read -r request; printf '%s\\n' '%begin 1 2 3' '%begin 1 3 3' '%end 1 2 3'",
        "IFS= read -r request; printf '%s\\n' '%begin 1 2 3'; printf '%65537s\\n' x; printf '%s\\n' '%end 1 2 3'",
        // Individual messages arrive well inside the deadline; they must
        // not refresh it and allow an endless unsolicited response stream.
        "IFS= read -r request; i=0; while [ \"$i\" -lt 50 ]; do printf '%s\\n' '%sessions-changed'; sleep 0.1; i=$((i+1)); done",
    ];
    for command in cases {
        let mut channel = f.handle().channel_open_session().await.unwrap();
        channel.exec(true, command).await.unwrap();
        request_ok(&mut channel).await.unwrap();
        let (_cancel, mut cancellation) = watch::channel(false);
        let identity = crate::tmux_jump::Identity {
            pid: 1,
            tty: "/dev/fixture".into(),
        };
        let binding = crate::tmux_jump::start(
            crate::tmux_jump::fixture_control(channel, identity),
            cancellation.clone(),
        );
        assert!(timeout(
            Duration::from_secs(4),
            binding.call(&lease, &mut cancellation, None)
        )
        .await
        .expect("absolute three-second actor deadline")
        .is_err());
        timeout(BOUND, binding.retired()).await.unwrap();
        assert!(
            binding.call(&lease, &mut cancellation, None).await.is_err(),
            "malformed/partial stream must never be reused"
        );
    }
}

/// Waits until the owned fixture program has written its first byte to `path`.
async fn wait_for_file(path: &std::path::Path) {
    timeout(BOUND, async {
        while !path.exists() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
}

/// Direct argv cleanup intentionally does not reuse the production selector.
struct NamedServers<'a> {
    fixture: &'a Fixture,
    names: Vec<String>,
}
impl<'a> NamedServers<'a> {
    /// The one owned tmux server, `chat-a`, that the Chat input fixtures drive.
    fn chat_a(fixture: &'a Fixture) -> Self {
        Self {
            fixture,
            names: vec!["chat-a".into()],
        }
    }
}
impl NamedServers<'_> {
    fn stop(&mut self) -> Vec<teardown::Stop> {
        std::mem::take(&mut self.names)
            .iter()
            .map(|name| {
                Command::new(&self.fixture.tmux)
                    .args(["-L", name, "kill-server"])
                    .env("TMUX_TMPDIR", self.fixture.dir.path())
                    .env_remove("TMUX")
                    .output()
                    .map(|output| output.status)
                    .into()
            })
            .collect()
    }
    fn command(&self, name: &str) -> Command {
        let mut command = Command::new(&self.fixture.tmux);
        command
            .args(["-f", "/dev/null", "-L", name])
            .env("TMUX_TMPDIR", self.fixture.dir.path())
            .env_remove("TMUX")
            .env("HOME", self.fixture.dir.path())
            .env("SHELL", "/bin/sh");
        command
    }
    /// A detached `recorded` session of the given size on `chat-a` running `command`; its pane id.
    fn recorded_pane(&self, columns: &str, rows: &str, command: &str) -> String {
        self.direct(
            "chat-a",
            &[
                "new-session",
                "-d",
                "-x",
                columns,
                "-y",
                rows,
                "-s",
                "recorded",
                "-P",
                "-F",
                "#{pane_id}",
                command,
            ],
        )
    }
    fn direct(&self, name: &str, args: &[&str]) -> String {
        lazysh_common::test_support::successful_output(self.command(name).args(args))
            .trim_end_matches('\n')
            .to_owned()
    }
    fn kill_server(&self, name: &str) {
        lazysh_common::test_support::killed_server(self.command(name).arg("kill-server"));
    }
}
impl Drop for NamedServers<'_> {
    fn drop(&mut self) {
        let _ = self.stop();
    }
}
#[tokio::test]
#[ignore = "requires owned local OpenSSH sshd and supported tmux; saved default first-entry acceptance"]
async fn real_tmux_jump_default_entry_creates_exact_target_and_keeps_child_after_bootstrap() {
    let f = Fixture::new().await;
    // Suppress zsh first-user setup only in this owned empty HOME.
    fs::write(f.dir.path().join(".zshrc"), "").unwrap();
    let servers = NamedServers {
        fixture: &f,
        names: vec!["default".into()],
    };
    let (app, state) = herdr_native_app(&f);
    let (_authority, lease) = unlocked_authority();
    let (source, _source_events) = herdr_echo_source(&f, &state, &lease).await;
    let parent = state.session(&source.session_id).await.unwrap();
    let name = "named '$(printf NO);";
    for _ in 0..2 {
        // First call creates; the second must preserve the same explicit session.
        crate::multiplexer::Entry {
            kind: crate::multiplexer::MultiplexerKind::Tmux,
            name: name.into(),
            tmux_server: None,
            create_if_missing: true,
            backend: None,
        }
        .prepare(&parent, &lease)
        .await
        .unwrap();
        assert_eq!(
            servers.direct("default", &["list-sessions", "-F", "#{session_name}"]),
            name
        );
    }
    let (child, mut receiver) = multiplexer_child(
        &app,
        &lease,
        &source,
        name,
        crate::multiplexer::MultiplexerKind::Tmux,
        Some(true),
    )
    .await;
    let native = state.session(&child.session_id).await.unwrap();
    assert!(Arc::ptr_eq(&parent.handle, &native.handle));
    assert_eq!(native.creation.generation(), parent.creation.generation());
    let binding_at_attach = native
        .bindings
        .tmux
        .try_lock()
        .ok()
        .map(|binding| binding.is_some());
    retire_bootstrap(&state, &source, &parent).await;
    let snapshot_started = std::time::Instant::now();
    let bound = crate::tmux_jump::tmux_jump_snapshot(
        lease.clone(),
        app.state(),
        app.state(),
        child.session_id.clone(),
    )
    .await
    .unwrap_or_else(|error| {
        eprintln!(
            "owned saved-default tmux snapshot: binding_at_attach={binding_at_attach:?} binding_at_failure={:?} child_cancelled={} child_finished={} elapsed_ms={}",
            native.bindings.tmux.try_lock().ok().map(|binding| binding.is_some()),
            *native.cancel.borrow(),
            *native.finished.borrow(),
            snapshot_started.elapsed().as_millis(),
        );
        snapshot_failure(error)
    })
    .into_inner()
    .unwrap();
    let bound = serde_json::to_value(bound).unwrap();
    assert_eq!(bound["sessions"][0]["name"], name);
    assert!(!bound["generation"].as_str().unwrap().is_empty());
    write_stdin(
        lease.clone(),
        app.state(),
        child.session_id.clone(),
        "printf 'DEFAULT-%s\\n' 'CHILD-ALIVE'\r".into(),
        None,
    )
    .await
    .unwrap()
    .into_inner()
    .unwrap();
    owned_terminal_output(
        &app,
        &child.session_id,
        &mut receiver,
        b"DEFAULT-CHILD-ALIVE",
    )
    .await;
    assert!(!*native.finished.borrow());
    disconnect_inner(&state, child.session_id.clone())
        .await
        .unwrap();
    herdr_retired(&state, &child.session_id, &native, true).await;
}

#[cfg(target_os = "linux")]
#[tokio::test]
#[ignore = "requires owned OpenSSH namespace and tmux; no Mosh daemon is launched"]
async fn missing_mosh_executable_is_safe_for_auto_before_any_target_creation() {
    let f = Fixture::with_mosh_mode(None, true).await;
    let (app, state) = herdr_native_app(&f);
    let (_authority, lease) = unlocked_authority();
    let (source, parent) = echo_source_and_session(&f, &state, &lease).await;
    let options = serde_json::from_value(
        serde_json::json!({"serverPath":"/lazysh-owned-no-such-mosh-executable"}),
    )
    .unwrap();
    let entry = crate::multiplexer::Entry {
        kind: crate::multiplexer::MultiplexerKind::Tmux,
        name: "must-not-create".into(),
        tmux_server: Some("absent-mosh".into()),
        create_if_missing: true,
        backend: None,
    };
    let error = crate::mosh::bootstrap_entry(&parent, &lease, options, entry)
        .await
        .err()
        .unwrap();
    assert_eq!(error.kind(), "mosh_bootstrap");
    assert!(!format!("{error:?}").contains("lazysh-owned-no-such"));
    let missing = crate::ssh::exec_for_access(
        &parent,
        "tmux -L absent-mosh has-session -t =must-not-create".into(),
        &lease,
    )
    .await
    .err()
    .unwrap();
    assert_eq!(missing.kind(), "remote_command_failed");
    assert_eq!(
        crate::ssh::exec_for_access(&parent, "printf PARENT-STILL-ALIVE".into(), &lease)
            .await
            .unwrap(),
        "PARENT-STILL-ALIVE"
    );
    disconnect_inner(&state, source.session_id.clone())
        .await
        .unwrap();
    herdr_retired(&state, &source.session_id, &parent, true).await;
    drop(app);
}

#[cfg(target_os = "linux")]
#[tokio::test]
#[ignore = "requires owned OpenSSH namespace, LAZYSH_NATIVE_MOSH_SERVER, LAZYSH_TEST_HERDR_STOCK, LAZYSH_TEST_RMUX and Zellij (LAZYSH_TEST_ZELLIJ or /usr/bin/zellij)"]
async fn real_mosh_ordinary_entries_require_child_receipts_and_keep_the_selected_display() {
    use crate::multiplexer::{Entry, MultiplexerKind};
    let stock = std::env::var("LAZYSH_TEST_HERDR_STOCK").expect("absolute stock Herdr binary");
    let zellij = zellij_binary();
    let rmux = std::env::var("LAZYSH_TEST_RMUX").expect("absolute rmux binary");
    for (kind, binary, user_install) in [
        (MultiplexerKind::Herdr, stock.as_str(), false),
        (MultiplexerKind::Herdr, stock.as_str(), true),
        (MultiplexerKind::Zellij, zellij.as_str(), false),
        (MultiplexerKind::Rmux, rmux.as_str(), false),
    ] {
        // rmux is found through PATH and keeps its daemon sockets in a private directory.
        let (f, rmux_sockets) = if matches!(kind, MultiplexerKind::Rmux) {
            let (f, tools, sockets) = rmux_fixture(std::path::Path::new(binary), true).await;
            (f, Some((tools, sockets)))
        } else {
            let f = Fixture::with_mosh_mode_and_user_install(
                Some(std::path::Path::new(binary)),
                true,
                user_install,
            )
            .await;
            (f, None)
        };
        fs::write(f.dir.path().join(".zshrc"), "").unwrap();
        match kind {
            MultiplexerKind::Zellij => owned_zellij_layout(&f),
            MultiplexerKind::Herdr => owned_herdr_shell_config(&f),
            _ => {}
        }
        let (app, state) = herdr_native_app(&f);
        let (_authority, lease) = unlocked_authority();
        for create_if_missing in [true, false] {
            let (source, _) = herdr_echo_source(&f, &state, &lease).await;
            let parent = state.session(&source.session_id).await.unwrap();
            if matches!(kind, MultiplexerKind::Herdr) && create_if_missing {
                assert_eq!(
                    crate::herdr_path::cached(&parent.handle),
                    None,
                    "each new SSH handle starts without a cached host result"
                );
            }
            let entry = Entry {
                kind,
                name: "owned-direct-mosh".into(),
                tmux_server: None,
                create_if_missing,
                backend: None,
            };
            if let (MultiplexerKind::Rmux, true, Some((_, sockets))) =
                (kind, create_if_missing, &rmux_sockets)
            {
                // A session that does not exist yet is refused, not attached as a dead display, and no daemon starts.
                let refused = try_mosh_entry_child(
                    &app,
                    &lease,
                    &source,
                    Entry {
                        create_if_missing: false,
                        ..entry.clone()
                    },
                )
                .await;
                assert_eq!(refused.err(), Some("multiplexer_session_missing"));
                assert!(
                    !socket_named(sockets.path(), "default"),
                    "refusing a missing session started an rmux daemon"
                );
            }
            let (display, mut events) = mosh_entry_child(&app, &lease, &source, entry).await;
            if matches!(kind, MultiplexerKind::Herdr) {
                assert_eq!(
                    crate::herdr_path::cached(&parent.handle),
                    Some(true),
                    "Unix capability stays on the owning SSH handle"
                );
            }
            let session = state.session(&display.session_id).await.unwrap();
            if matches!(kind, MultiplexerKind::Rmux) {
                assert_eq!(
                    session.bindings.tmux_server.lock().unwrap().as_ref(),
                    Some(&crate::tmux_server::TmuxServer::default_for(
                        crate::tmux_server::Binary::Rmux
                    ))
                );
            } else {
                assert!(session.bindings.tmux.lock().unwrap().is_none());
            }
            assert!(session.bindings.herdr.lock().unwrap().is_none());
            disconnect_inner(&state, source.session_id).await.unwrap();
            if matches!(kind, MultiplexerKind::Rmux) {
                let version = Command::new(binary).arg("-V").output().unwrap();
                assert!(version.status.success());
                let guarded = String::from_utf8(version.stdout)
                    .unwrap()
                    .contains("0.11.0");
                let snapshot = crate::tmux_jump::tmux_jump_snapshot(
                    lease.clone(),
                    app.state(),
                    app.state(),
                    display.session_id.clone(),
                )
                .await;
                assert_eq!(snapshot.is_ok(), guarded);
            }
            let ready = if matches!(kind, MultiplexerKind::Herdr) {
                // The private receipt precedes Herdr's server initialization. Wait
                // on its real named API, never a timing sleep or rendered authority.
                timeout(BOUND, async {
                    while crate::ssh::exec_for_access(
                        &session,
                        crate::herdr_path::with_path(
                            "herdr --session owned-direct-mosh api snapshot",
                        ),
                        &lease,
                    )
                    .await
                    .is_err()
                    {
                        tokio::time::sleep(Duration::from_millis(10)).await;
                    }
                })
                .await
                .expect("owned Herdr server did not initialize");
                if create_if_missing {
                    crate::ssh::exec_for_access(
                        &session,
                        crate::herdr_path::with_path("herdr --session owned-direct-mosh workspace create --label ORDINARY_READY"),
                        &lease,
                    )
                    .await
                    .unwrap();
                }
                b"ORDINARY_READY".as_slice()
            } else if matches!(kind, MultiplexerKind::Rmux) {
                // Typed earlier, input would be echoed by the Mosh tty before the rmux client takes the screen;
                // its status line (the session name cut to the default 10 columns) shows the client is up.
                b"[owned-dir".as_slice()
            } else {
                b"ZELLIJ-PANE-READY".as_slice()
            };
            owned_terminal_output(&app, &display.session_id, &mut events, ready).await;
            write_stdin(
                lease.clone(),
                app.state(),
                display.session_id.clone(),
                "printf 'ORDINARY-%s\\n' 'MOSH-ALIVE'\r".into(),
                None,
            )
            .await
            .unwrap()
            .into_inner()
            .unwrap();
            let bytes = owned_terminal_output(
                &app,
                &display.session_id,
                &mut events,
                b"ORDINARY-MOSH-ALIVE",
            )
            .await;
            assert!(!bytes.windows(14).any(|part| part == b"LAZYSH_ATTACH_"));
            if matches!(kind, MultiplexerKind::Rmux)
                && session.bindings.tmux.lock().unwrap().is_some()
            {
                let snapshot = Box::pin(snapshot_value(&app, &lease, &display.session_id)).await;
                Box::pin(crate::multiplexer::tmux_action(
                    app.state(),
                    app.state(),
                    display.session_id.clone(),
                    crate::multiplexer::TmuxAction::CreateWindow {
                        target: snapshot["current"]["sessionId"].as_str().unwrap().into(),
                        name: "second".into(),
                        directory: f.dir.path().to_str().unwrap().into(),
                    },
                    None,
                    None,
                    lease.clone(),
                ))
                .await
                .unwrap();
                let snapshot = Box::pin(snapshot_value(&app, &lease, &display.session_id)).await;
                Box::pin(jump_to_other_rmux_window(
                    &app,
                    &lease,
                    &display.session_id,
                    snapshot,
                ))
                .await;
            }

            disconnect_inner(&state, display.session_id.clone())
                .await
                .unwrap();
            herdr_retired(&state, &display.session_id, &session, true).await;
        }
    }
}

#[cfg(target_os = "linux")]
#[tokio::test]
#[ignore = "requires owned OpenSSH PID namespace, LAZYSH_NATIVE_MOSH_SERVER and binding-capable tmux"]
async fn real_mosh_tmux_entry_binds_exact_namespace_and_survives_receipt_and_bootstrap_closure() {
    let f = Fixture::with_mosh_mode(None, true).await;
    fs::write(f.dir.path().join(".zshrc"), "").unwrap();
    let (app, state) = herdr_native_app(&f);
    let (_authority, lease) = unlocked_authority();
    let name = "named '$(printf NO);";
    let server = "mosh 'server";
    let entry = |name: &str, create| crate::multiplexer::Entry {
        kind: crate::multiplexer::MultiplexerKind::Tmux,
        name: name.into(),
        tmux_server: Some(server.into()),
        create_if_missing: create,
        backend: None,
    };
    for create in [true, false] {
        let (source, _) = herdr_echo_source(&f, &state, &lease).await;
        let parent = state.session(&source.session_id).await.unwrap();
        entry("another", true)
            .prepare(&parent, &lease)
            .await
            .unwrap();
        let (child, mut receiver) =
            mosh_entry_child(&app, &lease, &source, entry(name, create)).await;
        let native = state.session(&child.session_id).await.unwrap();
        assert!(native.bindings.tmux.lock().unwrap().is_some());
        assert!(native.file_control.is_some());
        assert!(Arc::ptr_eq(&parent.handle, &native.handle));
        retire_bootstrap(&state, &source, &parent).await;
        let bound = snapshot_value(&app, &lease, &child.session_id).await;
        let current = bound["sessions"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["id"] == bound["current"]["sessionId"])
            .unwrap();
        assert_eq!(current["name"], name);
        assert_eq!(
            native.bindings.tmux_server.lock().unwrap().as_ref(),
            Some(&crate::tmux_server::TmuxServer::parse(Some(server)).unwrap())
        );
        write_stdin(
            lease.clone(),
            app.state(),
            child.session_id.clone(),
            "printf 'MOSH-%s\\n' 'ENTRY-ALIVE'\r".into(),
            None,
        )
        .await
        .unwrap()
        .into_inner()
        .unwrap();
        let bytes =
            owned_terminal_output(&app, &child.session_id, &mut receiver, b"MOSH-ENTRY-ALIVE")
                .await;
        for forbidden in [
            b"MOSH CONNECT ".as_slice(),
            b"LAZYSH_ATTACH_",
            b"LAZYSH-GUARD-1:",
        ] {
            assert!(!bytes
                .windows(forbidden.len())
                .any(|value| value == forbidden));
        }
        assert_eq!(
            crate::ssh::exec_for_access(&native, "printf HOST-TOOLS-ALIVE".into(), &lease)
                .await
                .unwrap(),
            "HOST-TOOLS-ALIVE"
        );
        disconnect_inner(&state, child.session_id.clone())
            .await
            .unwrap();
        herdr_retired(&state, &child.session_id, &native, true).await;
    }
    exec_inner_with_handle(
        f.handle(),
        format!("tmux -L {} kill-server", quote(server)),
        &lease,
        BOUND,
        8192,
        None,
    )
    .await
    .unwrap();
}

fn owned_herdr_shell_config(fixture: &Fixture) {
    for variant in ["herdr", "herdr-dev", "lazysh-herdr"] {
        let config = fixture.dir.path().join("config-home").join(variant);
        fs::create_dir_all(&config).unwrap();
        fs::write(config.join("config.toml"), "onboarding = false\n[terminal]\ndefault_shell = '/bin/sh'\nshell_mode = 'non_login'\n[update]\nversion_check = false\nmanifest_check = false\n").unwrap();
    }
}

/// The Zellij under test: the pinned CI binary, or the distribution's when none is named.
fn zellij_binary() -> String {
    std::env::var("LAZYSH_TEST_ZELLIJ").unwrap_or_else(|_| "/usr/bin/zellij".into())
}

fn owned_zellij_layout(f: &Fixture) {
    // Zellij creates HOME/.config before choosing its writable config path.
    // Pre-create it in this owned HOME so its first-run wizard cannot intercept input.
    let config = f.dir.path().join(".config/zellij");
    fs::create_dir_all(&config).unwrap();
    fs::write(config.join("config.kdl"),"show_release_notes false\nshow_startup_tips false\nsession_serialization false\ndefault_shell \"/bin/sh\"\ndefault_layout \"owned\"\n").unwrap();
    fs::create_dir(config.join("layouts")).unwrap();
    fs::write(config.join("layouts/owned.kdl"), r#"layout { pane command="/bin/sh" { args "-c" "echo ZELLIJ-PANE-READY; exec /bin/sh"; }; }"#).unwrap();
}

#[cfg(target_os = "linux")]
#[tokio::test]
#[ignore = "requires owned local OpenSSH sshd and Zellij (LAZYSH_TEST_ZELLIJ or /usr/bin/zellij); saved default first-entry and reattach acceptance"]
async fn real_zellij_default_entry_creates_exact_target_and_keeps_child_after_bootstrap() {
    let binary = zellij_binary();
    let f = Fixture::with_herdr(Some(std::path::Path::new(&binary))).await;
    owned_zellij_layout(&f);
    let name = "direct-zellij-literal";
    struct OwnedZellij<'a>(&'a Fixture, &'a str);
    impl Drop for OwnedZellij<'_> {
        fn drop(&mut self) {
            // Exact name in fresh private socket/storage roots, including on panic.
            let command = Command::new(zellij_binary())
                .args(["kill-session", "--", self.1])
                .env_clear()
                .envs(self.0.environment.iter().map(|(key, value)| (*key, value)))
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn();
            let Ok(child) = command else { return };
            let mut process = Process(child);
            let until = std::time::Instant::now() + BOUND;
            while matches!(process.0.try_wait(), Ok(None)) && std::time::Instant::now() < until {
                std::thread::sleep(Duration::from_millis(10));
            }
        }
    }
    let owned = OwnedZellij(&f, name);
    let (app, state) = herdr_native_app(&f);
    let (_authority, lease) = unlocked_authority();
    let (mut source, _) = herdr_echo_source(&f, &state, &lease).await;
    let parent = state.session(&source.session_id).await.unwrap();
    let kind = crate::multiplexer::MultiplexerKind::Zellij;
    let mut server_pid = None;
    let mut shell_pid = None;
    let shell_identity = f.dir.path().join("zellij-shell-pid");
    for attempt in 0..2 {
        // The first entry creates the saved default; the second reattaches, as reconnect and restore do.
        let (child, mut events) =
            multiplexer_child(&app, &lease, &source, name, kind, Some(attempt == 0)).await;
        let native = state.session(&child.session_id).await.unwrap();
        let bootstrap = state.session(&source.session_id).await.unwrap();
        disconnect_inner(&state, source.session_id.clone())
            .await
            .unwrap();
        herdr_retired(&state, &source.session_id, &bootstrap, true).await;
        owned_terminal_output(&app, &child.session_id, &mut events, b"ZELLIJ-PANE-READY").await;
        let marker = format!("ZELLIJ-DEFAULT-{attempt}-ALIVE");
        write_stdin(
            lease.clone(),
            app.state(),
            child.session_id.clone(),
            format!(
                "printf '%s' \"$$\" > {}; printf 'ZELLIJ-DEFAULT-%s-ALIVE\\n' '{attempt}'\r",
                quote(shell_identity.to_str().unwrap())
            ),
            None,
        )
        .await
        .unwrap()
        .into_inner()
        .unwrap();
        owned_terminal_output(&app, &child.session_id, &mut events, marker.as_bytes()).await;
        let pane_pid = fs::read_to_string(&shell_identity)
            .unwrap()
            .parse::<i32>()
            .unwrap();
        assert!(pane_pid > 1);
        if let Some(original) = shell_pid {
            assert_eq!(
                pane_pid, original,
                "re-entry must preserve the original shell"
            );
        } else {
            shell_pid = Some(pane_pid);
        }
        let names = exec_for_access(
            &native,
            "zellij list-sessions --short --no-formatting".into(),
            &lease,
        )
        .await
        .unwrap();
        assert_eq!(names.trim(), name);
        let socket = f
            .dir
            .path()
            .join("zellij-sockets/contract_version_1")
            .join(name);
        let peer = tokio::net::UnixStream::connect(&socket).await.unwrap();
        let credentials = peer.peer_cred().unwrap();
        assert_eq!(credentials.uid(), unsafe { libc::geteuid() });
        let pid = credentials.pid().unwrap();
        assert!(pid > 1);
        if let Some(original) = server_pid {
            assert_eq!(pid, original, "re-entry must preserve the original server");
        } else {
            server_pid = Some(pid);
        }
        drop(peer);
        if attempt == 1 {
            // Serialized first, so the killed session stays listed as exited and a reattach could resurrect it (#2047).
            exec_for_access(
                &native,
                format!("zellij --session {} action save-session", quote(name)),
                &lease,
            )
            .await
            .unwrap();
            exec_for_access(
                &native,
                format!("zellij kill-session -- {}", quote(name)),
                &lease,
            )
            .await
            .unwrap();
        }
        disconnect_inner(&state, child.session_id.clone())
            .await
            .unwrap();
        herdr_retired(&state, &child.session_id, &native, true).await;
        if attempt == 0 {
            // Re-enter through a fresh bootstrap on the exact same SSH transport.
            let (reopened, _) = herdr_echo_source(&f, &state, &lease).await;
            assert!(Arc::ptr_eq(
                &parent.handle,
                &state.session(&reopened.session_id).await.unwrap().handle
            ));
            source = reopened;
        }
    }
    // The session is gone: a reattach fails and never starts an empty replacement.
    let (gone, _) = herdr_echo_source(&f, &state, &lease).await;
    let bootstrap = state.session(&gone.session_id).await.unwrap();
    let refused = attach_multiplexer(
        lease.clone(),
        app.state(),
        gone.session_id.clone(),
        None,
        kind,
        name.into(),
        80,
        24,
        super::test_support::json_events().0,
        Some(false),
        None,
    )
    .await
    .expect_err("a reattach to a vanished session must fail");
    assert_eq!(
        refused.into_inner().unwrap().kind(),
        "multiplexer_unavailable"
    );
    let listed = exec_for_access(
        &bootstrap,
        "zellij list-sessions --no-formatting || true".into(),
        &lease,
    )
    .await
    .unwrap();
    assert!(
        listed
            .lines()
            .all(|line| line.is_empty() || line.contains("(EXITED")),
        "no session may have been created or resurrected: {listed}"
    );
    disconnect_inner(&state, gone.session_id.clone())
        .await
        .unwrap();
    herdr_retired(&state, &gone.session_id, &bootstrap, true).await;
    drop(owned);
    for pid in [server_pid.unwrap(), shell_pid.unwrap()] {
        retired_process(pid)
            .await
            .expect("owned Zellij server/shell did not exit");
    }
    assert!(state.sessions.lock().await.is_empty());
}

#[tokio::test]
#[ignore = "requires owned local OpenSSH sshd and tmux; two named-server context acceptance"]
async fn real_tmux_jump_named_servers_keep_colliding_ids_and_jump_bound() {
    use crate::{
        multiplexer::{self, TmuxAction},
        tmux_server::TmuxServer,
    };
    use tauri::Manager;
    let f = Fixture::new().await;
    // If quoting regresses, substitution changes the socket label without writing outside the fixture.
    let hostile = "世界 '$(printf NO);";
    let servers = NamedServers {
        fixture: &f,
        names: vec!["default".into(), hostile.into(), "other".into()],
    };
    for name in &servers.names {
        assert_eq!(
            servers.direct(
                name,
                &[
                    "new-session",
                    "-d",
                    "-s",
                    "same",
                    "-P",
                    "-F",
                    "#{session_id}:#{window_id}:#{pane_id}",
                    "sleep 120"
                ]
            ),
            "$0:@0:%0"
        );
    }
    let state = AppState::new(f.dir.path().join("named-config")).unwrap();
    let app = tauri::test::mock_app();
    app.manage(state.clone());
    app.manage(crate::local::LocalState::default());
    let authority = AccessState::disabled();
    let lease = authority.lease(None).unwrap();
    state.config().unwrap().hosts.push(f.host.clone());
    let (launch, receipt, prepared) = f.prepare_launch(&state, &lease, &format!("tmux:{hostile}"));
    let attempt = launch.begin_host(&receipt, &lease, &f.host.id).unwrap();
    attempt.check_host(&f.host).unwrap();
    let Some(crate::desktop_launch::MuxTarget::Tmux { server }) = prepared.mux else {
        panic!("expected requested named tmux picker");
    };
    assert_eq!(server, hostile);
    let parent = f.neutral(&state, &lease).await;
    attempt.finish();
    assert!(launch.begin_host(&receipt, &lease, &f.host.id).is_err());
    let neutral = state.session(&parent.session_id).await.unwrap();
    let inherited = format!("{}/tmux-{}/other,1,0", f.dir.path().display(), unsafe {
        libc::geteuid()
    });
    let isolated_default = exec_for_access(
        &neutral,
        format!(
            "TMUX={} {} display-message -p -t '$0' '#{{socket_path}}'",
            quote(&inherited),
            TmuxServer::parse(None).unwrap().prefix()
        ),
        &lease,
    )
    .await
    .unwrap();
    assert!(
        isolated_default.trim_end().ends_with("/default"),
        "{isolated_default}"
    );
    let child = attach_tmux(
        lease.clone(),
        app.state(),
        parent.session_id.clone(),
        Some(server),
        "same".into(),
        80,
        24,
        Channel::new(|_| Ok(())),
    )
    .await
    .unwrap()
    .into_inner()
    .unwrap();
    let native = state.session(&child.session_id).await.unwrap();
    assert_eq!(
        crate::tmux_server::for_session(&native.bindings, None, None).unwrap(),
        TmuxServer::parse(Some(hostile)).unwrap()
    );
    assert!(crate::tmux_server::for_session(&native.bindings, Some("other"), None).is_err());
    for (name, expected) in [
        (hostile, "selected"),
        ("other", "same"),
        ("default", "same"),
    ] {
        if name == hostile {
            tmux_act(
                &app,
                &child.session_id,
                TmuxAction::RenameSession {
                    target: "$0".into(),
                    name: "selected".into(),
                },
                None,
                &lease,
            )
            .await
            .unwrap();
            multiplexer::tmux_action(
                app.state(),
                app.state(),
                child.session_id.clone(),
                TmuxAction::SplitPane {
                    target: "%0".into(),
                    horizontal: true,
                    directory: f.dir.path().to_str().unwrap().into(),
                },
                Some(hostile.into()),
                None,
                lease.clone(),
            )
            .await
            .unwrap();
        }
        assert_eq!(
            servers.direct(
                name,
                &["display-message", "-p", "-t", "$0", "#{session_name}"]
            ),
            expected
        );
        assert_eq!(
            servers
                .direct(name, &["list-panes", "-a", "-F", "#{pane_id}"])
                .lines()
                .count(),
            if name == hostile { 2 } else { 1 }
        );
    }
    let tree = multiplexer::multiplexer_tree(
        app.state(),
        app.state(),
        child.session_id.clone(),
        None,
        None,
        lease.clone(),
    )
    .await
    .unwrap_or_else(|error| panic!("tree: {:?}", error.into_inner().unwrap()))
    .into_inner()
    .unwrap();
    assert_eq!(
        serde_json::to_value(tree).unwrap()["sessions"][0]["name"],
        "selected"
    );
    assert!(multiplexer::tmux_action(
        app.state(),
        app.state(),
        child.session_id.clone(),
        TmuxAction::SelectPane {
            target: "%0".into()
        },
        Some("default".into()),
        None,
        lease.clone()
    )
    .await
    .is_err());
    let snapshot = snapshot_value(&app, &lease, &child.session_id).await;
    assert_eq!(snapshot["sessions"][0]["name"], "selected");
    tmux_act(
        &app,
        &child.session_id,
        TmuxAction::CreateWindow {
            target: "$0".into(),
            name: "added".into(),
            directory: f.dir.path().to_str().unwrap().into(),
        },
        None,
        &lease,
    )
    .await
    .unwrap();
    tmux_act(
        &app,
        &child.session_id,
        TmuxAction::CreateSession {
            name: "destination".into(),
            directory: f.dir.path().to_str().unwrap().into(),
        },
        None,
        &lease,
    )
    .await
    .unwrap();
    let navigation = snapshot_value(&app, &lease, &child.session_id).await;
    let destination = navigation["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["name"] == "destination")
        .unwrap();
    let jumped = crate::tmux_jump::tmux_jump(
        lease.clone(),
        app.state(),
        app.state(),
        child.session_id.clone(),
        navigation["generation"].as_str().unwrap().into(),
        destination["id"].as_str().unwrap().into(),
        destination["windows"][0]["id"].as_str().unwrap().into(),
        None,
    )
    .await
    .unwrap()
    .into_inner()
    .unwrap();
    assert_eq!(
        serde_json::to_value(jumped).unwrap()["current"]["sessionId"],
        destination["id"]
    );
    assert_eq!(
        servers
            .direct("other", &["list-windows", "-a", "-F", "#{window_id}"])
            .lines()
            .count(),
        1
    );
    assert_eq!(
        servers
            .direct("default", &["list-windows", "-a", "-F", "#{window_id}"])
            .lines()
            .count(),
        1
    );
    // Reattachment from the neutral parent models restoration to the exact server/name.
    let restored = attach_tmux(
        lease.clone(),
        app.state(),
        parent.session_id.clone(),
        Some(hostile.into()),
        "selected".into(),
        80,
        24,
        Channel::new(|_| Ok(())),
    )
    .await
    .unwrap()
    .into_inner()
    .unwrap();
    let binding = snapshot_value(&app, &lease, &restored.session_id).await;
    assert!(binding["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .any(|row| row["name"] == "selected"));
    // Old retained control must never follow a replacement server with reused IDs.
    let server_pid: i32 = servers
        .direct(hostile, &["display-message", "-p", "#{pid}"])
        .parse()
        .unwrap();
    servers.kill_server(hostile);
    timeout(BOUND, async {
        loop {
            if unsafe { libc::kill(server_pid, 0) } == -1 {
                assert_eq!(
                    std::io::Error::last_os_error().raw_os_error(),
                    Some(libc::ESRCH)
                );
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("the owned old tmux server did not exit before replacement");
    servers.direct(
        hostile,
        &["new-session", "-d", "-s", "replacement", "sleep 120"],
    );
    assert!(crate::tmux_jump::tmux_jump_snapshot(
        lease.clone(),
        app.state(),
        app.state(),
        child.session_id.clone()
    )
    .await
    .is_err());
    for id in [child.session_id, restored.session_id, parent.session_id] {
        disconnect(app.state(), id).await.unwrap();
    }
    assert_eq!(
        servers.direct(
            "other",
            &["display-message", "-p", "-t", "$0", "#{session_name}"]
        ),
        "same"
    );
    assert_eq!(
        servers.direct(
            "default",
            &["display-message", "-p", "-t", "$0", "#{session_name}"]
        ),
        "same"
    );
}

async fn chat_fixture_call(
    app: &tauri::App<tauri::test::MockRuntime>,
    lease: &AccessLease,
    session: &str,
    action: serde_json::Value,
) -> Probe<serde_json::Value> {
    crate::tmux_jump::chat::tmux_chat(
        lease.clone(),
        app.state(),
        app.state(),
        session.into(),
        serde_json::from_value(action).unwrap(),
    )
    .await
    .map_err(|error| format!("{:?}", error.into_inner()))
    .and_then(|reply| reply.into_inner().map_err(|error| format!("{error:?}")))
    .map(|reply| serde_json::to_value(reply).unwrap())
}
fn chat_fixture_app(
    config: std::path::PathBuf,
) -> (
    AppState,
    tauri::App<tauri::test::MockRuntime>,
    AccessState,
    AccessLease,
) {
    let state = AppState::new(config).unwrap();
    let app = tauri::test::mock_app();
    app.manage(state.clone());
    app.manage(crate::local::LocalState::default());
    let (access, lease) = unlocked_authority();
    (state, app, access, lease)
}
async fn chat_fixture_attach(
    app: &tauri::App<tauri::test::MockRuntime>,
    lease: &AccessLease,
    parent: &str,
    name: &str,
) -> String {
    let session = attach_tmux(
        lease.clone(),
        app.state(),
        parent.into(),
        Some("chat-a".into()),
        name.into(),
        80,
        24,
        Channel::new(|_| Ok(())),
    )
    .await
    .unwrap()
    .into_inner()
    .unwrap()
    .session_id;
    chat_fixture_adopt(app, lease, &session).await;
    session
}
async fn chat_fixture_adopt(
    app: &tauri::App<tauri::test::MockRuntime>,
    lease: &AccessLease,
    session: &str,
) {
    adopt_session(lease.clone(), app.state(), app.state(), session.into())
        .await
        .unwrap()
        .into_inner()
        .unwrap();
}
async fn chat_fixture_bind(
    app: &tauri::App<tauri::test::MockRuntime>,
    lease: &AccessLease,
    session: &str,
    source: &serde_json::Value,
) -> serde_json::Value {
    let snapshot = chat_fixture_call(app, lease, session, serde_json::json!({"kind":"snapshot"}))
        .await
        .unwrap();
    chat_fixture_call(
        app,
        lease,
        session,
        serde_json::json!({"kind":"bind","source":source,"destination":snapshot["destination"]}),
    )
    .await
    .unwrap()
}

/// A pane command that puts the tty in raw mode and records everything `program` receives into `output`.
fn raw_command(program: &std::path::Path, output: &std::path::Path) -> String {
    format!(
        "stty raw -echo; exec {} > {}",
        quote(program.to_str().unwrap()),
        quote(output.to_str().unwrap())
    )
}

/// Releases a held input after its pane was replaced and checks it was refused without reaching the replacement.
async fn release_refused_input<T>(
    release: tokio::sync::oneshot::Sender<()>,
    pending: tokio::task::JoinHandle<Result<T>>,
    replacement: &std::path::Path,
) {
    release.send(()).unwrap();
    assert!(pending.await.unwrap().is_err());
    assert!(fs::read(replacement).unwrap().is_empty());
}

async fn chat_fixture_bytes(path: &std::path::Path, expected: &[u8]) {
    timeout(BOUND, async {
        loop {
            if tokio::fs::read(path).await.ok().as_deref() == Some(expected) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("exact owned terminal input bytes");
}
async fn chat_fixture_workload_unchanged(
    servers: &NamedServers<'_>,
    others: &[std::path::PathBuf],
    process: &str,
) {
    for path in others {
        assert!(tokio::fs::read(path).await.unwrap().is_empty());
    }
    assert_eq!(
        servers.direct(
            "chat-a",
            &["display-message", "-p", "-t", "%0", "#{pane_pid}"]
        ),
        process
    );
}
async fn chat_fixture_rejected(
    app: &tauri::App<tauri::test::MockRuntime>,
    lease: &AccessLease,
    session: &str,
    action: serde_json::Value,
    output: &std::path::Path,
    expected: &[u8],
) {
    assert!(chat_fixture_call(app, lease, session, action)
        .await
        .is_err());
    assert_eq!(tokio::fs::read(output).await.unwrap().as_slice(), expected);
}

#[tokio::test]
#[ignore = "requires owned local OpenSSH sshd and tmux 3.4+; explicit terminal-input acceptance"]
async fn real_tmux_chat_original_display_namespace_bytes_and_retirement() {
    timeout(Duration::from_secs(30), chat_input_probe())
        .await
        .expect("bounded tmux input fixture");
}
#[tokio::test]
#[ignore = "requires owned OpenSSH and tmux 3.4+; native rewind cancellation"]
async fn real_tmux_rewind_cancel_requires_the_live_codex_footer() {
    rewind_does_not_reach_a_replaced_program(false).await;
    rewind_does_not_reach_a_replaced_program(true).await;
}

async fn rewind_does_not_reach_a_replaced_program(replace_during_confirm: bool) {
    use serde_json::json;
    let f = Fixture::new().await;
    let servers = NamedServers {
        fixture: &f,
        names: vec!["chat-a".into()],
    };
    let program = f.dir.path().join("codex");
    let output = f.dir.path().join("cancel-input");
    fs::copy("/usr/bin/cat", &program).unwrap();
    assert_eq!(
        servers.direct(
            "chat-a",
            &[
                "new-session",
                "-d",
                "-s",
                "recorded",
                "-P",
                "-F",
                "#{pane_id}",
                &raw_command(&program, &output)
            ]
        ),
        "%0"
    );
    timeout(BOUND, async {
        while !output.exists()
            || servers.direct(
                "chat-a",
                &[
                    "display-message",
                    "-p",
                    "-t",
                    "%0",
                    "#{pane_current_command}",
                ],
            ) != "codex"
        {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    let tty = servers.direct(
        "chat-a",
        &["display-message", "-p", "-t", "%0", "#{pane_tty}"],
    );
    let (state, app, _access, lease) = chat_fixture_app(f.dir.path().join("rewind-config"));
    let parent = f.neutral(&state, &lease).await;
    chat_fixture_adopt(&app, &lease, &parent.session_id).await;
    let child = chat_fixture_attach(&app, &lease, &parent.session_id, "recorded").await;
    let seen = [
        "Recorded prompt one",
        "Recorded prompt two",
        "  Browsing transcript · ←→/hl prompts · ↵ rewind · esc back",
    ];
    async fn paint(servers: &NamedServers<'_>, tty: &str, rows: &[&str]) {
        fs::write(tty, format!("\x1b[2J\x1b[H{}", rows.join("\r\n"))).unwrap();
        timeout(BOUND, async {
            while !servers
                .direct("chat-a", &["capture-pane", "-p", "-t", "%0"])
                .lines()
                .any(|line| line.trim_end() == *rows.last().unwrap())
            {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
    }
    paint(&servers, &tty, &seen).await;
    let source = json!({"agent":"codex","path":"/owned/reported","view":"conversation","inlineImages":false});
    let bound = chat_fixture_bind(&app, &lease, &child, &source).await;
    let cancel = |operation| json!({"kind":"input","receipt":bound["receipt"],"source":source,"operation":operation,"input":{"kind":"rewind","key":"cancel","seen":seen}});
    let delivered = chat_fixture_call(&app, &lease, &child, cancel(1))
        .await
        .unwrap();
    assert_eq!(delivered, json!({"kind":"delivered","nextOperation":2}));
    chat_fixture_bytes(&output, b"\x1b").await;
    paint(
        &servers,
        &tty,
        &["Ordinary prompt", "nothing to dismiss", "› Ask Codex"],
    )
    .await;
    chat_fixture_rejected(&app, &lease, &child, cancel(2), &output, b"\x1b").await;
    let transcript = ["› Recorded prompt one", "› Recorded prompt two", seen[2]];
    let styled = [
        "› \x1b[7mRecorded prompt one\x1b[0m",
        transcript[1],
        transcript[2],
    ];
    paint(&servers, &tty, &styled).await;
    let confirm = |operation, expected| {
        json!({
            "kind":"input", "receipt":bound["receipt"], "source":source, "operation":operation,
            "input":{"kind":"rewind","key":"confirm","seen":transcript,"expected":expected}
        })
    };
    chat_fixture_rejected(
        &app,
        &lease,
        &child,
        confirm(2, "Recorded prompt two"),
        &output,
        b"\x1b",
    )
    .await;
    let delivered = chat_fixture_call(&app, &lease, &child, confirm(2, "Recorded prompt one"))
        .await
        .unwrap();
    assert_eq!(delivered, json!({"kind":"delivered","nextOperation":3}));
    chat_fixture_bytes(&output, b"\x1b\r").await;
    let action = if replace_during_confirm {
        paint(&servers, &tty, &styled).await;
        confirm(3, "Recorded prompt one")
    } else {
        paint(&servers, &tty, &seen).await;
        cancel(3)
    };
    let native = state.session(&child).await.unwrap();
    let binding = native.bindings.tmux.lock().unwrap().clone().unwrap();
    let (release, pending) = binding
        .fixture_held_input(&lease, native.cancel.subscribe(), action)
        .await;
    let replacement = f.dir.path().join("replacement");
    servers.direct(
        "chat-a",
        &[
            "respawn-pane",
            "-k",
            "-t",
            "%0",
            &raw_command(std::path::Path::new("/usr/bin/cat"), &replacement),
        ],
    );
    timeout(BOUND, async {
        while !replacement.exists()
            || servers.direct(
                "chat-a",
                &[
                    "display-message",
                    "-p",
                    "-t",
                    "%0",
                    "#{pane_current_command}",
                ],
            ) != "cat"
        {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    release_refused_input(release, pending, &replacement).await;
    chat_fixture_bytes(&output, b"\x1b\r").await;
    disconnect(app.state(), child).await.unwrap();
}

async fn chat_input_probe() {
    use serde_json::json;
    let f = Fixture::new().await;
    let servers = NamedServers {
        fixture: &f,
        names: vec!["chat-a".into(), "chat-b".into()],
    };
    let outputs = [
        f.dir.path().join("selected-input"),
        f.dir.path().join("other-server-input"),
        f.dir.path().join("other-window-input"),
    ];
    for (name, path) in servers.names.iter().zip(outputs.iter()) {
        assert_eq!(
            servers.direct(
                name,
                &[
                    "new-session",
                    "-d",
                    "-s",
                    "recorded",
                    "-P",
                    "-F",
                    "#{pane_id}",
                    &format!(
                        "stty raw -echo; exec cat > {}",
                        quote(path.to_str().unwrap())
                    )
                ]
            ),
            "%0"
        );
    }
    let other = servers.direct(
        "chat-a",
        &[
            "new-window",
            "-d",
            "-t",
            "$0",
            "-P",
            "-F",
            "#{window_id}",
            &format!(
                "stty raw -echo; exec cat > {}",
                quote(outputs[2].to_str().unwrap())
            ),
        ],
    );
    servers.direct(
        "chat-a",
        &["new-session", "-d", "-s", "spectator", "-t", "recorded"],
    );
    servers.direct(
        "chat-a",
        &["select-window", "-t", &format!("spectator:{other}")],
    );
    timeout(BOUND, async {
        loop {
            if outputs.iter().all(|path| path.exists()) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("owned raw cat workloads ready");
    let (state, app, access, lease) = chat_fixture_app(f.dir.path().join("chat-config"));
    let parent = f.neutral(&state, &lease).await;
    let spectator = chat_fixture_attach(&app, &lease, &parent.session_id, "spectator").await;
    chat_fixture_adopt(&app, &lease, &parent.session_id).await;
    let child = chat_fixture_attach(&app, &lease, &parent.session_id, "recorded").await;
    servers.direct(
        "chat-a",
        &["rename-window", "-t", "@0", "Selected history | 界"],
    );
    let shown = chat_fixture_call(&app, &lease, &child, json!({"kind":"snapshot"}))
        .await
        .unwrap();
    assert_eq!(shown["sessionName"], "recorded");
    assert_eq!(shown["windowName"], "Selected history | 界");
    assert_eq!(shown["paneIndex"], 0);
    // The program the pane runs, which names an agent that has not reported yet.
    assert_eq!(shown["paneCommand"], "cat");
    let original_process = servers.direct(
        "chat-a",
        &["display-message", "-p", "-t", "%0", "#{pane_pid}"],
    );
    let source = json!({"agent":"claude","path":"/owned/reported history ","view":"conversation","inlineImages":false});
    eprintln!("tmux chat stage: initial binding");
    let bound = chat_fixture_bind(&app, &lease, &child, &source).await;
    assert_eq!(bound["destination"]["paneId"], "%0");
    assert_eq!(bound["nextOperation"], 1);
    let send = |receipt: &serde_json::Value, operation: u32, input: serde_json::Value| json!({"kind":"input","receipt":receipt,"source":source,"operation":operation,"input":input});
    let text = "hé 世界; '$#{pane_id}\\";
    let delivered = chat_fixture_call(
        &app,
        &lease,
        &child,
        send(&bound["receipt"], 1, json!({"kind":"send","text":text})),
    )
    .await
    .unwrap();
    assert_eq!(delivered, json!({"kind":"delivered","nextOperation":2}));
    let stopped = chat_fixture_call(
        &app,
        &lease,
        &child,
        send(&bound["receipt"], 2, json!({"kind":"request_stop"})),
    )
    .await
    .unwrap();
    assert_eq!(stopped, json!({"kind":"delivered","nextOperation":3}));
    let mut expected = format!("{text}\r\u{1b}").into_bytes();
    chat_fixture_bytes(&outputs[0], &expected).await;
    chat_fixture_workload_unchanged(&servers, &outputs[1..], &original_process).await;
    assert_eq!(
        servers
            .direct("chat-a", &["list-panes", "-a", "-F", "#{pane_id}"])
            .lines()
            .collect::<std::collections::HashSet<_>>()
            .len(),
        2
    );
    // Duplicate operation cannot submit again and retires its input receipt.
    eprintln!("tmux chat stage: duplicate operation");
    assert!(chat_fixture_call(
        &app,
        &lease,
        &child,
        send(&bound["receipt"], 2, json!({"kind":"request_stop"}))
    )
    .await
    .is_err());
    assert_eq!(tokio::fs::read(&outputs[0]).await.unwrap(), expected);
    // Each reader context delivers only to this same explicitly confirmed
    // synthetic workload. These labels never prove a live provider identity.
    eprintln!("tmux chat stage: all reader sources and database selectors");
    for &agent in crate::tmux_jump::chat::READER_FIXTURE_IDS {
        let mut context =
            json!({"agent":agent,"path":"/owned/shared.db","view":"records","inlineImages":false});
        if matches!(agent, "hermes" | "opencode" | "crush" | "openclaw") {
            context["transcriptSessionId"] = "literal-session-A".into();
        }
        let mut current = chat_fixture_bind(&app, &lease, &child, &context).await;
        assert_eq!(current["destination"]["paneId"], "%0");
        if matches!(agent, "hermes" | "opencode" | "crush" | "openclaw") {
            let mut different = context.clone();
            different["transcriptSessionId"] = "literal-session-B".into();
            chat_fixture_rejected(&app, &lease, &child, json!({"kind":"input","receipt":current["receipt"],"source":different,"operation":1,"input":{"kind":"send","text":"forbidden-selector"}}), &outputs[0], &expected).await;
            current = chat_fixture_bind(&app, &lease, &child, &context).await;
        }
        let literal = format!("{agent}: literal 界");
        let delivered = chat_fixture_call(&app, &lease, &child, json!({"kind":"input","receipt":current["receipt"],"source":context,"operation":1,"input":{"kind":"send","text":literal}})).await.unwrap();
        assert_eq!(delivered, json!({"kind":"delivered","nextOperation":2}));
        expected.extend_from_slice(format!("{literal}\r").as_bytes());
        chat_fixture_bytes(&outputs[0], &expected).await;
        let stop = json!({"kind":"input","receipt":current["receipt"],"source":context,"operation":2,"input":{"kind":"request_stop"}});
        // Grok Build is stopped only on its recorded running turn, which this pane does not draw.
        if agent == "grok-acp" {
            chat_fixture_rejected(&app, &lease, &child, stop, &outputs[0], &expected).await;
            continue;
        }
        let stopped = chat_fixture_call(&app, &lease, &child, stop).await.unwrap();
        assert_eq!(stopped, json!({"kind":"delivered","nextOperation":3}));
        expected.push(0x1b);
        chat_fixture_bytes(&outputs[0], &expected).await;
    }
    // OpenCode drops a short prompt written as a burst of keys, so its prompt arrives as one bracketed paste and Enter;
    // every other agent keeps getting the keys. The pane asks for bracketed paste the way an agent TUI does.
    eprintln!("tmux chat stage: OpenCode prompt as a paste");
    let paste_tty = servers.direct(
        "chat-a",
        &["display-message", "-p", "-t", "%0", "#{pane_tty}"],
    );
    std::fs::write(&paste_tty, "\x1b[?2004h").unwrap();
    for (agent, text, arrives) in [
        (
            "opencode",
            "hello opencode",
            "\x1b[200~hello opencode\x1b[201~\r",
        ),
        ("claude", "hello claude", "hello claude\r"),
    ] {
        let mut context = json!({"agent":agent,"path":"/owned/shared.db","view":"conversation","inlineImages":false});
        if agent == "opencode" {
            context["transcriptSessionId"] = "literal-session-A".into();
        }
        let current = chat_fixture_bind(&app, &lease, &child, &context).await;
        let delivered = chat_fixture_call(&app, &lease, &child, json!({"kind":"input","receipt":current["receipt"],"source":context,"operation":1,"input":{"kind":"send","text":text}})).await.unwrap();
        assert_eq!(delivered, json!({"kind":"delivered","nextOperation":2}));
        expected.extend_from_slice(arrives.as_bytes());
        chat_fixture_bytes(&outputs[0], &expected).await;
    }
    std::fs::write(&paste_tty, "\x1b[?2004l").unwrap();
    // A prompt past `send`'s 4 KiB arrives intact as one paste and one Enter, assembled over several tmux commands;
    // one past the bound, or too short for this kind, reaches nothing.
    eprintln!("tmux chat stage: long prompt");
    let long = (0..700)
        .map(|line| format!("line {line} 世界 '$x' #{{pane_id}} \\\n"))
        .collect::<String>();
    assert!(
        (20 * 1024..=24 * 1024).contains(&long.len()),
        "{}",
        long.len()
    );
    let current = chat_fixture_bind(&app, &lease, &child, &source).await;
    for text in ["x".repeat(4096), "x".repeat(64 * 1024 + 1)] {
        chat_fixture_rejected(
            &app,
            &lease,
            &child,
            send(
                &current["receipt"],
                1,
                json!({"kind":"send_long","text":text}),
            ),
            &outputs[0],
            &expected,
        )
        .await;
    }
    let current = chat_fixture_bind(&app, &lease, &child, &source).await;
    let delivered = chat_fixture_call(
        &app,
        &lease,
        &child,
        send(
            &current["receipt"],
            1,
            json!({"kind":"send_long","text":long}),
        ),
    )
    .await
    .unwrap();
    assert_eq!(delivered, json!({"kind":"delivered","nextOperation":2}));
    expected.extend_from_slice(format!("{long}\r").as_bytes());
    chat_fixture_bytes(&outputs[0], &expected).await;
    assert!(
        servers.direct("chat-a", &["list-buffers"]).is_empty(),
        "the private buffer is gone"
    );
    eprintln!("tmux chat stage: claimed startup prompt at dispatch cutoff");
    let source_startup = json!({
        "agent":"claude", "path":uuid::Uuid::new_v4().to_string(), "view":"conversation",
        "inlineImages":false, "startup":true,
    });
    let native = state.session(&child).await.unwrap();
    let binding = native.bindings.tmux.lock().unwrap().clone().unwrap();
    let sentinel = f.dir.path().join("claim #{pane_id} ' proof");
    let claim = format!("test -f {0} && rm {0}", quote(sentinel.to_str().unwrap()),);
    let bind = || {
        binding.fixture_startup_bind(
            &lease,
            native.cancel.subscribe(),
            source_startup.clone(),
            original_process.parse().unwrap(),
            claim.clone(),
        )
    };
    let startup_send = |bound: &serde_json::Value, kind: &str, text: &str| {
        json!({
            "kind":"input", "receipt":bound["receipt"], "source":source_startup,
            "operation":1, "input":{"kind":kind,"text":text},
        })
    };
    let bound = bind().await.unwrap();
    std::fs::write(&sentinel, b"").unwrap();
    let (release, pending) = binding
        .fixture_held_input(
            &lease,
            native.cancel.subscribe(),
            startup_send(&bound, "send", "old process"),
        )
        .await;
    std::fs::remove_file(&sentinel).unwrap();
    release.send(()).unwrap();
    assert!(pending.await.unwrap().is_err());
    chat_fixture_bytes(&outputs[0], &expected).await;

    let bound = bind().await.unwrap();
    std::fs::write(&sentinel, b"").unwrap();
    let startup_long = "long first line\n世界 ".repeat(400);
    let action = startup_send(&bound, "send_long", &startup_long);
    let delivered = chat_fixture_call(&app, &lease, &child, action.clone())
        .await
        .unwrap();
    assert_eq!(delivered, json!({"kind":"delivered","nextOperation":2}));
    expected.extend_from_slice(format!("{startup_long}\r").as_bytes());
    chat_fixture_bytes(&outputs[0], &expected).await;
    assert!(!sentinel.exists());
    chat_fixture_rejected(&app, &lease, &child, action, &outputs[0], &expected).await;
    let rebound = bind().await.unwrap();
    chat_fixture_rejected(
        &app,
        &lease,
        &child,
        startup_send(&rebound, "send", "duplicate"),
        &outputs[0],
        &expected,
    )
    .await;
    assert!(servers.direct("chat-a", &["list-buffers"]).is_empty());

    // The mode cycle is one Shift+Tab, and its reply carries the mode the status line shows afterwards. The workload
    // draws nothing itself, so the screen is written to the pane's terminal; words above the status line count for nothing.
    eprintln!("tmux chat stage: mode cycle and read-back");
    let tty = servers.direct(
        "chat-a",
        &["display-message", "-p", "-t", "%0", "#{pane_tty}"],
    );
    let draw = |text: &str| std::fs::write(&tty, text).unwrap();
    let current = chat_fixture_bind(&app, &lease, &child, &source).await;
    draw("\x1b[2J\x1b[Hauto mode on\r\n\r\n  \u{23f5}\u{23f5} accept edits on (shift+tab to cycle)\r\n");
    let cycled = chat_fixture_call(
        &app,
        &lease,
        &child,
        send(&current["receipt"], 1, json!({"kind":"cycle_mode"})),
    )
    .await
    .unwrap();
    assert_eq!(
        cycled,
        json!({"kind":"delivered","nextOperation":2,"mode":"acceptEdits"})
    );
    expected.extend_from_slice(b"\x1b[Z");
    chat_fixture_bytes(&outputs[0], &expected).await;
    draw("\x1b[2J\x1b[H  ? for shortcuts\r\n");
    let unknown = chat_fixture_call(
        &app,
        &lease,
        &child,
        send(&current["receipt"], 2, json!({"kind":"cycle_mode"})),
    )
    .await
    .unwrap();
    assert_eq!(
        unknown,
        json!({"kind":"delivered","nextOperation":3,"mode":"unconfirmed"})
    );
    expected.extend_from_slice(b"\x1b[Z");
    chat_fixture_bytes(&outputs[0], &expected).await;
    chat_fixture_workload_unchanged(&servers, &outputs[1..], &original_process).await;
    disconnect(app.state(), child).await.unwrap();
    // No automatic bind after retirement. Reattach here exercises a fresh
    // native display/client rather than accidentally inheriting old authority.
    eprintln!("tmux chat stage: move after preflight");
    let child = chat_fixture_attach(&app, &lease, &parent.session_id, "recorded").await;
    let bound = chat_fixture_bind(&app, &lease, &child, &source).await;
    // Hold AFTER real preflight: move only the original display to another
    // session, leaving the retained control client on its old session/pane.
    let native = state.session(&child).await.unwrap();
    let binding = native.bindings.tmux.lock().unwrap().clone().unwrap();
    let clients = servers.direct(
        "chat-a",
        &[
            "list-clients",
            "-F",
            "#{session_id}|#{client_control_mode}|#{client_tty}",
        ],
    );
    let selected = clients
        .lines()
        .filter_map(|row| row.strip_prefix("$0|0|"))
        .collect::<Vec<_>>();
    assert_eq!(selected.len(), 1);
    let (release, pending) = binding
        .fixture_held_input(
            &lease,
            native.cancel.subscribe(),
            send(
                &bound["receipt"],
                1,
                json!({"kind":"send","text":"forbidden"}),
            ),
        )
        .await;
    servers.direct(
        "chat-a",
        &["switch-client", "-c", selected[0], "-t", "spectator"],
    );
    release.send(()).unwrap();
    assert!(pending.await.unwrap().is_err());
    assert_eq!(tokio::fs::read(&outputs[0]).await.unwrap(), expected);
    assert!(tokio::fs::read(&outputs[2]).await.unwrap().is_empty());
    disconnect(app.state(), child).await.unwrap();
    servers.direct("chat-a", &["select-window", "-t", "$0:@0"]);
    let child = chat_fixture_attach(&app, &lease, &parent.session_id, "recorded").await;
    let bound = chat_fixture_bind(&app, &lease, &child, &source).await;
    access.lock().unwrap();
    access.authorize(access.generation().unwrap()).unwrap();
    let renewed = crate::ssh::test_support::ready_lease(&access);
    chat_fixture_rejected(
        &app,
        &renewed,
        &child,
        send(&bound["receipt"], 1, json!({"kind":"request_stop"})),
        &outputs[0],
        &expected,
    )
    .await;
    // A cancelled admitted Input queued behind owned work must retire its
    // receipt even though the actor has not begun that Input's preflight.
    eprintln!("tmux chat stage: fresh confirmation after relock");
    let bound = chat_fixture_bind(&app, &renewed, &child, &source).await;
    let native = state.session(&child).await.unwrap();
    let binding = native.bindings.tmux.lock().unwrap().clone().unwrap();
    let (ready, release, holding) =
        binding.fixture_gate(renewed.clone(), native.cancel.subscribe(), false);
    timeout(BOUND, ready).await.unwrap().unwrap();
    let pending = binding.fixture_call(
        renewed.clone(),
        native.cancel.subscribe(),
        send(&bound["receipt"], 1, json!({"kind":"request_stop"})),
    );
    timeout(BOUND, async {
        while binding.fixture_queue_depth() == 0 {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    pending.abort();
    let _ = pending.await;
    release.send(()).unwrap();
    holding.await.unwrap().unwrap();
    timeout(BOUND, async {
        while binding.fixture_input_pending() {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    chat_fixture_rejected(
        &app,
        &renewed,
        &child,
        send(&bound["receipt"], 1, json!({"kind":"request_stop"})),
        &outputs[0],
        &expected,
    )
    .await;
    for (enable, disable) in [
        (
            vec!["set-window-option", "-t", "@0", "synchronize-panes", "on"],
            vec!["set-window-option", "-t", "@0", "synchronize-panes", "off"],
        ),
        (
            vec!["copy-mode", "-t", "%0"],
            vec!["send-keys", "-t", "%0", "-X", "cancel"],
        ),
    ] {
        eprintln!("tmux chat stage: mode or synchronization rejection");
        let bound = chat_fixture_bind(&app, &renewed, &child, &source).await;
        servers.direct("chat-a", &enable);
        assert!(chat_fixture_call(
            &app,
            &renewed,
            &child,
            send(&bound["receipt"], 1, json!({"kind":"request_stop"}))
        )
        .await
        .is_err());
        servers.direct("chat-a", &disable);
        assert_eq!(tokio::fs::read(&outputs[0]).await.unwrap(), expected);
    }
    let bound = chat_fixture_bind(&app, &renewed, &child, &source).await;
    let mut mismatched = send(&bound["receipt"], 1, json!({"kind":"request_stop"}));
    mismatched["source"]["path"] = "/other".into();
    assert!(chat_fixture_call(&app, &renewed, &child, mismatched)
        .await
        .is_err());
    assert_eq!(tokio::fs::read(&outputs[0]).await.unwrap(), expected);
    // Explicit input is frozen at native admission. An actor-queued Release
    // retires FUTURE authority, not that already-admitted terminal input.
    eprintln!("tmux chat stage: admitted intent and queued release");
    let bound = chat_fixture_bind(&app, &renewed, &child, &source).await;
    let (release, pending) = binding
        .fixture_held_input(
            &renewed,
            native.cancel.subscribe(),
            send(&bound["receipt"], 1, json!({"kind":"send","text":"once"})),
        )
        .await;
    let released = binding.fixture_call(
        renewed.clone(),
        native.cancel.subscribe(),
        json!({"kind":"release","receipt":bound["receipt"]}),
    );
    timeout(BOUND, async {
        while binding.fixture_queue_depth() == 0 {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    release.send(()).unwrap();
    pending.await.unwrap().unwrap();
    released.await.unwrap().unwrap();
    expected.extend_from_slice(b"once\r");
    chat_fixture_bytes(&outputs[0], &expected).await;
    assert!(chat_fixture_call(
        &app,
        &renewed,
        &child,
        send(&bound["receipt"], 2, json!({"kind":"request_stop"}))
    )
    .await
    .is_err());
    let bound = chat_fixture_bind(&app, &renewed, &child, &source).await;
    eprintln!("tmux chat stage: server EOF");
    servers.kill_server("chat-a");
    chat_fixture_rejected(
        &app,
        &renewed,
        &child,
        send(&bound["receipt"], 1, json!({"kind":"request_stop"})),
        &outputs[0],
        &expected,
    )
    .await;
    assert!(tokio::fs::read(&outputs[1]).await.unwrap().is_empty());
    disconnect(app.state(), child).await.unwrap();
    disconnect(app.state(), spectator).await.unwrap();
    disconnect(app.state(), parent.session_id).await.unwrap();
    assert!(state.sessions.lock().await.is_empty());
}

// Exercise the same native attach boundary as saved-workspace restoration, without
// borrowing the fixture's original connection or its AppState.
async fn reconnect_display(
    app: &tauri::App<tauri::test::MockRuntime>,
    lease: &AccessLease,
    handle: Arc<SshHandle>,
    server: &str,
    name: &str,
) -> (String, mpsc::UnboundedReceiver<serde_json::Value>) {
    let state = app.state::<AppState>();
    let (channel, initial) = open_terminal_for(&handle, lease, 80, 24, Some("exec cat".into()))
        .await
        .unwrap();
    let parent = spawn_terminal(
        &state,
        lease.clone(),
        handle,
        channel,
        initial,
        Channel::new(|_| Ok(())),
    )
    .await
    .unwrap();
    let (events, receiver) = super::test_support::json_events();
    let child = attach_tmux(
        lease.clone(),
        state,
        parent.session_id,
        Some(server.into()),
        name.into(),
        80,
        24,
        events,
    )
    .await
    .unwrap()
    .into_inner()
    .unwrap()
    .session_id;
    (child, receiver)
}

async fn assert_reconnected_output(
    app: &tauri::App<tauri::test::MockRuntime>,
    id: &str,
    events: &mut mpsc::UnboundedReceiver<serde_json::Value>,
    selected: &str,
    other: &str,
) {
    let bytes = owned_terminal_output(app, id, events, b":FRAME-END").await;
    let output = String::from_utf8_lossy(&bytes);
    assert!(
        output.contains(selected),
        "restored display must contain the selected server token and actual pane PID"
    );
    assert!(
        !output.contains(other),
        "restored display must not contain the other colliding server token/PID"
    );
}

#[tokio::test]
#[ignore = "requires owned local OpenSSH sshd and tmux; fresh authenticated restoration acceptance"]
async fn real_tmux_jump_fresh_ssh_restores_same_durable_named_pane() {
    let mut f = Fixture::new().await;
    let original = f.handle.take().unwrap();
    let old_handle = Arc::downgrade(&original);
    let saved_server = "世界 '$(printf NO);";
    let mut servers = NamedServers {
        fixture: &f,
        names: vec![saved_server.into(), "other".into()],
    };
    let tokens = [
        uuid::Uuid::new_v4().simple().to_string(),
        uuid::Uuid::new_v4().simple().to_string(),
    ];
    for (name, token) in servers.names.iter().zip(&tokens) {
        let workload = format!("i=0; while :; do i=$((i+1)); printf 'DISPLAY:{token}:%s:%s:FRAME-END\\n' \"$$\" \"$i\"; sleep 0.05; done");
        assert_eq!(
            servers.direct(
                name,
                &[
                    "new-session",
                    "-d",
                    "-s",
                    "same",
                    "-P",
                    "-F",
                    "#{session_id}:#{window_id}:#{pane_id}",
                    &workload
                ]
            ),
            "$0:@0:%0"
        );
    }
    let identity = |server: &str| {
        servers.direct(
            server,
            &[
                "display-message",
                "-p",
                "-t",
                "%0",
                "#{pid}:#{session_id}:#{window_id}:#{pane_id}:#{pane_pid}",
            ],
        )
    };
    let selected_identity = identity(saved_server);
    let other_identity = identity("other");
    let selected_output = format!(
        "DISPLAY:{}:{}:",
        tokens[0],
        selected_identity.rsplit(':').next().unwrap()
    );
    let other_output = format!(
        "DISPLAY:{}:{}:",
        tokens[1],
        other_identity.rsplit(':').next().unwrap()
    );
    let owned_pids = [&selected_identity, &other_identity]
        .into_iter()
        .flat_map(|identity| {
            let fields = identity.split(':').collect::<Vec<_>>();
            [
                fields[0].parse::<i32>().unwrap(),
                fields[4].parse::<i32>().unwrap(),
            ]
        })
        .collect::<Vec<_>>();
    let mut diagnostics = teardown::Processes::capture(&owned_pids);
    diagnostics.remember_ssh_anchor(f.daemon.0.id() as i32);
    let authority = AccessState::disabled();
    let lease = authority.lease(None).unwrap();
    let first = tauri::test::mock_app();
    first.manage(AppState::new(f.dir.path().join("first-lifetime")).unwrap());
    first.manage(crate::local::LocalState::default());
    let (child, mut first_events) =
        reconnect_display(&first, &lease, original, saved_server, "same").await;
    assert_reconnected_output(
        &first,
        &child,
        &mut first_events,
        &selected_output,
        &other_output,
    )
    .await;
    let first_state = first.state::<AppState>();
    let snapshot = snapshot_value(&first, &lease, &child).await;
    let saved_name = snapshot["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|session| session["name"] == "same")
        .unwrap()["restoreName"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(saved_name, "same");
    diagnostics
        .remember_clients(0, servers.command(saved_server))
        .await;
    let original_transport = first_state
        .session(&child)
        .await
        .unwrap()
        .handle
        .handle
        .clone();
    first_state.cancel_for_renderer_rebind().await;
    timeout(BOUND, async {
        while !original_transport.is_closed() {
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("original SSH transport must actually close");
    assert!(first_state.sessions.lock().await.is_empty());
    assert!(first_state.retiring.lock().await.is_empty());
    let mut initial_retirement_phase = "wrapper";
    let initial_task_pending = timeout(
        BOUND,
        retire_transport(old_handle, original_transport, &mut initial_retirement_phase),
    )
    .await
    .unwrap_or_else(|error| panic!("initial owned transport must retire before reauthentication: {error:?}; phase={initial_retirement_phase}"));
    eprintln!("initial SSH retirement: wrapper_retired=true task_pending_after_wrapper_drop={initial_task_pending} task_completed=true");
    drop(first);
    drop(lease);
    drop(authority);
    assert_eq!(identity(saved_server), selected_identity);
    assert_eq!(identity("other"), other_identity);
    let before = servers.direct(saved_server, &["capture-pane", "-p", "-t", "%0"]);
    timeout(BOUND, async {
        while servers.direct(saved_server, &["capture-pane", "-p", "-t", "%0"]) == before {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("durable workload must advance without any original SSH connection");
    let authority = AccessState::disabled();
    let lease = authority.lease(None).unwrap();
    let second = tauri::test::mock_app();
    second.manage(AppState::new(f.dir.path().join("second-lifetime")).unwrap());
    second.manage(crate::local::LocalState::default());
    // authenticate() checks the saved exact host fingerprint and authenticates the
    // fixture's ephemeral private key against the real owned OpenSSH server.
    let fresh = f.fresh_handle(&second.state()).await;
    assert!(!fresh.is_closed());
    let fresh_weak = Arc::downgrade(&fresh);
    let fresh_transport = fresh.handle.clone();
    let (restored, mut restored_events) =
        reconnect_display(&second, &lease, fresh, saved_server, &saved_name).await;
    assert_reconnected_output(
        &second,
        &restored,
        &mut restored_events,
        &selected_output,
        &other_output,
    )
    .await;
    assert_ne!(restored, child);
    let native = second.state::<AppState>().session(&restored).await.unwrap();
    assert_eq!(
        crate::tmux_server::for_session(&native.bindings, None, None).unwrap(),
        crate::tmux_server::TmuxServer::parse(Some(saved_server)).unwrap()
    );
    drop(native);
    snapshot_value(&second, &lease, &restored).await;
    assert_eq!(identity(saved_server), selected_identity);
    assert_eq!(identity("other"), other_identity);
    diagnostics
        .remember_clients(1, servers.command(saved_server))
        .await;
    // Queue nearly the actor's idle budget of control notifications right before
    // teardown, so the control client still has output pending when it retires.
    let burst = f.dir.path().join("control-burst.conf");
    fs::write(
        &burst,
        format!("rename-window -t %0 {}\n", "q".repeat(1024)).repeat(800),
    )
    .unwrap();
    servers.direct(saved_server, &["source-file", burst.to_str().unwrap()]);
    second
        .state::<AppState>()
        .cancel_for_renderer_rebind()
        .await;
    let mut retirement_phase = "wrapper";
    let task_pending = timeout(
        BOUND,
        retire_transport(fresh_weak, fresh_transport, &mut retirement_phase),
    )
    .await
    .unwrap_or_else(|error| panic!("fresh owned transport must retire during teardown: {error:?}; phase={retirement_phase}"));
    eprintln!("fresh SSH retirement: wrapper_retired=true task_pending_after_wrapper_drop={task_pending} task_completed=true");
    diagnostics.clients(servers.command(saved_server)).await;
    // Closing an SSH connection with output queued for a control client leaves
    // tmux 3.4 a client it never releases (tmux/tmux#5444). The product ends
    // control mode first; retirement only keeps a regression from leaking.
    let orphans = diagnostics
        .retire_orphaned_controls(BOUND)
        .await
        .unwrap_or_else(|kind| panic!("only orphaned owned control clients may remain after SSH retirement: {kind}; processes(before,after)={}; fresh_peer={}", diagnostics.failure(), diagnostics.fresh_peer()));
    eprintln!("orphaned tmux control clients retired before kill-server: {orphans}");
    diagnostics.before_stop();
    let cleanup = servers.stop();
    drop(servers);
    for pid in owned_pids {
        retired_process(pid).await
        .unwrap_or_else(|error| panic!("owned tmux server/workload must exit during teardown: {error:?}; cleanup={cleanup:?}; processes(before,after)={}; fresh_peer={}", diagnostics.failure(), diagnostics.fresh_peer()));
    }
    f.stop_listener().await;
    assert_eq!(
        orphans, 0,
        "product SSH retirement must end tmux control mode before closing the transport"
    );
}

fn snapshot_failure(error: GuardedError<SshError>) -> ! {
    let category = match error.into_inner() {
        Err(_) => "access_changed",
        Ok(error) => match error.kind() {
            "tmux_stale" => "tmux_stale",
            "tmux_unavailable" => "tmux_unavailable",
            "tmux_protocol" => "tmux_protocol",
            "tmux_pane_gone" => "tmux_pane_gone",
            _ => "other",
        },
    };
    panic!("owned tmux snapshot failed: {category}");
}

#[test]
fn snapshot_failure_reports_only_fixed_categories() {
    let (access, lease) = unlocked_authority();
    let diagnostic = |error| {
        let panic =
            std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| snapshot_failure(error)))
                .expect_err("snapshot errors must fail the fixture");
        panic.downcast_ref::<String>().unwrap().clone()
    };
    assert_eq!(
        diagnostic(lease.error(SshError::new("tmux_stale", "private detail"))),
        "owned tmux snapshot failed: tmux_stale"
    );
    assert_eq!(
        diagnostic(lease.error(SshError::new("private kind", "private detail"))),
        "owned tmux snapshot failed: other"
    );
    let revoked = lease.error(SshError::new("tmux_stale", "private detail"));
    access.lock().unwrap();
    assert_eq!(
        diagnostic(revoked),
        "owned tmux snapshot failed: access_changed"
    );
}

/// `tmux_jump_snapshot` as the renderer calls it, serialized.
async fn snapshot_value<M: tauri::Manager<tauri::test::MockRuntime>>(
    app: &M,
    lease: &AccessLease,
    id: &str,
) -> serde_json::Value {
    serde_json::to_value(
        crate::tmux_jump::tmux_jump_snapshot(
            lease.clone(),
            app.state(),
            app.state(),
            id.to_owned(),
        )
        .await
        .unwrap_or_else(|error| snapshot_failure(error))
        .into_inner()
        .unwrap(),
    )
    .unwrap()
}

struct HerdrServers<'a> {
    fixture: &'a Fixture,
    binary: &'a std::path::Path,
    processes: Vec<(&'static str, Process)>,
}
impl<'a> HerdrServers<'a> {
    fn new(fixture: &'a Fixture, binary: &'a std::path::Path) -> Self {
        Self {
            fixture,
            binary,
            processes: Vec::new(),
        }
    }
    fn command(&self, name: &str) -> Command {
        let mut command = Command::new(self.binary);
        command
            .env_clear()
            .envs(
                self.fixture
                    .environment
                    .iter()
                    .map(|(key, value)| (*key, value)),
            )
            .env("SHELL", "/bin/sh")
            .env("TERM", "xterm-256color")
            .env("LANG", "C.UTF-8")
            .args(["--session", name]);
        command
    }
    async fn read_output(file: fs::File) -> Vec<u8> {
        let mut file = tokio::fs::File::from_std(file);
        tokio::io::AsyncSeekExt::rewind(&mut file).await.unwrap();
        let mut bytes = Vec::new();
        file.take(1024 * 1024 + 1)
            .read_to_end(&mut bytes)
            .await
            .unwrap();
        assert!(
            bytes.len() <= 1024 * 1024,
            "owned Herdr output exceeded fixture read bound"
        );
        bytes
    }
    async fn output(&self, name: &str, args: &[&str]) -> std::process::Output {
        let stdout = tempfile::tempfile().unwrap();
        let stderr = tempfile::tempfile().unwrap();
        let mut command = self.command(name);
        let mut child = Process(
            command
                .args(args)
                .stdout(stdout.try_clone().unwrap())
                .stderr(stderr.try_clone().unwrap())
                .spawn()
                .unwrap(),
        );
        let status = timeout(BOUND, async {
            loop {
                if let Some(status) = child.0.try_wait().unwrap() {
                    break status;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        std::process::Output {
            status,
            stdout: Self::read_output(stdout).await,
            stderr: Self::read_output(stderr).await,
        }
    }
    async fn json(&self, name: &str, args: &[&str]) -> serde_json::Value {
        let output = self.output(name, args).await;
        assert!(
            output.status.success(),
            "owned Herdr command failed: {}",
            String::from_utf8_lossy(&output.stderr[..output.stderr.len().min(512)])
        );
        assert!(
            output.stdout.len() <= 1024 * 1024,
            "owned Herdr response exceeded fixture bound"
        );
        serde_json::from_slice(&output.stdout).unwrap_or_else(|error| {
            panic!(
                "owned Herdr JSON failed: {error}; command={:?}; stdout_bytes={}; stderr_bytes={}",
                &args[..args.len().min(2)],
                output.stdout.len(),
                output.stderr.len()
            )
        })
    }
    async fn start(&mut self, name: &'static str) {
        let mut command = self.command(name);
        self.processes.push((
            name,
            Process(
                command
                    .arg("server")
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn()
                    .unwrap(),
            ),
        ));
        timeout(BOUND, async {
            loop {
                assert!(
                    self.processes
                        .last_mut()
                        .unwrap()
                        .1
                         .0
                        .try_wait()
                        .unwrap()
                        .is_none(),
                    "owned Herdr server exited before readiness"
                );
                if self
                    .output(name, &["api", "snapshot"])
                    .await
                    .status
                    .success()
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
    }
}
impl HerdrServers<'_> {
    fn assert_running(&mut self) {
        assert!(
            self.processes
                .iter_mut()
                .all(|(_, process)| process.0.try_wait().unwrap().is_none()),
            "an original owned Herdr server exited"
        );
    }
    async fn stop(&mut self) {
        for name in self
            .processes
            .iter()
            .map(|(name, _)| *name)
            .collect::<Vec<_>>()
        {
            assert!(self
                .output(name, &["server", "stop"])
                .await
                .status
                .success());
        }
        for (_, process) in &mut self.processes {
            let status = timeout(BOUND, async {
                loop {
                    if let Some(status) = process.0.try_wait().unwrap() {
                        break status;
                    }
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            })
            .await
            .unwrap();
            assert!(status.success(), "owned Herdr server did not stop cleanly");
        }
    }
}
impl Drop for HerdrServers<'_> {
    fn drop(&mut self) {
        let live = self
            .processes
            .iter_mut()
            .filter_map(|(name, process)| {
                process
                    .0
                    .try_wait()
                    .ok()
                    .flatten()
                    .is_none()
                    .then_some(*name)
            })
            .collect::<Vec<_>>();
        for name in live {
            let mut command = self.command(name);
            if let Ok(child) = command
                .args(["server", "stop"])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
            {
                let mut stop = Process(child);
                let until = std::time::Instant::now() + BOUND;
                while stop.0.try_wait().ok().flatten().is_none()
                    && std::time::Instant::now() < until
                {
                    std::thread::sleep(Duration::from_millis(10));
                }
            }
        }
    }
}
async fn owned_terminal_output(
    app: &tauri::App<tauri::test::MockRuntime>,
    id: &str,
    events: &mut mpsc::UnboundedReceiver<serde_json::Value>,
    marker: &[u8],
) -> Vec<u8> {
    timeout(BOUND, async {
        let mut bytes = Vec::new();
        loop {
            let event = events
                .recv()
                .await
                .expect("owned terminal event channel closed");
            assert_ne!(
                event["type"], "closed",
                "owned terminal closed before marker"
            );
            if let Some(data) = event["data"].as_array() {
                bytes.extend(data.iter().map(|value| value.as_u64().unwrap() as u8));
                let session = app.state::<AppState>().session(id).await.unwrap();
                acknowledge(&session, data.len() as u32).unwrap();
            }
            assert!(
                bytes.len() <= 128 * 1024,
                "owned terminal marker exceeded fixture bound"
            );
            if bytes.windows(marker.len()).any(|value| value == marker) {
                break bytes;
            }
        }
    })
    .await
    .expect("owned terminal did not expose expected marker")
}
/// The Herdr tree of `name` on the host of `source`, read as the renderer reads it.
async fn herdr_snapshot(
    app: &tauri::App<tauri::test::MockRuntime>,
    lease: &AccessLease,
    source: &Connected,
    name: &str,
) -> crate::herdr::HerdrTree {
    crate::herdr::herdr_tree(
        app.state(),
        app.state(),
        source.session_id.clone(),
        name.to_owned(),
        lease.clone(),
    )
    .await
    .unwrap()
    .into_inner()
    .unwrap()
}
async fn herdr_source_probe(
    app: &tauri::App<tauri::test::MockRuntime>,
    lease: &AccessLease,
    source: &Connected,
    events: &mut mpsc::UnboundedReceiver<serde_json::Value>,
    marker: &str,
) {
    write_stdin(
        lease.clone(),
        app.state(),
        source.session_id.clone(),
        format!("{marker}\n"),
        None,
    )
    .await
    .unwrap()
    .into_inner()
    .unwrap();
    let bytes = owned_terminal_output(app, &source.session_id, events, marker.as_bytes()).await;
    assert!(
        !bytes
            .windows(b"herdr --session".len())
            .any(|value| value == b"herdr --session"),
        "attachment command reached source foreground"
    );
}
/// The tmux action command, as the renderer invokes it.
async fn tmux_act(
    app: &tauri::App<tauri::test::MockRuntime>,
    session: &str,
    action: crate::multiplexer::TmuxAction,
    server: Option<&str>,
    lease: &AccessLease,
) -> crate::ssh::AccessResult<()> {
    crate::multiplexer::tmux_action(
        app.state(),
        app.state(),
        session.to_owned(),
        action,
        server.map(str::to_owned),
        None,
        lease.clone(),
    )
    .await
}
/// Discovery of the default tmux server, plus Herdr and Zellij, as the renderer asks for it.
async fn discover(
    app: &tauri::App<tauri::test::MockRuntime>,
    session: &str,
    lease: &AccessLease,
) -> crate::multiplexer::MultiplexerTree {
    crate::multiplexer::multiplexer_tree(
        app.state(),
        app.state(),
        session.to_owned(),
        None,
        None,
        lease.clone(),
    )
    .await
    .unwrap()
    .into_inner()
    .unwrap()
}
fn herdr_native_app(fixture: &Fixture) -> (tauri::App<tauri::test::MockRuntime>, AppState) {
    let state = AppState::new(fixture.dir.path().join("herdr-hosts")).unwrap();
    state.config().unwrap().hosts.push(fixture.host.clone());
    let app = tauri::test::mock_app();
    app.manage(state.clone());
    app.manage(crate::local::LocalState::default());
    (app, state)
}
async fn herdr_echo_source(
    fixture: &Fixture,
    state: &AppState,
    lease: &AccessLease,
) -> (Connected, mpsc::UnboundedReceiver<serde_json::Value>) {
    echo_source_on(fixture.handle(), state, lease).await
}
/// A `cat` terminal on `handle`: the SSH parent that multiplexer entries attach from.
async fn echo_source_on(
    handle: &Arc<SshHandle>,
    state: &AppState,
    lease: &AccessLease,
) -> (Connected, mpsc::UnboundedReceiver<serde_json::Value>) {
    let (events, receiver) = super::test_support::json_events();
    let (channel, initial) = open_terminal_for(handle, lease, 80, 24, Some("exec cat".into()))
        .await
        .unwrap();
    let source = spawn_terminal(
        state,
        lease.clone(),
        handle.clone(),
        channel,
        initial,
        events,
    )
    .await
    .unwrap();
    (source, receiver)
}
async fn multiplexer_child(
    app: &tauri::App<tauri::test::MockRuntime>,
    lease: &AccessLease,
    source: &Connected,
    selected: &str,
    kind: crate::multiplexer::MultiplexerKind,
    create_if_missing: Option<bool>,
) -> (Connected, mpsc::UnboundedReceiver<serde_json::Value>) {
    let (events, receiver) = super::test_support::json_events();
    let child = attach_multiplexer(
        lease.clone(),
        app.state(),
        source.session_id.clone(),
        None,
        kind,
        selected.into(),
        80,
        24,
        events,
        create_if_missing,
        None,
    )
    .await
    .unwrap()
    .into_inner()
    .unwrap();
    assert_ne!(source.session_id, child.session_id);
    let state = app.state::<AppState>();
    let parent = state.session(&source.session_id).await.unwrap();
    let native = state.session(&child.session_id).await.unwrap();
    assert!(Arc::ptr_eq(&parent.handle, &native.handle));
    assert_eq!(native.creation.generation(), lease.generation());
    (child, receiver)
}
async fn mosh_entry_child(
    app: &tauri::App<tauri::test::MockRuntime>,
    lease: &AccessLease,
    source: &Connected,
    entry: crate::multiplexer::Entry,
) -> (Connected, mpsc::UnboundedReceiver<serde_json::Value>) {
    try_mosh_entry_child(app, lease, source, entry)
        .await
        .unwrap_or_else(|kind| panic!("owned Mosh entry failed: kind={kind}"))
}
/// The Mosh entry through the product command; a refusal is returned as its error kind.
async fn try_mosh_entry_child(
    app: &tauri::App<tauri::test::MockRuntime>,
    lease: &AccessLease,
    source: &Connected,
    entry: crate::multiplexer::Entry,
) -> std::result::Result<(Connected, mpsc::UnboundedReceiver<serde_json::Value>), &'static str> {
    let socket = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
    let port = socket.local_addr().unwrap().port();
    drop(socket);
    let binary =
        std::env::var("LAZYSH_NATIVE_MOSH_SERVER").expect("explicit owned Mosh binary required");
    assert!(std::path::Path::new(&binary).is_absolute());
    let options = serde_json::from_value(
        serde_json::json!({"serverPath":binary,"portMin":port,"portMax":port}),
    )
    .unwrap();
    let (events, receiver) = super::test_support::json_events();
    eprintln!("owned-mosh-startup stage=fixture-connect-begin");
    let result = connect_mosh_inner(
        lease.clone(),
        app.state(),
        source.session_id.clone(),
        options,
        Some(entry),
        80,
        24,
        events,
        None,
    )
    .await
    .map_err(|error| {
        error
            .into_inner()
            .map(|error| error.kind())
            .unwrap_or("access_changed")
    })?
    .into_inner()
    .unwrap();
    eprintln!("owned-mosh-startup stage=fixture-connect-ok");
    Ok((result, receiver))
}
async fn retire_bootstrap(state: &AppState, source: &Connected, parent: &Session) {
    disconnect_inner(state, source.session_id.clone())
        .await
        .unwrap();
    herdr_retired(state, &source.session_id, parent, true).await;
}
async fn herdr_retired(state: &AppState, id: &str, session: &Session, including_notice: bool) {
    timeout(BOUND, async {
        loop {
            let active = state.sessions.lock().await.contains_key(id);
            let retiring = including_notice && state.retiring.lock().await.contains_key(id);
            if !active && !retiring && *session.finished.borrow() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("owned native terminal did not retire");
}
async fn herdr_counter(path: &std::path::Path) -> Option<u64> {
    let mut file = tokio::fs::File::open(path).await.ok()?;
    let mut data = [0u8; 32];
    let length = file.read(&mut data).await.ok()?;
    std::str::from_utf8(&data[..length])
        .ok()?
        .trim()
        .parse()
        .ok()
}
async fn herdr_advanced(path: &std::path::Path, prior: u64) -> u64 {
    timeout(BOUND, async {
        loop {
            if let Some(value) = herdr_counter(path).await.filter(|value| *value > prior) {
                break value;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("owned durable pane workload did not advance")
}

#[tokio::test]
#[ignore = "requires owned local OpenSSH sshd and absolute LAZYSH_TEST_HERDR pointing to Herdr 0.9.3 to 0.9.5"]
async fn real_herdr_ssh_child_pty_preserves_source_and_durable_session() {
    use super::test_support::{ready_lease, unlocked_access};
    use crate::herdr::{herdr_action, HerdrAction};
    use crate::multiplexer::{multiplexer_sessions, MultiplexerKind};
    let binary = PathBuf::from(
        std::env::var("LAZYSH_TEST_HERDR").expect("set an absolute supported Herdr binary path"),
    );
    let mut f = Fixture::with_herdr(Some(&binary)).await;
    let mut servers = HerdrServers {
        fixture: &f,
        binary: &binary,
        processes: Vec::new(),
    };
    let version = servers.output("aaa-first", &["--version"]).await;
    assert!(version.status.success());
    assert!(matches!(
        String::from_utf8(version.stdout).unwrap().trim(),
        "herdr 0.9.3" | "herdr 0.9.4" | "herdr 0.9.5"
    ));
    for (name, label) in [("aaa-first", "OTHER_A"), ("zzz-selected", "OTHER_Z")] {
        servers.start(name).await;
        servers
            .json(
                name,
                &[
                    "workspace",
                    "create",
                    "--no-focus",
                    "--label",
                    label,
                    "--cwd",
                    f.dir.path().to_str().unwrap(),
                ],
            )
            .await;
    }
    let (app, state) = herdr_native_app(&f);
    let authority = unlocked_access();
    let lease = ready_lease(&authority);
    let (launch, receipt, prepared) = f.prepare_launch(&state, &lease, "herdr");
    let kind = match prepared.mux {
        Some(crate::desktop_launch::MuxTarget::Herdr) => MultiplexerKind::Herdr,
        _ => panic!("request lost Herdr kind"),
    };
    let attempt = launch.begin_host(&receipt, &lease, &f.host.id).unwrap();
    let (bound, guard) = locked_connect_host(&state, &f.host.id, Some(&attempt))
        .await
        .unwrap();
    assert_eq!(bound.credential_binding(), f.host.credential_binding());
    let (source, mut source_events) = herdr_echo_source(&f, &state, &lease).await;
    attempt.finish();
    drop(guard);
    adopt_session(
        lease.clone(),
        app.state(),
        app.state(),
        source.session_id.clone(),
    )
    .await
    .unwrap()
    .into_inner()
    .unwrap();
    herdr_source_probe(&app, &lease, &source, &mut source_events, "SOURCE_BEFORE").await;
    let rows = serde_json::to_value(
        multiplexer_sessions(
            app.state(),
            app.state(),
            source.session_id.clone(),
            kind,
            lease.clone(),
        )
        .await
        .unwrap()
        .into_inner()
        .unwrap(),
    )
    .unwrap();
    let rows = rows.as_array().unwrap();
    assert_eq!(rows.len(), 2);
    assert!(rows
        .iter()
        .all(|row| matches!(row["name"].as_str(), Some("aaa-first" | "zzz-selected"))));
    let selected = rows[1]["name"].as_str().unwrap().to_owned();
    assert_ne!(selected, rows[0]["name"].as_str().unwrap());
    let tree = herdr_snapshot(&app, &lease, &source, &selected).await;
    assert_eq!(tree.workspaces.len(), 1);
    assert_eq!(tree.panes.len(), 1);
    let workspace = tree.workspaces[0].workspace_id.clone();
    let pane = tree.panes[0].pane_id.clone();
    for action in [
        HerdrAction::RenameWorkspace {
            target: workspace.clone(),
            label: "PICKED".into(),
        },
        HerdrAction::FocusWorkspace {
            target: workspace.clone(),
        },
    ] {
        herdr_action(
            app.state(),
            app.state(),
            source.session_id.clone(),
            selected.clone(),
            action,
            lease.clone(),
        )
        .await
        .unwrap()
        .into_inner()
        .unwrap();
    }
    let heartbeat = f.dir.path().join("durable-counter");
    let pidfile = f.dir.path().join("durable-pid");
    let script = format!(
        "echo $$ > {}; n=0; while :; do n=$((n+1)); echo $n > {}; sleep 0.05; done",
        quote(pidfile.to_str().unwrap()),
        quote(heartbeat.to_str().unwrap())
    );
    let workload = format!("sh -c {}", quote(&script));
    let parent = state.session(&source.session_id).await.unwrap();
    exec_for_access(
        &parent,
        format!(
            "herdr --session {} pane run {} {}",
            quote(&selected),
            quote(&pane),
            quote(&workload)
        ),
        &lease,
    )
    .await
    .unwrap();
    herdr_advanced(&heartbeat, 0).await;
    let workload_pid = herdr_counter(&pidfile).await.unwrap();
    let process_pid = i32::try_from(workload_pid).unwrap();
    assert!(process_pid > 1);
    eprintln!("owned Herdr stages: requested_host_kind=true explicit_nonfirst_selection=true workload_started=true");
    let (child, mut child_events) =
        multiplexer_child(&app, &lease, &source, &selected, kind, Some(false)).await;
    owned_terminal_output(&app, &child.session_id, &mut child_events, b"PICKED").await;
    adopt_session(
        lease.clone(),
        app.state(),
        app.state(),
        child.session_id.clone(),
    )
    .await
    .unwrap()
    .into_inner()
    .unwrap();
    herdr_source_probe(
        &app,
        &lease,
        &source,
        &mut source_events,
        "SOURCE_DURING_CHILD",
    )
    .await;
    let native = state.session(&child.session_id).await.unwrap();
    disconnect_inner(&state, child.session_id.clone())
        .await
        .unwrap();
    herdr_retired(&state, &child.session_id, &native, true).await;
    let detached = herdr_counter(&heartbeat).await.unwrap();
    herdr_advanced(&heartbeat, detached).await;
    assert_eq!(herdr_counter(&pidfile).await, Some(workload_pid));
    servers.assert_running();
    let after = herdr_snapshot(&app, &lease, &source, &selected).await;
    assert_eq!(after.panes[0].pane_id, pane);
    assert_eq!(after.workspaces[0].workspace_id, workspace);
    herdr_source_probe(
        &app,
        &lease,
        &source,
        &mut source_events,
        "SOURCE_AFTER_DETACH",
    )
    .await;
    eprintln!("owned Herdr stages: separate_child_display=true source_independent=true durable_after_detach=true");
    let (pending, mut pending_events) =
        multiplexer_child(&app, &lease, &source, &selected, kind, Some(false)).await;
    owned_terminal_output(&app, &pending.session_id, &mut pending_events, b"PICKED").await;
    let pending_native = state.session(&pending.session_id).await.unwrap();
    assert!(!*pending_native.finished.borrow());
    assert!(!*pending_native.cancel.borrow());
    authority.lock().unwrap();
    herdr_retired(&state, &pending.session_id, &pending_native, false).await;
    assert!(*pending_native.cancel.borrow());
    assert!(!pending_native
        .adopted
        .load(std::sync::atomic::Ordering::SeqCst));
    assert!(
        state
            .retiring
            .lock()
            .await
            .contains_key(&pending.session_id),
        "known cancelled tab notification waits for normal unlock"
    );
    // Data already queued before lock is valid; Closed must wait for unlock.
    while let Ok(event) = pending_events.try_recv() {
        assert_ne!(event["type"], "closed", "locked child published Closed");
    }
    assert!(
        state.session(&source.session_id).await.is_ok(),
        "adopted source must retain its existing lock policy"
    );
    let revoked = herdr_counter(&heartbeat).await.unwrap();
    herdr_advanced(&heartbeat, revoked).await;
    assert_eq!(herdr_counter(&pidfile).await, Some(workload_pid));
    servers.assert_running();
    let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    assert!(attach_multiplexer(
        lease.clone(),
        app.state(),
        source.session_id.clone(),
        None,
        kind,
        selected.clone(),
        80,
        24,
        super::test_support::counting_events(&calls),
        None,
        None,
    )
    .await
    .is_err());
    assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 0);
    authority
        .authorize(authority.generation().unwrap())
        .unwrap();
    let fresh = ready_lease(&authority);
    let closed = timeout(BOUND, async {
        loop {
            let event = pending_events.recv().await.unwrap();
            if event["type"] == "closed" {
                break event;
            }
        }
    })
    .await
    .unwrap();
    assert_eq!(closed["message"], "Session cancelled before adoption");
    herdr_retired(&state, &pending.session_id, &pending_native, true).await;
    assert!(launch.begin_host(&receipt, &fresh, &f.host.id).is_err());
    herdr_source_probe(
        &app,
        &fresh,
        &source,
        &mut source_events,
        "SOURCE_AFTER_UNLOCK",
    )
    .await;
    retire_bootstrap(&state, &source, &parent).await;
    assert!(state.sessions.lock().await.is_empty());
    assert!(state.retiring.lock().await.is_empty());
    eprintln!("owned Herdr stages: original_lease_revoked=true pending_child_retired=true durable_after_revoke=true no_launch_replay=true");
    servers.stop().await;
    timeout(BOUND, async {
        while unsafe { libc::kill(process_pid, 0) } == 0 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("owned Herdr workload survived fixture teardown");
    drop(servers);
    f.handle()
        .disconnect(
            russh::Disconnect::ByApplication,
            "owned fixture complete",
            "en",
        )
        .await
        .unwrap();
    f.stop_listener().await;
    eprintln!("owned Herdr stages: servers_reaped=true workload_stopped=true listener_closed=true");
}

#[tokio::test]
#[ignore = "requires owned OpenSSH and an absolute LAZYSH_TEST_HERDR_STOCK binary"]
async fn real_ssh_user_installed_herdr_discovers_and_attaches_exact_default() {
    use crate::multiplexer::MultiplexerKind;
    let binary = PathBuf::from(std::env::var("LAZYSH_TEST_HERDR_STOCK").unwrap());
    let f = Fixture::with_mosh_mode_and_user_install(Some(&binary), false, true).await;
    owned_herdr_shell_config(&f);
    let mut servers = HerdrServers {
        fixture: &f,
        binary: &binary,
        processes: Vec::new(),
    };
    servers.start("owned-default").await;
    servers
        .json(
            "owned-default",
            &[
                "workspace",
                "create",
                "--no-focus",
                "--label",
                "OWNED_DEFAULT",
                "--cwd",
                f.dir.path().to_str().unwrap(),
            ],
        )
        .await;
    let (authority, lease) = unlocked_authority();
    let (app, state) = herdr_native_app(&f);
    let (source, _) = herdr_echo_source(&f, &state, &lease).await;
    let parent = state.session(&source.session_id).await.unwrap();
    assert_eq!(crate::herdr_path::cached(&parent.handle), None);
    assert!(herdr_discovery_reports_herdr(&app, &lease, &source).await);
    assert!(herdr_server_names(&app, &lease, &source)
        .await
        .contains(&"owned-default".to_owned()));
    let (child, mut events) = multiplexer_child(
        &app,
        &lease,
        &source,
        "owned-default",
        MultiplexerKind::Herdr,
        Some(true),
    )
    .await;
    owned_terminal_output(&app, &child.session_id, &mut events, b"OWNED_DEFAULT").await;
    let session = state.session(&child.session_id).await.unwrap();
    disconnect_inner(&state, child.session_id.clone())
        .await
        .unwrap();
    herdr_retired(&state, &child.session_id, &session, true).await;
    let tree = herdr_snapshot(&app, &lease, &source, "owned-default").await;
    let pane = tree.panes[0].pane_id.clone();
    authority.lock().unwrap();
    assert!(crate::herdr_path::admit(&parent, &lease).await.is_err());
    assert!(crate::herdr::herdr_action(
        app.state(),
        app.state(),
        source.session_id.clone(),
        "owned-default".into(),
        crate::herdr::HerdrAction::FocusPane { target: pane },
        lease.clone()
    )
    .await
    .is_err());
    herdr_retired(&state, &source.session_id, &parent, false).await;
    servers.stop().await;
}

async fn herdr_discovery_reports_herdr(
    app: &tauri::App<tauri::test::MockRuntime>,
    lease: &AccessLease,
    source: &Connected,
) -> bool {
    let discovery = discover(app, &source.session_id, lease).await;
    serde_json::to_value(discovery).unwrap()["herdrAvailable"] == true
}
async fn herdr_server_names(
    app: &tauri::App<tauri::test::MockRuntime>,
    lease: &AccessLease,
    source: &Connected,
) -> Vec<String> {
    let rows = crate::multiplexer::multiplexer_sessions(
        app.state(),
        app.state(),
        source.session_id.clone(),
        crate::multiplexer::MultiplexerKind::Herdr,
        lease.clone(),
    )
    .await
    .unwrap()
    .into_inner()
    .unwrap();
    let rows = serde_json::to_value(rows).unwrap();
    rows.as_array()
        .unwrap()
        .iter()
        .map(|row| row["name"].as_str().unwrap().to_owned())
        .collect()
}
/// A user-install fixture whose `~/.local/bin/herdr` is a decoy that records its use and fails. With `install`, the
/// real binary is at the managed path instead; without it, no managed Herdr exists on the host.
async fn managed_herdr_fixture(
    binary: &std::path::Path,
    install: bool,
    mosh: bool,
) -> (Fixture, PathBuf) {
    let f = Fixture::with_mosh_mode_and_user_install(Some(binary), mosh, true).await;
    owned_herdr_shell_config(&f);
    let system = f.dir.path().join(".local/bin/herdr");
    if install {
        let managed = f.dir.path().join(crate::herdr_path::MANAGED_EXECUTABLE);
        fs::create_dir_all(managed.parent().unwrap()).unwrap();
        fs::set_permissions(managed.parent().unwrap(), fs::Permissions::from_mode(0o700)).unwrap();
        fs::rename(&system, &managed).unwrap();
    }
    let used = f.dir.path().join("system-herdr-used");
    let decoy = format!("#!/bin/sh\necho \"$@\" >> {}\nexit 99\n", used.display());
    fs::write(&system, decoy).unwrap();
    fs::set_permissions(&system, fs::Permissions::from_mode(0o700)).unwrap();
    (f, used)
}
/// Starts the named server with one workspace whose label the attached terminal shows.
async fn start_labeled_server(servers: &mut HerdrServers<'_>, name: &'static str, label: &str) {
    servers.start(name).await;
    let directory = servers.fixture.dir.path().to_str().unwrap().to_owned();
    let create = [
        "workspace",
        "create",
        "--no-focus",
        "--label",
        label,
        "--cwd",
    ];
    servers
        .json(name, &[&create[..], &[&directory]].concat())
        .await;
}
/// A native app on the fixture with one connection that has captured the managed Herdr.
async fn managed_herdr_source(
    fixture: &Fixture,
    lease: &AccessLease,
) -> (tauri::App<tauri::test::MockRuntime>, Connected) {
    let (app, state) = herdr_native_app(fixture);
    let (source, _) = herdr_echo_source(fixture, &state, lease).await;
    let selected = crate::herdr_backend::herdr_backend_select(
        app.state(),
        source.session_id.clone(),
        crate::herdr_backend::HerdrBackend::Managed,
        lease.clone(),
    )
    .await
    .unwrap();
    assert_eq!(
        selected.into_inner().unwrap(),
        crate::herdr_backend::HerdrBackend::Managed
    );
    (app, source)
}

#[tokio::test]
#[ignore = "requires owned OpenSSH, Mosh, and sealed LAZYSH_TEST_HERDR_MANAGED"]
async fn real_managed_existing_attach_never_recreates_after_preflight() {
    let binary = PathBuf::from(std::env::var_os("LAZYSH_TEST_HERDR_MANAGED").unwrap());
    let outcomes = existing_attach_after_preflight_vanish(&binary, true).await;
    assert_eq!(
        outcomes,
        [(false, false, false, false), (true, false, false, false)]
    );
}

/// The host's own Herdr has no guard: an existing-only attach uses its `client` mode, which only connects.
#[tokio::test]
#[ignore = "requires owned OpenSSH, Mosh, and an absolute LAZYSH_TEST_HERDR_STOCK binary"]
async fn real_stock_existing_attach_never_recreates_after_preflight() {
    let binary = PathBuf::from(std::env::var_os("LAZYSH_TEST_HERDR_STOCK").unwrap());
    let outcomes = existing_attach_after_preflight_vanish(&binary, false).await;
    // Herdr itself reports the missing server in the terminal that was opened.
    assert_eq!(
        outcomes,
        [(false, true, false, false), (true, true, false, false)]
    );
}

/// Attaches existing-only while the server is running, then again while it stops between the preflight
/// listing and the attach. Per transport: (mosh, opened a terminal, ran the use-or-create launch, recreated).
async fn existing_attach_after_preflight_vanish(
    binary: &std::path::Path,
    managed: bool,
) -> Vec<(bool, bool, bool, bool)> {
    use crate::herdr_backend::HerdrBackend;
    use crate::multiplexer::{Entry, MultiplexerKind};
    let (_authority, lease) = unlocked_authority();
    let backend = if managed {
        HerdrBackend::Managed
    } else {
        HerdrBackend::System
    };
    let mut outcomes = Vec::new();
    for mosh in [false, true] {
        let (fixture, system_used) = if managed {
            managed_herdr_fixture(binary, true, mosh).await
        } else {
            let fixture = Fixture::with_mosh_mode_and_user_install(Some(binary), mosh, true).await;
            owned_herdr_shell_config(&fixture);
            let unused = fixture.dir.path().join("system-herdr-used");
            (fixture, unused)
        };
        let mut servers = HerdrServers::new(&fixture, binary);
        let name = "owned-vanished";
        start_labeled_server(&mut servers, name, "OWNED_VANISHED").await;
        let installed = fixture.dir.path().join(if managed {
            crate::herdr_path::MANAGED_EXECUTABLE
        } else {
            ".local/bin/herdr"
        });
        let real = installed.with_file_name("herdr-fixture-real");
        fs::rename(&installed, &real).unwrap();
        let armed = fixture.dir.path().join("vanish-armed");
        let ordinary = fixture.dir.path().join("ordinary-attach");
        let vanished = fixture.dir.path().join("preflight-vanished");
        // The list itself is real. Stop only this owned server after obtaining its list
        // and before returning it, so the native preflight cannot see the disappearance.
        let wrapper = format!(
            r#"#!/bin/sh
set -eu
case "$*" in
  "session list --json")
    [ -e {armed} ] || exec {real} "$@"
    rows=$({real} "$@")
    {real} --session owned-vanished server stop >/dev/null
    i=0
    while {real} --session owned-vanished api snapshot >/dev/null 2>&1; do
      i=$((i+1)); [ "$i" -lt 100 ] || exit 98
      sleep 0.02
    done
    : > {vanished}
    printf '%s\n' "$rows"
    ;;
  "--session owned-vanished")
    : > {ordinary}
    exec {real} "$@"
    ;;
  *) exec {real} "$@" ;;
esac
"#,
            real = crate::ssh::quote(real.to_str().unwrap()),
            ordinary = crate::ssh::quote(ordinary.to_str().unwrap()),
            vanished = crate::ssh::quote(vanished.to_str().unwrap()),
            armed = crate::ssh::quote(armed.to_str().unwrap()),
        );
        fs::write(&installed, wrapper).unwrap();
        fs::set_permissions(&installed, fs::Permissions::from_mode(0o700)).unwrap();
        let (app, source) = if managed {
            managed_herdr_source(&fixture, &lease).await
        } else {
            let (app, state) = herdr_native_app(&fixture);
            let (source, _) = herdr_echo_source(&fixture, &state, &lease).await;
            (app, source)
        };
        let attach = || async {
            if mosh {
                let entry = Entry {
                    kind: MultiplexerKind::Herdr,
                    name: name.into(),
                    tmux_server: None,
                    create_if_missing: false,
                    backend: Some(backend),
                };
                return try_mosh_entry_child(&app, &lease, &source, entry)
                    .await
                    .ok();
            }
            let (events, receiver) = super::test_support::json_events();
            attach_multiplexer(
                lease.clone(),
                app.state(),
                source.session_id.clone(),
                None,
                MultiplexerKind::Herdr,
                name.into(),
                80,
                24,
                events,
                Some(false),
                Some(backend),
            )
            .await
            .ok()
            .and_then(|connected| connected.into_inner().ok())
            .map(|connected| (connected, receiver))
        };
        // The running session attaches and draws its workspace.
        let (live, mut events) = attach().await.expect("the running session must attach");
        owned_terminal_output(&app, &live.session_id, &mut events, b"OWNED_VANISHED").await;
        disconnect_inner(&app.state::<AppState>(), live.session_id.clone())
            .await
            .unwrap();
        fs::write(&armed, "").unwrap();
        let result = attach().await;
        assert!(
            vanished.exists(),
            "owned preflight did not retire its original server"
        );
        assert!(!system_used.exists(), "system Herdr ran instead of managed");
        // Observe a parent-created replacement if it dispatched ordinary attach,
        // and retire it before any assertion can fail.
        let recreated = if result.is_some() || ordinary.exists() {
            let running = timeout(Duration::from_secs(5), async {
                loop {
                    if servers
                        .output(name, &["api", "snapshot"])
                        .await
                        .status
                        .success()
                    {
                        break;
                    }
                    tokio::time::sleep(Duration::from_millis(25)).await;
                }
            })
            .await
            .is_ok();
            if running {
                assert!(servers
                    .output(name, &["server", "stop"])
                    .await
                    .status
                    .success());
            }
            running
        } else {
            servers
                .output(name, &["api", "snapshot"])
                .await
                .status
                .success()
        };
        if let Some((connected, _receiver)) = result.as_ref() {
            let _ = disconnect_inner(&app.state::<AppState>(), connected.session_id.clone()).await;
        }
        outcomes.push((mosh, result.is_some(), ordinary.exists(), recreated));
    }
    outcomes
}

#[tokio::test]
#[ignore = "requires owned OpenSSH and an absolute LAZYSH_TEST_HERDR_STOCK binary"]
async fn real_ssh_managed_herdr_runs_every_native_call_and_never_the_system_one() {
    use crate::multiplexer::{multiplexer_sessions, MultiplexerKind};
    let binary = PathBuf::from(std::env::var("LAZYSH_TEST_HERDR_STOCK").unwrap());
    let (_authority, lease) = unlocked_authority();
    {
        let (f, system_used) = managed_herdr_fixture(&binary, true, false).await;
        let mut servers = HerdrServers::new(&f, &binary);
        start_labeled_server(&mut servers, "owned-managed", "OWNED_MANAGED").await;
        let (app, source) = managed_herdr_source(&f, &lease).await;
        assert!(herdr_discovery_reports_herdr(&app, &lease, &source).await);
        assert!(herdr_server_names(&app, &lease, &source)
            .await
            .contains(&"owned-managed".to_owned()));
        let tree = crate::herdr::herdr_tree(
            app.state(),
            app.state(),
            source.session_id.clone(),
            "owned-managed".into(),
            lease.clone(),
        )
        .await
        .unwrap()
        .into_inner()
        .unwrap();
        let action = crate::herdr::HerdrAction::FocusWorkspace {
            target: tree.workspaces[0].workspace_id.clone(),
        };
        crate::herdr::herdr_action(
            app.state(),
            app.state(),
            source.session_id.clone(),
            "owned-managed".into(),
            action,
            lease.clone(),
        )
        .await
        .unwrap();
        let (child, mut events) = multiplexer_child(
            &app,
            &lease,
            &source,
            "owned-managed",
            MultiplexerKind::Herdr,
            Some(true),
        )
        .await;
        owned_terminal_output(&app, &child.session_id, &mut events, b"OWNED_MANAGED").await;
        // The connection keeps the Herdr it captured.
        let other = crate::herdr_backend::herdr_backend_select(
            app.state(),
            source.session_id.clone(),
            crate::herdr_backend::HerdrBackend::System,
            lease.clone(),
        )
        .await;
        assert_eq!(
            other.err().unwrap().into_inner().unwrap().kind(),
            "herdr_backend_captured"
        );
        assert!(
            !system_used.exists(),
            "the host's own Herdr ran: {:?}",
            fs::read_to_string(&system_used)
        );
        servers.stop().await;
    }
    // No managed Herdr on the host: it reads as absent, every call fails, and the host's own Herdr is never run in its place.
    let (f, system_used) = managed_herdr_fixture(&binary, false, false).await;
    let (app, source) = managed_herdr_source(&f, &lease).await;
    assert!(!herdr_discovery_reports_herdr(&app, &lease, &source).await);
    assert!(crate::herdr::herdr_tree(
        app.state(),
        app.state(),
        source.session_id.clone(),
        "owned-managed".into(),
        lease.clone()
    )
    .await
    .is_err());
    assert!(multiplexer_sessions(
        app.state(),
        app.state(),
        source.session_id.clone(),
        MultiplexerKind::Herdr,
        lease.clone()
    )
    .await
    .is_err());
    assert!(
        !system_used.exists(),
        "the host's own Herdr ran: {:?}",
        fs::read_to_string(&system_used)
    );
}

#[tokio::test]
#[ignore = "requires owned OpenSSH and an absolute LAZYSH_TEST_HERDR guarded binary (Herdr 0.9.3 to 0.9.5)"]
async fn real_ssh_managed_guarded_herdr_binds_the_display_through_the_managed_executable() {
    let binary = PathBuf::from(std::env::var("LAZYSH_TEST_HERDR").unwrap());
    let (_authority, lease) = unlocked_authority();
    let (f, system_used) = managed_herdr_fixture(&binary, true, false).await;
    let mut servers = HerdrServers::new(&f, &binary);
    start_labeled_server(&mut servers, "owned-guarded", "OWNED_GUARDED").await;
    let (app, source) = managed_herdr_source(&f, &lease).await;
    let state = app.state::<AppState>();
    let parent = state.session(&source.session_id).await.unwrap();
    assert!(crate::herdr_guard::available(&parent, "owned-guarded", &lease).await);
    let (child, mut events) = multiplexer_child(
        &app,
        &lease,
        &source,
        "owned-guarded",
        crate::multiplexer::MultiplexerKind::Herdr,
        Some(false),
    )
    .await;
    owned_terminal_output(&app, &child.session_id, &mut events, b"OWNED_GUARDED").await;
    let display = state.session(&child.session_id).await.unwrap();
    assert!(display.bindings.herdr.lock().unwrap().is_some());
    assert!(
        !system_used.exists(),
        "the host's own Herdr ran: {:?}",
        fs::read_to_string(&system_used)
    );
    servers.stop().await;
}

/// Stops the labelled rmux daemon of an owned fixture even when an assertion fails.
struct RmuxServer {
    binary: PathBuf,
    sockets: PathBuf,
    label: &'static str,
}
/// An owned fixture whose remote commands find `rmux` on PATH and keep its daemon sockets in a private directory.
async fn rmux_fixture(
    binary: &std::path::Path,
    mosh: bool,
) -> (Fixture, tempfile::TempDir, tempfile::TempDir) {
    assert!(binary.is_absolute());
    let tools = tempfile::tempdir().unwrap();
    std::os::unix::fs::symlink(binary, tools.path().join("rmux")).unwrap();
    // The owned sshd takes its environment from plain `SetEnv` tokens.
    let sockets = tempfile::tempdir_in("/tmp").unwrap();
    let fixture = Fixture::with_environment(
        None,
        mosh,
        false,
        vec![
            ("PATH", tools.path().display().to_string()),
            ("RMUX_TMPDIR", sockets.path().display().to_string()),
        ],
    )
    .await;
    (fixture, tools, sockets)
}
impl RmuxServer {
    async fn stop_and_wait(&self) {
        let _ = self.command(&["kill-server"]).output().unwrap();
        timeout(BOUND, async {
            while socket_named(&self.sockets, self.label) {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("the rmux daemon must exit");
    }
    /// `pane_id:pane_pid` of the panes of the named session's current window: the identity a reattach must keep.
    fn identity(&self, session: &str) -> String {
        let output = self
            .command(&[
                "list-panes",
                "-t",
                &format!("={session}:"),
                "-F",
                "#{pane_id}:#{pane_pid}",
            ])
            .output()
            .unwrap();
        assert!(output.status.success(), "{output:?}");
        String::from_utf8(output.stdout).unwrap()
    }
    fn command(&self, args: &[&str]) -> Command {
        let mut command = Command::new(&self.binary);
        command
            .env_remove("TMUX")
            .env_remove("RMUX")
            .env("RMUX_TMPDIR", &self.sockets)
            .args(["-L", self.label])
            .args(args);
        command
    }
    fn pane_ids(&self) -> Vec<String> {
        let output = self
            .command(&["list-panes", "-a", "-F", "#{pane_id}"])
            .output()
            .unwrap();
        assert!(output.status.success(), "{output:?}");
        let mut ids = String::from_utf8(output.stdout)
            .unwrap()
            .lines()
            .map(str::to_owned)
            .collect::<Vec<_>>();
        ids.sort();
        ids
    }
}
impl Drop for RmuxServer {
    fn drop(&mut self) {
        let _ = self.command(&["kill-server"]).output();
    }
}
fn socket_named(directory: &std::path::Path, name: &str) -> bool {
    fs::read_dir(directory).unwrap().flatten().any(|entry| {
        entry.file_name() == name || (entry.path().is_dir() && socket_named(&entry.path(), name))
    })
}
async fn rmux_tree(
    app: &tauri::App<tauri::test::MockRuntime>,
    lease: &AccessLease,
    session: &str,
    label: Option<&str>,
) -> serde_json::Value {
    let tree = Box::pin(crate::multiplexer::multiplexer_tree(
        app.state(),
        app.state(),
        session.into(),
        label.map(Into::into),
        label.map(|_| crate::multiplexer::MultiplexerKind::Rmux),
        lease.clone(),
    ))
    .await
    .unwrap()
    .into_inner()
    .unwrap();
    serde_json::to_value(tree).unwrap()
}
#[tokio::test]
#[ignore = "requires owned OpenSSH and an absolute LAZYSH_TEST_RMUX binary"]
async fn real_ssh_rmux_discovers_attaches_and_acts_on_a_labelled_server() {
    use crate::multiplexer::{tmux_action, MultiplexerKind, MultiplexerKind::Rmux, TmuxAction};
    let binary = PathBuf::from(std::env::var("LAZYSH_TEST_RMUX").unwrap());
    let (f, _tools, sockets) = rmux_fixture(&binary, false).await;
    // An empty .zshrc keeps zsh's first-run wizard from taking the typed input in the pane.
    fs::write(f.dir.path().join(".zshrc"), "").unwrap();
    let label = "owned lab";
    let server = RmuxServer {
        binary,
        sockets: sockets.path().to_owned(),
        label,
    };
    let (_authority, lease) = unlocked_authority();
    let (app, state) = herdr_native_app(&f);
    let (source, _) = herdr_echo_source(&f, &state, &lease).await;
    let source_id = source.session_id.clone();
    // Probing a host with no rmux daemon admits rmux by capabilities and leaves no daemon or socket behind.
    let absent = rmux_tree(&app, &lease, &source_id, Some(label)).await;
    assert_eq!(absent["rmuxAvailable"], true);
    assert_eq!(absent["sessions"], serde_json::json!([]));
    let tool = absent["tools"]
        .as_array()
        .unwrap()
        .iter()
        .find(|tool| tool["kind"] == "rmux")
        .unwrap();
    let guarded = tool["version"] == "0.11.0";
    let missing = match tool["version"].as_str() {
        Some("0.10.0") => serde_json::json!(["jump", "confirmedInput"]),
        Some("0.11.0") => serde_json::json!(["jump", "confirmedInput", "history"]),
        version => panic!("unpinned rmux fixture version: {version:?}"),
    };
    assert_eq!(
        (&tool["support"], &tool["missing"]),
        (&serde_json::json!("degraded"), &missing)
    );
    assert!(
        !socket_named(sockets.path(), label),
        "discovery started an rmux daemon"
    );
    let directory = f.dir.path().to_str().unwrap().to_owned();
    let hostile = "literal'$(touch nope)#(printf bad);";
    for name in ["owned work", hostile] {
        Box::pin(tmux_action(
            app.state(),
            app.state(),
            source_id.clone(),
            TmuxAction::CreateSession {
                name: name.into(),
                directory: directory.clone(),
            },
            Some(label.into()),
            Some(Rmux),
            lease.clone(),
        ))
        .await
        .unwrap();
    }
    assert!(!f.dir.path().join("nope").exists());
    let tree = rmux_tree(&app, &lease, &source_id, Some(label)).await;
    let mut names = tree["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|session| session["name"].as_str().unwrap().to_owned())
        .collect::<Vec<_>>();
    names.sort();
    let mut expected = vec![hostile.to_owned(), "owned work".to_owned()];
    expected.sort();
    assert_eq!(names, expected);
    let mut panes = tree["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|session| session["windows"].as_array().unwrap())
        .flat_map(|window| window["panes"].as_array().unwrap())
        .map(|pane| pane["id"].as_str().unwrap().to_owned())
        .collect::<Vec<_>>();
    panes.sort();
    assert_eq!(
        panes,
        server.pane_ids(),
        "the parsed tree matches rmux list-panes -a"
    );
    // Attach through the product: a plain rmux terminal that is bound to its labelled rmux server.
    let (events, mut output) = super::test_support::json_events();
    let child = Box::pin(attach_multiplexer(
        lease.clone(),
        app.state(),
        source_id.clone(),
        Some(label.into()),
        Rmux,
        "owned work".into(),
        80,
        24,
        events,
        None,
        None,
    ))
    .await
    .unwrap()
    .into_inner()
    .unwrap();
    let native = state.session(&child.session_id).await.unwrap();
    assert_eq!(
        native.bindings.tmux_server.lock().unwrap().as_ref(),
        Some(
            &crate::tmux_server::TmuxServer::parse_for(
                crate::tmux_server::Binary::Rmux,
                Some(label)
            )
            .unwrap()
        )
    );
    let binding = native.bindings.tmux.lock().unwrap().clone();
    assert_eq!(binding.is_some(), guarded);
    // Typed before the rmux client takes over the terminal, the line is echoed by the SSH tty and never reaches the pane.
    owned_terminal_output(&app, &child.session_id, &mut output, b"\x1b[?1049h").await;
    Box::pin(write_stdin(
        lease.clone(),
        app.state(),
        child.session_id.clone(),
        "printf 'RMUX_%s\\n' READY\n".into(),
        None,
    ))
    .await
    .unwrap()
    .into_inner()
    .unwrap();
    owned_terminal_output(&app, &child.session_id, &mut output, b"RMUX_READY").await;
    // The bound terminal acts on its own server and refuses another family or label.
    let session_id = tree["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|session| session["name"] == "owned work")
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let create = |server: Option<&str>, kind: Option<MultiplexerKind>| {
        Box::pin(tmux_action(
            app.state(),
            app.state(),
            child.session_id.clone(),
            TmuxAction::CreateWindow {
                target: session_id.clone(),
                name: "second".into(),
                directory: directory.clone(),
            },
            server.map(Into::into),
            kind,
            lease.clone(),
        ))
    };
    assert!(create(None, Some(MultiplexerKind::Tmux)).await.is_err());
    assert!(create(Some("other"), None).await.is_err());
    create(None, None).await.unwrap();
    let bound = rmux_tree(&app, &lease, &child.session_id, None).await;
    let tool = bound["tools"]
        .as_array()
        .unwrap()
        .iter()
        .find(|tool| tool["kind"] == "rmux")
        .unwrap();
    assert_eq!(
        tool["missing"]
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry == "jump"),
        !guarded
    );
    let windows = bound["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|session| session["name"] == "owned work")
        .unwrap()["windows"]
        .as_array()
        .unwrap()
        .len();
    assert_eq!(windows, 2);
    assert_eq!(
        chat_fixture_call(
            &app,
            &lease,
            &child.session_id,
            serde_json::json!({"kind":"snapshot"}),
        )
        .await
        .is_ok(),
        guarded
    );
    assert_eq!(
        tool["missing"]
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry == "confirmedInput"),
        !guarded
    );
    let snapshot = Box::pin(crate::tmux_jump::tmux_jump_snapshot(
        lease.clone(),
        app.state(),
        app.state(),
        child.session_id.clone(),
    ))
    .await;
    assert_eq!(snapshot.is_ok(), guarded);
    if guarded {
        let other = RmuxServer {
            binary: server.binary.clone(),
            sockets: server.sockets.clone(),
            label: "owned other",
        };
        create_rmux_session(
            &app,
            &lease,
            &source,
            (other.label, "owned work"),
            &directory,
        )
        .await;
        let other_tree = rmux_tree(&app, &lease, &source_id, Some(other.label)).await;
        assert_eq!(other_tree["sessions"][0]["id"], session_id);
        let original_other_pane = other.identity("owned work");
        let snapshot = serde_json::to_value(snapshot.unwrap().into_inner().unwrap()).unwrap();
        Box::pin(jump_to_other_rmux_window(
            &app,
            &lease,
            &child.session_id,
            snapshot,
        ))
        .await;
        assert_eq!(other.identity("owned work"), original_other_pane);
        assert!(rmux_control_client_present(&server));
    }
    // Closing the tab leaves the durable session behind.
    Box::pin(disconnect_inner(&state, child.session_id.clone()))
        .await
        .unwrap();
    if let Some(binding) = binding {
        timeout(BOUND, binding.retired()).await.unwrap();
        timeout(BOUND, async {
            while rmux_control_client_present(&server) {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
    }
    let after = rmux_tree(&app, &lease, &source_id, Some(label)).await;
    assert_eq!(after["sessions"].as_array().unwrap().len(), 2);
}

#[tokio::test]
#[ignore = "requires owned OpenSSH and verified rmux 0.11.0"]
async fn real_rmux_verified_agent_prompt_receipts() {
    use crate::multiplexer::MultiplexerKind::Rmux;
    use serde_json::json;
    let binary = PathBuf::from(std::env::var("LAZYSH_TEST_RMUX").unwrap());
    let (f, _tools, sockets) = rmux_fixture(&binary, false).await;
    fs::write(f.dir.path().join(".zshrc"), "").unwrap();
    let agent = f.dir.path().join("claude");
    fs::copy("/usr/bin/cat", &agent).unwrap();
    let selected = f.dir.path().join("selected-prompt");
    let elsewhere = f.dir.path().join("other-prompt");
    let label = "owned prompt";
    let server = RmuxServer {
        binary: binary.clone(),
        sockets: sockets.path().to_owned(),
        label,
    };
    let other = RmuxServer {
        binary,
        sockets: sockets.path().to_owned(),
        label: "other prompt",
    };
    let create = |server: &RmuxServer, program: &std::path::Path, output: &std::path::Path| {
        let command = raw_command(program, output);
        let out = server
            .command(&["new-session", "-d", "-s", "recorded", &command])
            .output()
            .unwrap();
        assert!(out.status.success(), "{out:?}");
    };
    create(&server, &agent, &selected);
    create(&other, &agent, &elsewhere);
    timeout(BOUND, async {
        while !selected.exists() || !elsewhere.exists() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    let pane_program = server
        .command(&[
            "display-message",
            "-p",
            "-t",
            "%0",
            "#{pane_current_command}",
        ])
        .output()
        .unwrap();
    assert_eq!(
        String::from_utf8_lossy(&pane_program.stdout).trim(),
        "claude"
    );
    let tty = server
        .command(&["display-message", "-p", "-t", "%0", "#{pane_tty}"])
        .output()
        .unwrap();
    let tty = String::from_utf8(tty.stdout).unwrap().trim().to_owned();
    fs::write(&tty, b"\x1b[?2004h").unwrap();
    let (_authority, lease) = unlocked_authority();
    let (app, state) = herdr_native_app(&f);
    let (source, _) = herdr_echo_source(&f, &state, &lease).await;
    let attach = || async {
        let (events, mut output) = super::test_support::json_events();
        let child = Box::pin(attach_multiplexer(
            lease.clone(),
            app.state(),
            source.session_id.clone(),
            Some(label.into()),
            Rmux,
            "recorded".into(),
            80,
            24,
            events,
            None,
            None,
        ))
        .await
        .unwrap()
        .into_inner()
        .unwrap();
        owned_terminal_output(&app, &child.session_id, &mut output, b"\x1b[?1049h").await;
        child
    };
    let child = attach().await;
    let context = json!({"agent":"claude","path":"/owned/reported","view":"conversation","inlineImages":false});
    let snapshot = chat_fixture_call(&app, &lease, &child.session_id, json!({"kind":"snapshot"}))
        .await
        .unwrap();
    assert_eq!(snapshot["paneCommand"], "claude");
    let wrong = json!({"agent":"codex","path":"/owned/reported","view":"conversation","inlineImages":false});
    assert!(chat_fixture_call(
        &app,
        &lease,
        &child.session_id,
        json!({"kind":"bind","source":wrong,"destination":snapshot["destination"]})
    )
    .await
    .is_err());
    let bound = chat_fixture_bind(&app, &lease, &child.session_id, &context).await;
    let send = |operation, input| json!({"kind":"input","receipt":bound["receipt"],"source":context,"operation":operation,"input":input});
    chat_fixture_rejected(
        &app,
        &lease,
        &child.session_id,
        send(1, json!({"kind":"insert","text":"not an ordinary prompt"})),
        &selected,
        b"",
    )
    .await;
    let mut expected = Vec::new();
    let long = "owned 界\n".repeat(1000);
    for (index, (kind, text)) in [
        ("send", "owned é 界 😀"),
        ("send", "one\n界"),
        ("send_long", long.as_str()),
    ]
    .into_iter()
    .enumerate()
    {
        let operation = index + 1;
        let delivered = chat_fixture_call(
            &app,
            &lease,
            &child.session_id,
            send(operation, json!({"kind":kind,"text":text})),
        )
        .await
        .unwrap();
        assert_eq!(
            delivered,
            json!({"kind":"delivered","nextOperation":operation+1})
        );
        if text.contains('\n') {
            expected.extend_from_slice(b"\x1b[200~");
        }
        expected.extend_from_slice(text.as_bytes());
        if text.contains('\n') {
            expected.extend_from_slice(b"\x1b[201~");
        }
        expected.push(b'\r');
        chat_fixture_bytes(&selected, &expected).await;
        assert!(fs::read(&elsewhere).unwrap().is_empty());
    }
    fs::write(&tty, b"\x1b[?2004l").unwrap();
    timeout(BOUND, async {
        while server
            .command(&["display-message", "-p", "-t", "%0", "#{bracket_paste_flag}"])
            .output()
            .unwrap()
            .stdout
            != b"0\n"
        {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    chat_fixture_rejected(
        &app,
        &lease,
        &child.session_id,
        send(4, json!({"kind":"send","text":"do not\nsplit this"})),
        &selected,
        &expected,
    )
    .await;
    let rebound = chat_fixture_bind(&app, &lease, &child.session_id, &context).await;
    let window = server
        .command(&["new-window", "-d", "-t", "recorded", "-n", "other"])
        .output()
        .unwrap();
    assert!(window.status.success());
    let moved = server
        .command(&["select-window", "-t", "recorded:other"])
        .output()
        .unwrap();
    assert!(moved.status.success());
    chat_fixture_rejected(
        &app,
        &lease,
        &child.session_id,
        json!({"kind":"input","receipt":rebound["receipt"],"source":context,"operation":1,"input":{"kind":"send","text":"stale"}}),
        &selected,
        &expected,
    )
    .await;
    assert!(fs::read(&elsewhere).unwrap().is_empty());
    let moved_back = server
        .command(&["select-window", "-t", "@0"])
        .output()
        .unwrap();
    assert!(moved_back.status.success(), "{moved_back:?}");
    let rebound = chat_fixture_bind(&app, &lease, &child.session_id, &context).await;
    let native = state.session(&child.session_id).await.unwrap();
    let binding = native.bindings.tmux.lock().unwrap().clone().unwrap();
    let (release, pending) = binding.fixture_held_input(&lease, native.cancel.subscribe(), json!({"kind":"input","receipt":rebound["receipt"],"source":context,"operation":1,"input":{"kind":"send","text":"not the same program"}})).await;
    let replacement = f.dir.path().join("replacement-prompt");
    let command = raw_command(std::path::Path::new("/usr/bin/cat"), &replacement);
    let respawn = server
        .command(&["respawn-pane", "-k", "-t", "%0", &command])
        .output()
        .unwrap();
    assert!(respawn.status.success(), "{respawn:?}");
    timeout(BOUND, async {
        while !replacement.exists()
            || server
                .command(&[
                    "display-message",
                    "-p",
                    "-t",
                    "%0",
                    "#{pane_current_command}",
                ])
                .output()
                .unwrap()
                .stdout
                != b"cat\n"
        {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    release_refused_input(release, pending, &replacement).await;
    assert_eq!(fs::read(&selected).unwrap(), expected);
    // Keep a currently valid receipt across replacement of the daemon, not one already retired by the previous refusal.
    let codex = f.dir.path().join("codex");
    fs::copy("/usr/bin/cat", &codex).unwrap();
    let before_restart = f.dir.path().join("before-restart-prompt");
    let respawn = server
        .command(&[
            "respawn-pane",
            "-k",
            "-t",
            "%0",
            &raw_command(&codex, &before_restart),
        ])
        .output()
        .unwrap();
    assert!(respawn.status.success(), "{respawn:?}");
    timeout(BOUND, async {
        while !before_restart.exists() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    let live = chat_fixture_bind(&app, &lease, &child.session_id, &wrong).await;
    let action = |operation, text| json!({"kind":"input","receipt":live["receipt"],"source":wrong,"operation":operation,"input":{"kind":"send","text":text}});
    let delivered = chat_fixture_call(&app, &lease, &child.session_id, action(1, "codex prompt"))
        .await
        .unwrap();
    assert_eq!(delivered, json!({"kind":"delivered","nextOperation":2}));
    chat_fixture_bytes(&before_restart, b"codex prompt\r").await;
    server.stop_and_wait().await;
    let restarted = f.dir.path().join("restarted-prompt");
    create(&server, &codex, &restarted);
    timeout(BOUND, async {
        while !restarted.exists() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    chat_fixture_rejected(
        &app,
        &lease,
        &child.session_id,
        action(2, "old daemon"),
        &restarted,
        b"",
    )
    .await;
    let new_child = attach().await;
    chat_fixture_rejected(
        &app,
        &lease,
        &new_child.session_id,
        action(2, "old receipt on new display"),
        &restarted,
        b"",
    )
    .await;
    let fresh = chat_fixture_bind(&app, &lease, &new_child.session_id, &wrong).await;
    assert_ne!(fresh["receipt"], live["receipt"]);
    assert_ne!(
        fresh["destination"]["generation"],
        live["destination"]["generation"]
    );
    Box::pin(disconnect_inner(&state, new_child.session_id))
        .await
        .unwrap();
    assert!(fs::read(&elsewhere).unwrap().is_empty());
    Box::pin(disconnect_inner(&state, child.session_id))
        .await
        .unwrap();
}

async fn jump_to_other_rmux_window(
    app: &tauri::App<tauri::test::MockRuntime>,
    lease: &AccessLease,
    id: &str,
    snapshot: serde_json::Value,
) {
    let current = &snapshot["current"];
    let session = snapshot["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|session| session["id"] == current["sessionId"])
        .unwrap();
    let next = session["windows"]
        .as_array()
        .unwrap()
        .iter()
        .find(|window| window["id"] != current["windowId"])
        .unwrap();
    Box::pin(crate::tmux_jump::tmux_jump(
        lease.clone(),
        app.state(),
        app.state(),
        id.into(),
        snapshot["generation"].as_str().unwrap().into(),
        session["id"].as_str().unwrap().into(),
        next["id"].as_str().unwrap().into(),
        None,
    ))
    .await
    .unwrap()
    .into_inner()
    .unwrap();
    let moved = Box::pin(snapshot_value(app, lease, id)).await;
    assert_eq!(moved["current"]["windowId"], next["id"]);
}

fn rmux_control_client_present(server: &RmuxServer) -> bool {
    let output = server
        .command(&["list-clients", "-F", "#{client_control_mode}"])
        .output()
        .unwrap();
    assert!(output.status.success(), "{output:?}");
    String::from_utf8(output.stdout)
        .unwrap()
        .lines()
        .any(|line| line == "1")
}

async fn create_rmux_session(
    app: &tauri::App<tauri::test::MockRuntime>,
    lease: &AccessLease,
    source: &Connected,
    (label, name): (&str, &str),
    directory: &str,
) {
    crate::multiplexer::tmux_action(
        app.state(),
        app.state(),
        source.session_id.clone(),
        crate::multiplexer::TmuxAction::CreateSession {
            name: name.into(),
            directory: directory.into(),
        },
        Some(label.into()),
        Some(crate::multiplexer::MultiplexerKind::Rmux),
        lease.clone(),
    )
    .await
    .unwrap();
}
/// A fresh SSH connection on `app`, then the product attach of an rmux session on it; a refusal is returned as its error kind.
async fn reattach_rmux(
    fixture: &Fixture,
    app: &tauri::App<tauri::test::MockRuntime>,
    lease: &AccessLease,
    (label, name): (&str, &str),
    create_if_missing: Option<bool>,
) -> (
    std::result::Result<Connected, &'static str>,
    mpsc::UnboundedReceiver<serde_json::Value>,
) {
    let handle = fixture.fresh_handle(&app.state()).await;
    let (source, _) = echo_source_on(&handle, &app.state(), lease).await;
    let (events, receiver) = super::test_support::json_events();
    let attached = attach_multiplexer(
        lease.clone(),
        app.state(),
        source.session_id,
        Some(label.into()),
        crate::multiplexer::MultiplexerKind::Rmux,
        name.into(),
        80,
        24,
        events,
        create_if_missing,
        None,
    )
    .await
    .map(|attached| attached.into_inner().unwrap())
    .map_err(|error| {
        error
            .into_inner()
            .map(|error| error.kind())
            .unwrap_or("access_changed")
    });
    (attached, receiver)
}
#[tokio::test]
#[ignore = "requires owned OpenSSH and an absolute LAZYSH_TEST_RMUX binary"]
async fn real_rmux_reattaches_a_live_session_and_reports_a_vanished_one() {
    let binary = PathBuf::from(std::env::var("LAZYSH_TEST_RMUX").unwrap());
    let (mut f, _tools, sockets) = rmux_fixture(&binary, false).await;
    fs::write(f.dir.path().join(".zshrc"), "").unwrap();
    let (label, name) = ("owned lab", "saved work");
    let server = RmuxServer {
        binary,
        sockets: sockets.path().to_owned(),
        label,
    };
    let (_authority, lease) = unlocked_authority();
    let directory = f.dir.path().to_str().unwrap();
    let (first, first_state) = herdr_native_app(&f);
    let original = f.handle.take().unwrap();
    let (old_handle, transport) = (Arc::downgrade(&original), original.handle.clone());
    let (source, _) = echo_source_on(&original, &first_state, &lease).await;
    create_rmux_session(&first, &lease, &source, (label, name), directory).await;
    let identity = server.identity(name);
    let (attached, mut output) = reattach_rmux(&f, &first, &lease, (label, name), None).await;
    let child = attached.expect("a live rmux session attaches without a prompt");
    owned_terminal_output(&first, &child.session_id, &mut output, b"\x1b[?1049h").await;
    write_stdin(
        lease.clone(),
        first.state(),
        child.session_id.clone(),
        "printf 'BEFORE-%s\\n' DROP\n".into(),
        None,
    )
    .await
    .unwrap()
    .into_inner()
    .unwrap();
    owned_terminal_output(&first, &child.session_id, &mut output, b"BEFORE-DROP").await;
    // A dropped connection (the app lives on), then an app that was killed and started again: each reattaches the same pane.
    first_state.cancel_for_renderer_rebind().await;
    drop(original);
    let mut phase = "wrapper";
    timeout(BOUND, retire_transport(old_handle, transport, &mut phase))
        .await
        .unwrap_or_else(|_| panic!("the first SSH transport must retire; phase={phase}"));
    let second = tauri::test::mock_app();
    second.manage(AppState::new(f.dir.path().join("second-lifetime")).unwrap());
    second.manage(crate::local::LocalState::default());
    for app in [&first, &second] {
        let (attached, mut output) = reattach_rmux(&f, app, &lease, (label, name), None).await;
        let child = attached.expect("the rmux session survives the connection");
        owned_terminal_output(app, &child.session_id, &mut output, b"BEFORE-DROP").await;
        assert_eq!(
            server.identity(name),
            identity,
            "the same pane keeps running"
        );
        app.state::<AppState>().cancel_for_renderer_rebind().await;
    }
    // The daemon is in memory: once it is gone the session is reported missing, nothing is started to find out, and the person's
    // choice to recreate brings the same name back.
    server.stop_and_wait().await;
    let vanished = |attached: std::result::Result<Connected, &'static str>| {
        assert_eq!(attached.err(), Some("multiplexer_session_missing"))
    };
    vanished(
        reattach_rmux(&f, &second, &lease, (label, name), None)
            .await
            .0,
    );
    assert!(
        !socket_named(sockets.path(), label),
        "reporting a vanished session started an rmux daemon"
    );
    // A daemon that lives on without the session is the same case.
    let (source, _) = echo_source_on(
        &f.fresh_handle(&second.state()).await,
        &second.state(),
        &lease,
    )
    .await;
    create_rmux_session(&second, &lease, &source, (label, "other"), directory).await;
    vanished(
        reattach_rmux(&f, &second, &lease, (label, name), None)
            .await
            .0,
    );
    let (attached, mut output) =
        reattach_rmux(&f, &second, &lease, (label, name), Some(true)).await;
    let child = attached.expect("a vanished session is recreated on request");
    owned_terminal_output(&second, &child.session_id, &mut output, b"\x1b[?1049h").await;
    assert_ne!(
        server.identity(name),
        identity,
        "a new pane replaces the lost one"
    );
    assert!(
        server.identity("other").contains(':'),
        "the other session is untouched"
    );
}

#[tokio::test]
#[ignore = "requires owned OpenSSH, LAZYSH_TEST_TMUX and LAZYSH_EXPECT_MUX_SUPPORT; optional LAZYSH_TEST_ZELLIJ, LAZYSH_TEST_HERDR_STOCK and LAZYSH_TEST_RMUX"]
async fn real_ssh_discovery_reports_multiplexer_versions_and_support() {
    // For example `tmux=full zellij=full herdr=full`; each named tool must be supplied.
    let expected = std::env::var("LAZYSH_EXPECT_MUX_SUPPORT").unwrap();
    let tools = tempfile::tempdir().unwrap();
    let mut versions = std::collections::BTreeMap::new();
    for pair in expected.split_whitespace() {
        let (kind, _) = pair.split_once('=').unwrap();
        let (variable, flag) = match kind {
            "tmux" => ("LAZYSH_TEST_TMUX", "-V"),
            "zellij" => ("LAZYSH_TEST_ZELLIJ", "--version"),
            "herdr" => ("LAZYSH_TEST_HERDR_STOCK", "--version"),
            // `rmux -V` prints tmux branding; the version is in the capability record.
            "rmux" => ("LAZYSH_TEST_RMUX", "capabilities"),
            _ => panic!("unknown multiplexer {kind}"),
        };
        let binary = std::env::var(variable).unwrap();
        std::os::unix::fs::symlink(&binary, tools.path().join(kind)).unwrap();
        let output = Command::new(&binary).arg(flag).output().unwrap();
        let line = String::from_utf8(output.stdout).unwrap();
        let version = if kind == "rmux" {
            line.lines()
                .find_map(|row| row.strip_prefix("version:"))
                .unwrap()
                .trim()
        } else {
            line.lines()
                .next()
                .unwrap()
                .strip_prefix(kind)
                .unwrap()
                .trim()
        };
        versions.insert(kind.to_owned(), version.to_owned());
    }
    // The fixture puts the Herdr directory first on the owned sshd's PATH.
    let f = Fixture::with_herdr(Some(&tools.path().join("herdr"))).await;
    let (_authority, lease) = unlocked_authority();
    let (app, state) = herdr_native_app(&f);
    let (source, _) = herdr_echo_source(&f, &state, &lease).await;
    let discovery = discover(&app, &source.session_id, &lease).await;
    let discovery = serde_json::to_value(discovery).unwrap();
    eprintln!("owned discovery tools: {}", discovery["tools"]);
    for pair in expected.split_whitespace() {
        let (kind, support) = pair.split_once('=').unwrap();
        let tool = discovery["tools"]
            .as_array()
            .unwrap()
            .iter()
            .find(|tool| tool["kind"] == kind)
            .unwrap_or_else(|| panic!("{kind} was not discovered"));
        assert_eq!(tool["version"], versions[kind].as_str(), "{kind}");
        assert_eq!(tool["support"], support, "{kind}");
        // The stock Herdr's own `herdr api schema` over real OpenSSH.
        if kind == "herdr" {
            assert_eq!(tool["schemaVersion"], 1);
        }
        assert_eq!(discovery[format!("{kind}Available")], true);
    }
}

async fn echo_source_and_session(
    f: &Fixture,
    state: &AppState,
    lease: &AccessLease,
) -> (Connected, std::sync::Arc<Session>) {
    let (source, _) = herdr_echo_source(f, state, lease).await;
    let session = state.session(&source.session_id).await.unwrap();
    (source, session)
}

/// A stand-in companion on the owned sshd's remote PATH records the arguments it is called with.
async fn recording_companion(mosh: bool) -> (Fixture, tempfile::TempDir, std::path::PathBuf) {
    let bin = tempfile::tempdir().unwrap();
    let calls = bin.path().join("calls");
    let companion = bin.path().join("lazysh-agent");
    fs::write(
        &companion,
        format!(
            "#!/bin/sh\necho \"$@\" >> {}\n",
            quote(calls.to_str().unwrap())
        ),
    )
    .unwrap();
    fs::set_permissions(&companion, fs::Permissions::from_mode(0o700)).unwrap();
    let fixture = Fixture::with_environment(
        None,
        mosh,
        false,
        // Only the stand-in: system directories here would shadow `LAZYSH_TEST_TMUX` with the host's own tmux.
        vec![("PATH", bin.path().display().to_string())],
    )
    .await;
    (fixture, bin, calls)
}

/// Waits for the report of a killed server and returns everything the companion was asked.
async fn companion_calls(calls: &std::path::Path, expected: bool) -> String {
    let started = std::time::Instant::now();
    while expected && !calls.exists() && started.elapsed() < BOUND {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    tokio::time::sleep(Duration::from_millis(200)).await;
    fs::read_to_string(calls).unwrap_or_default()
}

fn assert_one_loss_report(seen: &str) {
    assert_eq!(seen.lines().count(), 1, "{seen:?}");
    let id = seen
        .trim()
        .strip_prefix("relay report-multiplexer-failure --event-id ")
        .unwrap_or_else(|| panic!("unexpected companion call {seen:?}"));
    assert!(uuid::Uuid::parse_str(id).is_ok());
}

#[tokio::test]
#[ignore = "requires OpenSSH, tmux and an owned Mosh server (LAZYSH_NATIVE_MOSH_SERVER)"]
async fn real_mosh_tmux_reports_a_killed_server_over_the_surviving_ssh_connection() {
    let (f, _bin, calls) = recording_companion(true).await;
    fs::write(f.dir.path().join(".zshrc"), "").unwrap();
    let (app, state) = herdr_native_app(&f);
    let (_authority, lease) = unlocked_authority();
    let (source, parent) = echo_source_and_session(&f, &state, &lease).await;
    parent.handle.host_probe.assume_path_companion();
    let entry = crate::multiplexer::Entry {
        kind: crate::multiplexer::MultiplexerKind::Tmux,
        name: "alpha".into(),
        tmux_server: Some("lost".into()),
        create_if_missing: true,
        backend: None,
    };
    let (child, _receiver) = mosh_entry_child(&app, &lease, &source, entry).await;
    retire_bootstrap(&state, &source, &parent).await;
    drop(parent);
    let native = state.session(&child.session_id).await.unwrap();
    // The owned sshd may run in its own PID namespace, so the server is killed from the host's side.
    crate::ssh::exec_for_access(
        &native,
        "kill -9 $(tmux -L lost display-message -p '#{pid}')".into(),
        &lease,
    )
    .await
    .unwrap();
    assert_one_loss_report(&companion_calls(&calls, true).await);
    disconnect_inner(&state, child.session_id.clone())
        .await
        .unwrap();
}

#[tokio::test]
#[ignore = "requires owned local OpenSSH sshd and tmux 3.4+; unexpected server exit report acceptance"]
async fn real_tmux_jump_reports_only_a_killed_server_over_the_surviving_ssh_connection() {
    timeout(Duration::from_secs(30), server_loss_probe())
        .await
        .expect("bounded server loss fixture");
}
async fn server_loss_probe() {
    let (f, _bin, calls) = recording_companion(false).await;
    let state = AppState::new(f.dir.path().join("loss-config")).unwrap();
    let (_access, lease) = unlocked_authority();
    let source = f.neutral(&state, &lease).await.session_id;
    let handle = state.session(&source).await.unwrap().handle.clone();
    // Closing the tab that opened the display must not silence the report.
    disconnect_inner(&state, source).await.unwrap();
    for crash in [false, true] {
        f.local(&["new-session", "-d", "-s", "alpha"]);
        let (_channel, _initial, identity, _marker) = attach_alpha(&f, "").await;
        let control = crate::tmux_jump::prepare_command(
            f.handle(),
            identity,
            format!(
                "{} -C attach-session -f no-output,ignore-size -t alpha",
                f.prefix()
            ),
            &lease,
            crate::tmux_server::Binary::Tmux,
        )
        .await
        .unwrap();
        let (_cancel, cancellation) = watch::channel(false);
        let binding = crate::tmux_jump::start(
            control
                .with_server_loss_report(report_multiplexer_failure(handle.clone(), lease.clone())),
            cancellation,
        );
        if crash {
            let pid = f.local(&["display-message", "-p", "#{pid}"]);
            let status = Command::new("kill").args(["-9", &pid]).status().unwrap();
            assert!(status.success());
        } else {
            f.kill_server();
        }
        // The actor drops its request queue after the report is scheduled.
        timeout(BOUND * 2, binding.retired())
            .await
            .expect("the control actor retires with its server");
        let seen = companion_calls(&calls, crash).await;
        if crash {
            assert_one_loss_report(&seen);
        } else {
            assert_eq!(seen, "", "a clean shutdown is not a loss");
        }
    }
}
