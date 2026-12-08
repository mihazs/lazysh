//! Read-only inventory of recognizable agent processes owned by this user.

use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveAgent {
    pub agent: String,
    pub pid: u32,
    pub start_time: u64,
}

/// What a hook observed of the agent process that launched it, taken at hook time because the report is spooled and
/// can be replayed after that process is gone. It is a claim to revalidate before use, never proof of a session:
/// one process may report many sessions, and a report may carry none.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessIdentity {
    pub pid: u32,
    /// The `/proc` start time, so a reused PID is told apart from the process that was observed.
    pub start_time: u64,
    pub uid: u32,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveAgents {
    pub status: String,
    pub processes: Vec<LiveAgent>,
}

#[cfg(target_os = "linux")]
pub(crate) mod linux {
    use super::{LiveAgent, LiveAgents, ProcessIdentity};
    use std::{fs, io::Read, os::unix::fs::MetadataExt, path::Path};

    // Exact executable names only. Arguments and environment are never returned.
    const PROVIDERS: &[(&str, &str)] = &[
        ("claude", "Claude Code"),
        ("codex", "Codex"),
        ("gemini", "Gemini CLI"),
        ("copilot", "GitHub Copilot CLI"),
        ("opencode", "OpenCode"),
        ("qwen", "Qwen Code"),
        ("grok", "Grok Build"),
        ("agy", "Antigravity CLI"),
        ("senpi", "Senpi"),
        ("crush", "Crush"),
        ("hermes", "Hermes Agent"),
        ("omp", "Oh My Pi"),
        ("pi", "Pi"),
    ];

    struct Stat {
        state: char,
        parent: u32,
        start: u64,
    }

    fn stat(path: &Path) -> Option<Stat> {
        let stat = fs::read_to_string(path.join("stat")).ok()?;
        let mut fields = stat.rsplit_once(") ")?.1.split_whitespace();
        let state = fields.next()?.chars().next()?;
        let parent = fields.next()?.parse().ok()?;
        let start = fields.nth(17)?.parse().ok()?;
        Some(Stat {
            state,
            parent,
            start,
        })
    }

    /// The provider an owned, live process is, read twice around its command line so a recycled PID is not mistaken.
    fn recognize(path: &Path, uid: u32) -> Option<(&'static str, Stat)> {
        if fs::metadata(path).ok()?.uid() != uid {
            return None;
        }
        let before = stat(path)?;
        if matches!(before.state, 'Z' | 'X') {
            return None;
        }
        let mut command = Vec::new();
        let file = fs::File::open(path.join("cmdline")).ok()?;
        if file.take(16_385).read_to_end(&mut command).is_err() || command.len() > 16_384 {
            return None;
        }
        let agent = provider(&command)?;
        let after = stat(path)?;
        (!matches!(after.state, 'Z' | 'X') && after.start == before.start)
            .then_some((agent, before))
    }

    /// The nearest ancestor of `from` that is a live `agent` owned by `uid`. A nearer recognised agent of another
    /// provider makes the owner ambiguous, so nothing is claimed.
    pub fn ancestor(root: &Path, from: u32, uid: u32, agent: &str) -> Option<ProcessIdentity> {
        let mut pid = from;
        for _ in 0..32 {
            if pid <= 1 {
                return None;
            }
            let path = root.join(pid.to_string());
            let Stat { parent, .. } = stat(&path)?;
            if let Some((label, found)) = recognize(&path, uid) {
                return (label == agent).then_some(ProcessIdentity {
                    pid,
                    start_time: found.start,
                    uid,
                });
            }
            pid = parent;
        }
        None
    }

    /// Whether `claim` is still, right now, the live process of `agent` it was observed to be: same owner, same PID and
    /// the same `/proc` start time, so a recycled PID, an exited process or another provider's process never matches.
    pub fn confirms(root: &Path, uid: u32, agent: &str, claim: &ProcessIdentity) -> bool {
        claim.uid == uid
            && recognize(&root.join(claim.pid.to_string()), uid)
                .is_some_and(|(label, found)| label == agent && found.start == claim.start_time)
    }

    fn provider(command: &[u8]) -> Option<&'static str> {
        let mut args = command.split(|byte| *byte == 0);
        let executable = std::str::from_utf8(args.next()?).ok()?;
        let basename = Path::new(executable).file_name()?.to_str()?;
        let name = if matches!(basename, "node" | "nodejs" | "bun") {
            let script = std::str::from_utf8(args.next()?).ok()?;
            for (path, agent) in [
                ("/@google/gemini-cli/dist/index.js", "Gemini CLI"),
                ("/@qwen-code/qwen-code/dist/index.js", "Qwen Code"),
                ("/@earendil-works/pi-coding-agent/dist/bundle/cli.js", "Pi"),
                ("/@mariozechner/pi-coding-agent/dist/cli.js", "Pi"),
                ("/@code-yeongyu/senpi/dist/bundle/cli.js", "Senpi"),
                ("/@oh-my-pi/pi-coding-agent/src/cli.ts", "Oh My Pi"),
            ] {
                if script.ends_with(path) {
                    return Some(agent);
                }
            }
            Path::new(script).file_name()?.to_str()?
        } else {
            basename
        };
        PROVIDERS
            .iter()
            .find_map(|(binary, label)| (*binary == name).then_some(*label))
    }

    pub fn scan(root: &Path, uid: u32) -> LiveAgents {
        let Ok(entries) = fs::read_dir(root) else {
            return LiveAgents {
                status: "unavailable".into(),
                processes: Vec::new(),
            };
        };
        let mut processes = Vec::new();
        let mut scanned = 0;
        let mut truncated = false;
        for entry in entries.flatten() {
            scanned += 1;
            if scanned > 100_000 {
                truncated = true;
                break;
            }
            let Some(pid) = entry
                .file_name()
                .to_str()
                .and_then(|s| s.parse::<u32>().ok())
            else {
                continue;
            };
            let Some((agent, found)) = recognize(&entry.path(), uid) else {
                continue;
            };
            if processes.len() == 100 {
                truncated = true;
                break;
            }
            processes.push(LiveAgent {
                agent: agent.into(),
                pid,
                start_time: found.start,
            });
        }
        processes.sort_by_key(|process| process.pid);
        let status = if truncated { "truncated" } else { "available" };
        LiveAgents {
            status: status.into(),
            processes,
        }
    }
}

pub fn discover() -> LiveAgents {
    #[cfg(target_os = "linux")]
    {
        linux::scan(std::path::Path::new("/proc"), unsafe { libc::geteuid() })
    }
    #[cfg(not(target_os = "linux"))]
    {
        LiveAgents {
            status: "unsupported".into(),
            processes: Vec::new(),
        }
    }
}

/// The agent process that launched this hook, when it can be named with certainty; none off Linux.
pub fn hook_process(agent: &str) -> Option<ProcessIdentity> {
    #[cfg(target_os = "linux")]
    {
        linux::ancestor(
            std::path::Path::new("/proc"),
            std::process::id(),
            unsafe { libc::geteuid() },
            agent,
        )
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = agent;
        None
    }
}

/// Whether `claim` still names the live `agent` process on this host; always false off Linux.
pub fn confirms(agent: &str, claim: &ProcessIdentity) -> bool {
    #[cfg(target_os = "linux")]
    {
        linux::confirms(
            std::path::Path::new("/proc"),
            unsafe { libc::geteuid() },
            agent,
            claim,
        )
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (agent, claim);
        false
    }
}

#[cfg(all(test, target_os = "linux"))]
pub(crate) mod tests {
    use super::{linux::ancestor, linux::scan, ProcessIdentity};
    use std::{fs, os::unix::fs::MetadataExt};

    /// Scans until the stand-in Codex `pid` is listed. Right after a spawn returns, the child has switched to its new image
    /// but the kernel has not yet published its `cmdline` (the vfork parent resumes first), so for a few tens of
    /// microseconds an exec'd agent reads as an empty command and is not recognised; the next scan sees it. On a
    /// deadline the failure says what the scans saw instead of only that the pid was missing.
    fn scan_until_seen(pid: u32, uid: u32) {
        let started = std::time::Instant::now();
        loop {
            let seen = scan(std::path::Path::new("/proc"), uid);
            if seen
                .processes
                .iter()
                .any(|process| process.pid == pid && process.agent == "Codex")
            {
                return;
            }
            assert!(
                started.elapsed() < std::time::Duration::from_secs(30),
                "after {:?} the scan of pid {pid} saw {seen:?}; /proc/{pid}/cmdline is {:?}",
                started.elapsed(),
                fs::read(format!("/proc/{pid}/cmdline")),
            );
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
    }

    #[test]
    fn an_owned_agent_process_appears_and_disappears() {
        use std::{os::unix::fs::symlink, process::Command};
        let directory = tempfile::tempdir().unwrap();
        let binary = directory.path().join("codex");
        symlink("/bin/sleep", &binary).unwrap();
        let mut child = Command::new(binary).arg("60").spawn().unwrap();
        let pid = child.id();
        let uid = unsafe { libc::geteuid() };
        scan_until_seen(pid, uid);
        child.kill().unwrap();
        child.wait().unwrap();
        // A reaped process has no /proc entry, so it must be absent at once, with no waiting.
        assert!(!scan(std::path::Path::new("/proc"), uid)
            .processes
            .iter()
            .any(|process| process.pid == pid));
    }

    #[test]
    fn only_live_exact_process_names_are_reported_without_arguments() {
        let (root, uid) = proc_tree(&[
            (101, 0, 'S', b"/bin/codex\0secret-token\0".as_slice(), 987),
            (102, 0, 'S', b"node\0/usr/bin/gemini\0secret\0", 987),
            (103, 0, 'S', b"/bin/codex-helper\0", 987),
            (104, 0, 'Z', b"/bin/claude\0", 987),
            (
                105,
                0,
                'S',
                b"node\0/opt/node_modules/@code-yeongyu/senpi/dist/bundle/cli.js\0",
                987,
            ),
            (
                106,
                0,
                'S',
                b"bun\0/opt/node_modules/@oh-my-pi/pi-coding-agent/src/cli.ts\0",
                987,
            ),
            (107, 0, 'S', b"/usr/bin/agy\0", 987),
        ]);
        let result = scan(root.path(), uid);
        assert_eq!(result.status, "available");
        assert_eq!(
            result
                .processes
                .iter()
                .map(|p| (p.pid, p.agent.as_str(), p.start_time))
                .collect::<Vec<_>>(),
            vec![
                (101, "Codex", 987),
                (102, "Gemini CLI", 987),
                (105, "Senpi", 987),
                (106, "Oh My Pi", 987),
                (107, "Antigravity CLI", 987)
            ]
        );
        assert!(!serde_json::to_string(&result).unwrap().contains("secret"));
        assert!(scan(root.path(), uid.wrapping_add(1)).processes.is_empty());
    }

    /// A fake `/proc` with `(pid, parent, state, command, start)` entries, owned by the current user.
    pub(crate) fn proc_tree(entries: &[(u32, u32, char, &[u8], u64)]) -> (tempfile::TempDir, u32) {
        let root = tempfile::tempdir().unwrap();
        for (pid, parent, state, command, start) in entries {
            let path = root.path().join(pid.to_string());
            fs::create_dir(&path).unwrap();
            fs::write(path.join("cmdline"), command).unwrap();
            fs::write(
                path.join("stat"),
                format!(
                    "{pid} (x) {state} {parent} {} {start}",
                    vec!["0"; 17].join(" ")
                ),
            )
            .unwrap();
        }
        let uid = fs::metadata(root.path()).unwrap().uid();
        (root, uid)
    }

    #[test]
    fn a_hook_names_the_nearest_ancestor_that_is_its_agent_with_the_start_time() {
        let (root, uid) = proc_tree(&[
            (10, 1, 'S', b"/bin/claude\0", 700),
            (20, 10, 'S', b"/bin/sh\0-c\0hook\0", 800),
            (30, 20, 'S', b"lazysh-agent\0ingest\0", 900),
        ]);
        assert_eq!(
            ancestor(root.path(), 30, uid, "Claude Code"),
            Some(ProcessIdentity {
                pid: 10,
                start_time: 700,
                uid
            })
        );
    }

    #[test]
    fn a_hook_claims_no_process_without_exact_evidence() {
        let (root, uid) = proc_tree(&[
            (10, 1, 'S', b"/bin/claude\0", 700),
            (20, 10, 'S', b"/bin/codex\0", 800),
            (30, 20, 'S', b"lazysh-agent\0", 900),
            (40, 1, 'Z', b"/bin/claude\0", 700),
            (50, 40, 'S', b"lazysh-agent\0", 900),
            (60, 1, 'S', b"/bin/sh\0", 700),
            (70, 60, 'S', b"lazysh-agent\0", 900),
        ]);
        // A nearer agent of another provider makes the owner ambiguous.
        assert_eq!(ancestor(root.path(), 30, uid, "Claude Code"), None);
        // An exited agent, no agent at all, a missing process and another owner are never claimed.
        assert_eq!(ancestor(root.path(), 50, uid, "Claude Code"), None);
        assert_eq!(ancestor(root.path(), 70, uid, "Claude Code"), None);
        assert_eq!(ancestor(root.path(), 999, uid, "Claude Code"), None);
        assert_eq!(
            ancestor(root.path(), 20, uid.wrapping_add(1), "Codex"),
            None
        );
    }
}
