//! Finding the Chrome, Chromium or Firefox the user already runs (docs/host-browser.md, "Attaching to the normal
//! profile").
//!
//! The user gives the browser a loopback debug endpoint: Chrome 144 or newer with "Allow remote debugging" ticked
//! at `chrome://inspect`, or any Chromium started with `--remote-debugging-port`, or a Firefox started with
//! `--remote-debugging-port`. The browser writes `DevToolsActivePort` (Chromium) or `WebDriverBiDiServer.json`
//! (Firefox) into its user-data or profile directory. Discovery reads that file from the standard directories and,
//! on Linux, from the directory of every debuggable browser process the user runs, and keeps an endpoint only when
//! the file belongs to the user and something listens on it now (a quit or unticked browser leaves the file behind).
//! Nothing is started, written or signalled, and the client never names a port or a path: it picks an [`Endpoint::id`]
//! that [`find`] re-checks against a fresh discovery.
use super::{bidi, firefox, parse_active_port, profile};
use crate::{Error, Result};
use serde_json::{json, Value};
use std::{
    fs,
    io::{self, Read},
    net::{Ipv4Addr, SocketAddr, TcpStream},
    path::{Path, PathBuf},
    time::Duration,
};

const LISTEN_CHECK: Duration = Duration::from_millis(300);
const PORT_FILE: &str = "DevToolsActivePort";
/// The file is two short lines; a larger one is not what the browser wrote.
const MAX_PORT_FILE: u64 = 512;
const NAMES: [(&str, &str); 6] = [
    ("google-chrome", "Google Chrome"),
    ("google-chrome-beta", "Google Chrome Beta"),
    ("google-chrome-unstable", "Google Chrome Dev"),
    ("chromium", "Chromium"),
    ("Google/Chrome", "Google Chrome"),
    ("Chromium", "Chromium"),
];
const OTHER: &str = "Chrome-family browser";
/// Where Firefox keeps its profiles, below the user's home (Linux, its snap and flatpak builds, macOS).
const FIREFOX_PROFILES: [&str; 5] = [
    ".mozilla/firefox",
    ".config/mozilla/firefox",
    "snap/firefox/common/.mozilla/firefox",
    ".var/app/org.mozilla.firefox/.mozilla/firefox",
    "Library/Application Support/Firefox/Profiles",
];
/// More profile directories than this in one place are not a user's profiles.
const MAX_PROFILES: usize = 64;

/// A debuggable browser of this user that is listening on the loopback now.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Endpoint {
    /// What the client picks by: `chrome-<port>` or `firefox-<port>`. It names no path and carries no secret (a
    /// Chromium's own WebSocket path, which stays here, is the secret).
    pub id: String,
    /// `chrome` or `firefox`: the `browser` of the `open` that may attach to it.
    pub browser: &'static str,
    pub name: &'static str,
    port: u16,
    path: String,
}
impl Endpoint {
    /// What the client may know: never the port's path, the profile directory or a process.
    pub fn summary(&self) -> Value {
        json!({"id": self.id, "browser": self.browser, "name": self.name})
    }

    /// Open the browser's WebSocket. A browser in approval mode answers only once the user has allowed it on the
    /// host's screen, so this can wait; the caller bounds it.
    pub fn connect(&self) -> io::Result<(bidi::Reader, bidi::Writer)> {
        bidi::connect(self.port, &self.path)
    }
}

/// Every attachable browser, in a stable order, each once.
pub fn discover() -> Vec<Endpoint> {
    let mut found: Vec<Endpoint> = Vec::new();
    for (directory, name) in candidates() {
        for endpoint in [chrome(&directory, name), firefox_endpoint(&directory)]
            .into_iter()
            .flatten()
        {
            if !found.iter().any(|known| known.id == endpoint.id) {
                found.push(endpoint);
            }
        }
    }
    found
}

/// The browser `id` names, only if discovery lists it now and it is the `browser` the client opened.
pub fn find(browser: &str, id: &str) -> Result<Endpoint> {
    discover()
        .into_iter()
        .find(|endpoint| endpoint.id == id && endpoint.browser == browser)
        .ok_or(Error::Browser("AttachTargetNotFound"))
}

fn candidates() -> Vec<(PathBuf, &'static str)> {
    let home = std::env::var_os("HOME").map(PathBuf::from);
    let config = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .or_else(|| home.as_ref().map(|home| home.join(".config")));
    let mut roots = Vec::new();
    roots.extend(config);
    roots.extend(
        home.as_ref()
            .map(|home| home.join("Library/Application Support")),
    );
    let mut directories: Vec<(PathBuf, &'static str)> = roots
        .iter()
        .flat_map(|root| NAMES.iter().map(move |(dir, name)| (root.join(dir), *name)))
        .collect();
    directories.extend(
        debuggable_processes()
            .into_iter()
            .map(|directory| (directory, OTHER)),
    );
    // Only the profiles of a Firefox that is running hold the file, so every profile is looked at.
    let profiles = FIREFOX_PROFILES
        .iter()
        .filter_map(|dir| fs::read_dir(home.as_ref()?.join(dir)).ok());
    directories.extend(profiles.flat_map(|entries| {
        entries
            .flatten()
            .take(MAX_PROFILES)
            .map(|entry| (entry.path(), OTHER))
    }));
    directories
}

/// The user-data or profile directories of the browsers this user runs with a debug port, read from their command
/// lines: the only way to find a Chromium started with its own `--user-data-dir`, which Chrome 136 or newer
/// requires before it honors the flag, or a Firefox started with `--profile`. The relay's own managed Firefox is
/// not the user's.
// shortcut: Linux only; macOS has no /proc, where such a browser is found only in a standard directory.
#[cfg(target_os = "linux")]
fn debuggable_processes() -> Vec<PathBuf> {
    let Ok(processes) = fs::read_dir("/proc") else {
        return Vec::new();
    };
    processes
        .flatten()
        .filter(|process| {
            process
                .file_name()
                .to_string_lossy()
                .bytes()
                .all(|b| b.is_ascii_digit())
        })
        .filter(|process| process.metadata().is_ok_and(|meta| mine(&meta)))
        .filter_map(|process| fs::read(process.path().join("cmdline")).ok())
        .filter_map(|cmdline| debug_profile(&cmdline))
        .filter(|dir| !profile::is_managed(dir))
        .collect()
}

/// The user-data or profile directory in the command line of a browser that asks for a debug port. Chromium
/// rewrites its process title, so its `cmdline` is one space-joined string instead of NUL-separated arguments;
/// that form is cut at each ` --`.
// shortcut: a directory whose own name contains ` --` is cut short in the joined form; only an absent browser is
// lost, never a wrong one attached, because discovery still needs the port file there.
#[cfg(target_os = "linux")]
fn debug_profile(cmdline: &[u8]) -> Option<PathBuf> {
    let text = String::from_utf8_lossy(cmdline);
    let mut args: Vec<String> = text
        .split('\0')
        .filter(|arg| !arg.is_empty())
        .map(String::from)
        .collect();
    if let [only] = &args[..] {
        args = only
            .split(" --")
            .enumerate()
            .map(|(at, part)| match at {
                0 => part.to_string(),
                _ => format!("--{part}"),
            })
            .collect();
    }
    args.iter()
        .any(|arg| arg.starts_with("--remote-debugging-port"))
        .then(|| {
            args.iter()
                .find_map(|arg| arg.strip_prefix("--user-data-dir="))
                .or_else(|| {
                    args.windows(2)
                        .find(|pair| matches!(pair[0].as_str(), "--profile" | "-profile"))
                        .map(|pair| pair[1].as_str())
                })
                .map(PathBuf::from)
                .filter(|dir| dir.is_absolute())
        })
        .flatten()
}
#[cfg(not(target_os = "linux"))]
fn debuggable_processes() -> Vec<PathBuf> {
    Vec::new()
}

#[cfg(unix)]
fn euid() -> u32 {
    // SAFETY: geteuid has no preconditions.
    unsafe { libc::geteuid() }
}
#[cfg(unix)]
fn mine(meta: &fs::Metadata) -> bool {
    use std::os::unix::fs::MetadataExt;
    meta.uid() == euid()
}
// shortcut: no ownership check off Unix, so nothing is attachable there; the relay has no browser transport there
// either. Upgrade with the Windows host support.
#[cfg(not(unix))]
fn mine(_: &fs::Metadata) -> bool {
    false
}

/// What the port file in `directory` says, if it is the user's, not a link and no larger than a port file is.
fn port_file(directory: &Path, name: &str) -> Option<String> {
    #[cfg(unix)]
    return owned_text(&directory.join(name), euid());
    #[cfg(not(unix))]
    return None;
}

/// The text of `file` when `uid` owns it and it is a regular file of at most [`MAX_PORT_FILE`] bytes. The file is
/// opened once and judged by that handle, so it cannot change between the check and the read; a link is not followed
/// (it would let another account point this at a file of its own) and a pipe is not waited on.
#[cfg(unix)]
fn owned_text(file: &Path, uid: u32) -> Option<String> {
    use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
    let file = fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(file)
        .ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.len() > MAX_PORT_FILE || meta.uid() != uid {
        return None;
    }
    let mut text = String::new();
    file.take(MAX_PORT_FILE).read_to_string(&mut text).ok()?;
    Some(text)
}

/// The users of the sockets in a `/proc/net/tcp` or `tcp6` table that listen on `port` at one of `addresses` (the
/// ones a connection to `127.0.0.1` reaches), in the table's own spelling.
fn listener_uids(table: &str, addresses: [&str; 2], port: u16) -> Vec<u32> {
    let local = |address: &str| format!("{address}:{port:04X}");
    table
        .lines()
        .skip(1)
        .filter_map(|row| {
            let fields: Vec<&str> = row.split_whitespace().collect();
            // Column 1 is the local address, 3 the state (0A is listening) and 7 the user.
            (fields.len() > 7
                && fields[3] == "0A"
                && addresses.iter().any(|address| local(address) == fields[1]))
            .then(|| fields[7].parse().ok())
            .flatten()
        })
        .collect()
}

/// Whether every socket that listens on the loopback `port` is this user's. A port file that a quit browser left
/// behind must not lead to whatever another account listens on there now.
// shortcut: Linux on a little-endian host only (the tables spell addresses in host order), and a host whose socket
// tables cannot be read is not asked; elsewhere a listener is not
// checked for its owner. Upgrade with the macOS and Windows host support.
#[cfg(target_os = "linux")]
fn listener_is_mine(port: u16) -> bool {
    let Ok(v4) = fs::read_to_string("/proc/net/tcp") else {
        return true;
    };
    let v6 = fs::read_to_string("/proc/net/tcp6").unwrap_or_default();
    let uids: Vec<u32> = [
        listener_uids(&v4, ["0100007F", "00000000"], port),
        listener_uids(
            &v6,
            [
                "00000000000000000000000000000000",
                "0000000000000000FFFF00000100007F",
            ],
            port,
        ),
    ]
    .concat();
    !uids.is_empty() && uids.iter().all(|uid| *uid == euid())
}
#[cfg(not(target_os = "linux"))]
fn listener_is_mine(_: u16) -> bool {
    true
}

/// The endpoint of `browser` on `port` in `directory`, when something of the user's listens there now.
fn listening(browser: &'static str, name: &'static str, port: u16, path: &str) -> Option<Endpoint> {
    if !listener_is_mine(port) {
        return None;
    }
    TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST, port)), LISTEN_CHECK)
        .ok()?;
    Some(Endpoint {
        id: format!("{browser}-{port}"),
        browser,
        name,
        port,
        path: path.to_string(),
    })
}

/// The Chromium in `directory`, if its port file is the user's, well formed, and something listens on its port.
fn chrome(directory: &Path, name: &'static str) -> Option<Endpoint> {
    let (port, path) = parse_active_port(&port_file(directory, PORT_FILE)?)?;
    listening("chrome", name, port, &path)
}

/// The Firefox whose profile is `directory`, on the same terms. A file that names any host but the loopback is not one.
fn firefox_endpoint(directory: &Path) -> Option<Endpoint> {
    let port = firefox::parse_port(&port_file(directory, firefox::PORT_FILE)?).ok()??;
    listening("firefox", "Firefox", port, "/session")
}

/// The `host-browser discover` output.
pub fn report() -> Value {
    json!({
        "schemaVersion": 1,
        "browsers": discover().iter().map(Endpoint::summary).collect::<Vec<_>>(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    fn directory_with(file: &str) -> tempfile::TempDir {
        let directory = tempfile::tempdir().unwrap();
        fs::write(directory.path().join(PORT_FILE), file).unwrap();
        directory
    }

    #[test]
    fn a_chromium_endpoint_needs_a_port_file_of_the_user_and_a_listener() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let directory = directory_with(&format!("{port}\n/devtools/browser/x\n"));
        let found = chrome(directory.path(), "Chromium");
        if cfg!(unix) {
            let found = found.unwrap();
            assert_eq!(found.id, format!("chrome-{port}"));
            assert_eq!(
                found.summary(),
                json!({"id": found.id, "browser": "chrome", "name": "Chromium"})
            );
        } else {
            assert_eq!(found, None, "no owner attestation on this platform");
        }
        drop(listener);
        assert_eq!(
            chrome(directory.path(), "Chromium"),
            None,
            "nothing listens"
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_linked_or_oversize_port_file_is_not_followed() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let real = directory_with(&format!("{port}\n/devtools/browser/x\n"));
        let linked = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink(real.path().join(PORT_FILE), linked.path().join(PORT_FILE))
            .unwrap();
        assert_eq!(chrome(linked.path(), "Chromium"), None);
        let padding = " ".repeat(MAX_PORT_FILE as usize);
        let big = directory_with(&format!("{port}\n/devtools/browser/x\n{padding}"));
        assert_eq!(chrome(big.path(), "Chromium"), None);
    }

    #[cfg(unix)]
    #[test]
    fn a_port_file_of_another_account_is_not_read() {
        let directory = directory_with("1234\n/devtools/browser/x\n");
        let file = directory.path().join(PORT_FILE);
        assert!(owned_text(&file, euid()).is_some());
        assert_eq!(owned_text(&file, euid() + 1), None);
    }

    #[cfg(unix)]
    #[test]
    fn a_pipe_in_place_of_the_port_file_is_not_waited_on() {
        let directory = tempfile::tempdir().unwrap();
        let name =
            std::ffi::CString::new(directory.path().join(PORT_FILE).to_str().unwrap()).unwrap();
        // SAFETY: a valid NUL-terminated path.
        assert_eq!(unsafe { libc::mkfifo(name.as_ptr(), 0o600) }, 0);
        assert_eq!(chrome(directory.path(), "Chromium"), None);
    }

    #[test]
    fn only_listeners_on_the_loopback_port_count_and_their_users_are_read() {
        let table = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n\
   0: 0100007F:2382 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 11 1\n\
   1: 0100007F:2382 0100007F:9999 01 00000000:00000000 00:00000000 00000000  1000        0 12 1\n\
   2: 00000000:2382 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1001        0 13 1\n\
   3: 0200007F:2382 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1002        0 14 1\n\
   4: 0100007F:2383 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1003        0 15 1\n";
        // 0x2382 is 9090: the connected socket, the other loopback address and the other port are not listeners on it.
        assert_eq!(
            listener_uids(table, ["0100007F", "00000000"], 9090),
            [1000, 1001]
        );
        assert!(listener_uids(table, ["0100007F", "00000000"], 1).is_empty());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_listener_of_this_user_is_its_own_and_a_port_nothing_listens_on_is_not() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        assert!(listener_is_mine(port));
        drop(listener);
        assert!(!listener_is_mine(port));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_debug_profile_is_read_from_either_form_of_a_command_line() {
        let dir = Some(PathBuf::from("/home/me/my profile"));
        // Separate arguments, as Firefox and a stand-in browser have them.
        assert_eq!(
            debug_profile(
                b"chromium\0--user-data-dir=/home/me/my profile\0--remote-debugging-port=0\0"
            ),
            dir
        );
        // One string with spaces, which is what every Chromium process shows after it rewrites its title.
        assert_eq!(
            debug_profile(
                b"/usr/lib/chromium/chromium --headless=new --user-data-dir=/home/me/my profile --remote-debugging-port=0 about:blank"
            ),
            dir
        );
        assert_eq!(
            debug_profile(
                b"firefox\0-profile\0/home/me/my profile\0--remote-debugging-port\x000\0"
            ),
            dir
        );
        for other in [
            &b"/usr/lib/chromium/chromium --user-data-dir=/home/me/x"[..],
            b"chromium\0--remote-debugging-port=0\0",
            b"chromium\0--remote-debugging-port=0\0--user-data-dir=relative\0",
            b"/usr/lib/chromium/chromium --type=renderer --user-data-dir=/home/me/x",
            b"",
        ] {
            assert_eq!(debug_profile(other), None, "{other:?}");
        }
    }
}
