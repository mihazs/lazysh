//! Owned local SSH acceptance of the managed Herdr install and removal: a real host shell, real SFTP and the real host
//! script. The publisher fixture is cfg(test), never a production URL. The executable is a tiny static ELF, so only
//! Linux runs it; the host script's macOS branch is simulated by `tests/herdr-managed-install.test.ts`.
use super::*;
use sha2::{Digest, Sha256};
use std::{
    io::{Read, Write},
    os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
    process::{Command, Stdio},
};
use tauri::Manager;

/// A static executable for the given CPU that exits with `code` whatever it is given, so `--version` is a real self
/// test. It is not a Herdr: the install pins and checks bytes, it does not interpret them.
fn elf(code: u8, arm: bool) -> Vec<u8> {
    let program: Vec<u8> = if arm {
        vec![
            code << 5,
            0x00,
            0x80,
            0xd2,
            0xa8,
            0x0b,
            0x80,
            0xd2,
            0x01,
            0x00,
            0x00,
            0xd4,
        ]
    } else {
        vec![0xbf, code, 0, 0, 0, 0xb8, 0x3c, 0, 0, 0, 0x0f, 0x05]
    };
    let size = 120 + program.len();
    let mut file = vec![0u8; size];
    file[..7].copy_from_slice(&[0x7f, b'E', b'L', b'F', 2, 1, 1]);
    let put = |file: &mut Vec<u8>, at: usize, value: u64, width: usize| {
        file[at..at + width].copy_from_slice(&value.to_le_bytes()[..width])
    };
    put(&mut file, 16, 2, 2);
    put(&mut file, 18, if arm { 0xb7 } else { 0x3e }, 2);
    put(&mut file, 20, 1, 4);
    put(&mut file, 24, 0x400078, 8);
    put(&mut file, 32, 64, 8);
    put(&mut file, 52, 64, 2);
    put(&mut file, 54, 56, 2);
    put(&mut file, 56, 1, 2);
    put(&mut file, 64, 1, 4);
    put(&mut file, 68, 5, 4);
    put(&mut file, 80, 0x400000, 8);
    put(&mut file, 88, 0x400000, 8);
    put(&mut file, 96, size as u64, 8);
    put(&mut file, 104, size as u64, 8);
    put(&mut file, 112, 0x1000, 8);
    file[120..].copy_from_slice(&program);
    file
}
/// What a host that already runs Herdr keeps and no managed action may change.
struct LiveServer {
    client: PathBuf,
    home: PathBuf,
    config_dir: PathBuf,
    socket: PathBuf,
    process: Option<owned_sshd::Process>,
    socket_id: (u64, u64),
    pane: String,
    config: Vec<u8>,
    saved: Vec<u8>,
}
impl LiveServer {
    fn command(&self) -> Command {
        let mut command = Command::new(&self.client);
        command
            .env_clear()
            .env("HOME", &self.home)
            .env("PATH", "/usr/bin:/bin")
            .env("SHELL", "/bin/sh")
            .env("HERDR_SOCKET_PATH", &self.socket)
            .current_dir(&self.home);
        command
    }
    fn run(&self, args: &[&str]) -> Vec<u8> {
        let output = self.command().args(args).output().unwrap();
        assert!(
            output.status.success(),
            "owned Herdr {args:?} failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        output.stdout
    }
    fn spawn(executable: &Path, home: &Path, socket: &Path) -> owned_sshd::Process {
        owned_sshd::Process(
            Command::new(executable)
                .env_clear()
                .env("HOME", home)
                .env("PATH", "/usr/bin:/bin")
                .env("SHELL", "/bin/sh")
                .env("HERDR_SOCKET_PATH", socket)
                .current_dir(home)
                .arg("server")
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .unwrap(),
        )
    }
    fn wait_ready(&self) {
        for _ in 0..200 {
            if self.socket.exists()
                && self
                    .command()
                    .args(["api", "snapshot"])
                    .output()
                    .is_ok_and(|out| out.status.success())
            {
                return;
            }
            std::thread::sleep(Duration::from_millis(25));
        }
        panic!("owned Herdr server did not become ready");
    }
    fn start(executable: &Path, home: PathBuf, socket: PathBuf, namespace: &str) -> Self {
        let config_dir = home.join(".config").join(namespace);
        fs::create_dir_all(&config_dir).unwrap();
        let config = b"[update]\nversion_check = false\nmanifest_check = false\n".to_vec();
        fs::write(config_dir.join("config.toml"), &config).unwrap();
        let client = home.join(format!("{namespace}-client-herdr"));
        fs::copy(executable, &client).unwrap();
        let process = Self::spawn(executable, &home, &socket);
        let mut owned = Self {
            client,
            home,
            config_dir,
            socket,
            process: Some(process),
            socket_id: (0, 0),
            pane: String::new(),
            config,
            saved: Vec::new(),
        };
        owned.wait_ready();
        owned.run(&[
            "workspace",
            "create",
            "--label",
            "owned",
            "--cwd",
            owned.home.to_str().unwrap(),
        ]);
        owned.run(&["server", "stop"]);
        owned.process.as_mut().unwrap().0.wait().unwrap();
        drop(owned.process.take());
        let path = owned.config_dir.join("session.json");
        owned.saved = fs::read(&path).unwrap();
        assert!(!owned.saved.is_empty(), "owned Herdr session must be saved");
        owned.process = Some(Self::spawn(executable, &owned.home, &owned.socket));
        owned.wait_ready();
        let metadata = fs::symlink_metadata(&owned.socket).expect("owned Herdr socket must appear");
        owned.socket_id = (metadata.dev(), metadata.ino());
        let snapshot: serde_json::Value =
            serde_json::from_slice(&owned.run(&["api", "snapshot"])).unwrap();
        owned.pane = snapshot["result"]["snapshot"]["panes"][0]["pane_id"]
            .as_str()
            .unwrap()
            .to_owned();
        owned
    }
    fn assert_untouched(&mut self) {
        assert!(
            self.process
                .as_mut()
                .unwrap()
                .0
                .try_wait()
                .unwrap()
                .is_none(),
            "owned server exited"
        );
        let metadata = fs::symlink_metadata(&self.socket).unwrap();
        assert_eq!((metadata.dev(), metadata.ino()), self.socket_id);
        assert_eq!(
            fs::read(self.config_dir.join("config.toml")).unwrap(),
            self.config
        );
        assert_eq!(
            fs::read(self.config_dir.join("session.json")).unwrap(),
            self.saved
        );
        let snapshot: serde_json::Value =
            serde_json::from_slice(&self.run(&["api", "snapshot"])).unwrap();
        assert!(snapshot["result"]["snapshot"]["panes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|pane| pane["pane_id"] == self.pane));
    }
}
impl Drop for LiveServer {
    fn drop(&mut self) {
        if let Ok(mut stop) = self
            .command()
            .args(["server", "stop"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
        {
            for _ in 0..80 {
                if stop.try_wait().ok().flatten().is_some() {
                    return;
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            let _ = stop.kill();
            let _ = stop.wait();
        }
    }
}

struct Stock {
    files: Vec<(std::path::PathBuf, Vec<u8>)>,
    server: owned_sshd::Process,
    live: Vec<LiveServer>,
    stock_binary: Option<(PathBuf, [u8; 32])>,
}
fn file_hash(path: &Path) -> [u8; 32] {
    let mut file = fs::File::open(path).unwrap();
    let mut hash = Sha256::new();
    let mut buffer = [0; 64 * 1024];
    loop {
        let n = file.read(&mut buffer).unwrap();
        if n == 0 {
            break;
        }
        hash.update(&buffer[..n]);
    }
    hash.finalize().into()
}
impl Stock {
    fn seed(directory: &Path) -> Self {
        let mut files = Vec::new();
        for (path, text) in [
            ("bin/herdr", "#!/bin/sh\nprintf 'stock herdr\\n'\n"),
            (".config/herdr/config.toml", "default = \"stock\"\n"),
            (
                ".local/state/herdr/session.json",
                "{\"sessions\":[\"stock\"]}",
            ),
            (
                ".local/state/lazysh-herdr/session.json",
                "{\"sessions\":[\"managed\"]}",
            ),
            (
                "data/lazysh/companion/lazysh-agent",
                "companion that must stay",
            ),
        ] {
            let path = directory.join(path);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, text).unwrap();
            files.push((path, text.as_bytes().to_vec()));
        }
        let server = owned_sshd::Process(
            std::process::Command::new("sleep")
                .arg("600")
                .spawn()
                .unwrap(),
        );
        Self {
            files,
            server,
            live: Vec::new(),
            stock_binary: None,
        }
    }
    /// Every kept file is byte for byte what it was and the stock server is the same running process.
    fn assert_untouched(&mut self) {
        for (path, bytes) in &self.files {
            assert_eq!(&fs::read(path).unwrap(), bytes, "{}", path.display());
        }
        assert!(self.server.0.try_wait().unwrap().is_none());
        if let Some((path, expected)) = &self.stock_binary {
            assert_eq!(&file_hash(path), expected);
        }
        for server in &mut self.live {
            server.assert_untouched();
        }
    }
}
/// Staging directories an install left in the host's home.
fn leftovers(directory: &Path) -> Vec<String> {
    fs::read_dir(directory)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .filter(|name| name.starts_with(".lazysh-install-"))
        .collect()
}
async fn host_script(
    session: &Session,
    lease: &AccessLease,
    arguments: &[&str],
    shim: Option<&Path>,
    cancel: bool,
) -> (u32, serde_json::Value) {
    let script = include_str!("../../companion/install/managed_herdr.sh");
    let args = arguments
        .iter()
        .map(|value| crate::ssh::quote(value))
        .collect::<Vec<_>>()
        .join(" ");
    let path = shim
        .map(|p| format!("PATH={}:\"$PATH\" ", crate::ssh::quote(p.to_str().unwrap())))
        .unwrap_or_default();
    let timeout = if cancel {
        "timeout --preserve-status --kill-after=5s 15s "
    } else {
        ""
    };
    let command = format!(
        "{path}{timeout}sh -c {} lazysh-managed-herdr {args}",
        crate::ssh::quote(script)
    );
    let output = crate::ssh::exec_status(
        session,
        command,
        lease,
        Duration::from_secs(90),
        16384,
        None,
        &mut |_| {},
    )
    .await
    .unwrap();
    (
        output.status.unwrap(),
        serde_json::from_slice(&output.stdout).unwrap(),
    )
}
/// Installs `file` once the previous operation has settled and returns the failure kind it was refused with.
async fn refusal(
    session: &Arc<Session>,
    lease: &AccessLease,
    directory: &Path,
    file: Vec<u8>,
) -> String {
    super::companion_fixture::settled(session).await;
    let path = directory.join("refused");
    fs::write(&path, file).unwrap();
    crate::companion::Owned::new(&path, env!("CARGO_PKG_VERSION"))
        .install(
            session.clone(),
            lease,
            crate::companion::install::Route::Herdr,
        )
        .await
        .unwrap_err()
        .kind()
        .to_owned()
}
/// What decides whether the host has a Herdr, for a failed assertion: the PATH the host session gets, the
/// owner, mode and links of every directory from the stock file up, and the umask this test runs under.
fn host_state(directory: &Path) -> String {
    use std::os::unix::fs::MetadataExt;
    let mut rows = vec![format!("test umask {:03o}", umask())];
    for path in [
        directory.join("bin/herdr"),
        directory.join(".local/bin/herdr"),
    ]
    .iter()
    .flat_map(|file| file.ancestors().collect::<Vec<_>>())
    .filter(|path| path.starts_with("/") && path.parent().is_some())
    {
        rows.push(match fs::symlink_metadata(path) {
            Ok(meta) => format!(
                "{} uid={} mode={:o} links={}",
                path.display(),
                meta.uid(),
                meta.mode() & 0o7777,
                meta.nlink()
            ),
            Err(error) => format!("{} {error}", path.display()),
        });
    }
    rows.push(format!("test uid {}", unsafe { libc::geteuid() }));
    rows.join("; ")
}
fn umask() -> u32 {
    // SAFETY: umask only reads and restores the process-wide mask.
    unsafe {
        let mask = libc::umask(0o022);
        libc::umask(mask);
        mask as u32
    }
}
pub(super) async fn verify(
    app: &tauri::App<tauri::test::MockRuntime>,
    id: &str,
    directory: &Path,
    live: bool,
) {
    use crate::companion::{install, Owned};
    let session = app.state::<AppState>().session(id).await.unwrap();
    let lease = access_lease();
    let version = env!("CARGO_PKG_VERSION");
    let arm = cfg!(target_arch = "aarch64");
    let managed = directory.join("data/lazysh/herdr");
    let binary = managed.join("herdr");
    let mut stock = Stock::seed(directory);
    let candidate = directory.join("candidate");
    let managed_binary = if live {
        let stock_binary = PathBuf::from(
            std::env::var_os("LAZYSH_TEST_HERDR_STOCK").expect("owned stock Herdr binary required"),
        );
        let managed_binary = PathBuf::from(
            std::env::var_os("LAZYSH_TEST_HERDR").expect("owned managed Herdr binary required"),
        );
        assert!(stock_binary.is_absolute() && managed_binary.is_absolute());
        let copy = directory.join("stock-bin/herdr");
        fs::create_dir_all(copy.parent().unwrap()).unwrap();
        fs::copy(&stock_binary, &copy).unwrap();
        stock.stock_binary = Some((copy.clone(), file_hash(&copy)));
        stock.live.push(LiveServer::start(
            &copy,
            directory.to_path_buf(),
            directory.join("stock.sock"),
            "herdr-dev",
        ));
        fs::copy(&managed_binary, &candidate).unwrap();
        Some(managed_binary)
    } else {
        fs::write(&candidate, elf(0, arm)).unwrap();
        None
    };
    let owned = Owned::new(&candidate, version);

    // A preview checks release metadata and the connected host without writing the managed binary.
    if !live {
        super::companion_fixture::settled(&session).await;
        let offered = owned.offer(session.clone(), &lease).await.unwrap();
        assert!(
            offered,
            "nothing executable named herdr is on the host: {}",
            host_state(directory)
        );
        assert!(!binary.exists());
        assert_eq!(owned.downloads(), 0);
        let stock_on_path = directory.join(".local/bin/herdr");
        fs::create_dir_all(stock_on_path.parent().unwrap()).unwrap();
        fs::copy(&candidate, &stock_on_path).unwrap();
        fs::set_permissions(&stock_on_path, fs::Permissions::from_mode(0o700)).unwrap();
        super::companion_fixture::settled(&session).await;
        let offered = owned.offer(session.clone(), &lease).await.unwrap();
        assert!(
            !offered,
            "an owned ~/.local/bin/herdr must count as Herdr: {}",
            host_state(directory)
        );
        super::companion_fixture::settled(&session).await;
        let state = app.state::<AppState>();
        let error = owned
            .setup_managed_herdr(&state, session.clone(), &lease)
            .await
            .unwrap_err();
        assert_eq!(error.kind(), "herdr_setup_target_changed");
        assert_eq!(owned.downloads(), 0);
        assert!(!binary.exists());
        assert!(state
            .host(&session.handle.origin().unwrap().id)
            .unwrap()
            .default_multiplexer
            .is_none());
        fs::remove_file(stock_on_path).unwrap();
    }
    // A host with nothing installed: the verified file is uploaded, checked on the host and published by one rename.
    super::companion_fixture::settled(&session).await;
    let first = if live {
        serde_json::to_value(
            owned
                .install(session.clone(), &lease, install::Route::Herdr)
                .await
                .unwrap(),
        )
        .unwrap()
    } else {
        let state = app.state::<AppState>();
        let origin = session.handle.origin().unwrap();
        assert!(state
            .host(&origin.id)
            .unwrap()
            .default_multiplexer
            .is_none());
        let result = serde_json::to_value(
            owned
                .setup_managed_herdr(&state, session.clone(), &lease)
                .await
                .unwrap(),
        )
        .unwrap();
        assert_eq!(result["selected"], true);
        assert_eq!(
            serde_json::to_value(state.host(&origin.id).unwrap().default_multiplexer).unwrap(),
            serde_json::json!({"kind":"herdr","name":"main","backend":"managed"})
        );
        result["install"].clone()
    };
    assert_eq!(
        (first["status"].as_str(), first["cleanup"].as_str()),
        (Some("installed"), Some("complete"))
    );
    assert_eq!(first["path"], binary.to_str().unwrap());
    assert_eq!(fs::read(&binary).unwrap(), fs::read(&candidate).unwrap());
    super::companion_fixture::settled(&session).await;
    assert!(!owned.offer(session.clone(), &lease).await.unwrap());
    let lookup = || {
        crate::herdr_path::managed_with_path(
            "command -v herdr",
            crate::herdr_path::MANAGED_UNAVAILABLE,
        )
    };
    let resolved = crate::ssh::exec_bounded(
        &session,
        lookup(),
        &lease,
        Duration::from_secs(5),
        8192,
        None,
    )
    .await
    .expect("the installed managed Herdr must be available to native commands");
    assert_eq!(resolved.trim(), binary.to_str().unwrap());
    assert_eq!(
        fs::metadata(&binary).unwrap().permissions().mode() & 0o777,
        0o700
    );
    assert_eq!(
        fs::metadata(&managed).unwrap().permissions().mode() & 0o777,
        0o700
    );
    assert!(leftovers(directory).is_empty(), "staging is cleaned up");
    assert!(
        fs::read_dir(&managed)
            .unwrap()
            .all(|entry| entry.unwrap().file_name() == "herdr"),
        "nothing but the managed binary is left in its directory"
    );
    assert_eq!(
        owned.downloads(),
        1,
        "this device downloads and uploads; the host never does"
    );
    if live {
        stock.live.push(LiveServer::start(
            &binary,
            directory.to_path_buf(),
            directory.join("managed.sock"),
            "lazysh-herdr",
        ));
    }
    stock.assert_untouched();

    if live {
        let managed_hash = file_hash(&binary);
        let stage_dir = directory.join(".lazysh-install-live-refusals");
        fs::create_dir(&stage_dir).unwrap();
        fs::set_permissions(&stage_dir, fs::Permissions::from_mode(0o700)).unwrap();
        let staged = stage_dir.join("lazysh-herdr");
        let bytes = elf(0, arm);
        fs::write(&staged, &bytes).unwrap();
        fs::set_permissions(&staged, fs::Permissions::from_mode(0o600)).unwrap();
        let hash = format!("{:x}", Sha256::digest(&bytes));
        let size = bytes.len().to_string();
        let target = if arm {
            "linux-herdr-arm64"
        } else {
            "linux-herdr-x64"
        };
        let dest = managed.to_str().unwrap();
        let staged = staged.to_str().unwrap();
        let wrong = "0".repeat(64);
        let (status, reply) = host_script(
            &session,
            &lease,
            &["inspect", dest, target, &wrong, &size, staged],
            None,
            false,
        )
        .await;
        assert_eq!(
            (status, reply["error"]["kind"].as_str()),
            (5, Some("stagedMismatch"))
        );
        assert_eq!(file_hash(&binary), managed_hash);
        stock.assert_untouched();

        if std::env::var_os("LAZYSH_TEST_HERDR_FOREIGN_OWNER").is_some() {
            let original = fs::metadata(&binary).unwrap();
            let change_owner = |owner: &str| {
                assert!(Command::new("/usr/bin/unshare")
                    .args([
                        "--user",
                        "--map-auto",
                        "--map-root-user",
                        "/usr/bin/chown",
                        owner
                    ])
                    .arg(&binary)
                    .status()
                    .unwrap()
                    .success());
            };
            change_owner("1:1");
            assert_ne!(fs::metadata(&binary).unwrap().uid(), original.uid());
            let (status, reply) = host_script(
                &session,
                &lease,
                &["inspect", dest, target, &hash, &size, staged],
                None,
                false,
            )
            .await;
            change_owner("0:0");
            let restored = fs::metadata(&binary).unwrap();
            assert_eq!(
                (restored.uid(), restored.gid()),
                (original.uid(), original.gid())
            );
            assert_eq!(
                (status, reply["error"]["kind"].as_str()),
                (4, Some("unsafeLocation"))
            );
            assert_eq!(file_hash(&binary), managed_hash);
            stock.assert_untouched();
            println!("Owned live servers survived foreign-owner refusal");
        }

        let (status, reply) = host_script(
            &session,
            &lease,
            &["inspect", dest, target, &hash, &size, staged],
            None,
            false,
        )
        .await;
        assert_eq!(status, 0);
        let plan = reply["plan"].as_str().unwrap();
        let saved_binary = managed.join("original-live-binary");
        fs::rename(&binary, &saved_binary).unwrap();
        let (status, reply) = host_script(
            &session,
            &lease,
            &["install", dest, target, &hash, &size, staged, plan],
            None,
            false,
        )
        .await;
        let published = binary.exists();
        fs::rename(&saved_binary, &binary).unwrap();
        assert_eq!(
            (status, reply["error"]["kind"].as_str()),
            (7, Some("stalePlan"))
        );
        assert!(!published, "a stale plan must not publish a replacement");
        assert!(leftovers(directory)
            .iter()
            .all(|name| name == ".lazysh-install-live-refusals"));
        assert_eq!(file_hash(&binary), managed_hash);
        stock.assert_untouched();

        let (status, reply) = host_script(
            &session,
            &lease,
            &[
                "inspect",
                directory.join("stock-bin").to_str().unwrap(),
                target,
                &hash,
                &size,
                staged,
            ],
            None,
            false,
        )
        .await;
        assert_eq!(
            (status, reply["error"]["kind"].as_str()),
            (2, Some("usage"))
        );
        stock.assert_untouched();

        let shim = stage_dir.join("shim");
        fs::create_dir(&shim).unwrap();
        for (tool, marker_name, action, cancel) in [
            ("mv", "publication-attempted", "exit 1", false),
            ("env", "self-test-started", "exec /usr/bin/sleep 30", true),
        ] {
            let marker = stage_dir.join(marker_name);
            let executable = shim.join(tool);
            let mut file = fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o700)
                .open(&executable)
                .unwrap();
            writeln!(
                file,
                "#!/bin/sh\n: > {}\n{action}",
                crate::ssh::quote(marker.to_str().unwrap())
            )
            .unwrap();
            drop(file);
            let (status, reply) = host_script(
                &session,
                &lease,
                &["install", dest, target, &hash, &size, staged, plan],
                Some(&shim),
                cancel,
            )
            .await;
            if cancel {
                assert_eq!((status, reply["exitCode"].as_u64()), (143, Some(143)));
            } else {
                assert_eq!(
                    (status, reply["error"]["kind"].as_str()),
                    (11, Some("installedMismatch"))
                );
            }
            assert!(
                marker.exists(),
                "the injected {tool} step must have been reached"
            );
            assert_eq!(file_hash(&binary), managed_hash);
            assert!(fs::read_dir(&managed).unwrap().all(|entry| !entry
                .unwrap()
                .file_name()
                .to_string_lossy()
                .starts_with('.')));
            stock.assert_untouched();
            fs::remove_file(executable).unwrap();
        }
        fs::remove_dir_all(stage_dir).unwrap();
    }

    // The same file again changes nothing.
    super::companion_fixture::settled(&session).await;
    let written = fs::metadata(&binary).unwrap().modified().unwrap();
    let second = serde_json::to_value(
        owned
            .install(session.clone(), &lease, install::Route::Herdr)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(second["status"], "reused");
    assert_eq!(fs::metadata(&binary).unwrap().modified().unwrap(), written);
    stock.assert_untouched();

    // One install or removal at a time on a connection.
    super::companion_fixture::settled(&session).await;
    let busy = session
        .bindings
        .companion_install
        .clone()
        .try_acquire_owned()
        .unwrap();
    let refused = owned
        .install(session.clone(), &lease, install::Route::Herdr)
        .await
        .unwrap_err();
    assert_eq!(refused.kind(), "companion_install_busy");
    assert_eq!(
        install::remove_herdr(session.clone(), &lease)
            .await
            .unwrap_err()
            .kind(),
        "companion_install_busy"
    );
    drop(busy);
    stock.assert_untouched();

    // An executable for another CPU is refused on the host and nothing is published or left behind.
    super::companion_fixture::settled(&session).await;
    fs::remove_file(&binary).unwrap();
    let kind = refusal(&session, &lease, directory, elf(0, !arm)).await;
    assert_eq!(kind, "herdr_architecture_mismatch");
    assert!(!binary.exists());
    assert!(leftovers(directory).is_empty());
    stock.assert_untouched();
    // An executable that does not run on this host is never published either.
    assert_eq!(
        refusal(&session, &lease, directory, elf(1, arm)).await,
        "herdr_self_test_failed"
    );
    assert!(!binary.exists());
    assert!(fs::read_dir(&managed).unwrap().next().is_none());
    stock.assert_untouched();

    // A destination that is a link to the stock executable is refused, and the stock executable is never written.
    super::companion_fixture::settled(&session).await;
    let stock_binary = directory.join(if live { "stock-bin/herdr" } else { "bin/herdr" });
    std::os::unix::fs::symlink(stock_binary, &binary).unwrap();
    let unsafe_lookup = crate::ssh::exec_bounded(
        &session,
        lookup(),
        &lease,
        Duration::from_secs(5),
        8192,
        None,
    )
    .await
    .unwrap_err();
    assert_eq!(unsafe_lookup.kind(), "remote_command_failed");
    stock.assert_untouched();
    assert_eq!(
        refusal(&session, &lease, directory, elf(0, arm)).await,
        "herdr_unsafe_location"
    );
    super::companion_fixture::settled(&session).await;
    assert_eq!(
        install::remove_herdr(session.clone(), &lease)
            .await
            .unwrap_err()
            .kind(),
        "herdr_unsafe_location"
    );
    assert!(fs::symlink_metadata(&binary)
        .unwrap()
        .file_type()
        .is_symlink());
    fs::remove_file(&binary).unwrap();
    stock.assert_untouched();

    // Removal deletes only the managed binary, then finds nothing to delete.
    super::companion_fixture::settled(&session).await;
    if let Some(source) = managed_binary {
        fs::copy(source, &candidate).unwrap();
    } else {
        fs::write(&candidate, elf(0, arm)).unwrap();
    }
    Owned::new(&candidate, version)
        .install(session.clone(), &lease, install::Route::Herdr)
        .await
        .unwrap();
    fs::write(managed.join("kept"), b"not the managed binary").unwrap();
    super::companion_fixture::settled(&session).await;
    let removed = serde_json::to_value(
        install::remove_herdr(session.clone(), &lease)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(removed["status"], "removed");
    assert_eq!(removed["path"], binary.to_str().unwrap());
    assert!(!binary.exists());
    assert!(
        crate::ssh::exec_bounded(
            &session,
            lookup(),
            &lease,
            Duration::from_secs(5),
            8192,
            None,
        )
        .await
        .is_err(),
        "managed resolution must refuse an absent executable"
    );
    assert_eq!(
        fs::read(managed.join("kept")).unwrap(),
        b"not the managed binary"
    );
    super::companion_fixture::settled(&session).await;
    let again = serde_json::to_value(
        install::remove_herdr(session.clone(), &lease)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(again["status"], "absent");
    stock.assert_untouched();
    assert!(leftovers(directory).is_empty());
}
