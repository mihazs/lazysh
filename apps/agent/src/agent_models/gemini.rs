//! Gemini CLI (observed on 0.72.0). It has no model list on disk, so both the list and a switch go through its own `/model`
//! dialog: open it, read its two screens (Auto, Manual), and move the highlight with Down. Enter in that dialog applies the
//! model for this session only while its line "Remember model for future sessions" reads `false`; with any other layout
//! nothing is pressed. Read-back is the model the footer names once the dialog closes.
//!
//! Never typed: `/model set <id>` (its first Enter was swallowed by the command suggestion on 0.72.0, and a typed id is a
//! text path) and Tab (which toggles "Remember"). Gemini CLI has no reasoning-effort setting, so there is no effort to set.
use super::claude::{press, wait, Key, Pane, TmuxPane, MOVED, WAIT};
use super::{
    Capability, Change, Model, ModelAdapter, ModelAgent, ModelList, Observed, Outcome, Target,
};
use crate::{Error, Result};
use std::{thread::sleep, time::Duration};

const MECHANISM: &str = "tmuxModelDialog";
const AUTO: &str = "auto";
const MAX_MODELS: usize = 32;
const SETTLE: Duration = Duration::from_millis(300);
const PLACEHOLDER: &str = "Type your message or @path/to/file";

/// One of the fixed refusal words of `set-model`.
type Refusal = &'static str;
type Walk<T> = Result<std::result::Result<T, Refusal>>;

#[derive(Debug)]
struct Row {
    label: String,
    highlighted: bool,
    /// The line of explanation under the row, when the dialog has one.
    note: Option<String>,
}
#[derive(Debug)]
struct Dialog {
    rows: Vec<Row>,
    remember: Option<bool>,
}

fn dialog_open(screen: &[String]) -> bool {
    screen.iter().any(|line| line.contains("Select Model"))
        && screen
            .iter()
            .any(|line| line.contains("(Press Esc to close)"))
}

fn parse_dialog(screen: &[String]) -> Option<Dialog> {
    let start = screen
        .iter()
        .rposition(|line| line.contains("Select Model"))?;
    let (mut rows, mut remember): (Vec<Row>, Option<bool>) = (Vec::new(), None);
    for line in &screen[start + 1..] {
        let body = line.trim().trim_matches('│').trim();
        let (highlighted, body) = body
            .strip_prefix('●')
            .map_or((false, body), |rest| (true, rest.trim_start()));
        // A narrow terminal wraps this line at its colon (recorded at 64 columns), so the colon is optional.
        if let Some(rest) = body.strip_prefix("Remember model for future sessions") {
            remember = Some(
                !rest
                    .trim_start_matches(':')
                    .trim_start()
                    .starts_with("false"),
            );
        } else if let Some((_, label)) = body
            .split_once(". ")
            .filter(|(number, _)| !number.is_empty() && number.bytes().all(|b| b.is_ascii_digit()))
        {
            rows.push(Row {
                label: label.trim().to_owned(),
                highlighted,
                note: None,
            });
        } else if remember.is_none() && !body.is_empty() {
            if let Some(row) = rows.last_mut().filter(|row| row.note.is_none()) {
                row.note = Some(body.to_owned());
            }
        }
    }
    (!rows.is_empty()).then_some(Dialog { rows, remember })
}

/// What the prompt box holds: the text of the last `>` line drawn between the box's top and bottom edges.
fn prompt(screen: &[String]) -> Option<&str> {
    let lines: Vec<&str> = screen
        .iter()
        .map(String::as_str)
        .filter(|line| !line.trim().is_empty())
        .collect();
    (1..lines.len().saturating_sub(1)).rev().find_map(|at| {
        let typed = lines[at].trim_start().strip_prefix('>')?;
        (lines[at - 1].starts_with('▄') && lines[at + 1].starts_with('▀')).then(|| typed.trim())
    })
}
/// The prompt box with nothing typed in it and no turn running (a turn shows "(esc to cancel, Ns)"): the only state in which
/// `/model` can be opened without meeting a draft, an approval or a dialog.
fn idle(screen: &[String]) -> bool {
    !dialog_open(screen)
        && !screen.iter().any(|line| line.contains("esc to cancel"))
        && prompt(screen) == Some(PLACEHOLDER)
}

/// The model the footer names: the last word under its `/model` heading.
fn footer_model(screen: &[String]) -> Option<&str> {
    let at = screen
        .iter()
        .rposition(|line| line.contains("workspace") && line.trim_end().ends_with("/model"))?;
    screen.get(at + 1)?.split_whitespace().last()
}

fn id_ok(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-:/".contains(&b))
}

fn model(id: &str, name: &str, description: Option<String>) -> Model {
    Model {
        id: id.to_owned(),
        name: name.to_owned(),
        description,
        section: Some("main"),
        default_effort: None,
        efforts: Vec::new(),
        ..Model::default()
    }
}

/// Leaves whatever dialog is open, one Escape per screen.
fn close<P: Pane>(pane: &mut P) -> Result<()> {
    for _ in 0..3 {
        if !dialog_open(&pane.screen()?) {
            break;
        }
        pane.key(Key::Escape)?;
        wait(pane, MOVED, |screen| !dialog_open(screen))?;
    }
    Ok(())
}
fn refuse<T, P: Pane>(pane: &mut P, reason: Refusal) -> Walk<T> {
    close(pane)?;
    Ok(Err(reason))
}

/// Leaves the dialog and returns from the enclosing function with the refusal, when a step of the walk was refused.
macro_rules! step {
    ($pane:expr, $walk:expr) => {
        match $walk? {
            Ok(value) => value,
            Err(reason) => return refuse($pane, reason),
        }
    };
}

/// Presses Down until the highlighted row is one `is` accepts.
fn reach<P: Pane>(pane: &mut P, mut screen: Vec<String>, is: impl Fn(&Row) -> bool) -> Walk<()> {
    for _ in 0..=MAX_MODELS {
        let Some(dialog) = parse_dialog(&screen) else {
            return Ok(Err("dialog_closed"));
        };
        if dialog.rows.iter().any(|row| row.highlighted && is(row)) {
            return Ok(Ok(()));
        }
        if !dialog.rows.iter().any(&is) {
            return Ok(Err("unknown_model"));
        }
        screen = press(pane, Key::Down, screen)?;
        if !dialog_open(&screen) {
            return Ok(Err("dialog_closed"));
        }
    }
    Ok(Err("not_confirmed"))
}

/// Presses Enter on the highlighted row and waits for the footer to name `shown`.
fn select<P: Pane>(pane: &mut P, shown: &str) -> Walk<()> {
    pane.key(Key::Enter)?;
    let done = wait(pane, WAIT, |screen| {
        !dialog_open(screen) && footer_model(screen) == Some(shown)
    })?;
    if done.is_some() {
        return Ok(Ok(()));
    }
    refuse(pane, "not_confirmed")
}

/// Opens `/model`, reads the models it offers and, with `want`, switches to that one (`auto` or an id from the Manual list).
fn walk<P: Pane>(pane: &mut P, want: Option<&str>) -> Walk<Vec<Model>> {
    if !idle(&pane.screen()?) {
        return Ok(Err("pane_busy"));
    }
    pane.key(Key::OpenModel)?;
    // Enter sent in the same breath as the text is taken for a pasted newline (0.72.0): let the text land first.
    let typed = wait(pane, WAIT, |screen| prompt(screen) == Some("/model"))?.is_some();
    if typed {
        sleep(SETTLE);
        pane.key(Key::Enter)?;
    }
    let Some(screen) = wait(pane, if typed { WAIT } else { Duration::ZERO }, dialog_open)? else {
        pane.key(Key::ClearLine)?;
        return Ok(Err("dialog_closed"));
    };
    // Only the layout that was observed, with "Remember" off: Enter then applies the model for this session only.
    let Some(first) = parse_dialog(&screen).filter(|dialog| {
        dialog.remember == Some(false)
            && dialog.rows.len() == 2
            && dialog.rows[0].label.starts_with("Auto")
            && dialog.rows[1].label.starts_with("Manual")
    }) else {
        return refuse(pane, "not_confirmed");
    };
    let auto = model(
        AUTO,
        "Auto",
        first.rows[0].note.clone().filter(|note| !note.is_empty()),
    );
    if want == Some(AUTO) {
        step!(
            pane,
            reach(pane, screen, |row| row.label.starts_with("Auto"))
        );
        return Ok(select(pane, "Auto")?.map(|()| vec![auto]));
    }
    step!(
        pane,
        reach(pane, screen, |row| row.label.starts_with("Manual"))
    );
    pane.key(Key::Enter)?;
    let manual = |screen: &[String]| {
        parse_dialog(screen).filter(|dialog| {
            dialog
                .rows
                .first()
                .is_some_and(|row| !row.label.starts_with("Auto"))
        })
    };
    let Some(screen) = wait(pane, WAIT, |screen| manual(screen).is_some())? else {
        return refuse(pane, "dialog_closed");
    };
    let listed = manual(&screen).expect("checked by the wait");
    if listed.remember != Some(false) {
        return refuse(pane, "not_confirmed");
    }
    let ids: Vec<&str> = listed
        .rows
        .iter()
        .take(MAX_MODELS)
        .map(|row| row.label.as_str())
        .filter(|id| id_ok(id))
        .collect();
    let models: Vec<Model> = std::iter::once(auto)
        .chain(ids.iter().map(|id| model(id, id, None)))
        .collect();
    let Some(id) = want else {
        close(pane)?;
        return Ok(Ok(models));
    };
    if !ids.contains(&id) {
        return refuse(pane, "unknown_model");
    }
    step!(pane, reach(pane, screen, |row| row.label == id));
    Ok(select(pane, id)?.map(|()| models))
}

fn input(target: &Target) -> Option<TmuxPane<'_>> {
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

pub(super) struct Gemini;
impl ModelAdapter for Gemini {
    fn list(&self, target: &Target) -> Result<ModelList> {
        let Some(mut pane) = input(target) else {
            return Ok(ModelList::new(
                ModelAgent::Gemini,
                None,
                Vec::new(),
                Capability::read_only(MECHANISM, "no_input_path"),
            ));
        };
        // Gemini CLI has no effort setting: `canEffort` stays false and no model carries a level.
        let capability = Capability {
            version: 1,
            can_model: true,
            can_effort: false,
            mid_turn: "refuse",
            mechanism: MECHANISM,
            read_only: None,
        };
        match walk(&mut pane, None)? {
            Ok(models) => Ok(ModelList::new(
                ModelAgent::Gemini,
                Some("geminiModelDialog"),
                models,
                capability,
            )),
            // The list only exists on Gemini's own screen: while it works or holds a draft there is nothing to read.
            Err("pane_busy") => Err(Error::Device("PaneBusy")),
            Err(_) => Err(Error::Device("ModelDialogUnreadable")),
        }
    }

    fn set(&self, target: &Target, change: &Change) -> Result<Outcome> {
        if change.effort.is_some() {
            return Ok(Outcome::refused("unsupported_effort", None));
        }
        let Some(want) = change.model.as_deref().filter(|id| id_ok(id)) else {
            return Ok(Outcome::refused("unknown_model", None));
        };
        let Some(mut pane) = input(target) else {
            return Ok(Outcome::refused("no_input_path", None));
        };
        Ok(match walk(&mut pane, Some(want))? {
            Ok(_) => Outcome::applied(Observed {
                model: want.to_owned(),
                effort: None,
            }),
            Err(reason) => Outcome::refused(reason, None),
        })
    }
}

#[cfg(test)]
mod tests;
