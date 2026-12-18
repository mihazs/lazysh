//! A Codex turn that ended while a sub-agent it launched still runs keeps its row at `working` (#2961), but only while the
//! agent process the hook observed lives and the launch is recent. The rollout is the recorded shape of
//! `fixtures/codex-open-subagent.jsonl`: one sub-agent launched and finished, one launched and never ended.
#![cfg(target_os = "linux")]
#[path = "support/process.rs"]
mod process;
#[path = "support/reporting_agent.rs"]
mod reporting_agent;
use chrono::{Duration, SecondsFormat, Utc};
use serde_json::{json, Value};
use std::{
    fs,
    process::{Child, Command},
};

const SESSION: &str = "11111111-1111-4111-8111-111111111111";

struct Host {
    state: tempfile::TempDir,
    codex_home: tempfile::TempDir,
    agent: Option<Child>,
}

impl Host {
    /// A rollout whose open sub-agent was launched `open_ago` ago, and a `codex` process that reported the turn's `Stop`
    /// and stays alive until the host is dropped.
    fn new(open_ago: Duration) -> Self {
        let codex_home = tempfile::tempdir().unwrap();
        let day = codex_home.path().join("sessions/2026/12/18");
        fs::create_dir_all(&day).unwrap();
        let at = |ago: Duration| (Utc::now() - ago).to_rfc3339_opts(SecondsFormat::Millis, true);
        let rollout = fs::read_to_string(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests/fixtures/codex-open-subagent.jsonl"
        ))
        .unwrap()
        .replace("{FINISHED_LAUNCH}", &at(open_ago + Duration::minutes(10)))
        .replace("{FINISHED_END}", &at(open_ago + Duration::minutes(5)))
        .replace("{OPEN_LAUNCH}", &at(open_ago));
        fs::write(
            day.join(format!("rollout-2026-12-18T00-00-00-{SESSION}.jsonl")),
            rollout,
        )
        .unwrap();

        let state = tempfile::tempdir().unwrap();
        let payload = json!({"hook_event_name":"Stop","session_id":SESSION,"cwd":"/work/project"});
        let agent = reporting_agent::spawn(
            state.path(),
            state.path(),
            "codex",
            "codex",
            &payload.to_string(),
        );
        Self {
            state,
            codex_home,
            agent: Some(agent),
        }
    }

    fn row(&self) -> Value {
        let output = process::run(
            Command::new(env!("CARGO_BIN_EXE_lazysh-agent"))
                .env("LAZYSH_STATE_DIR", self.state.path())
                .env("CODEX_HOME", self.codex_home.path())
                .args(["snapshot", "--limit", "5"]),
            b"",
        );
        assert!(output.status.success());
        let snapshot: Value = serde_json::from_slice(&output.stdout).unwrap();
        snapshot["sessions"][0].clone()
    }

    fn end_agent(&mut self) {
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

#[test]
fn an_open_sub_agent_keeps_a_live_codex_row_working_and_a_finished_one_does_not() {
    let host = Host::new(Duration::minutes(2));
    let row = host.row();
    assert_eq!(row["state"], "working");
    assert_eq!(row["summary"], "Working in the background");
    assert_eq!(row["background"], json!({"agents": 1}));
}

#[test]
fn a_row_whose_process_is_gone_keeps_the_state_its_hooks_reported() {
    let mut host = Host::new(Duration::minutes(2));
    host.end_agent();
    let row = host.row();
    assert_eq!(row["state"], "done");
    assert_eq!(row["summary"], "Turn finished");
    assert!(row.get("background").is_none());
}

#[test]
fn a_sub_agent_launched_longer_ago_than_the_bound_is_not_believed() {
    let host = Host::new(Duration::hours(25));
    let row = host.row();
    assert_eq!(row["state"], "done");
    assert!(row.get("background").is_none());
}
