#![cfg(windows)]
//! The production binary and the real scheduler on a disposable GitHub-hosted Windows runner.
use std::{
    fs,
    path::PathBuf,
    process::{Command, Output},
};

#[path = "support/binary.rs"]
mod binary;

const TASK: &str = "lazysh-agent-update";

fn scheduler(args: &[&str]) -> Output {
    Command::new("schtasks.exe")
        .args(args)
        .output()
        .expect("start schtasks")
}

struct Owned {
    namespace: PathBuf,
    executable: PathBuf,
    state: tempfile::TempDir,
}
impl Owned {
    fn run(&self, args: &[&str]) -> Output {
        Command::new(&self.executable)
            .args(["auto-update"])
            .args(args)
            .env("LAZYSH_STATE_DIR", self.state.path())
            .output()
            .expect("run companion")
    }
}
impl Drop for Owned {
    fn drop(&mut self) {
        // Never remove a task whose reported command no longer points at this fixture.
        let query = scheduler(&["/Query", "/TN", TASK, "/XML"]);
        if query.status.success()
            && String::from_utf8_lossy(&query.stdout).contains(&*self.executable.to_string_lossy())
        {
            let _ = self.run(&["disable"]);
        }
        let _ = fs::remove_dir_all(&self.namespace);
    }
}

#[test]
fn prepared_companion_creates_and_removes_its_windows_task() {
    if std::env::var_os("LAZYSH_TEST_WINDOWS_TIMER").is_none() {
        eprintln!("skipped: Windows timer acceptance requires an opted-in disposable runner");
        return;
    }
    assert_eq!(std::env::var("GITHUB_ACTIONS").as_deref(), Ok("true"));
    assert_eq!(
        std::env::var("RUNNER_ENVIRONMENT").as_deref(),
        Ok("github-hosted")
    );
    assert!(
        std::env::var_os("LAZYSH_TEST_COMPANION_BINARY").is_some(),
        "prepared executable is required"
    );
    let listing = scheduler(&["/Query", "/FO", "CSV", "/NH"]);
    assert!(
        listing.status.success(),
        "scheduler unavailable: {}",
        String::from_utf8_lossy(&listing.stderr)
    );
    assert!(!String::from_utf8_lossy(&listing.stdout)
        .to_ascii_lowercase()
        .contains(TASK));
    let namespace = dirs::data_local_dir().unwrap().join("lazysh");
    assert!(!namespace.exists(), "refusing an existing lazysh namespace");
    let executable = namespace.join("companion").join("lazysh-agent.exe");
    let owned = Owned {
        namespace,
        executable,
        state: tempfile::tempdir().unwrap(),
    };
    fs::create_dir_all(owned.executable.parent().unwrap()).unwrap();
    fs::copy(binary::path(), &owned.executable).unwrap();
    let enabled = owned.run(&["enable"]);
    assert!(
        enabled.status.success(),
        "enable: {}",
        String::from_utf8_lossy(&enabled.stderr)
    );
    let created = scheduler(&["/Query", "/TN", TASK, "/XML"]);
    assert!(created.status.success());
    let xml = String::from_utf8_lossy(&created.stdout);
    assert!(
        xml.contains("lazysh-agent-managed: auto-update"),
        "task marker missing"
    );
    assert!(
        xml.contains(&*owned.executable.to_string_lossy()),
        "scheduled command differs"
    );
    assert!(
        xml.contains("auto-update run"),
        "scheduled arguments differ"
    );
    let status = owned.run(&["status"]);
    assert!(status.status.success());
    let value: serde_json::Value = serde_json::from_slice(&status.stdout).unwrap();
    assert_eq!(value["timer"]["installed"], true);
    assert_eq!(value["timer"]["drift"], false);
    let changed = xml.replace(
        &*owned.executable.to_string_lossy(),
        &format!("{}-drift", owned.executable.display()),
    );
    assert_ne!(changed, xml);
    let definition = owned.state.path().join("drift.xml");
    let mut bytes = vec![0xff, 0xfe];
    for unit in changed.encode_utf16() {
        bytes.extend(unit.to_le_bytes());
    }
    fs::write(&definition, bytes).unwrap();
    let changed = scheduler(&[
        "/Create",
        "/TN",
        TASK,
        "/XML",
        definition.to_str().unwrap(),
        "/F",
    ]);
    assert!(
        changed.status.success(),
        "change task: {}",
        String::from_utf8_lossy(&changed.stderr)
    );
    let status = owned.run(&["status"]);
    assert!(status.status.success());
    let value: serde_json::Value = serde_json::from_slice(&status.stdout).unwrap();
    assert_eq!(value["timer"]["drift"], true);
    let disabled = owned.run(&["disable"]);
    assert!(
        disabled.status.success(),
        "disable: {}",
        String::from_utf8_lossy(&disabled.stderr)
    );
    assert!(!scheduler(&["/Query", "/TN", TASK, "/XML"]).status.success());
    let namespace = owned.namespace.clone();
    drop(owned);
    assert!(!namespace.exists(), "fixture namespace was not removed");
}
