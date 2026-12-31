// Copyright 2026 lazysh contributors. SPDX-License-Identifier: Apache-2.0
//! The last input each pane took from someone other than the guard, on the clock `/proc` stamps
//! processes with. A program started after it has never had a key, so its bare editor hides no blanks.
use crate::layout::PaneId;
use std::{
    collections::HashMap,
    sync::{LazyLock, Mutex, MutexGuard},
};

static MARKS: LazyLock<Mutex<HashMap<PaneId, u64>>> = LazyLock::new(Default::default);

fn marks() -> MutexGuard<'static, HashMap<PaneId, u64>> {
    MARKS
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// Every write through a pane runtime passes here; a focus report is not someone typing.
pub(crate) fn note(pane: PaneId, bytes: &[u8]) {
    if !matches!(bytes, b"\x1b[I" | b"\x1b[O") {
        marks().insert(pane, ticks_since_boot());
    }
}

/// The guard's own write to a screen it has just proven leaves no editor holding hidden blanks.
pub(crate) fn keeping<T>(pane: PaneId, write: impl FnOnce() -> T) -> T {
    let before = marks().get(&pane).copied();
    let outcome = write();
    match before {
        Some(mark) => marks().insert(pane, mark),
        None => marks().remove(&pane),
    };
    outcome
}

/// Whether nobody has typed into the pane since its foreground job `leader` started.
// shortcut: keys typed ahead of the job's start are not seen; read the tty queue if that ever matters.
pub(crate) fn untouched_since(pane: PaneId, leader: u32) -> bool {
    let start = crate::platform::process_start_token;
    let last = marks().get(&pane).copied();
    start(leader)
        .zip(start(std::process::id()))
        .is_some_and(|(job, server)| unseen(last, job, server))
}

/// A job older than this server came over in a live handoff, with input nobody here saw.
fn unseen(last_input: Option<u64>, job_start: u64, server_start: u64) -> bool {
    job_start >= server_start && last_input.is_none_or(|mark| mark <= job_start)
}

#[cfg(target_os = "linux")]
fn ticks_since_boot() -> u64 {
    let mut time: libc::timespec = unsafe { std::mem::zeroed() };
    let hz = u64::try_from(unsafe { libc::sysconf(libc::_SC_CLK_TCK) });
    if unsafe { libc::clock_gettime(libc::CLOCK_BOOTTIME, &mut time) } != 0 {
        return u64::MAX;
    }
    hz.map_or(u64::MAX, |hz| {
        time.tv_sec as u64 * hz + time.tv_nsec as u64 * hz / 1_000_000_000
    })
}

/// The empty-editor proof that reads this mark exists only on Linux.
#[cfg(not(target_os = "linux"))]
fn ticks_since_boot() -> u64 {
    u64::MAX
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_someone_else_typing_after_the_job_started_counts() {
        assert!(unseen(None, 200, 100));
        assert!(unseen(Some(200), 200, 100));
        assert!(!unseen(Some(201), 200, 100));
        // Older than this server: a live handoff brought it, typed into or not.
        assert!(!unseen(None, 99, 100));

        let pane = PaneId::from_raw(u32::MAX);
        let mark = || marks().get(&pane).copied();
        note(pane, b"\x1b[I");
        note(pane, b"\x1b[O");
        assert_eq!(mark(), None);
        keeping(pane, || note(pane, b"\r"));
        assert_eq!(mark(), None);
        note(pane, b" ");
        let typed = mark().expect("typed input is marked");
        keeping(pane, || {
            std::thread::sleep(std::time::Duration::from_millis(30));
            note(pane, b"\r");
        });
        assert_eq!(mark(), Some(typed));
        marks().remove(&pane);
    }
}
