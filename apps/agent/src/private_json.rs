//! Small owner-only JSON state files: bounded reads that never create state, and atomic locked writes.
use crate::{Error, Result};
use serde::de::DeserializeOwned;
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::Path,
};

pub(crate) const MAX_CONFIG: u64 = 4096;
/// The largest revision a JavaScript client can represent exactly.
pub(crate) const MAX_REVISION: u64 = 9_007_199_254_740_991;

/// Held while one state file is read, changed and replaced.
pub(crate) struct Lock(File);
impl Drop for Lock {
    fn drop(&mut self) {
        // Release explicitly: a concurrent process spawn can briefly inherit
        // the file description until close-on-exec, delaying close-only unlock.
        let _ = self.0.unlock();
    }
}

fn private(metadata: &fs::Metadata, directory: bool) -> Result<()> {
    if lazysh_common::fs::owner_only(metadata, directory) {
        Ok(())
    } else {
        Err(Error::InvalidArgument)
    }
}

pub(crate) fn directory_exists(directory: &Path) -> Result<bool> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let absolute = if directory.is_absolute() {
            directory.to_owned()
        } else {
            std::env::current_dir()?.join(directory)
        };
        for parent in absolute.ancestors().skip(1) {
            if parent.as_os_str().is_empty() {
                continue;
            }
            match fs::metadata(parent) {
                Ok(metadata) => {
                    let trusted_owner =
                        metadata.uid() == 0 || metadata.uid() == unsafe { libc::geteuid() };
                    let mutable = metadata.mode() & 0o022 != 0 && metadata.mode() & 0o1000 == 0;
                    if !metadata.is_dir() || !trusted_owner || mutable {
                        return Err(Error::InvalidArgument);
                    }
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => return Err(error.into()),
            }
        }
    }
    match fs::symlink_metadata(directory) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error.into()),
        Ok(metadata) => {
            if metadata.file_type().is_symlink() {
                return Err(Error::InvalidArgument);
            }
            private(&metadata, true)?;
            Ok(true)
        }
    }
}
fn options(write: bool) -> OpenOptions {
    lazysh_common::fs::read_options(write)
}

fn open(path: &Path, write: bool) -> Result<File> {
    // Unix O_NOFOLLOW closes the check/open race; other hosts also refuse known links.
    if fs::symlink_metadata(path)?.file_type().is_symlink() {
        return Err(Error::InvalidArgument);
    }
    let file = options(write).open(path)?;
    private(&file.metadata()?, false)?;
    Ok(file)
}

/// The bytes of `name`, or `None` when the directory or file is absent. Never creates state.
pub(crate) fn read(directory: &Path, name: &str) -> Result<Option<Vec<u8>>> {
    read_limited(directory, name, MAX_CONFIG)
}

/// [`read`] for a file that may be larger than a settings file, up to `limit` bytes.
pub(crate) fn read_limited(directory: &Path, name: &str, limit: u64) -> Result<Option<Vec<u8>>> {
    if !directory_exists(directory)? {
        return Ok(None);
    }
    let file = match open(&directory.join(name), false) {
        Err(Error::Io(error)) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        result => result?,
    };
    if file.metadata()?.len() > limit {
        return Err(Error::InvalidArgument);
    }
    let mut bytes = Vec::new();
    file.take(limit + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > limit {
        return Err(Error::InvalidArgument);
    }
    Ok(Some(bytes))
}

/// Create the directory when needed and take the exclusive lock file `name`; `None` when busy.
pub(crate) fn lock(directory: &Path, name: &str) -> Result<Option<Lock>> {
    if !directory_exists(directory)? {
        lazysh_common::fs::private_directory(directory)?;
    }
    directory_exists(directory)?;
    let path = directory.join(name);
    let lock = match options(true).create_new(true).open(&path) {
        Ok(file) => {
            private(&file.metadata()?, false)?;
            file
        }
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => open(&path, true)?,
        Err(error) => return Err(error.into()),
    };
    Ok(lock.try_lock().is_ok().then_some(Lock(lock)))
}

/// Replace `name` atomically and durably. Hold the matching [`Lock`].
pub(crate) fn write(directory: &Path, name: &str, bytes: &[u8]) -> Result<()> {
    let mut temporary = tempfile::NamedTempFile::new_in(directory)?;
    temporary.write_all(bytes)?;
    temporary.write_all(b"\n")?;
    temporary.as_file().sync_all()?;
    let target = directory.join(name);
    // Windows refuses to replace a file that a reader or a scanner has open (access denied 5,
    // sharing violation 32). They let go within moments; giving up loses the write, such as the
    // outcome of a detached update.
    let mut attempts = 0;
    while let Err(refused) = temporary.persist(&target) {
        let held = cfg!(windows) && matches!(refused.error.raw_os_error(), Some(5 | 32));
        if !held || attempts == 20 {
            return Err(Error::Io(refused.error));
        }
        temporary = refused.file;
        attempts += 1;
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    #[cfg(unix)]
    File::open(directory)?.sync_all()?;
    Ok(())
}

/// The strictly parsed `name`, or the compatibility defaults when it is absent. Never creates state.
pub(crate) fn read_or_default<T: DeserializeOwned + Default>(
    directory: &Path,
    name: &str,
    valid: impl FnOnce(&T) -> bool,
) -> Result<T> {
    let Some(bytes) = read(directory, name)? else {
        return Ok(T::default());
    };
    let value: T = serde_json::from_slice(&bytes).map_err(|_| Error::InvalidArgument)?;
    if valid(&value) {
        Ok(value)
    } else {
        Err(Error::InvalidArgument)
    }
}

/// Check-and-set one revisioned file under its own lock. A busy lock or a stale revision is a `Settings` error.
pub(crate) fn update_revisioned<T: serde::Serialize>(
    directory: &Path,
    file: &str,
    lock_name: &str,
    expected_revision: u64,
    current_revision: impl FnOnce() -> Result<u64>,
    next: impl FnOnce(u64) -> T,
) -> Result<T> {
    if expected_revision >= MAX_REVISION {
        return Err(Error::InvalidArgument);
    }
    let _lock = lock(directory, lock_name)?.ok_or(Error::Settings("SettingsBusy"))?;
    if current_revision()? != expected_revision {
        return Err(Error::Settings("SettingsConflict"));
    }
    let value = next(expected_revision + 1);
    write(
        directory,
        file,
        &serde_json::to_vec(&value).map_err(|_| Error::InvalidArgument)?,
    )?;
    Ok(value)
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::{os::windows::fs::OpenOptionsExt, thread, time::Duration};

    #[test]
    fn a_state_file_held_open_for_a_moment_is_still_replaced() {
        let home = tempfile::tempdir().unwrap();
        let state = home.path().join("state");
        let _lock = lock(&state, "test.lock").unwrap().unwrap();
        write(&state, "record.json", b"running").unwrap();
        // FILE_SHARE_READ | FILE_SHARE_WRITE: a holder that does not let the file be replaced.
        let held = OpenOptions::new()
            .read(true)
            .share_mode(0x1 | 0x2)
            .open(state.join("record.json"))
            .unwrap();
        let holder = thread::spawn(move || {
            thread::sleep(Duration::from_millis(200));
            drop(held);
        });
        write(&state, "record.json", b"done").unwrap();
        holder.join().unwrap();
        assert_eq!(read(&state, "record.json").unwrap().unwrap(), b"done\n");
    }
}
