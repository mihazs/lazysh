//! `lazysh-agent models` and `set-model`: which models an agent offers on this host and, where a verified mechanism exists,
//! switching one (#2236, #3925). Lists come from the agent's own files, never from a list in the app. Every agent kind has an
//! adapter; one without a verified mechanism answers `capability.readOnly` with a fixed reason, so the app degrades instead of failing.
use crate::{Error, Result};
use clap::ValueEnum;
use serde::Serialize;
use std::{marker::PhantomData, path::PathBuf};

mod antigravity;
mod claude;
mod cline;
pub(crate) mod codex;
mod gemini;
mod grok;
mod kimi;
mod multiplexers;
mod opencode;
mod pi;
mod screen;

const MAX_TEXT: usize = 400;

#[derive(Clone, Copy, Debug, Eq, PartialEq, ValueEnum)]
pub enum ModelAgent {
    Claude,
    Codex,
    Opencode,
    Antigravity,
    Gemini,
    Grok,
    Cline,
    Copilot,
    Kimi,
    Droid,
    Cursor,
    Amp,
    Pi,
}
impl ModelAgent {
    fn name(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::Opencode => "opencode",
            Self::Antigravity => "antigravity",
            Self::Gemini => "gemini",
            Self::Grok => "grok",
            Self::Cline => "cline",
            Self::Copilot => "copilot",
            Self::Kimi => "kimi",
            Self::Droid => "droid",
            Self::Cursor => "cursor",
            Self::Amp => "amp",
            Self::Pi => "pi",
        }
    }
}

/// What a command is about: the pane to drive and the agent session whose files tell the running version.
#[derive(Clone, Debug, Default)]
pub struct Target {
    /// The pane as the agent's hook report names it: a tmux pane id such as `%7`, `zellij:<session>:<n>` or
    /// `herdr:<session>:<pane id>`; without one nothing can be switched.
    pub pane_id: Option<String>,
    /// `tmux:<label>` for a pane on a named tmux server; absent for the default server and for Zellij and Herdr panes.
    pub server: Option<String>,
    pub session_id: Option<String>,
}
impl Target {
    pub fn new(
        pane_id: Option<String>,
        server: Option<String>,
        session_id: Option<String>,
    ) -> Result<Self> {
        let pane_ok = pane_id.as_deref().is_none_or(|pane| {
            pane.strip_prefix('%').map_or_else(
                || lazysh_common::valid_pane_identity(pane),
                |rest| {
                    !rest.is_empty() && rest.len() <= 12 && rest.bytes().all(|b| b.is_ascii_digit())
                },
            )
        });
        let server_ok = server.as_deref().is_none_or(crate::pane_server::valid);
        let session_ok = session_id.as_deref().is_none_or(|id| {
            id.len() <= 128
                && id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        });
        if !(pane_ok && server_ok && session_ok) {
            return Err(Error::InvalidArgument);
        }
        Ok(Self {
            pane_id,
            server,
            session_id,
        })
    }
}

/// One change: a model id and/or an effort id taken from `ModelList::models`. Never raw text or keys.
#[derive(Clone, Debug)]
pub struct Change {
    pub model: Option<String>,
    pub effort: Option<String>,
}

#[derive(Serialize)]
pub struct Effort {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub description: Option<String>,
}
#[cfg(test)]
impl Effort {
    /// A level that has only its id, as a test list needs it.
    fn plain(id: &str) -> Self {
        Self {
            id: id.to_owned(),
            name: None,
            description: None,
        }
    }
}
#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Model {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    /// `main`, or `more` for the models an agent keeps behind its own "More models" row.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub section: Option<&'static str>,
    pub default_effort: Option<String>,
    /// The levels this model supports, in the agent's order; effort is always per model.
    pub efforts: Vec<Effort>,
    /// A heading the picker lists the model under (OpenCode: its provider); absent when the agent has no such grouping.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
    /// The id the agent's own transcript reports for this model, when that is not `id` (OpenCode reports no provider).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reported_as: Option<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Capability {
    pub version: u8,
    pub can_model: bool,
    pub can_effort: bool,
    /// `refuse` a change asked while a turn runs (`queue` and `apply` exist for agents that allow them).
    pub mid_turn: &'static str,
    pub mechanism: &'static str,
    /// Why nothing can be switched: `agent_cannot_switch`, `no_input_path` (no pane, or one this host cannot type into), `unsupported_version` or `catalog_missing`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub read_only: Option<&'static str>,
}
impl Capability {
    pub(crate) fn read_only(mechanism: &'static str, reason: &'static str) -> Self {
        Self {
            version: 1,
            can_model: false,
            can_effort: false,
            mid_turn: "refuse",
            mechanism,
            read_only: Some(reason),
        }
    }
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Actions {
    pub list_models: bool,
    pub set_model: bool,
    pub set_effort: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelList {
    pub schema_version: u8,
    pub agent: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fetched_at: Option<String>,
    /// What the session uses now, when the agent can say (not the saved default); for an agent that reports nothing else (Cline), what its own
    /// settings name: configured, not proof of the running session.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current: Option<Observed>,
    pub models: Vec<Model>,
    pub capability: Capability,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<&'static str>,
    pub actions: Actions,
}
impl ModelList {
    pub(crate) fn new(
        agent: ModelAgent,
        source: Option<&'static str>,
        models: Vec<Model>,
        capability: Capability,
    ) -> Self {
        let actions = Actions {
            list_models: !models.is_empty(),
            set_model: capability.can_model,
            set_effort: capability.can_effort,
        };
        Self {
            schema_version: 1,
            agent: agent.name(),
            source,
            fetched_at: None,
            current: None,
            models,
            capability,
            reason: None,
            actions,
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Observed {
    pub model: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Outcome {
    pub schema_version: u8,
    /// `applied`, `queued` or `refused`.
    pub result: &'static str,
    /// One of `not_confirmed`, `dialog_closed`, `unknown_model`, `unsupported_effort`, `pane_busy`, `timeout` or a read-only reason.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub observed: Option<Observed>,
}
impl Outcome {
    pub(crate) fn applied(observed: Observed) -> Self {
        Self {
            schema_version: 1,
            result: "applied",
            reason: None,
            observed: Some(observed),
        }
    }
    /// The change reached the agent and applies from its next turn; `observed` is what the agent now holds.
    pub(crate) fn queued(observed: Observed) -> Self {
        Self {
            result: "queued",
            ..Self::applied(observed)
        }
    }
    pub(crate) fn refused(reason: &'static str, observed: Option<Observed>) -> Self {
        Self {
            schema_version: 1,
            result: "refused",
            reason: Some(reason),
            observed,
        }
    }
}

/// One agent's way of listing and switching models. Adding an agent kind is one implementation and one arm of `adapter`.
pub(crate) trait ModelAdapter {
    fn list(&self, target: &Target) -> Result<ModelList>;
    /// Switches the session to `model`, already checked against a fresh list that is not read-only. The default is for an
    /// adapter with no mechanism.
    fn switch(&self, _: &Target, _: &ModelList, _: &Model, _: &Change) -> Result<Outcome> {
        Ok(Outcome::refused("agent_cannot_switch", None))
    }
    /// Answers a change: refused when the list is read-only (with its reason) or lacks the model, otherwise `switch`.
    fn set(&self, target: &Target, change: &Change) -> Result<Outcome> {
        let list = self.list(target)?;
        match chosen(&list, change) {
            Ok(model) => self.switch(target, &list, model, change),
            Err(refusal) => Ok(refusal),
        }
    }
}

/// A kind with no verified mechanism yet: no list, read-only with a reason the app can show.
struct ReadOnly(ModelAgent);
impl ModelAdapter for ReadOnly {
    fn list(&self, _: &Target) -> Result<ModelList> {
        Ok(ModelList::new(
            self.0,
            None,
            Vec::new(),
            Capability::read_only("none", "agent_cannot_switch"),
        ))
    }
}

fn adapter(agent: ModelAgent) -> Box<dyn ModelAdapter> {
    match agent {
        ModelAgent::Claude => Box::new(claude::Claude),
        ModelAgent::Antigravity => Box::new(antigravity::Antigravity),
        ModelAgent::Codex => Box::new(codex::Codex),
        ModelAgent::Opencode => Box::new(opencode::Opencode),
        ModelAgent::Cline => Box::new(cline::Cline),
        ModelAgent::Gemini => Box::new(gemini::Gemini),
        ModelAgent::Grok => Box::new(grok::Grok),
        ModelAgent::Kimi => Box::new(screen::Screen::<kimi::KimiCode>(PhantomData)),
        ModelAgent::Pi => Box::new(screen::Screen::<pi::Pi>(PhantomData)),
        other => Box::new(ReadOnly(other)),
    }
}

pub fn list(agent: ModelAgent, target: &Target) -> Result<ModelList> {
    adapter(agent).list(target)
}
/// Shows the sub-agent `thread` (the id Codex's `/subagents` list prints) in the Codex of the pane `target` names, and answers `opened`
/// only after the list read again marks it as the one shown (#4157).
pub fn open_codex_thread(target: &Target, thread: &str) -> Result<ThreadOutcome> {
    codex::open_thread(target, thread)
}
pub use codex::ThreadOutcome;
pub fn set(agent: ModelAgent, target: &Target, change: &Change) -> Result<Outcome> {
    if change.model.is_none() && change.effort.is_none()
        || change.effort.is_some() && change.model.is_none()
    {
        return Err(Error::InvalidArgument);
    }
    adapter(agent).set(target, change)
}

/// The model a change names, out of a fresh list; or the refusal to answer with when the list is read-only or lacks it.
fn chosen<'a>(list: &'a ModelList, change: &Change) -> std::result::Result<&'a Model, Outcome> {
    if let Some(reason) = list.capability.read_only {
        return Err(Outcome::refused(reason, None));
    }
    list.models
        .iter()
        .find(|model| Some(&model.id) == change.model.as_ref())
        .ok_or_else(|| Outcome::refused("unknown_model", None))
}

/// Text taken from an agent's file: non-empty, bounded and free of control characters.
pub(crate) fn text(value: &str) -> Result<&str> {
    if value.is_empty() || value.len() > MAX_TEXT || value.chars().any(char::is_control) {
        return Err(Error::InvalidArgument);
    }
    Ok(value)
}
pub(crate) fn config_dir(variable: &str, default: &str) -> Option<PathBuf> {
    let root = std::env::var_os(variable)
        .map(PathBuf::from)
        .or_else(|| dirs::home_dir().map(|home| home.join(default)))?;
    root.is_absolute().then_some(root)
}
