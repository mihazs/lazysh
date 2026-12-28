use super::super::screen::{recorded::screen, set_on};
use super::*;
use crate::Result;

#[test]
fn only_an_empty_prompt_with_no_turn_or_dialog_is_idle() {
    assert!(idle(&screen("pi-1.11.0-idle")));
    for busy in ["draft", "busy", "model-narrow", "thinking"] {
        assert!(!idle(&screen(&format!("pi-1.11.0-{busy}"))), "{busy}");
    }
    assert!(!idle(&screen("kimi-2.11.0-idle")));
}

#[test]
fn reads_the_recorded_selectors_also_when_a_narrow_pane_wraps_them() {
    let models = parse_models(&screen("pi-1.11.0-model-narrow")).expect("models");
    let ids: Vec<String> = models.rows.iter().map(Row::id).collect();
    assert_eq!(
        ids,
        [
            "mock/mock-model-a",
            "mock/mock-model-b",
            "mock/mock-model-c"
        ]
    );
    assert_eq!(models.rows[0].name, "Standin Alpha");
    for width in ["", "-narrow"] {
        let levels = parse_levels(&screen(&format!("pi-1.11.0-thinking{width}"))).expect("levels");
        assert_eq!(
            levels.highlighted().map(|row| row.value.as_str()),
            Some("medium")
        );
        assert_eq!(levels.rows.len(), 5);
    }
    assert_eq!(
        footer(&screen("pi-1.11.0-idle")),
        Some(("mock-model-a", Some("low")))
    );
}

/// The selectors of 1.11.0: lists that wrap, Enter for this session, a status line for each choice.
struct Fake {
    /// The typed command, or the open selector.
    stage: &'static str,
    at: usize,
    model: usize,
    level: usize,
    status: String,
}
const MODELS: [&str; 2] = ["mock-model-a", "mock-model-b"];
const SHOWN: [&str; 3] = ["off", "low", "high"];
impl Fake {
    fn new() -> Self {
        Self {
            stage: "",
            at: 0,
            model: 0,
            level: 1,
            status: String::new(),
        }
    }
    fn rows(&self) -> Vec<String> {
        let (values, current): (&[&str], usize) = if self.stage == "models" {
            (&MODELS, self.model)
        } else {
            (&SHOWN, self.level)
        };
        values
            .iter()
            .enumerate()
            .map(|(at, value)| {
                let pointer = if at == self.at { "→ " } else { "  " };
                let mark = if at == current { "✓ " } else { "  " };
                let provider = if self.stage == "models" {
                    " [mock]"
                } else {
                    "  Some reasoning"
                };
                format!("{pointer}{mark}{value}{provider}")
            })
            .collect()
    }
}
impl Pane for Fake {
    fn screen(&mut self) -> Result<Vec<String>> {
        if matches!(self.stage, "models" | "levels") {
            let mut lines = vec![];
            if self.stage == "levels" {
                lines.push("Thinking Level".to_owned());
            }
            lines.push(">".into());
            lines.push(String::new());
            lines.extend(self.rows());
            lines.push(String::new());
            lines.push("  Enter to select · Ctrl+S to set as default".into());
            return Ok(lines);
        }
        Ok(vec![
            self.status.clone(),
            "──────".into(),
            self.stage.to_owned(),
            "──────".into(),
            "~/proj".into(),
            format!(
                "0.0%/128k (auto)   {} • {}",
                MODELS[self.model], SHOWN[self.level]
            ),
        ])
    }
    fn key(&mut self, key: Key) -> Result<()> {
        let open = matches!(self.stage, "models" | "levels");
        let count = if self.stage == "models" {
            MODELS.len()
        } else {
            SHOWN.len()
        };
        match key {
            Key::OpenModel => self.stage = "/model",
            Key::OpenThinking => self.stage = "/thinking",
            Key::Enter if self.stage == "/model" => (self.stage, self.at) = ("models", self.model),
            Key::Enter if self.stage == "/thinking" => {
                (self.stage, self.at) = ("levels", self.level);
            }
            Key::Down if open => self.at = (self.at + 1) % count,
            Key::Enter if self.stage == "models" => {
                (self.stage, self.model) = ("", self.at);
                self.status = format!(" Model: {}", MODELS[self.at]);
            }
            Key::Enter if self.stage == "levels" => {
                (self.stage, self.level) = ("", self.at);
                self.status = format!(" Thinking level: {}", SHOWN[self.at]);
            }
            Key::Escape => self.stage = "",
            _ => {}
        }
        Ok(())
    }
}

fn change(model: &str, effort: Option<&str>) -> Change {
    Change {
        model: Some(format!("mock/{model}")),
        effort: effort.map(str::to_owned),
    }
}

#[test]
fn switches_the_model_then_its_level_and_reads_both_back() -> Result<()> {
    let mut pane = Fake::new();
    let outcome = set_on::<Pi, _>(&mut pane, &change("mock-model-b", Some("high")))?;
    let observed = outcome.observed.expect("a read-back");
    assert_eq!(observed.model, "mock/mock-model-b");
    assert_eq!(observed.effort.as_deref(), Some("high"));
    assert_eq!((pane.model, pane.level, pane.stage), (1, 2, ""));
    Ok(())
}

#[test]
fn an_unknown_model_or_level_changes_nothing_and_a_draft_types_nothing() -> Result<()> {
    let mut pane = Fake::new();
    let outcome = set_on::<Pi, _>(&mut pane, &change("nope", None))?;
    assert_eq!(outcome.reason, Some("unknown_model"));
    let outcome = set_on::<Pi, _>(&mut pane, &change("mock-model-a", Some("xhigh")))?;
    assert_eq!(outcome.reason, Some("unsupported_effort"));
    assert_eq!((pane.model, pane.level, pane.stage), (0, 1, ""));
    pane.stage = "a draft";
    let outcome = set_on::<Pi, _>(&mut pane, &change("mock-model-b", None))?;
    assert_eq!(outcome.reason, Some("pane_busy"));
    assert_eq!(pane.stage, "a draft");
    Ok(())
}
