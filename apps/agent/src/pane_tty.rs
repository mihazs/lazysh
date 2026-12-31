//! The controlling terminal of the agent a hook reports for. A plain SSH shell, a Mosh or ET session and a local session
//! have no multiplexer pane, so the session's own PTY is the only place input can go, and it reaches the agent only while
//! the agent is that PTY's foreground process group. This records which PTY the agent's process chain is attached to, with
//! the process group and start time that identify it; the host proves the foreground group and re-checks both before a write.

use lazysh_common::tty_device as device;
use serde::{Deserialize, Serialize};

/// The terminal the agent owns, as the hook's ancestor chain shows it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaneTty {
    /// `pts/<n>` for a pseudo-terminal or `tty<n>` for a virtual console: the device under `/dev`.
    pub device: String,
    /// The agent's process group, the one the terminal's foreground group must equal for a write to reach it.
    pub pgrp: u32,
    /// The agent's start time in clock ticks since boot: a reused pid or pgrp names another process.
    pub start: u64,
}

impl PaneTty {
    pub(crate) fn valid(&self) -> bool {
        let number = |digits: &str, max| {
            (1..=max).contains(&digits.len())
                && digits.bytes().all(|byte| byte.is_ascii_digit())
                && (digits == "0" || !digits.starts_with('0'))
        };
        let device = match self.device.strip_prefix("pts/") {
            Some(index) => number(index, 7),
            None => self
                .device
                .strip_prefix("tty")
                .is_some_and(|index| number(index, 2)),
        };
        device && self.pgrp > 0
    }
}

/// The fields of `/proc/<pid>/stat` the chain walk needs.
#[derive(Debug, PartialEq, Eq)]
struct Stat {
    parent: u32,
    pgrp: u32,
    tty: u64,
    start: u64,
}

/// `comm` is parenthesised and may hold spaces and parentheses, so the numbered fields start after the last `)`.
fn parse_stat(text: &str) -> Option<Stat> {
    let fields: Vec<&str> = text[text.rfind(')')? + 1..].split_whitespace().collect();
    Some(Stat {
        parent: fields.get(1)?.parse().ok()?,
        pgrp: fields.get(2)?.parse().ok()?,
        tty: fields.get(4)?.parse().ok()?,
        start: fields.get(19)?.parse().ok()?,
    })
}

/// The terminal of the nearest ancestor of `start` that has one, walking `stat_of(pid)`; a loop or a chain too deep ends it.
fn walk(start: u32, stat_of: impl Fn(u32) -> Option<String>) -> Option<PaneTty> {
    let mut pid = start;
    for _ in 0..64 {
        if pid <= 1 {
            return None;
        }
        let stat = parse_stat(&stat_of(pid)?)?;
        if stat.tty != 0 {
            return Some(PaneTty {
                device: device(stat.tty)?,
                pgrp: stat.pgrp,
                start: stat.start,
            })
            .filter(PaneTty::valid);
        }
        pid = stat.parent;
    }
    None
}

/// The terminal of `pid` or of its nearest ancestor that has one.
#[cfg(target_os = "linux")]
pub(crate) fn of(pid: u32) -> Option<PaneTty> {
    walk(pid, |pid| {
        std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()
    })
}

#[cfg(all(unix, not(target_os = "linux")))]
pub(crate) fn of(_: u32) -> Option<PaneTty> {
    None
}

/// Whether a report in `pane` can only be addressed by its own terminal: no multiplexer names a pane for it.
pub(crate) fn addressed_by_tty(pane: Option<&str>) -> bool {
    pane.is_none_or(|pane| pane.starts_with("lazysh:"))
}

/// Whether the terminal is out of line editing, as an interactive agent's UI holds it. A one-shot run typed at a shell
/// (`claude -p`, `codex exec`) leaves it on, and input written there would wait for the shell to read it.
#[cfg(target_os = "linux")]
fn raw(device: &str) -> bool {
    use std::os::{fd::AsRawFd, unix::fs::OpenOptionsExt};
    let Ok(tty) = std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOCTTY | libc::O_NONBLOCK)
        .open(format!("/dev/{device}"))
    else {
        return false;
    };
    let mut mode = std::mem::MaybeUninit::<libc::termios>::uninit();
    // SAFETY: the descriptor is open, and `mode` is read only after tcgetattr filled it.
    unsafe {
        libc::tcgetattr(tty.as_raw_fd(), mode.as_mut_ptr()) == 0
            && mode.assume_init().c_lflag & libc::ICANON == 0
    }
}

#[cfg(not(target_os = "linux"))]
fn raw(_: &str) -> bool {
    false
}

/// The terminal to record for a report in `pane`. A terminal lazysh launched runs the command the person reviewed; a
/// shell they typed the agent into (no pane at all) records it only while the agent's UI holds that terminal.
pub fn report_tty(pane: Option<&str>) -> Option<PaneTty> {
    addressed_by_tty(pane)
        .then(pane_tty)
        .flatten()
        .filter(|tty| pane.is_some() || raw(&tty.device))
}

/// The terminal this hook's parent chain is attached to: absent off Linux, and where the chain has no terminal.
pub fn pane_tty() -> Option<PaneTty> {
    #[cfg(target_os = "linux")]
    {
        // SAFETY: getppid takes no arguments and cannot fail.
        let parent = unsafe { libc::getppid() } as u32;
        of(parent)
    }
    #[cfg(not(target_os = "linux"))]
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stat(comm: &str, parent: u32, pgrp: u32, tty: u64, start: u64) -> String {
        format!(
            "1 ({comm}) S {parent} {pgrp} 1 {tty} {pgrp} 0 0 0 0 0 0 0 0 0 20 0 1 0 {start} 0 0"
        )
    }

    #[test]
    fn parses_a_name_with_spaces_and_parentheses() {
        assert_eq!(
            parse_stat(&stat("a) S 9 (b", 7, 8, 34817, 99)),
            Some(Stat {
                parent: 7,
                pgrp: 8,
                tty: 34817,
                start: 99
            })
        );
        assert_eq!(parse_stat("1 (short) S 1"), None);
    }

    #[test]
    fn names_pseudo_terminals_and_consoles_only() {
        assert_eq!(device(34817).as_deref(), Some("pts/1"));
        assert_eq!(device(136 << 8).as_deref(), Some("pts/0"));
        // pts/300 is minor 44 of major 137: each pts major holds 256 terminals.
        assert_eq!(device((137 << 8) | 44).as_deref(), Some("pts/300"));
        assert_eq!(device((4 << 8) | 2).as_deref(), Some("tty2"));
        assert_eq!(device(0), None);
        assert_eq!(device(5 << 8 | 1), None);
    }

    #[test]
    fn the_nearest_ancestor_with_a_terminal_names_it() {
        let table = |pid| match pid {
            30 => Some(stat("sh", 20, 20, 0, 3)),
            20 => Some(stat("claude", 10, 20, 34818, 2)),
            10 => Some(stat("bash", 1, 10, 34818, 1)),
            _ => None,
        };
        assert_eq!(
            walk(30, table),
            Some(PaneTty {
                device: "pts/2".into(),
                pgrp: 20,
                start: 2
            })
        );
        assert_eq!(
            walk(30, |_| Some(stat("x", 30, 30, 0, 1))),
            None,
            "a loop ends"
        );
        assert_eq!(
            walk(30, |_| Some(stat("x", 1, 30, 0, 1))),
            None,
            "no terminal"
        );
    }
}
