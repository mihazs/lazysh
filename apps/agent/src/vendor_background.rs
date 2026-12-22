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
    let since = now - BOUND;
    if let Some(root) = config_dir("CODEX_HOME", ".codex") {
        overlay(snapshot, "Codex", |session| {
            let bytes = read_tail(&rollout(&root, session)?, TAIL)?;
            Some(Background {
                agents: count(codex_running_agents(&bytes, since)),
                ..Background::default()
            })
        });
    }
    if let Some(root) = config_dir("GROK_HOME", ".grok") {
        overlay(snapshot, "Grok Build", |session| {
            let bytes = read_tail(&grok_updates(&root, session)?, TAIL)?;
            let (agents, shells) = grok_running_tasks(&bytes, since);
            Some(Background {
                agents: count(agents),
                shells: count(shells),
                ..Background::default()
            })
        });
    }
    overlay(snapshot, "OpenCode", |session| {
        Some(Background {
            agents: count(opencode_running_tasks(session, since)?),
            ..Background::default()
        })
    });
    overlay(snapshot, "Gemini CLI", |session| {
        Some(Background {
            agents: count(gemini_running_agents(session, since)?),
            ..Background::default()
        })
    });
}

fn count(open: usize) -> u32 {
    u32::try_from(open).unwrap_or(u32::MAX)
}

/// Overlays `working` on the live `done` rows of `agent` whose record `open` reports work still open for.
fn overlay(snapshot: &mut Snapshot, agent: &str, open: impl Fn(&str) -> Option<Background>) {
    for row in &mut snapshot.sessions {
        let event = &mut row.event;
        if event.agent != agent
            || event.state != SessionState::Done
            || row.live_process != Some(true)
        {
            continue;
        }
        if let Some(background) = open(&event.session_id).filter(Background::is_open) {
            event.state = SessionState::Working;
            event.summary = "Working in the background".into();
            row.background = Some(background);
        }
    }
}
