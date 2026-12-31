// Copyright 2026 lazysh contributors. SPDX-License-Identifier: Apache-2.0
//! Owned native process/PTY acceptance. No user server, account, network provider
//! or process inventory is used. Only explicitly spawned child PIDs are stopped.

use std::fs;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::os::unix::net::UnixStream;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use serde_json::{json, Value};

const BOUND: Duration = Duration::from_secs(5);
const SOURCE: &str = "abababababababababababababababababababababababababababababababab";
const PREFIX: &[u8] = b"\x1eLAZYSH-GUARD-1:";

#[cfg(target_os = "linux")]
#[test]
fn early_codex_session_exit_releases_the_verified_report() {
    let mut fixture = Fixture::new();
    let session = "early-exit";
    fixture.start(session);
    let cwd = fixture.base.join(session);
    fs::copy("/usr/bin/python3", cwd.join("codex")).unwrap();
    fs::write(
        cwd.join("hook.sh"),
        include_bytes!("../herdr-upstream/src/integration/assets/codex/herdr-agent-state.sh"),
    )
    .unwrap();
    let id = "880a6ca3-0504-4451-a1cd-bf1f476319fb";
    fs::write(
        cwd.join("codex-fixture.py"),
        format!(
            r#"import json, pathlib, subprocess, time
subprocess.run(['/bin/sh', 'hook.sh', 'session'], input=json.dumps({{
    'hook_event_name': 'SessionStart', 'source': 'startup', 'session_id': '{id}',
    'transcript_path': str(pathlib.Path('session.jsonl').absolute()),
}}), text=True, check=True)
pathlib.Path('report-sent').touch()
while not pathlib.Path('allow-exit').exists():
    time.sleep(0.01)
"#,
        ),
    )
    .unwrap();
    let pane = fixture.workload(
        session,
        "Codex exit",
        "./codex codex-fixture.py",
        "report-sent",
    );
    let read_pane = || {
        let response = fixture.api(session, "pane.get", json!({"pane_id": pane["pane_id"]}));
        assert!(response.get("error").is_none(), "{response}");
        response["result"]["pane"].clone()
    };
    let accepted = read_pane();
    assert_eq!(accepted["agent_session"]["value"], id, "{accepted}");
    assert_eq!(accepted["agent_status"], "unknown", "{accepted}");
    fs::write(cwd.join("allow-exit"), "").unwrap();
    let started = Instant::now();
    loop {
        let current = read_pane();
        if current["agent_session"].is_null() {
            break;
        }
        assert!(
            started.elapsed() < BOUND,
            "exited Codex retained its session: {current}"
        );
        thread::sleep(Duration::from_millis(25));
    }
}

/// The application directory the built server uses under every XDG root; it mirrors
/// `config::io::app_dir_name`, and the server's own socket proves the two agree.
fn app_dir_name() -> &'static str {
    if cfg!(feature = "lazysh-managed") {
        "lazysh-herdr"
    } else if cfg!(debug_assertions) {
        "herdr-dev"
    } else {
        "herdr"
    }
}

/// The executable every case runs: the one Cargo built, or the exact file named by
/// `LAZYSH_TEST_HERDR_MANAGED` (an absolute path), so a retained or downloaded release asset is
/// accepted instead of a rebuild. Build the tests with the features that asset was built with.
fn executable_under_test() -> PathBuf {
    std::env::var_os("LAZYSH_TEST_HERDR_MANAGED").map_or_else(
        || PathBuf::from(env!("CARGO_BIN_EXE_herdr")),
        |path| {
            let path = PathBuf::from(path);
            assert!(
                path.is_absolute() && path.is_file(),
                "explicit managed executable"
            );
            path
        },
    )
}

/// A fixture for the unchanged stock Herdr named by `LAZYSH_TEST_HERDR_STOCK` (an absolute
/// path). Its application directory is `herdr-dev` for a debug build and `herdr` for a release
/// one; `LAZYSH_TEST_HERDR_STOCK_NAMESPACE` names it when the stock build and this test differ.
fn stock_fixture() -> Fixture {
    let executable = PathBuf::from(
        std::env::var_os("LAZYSH_TEST_HERDR_STOCK").expect("explicit unchanged stock binary"),
    );
    assert!(executable.is_absolute() && executable.is_file());
    let namespace = std::env::var("LAZYSH_TEST_HERDR_STOCK_NAMESPACE").unwrap_or_else(|_| {
        (if cfg!(debug_assertions) {
            "herdr-dev"
        } else {
            "herdr"
        })
        .to_owned()
    });
    Fixture::with(executable, &namespace, None)
}

struct Fixture {
    base: PathBuf,
    /// HOME and the XDG roots; the base itself unless this fixture is a second server on
    /// another fixture's host.
    roots: PathBuf,
    executable: PathBuf,
    /// The application directory this executable uses below the config and state roots.
    namespace: String,
    /// Read configuration from `<config root>/<namespace>/config.toml` instead of
    /// `HERDR_CONFIG_PATH`, as a user's server does.
    own_config: bool,
    children: Vec<Child>,
}
impl Fixture {
    fn new() -> Self {
        Self::with(executable_under_test(), app_dir_name(), None)
    }

    fn with(executable: PathBuf, namespace: &str, roots: Option<&PathBuf>) -> Self {
        let mut random = [0_u8; 8];
        getrandom::fill(&mut random).unwrap();
        let base = PathBuf::from("/tmp").join(format!(
            "lhg283-{}-{:x}",
            std::process::id(),
            u64::from_le_bytes(random)
        ));
        fs::create_dir(&base).unwrap();
        fs::write(base.join("config.toml"), "onboarding = false\n[terminal]\ndefault_shell = '/bin/sh'\nshell_mode = 'non_login'\n[update]\nversion_check = false\nmanifest_check = false\n").unwrap();
        Self {
            roots: roots.unwrap_or(&base).clone(),
            base,
            executable,
            namespace: namespace.to_owned(),
            own_config: false,
            children: Vec::new(),
        }
    }

    fn enabled_catalog_with_owned_ssh(&self) -> std::net::TcpListener {
        let endpoint = std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0)).unwrap();
        endpoint.set_nonblocking(true).unwrap();
        let target = format!(
            "ssh://owned-fixture@127.0.0.1:{}",
            endpoint.local_addr().unwrap().port()
        );
        let client = self
            .roots
            .join("state")
            .join(&self.namespace)
            .join("client");
        fs::create_dir_all(&client).unwrap();
        fs::write(client.join("endpoints.json"), serde_json::to_vec(&json!({"version":1,"ssh":[{"id":"ab".repeat(16),"label":"Owned forbidden catalog","target":target,"session":"unused","enabled":true}]})).unwrap()).unwrap();
        let bin = self.base.join("bin");
        fs::create_dir_all(&bin).unwrap();
        let executable = PathBuf::from(std::env::var_os("HERDR_GUARD_SSH_FIXTURE").expect(
            "build the current-source guarded_ssh_fixture example and pass its explicit path",
        ));
        assert!(executable.is_absolute() && executable.is_file());
        std::os::unix::fs::symlink(&executable, bin.join("ssh")).unwrap();
        let marker = self.base.join("ssh-attempted");
        let mut child = Command::new(executable)
            .env_clear()
            .env("HERDR_GUARD_SSH_MARKER", &marker)
            .spawn()
            .unwrap();
        let deadline = Instant::now() + BOUND;
        let status = loop {
            if let Some(status) = child.try_wait().unwrap() {
                break status;
            }
            if Instant::now() >= deadline {
                let _ = child.kill();
                let _ = child.wait();
                panic!("owned native SSH fixture deadline");
            }
            thread::sleep(Duration::from_millis(10));
        };
        assert_eq!(status.code(), Some(88));
        assert_eq!(fs::read(&marker).unwrap(), b"attempted");
        fs::remove_file(marker).unwrap();
        endpoint
    }

    fn environment(&self) -> Vec<(&'static str, PathBuf)> {
        [
            ("HOME", "home"),
            ("XDG_CONFIG_HOME", "config"),
            ("XDG_CACHE_HOME", "cache"),
            ("XDG_STATE_HOME", "state"),
            ("XDG_RUNTIME_DIR", "runtime"),
            // A provider profile that pane children must keep seeing.
            ("CODEX_HOME", "codex-home"),
        ]
        .into_iter()
        .map(|(name, child)| (name, self.roots.join(child)))
        .collect()
    }

    /// The owned environment without a session: `executable` runs with private roots only.
    fn command_for(&self, executable: &std::path::Path) -> Command {
        let mut command = Command::new(executable);
        command
            .env_clear()
            .envs(self.environment())
            .env(
                "PATH",
                format!("{}:/usr/bin:/bin", self.base.join("bin").display()),
            )
            .env("SHELL", "/bin/sh")
            .env("TERM", "xterm-256color")
            .env("LANG", "C.UTF-8")
            .env("HERDR_DISABLE_SOUND", "1")
            .env("HERDR_GUARD_SSH_MARKER", self.base.join("ssh-attempted"));
        command
    }

    fn pty_command(&self) -> CommandBuilder {
        let mut command = CommandBuilder::new(&self.executable);
        command.env_clear();
        for (key, value) in self.environment() {
            command.env(key, value);
        }
        command.env("HERDR_CONFIG_PATH", self.base.join("config.toml"));
        command.env("HERDR_GUARD_SSH_MARKER", self.base.join("ssh-attempted"));
        command.env(
            "PATH",
            format!("{}:/usr/bin:/bin", self.base.join("bin").display()),
        );
        for (key, value) in [
            ("SHELL", "/bin/sh"),
            ("TERM", "xterm-256color"),
            ("LANG", "C.UTF-8"),
            ("HERDR_DISABLE_SOUND", "1"),
        ] {
            command.env(key, value);
        }
        command
    }

    fn command(&self, session: &str) -> Command {
        let mut command = self.command_for(&self.executable);
        command
            .args(["--session", session])
            .current_dir(self.base.join(session));
        if !self.own_config {
            command.env("HERDR_CONFIG_PATH", self.base.join("config.toml"));
        }
        command
    }

    /// A `curl` first on PATH that records every call and fails. The updater and the background
    /// checks fetch through `curl`, so the log holds exactly what the build tried to download.
    #[cfg(feature = "lazysh-managed")]
    fn record_curl_calls(&self) -> PathBuf {
        use std::os::unix::fs::PermissionsExt as _;
        let bin = self.base.join("bin");
        fs::create_dir_all(&bin).unwrap();
        let log = self.base.join("curl-calls");
        let curl = bin.join("curl");
        fs::write(
            &curl,
            format!("#!/bin/sh\necho \"$*\" >> '{}'\nexit 22\n", log.display()),
        )
        .unwrap();
        fs::set_permissions(&curl, fs::Permissions::from_mode(0o755)).unwrap();
        log
    }

    /// A `scp` first on PATH that records its call and fails.
    #[cfg(feature = "lazysh-managed")]
    fn record_scp_calls(&self) -> PathBuf {
        use std::os::unix::fs::PermissionsExt as _;
        let log = self.base.join("scp-calls");
        let scp = self.base.join("bin/scp");
        fs::create_dir_all(scp.parent().unwrap()).unwrap();
        fs::write(
            &scp,
            format!(
                "#!/bin/sh\nprintf attempted > '{}'\nexit 1\n",
                log.display()
            ),
        )
        .unwrap();
        fs::set_permissions(&scp, fs::Permissions::from_mode(0o755)).unwrap();
        log
    }

    fn data(&self, session: &str) -> PathBuf {
        self.roots
            .join("config")
            .join(&self.namespace)
            .join("sessions")
            .join(session)
    }

    fn start(&mut self, session: &str) {
        self.start_with(session, "");
    }

    /// Starts a server whose focused pane runs `before` and then records every byte it receives raw.
    fn start_with(&mut self, session: &str, before: &str) {
        for (_, path) in self.environment() {
            fs::create_dir_all(path).unwrap();
        }
        fs::create_dir(self.base.join(session)).unwrap();
        fs::create_dir_all(self.data(session)).unwrap();
        if self.own_config {
            let config = self.roots.join("config").join(&self.namespace);
            fs::copy(self.base.join("config.toml"), config.join("config.toml")).unwrap();
        }
        let mut saved: Value = serde_json::from_slice(include_bytes!(
            "../herdr-upstream/tests/fixtures/session/current-herdr-session.json"
        ))
        .unwrap();
        for workspace in saved["workspaces"].as_array_mut().unwrap() {
            workspace["identity_cwd"] = json!(self.base.join(session));
            for tab in workspace["tabs"].as_array_mut().unwrap() {
                for pane in tab["panes"].as_object_mut().unwrap().values_mut() {
                    pane["cwd"] = json!(self.base.join(session));
                }
            }
        }
        fs::write(
            self.data(session).join("session.json"),
            serde_json::to_vec(&saved).unwrap(),
        )
        .unwrap();
        assert!(
            self.data(session)
                .join("herdr-client.sock")
                .as_os_str()
                .as_encoded_bytes()
                .len()
                < 100,
            "owned Unix socket path budget"
        );
        let error_log = fs::File::create(self.base.join(format!("{session}.log"))).unwrap();
        let child = self
            .command(session)
            .env("LAZYSH_GUARD_FIXTURE_DIAGNOSTICS", "1")
            .arg("server")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(error_log)
            .spawn()
            .unwrap();
        self.children.push(child);
        crate::support::wait_for_socket(&self.data(session).join("herdr.sock"), BOUND);
        let snapshot = self.api(session, "session.snapshot", json!({}));
        let pane = snapshot["result"]["snapshot"]["focused_pane_id"]
            .as_str()
            .unwrap();
        let result = self.api(session, "pane.send_input", json!({"pane_id":pane,"text":format!("{before}stty raw -echo; : > guard-ready; exec cat > guard-bytes"),"keys":["Enter"]}));
        assert!(result.get("error").is_none(), "owned workload setup failed");
        crate::support::wait_for_file(&self.base.join(session).join("guard-ready"), BOUND);
    }

    fn request(&self, session: &str, method: &str, params: Value) -> UnixStream {
        let mut stream = UnixStream::connect(self.data(session).join("herdr.sock")).unwrap();
        stream.set_read_timeout(Some(BOUND)).unwrap();
        stream.set_write_timeout(Some(BOUND)).unwrap();
        serde_json::to_writer(
            &mut stream,
            &json!({"id":"guard-test","method":method,"params":params}),
        )
        .unwrap();
        stream.write_all(b"\n").unwrap();
        stream
    }

    fn answer(stream: UnixStream) -> Value {
        let mut line = String::new();
        BufReader::new(stream)
            .take(32769)
            .read_line(&mut line)
            .unwrap();
        assert!(line.len() <= 32768, "owned response exceeded bound");
        serde_json::from_str(&line).unwrap()
    }

    fn api(&self, session: &str, method: &str, params: Value) -> Value {
        Self::answer(self.request(session, method, params))
    }

    /// A new workspace `label` of `session` whose pane runs `script`, returned once the script
    /// has created the file `ready` in the session directory.
    fn workload(&self, session: &str, label: &str, script: &str, ready: &str) -> Value {
        let created = self.api(
            session,
            "workspace.create",
            json!({"label":label,"cwd":self.base.join(session),"focus":false}),
        );
        assert!(created.get("error").is_none());
        let snapshot = self.api(session, "session.snapshot", json!({}));
        let tree = &snapshot["result"]["snapshot"];
        let workspace = tree["workspaces"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["label"] == label)
            .unwrap()["workspace_id"]
            .clone();
        let pane = tree["panes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["workspace_id"] == workspace)
            .unwrap()
            .clone();
        let sent = self.api(
            session,
            "pane.send_input",
            json!({"pane_id":pane["pane_id"],"text":script,"keys":["Enter"]}),
        );
        assert!(sent.get("error").is_none());
        crate::support::wait_for_file(&self.base.join(session).join(ready), BOUND);
        pane
    }

    async fn guarded_cli(&self, session: &str, method: &str, params: Value) -> Value {
        use tokio::io::AsyncReadExt as _;
        use tokio::io::AsyncWriteExt as _;
        let body = serde_json::to_vec(&json!({"id":"guard-test","method":method,"params":params}))
            .unwrap();
        assert!(body.len() <= 32768);
        let mut command = tokio::process::Command::from(self.command(session));
        command
            .args(["api", "guarded"])
            .kill_on_drop(true)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        for key in ["boot", "ticket", "ownership", "receipt"] {
            if let Some(secret) = params[key].as_str() {
                assert!(!command.as_std().get_args().any(|arg| {
                    arg.as_encoded_bytes()
                        .windows(secret.len())
                        .any(|bytes| bytes == secret.as_bytes())
                }));
            }
        }
        let mut child = command.spawn().unwrap();
        let mut stdin = child.stdin.take().unwrap();
        let stdout = child.stdout.take().unwrap();
        let stderr = child.stderr.take().unwrap();
        let (status, output, errors) = tokio::time::timeout(BOUND, async {
            stdin.write_all(&body).await?;
            drop(stdin);
            let output = async move {
                let mut bytes = Vec::new();
                stdout.take(32769).read_to_end(&mut bytes).await?;
                Ok::<_, std::io::Error>(bytes)
            };
            let errors = async move {
                let mut bytes = Vec::new();
                stderr.take(32769).read_to_end(&mut bytes).await?;
                Ok::<_, std::io::Error>(bytes)
            };
            tokio::try_join!(child.wait(), output, errors)
        })
        .await
        .expect("owned stdin CLI deadline")
        .unwrap();
        assert!(
            output.len() <= 32768 && errors.len() <= 32768,
            "owned stdin CLI output bound"
        );
        serde_json::from_slice(if status.success() { &output } else { &errors })
            .expect("owned stdin CLI structured response")
    }

    fn bytes(&self, session: &str) -> Vec<u8> {
        fs::read(self.base.join(session).join("guard-bytes")).unwrap()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let count = self.children.len();
        let mut reaped = 0;
        for child in &mut self.children {
            let _ = child.kill();
            let deadline = Instant::now() + Duration::from_secs(2);
            while Instant::now() < deadline {
                if let Ok(Some(status)) = child.try_wait() {
                    eprintln!("owned server exit: {status}");
                    reaped += 1;
                    break;
                }
                thread::sleep(Duration::from_millis(10));
            }
        }
        eprintln!("owned server cleanup: {reaped}/{count} reaped");
        if thread::panicking() || reaped != count {
            eprintln!("retained owned diagnostics: {}", self.base.display());
        } else {
            let _ = fs::remove_dir_all(&self.base);
        }
        if !thread::panicking() {
            assert_eq!(reaped, count, "owned server cleanup deadline");
        }
    }
}

struct Peer {
    stream: UnixStream,
    registration: Value,
    projection: Value,
    ownership: Value,
    preparation: u64,
    painted: bool,
}
impl Peer {
    fn attach(fixture: &Fixture, session: &str, nonce: &str) -> Self {
        let stream = UnixStream::connect(fixture.data(session).join("herdr-client.sock")).unwrap();
        stream.set_read_timeout(Some(BOUND)).unwrap();
        stream.set_write_timeout(Some(BOUND)).unwrap();
        let mut peer = Self {
            stream,
            registration: Value::Null,
            projection: Value::Null,
            ownership: Value::Null,
            preparation: 0,
            painted: false,
        };
        peer.control(
            "endpoint.hello.v1",
            json!({
                "generation":1,"cell_width_px":8,"cell_height_px":16,
                "surface_size":{"cols":80,"rows":24},"pixel_mouse":false,"direct_graphics":false,
                "endpoint_keybindings":false,"mouse_capture":false,"guard_nonce":nonce,
                "snapshot_codecs":["shell.snapshot.v1"],"surface_codecs":["shell.surface.v1"],
                "input_codecs":["shell.input.semantic.v1"],"blob_codecs":["shell.blob.v1"]
            }),
        );
        let welcome = peer.next_control("endpoint.welcome.v1");
        assert!(welcome["capabilities"]
            .as_array()
            .unwrap()
            .iter()
            .any(|value| value == "lazysh.guarded-input.v1"));
        peer.registration = peer.next_control("lazysh.guard.registered.v1");
        assert!(peer.registration["nonce"] == nonce);
        peer.projection = peer.next_control("shell.snapshot.v1");
        peer.wait_view(None);
        peer.ownership = claim(fixture, session, &peer.registration);
        peer
    }

    fn control(&mut self, kind: &str, value: Value) {
        let mut body = vec![20]; // Existing EndpointControl variant, protocol generation 1.
        body.extend(
            bincode::serde::encode_to_vec((kind, value.to_string()), bincode::config::standard())
                .unwrap(),
        );
        self.stream
            .write_all(&(body.len() as u32).to_le_bytes())
            .unwrap();
        self.stream.write_all(&body).unwrap();
    }

    fn receive(&mut self) -> PeerEvent {
        let (variant, body) = crate::support::read_server_message(&mut self.stream).unwrap();
        match variant {
            20 => {
                let ((kind, data), used): ((String, String), usize) =
                    bincode::serde::decode_from_slice(&body, bincode::config::standard()).unwrap();
                assert_eq!(used, body.len());
                let value: Value = serde_json::from_str(&data).unwrap();
                if kind == "shell.snapshot.v1" {
                    self.projection = value.clone();
                    self.painted = false;
                }
                PeerEvent::Control(kind, value)
            }
            13 => {
                self.painted = true;
                PeerEvent::Other
            }
            18 => {
                let ((_, id, last, data), used): ((String, String, bool, Vec<u8>), usize) =
                    bincode::serde::decode_from_slice(&body, bincode::config::standard()).unwrap();
                assert_eq!(used, body.len());
                PeerEvent::Response(id, last, data)
            }
            _ => PeerEvent::Other,
        }
    }

    fn next_control(&mut self, expected: &str) -> Value {
        let deadline = Instant::now() + BOUND;
        while Instant::now() < deadline {
            if let PeerEvent::Control(kind, value) = self.receive() {
                if kind == expected {
                    return value;
                }
            }
        }
        panic!("owned expected control deadline");
    }

    fn wait_view(&mut self, workspace: Option<&str>) {
        let deadline = Instant::now() + BOUND;
        while Instant::now() < deadline {
            if self.painted
                && workspace.is_none_or(|expected| {
                    self.projection["focused_workspace_id"].as_str() == Some(expected)
                })
            {
                return;
            }
            self.receive();
        }
        panic!("owned coherent view deadline");
    }

    fn prepare(&mut self, fixture: &Fixture, session: &str) -> Value {
        self.preparation += 1;
        prepare(fixture, session, &self.ownership, self.preparation, SOURCE)
    }
}

enum PeerEvent {
    Control(String, Value),
    Response(String, bool, Vec<u8>),
    Other,
}

fn claim(fixture: &Fixture, session: &str, registration: &Value) -> Value {
    let response = fixture.api(
        session,
        "lazysh.guard.claim",
        json!({"boot":registration["boot"],"ticket":registration["ticket"]}),
    );
    assert!(response.get("error").is_none(), "owned claim failed");
    response["result"]["owner"].clone()
}

fn preparation_error_class(result: &Value) -> &'static str {
    match result["error"]["code"].as_str() {
        Some("guard_stale") => "guard_stale",
        Some("guard_busy") => "guard_busy",
        Some("guard_invalid") => "guard_invalid",
        Some("guard_unavailable") => "guard_unavailable",
        Some("timeout") => "timeout",
        _ => "other",
    }
}

#[test]
fn preparation_diagnostic_reports_only_known_error_classes() {
    assert_eq!(
        preparation_error_class(&json!({"error":{"code":"guard_stale"}})),
        "guard_stale"
    );
    assert_eq!(
        preparation_error_class(&json!({"error":{"code":"private-ticket","message":"private"}})),
        "other"
    );
}

#[test]
fn preparation_stage_reports_only_a_fixed_line_after_the_request_offset() {
    let fixture = Fixture::new();
    let log = fixture.base.join("stage.log");
    let old = b"LAZYSH_GUARD_PREP_STAGE=sequence\n";
    fs::write(&log, old).unwrap();
    let mut file = fs::OpenOptions::new().append(true).open(&log).unwrap();
    file.write_all(b"LAZYSH_GUARD_PREP_STAGE=private-ticket\nLAZYSH_GUARD_PREP_STAGE=target\n")
        .unwrap();
    assert_eq!(preparation_stage(&log, old.len() as u64), "target");
    assert_eq!(
        preparation_stage(&log, fs::metadata(&log).unwrap().len()),
        "unavailable"
    );
}

fn prepare(fixture: &Fixture, session: &str, owner: &Value, number: u64, source: &str) -> Value {
    let log = fixture.base.join(format!("{session}.log"));
    let offset = fs::metadata(&log).map_or(0, |metadata| metadata.len());
    let result = fixture.api(session, "lazysh.guard.prepare", json!({"boot":owner["boot"],"ownership":owner["ownership"],"preparation":number,"source":source}));
    assert!(
        result.get("error").is_none(),
        "owned preparation failed: {}; stage={}",
        preparation_error_class(&result),
        preparation_stage(&log, offset)
    );
    let guard = result["result"]["guard"].clone();
    assert!(guard["source"] == source && guard["preparation"] == number);
    guard
}

fn preparation_stage(log: &std::path::Path, offset: u64) -> &'static str {
    let mut text = String::new();
    if let Ok(mut file) = fs::File::open(log) {
        if file.seek(SeekFrom::Start(offset)).is_ok() {
            let _ = file.take(4096).read_to_string(&mut text);
        }
    }
    text.lines()
        .find_map(|line| match line {
            "LAZYSH_GUARD_PREP_STAGE=api-deadline" => Some("api-deadline"),
            "LAZYSH_GUARD_PREP_STAGE=owner" => Some("owner"),
            "LAZYSH_GUARD_PREP_STAGE=sequence" => Some("sequence"),
            "LAZYSH_GUARD_PREP_STAGE=client" => Some("client"),
            "LAZYSH_GUARD_PREP_STAGE=preparation" => Some("preparation"),
            "LAZYSH_GUARD_PREP_STAGE=authority-or-cancelled" => Some("authority-or-cancelled"),
            "LAZYSH_GUARD_PREP_STAGE=target" => Some("target"),
            _ => None,
        })
        .unwrap_or("unavailable")
}

fn input(binding: &Value, operation: u64, text: Option<&str>) -> Value {
    answer(
        binding,
        operation,
        text.map_or_else(
            || json!({"kind":"request_stop"}),
            |text| json!({"kind":"send","text":text}),
        ),
    )
}

fn answer(binding: &Value, operation: u64, input: Value) -> Value {
    json!({"boot":binding["boot"],"receipt":binding["receipt"],"source":binding["source"],"operation":operation,"input":input})
}

impl Peer {
    fn endpoint_request(&mut self, method: &str, params: Value) -> Value {
        // Variant 15 is pinned by protocol::wire's actual tag compatibility test.
        let mut body = vec![15];
        body.extend(
            bincode::serde::encode_to_vec(
                (
                    self.projection["boot_id"].as_str().unwrap(),
                    json!({"id":"guard-barrier","method":method,"params":params}).to_string(),
                ),
                bincode::config::standard(),
            )
            .unwrap(),
        );
        self.stream
            .write_all(&(body.len() as u32).to_le_bytes())
            .unwrap();
        self.stream.write_all(&body).unwrap();
        let deadline = Instant::now() + BOUND;
        let mut response = Vec::new();
        while Instant::now() < deadline {
            if let PeerEvent::Response(id, last, data) = self.receive() {
                assert_eq!(id, "guard-barrier");
                response.extend(data);
                assert!(response.len() <= 32768, "owned barrier response bound");
                if last {
                    return serde_json::from_slice(&response).unwrap();
                }
            }
        }
        panic!("owned endpoint barrier deadline");
    }

    fn send_guarded(&mut self, fixture: &Fixture, session: &str, params: Value) -> Value {
        let pending = fixture.request(session, "lazysh.guard.input", params);
        let challenge = self.next_control("lazysh.guard.challenge.v1");
        self.commit(&challenge);
        Fixture::answer(pending)
    }

    #[cfg(all(feature = "lazysh-managed", target_os = "linux"))]
    fn guarded_input(
        &mut self,
        fixture: &Fixture,
        session: &str,
        binding: &Value,
        operation: u64,
        input: Value,
    ) -> Value {
        self.send_guarded(fixture, session, answer(binding, operation, input))
    }

    fn commit(&mut self, challenge: &Value) {
        self.control(
            "lazysh.guard.commit.v1",
            json!({"boot":challenge["boot"],"challenge":challenge["nonce"],"accepted":true}),
        );
    }
}

#[cfg(all(feature = "lazysh-managed", target_os = "linux"))]
fn wait_owned_agent_generation(fixture: &Fixture) {
    wait_replacement(&fixture.base.join("left/guard-generation"));
}

fn wait_bytes(fixture: &Fixture, session: &str, expected: &[u8]) {
    let deadline = Instant::now() + BOUND;
    while Instant::now() < deadline {
        let bytes = fixture.bytes(session);
        assert!(
            bytes.len() <= expected.len(),
            "unexpected extra owned pane bytes"
        );
        if bytes == expected {
            return;
        }
        thread::sleep(Duration::from_millis(10));
    }
    panic!("owned pane byte deadline");
}

/// Paths below each of the fixture's HOME and XDG roots, each shown with its root's directory
/// name first, without following symlinks.
#[cfg(feature = "lazysh-managed")]
fn host_paths(fixture: &Fixture) -> std::collections::BTreeSet<PathBuf> {
    use std::collections::BTreeSet;
    use std::path::Path;
    fn walk(directory: &Path, shown: &Path, paths: &mut BTreeSet<PathBuf>) {
        for entry in fs::read_dir(directory).unwrap() {
            let entry = entry.unwrap();
            let shown = shown.join(entry.file_name());
            paths.insert(shown.clone());
            if entry.file_type().unwrap().is_dir() {
                walk(&entry.path(), &shown, paths);
            }
        }
    }
    let mut paths = BTreeSet::new();
    for (_, root) in fixture.environment() {
        walk(&root, Path::new(root.file_name().unwrap()), &mut paths);
    }
    paths
}

/// A stock Herdr on the same host shares HOME and the XDG roots, so every socket, config,
/// state and log file of the managed build must sit under its own application directory.
#[cfg(feature = "lazysh-managed")]
#[test]
fn managed_build_keeps_sockets_config_and_state_in_its_own_namespace() {
    let mut fixture = Fixture::new();
    fixture.start("managed");
    let peer = Peer::attach(&fixture, "managed", &"77".repeat(32));
    drop(peer);
    let config = fixture.base.join("config");
    let namespaces: Vec<_> = fs::read_dir(&config)
        .unwrap()
        .map(|entry| entry.unwrap().file_name())
        .collect();
    assert_eq!(
        namespaces,
        ["lazysh-herdr"],
        "server wrote outside its namespace"
    );
    assert!(config
        .join("lazysh-herdr/sessions/managed/herdr.sock")
        .exists());
    let stock: Vec<_> = host_paths(&fixture)
        .into_iter()
        .filter(|path| {
            let name = path.file_name().unwrap().to_string_lossy();
            matches!(&*name, "herdr" | "herdr-dev") || name.starts_with(".herdr")
        })
        .collect();
    assert!(stock.is_empty(), "stock Herdr names created: {stock:?}");
}

/// What a managed server beside a running stock server must leave exactly as it was.
#[cfg(feature = "lazysh-managed")]
#[derive(Debug, PartialEq)]
struct Stock {
    pid: u32,
    sockets: Vec<(u64, u64)>,
    config: String,
    bytes: Vec<u8>,
}
#[cfg(feature = "lazysh-managed")]
impl Stock {
    fn capture(fixture: &mut Fixture, session: &str) -> Self {
        use std::os::unix::fs::MetadataExt;
        assert!(
            fixture.children[0].try_wait().unwrap().is_none(),
            "stock server exited"
        );
        let namespace = fixture.roots.join("config").join(&fixture.namespace);
        Self {
            pid: fixture.children[0].id(),
            sockets: ["herdr.sock", "herdr-client.sock"]
                .map(|name| {
                    let meta = fs::symlink_metadata(fixture.data(session).join(name)).unwrap();
                    (meta.dev(), meta.ino())
                })
                .to_vec(),
            config: fs::read_to_string(namespace.join("config.toml")).unwrap(),
            bytes: fixture.bytes(session),
        }
    }
}

/// Release acceptance of the managed derivative (#1761): the executable under test and an
/// unchanged stock Herdr serve one session name on one host, sharing HOME and every XDG root.
/// Neither may touch the other, and the managed server's pane children keep the provider
/// profile variables. Cargo builds the executable unless `LAZYSH_TEST_HERDR_MANAGED` names a
/// retained or downloaded release asset.
#[cfg(feature = "lazysh-managed")]
#[test]
#[ignore = "requires explicit unchanged stock Herdr"]
fn managed_and_stock_servers_of_one_session_name_coexist_without_touching_each_other() {
    let mut stock = stock_fixture();
    stock.own_config = true;
    stock.start("shared");
    let (before, host) = (Stock::capture(&mut stock, "shared"), host_paths(&stock));
    let mut managed = Fixture::with(executable_under_test(), "lazysh-herdr", Some(&stock.roots));
    managed.own_config = true;
    managed.start("shared");
    let send = |fixture: &Fixture, text: &str| {
        let snapshot = fixture.api("shared", "session.snapshot", json!({}));
        let pane = &snapshot["result"]["snapshot"]["focused_pane_id"];
        let sent = fixture.api(
            "shared",
            "pane.send_input",
            json!({"pane_id":pane,"text":text}),
        );
        assert!(sent.get("error").is_none());
    };
    send(&managed, "managed-input");
    wait_bytes(&managed, "shared", b"managed-input");
    // Pane children of the managed server keep HOME, every XDG root and the provider profile.
    managed.workload(
        "shared",
        "Environment",
        r#"printf '%s\n' "$HOME" "$XDG_CONFIG_HOME" "$XDG_CACHE_HOME" "$XDG_STATE_HOME" "$XDG_RUNTIME_DIR" "$CODEX_HOME" > env-seen; : > env-ready"#,
        "env-ready",
    );
    let environment: Vec<_> = managed
        .environment()
        .into_iter()
        .map(|(_, path)| path.display().to_string())
        .collect();
    let seen = fs::read_to_string(managed.base.join("shared/env-seen")).unwrap();
    assert_eq!(seen.lines().collect::<Vec<_>>(), environment);
    // Old capability absence stays the fallback: only the managed executable advertises guarded attachment.
    let (absent, present) = (capabilities(&stock), capabilities(&managed));
    assert!(!absent.status.success() && absent.stdout.is_empty());
    assert!(present.status.success() && !present.stdout.is_empty());
    // The stock server's process, sockets, configuration and workload are exactly as they were,
    // and everything the managed server added to the shared roots sits in its own directory.
    assert_eq!(Stock::capture(&mut stock, "shared"), before);
    let after = host_paths(&managed);
    assert_eq!(
        host.difference(&after).count(),
        0,
        "stock paths disappeared"
    );
    let outside: Vec<_> = after
        .difference(&host)
        .filter(|path| path.iter().nth(1) != Some("lazysh-herdr".as_ref()))
        .collect();
    assert!(
        outside.is_empty(),
        "managed server wrote outside its namespace: {outside:?}"
    );
    assert!(managed.data("shared").join("herdr.sock").exists());
    // Both servers answer, and each receives only its own input.
    send(&stock, "stock-input");
    wait_bytes(&stock, "shared", b"stock-input");
    assert_eq!(managed.bytes("shared"), b"managed-input");
}

#[cfg(feature = "lazysh-managed")]
fn sha256(path: &std::path::Path) -> Vec<u8> {
    use sha2::{Digest as _, Sha256};
    let mut hasher = Sha256::new();
    std::io::copy(&mut fs::File::open(path).unwrap(), &mut hasher).unwrap();
    hasher.finalize().to_vec()
}

/// Upstream's `herdr update` and the self-update behind `herdr channel set` download a stock
/// release over the running executable. The managed build must leave its bytes, its directory and
/// the network alone, and say that updates arrive only through lazysh.
#[cfg(feature = "lazysh-managed")]
#[test]
fn managed_build_refuses_to_replace_itself_with_a_stock_release() {
    let fixture = Fixture::new();
    let curl_calls = fixture.record_curl_calls();
    for (_, path) in fixture.environment() {
        fs::create_dir_all(path).unwrap();
    }
    // A private copy stands for the installed executable, so a regression can only rewrite it.
    let installed = fixture.base.join("installed");
    fs::create_dir(&installed).unwrap();
    let executable = installed.join("herdr");
    fs::copy(&fixture.executable, &executable).unwrap();
    let digest = sha256(&executable);
    for (args, code) in [
        (&["update"][..], 1),
        (&["update", "--handoff"], 1),
        (&["channel", "set", "stable"], 0),
        (&["channel", "set", "preview"], 1),
    ] {
        let output = fixture
            .command_for(&executable)
            .args(args)
            .current_dir(&fixture.base)
            .output()
            .unwrap();
        let text = String::from_utf8_lossy(&[output.stdout, output.stderr].concat()).into_owned();
        assert_eq!(output.status.code(), Some(code), "herdr {args:?}: {text}");
        assert!(
            text.contains("only through lazysh"),
            "herdr {args:?} gave no reason: {text}"
        );
    }
    assert!(
        !curl_calls.exists(),
        "an update command downloaded: {}",
        fs::read_to_string(&curl_calls).unwrap_or_default()
    );
    assert_eq!(sha256(&executable), digest, "the executable was rewritten");
    let beside: Vec<_> = fs::read_dir(&installed)
        .unwrap()
        .map(|entry| entry.unwrap().file_name())
        .collect();
    assert_eq!(
        beside,
        ["herdr"],
        "an update left files beside the executable"
    );
}

/// Every running server polls the stock update manifest in the background, but upstream only
/// does so in builds without debug assertions. Run this with
/// `--config 'profile.dev.package.herdr.debug-assertions=false'` (a release build runs it too).
/// The server's other background check, the agent-detection refresh, proves the polling is live,
/// and it is the only fetch the managed build may make.
#[cfg(feature = "lazysh-managed")]
#[cfg_attr(
    debug_assertions,
    ignore = "background checks do not run with debug assertions"
)]
#[test]
fn managed_build_background_checks_never_poll_the_stock_update_manifest() {
    let mut fixture = Fixture::new();
    let config = fixture.base.join("config.toml");
    let enabled = fs::read_to_string(&config)
        .unwrap()
        .replace("check = false", "check = true");
    fs::write(&config, enabled).unwrap();
    let curl_calls = fixture.record_curl_calls();
    fixture.start("background");
    let deadline = Instant::now() + BOUND;
    while !fs::read_to_string(&curl_calls).is_ok_and(|calls| calls.contains("/agent-detection/")) {
        assert!(Instant::now() < deadline, "no background check ran");
        thread::sleep(Duration::from_millis(10));
    }
    // The update check starts beside the agent-detection refresh; give a regression time to show.
    thread::sleep(Duration::from_millis(500));
    let calls = fs::read_to_string(&curl_calls).unwrap();
    assert!(
        calls.lines().all(|call| call.contains("/agent-detection/")),
        "a background check left the agent-detection catalog: {calls}"
    );
}

#[test]
fn owned_observation_and_history_keep_input_binding_and_reject_foreign_targets() {
    let mut fixture = Fixture::new();
    fixture.start("history");
    fixture.start("foreign");
    let created = fixture.api(
        "history",
        "workspace.create",
        json!({"label":"History","cwd":fixture.base.join("history"),"focus":true}),
    );
    assert!(created.get("error").is_none());
    let snapshot = fixture.api("history", "session.snapshot", json!({}));
    let pane = snapshot["result"]["snapshot"]["focused_pane_id"]
        .as_str()
        .unwrap();
    let setup = "i=0; while [ $i -lt 160 ]; do printf 'history-%03d\\n' \"$i\"; i=$((i+1)); done; stty raw -echo; : > history-ready; exec cat > history-bytes";
    assert!(fixture
        .api(
            "history",
            "pane.send_input",
            json!({"pane_id":pane,"text":setup,"keys":["Enter"]})
        )
        .get("error")
        .is_none());
    crate::support::wait_for_file(&fixture.base.join("history/history-ready"), BOUND);
    let mut owner = Peer::attach(&fixture, "history", &"55".repeat(32));
    let foreign = Peer::attach(&fixture, "foreign", &"66".repeat(32));
    let binding = owner.prepare(&fixture, "history");
    let credentials =
        json!({"boot":owner.ownership["boot"],"ownership":owner.ownership["ownership"]});
    let advertised = fixture.api("history", "lazysh.guard.capabilities", credentials.clone());
    assert_eq!(
        advertised["result"],
        json!({"type":"guard_capabilities","capabilities":{
            "pick_space":true,"async_questions":true,"advanced_async_questions":true
        }})
    );
    assert_eq!(
        fixture.api(
            "history",
            "lazysh.guard.blocking_question_capability",
            credentials.clone()
        )["result"],
        json!({"type":"guard_blocking_question_capability","supported":true})
    );
    assert_eq!(
        fixture.api(
            "history",
            "lazysh.guard.blocking_question_pages_capability",
            credentials.clone()
        )["result"],
        json!({"type":"guard_blocking_question_pages_capability","supported":true})
    );
    assert_eq!(
        fixture.api(
            "history",
            "lazysh.guard.async_other_capability",
            credentials.clone()
        )["result"],
        json!({"type":"guard_async_other_capability","supported":true})
    );
    let wrong_screen = json!({
        "boot":binding["boot"],"receipt":binding["receipt"],"source":binding["source"],
        "seen":["• Queued follow-up inputs","","  Which color?","","    1. Red","  › 2. Mosaic","","  enter submit   ^] skip   shift+→ main prompt"]
    });
    assert_eq!(
        fixture.api(
            "history",
            "lazysh.guard.observe_async_other",
            wrong_screen.clone()
        )["result"],
        json!({"type":"guard_async_other_observed","editor":null})
    );
    let mut wrong_owner = wrong_screen;
    wrong_owner["boot"] = foreign.ownership["boot"].clone();
    assert!(fixture
        .api("history", "lazysh.guard.observe_async_other", wrong_owner)
        .get("error")
        .is_some());
    let observed = fixture.api("history", "lazysh.guard.observe", credentials.clone());
    assert!(observed.get("error").is_none());
    let target = observed["result"]["guard"]["target"].clone();
    assert_eq!(target["pane"], pane);
    let x = target["viewport"]["x"].as_u64().unwrap();
    let y = target["viewport"]["y"].as_u64().unwrap();
    let scroll = |owner: &Value, target: &Value, x, y, lines| {
        fixture.api("history", "lazysh.guard.scroll_history", json!({"boot":owner["boot"],"ownership":owner["ownership"],"target":target,"x":x,"y":y,"lines":lines}))
    };
    let offset = || {
        fixture.api("history", "pane.get", json!({"pane_id":pane}))["result"]["pane"]["scroll"]
            ["offset_from_bottom"]
            .as_u64()
            .unwrap()
    };
    let visible = || {
        fixture.api("history", "pane.read", json!({"pane_id":pane,"source":"visible","lines":1000,"format":"text","strip_ansi":true}))["result"]["read"]["text"]
            .as_str().expect("visible history text").to_owned()
    };
    assert_eq!(offset(), 0);
    assert!(visible().contains("history-159"));
    let mut wrong = target.clone();
    wrong["terminal"] = json!("wrong-terminal");
    assert!(scroll(&owner.ownership, &wrong, x, y, -4)
        .get("error")
        .is_some());
    let forged = json!({"boot":owner.ownership["boot"],"ownership":"00".repeat(32)});
    for method in [
        "lazysh.guard.observe",
        "lazysh.guard.capabilities",
        "lazysh.guard.blocking_question_capability",
        "lazysh.guard.blocking_question_pages_capability",
    ] {
        assert!(fixture
            .api("history", method, forged.clone())
            .get("error")
            .is_some());
        assert!(fixture
            .api("history", method, foreign.ownership.clone())
            .get("error")
            .is_some());
    }
    assert!(scroll(&forged, &target, x, y, -4).get("error").is_some());
    assert!(scroll(&foreign.ownership, &target, x, y, -4)
        .get("error")
        .is_some());
    assert!(scroll(
        &owner.ownership,
        &target,
        x + target["viewport"]["width"].as_u64().unwrap(),
        y,
        -4
    )
    .get("error")
    .is_some());
    assert_eq!(offset(), 0);
    assert!(owner
        .endpoint_request("integration.list", json!({}))
        .get("error")
        .is_none());
    owner.painted = false;
    assert!(scroll(&owner.ownership, &target, x, y, -4)
        .get("error")
        .is_none());
    owner.wait_view(None);
    assert_eq!(offset(), 4);
    assert!(
        !visible().contains("history-159"),
        "guarded scroll must change visible history"
    );
    assert_eq!(offset(), 4, "visible read did not change scroll offset");
    assert!(scroll(&owner.ownership, &target, x, y, -13)
        .get("error")
        .is_none());
    assert_eq!(offset(), 17);
    assert!(!visible().contains("history-159"));
    assert_eq!(offset(), 17, "visible read did not change scroll offset");
    assert!(scroll(&owner.ownership, &target, x, y, 17)
        .get("error")
        .is_none());
    assert_eq!(offset(), 0);
    assert!(
        visible().contains("history-159"),
        "return to bottom must restore the newest row"
    );
    assert!(fs::read(fixture.base.join("history/history-bytes"))
        .unwrap()
        .is_empty());
    let pending = fixture.request(
        "history",
        "lazysh.guard.input",
        input(&binding, 1, Some("still-bound")),
    );
    let challenge = owner.next_control("lazysh.guard.challenge.v1");
    owner.commit(&challenge);
    assert!(Fixture::answer(pending).get("error").is_none());
    let deadline = Instant::now() + BOUND;
    while fs::read(fixture.base.join("history/history-bytes")).unwrap() != b"still-bound\r" {
        assert!(Instant::now() < deadline, "owned input deadline");
        thread::sleep(Duration::from_millis(10));
    }
    assert!(fixture.bytes("history").is_empty());
}

#[test]
fn original_client_ticket_server_boot_and_final_target_guard_real_queue() {
    let mut fixture = Fixture::new();
    fixture.start("left");
    fixture.start("right");
    let mut original = Peer::attach(&fixture, "left", &"11".repeat(32));
    let mut competing = Peer::attach(&fixture, "left", &"22".repeat(32));
    let mut other_server = Peer::attach(&fixture, "right", &"33".repeat(32));
    assert!(
        original.projection["focused_pane_id"] == other_server.projection["focused_pane_id"],
        "fixture must overlap public pane IDs"
    );
    let initial_workspace = original.projection["focused_workspace_id"].clone();
    let binding = original.prepare(&fixture, "left");
    let cross_server = fixture.api(
        "right",
        "lazysh.guard.input",
        input(&binding, 1, Some("wrong-server")),
    );
    assert!(cross_server.get("error").is_some());
    let mut insert = input(&binding, 1, Some("literal\ntext\t🙂"));
    insert["input"]["kind"] = json!("insert");
    let pending = fixture.request("left", "lazysh.guard.input", insert);
    let challenge = original.next_control("lazysh.guard.challenge.v1");
    let busy = fixture.api("left", "lazysh.guard.prepare", json!({"boot":original.ownership["boot"],"ownership":original.ownership["ownership"],"preparation":7,"source":SOURCE}));
    assert!(
        busy.get("error").is_some(),
        "pending input admitted preparation"
    );
    competing.commit(&challenge);
    let barrier = competing.endpoint_request("integration.list", json!({}));
    assert!(barrier.get("error").is_none());
    assert!(fixture.bytes("left").is_empty() && fixture.bytes("right").is_empty());
    original.commit(&challenge);
    assert!(Fixture::answer(pending).get("error").is_none());
    wait_bytes(&fixture, "left", "literal\ntext\t🙂".as_bytes());
    assert!(fixture.bytes("right").is_empty());

    let pending = fixture.request("left", "lazysh.guard.input", input(&binding, 2, None));
    let challenge = original.next_control("lazysh.guard.challenge.v1");
    original.commit(&challenge);
    assert!(Fixture::answer(pending).get("error").is_none());
    wait_bytes(&fixture, "left", "literal\ntext\t🙂\u{1b}".as_bytes());

    // Hold the original challenge, then move that very client before commit.
    let mut stale_insert = input(&binding, 3, Some("must-not-arrive"));
    stale_insert["input"]["kind"] = json!("insert");
    let pending = fixture.request("left", "lazysh.guard.input", stale_insert);
    let challenge = original.next_control("lazysh.guard.challenge.v1");
    let next_workspace = original.projection["workspaces"][1]["workspace_id"].clone();
    let moved =
        original.endpoint_request("workspace.focus", json!({"workspace_id":next_workspace}));
    assert!(moved.get("error").is_none());
    original.wait_view(Some(next_workspace.as_str().unwrap()));
    let replacement_pane = original.projection["focused_pane_id"].clone();
    let started = fixture.api(
        "left",
        "pane.send_input",
        json!({
            "pane_id": replacement_pane,
            "text": "stty raw -echo; : > replacement-ready; exec cat > replacement-bytes",
            "keys": ["Enter"]
        }),
    );
    assert!(started.get("error").is_none());
    let replacement_root = fixture.base.join("left");
    crate::support::wait_for_file(&replacement_root.join("replacement-ready"), BOUND);
    crate::support::wait_for_file(&replacement_root.join("replacement-bytes"), BOUND);
    original.commit(&challenge);
    assert!(Fixture::answer(pending).get("error").is_some());
    let replay = fixture.api(
        "left",
        "lazysh.guard.input",
        input(&binding, 4, Some("no-rebind")),
    );
    assert!(replay.get("error").is_some());
    wait_bytes(&fixture, "left", "literal\ntext\t🙂\u{1b}".as_bytes());
    assert!(fs::read(replacement_root.join("replacement-bytes"))
        .unwrap()
        .is_empty());
    assert!(fixture.bytes("right").is_empty());
    let moved_back =
        original.endpoint_request("workspace.focus", json!({"workspace_id":initial_workspace}));
    assert!(moved_back.get("error").is_none());
    original.wait_view(None);
    let replacement = prepare(&fixture, "left", &original.ownership, 9, SOURCE);
    let pending = fixture.request(
        "left",
        "lazysh.guard.input",
        input(&replacement, 1, Some("reprepared")),
    );
    let current_challenge = original.next_control("lazysh.guard.challenge.v1");
    // Old callbacks cannot consume the newer binding or its pending input.
    original.commit(&challenge);
    let released = fixture.api(
        "left",
        "lazysh.guard.release",
        json!({"boot":binding["boot"],"receipt":binding["receipt"]}),
    );
    assert!(released.get("error").is_none());
    let cancelled = fixture.api("left", "lazysh.guard.cancel_preparation", json!({"boot":original.ownership["boot"],"ownership":original.ownership["ownership"],"preparation":1}));
    assert!(cancelled.get("error").is_none());
    original.commit(&current_challenge);
    assert!(Fixture::answer(pending).get("error").is_none());
    wait_bytes(
        &fixture,
        "left",
        "literal\ntext\t🙂\u{1b}reprepared\r".as_bytes(),
    );
    let revoked = fixture.api(
        "left",
        "lazysh.guard.revoke",
        json!({"boot":original.ownership["boot"],"ownership":original.ownership["ownership"]}),
    );
    assert!(revoked.get("error").is_none());
    assert!(fixture
        .api(
            "left",
            "lazysh.guard.input",
            input(&replacement, 2, Some("after-revoke"))
        )
        .get("error")
        .is_some());
    assert!(other_server
        .endpoint_request("integration.list", json!({}))
        .get("error")
        .is_none());
}

#[test]
fn a_dialog_answer_writes_its_keys_once_and_only_while_the_screen_still_shows_the_dialog() {
    let mut fixture = Fixture::new();
    fixture.start_with(
        "left",
        "printf 'Pick one\\n1. Yes\\n2. No\\nEnter to confirm\\n'; ",
    );
    let mut original = Peer::attach(&fixture, "left", &"11".repeat(32));
    let binding = original.prepare(&fixture, "left");
    let seen = ["Pick one", "1. Yes", "2. No", "Enter to confirm"];
    let mut operation = 0;
    let mut send = |original: &mut Peer, input: Value| {
        operation += 1;
        original.send_guarded(&fixture, "left", answer(&binding, operation, input))
    };
    assert!(
        send(&mut original, json!({"kind":"select","option":2,"of":3}))
            .get("error")
            .is_none()
    );
    wait_bytes(&fixture, "left", b"2");
    assert!(send(
        &mut original,
        json!({"kind":"pick","rows":1,"enter":true,"seen":seen})
    )
    .get("error")
    .is_none());
    wait_bytes(&fixture, "left", b"2\x1b[B\r");
    assert!(send(&mut original, json!({"kind":"submit","of":1}))
        .get("error")
        .is_none());
    wait_bytes(&fixture, "left", b"2\x1b[B\r\x1b[B\x1b[B\r");
    assert!(send(&mut original, json!({"kind":"dismiss","seen":seen}))
        .get("error")
        .is_none());
    wait_bytes(&fixture, "left", b"2\x1b[B\r\x1b[B\x1b[B\r\x1b");
    assert!(send(
        &mut original,
        json!({"kind":"pick","rows":0,"enter":false,"space":true,"seen":seen})
    )
    .get("error")
    .is_none());
    wait_bytes(&fixture, "left", b"2\x1b[B\r\x1b[B\x1b[B\r\x1b ");
    // A dialog that changed since the card was read gets nothing, and the failure ends the binding.
    let changed = json!({"kind":"pick","rows":1,"enter":true,"seen":["Pick one","1. Yes","2. Maybe","Enter to confirm"]});
    assert!(send(&mut original, changed).get("error").is_some());
    assert_eq!(fixture.bytes("left"), b"2\x1b[B\r\x1b[B\x1b[B\r\x1b ");
}

/// A status card drawn at the end of the pane takes `rows` tab keys only while it stays on screen, and a changed row is refused.
fn status_tabs_move_only_on_the_live_card(
    card: &str,
    rows: i8,
    keys: &[u8],
    changed_row: usize,
    probe: Option<&str>,
) {
    let mut fixture = Fixture::new();
    assert!(!card.contains(['\'', '%', '\\']));
    // One typed line: a shell prints its continuation prompt (`> ` in dash) into the next row of a multi-line command.
    let screen = card.replace('\n', "\\n");
    fixture.start_with("status", &format!("printf '\\033[?2004h{screen}'; "));
    let mut display = Peer::attach(&fixture, "status", &"17".repeat(32));
    let binding = display.prepare(&fixture, "status");
    if let Some(method) = probe {
        let proof =
            json!({"boot":display.ownership["boot"],"ownership":display.ownership["ownership"]});
        let probed = fixture.api("status", method, proof);
        assert_eq!(probed["result"]["supported"], true);
    }
    assert!(display
        .send_guarded(&fixture, "status", input(&binding, 1, Some("/status ")))
        .get("error")
        .is_none());
    let slash = b"\x1b[200~/status\x1b[201~\r";
    wait_bytes(&fixture, "status", slash);

    let seen: Vec<_> = card.lines().map(str::trim_end).collect();
    // The pipe receipt proves input delivery. PTY output can still be waiting to render.
    let panel_visible = crate::support::wait_until(BOUND, Duration::from_millis(10), || {
        let read = fixture.api(
            "status",
            "pane.read",
            json!({
                "pane_id": binding["target"]["pane"], "source": "visible",
                "lines": 1000, "format": "text", "strip_ansi": true
            }),
        );
        let Some(text) = read["result"]["read"]["text"].as_str() else {
            return false;
        };
        let mut rows: Vec<_> = text.lines().map(str::trim_end).collect();
        while rows.last() == Some(&"") {
            rows.pop();
        }
        rows.ends_with(&seen) && rows.windows(seen.len()).filter(|run| *run == seen).count() == 1
    });
    assert!(
        panel_visible,
        "owned status panel did not reach the visible pane tail"
    );
    let pick = json!({"kind":"pick","rows":rows,"across":true,"enter":false,"seen":seen});
    let moved = display.send_guarded(&fixture, "status", answer(&binding, 2, pick.clone()));
    assert!(
        moved.get("error").is_none(),
        "owned status tab move was refused: {}",
        moved["error"]["message"].as_str().unwrap_or("unclassified")
    );
    let written = [slash.as_slice(), keys].concat();
    wait_bytes(&fixture, "status", &written);

    let mut changed = pick;
    changed["seen"][changed_row] = json!("  Token usage:  123 total");
    let rejected = display.send_guarded(&fixture, "status", answer(&binding, 3, changed));
    assert_eq!(rejected["error"]["message"], "guard_stale");
    assert_eq!(fixture.bytes("status"), written);
}

#[test]
fn codex_status_uses_bracketed_paste_and_only_writes_horizontal_keys_to_the_live_panel() {
    status_tabs_move_only_on_the_live_card(
        include_str!("fixtures/codex-status-screen.txt"),
        2,
        b"\x1b[C\x1b[C",
        4,
        None,
    );
}

#[test]
fn claude_settings_write_one_horizontal_key_only_to_the_live_card() {
    status_tabs_move_only_on_the_live_card(
        include_str!("fixtures/claude-2.1.326-settings-usage-narrow.txt"),
        -1,
        b"\x1b[D",
        2,
        Some("lazysh.guard.claude_settings_tabs_capability"),
    );
}

/// A restore chooser recorded from real Claude Code 2.1.354 takes its Enter only from a live `claude` process whose
/// hidden caret is on that row. A caret elsewhere, another program or a changed row writes nothing.
#[test]
fn claude_rewind_restore_needs_the_live_claude_pane_and_its_caret_on_the_chosen_row() {
    let captured = include_str!("fixtures/claude-2.1.354-rewind-restore.txt");
    let rows: Vec<&str> = captured.trim_end().lines().collect();
    let chosen = rows.iter().position(|row| row.contains('❯')).unwrap();
    // The capture starts with Claude's frame line; the guarded block is everything under it.
    let restore = json!({"kind":"claude_rewind","key":"restore_conversation","seen":&rows[1..]});
    let down = json!({"kind":"claude_rewind","key":"down","seen":&rows[1..]});
    for (session, program, caret, input, written) in [
        ("proved", "claude", chosen, &restore, &b"\r"[..]),
        ("moved", "claude", chosen, &down, b"\x1b[B"),
        ("caret", "claude", chosen + 1, &restore, b""),
        ("other", "codex", chosen, &restore, b""),
    ] {
        let mut fixture = Fixture::new();
        let editor = fixture.base.join("owned-rewind.py");
        let screen = fixture.base.join("owned-rewind.txt");
        fs::write(&screen, rows.join("\r\n")).unwrap();
        fs::write(
            &editor,
            r#"import os,sys,tty
tty.setraw(0)
os.write(1,b"\x1b[?25l\x1b[2J\x1b[H"+open(sys.argv[1],"rb").read()+b"\x1b[%d;3H"%(int(sys.argv[2])+1))
with open("guard-ready","wb"):pass
with open("guard-bytes","ab",buffering=0) as log:
    while True:
        key=os.read(0,1)
        if not key:break
        log.write(key)
"#,
        )
        .unwrap();
        let program = fixture.base.join(program);
        std::os::unix::fs::symlink("/usr/bin/python3", &program).unwrap();
        let launch = format!(
            "'{}' '{}' '{}' {caret}; ",
            program.display(),
            editor.display(),
            screen.display()
        );
        fixture.start_with(session, &launch);
        let mut display = Peer::attach(&fixture, session, &"19".repeat(32));
        let probed = fixture.api(
            session,
            "lazysh.guard.claude_rewind_capability",
            json!({"boot":display.ownership["boot"],"ownership":display.ownership["ownership"]}),
        );
        assert_eq!(
            probed["result"],
            json!({"type":"guard_claude_rewind_capability","supported":true})
        );
        let binding = display.prepare(&fixture, session);
        let reply = display.send_guarded(&fixture, session, answer(&binding, 1, input.clone()));
        if written.is_empty() {
            assert_eq!(reply["error"]["message"], "guard_stale", "{session}");
            assert_eq!(fixture.bytes(session), b"", "{session}");
        } else {
            assert!(reply.get("error").is_none(), "{session}: {reply}");
            wait_bytes(&fixture, session, written);
        }
    }
}

#[derive(Default)]
struct Display {
    registration: Option<Value>,
    bytes: Vec<u8>,
    failed: bool,
}
fn fresh_dialog_fixture(fixture: &mut Fixture, agent: &str, seen: &[&str], close: u8) -> PathBuf {
    let program = fixture.base.join(agent);
    let editor = fixture.base.join("owned-dialog.py");
    let screen = fixture.base.join("owned-dialog.txt");
    fs::write(&screen, seen.join("\r\n")).unwrap();
    fs::write(
        &editor,
        r#"import os,sys,tty
tty.setraw(0)
os.write(1,b"\x1b[2J\x1b[H"+open(sys.argv[1],"rb").read())
with open("guard-generation","ab") as f:f.write(b"x")
with open("guard-ready","wb"):pass
with open("guard-bytes","ab",buffering=0) as log:
    while True:
        key=os.read(0,1)
        if not key:break
        log.write(key)
        if key==bytes([int(sys.argv[2])]):break
"#,
    )
    .unwrap();
    std::os::unix::fs::symlink("/usr/bin/python3", &program).unwrap();
    let launch = format!(
        "'{}' '{}' '{}' {close}",
        program.display(),
        editor.display(),
        screen.display()
    );
    fixture.start_with("left", &format!("{launch}; {launch}; "));
    fixture.base.join("left/guard-generation")
}

fn prepare_fresh_dialog(fixture: &Fixture, original: &mut Peer, agent: &str) -> Value {
    original.preparation += 1;
    fixture.api("left","lazysh.guard.prepare",json!({"boot":original.ownership["boot"],"ownership":original.ownership["ownership"],"preparation":original.preparation,"source":SOURCE,"dialog_agent":agent}))
}

fn wait_replacement(generation: &PathBuf) {
    let deadline = Instant::now() + BOUND;
    while fs::read(generation).unwrap().len() != 2 {
        assert!(
            Instant::now() < deadline,
            "second owned agent did not start"
        );
        thread::sleep(Duration::from_millis(10));
    }
}

fn commit_fresh_dialog(
    fixture: &Fixture,
    original: &mut Peer,
    binding: &Value,
    choice: Value,
) -> Value {
    let pending = fixture.request("left", "lazysh.guard.input", answer(binding, 1, choice));
    let challenge = original.next_control("lazysh.guard.challenge.v1");
    original.commit(&challenge);
    Fixture::answer(pending)
}

#[test]
fn fresh_codex_update_skip_sends_only_one_escape_to_its_original_process() {
    let mut fixture = Fixture::new();
    let captured = include_str!("fixtures/codex-0.174.0-update-narrow.txt");
    let seen: Vec<&str> = captured.trim_matches('\n').lines().collect();
    let generation = fresh_dialog_fixture(&mut fixture, "codex", &seen, 27);
    let mut original = Peer::attach(&fixture, "left", &"11".repeat(32));
    let probe = fixture.api(
        "left",
        "lazysh.guard.fresh_codex_update_skip_capability",
        json!({"boot":original.ownership["boot"],"ownership":original.ownership["ownership"]}),
    );
    assert_eq!(
        probe["result"],
        json!({"type":"guard_fresh_codex_update_skip_capability","supported":true})
    );
    let prepared = prepare_fresh_dialog(&fixture, &mut original, "codex");
    assert!(
        prepared.get("error").is_none(),
        "fresh Codex update preparation: {prepared}"
    );
    let binding = prepared["result"]["guard"].clone();

    let dismiss = json!({"kind":"dismiss","seen":seen});
    let clipped = json!({"kind":"dismiss","seen":&seen[1..]});
    let install = json!({"kind":"pick","rows":0,"enter":true,"seen":seen});
    for refused in [clipped, install] {
        let reply = fixture.api("left", "lazysh.guard.input", answer(&binding, 1, refused));
        assert_eq!(reply["error"]["code"], "guard_invalid");
        assert_eq!(fixture.bytes("left"), b"");
    }

    let changed: Vec<String> = seen
        .iter()
        .map(|row| row.replace("0.175.0", "0.176.0"))
        .collect();
    let stale = json!({"kind":"dismiss","seen":changed});
    let result = commit_fresh_dialog(&fixture, &mut original, &binding, stale);
    assert_eq!(result["error"]["code"], "guard_stale");
    assert_eq!(fixture.bytes("left"), b"");

    let binding = prepare_fresh_dialog(&fixture, &mut original, "codex")["result"]["guard"].clone();
    let result = commit_fresh_dialog(&fixture, &mut original, &binding, dismiss.clone());
    assert!(result.get("error").is_none(), "update skip: {result}");
    wait_bytes(&fixture, "left", b"\x1b");
    wait_replacement(&generation);
    let stale = fixture.api("left", "lazysh.guard.input", answer(&binding, 2, dismiss));
    assert_eq!(stale["error"]["code"], "guard_stale");
    assert_eq!(fixture.bytes("left"), b"\x1b");
}

/// The first-run API key box of a new Codex takes the typed line and its Enter, with its two key hints below the block.
#[test]
fn fresh_codex_signin_types_the_secret_line_into_its_key_box() {
    let mut fixture = Fixture::new();
    let screen = [
        "  Welcome to Codex, OpenAI's command-line coding agent",
        "",
        "> Use your own OpenAI API key for usage-based billing",
        "",
        "╭API key──────────────────────╮",
        "│Paste or type your API key   │",
        "╰─────────────────────────────╯",
        "  Press enter to save",
        "  Press esc to go back",
    ];
    fresh_dialog_fixture(&mut fixture, "codex", &screen, 13);
    let mut original = Peer::attach(&fixture, "left", &"11".repeat(32));
    let probe = fixture.api(
        "left",
        "lazysh.guard.fresh_codex_signin_capability",
        json!({"boot":original.ownership["boot"],"ownership":original.ownership["ownership"]}),
    );
    assert_eq!(
        probe["result"],
        json!({"type":"guard_fresh_codex_signin_capability","supported":true})
    );
    let binding = prepare_fresh_dialog(&fixture, &mut original, "codex")["result"]["guard"].clone();
    let secret = json!({"kind":"type_secret","text":"sk-test-dummy","seen":&screen[..7]});
    let result = commit_fresh_dialog(&fixture, &mut original, &binding, secret);
    assert!(result.get("error").is_none(), "key box: {result}");
    wait_bytes(&fixture, "left", b"sk-test-dummy\r");
}

/// A named foreground process in an owned pane emits the same trust dialog twice, as a user
/// declining one new process and starting another can. No provider or real folder trust changes.
#[test]
fn fresh_trust_receipt_expires_when_the_foreground_agent_changes_but_the_screen_does_not() {
    fresh_dialog_through_process_replacement(false);
}

#[test]
fn fresh_theme_receipt_selects_only_the_live_foreground_agent() {
    fresh_dialog_through_process_replacement(true);
}

fn fresh_dialog_through_process_replacement(theme: bool) {
    let mut fixture = Fixture::new();
    let title = if theme {
        " Choose the text style that looks best with your terminal"
    } else {
        "Accessing workspace:"
    };
    let seen = if theme {
        [
            title,
            " To change this later, run /theme",
            "",
            "   ✔ Auto (match terminal)",
            " ❯   Dark mode",
            "     Light mode",
            "     Dark mode (colorblind-friendly)",
            "     Light mode (colorblind-friendly)",
            "     Dark mode (ANSI colors only)",
            "     Light mode (ANSI colors only)",
        ]
    } else {
        [
            title,
            "",
            "/owned",
            "",
            "Quick safety check: Is this a project you trust?",
            "",
            "❯ No, exit",
            "  Yes, I trust this folder",
            "",
            "Enter to confirm · Esc to cancel",
        ]
    };
    let generation = fresh_dialog_fixture(&mut fixture, "claude", &seen, 13);
    let mut original = Peer::attach(&fixture, "left", &"11".repeat(32));
    assert_eq!(
        prepare_fresh_dialog(&fixture, &mut original, "codex")["error"]["code"],
        "guard_stale"
    );
    let prepared = prepare_fresh_dialog(&fixture, &mut original, "claude");
    assert!(prepared.get("error").is_none(), "fresh dialog preparation");
    let binding = prepared["result"]["guard"].clone();
    assert_eq!(binding["target"]["dialog_process"][0], "claude");
    // The existing read-only pane capture works before there is an agent report.
    let read = fixture
        .command("left")
        .args([
            "pane",
            "read",
            binding["target"]["pane"].as_str().unwrap(),
            "--source",
            "visible",
            "--format",
            "ansi",
        ])
        .output()
        .unwrap();
    assert!(read.status.success());
    assert!(String::from_utf8_lossy(&read.stdout).contains(title));

    let bad = fixture.api(
        "left",
        "lazysh.guard.input",
        input(&binding, 1, Some("not a dialog key")),
    );
    assert_eq!(bad["error"]["code"], "guard_invalid");
    // A visible theme or the safe decline is chosen explicitly.
    let choice = json!({"kind":"pick","rows":0,"enter":true,"seen":seen});
    if theme {
        let capability = fixture.api(
            "left",
            "lazysh.guard.fresh_theme_capability",
            json!({
                "boot":original.ownership["boot"],"ownership":original.ownership["ownership"]
            }),
        );
        assert_eq!(
            capability["result"],
            json!({"type":"guard_fresh_theme_capability","supported":true})
        );
    }
    assert!(
        commit_fresh_dialog(&fixture, &mut original, &binding, choice.clone())
            .get("error")
            .is_none()
    );
    wait_bytes(&fixture, "left", b"\r");
    wait_replacement(&generation);
    // Identical rows, pane, PTY generation and agent label do not prove the original process.
    let stale = fixture.api("left", "lazysh.guard.input", answer(&binding, 2, choice));
    assert_eq!(stale["error"]["code"], "guard_stale");
    assert_eq!(fixture.bytes("left"), b"\r");
    let replacement = prepare_fresh_dialog(&fixture, &mut original, "claude");
    assert!(replacement.get("error").is_none());
    let target = &replacement["result"]["guard"]["target"];
    assert_eq!(
        target["runtime_generation"],
        binding["target"]["runtime_generation"]
    );
    assert_ne!(
        target["dialog_process"],
        binding["target"]["dialog_process"]
    );
}

#[cfg(all(feature = "lazysh-managed", target_os = "linux"))]
fn write_owned_prompt_editor(editor: &std::path::Path) {
    fs::write(editor, r#"import os, select, signal, sys, tty
tty.setraw(0)
profile=sys.argv[1]
recovery=profile=='codex-recovery'
rejected=recovery and os.path.exists('guard-rejected')
end_admitted=False
clear_admitted=False
ended=rejected and os.path.exists('allow-end')
cleared=False
def draw(*_):
    rule='─'*os.get_terminal_size().columns
    if profile.startswith('claude'):
        row='❯\u00a0\x1b[7m \x1b[0m'
        footer='  ⏵⏵ auto mode on (shift+tab to cycle)'
        if profile=='claude':footer+=' · ← for agents'
        visibility='\x1b[?25l'
    else:
        row='› \x1b[2mAsk Codex to do anything\x1b[0m'
        footer='  gpt-5.4 default · /owned'
        visibility='\x1b[?25h'
    if recovery:
        token='› [Pasted Content 599 chars]'
        warning='\x1b[31m■ Message exceeds the maximum length of 500 characters (599 provided).\x1b[0m'
        body='› \x1b[36m'+token[2:]+'\x1b[0m' if rejected and not cleared else row
        hints='' if rejected and not cleared else '\x1b[8;1H  ← for agents · ? for shortcuts'
        column=len(token)+1 if ended and not cleared else 3
        screen=('\x1b[2;1H'+warning if rejected else '')+'\x1b[5;1H'+body+'\x1b[7;1H'+footer+hints+f'\x1b[5;{column}H'
    else:
        screen='\x1b[2;1H'+rule+'\x1b[3;1H'+row+'\x1b[4;1H'+rule+'\x1b[5;1H'+footer+'\x1b[3;3H'
    os.write(1,(visibility+'\x1b[?2004h\x1b[2J'+screen).encode())
signal.signal(signal.SIGWINCH,draw)
with open('guard-bytes','ab',buffering=0) as log:
    draw()
    generation=0 if not os.path.exists('guard-generation') else os.stat('guard-generation').st_size
    with open('guard-generation','ab') as marker:marker.write(b'x')
    open('guard-ready','wb').close()
    while True:
        if generation==0 and os.path.exists('replace-agent'):break
        if recovery:
            if end_admitted and not ended and os.path.exists('allow-end'):
                ended=True
                draw()
                open('guard-ended','wb').close()
            if clear_admitted and not cleared and os.path.exists('allow-clear'):
                cleared=True
                draw()
                open('guard-cleared','wb').close()
        if select.select([0],[],[],0.05)[0]:
            data=os.read(0,65536)
            if not data:break
            log.write(data)
            if recovery:
                if b'\r' in data and not rejected:
                    rejected=True
                    draw()
                    open('guard-rejected','wb').close()
                if b'\x05' in data:
                    end_admitted=True
                if b'\x15' in data:
                    clear_admitted=True
"#).unwrap();
}

/// The managed actor writes at most one End and Clear to the original live
/// editor, with positive readback between them. The stand-in can hold each paint.
#[cfg(all(feature = "lazysh-managed", target_os = "linux"))]
#[test]
fn managed_rejected_codex_recovers_once_and_refuses_a_replacement_at_cutoff() {
    for replace in [false, true] {
        let mut fixture = Fixture::new();
        let program = fixture.base.join("codex");
        let editor = fixture.base.join("owned-recovery.py");
        write_owned_prompt_editor(&editor);
        std::os::unix::fs::symlink("/usr/bin/python3", &program).unwrap();
        let launch = format!(
            "'{}' '{}' codex-recovery",
            program.display(),
            editor.display()
        );
        fixture.start_with("left", &format!("{launch}; {launch}; "));
        let work = fixture.base.join("left");
        let mut peer = Peer::attach(&fixture, "left", &"11".repeat(32));
        let response = fixture.api(
            "left",
            "lazysh.guard.prepare",
            json!({
                "boot":peer.ownership["boot"], "ownership":peer.ownership["ownership"],
                "preparation":1, "source":SOURCE, "prompt_agent":"codex",
            }),
        );
        let binding = &response["result"]["guard"];
        assert!(binding.is_object(), "{response}");
        let target = &binding["target"];
        let width = target["viewport"]["width"].as_u64().unwrap() as usize;
        let height = target["viewport"]["height"].as_u64().unwrap() as usize;
        let seen = [
            "› Ask Codex to do anything",
            "",
            "  gpt-5.4 default · /owned",
            "  ← for agents · ? for shortcuts",
        ];
        let text = "é".repeat(599);
        let staged = peer.guarded_input(
            &fixture,
            "left",
            binding,
            1,
            json!({
                "kind":"stage_prompt", "agent":"codex", "text":text, "start":true, "last":true,
            }),
        );
        assert_eq!(staged["result"]["type"], "guard_prompt_staged", "{staged}");
        let sent = peer.guarded_input(
            &fixture,
            "left",
            binding,
            2,
            json!({"kind":"commit_prompt","seen":seen}),
        );
        assert_eq!(sent["result"]["type"], "guard_prompt_committed", "{sent}");
        let wait_marker = |name: &str| crate::support::wait_for_file(&work.join(name), BOUND);
        wait_marker("guard-rejected");
        let read = || {
            fixture.api("left","pane.read",json!({
            "pane_id":target["pane"], "source":"visible", "format":"text", "strip_ansi":true,
        }))
        };
        let deadline = Instant::now() + BOUND;
        let live_rows = loop {
            let view = read();
            if let Some(text) = view["result"]["read"]["text"]
                .as_str()
                .filter(|text| text.contains("Pasted Content"))
            {
                break text.to_owned();
            }
            assert!(Instant::now() < deadline, "{view}");
            std::thread::sleep(Duration::from_millis(10));
        };
        let mut rows = live_rows.lines().map(str::to_owned).collect::<Vec<_>>();
        assert_eq!(rows[4].trim_end(), "› [Pasted Content 599 chars]");
        rows.resize(height, String::new());
        let recovery = |phase: &str| {
            json!({"kind":"rejected_codex_recovery","phase":phase,"seen":rows,
            "provided":599,"x":2,"y":4,"width":width})
        };
        let wrong_count = fixture.api(
            "left",
            "lazysh.guard.input",
            answer(binding, 3, {
                let mut wrong = recovery("start");
                wrong["provided"] = json!(598);
                wrong
            }),
        );
        assert_eq!(wrong_count["error"]["code"], "guard_stale");
        let (mut expected, mut operation) = (
            [b"\x1b[200~".as_slice(), text.as_bytes(), b"\x1b[201~\r"].concat(),
            3,
        );
        let advance = |peer: &mut Peer, op, phase| {
            peer.guarded_input(&fixture, "left", binding, op, recovery(phase))
        };
        let progress = |reply: Value, expected: &str| {
            assert_eq!(
                reply["result"],
                json!({"type":"guard_rejected_codex_recovery","progress":expected}),
                "{reply}"
            );
        };
        progress(advance(&mut peer, operation, "start"), "pending");
        expected.push(0x05);
        wait_bytes(&fixture, "left", &expected);
        operation += 1;
        progress(advance(&mut peer, operation, "clear"), "pending");
        assert_eq!(fixture.bytes("left"), expected);
        fs::write(work.join("allow-end"), b"").unwrap();
        wait_marker("guard-ended");
        operation += 1;
        if replace {
            let pending = fixture.request(
                "left",
                "lazysh.guard.input",
                answer(binding, operation, recovery("clear")),
            );
            let challenge = peer.next_control("lazysh.guard.challenge.v1");
            fs::write(work.join("replace-agent"), b"").unwrap();
            wait_owned_agent_generation(&fixture);
            peer.commit(&challenge);
            assert_eq!(Fixture::answer(pending)["error"]["code"], "guard_stale");
        } else {
            let deadline = Instant::now() + BOUND;
            loop {
                let reply = advance(&mut peer, operation, "clear");
                operation += 1;
                if reply["result"]["progress"] == "ended" {
                    break;
                }
                progress(reply, "pending");
                assert!(Instant::now() < deadline);
                std::thread::sleep(Duration::from_millis(10));
            }
            expected.push(0x15);
            wait_bytes(&fixture, "left", &expected);
            progress(advance(&mut peer, operation, "verify"), "pending");
            operation += 1;
            fs::write(work.join("allow-clear"), b"").unwrap();
            wait_marker("guard-cleared");
            let deadline = Instant::now() + BOUND;
            loop {
                let reply = advance(&mut peer, operation, "verify");
                operation += 1;
                if reply["result"]["progress"] == "cleared" {
                    break;
                }
                progress(reply, "pending");
                assert!(Instant::now() < deadline);
                std::thread::sleep(Duration::from_millis(10));
            }
            let replay = fixture.api(
                "left",
                "lazysh.guard.input",
                answer(binding, operation, recovery("start")),
            );
            assert_eq!(replay["error"]["code"], "guard_stale");
        }
        assert_eq!(fixture.bytes("left"), expected);
    }
}

/// The actual managed server, raw terminal cell parser and PTY actor, with an
/// owned no-network editor stand-in named as the foreground agent.
#[cfg(all(feature = "lazysh-managed", target_os = "linux"))]
#[test]
fn managed_prompt_streams_sealed_large_bytes_once_without_preseal_input() {
    use sha2::{Digest, Sha256};
    for (agent, chunks) in [("claude", 17usize), ("codex", 257)] {
        let mut fixture = Fixture::new();
        let program = fixture.base.join(agent);
        let editor = fixture.base.join("owned-stream.py");
        write_owned_prompt_editor(&editor);
        std::os::unix::fs::symlink("/usr/bin/python3", &program).unwrap();
        let launch = format!("'{}' '{}' '{}'", program.display(), editor.display(), agent);
        fixture.start_with("left", &format!("{launch}; {launch}; "));
        let mut peer = Peer::attach(&fixture, "left", &"11".repeat(32));
        let prepare = |peer: &mut Peer| {
            peer.preparation += 1;
            let result=fixture.api("left","lazysh.guard.prepare",
                json!({"boot":peer.ownership["boot"],"ownership":peer.ownership["ownership"],"preparation":peer.preparation,"source":SOURCE,"prompt_agent":agent}));
            assert!(
                result.get("error").is_none(),
                "owned prompt preparation: {result}"
            );
            let binding = result["result"]["guard"].clone();
            assert_eq!(binding["target"]["prompt_process"][0], agent);
            binding
        };
        let mut binding = prepare(&mut peer);
        let width = binding["target"]["viewport"]["width"].as_u64().unwrap() as usize;
        let rule = "─".repeat(width);
        let (editor, footer) = if agent == "claude" {
            ("❯", "  ⏵⏵ auto mode on (shift+tab to cycle) · ← for agents")
        } else {
            ("› Ask Codex to do anything", "  gpt-5.4 default · /owned")
        };
        let seen = [&rule, editor, &rule, footer];
        let chunk = "é".repeat(2048);
        let stage = |text: &str, start, last| json!({"kind":"stage_prompt","agent":agent,"text":text,"start":start,"last":last});
        let probe = fixture.api(
            "left",
            "lazysh.guard.prompt_stream_capability",
            json!({"boot":peer.ownership["boot"],"ownership":peer.ownership["ownership"]}),
        );
        // Older clients parse the legacy result with deny_unknown_fields.
        assert_eq!(
            probe["result"],
            json!({"type":"guard_prompt_stream_capability","supported":true})
        );
        let recovery = fixture.api(
            "left",
            "lazysh.guard.rejected_codex_recovery_capability",
            json!({"boot":peer.ownership["boot"],"ownership":peer.ownership["ownership"]}),
        );
        assert_eq!(
            recovery["result"],
            json!({"type":"guard_rejected_codex_recovery_capability","supported":true})
        );
        let foreign = fixture.api(
            "left",
            "lazysh.guard.rejected_codex_recovery_capability",
            json!({"boot":peer.ownership["boot"],"ownership":"00".repeat(32)}),
        );
        assert_eq!(foreign["error"]["code"], "guard_stale");
        // Replacing the program inside the same PTY before the first chunk
        // must not establish a new process under the original receipt.
        fs::write(fixture.base.join("left/replace-agent"), b"").unwrap();
        wait_owned_agent_generation(&fixture);
        let stale = fixture.api(
            "left",
            "lazysh.guard.input",
            answer(&binding, 1, stage("must not stage", true, true)),
        );
        assert_eq!(stale["error"]["code"], "guard_stale");
        assert!(fixture.bytes("left").is_empty());
        let previous = binding;
        binding = prepare(&mut peer);
        assert_eq!(
            binding["target"]["runtime_generation"],
            previous["target"]["runtime_generation"]
        );
        assert_ne!(
            binding["target"]["prompt_process"],
            previous["target"]["prompt_process"]
        );
        let first = peer.guarded_input(&fixture, "left", &binding, 1, stage(&chunk, true, false));
        assert_eq!(
            first["result"],
            json!({"type":"guard_prompt_staged","staged_sha256":null})
        );
        assert!(fixture.bytes("left").is_empty());
        let early = fixture.api(
            "left",
            "lazysh.guard.input",
            answer(&binding, 2, json!({"kind":"commit_prompt","seen":seen})),
        );
        assert_eq!(early["error"]["code"], "guard_busy");
        let cancelled = peer.guarded_input(
            &fixture,
            "left",
            &binding,
            2,
            json!({"kind":"cancel_prompt"}),
        );
        assert!(cancelled.get("error").is_none());
        assert!(fixture.bytes("left").is_empty());
        let doomed =
            peer.guarded_input(&fixture, "left", &binding, 3, stage("changed", true, true));
        assert_eq!(doomed["result"]["type"], "guard_prompt_staged");
        let wrong = peer.guarded_input(
            &fixture,
            "left",
            &binding,
            4,
            json!({"kind":"commit_prompt","seen":[&rule,editor,&rule,"  changed footer"]}),
        );
        assert_eq!(wrong["error"]["code"], "guard_prompt_refused");
        assert!(fixture.bytes("left").is_empty());
        // A refused commit spends nothing. Another display binds the same fresh process before the first commit.
        let capability = fixture.api(
            "left",
            "lazysh.guard.first_prompt_capability",
            json!({"boot":peer.ownership["boot"],"ownership":peer.ownership["ownership"]}),
        );
        assert_eq!(
            capability["result"],
            json!({"type":"guard_first_prompt_capability","supported":true})
        );
        let fresh = |peer: &mut Peer| {
            peer.preparation += 1;
            let result = fixture.api("left","lazysh.guard.prepare",
                json!({"boot":peer.ownership["boot"],"ownership":peer.ownership["ownership"],"preparation":peer.preparation,"source":SOURCE,"prompt_agent":agent,"first_prompt":true}));
            assert!(
                result.get("error").is_none(),
                "owned fresh preparation: {result}"
            );
            result["result"]["guard"].clone()
        };
        let mut other = Peer::attach(&fixture, "left", &"22".repeat(32));
        let waiting = fresh(&mut other);
        binding = fresh(&mut peer);
        let mut operation = 0u64;
        for index in 0..chunks {
            operation += 1;
            let staged = peer.guarded_input(
                &fixture,
                "left",
                &binding,
                operation,
                stage(&chunk, index == 0, false),
            );
            assert_eq!(staged["result"]["type"], "guard_prompt_staged");
        }
        let tail = "\n\t🙂";
        let raw = chunk.repeat(chunks) + tail;
        operation += 1;
        let seal = peer.guarded_input(
            &fixture,
            "left",
            &binding,
            operation,
            stage(tail, false, true),
        );
        let digest = format!("{:x}", Sha256::digest(raw.as_bytes()));
        assert_eq!(seal["result"]["staged_sha256"], digest);
        assert!(fixture.bytes("left").is_empty());
        operation += 1;
        let commit = peer.guarded_input(
            &fixture,
            "left",
            &binding,
            operation,
            json!({"kind":"commit_prompt","seen":seen}),
        );
        assert_eq!(
            commit["result"],
            json!({"type":"guard_prompt_committed","prompt_sha256":digest}),
            "managed proof and admission ({agent}): {commit}"
        );
        let expected = [b"\x1b[200~".as_slice(), raw.as_bytes(), b"\x1b[201~\r"].concat();
        wait_bytes(&fixture, "left", &expected);
        let replay = fixture.api(
            "left",
            "lazysh.guard.input",
            answer(
                &binding,
                operation,
                json!({"kind":"commit_prompt","seen":seen}),
            ),
        );
        assert!(replay.get("error").is_some());
        assert_eq!(fixture.bytes("left"), expected);
        // The process took its one first prompt: the display bound before and a later fresh
        // preparation are both refused before anything is staged or written.
        for (held, operation) in [(waiting, 1), (fresh(&mut peer), 1)] {
            let again = fixture.api(
                "left",
                "lazysh.guard.input",
                answer(&held, operation, stage("a second first prompt", true, true)),
            );
            assert_eq!(
                again["error"]["code"], "guard_first_prompt_spent",
                "{again}"
            );
        }
        // Its reported conversation is not a fresh runtime and still takes a prompt.
        let conversation = prepare(&mut peer);
        let next = peer.guarded_input(
            &fixture,
            "left",
            &conversation,
            1,
            stage("next", true, true),
        );
        assert_eq!(next["result"]["type"], "guard_prompt_staged");
        assert_eq!(fixture.bytes("left"), expected);

        // Another binding of the same unreported process (a second display, or a reattach) finds
        // the first prompt spent; once the agent reports its session it takes prompts again.
        let again = |peer: &mut Peer| {
            let binding = prepare(peer);
            let staged =
                peer.guarded_input(&fixture, "left", &binding, 1, stage("again", true, true));
            assert_eq!(staged["result"]["type"], "guard_prompt_staged");
            peer.guarded_input(
                &fixture,
                "left",
                &binding,
                2,
                json!({"kind":"commit_prompt","seen":seen}),
            )
        };
        let second = again(&mut peer);
        assert_eq!(second["error"]["code"], "guard_prompt_refused", "{second}");
        assert_eq!(fixture.bytes("left"), expected);
        // Only Claude's report is taken from outside the agent's own process.
        if agent == "claude" {
            let reported = fixture.api(
                "left",
                "pane.report_agent_session",
                json!({"pane_id":binding["target"]["pane"],"source":"herdr:claude","agent":agent,
                    "agent_session_id":"0199a213-81b0-7800-8e8a-8f6a8a5a2b1c","session_start_source":"startup"}),
            );
            assert!(reported.get("error").is_none(), "{reported}");
            let later = again(&mut peer);
            assert_eq!(later["result"]["type"], "guard_prompt_committed", "{later}");
        }
    }
}

/// Claude Code drops the footer's `← for agents` hint by itself about ten seconds after it starts.
/// The bare editor left behind is empty while nobody but the guard has typed into the pane.
#[cfg(all(feature = "lazysh-managed", target_os = "linux"))]
#[test]
fn managed_bare_claude_editor_takes_prompts_only_while_nobody_has_typed() {
    let mut fixture = Fixture::new();
    let program = fixture.base.join("claude");
    let editor = fixture.base.join("owned-bare.py");
    write_owned_prompt_editor(&editor);
    std::os::unix::fs::symlink("/usr/bin/python3", &program).unwrap();
    let launch = format!("'{}' '{}' claude-bare", program.display(), editor.display());
    fixture.start_with("left", &format!("{launch}; "));
    let mut peer = Peer::attach(&fixture, "left", &"11".repeat(32));
    let mut preparation = 0u64;
    let mut send = |peer: &mut Peer, text: &str| {
        preparation += 1;
        let response = fixture.api(
            "left",
            "lazysh.guard.prepare",
            json!({"boot":peer.ownership["boot"],"ownership":peer.ownership["ownership"],"preparation":preparation,"source":SOURCE,"prompt_agent":"claude"}),
        );
        let binding = response["result"]["guard"].clone();
        assert!(binding.is_object(), "{response}");
        let width = binding["target"]["viewport"]["width"].as_u64().unwrap() as usize;
        let rule = "─".repeat(width);
        let footer = "  ⏵⏵ auto mode on (shift+tab to cycle)";
        let staged = peer.guarded_input(
            &fixture,
            "left",
            &binding,
            1,
            json!({"kind":"stage_prompt","agent":"claude","text":text,"start":true,"last":true}),
        );
        assert_eq!(staged["result"]["type"], "guard_prompt_staged");
        let commit = peer.guarded_input(
            &fixture,
            "left",
            &binding,
            2,
            json!({"kind":"commit_prompt","seen":[&rule,"❯",&rule,footer]}),
        );
        (binding, commit)
    };
    let (binding, first) = send(&mut peer, "first");
    assert_eq!(first["result"]["type"], "guard_prompt_committed", "{first}");
    let mut expected = b"\x1b[200~first\x1b[201~\r".to_vec();
    wait_bytes(&fixture, "left", &expected);
    // The guard's own paste does not count as typing, so the reported conversation takes the next one.
    let reported = fixture.api(
        "left",
        "pane.report_agent_session",
        json!({"pane_id":binding["target"]["pane"],"source":"herdr:claude","agent":"claude",
            "agent_session_id":"0199a213-81b0-7800-8e8a-8f6a8a5a2b1c","session_start_source":"startup"}),
    );
    assert!(reported.get("error").is_none(), "{reported}");
    let (binding, second) = send(&mut peer, "second");
    assert_eq!(
        second["result"]["type"], "guard_prompt_committed",
        "{second}"
    );
    expected.extend_from_slice(b"\x1b[200~second\x1b[201~\r");
    wait_bytes(&fixture, "left", &expected);
    // One typed blank looks exactly the same on screen.
    let typed = fixture.api(
        "left",
        "pane.send_input",
        json!({"pane_id":binding["target"]["pane"],"text":" ","keys":[]}),
    );
    assert!(typed.get("error").is_none(), "{typed}");
    expected.extend_from_slice(b"\x1b[200~ \x1b[201~");
    wait_bytes(&fixture, "left", &expected);
    let (_, refused) = send(&mut peer, "third");
    assert_eq!(
        refused["error"]["code"], "guard_prompt_refused",
        "{refused}"
    );
    assert_eq!(fixture.bytes("left"), expected);
}

struct TerminalClient {
    _master: Box<dyn MasterPty + Send>,
    child: Box<dyn portable_pty::Child + Send + Sync>,
    writer: Box<dyn Write + Send>,
    display: Arc<Mutex<Display>>,
    reader: Option<thread::JoinHandle<()>>,
    arguments: Vec<std::ffi::OsString>,
}
impl TerminalClient {
    fn attach(fixture: &Fixture, session: &str) -> Self {
        Self::attach_mode(fixture, session, true)
    }
    fn attach_mode(fixture: &Fixture, session: &str, guarded: bool) -> Self {
        let pair = native_pty_system()
            .openpty(PtySize {
                rows: 24,
                cols: 80,
                pixel_width: 0,
                pixel_height: 0,
            })
            .unwrap();
        let mut command = fixture.pty_command();
        command.cwd(fixture.base.join(session));
        command.args(["--session", session]);
        if guarded {
            command.arg("--guarded-attach");
        }
        let arguments = command.get_argv().clone();
        let child = pair.slave.spawn_command(command).unwrap();
        drop(pair.slave);
        let mut reader = pair.master.try_clone_reader().unwrap();
        let writer = pair.master.take_writer().unwrap();
        let display = Arc::new(Mutex::new(Display::default()));
        let shared = display.clone();
        let handle = thread::spawn(move || {
            let mut initial = Vec::new();
            let mut registered = !guarded;
            let mut chunk = [0_u8; 4096];
            while let Ok(count) = reader.read(&mut chunk) {
                if count == 0 {
                    break;
                }
                let mut state = shared.lock().unwrap();
                if state.failed {
                    continue;
                }
                if registered {
                    if state.bytes.len() + count <= 512 * 1024 {
                        state.bytes.extend_from_slice(&chunk[..count]);
                    } else {
                        state.failed = true;
                    }
                    continue;
                }
                initial.extend_from_slice(&chunk[..count]);
                let matched = initial.len().min(PREFIX.len());
                if initial[..matched] != PREFIX[..matched] {
                    state.failed = true;
                    continue;
                }
                if initial.len() < PREFIX.len() + 9 {
                    continue;
                }
                let header = std::str::from_utf8(&initial[PREFIX.len()..PREFIX.len() + 8]).ok();
                let size = header
                    .filter(|value| {
                        value
                            .bytes()
                            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
                    })
                    .and_then(|value| usize::from_str_radix(value, 16).ok());
                let Some(size) = size.filter(|size| *size <= 512) else {
                    state.failed = true;
                    continue;
                };
                let begin = PREFIX.len() + 9;
                let end = begin + size;
                if initial.len() <= end {
                    continue;
                }
                if initial[PREFIX.len() + 8] != b':' || initial[end] != 0x1f {
                    state.failed = true;
                    continue;
                }
                match serde_json::from_slice(&initial[begin..end]) {
                    Ok(value) => {
                        state.registration = Some(value);
                        state.bytes.extend_from_slice(&initial[end + 1..]);
                        initial.clear();
                        registered = true;
                    }
                    Err(_) => state.failed = true,
                }
            }
        });
        Self {
            _master: pair.master,
            child,
            writer,
            display,
            reader: Some(handle),
            arguments,
        }
    }

    fn registration(&self) -> Value {
        let deadline = Instant::now() + BOUND;
        while Instant::now() < deadline {
            let state = self.display.lock().unwrap();
            assert!(!state.failed, "private startup framing failed");
            if let Some(value) = &state.registration {
                return value.clone();
            }
            drop(state);
            thread::sleep(Duration::from_millis(10));
        }
        panic!("private startup deadline");
    }

    fn wait_screen(&self, marker: &str, present: bool) {
        let deadline = Instant::now() + BOUND;
        while Instant::now() < deadline {
            let bytes = {
                let state = self.display.lock().unwrap();
                assert!(!state.failed, "owned display capture exceeded bound");
                state.bytes.clone()
            };
            if crate::terminal_screen::text(&bytes, 80, 24).contains(marker) == present {
                return;
            }
            thread::sleep(Duration::from_millis(25));
        }
        panic!("owned terminal display stage deadline");
    }
}
impl Drop for TerminalClient {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let deadline = Instant::now() + Duration::from_secs(2);
        while Instant::now() < deadline && self.child.try_wait().ok().flatten().is_none() {
            thread::sleep(Duration::from_millis(10));
        }
        if self
            .reader
            .as_ref()
            .is_some_and(|reader| reader.is_finished())
        {
            if let Some(reader) = self.reader.take() {
                let _ = reader.join();
            }
        }
    }
}

#[tokio::test]
#[ignore = "requires explicit unchanged stock Herdr and current lazysh companion"]
async fn stock_public_focus_moves_both_clients_for_shell_and_agent_without_input_or_fallback() {
    let mut fixture = stock_fixture();
    let companion = PathBuf::from(
        std::env::var_os("LAZYSH_TEST_AGENT_BIN").expect("explicit current companion binary"),
    );
    assert!(fixture.executable.is_absolute() && companion.is_absolute());
    fs::create_dir(fixture.base.join("bin")).unwrap();
    std::os::unix::fs::symlink(&fixture.executable, fixture.base.join("bin/herdr")).unwrap();
    fixture.start("shared");
    let mut targets = Vec::new();
    for (index, marker) in ["SHARED_SOURCE_SCREEN", "SHARED_TARGET_SCREEN"]
        .iter()
        .enumerate()
    {
        let script = format!(
            "printf '\\033[2J\\033[H{marker}\\n'; stty raw -echo; : > ready-{index}; exec cat > bytes-{index}"
        );
        let pane = fixture.workload(
            "shared",
            &format!("Space-{index}"),
            &script,
            &format!("ready-{index}"),
        );
        targets.push(pane);
    }
    let first = TerminalClient::attach_mode(&fixture, "shared", false);
    let second = TerminalClient::attach_mode(&fixture, "shared", false);
    let ordinary = |args: &[&str]| {
        let mut command = fixture.command("shared");
        command.args(args);
        async move {
            let output = bounded_public_command(command).await;
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
        }
    };
    ordinary(&[
        "workspace",
        "focus",
        targets[0]["workspace_id"].as_str().unwrap(),
    ])
    .await;
    for client in [&first, &second] {
        client.wait_screen("SHARED_SOURCE_SCREEN", true);
        client.wait_screen("SHARED_TARGET_SCREEN", false);
    }
    ordinary(&["tab", "focus", targets[1]["tab_id"].as_str().unwrap()]).await;
    for client in [&first, &second] {
        client.wait_screen("SHARED_TARGET_SCREEN", true);
        client.wait_screen("SHARED_SOURCE_SCREEN", false);
    }
    let focus = |pane: &str| {
        let mut command = Command::new(&companion);
        command
            .env_clear()
            .envs(fixture.environment())
            .env(
                "PATH",
                format!("{}:/usr/bin:/bin", fixture.base.join("bin").display()),
            )
            .env("HERDR_CONFIG_PATH", fixture.base.join("config.toml"))
            .args(["herdr-focus-pane", "--session", "shared", "--pane", pane]);
        bounded_public_command(command)
    };
    assert!(focus(targets[0]["pane_id"].as_str().unwrap())
        .await
        .status
        .success());
    for client in [&first, &second] {
        client.wait_screen("SHARED_SOURCE_SCREEN", true);
        client.wait_screen("SHARED_TARGET_SCREEN", false);
    }
    ordinary(&[
        "pane",
        "report-agent",
        targets[1]["pane_id"].as_str().unwrap(),
        "--source",
        "lazysh-owned",
        "--agent",
        "codex",
        "--state",
        "unknown",
    ])
    .await;
    assert!(focus(targets[1]["pane_id"].as_str().unwrap())
        .await
        .status
        .success());
    for client in [&first, &second] {
        client.wait_screen("SHARED_TARGET_SCREEN", true);
        client.wait_screen("SHARED_SOURCE_SCREEN", false);
    }
    assert!(!focus("wZZ:pZZ").await.status.success());
    for client in [&first, &second] {
        client.wait_screen("SHARED_TARGET_SCREEN", true);
        client.wait_screen("SHARED_SOURCE_SCREEN", false);
    }
    for index in 0..2 {
        assert!(
            fs::read(fixture.base.join("shared").join(format!("bytes-{index}")))
                .unwrap()
                .is_empty()
        );
    }
    assert!(fixture.bytes("shared").is_empty());
}

#[tokio::test]
async fn actual_session_terminal_client_private_join_and_copy_barrier() {
    let mut fixture = Fixture::new();
    fixture.start("terminal");
    let catalog_endpoint = fixture.enabled_catalog_with_owned_ssh();
    let mut client = TerminalClient::attach(&fixture, "terminal");
    let registration = client.registration();
    let claimed = fixture
        .guarded_cli(
            "terminal",
            "lazysh.guard.claim",
            json!({"boot":registration["boot"],"ticket":registration["ticket"]}),
        )
        .await;
    assert!(
        claimed.get("error").is_none(),
        "actual stdin CLI claim failed"
    );
    let owner = claimed["result"]["owner"].clone();
    // This ordinary observer supplies a render-loop barrier, not authority.
    let _observer = Peer::attach(&fixture, "terminal", &"44".repeat(32));
    let prepared = fixture.guarded_cli("terminal", "lazysh.guard.prepare", json!({"boot":owner["boot"],"ownership":owner["ownership"],"preparation":1,"source":SOURCE})).await;
    assert!(
        prepared.get("error").is_none(),
        "actual stdin CLI preparation failed"
    );
    let binding = prepared["result"]["guard"].clone();
    assert!(binding["preparation"] == 1 && binding["source"] == SOURCE);
    let result = fixture
        .guarded_cli(
            "terminal",
            "lazysh.guard.input",
            input(&binding, 1, Some("real-client")),
        )
        .await;
    assert!(
        result.get("error").is_none(),
        "actual client did not commit eligible input"
    );
    wait_bytes(&fixture, "terminal", b"real-client\r");
    client.writer.write_all(b"\x02[").unwrap();
    client.writer.flush().unwrap();
    client.wait_screen("COPY", true);
    let rejected = fixture
        .guarded_cli(
            "terminal",
            "lazysh.guard.input",
            input(&binding, 2, Some("must-not-reach-copy")),
        )
        .await;
    assert!(
        rejected.get("error").is_some(),
        "copy mode admitted Chat input"
    );
    let replay = fixture.api("terminal", "lazysh.guard.input", input(&binding, 3, None));
    assert!(
        replay.get("error").is_some(),
        "copy rejection did not retire binding"
    );
    wait_bytes(&fixture, "terminal", b"real-client\r");

    client.writer.write_all(b"q").unwrap();
    client.writer.flush().unwrap();
    client.wait_screen("COPY", false);
    let source = "cd".repeat(32);
    // Explicit action 9 tolerates lost/unadmitted numbers, never replaying them.
    let prepared = fixture.guarded_cli("terminal", "lazysh.guard.prepare", json!({"boot":owner["boot"],"ownership":owner["ownership"],"preparation":9,"source":source})).await;
    assert!(
        prepared.get("error").is_none(),
        "same original client could not explicitly reprepare"
    );
    let current = prepared["result"]["guard"].clone();
    assert!(current["preparation"] == 9 && current["source"] == source);
    assert!(fixture
        .api(
            "terminal",
            "lazysh.guard.release",
            json!({"boot":binding["boot"],"receipt":binding["receipt"]})
        )
        .get("error")
        .is_none());
    assert!(fixture
        .api(
            "terminal",
            "lazysh.guard.cancel_preparation",
            json!({"boot":owner["boot"],"ownership":owner["ownership"],"preparation":1})
        )
        .get("error")
        .is_none());
    let old_prepare = fixture.guarded_cli("terminal", "lazysh.guard.prepare", json!({"boot":owner["boot"],"ownership":owner["ownership"],"preparation":1,"source":SOURCE})).await;
    assert!(
        old_prepare.get("error").is_some(),
        "old preparation replaced current binding"
    );
    let sent = fixture
        .guarded_cli(
            "terminal",
            "lazysh.guard.input",
            input(&current, 1, Some("explicit-rebind")),
        )
        .await;
    assert!(
        sent.get("error").is_none(),
        "stale cleanup retired a newer binding"
    );
    wait_bytes(&fixture, "terminal", b"real-client\rexplicit-rebind\r");
    assert!(
        client.child.try_wait().unwrap().is_none(),
        "reprepare replaced original terminal client"
    );

    let revoked = fixture
        .guarded_cli(
            "terminal",
            "lazysh.guard.revoke",
            json!({"boot":owner["boot"],"ownership":owner["ownership"]}),
        )
        .await;
    assert!(revoked.get("error").is_none());
    assert!(fixture
        .api("terminal", "lazysh.guard.input", input(&current, 2, None))
        .get("error")
        .is_some());
    let renewed = fixture.guarded_cli("terminal", "lazysh.guard.prepare", json!({"boot":owner["boot"],"ownership":owner["ownership"],"preparation":10,"source":source})).await;
    assert!(
        renewed.get("error").is_some(),
        "revoked ownership was renewed"
    );
    let reclaimed = fixture
        .guarded_cli(
            "terminal",
            "lazysh.guard.claim",
            json!({"boot":registration["boot"],"ticket":registration["ticket"]}),
        )
        .await;
    assert!(
        reclaimed.get("error").is_some(),
        "spent startup ticket reclaimed authority"
    );
    assert!(
        client.child.try_wait().unwrap().is_none(),
        "revocation broke ordinary attachment"
    );
    wait_bytes(&fixture, "terminal", b"real-client\rexplicit-rebind\r");

    match catalog_endpoint.accept() {
        Ok((connection, _)) => {
            drop(connection);
            panic!("owned loopback endpoint accepted a connection");
        }
        Err(error) => assert_eq!(
            error.kind(),
            std::io::ErrorKind::WouldBlock,
            "owned loopback listener error: kind={:?}, os={:?}",
            error.kind(),
            error.raw_os_error()
        ),
    }
    assert!(
        !fixture.base.join("ssh-attempted").exists(),
        "guarded attachment opened a saved endpoint"
    );
    let display = client.display.lock().unwrap();
    for secret in [
        &registration["boot"],
        &registration["ticket"],
        &owner["ownership"],
        &binding["receipt"],
        &current["receipt"],
    ] {
        let secret = secret.as_str().unwrap().as_bytes();
        assert!(!display
            .bytes
            .windows(secret.len())
            .any(|bytes| bytes == secret));
        assert!(!client.arguments.iter().any(|arg| {
            arg.as_encoded_bytes()
                .windows(secret.len())
                .any(|bytes| bytes == secret)
        }));
        for name in ["herdr.log", "herdr-client.log", "herdr-server.log"] {
            if let Ok(file) = fs::File::open(fixture.data("terminal").join(name)) {
                let mut bytes = Vec::new();
                file.take(1024 * 1024 + 1).read_to_end(&mut bytes).unwrap();
                assert!(bytes.len() <= 1024 * 1024, "owned log bound");
                assert!(!bytes.windows(secret.len()).any(|bytes| bytes == secret));
                for payload in [b"real-client".as_slice(), b"explicit-rebind".as_slice()] {
                    assert!(!bytes.windows(payload.len()).any(|bytes| bytes == payload));
                }
            }
        }
    }
}

/// What the fixture's executable answers to the host probe for guarded attachment. It opens no
/// configuration, so a stock Herdr answers as an unknown option.
fn capabilities(fixture: &Fixture) -> std::process::Output {
    Command::new(&fixture.executable)
        .env_clear()
        .envs(fixture.environment())
        .current_dir(&fixture.base)
        .arg("--guarded-attach-capabilities")
        .output()
        .unwrap()
}

#[test]
fn guarded_capability_and_invalid_descriptor_do_not_emit_terminal_or_ticket_bytes() {
    use std::os::unix::process::CommandExt;
    let fixture = Fixture::new();
    let output = capabilities(&fixture);
    assert!(output.status.success() && output.stderr.is_empty());
    assert_eq!(
        serde_json::from_slice::<Value>(&output.stdout).unwrap(),
        json!({"schemaVersion":1,"startupFd":true})
    );
    assert!(
        !fixture.base.join("config").exists(),
        "advertisement opened configuration"
    );
    for alias_stdout in [false, true] {
        let mut command = Command::new(&fixture.executable);
        command
            .env_clear()
            .envs(fixture.environment())
            .current_dir(&fixture.base)
            .args(["--guarded-attach", "--startup-fd", "3"]);
        unsafe {
            command.pre_exec(move || {
                if alias_stdout {
                    if libc::dup2(1, 3) < 0 {
                        return Err(std::io::Error::last_os_error());
                    }
                } else {
                    libc::close(3);
                }
                Ok(())
            });
        }
        let output = command.output().unwrap();
        assert!(!output.status.success() && output.stdout.is_empty());
        assert!(!output
            .stderr
            .windows(PREFIX.len())
            .any(|bytes| bytes == PREFIX));
        assert!(!fixture.base.join("config").exists());
    }
}

#[test]
fn real_guarded_ticket_uses_only_fd3_closes_it_and_claims_original_pty() {
    use std::os::fd::{AsRawFd, FromRawFd};
    use std::os::unix::process::CommandExt;
    let mut fixture = Fixture::new();
    fixture.start("descriptor");
    let (mut master_fd, mut slave_fd) = (-1, -1);
    let size = libc::winsize {
        ws_row: 24,
        ws_col: 80,
        ws_xpixel: 0,
        ws_ypixel: 0,
    };
    assert_eq!(
        unsafe {
            libc::openpty(
                &mut master_fd,
                &mut slave_fd,
                std::ptr::null_mut(),
                std::ptr::null(),
                &size,
            )
        },
        0
    );
    let mut master = unsafe { fs::File::from_raw_fd(master_fd) };
    let slave = unsafe { fs::File::from_raw_fd(slave_fd) };
    let mut descriptors = [-1; 2];
    assert_eq!(unsafe { libc::pipe(descriptors.as_mut_ptr()) }, 0);
    let mut reader = unsafe { fs::File::from_raw_fd(descriptors[0]) };
    let writer = unsafe { fs::File::from_raw_fd(descriptors[1]) };
    // Keep the pre-exec source clear of the stdio/FD3 remapping range.
    let inherited = unsafe { libc::fcntl(writer.as_raw_fd(), libc::F_DUPFD_CLOEXEC, 10) };
    assert!(inherited >= 10);
    let inherited = unsafe { fs::File::from_raw_fd(inherited) };
    drop(writer);
    let source_fd = inherited.as_raw_fd();
    for fd in [reader.as_raw_fd(), master.as_raw_fd(), slave.as_raw_fd()] {
        assert_eq!(
            unsafe { libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC) },
            0
        );
    }
    let mut command = fixture.command("descriptor");
    command
        .args(["--guarded-attach", "--startup-fd", "3"])
        .stdin(slave.try_clone().unwrap())
        .stdout(slave.try_clone().unwrap())
        .stderr(slave.try_clone().unwrap());
    unsafe {
        command.pre_exec(move || {
            if libc::setsid() < 0
                || libc::ioctl(0, libc::TIOCSCTTY, 0) < 0
                || libc::dup2(source_fd, 3) < 0
            {
                return Err(std::io::Error::last_os_error());
            }
            libc::close(source_fd);
            Ok(())
        });
    }
    let child = command.spawn().unwrap();
    fixture.children.push(child);
    drop(inherited);
    drop(slave);
    for fd in [reader.as_raw_fd(), master.as_raw_fd()] {
        let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
        assert!(
            flags >= 0 && unsafe { libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) } == 0
        );
    }
    let deadline = Instant::now() + BOUND;
    let mut frame = Vec::new();
    let mut eof = false;
    while Instant::now() < deadline {
        let mut bytes = [0; 1024];
        match reader.read(&mut bytes) {
            Ok(0) => {
                eof = true;
                break;
            }
            Ok(count) => {
                frame.extend_from_slice(&bytes[..count]);
                assert!(frame.len() <= 1024);
            }
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(5))
            }
            Err(_) => panic!("owned private descriptor read failed"),
        }
    }
    assert!(eof, "ticket descriptor remained open");
    assert!(
        fixture
            .children
            .last_mut()
            .unwrap()
            .try_wait()
            .unwrap()
            .is_none(),
        "owned client exited before TUI"
    );
    assert!(frame.starts_with(PREFIX) && frame.last() == Some(&0x1f));
    let begin = PREFIX.len() + 9;
    let size = usize::from_str_radix(
        std::str::from_utf8(&frame[PREFIX.len()..begin - 1]).unwrap(),
        16,
    )
    .unwrap();
    assert!(size <= 512 && frame.len() == begin + size + 1 && frame[begin - 1] == b':');
    let registration: Value = serde_json::from_slice(&frame[begin..begin + size]).unwrap();
    let owner = claim(&fixture, "descriptor", &registration);
    let binding = prepare(&fixture, "descriptor", &owner, 1, SOURCE);
    let queued = fixture.api(
        "descriptor",
        "lazysh.guard.input",
        input(&binding, 1, Some("owned FD channel")),
    );
    assert!(
        queued.get("error").is_none(),
        "FD claimant could not queue original target"
    );
    wait_bytes(&fixture, "descriptor", b"owned FD channel\r");
    if std::env::var_os("LAZYSH_TEST_HERDR_MANAGED").is_none() {
        let log = fixture.base.join("descriptor.log");
        let offset = fs::metadata(&log).unwrap().len();
        let stale = fixture.api("descriptor", "lazysh.guard.prepare", json!({"boot":owner["boot"],"ownership":owner["ownership"],"preparation":1,"source":SOURCE}));
        assert_eq!(preparation_error_class(&stale), "guard_stale");
        assert_eq!(preparation_stage(&log, offset), "sequence");
    }
    let replay = fixture.api(
        "descriptor",
        "lazysh.guard.claim",
        json!({"boot":registration["boot"],"ticket":registration["ticket"]}),
    );
    assert!(replay.get("error").is_some(), "FD ticket replayed");
    let mut display = Vec::new();
    while Instant::now() < deadline {
        let mut bytes = [0; 4096];
        match master.read(&mut bytes) {
            Ok(0) => break,
            Ok(count) => {
                display.extend_from_slice(&bytes[..count]);
                assert!(display.len() <= 512 * 1024);
            }
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                if !display.is_empty() {
                    break;
                }
                thread::sleep(Duration::from_millis(5));
            }
            Err(_) => break,
        }
    }
    assert!(
        !display.is_empty(),
        "owned TUI never rendered after FD closure"
    );
    assert!(
        !display.windows(PREFIX.len()).any(|bytes| bytes == PREFIX),
        "ticket leaked to PTY"
    );
    for field in ["boot", "ticket"] {
        let secret = registration[field].as_str().unwrap().as_bytes();
        assert!(!display.windows(secret.len()).any(|bytes| bytes == secret));
    }
}

async fn bounded_public_command(command: Command) -> std::process::Output {
    tokio::time::timeout(
        BOUND,
        tokio::process::Command::from(command)
            .kill_on_drop(true)
            .output(),
    )
    .await
    .expect("owned public focus deadline")
    .expect("owned public focus process")
}

/// The fixture's executable on an owned PTY in the fixture directory, with everything it printed.
#[cfg(feature = "lazysh-managed")]
struct OwnedPty {
    child: Box<dyn portable_pty::Child + Send + Sync>,
    master: Box<dyn MasterPty + Send>,
    output: Arc<Mutex<Vec<u8>>>,
    read: thread::JoinHandle<()>,
}

#[cfg(feature = "lazysh-managed")]
impl OwnedPty {
    fn start(fixture: &Fixture, args: &[&str], prepare: impl FnOnce(&mut CommandBuilder)) -> Self {
        let pair = native_pty_system()
            .openpty(PtySize {
                rows: 24,
                cols: 100,
                pixel_width: 0,
                pixel_height: 0,
            })
            .unwrap();
        let mut command = fixture.pty_command();
        prepare(&mut command);
        command.cwd(&fixture.base);
        command.args(args);
        let child = pair.slave.spawn_command(command).unwrap();
        drop(pair.slave);
        let mut reader = pair.master.try_clone_reader().unwrap();
        let output = Arc::new(Mutex::new(Vec::new()));
        let captured = output.clone();
        let read = thread::spawn(move || {
            let mut chunk = [0_u8; 1024];
            while let Ok(count) = reader.read(&mut chunk) {
                if count == 0 {
                    break;
                }
                captured.lock().unwrap().extend_from_slice(&chunk[..count]);
            }
        });
        Self {
            child,
            master: pair.master,
            output,
            read,
        }
    }

    fn exited(&mut self) -> bool {
        self.child.try_wait().unwrap().is_some()
    }

    fn output(&self) -> String {
        String::from_utf8_lossy(&self.output.lock().unwrap()).into_owned()
    }

    /// Kill the process if it still runs and return its exit status with all its output.
    fn stop(mut self) -> (portable_pty::ExitStatus, String) {
        let _ = self.child.kill();
        let status = self.child.wait().unwrap();
        drop(self.master);
        self.read.join().unwrap();
        let output = String::from_utf8_lossy(&self.output.lock().unwrap()).into_owned();
        (status, output)
    }
}

/// Managed remote setup must refuse before offering or attempting an installation.
#[cfg(feature = "lazysh-managed")]
fn managed_remote_probe(compatible: bool) -> (String, bool, bool, bool, bool) {
    use std::os::unix::fs::PermissionsExt as _;
    let fixture = Fixture::new();
    let curl_calls = fixture.record_curl_calls();
    for (_, path) in fixture.environment() {
        fs::create_dir_all(path).unwrap();
    }
    let bin = fixture.base.join("bin");
    let ssh = bin.join("ssh");
    let remote_writes = fixture.base.join("remote-writes");
    let server_probe = fixture.base.join("server-probe");
    fs::write(&ssh, format!(r#"#!/bin/sh
payload=$(cat)
case "$payload" in *'mkdir -p "$dir"'*) printf attempted > '{}';; esac
printf '\nherdr-remote-output-ready:1\n'
case "$payload" in
  *'uname -s'*) printf 'Linux\nx86_64\n';;
  *'status client --json'*) if [ "$MOCK_COMPATIBLE" = 1 ]; then printf '{{"endpoint_protocol_generation":1}}\n'; fi;;
  *'status server --json'*) if [ "$MOCK_COMPATIBLE" = 1 ]; then printf reached > '{}'; exit 1; fi;;
esac
"#,remote_writes.display(),server_probe.display())).unwrap();
    fs::set_permissions(&ssh, fs::Permissions::from_mode(0o755)).unwrap();
    let scp_calls = fixture.record_scp_calls();
    let mut pty = OwnedPty::start(&fixture, &["--remote", "owned.example"], |command| {
        command.env("MOCK_COMPATIBLE", if compatible { "1" } else { "0" });
    });
    let deadline = Instant::now() + Duration::from_secs(10);
    while !pty.exited()
        && !pty.output().to_ascii_lowercase().contains("[y/n]")
        && Instant::now() < deadline
    {
        thread::sleep(Duration::from_millis(20));
    }
    let (status, output) = pty.stop();
    assert!(!status.success());
    (
        output,
        curl_calls.exists(),
        scp_calls.exists(),
        remote_writes.exists(),
        server_probe.exists(),
    )
}

#[cfg(feature = "lazysh-managed")]
#[test]
fn managed_remote_setup_refuses_before_prompt_or_download() {
    let (output, curl, scp, remote_write, _) = managed_remote_probe(false);
    assert!(
        !output.to_ascii_lowercase().contains("[y/n]"),
        "unexpected remote installation prompt: {output}"
    );
    assert!(
        output.contains("cannot install or upgrade a remote Herdr"),
        "{output}"
    );
    assert!(!curl && !scp && !remote_write);
}

#[cfg(feature = "lazysh-managed")]
#[test]
fn managed_remote_setup_keeps_the_compatible_remote_path() {
    let (output, curl, scp, remote_write, server_probe) = managed_remote_probe(true);
    assert!(
        server_probe,
        "compatible remote did not reach its server status probe: {output}"
    );
    assert!(
        !output.contains("cannot install or upgrade a remote Herdr"),
        "{output}"
    );
    assert!(!curl && !scp && !remote_write);
}

/// A private OpenSSH server for the current user on loopback whose logins get their own HOME,
/// XDG roots and a PATH that holds one real stock Herdr, so a remote never touches the user's
/// own. `ssh_config` is the client side (alias `owned-remote`, pinned host key, no other keys).
#[cfg(feature = "lazysh-managed")]
struct OwnedRemote {
    sshd: Child,
    home: PathBuf,
    ssh_config: PathBuf,
    stock: PathBuf,
}

#[cfg(feature = "lazysh-managed")]
impl OwnedRemote {
    fn start(fixture: &Fixture, stock: &std::path::Path) -> Self {
        let dir = fixture.base.join("sshd");
        let home = fixture.base.join("remote-home");
        let bin = fixture.base.join("remote-bin");
        for path in [&dir, &home, &bin] {
            fs::create_dir_all(path).unwrap();
        }
        std::os::unix::fs::symlink(stock, bin.join("herdr")).unwrap();
        let keygen = |name: &str| {
            let done = Command::new("ssh-keygen")
                .args(["-q", "-t", "ed25519", "-N", "", "-f"])
                .arg(dir.join(name))
                .status()
                .expect("ssh-keygen");
            assert!(done.success());
        };
        keygen("host");
        keygen("user");
        let port = std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let environment = [
            ("HOME", home.display().to_string()),
            ("PATH", format!("{}:/usr/bin:/bin", bin.display())),
            ("XDG_CONFIG_HOME", home.join("config").display().to_string()),
            ("XDG_STATE_HOME", home.join("state").display().to_string()),
            ("XDG_CACHE_HOME", home.join("cache").display().to_string()),
            ("XDG_RUNTIME_DIR", home.join("run").display().to_string()),
            ("HERDR_DISABLE_SOUND", "1".to_owned()),
        ];
        let prefix: String = environment
            .iter()
            .map(|(name, value)| format!("environment=\"{name}={value}\","))
            .collect();
        let public = fs::read_to_string(dir.join("user.pub")).unwrap();
        fs::write(dir.join("authorized"), format!("{prefix}no-pty {public}")).unwrap();
        fs::write(
            dir.join("sshd_config"),
            format!(
                "ListenAddress 127.0.0.1\nPort {port}\nHostKey {}\nPidFile {}\nAuthorizedKeysFile {}\nPasswordAuthentication no\nKbdInteractiveAuthentication no\nUsePAM no\nStrictModes no\nPermitUserEnvironment yes\n",
                dir.join("host").display(),
                dir.join("pid").display(),
                dir.join("authorized").display()
            ),
        )
        .unwrap();
        let host = fs::read_to_string(dir.join("host.pub")).unwrap();
        let known_hosts = dir.join("known_hosts");
        let key = host
            .split_whitespace()
            .take(2)
            .collect::<Vec<_>>()
            .join(" ");
        fs::write(&known_hosts, format!("[127.0.0.1]:{port} {key}\n")).unwrap();
        let ssh_config = dir.join("ssh_config");
        fs::write(
            &ssh_config,
            format!(
                "Host owned-remote\n  HostName 127.0.0.1\n  Port {port}\n  IdentityFile {}\n  IdentitiesOnly yes\n  UserKnownHostsFile {}\n",
                dir.join("user").display(),
                known_hosts.display()
            ),
        )
        .unwrap();
        // sshd refuses to start from a relative path.
        let program = ["/usr/sbin/sshd", "/usr/bin/sshd"]
            .into_iter()
            .find(|path| std::path::Path::new(path).is_file())
            .expect("OpenSSH sshd");
        let sshd = Command::new(program)
            .args(["-D", "-f"])
            .arg(dir.join("sshd_config"))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(fs::File::create(dir.join("sshd.log")).unwrap())
            .spawn()
            .expect("OpenSSH sshd");
        let remote = Self {
            sshd,
            home,
            ssh_config,
            stock: stock.to_owned(),
        };
        let deadline = Instant::now() + BOUND * 2;
        while std::net::TcpStream::connect((std::net::Ipv4Addr::LOCALHOST, port)).is_err() {
            assert!(Instant::now() < deadline, "owned sshd did not listen");
            thread::sleep(Duration::from_millis(50));
        }
        remote
    }

    /// A `ssh` first on PATH that reads only this server's client configuration, never the
    /// user's own `~/.ssh`.
    fn client_on_path(&self, fixture: &Fixture) {
        use std::os::unix::fs::PermissionsExt as _;
        let ssh = fixture.base.join("bin/ssh");
        fs::write(
            &ssh,
            format!(
                "#!/bin/sh\nexec /usr/bin/ssh -F '{}' \"$@\"\n",
                self.ssh_config.display()
            ),
        )
        .unwrap();
        fs::set_permissions(&ssh, fs::Permissions::from_mode(0o755)).unwrap();
    }

    /// The remote stock Herdr, run with the same roots a login on this server gets.
    fn stock(&self, arguments: &[&str]) -> std::process::Output {
        let mut command = Command::new(&self.stock);
        command
            .env_clear()
            .env("HOME", &self.home)
            .env("PATH", "/usr/bin:/bin");
        for (name, child) in [
            ("XDG_CONFIG_HOME", "config"),
            ("XDG_STATE_HOME", "state"),
            ("XDG_CACHE_HOME", "cache"),
            ("XDG_RUNTIME_DIR", "run"),
        ] {
            command.env(name, self.home.join(child));
        }
        command.args(arguments).output().unwrap()
    }
}

#[cfg(feature = "lazysh-managed")]
impl Drop for OwnedRemote {
    fn drop(&mut self) {
        let _ = self.stock(&["--session", "owned", "server", "stop"]);
        let _ = self.sshd.kill();
        let _ = self.sshd.wait();
    }
}

/// The managed client reaches a real compatible stock Herdr over real OpenSSH: no install
/// prompt, no download, no copy and nothing written to the remote's install location, and the
/// remote server it starts is the stock one already there.
#[cfg(feature = "lazysh-managed")]
#[test]
#[ignore = "requires explicit unchanged stock Herdr and OpenSSH"]
fn managed_client_attaches_to_a_real_compatible_remote_over_openssh_without_installing() {
    let stock = PathBuf::from(
        std::env::var_os("LAZYSH_TEST_HERDR_STOCK").expect("explicit unchanged stock binary"),
    );
    assert!(stock.is_absolute() && stock.is_file());
    let fixture = Fixture::new();
    let curl_calls = fixture.record_curl_calls();
    let remote = OwnedRemote::start(&fixture, &stock);
    for (_, path) in fixture.environment() {
        fs::create_dir_all(path).unwrap();
    }
    remote.client_on_path(&fixture);
    let scp_calls = fixture.record_scp_calls();
    fs::write(
        fixture.base.join("config.toml"),
        "onboarding = false\n[update]\nversion_check = false\nmanifest_check = false\n[remote]\nmanage_ssh_config = false\n",
    )
    .unwrap();
    let mut pty = OwnedPty::start(
        &fixture,
        &["--session", "owned", "--remote", "owned-remote"],
        |_| {},
    );
    let deadline = Instant::now() + Duration::from_secs(30);
    let attached = loop {
        let status = remote.stock(&["--session", "owned", "status", "server", "--json"]);
        let running = String::from_utf8_lossy(&status.stdout).contains("\"running\":true");
        if running || pty.exited() || Instant::now() >= deadline {
            break running;
        }
        thread::sleep(Duration::from_millis(100));
    };
    let (_, output) = pty.stop();
    assert!(attached, "the remote stock server did not start: {output}");
    let lowered = output.to_ascii_lowercase();
    assert!(
        !lowered.contains("[y/n]") && !lowered.contains("cannot install"),
        "{output}"
    );
    assert!(!curl_calls.exists() && !scp_calls.exists());
    assert!(
        !remote.home.join(".local").exists(),
        "the remote install location was written"
    );
}
