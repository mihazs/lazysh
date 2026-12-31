//! The app installs, reuses and updates the companion on a real Windows `sshd.exe` under each default shell (#1727),
//! against the owned fake release server of `lazysh-companion-release`: the host downloads the file over TLS 1.2, the
//! staged file runs `update --ensure-managed`, and the app confirms the managed executable it left.
//! Needs Windows with the OpenSSH Server capability and administrator rights (the server's certificate goes into the
//! machine's trusted roots for the case), and the companion built with the `update-test-endpoint` seam in
//! `LAZYSH_TEST_UPDATE_AGENT_BIN`: the release server publishes that build.
//! The same host then has its companion updated by a newer app (#1951).
use super::windows_openssh_fixture::{Owned, Shell};
use super::*;
use crate::companion::{install::Route, InstallFailure, Installed};
use lazysh_companion_release::fake::{Fault, Release, Server};
use std::{
    path::Path,
    process::{Child, Command, Stdio},
};
use tauri::Manager;
#[path = "../../../../../agent/tests/support/update_stub.rs"]
mod update_stub;

/// A message that fails the case, or only prints while another failure unwinds: a second panic would abort the run.
fn report(message: String) {
    if std::thread::panicking() {
        eprintln!("{message}");
    } else {
        panic!("{message}");
    }
}
fn tool(program: &str, arguments: &[&str]) -> std::process::Output {
    Command::new(program).args(arguments).output().unwrap()
}

/// The release server's certificate in the machine's trusted roots, where the host's PowerShell looks, for as long as
/// this lives.
struct Trusted(String);
impl Trusted {
    fn add(pem: &Path) -> Self {
        let read = tool(
            "powershell.exe",
            &[
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                &format!(
                    "(New-Object Security.Cryptography.X509Certificates.X509Certificate2 '{}').Thumbprint",
                    pem.display()
                ),
            ],
        );
        let thumbprint = String::from_utf8_lossy(&read.stdout).trim().to_owned();
        assert!(
            read.status.success() && thumbprint.len() == 40,
            "the thumbprint of {} was not read: {}",
            pem.display(),
            String::from_utf8_lossy(&read.stderr)
        );
        let added = tool(
            "certutil.exe",
            &["-f", "-addstore", "Root", &pem.display().to_string()],
        );
        let trusted = Self(thumbprint);
        assert!(
            added.status.success(),
            "the release server's certificate was not trusted (administrator rights are needed): {}",
            String::from_utf8_lossy(&added.stdout)
        );
        trusted
    }
}
impl Drop for Trusted {
    fn drop(&mut self) {
        let removed = tool("certutil.exe", &["-delstore", "Root", &self.0]);
        if !removed.status.success() {
            report(format!(
                "the release server's certificate {} was not removed: {}",
                self.0,
                String::from_utf8_lossy(&removed.stdout)
            ));
        }
    }
}

/// `%LOCALAPPDATA%\lazysh`, which holds the managed companion and which this case claims empty and removes whole.
struct Namespace(PathBuf);
impl Namespace {
    fn claim() -> Self {
        let root = PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap()).join("lazysh");
        assert!(
            !root.exists(),
            "{} exists: this case never installs over a companion it did not place",
            root.display()
        );
        Self(root)
    }
    fn executable(&self) -> PathBuf {
        self.0.join(r"companion\lazysh-agent.exe")
    }
    fn previous(&self) -> PathBuf {
        self.0.join(r"companion\lazysh-agent.exe.previous")
    }
}
impl Drop for Namespace {
    fn drop(&mut self) {
        // A failing case can leave the detached updater running, and Windows keeps a running image's directory.
        let ended = tool(
            "powershell.exe",
            &[
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                &format!(
                    "Get-Process | Where-Object {{ $_.Path -and $_.Path.StartsWith('{}\\', 'OrdinalIgnoreCase') }} | ForEach-Object {{ $_.Kill(); [void]$_.WaitForExit(10000) }}",
                    self.0.display().to_string().replace('\'', "''")
                ),
            ],
        );
        if !ended.status.success() {
            eprintln!(
                "the processes under {} were not all ended: {}",
                self.0.display(),
                String::from_utf8_lossy(&ended.stderr)
            );
        }
        if let Err(error) = fs::remove_dir_all(&self.0) {
            report(format!("{} was not removed: {error}", self.0.display()));
        }
    }
}

/// A companion process that stays running from its executable until it is dropped: it reads its stdin to the end.
struct Running(Child);
impl Running {
    fn start(executable: &Path, state: &Path) -> Self {
        Self(
            Command::new(executable)
                .args(["ingest", "--agent", "generic"])
                .env("LAZYSH_STATE_DIR", state)
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .unwrap(),
        )
    }
    fn alive(&mut self) -> bool {
        self.0.try_wait().unwrap().is_none()
    }
}
impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// #5719: what a failed case left running under the namespace is ended, so that the namespace can be removed.
#[test]
#[ignore = "requires Windows and the companion in LAZYSH_TEST_UPDATE_AGENT_BIN, and no managed companion on this machine"]
fn a_dropped_namespace_ends_the_companion_left_running_under_it() {
    let binary = std::env::var_os("LAZYSH_TEST_UPDATE_AGENT_BIN").unwrap();
    let state = tempfile::tempdir().unwrap();
    let namespace = Namespace::claim();
    let (root, executable) = (namespace.0.clone(), namespace.executable());
    fs::create_dir_all(executable.parent().unwrap()).unwrap();
    fs::copy(binary, &executable).unwrap();
    let mut left = Running::start(&executable, state.path());
    assert!(left.alive(), "the companion did not stay running");
    drop(namespace);
    assert!(!root.exists(), "{} remains", root.display());
    assert!(!left.alive(), "the companion is still running");
}

/// Everything one shell's cases share: the host, its release and the app's side of it.
struct Case {
    name: &'static str,
    owned: Owned,
    state: AppState,
    server: Server,
    publisher: crate::companion::Owned,
    namespace: Namespace,
    temp: PathBuf,
    agent: Vec<u8>,
}
impl Case {
    /// A new connection per attempt: the host is identified, and its managed namespace read, once per connection.
    async fn install(&self, route: Route) -> std::result::Result<Installed, InstallFailure> {
        let (session, _channels) = self.owned.connect(&self.state).await;
        self.publisher
            .install(session, &self.owned.lease, route)
            .await
    }
    async fn status(
        &self,
        attempt: std::result::Result<Installed, InstallFailure>,
        expected: &str,
    ) {
        let installed = serde_json::to_value(attempt.unwrap_or_else(|failure| {
            panic!(
                "{}: the install failed: {}\n{}",
                self.name,
                serde_json::to_string(&failure).unwrap(),
                self.owned.sshd.log()
            )
        }))
        .unwrap();
        assert_eq!(installed["status"], expected, "{}: {installed}", self.name);
        assert_eq!(installed["version"], env!("CARGO_PKG_VERSION"));
        assert_eq!(installed["cleanup"], "complete", "{}", self.name);
        self.assert_no_staging();
    }
    /// The attempt ended in this failure and left nothing on the host: no companion and no staged file.
    fn refused(
        &self,
        attempt: std::result::Result<Installed, InstallFailure>,
        kind: &str,
        details: &[Option<&str>],
    ) {
        let failure = attempt
            .err()
            .unwrap_or_else(|| panic!("{}: an install that had to fail succeeded", self.name));
        assert_eq!(failure.kind(), kind, "{}", self.name);
        assert!(
            details.contains(&failure.detail()),
            "{}: {:?}",
            self.name,
            failure.detail()
        );
        assert!(
            !self.namespace.0.exists(),
            "{}: a refused install left the managed namespace",
            self.name
        );
        self.assert_no_staging();
    }
    /// The host's own temporary directory holds no staged download.
    fn assert_no_staging(&self) {
        let staged = fs::read_dir(&self.temp)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .filter(|name| name.starts_with("lazysh-") && name.ends_with(".exe"))
            .collect::<Vec<_>>();
        assert!(
            staged.is_empty(),
            "{}: staged files remain: {staged:?}",
            self.name
        );
    }
    async fn check(&self) -> serde_json::Value {
        let (session, _channels) = self.owned.connect(&self.state).await;
        serde_json::to_value(
            self.publisher
                .check(session, &self.owned.lease)
                .await
                .unwrap(),
        )
        .unwrap()
    }
}

async fn scenarios(shell: Shell) {
    let name = shell.name();
    let version = env!("CARGO_PKG_VERSION");
    let binary = PathBuf::from(std::env::var_os("LAZYSH_TEST_UPDATE_AGENT_BIN").expect(
        "build lazysh-agent with the update-test-endpoint feature and pass it as LAZYSH_TEST_UPDATE_AGENT_BIN",
    ));
    let agent = fs::read(&binary).unwrap();
    // The same version with other bytes: what an older managed copy stands in for.
    let other = [agent.clone(), vec![0]].concat();
    let server = Server::start(vec![
        Release::new(version).binary("windows-agent-x64", &agent)
    ]);
    let directory = tempfile::tempdir().unwrap();
    let (temp, state) = (
        directory.path().join("temp"),
        directory.path().join("state"),
    );
    let authority = directory.path().join("authority.pem");
    fs::create_dir_all(&temp).unwrap();
    fs::create_dir_all(&state).unwrap();
    fs::write(&authority, &server.ca_pem).unwrap();
    let _trusted = Trusted::add(&authority);
    let namespace = Namespace::claim();
    std::env::set_var("LAZYSH_TEST_COMPANION_DOWNLOAD_BASE", &server.download);
    // What the host's sessions inherit: where the staged file goes, where the updater keeps its state and which release
    // server it asks. No companion is on the PATH: this host has none.
    let (owned, app_state) = Owned::start(
        shell,
        directory,
        None,
        &[
            ("LAZYSH_STATE_DIR", state.display().to_string()),
            ("TEMP", temp.display().to_string()),
            ("TMP", temp.display().to_string()),
            ("LAZYSH_UPDATE_TEST_ENDPOINT", server.api.clone()),
            ("LAZYSH_UPDATE_TEST_CA", authority.display().to_string()),
        ],
    )
    .await;
    let case = Case {
        name,
        owned,
        state: app_state,
        server,
        publisher: crate::companion::Owned::new(&binary, version),
        namespace,
        temp,
        agent,
    };
    let (executable, kept) = (case.namespace.executable(), case.namespace.previous());

    // A file that is not the release is discarded before anything runs it, and nothing is left on the host.
    case.server.fault(Some(Fault::TamperedAsset));
    let attempt = case.install(Route::Host).await;
    case.refused(
        attempt,
        "companion_verification_failed",
        &[Some("digestMismatch")],
    );
    // A download cut short ends in the network failure, not in a partial install.
    case.server.fault(Some(Fault::DropAsset(1000)));
    let attempt = case.install(Route::Host).await;
    case.refused(
        attempt,
        "companion_host_network",
        &[Some("interrupted"), None],
    );
    case.server.fault(None);

    // No companion yet: the host downloads, pins and installs it, and the app runs the managed copy it left.
    let attempt = case.install(Route::Host).await;
    case.status(attempt, "installed").await;
    assert_eq!(fs::read(&executable).unwrap(), case.agent, "{name}");
    assert!(
        !kept.exists(),
        "{name}: a first install keeps no previous copy"
    );
    assert!(case.server.companion_downloads() >= 1, "{name}");
    assert_eq!(
        case.publisher.downloads(),
        0,
        "{name}: this device downloads nothing"
    );
    assert!(case.publisher.selects() >= 3, "{name}");

    // The pinned bytes are already the managed copy: nothing is asked of the host's network, nothing changes.
    let requests = case.server.requests().len();
    let attempt = case.install(Route::Host).await;
    case.status(attempt, "reused").await;
    assert_eq!(case.server.requests().len(), requests, "{name}");
    let checked = case.check().await;
    assert_eq!(
        (checked["via"].as_str(), checked["state"].as_str()),
        (Some("update"), Some("upToDate")),
        "{name}: {checked}"
    );

    // A managed copy that is not the pinned bytes, running right now, is replaced: the running file cannot be written, the
    // updater renames it aside and keeps it as the previous copy, and the process keeps running.
    fs::write(&executable, &other).unwrap();
    let mut busy = Running::start(&executable, &state);
    assert!(
        fs::OpenOptions::new()
            .write(true)
            .open(&executable)
            .is_err(),
        "{name}: the executable is not busy"
    );
    let attempt = case.install(Route::Host).await;
    case.status(attempt, "installed").await;
    assert_eq!(fs::read(&executable).unwrap(), case.agent, "{name}");
    assert_eq!(
        fs::read(&kept).unwrap(),
        other,
        "{name}: the previous copy is not kept"
    );
    assert!(busy.alive(), "{name}: the running companion was stopped");
    drop(busy);

    // The kept copy comes back through the host's own `update --rollback`.
    let (session, _channels) = case.owned.connect(&case.state).await;
    let restored = case
        .publisher
        .rollback(session, &case.owned.lease, version)
        .await;
    case.status(restored, "rolledBack").await;
    assert_eq!(fs::read(&executable).unwrap(), other, "{name}");

    newer_app(&case, &state).await;

    // Everything the case started or changed is gone.
    let Case { owned, .. } = case;
    owned.stop().await;
    std::env::remove_var("LAZYSH_TEST_COMPANION_DOWNLOAD_BASE");
}

/// A release the app claims to be, newer than the managed companion.
const NEWER: &str = "99.0.0";

/// What saving the Companion updates switch of the app's Host settings does; returns what the host then holds.
async fn switch_updates(
    app: &tauri::App<tauri::test::MockRuntime>,
    session: &str,
    policy: &str,
) -> serde_json::Value {
    let shown = serde_json::to_value(
        crate::companion_settings::get_companion_settings(
            app.state(),
            app.state(),
            session.into(),
            access_lease(),
        )
        .await
        .unwrap()
        .into_inner()
        .unwrap(),
    )
    .unwrap();
    let change = serde_json::from_value(serde_json::json!({
        "expectedRevision": shown["revision"],
        "transcriptDiscoveryEnabled": shown["transcriptDiscoveryEnabled"],
        "recordedUsageEnabled": shown["recordedUsageEnabled"],
        "deviceToolsEnabled": shown["deviceToolsEnabled"],
        "autoUpdate": {"expectedRevision": shown["autoUpdate"]["revision"], "policy": policy},
    }))
    .unwrap();
    let saved = crate::companion_settings::update_companion_settings(
        app.state(),
        app.state(),
        session.into(),
        change,
        access_lease(),
    )
    .await
    .unwrap()
    .into_inner()
    .unwrap();
    serde_json::to_value(saved).unwrap()["autoUpdate"].clone()
}

/// #1951: an app newer than the managed companion makes it update itself. The Host settings switch holds it back; then
/// concurrent connections start one update, and each reply carries what the progress row shows.
async fn newer_app(case: &Case, state: &Path) {
    let name = case.name;
    let (executable, previous) = (case.namespace.executable(), case.namespace.previous());
    let old = fs::read(&executable).unwrap();
    let scratch = tempfile::tempdir().unwrap();
    let new = update_stub::build(scratch.path(), NEWER, false);
    // The host was checked a moment ago, so only the app can ask for an update now.
    let checked = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    fs::write(
        state.join("update-state.json"),
        serde_json::json!({"schemaVersion":1,"lastCheck":{"at":checked,"latest":null,"available":false,"error":null}})
            .to_string(),
    )
    .unwrap();
    case.server
        .publish(vec![Release::new(NEWER).binary("windows-agent-x64", &new)]);

    let app = tauri::test::mock_app();
    app.manage(AppState::new(case.owned.directory.path().join("newer-app")).unwrap());
    app.manage(crate::local::LocalState::default());
    let lease = case.owned.lease.clone();
    // Several connections, as several windows or devices make; each has identified its host already.
    let mut connections = Vec::new();
    for _ in 0..4 {
        let connection = case.owned.connect(&app.state::<AppState>()).await;
        crate::companion::exec(&connection.0, "lazysh-agent --version".into(), &lease)
            .await
            .unwrap();
        connections.push(connection);
    }
    let id = "newer-app".to_string();
    app.state::<AppState>()
        .sessions
        .lock()
        .await
        .insert(id.clone(), connections[0].0.clone());
    let snapshot =
        |session| crate::companion::exec(session, "lazysh-agent snapshot --limit 5".into(), &lease);
    let update_of = |reply: String| {
        serde_json::from_str::<serde_json::Value>(&reply).unwrap()["update"].clone()
    };

    assert_eq!(
        switch_updates(&app, &id, "off").await["policy"],
        "off",
        "{name}"
    );
    std::env::set_var("LAZYSH_TEST_APP_VERSION", NEWER);
    let requests = case.server.requests().len();
    let held = update_of(snapshot(&connections[0].0).await.unwrap());
    assert_eq!(
        (held["state"].as_str(), held["reason"].as_str()),
        (Some("skipped"), Some("policyOff")),
        "{name}: {held}"
    );
    assert_eq!(case.server.requests().len(), requests, "{name}");
    assert_eq!(
        switch_updates(&app, &id, "install").await["policy"],
        "install",
        "{name}"
    );

    // The download is slow enough that a reply which waited for the update would find it finished.
    case.server
        .fault(Some(Fault::SlowAsset(Duration::from_secs(20))));
    let downloads = case.server.companion_downloads();
    let replies =
        futures_util::future::join_all(connections.iter().map(|(session, _)| snapshot(session)))
            .await;
    let record = || {
        fs::read(state.join("app-update.json"))
            .ok()
            .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
    };
    assert!(
        record().is_none_or(|record| record["state"] == "running"),
        "{name}: a reply waited for the update: {:?}",
        record()
    );
    let told: Vec<_> = replies
        .into_iter()
        .map(|reply| update_of(reply.unwrap_or_else(|error| panic!("{name}: {error:?}"))))
        .collect();
    for update in &told {
        assert!(
            matches!(update["state"].as_str(), Some("started" | "running")),
            "{name}: {told:?}"
        );
        assert_eq!(update["from"], env!("CARGO_PKG_VERSION"), "{name}");
        assert_eq!(update["to"], NEWER, "{name}");
    }
    assert!(
        told.iter().any(|update| update["state"] == "started"),
        "{name}: {told:?}"
    );

    // The runner and its updater run from the old image, which stays unwritable until both have exited.
    let deadline = tokio::time::Instant::now() + Duration::from_secs(120);
    let settled = loop {
        match record() {
            Some(record)
                if record["state"] != "running"
                    && fs::OpenOptions::new().write(true).open(&previous).is_ok() =>
            {
                break record
            }
            last => assert!(
                tokio::time::Instant::now() < deadline,
                "{name}: the update never settled: {last:?}\n{}",
                case.owned.sshd.log()
            ),
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    };
    assert_eq!(
        (settled["state"].as_str(), settled["to"].as_str()),
        (Some("done"), Some(NEWER)),
        "{name}: {settled}"
    );
    assert_eq!(fs::read(&executable).unwrap(), new, "{name}");
    assert_eq!(fs::read(&previous).unwrap(), old, "{name}: rollback copy");
    assert_eq!(
        case.server.companion_downloads(),
        downloads + 1,
        "{name}: one update"
    );
    std::env::remove_var("LAZYSH_TEST_APP_VERSION");
}

#[tokio::test]
#[ignore = "requires Windows with the OpenSSH Server capability, administrator rights and the update-test-endpoint companion this build produced in LAZYSH_TEST_UPDATE_AGENT_BIN"]
async fn windows_openssh_under_cmd_exe_installs_reuses_and_updates_the_companion() {
    Box::pin(scenarios(Shell::Cmd)).await;
}

#[tokio::test]
#[ignore = "requires Windows with the OpenSSH Server capability, administrator rights and the update-test-endpoint companion this build produced in LAZYSH_TEST_UPDATE_AGENT_BIN"]
async fn windows_openssh_under_windows_powershell_installs_reuses_and_updates_the_companion() {
    Box::pin(scenarios(Shell::PowerShell)).await;
}
