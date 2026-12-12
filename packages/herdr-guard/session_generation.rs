// Copyright 2026 lazysh contributors. SPDX-License-Identifier: Apache-2.0

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct ProcessGeneration {
    pub(crate) pid: u32,
    pub(crate) start: u64,
}

pub(crate) fn foreground_generation(
    shell: u32,
    expected: crate::detect::Agent,
) -> Option<(u32, ProcessGeneration)> {
    use crate::{detect, platform};

    let job = detect::foreground_job(shell)?;
    let (agent, _, pid) = detect::identify_agent_process_in_job(&job)?;
    if agent != expected {
        return None;
    }
    let start = platform::process_start_token(pid)?;
    let group = job.process_group_id;
    (platform::live_pane_process_group(shell, pid, start) == Some(group)
        && detect::foreground_process_group_id(shell) == Some(group))
    .then_some((group, ProcessGeneration { pid, start }))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct PeerLineage(Vec<ProcessGeneration>);

impl PeerLineage {
    pub(crate) fn read(
        mut pid: u32,
        mut sample: impl FnMut(u32) -> Option<(u64, u32)>,
    ) -> Option<Self> {
        let mut observed = Vec::new();
        for _ in 0..8 {
            let (start, parent) = sample(pid)?;
            let generation = ProcessGeneration { pid, start };
            if observed
                .last()
                .is_some_and(|(child, _): &(ProcessGeneration, u32)| start > child.start)
            {
                return None;
            }
            observed.push((generation, parent));
            if parent <= 1 {
                break;
            }
            pid = parent;
        }
        // A helper can exit or be reparented while its ancestors are sampled.
        if observed
            .iter()
            .any(|(process, parent)| sample(process.pid) != Some((process.start, *parent)))
        {
            return None;
        }
        Some(Self(
            observed.into_iter().map(|(process, _)| process).collect(),
        ))
    }

    pub(crate) fn contains(&self, process: ProcessGeneration) -> bool {
        self.0.contains(&process)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lineage_requires_stable_parent_edges_and_exact_start_tokens() {
        let sample = |pid| match pid {
            105 => Some((50, 103)),
            103 => Some((40, 101)),
            101 => Some((12, 1)),
            _ => None,
        };
        let agent = ProcessGeneration {
            pid: 101,
            start: 12,
        };
        let lineage = PeerLineage::read(105, sample).unwrap();
        assert!(lineage.contains(agent));
        assert!(!lineage.contains(ProcessGeneration { start: 13, ..agent }));

        let mut helper_samples = 0;
        assert!(PeerLineage::read(105, |pid| {
            if pid == 105 {
                helper_samples += 1;
                if helper_samples == 2 {
                    return Some((50, 1));
                }
            }
            sample(pid)
        })
        .is_none());
    }
}
