//! A fake agent process that reported `Stop`, plus the record directory of its session, for the snapshot's background
//! overlay (#2961). The process stays alive until `end_agent` or the drop of the host.
use serde_json::{json, Value};
use std::{
    path::Path,
    process::{Child, Command},
};

use super::{process, reporting_agent};

pub struct Host {
    state: tempfile::TempDir,
    home: tempfile::TempDir,
    home_variable: &'static str,
    agent: Option<Child>,
}

/// The `Stop` hook of a Codex or Grok Build session.
pub fn stop(session: &str) -> Value {
    json!({"hook_event_name":"Stop","session_id":session,"cwd":"/work/project"})
}

impl Host {
    /// `launcher` is the agent's executable name, `ingest_agent` its `--agent` value, `payload` the hook payload that
    /// reports the turn's end, `home_variable` the variable naming the directory `write_records` fills with the records.
    pub fn new(
        launcher: &str,
        ingest_agent: &str,
        home_variable: &'static str,
        payload: Value,
        write_records: impl FnOnce(&Path),
    ) -> Self {
        let home = tempfile::tempdir().unwrap();
        write_records(home.path());
        let state = tempfile::tempdir().unwrap();
        let agent = reporting_agent::spawn(
            state.path(),
            state.path(),
            launcher,
            ingest_agent,
            &payload.to_string(),
        );
        Self {
            state,
            home,
            home_variable,
            agent: Some(agent),
        }
    }

    pub fn row(&self) -> Value {
        let output = process::run(
            Command::new(env!("CARGO_BIN_EXE_lazysh-agent"))
                .env("LAZYSH_STATE_DIR", self.state.path())
                .env(self.home_variable, self.home.path())
                .args(["snapshot", "--limit", "5"]),
            b"",
        );
        assert!(output.status.success());
        let snapshot: Value = serde_json::from_slice(&output.stdout).unwrap();
        snapshot["sessions"][0].clone()
    }

    pub fn end_agent(&mut self) {
        let mut agent = self.agent.take().unwrap();
        agent.kill().unwrap();
        agent.wait().unwrap();
    }
}

impl Drop for Host {
    fn drop(&mut self) {
        if self.agent.is_some() {
            self.end_agent();
        }
    }
}
