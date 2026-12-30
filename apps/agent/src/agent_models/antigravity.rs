//! Antigravity (`agy`, observed on 1.6.4 against a loopback stand-in model; #3928). The list is `agy models`: an id with an
//! effort suffix (`gemini-3.8-flash-high`) is one level of its family, which is how `agy`'s own picker groups them. A switch
//! types `/model <id>` with an id of that list, never `/model <family>`, and reads the answer printed under the command,
//! which stays readable in a narrow pane where the footer drops the model. `agy` saves the pick as its default.
use super::claude::{wait, Key, Pane, WAIT};
use super::{
    chosen, multiplexers, text, Capability, Change, Model, ModelAdapter, ModelAgent, ModelList,
    Observed, Outcome, Target,
};
use crate::{Error, Result};
use std::{path::PathBuf, process::Command, sync::Arc, thread::sleep, time::Duration};

const MECHANISM: &str = "agyModelCommand";
/// The oldest version whose `/model <id>` and its answer were observed.
const OBSERVED: (u32, u32, u32) = (1, 6, 4);
/// `agy --effort`'s own words, weakest first.
const LEVELS: [&str; 6] = ["none", "low", "medium", "high", "xhigh", "max"];
const MAX_MODELS: usize = 64;
const MAX_OUTPUT: usize = 64 * 1024;
const TIMEOUT: Duration = Duration::from_secs(20);
const SETTLE: Duration = Duration::from_millis(300);

/// An id and name of one `agy models` line.
type Listed = (String, String);

/// `agy` from `PATH`, else from the installer's `~/.local/bin`, which a non-interactive SSH shell often lacks.
fn agy(argument: &str) -> Result<String> {
    let run = |program: PathBuf| {
        let mut command = Command::new(program);
        command
            .arg(argument)
            .env("AGY_CLI_DISABLE_AUTO_UPDATE", "true");
        crate::devices::bounded_command(command, MAX_OUTPUT, Arc::default(), TIMEOUT)
    };
    let output = match run("agy".into()) {
        Err(Error::Device("SdkUnavailable")) => {
            let home = dirs::home_dir().ok_or(Error::InvalidArgument)?;
            run(home.join(".local/bin/agy"))
        }
        output => output,
    }?;
    String::from_utf8(output).map_err(|_| Error::InvalidArgument)
}

fn supported(version: &str) -> bool {
    let mut parts = version.trim().split('.').map(|part| part.parse().ok());
    let mut next = || parts.next().flatten();
    matches!((next(), next(), next()), (Some(major), Some(minor), Some(patch))
        if major == OBSERVED.0 && (major, minor, patch) >= OBSERVED)
}

fn id_ok(id: &str) -> bool {
    id.len() <= 128
        && id.starts_with(|c: char| c.is_ascii_alphanumeric())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-:/".contains(&b))
}

/// The `id<TAB>name` lines; `agy` prints a progress line before them.
fn listed(output: &str) -> Vec<Listed> {
    output
        .lines()
        .filter_map(|line| line.split_once('\t'))
        .filter(|(id, name)| id_ok(id) && text(name.trim()).is_ok())
        .map(|(id, name)| (id.to_owned(), name.trim().to_owned()))
        .take(MAX_MODELS)
        .collect()
}

fn family(id: &str) -> Option<(&str, &str)> {
    id.rsplit_once('-')
        .filter(|(_, level)| LEVELS.contains(level))
}

/// One entry per model: ids that differ only in their effort suffix become one with those levels.
fn models(listed: &[Listed]) -> Vec<Model> {
    let mut models: Vec<Model> = Vec::new();
    for (id, name) in listed {
        let stem = family(id).map(|(stem, _)| stem).filter(|stem| {
            !listed.iter().any(|(other, _)| other == stem)
                && listed
                    .iter()
                    .filter(|(other, _)| family(other).is_some_and(|(s, _)| s == *stem))
                    .count()
                    > 1
        });
        let Some(stem) = stem else {
            models.push(Model {
                id: id.clone(),
                name: name.clone(),
                ..Model::default()
            });
            continue;
        };
        if models.iter().any(|model| model.id == stem) {
            continue;
        }
        let levels: Vec<(&str, &str, &str)> = LEVELS
            .iter()
            .filter_map(|level| {
                let (id, name) = listed
                    .iter()
                    .find(|(other, _)| family(other) == Some((stem, *level)))?;
                Some((*level, id.as_str(), name.as_str()))
            })
            .collect();
        // "Gemini 3.8 Flash (Low)" names its family; a name that is only the id does not.
        let name = levels
            .iter()
            .find(|(_, id, name)| id != name)
            .map_or(stem, |(_, _, name)| {
                name.split_once(" (").map_or(*name, |(family, _)| family)
            });
        models.push(Model {
            id: stem.to_owned(),
            name: name.to_owned(),
            efforts: levels
                .iter()
                .map(|(level, _, _)| super::Effort {
                    id: (*level).to_owned(),
                    name: None,
                    description: None,
                })
                .collect(),
            ..Model::default()
        });
    }
    models
}

fn read_only(reason: &'static str) -> ModelList {
    ModelList::new(
        ModelAgent::Antigravity,
        None,
        Vec::new(),
        Capability::read_only(MECHANISM, reason),
    )
}

fn read(target: &Target) -> (ModelList, Vec<Listed>) {
    if !multiplexers::has_input_path(target) {
        return (read_only("no_input_path"), Vec::new());
    }
    match agy("--version") {
        Ok(version) if supported(&version) => {}
        Ok(_) => return (read_only("unsupported_version"), Vec::new()),
        Err(_) => return (read_only("catalog_missing"), Vec::new()),
    }
    let found = agy("models").map(|output| listed(&output));
    let Some(found) = found.ok().filter(|found| !found.is_empty()) else {
        return (read_only("catalog_missing"), Vec::new());
    };
    let models = models(&found);
    let capability = Capability {
        version: 1,
        can_model: true,
        can_effort: models.iter().any(|model| !model.efforts.is_empty()),
        mid_turn: "refuse",
        mechanism: MECHANISM,
        read_only: None,
    };
    let list = ModelList::new(
        ModelAgent::Antigravity,
        Some("agyModels"),
        models,
        capability,
    );
    (list, found)
}

fn last_line(screen: &[String]) -> Option<&str> {
    screen
        .iter()
        .rev()
        .map(String::as_str)
        .find(|line| !line.trim().is_empty())
}
/// Only an empty prompt with no turn, dialog or menu offers "? for shortcuts".
fn idle(screen: &[String]) -> bool {
    last_line(screen).is_some_and(|line| line.starts_with("? for shortcuts"))
}
fn squeeze<'a>(lines: impl Iterator<Item = &'a String>) -> String {
    lines
        .flat_map(|line| line.chars())
        .filter(|c| !c.is_whitespace())
        .collect()
}
fn rule(line: &str) -> bool {
    line.len() >= 24 && line.chars().all(|c| c == '─')
}
/// What the prompt box between the last two rules holds, without whitespace: a narrow pane wraps it anywhere.
fn prompt(screen: &[String]) -> Option<String> {
    let mut rules = (0..screen.len()).rev().filter(|at| rule(&screen[*at]));
    let (bottom, top) = (rules.next()?, rules.next()?);
    Some(squeeze(screen[top + 1..bottom].iter()))
}
/// The lines `agy` printed under the newest submitted `/model`, without whitespace.
fn answer(screen: &[String]) -> Option<String> {
    let at = screen.iter().rposition(|line| line.trim() == "> /model")?;
    let said = squeeze(
        screen[at + 1..]
            .iter()
            .take_while(|line| !line.trim().is_empty() && !rule(line)),
    );
    said.strip_prefix('⎿').map(str::to_owned)
}

/// Types `/model <id>` into an idle prompt and waits for `agy` to name the model it now holds as `name`.
fn drive<P: Pane>(
    pane: &mut P,
    id: &str,
    name: &str,
) -> Result<std::result::Result<(), &'static str>> {
    if !idle(&pane.screen()?) {
        return Ok(Err("pane_busy"));
    }
    let line = format!("/model {id}");
    pane.type_line(&line)?;
    let typed = format!(">/model{id}");
    let landed = |screen: &[String]| prompt(screen).as_deref() == Some(typed.as_str());
    if wait(pane, WAIT, landed)?.is_none() {
        pane.key(Key::ClearLine)?;
        return Ok(Err("not_confirmed"));
    }
    sleep(SETTLE);
    pane.key(Key::Enter)?;
    let name: String = name.chars().filter(|c| !c.is_whitespace()).collect();
    let said = [
        format!("Modelsetto{name}"),
        format!("Modelalreadysetto{name}"),
    ];
    let confirmed = |screen: &[String]| {
        idle(screen) && answer(screen).is_some_and(|answer| said.contains(&answer))
    };
    if wait(pane, WAIT, confirmed)?.is_some() {
        return Ok(Ok(()));
    }
    if landed(&pane.screen()?) {
        pane.key(Key::ClearLine)?;
    }
    Ok(Err("not_confirmed"))
}

pub(super) struct Antigravity;
impl ModelAdapter for Antigravity {
    fn list(&self, target: &Target) -> Result<ModelList> {
        Ok(read(target).0)
    }

    fn set(&self, target: &Target, change: &Change) -> Result<Outcome> {
        let (list, found) = read(target);
        let model = match chosen(&list, change) {
            Ok(model) => model,
            Err(refusal) => return Ok(refusal),
        };
        // A family asked without a level takes its weakest, as `agy`'s own `/model <family>` does.
        let effort = change
            .effort
            .as_deref()
            .or_else(|| model.efforts.first().map(|level| level.id.as_str()));
        if effort.is_some_and(|effort| !model.efforts.iter().any(|level| level.id == effort)) {
            return Ok(Outcome::refused("unsupported_effort", None));
        }
        let id = effort.map_or_else(
            || model.id.clone(),
            |effort| format!("{}-{effort}", model.id),
        );
        let Some((_, name)) = found.iter().find(|(listed, _)| *listed == id) else {
            return Ok(Outcome::refused("unknown_model", None));
        };
        let Some(mut pane) = multiplexers::open(target)? else {
            return Ok(Outcome::refused("no_input_path", None));
        };
        Ok(match drive(&mut pane, &id, name)? {
            Ok(()) => Outcome::applied(Observed {
                model: model.id.clone(),
                effort: effort.map(str::to_owned),
            }),
            Err(reason) => Outcome::refused(reason, None),
        })
    }
}

#[cfg(test)]
mod tests;
