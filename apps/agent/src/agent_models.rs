//! `lazysh-agent models`: which models an agent can use on this host (#2238), read from the agent's own
//! files and never from a list in the app. Only listing exists: no model or effort is changed here, so
//! every `actions` flag that changes something is `false` and the client keeps its chip read-only.
use crate::{Error, Result};
use clap::ValueEnum;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    fs::File,
    io::Read,
    path::{Path, PathBuf},
};

/// Codex's cache holds about a dozen entries of a few kilobytes each (mostly prompt templates); a larger file is not it.
const MAX_CACHE_BYTES: u64 = 4 * 1024 * 1024;
const MAX_MODELS: usize = 64;
const MAX_EFFORTS: usize = 16;
const MAX_TEXT: usize = 400;

#[derive(Clone, Copy, Debug, Eq, PartialEq, ValueEnum)]
pub enum ModelAgent {
    Claude,
    Codex,
}

#[derive(Deserialize)]
struct Cache {
    fetched_at: Option<String>,
    models: Vec<CachedModel>,
}
#[derive(Deserialize)]
struct CachedModel {
    slug: String,
    display_name: Option<String>,
    description: Option<String>,
    default_reasoning_level: Option<String>,
    #[serde(default)]
    supported_reasoning_levels: Vec<CachedEffort>,
    visibility: Option<String>,
    #[serde(default)]
    priority: i64,
}
#[derive(Deserialize)]
struct CachedEffort {
    effort: String,
    description: Option<String>,
}

fn text(value: &str) -> Result<&str> {
    if value.is_empty() || value.len() > MAX_TEXT || value.chars().any(char::is_control) {
        return Err(Error::InvalidArgument);
    }
    Ok(value)
}

fn codex_cache(home: Option<&Path>) -> Option<PathBuf> {
    let root = home
        .map(Path::to_path_buf)
        .or_else(|| std::env::var_os("CODEX_HOME").map(PathBuf::from))
        .or_else(|| dirs::home_dir().map(|home| home.join(".codex")))?;
    root.is_absolute().then(|| root.join("models_cache.json"))
}

/// The models Codex lists for this host, in its own priority order, with the effort levels each supports.
/// A missing cache (Codex never ran here) is an empty list with a reason; an unreadable one is an error.
fn codex(home: Option<&Path>) -> Result<Value> {
    let Some(path) = codex_cache(home) else {
        return Err(Error::InvalidArgument);
    };
    let bytes = match File::open(&path) {
        Ok(file) => {
            let mut bytes = Vec::new();
            file.take(MAX_CACHE_BYTES + 1).read_to_end(&mut bytes)?;
            if bytes.len() as u64 > MAX_CACHE_BYTES {
                return Err(Error::TooLarge);
            }
            bytes
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(unavailable("codex", "ModelCacheMissing"));
        }
        Err(error) => return Err(error.into()),
    };
    let cache: Cache = serde_json::from_slice(&bytes).map_err(|_| Error::InvalidArgument)?;
    let mut shown: Vec<&CachedModel> = cache
        .models
        .iter()
        .filter(|model| model.visibility.as_deref() == Some("list"))
        .collect();
    shown.sort_by_key(|model| model.priority);
    let models = shown
        .into_iter()
        .take(MAX_MODELS)
        .map(|model| {
            let efforts = model
                .supported_reasoning_levels
                .iter()
                .take(MAX_EFFORTS)
                .map(|level| {
                    Ok(json!({"id": text(&level.effort)?, "description": level.description.as_deref().map(text).transpose()?}))
                })
                .collect::<Result<Vec<_>>>()?;
            Ok(json!({
                "id": text(&model.slug)?,
                "name": text(model.display_name.as_deref().unwrap_or(&model.slug))?,
                "description": model.description.as_deref().map(text).transpose()?,
                "defaultEffort": model.default_reasoning_level.as_deref().map(text).transpose()?,
                "efforts": efforts,
            }))
        })
        .collect::<Result<Vec<_>>>()?;
    Ok(json!({
        "schemaVersion": 1,
        "agent": "codex",
        "source": "codexModelCache",
        "fetchedAt": cache.fetched_at.as_deref().map(text).transpose()?,
        "models": models,
        "actions": {"listModels": true, "setModel": false, "setEffort": false},
    }))
}

/// An answer for an agent or host that cannot list, with a fixed reason the app can show.
fn unavailable(agent: &str, reason: &str) -> Value {
    json!({
        "schemaVersion": 1,
        "agent": agent,
        "models": [],
        "reason": reason,
        "actions": {"listModels": false, "setModel": false, "setEffort": false},
    })
}

pub fn list(agent: ModelAgent) -> Result<Value> {
    list_in(agent, None)
}

pub(crate) fn list_in(agent: ModelAgent, codex_home: Option<&Path>) -> Result<Value> {
    match agent {
        ModelAgent::Codex => codex(codex_home),
        // Claude Code keeps no local model list; its picker is its own dialog, which a later change reads from the pane.
        ModelAgent::Claude => Ok(unavailable("claude", "NoLocalModelList")),
    }
}
