//! A turn that ended while a sub-agent or background command it launched still runs keeps its row at `working` (#2961),
//! but only while the agent process the hook observed lives and the launch is recent. The records are the recorded shapes of
//! `fixtures/codex-open-subagent.jsonl` and `fixtures/grok-open-tasks.jsonl` (synthetic, from the pinned writer, see
//! `fixtures/grok-acp/README.md`): each has work launched and finished, and work launched and never ended.
#![cfg(target_os = "linux")]
#[path = "support/background_host.rs"]
mod background_host;
#[path = "support/process.rs"]
mod process;
#[path = "support/reporting_agent.rs"]
mod reporting_agent;
use background_host::Host;
use chrono::{Duration, SecondsFormat, Utc};
use serde_json::{json, Value};
use std::{fs, path::Path};

const CODEX_SESSION: &str = "11111111-1111-4111-8111-111111111111";
const GROK_SESSION: &str = "grok-session-1";

fn fixture(name: &str) -> String {
    fs::read_to_string(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures")
            .join(name),
    )
    .unwrap()
}

/// A rollout whose open sub-agent was launched `open_ago` ago, and a `codex` process that reported the turn's `Stop`.
fn codex(open_ago: Duration) -> Host {
    Host::new("codex", "codex", "CODEX_HOME", CODEX_SESSION, |home| {
        let day = home.join("sessions/2026/12/18");
        fs::create_dir_all(&day).unwrap();
        let at = |ago: Duration| (Utc::now() - ago).to_rfc3339_opts(SecondsFormat::Millis, true);
        let rollout = fixture("codex-open-subagent.jsonl")
            .replace("{FINISHED_LAUNCH}", &at(open_ago + Duration::minutes(10)))
            .replace("{FINISHED_END}", &at(open_ago + Duration::minutes(5)))
            .replace("{OPEN_LAUNCH}", &at(open_ago));
        fs::write(
            day.join(format!("rollout-2026-12-18T00-00-00-{CODEX_SESSION}.jsonl")),
            rollout,
        )
        .unwrap();
    })
}

/// Records launched `ago` ago in the session folder of a project, and a `grok` process that reported the turn's `Stop`.
fn grok_of(session: &str, ago: Duration) -> Host {
    Host::new("grok", "grok", "GROK_HOME", session, |home| {
        let folder = home.join("sessions/-work-project").join(session);
        fs::create_dir_all(&folder).unwrap();
        let records = fixture("grok-open-tasks.jsonl")
            .replace("{LAUNCH}", &(Utc::now() - ago).timestamp().to_string());
        fs::write(folder.join("updates.jsonl"), records).unwrap();
    })
}

fn grok(ago: Duration) -> Host {
    grok_of(GROK_SESSION, ago)
}

fn assert_working(row: &Value, background: Value) {
    assert_eq!(row["state"], "working");
    assert_eq!(row["summary"], "Working in the background");
    assert_eq!(row["background"], background);
}

fn assert_as_hooked(row: &Value) {
    assert_eq!(row["state"], "done");
    assert_eq!(row["summary"], "Turn finished");
    assert!(row.get("background").is_none());
}

#[test]
fn an_open_sub_agent_keeps_a_live_codex_row_working_and_a_finished_one_does_not() {
    assert_working(&codex(Duration::minutes(2)).row(), json!({"agents": 1}));
}

#[test]
fn an_open_sub_agent_and_command_keep_a_live_grok_row_working_and_finished_ones_do_not() {
    assert_working(
        &grok(Duration::minutes(2)).row(),
        json!({"agents": 1, "shells": 1}),
    );
}

#[test]
fn a_row_whose_process_is_gone_keeps_the_state_its_hooks_reported() {
    for mut host in [codex(Duration::minutes(2)), grok(Duration::minutes(2))] {
        host.end_agent();
        assert_as_hooked(&host.row());
    }
}

#[test]
fn work_launched_longer_ago_than_the_bound_is_not_believed() {
    for host in [codex(Duration::hours(25)), grok(Duration::hours(25))] {
        assert_as_hooked(&host.row());
    }
}

#[test]
fn a_grok_session_id_that_climbs_out_of_its_folder_reads_no_records() {
    // `sessions/-work-project/../loose/updates.jsonl` is `sessions/loose/updates.jsonl`: a folder of no project.
    assert_as_hooked(&grok_of("../loose", Duration::minutes(2)).row());
}
