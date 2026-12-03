#[cfg(target_os = "linux")]
use std::{fs::File, io::Read, path::Path};

/// Returns an opaque identity shared by observers of the same Linux boot.
pub fn current() -> Option<String> {
    #[cfg(target_os = "linux")]
    {
        use sha2::{Digest, Sha256};
        let boot = read_linux(Path::new("/proc"))?;
        Some(format!("{:x}", Sha256::digest(boot.to_ascii_lowercase())))
    }
    #[cfg(not(target_os = "linux"))]
    {
        None
    }
}

/// An opaque installation identity used locally to distinguish a replaced host from a reboot.
pub fn installation() -> Option<String> {
    #[cfg(target_os = "linux")]
    {
        read_machine_id(Path::new("/etc/machine-id"))
    }
    #[cfg(not(target_os = "linux"))]
    {
        None
    }
}

#[cfg(target_os = "linux")]
fn read_machine_id(path: &Path) -> Option<String> {
    use sha2::{Digest, Sha256};

    let mut value = String::new();
    File::open(path)
        .ok()?
        .take(34)
        .read_to_string(&mut value)
        .ok()?;
    let identity = value.strip_suffix('\n').unwrap_or(&value);
    if identity.len() != 32
        || !identity.bytes().all(|byte| byte.is_ascii_hexdigit())
        || identity.bytes().all(|byte| byte == b'0')
    {
        return None;
    }
    Some(format!(
        "{:x}",
        Sha256::digest(identity.to_ascii_lowercase())
    ))
}

#[cfg(target_os = "linux")]
pub(crate) fn read_linux(procfs: &Path) -> Option<String> {
    let mut value = String::new();
    File::open(procfs.join("sys/kernel/random/boot_id"))
        .ok()?
        .take(129)
        .read_to_string(&mut value)
        .ok()?;
    let boot = value.trim();
    if value.len() > 128
        || boot.len() != 36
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
    Some(boot.to_owned())
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::{current, read_linux, read_machine_id};
    use std::fs;

    #[test]
    fn boot_evidence_is_bounded_and_requires_a_valid_kernel_id() {
        let root = tempfile::tempdir().unwrap();
        let directory = root.path().join("sys/kernel/random");
        fs::create_dir_all(&directory).unwrap();
        let path = directory.join("boot_id");
        assert_eq!(read_linux(root.path()), None);
        let valid = "01234567-89ab-cdef-0123-456789abcdef";
        fs::write(&path, format!("{valid}\n")).unwrap();
        assert_eq!(read_linux(root.path()).as_deref(), Some(valid));
        fs::write(&path, format!("{valid}{}", " ".repeat(128))).unwrap();
        assert_eq!(read_linux(root.path()), None);
        fs::write(&path, "01234567-89ab-cdef-0123-456789abcdeg").unwrap();
        assert_eq!(read_linux(root.path()), None);
    }

    #[test]
    fn machine_evidence_requires_a_nonzero_bounded_identity() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("machine-id");
        assert_eq!(read_machine_id(&path), None);
        fs::write(&path, "0".repeat(32)).unwrap();
        assert_eq!(read_machine_id(&path), None);
        let id = "abcdef1234567890abcdef1234567890";
        fs::write(&path, format!("{id}\n")).unwrap();
        let digest = read_machine_id(&path).unwrap();
        assert_eq!(digest.len(), 64);
        fs::write(&path, id.to_ascii_uppercase()).unwrap();
        assert_eq!(read_machine_id(&path), Some(digest));
        fs::write(&path, format!("{id}\n\n")).unwrap();
        assert_eq!(read_machine_id(&path), None);
    }

    #[test]
    fn the_running_host_has_a_stable_opaque_boot_identity() {
        let first = current().unwrap();
        assert_eq!(first.len(), 64);
        assert_eq!(current(), Some(first));
    }
}
