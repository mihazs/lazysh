//! OpenCode 2.x: models and variants come from its loopback background service (`GET /api/model`), and a switch is one
//! `POST /api/session/{id}/model`, so nothing is typed into a terminal and no multiplexer is needed. The service's own
//! credentials stay in `opencode_service`; the listing carries keys, base URLs and headers, which are never copied: only
//! provider, id, name, status and variant ids are read. The service accepts an unknown variant, so the ids are checked
//! against a fresh listing before the POST and the session is read again after it.
//!
//! The service reports a model as a provider and an id; the list here names one `provider/id` (a provider has no `/`), so
//! the same model offered by two providers stays two rows. A turn that is running finishes on its old model and the change
//! applies from the next one, which is `queued`.
use super::{
    Capability, Change, Effort, Model, ModelAdapter, ModelAgent, ModelList, Observed, Outcome,
    Target,
};
use crate::opencode_service::{discover, exclusive, id_like, pane_shows, Refusal, Service};
use crate::Result;
use chrono::Utc;
use serde_json::{json, Value};

const MECHANISM: &str = "openCodeService";
const MAX_MODELS: usize = 300;
const MAX_VARIANTS: usize = 12;
const MAX_ID: usize = 128;
const MAX_VARIANT: usize = 64;

/// A model as the service lists it, reduced to what the picker shows.
struct Entry {
    provider: String,
    id: String,
    name: String,
    variants: Vec<String>,
    deprecated: bool,
}
impl Entry {
    fn key(&self) -> String {
        format!("{}/{}", self.provider, self.id)
    }
}

/// The model a session selects now: the service's `model` of the session, or its default when it has none.
#[derive(PartialEq)]
struct Selected {
    provider: String,
    id: String,
    variant: Option<String>,
}
impl Selected {
    fn observed(&self) -> Observed {
        Observed {
            model: format!("{}/{}", self.provider, self.id),
            effort: self.variant.clone(),
        }
    }
}

/// An id the service can be asked for again: bounded, printable, never altered.
fn ident(value: &Value, max: usize) -> Option<&str> {
    value.as_str().filter(|text| {
        !text.is_empty() && text.chars().count() <= max && !text.chars().any(char::is_control)
    })
}
fn provider_of(value: &Value) -> Option<&str> {
    ident(value, 64).filter(|provider| !provider.contains('/'))
}

fn entry(value: &Value) -> Option<Entry> {
    if value["enabled"] == false {
        return None;
    }
    let provider = provider_of(&value["providerID"])?;
    let id = ident(&value["id"], MAX_ID)?;
    if provider.len() + 1 + id.len() > MAX_ID {
        return None;
    }
    let mut variants: Vec<String> = Vec::new();
    for variant in value["variants"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|variant| ident(&variant["id"], MAX_VARIANT))
    {
        if variants.len() < MAX_VARIANTS && !variants.iter().any(|known| known == variant) {
            variants.push(variant.to_owned());
        }
    }
    let name: String = value["name"]
        .as_str()
        .unwrap_or(id)
        .chars()
        .filter(|c| !c.is_control())
        .take(MAX_ID)
        .collect();
    Some(Entry {
        provider: provider.to_owned(),
        id: id.to_owned(),
        name: if name.trim().is_empty() {
            id.to_owned()
        } else {
            name
        },
        variants,
        deprecated: value["status"] == "deprecated",
    })
}

fn models(service: &Service) -> std::result::Result<Vec<Entry>, Refusal> {
    match service.call("GET", "/api/model", None)? {
        (200, body) => Ok(body["data"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(entry)
            .take(MAX_MODELS)
            .collect()),
        _ => Err("unsupported"),
    }
}

fn selected_in(model: &Value) -> Option<Selected> {
    Some(Selected {
        provider: provider_of(&model["providerID"])?.to_owned(),
        id: ident(&model["id"], MAX_ID)?.to_owned(),
        // The service stores `default` for a session switched without a variant.
        variant: ident(&model["variant"], MAX_VARIANT)
            .filter(|variant| *variant != "default")
            .map(str::to_owned),
    })
}

/// What the session uses, or `None` when neither the session nor the service default names a model.
fn selected(service: &Service, session: &str) -> std::result::Result<Option<Selected>, Refusal> {
    match service.call("GET", &format!("/api/session/{session}"), None)? {
        (200, body) => {
            if let Some(model) = selected_in(&body["data"]["model"]) {
                return Ok(Some(model));
            }
        }
        (404, _) => return Err("gone"),
        _ => return Err("unsupported"),
    }
    match service.call("GET", "/api/model/default", None)? {
        (200, body) => Ok(selected_in(&body["data"])),
        (404, _) => Ok(None),
        _ => Err("unsupported"),
    }
}

/// Why a service that cannot be used here is read-only. A stopped, unreachable or unauthorised service lists nothing.
fn read_only_reason(refusal: Refusal) -> &'static str {
    match refusal {
        "unsupported" => "unsupported_version",
        "gone" => "agent_cannot_switch",
        _ => "catalog_missing",
    }
}

pub(super) struct Opencode;
impl ModelAdapter for Opencode {
    fn list(&self, target: &Target) -> Result<ModelList> {
        let read_only = |reason| {
            Ok(ModelList::new(
                ModelAgent::Opencode,
                None,
                Vec::new(),
                Capability::read_only(MECHANISM, reason),
            ))
        };
        let Some(session) = target.session_id.as_deref().filter(|id| id_like(id, "ses")) else {
            return read_only("agent_cannot_switch");
        };
        let service = match discover() {
            Ok(service) => service,
            Err(refusal) => return read_only(read_only_reason(refusal)),
        };
        let (mut entries, current) = match (models(&service), selected(&service, session)) {
            (Ok(entries), Ok(current)) => (entries, current),
            (Err(refusal), _) | (_, Err(refusal)) => return read_only(read_only_reason(refusal)),
        };
        // One heading per provider, in the order the service first names them.
        let order: Vec<String> = entries.iter().fold(Vec::new(), |mut order, entry| {
            if !order.contains(&entry.provider) {
                order.push(entry.provider.clone());
            }
            order
        });
        entries.sort_by_key(|entry| {
            order
                .iter()
                .position(|provider| *provider == entry.provider)
        });
        let capability = Capability {
            version: 1,
            can_model: !entries.is_empty(),
            can_effort: entries.iter().any(|entry| !entry.variants.is_empty()),
            mid_turn: "queue",
            mechanism: MECHANISM,
            read_only: None,
        };
        let models = entries
            .iter()
            .map(|entry| Model {
                id: entry.key(),
                name: entry.name.clone(),
                section: Some(if entry.deprecated { "more" } else { "main" }),
                efforts: entry
                    .variants
                    .iter()
                    .map(|id| Effort {
                        id: id.clone(),
                        name: None,
                        description: None,
                    })
                    .collect(),
                group: Some(entry.provider.clone()),
                reported_as: Some(entry.id.clone()),
                ..Model::default()
            })
            .collect();
        let mut list = ModelList::new(
            ModelAgent::Opencode,
            Some("openCodeService"),
            models,
            capability,
        );
        list.current = current.map(|model| model.observed());
        Ok(list)
    }

    fn set(&self, target: &Target, change: &Change) -> Result<Outcome> {
        let (Some(session), Some(wanted)) = (
            target.session_id.as_deref().filter(|id| id_like(id, "ses")),
            change.model.as_deref(),
        ) else {
            // No session of this agent to switch: the same refusal as a list that is read-only.
            return Ok(Outcome::refused("agent_cannot_switch", None));
        };
        let state = crate::state_directory()?;
        let _lock = exclusive(&state)?;
        let refuse = |reason| Ok(Outcome::refused(reason, None));
        let service = match discover() {
            Ok(service) => service,
            Err(refusal) => return refuse(read_only_reason(refusal)),
        };
        // A pane given must still show this session; the app passes none when it has no live pane.
        let stale = |at: &Option<String>| -> Result<bool> {
            Ok(match at {
                Some(pane) => !pane_shows(&state, pane, session, Utc::now())?,
                None => false,
            })
        };
        if stale(&target.pane_id)? {
            return refuse("not_confirmed");
        }
        let Ok(entries) = models(&service) else {
            return refuse("not_confirmed");
        };
        let Some(entry) = entries.iter().find(|entry| entry.key() == wanted) else {
            return refuse("unknown_model");
        };
        if change
            .effort
            .as_ref()
            .is_some_and(|effort| !entry.variants.contains(effort))
        {
            return refuse("unsupported_effort");
        }
        if stale(&target.pane_id)? {
            return refuse("not_confirmed");
        }
        let mut model = json!({"id": entry.id, "providerID": entry.provider});
        if let Some(effort) = &change.effort {
            model["variant"] = effort.as_str().into();
        }
        match service.call(
            "POST",
            &format!("/api/session/{session}/model"),
            Some(&json!({"model": model})),
        ) {
            Ok((204, _)) => {}
            Ok((400, _)) => return refuse("unknown_model"),
            _ => return refuse("not_confirmed"),
        }
        let want = Selected {
            provider: entry.provider.clone(),
            id: entry.id.clone(),
            variant: change.effort.clone(),
        };
        let now = match selected(&service, session) {
            Ok(Some(now)) => now,
            _ => return refuse("not_confirmed"),
        };
        // Another client may have switched in between: say what the session holds, not what was asked.
        if now != want {
            return Ok(Outcome::refused("not_confirmed", Some(now.observed())));
        }
        Ok(if service.running(session) == Ok(true) {
            Outcome::queued(now.observed())
        } else {
            Outcome::applied(now.observed())
        })
    }
}
