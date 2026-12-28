//! Opaque identity for one live Linux or macOS tmux server and its socket. Unavailable evidence fails closed.

#[cfg(target_os = "linux")]
use std::{fs, io::Read};
#[cfg(any(target_os = "linux", target_os = "macos"))]
use std::{
    os::unix::fs::{FileTypeExt, MetadataExt},
    path::Path,
};

/// Identify the live process and socket without publishing a PID, boot ID or path.
#[cfg(target_os = "linux")]
pub fn identify(pid: u32, socket: &std::path::Path) -> Option<String> {
    identify_in(Path::new("/proc"), pid, socket)
}

/// The same over `proc_pidinfo`. A macOS start time is wall clock in microseconds, so it needs no boot ID to tell
/// one boot's process from another's.
#[cfg(target_os = "macos")]
pub fn identify(pid: u32, socket: &std::path::Path) -> Option<String> {
    let id = libc::c_int::try_from(pid).ok().filter(|id| *id > 0)?;
    // SAFETY: geteuid takes no arguments and cannot fail.
    let owner = unsafe { libc::geteuid() };
    let start = || {
        // SAFETY: proc_bsdinfo is plain data, so all zeroes is a valid value.
        let mut info: libc::proc_bsdinfo = unsafe { std::mem::zeroed() };
        let size = libc::c_int::try_from(std::mem::size_of_val(&info)).ok()?;
        // SAFETY: the kernel writes at most `size` bytes into `info`, which is that large.
        let read = unsafe {
            libc::proc_pidinfo(
                id,
                libc::PROC_PIDTBSDINFO,
                0,
                std::ptr::addr_of_mut!(info).cast(),
                size,
            )
        };
        (read == size && info.pbi_uid == owner && info.pbi_status != libc::SZOMB)
            .then_some((info.pbi_start_tvsec, info.pbi_start_tvusec))
    };
    let first = start()?;
    let sock = socket_identity(socket, owner)?;
    if start()? != first || socket_identity(socket, owner)? != sock {
        return None;
    }
    Some(digest(&format!(
        "{pid}:{}:{}:{}:{}",
        first.0, first.1, sock.0, sock.1
    )))
}

/// Other platforms do not claim an identity until they can provide the same generation evidence.
#[cfg(not(any(target_os = "linux", target_os = "macos")))]
pub fn identify(_pid: u32, _socket: &std::path::Path) -> Option<String> {
    None
}

/// The device and inode of this user's socket at an absolute, bounded path.
#[cfg(any(target_os = "linux", target_os = "macos"))]
fn socket_identity(socket: &Path, owner: u32) -> Option<(u64, u64)> {
    if !socket.is_absolute() || socket.as_os_str().len() > 4096 {
        return None;
    }
    let value = std::fs::metadata(socket).ok()?;
    (value.file_type().is_socket() && value.uid() == owner).then_some((value.dev(), value.ino()))
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn digest(evidence: &str) -> String {
    use sha2::{Digest, Sha256};
    format!("{:x}", Sha256::digest(evidence))
}

#[cfg(target_os = "linux")]
fn identify_in(procfs: &Path, pid: u32, socket: &Path) -> Option<String> {
    if pid == 0 {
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
    let boot = crate::boot_identity::read_linux(procfs)?;
    let namespace = fs::metadata(process.join("ns/pid")).ok()?;
    let first = start()?;
    let sock = socket_identity(socket, owner)?;
    let namespace_again = fs::metadata(process.join("ns/pid")).ok()?;
    if start()? != first
        || socket_identity(socket, owner)? != sock
        || fs::metadata(&process).ok()?.uid() != owner
        || (namespace.dev(), namespace.ino()) != (namespace_again.dev(), namespace_again.ino())
    {
        return None;
    }
    Some(digest(&format!(
        "{boot}:{pid}:{}:{}:{first}:{}:{}",
        namespace.dev(),
        namespace.ino(),
        sock.0,
        sock.1
    )))
}

#[cfg(all(test, any(target_os = "linux", target_os = "macos")))]
mod tests {
    use super::identify;
    use std::os::unix::net::UnixListener;

    #[cfg(target_os = "linux")]
    #[test]
    fn process_generation_changes_and_unavailable_evidence_fail_closed() {
        use super::identify_in;
        use std::fs;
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

    #[test]
    fn each_server_process_has_its_own_token_and_an_ended_one_has_none() {
        let home = tempfile::tempdir().unwrap();
        let socket = home.path().join("server.sock");
        let _server = UnixListener::bind(&socket).unwrap();
        let mut child = std::process::Command::new("sleep")
            .arg("60")
            .spawn()
            .unwrap();
        let other = identify(child.id(), &socket);
        let own = identify(std::process::id(), &socket);
        child.kill().unwrap();
        child.wait().unwrap();
        assert!(other.is_some() && own.is_some());
        assert_ne!(other, own);
        assert_eq!(identify(child.id(), &socket), None);
    }
}
