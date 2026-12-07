//! Cline: read-only. Its CLI has no documented way to list models or change them in a running session, so this reports the
//! model and reasoning effort its provider settings name (`providers.json`, found the way the CLI finds it). That is what the
//! next session will use, not proof of what the running one uses (`-m`, `--thinking` and `/model` can differ), so the client
//! shows it as configured. Switching waits for an observed `/model` on a real Cline (#3931).
use super::{text, Capability, ModelAdapter, ModelAgent, ModelList, Observed, Target};
use crate::{Error, Result};
use serde::Deserialize;
use std::{fs::File, io::Read};

const MAX_BYTES: u64 = 1024 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Store {
    last_used_provider: Option<String>,
    providers: std::collections::HashMap<String, Provider>,
}
#[derive(Deserialize)]
struct Provider {
    settings: Option<Settings>,
}
#[derive(Deserialize)]
struct Settings {
    model: Option<String>,
    reasoning: Option<Reasoning>,
}
#[derive(Deserialize)]
struct Reasoning {
    enabled: Option<bool>,
    effort: Option<String>,
}

pub(super) struct Cline;
impl ModelAdapter for Cline {
    /// The configured model and effort of the last used provider. A host with no store, or one that names no model, answers
    /// with a reason; a damaged or oversized store is an error. Only those two bounded labels leave the host, never auth fields.
    fn list(&self, _: &Target) -> Result<ModelList> {
        let mut list = ModelList::new(
            ModelAgent::Cline,
            Some("clineProviderSettings"),
            Vec::new(),
            Capability::read_only("providerSettings", "agent_cannot_switch"),
        );
        let path = lazysh_account_usage::cline_settings_paths()
            .ok()
            .and_then(|paths| paths.into_iter().next())
            .ok_or(Error::InvalidArgument)?;
        let file = match File::open(&path) {
            Ok(file) if file.metadata()?.is_file() => file,
            Ok(_) => return Err(Error::InvalidArgument),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                list.reason = Some("ProviderSettingsMissing");
                return Ok(list);
            }
            Err(error) => return Err(error.into()),
        };
        let mut bytes = Vec::new();
        file.take(MAX_BYTES + 1).read_to_end(&mut bytes)?;
        if bytes.len() as u64 > MAX_BYTES {
            return Err(Error::TooLarge);
        }
        let store: Store = serde_json::from_slice(&bytes).map_err(|_| Error::InvalidArgument)?;
        let settings = store
            .last_used_provider
            .and_then(|name| store.providers.into_iter().find(|(id, _)| *id == name))
            .and_then(|(_, provider)| provider.settings);
        let Some((model, reasoning)) = settings.and_then(|s| Some((s.model?, s.reasoning))) else {
            list.reason = Some("NoConfiguredModel");
            return Ok(list);
        };
        // Cline's `--thinking none` is stored as reasoning turned off.
        let effort = match reasoning {
            Some(Reasoning {
                enabled: Some(false),
                ..
            }) => Some("none".to_owned()),
            Some(Reasoning { effort, .. }) => effort,
            None => None,
        };
        list.current = Some(Observed {
            model: text(&model)?.to_owned(),
            effort: effort.as_deref().map(text).transpose()?.map(str::to_owned),
        });
        Ok(list)
    }
}
