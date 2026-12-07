use super::*;
use std::{fs, path::Path};

const IDS: [&str; 3] = ["gemini-3.1-pro-preview", "gemini-2.5-pro", "gemma-4-31b-it"];

/// A pane that behaves like the Gemini CLI 0.72.0 screens recorded in `src/test/agentDialogs/gemini-0.72.0-*.txt`: `/model`
/// opens a two-row dialog (Auto, Manual), Manual opens the list of ids, Enter applies for this session unless "Remember" is on.
struct Fake {
    current: &'static str,
    /// 0 closed, 1 the Auto/Manual dialog, 2 the Manual list.
    stage: u8,
    highlight: usize,
    typed: bool,
    remember: bool,
    draft: &'static str,
    busy: bool,
    ignore_open: bool,
    /// Enter closes the list but the agent keeps its model.
    ignore_select: bool,
    saved_as_default: bool,
    keys: Vec<Key>,
}
impl Fake {
    fn new() -> Self {
        Self {
            current: "gemini-2.5-pro",
            stage: 0,
            highlight: 0,
            typed: false,
            remember: false,
            draft: "",
            busy: false,
            ignore_open: false,
            ignore_select: false,
            saved_as_default: false,
            keys: vec![],
        }
    }
    fn rows(&self) -> usize {
        if self.stage == 1 {
            2
        } else {
            IDS.len()
        }
    }
}
impl Pane for Fake {
    fn screen(&mut self) -> Result<Vec<String>> {
        let box_line = |text: &str| format!("│ {text:<110} │");
        let mut screen = vec!["Tips for getting started:".to_owned()];
        if self.stage > 0 {
            screen.extend([
                " > /model".into(),
                "╭────╮".into(),
                box_line("Select Model"),
            ]);
            if self.stage == 1 {
                let on = |at: usize| if self.highlight == at { "●" } else { " " };
                let manual = if self.current == "Auto" {
                    String::new()
                } else {
                    format!(" ({})", self.current)
                };
                screen.extend([
                    box_line(&format!("{} 1. Auto", on(0))),
                    box_line("     Let Gemini CLI decide the best model for the task: a, b"),
                    box_line(&format!("{} 2. Manual{manual}", on(1))),
                    box_line("     Manually select a model"),
                ]);
            } else {
                for (at, id) in IDS.iter().enumerate() {
                    let pointer = if at == self.highlight { "●" } else { " " };
                    screen.push(box_line(&format!("{pointer} {}. {id}", at + 1)));
                }
            }
            screen.extend([
                box_line(&format!(
                    "Remember model for future sessions: {} (Press Tab to toggle)",
                    self.remember
                )),
                box_line("(Press Esc to close)"),
                "╰────╯".into(),
            ]);
            return Ok(screen);
        }
        if self.busy {
            screen.push(" ⠏ Thinking... (esc to cancel, 5s)".into());
        }
        let typed = if self.typed {
            "/model"
        } else if self.draft.is_empty() {
            "  Type your message or @path/to/file"
        } else {
            self.draft
        };
        screen.extend([
            "▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄".into(),
            format!(" > {typed}"),
            "▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀".into(),
            " workspace (/directory)      sandbox      /model".into(),
            format!(
                " /home/.../project         no sandbox      {}",
                self.current
            ),
        ]);
        Ok(screen)
    }
    fn key(&mut self, key: Key) -> Result<()> {
        self.keys.push(key);
        match (key, self.stage) {
            (Key::OpenModel, 0) if !self.ignore_open => self.typed = true,
            (Key::ClearLine, 0) => self.typed = false,
            (Key::Enter, 0) if self.typed => {
                self.typed = false;
                self.stage = 1;
                self.highlight = usize::from(self.current != "Auto");
            }
            (Key::Down, 1 | 2) => self.highlight = (self.highlight + 1) % self.rows(),
            (Key::Enter, 1) if self.highlight == 0 => {
                self.current = "Auto";
                self.saved_as_default |= self.remember;
                self.stage = 0;
            }
            (Key::Enter, 1) => {
                self.stage = 2;
                self.highlight = IDS.iter().position(|id| *id == self.current).unwrap_or(0);
            }
            (Key::Enter, 2) => {
                if !self.ignore_select {
                    self.current = IDS[self.highlight];
                }
                self.saved_as_default |= self.remember;
                self.stage = 0;
            }
            (Key::Escape, 2) => {
                self.stage = 1;
                self.highlight = 1;
            }
            (Key::Escape, 1) => self.stage = 0,
            _ => {}
        }
        Ok(())
    }
}

fn recorded(name: &str) -> Vec<String> {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../client/src/test/agentDialogs")
        .join(name);
    fs::read_to_string(path)
        .unwrap()
        .lines()
        .map(|line| line.trim_end().to_owned())
        .collect()
}
/// Only movement, Enter, Escape and the fixed text that opens the dialog: never Tab, a level key or `s`.
fn only_dialog_keys(fake: &Fake) {
    assert!(
        fake.keys.iter().all(|key| matches!(
            key,
            Key::OpenModel | Key::Enter | Key::Escape | Key::ClearLine | Key::Down
        )),
        "{:?}",
        fake.keys
    );
}
fn ids(models: &[Model]) -> Vec<&str> {
    models.iter().map(|model| model.id.as_str()).collect()
}

#[test]
fn the_models_are_read_from_the_dialog_and_the_session_is_left_as_it_was() {
    let mut fake = Fake::new();
    let models = walk(&mut fake, None).unwrap().unwrap();
    assert_eq!(
        ids(&models),
        ["auto", IDS[0], IDS[1], IDS[2]],
        "Auto first, then Manual's own order"
    );
    assert_eq!(models[0].name, "Auto");
    assert!(models[0]
        .description
        .as_deref()
        .is_some_and(|text| text.starts_with("Let Gemini CLI decide")));
    assert!(models.iter().all(|model| model.efforts.is_empty()));
    assert_eq!(
        (fake.current, fake.stage, fake.saved_as_default),
        ("gemini-2.5-pro", 0, false)
    );
    assert!(idle(&fake.screen().unwrap()), "the dialog was closed again");
    only_dialog_keys(&fake);
}

#[test]
fn a_model_of_the_manual_list_is_applied_for_the_session_only_and_read_back_from_the_footer() {
    let mut fake = Fake::new();
    assert!(walk(&mut fake, Some(IDS[2])).unwrap().is_ok());
    assert_eq!(
        (fake.current, fake.stage, fake.saved_as_default),
        (IDS[2], 0, false)
    );
    only_dialog_keys(&fake);
}

#[test]
fn auto_is_applied_from_either_dialog_row() {
    for current in ["gemini-2.5-pro", "Auto"] {
        let mut fake = Fake::new();
        fake.current = current;
        assert!(walk(&mut fake, Some(AUTO)).unwrap().is_ok(), "{current}");
        assert_eq!((fake.current, fake.stage), ("Auto", 0));
        only_dialog_keys(&fake);
    }
}

#[test]
fn nothing_is_typed_into_a_running_turn_or_over_a_draft() {
    for (busy, draft) in [(true, ""), (false, "half a draft")] {
        let mut fake = Fake::new();
        (fake.busy, fake.draft) = (busy, draft);
        assert_eq!(
            walk(&mut fake, Some(IDS[0])).unwrap().err(),
            Some("pane_busy")
        );
        assert!(fake.keys.is_empty(), "no key may reach the pane");
        assert_eq!(fake.current, "gemini-2.5-pro");
    }
}

#[test]
fn an_id_gemini_does_not_offer_is_refused_and_the_dialog_is_closed() {
    let mut fake = Fake::new();
    let refused = walk(&mut fake, Some("gemini-9-imaginary")).unwrap();
    assert_eq!(refused.err(), Some("unknown_model"));
    assert_eq!((fake.current, fake.stage), ("gemini-2.5-pro", 0));
    assert!(idle(&fake.screen().unwrap()));
}

#[test]
fn a_dialog_that_would_remember_the_choice_is_never_confirmed() {
    let mut fake = Fake::new();
    fake.remember = true;
    assert_eq!(
        walk(&mut fake, Some(IDS[0])).unwrap().err(),
        Some("not_confirmed")
    );
    assert_eq!(
        (fake.current, fake.stage, fake.saved_as_default),
        ("gemini-2.5-pro", 0, false)
    );
    assert!(
        !fake.keys.contains(&Key::Down)
            && fake.keys.iter().filter(|key| **key == Key::Enter).count() == 1,
        "only the Enter that opens /model: {:?}",
        fake.keys
    );
}

#[test]
fn a_switch_the_footer_does_not_show_is_not_called_applied() {
    let mut fake = Fake::new();
    fake.ignore_select = true;
    assert_eq!(
        walk(&mut fake, Some(IDS[0])).unwrap().err(),
        Some("not_confirmed")
    );
    assert_eq!(fake.current, "gemini-2.5-pro");
}

#[test]
fn a_dialog_that_never_opens_leaves_no_text_behind() {
    let mut fake = Fake::new();
    fake.ignore_open = true;
    assert_eq!(
        walk(&mut fake, Some(IDS[0])).unwrap().err(),
        Some("dialog_closed")
    );
    assert_eq!(fake.keys.last(), Some(&Key::ClearLine));
}

#[test]
fn the_recorded_screens_read_as_idle_busy_draft_and_dialogs() {
    assert!(idle(&recorded("gemini-0.72.0-idle.txt")));
    assert!(!idle(&recorded("gemini-0.72.0-busy.txt")));
    assert!(!idle(&recorded("gemini-0.72.0-draft.txt")));
    assert!(!idle(&recorded("gemini-0.72.0-model.txt")));
    assert_eq!(
        footer_model(&recorded("gemini-0.72.0-idle.txt")),
        Some("Auto")
    );

    let first = parse_dialog(&recorded("gemini-0.72.0-model.txt")).unwrap();
    assert_eq!(first.remember, Some(false));
    let labels: Vec<&str> = first.rows.iter().map(|row| row.label.as_str()).collect();
    assert_eq!(labels, ["Auto", "Manual"]);
    assert!(first.rows[0].highlighted);

    let manual = parse_dialog(&recorded("gemini-0.72.0-model-manual.txt")).unwrap();
    let labels: Vec<&str> = manual.rows.iter().map(|row| row.label.as_str()).collect();
    assert_eq!(
        labels,
        [
            "gemini-3.1-pro-preview",
            "gemini-3-flash-preview",
            "gemini-2.5-pro",
            "gemini-3.5-flash-lite",
            "gemini-3.8-flash",
            "gemma-4-31b-it",
            "gemma-4-26b-a4b-it"
        ]
    );
    assert_eq!(manual.rows.iter().filter(|row| row.highlighted).count(), 1);
}

#[test]
fn a_change_with_an_effort_or_an_odd_id_is_refused_before_any_key() {
    let target = Target {
        pane_id: Some("%9".into()),
        ..Target::default()
    };
    for (model, effort, reason) in [
        (Some("gemini-2.5-pro"), Some("high"), "unsupported_effort"),
        (Some("bad id; rm"), None, "unknown_model"),
        (None, None, "unknown_model"),
    ] {
        let change = Change {
            model: model.map(str::to_owned),
            effort: effort.map(str::to_owned),
        };
        let outcome = Gemini.set(&target, &change).unwrap();
        assert_eq!((outcome.result, outcome.reason), ("refused", Some(reason)));
    }
}
