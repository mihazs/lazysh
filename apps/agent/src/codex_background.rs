//! A Codex turn that ended is not a session that finished when a sub-agent it launched still runs (#2961). The hooks say
//! nothing about it, so the snapshot counts the rollout's open `SubAgentActivity` items and overlays `working` on a row
//! the hooks left `done`.
//!
//! Records alone would pin a row whose agent died with a task open, so a row counts only while its hook-time process still
//! revalidates (`correlate::annotate_snapshot` set `live_process`), and a sub-agent launched longer ago than the bound is
//! not believed. Background terminals leave no record while they run: those stay unavailable. A row it cannot confirm
//! keeps the state the hooks gave it, and the stored state is never rewritten.
use crate::{
    agent_models::{codex::rollout, config_dir},
    background::Background,
    rejected_dialog::read_tail,
    transcript::codex_running_agents,
    SessionState, Snapshot,
};
use chrono::{DateTime, Duration, Utc};

const AGENT: &str = "Codex";
/// What the rollout tail must hold to see a recent launch and its end.
const TAIL: u64 = 1024 * 1024;
/// A sub-agent launched longer ago than this and never seen ending is not believed.
const BOUND: Duration = Duration::hours(24);

pub fn annotate(snapshot: &mut Snapshot, now: DateTime<Utc>) {
    let Some(root) = config_dir("CODEX_HOME", ".codex") else {
        return;
    };
    for row in &mut snapshot.sessions {
        let event = &mut row.event;
        if event.agent != AGENT
            || event.state != SessionState::Done
            || row.live_process != Some(true)
        {
            continue;
        }
        let agents = rollout(&root, &event.session_id)
            .and_then(|path| read_tail(&path, TAIL))
            .map_or(0, |bytes| codex_running_agents(&bytes, now - BOUND));
        if agents > 0 {
            event.state = SessionState::Working;
            event.summary = "Working in the background".into();
            row.background = Some(Background {
                agents: u32::try_from(agents).unwrap_or(u32::MAX),
                ..Background::default()
            });
        }
    }
}
