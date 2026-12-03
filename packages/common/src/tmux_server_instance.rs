//! Opaque identity for one live Linux tmux server and its socket. Unavailable evidence fails closed.

#[cfg(target_os = "linux")]
use std::{
    fs,
    io::Read,
    os::unix::fs::{FileTypeExt, MetadataExt},
    path::Path,
};

/// Identify the live process and socket without publishing a PID, boot ID or path.
#[cfg(target_os = "linux")]
pub fn identify(pid: u32, socket: &std::path::Path) -> Option<String> {
    identify_in(Path::new("/proc"), pid, socket)
}

/// Other platforms do not claim an identity until they can provide the same generation evidence.
#[cfg(not(target_os = "linux"))]
pub fn identify(_pid: u32, _socket: &std::path::Path) -> Option<String> {
    None
}

#[cfg(target_os = "linux")]
fn identify_in(procfs: &Path, pid: u32, socket: &Path) -> Option<String> {
    use sha2::{Digest, Sha256};
    if pid == 0 || !socket.is_absolute() || socket.as_os_str().len() > 4096 {
        return None;
    }
    let process = procfs.join(pid.to_string());
    let owner = unsafe { libc::geteuid() };
    if fs::metadata(&process).ok()?.uid() != owner {
        return None;
    }
    let start = || {
        let mut value = String::new();
        fs::File::open(process.join("stat"))
            .ok()?
            .take(4097)
            .read_to_string(&mut value)
            .ok()?;
        if value.len() > 4096 {
            return None;
        }
        let mut fields = value.rsplit_once(") ")?.1.split_whitespace();
        if matches!(fields.next()?, "Z" | "X") {
            return None;
        }
        fields.nth(18)?.parse::<u64>().ok()
    };
    let socket_identity = || {
        let value = fs::metadata(socket).ok()?;
        (value.file_type().is_socket() && value.uid() == owner)
            .then_some((value.dev(), value.ino()))
    };
    let boot = fs::read_to_string(procfs.join("sys/kernel/random/boot_id")).ok()?;
    let boot = boot.trim();
    if boot.len() != 36
        || !boot.bytes().enumerate().all(|(i, c)| {
            if [8, 13, 18, 23].contains(&i) {
                c == b'-'
            } else {
                c.is_ascii_hexdigit()
            }
        })
    {
        return None;
    }
    let namespace = fs::metadata(process.join("ns/pid")).ok()?;
    let first = start()?;
    let sock = socket_identity()?;
    let namespace_again = fs::metadata(process.join("ns/pid")).ok()?;
    if start()? != first
        || socket_identity()? != sock
        || fs::metadata(&process).ok()?.uid() != owner
        || (namespace.dev(), namespace.ino()) != (namespace_again.dev(), namespace_again.ino())
    {
        return None;
    }
    Some(format!(
        "{:x}",
        Sha256::digest(format!(
            "{boot}:{pid}:{}:{}:{first}:{}:{}",
            namespace.dev(),
            namespace.ino(),
            sock.0,
            sock.1
        ))
    ))
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::{identify, identify_in};
    use std::{fs, os::unix::net::UnixListener};

    #[test]
    fn process_generation_changes_and_unavailable_evidence_fail_closed() {
        let home = tempfile::tempdir().unwrap();
        let procfs = home.path().join("proc");
        fs::create_dir_all(procfs.join("sys/kernel/random")).unwrap();
        fs::write(
            procfs.join("sys/kernel/random/boot_id"),
            "01234567-89ab-cdef-0123-456789abcdef\n",
        )
        .unwrap();
        fs::create_dir_all(procfs.join("42/ns")).unwrap();
        fs::write(procfs.join("42/ns/pid"), "namespace").unwrap();
        let stat = |state: &str, start: u64| {
            format!("42 (a ) b) {state} {} {start} 0", vec!["0"; 18].join(" "))
        };
        fs::write(procfs.join("42/stat"), stat("S", 100)).unwrap();
        let socket = home.path().join("server.sock");
        let _server = UnixListener::bind(&socket).unwrap();
        let first = identify_in(&procfs, 42, &socket).unwrap();
        fs::write(procfs.join("42/stat"), stat("S", 101)).unwrap();
        assert_ne!(identify_in(&procfs, 42, &socket), Some(first));
        fs::write(procfs.join("42/stat"), stat("Z", 101)).unwrap();
        assert_eq!(identify_in(&procfs, 42, &socket), None);
        fs::write(procfs.join("42/stat"), "malformed").unwrap();
        assert_eq!(identify_in(&procfs, 42, &socket), None);
    }

    #[test]
    fn the_same_live_process_and_socket_have_one_opaque_token() {
        let home = tempfile::tempdir().unwrap();
        let first = home.path().join("one.sock");
        let second = home.path().join("two.sock");
        let _first = UnixListener::bind(&first).unwrap();
        let _second = UnixListener::bind(&second).unwrap();
        let token = identify(std::process::id(), &first).unwrap();
        assert_eq!(token.len(), 64);
        assert_eq!(identify(std::process::id(), &first), Some(token.clone()));
        assert_ne!(identify(std::process::id(), &second), Some(token));
        assert_eq!(identify(0, &first), None);
        assert_eq!(identify(std::process::id(), home.path()), None);
    }
}
