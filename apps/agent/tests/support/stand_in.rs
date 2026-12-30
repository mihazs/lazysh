//! Owned processes that stand in for an agent, and the registry file Claude Code writes for one.
//! The including test declares `claude_host` beside it.
use super::claude_host::Host;
use chrono::{Duration, Utc};
use serde_json::json;
#[cfg(target_os = "linux")]
use serde_json::Value;
use std::fs;
#[cfg(target_os = "linux")]
use std::{
    os::unix::process::CommandExt,
    process::{Child, Command, Stdio},
};

/// The start time Claude Code records for the process: field 22 of `/proc/<pid>/stat` on Linux.
fn proc_start(pid: u32) -> String {
    fs::read_to_string(format!("/proc/{pid}/stat"))
        .ok()
        .and_then(|stat| {
            Some(
                stat.rsplit_once(") ")?
                    .1
                    .split_whitespace()
                    .nth(19)?
                    .to_owned(),
            )
        })
        .unwrap_or_else(|| "0".into())
}
impl Host {
    /// One `<config>/sessions/<pid>.json` as Claude Code writes it.
    pub fn register(&self, pid: u32, session: &str, status: &str, status_at: Duration) {
        let directory = self.config.path().join("sessions");
        fs::create_dir_all(&directory).unwrap();
        let millis = (Utc::now() + status_at).timestamp_millis();
        let record = json!({"pid":pid,"sessionId":session,"cwd":"/work","startedAt":millis - 60_000,
            "procStart":proc_start(pid),"version":"2.1.326","kind":"interactive","entrypoint":"cli",
            "status":status,"updatedAt":millis,"statusUpdatedAt":millis});
        fs::write(directory.join(format!("{pid}.json")), record.to_string()).unwrap();
    }
}

#[cfg(target_os = "linux")]
pub struct Running(pub Child);
#[cfg(target_os = "linux")]
impl Running {
    /// A shell that waits on its input, seen in the process table under `name`.
    pub fn start(name: &str) -> Self {
        Self(Self::command(name, "read _").spawn().unwrap())
    }
    pub fn command(name: &str, script: &str) -> Command {
        let mut command = Command::new("/bin/sh");
        command
            .arg0(name)
            .args(["-c", script, "secret-argument"])
            .stdin(Stdio::piped());
        command
    }
}
#[cfg(target_os = "linux")]
impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}
#[cfg(target_os = "linux")]
pub fn ids(sessions: &Value) -> Vec<&str> {
    let mut ids: Vec<_> = sessions
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["sessionId"].as_str().unwrap())
        .collect();
    ids.sort_unstable();
    ids
}
