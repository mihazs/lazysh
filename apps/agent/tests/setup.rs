//! Real-process contract of `setup` and `uninstall`, in a temporary home: what is written, what a second run
//! changes, what repair touches and what removal restores. No source text is asserted.
#![cfg(target_os = "linux")]
#[path = "support/binary.rs"]
mod binary;
use serde_json::Value;
use std::{
    fs,
    os::unix::fs::{symlink, PermissionsExt},
    path::{Path, PathBuf},
    process::{Command, Output},
    time::{Duration, Instant},
};

struct Host {
    _guard: tempfile::TempDir,
    home: PathBuf,
    binary: PathBuf,
}
impl Host {
    fn new() -> Self {
        let guard = tempfile::Builder::new().prefix("setup-").tempdir().unwrap();
        let root = fs::canonicalize(guard.path()).unwrap();
        let home = root.join("home");
        fs::create_dir_all(&home).unwrap();
        // Hooks bind only to a binary that nobody else can change, so the build output is copied out.
        let binary = root.join("lazysh-agent");
        fs::copy(binary::path(), &binary).unwrap();
        // A debug build is over the 64 MiB a hook binding accepts.
        if fs::metadata(&binary).unwrap().len() > 64 * 1024 * 1024 {
            assert!(Command::new("strip")
                .arg(&binary)
                .status()
                .unwrap()
                .success());
        }
        fs::set_permissions(&binary, fs::Permissions::from_mode(0o755)).unwrap();
        Self {
            _guard: guard,
            home,
            binary,
        }
    }
    fn run(&self, args: &[&str]) -> Output {
        self.run_as(&self.binary, args)
    }
    fn run_as(&self, binary: &Path, args: &[&str]) -> Output {
        let mut command = Command::new(binary);
        command
            .args(args)
            .env_clear()
            .env("HOME", &self.home)
            .env("LAZYSH_STATE_DIR", self.home.join("state"))
            .env("PATH", "/usr/bin:/bin");
        // A parallel test can briefly inherit a freshly copied executable's
        // writable descriptor. ETXTBSY means exec refused before the child ran.
        let deadline = Instant::now() + Duration::from_secs(2);
        loop {
            match command.output() {
                Ok(output) => return output,
                Err(error)
                    if error.kind() == std::io::ErrorKind::ExecutableFileBusy
                        && Instant::now() < deadline =>
                {
                    std::thread::sleep(Duration::from_millis(25));
                }
                Err(error) => panic!("could not start owned setup executable: {error}"),
            }
        }
    }
    fn json(&self, args: &[&str]) -> (bool, Value) {
        let output = self.run(args);
        let report = serde_json::from_slice(&output.stdout)
            .unwrap_or_else(|_| panic!("{}", String::from_utf8_lossy(&output.stderr)));
        (output.status.success(), report)
    }
    fn write(&self, name: &str, content: &str) -> PathBuf {
        let path = self.home.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, content).unwrap();
        path
    }
    fn shims(&self) -> PathBuf {
        self.home.join(".local/share/lazysh/companion/shims")
    }
    fn state(&self) -> PathBuf {
        self.home.join("state/setup.json")
    }
}
fn read(path: &Path) -> String {
    fs::read_to_string(path).unwrap_or_default()
}

#[test]
fn a_busy_private_executable_is_started_once_after_the_writer_closes() {
    let host = Host::new();
    let script = host.write(
        "busy-script",
        "#!/bin/sh\nprintf 'started\\n' >> \"$HOME/starts\"\n",
    );
    fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();
    let writer = fs::OpenOptions::new().write(true).open(&script).unwrap();
    // Hold the exact inode writable while the first exec is attempted.
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(100));
        drop(writer);
    });
    assert!(host.run_as(&script, &[]).status.success());
    assert_eq!(read(&host.home.join("starts")), "started\n");
}

#[test]
fn check_reports_state_and_writes_nothing() {
    let host = Host::new();
    let bashrc = host.write(".bashrc", "export A=1\n");
    let (ok, report) = host.json(&["setup", "--check", "--json"]);
    assert!(ok);
    assert_eq!(report["schemaVersion"], 1);
    assert_eq!(report["version"], env!("CARGO_PKG_VERSION"));
    assert_eq!(report["items"]["shim"]["state"], "absent");
    assert_eq!(report["recorded"]["shim"], false);
    assert_eq!(read(&bashrc), "export A=1\n");
    assert!(!host.shims().exists() && !host.state().exists());
    assert!(!host.home.join(".profile").exists());
}

#[test]
fn apply_is_idempotent_and_records_the_opt_in() {
    let host = Host::new();
    let bashrc = host.write(".bashrc", "export A=1\n");
    let (ok, first) = host.json(&["setup", "--apply", "--json"]);
    assert!(ok, "{first}");
    assert_eq!(first["items"]["shim"]["state"], "installed");
    let after = (read(&bashrc), read(&host.home.join(".profile")));
    assert!(after.0.contains("lazysh browser shim") && after.1.contains("lazysh browser shim"));
    assert!(fs::symlink_metadata(host.shims().join("xdg-open")).is_ok());
    assert_eq!(read(&host.state()).matches("\"shim\":true").count(), 1);

    let (ok, second) = host.json(&["setup", "--apply", "--json"]);
    assert!(ok, "{second}");
    assert_eq!((read(&bashrc), read(&host.home.join(".profile"))), after);
    assert_eq!(second["items"]["shim"]["state"], "installed");
    let (_, check) = host.json(&["setup", "--check", "--json"]);
    assert_eq!(check["items"]["shim"]["state"], "installed");
    assert_eq!(check["recorded"]["shim"], true);
}

#[test]
fn repair_relinks_a_dangling_wrapper_but_only_after_an_opt_in() {
    let host = Host::new();
    // Not opted in: repair leaves the host untouched.
    let (ok, report) = host.json(&["setup", "--repair", "--json"]);
    assert!(ok);
    assert!(report["items"]["shim"].is_null());
    assert!(!host.shims().exists());

    host.write(".bashrc", "");
    host.json(&["setup", "--apply", "--json"]);
    let link = host.shims().join("xdg-open");
    let good = fs::read_link(&link).unwrap();
    fs::remove_file(&link).unwrap();
    symlink(host.home.join("moved/lazysh-agent"), &link).unwrap();
    assert_ne!(fs::read_link(&link).unwrap(), good);
    let (_, check) = host.json(&["setup", "--check", "--json"]);
    assert_eq!(check["items"]["shim"]["state"], "partial");

    let (ok, repaired) = host.json(&["setup", "--repair", "--json"]);
    assert!(ok, "{repaired}");
    assert_eq!(fs::read_link(&link).unwrap(), good);
    assert_eq!(repaired["items"]["shim"]["state"], "installed");
}

#[test]
fn the_first_snapshot_of_a_version_repairs_once() {
    let host = Host::new();
    host.write(".bashrc", "");
    host.json(&["setup", "--apply", "--json"]);
    let link = host.shims().join("lazysh-open");
    let good = fs::read_link(&link).unwrap();
    fs::remove_file(&link).unwrap();
    // The record has not seen this version repair yet: an update just replaced the binary.
    let state = read(&host.state()).replace(env!("CARGO_PKG_VERSION"), "0.0.0");
    fs::write(host.state(), state).unwrap();
    assert!(host.run(&["snapshot", "--limit", "1"]).status.success());
    assert_eq!(fs::read_link(&link).unwrap(), good);
}

#[test]
fn uninstall_restores_every_startup_file_byte_for_byte() {
    let host = Host::new();
    let originals = [
        (".bashrc", "# mine\nexport A=1"),
        (".zshrc", "export B=2\n\n\n"),
        (".bash_profile", "é\r\n"),
    ];
    for (name, content) in originals {
        host.write(name, content);
    }
    host.json(&["setup", "--apply", "--json"]);
    assert!(host.home.join(".profile").exists());
    let (ok, report) = host.json(&["uninstall", "--json"]);
    assert!(ok, "{report}");
    for (name, content) in originals {
        assert_eq!(read(&host.home.join(name)), content, "{name}");
    }
    assert!(
        !host.home.join(".profile").exists(),
        "created by setup, so removed with it"
    );
    assert!(!host.shims().exists() && !host.state().exists());
    let (ok, again) = host.json(&["uninstall", "--json"]);
    assert!(ok && again["complete"] == true);
}

/// The managed namespace as an install leaves it: the companion, its kept copy, an update leftover and a stranger.
fn managed(host: &Host) -> PathBuf {
    let directory = host.home.join(".local/share/lazysh/companion");
    fs::create_dir_all(&directory).unwrap();
    fs::set_permissions(&directory, fs::Permissions::from_mode(0o700)).unwrap();
    for name in ["lazysh-agent", "lazysh-agent.previous", ".update-1"] {
        fs::write(directory.join(name), name).unwrap();
        fs::set_permissions(directory.join(name), fs::Permissions::from_mode(0o700)).unwrap();
    }
    directory
}

#[test]
fn uninstall_keeps_the_companion_and_purge_deletes_only_what_lazysh_owns() {
    let host = Host::new();
    let directory = managed(&host);
    host.json(&["setup", "--apply", "--json"]);
    let (ok, report) = host.json(&["uninstall", "--json"]);
    assert!(ok && report.get("purged").is_none(), "{report}");
    assert!(directory.join("lazysh-agent").exists());

    host.json(&["setup", "--apply", "--json"]);
    fs::write(directory.join("notes.txt"), "mine").unwrap();
    let (ok, report) = host.json(&["uninstall", "--purge", "--json"]);
    assert!(
        ok && report["purged"] == true && report["complete"] == true,
        "{report}"
    );
    let left: Vec<_> = fs::read_dir(&directory)
        .unwrap()
        .map(|e| e.unwrap().file_name())
        .collect();
    assert_eq!(
        left,
        ["notes.txt"],
        "a file lazysh did not write stays, and so does its directory"
    );
    assert!(!host.state().exists());
}

#[test]
fn purge_removes_the_managed_directory_when_nothing_else_is_in_it_and_is_repeatable() {
    let host = Host::new();
    let directory = managed(&host);
    let (ok, report) = host.json(&["uninstall", "--purge", "--json"]);
    assert!(ok && report["purged"] == true, "{report}");
    assert!(!directory.exists());
    let (ok, again) = host.json(&["uninstall", "--purge", "--json"]);
    assert!(ok && again["purged"] == true, "{again}");
}

#[test]
fn a_removal_that_failed_deletes_nothing() {
    let host = Host::new();
    let directory = managed(&host);
    let broken = "keep\n# >>> lazysh browser shim >>>\nhand edited\n";
    host.write(".bashrc", broken);
    host.json(&["setup", "--apply", "--json"]);
    let (ok, report) = host.json(&["uninstall", "--purge", "--json"]);
    assert!(
        !ok && report["purged"] == false && report["complete"] == false,
        "{report}"
    );
    assert!(directory.join("lazysh-agent").exists());
}

#[test]
fn uninstall_leaves_what_setup_never_recorded() {
    let host = Host::new();
    let bashrc = host.write(".bashrc", "x\n");
    // Installed by hand with the older command, so not part of the record.
    assert!(host.run(&["browser-shim", "install"]).status.success());
    let installed = read(&bashrc);
    let (ok, _) = host.json(&["uninstall", "--json"]);
    assert!(ok);
    assert_eq!(read(&bashrc), installed);
}

#[test]
fn a_startup_file_that_cannot_be_edited_is_reported_and_left_alone() {
    let host = Host::new();
    let broken = "keep\n# >>> lazysh browser shim >>>\nhand edited\n";
    let bashrc = host.write(".bashrc", broken);
    let readonly = host.write(".zshrc", "z\n");
    fs::set_permissions(&readonly, fs::Permissions::from_mode(0o444)).unwrap();
    let (ok, report) = host.json(&["setup", "--apply", "--json"]);
    assert!(!ok);
    assert_eq!(report["complete"], false);
    assert_eq!(report["items"]["shim"]["state"], "partial");
    assert_eq!(read(&bashrc), broken);
    assert_eq!(read(&readonly), "z\n");
    // The other files still got their block: one failure never blocks the rest.
    assert!(read(&host.home.join(".profile")).contains("lazysh browser shim"));
}

#[test]
fn a_missing_home_is_a_failed_item_not_a_crash() {
    let host = Host::new();
    let output = Command::new(&host.binary)
        .args(["setup", "--apply", "--json"])
        .env_clear()
        .env("HOME", "not-absolute")
        .env("LAZYSH_STATE_DIR", host.home.join("state"))
        .output()
        .unwrap();
    assert!(!output.status.success());
    let report: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(report["items"]["shim"]["state"], "failed");
    assert_eq!(report["items"]["shim"]["reason"], "BrowserNoHome");
}

#[test]
fn hooks_are_installed_rebound_to_a_moved_companion_and_removed() {
    let host = Host::new();
    host.write(".claude/settings.json", "{\"model\":\"keep\"}\n");
    let (_, check) = host.json(&["setup", "--check", "--json"]);
    let claude = &check["items"]["hooks"][0];
    assert_eq!(claude["agent"], "claude");
    assert_eq!(claude["state"], "absent");
    assert!(claude["detail"]["installPlan"].is_string());

    let (ok, applied) = host.json(&["setup", "--apply", "--hooks", "claude", "--json"]);
    assert!(ok, "{applied}");
    assert!(applied["items"]["shim"].is_null(), "only what was selected");
    assert_eq!(applied["items"]["hooks"][0]["state"], "installed");
    let settings = host.home.join(".claude/settings.json");
    assert!(read(&settings).contains("lazysh") && read(&settings).contains("\"model\""));

    let (ok, repaired) = host.json(&["setup", "--repair", "--json"]);
    assert!(ok, "{repaired}");
    assert_eq!(repaired["items"]["hooks"][0]["detail"]["status"], "reused");

    // The companion moved: the hook is bound to the old path until repair rebinds it.
    let moved = host.home.parent().unwrap().join("moved");
    fs::create_dir(&moved).unwrap();
    fs::set_permissions(&moved, fs::Permissions::from_mode(0o755)).unwrap();
    let moved = moved.join("lazysh-agent");
    fs::copy(&host.binary, &moved).unwrap();
    fs::set_permissions(&moved, fs::Permissions::from_mode(0o755)).unwrap();
    let output = host.run_as(&moved, &["setup", "--repair", "--json"]);
    let rebound: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert!(output.status.success(), "{rebound}");
    assert_eq!(
        rebound["items"]["hooks"][0]["detail"]["status"],
        "configured"
    );
    let text = read(&settings);
    assert!(
        text.contains(moved.to_str().unwrap()) && !text.contains(host.binary.to_str().unwrap())
    );

    let (ok, removed) = host.json(&["uninstall", "--json"]);
    assert!(ok, "{removed}");
    let text = read(&settings);
    assert!(text.contains("\"model\":\"keep\"") && !text.contains("lazysh"));
    assert!(!host.state().exists());
}

#[test]
fn a_hook_for_an_agent_that_is_not_installed_is_a_missing_profile() {
    let host = Host::new();
    let (ok, report) = host.json(&["setup", "--apply", "--hooks", "codex", "--json"]);
    assert!(!ok);
    assert_eq!(report["items"]["hooks"][0]["state"], "missingProfile");
}

#[test]
fn product_skills_follow_the_hooks_and_leave_with_them() {
    let host = Host::new();
    let settings = "{\"model\":\"keep\"}\n";
    host.write(".claude/settings.json", settings);
    host.write(".codex/config.toml", "");
    // A skill of the user's own under lazysh's name is theirs.
    let theirs = host.write(".codex/skills/lazysh-host-setup/SKILL.md", "mine\n");
    let claude = |name: &str| host.home.join(".claude/skills").join(name).join("SKILL.md");
    let apply = ["setup", "--apply", "--json", "--hooks", "claude", "codex"];

    // An app whose card does not list the skills asks for none.
    let (ok, report) = host.json(&apply);
    assert!(ok, "{report}");
    assert!(!host.home.join(".claude/skills").exists());

    let record = read(&host.state());
    let (ok, report) = host.json(&[&apply[..], &["--skills"]].concat());
    assert!(ok, "{report}");
    assert_eq!(
        read(&host.state()),
        record,
        "a rolled-back companion reads it"
    );
    let setup_skill = claude("lazysh-host-setup");
    assert!(read(&setup_skill).contains("name: lazysh-host-setup"));
    assert!(claude("lazysh-agent-reporting").exists());
    assert_eq!(read(&theirs), "mine\n");
    assert!(host
        .home
        .join(".codex/skills/lazysh-agent-reporting/SKILL.md")
        .exists());

    fs::remove_file(&setup_skill).unwrap();
    fs::remove_dir(setup_skill.parent().unwrap()).unwrap();
    let (ok, report) = host.json(&["setup", "--repair", "--json"]);
    assert!(ok && setup_skill.exists(), "{report}");

    let (ok, report) = host.json(&["uninstall", "--json"]);
    assert!(ok, "{report}");
    // Claude had no skills folder before setup, Codex had one with the user's skill in it.
    assert!(!host.home.join(".claude/skills").exists());
    assert!(!host
        .home
        .join(".claude/.lazysh-product-skills.lock")
        .exists());
    assert_eq!(read(&theirs), "mine\n");
    assert!(!host
        .home
        .join(".codex/skills/lazysh-agent-reporting")
        .exists());
    assert_eq!(read(&host.home.join(".claude/settings.json")), settings);
    assert!(!host.state().exists() && !host.home.join("state/setup-skills.json").exists());
}
