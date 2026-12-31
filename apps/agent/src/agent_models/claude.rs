//! Claude Code. The list comes from its own model catalog (`<config>/cache/model-catalog/*-cc.json`, version 2); a switch is
//! made the way a person makes it: open the `/model` dialog, move the highlight with the arrow keys, adjust the effort with
//! Left and Right, press `s` ("for this session only"), and read the answer back from the screen.
//!
//! Never typed: `/model <id>` and `/effort <level>`. Both were observed (2.1.326) to overwrite the saved default in
//! `~/.claude/settings.json`, and Enter in the dialog does the same; only `s` is session-only. The one Enter after `s` answers
//! the `Switch model?` question of a cached conversation, and keeps the switch session-only (observed 2.1.354).
use super::multiplexers::{has_input_path, open};
use super::screen::leave;
use super::{
    config_dir, text, Capability, Change, Effort, Model, ModelAdapter, ModelAgent, ModelList,
    Observed, Outcome, Target,
};
use crate::{Error, Result};
use serde::Deserialize;
use std::{
    fs,
    io::Read,
    path::Path,
    process::Command,
    thread::sleep,
    time::{Duration, Instant},
};

const MAX_FILE_BYTES: u64 = 1024 * 1024;
const MAX_FILES: usize = 64;
const MAX_MODELS: usize = 64;
const MAX_EFFORTS: usize = 16;
pub(super) const MAX_STEPS: usize = 40;
const POLL: Duration = Duration::from_millis(60);
pub(super) const WAIT: Duration = Duration::from_secs(3);
pub(super) const MOVED: Duration = Duration::from_millis(600);
const MECHANISM: &str = "tmuxModelDialog";

#[derive(Deserialize)]
struct Version {
    version: u64,
}
#[derive(Deserialize)]
struct CatalogFile {
    #[serde(rename = "fetchedAt", default)]
    fetched_at: u64,
    catalog: Catalog,
}
#[derive(Deserialize)]
struct Catalog {
    config: Config,
}
#[derive(Deserialize)]
struct Config {
    models: Vec<Entry>,
}
#[derive(Deserialize)]
struct Entry {
    id: String,
    name: String,
    description: Option<String>,
    section: Option<String>,
    thinking: Option<Thinking>,
    runtime: Option<Runtime>,
    min_claude_code_version: Option<String>,
}
#[derive(Deserialize)]
struct Thinking {
    r#type: Option<String>,
    #[serde(default)]
    effort_options: Vec<EffortOption>,
}
#[derive(Deserialize)]
struct EffortOption {
    id: String,
    name: Option<String>,
}
#[derive(Deserialize)]
struct Runtime {
    default_effort: Option<String>,
}

enum Found {
    Catalog(Box<CatalogFile>),
    UnsupportedVersion,
    Missing,
}

fn read_bounded(path: &Path) -> Option<Vec<u8>> {
    let mut bytes = Vec::new();
    fs::File::open(path)
        .ok()?
        .take(MAX_FILE_BYTES + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    (bytes.len() as u64 <= MAX_FILE_BYTES).then_some(bytes)
}

/// The catalog with the newest `fetchedAt`. A file that is too large, damaged or of another version is not used.
fn newest_catalog(root: &Path) -> Found {
    let Ok(entries) = fs::read_dir(root.join("cache/model-catalog")) else {
        return Found::Missing;
    };
    let (mut best, mut other_version): (Option<CatalogFile>, bool) = (None, false);
    for entry in entries.flatten().take(MAX_FILES) {
        let path = entry.path();
        if !path.to_str().is_some_and(|name| name.ends_with("-cc.json")) {
            continue;
        }
        let Some(bytes) = read_bounded(&path) else {
            continue;
        };
        match serde_json::from_slice::<Version>(&bytes) {
            Ok(Version { version: 2 }) => {
                if let Ok(file) = serde_json::from_slice::<CatalogFile>(&bytes) {
                    if best
                        .as_ref()
                        .is_none_or(|known| file.fetched_at > known.fetched_at)
                    {
                        best = Some(file);
                    }
                }
            }
            Ok(_) => other_version = true,
            Err(_) => {}
        }
    }
    match best {
        Some(file) => Found::Catalog(Box::new(file)),
        None if other_version => Found::UnsupportedVersion,
        None => Found::Missing,
    }
}

pub(super) fn version_of(text: &str) -> Option<(u32, u32, u32)> {
    let mut parts = text.split('.').map(|part| part.parse::<u32>().ok());
    Some((parts.next()??, parts.next()??, parts.next()??))
}

/// The version of the Claude Code process that owns this session, from its own `sessions/<pid>.json` record.
fn running_version(root: &Path, session_id: &str) -> Option<String> {
    #[derive(Deserialize)]
    struct Record {
        #[serde(rename = "sessionId")]
        session_id: String,
        version: String,
    }
    fs::read_dir(root.join("sessions"))
        .ok()?
        .flatten()
        .take(512)
        .find_map(|entry| {
            let path = entry.path();
            if path.extension()? != "json" {
                return None;
            }
            let record: Record = serde_json::from_slice(&read_bounded(&path)?).ok()?;
            (record.session_id == session_id).then_some(record.version)
        })
}

fn model_of(entry: &Entry) -> Result<Model> {
    let efforts = match &entry.thinking {
        Some(thinking) if thinking.r#type.as_deref() == Some("effort") => thinking
            .effort_options
            .iter()
            .take(MAX_EFFORTS)
            .map(|option| {
                Ok(Effort {
                    id: text(&option.id)?.to_owned(),
                    name: option
                        .name
                        .as_deref()
                        .map(text)
                        .transpose()?
                        .map(str::to_owned),
                    description: None,
                })
            })
            .collect::<Result<Vec<_>>>()?,
        _ => Vec::new(),
    };
    Ok(Model {
        id: text(&entry.id)?.to_owned(),
        name: text(&entry.name)?.to_owned(),
        description: entry
            .description
            .as_deref()
            .map(text)
            .transpose()?
            .map(str::to_owned),
        section: Some(if entry.section.as_deref() == Some("main") {
            "main"
        } else {
            "more"
        }),
        // After `/model` the transcript names the model this way, not by its id, until the next reply.
        reported_as: Some(text(&entry.name)?.to_owned()),
        default_effort: entry
            .runtime
            .as_ref()
            .and_then(|runtime| runtime.default_effort.as_deref())
            .map(text)
            .transpose()?
            .map(str::to_owned),
        efforts,
        ..Model::default()
    })
}

pub(super) struct Claude;
impl ModelAdapter for Claude {
    fn list(&self, target: &Target) -> Result<ModelList> {
        let Some(root) = config_dir("CLAUDE_CONFIG_DIR", ".claude") else {
            return Err(Error::InvalidArgument);
        };
        let running = target
            .session_id
            .as_deref()
            .and_then(|id| running_version(&root, id));
        let known = running.as_deref().and_then(version_of);
        let mut capability = Capability {
            version: 1,
            can_model: true,
            can_effort: true,
            mid_turn: "refuse",
            mechanism: MECHANISM,
            read_only: None,
        };
        let mut read_only = |reason| {
            capability.read_only.get_or_insert(reason);
        };
        let unusable = |reason| {
            let mut list = ModelList::new(
                ModelAgent::Claude,
                None,
                Vec::new(),
                Capability::read_only(MECHANISM, reason),
            );
            list.reason = Some(reason);
            list
        };
        let file = match newest_catalog(&root) {
            Found::Catalog(file) => file,
            Found::UnsupportedVersion => return Ok(unusable("unsupported_version")),
            Found::Missing => return Ok(unusable("catalog_missing")),
        };
        // The dialog and its keys were checked on Claude Code 2.1; another line stays read-only until it is observed.
        if running.is_some() && !known.is_some_and(|(major, minor, _)| (major, minor) == (2, 1)) {
            read_only("unsupported_version");
        }
        if !has_input_path(target) {
            read_only("no_input_path");
        }
        let models = file
            .catalog
            .config
            .models
            .iter()
            .filter(|entry| {
                match (
                    entry
                        .min_claude_code_version
                        .as_deref()
                        .and_then(version_of),
                    known,
                ) {
                    (Some(minimum), Some(running)) => running >= minimum,
                    _ => true,
                }
            })
            .take(MAX_MODELS)
            .filter_map(|entry| model_of(entry).ok())
            .collect();
        let capability = Capability {
            can_model: capability.read_only.is_none(),
            can_effort: capability.read_only.is_none(),
            ..capability
        };
        let mut list = ModelList::new(
            ModelAgent::Claude,
            Some("claudeModelCatalog"),
            models,
            capability,
        );
        list.actions.list_models = !list.models.is_empty();
        Ok(list)
    }

    fn switch(
        &self,
        target: &Target,
        list: &ModelList,
        model: &Model,
        change: &Change,
    ) -> Result<Outcome> {
        if change
            .effort
            .as_ref()
            .is_some_and(|effort| !model.efforts.iter().any(|known| &known.id == effort))
        {
            return Ok(Outcome::refused("unsupported_effort", None));
        }
        let Some(mut pane) = open(target)? else {
            return Ok(Outcome::refused("no_input_path", None));
        };
        drive(&mut pane, &list.models, model, change.effort.as_deref())
    }
}

/// The only keys sent to the pane: movement, the dialog's own `s`, Escape, and the fixed text that opens the dialog.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Key {
    /// The literal `/model`, with no argument, which only opens the picker.
    OpenModel,
    /// The literal `/subagents`, which only opens Codex's list of the session's sub-agents.
    OpenSubagents,
    Enter,
    Escape,
    ClearLine,
    Up,
    Down,
    Left,
    Right,
    /// "s to use this session only".
    SessionOnly,
    /// The literal `/thinking`, which only opens Pi's list of thinking levels.
    OpenThinking,
    /// `Alt+S`, Kimi Code's "session-only".
    SessionOnlyAlt,
}
pub(super) trait Pane {
    fn screen(&mut self) -> Result<Vec<String>>;
    fn key(&mut self, key: Key) -> Result<()>;
    /// The screen with its ANSI styling, for an agent whose draft and suggestion differ only in style.
    fn styled(&mut self) -> Result<Vec<String>> {
        self.screen()
    }
    /// Types a command line whose every argument the adapter has validated; never text from the caller.
    fn type_line(&mut self, _line: &str) -> Result<()> {
        Err(Error::InvalidArgument)
    }
}

pub(super) struct TmuxPane<'a> {
    pub(super) label: Option<&'a str>,
    pub(super) pane: &'a str,
}
/// The pane to drive: a tmux pane (`%7`) on the default server or a named one. Anything else has no input path here: a Zellij or
/// Herdr id is not a tmux target, and `multiplexers::open` is what drives those.
pub(super) fn tmux_pane(target: &Target) -> Option<TmuxPane<'_>> {
    let pane = target
        .pane_id
        .as_deref()
        .filter(|pane| pane.starts_with('%'))?;
    let label = match target.server.as_deref() {
        None => None,
        Some(server) => Some(server.strip_prefix("tmux:")?),
    };
    Some(TmuxPane { label, pane })
}
impl TmuxPane<'_> {
    fn tmux(&self, args: &[&str]) -> Result<Vec<u8>> {
        let mut command = Command::new("tmux");
        if let Some(label) = self.label {
            command.args(["-L", label]);
        }
        let output = command.args(args).output()?;
        if output.status.success() {
            Ok(output.stdout)
        } else {
            Err(Error::InvalidArgument)
        }
    }
}
impl Pane for TmuxPane<'_> {
    fn screen(&mut self) -> Result<Vec<String>> {
        let bytes = self.tmux(&["capture-pane", "-p", "-t", self.pane])?;
        Ok(String::from_utf8_lossy(&bytes)
            .lines()
            .map(|line| line.trim_end().to_owned())
            .collect())
    }
    fn key(&mut self, key: Key) -> Result<()> {
        let pane = self.pane;
        let args: &[&str] = match key {
            Key::OpenModel => &["send-keys", "-t", pane, "-l", "/model"],
            Key::OpenSubagents => &["send-keys", "-t", pane, "-l", "/subagents"],
            Key::SessionOnly => &["send-keys", "-t", pane, "-l", "s"],
            Key::OpenThinking => &["send-keys", "-t", pane, "-l", "/thinking"],
            Key::SessionOnlyAlt => &["send-keys", "-t", pane, "M-s"],
            Key::Enter => &["send-keys", "-t", pane, "Enter"],
            Key::Escape => &["send-keys", "-t", pane, "Escape"],
            Key::ClearLine => &["send-keys", "-t", pane, "C-u"],
            Key::Up => &["send-keys", "-t", pane, "Up"],
            Key::Down => &["send-keys", "-t", pane, "Down"],
            Key::Left => &["send-keys", "-t", pane, "Left"],
            Key::Right => &["send-keys", "-t", pane, "Right"],
        };
        self.tmux(args).map(drop)
    }
    fn styled(&mut self) -> Result<Vec<String>> {
        let bytes = self.tmux(&["capture-pane", "-p", "-e", "-t", self.pane])?;
        Ok(String::from_utf8_lossy(&bytes)
            .lines()
            .map(str::to_owned)
            .collect())
    }
    fn type_line(&mut self, line: &str) -> Result<()> {
        self.tmux(&["send-keys", "-t", self.pane, "-l", "--", line])
            .map(drop)
    }
}

pub(super) fn is_rule(line: &str) -> bool {
    let line = line.trim();
    line.chars().count() >= 8 && line.chars().all(|c| c == '─')
}
/// The prompt box with nothing typed in it and no turn running: the only state in which `/model` can be opened without
/// meeting a draft, an approval or a dialog.
fn idle(screen: &[String]) -> bool {
    if screen.iter().any(|line| line.contains("to interrupt")) || dialog_open(screen) {
        return false;
    }
    let lines: Vec<&str> = screen
        .iter()
        .map(String::as_str)
        .filter(|line| !line.trim().is_empty())
        .collect();
    lines.iter().enumerate().rev().any(|(at, line)| {
        let Some(typed) = line.trim_start().strip_prefix('❯') else {
            return false;
        };
        let typed = typed.trim();
        at > 0
            && is_rule(lines[at - 1])
            && lines.get(at + 1).is_some_and(|next| is_rule(next))
            && (typed.is_empty() || typed.starts_with("Try \""))
    })
}

fn dialog_open(screen: &[String]) -> bool {
    // 2.1.354 writes the footer's key in lower case, and a narrow pane wraps the footer anywhere.
    let text = screen.iter().map(|line| line.trim()).collect::<Vec<_>>();
    screen.iter().any(|line| line.contains("Select model"))
        && text.join(" ").to_lowercase().contains("esc to cancel")
}

/// What Claude Code asks after `s` when the conversation is cached for the current model, with the highlight on yes.
fn switch_asked(screen: &[String]) -> bool {
    screen.iter().any(|line| line.trim() == "Switch model?")
        && screen
            .iter()
            .any(|line| line.trim_start().starts_with("❯ 1. Yes, switch to "))
}

#[derive(Debug)]
struct Row {
    label: String,
    highlighted: bool,
    /// The "More models" row, with whether its list is collapsed.
    more: Option<bool>,
}
struct Dialog {
    rows: Vec<Row>,
    /// The effort the highlighted model shows, lowercase; none for a model without efforts.
    effort: Option<String>,
}
impl Dialog {
    fn highlighted(&self) -> Option<&Row> {
        self.rows.iter().find(|row| row.highlighted)
    }
}

fn parse_dialog(screen: &[String]) -> Option<Dialog> {
    let start = screen
        .iter()
        .rposition(|line| line.contains("Select model"))?;
    let mut rows = Vec::new();
    let mut effort = None;
    for line in &screen[start..] {
        let trimmed = line.trim_start();
        let (highlighted, body) = trimmed
            .strip_prefix('❯')
            .map_or((false, trimmed), |rest| (true, rest.trim_start()));
        if let Some(more) = body
            .strip_prefix(['▸', '▾'])
            .map(|rest| rest.trim())
            .filter(|rest| rest.starts_with("More models"))
        {
            rows.push(Row {
                label: more.to_owned(),
                highlighted,
                more: Some(body.starts_with('▸')),
            });
        } else if let Some((_, rest)) = body
            .split_once(". ")
            .filter(|(number, _)| !number.is_empty() && number.bytes().all(|b| b.is_ascii_digit()))
        {
            let label = rest
                .trim_start()
                .split("  ")
                .next()
                .unwrap_or("")
                .trim_end_matches('✔')
                .trim();
            rows.push(Row {
                label: label.to_owned(),
                highlighted,
                more: None,
            });
        } else if line.contains(" effort") && line.contains("←/→") {
            effort = body.split_whitespace().nth(1).map(str::to_lowercase);
        }
    }
    (!rows.is_empty()).then_some(Dialog { rows, effort })
}

/// What Claude Code printed after the `/model` just typed: the model it names and, when it says so, the effort.
fn answer(screen: &[String]) -> Option<(String, Option<String>)> {
    let echo = screen.iter().rposition(|line| line.trim() == "❯ /model")?;
    let below = &screen[echo + 1..];
    let start = below.iter().position(|line| {
        line.trim_start().strip_prefix('⎿').is_some_and(|rest| {
            let rest = rest.trim_start();
            rest.starts_with("Set model") || rest.starts_with("Kept model")
        })
    })?;
    // A narrow pane wraps the sentence onto indented lines, up to a blank line or the footer's effort.
    let sentence = below[start..]
        .iter()
        .enumerate()
        .take_while(|(at, line)| {
            *at == 0 || (line.starts_with(' ') && !line.trim().is_empty() && !line.contains('·'))
        })
        .map(|(_, line)| line.trim())
        .collect::<Vec<_>>()
        .join(" ");
    let line = sentence.trim_start_matches('⎿').trim_start();
    let (name, effort) = if let Some(rest) = line.strip_prefix("Set model to ") {
        // A "Set model" line without "for this session only" may have written the default: never accepted.
        let (name, tail) = rest.split_once(" for this session only")?;
        (
            name,
            tail.strip_prefix(" with ")
                .and_then(|tail| tail.split_once(" effort"))
                .map(|(effort, _)| effort),
        )
    } else {
        (line.strip_prefix("Kept model as ")?.trim(), None)
    };
    let effort = effort.map(str::to_lowercase).or_else(|| {
        screen[echo..].iter().rev().find_map(|line| {
            let (before, _) = line.trim().split_once("· /effort")?;
            before.split_whitespace().last().map(str::to_lowercase)
        })
    });
    Some((name.trim().to_owned(), effort))
}

pub(super) fn wait<P: Pane>(
    pane: &mut P,
    timeout: Duration,
    done: impl Fn(&[String]) -> bool,
) -> Result<Option<Vec<String>>> {
    let end = Instant::now() + timeout;
    loop {
        let screen = pane.screen()?;
        if done(&screen) {
            return Ok(Some(screen));
        }
        if Instant::now() >= end {
            return Ok(None);
        }
        sleep(POLL);
    }
}

fn give_up<P: Pane>(pane: &mut P, reason: &'static str) -> Result<Outcome> {
    pane.key(Key::Escape)?;
    Ok(Outcome::refused(reason, None))
}

/// One key, then the screen once it differs from `before` (or `before` again when nothing moved).
pub(super) fn press<P: Pane>(pane: &mut P, key: Key, before: Vec<String>) -> Result<Vec<String>> {
    pane.key(key)?;
    Ok(wait(pane, MOVED, |screen| screen != before.as_slice())?.unwrap_or(before))
}

pub(super) fn drive<P: Pane>(
    pane: &mut P,
    models: &[Model],
    model: &Model,
    effort: Option<&str>,
) -> Result<Outcome> {
    if !idle(&pane.screen()?) {
        return Ok(Outcome::refused("pane_busy", None));
    }
    pane.key(Key::OpenModel)?;
    pane.key(Key::Enter)?;
    let Some(mut screen) = wait(pane, WAIT, dialog_open)? else {
        pane.key(Key::ClearLine)?;
        return Ok(Outcome::refused("dialog_closed", None));
    };
    let mut found = false;
    for _ in 0..MAX_STEPS {
        let Some(dialog) = parse_dialog(&screen) else {
            return Ok(Outcome::refused("dialog_closed", None));
        };
        let Some(row) = dialog.highlighted() else {
            return give_up(pane, "not_confirmed");
        };
        if row.label == model.name {
            found = true;
            break;
        }
        // The overflow list opens in place with Enter on its own row; any other row is passed with Down.
        let key = if row.more == Some(true) && model.section == Some("more") {
            Key::Enter
        } else {
            Key::Down
        };
        screen = press(pane, key, screen)?;
        if !dialog_open(&screen) {
            return Ok(Outcome::refused("dialog_closed", None));
        }
    }
    if !found {
        return give_up(pane, "unknown_model");
    }
    if let Some(want) = effort {
        let order: Vec<String> = model
            .efforts
            .iter()
            .map(|effort| effort.id.to_lowercase())
            .collect();
        let wanted = order.iter().position(|id| id.as_str() == want);
        let mut reached = false;
        for _ in 0..=order.len() {
            let shown = parse_dialog(&screen).and_then(|dialog| dialog.effort);
            if shown.as_deref() == Some(want) {
                reached = true;
                break;
            }
            let at = shown.and_then(|shown| order.iter().position(|id| *id == shown));
            screen = press(
                pane,
                if at < wanted { Key::Right } else { Key::Left },
                screen,
            )?;
        }
        if !reached {
            return give_up(pane, "not_confirmed");
        }
    }
    pane.key(Key::SessionOnly)?;
    // The confirmation is drawn under the answer to an earlier switch, so it is looked for first.
    let answered = |screen: &[String]| {
        !switch_asked(screen) && !dialog_open(screen) && answer(screen).is_some()
    };
    let mut after = wait(pane, WAIT, |screen| {
        switch_asked(screen) || answered(screen)
    })?;
    if after.as_deref().is_some_and(switch_asked) {
        // Still for this session only: the read-back below refuses anything else.
        pane.key(Key::Enter)?;
        after = wait(pane, WAIT, answered)?;
    }
    let Some(screen) = after else {
        leave(pane, |screen| dialog_open(screen) || switch_asked(screen))?;
        return Ok(Outcome::refused("not_confirmed", None));
    };
    let (name, shown) = answer(&screen).expect("checked by the wait");
    let observed = models
        .iter()
        .find(|known| known.name == name)
        .map(|known| Observed {
            model: known.id.clone(),
            effort: shown,
        });
    Ok(match observed {
        Some(observed)
            if observed.model == model.id
                && effort.is_none_or(|want| observed.effort.as_deref() == Some(want)) =>
        {
            Outcome::applied(observed)
        }
        other => Outcome::refused("not_confirmed", other),
    })
}

#[cfg(test)]
mod tests;
