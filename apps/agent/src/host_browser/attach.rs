//! Finding the Chrome or Chromium the user already runs (docs/host-browser.md, "Attaching to the normal profile").
//!
//! The user gives the browser a loopback debug endpoint: Chrome 144 or newer with "Allow remote debugging" ticked
//! at `chrome://inspect`, or any Chromium started with `--remote-debugging-port`. Either way the browser writes
//! `DevToolsActivePort` into its user-data directory. Discovery reads that file from the standard directories and,
//! on Linux, from the directory of every debuggable browser process the user runs, and keeps an endpoint only when
//! the file belongs to the user and something listens on it now (a quit or unticked browser leaves the file behind).
//! Nothing is started, written or signalled, and the client never names a port or a path: it picks an [`Endpoint::id`]
//! that [`find`] re-checks against a fresh discovery.
use super::{bidi, parse_active_port};
use crate::{Error, Result};
use serde_json::{json, Value};
use std::{
    fs, io,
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

/// A debuggable Chrome-family browser of this user that is listening on the loopback now.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Endpoint {
    /// What the client picks by: `chrome-<port>`. It names no path and carries no secret (the browser's own
    /// WebSocket path, which stays here, is the secret).
    pub id: String,
    pub name: &'static str,
    port: u16,
    path: String,
}
impl Endpoint {
    /// What the client may know: never the port's path, the profile directory or a process.
    pub fn summary(&self) -> Value {
        json!({"id": self.id, "browser": "chrome", "name": self.name})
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
        if let Some(endpoint) = endpoint(&directory, name) {
            if !found.iter().any(|known| known.id == endpoint.id) {
                found.push(endpoint);
            }
        }
    }
    found
}

/// The browser `id` names, only if discovery lists it now.
pub fn find(id: &str) -> Result<Endpoint> {
    discover()
        .into_iter()
        .find(|endpoint| endpoint.id == id)
        .ok_or(Error::Browser("AttachTargetNotFound"))
}

fn candidates() -> Vec<(PathBuf, &'static str)> {
    let home = std::env::var_os("HOME").map(PathBuf::from);
    let config = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .or_else(|| home.as_ref().map(|home| home.join(".config")));
    let mut roots = Vec::new();
    roots.extend(config);
    roots.extend(home.map(|home| home.join("Library/Application Support")));
    let mut directories: Vec<(PathBuf, &'static str)> = roots
        .iter()
        .flat_map(|root| NAMES.iter().map(move |(dir, name)| (root.join(dir), *name)))
        .collect();
    directories.extend(
        debuggable_processes()
            .into_iter()
            .map(|directory| (directory, OTHER)),
    );
    directories
}

/// The user-data directories of the browsers this user runs with a debug port, read from their command lines:
/// the only way to find a browser started with its own `--user-data-dir`, which Chrome 136 or newer requires
/// before it honors the flag.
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
        .filter_map(|cmdline| {
            let args: Vec<&[u8]> = cmdline.split(|byte| *byte == 0).collect();
            args.iter()
                .any(|arg| arg.starts_with(b"--remote-debugging-port"))
                .then(|| {
                    args.iter()
                        .find_map(|arg| arg.strip_prefix(b"--user-data-dir="))
                        .and_then(|dir| std::str::from_utf8(dir).ok())
                        .map(PathBuf::from)
                        .filter(|dir| dir.is_absolute())
                })
                .flatten()
        })
        .collect()
}
#[cfg(not(target_os = "linux"))]
fn debuggable_processes() -> Vec<PathBuf> {
    Vec::new()
}

#[cfg(unix)]
fn mine(meta: &fs::Metadata) -> bool {
    use std::os::unix::fs::MetadataExt;
    // SAFETY: geteuid has no preconditions.
    meta.uid() == unsafe { libc::geteuid() }
}
// shortcut: no ownership check off Unix, so nothing is attachable there; the relay has no browser transport there
// either. Upgrade with the Windows host support.
#[cfg(not(unix))]
fn mine(_: &fs::Metadata) -> bool {
    false
}

/// The endpoint in `directory`, if its port file is the user's, well formed, and something listens on its port.
fn endpoint(directory: &Path, name: &'static str) -> Option<Endpoint> {
    let file = directory.join(PORT_FILE);
    // Not followed: a link would let another account point this at a file of its own.
    let meta = fs::symlink_metadata(&file).ok()?;
    if !meta.is_file() || meta.len() > MAX_PORT_FILE || !mine(&meta) {
        return None;
    }
    let (port, path) = parse_active_port(&fs::read_to_string(&file).ok()?)?;
    TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST, port)), LISTEN_CHECK)
        .ok()?;
    Some(Endpoint {
        id: format!("chrome-{port}"),
        name,
        port,
        path,
    })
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
    fn an_endpoint_needs_a_port_file_of_the_user_and_a_listener() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let directory = directory_with(&format!("{port}\n/devtools/browser/x\n"));
        let found = endpoint(directory.path(), "Chromium").unwrap();
        assert_eq!(found.id, format!("chrome-{port}"));
        assert_eq!(
            found.summary(),
            json!({"id": found.id, "browser": "chrome", "name": "Chromium"})
        );
        drop(listener);
        assert_eq!(
            endpoint(directory.path(), "Chromium"),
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
        assert_eq!(endpoint(linked.path(), "Chromium"), None);
        let padding = " ".repeat(MAX_PORT_FILE as usize);
        let big = directory_with(&format!("{port}\n/devtools/browser/x\n{padding}"));
        assert_eq!(endpoint(big.path(), "Chromium"), None);
    }
}
