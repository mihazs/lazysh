use super::super::screen::{recorded::screen, set_on};
use super::*;
use crate::Result;

#[test]
fn only_an_empty_prompt_with_no_turn_or_dialog_is_idle() {
    for idle_screen in ["idle", "idle-narrow"] {
        assert!(
            idle(&screen(&format!("kimi-2.11.0-{idle_screen}"))),
            "{idle_screen}"
        );
    }
    for busy in ["draft", "busy", "approval", "model"] {
        assert!(!idle(&screen(&format!("kimi-2.11.0-{busy}"))), "{busy}");
    }
    // Another program in the pane is never typed into.
    assert!(!idle(&screen("pi-1.11.0-idle")));
}

#[test]
fn reads_the_recorded_dialog_and_leaves_out_a_level_a_narrow_pane_cuts() {
    let dialog = parse_dialog(&screen("kimi-2.11.0-model")).expect("a dialog");
    let names: Vec<&str> = dialog.rows.iter().map(|row| row.name.as_str()).collect();
    assert_eq!(
        names,
        [
            "Standin Alpha",
            "Standin Beta",
            "Standin Gamma",
            "Standin Delta"
        ]
    );
    assert!(dialog.rows[0].current && dialog.rows[0].highlighted);
    assert_eq!(dialog.selected(), Some("medium"));
    assert_eq!(dialog.levels.len(), 4);

    let narrow = parse_dialog(&screen("kimi-2.11.0-model-narrow")).expect("a dialog");
    let levels: Vec<&str> = narrow.levels.iter().map(|level| level.0.as_str()).collect();
    assert_eq!(levels, ["off", "low", "medium"]);
}

/// The screens of 2.11.0: a list that does not wrap, levels per model, `Alt+S` for this session.
struct Fake {
    stage: Stage,
    at: usize,
    level: [usize; 3],
    current: (usize, usize),
    keys: Vec<Key>,
}
#[derive(PartialEq)]
enum Stage {
    Prompt,
    Typed,
    Dialog,
}
const MODELS: [(&str, &[&str]); 3] = [
    ("Standin Alpha", &["Off", "Low", "Medium", "High"]),
    ("Standin Beta", &["On", "Off"]),
    ("Standin Gamma", &["Off"]),
];
impl Fake {
    fn new() -> Self {
        Self {
            stage: Stage::Prompt,
            at: 0,
            level: [2, 0, 0],
            current: (0, 2),
            keys: vec![],
        }
    }
}
impl Pane for Fake {
    fn screen(&mut self) -> Result<Vec<String>> {
        if self.stage == Stage::Dialog {
            let mut lines = vec![
                " Select a model  (type to search)".to_owned(),
                " Tab toggle provider · ↑↓ navigate · Alt+S session-only".into(),
                "   All   mock".into(),
            ];
            for (at, (name, _)) in MODELS.iter().enumerate() {
                let pointer = if at == self.at { "   ❯ " } else { "     " };
                let mark = if at == self.current.0 {
                    " ← current"
                } else {
                    ""
                };
                lines.push(format!("{pointer}{name}  mock{mark}"));
            }
            let levels: Vec<String> = MODELS[self.at]
                .1
                .iter()
                .enumerate()
                .map(|(at, level)| {
                    if at == self.level[self.at] {
                        format!("[ {level} ]")
                    } else {
                        format!("  {level}  ")
                    }
                })
                .collect();
            lines.push(" Thinking  (←→ to switch)".into());
            lines.push(format!("   {}", levels.join("  ")));
            return Ok(lines);
        }
        let (model, level) = self.current;
        let shown = match MODELS[model].1[level] {
            "Off" => String::new(),
            "On" => " thinking".into(),
            level => format!(" thinking: {}", level.to_ascii_lowercase()),
        };
        let typed = if self.stage == Stage::Typed {
            "/model"
        } else {
            ""
        };
        Ok(vec![
            " ╭──────╮".into(),
            format!(" │ > {typed} │"),
            " ╰──────╯".into(),
            format!(" {}{shown}  ~/proj", MODELS[model].0),
            "   context: 0% (0/125k)".into(),
        ])
    }
    fn key(&mut self, key: Key) -> Result<()> {
        self.keys.push(key);
        let dialog = self.stage == Stage::Dialog;
        let last = MODELS[self.at].1.len() - 1;
        match key {
            Key::OpenModel => self.stage = Stage::Typed,
            Key::Enter if self.stage == Stage::Typed => {
                self.stage = Stage::Dialog;
                self.at = self.current.0;
            }
            Key::Up if dialog => self.at = self.at.saturating_sub(1),
            Key::Down if dialog => self.at = (self.at + 1).min(MODELS.len() - 1),
            Key::Left if dialog => self.level[self.at] = self.level[self.at].saturating_sub(1),
            Key::Right if dialog => self.level[self.at] = (self.level[self.at] + 1).min(last),
            Key::SessionOnlyAlt if dialog => {
                self.current = (self.at, self.level[self.at]);
                self.stage = Stage::Prompt;
            }
            Key::Escape if dialog => self.stage = Stage::Prompt,
            _ => {}
        }
        Ok(())
    }
}

fn change(model: &str, effort: Option<&str>) -> Change {
    Change {
        model: Some(id(model, "mock")),
        effort: effort.map(str::to_owned),
    }
}

#[test]
fn switches_model_and_level_for_the_session_and_reads_the_footer_back() -> Result<()> {
    let mut pane = Fake::new();
    let outcome = set_on::<KimiCode, _>(&mut pane, &change("Standin Alpha", Some("low")))?;
    assert_eq!(outcome.result, "applied");
    assert_eq!(pane.current, (0, 1));
    let outcome = set_on::<KimiCode, _>(&mut pane, &change("Standin Beta", None))?;
    let observed = outcome.observed.expect("a read-back");
    assert_eq!(observed.model, "mock/Standin%20Beta");
    assert_eq!(observed.effort.as_deref(), Some("on"));
    // Enter only ever opens the dialog: inside it, it would save the default.
    assert_eq!(
        pane.keys.iter().filter(|key| **key == Key::Enter).count(),
        2
    );
    Ok(())
}

#[test]
fn a_level_or_model_the_dialog_lacks_changes_nothing() -> Result<()> {
    let mut pane = Fake::new();
    for (want, reason) in [
        (change("Standin Gamma", Some("high")), "unsupported_effort"),
        (change("Nope", None), "unknown_model"),
    ] {
        let outcome = set_on::<KimiCode, _>(&mut pane, &want)?;
        assert_eq!(outcome.reason, Some(reason));
    }
    assert_eq!(pane.current, (0, 2));
    assert!(pane.stage == Stage::Prompt);
    Ok(())
}
