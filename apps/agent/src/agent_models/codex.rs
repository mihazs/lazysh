//! Codex: the models its own cache lists (`models_cache.json`), with each model's effort levels. Listing only until #3926.
use super::{
    config_dir, text, Capability, Effort, Model, ModelAdapter, ModelAgent, ModelList, Target,
};
use crate::{Error, Result};
use serde::Deserialize;
use std::{fs::File, io::Read};

/// Codex's cache holds about a dozen entries of a few kilobytes each (mostly prompt templates); a larger file is not it.
const MAX_CACHE_BYTES: u64 = 4 * 1024 * 1024;
const MAX_MODELS: usize = 64;
const MAX_EFFORTS: usize = 16;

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

pub(super) struct Codex;
impl ModelAdapter for Codex {
    /// The models Codex lists for this host, in its own priority order. A missing cache (Codex never ran here) is an
    /// empty list with a reason; an unreadable one is an error.
    fn list(&self, _: &Target) -> Result<ModelList> {
        let capability = || Capability::read_only("modelCache", "agent_cannot_switch");
        let Some(path) =
            config_dir("CODEX_HOME", ".codex").map(|root| root.join("models_cache.json"))
        else {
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
                let mut list = ModelList::new(ModelAgent::Codex, None, Vec::new(), capability());
                list.reason = Some("ModelCacheMissing");
                return Ok(list);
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
                        Ok(Effort {
                            id: text(&level.effort)?.to_owned(),
                            name: None,
                            description: level
                                .description
                                .as_deref()
                                .map(text)
                                .transpose()?
                                .map(str::to_owned),
                        })
                    })
                    .collect::<Result<Vec<_>>>()?;
                Ok(Model {
                    id: text(&model.slug)?.to_owned(),
                    name: text(model.display_name.as_deref().unwrap_or(&model.slug))?.to_owned(),
                    description: model
                        .description
                        .as_deref()
                        .map(text)
                        .transpose()?
                        .map(str::to_owned),
                    section: None,
                    default_effort: model
                        .default_reasoning_level
                        .as_deref()
                        .map(text)
                        .transpose()?
                        .map(str::to_owned),
                    efforts,
                    ..Model::default()
                })
            })
            .collect::<Result<Vec<_>>>()?;
        let mut list = ModelList::new(
            ModelAgent::Codex,
            Some("codexModelCache"),
            models,
            capability(),
        );
        list.fetched_at = cache
            .fetched_at
            .as_deref()
            .map(text)
            .transpose()?
            .map(str::to_owned);
        Ok(list)
    }
}
