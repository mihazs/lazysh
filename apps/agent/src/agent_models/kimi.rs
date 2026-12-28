//! Kimi Code (observed on 2.11.0). `/model` opens a searchable list; Up and Down move without wrapping and Left and Right pick
//! the thinking level of the highlighted model. `Alt+S` applies both for this session only. Read back from the footer, which
//! names the model and level once the dialog closes. Enter is never pressed in the dialog: it saves the default.
use super::claude::{wait, Key, Pane, WAIT};
use super::screen::{id, moved, open_dialog, Listed, ScreenAgent, Walk, MAX_MODELS};
use super::{Change, Model, ModelAgent, Observed};

#[derive(Clone, Debug, PartialEq)]
struct Row {
    name: String,
    provider: String,
    highlighted: bool,
    current: bool,
}
#[derive(Debug, PartialEq)]
struct Dialog {
    rows: Vec<Row>,
    /// The levels of the highlighted model that are fully on screen, and whether each is the selected one.
    levels: Vec<(String, bool)>,
}
impl Dialog {
    fn highlighted(&self) -> Option<&Row> {
        self.rows.iter().find(|row| row.highlighted)
    }
    fn selected(&self) -> Option<&str> {
        self.levels
            .iter()
            .find(|level| level.1)
            .map(|level| level.0.as_str())
    }
}

fn dialog_open(screen: &[String]) -> bool {
    screen.iter().any(|line| line.contains("Select a model"))
        && screen.iter().any(|line| line.contains("navigate"))
}

/// `Off   Low   [ Medium ]   H...`: a level cut off by a narrow pane is left out.
fn parse_levels(line: &str) -> Vec<(String, bool)> {
    let mut parts: Vec<&str> = line
        .split("  ")
        .map(str::trim)
        .filter(|part| !part.is_empty())
        .collect();
    if parts.last().is_some_and(|part| part.ends_with("...")) {
        parts.pop();
    }
    parts
        .into_iter()
        .filter(|part| !part.contains("(Unsupported)"))
        .map(|part| {
            let inner = part.strip_prefix('[').and_then(|p| p.strip_suffix(']'));
            (
                inner.unwrap_or(part).trim().to_ascii_lowercase(),
                inner.is_some(),
            )
        })
        .filter(|(level, _)| {
            !level.is_empty() && level.len() <= 32 && level.bytes().all(|b| b.is_ascii_alphabetic())
        })
        .collect()
}

fn parse_row(line: &str) -> Option<Row> {
    let (highlighted, body) = match line.strip_prefix("   ❯ ") {
        Some(body) => (true, body),
        None => (false, line.strip_prefix("     ")?),
    };
    // A long list draws its scroll bar in the last column.
    let body = body.trim_end_matches(['┃', '│', ' ']);
    let (body, current) = body
        .strip_suffix("← current")
        .map_or((body, false), |body| (body.trim_end(), true));
    let (name, provider) = body.split_once("  ")?;
    Some(Row {
        name: name.to_owned(),
        provider: provider.trim().to_owned(),
        highlighted,
        current,
    })
}

fn parse_dialog(screen: &[String]) -> Option<Dialog> {
    if !dialog_open(screen) {
        return None;
    }
    let start = screen
        .iter()
        .rposition(|line| line.contains("Select a model"))?;
    let end = start
        + screen[start..]
            .iter()
            .position(|line| line.trim_start().starts_with("Thinking"))?;
    let rows: Vec<Row> = screen[start + 1..end]
        .iter()
        .filter_map(|line| parse_row(line))
        .collect();
    let levels = parse_levels(screen.get(end + 1)?);
    rows.iter()
        .any(|row| row.highlighted)
        .then_some(Dialog { rows, levels })
}

/// The index of the one-line prompt box's top edge.
fn prompt_box(screen: &[String]) -> Option<usize> {
    (0..screen.len().saturating_sub(2)).rev().find(|&at| {
        screen[at].trim_start().starts_with('╭')
            && screen[at + 1].trim_start().starts_with("│ >")
            && screen[at + 2].trim_start().starts_with('╰')
    })
}
fn input(screen: &[String]) -> Option<String> {
    let line = screen[prompt_box(screen)? + 1].trim().strip_prefix("│ >")?;
    Some(line.strip_suffix('│')?.trim().to_owned())
}

fn spinner(line: &str) -> bool {
    line.trim_start()
        .starts_with(|c| matches!(c, '\u{2800}'..='\u{28ff}' | '\u{1f311}'..='\u{1f318}'))
}
fn idle(screen: &[String]) -> bool {
    let Some(top) = prompt_box(screen) else {
        return false;
    };
    !dialog_open(screen)
        && input(screen).as_deref() == Some("")
        && screen.iter().skip(top + 3).any(|l| l.contains("context:"))
        && !screen[..top]
            .iter()
            .rev()
            .filter(|line| !line.trim().is_empty())
            .take(4)
            .any(|line| spinner(line))
}

/// Whether the footer under the prompt box names `name` at `level` (any level when the dialog did not show one).
fn footer_names(screen: &[String], name: &str, level: Option<&str>) -> Option<Option<String>> {
    let line = screen.get(prompt_box(screen)? + 3)?.trim();
    let label = line.split("  ").next()?;
    let (model, shown) = match label.rsplit_once(" thinking: ") {
        Some((model, level)) => (model, level),
        None => label
            .strip_suffix(" thinking")
            .map_or((label, "off"), |model| (model, "on")),
    };
    // Mode badges (`yolo`, `plan`) come before the name; a long name is cut with an ellipsis in the dialog only.
    let named = match name.strip_suffix('…') {
        Some(stem) => model.contains(stem),
        None => model == name || model.ends_with(&format!(" {name}")),
    };
    (named && level.is_none_or(|level| level == shown)).then(|| Some(shown.to_owned()))
}

fn open<P: Pane>(pane: &mut P) -> crate::Result<Option<Dialog>> {
    open_dialog(pane, Key::OpenModel, "/model", input, parse_dialog)
}

fn model(row: &Row, levels: &[(String, bool)]) -> Model {
    Model {
        id: id(&row.name, &row.provider),
        name: row.name.clone(),
        description: Some(row.provider.clone()),
        section: Some("main"),
        // One level is no choice.
        efforts: if levels.len() < 2 {
            Vec::new()
        } else {
            levels
                .iter()
                .map(|(level, _)| super::Effort {
                    id: level.clone(),
                    name: None,
                    description: None,
                })
                .collect()
        },
        ..Model::default()
    }
}

fn highlighted_id(dialog: &Dialog) -> Option<String> {
    dialog.highlighted().map(|row| id(&row.name, &row.provider))
}

/// Walks to the top of the list, then down it, until `stop` accepts the highlighted row.
fn scan<P: Pane>(
    pane: &mut P,
    mut dialog: Dialog,
    mut stop: impl FnMut(&Dialog) -> bool,
) -> crate::Result<Option<Dialog>> {
    for _ in 0..MAX_MODELS {
        match moved(pane, Key::Up, &dialog, parse_dialog)? {
            Some(next) => dialog = next,
            None => break,
        }
    }
    for _ in 0..MAX_MODELS {
        if stop(&dialog) {
            return Ok(Some(dialog));
        }
        match moved(pane, Key::Down, &dialog, parse_dialog)? {
            Some(next) => dialog = next,
            None => break,
        }
    }
    Ok(None)
}

fn list<P: Pane>(pane: &mut P, dialog: Dialog) -> Walk<Listed> {
    let mut models: Vec<Model> = Vec::new();
    let mut current = None;
    scan(pane, dialog, |dialog| {
        if let Some(row) = dialog.highlighted() {
            let found = model(row, &dialog.levels);
            if row.current {
                current = Some(Observed {
                    model: found.id.clone(),
                    effort: dialog.selected().map(str::to_owned),
                });
            }
            if !models.iter().any(|model| model.id == found.id) {
                models.push(found);
            }
        }
        models.len() == MAX_MODELS
    })?;
    Ok(current
        .map(|current| Listed { models, current })
        .ok_or("not_confirmed"))
}

fn switch<P: Pane>(pane: &mut P, dialog: Dialog, want: &Change) -> Walk<Listed> {
    let Some(mut dialog) = scan(pane, dialog, |dialog| highlighted_id(dialog) == want.model)?
    else {
        return Ok(Err("unknown_model"));
    };
    if let Some(effort) = want.effort.as_deref() {
        let Some(at) = dialog.levels.iter().position(|level| level.0 == effort) else {
            return Ok(Err("unsupported_effort"));
        };
        for _ in 0..dialog.levels.len() * 2 {
            if dialog.selected() == Some(effort) {
                break;
            }
            // With the selected level cut off the screen, it lies to the right of every visible one.
            let from = dialog.levels.iter().position(|level| level.1);
            let key = if from.is_some_and(|from| from < at) {
                Key::Right
            } else {
                Key::Left
            };
            match moved(pane, key, &dialog, parse_dialog)? {
                Some(next) => dialog = next,
                None => return Ok(Err("not_confirmed")),
            }
        }
        if dialog.selected() != Some(effort) {
            return Ok(Err("not_confirmed"));
        }
    }
    let Some(row) = dialog.highlighted().cloned() else {
        return Ok(Err("dialog_closed"));
    };
    let level = dialog.selected();
    pane.key(Key::SessionOnlyAlt)?;
    let done = wait(pane, WAIT, |screen| {
        !dialog_open(screen) && footer_names(screen, &row.name, level).is_some()
    })?;
    let Some(effort) = done.and_then(|screen| footer_names(&screen, &row.name, level)) else {
        return Ok(Err("not_confirmed"));
    };
    let current = Observed {
        model: id(&row.name, &row.provider),
        effort,
    };
    Ok(Ok(Listed {
        models: Vec::new(),
        current,
    }))
}

pub(super) struct KimiCode;
impl ScreenAgent for KimiCode {
    const AGENT: ModelAgent = ModelAgent::Kimi;
    const IDLE: fn(&[String]) -> bool = idle;
    const DIALOG_OPEN: fn(&[String]) -> bool = dialog_open;
    fn walk<P: Pane>(pane: &mut P, want: Option<&Change>) -> Walk<Listed> {
        let Some(dialog) = open(pane)? else {
            return Ok(Err("dialog_closed"));
        };
        match want {
            Some(want) => switch(pane, dialog, want),
            None => list(pane, dialog),
        }
    }
}

#[cfg(test)]
mod tests;
