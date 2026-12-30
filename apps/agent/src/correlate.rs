//! Attaches a live host process to a stored session report, only where the host can prove the relationship.
//!
//! A hook records the agent process it ran under (`live_agents::ProcessIdentity`). That is a claim: it is revalidated
//! here, at use, by PID, `/proc` start time, owner and provider. Anything that does not revalidate stays unmerged, and
//! nothing here grants an input or transcript target. One process may back several sessions (the OpenCode plugin
//! reports many), so the relation is one-to-many. Claims are per host: the store and `/proc` read here are this host's.

use crate::{live_agents, Result, Snapshot, Store};

/// A session report and the agent process its hook observed. `process` is a claim until `correlate` returns it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SessionProcess {
    pub agent: String,
    pub session_id: String,
    pub process: live_agents::ProcessIdentity,
}

/// The stored sessions whose recorded process is, right now, still that live agent process of this host.
pub fn correlate(store: &Store) -> Result<Vec<SessionProcess>> {
    Ok(correlate_with(store.session_processes()?, |claim| {
        live_agents::confirms(&claim.agent, &claim.process)
    }))
}

/// Marks only rows in this bounded snapshot; no process identity leaves the companion.
pub fn annotate_snapshot(store: &Store, snapshot: &mut Snapshot) {
    for row in &mut snapshot.sessions {
        let event = &row.event;
        let confirmed = store
            .session_process(&event.agent, &event.session_id)
            .ok()
            .flatten()
            .map(|claim| live_agents::confirms(&event.agent, &claim));
        row.live_process = (confirmed == Some(true)).then_some(true);
        // Only Linux can revalidate a claim: elsewhere a failed check says nothing about the process.
        row.process_gone = (cfg!(target_os = "linux") && confirmed == Some(false)).then_some(true);
    }
}

/// Keeps the claims `confirms` accepts, in order. Unconfirmed claims are dropped, never guessed at by name.
pub fn correlate_with(
    claims: Vec<SessionProcess>,
    confirms: impl Fn(&SessionProcess) -> bool,
) -> Vec<SessionProcess> {
    claims.into_iter().filter(|claim| confirms(claim)).collect()
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::{correlate_with, SessionProcess};
    use crate::live_agents::{linux::confirms, tests::proc_tree, ProcessIdentity};
    use std::path::Path;

    fn claim(agent: &str, session: &str, pid: u32, start_time: u64, uid: u32) -> SessionProcess {
        SessionProcess {
            agent: agent.into(),
            session_id: session.into(),
            process: ProcessIdentity {
                pid,
                start_time,
                uid,
            },
        }
    }

    fn correlated(root: &Path, uid: u32, claims: Vec<SessionProcess>) -> Vec<(String, u32)> {
        correlate_with(claims, |c| confirms(root, uid, &c.agent, &c.process))
            .into_iter()
            .map(|c| (c.session_id, c.process.pid))
            .collect()
    }

    #[test]
    fn the_same_agent_in_several_terminals_keeps_each_session_on_its_own_process() {
        let (root, uid) = proc_tree(&[
            (10, 1, 'S', b"/bin/claude\0", 700),
            (20, 1, 'S', b"/bin/claude\0", 710),
        ]);
        let claims = vec![
            claim("Claude Code", "a", 10, 700, uid),
            claim("Claude Code", "b", 20, 710, uid),
        ];
        assert_eq!(
            correlated(root.path(), uid, claims),
            [("a".into(), 10), ("b".into(), 20)]
        );
    }

    #[test]
    fn one_process_may_back_several_sessions() {
        let (root, uid) = proc_tree(&[(10, 1, 'S', b"/bin/opencode\0", 700)]);
        let claims = vec![
            claim("OpenCode", "s1", 10, 700, uid),
            claim("OpenCode", "s2", 10, 700, uid),
        ];
        assert_eq!(
            correlated(root.path(), uid, claims),
            [("s1".into(), 10), ("s2".into(), 10)]
        );
    }

    #[test]
    fn a_session_without_a_claim_or_with_stale_evidence_stays_unmerged() {
        let (root, uid) = proc_tree(&[
            (10, 1, 'S', b"/bin/claude\0", 700),
            (30, 1, 'S', b"/bin/codex\0", 900),
            (40, 1, 'Z', b"/bin/claude\0", 700),
            (60, 1, 'S', b"/bin/sh\0", 700),
        ]);
        let claims = vec![
            // PID reused: the same PID now has another start time.
            claim("Claude Code", "reused", 10, 699, uid),
            // The PID now runs another provider's agent.
            claim("Claude Code", "other-agent", 30, 900, uid),
            // The process exited (zombie) and a missing one.
            claim("Claude Code", "exited", 40, 700, uid),
            claim("Claude Code", "gone", 50, 700, uid),
            // No longer an agent at all, and a claim recorded for another owner.
            claim("Claude Code", "not-agent", 60, 700, uid),
            claim("Claude Code", "other-owner", 10, 700, uid.wrapping_add(1)),
        ];
        assert_eq!(correlated(root.path(), uid, claims), []);
    }

    #[test]
    fn a_claim_matches_only_the_host_whose_process_it_names() {
        let (host_a, uid_a) = proc_tree(&[(10, 1, 'S', b"/bin/claude\0", 700)]);
        let (host_b, uid_b) = proc_tree(&[(11, 1, 'S', b"/bin/claude\0", 700)]);
        let claims = vec![claim("Claude Code", "s", 10, 700, uid_a)];
        assert_eq!(
            correlated(host_a.path(), uid_a, claims.clone()),
            [("s".into(), 10)]
        );
        assert_eq!(correlated(host_b.path(), uid_b, claims), []);
    }
}
