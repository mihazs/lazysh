use super::{Error, Result, TranscriptAgent};
use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
    time::SystemTime,
};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Discovery {
    pub(super) schema_version: u8,
    pub(super) agent: TranscriptAgent,
    pub(super) sessions: Vec<DiscoveredSession>,
    pub(super) truncated: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct DiscoveredSession {
    pub(super) path: String,
    pub(super) name: String,
    pub(super) modified_at: String,
    pub(super) bytes: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) session_id: Option<String>,
    #[serde(skip)]
    pub(super) modified: SystemTime,
}

pub fn discover(agent: TranscriptAgent, root: Option<&Path>, limit: u8) -> Result<Discovery> {
    if !(1..=100).contains(&limit) {
        return Err(Error::InvalidArgument);
    }
    if matches!(agent, TranscriptAgent::AntigravityJsonl) {
        return Err(Error::InvalidArgument);
    }
    if agent.is_database() {
        return super::database::discover_database(agent, root, limit);
    }
    let root = match root {
        Some(path) => path.to_path_buf(),
        None if matches!(agent, TranscriptAgent::GrokAcp) => grok_sessions_root()?,
        None if matches!(agent, TranscriptAgent::Gemini) => {
            super::gemini_conversation::sessions_root()?
        }
        None if matches!(agent, TranscriptAgent::Cline) => {
            super::cline_conversation::sessions_root()?
        }
        None if matches!(agent, TranscriptAgent::DevinAtif) => std::env::var_os("XDG_DATA_HOME")
            .map(PathBuf::from)
            .filter(|path| path.is_absolute())
            .or_else(|| dirs::home_dir().map(|home| home.join(".local/share")))
            .ok_or(Error::InvalidArgument)?
            .join("devin/cli/transcripts"),
        // `QWEN_RUNTIME_DIR` moves the runtime files alone; `QWEN_HOME` is the whole `.qwen` directory.
        None if matches!(agent, TranscriptAgent::QwenCode) => ["QWEN_RUNTIME_DIR", "QWEN_HOME"]
            .into_iter()
            .find_map(|name| std::env::var_os(name).filter(|value| !value.is_empty()))
            .map(PathBuf::from)
            .or_else(|| dirs::home_dir().map(|home| home.join(".qwen")))
            .ok_or(Error::InvalidArgument)?
            .join("projects"),
        None => {
            let (variable, fallback, child) = match agent {
                TranscriptAgent::Claude => (Some("CLAUDE_CONFIG_DIR"), ".claude", "projects"),
                TranscriptAgent::Codex => (Some("CODEX_HOME"), ".codex", "sessions"),
                TranscriptAgent::Pi => (Some("PI_CODING_AGENT_DIR"), ".pi/agent", "sessions"),
                TranscriptAgent::Omp => (Some("PI_CODING_AGENT_DIR"), ".omp/agent", "sessions"),
                TranscriptAgent::Copilot => (None, ".copilot", "session-state"),
                TranscriptAgent::QoderIde => (None, ".qoder", "projects"),
                TranscriptAgent::Kimi => (Some("KIMI_SHARE_DIR"), ".kimi", "sessions"),
                TranscriptAgent::KimiCode => (Some("KIMI_CODE_HOME"), ".kimi-code", "sessions"),
                TranscriptAgent::Jcode => (Some("JCODE_HOME"), ".jcode", "sessions"),
                TranscriptAgent::Droid => (None, ".factory", "sessions"),
                TranscriptAgent::Cursor => (None, ".cursor", "projects"),
                TranscriptAgent::Senpi => {
                    (Some("SENPI_CODING_AGENT_DIR"), ".senpi/agent", "sessions")
                }
                TranscriptAgent::Omo => (
                    [
                        "OMO_CODING_AGENT_DIR",
                        "SENPI_CODING_AGENT_DIR",
                        "PI_CODING_AGENT_DIR",
                    ]
                    .into_iter()
                    .find(|name| std::env::var(name).is_ok_and(|value| !value.trim().is_empty())),
                    ".omo/agent",
                    "sessions",
                ),
                _ => return Err(Error::InvalidArgument),
            };
            variable
                .and_then(std::env::var_os)
                .filter(|value| {
                    !matches!(agent, TranscriptAgent::Senpi | TranscriptAgent::KimiCode)
                        || !value.is_empty()
                })
                .map(|value| {
                    if matches!(agent, TranscriptAgent::Omo) {
                        PathBuf::from(value.to_string_lossy().trim())
                    } else {
                        PathBuf::from(value)
                    }
                })
                .or_else(|| dirs::home_dir().map(|home| home.join(fallback)))
                .ok_or(Error::InvalidArgument)?
                .join(child)
        }
    };
    let mut discovery = Discovery {
        schema_version: 1,
        agent,
        sessions: Vec::new(),
        truncated: false,
    };
    match fs::symlink_metadata(&root) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(discovery),
        Err(error) => return Err(error.into()),
        Ok(metadata) if !metadata.is_dir() || metadata.file_type().is_symlink() => {
            return Err(Error::InvalidArgument)
        }
        Ok(_) => {}
    }
    let maximum_depth = match agent {
        TranscriptAgent::Claude => 1,
        TranscriptAgent::Codex => 3,
        TranscriptAgent::Pi
        | TranscriptAgent::Omp
        | TranscriptAgent::Omo
        | TranscriptAgent::Senpi => 1,
        TranscriptAgent::Copilot | TranscriptAgent::Droid | TranscriptAgent::Cline => 1,
        // Qwen Code: projects/<project>/chats/<session-id>.jsonl
        TranscriptAgent::QoderIde
        | TranscriptAgent::Kimi
        | TranscriptAgent::GrokAcp
        | TranscriptAgent::QwenCode => 2,
        TranscriptAgent::KimiCode => 4,
        TranscriptAgent::Cursor => 3,
        // tmp/<project>/chats/session-*.jsonl; a sub-agent's file sits one level deeper and is not listed.
        TranscriptAgent::Gemini => 2,
        TranscriptAgent::Jcode | TranscriptAgent::DevinAtif | TranscriptAgent::AmpJson => 0,
        _ => return Err(Error::InvalidArgument),
    };
    let mut pending = vec![(root, 0)];
    let mut examined = 0;
    while let Some((directory, depth)) = pending.pop() {
        for entry in fs::read_dir(directory)? {
            if examined == 10_000 {
                discovery.truncated = true;
                break;
            }
            examined += 1;
            let entry = entry?;
            let kind = entry.file_type()?;
            if kind.is_symlink() {
                continue;
            }
            if kind.is_dir() && depth < maximum_depth {
                pending.push((entry.path(), depth + 1));
                continue;
            }
            let extension = if matches!(
                agent,
                TranscriptAgent::Jcode
                    | TranscriptAgent::DevinAtif
                    | TranscriptAgent::AmpJson
                    | TranscriptAgent::Cline
            ) {
                "json"
            } else {
                "jsonl"
            };
            if !kind.is_file()
                || entry
                    .path()
                    .extension()
                    .is_none_or(|value| value != extension)
            {
                continue;
            }
            let path = entry.path();
            let expected = match agent {
                TranscriptAgent::GrokAcp => {
                    depth == 2 && path.file_name().is_some_and(|name| name == "updates.jsonl")
                }
                TranscriptAgent::Copilot => {
                    path.file_name().is_some_and(|name| name == "events.jsonl")
                }
                TranscriptAgent::QoderIde => path
                    .parent()
                    .and_then(Path::file_name)
                    .is_some_and(|name| name == "transcript"),
                TranscriptAgent::Kimi => {
                    path.file_name().is_some_and(|name| name == "context.jsonl")
                }
                TranscriptAgent::KimiCode => {
                    depth == 4 && super::kimi_code_journal::open(&path).is_ok()
                }
                TranscriptAgent::Droid => super::droid::session_filename(&path),
                TranscriptAgent::Cline => super::cline_conversation::session_path(&path),
                TranscriptAgent::Cursor => super::cursor::session_path(&path),
                TranscriptAgent::Gemini => super::gemini_conversation::session_path(&path),
                TranscriptAgent::QwenCode => path
                    .parent()
                    .and_then(Path::file_name)
                    .is_some_and(|name| name == "chats"),
                _ => true,
            };
            if !expected {
                continue;
            }
            let Some(path) = path.to_str() else {
                continue;
            };
            if path.len() > 4096 {
                continue;
            }
            let metadata = entry.metadata()?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::MetadataExt;
                if metadata.uid() != unsafe { libc::geteuid() } {
                    continue;
                }
            }
            let modified = metadata.modified()?;
            let modified_at = chrono::DateTime::<chrono::Utc>::from(modified).to_rfc3339();
            let name = if matches!(agent, TranscriptAgent::KimiCode) {
                entry
                    .path()
                    .parent()
                    .and_then(Path::parent)
                    .and_then(Path::parent)
                    .and_then(Path::file_name)
                    .unwrap_or(&entry.file_name())
                    .to_string_lossy()
                    .into_owned()
            } else if matches!(
                agent,
                TranscriptAgent::Copilot
                    | TranscriptAgent::Kimi
                    | TranscriptAgent::GrokAcp
                    | TranscriptAgent::Cline
            ) {
                entry
                    .path()
                    .parent()
                    .and_then(Path::file_name)
                    .unwrap_or(&entry.file_name())
                    .to_string_lossy()
                    .into_owned()
            } else {
                entry.file_name().to_string_lossy().into_owned()
            };
            // Only these layouts put the session's own id in the path (the session directory, or the UUID file name),
            // which is what ties a hook-reported session to its records; every other adapter leaves it unnamed.
            let session_id = match agent {
                TranscriptAgent::Copilot | TranscriptAgent::Kimi | TranscriptAgent::KimiCode => {
                    Some(name.clone())
                }
                TranscriptAgent::Droid | TranscriptAgent::QwenCode => path_stem(&entry.path()),
                _ => None,
            };
            discovery.sessions.push(DiscoveredSession {
                path: path.into(),
                name,
                modified_at,
                bytes: metadata.len(),
                modified,
                session_id,
            });
            discovery.sessions.sort_unstable_by(|left, right| {
                right
                    .modified
                    .cmp(&left.modified)
                    .then_with(|| left.path.cmp(&right.path))
            });
            if discovery.sessions.len() > usize::from(limit) {
                discovery.sessions.pop();
                discovery.truncated = true;
            }
        }
        if examined == 10_000 {
            discovery.truncated = true;
            break;
        }
    }
    // Read only for the sessions that are listed: the first message id is what a hook report names.
    if matches!(agent, TranscriptAgent::Cline) {
        for session in &mut discovery.sessions {
            session.session_id =
                super::cline_conversation::first_message_id(Path::new(&session.path));
        }
    }
    Ok(discovery)
}

fn path_stem(path: &Path) -> Option<String> {
    path.file_stem()
        .and_then(|stem| stem.to_str())
        .map(str::to_owned)
}

/// The pinned provider uses a nonempty override verbatim, including relative paths.
/// Resolve only: never call the provider's directory-creating/cached getter.
#[allow(deprecated)] // Matches the provider's USERPROFILE-first Windows home contract.
fn grok_sessions_root() -> Result<PathBuf> {
    std::env::var_os("GROK_HOME")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .or_else(|| std::env::home_dir().map(|path| path.join(".grok")))
        .map(|path| path.join("sessions"))
        .ok_or(Error::InvalidArgument)
}
