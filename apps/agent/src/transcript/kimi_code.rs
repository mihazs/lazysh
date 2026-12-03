use super::{open_transcript, unchanged_snapshot, Error, Result, SourceSnapshot};
use std::{
    io::Read,
    path::{Path, PathBuf},
};

pub fn read_page(
    path: &Path,
    offset: u64,
    limit: u8,
    checkpoint: Option<&str>,
) -> Result<super::TranscriptPage> {
    let receipt = super::checkpoint_records::receipt(offset, limit, checkpoint)?;
    #[cfg(unix)]
    {
        use sha2::{Digest, Sha256};
        let changed = || Error::Device("TranscriptChanged");
        let (state_path, state_snapshot, id) = identity(path)?;
        let mut file = open_transcript(path)?;
        let before = SourceSnapshot::capture(&file)?;
        let mut hash = Sha256::new();
        hash.update(b"lazysh-kimi-code-record-source-g1\0");
        hash.update(super::grok_checkpoint::identity(path, &file.metadata()?));
        hash.update(id.as_bytes());
        let source = format!("{:x}", hash.finalize());
        if receipt
            .as_ref()
            .is_some_and(|old| old.source != source || old.observed_length > before.len())
        {
            return Err(changed());
        }
        let bytes = super::snapshot::read_bytes(&mut file, before.len())?;
        if bytes.len() as u64 != before.len() {
            return Err(changed());
        }
        let first = bytes
            .split(|byte| *byte == b'\n')
            .next()
            .ok_or(Error::InvalidEvent)?;
        if first.len() > super::MAX_LINE as usize {
            return Err(Error::InvalidEvent);
        }
        let metadata: serde_json::Value =
            serde_json::from_slice(first).map_err(|_| Error::InvalidEvent)?;
        if metadata["type"].as_str() != Some("metadata")
            || metadata["protocol_version"].as_str() != Some("1.5")
        {
            return Err(Error::InvalidEvent);
        }
        unchanged_snapshot(path, &before)?;
        unchanged_snapshot(&state_path, &state_snapshot)?;
        super::checkpoint_records::page(
            &bytes,
            source,
            offset,
            limit,
            receipt.as_ref(),
            super::TranscriptAgent::KimiCode,
            false,
        )
    }
    #[cfg(not(unix))]
    {
        let _ = (path, receipt);
        Err(Error::Device("TranscriptIdentityUnsupported"))
    }
}

/// Admit only a versioned session's main-agent journal and its matching state file.
pub(super) fn identity(path: &Path) -> Result<(PathBuf, SourceSnapshot, String)> {
    if path.file_name().is_none_or(|name| name != "wire.jsonl") {
        return Err(Error::InvalidArgument);
    }
    let main = path.parent().ok_or(Error::InvalidArgument)?;
    let agents = main.parent().ok_or(Error::InvalidArgument)?;
    let session = agents.parent().ok_or(Error::InvalidArgument)?;
    if main.file_name().is_none_or(|name| name != "main")
        || agents.file_name().is_none_or(|name| name != "agents")
    {
        return Err(Error::InvalidArgument);
    }
    for directory in [main, agents, session] {
        let metadata = std::fs::symlink_metadata(directory)?;
        if !metadata.is_dir() || metadata.file_type().is_symlink() {
            return Err(Error::InvalidArgument);
        }
    }
    let id = session
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or(Error::InvalidArgument)?;
    let suffix = id.strip_prefix("session_").ok_or(Error::InvalidArgument)?;
    if uuid::Uuid::parse_str(suffix).is_err() {
        return Err(Error::InvalidArgument);
    }
    let state_path = session.join("state.json");
    let file = open_transcript(&state_path)?;
    let snapshot = SourceSnapshot::capture(&file)?;
    if snapshot.len() > 64 * 1024 {
        return Err(Error::InvalidArgument);
    }
    let mut data = Vec::new();
    file.take(64 * 1024 + 1).read_to_end(&mut data)?;
    if data.len() > 64 * 1024 || data.len() as u64 != snapshot.len() {
        return Err(Error::InvalidArgument);
    }
    let state: serde_json::Value =
        serde_json::from_slice(&data).map_err(|_| Error::InvalidEvent)?;
    if state["id"].as_str() != Some(id) || state["version"].as_u64() != Some(2) {
        return Err(Error::InvalidEvent);
    }
    unchanged_snapshot(&state_path, &snapshot)?;
    Ok((state_path, snapshot, id.to_owned()))
}
