//! Read-only inventory of recognizable agent processes owned by this user.

use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveAgent {
    pub agent: String,
    pub pid: u32,
    pub start_time: u64,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveAgents {
    pub status: String,
    pub processes: Vec<LiveAgent>,
}

/// Reported processes are capped here; scanning stops after this many entries of the process table.
const MAX_PROCESSES: usize = 100;
const MAX_SCANNED: usize = 100_000;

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

/// The agent whose executable is called exactly `basename`.
fn named(basename: &str) -> Option<&'static str> {
    PROVIDERS
        .iter()
        .find_map(|(binary, label)| (*binary == basename).then_some(*label))
}

fn report(mut processes: Vec<LiveAgent>, truncated: bool) -> LiveAgents {
    processes.sort_by_key(|process| process.pid);
    LiveAgents {
        status: if truncated { "truncated" } else { "available" }.into(),
        processes,
    }
}

/// Probes each process id for `(agent, start time)`, keeping the bounds every scan shares.
#[cfg(any(target_os = "macos", windows))]
fn collect(pids: Vec<u32>, probe: impl Fn(u32) -> Option<(&'static str, u64)>) -> LiveAgents {
    let mut processes = Vec::new();
    let mut truncated = pids.len() > MAX_SCANNED;
    for pid in pids.into_iter().take(MAX_SCANNED) {
        let Some((agent, start_time)) = probe(pid) else {
            continue;
        };
        if processes.len() == MAX_PROCESSES {
            truncated = true;
            break;
        }
        processes.push(LiveAgent {
            agent: agent.into(),
            pid,
            start_time,
        });
    }
    report(processes, truncated)
}

fn unavailable() -> LiveAgents {
    LiveAgents {
        status: "unavailable".into(),
        processes: Vec::new(),
    }
}

#[cfg(target_os = "linux")]
mod linux {
    use super::{LiveAgent, LiveAgents};
    use std::{fs, io::Read, os::unix::fs::MetadataExt, path::Path};

    fn identity(path: &Path) -> Option<(char, u64)> {
        let stat = fs::read_to_string(path.join("stat")).ok()?;
        let mut fields = stat.rsplit_once(") ")?.1.split_whitespace();
        let state = fields.next()?.chars().next()?;
        let start = fields.nth(18)?.parse().ok()?;
        Some((state, start))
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
        super::named(name)
    }

    pub fn scan(root: &Path, uid: u32) -> LiveAgents {
        let Ok(entries) = fs::read_dir(root) else {
            return super::unavailable();
        };
        let mut processes = Vec::new();
        let mut scanned = 0;
        let mut truncated = false;
        for entry in entries.flatten() {
            scanned += 1;
            if scanned > super::MAX_SCANNED {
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
            let path = entry.path();
            if entry
                .metadata()
                .ok()
                .is_none_or(|metadata| metadata.uid() != uid)
            {
                continue;
            }
            let Some((state, start_time)) = identity(&path) else {
                continue;
            };
            if matches!(state, 'Z' | 'X') {
                continue;
            }
            let mut command = Vec::new();
            let Ok(file) = fs::File::open(path.join("cmdline")) else {
                continue;
            };
            if file.take(16_385).read_to_end(&mut command).is_err() || command.len() > 16_384 {
                continue;
            }
            let Some(agent) = provider(&command) else {
                continue;
            };
            if !identity(&path)
                .is_some_and(|(state, start)| !matches!(state, 'Z' | 'X') && start == start_time)
            {
                continue;
            }
            if processes.len() == super::MAX_PROCESSES {
                truncated = true;
                break;
            }
            processes.push(LiveAgent {
                agent: agent.into(),
                pid,
                start_time,
            });
        }
        super::report(processes, truncated)
    }
}

/// macOS: libproc gives the user, the start time and the executable path without reading arguments or environment.
#[cfg(target_os = "macos")]
mod macos {
    use super::LiveAgents;
    use std::{ffi::c_void, mem, path::Path};

    const PROC_ALL_PIDS: u32 = 1;

    pub type Owner = u32;

    pub fn current_owner() -> Owner {
        unsafe { libc::geteuid() }
    }

    fn pids() -> Option<Vec<libc::pid_t>> {
        // The table can grow between the size query and the read, so keep slack and retry while the buffer fills.
        let needed = unsafe { libc::proc_listpids(PROC_ALL_PIDS, 0, std::ptr::null_mut(), 0) };
        if needed <= 0 {
            return None;
        }
        let mut capacity = needed as usize / mem::size_of::<libc::pid_t>() + 64;
        for _ in 0..8 {
            let mut pids = vec![0 as libc::pid_t; capacity];
            let bytes = (pids.len() * mem::size_of::<libc::pid_t>()) as libc::c_int;
            let returned = unsafe {
                libc::proc_listpids(PROC_ALL_PIDS, 0, pids.as_mut_ptr().cast::<c_void>(), bytes)
            };
            if returned <= 0 {
                return None;
            }
            if returned < bytes {
                pids.truncate(returned as usize / mem::size_of::<libc::pid_t>());
                return Some(pids);
            }
            capacity *= 2;
        }
        None
    }

    /// `(user, start time in microseconds, still running)` of a process, or `None` when it is gone or unreadable.
    fn identity(pid: libc::pid_t) -> Option<(u32, u64, bool)> {
        let mut info: libc::proc_bsdinfo = unsafe { mem::zeroed() };
        let size = mem::size_of::<libc::proc_bsdinfo>() as libc::c_int;
        let read = unsafe {
            libc::proc_pidinfo(
                pid,
                libc::PROC_PIDTBSDINFO,
                0,
                (&mut info as *mut libc::proc_bsdinfo).cast::<c_void>(),
                size,
            )
        };
        (read == size).then(|| {
            (
                info.pbi_uid,
                info.pbi_start_tvsec * 1_000_000 + info.pbi_start_tvusec,
                info.pbi_status != libc::SZOMB,
            )
        })
    }

    fn executable(pid: libc::pid_t) -> Option<String> {
        let mut path = vec![0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
        let length = unsafe {
            libc::proc_pidpath(pid, path.as_mut_ptr().cast::<c_void>(), path.len() as u32)
        };
        let path = std::str::from_utf8(path.get(..usize::try_from(length).ok()?)?).ok()?;
        Some(Path::new(path).file_name()?.to_str()?.to_owned())
    }

    pub fn scan(owner: Owner) -> LiveAgents {
        let Some(pids) = pids() else {
            return super::unavailable();
        };
        super::collect(
            pids.into_iter()
                .filter_map(|pid| u32::try_from(pid).ok().filter(|pid| *pid > 0))
                .collect(),
            |pid| {
                let pid = pid as libc::pid_t;
                let (uid, start_time, running) = identity(pid)?;
                if uid != owner || !running {
                    return None;
                }
                let agent = executable(pid).as_deref().and_then(super::named)?;
                // A pid reused between the two reads would pair this name with another process's start.
                (identity(pid) == Some((uid, start_time, true))).then_some((agent, start_time))
            },
        )
    }
}

/// Windows: the Toolhelp snapshot of `nested_agent` lists process ids; each is opened with limited query rights, so another user's
/// protected process is skipped. The image path, creation time and owner SID come from the opened process, so
/// they describe one process even if the id is reused. No command line or environment is read.
#[cfg(windows)]
mod windows {
    use super::LiveAgents;
    use windows_sys::Win32::{
        Foundation::{CloseHandle, FILETIME, HANDLE},
        Security::{GetTokenInformation, TokenUser, TOKEN_QUERY, TOKEN_USER},
        System::Threading::{
            GetCurrentProcess, GetExitCodeProcess, GetProcessTimes, OpenProcess, OpenProcessToken,
            QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
        },
    };

    /// A binary SID: revision, sub-authority count, 6 authority bytes, then 4 bytes per sub-authority.
    pub type Owner = Vec<u8>;

    const STILL_ACTIVE: u32 = 259;

    /// The SID of the user who owns `process`.
    fn owner_of(process: HANDLE) -> Option<Owner> {
        // SAFETY: the token handle is closed once; the buffer is 8-aligned and larger than a `TOKEN_USER` plus the
        // longest SID (68 bytes), and the SID is read only within the length its own header states.
        unsafe {
            let mut token = std::ptr::null_mut();
            if OpenProcessToken(process, TOKEN_QUERY, &mut token) == 0 {
                return None;
            }
            let mut buffer = [0u64; 64];
            let mut length = 0;
            let read = GetTokenInformation(
                token,
                TokenUser,
                buffer.as_mut_ptr().cast(),
                512,
                &mut length,
            );
            CloseHandle(token);
            if read == 0 {
                return None;
            }
            let sid = (*buffer.as_ptr().cast::<TOKEN_USER>()).User.Sid as *const u8;
            Some(std::slice::from_raw_parts(sid, 8 + 4 * usize::from(*sid.add(1))).to_vec())
        }
    }

    pub fn current_owner() -> Owner {
        owner_of(unsafe { GetCurrentProcess() }).unwrap_or_default()
    }

    /// The agent name from an image path: `C:\\bin\\Codex.EXE` is `codex`.
    fn agent_of(path: &str) -> Option<&'static str> {
        let file = path.rsplit(['\\', '/']).next()?.to_ascii_lowercase();
        super::named(file.strip_suffix(".exe").unwrap_or(&file))
    }

    /// `(agent, creation time in 100 ns units since 1601)` of a running agent process owned by `owner`.
    fn agent_process(pid: u32, owner: &[u8]) -> Option<(&'static str, u64)> {
        // SAFETY: the process handle is closed once; every out-pointer is a live local of the type the call fills.
        unsafe {
            let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if process.is_null() {
                return None;
            }
            let found = (|| {
                let mut path = vec![0u16; 4096];
                let mut length = path.len() as u32;
                if QueryFullProcessImageNameW(process, 0, path.as_mut_ptr(), &mut length) == 0 {
                    return None;
                }
                let agent = agent_of(&String::from_utf16_lossy(&path[..length as usize]))?;
                let mut exit = 0;
                if owner_of(process)? != owner
                    || GetExitCodeProcess(process, &mut exit) == 0
                    || exit != STILL_ACTIVE
                {
                    return None;
                }
                let zero = FILETIME {
                    dwLowDateTime: 0,
                    dwHighDateTime: 0,
                };
                let [mut created, mut ended, mut kernel, mut user] = [zero; 4];
                if GetProcessTimes(process, &mut created, &mut ended, &mut kernel, &mut user) == 0 {
                    return None;
                }
                Some((
                    agent,
                    u64::from(created.dwHighDateTime) << 32 | u64::from(created.dwLowDateTime),
                ))
            })();
            CloseHandle(process);
            found
        }
    }

    pub fn scan(owner: &[u8]) -> LiveAgents {
        let Some(entries) = crate::nested_agent::windows::snapshot_entries() else {
            return super::unavailable();
        };
        super::collect(entries.into_iter().map(|(pid, ..)| pid).collect(), |pid| {
            agent_process(pid, owner)
        })
    }

    #[cfg(test)]
    mod tests {
        use super::agent_of;

        #[test]
        fn an_image_path_names_its_agent_by_exact_executable_without_case_or_extension() {
            assert_eq!(agent_of(r"C:\Users\a\bin\Codex.EXE"), Some("Codex"));
            assert_eq!(agent_of("C:/tools/claude.exe"), Some("Claude Code"));
            assert_eq!(agent_of(r"C:\bin\codex-helper.exe"), None);
            assert_eq!(agent_of(r"C:\codex\node.exe"), None);
            assert_eq!(agent_of(""), None);
        }
    }
}

pub fn discover() -> LiveAgents {
    #[cfg(target_os = "linux")]
    {
        linux::scan(std::path::Path::new("/proc"), unsafe { libc::geteuid() })
    }
    #[cfg(target_os = "macos")]
    {
        macos::scan(macos::current_owner())
    }
    #[cfg(windows)]
    {
        windows::scan(&windows::current_owner())
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
    {
        LiveAgents {
            status: "unsupported".into(),
            processes: Vec::new(),
        }
    }
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::linux::scan;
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
        let root = tempfile::tempdir().unwrap();
        for (pid, command, state) in [
            (101, b"/bin/codex\0secret-token\0".as_slice(), 'S'),
            (102, b"node\0/usr/bin/gemini\0secret\0", 'S'),
            (103, b"/bin/codex-helper\0", 'S'),
            (104, b"/bin/claude\0", 'Z'),
            (
                105,
                b"node\0/opt/node_modules/@code-yeongyu/senpi/dist/bundle/cli.js\0",
                'S',
            ),
            (
                106,
                b"bun\0/opt/node_modules/@oh-my-pi/pi-coding-agent/src/cli.ts\0",
                'S',
            ),
            (107, b"/usr/bin/agy\0", 'S'),
        ] {
            let path = root.path().join(pid.to_string());
            fs::create_dir(&path).unwrap();
            fs::write(path.join("cmdline"), command).unwrap();
            fs::write(
                path.join("stat"),
                format!("{pid} (a name) {state} {} 987", vec!["0"; 18].join(" ")),
            )
            .unwrap();
        }
        let uid = fs::metadata(root.path()).unwrap().uid();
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
}

/// The real process table on a macOS or Windows runner: an owned stand-in agent appears, keeps one identity while
/// it runs, is absent for another user and disappears when it exits.
#[cfg(any(target_os = "macos", windows))]
#[cfg(test)]
mod real_process_table_tests {
    use super::*;
    #[cfg(target_os = "macos")]
    use macos as os;
    #[cfg(windows)]
    use windows as os;

    const STAND_IN: &str = "LAZYSH_LIVE_AGENTS_STAND_IN";

    /// Runs only as the stand-in child below: the copy of this test binary named like an agent waits here.
    #[test]
    fn stand_in_agent_waits_when_started_as_one() {
        if std::env::var_os(STAND_IN).is_some() {
            std::thread::sleep(std::time::Duration::from_secs(120));
        }
    }

    fn scan(owner: &os::Owner) -> LiveAgents {
        #[cfg(target_os = "macos")]
        return os::scan(*owner);
        #[cfg(windows)]
        os::scan(owner)
    }

    fn other_owner(owner: &os::Owner) -> os::Owner {
        #[cfg(target_os = "macos")]
        return owner.wrapping_add(1);
        #[cfg(windows)]
        {
            let _ = owner;
            // S-1-5-18, the local SYSTEM account.
            vec![1, 1, 0, 0, 0, 0, 0, 5, 18, 0, 0, 0]
        }
    }

    fn start_of(owner: &os::Owner, pid: u32) -> Option<u64> {
        scan(owner)
            .processes
            .iter()
            .find(|p| p.pid == pid && p.agent == "Codex")
            .map(|p| p.start_time)
    }

    #[test]
    fn an_owned_agent_process_appears_keeps_its_identity_and_disappears() {
        let directory = tempfile::tempdir().unwrap();
        // Copied, not linked: the reported executable is the file the process runs, not the name it was started by.
        let binary = directory
            .path()
            .join(if cfg!(windows) { "codex.exe" } else { "codex" });
        std::fs::copy(std::env::current_exe().unwrap(), &binary).unwrap();
        let mut child = std::process::Command::new(&binary)
            .args([
                "--exact",
                "live_agents::real_process_table_tests::stand_in_agent_waits_when_started_as_one",
            ])
            .env(STAND_IN, "1")
            .spawn()
            .unwrap();
        let pid = child.id();
        let owner = os::current_owner();
        let started = std::time::Instant::now();
        let start_time = loop {
            if let Some(start) = start_of(&owner, pid) {
                break start;
            }
            assert!(
                started.elapsed() < std::time::Duration::from_secs(30),
                "the scan never listed pid {pid}: {:?}",
                scan(&owner)
            );
            std::thread::sleep(std::time::Duration::from_millis(20));
        };
        assert_ne!(start_time, 0);
        // The pair (pid, start time) is what tells a reused pid from the process before it.
        assert_eq!(start_of(&owner, pid), Some(start_time));
        assert!(scan(&other_owner(&owner))
            .processes
            .iter()
            .all(|p| p.pid != pid));
        child.kill().unwrap();
        child.wait().unwrap();
        assert_eq!(start_of(&owner, pid), None);
    }
}
