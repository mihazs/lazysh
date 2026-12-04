#[cfg(any(target_os = "linux", target_os = "macos", windows))]
use crate::managed_directory::{open, Directory};
use crate::{Error, Result};
#[cfg(any(target_os = "linux", target_os = "macos", windows))]
use serde_json::Value;
#[cfg(any(target_os = "linux", target_os = "macos", windows))]
use std::io::{BufRead, BufReader, Read, Seek};
use std::{fs::File, path::Path};

/// Bind state and journal to retained, no-follow directories before admitting this session.
#[cfg(any(target_os = "linux", target_os = "macos", windows))]
pub(super) fn open(path: &Path) -> Result<File> {
    let main = path.parent().ok_or(Error::InvalidArgument)?;
    let agents = main.parent().ok_or(Error::InvalidArgument)?;
    let session = agents.parent().ok_or(Error::InvalidArgument)?;
    if path.file_name().is_none_or(|name| name != "wire.jsonl")
        || main.file_name().is_none_or(|name| name != "main")
        || agents.file_name().is_none_or(|name| name != "agents")
    {
        return Err(Error::InvalidArgument);
    }
    let id = session
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|id| id.starts_with("session_") && id.len() <= 256)
        .ok_or(Error::InvalidArgument)?;
    let session_dir = Directory::profile(session)?;
    let agents_dir = session_dir.child("agents", false)?;
    let main_dir = agents_dir.child("main", false)?;
    let state = session_dir.open_file("state.json", open::READ)?;
    let metadata = state.metadata()?;
    if !metadata.is_file() {
        return Err(Error::InvalidArgument);
    }
    super::check_owner(&metadata)?;
    let mut bytes = Vec::new();
    state.take(65_537).read_to_end(&mut bytes)?;
    if bytes.len() > 65_536 {
        return Err(Error::InvalidArgument);
    }
    let state: Value = serde_json::from_slice(&bytes).map_err(|_| Error::InvalidArgument)?;
    if state["version"] != 2 || state["id"] != id || state["agents"]["main"]["type"] != "main" {
        return Err(Error::InvalidArgument);
    }
    let home = state["agents"]["main"]["homedir"]
        .as_str()
        .map(Path::new)
        .ok_or(Error::InvalidArgument)?;
    if !home.is_absolute()
        || !matches!((home.canonicalize(), main.canonicalize()), (Ok(left), Ok(right)) if left == right)
    {
        return Err(Error::InvalidArgument);
    }
    let mut file = main_dir.open_file("wire.jsonl", open::READ)?;
    let metadata = file.metadata()?;
    if !metadata.is_file() {
        return Err(Error::InvalidArgument);
    }
    super::check_owner(&metadata)?;
    let mut header = Vec::new();
    BufReader::new(&mut file)
        .take(65_537)
        .read_until(b'\n', &mut header)?;
    if header.len() > 65_536 || header.last() != Some(&b'\n') {
        return Err(Error::InvalidArgument);
    }
    let header: Value = serde_json::from_slice(&header).map_err(|_| Error::InvalidArgument)?;
    if header["type"] != "metadata"
        || header["protocol_version"] != "1.5"
        || header["min_protocol_version"] != "1.5"
    {
        return Err(Error::InvalidArgument);
    }
    session_dir.check()?;
    agents_dir.check()?;
    main_dir.check()?;
    file.rewind()?;
    Ok(file)
}

#[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
pub(super) fn open(_: &Path) -> Result<File> {
    Err(Error::InvalidArgument)
}
