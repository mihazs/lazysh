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
    use super::{current, read_linux};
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
    fn the_running_host_has_a_stable_opaque_boot_identity() {
        let first = current().unwrap();
        assert_eq!(first.len(), 64);
        assert_eq!(current(), Some(first));
    }
}
