//! A turn that ended is not a session that finished when a sub-agent or background command it launched still runs (#2961).
//! The hooks say nothing about it, so the snapshot counts the open items of the agent's own record and overlays `working`
//! on a row the hooks left `done`. Codex reads its rollout's `SubAgentActivity` items, Grok Build its `updates.jsonl`
//! `subagent_*` and `task_*` records, OpenCode the `task` tool parts of its database, Gemini CLI the `invoke_agent` calls of
//! its session file.
//!
//! Records alone would pin a row whose agent died with a task open, so a row counts only while its hook-time process still
//! revalidates (`correlate::annotate_snapshot` set `live_process`), and a task launched longer ago than the bound is not
//! believed. Codex background terminals leave no record while they run: those stay unavailable. A row it cannot confirm
//! keeps the state the hooks gave it, and the stored state is never rewritten.
use crate::{
    agent_models::{codex::rollout, config_dir},
    background::Background,
    child_wait::turn_ended_since,
    correlate::SessionProcess,
    live_agents,
    rejected_dialog::read_tail,
    transcript::{
        codex_running_agents, gemini_running_agents, grok_running_tasks, grok_updates,
        opencode_running_tasks,
    },
    SessionState, Snapshot,
};
use chrono::{DateTime, Duration, Utc};

/// What the record tail must hold to see a recent launch and its end.
const TAIL: u64 = 1024 * 1024;
/// A task launched longer ago than this and never seen ending is not believed.
const BOUND: Duration = Duration::hours(24);

pub fn annotate(snapshot: &mut Snapshot, now: DateTime<Utc>) {
    for row in &mut snapshot.sessions {
        let event = &mut row.event;
        if event.state != SessionState::Done || row.live_process != Some(true) {
            continue;
        }
        if let Some(background) = open(&event.agent, &event.session_id, now) {
            event.state = SessionState::Working;
            event.summary = "Working in the background".into();
            row.background = Some(background);
        }
    }
}

/// Whether the `done` push of a session of one of these agents is not true yet: the process its hook observed still
/// lives and its record still shows work open, the same evidence `annotate` reads.
pub(crate) fn holds_done(claim: &SessionProcess, now: DateTime<Utc>) -> bool {
    live_agents::confirms(&claim.agent, &claim.process)
        && open(&claim.agent, &claim.session_id, now).is_some()
}

/// The work `agent`'s own record shows open for `session`, if any. `None` for every other agent.
fn open(agent: &str, session: &str, now: DateTime<Utc>) -> Option<Background> {
    let since = now - BOUND;
    let tail = |path: std::path::PathBuf| read_tail(&path, TAIL);
    let agents = |open| Background {
        agents: count(open),
        ..Background::default()
    };
    match agent {
        "Codex" => {
            let bytes = tail(rollout(&config_dir("CODEX_HOME", ".codex")?, session)?)?;
            // An idle parent records no sub-agent's end until its next turn, so each one's own rollout is asked too.
            let running = codex_running_agents(&bytes, since);
            let running = running
                .iter()
                .filter(|(child, started)| !turn_ended_since(child, *started));
            Some(agents(running.count()))
        }
        "Grok Build" => {
            let bytes = tail(grok_updates(&config_dir("GROK_HOME", ".grok")?, session)?)?;
            let (running, shells) = grok_running_tasks(&bytes, since);
            Some(Background {
                shells: count(shells),
                ..agents(running)
            })
        }
        "OpenCode" => opencode_running_tasks(session, since).map(agents),
        "Gemini CLI" => gemini_running_agents(session, since).map(agents),
        _ => None,
    }
    .filter(Background::is_open)
}

fn count(open: usize) -> u32 {
    u32::try_from(open).unwrap_or(u32::MAX)
}
