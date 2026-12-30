//! Read-only inventory of recognizable agent processes owned by this user.

use serde::{Deserialize, Serialize};
use std::path::Path;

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

impl ProcessIdentity {
    pub(crate) fn from_store(row: &rusqlite::Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            pid: row.get(0)?,
            start_time: row.get::<_, i64>(1)? as u64,
            uid: row.get(2)?,
        })
    }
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

// Exact executable names and script paths only. Arguments and environment are never returned.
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
    ("cursor-agent", "Cursor CLI"),
    ("droid", "Droid"),
    ("amp", "Amp"),
    ("cline", "Cline CLI"),
    // Kimi Code renames its process to this.
    ("kimi-code", "Kimi Code"),
    ("devin", "Devin CLI"),
    ("openclaw", "OpenClaw"),
    // Its own label: an OpenCode report must never be matched to a v2 process.
    ("opencode2", "OpenCode v2"),
];

/// The agent whose executable is called exactly `basename`.
fn named(basename: &str) -> Option<&'static str> {
    PROVIDERS
        .iter()
        .find_map(|(binary, label)| (*binary == basename).then_some(*label))
}

/// Published entry points of agents that a package manager's shim passes to `node` or `bun` by path.
const SCRIPTS: &[(&str, &str)] = &[
    ("/@google/gemini-cli/bundle/gemini.js", "Gemini CLI"),
    ("/@google/gemini-cli/dist/index.js", "Gemini CLI"),
    ("/@qwen-code/qwen-code/cli-entry.js", "Qwen Code"),
    ("/@qwen-code/qwen-code/dist/index.js", "Qwen Code"),
    ("/@earendil-works/pi-coding-agent/dist/bundle/cli.js", "Pi"),
    ("/@mariozechner/pi-coding-agent/dist/cli.js", "Pi"),
    ("/@code-yeongyu/senpi/dist/bundle/cli.js", "Senpi"),
    ("/@oh-my-pi/pi-coding-agent/dist/cli.js", "Oh My Pi"),
    ("/@oh-my-pi/pi-coding-agent/src/cli.ts", "Oh My Pi"),
    ("/node_modules/openclaw/openclaw.mjs", "OpenClaw"),
];

fn runtime(name: &str) -> bool {
    matches!(name, "node" | "nodejs" | "bun")
}

/// The agent a command line runs: an agent executable, or a JavaScript runtime running an agent's script.
fn of_command<'a>(mut args: impl Iterator<Item = &'a str>) -> Option<&'static str> {
    let basename = Path::new(args.next()?).file_name()?.to_str()?;
    let name = if runtime(basename) {
        let script = args.next()?;
        if let Some((_, agent)) = SCRIPTS.iter().find(|(path, _)| script.ends_with(path)) {
            return Some(agent);
        }
        Path::new(script).file_name()?.to_str()?
    } else if basename == "agent" {
        // Cursor CLI's `agent` alias runs its bundled node under the name it was started by.
        let script = args.find(|argument| !argument.starts_with('-'))?;
        return (script.contains("/cursor-agent/versions/") && script.ends_with("/index.js"))
            .then_some("Cursor CLI");
    } else {
        basename
    };
    named(name)
}

/// macOS and Windows name a process by its image; only a JavaScript runtime's arguments are then read.
#[cfg(any(target_os = "macos", windows, test))]
fn of_image(image: &str, arguments: impl FnOnce() -> Option<Vec<String>>) -> Option<&'static str> {
    if !runtime(image) {
        return named(image);
    }
    of_command(arguments()?.iter().map(String::as_str))
}

/// The argument vector in a macOS `KERN_PROCARGS2` block: the count, the executable path and its NUL padding, then
/// the arguments. The environment that follows them is not parsed.
#[cfg(any(target_os = "macos", test))]
fn procargs(block: &[u8]) -> Option<Vec<String>> {
    let count = i32::from_ne_bytes(block.get(..4)?.try_into().ok()?);
    let rest = &block[4..];
    let rest = &rest[rest.iter().position(|byte| *byte == 0)?..];
    let rest = &rest[rest.iter().position(|byte| *byte != 0)?..];
    Some(
        rest.split(|byte| *byte == 0)
            .take(usize::try_from(count).ok()?)
            .map(|argument| String::from_utf8_lossy(argument).into_owned())
            .collect(),
    )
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
pub(crate) mod linux {
    use super::{LiveAgent, LiveAgents, ProcessIdentity};
    use std::{collections::HashSet, fs, io::Read, os::unix::fs::MetadataExt, path::Path};

    #[derive(Clone, Debug, PartialEq, Eq)]
    struct Stat {
        state: char,
        parent: u32,
        pgrp: u32,
        tty: u64,
        foreground: i32,
        start: u64,
    }

    fn stat(path: &Path) -> Option<Stat> {
        let stat = fs::read_to_string(path.join("stat")).ok()?;
        let mut fields = stat.rsplit_once(") ")?.1.split_whitespace();
        let state = fields.next()?.chars().next()?;
        let parent = fields.next()?.parse().ok()?;
        let pgrp = fields.next()?.parse().ok()?;
        let tty = fields.nth(1)?.parse::<i64>().ok()? as u64;
        let foreground = fields.next()?.parse().ok()?;
        let start = fields.nth(13)?.parse().ok()?;
        Some(Stat {
            state,
            parent,
            pgrp,
            tty,
            foreground,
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

    /// Verify a live Claude hook ancestor as a foreground descendant of the
    /// exact tmux pane root. The root can be Claude itself or an owned wrapper.
    pub fn tmux_claude(
        root: &Path,
        uid: u32,
        claim: &ProcessIdentity,
        pane_pid: u32,
        pane_tty: &str,
    ) -> Option<u64> {
        if claim.uid != uid || pane_pid <= 1 {
            return None;
        }
        let chain = || {
            let process = root.join(claim.pid.to_string());
            let (label, agent) = recognize(&process, uid)?;
            if label != "Claude Code"
                || agent.start != claim.start_time
                || matches!(agent.state, 'T' | 't')
                || i32::try_from(agent.pgrp).ok() != Some(agent.foreground)
                || agent.pgrp == 0
                || lazysh_common::tty_device(agent.tty).as_deref() != Some(pane_tty)
            {
                return None;
            }
            let mut result = vec![(claim.pid, agent.start, agent.parent)];
            let mut pid = claim.pid;
            for _ in 0..32 {
                if pid == pane_pid {
                    return Some(result);
                }
                pid = result.last()?.2;
                if pid <= 1 || result.iter().any(|entry| entry.0 == pid) {
                    return None;
                }
                let path = root.join(pid.to_string());
                if fs::metadata(&path).ok()?.uid() != uid {
                    return None;
                }
                let next = stat(&path)?;
                if matches!(next.state, 'Z' | 'X') {
                    return None;
                }
                result.push((pid, next.start, next.parent));
            }
            None
        };
        let first = chain()?;
        (chain()? == first).then(|| first.last().unwrap().1)
    }

    fn provider(command: &[u8]) -> Option<&'static str> {
        super::of_command(
            command
                .split(|byte| *byte == 0)
                .map_while(|argument| std::str::from_utf8(argument).ok()),
        )
    }

    /// Whether a recognized process is a JavaScript runtime, so the agent it was recognized as is a script.
    fn runs_script(path: &Path) -> bool {
        fs::read(path.join("cmdline")).is_ok_and(|command| {
            let executable = command.split(|byte| *byte == 0).next().unwrap_or_default();
            let name = executable.rsplit(|byte| *byte == b'/').next();
            matches!(name, Some(b"node" | b"nodejs" | b"bun"))
        })
    }

    pub fn scan(root: &Path, uid: u32) -> LiveAgents {
        let Ok(entries) = fs::read_dir(root) else {
            return super::unavailable();
        };
        let mut found = Vec::new();
        // `(parent, agent)` of every recognized process that is not a script.
        let mut natives = HashSet::new();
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
            let Some((agent, stat)) = recognize(&entry.path(), uid) else {
                continue;
            };
            let script = runs_script(&entry.path());
            if !script {
                natives.insert((stat.parent, agent));
            }
            found.push((agent, pid, stat.start, script));
        }
        // A package loader (npm Codex and Copilot CLI) stays as the parent of the native binary it started: that is
        // one session, listed as the binary, which is also the process its hooks name.
        found.retain(|&(agent, pid, _, script)| !(script && natives.contains(&(pid, agent))));
        truncated |= found.len() > super::MAX_PROCESSES;
        let processes = found
            .into_iter()
            .take(super::MAX_PROCESSES)
            .map(|(agent, pid, start_time, _)| LiveAgent {
                agent: agent.into(),
                pid,
                start_time,
            })
            .collect();
        super::report(processes, truncated)
    }
}

/// macOS: libproc gives the user, the start time and the executable path. Arguments are read for `node` and `bun`
/// only, to see which script they run.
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

    fn arguments(pid: libc::pid_t) -> Option<Vec<String>> {
        let sysctl = |name: &mut [libc::c_int], value: *mut c_void, size: &mut usize| {
            // SAFETY: `value` points to at least `size` writable bytes, and nothing is set.
            unsafe {
                libc::sysctl(
                    name.as_mut_ptr(),
                    name.len() as u32,
                    value,
                    size,
                    std::ptr::null_mut(),
                    0,
                ) == 0
            }
        };
        let mut limit: libc::c_int = 0;
        let mut size = mem::size_of::<libc::c_int>();
        let limit_name = &mut [libc::CTL_KERN, libc::KERN_ARGMAX];
        if !sysctl(
            limit_name,
            (&mut limit as *mut libc::c_int).cast(),
            &mut size,
        ) {
            return None;
        }
        // A smaller buffer than the limit would be filled from the end of the block, without the arguments.
        let mut block = vec![0u8; usize::try_from(limit).ok()?];
        let mut size = block.len();
        let block_name = &mut [libc::CTL_KERN, libc::KERN_PROCARGS2, pid];
        if !sysctl(block_name, block.as_mut_ptr().cast(), &mut size) {
            return None;
        }
        super::procargs(block.get(..size)?)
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
                let agent = super::of_image(&executable(pid)?, || arguments(pid))?;
                // A pid reused between the two reads would pair this name with another process's start.
                (identity(pid) == Some((uid, start_time, true))).then_some((agent, start_time))
            },
        )
    }
}

/// Windows: the Toolhelp snapshot of `nested_agent` lists process ids; each is opened with limited query rights, so another user's
/// protected process is skipped. The image path, creation time and owner SID come from the opened process, so
/// they describe one process even if the id is reused. The command line is read for `node` and `bun` only, to see
/// which script they run; the environment is never read.
#[cfg(windows)]
mod windows {
    use super::LiveAgents;
    use windows_sys::{
        Wdk::System::Threading::{NtQueryInformationProcess, ProcessCommandLineInformation},
        Win32::{
            Foundation::{CloseHandle, LocalFree, FILETIME, HANDLE, UNICODE_STRING},
            Security::{GetTokenInformation, TokenUser, TOKEN_QUERY, TOKEN_USER},
            System::Threading::{
                GetCurrentProcess, GetExitCodeProcess, GetProcessTimes, OpenProcess,
                OpenProcessToken, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
            },
            UI::Shell::CommandLineToArgvW,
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

    /// The program name from an image path: `C:\\bin\\Codex.EXE` is `codex`.
    fn image_of(path: &str) -> Option<String> {
        let file = path.rsplit(['\\', '/']).next()?.to_ascii_lowercase();
        Some(file.strip_suffix(".exe").unwrap_or(&file).to_owned())
    }

    fn agent_of(path: &str) -> Option<&'static str> {
        super::named(&image_of(path)?)
    }

    /// The argument vector of the runtime `image`, named by it and with `\` read as `/`.
    fn arguments(process: HANDLE, image: &str) -> Option<Vec<String>> {
        // A `UNICODE_STRING` followed by its text, which is at most 32,767 UTF-16 units.
        let mut buffer = vec![0u64; 8 * 1024 + 2];
        // SAFETY: the buffer is aligned and its size is passed; on success the string points into it and is read
        // within its stated length. The vector `CommandLineToArgvW` allocates holds `count` NUL-terminated strings
        // and is freed once.
        unsafe {
            if NtQueryInformationProcess(
                process,
                ProcessCommandLineInformation,
                buffer.as_mut_ptr().cast(),
                (buffer.len() * 8) as u32,
                std::ptr::null_mut(),
            ) < 0
            {
                return None;
            }
            let text = &*buffer.as_ptr().cast::<UNICODE_STRING>();
            // An empty line would make `CommandLineToArgvW` answer with this process's own path.
            if text.Length == 0 {
                return None;
            }
            let mut line =
                std::slice::from_raw_parts(text.Buffer, usize::from(text.Length) / 2).to_vec();
            line.push(0);
            let mut count = 0;
            let parts = CommandLineToArgvW(line.as_ptr(), &mut count);
            if parts.is_null() {
                return None;
            }
            let arguments = (0..usize::try_from(count).unwrap_or(0))
                .map(|index| {
                    if index == 0 {
                        return image.to_owned();
                    }
                    let part = *parts.add(index);
                    let length = (0..).take_while(|at| *part.add(*at) != 0).count();
                    String::from_utf16_lossy(std::slice::from_raw_parts(part, length))
                        .replace('\\', "/")
                })
                .collect();
            LocalFree(parts.cast());
            Some(arguments)
        }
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
                let path = String::from_utf16_lossy(&path[..length as usize]);
                let image = image_of(&path)?;
                if agent_of(&path).is_none() && !super::runtime(&image) {
                    return None;
                }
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
                let agent = super::of_image(&image, || arguments(process, &image))?;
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
    fn a_package_loader_and_the_native_binary_it_started_are_one_owned_process() {
        use std::{
            os::unix::{fs::symlink, process::CommandExt},
            process::Command,
        };
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        // `sh` under the name `node` runs a script called `codex`, which starts a native `codex` and waits for it.
        fs::create_dir(root.join("native")).unwrap();
        symlink("/bin/sh", root.join("node")).unwrap();
        symlink("/bin/sleep", root.join("native/codex")).unwrap();
        fs::write(
            root.join("codex"),
            "\"${0%/*}/native/codex\" 60 &\necho $! >\"$0.pid\"\nwait\n",
        )
        .unwrap();
        let mut loader = Command::new(root.join("node"))
            .arg(root.join("codex"))
            .process_group(0)
            .spawn()
            .unwrap();
        let started = std::time::Instant::now();
        // Waits for the pid and then for the child to have replaced the shell's command line with its own.
        let native = loop {
            let pid = fs::read_to_string(root.join("codex.pid"))
                .ok()
                .and_then(|text| text.trim().parse::<u32>().ok());
            if let Some(pid) = pid {
                let command = fs::read(format!("/proc/{pid}/cmdline")).unwrap_or_default();
                if command.ends_with(b"/native/codex\x0060\0") {
                    break pid;
                }
            }
            assert!(started.elapsed() < std::time::Duration::from_secs(30));
            std::thread::sleep(std::time::Duration::from_millis(5));
        };
        let listed: Vec<u32> = scan(std::path::Path::new("/proc"), unsafe { libc::geteuid() })
            .processes
            .into_iter()
            .map(|process| process.pid)
            .filter(|pid| [loader.id(), native].contains(pid))
            .collect();
        unsafe { libc::kill(-(loader.id() as i32), libc::SIGKILL) };
        loader.wait().unwrap();
        assert_eq!(listed, [native]);
    }

    #[test]
    fn only_a_native_child_of_a_script_loader_replaces_it() {
        let loader: &[u8] = b"node\0/usr/bin/codex\0";
        let native: &[u8] = b"/vendor/bin/codex\0";
        let (root, uid) = proc_tree(&[
            (10, 1, 'S', loader, 700),
            (11, 10, 'S', native, 701),
            // An agent that starts another of itself is two sessions, whether native or run as a script.
            (12, 11, 'S', native, 702),
            (20, 1, 'S', loader, 700),
            (21, 20, 'S', loader, 701),
            // Not a direct child, or another agent.
            (30, 1, 'S', loader, 700),
            (31, 30, 'S', b"/bin/sh\0", 701),
            (32, 31, 'S', native, 702),
            (40, 1, 'S', loader, 700),
            (41, 40, 'S', b"/bin/claude\0", 701),
        ]);
        let pids: Vec<u32> = scan(root.path(), uid)
            .processes
            .iter()
            .map(|process| process.pid)
            .collect();
        assert_eq!(pids, [11, 12, 20, 21, 30, 32, 40, 41]);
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

    #[test]
    fn a_shim_that_runs_an_agents_published_script_by_path_is_recognized() {
        // Each package's `bin` entry as published to npm (#2540).
        let (root, uid) = proc_tree(&[
            (
                101,
                0,
                'S',
                b"node\0/p/node_modules/@google/gemini-cli/bundle/gemini.js\0",
                1,
            ),
            (
                102,
                0,
                'S',
                b"node\0/p/node_modules/@qwen-code/qwen-code/cli-entry.js\0",
                1,
            ),
            (
                103,
                0,
                'S',
                b"bun\0/p/node_modules/@oh-my-pi/pi-coding-agent/dist/cli.js\0",
                1,
            ),
            (
                104,
                0,
                'S',
                b"node\0/p/node_modules/openclaw/openclaw.mjs\0",
                1,
            ),
            (105, 0, 'S', b"node\0/srv/openclaw.mjs\0", 1),
        ]);
        let found: Vec<_> = scan(root.path(), uid)
            .processes
            .into_iter()
            .map(|process| (process.pid, process.agent))
            .collect();
        assert_eq!(
            found,
            [
                (101, "Gemini CLI".to_string()),
                (102, "Qwen Code".to_string()),
                (103, "Oh My Pi".to_string()),
                (104, "OpenClaw".to_string()),
            ]
        );
    }

    #[test]
    fn a_runtime_image_is_named_by_its_script_and_no_other_arguments_are_read() {
        use super::{of_image, procargs};
        // A macOS `KERN_PROCARGS2` block: count, executable path, padding, arguments, environment.
        let mut block = 2i32.to_ne_bytes().to_vec();
        block.extend_from_slice(
            b"/usr/local/bin/node\0\0\0\0node\0/usr/local/bin/gemini\0TOKEN=x\0",
        );
        assert_eq!(procargs(&block).unwrap(), ["node", "/usr/local/bin/gemini"]);
        assert_eq!(of_image("node", || procargs(&block)), Some("Gemini CLI"));
        assert_eq!(procargs(b"\x02\0"), None);
        assert_eq!(of_image("node", || None), None);
        // Any other image is named by itself, without reading its arguments.
        assert_eq!(of_image("codex", || unreachable!()), Some("Codex"));
        assert_eq!(of_image("vim", || unreachable!()), None);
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
    fn foreground_claude_must_belong_to_the_exact_live_tmux_pane_root() {
        use super::linux::tmux_claude;
        let (root, uid) = proc_tree(&[
            (10, 1, 'S', b"/bin/bash\0", 700),
            (20, 10, 'S', b"/bin/claude\0", 800),
            (30, 1, 'S', b"/bin/bash\0", 700),
        ]);
        let change = |group, foreground, start| {
            fs::write(
                root.path().join("20/stat"),
                format!(
                    "20 (x) S 10 {group} 10 34817 {foreground} {} {start}",
                    vec!["0"; 13].join(" ")
                ),
            )
            .unwrap()
        };
        let claim = ProcessIdentity {
            pid: 20,
            start_time: 800,
            uid,
        };
        change(10, 10, 800);
        assert_eq!(
            tmux_claude(root.path(), uid, &claim, 10, "pts/1"),
            Some(700)
        );
        assert_eq!(
            tmux_claude(root.path(), uid, &claim, 20, "pts/1"),
            Some(800)
        );
        assert_eq!(tmux_claude(root.path(), uid, &claim, 30, "pts/1"), None);
        assert_eq!(tmux_claude(root.path(), uid, &claim, 10, "pts/2"), None);
        change(10, 12, 800);
        assert_eq!(tmux_claude(root.path(), uid, &claim, 10, "pts/1"), None);
        change(10, 10, 801);
        assert_eq!(tmux_claude(root.path(), uid, &claim, 10, "pts/1"), None);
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
    fn the_command_lines_of_hook_reporting_agents_are_listed_and_claimed_by_their_hooks() {
        // Recorded from the installed CLIs (#2540).
        let agents: [(&[u8], &str); 9] = [
            (b"/h/.local/bin/cursor-agent\0--use-system-ca\0/h/.local/share/cursor-agent/versions/1/index.js\0", "Cursor CLI"),
            (b"/h/.local/bin/agent\0--disable-sigusr1\0--use-system-ca\0/h/.local/share/cursor-agent/versions/1/index.js\0", "Cursor CLI"),
            (b"droid\0", "Droid"),
            (b"amp\0", "Amp"),
            (b"node\0/opt/npm/bin/cline\0", "Cline CLI"),
            (b"kimi-code\0", "Kimi Code"),
            (b"/opt/devin/bin/devin\0", "Devin CLI"),
            (b"node\0/opt/npm/bin/openclaw\0gateway\0", "OpenClaw"),
            (b"opencode2\0", "OpenCode v2"),
        ];
        for (command, label) in agents {
            let (root, uid) = proc_tree(&[
                (10, 1, 'S', command, 700),
                (20, 10, 'S', b"lazysh-agent\0ingest\0", 800),
            ]);
            assert_eq!(
                ancestor(root.path(), 20, uid, label).map(|found| found.pid),
                Some(10),
                "{label}"
            );
        }
        // Another program called `agent` is not Cursor's.
        let (root, uid) = proc_tree(&[
            (10, 1, 'S', b"/usr/bin/agent\0/srv/index.js\0", 700),
            (20, 1, 'S', b"/usr/bin/ssh-agent\0", 700),
        ]);
        assert!(scan(root.path(), uid).processes.is_empty());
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

/// The real process table on a macOS or Windows runner: an owned stand-in agent appears, keeps one identity while
/// it runs, is absent for another user and disappears when it exits.
#[cfg(any(target_os = "macos", windows))]
#[cfg(test)]
mod real_process_table_tests {
    use super::*;
    #[cfg(target_os = "macos")]
    use macos as os;
    use std::{
        path::{Path, PathBuf},
        process::{Child, Command},
        time::{Duration, Instant},
    };
    #[cfg(windows)]
    use windows as os;

    const STAND_IN: &str = "LAZYSH_LIVE_AGENTS_STAND_IN";
    const STAND_IN_TEST: &str =
        "live_agents::real_process_table_tests::stand_in_agent_waits_when_started_as_one";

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

    /// The stand-in's executable. Copied, not linked: the reported executable is the file the process runs, not the
    /// name it was started by.
    fn agent_binary(directory: &Path) -> PathBuf {
        let binary = directory.join(if cfg!(windows) { "codex.exe" } else { "codex" });
        std::fs::copy(std::env::current_exe().unwrap(), &binary).unwrap();
        binary
    }

    fn start(binary: &Path) -> Child {
        Command::new(binary)
            .args(["--exact", STAND_IN_TEST])
            .env(STAND_IN, "1")
            .spawn()
            .unwrap()
    }

    fn stop(mut child: Child) {
        child.kill().unwrap();
        child.wait().unwrap();
    }

    /// Scans until the stand-in `pid` is listed and returns its start time.
    fn listed_start(owner: &os::Owner, pid: u32) -> u64 {
        let started = Instant::now();
        loop {
            if let Some(start) = start_of(owner, pid) {
                return start;
            }
            assert!(
                started.elapsed() < Duration::from_secs(30),
                "the scan never listed pid {pid}: {:?}",
                scan(owner)
            );
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    /// Starts processes until the system hands one of the `freed` ids out again, and returns that id's new stand-in
    /// agent with the way to stop it. Windows takes ids from a free list.
    #[cfg(windows)]
    fn take_back(binary: &Path, freed: &[u32]) -> (u32, Box<dyn FnOnce()>) {
        let started = Instant::now();
        loop {
            let child = start(binary);
            let pid = child.id();
            if freed.contains(&pid) {
                return (pid, Box::new(move || stop(child)));
            }
            stop(child);
            assert!(
                started.elapsed() < Duration::from_secs(600),
                "Windows never reused any of {freed:?}"
            );
        }
    }

    /// macOS hands ids out in order and wraps at 99999, so a freed id returns after one lap. Bare forks make the lap
    /// cheap; only the child that lands on a freed id becomes an agent.
    #[cfg(target_os = "macos")]
    fn take_back(binary: &Path, freed: &[u32]) -> (u32, Box<dyn FnOnce()>) {
        use std::{ffi::CString, os::unix::ffi::OsStrExt, ptr};
        // Everything the child passes on is built before forking: it may only make async-signal-safe calls.
        let text = |bytes: &[u8]| CString::new(bytes).unwrap();
        let path = text(binary.as_os_str().as_bytes());
        let flag = text(b"--exact");
        let test = text(STAND_IN_TEST.as_bytes());
        let variable = text(format!("{STAND_IN}=1").as_bytes());
        let arguments = [path.as_ptr(), flag.as_ptr(), test.as_ptr(), ptr::null()];
        let environment = [variable.as_ptr(), ptr::null()];
        let started = Instant::now();
        loop {
            // SAFETY: the child only calls `getpid`, `execve` with NUL-terminated arrays that outlive it, and `_exit`.
            let child = unsafe { libc::fork() };
            if child == 0 {
                unsafe {
                    if freed.contains(&(libc::getpid() as u32)) {
                        libc::execve(path.as_ptr(), arguments.as_ptr(), environment.as_ptr());
                    }
                    libc::_exit(0);
                }
            }
            assert!(
                child > 0,
                "fork failed: {}",
                std::io::Error::last_os_error()
            );
            let reap = move || unsafe {
                libc::waitpid(child, ptr::null_mut(), 0);
            };
            if freed.contains(&(child as u32)) {
                return (
                    child as u32,
                    Box::new(move || {
                        // SAFETY: `child` is this process's own unreaped child.
                        unsafe { libc::kill(child, libc::SIGKILL) };
                        reap();
                    }),
                );
            }
            reap();
            assert!(
                started.elapsed() < Duration::from_secs(600),
                "macOS never reused any of {freed:?}"
            );
        }
    }

    #[test]
    fn an_owned_agent_process_appears_keeps_its_identity_and_disappears() {
        let directory = tempfile::tempdir().unwrap();
        let child = start(&agent_binary(directory.path()));
        let pid = child.id();
        let owner = os::current_owner();
        let start_time = listed_start(&owner, pid);
        assert_ne!(start_time, 0);
        // The pair (pid, start time) is what tells a reused pid from the process before it.
        assert_eq!(start_of(&owner, pid), Some(start_time));
        assert!(scan(&other_owner(&owner))
            .processes
            .iter()
            .all(|p| p.pid != pid));
        stop(child);
        assert_eq!(start_of(&owner, pid), None);
    }

    #[test]
    fn an_agent_run_as_a_node_script_is_listed_without_its_arguments() {
        // The runtime's own path, so a version manager's `node` shim is not what gets spawned.
        let node = Command::new("node")
            .args(["-p", "process.execPath"])
            .output()
            .unwrap();
        let node = String::from_utf8(node.stdout).unwrap();
        let directory = tempfile::tempdir().unwrap();
        let script = directory
            .path()
            .join("node_modules/@google/gemini-cli/bundle/gemini.js");
        std::fs::create_dir_all(script.parent().unwrap()).unwrap();
        std::fs::write(&script, "setTimeout(() => {}, 120000);").unwrap();
        let child = Command::new(node.trim())
            .arg(&script)
            .arg("secret-token")
            .spawn()
            .unwrap();
        let pid = child.id();
        let owner = os::current_owner();
        let started = Instant::now();
        let listed = loop {
            let seen = scan(&owner);
            if seen
                .processes
                .iter()
                .any(|p| p.pid == pid && p.agent == "Gemini CLI")
            {
                break seen;
            }
            assert!(
                started.elapsed() < Duration::from_secs(30),
                "the scan never listed pid {pid}: {seen:?}"
            );
            std::thread::sleep(Duration::from_millis(20));
        };
        stop(child);
        assert!(!serde_json::to_string(&listed)
            .unwrap()
            .contains("secret-token"));
    }

    #[test]
    fn a_reused_pid_is_listed_with_the_new_processes_start_time() {
        let directory = tempfile::tempdir().unwrap();
        let binary = agent_binary(directory.path());
        let owner = os::current_owner();
        // Several freed ids shorten the wait on Windows; macOS needs a whole lap either way.
        let children: Vec<Child> = (0..32).map(|_| start(&binary)).collect();
        let before: Vec<(u32, u64)> = children
            .iter()
            .map(|child| (child.id(), listed_start(&owner, child.id())))
            .collect();
        children.into_iter().for_each(stop);
        let freed: Vec<u32> = before.iter().map(|(pid, _)| *pid).collect();
        let (pid, stop_reused) = take_back(&binary, &freed);
        let start_time = listed_start(&owner, pid);
        let first = before.iter().find(|(old, _)| *old == pid).unwrap().1;
        assert!(
            start_time > first,
            "pid {pid} came back with start time {start_time}, not after {first}"
        );
        stop_reused();
    }
}
