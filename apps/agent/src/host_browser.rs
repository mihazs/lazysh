//! Developer prototype for the host browser (docs/host-browser.md, "Prototype").
//!
//! Starts a Chrome-family browser with a throwaway profile and a random loopback debug port, reports where it
//! listens, and stops it and deletes the profile when stdin closes, on SIGINT/SIGTERM or when the browser exits.
//! Off unless the host setting `hostBrowserEnabled` is on (see [`settings`]) and `LAZYSH_DEV_HOST_BROWSER=1`:
//! the product relay is [`relay`], which has no such flag: the switch alone gates it.
use crate::{Error, Result};
use std::{
    io::{self, Read, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::mpsc,
    time::{Duration, Instant},
};

pub mod attach;
pub mod bidi;
pub mod firefox;
pub mod input;
pub mod ladder;
pub mod outbox;
pub mod profile;
pub mod relay;
pub mod settings;
pub mod tabs;
pub mod wire;

pub const ENABLE_VARIABLE: &str = "LAZYSH_DEV_HOST_BROWSER";
const FIREFOX_CANDIDATES: [&str; 2] = ["firefox", "firefox-esr"];
const CANDIDATES: [&str; 5] = [
    "google-chrome-stable",
    "google-chrome",
    "chromium",
    "chromium-browser",
    "chrome",
];
// A cold browser on a loaded CI runner needs well over the 1 s a developer machine takes; the Firefox adapter waits
// as long for its port, and a Firefox that took 30 s there failed a required check.
const START_TIMEOUT: Duration = Duration::from_secs(90);

pub struct Launch<'a> {
    /// The companion state directory: where the setting and the profiles live.
    pub state: &'a Path,
    /// **Keep profile**: reuse one profile that outlives the session, until **Clear browser data**.
    pub keep_profile: bool,
    pub binary: Option<&'a Path>,
    pub allow_origins: &'a [String],
    /// First page; `about:blank` when absent.
    pub url: Option<&'a str>,
    pub headed: bool,
    pub no_sandbox: bool,
}

/// An exact scheme://host[:port] origin; a wildcard or list would let any page drive the browser.
fn valid_origin(origin: &str) -> bool {
    let rest = ["http://", "https://", "tauri://"]
        .iter()
        .find_map(|scheme| origin.strip_prefix(scheme));
    rest.is_some_and(|rest| {
        !rest.is_empty()
            && origin.len() <= 200
            && rest
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ':' | '[' | ']'))
    })
}

fn find_binary(explicit: Option<&Path>) -> Result<PathBuf> {
    find_in(explicit, &CANDIDATES)
}

/// The explicit binary, or the first of `candidates` found on `PATH`.
fn find_in(explicit: Option<&Path>, candidates: &[&str]) -> Result<PathBuf> {
    if let Some(path) = explicit {
        return path
            .is_file()
            .then(|| path.to_path_buf())
            .ok_or(Error::Browser("BrowserNotFound"));
    }
    let path = std::env::var_os("PATH").unwrap_or_default();
    std::env::split_paths(&path)
        .flat_map(|dir| candidates.iter().map(move |name| dir.join(name)))
        .find(|candidate| candidate.is_file())
        .ok_or(Error::Browser("BrowserNotFound"))
}

/// `DevToolsActivePort`: first line the port, second the browser WebSocket path.
fn parse_active_port(text: &str) -> Option<(u16, String)> {
    let mut lines = text.lines();
    let port = lines
        .next()?
        .trim()
        .parse()
        .ok()
        .filter(|port| *port != 0)?;
    let path = lines.next()?.trim();
    // Written into the upgrade request as it is: nothing but a plain path, so that a file cannot add headers to it.
    (path.starts_with("/devtools/browser/")
        && path.len() <= 256
        && !path.contains("..")
        && path
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"/-_.".contains(&b)))
    .then(|| (port, path.to_string()))
}

/// The flags every managed browser starts with: a private profile, nothing synced or phoned home, headless unless
/// asked otherwise, no input or output of its own, and a process group that dies with the launcher.
fn browser_command(binary: &Path, profile: &Path, headed: bool, no_sandbox: bool) -> Command {
    let mut command = Command::new(binary);
    command
        .arg(format!("--user-data-dir={}", profile.display()))
        .args([
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-sync",
            "--disable-background-networking",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null());
    if !headed {
        command.args(["--headless=new", "--disable-gpu"]);
    }
    if no_sandbox {
        command.arg("--no-sandbox");
    }
    own_process_group(&mut command);
    die_with_launcher(&mut command);
    command
}

pub fn run(launch: &Launch) -> Result<()> {
    // Before anything else: the switch is off by default and an off switch must start nothing.
    settings::require_enabled(launch.state)?;
    if std::env::var(ENABLE_VARIABLE).as_deref() != Ok("1") {
        return Err(Error::Browser("HostBrowserDevFlagOff"));
    }
    if !launch
        .allow_origins
        .iter()
        .all(|origin| valid_origin(origin))
    {
        return Err(Error::Browser("BrowserOriginInvalid"));
    }
    let url = launch.url.unwrap_or("about:blank");
    allow::address(url).map_err(|_| Error::Browser("BrowserUrlInvalid"))?;
    let binary = find_binary(launch.binary)?;
    // Listening before the profile exists: a signal or a closed channel at any later point still cleans up.
    let (stop, stopped) = mpsc::channel::<()>();
    let closed = stop.clone();
    std::thread::spawn(move || {
        let mut sink = [0u8; 64];
        let mut input = io::stdin();
        while matches!(input.read(&mut sink), Ok(read) if read > 0) {}
        let _ = closed.send(());
    });
    // Also covers SIGINT, SIGTERM and SIGHUP through ctrlc's termination feature.
    let _ = ctrlc::set_handler(move || {
        let _ = stop.send(());
    });
    // Removed on drop, on every exit path below, unless the user asked to keep it. The browser keeps cookies and
    // sessions here, so it is private.
    let profile = profile::create(launch.state, launch.keep_profile)?;
    let mut command = browser_command(&binary, profile.path(), launch.headed, launch.no_sandbox);
    command
        .arg("--remote-debugging-port=0")
        // The browser's own start-up errors are the only diagnosis of a browser that never listens.
        .stderr(Stdio::inherit());
    if !launch.allow_origins.is_empty() {
        command.arg(format!(
            "--remote-allow-origins={}",
            launch.allow_origins.join(",")
        ));
    }
    let mut child = command.arg(url).spawn()?;
    let started = Instant::now();
    let endpoint = loop {
        if let Ok(text) = std::fs::read_to_string(profile.path().join("DevToolsActivePort")) {
            if let Some(endpoint) = parse_active_port(&text) {
                break endpoint;
            }
        }
        if stopped.try_recv().is_ok() {
            terminate(&mut child);
            return Ok(());
        }
        if browser_exited(&mut child)? {
            terminate(&mut child);
            return Err(Error::Browser("BrowserExited"));
        }
        if started.elapsed() > START_TIMEOUT {
            terminate(&mut child);
            return Err(Error::Browser("BrowserStartTimeout"));
        }
        std::thread::sleep(Duration::from_millis(25));
    };
    let report = serde_json::json!({
        "schemaVersion": 1,
        "port": endpoint.0,
        "path": endpoint.1,
        "pid": child.id(),
        "profile": profile.path(),
    });
    let mut stdout = io::stdout().lock();
    writeln!(stdout, "{report}")?;
    stdout.flush()?;
    drop(stdout);

    while !matches!(
        stopped.recv_timeout(Duration::from_millis(100)),
        Ok(()) | Err(mpsc::RecvTimeoutError::Disconnected)
    ) && !browser_exited(&mut child)?
    {}
    terminate(&mut child);
    Ok(())
}

/// The browser and its helper processes share one group, so one signal reaches all of them.
#[cfg(unix)]
fn own_process_group(command: &mut Command) {
    use std::os::unix::process::CommandExt;
    command.process_group(0);
}
#[cfg(not(unix))]
fn own_process_group(_: &mut Command) {}

/// A launcher that is killed outright (SIGKILL, the OOM killer) cannot stop its browser, so the kernel does.
// shortcut: Linux only; elsewhere the browser stays until the host user stops it, and only its profile is
// removed at the next start. The product relay uses a pipe, which has no such gap.
#[cfg(target_os = "linux")]
fn die_with_launcher(command: &mut Command) {
    use std::os::unix::process::CommandExt;
    // SAFETY: prctl is async-signal-safe and the closure touches no memory of the parent.
    unsafe {
        command.pre_exec(|| {
            libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGKILL);
            Ok(())
        });
    }
}
#[cfg(not(target_os = "linux"))]
fn die_with_launcher(_: &mut Command) {}

// Keep the child's PID reserved until the group is retired: `try_wait` would reap it and permit reuse.
#[cfg(unix)]
fn retry_interrupted<T>(mut operation: impl FnMut() -> io::Result<T>) -> io::Result<T> {
    loop {
        match operation() {
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            result => return result,
        }
    }
}
#[cfg(unix)]
fn browser_exited(child: &mut Child) -> io::Result<bool> {
    retry_interrupted(|| {
        let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
        // SAFETY: `info` is writable and this only observes our child without reaping it.
        let result = unsafe {
            libc::waitid(
                libc::P_PID,
                child.id() as libc::id_t,
                &mut info,
                libc::WEXITED | libc::WNOHANG | libc::WNOWAIT,
            )
        };
        if result != 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: waitid initialized the zeroed siginfo; a zero PID means no state change.
        Ok(unsafe { info.si_pid() } != 0)
    })
}
#[cfg(not(unix))]
fn browser_exited(child: &mut Child) -> io::Result<bool> {
    Ok(child.try_wait()?.is_some())
}

/// How long a browser gets after SIGTERM to flush what its pages wrote (a kept profile's storage) before SIGKILL; a
/// loaded host needs several seconds, and a browser that has exited ends the wait at once.
#[cfg(unix)]
const TERM_GRACE: Duration = Duration::from_secs(15);

#[cfg(unix)]
fn wait_for_browser_exit(child: &mut Child, grace: Duration) -> io::Result<()> {
    let deadline = Instant::now() + grace;
    while Instant::now() < deadline && !browser_exited(child)? {
        std::thread::sleep(Duration::from_millis(25));
    }
    Ok(())
}

#[cfg(unix)]
fn terminate(child: &mut Child) {
    let group = child.id() as i32;
    // Fail closed if ownership cannot be observed: never signal a potentially reused PID or group.
    let Ok(exited) = browser_exited(child) else {
        return;
    };
    if !exited {
        // SAFETY: the owned child has not been reaped, so its PID cannot be reused.
        unsafe { libc::kill(group, libc::SIGTERM) };
        if wait_for_browser_exit(child, TERM_GRACE).is_err() {
            return;
        }
    }
    // SAFETY: the unreaped child reserves the process-group ID until after this signal.
    unsafe { libc::killpg(group, libc::SIGKILL) };
    let _ = child.wait();
}
// shortcut: Windows kills only the main process, the prototype is Unix-first; the product relay owns this.
#[cfg(not(unix))]
fn terminate(child: &mut Child) {
    let _ = child.kill();
    let _ = child.wait();
}

pub mod allow;

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn interrupted_child_observation_retries_and_other_errors_are_preserved() {
        let mut calls = 0;
        let observed = retry_interrupted(|| {
            calls += 1;
            if calls == 1 {
                Err(io::Error::from(io::ErrorKind::Interrupted))
            } else {
                Ok(true)
            }
        });
        assert!(observed.unwrap());
        assert_eq!(calls, 2);
        assert_eq!(
            retry_interrupted::<()>(|| Err(io::Error::from(io::ErrorKind::PermissionDenied)))
                .unwrap_err()
                .kind(),
            io::ErrorKind::PermissionDenied
        );
    }

    #[cfg(unix)]
    #[test]
    fn exited_browser_is_observed_without_reaping_until_group_cleanup() {
        let mut command = Command::new("/bin/sh");
        command.args(["-c", "exit 0"]);
        own_process_group(&mut command);
        let mut child = command.spawn().unwrap();
        let deadline = Instant::now() + Duration::from_secs(3);
        while !browser_exited(&mut child).unwrap() {
            assert!(Instant::now() < deadline);
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(browser_exited(&mut child).unwrap());
        terminate(&mut child);
        assert!(
            browser_exited(&mut child).is_err(),
            "reaped child cannot authorize a signal"
        );
        terminate(&mut child); // An already-reaped child must not signal its old PID or group.
    }

    #[test]
    fn origins_must_be_exact() {
        for good in [
            "http://127.0.0.1:1420",
            "https://example.com",
            "tauri://localhost",
            "http://[::1]:80",
        ] {
            assert!(valid_origin(good), "{good}");
        }
        for bad in [
            "*",
            "http://*",
            "http://a.com,http://b.com",
            "http://a.com/path",
            "http://",
            "ftp://a.com",
            "http://a b",
            "localhost",
        ] {
            assert!(!valid_origin(bad), "{bad}");
        }
    }

    #[test]
    fn active_port_file_needs_a_port_and_a_browser_path() {
        assert_eq!(
            parse_active_port("9222\n/devtools/browser/abc\n"),
            Some((9222, "/devtools/browser/abc".into()))
        );
        for bad in [
            "",
            "0\n/devtools/browser/x",
            "9222\n/other",
            "x\n/devtools/browser/x",
            "9222",
            // A path that would add a header or leave the browser's own, once written into the upgrade request.
            "9222\n/devtools/browser/x\rX-Injected: 1",
            "9222\n/devtools/browser/x HTTP/1.1",
            "9222\n/devtools/browser/../../json/list",
        ] {
            assert_eq!(parse_active_port(bad), None, "{bad:?}");
        }
    }
}
