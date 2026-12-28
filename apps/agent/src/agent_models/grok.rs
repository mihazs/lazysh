//! Grok Build (observed on 1.0.116, with a local stand-in model and no account). The list is what Grok itself keeps: the
//! endpoint's catalog in `<GROK_HOME>/models_cache.json` and the `[model.*]` tables of `config.toml`. A switch is one
//! `/model <id> [effort]` line typed into an idle prompt and read back from the session's `summary.json`.
//!
//! Grok has no session-only switch: it also saves the choice as `[models] default` (and `default_reasoning_effort`), which
//! the picker says. Its menu matches loosely (`/model bet` highlighted "Fixture Beta" and Enter switched to it), so Enter is
//! pressed only while the highlighted row is the one asked for.
use super::claude::{version_of, wait, Key, Pane, WAIT};
use super::multiplexers::{has_input_path, open};
use super::{
    config_dir, text, Capability, Change, Effort, Model, ModelAdapter, ModelAgent, ModelList,
    Observed, Outcome, Target,
};
use crate::transcript::grok_summary;
use crate::Result;
use serde_json::Value;
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    thread::sleep,
    time::{Duration, Instant},
};

const MECHANISM: &str = "grokModelCommand";
const MAX_CACHE_BYTES: u64 = 4 * 1024 * 1024;
const MAX_CONFIG_BYTES: u64 = 1024 * 1024;
const MAX_MODELS: usize = 64;
const MAX_EFFORTS: usize = 16;
const MAX_FOLDERS: usize = 4096;
/// Enter right behind typed characters can be taken for part of a paste: let the text land first.
const SETTLE: Duration = Duration::from_millis(300);

fn read_bounded(path: &Path, limit: u64) -> Option<String> {
    let mut content = String::new();
    fs::File::open(path)
        .ok()?
        .take(limit + 1)
        .read_to_string(&mut content)
        .ok()?;
    (content.len() as u64 <= limit).then_some(content)
}

/// An id that can be typed as one argument of `/model`.
fn typable(id: &str, extra: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && !id.starts_with('-')
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || extra.as_bytes().contains(&b))
}

fn shown(value: &Value) -> Option<String> {
    value.as_str().and_then(|v| text(v).ok()).map(str::to_owned)
}

/// One `reasoning_efforts` array and its default, the same shape in the cache and in `config.toml`.
fn efforts(levels: &[Value]) -> (Vec<Effort>, Option<String>) {
    let mut default = None;
    let list = levels
        .iter()
        .take(MAX_EFFORTS)
        .filter_map(|level| {
            let id = level["value"].as_str().filter(|id| typable(id, "_-"))?;
            if level["default"] == true {
                default = Some(id.to_owned());
            }
            Some(Effort {
                id: id.to_owned(),
                name: shown(&level["label"]),
                description: shown(&level["description"]),
            })
        })
        .collect();
    (list, default)
}

/// Lays one model table (a cache entry's `info`, or a `[model.<key>]` table) over what is already known of `key`.
fn merge(models: &mut Vec<Model>, key: &str, table: &Value) {
    if !typable(key, "._:/-") {
        return;
    }
    let at = models.iter().position(|model| model.id == key);
    if table["hidden"] == true {
        if let Some(at) = at {
            models.remove(at);
        }
        return;
    }
    let at = match at {
        Some(at) => at,
        None if models.len() < MAX_MODELS => {
            models.push(Model {
                id: key.to_owned(),
                name: key.to_owned(),
                section: Some("main"),
                ..Model::default()
            });
            models.len() - 1
        }
        None => return,
    };
    let model = &mut models[at];
    if let Some(name) = shown(&table["name"]) {
        model.name = name;
    }
    if let Some(description) = shown(&table["description"]) {
        model.description = Some(description);
    }
    if let Some(reported) = shown(&table["model"]) {
        model.reported_as = (reported != key).then_some(reported);
    }
    if let Some(levels) = table["reasoning_efforts"].as_array() {
        (model.efforts, model.default_effort) = efforts(levels);
    }
    if table["supports_reasoning_effort"] == false && !table["reasoning_efforts"].is_array() {
        (model.efforts, model.default_effort) = (Vec::new(), None);
    }
}

fn json_of(item: &toml_edit::Item) -> Value {
    fn value(item: &toml_edit::Value) -> Value {
        match item {
            toml_edit::Value::String(text) => Value::from(text.value().as_str()),
            toml_edit::Value::Boolean(flag) => Value::from(*flag.value()),
            toml_edit::Value::Array(array) => array.iter().map(value).collect(),
            toml_edit::Value::InlineTable(table) => table
                .iter()
                .map(|(key, item)| (key.to_owned(), value(item)))
                .collect::<serde_json::Map<_, _>>()
                .into(),
            _ => Value::Null,
        }
    }
    if let Some(table) = item.as_table_like() {
        table
            .iter()
            .map(|(key, item)| (key.to_owned(), json_of(item)))
            .collect::<serde_json::Map<_, _>>()
            .into()
    } else if let Some(tables) = item.as_array_of_tables() {
        tables
            .iter()
            .map(|table| json_of(&toml_edit::Item::Table(table.clone())))
            .collect()
    } else {
        item.as_value().map_or(Value::Null, value)
    }
}

struct Catalog {
    models: Vec<Model>,
    version: Option<String>,
    fetched_at: Option<String>,
}

fn catalog(root: &Path) -> Catalog {
    let cache: Value = read_bounded(&root.join("models_cache.json"), MAX_CACHE_BYTES)
        .and_then(|content| serde_json::from_str(&content).ok())
        .unwrap_or_default();
    let mut models = Vec::new();
    for (key, entry) in cache["models"].as_object().into_iter().flatten() {
        merge(&mut models, key, &entry["info"]);
    }
    let config = read_bounded(&root.join("config.toml"), MAX_CONFIG_BYTES)
        .and_then(|content| content.parse::<toml_edit::DocumentMut>().ok());
    let tables = config
        .as_ref()
        .and_then(|config| config.get("model"))
        .and_then(toml_edit::Item::as_table_like);
    for (key, table) in tables.into_iter().flat_map(|tables| tables.iter()) {
        merge(&mut models, key, &json_of(table));
    }
    Catalog {
        models,
        version: shown(&cache["grok_version"]),
        fetched_at: shown(&cache["fetched_at"]),
    }
}

/// `sessions/<percent-encoded folder>/<session id>/summary.json`.
fn summary_path(root: &Path, session: &str) -> Option<PathBuf> {
    fs::read_dir(root.join("sessions"))
        .ok()?
        .flatten()
        .take(MAX_FOLDERS)
        .map(|folder| folder.path().join(session).join("summary.json"))
        .find(|path| path.is_file())
}

/// The listed model a session record names: by its id, else by the name its requests carry.
fn listed<'a>(models: &'a [Model], reported: &str) -> Option<&'a Model> {
    models
        .iter()
        .find(|model| model.id == reported)
        .or_else(|| {
            models
                .iter()
                .find(|model| model.reported_as.as_deref() == Some(reported))
        })
}

fn plain(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut chars = line.chars();
    while let Some(c) = chars.next() {
        if c != '\u{1b}' {
            out.push(c);
            continue;
        }
        match chars.next() {
            Some('[') => {
                chars.find(|c| ('@'..='~').contains(c));
            }
            Some(']') => {
                chars.find(|c| matches!(c, '\u{7}' | '\\'));
            }
            _ => {}
        }
    }
    out.trim_end().to_owned()
}

/// Whether the first character after the prompt sign is drawn in italics: Grok's suggestion for the next message, which
/// Enter does not send and typing replaces. A draft is upright.
fn ghost(styled: &str) -> bool {
    let Some((_, mut rest)) = styled.split_once('❯') else {
        return false;
    };
    let mut italic = false;
    loop {
        rest = rest.trim_start();
        let Some(sequence) = rest.strip_prefix("\u{1b}[") else {
            return italic && !rest.is_empty();
        };
        let Some((parameters, after)) = sequence.split_once('m') else {
            return false;
        };
        let mut codes = parameters.split(';');
        while let Some(code) = codes.next() {
            match code {
                "" | "0" | "23" => italic = false,
                "3" => italic = true,
                // A colour's own numbers are not attributes.
                "38" | "48" | "58" => {
                    let skip = if codes.next() == Some("2") { 3 } else { 1 };
                    codes.by_ref().take(skip).for_each(drop);
                }
                _ => {}
            }
        }
        rest = after;
    }
}

struct Screen {
    lines: Vec<String>,
    styled: Vec<String>,
}
struct Composer {
    top: usize,
    bottom: usize,
    /// What follows the prompt sign, its wrapped lines joined.
    text: String,
}
impl Screen {
    fn new(styled: Vec<String>) -> Self {
        Self {
            lines: styled.iter().map(|line| plain(line)).collect(),
            styled,
        }
    }
    /// The bordered prompt box at the bottom; a question or permission card takes its place.
    fn composer(&self) -> Option<Composer> {
        let bottom = self
            .lines
            .iter()
            .rposition(|line| line.trim_start().starts_with('╰'))?;
        let top = self.lines[..bottom]
            .iter()
            .rposition(|line| line.trim_start().starts_with('╭'))?;
        let mut inner = self.lines[top + 1..bottom]
            .iter()
            .map(|line| line.trim().trim_matches('│').trim());
        let first = inner.next()?.strip_prefix('❯')?.trim();
        let text = std::iter::once(first)
            .chain(inner)
            .collect::<Vec<_>>()
            .join(" ")
            .trim()
            .to_owned();
        Some(Composer { top, bottom, text })
    }
    /// An empty prompt (or only the suggestion) with no turn running: the only state `/model` is typed into.
    fn idle(&self) -> bool {
        self.composer().is_some_and(|composer| {
            let busy = self.lines[composer.bottom..]
                .iter()
                .any(|line| line.contains("Ctrl+c:cancel"))
                || self.lines[composer.top.saturating_sub(2)..composer.top]
                    .iter()
                    .any(|line| line.contains("[stop]"));
            !busy && (composer.text.is_empty() || ghost(&self.styled[composer.top + 1]))
        })
    }
    /// The highlighted row of the completion menu, drawn between two rules right above the prompt box.
    fn menu_row(&self) -> Option<&str> {
        let below = self.composer()?.top.checked_sub(1)?;
        let rule = |line: &str| line.trim_start().starts_with('─');
        if !rule(&self.lines[below]) {
            return None;
        }
        self.lines[..below]
            .iter()
            .rev()
            .take_while(|line| !rule(line))
            .find_map(|line| line.trim_start().strip_prefix('❯'))
            .map(str::trim)
    }
}

/// Whether a menu row is the one for `name`: the name, maybe its "(current)" or "(active)" mark, then the start of its
/// description (a narrow pane wraps or cuts it). "Grok 4" is not "Grok 4 Fast".
fn row_is(row: &str, name: &str, description: Option<&str>) -> bool {
    let Some(rest) = row.strip_prefix(name) else {
        return false;
    };
    if !rest.is_empty() && !rest.starts_with(' ') {
        return false;
    }
    let rest = rest.trim_start();
    let rest = rest
        .strip_prefix("(current)")
        .or_else(|| rest.strip_prefix("(active)"))
        .unwrap_or(rest)
        .trim();
    rest.is_empty()
        || description
            .is_some_and(|description| description.starts_with(rest.trim_end_matches('…').trim()))
}

fn look<P: Pane>(pane: &mut P) -> Result<Screen> {
    Ok(Screen::new(pane.styled()?))
}

/// Types the switch into an idle prompt and presses Enter only on the row asked for; `read` is what the session records.
fn drive<P: Pane>(
    pane: &mut P,
    model: &Model,
    effort: Option<&Effort>,
    read: impl Fn() -> Option<(String, Option<String>)>,
) -> Result<Outcome> {
    if !look(pane)?.idle() {
        return Ok(Outcome::refused("pane_busy", None));
    }
    let line = match effort {
        Some(effort) => format!("/model {} {}", model.id, effort.id),
        None => format!("/model {}", model.id),
    };
    pane.type_line(&line)?;
    // A wrapped line is compared without its spaces.
    let squeezed = |text: &str| text.split_whitespace().collect::<String>();
    let typed = wait(pane, WAIT, |screen| {
        Screen::new(screen.to_vec())
            .composer()
            .is_some_and(|composer| squeezed(&composer.text) == squeezed(&line))
    })?;
    if typed.is_none() {
        pane.key(Key::ClearLine)?;
        return Ok(Outcome::refused("dialog_closed", None));
    }
    sleep(SETTLE);
    let screen = look(pane)?;
    let (name, description) = match effort {
        Some(effort) => (
            effort.name.as_deref().unwrap_or(&effort.id),
            effort.description.as_deref(),
        ),
        None => (model.name.as_str(), model.description.as_deref()),
    };
    // The menu writes some level names with its own capitals.
    let expected = screen.menu_row().is_none_or(|row| {
        row_is(
            &row.to_lowercase(),
            &name.to_lowercase(),
            description.map(str::to_lowercase).as_deref(),
        )
    });
    if !expected {
        pane.key(Key::ClearLine)?;
        let reason = if effort.is_some() {
            "unsupported_effort"
        } else {
            "unknown_model"
        };
        return Ok(Outcome::refused(reason, None));
    }
    pane.key(Key::Enter)?;
    let want = effort.map(|effort| effort.id.as_str());
    let deadline = Instant::now() + WAIT;
    loop {
        let observed = read().map(|(reported, effort)| Observed {
            model: if model.reported_as.as_ref() == Some(&reported) {
                model.id.clone()
            } else {
                reported
            },
            effort,
        });
        if let Some(observed) = &observed {
            if observed.model == model.id && observed.effort.as_deref() == want {
                return Ok(Outcome::applied(observed.clone()));
            }
        }
        if Instant::now() >= deadline {
            if look(pane)?
                .composer()
                .is_some_and(|composer| composer.text.starts_with("/model"))
            {
                pane.key(Key::ClearLine)?;
            }
            return Ok(Outcome::refused("not_confirmed", observed));
        }
        sleep(Duration::from_millis(60));
    }
}

pub(super) struct Grok;
impl ModelAdapter for Grok {
    fn list(&self, target: &Target) -> Result<ModelList> {
        let Some(root) = config_dir("GROK_HOME", ".grok") else {
            return Err(crate::Error::InvalidArgument);
        };
        let catalog = catalog(&root);
        let summary = target
            .session_id
            .as_deref()
            .and_then(|id| summary_path(&root, id));
        // Observed on 1.0.116; another line stays read-only until it is observed.
        let other_version = catalog.version.as_deref().is_some_and(|version| {
            !version_of(version)
                .is_some_and(|(major, minor, patch)| (major, minor) == (1, 0) && patch >= 116)
        });
        let read_only = if catalog.models.is_empty() {
            Some("catalog_missing")
        } else if other_version {
            Some("unsupported_version")
        } else if summary.is_none() || !has_input_path(target) {
            // Without the session's own record a switch cannot be read back.
            Some("no_input_path")
        } else {
            None
        };
        let current = summary
            .and_then(|path| grok_summary(&path))
            .map(|(model, effort)| Observed {
                model: listed(&catalog.models, &model).map_or(model, |found| found.id.clone()),
                effort,
            });
        let mut list = ModelList::new(
            ModelAgent::Grok,
            Some("grokModelCatalog"),
            catalog.models,
            Capability {
                version: 1,
                can_model: read_only.is_none(),
                can_effort: read_only.is_none(),
                mid_turn: "refuse",
                mechanism: MECHANISM,
                read_only,
            },
        );
        list.fetched_at = catalog.fetched_at;
        list.current = current;
        list.reason = (read_only == Some("catalog_missing")).then_some("catalog_missing");
        Ok(list)
    }

    fn switch(
        &self,
        target: &Target,
        list: &ModelList,
        model: &Model,
        change: &Change,
    ) -> Result<Outcome> {
        let level = |id: &str| model.efforts.iter().find(|effort| effort.id == id);
        let effort = match change.effort.as_deref() {
            Some(id) => match level(id) {
                Some(effort) => Some(effort),
                None => return Ok(Outcome::refused("unsupported_effort", None)),
            },
            // A reasoning model typed without a level opens a second menu instead of switching: keep the current level,
            // else take the model's default.
            None => list
                .current
                .as_ref()
                .and_then(|current| level(current.effort.as_deref()?))
                .or_else(|| level(model.default_effort.as_deref()?))
                .or_else(|| model.efforts.first()),
        };
        let path = config_dir("GROK_HOME", ".grok")
            .zip(target.session_id.as_deref())
            .and_then(|(root, id)| summary_path(&root, id));
        let (Some(path), Some(mut pane)) = (path, open(target)?) else {
            return Ok(Outcome::refused("no_input_path", None));
        };
        drive(&mut pane, model, effort, || grok_summary(&path))
    }
}

#[cfg(test)]
mod tests;
