//! The real Windows `sshd.exe` under each default shell, reached by the app's own SSH client.
//! Needs Windows with the OpenSSH Server capability and administrator rights: a case sets `DefaultShell` under
//! `HKLM\SOFTWARE\OpenSSH`, and the user's `Path` and `LAZYSH_STATE_DIR` under `HKCU\Environment`, then puts them back.
use super::*;
use std::{path::Path, process::Command};
use tauri::Manager;

const SSH: &str = r"HKLM\SOFTWARE\OpenSSH";
const USER: &str = r"HKCU\Environment";
/// Two cases write the same machine-wide registry values, so they never overlap in a process.
static MACHINE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn reg(arguments: &[&str]) -> std::process::Output {
    Command::new("reg.exe").args(arguments).output().unwrap()
}

/// The value `name` under `key` as `reg query` reports it: its type and its data.
fn registered(key: &str, name: &str) -> Option<(String, String)> {
    let query = reg(&["query", key, "/v", name]);
    let text = String::from_utf8_lossy(&query.stdout);
    let line = text
        .lines()
        .find_map(|line| line.trim().strip_prefix(name))?;
    let (kind, data) = line.trim_start().split_once(char::is_whitespace)?;
    query
        .status
        .success()
        .then(|| (kind.into(), data.trim().into()))
}

/// A registry value for as long as this lives; dropping it, also while unwinding, puts back the value it replaced or removes its own.
struct Registry {
    key: String,
    name: String,
    previous: Option<(String, String)>,
}
impl Registry {
    fn set(key: &str, name: &str, kind: &str, data: &str) -> Self {
        let previous = registered(key, name);
        let added = reg(&["add", key, "/v", name, "/t", kind, "/d", data, "/f"]);
        assert!(
            added.status.success(),
            "{name} under {key} was not set (HKLM needs administrator rights): {}",
            String::from_utf8_lossy(&added.stderr)
        );
        Self {
            key: key.into(),
            name: name.into(),
            previous,
        }
    }
    /// `directory` first on the user's `PATH`, in the type the user's value already has.
    fn path_with(directory: &Path) -> Self {
        let (kind, old) =
            registered(USER, "Path").unwrap_or(("REG_EXPAND_SZ".into(), String::new()));
        let path = [directory.display().to_string(), old]
            .into_iter()
            .filter(|part| !part.is_empty())
            .collect::<Vec<_>>()
            .join(";");
        Self::set(USER, "Path", &kind, &path)
    }
}
impl Drop for Registry {
    fn drop(&mut self) {
        let (key, name) = (&self.key, &self.name);
        let restored = match &self.previous {
            Some((kind, data)) => reg(&["add", key, "/v", name, "/t", kind, "/d", data, "/f"]),
            None => reg(&["delete", key, "/v", name, "/f"]),
        };
        let message = format!(
            "{name} under {key} was not restored: {}",
            String::from_utf8_lossy(&restored.stderr)
        );
        // Panicking while another panic unwinds would abort the run and hide the first failure.
        if !restored.status.success() {
            if std::thread::panicking() {
                eprintln!("{message}");
            } else {
                panic!("{message}");
            }
        }
    }
}

#[derive(Clone, Copy)]
pub(super) enum Shell {
    Cmd,
    PowerShell,
}
impl Shell {
    pub fn name(self) -> &'static str {
        match self {
            Shell::Cmd => "cmd.exe",
            Shell::PowerShell => "Windows PowerShell",
        }
    }
    pub fn program(self) -> PathBuf {
        let system = PathBuf::from(std::env::var_os("SystemRoot").unwrap()).join("System32");
        match self {
            Shell::Cmd => system.join("cmd.exe"),
            Shell::PowerShell => system.join(r"WindowsPowerShell\v1.0\powershell.exe"),
        }
    }
    /// What `echo %OS% $PSVersionTable.PSVersion.Major` prints, words only: `cmd.exe` expands `%OS%`, PowerShell the variable
    /// (and prints one word to a line).
    fn echo(self) -> &'static str {
        match self {
            Shell::Cmd => "Windows_NT $PSVersionTable.PSVersion.Major",
            Shell::PowerShell => "%OS% 5",
        }
    }
    /// The status the shell reports when the companion exits 2: `powershell.exe -Command` turns any failure into 1.
    fn failure(self) -> u32 {
        match self {
            Shell::Cmd => 2,
            Shell::PowerShell => 1,
        }
    }
}

struct Observed {
    status: Option<u32>,
    stdout: String,
    stderr: String,
}
async fn observe(
    session: &Session,
    lease: &AccessLease,
    shell: Shell,
    command: String,
) -> Observed {
    let output = exec_status(
        session,
        command.clone(),
        lease,
        Duration::from_secs(60),
        FILE_LIMIT as usize,
        None,
        &mut |_| {},
    )
    .await
    .unwrap_or_else(|error| panic!("{}: `{command}` did not run: {error:?}", shell.name()));
    let text = |bytes: &[u8]| String::from_utf8_lossy(bytes).trim().to_owned();
    Observed {
        status: output.status,
        stdout: text(&output.stdout),
        stderr: text(&output.stderr),
    }
}

/// The owned `sshd.exe` under one default shell, and what its sessions inherit from the registry: set for the case and put
/// back by `stop`. Every connection asks the host who it is afresh, so what the host holds when one opens (a managed
/// companion, say) is what its commands see.
pub(super) struct Owned {
    name: &'static str,
    pub sshd: owned_sshd::OwnedSshd,
    registry: Vec<Registry>,
    pub directory: tempfile::TempDir,
    pub host: Host,
    pub user_key: russh::keys::PrivateKey,
    pub lease: AccessLease,
    pub port: u16,
    keys: Vec<(&'static str, String)>,
    before: Vec<Option<(String, String)>>,
    _machine: tokio::sync::MutexGuard<'static, ()>,
}
impl Owned {
    /// Starts the server in `directory` with `environment` (and `bin` first on the user's `PATH`) for its sessions.
    pub async fn start(
        shell: Shell,
        directory: tempfile::TempDir,
        bin: Option<&Path>,
        environment: &[(&'static str, String)],
    ) -> (Self, AppState) {
        let name = shell.name();
        let machine = MACHINE.lock().await;
        let mut keys = vec![(SSH, "DefaultShell".to_owned())];
        keys.extend(bin.map(|_| (USER, "Path".to_owned())));
        keys.extend(
            environment
                .iter()
                .map(|(name, _)| (USER, (*name).to_owned())),
        );
        let touched = |keys: &[(&str, String)]| {
            keys.iter()
                .map(|(key, name)| registered(key, name))
                .collect::<Vec<_>>()
        };
        let before = touched(&keys);
        let program = shell.program().display().to_string();
        let mut registry = vec![Registry::set(SSH, "DefaultShell", "REG_SZ", &program)];
        assert_eq!(
            registered(SSH, "DefaultShell"),
            Some(("REG_SZ".into(), program)),
            "{name}: the registry does not hold the default shell this case runs under"
        );
        // The host's own environment, which is where sshd takes a session's from.
        registry.extend(bin.map(Registry::path_with));
        registry.extend(
            environment
                .iter()
                .map(|(variable, value)| Registry::set(USER, variable, "REG_SZ", value)),
        );
        let (host_key, user_key) = (ed25519_key(), ed25519_key());
        let authorized = directory.path().join("authorized_keys");
        // sshd splits `AuthorizedKeysFile` on blanks.
        assert!(!authorized.to_str().unwrap().contains(char::is_whitespace));
        fs::write(&authorized, user_key.public_key().to_openssh().unwrap()).unwrap();
        let port = owned_sshd::free_port();
        let sftp_server = PathBuf::from(std::env::var_os("SystemRoot").unwrap())
            .join(r"System32\OpenSSH\sftp-server.exe");
        let settings = format!(
            "AuthorizedKeysFile {}\nSubsystem sftp \"{}\"\n",
            owned_sshd::slashes(&authorized),
            owned_sshd::slashes(&sftp_server)
        );
        let sshd =
            owned_sshd::OwnedSshd::start(directory.path(), port, &host_key, &settings, &[]).await;
        let app_state = AppState::new(directory.path().join("config")).unwrap();
        let host: Host = serde_json::from_value(serde_json::json!({
            "id": "windows-openssh",
            "name": "Windows OpenSSH fixture",
            "hostname": "127.0.0.1",
            "port": port,
            "username": std::env::var("USERNAME").unwrap(),
            "fingerprint": host_key.public_key().fingerprint(HashAlg::Sha256).to_string(),
        }))
        .unwrap();
        app_state.config().unwrap().hosts.push(host.clone());
        let owned = Self {
            name,
            sshd,
            registry,
            directory,
            host,
            user_key,
            lease: access_lease(),
            port,
            keys,
            before,
            _machine: machine,
        };
        (owned, app_state)
    }
    /// A new SSH connection to the owned server.
    pub async fn connect(
        &self,
        state: &AppState,
    ) -> (Arc<Session>, (mpsc::Receiver<Input>, watch::Receiver<bool>)) {
        let handle = authenticate(
            state,
            &self.host,
            None,
            Some(
                self.user_key
                    .to_openssh(Default::default())
                    .unwrap()
                    .to_string(),
            ),
            None,
        )
        .await
        .unwrap_or_else(|error| panic!("{}: {error:?}\n{}", self.name, self.sshd.log()));
        let (input, input_end) = mpsc::channel(1);
        let (cancel, cancel_end) = watch::channel(false);
        let session = Session::new(
            Arc::new(handle),
            input,
            cancel,
            self.lease.clone(),
            check_size,
        );
        (Arc::new(session), (input_end, cancel_end))
    }
    /// Everything the case started or changed is gone: the server stops listening and the registry is what it was.
    pub async fn stop(self) {
        let Self {
            name,
            sshd,
            registry,
            port,
            keys,
            before,
            ..
        } = self;
        drop(sshd);
        assert!(
            tokio::net::TcpStream::connect(("127.0.0.1", port))
                .await
                .is_err(),
            "{name}: the owned sshd still accepts connections"
        );
        drop(registry);
        let after = keys
            .iter()
            .map(|(key, name)| registered(key, name))
            .collect::<Vec<_>>();
        assert_eq!(after, before, "{name}: the registry was not restored");
    }
}

/// The managed companion the app prefers over the `PATH`, in the real `%LOCALAPPDATA%` of the user the server runs
/// sessions as. Whatever this created, and only that, is removed again, also while a failing case unwinds.
struct Managed {
    executable: PathBuf,
    created: Vec<PathBuf>,
}
impl Managed {
    fn place(program: &Path) -> Self {
        let data = PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap());
        let (lazysh, companion) = (data.join("lazysh"), data.join("lazysh").join("companion"));
        let executable = companion.join("lazysh-agent.exe");
        assert!(
            !executable.exists(),
            "{} is a companion this case did not install: it never replaces one",
            executable.display()
        );
        let created: Vec<_> = [lazysh, companion.clone()]
            .into_iter()
            .filter(|directory| !directory.exists())
            .collect();
        fs::create_dir_all(&companion).unwrap();
        let managed = Self {
            executable,
            created,
        };
        // What a created directory inherits from the profile could grant others more than the app admits.
        if let Some(outermost) = managed.created.first() {
            lazysh_common::windows_acl::fixtures::restrict(outermost);
        }
        fs::copy(program, &managed.executable).unwrap();
        assert_eq!(
            lazysh_common::windows_acl::admit_namespace(
                &data,
                &["lazysh", "companion"],
                "lazysh-agent.exe",
                lazysh_common::windows_acl::admit_path,
                lazysh_common::windows_acl::local_kind,
            ),
            Ok(true),
            "the app would not admit the managed companion this case placed in {}",
            data.display()
        );
        managed
    }
}
impl Drop for Managed {
    fn drop(&mut self) {
        let removed = fs::remove_file(&self.executable).and_then(|()| {
            self.created
                .iter()
                .rev()
                .try_for_each(|directory| fs::remove_dir(directory))
        });
        if let Err(error) = removed {
            let message = format!("the managed companion was not removed: {error}");
            if std::thread::panicking() {
                eprintln!("{message}");
            } else {
                panic!("{message}");
            }
        }
    }
}

async fn verify(shell: Shell) {
    let name = shell.name();
    let directory = tempfile::tempdir().unwrap();
    let (bin, state_dir) = (directory.path().join("bin"), directory.path().join("state"));
    fs::create_dir_all(&bin).unwrap();
    fs::create_dir_all(&state_dir).unwrap();
    fs::copy(
        std::env::var_os("LAZYSH_TEST_AGENT_BIN")
            .expect("build lazysh-agent from this checkout and pass it as LAZYSH_TEST_AGENT_BIN"),
        bin.join("lazysh-agent.exe"),
    )
    .unwrap();
    // The companion on the user's PATH, and a state directory that is not the user's.
    let (owned, app_state) = Owned::start(
        shell,
        directory,
        Some(&bin),
        &[("LAZYSH_STATE_DIR", state_dir.display().to_string())],
    )
    .await;
    let (root, lease) = (owned.directory.path().to_owned(), owned.lease.clone());
    let (session, _channels) = owned.connect(&app_state).await;
    // The commands the Files and Previews panels call resolve this session by id.
    let id = "windows-openssh-session".to_string();
    let app = tauri::test::mock_app();
    app.manage(app_state);
    app.manage(crate::local::LocalState::default());
    app.manage(crate::previews::PreviewState::default());
    app.state::<AppState>()
        .sessions
        .lock()
        .await
        .insert(id.clone(), session.clone());

    let run = |command: &str| observe(&session, &lease, shell, command.into());

    // The SFTP server reads only this test's temporary directory and synthetic file.
    let files = root.join("owned-files");
    fs::create_dir(&files).unwrap();
    let file = files.join("owned file.txt");
    fs::write(&file, b"owned data").unwrap();
    let entries = sftp_list_dir(&session, &lease, owned_sshd::slashes(&files))
        .await
        .unwrap_or_else(|error| panic!("{name}: SFTP list: {error:?}\n{}", owned.sshd.log()));
    assert!(
        entries
            .iter()
            .any(|entry| entry.name == "owned file.txt" && !entry.is_dir && entry.size == 10),
        "{name}: SFTP listing omitted the owned file"
    );
    let contents = sftp_read_text(&session, &lease, owned_sshd::slashes(&file))
        .await
        .unwrap_or_else(|error| panic!("{name}: SFTP read: {error:?}\n{}", owned.sshd.log()));
    assert_eq!(contents, "owned data", "{name}: SFTP read");

    // An upload creates a new file and never replaces one: the second upload to the same path is refused.
    let upload = |data: &[u8]| {
        upload_file(
            access_lease(),
            app.state(),
            app.state(),
            id.clone(),
            owned_sshd::slashes(&files.join("uploaded file.txt")),
            data.to_vec(),
        )
    };
    upload(b"first upload")
        .await
        .unwrap_or_else(|error| panic!("{name}: SFTP upload: {error:?}\n{}", owned.sshd.log()))
        .into_inner()
        .unwrap();
    assert_eq!(
        fs::read(files.join("uploaded file.txt")).unwrap(),
        b"first upload",
        "{name}: the upload did not create the file"
    );
    assert!(
        upload(b"replacement").await.is_err(),
        "{name}: a second upload to the same path was accepted"
    );
    assert_eq!(
        fs::read(files.join("uploaded file.txt")).unwrap(),
        b"first upload",
        "{name}: the refused upload changed the file"
    );

    // The shell sshd really started: a runner that ignores DefaultShell prints the other shell's answer and fails here.
    let echoed = run("echo %OS% $PSVersionTable.PSVersion.Major").await;
    assert_eq!(
        echoed.stdout.split_whitespace().collect::<Vec<_>>().join(" "),
        shell.echo(),
        "{name}: sshd ran the command under another shell than DefaultShell names ({:?}, stderr {:?})\n{}",
        echoed.status,
        echoed.stderr,
        owned.sshd.log()
    );

    // The probe has to find a Windows host behind this shell: the adapter then sends one encoded PowerShell line.
    let version = format!("lazysh-agent {}", env!("CARGO_PKG_VERSION"));
    let line = crate::companion::command(&session, "lazysh-agent --version".into(), &lease)
        .await
        .unwrap();
    assert!(
        line.starts_with("powershell.exe "),
        "{name}: the host was not identified as Windows: {line}"
    );
    let output = crate::companion::exec(&session, "lazysh-agent --version".into(), &lease)
        .await
        .unwrap_or_else(|error| {
            panic!(
                "{name}: lazysh-agent --version: {error:?}\n{}",
                owned.sshd.log()
            )
        });
    assert_eq!(output.trim(), version, "{name}");

    // A quoted argument with spaces, quotes and shell syntax arrives as written: the companion echoes it back.
    let hostile =
        "C:\\Users\\own er\\it's %PATH% $x & ^ | < > ; ( ) {} \u{2019}q\u{2019} 世界.json";
    let echo = format!(
        "lazysh-agent reported-history --session-id={}",
        quote(hostile)
    );
    let json: serde_json::Value = serde_json::from_str(
        &crate::companion::exec(&session, echo, &lease)
            .await
            .unwrap_or_else(|error| {
                panic!("{name}: quoted argument: {error:?}\n{}", owned.sshd.log())
            }),
    )
    .unwrap();
    assert_eq!(json["sessionId"], hostile, "{name}");

    // Exit status, stdout and stderr of a companion that fails are the shell's, not guessed.
    let unknown =
        crate::companion::command(&session, "lazysh-agent no-such-command".into(), &lease)
            .await
            .unwrap();
    let failed = run(&unknown).await;
    assert_eq!(
        (
            failed.status,
            failed.stdout.as_str(),
            failed.stderr.is_empty()
        ),
        (Some(shell.failure()), "", false),
        "{name}: {}",
        failed.stderr
    );

    // A preview of a host loopback port that this machine also holds falls back to a free local port, relays bytes both ways
    // through the SSH connection and stops listening when it is stopped.
    let web = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let web_port = web.local_addr().unwrap().port();
    let web_server = tokio::spawn(async move {
        let (mut socket, _) = web.accept().await.unwrap();
        let mut request = [0; 4];
        socket.read_exact(&mut request).await.unwrap();
        assert_eq!(&request, b"ping");
        socket.write_all(b"pong").await.unwrap();
    });
    let preview = serde_json::to_value(
        crate::previews::start_preview(
            access_lease(),
            app.state(),
            app.state(),
            app.state(),
            id.clone(),
            web_port,
            None,
            None,
        )
        .await
        .unwrap_or_else(|error| panic!("{name}: start preview: {error:?}\n{}", owned.sshd.log()))
        .into_inner()
        .unwrap(),
    )
    .unwrap();
    let local_port = preview["localPort"].as_u64().unwrap() as u16;
    assert_ne!(
        local_port, web_port,
        "{name}: an occupied port must fall back to an unused one"
    );
    let mut browser = tokio::net::TcpStream::connect(("127.0.0.1", local_port))
        .await
        .unwrap();
    browser.write_all(b"ping").await.unwrap();
    let mut reply = [0; 4];
    timeout(Duration::from_secs(10), browser.read_exact(&mut reply))
        .await
        .unwrap_or_else(|_| panic!("{name}: the preview relayed nothing\n{}", owned.sshd.log()))
        .unwrap();
    assert_eq!(&reply, b"pong", "{name}: preview relay");
    web_server.await.unwrap();
    crate::previews::stop_preview(
        app.state(),
        id.clone(),
        preview["id"].as_str().unwrap().into(),
    )
    .await
    .unwrap();
    assert!(
        tokio::net::TcpStream::connect(("127.0.0.1", local_port))
            .await
            .is_err(),
        "{name}: the preview still listens after it was stopped"
    );

    // Listener discovery and repository review send POSIX command lines: a Windows login shell cannot run them, and the app says
    // so with the documented kind instead of a shell's parser error.
    let refused = |what: &str, kind: &str, message: String| {
        assert_eq!(kind, "unsupported_host_shell", "{name}: {what}: {message}");
    };
    let discovery = crate::previews::discover_preview_ports(
        access_lease(),
        app.state(),
        app.state(),
        id.clone(),
        None,
        None,
    )
    .await;
    let discovery = discovery.err().unwrap_or_else(|| {
        panic!(
            "{name}: port discovery ran on a Windows host\n{}",
            owned.sshd.log()
        )
    });
    let discovery = discovery.into_inner().unwrap();
    refused("port discovery", discovery.kind(), format!("{discovery:?}"));
    let review = Box::pin(crate::repository::repository_status(
        app.state(),
        app.state(),
        id.clone(),
        owned_sshd::slashes(&files),
        access_lease(),
    ))
    .await;
    let review = review.err().unwrap_or_else(|| {
        panic!(
            "{name}: repository review ran on a Windows host\n{}",
            owned.sshd.log()
        )
    });
    let review = review.into_inner().unwrap();
    refused("repository review", review.kind(), format!("{review:?}"));

    // The app's own version reaches a PATH-resolved companion through the server's shell: this test binary stands in for it
    // and its probe case fails unless the environment it was started in names the version this build carries. The real
    // companion has served every command above, so it can be replaced now.
    fs::copy(
        std::env::current_exe().unwrap(),
        bin.join("lazysh-agent.exe"),
    )
    .unwrap();
    let probe = format!("lazysh-agent --ignored --exact --nocapture {PROBE}");
    let answered = crate::companion::exec(&session, probe, &lease)
        .await
        .unwrap_or_else(|error| {
            panic!("{name}: version handshake: {error:?}\n{}", owned.sshd.log())
        });
    assert!(answered.contains(PROBE_ANSWER), "{name}: {answered}");

    // An older companion ignores the version variable. Use a distinct owned probe rather than
    // renaming a Windows system executable whose own resources may not follow it.
    let old_probe = format!("lazysh-agent --ignored --exact --nocapture {OLDER_PROBE}");
    let older = crate::companion::exec(&session, old_probe, &lease)
        .await
        .unwrap_or_else(|error| panic!("{name}: older companion: {error:?}\n{}", owned.sshd.log()));
    let account = std::env::var("USERNAME").unwrap().to_lowercase();
    assert!(
        older.contains(OLDER_ANSWER) && older.to_lowercase().contains(&account),
        "{name}: the companion that ignores the version did not answer: {older}"
    );

    // A second connection must choose the managed executable itself, even when a PATH probe can answer.
    let managed = Managed::place(&std::env::current_exe().unwrap());
    let (second, _second_channels) = owned.connect(&app.state::<AppState>()).await;
    let probe = format!("lazysh-agent --ignored --exact --nocapture {MANAGED_PROBE}");
    let answered = crate::companion::exec(&second, probe, &lease)
        .await
        .unwrap_or_else(|error| {
            panic!("{name}: managed companion: {error:?}\n{}", owned.sshd.log())
        });
    assert!(answered.contains(PROBE_ANSWER), "{name}: {answered}");
    drop((second, managed));

    // Everything the case started or changed is gone.
    disconnect(app.state(), id).await.unwrap();
    drop(session);
    owned.stop().await;
}

const PROBE: &str = "ssh::tests::windows_openssh_fixture::owned_version_probe_child";
const PROBE_ANSWER: &str = "lazysh-owned-version-verified";
const OLDER_PROBE: &str = "ssh::tests::windows_openssh_fixture::owned_older_version_probe_child";
const OLDER_ANSWER: &str = "lazysh-owned-older-companion";
const MANAGED_PROBE: &str =
    "ssh::tests::windows_openssh_fixture::owned_managed_version_probe_child";

#[test]
#[ignore = "run as the stand-in companion by the Windows OpenSSH cases"]
fn owned_version_probe_child() {
    assert_eq!(
        std::env::var("LAZYSH_APP_VERSION").as_deref(),
        Ok(env!("CARGO_PKG_VERSION"))
    );
    println!("{PROBE_ANSWER}");
}

#[test]
#[ignore = "run as the older stand-in companion by the Windows OpenSSH cases"]
fn owned_older_version_probe_child() {
    // Run the original system executable in its installed location, not a renamed copy.
    let whoami =
        PathBuf::from(std::env::var_os("SystemRoot").unwrap()).join(r"System32\whoami.exe");
    let account = std::process::Command::new(whoami)
        .args(["/fo", "csv", "/nh"])
        .output()
        .unwrap();
    assert!(account.status.success(), "{account:?}");
    println!(
        "{OLDER_ANSWER}: {}",
        String::from_utf8_lossy(&account.stdout)
    );
}

#[test]
#[ignore = "run as the managed stand-in companion by the Windows OpenSSH cases"]
fn owned_managed_version_probe_child() {
    let expected = PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap())
        .join(r"lazysh\companion\lazysh-agent.exe");
    assert_eq!(
        fs::canonicalize(std::env::current_exe().unwrap()).unwrap(),
        fs::canonicalize(expected).unwrap()
    );
    owned_version_probe_child();
}

#[tokio::test]
#[ignore = "requires Windows with the OpenSSH Server capability, administrator rights and the companion this build produced in LAZYSH_TEST_AGENT_BIN"]
async fn windows_openssh_under_cmd_exe_identifies_the_host_and_runs_the_companion() {
    Box::pin(verify(Shell::Cmd)).await;
}

#[tokio::test]
#[ignore = "requires Windows with the OpenSSH Server capability, administrator rights and the companion this build produced in LAZYSH_TEST_AGENT_BIN"]
async fn windows_openssh_under_windows_powershell_identifies_the_host_and_runs_the_companion() {
    Box::pin(verify(Shell::PowerShell)).await;
}

#[test]
#[ignore = "writes the Windows registry; run explicitly"]
fn registry_values_return_to_the_machines_own_or_to_their_absence_on_every_exit_path() {
    let key = format!(r"HKCU\Software\lazysh-test-registry-{}", std::process::id());
    let value = |data: &str| Some(("REG_SZ".to_string(), data.to_string()));
    assert_eq!(registered(&key, "Value"), None);
    // Absent before: the value is gone afterwards, also when the case panics while it holds it.
    let unwound = std::panic::catch_unwind(|| {
        let _held = Registry::set(&key, "Value", "REG_SZ", r"C:\Windows\System32\cmd.exe");
        assert_eq!(
            registered(&key, "Value"),
            value(r"C:\Windows\System32\cmd.exe")
        );
        panic!("a failing assertion");
    });
    assert!(unwound.is_err());
    assert_eq!(registered(&key, "Value"), None);
    // Present before: the value is the one it was, in the type it had, not the one the case set.
    let own = r"%SystemRoot%\own er\shell.exe";
    assert!(reg(&[
        "add",
        &key,
        "/v",
        "Value",
        "/t",
        "REG_EXPAND_SZ",
        "/d",
        own,
        "/f"
    ])
    .status
    .success());
    drop(Registry::set(
        &key,
        "Value",
        "REG_SZ",
        r"C:\Windows\System32\cmd.exe",
    ));
    assert_eq!(
        registered(&key, "Value"),
        Some(("REG_EXPAND_SZ".to_string(), own.to_string()))
    );
    assert!(reg(&["delete", &key, "/f"]).status.success());
}
