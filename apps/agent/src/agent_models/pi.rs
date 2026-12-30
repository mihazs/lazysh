//! Pi (observed on 1.11.0). `/model` lists the models of the configured providers and `/thinking` the current model's levels.
//! In both, Enter applies for this session only and `Ctrl+S` saves the default, which is never pressed; Enter is pressed only
//! while the dialog's own line offers that `Ctrl+S`. Read back from the status line the choice prints or the footer. Only the
//! current model's levels can be read, so only it carries efforts.
use super::claude::{wait, Key, Pane, WAIT};
use super::screen::{id, leave, moved, open_dialog, Listed, ScreenAgent, Walk, MAX_MODELS};
use super::{Change, Effort, Model, ModelAgent, Observed};

const LEVELS: [&str; 7] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

#[derive(Clone, Debug, PartialEq)]
struct Row {
    /// The model id, or the thinking level.
    value: String,
    /// The model's display name and provider; empty for a level.
    name: String,
    provider: String,
    highlighted: bool,
    current: bool,
}
impl Row {
    fn id(&self) -> String {
        id(&self.value, &self.provider)
    }
}
#[derive(Debug, PartialEq)]
struct Dialog {
    rows: Vec<Row>,
}
impl Dialog {
    fn highlighted(&self) -> Option<&Row> {
        self.rows.iter().find(|row| row.highlighted)
    }
}

/// The hint of both selectors, which also says that Enter does not save the default; a narrow pane wraps it.
fn dialog_open(screen: &[String]) -> bool {
    screen.iter().any(|line| line.contains("Ctrl+S to set as"))
}

/// The rows of a selector: from its search line to the first line that is not a row. A narrow pane wraps a row onto the
/// first column.
fn rows(screen: &[String]) -> Vec<(bool, bool, String)> {
    let Some(start) = screen
        .iter()
        .rposition(|line| line.trim_end() == ">" || line.starts_with("> "))
    else {
        return Vec::new();
    };
    let mut rows: Vec<(bool, bool, String)> = Vec::new();
    for line in screen[start + 1..].iter() {
        let highlighted = line.starts_with("→ ");
        let body = line
            .strip_prefix("→ ")
            .or_else(|| line.strip_prefix("  "))
            .filter(|body| !body.starts_with('(') && !body.starts_with("Model Name:"));
        if let Some(body) = body {
            let current = body.starts_with('✓');
            let text = body.trim_start_matches('✓').trim();
            if text.starts_with("Enter to select") {
                break;
            }
            rows.push((highlighted, current, text.to_owned()));
        } else if let Some(row) = rows.last_mut() {
            if line.is_empty() || line.starts_with(' ') {
                break;
            }
            row.2.push(' ');
            row.2.push_str(line);
        }
    }
    rows
}

/// `mock-model-a (Standin Alpha) [mock] · default`
fn model_row((highlighted, current, text): (bool, bool, String)) -> Option<Row> {
    let (value, rest) = text.split_once(' ')?;
    let open = rest.rfind('[')?;
    let provider = rest[open + 1..].split_once(']')?.0;
    let name = rest[..open].trim();
    let name = name
        .strip_prefix('(')
        .and_then(|name| name.strip_suffix(')'))
        .unwrap_or(value);
    Some(Row {
        value: value.to_owned(),
        name: name.to_owned(),
        provider: provider.to_owned(),
        highlighted,
        current,
    })
}
fn level_row((highlighted, current, text): (bool, bool, String)) -> Option<Row> {
    let value = text.split_whitespace().next()?;
    LEVELS.contains(&value).then(|| Row {
        value: value.to_owned(),
        name: String::new(),
        provider: String::new(),
        highlighted,
        current,
    })
}
fn parse(screen: &[String], row: fn((bool, bool, String)) -> Option<Row>) -> Option<Dialog> {
    if !dialog_open(screen) {
        return None;
    }
    let dialog = Dialog {
        rows: rows(screen).into_iter().filter_map(row).collect(),
    };
    dialog.highlighted().is_some().then_some(dialog)
}
fn parse_models(screen: &[String]) -> Option<Dialog> {
    parse(screen, model_row)
}
fn parse_levels(screen: &[String]) -> Option<Dialog> {
    if !screen.iter().any(|line| line.trim() == "Thinking Level") {
        return None;
    }
    parse(screen, level_row)
}

fn rule(line: &str) -> bool {
    !line.is_empty() && line.chars().all(|c| c == '─')
}
/// The two rules around the prompt box.
fn prompt_box(screen: &[String]) -> Option<(usize, usize)> {
    let bottom = screen.iter().rposition(|line| rule(line))?;
    let top = screen[..bottom].iter().rposition(|line| rule(line))?;
    Some((top, bottom))
}
fn input(screen: &[String]) -> Option<String> {
    let (top, bottom) = prompt_box(screen)?;
    let mut lines = screen[top + 1..bottom]
        .iter()
        .map(|line| line.trim())
        .filter(|line| !line.is_empty());
    let first = lines.next().unwrap_or_default();
    lines.next().is_none().then(|| first.to_owned())
}

/// The footer's model and thinking level: `0.0%/128k (auto)   mock-model-a • medium`.
fn footer(screen: &[String]) -> Option<(&str, Option<&str>)> {
    let (_, bottom) = prompt_box(screen)?;
    let line = screen[bottom + 1..].iter().find(|l| l.contains("%/"))?;
    let (model, level) = match line.trim_end().rsplit_once(" • ") {
        Some((model, "thinking off")) => (model, Some("off")),
        Some((model, level)) => (model, Some(level)),
        None => (line.trim_end(), None),
    };
    Some((model.split_whitespace().last()?, level))
}

fn idle(screen: &[String]) -> bool {
    !dialog_open(screen)
        && input(screen).as_deref() == Some("")
        && footer(screen).is_some()
        // A turn, a compaction or a retry draws a braille spinner into the rule above the box or just over it.
        && !screen
            .iter()
            .rev()
            .take(10)
            .any(|line| line.chars().any(|c| matches!(c, '\u{2800}'..='\u{28ff}')))
}

/// The value the newest `Model: …` or `Thinking level: …` status line names.
fn status<'a>(screen: &'a [String], label: &str) -> Option<&'a str> {
    screen
        .iter()
        .rev()
        .find_map(|line| line.trim().strip_prefix(label))
        .map(str::trim)
}

/// Down from the highlighted row until `stop`, or until the list comes round or ends.
fn scan<P: Pane>(
    pane: &mut P,
    mut dialog: Dialog,
    parse: fn(&[String]) -> Option<Dialog>,
    mut stop: impl FnMut(&Row) -> bool,
) -> crate::Result<Option<Row>> {
    let mut seen = Vec::new();
    loop {
        let Some(row) = dialog.highlighted().cloned() else {
            return Ok(None);
        };
        if seen.contains(&row.id()) || seen.len() == MAX_MODELS * 8 {
            return Ok(None);
        }
        seen.push(row.id());
        if stop(&row) {
            return Ok(Some(row));
        }
        match moved(pane, Key::Down, &dialog, parse)? {
            Some(next) => dialog = next,
            None => return Ok(None),
        }
    }
}

fn open_models<P: Pane>(pane: &mut P) -> crate::Result<Option<(Dialog, Row)>> {
    let dialog = open_dialog(pane, Key::OpenModel, "/model", input, parse_models)?;
    Ok(dialog.and_then(|dialog| {
        let current = dialog.rows.iter().find(|row| row.current)?.clone();
        Some((dialog, current))
    }))
}
fn open_levels<P: Pane>(pane: &mut P) -> crate::Result<Option<Dialog>> {
    open_dialog(pane, Key::OpenThinking, "/thinking", input, parse_levels)
}

fn list<P: Pane>(pane: &mut P) -> Walk<Listed> {
    let Some((dialog, current)) = open_models(pane)? else {
        return Ok(Err("dialog_closed"));
    };
    let mut models = Vec::new();
    scan(pane, dialog, parse_models, |row| {
        models.push(Model {
            id: row.id(),
            name: row.name.clone(),
            description: Some(row.provider.clone()),
            section: Some("main"),
            ..Model::default()
        });
        models.len() == MAX_MODELS
    })?;
    leave(pane, dialog_open)?;
    let Some(levels) = open_levels(pane)? else {
        return Ok(Err("dialog_closed"));
    };
    let effort = levels.rows.iter().find(|row| row.current).cloned();
    let mut efforts = Vec::new();
    scan(pane, levels, parse_levels, |row| {
        efforts.push(row.value.clone());
        false
    })?;
    // The walk starts at the current level; show them in Pi's order. One level is no choice.
    efforts.sort_by_key(|effort| LEVELS.iter().position(|level| level == effort));
    if let Some(model) = models.iter_mut().find(|model| model.id == current.id()) {
        if efforts.len() > 1 {
            model.efforts = efforts
                .into_iter()
                .map(|id| Effort {
                    id,
                    name: None,
                    description: None,
                })
                .collect();
        }
    }
    let current = Observed {
        model: current.id(),
        effort: effort.map(|row| row.value),
    };
    Ok(Ok(Listed { models, current }))
}

fn switch<P: Pane>(pane: &mut P, want: &Change) -> Walk<Listed> {
    let Some((dialog, current)) = open_models(pane)? else {
        return Ok(Err("dialog_closed"));
    };
    let Some(model) = scan(pane, dialog, parse_models, |row| {
        Some(row.id()) == want.model
    })?
    else {
        return Ok(Err("unknown_model"));
    };
    if model.id() == current.id() {
        leave(pane, dialog_open)?;
    } else {
        pane.key(Key::Enter)?;
        let done = wait(pane, WAIT, |screen| {
            !dialog_open(screen)
                && (status(screen, "Model: ") == Some(&model.value)
                    || footer(screen).is_some_and(|(shown, _)| shown == model.value))
        })?;
        if done.is_none() {
            return Ok(Err("not_confirmed"));
        }
    }
    let effort = if let Some(effort) = want.effort.as_deref() {
        let Some(levels) = open_levels(pane)? else {
            return Ok(Err("dialog_closed"));
        };
        if scan(pane, levels, parse_levels, |row| row.value == effort)?.is_none() {
            return Ok(Err("unsupported_effort"));
        }
        pane.key(Key::Enter)?;
        let done = wait(pane, WAIT, |screen| {
            !dialog_open(screen)
                && (status(screen, "Thinking level: ") == Some(effort)
                    || footer(screen).is_some_and(|(_, shown)| shown == Some(effort)))
        })?;
        if done.is_none() {
            return Ok(Err("not_confirmed"));
        }
        Some(effort.to_owned())
    } else {
        footer(&pane.screen()?).and_then(|(_, level)| level.map(str::to_owned))
    };
    let current = Observed {
        model: model.id(),
        effort,
    };
    Ok(Ok(Listed {
        models: Vec::new(),
        current,
    }))
}

pub(super) struct Pi;
impl ScreenAgent for Pi {
    const AGENT: ModelAgent = ModelAgent::Pi;
    const IDLE: fn(&[String]) -> bool = idle;
    const DIALOG_OPEN: fn(&[String]) -> bool = dialog_open;
    fn walk<P: Pane>(pane: &mut P, want: Option<&Change>) -> Walk<Listed> {
        match want {
            Some(want) => switch(pane, want),
            None => list(pane),
        }
    }
}

#[cfg(test)]
mod tests;
