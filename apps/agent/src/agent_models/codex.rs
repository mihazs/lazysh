//! Codex. The list comes from the agent's own cache (`models_cache.json`), with each model's effort levels. A switch is made
//! the way a person makes it: open `/model`, move the highlight to the model, Enter, move it to the reasoning level (behind
//! "More reasoning…" for Max and Ultra), press `s` ("session") and read `Model changed to ... for this session only` off the
//! screen. Never pressed: Enter on a level or on the final row, which writes the default into `config.toml` (observed on 0.174.0).
use super::claude::{is_rule, press, tmux_pane, version_of, wait, Key, Pane, MAX_STEPS, WAIT};
use super::*;
use crate::{Error, Result};
use serde::Deserialize;
use std::{
    fs::{self, File},
    io::{BufRead, BufReader, Read},
    path::{Path, PathBuf},
    thread::sleep,
    time::Duration,
};

/// Codex's cache holds about a dozen entries of a few kilobytes each (mostly prompt templates); a larger file is not it.
const MAX_CACHE_BYTES: u64 = 4 * 1024 * 1024;
const MAX_MODELS: usize = 64;
const MAX_EFFORTS: usize = 16;
const MECHANISM: &str = "tmuxModelDialog";
/// Codex draws `›` in front of the prompt, and `»` while the effort is Ultra.
const PROMPT: [char; 2] = ['›', '»'];
const POPUP: &str = "choose what model and reasoning effort to use";
const SETTLE: Duration = Duration::from_millis(300);
const PLACEHOLDER: &str = "Ask Codex to do anything";
/// The line of a session's first rollout record names the Codex version; with its instructions it is a few kilobytes.
const MAX_META_BYTES: u64 = 256 * 1024;
const MAX_DAY_DIRS: usize = 800;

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
    fn list(&self, target: &Target) -> Result<ModelList> {
        let capability = || Capability::read_only(MECHANISM, "catalog_missing");
        let Some(root) = config_dir("CODEX_HOME", ".codex") else {
            return Err(Error::InvalidArgument);
        };
        let path = root.join("models_cache.json");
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
        // The dialogs and their keys were checked on Codex 0.174; another line stays read-only until it is observed.
        let known = target
            .session_id
            .as_deref()
            .and_then(|id| running_version(&root, id))
            .and_then(|version| version_of(&version));
        let read_only = if known.is_some_and(|(major, minor, _)| (major, minor) != (0, 174)) {
            Some("unsupported_version")
        } else if tmux_pane(target).is_none() {
            Some("no_input_path")
        } else {
            None
        };
        let mut list = ModelList::new(
            ModelAgent::Codex,
            Some("codexModelCache"),
            models,
            Capability {
                version: 1,
                can_model: read_only.is_none(),
                can_effort: read_only.is_none(),
                mid_turn: "refuse",
                mechanism: MECHANISM,
                read_only,
            },
        );
        list.fetched_at = cache
            .fetched_at
            .as_deref()
            .map(text)
            .transpose()?
            .map(str::to_owned);
        Ok(list)
    }

    fn switch(
        &self,
        target: &Target,
        _: &ModelList,
        model: &Model,
        change: &Change,
    ) -> Result<Outcome> {
        // Codex asks for a level after every model and offers `s` only there, so a change always names one; a model with a
        // single level has no such page and Enter on it would write the default.
        let effort = change.effort.as_ref().or(model.default_effort.as_ref());
        let Some(effort) = effort.filter(|effort| {
            model.efforts.len() > 1 && model.efforts.iter().any(|known| &known.id == *effort)
        }) else {
            return Ok(Outcome::refused("unsupported_effort", None));
        };
        let Some(mut pane) = tmux_pane(target) else {
            return Ok(Outcome::refused("no_input_path", None));
        };
        drive(&mut pane, model, effort)
    }
}

fn newest_first(dir: &Path) -> Vec<PathBuf> {
    let mut found: Vec<PathBuf> = fs::read_dir(dir)
        .map(|entries| entries.flatten().map(|entry| entry.path()).collect())
        .unwrap_or_default();
    found.sort_by(|a, b| b.cmp(a));
    found
}

/// The rollout of a session, `sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl`, newest day first. Not found (a long-ago
/// session, another layout) is not known.
pub(crate) fn rollout(root: &Path, session_id: &str) -> Option<PathBuf> {
    let suffix = format!("-{session_id}.jsonl");
    let days = newest_first(&root.join("sessions"))
        .into_iter()
        .flat_map(|year| newest_first(&year))
        .flat_map(|month| newest_first(&month))
        .take(MAX_DAY_DIRS);
    for day in days {
        let Some(file) = fs::read_dir(&day).ok()?.flatten().find(|entry| {
            entry
                .file_name()
                .to_str()
                .is_some_and(|name| name.starts_with("rollout-") && name.ends_with(&suffix))
        }) else {
            continue;
        };
        return Some(file.path());
    }
    None
}

/// The Codex version that wrote this session, from `cli_version` on the first record of its rollout.
fn running_version(root: &Path, session_id: &str) -> Option<String> {
    let mut first = String::new();
    BufReader::new(
        File::open(rollout(root, session_id)?)
            .ok()?
            .take(MAX_META_BYTES),
    )
    .read_line(&mut first)
    .ok()?;
    let record: serde_json::Value = serde_json::from_str(&first).ok()?;
    Some(record["payload"]["cli_version"].as_str()?.to_owned())
}

#[derive(Debug, Eq, PartialEq)]
enum Page {
    Models,
    /// "Select Reasoning Level for <model name>".
    Levels(String),
    /// Max and Ultra, behind "More reasoning…".
    Advanced,
}
#[derive(Debug)]
struct Row {
    label: String,
    highlighted: bool,
}
#[derive(Debug)]
struct Dialog {
    page: Page,
    rows: Vec<Row>,
    /// "s session": the footer offers the session-only key on the highlighted row.
    session_only: bool,
}
impl Dialog {
    fn highlighted(&self) -> Option<&str> {
        self.rows
            .iter()
            .find(|row| row.highlighted)
            .map(|row| row.label.as_str())
    }
}

/// The row's own name: no number, no description, no "(current)" or "(default)".
fn label_of(body: &str) -> &str {
    let label = body.split("  ").next().unwrap_or("").trim();
    match label.strip_suffix(')').and_then(|_| label.rfind(" (")) {
        Some(at) => &label[..at],
        None => label,
    }
}

/// The open dialog, read off the screen; none while a title or its footer is missing (mid-redraw, or no dialog).
fn dialog(screen: &[String]) -> Option<Dialog> {
    let (start, page) = screen.iter().enumerate().rev().find_map(|(at, line)| {
        let title = line.trim();
        let page = if title == "Select Model and Effort" {
            Page::Models
        } else if title == "Advanced Reasoning" {
            Page::Advanced
        } else {
            Page::Levels(
                title
                    .strip_prefix("Select Reasoning Level for ")?
                    .to_owned(),
            )
        };
        Some((at, page))
    })?;
    let mut rows = Vec::new();
    let mut footer = None;
    for line in &screen[start + 1..] {
        let trimmed = line.trim_start();
        if trimmed.contains("esc back") {
            footer = Some(trimmed);
            break;
        }
        let (highlighted, body) = trimmed
            .strip_prefix('›')
            .map_or((false, trimmed), |rest| (true, rest.trim_start()));
        let numbered = body.split_once(". ").filter(|(number, _)| {
            !number.is_empty() && number.bytes().all(|byte| byte.is_ascii_digit())
        });
        // A numbered row, or the highlighted one of a list that has scrolled past nine rows.
        if let Some(body) = numbered
            .map(|(_, rest)| rest)
            .or(highlighted.then_some(body))
        {
            rows.push(Row {
                label: label_of(body).to_owned(),
                highlighted,
            });
        }
    }
    Some(Dialog {
        page,
        rows,
        session_only: footer?.contains("s session"),
    })
}

/// What is typed in the prompt box, when the last prompt line is in one (an approval or a question also draws `›` rows,
/// but not inside a box). Codex rules the box only while the terminal does not report its colours; otherwise, as with any
/// client attached, it tints the box between blank rows. There an empty box shows its placeholder, so a bare mark is a draft.
fn typed(screen: &[String]) -> Option<&str> {
    let at = screen
        .iter()
        .rposition(|line| line.trim_start().starts_with(PROMPT))?;
    let text = screen[at].trim().trim_start_matches(PROMPT).trim();
    let (above, below) = (&screen[..at], &screen[at + 1..]);
    let filled = |line: &&String| !line.trim().is_empty();
    let ruled = above.iter().rfind(filled).is_some_and(|line| is_rule(line))
        && below.iter().find(filled).is_some_and(|line| is_rule(line));
    let blank = |line: Option<&String>| line.is_some_and(|line| line.trim().is_empty());
    let tinted = !text.is_empty() && blank(above.last()) && blank(below.first());
    (ruled || tinted).then_some(text)
}
/// The empty prompt box with no turn running and no dialog: the only state in which `/model` can be opened without
/// meeting a draft, an approval, a question or a dialog.
fn idle(screen: &[String]) -> bool {
    let busy = screen.iter().any(|line| line.contains("esc to interrupt"));
    !busy
        && dialog(screen).is_none()
        && typed(screen).is_some_and(|text| text.is_empty() || text == PLACEHOLDER)
}

/// What the dialog calls an effort: `xhigh` is "Extra high", the others are the id with a capital.
fn effort_label(id: &str) -> String {
    if id == "xhigh" {
        return "Extra high".to_owned();
    }
    let mut chars = id.chars();
    chars.next().map_or_else(String::new, |first| {
        first.to_uppercase().chain(chars).collect()
    })
}

/// Every `Model changed to <id> <effort>[ for this session only]` line Codex has printed on the screen, oldest first.
fn confirmations(screen: &[String]) -> Vec<&str> {
    screen
        .iter()
        .filter_map(|line| {
            line.trim_start()
                .strip_prefix('•')?
                .trim()
                .strip_prefix("Model changed to ")
        })
        .collect()
}
/// `(model id, effort)` of a confirmation that says it holds for this session only; the same line without those words
/// means Codex wrote the default, which is never accepted.
fn session_only(confirmation: &str) -> Option<(&str, &str)> {
    confirmation
        .strip_suffix(" for this session only")?
        .split_once(' ')
}

enum Step {
    At(Vec<String>),
    /// Every row was passed and none is called that.
    Missing,
    /// The dialog this step is about is no longer on the screen.
    Lost,
}
/// Moves the highlight down, wrapping, until it is on `want`; the rows of a scrolled list are reached the same way.
fn goto<P: Pane>(
    pane: &mut P,
    mut screen: Vec<String>,
    page: impl Fn(&Page) -> bool,
    want: &str,
) -> Result<Step> {
    let mut first: Option<String> = None;
    for _ in 0..MAX_STEPS {
        let Some(open) = dialog(&screen).filter(|open| page(&open.page)) else {
            return Ok(Step::Lost);
        };
        let Some(at) = open.highlighted() else {
            return Ok(Step::Lost);
        };
        if at == want {
            return Ok(Step::At(screen));
        }
        if first.as_deref() == Some(at) {
            return Ok(Step::Missing);
        }
        first.get_or_insert_with(|| at.to_owned());
        screen = press(pane, Key::Down, screen)?;
    }
    Ok(Step::Missing)
}

/// Backs out of whatever dialog is open (Escape goes back one page) and answers `reason`. Escape is only sent into a dialog:
/// at the prompt it would arm "edit previous message".
fn give_up<P: Pane>(pane: &mut P, reason: &'static str) -> Result<Outcome> {
    let mut screen = pane.screen()?;
    for _ in 0..4 {
        if dialog(&screen).is_none() {
            break;
        }
        screen = press(pane, Key::Escape, screen)?;
    }
    Ok(Outcome::refused(reason, None))
}

fn on_page<P: Pane>(pane: &mut P, page: impl Fn(&Page) -> bool) -> Result<Option<Vec<String>>> {
    wait(pane, WAIT, |screen| {
        dialog(screen).is_some_and(|open| page(&open.page))
    })
}

fn drive<P: Pane>(pane: &mut P, model: &Model, effort: &str) -> Result<Outcome> {
    if !idle(&pane.screen()?) {
        return Ok(Outcome::refused("pane_busy", None));
    }
    pane.key(Key::OpenModel)?;
    // Enter right behind typed characters is taken for part of a paste and does not submit (observed on 0.174.0): it is
    // sent once the slash menu has offered the command and a moment has passed.
    let offered = wait(pane, WAIT, |screen| {
        screen.iter().any(|line| line.contains(POPUP))
    })?;
    if offered.is_some() {
        sleep(SETTLE);
        pane.key(Key::Enter)?;
    }
    let screen = on_page(pane, |page| *page == Page::Models)?.filter(|_| offered.is_some());
    let Some(screen) = screen else {
        pane.key(Key::ClearLine)?;
        return Ok(Outcome::refused("dialog_closed", None));
    };
    match goto(pane, screen, |page| *page == Page::Models, &model.name)? {
        Step::At(_) => {}
        Step::Missing => return give_up(pane, "unknown_model"),
        Step::Lost => return give_up(pane, "dialog_closed"),
    }
    pane.key(Key::Enter)?;
    let levels = |page: &Page| matches!(page, Page::Levels(name) if *name == model.name);
    let Some(mut screen) = on_page(pane, levels)? else {
        return give_up(pane, "not_confirmed");
    };
    let label = effort_label(effort);
    let mut on = Page::Levels(model.name.clone());
    // Max and Ultra are on a page of their own, opened by the last row of the levels.
    if !dialog(&screen).is_some_and(|open| open.rows.iter().any(|row| row.label == label)) {
        match goto(pane, screen, levels, "More reasoning…")? {
            Step::At(_) => {}
            Step::Missing => return give_up(pane, "unsupported_effort"),
            Step::Lost => return give_up(pane, "dialog_closed"),
        }
        pane.key(Key::Enter)?;
        let Some(next) = on_page(pane, |page| *page == Page::Advanced)? else {
            return give_up(pane, "not_confirmed");
        };
        (screen, on) = (next, Page::Advanced);
    }
    let screen = match goto(pane, screen, |page| *page == on, &label)? {
        Step::At(screen) => screen,
        Step::Missing => return give_up(pane, "unsupported_effort"),
        Step::Lost => return give_up(pane, "dialog_closed"),
    };
    // `s` only where the footer offers it: typed anywhere else it would land in the prompt.
    if !dialog(&screen).is_some_and(|open| open.session_only) {
        return give_up(pane, "not_confirmed");
    }
    let before = confirmations(&screen).len();
    let last = confirmations(&screen).last().map(|line| (*line).to_owned());
    pane.key(Key::SessionOnly)?;
    let answered = |screen: &[String]| {
        let said = confirmations(screen);
        dialog(screen).is_none()
            && (said.len() > before || said.last().map(|line| (*line).to_owned()) != last)
    };
    let Some(screen) = wait(pane, WAIT, answered)? else {
        return give_up(pane, "not_confirmed");
    };
    let said = confirmations(&screen);
    let observed = said
        .last()
        .and_then(|line| session_only(line))
        .map(|(id, effort)| Observed {
            model: id.to_owned(),
            effort: Some(effort.to_owned()),
        });
    Ok(match observed {
        Some(observed)
            if observed.model == model.id && observed.effort.as_deref() == Some(effort) =>
        {
            Outcome::applied(observed)
        }
        other => Outcome::refused("not_confirmed", other),
    })
}

mod threads;
pub(super) use threads::open_thread;
pub use threads::ThreadOutcome;

#[cfg(test)]
mod tests;
