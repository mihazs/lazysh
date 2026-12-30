use super::*;
use std::collections::BTreeSet;

fn recorded(name: &str) -> Vec<String> {
    fs::read_to_string(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures")
            .join(format!("codex-0.174.0-{name}.txt")),
    )
    .unwrap()
    .lines()
    .map(str::to_owned)
    .collect()
}

const FULL: &[&str] = &["low", "medium", "high", "xhigh", "max", "ultra"];
const UPTO_MAX: &[&str] = &["low", "medium", "high", "xhigh", "max"];
/// `(id, name, efforts)` in the order of the recorded 0.174.0 dialog.
const ITEMS: &[(&str, &str, &[&str])] = &[
    ("gpt-6.2-sol", "GPT-6.2-Sol", FULL),
    ("gpt-6.2-astra", "GPT-6.2-Astra", FULL),
    ("gpt-6-luna", "GPT-6-Luna", UPTO_MAX),
    ("gpt-tiny", "GPT-Tiny", &["low", "high"]),
];
fn models() -> Vec<Model> {
    ITEMS
        .iter()
        .map(|(id, name, efforts)| Model {
            id: (*id).to_owned(),
            name: (*name).to_owned(),
            description: None,
            section: None,
            default_effort: Some("low".to_owned()),
            efforts: efforts.iter().map(|id| Effort::plain(id)).collect(),
            ..Model::default()
        })
        .collect()
}

#[derive(PartialEq)]
enum Shown {
    Prompt,
    Models,
    Levels,
    Advanced,
}
/// A pane that behaves like the Codex 0.174.0 screens recorded in `tests/fixtures/codex-0.174.0-*.txt` and in a live
/// session: lists wrap, Escape goes back one page, `s` applies for the session and Enter writes the default.
struct Fake {
    shown: Shown,
    current: (usize, String),
    highlight: usize,
    history: Vec<String>,
    draft: String,
    busy: bool,
    keys: Vec<Key>,
    default_written: bool,
    /// What the session prints when `s` is pressed, whatever was highlighted.
    claim: Option<String>,
    footer_without_s: bool,
}
impl Fake {
    fn new() -> Self {
        Self {
            shown: Shown::Prompt,
            current: (0, "medium".into()),
            highlight: 0,
            history: vec![],
            draft: String::new(),
            busy: false,
            keys: vec![],
            default_written: false,
            claim: None,
            footer_without_s: false,
        }
    }
    fn chosen(&self) -> usize {
        // The model page is entered from the model highlighted on it; the levels page keeps it in `current.0`.
        self.current.0
    }
    fn levels(&self) -> Vec<String> {
        let (_, _, efforts) = ITEMS[self.chosen()];
        let mut rows: Vec<String> = ["low", "medium", "high", "xhigh"]
            .iter()
            .filter(|id| efforts.contains(id))
            .map(|id| effort_label(id))
            .collect();
        if efforts.contains(&"max") {
            rows.push("More reasoning…".into());
        }
        rows
    }
    fn advanced(&self) -> Vec<String> {
        let (_, _, efforts) = ITEMS[self.chosen()];
        ["max", "ultra"]
            .iter()
            .filter(|id| efforts.contains(id))
            .map(|id| effort_label(id))
            .collect()
    }
    fn rows(&self) -> Vec<String> {
        match self.shown {
            Shown::Models => ITEMS
                .iter()
                .map(|(_, name, _)| (*name).to_owned())
                .collect(),
            Shown::Levels => self.levels(),
            Shown::Advanced => self.advanced(),
            Shown::Prompt => vec![],
        }
    }
    fn land(&mut self, effort: String) {
        let (id, _, _) = ITEMS[self.chosen()];
        let said = self.claim.clone().unwrap_or_else(|| id.to_owned());
        self.history
            .push(format!("• Model changed to {said} {effort}"));
        self.current.1 = effort;
        self.shown = Shown::Prompt;
        self.draft.clear();
    }
}
impl Pane for Fake {
    fn screen(&mut self) -> Result<Vec<String>> {
        let rule = "─".repeat(40);
        let mut screen: Vec<String> = self.history.clone();
        let rows = self.rows();
        if self.shown == Shown::Prompt {
            screen.extend([
                rule.clone(),
                format!(
                    "› {}",
                    if self.draft.is_empty() {
                        PLACEHOLDER
                    } else {
                        &self.draft
                    }
                ),
                rule,
                format!("  {} {} · ~/work", ITEMS[self.current.0].1, self.current.1),
            ]);
            if self.draft == "/model" {
                screen.push(format!("› /model  {POPUP}"));
            }
            if self.busy {
                screen.insert(screen.len() - 4, "• Working (5s • esc to interrupt)".into());
            }
            return Ok(screen);
        }
        screen.push(
            match self.shown {
                Shown::Models => "  Select Model and Effort".to_owned(),
                Shown::Levels => format!("  Select Reasoning Level for {}", ITEMS[self.chosen()].1),
                _ => "  Advanced Reasoning".to_owned(),
            }
            .to_owned(),
        );
        for (at, row) in rows.iter().enumerate() {
            screen.push(format!(
                "{} {}. {}  A description",
                if at == self.highlight { '›' } else { ' ' },
                at + 1,
                row
            ));
        }
        let more = self.shown == Shown::Levels
            && self.highlight == rows.len() - 1
            && rows[self.highlight].starts_with("More");
        screen.push(
            if self.footer_without_s || more || self.shown == Shown::Models {
                "  enter select · esc back".into()
            } else {
                "  enter default · s session · esc back".into()
            },
        );
        Ok(screen)
    }
    fn key(&mut self, key: Key) -> Result<()> {
        self.keys.push(key);
        let count = self.rows().len();
        match (key, &self.shown) {
            (Key::OpenModel, Shown::Prompt) => self.draft.push_str("/model"),
            (Key::ClearLine, Shown::Prompt) => self.draft.clear(),
            (Key::Enter, Shown::Prompt) if self.draft == "/model" => {
                self.draft.clear();
                self.shown = Shown::Models;
                self.highlight = self.current.0;
            }
            (Key::Down, _) if count > 0 => self.highlight = (self.highlight + 1) % count,
            (Key::Enter, Shown::Models) => {
                self.current.0 = self.highlight;
                self.shown = Shown::Levels;
                self.highlight = 0;
            }
            (Key::Enter, Shown::Levels) if self.rows()[self.highlight].starts_with("More") => {
                self.shown = Shown::Advanced;
                self.highlight = 0;
            }
            (Key::Enter, Shown::Levels | Shown::Advanced) => {
                self.default_written = true;
                let label = self.rows()[self.highlight]
                    .to_lowercase()
                    .replace("extra high", "xhigh");
                self.land(label);
            }
            (Key::SessionOnly, Shown::Levels | Shown::Advanced) => {
                let label = self.rows()[self.highlight]
                    .to_lowercase()
                    .replace("extra high", "xhigh");
                self.land(label);
                let last = self.history.last_mut().unwrap();
                last.push_str(" for this session only");
            }
            (Key::SessionOnly, Shown::Prompt) => self.draft.push('s'),
            (Key::Escape, Shown::Advanced) => self.shown = Shown::Levels,
            (Key::Escape, Shown::Levels) => self.shown = Shown::Models,
            (Key::Escape, Shown::Models) => self.shown = Shown::Prompt,
            _ => {}
        }
        Ok(())
    }
}

fn go(fake: &mut Fake, id: &str, effort: &str) -> Outcome {
    let models = models();
    let model = models.iter().find(|model| model.id == id).unwrap();
    drive(fake, model, effort).unwrap()
}
fn observed(outcome: &Outcome) -> (Option<&str>, Option<&str>) {
    (
        outcome.observed.as_ref().map(|seen| seen.model.as_str()),
        outcome
            .observed
            .as_ref()
            .and_then(|seen| seen.effort.as_deref()),
    )
}

#[test]
fn a_model_and_a_level_on_the_first_page_are_set_for_the_session_only_and_read_back() {
    let mut fake = Fake::new();
    let outcome = go(&mut fake, "gpt-6-luna", "xhigh");
    assert_eq!((outcome.result, outcome.reason), ("applied", None));
    assert_eq!(observed(&outcome), (Some("gpt-6-luna"), Some("xhigh")));
    assert!(!fake.default_written, "Enter on a level writes the default");
    assert!(fake.shown == Shown::Prompt && fake.draft.is_empty());
    assert_eq!(
        fake.keys
            .iter()
            .filter(|key| **key == Key::SessionOnly)
            .count(),
        1
    );
    assert_eq!(fake.keys.first(), Some(&Key::OpenModel));
}

#[test]
fn max_and_ultra_are_reached_through_more_reasoning_and_still_session_only() {
    for (id, effort) in [("gpt-6.2-astra", "ultra"), ("gpt-6-luna", "max")] {
        let mut fake = Fake::new();
        let outcome = go(&mut fake, id, effort);
        assert_eq!(outcome.result, "applied", "{id} {effort}");
        assert_eq!(observed(&outcome), (Some(id), Some(effort)));
        assert!(!fake.default_written);
    }
}

#[test]
fn the_current_model_is_found_where_the_dialog_opens_on_it() {
    let mut fake = Fake::new();
    fake.current.0 = 2;
    let outcome = go(&mut fake, "gpt-6-luna", "low");
    assert_eq!(observed(&outcome), (Some("gpt-6-luna"), Some("low")));
}

#[test]
fn a_running_turn_or_a_typed_draft_gets_no_key_at_all() {
    for set_up in [
        (|fake: &mut Fake| fake.busy = true) as fn(&mut Fake),
        |fake: &mut Fake| fake.draft = "half a thought".into(),
    ] {
        let mut fake = Fake::new();
        set_up(&mut fake);
        let outcome = go(&mut fake, "gpt-6.2-astra", "high");
        assert_eq!(
            (outcome.result, outcome.reason),
            ("refused", Some("pane_busy"))
        );
        assert!(fake.keys.is_empty());
    }
}

#[test]
fn a_model_the_dialog_does_not_show_leaves_it_without_choosing_and_escape_is_not_sent_at_the_prompt(
) {
    let mut fake = Fake::new();
    let mut models = models();
    models[0].name = "GPT-Gone".into();
    let outcome = drive(&mut fake, &models[0], "low").unwrap();
    assert_eq!(outcome.reason, Some("unknown_model"));
    assert!(fake.shown == Shown::Prompt && !fake.default_written);
    let escapes = fake.keys.iter().filter(|key| **key == Key::Escape).count();
    assert_eq!(escapes, 1, "one Escape closed the one open page");
}

#[test]
fn a_level_the_model_page_does_not_offer_backs_out_of_both_pages() {
    let mut fake = Fake::new();
    let outcome = go(&mut fake, "gpt-6-luna", "ultra");
    assert_eq!(outcome.reason, Some("unsupported_effort"));
    assert!(fake.shown == Shown::Prompt && !fake.default_written);
    let mut fake = Fake::new();
    let outcome = go(&mut fake, "gpt-tiny", "max");
    assert_eq!(outcome.reason, Some("unsupported_effort"));
    assert!(fake.shown == Shown::Prompt && fake.history.is_empty());
}

#[test]
fn a_footer_that_does_not_offer_the_session_key_never_gets_it() {
    let mut fake = Fake::new();
    fake.footer_without_s = true;
    let outcome = go(&mut fake, "gpt-6.2-sol", "high");
    assert_eq!(outcome.reason, Some("not_confirmed"));
    assert!(!fake.keys.contains(&Key::SessionOnly));
    assert!(fake.shown == Shown::Prompt && fake.draft.is_empty());
}

#[test]
fn a_different_read_back_than_the_one_asked_for_is_not_reported_as_applied() {
    let mut fake = Fake::new();
    fake.claim = Some("gpt-6-sol".into());
    let outcome = go(&mut fake, "gpt-6.2-sol", "high");
    assert_eq!(
        (outcome.result, outcome.reason),
        ("refused", Some("not_confirmed"))
    );
    assert_eq!(observed(&outcome), (Some("gpt-6-sol"), Some("high")));
}

#[test]
fn a_dialog_that_never_opens_clears_the_typed_text_and_says_so() {
    struct Dead(Vec<Key>);
    impl Pane for Dead {
        fn screen(&mut self) -> Result<Vec<String>> {
            Ok(recorded("applied"))
        }
        fn key(&mut self, key: Key) -> Result<()> {
            self.0.push(key);
            Ok(())
        }
    }
    let mut pane = Dead(vec![]);
    let models = models();
    let outcome = drive(&mut pane, &models[0], "low").unwrap();
    assert_eq!(outcome.reason, Some("dialog_closed"));
    assert_eq!(pane.0.last(), Some(&Key::ClearLine));
}

#[test]
fn the_recorded_dialogs_read_as_rows_a_highlight_and_the_footer() {
    let models = dialog(&recorded("model")).unwrap();
    assert_eq!(models.page, Page::Models);
    assert_eq!(models.rows.len(), 8);
    assert_eq!(models.highlighted(), Some("GPT-6.2-Sol"));
    assert!(!models.session_only);
    assert!(models.rows.iter().any(|row| row.label == "GPT-6.1 Terra"));

    let levels = dialog(&recorded("effort")).unwrap();
    assert_eq!(levels.page, Page::Levels("GPT-6.2-Astra".into()));
    let labels: Vec<&str> = levels.rows.iter().map(|row| row.label.as_str()).collect();
    assert_eq!(
        labels,
        ["Low", "Medium", "High", "Extra high", "More reasoning…"]
    );
    assert!(levels.session_only && levels.highlighted() == Some("Low"));

    let advanced = dialog(&recorded("advanced")).unwrap();
    assert_eq!(advanced.page, Page::Advanced);
    let labels: BTreeSet<&str> = advanced.rows.iter().map(|row| row.label.as_str()).collect();
    assert_eq!(labels, BTreeSet::from(["Max", "Ultra"]));
}

#[test]
fn the_recorded_idle_and_working_screens_are_told_apart_and_the_session_line_is_read() {
    let applied = recorded("applied");
    assert!(
        idle(&applied),
        "the prompt is `»` while the effort is Ultra"
    );
    assert!(!idle(&recorded("busy")));
    assert!(!idle(&recorded("model")));
    let said = confirmations(&applied);
    assert_eq!(
        said.last().and_then(|line| session_only(line)),
        Some(("gpt-6.2-sol", "ultra"))
    );
    assert_eq!(
        session_only("gpt-6-luna low"),
        None,
        "the default was written"
    );
}

/// Recorded with a client attached: Codex then tints its prompt box, between blank rows, instead of ruling it.
#[test]
fn the_tinted_prompt_box_of_a_terminal_that_reports_its_colours_is_idle_only_while_empty() {
    let screen = recorded("tinted");
    assert!(idle(&screen));
    let box_row = format!("› {PLACEHOLDER}");
    // A draft, and one that starts with a line break, so that the row of the mark is bare.
    for draft in ["› half a thought", "›"] {
        let typed: Vec<String> = screen
            .iter()
            .map(|line| line.replace(&box_row, draft))
            .collect();
        assert!(!idle(&typed), "{draft}");
    }
}

#[test]
fn the_codex_version_comes_from_the_rollout_of_the_session() {
    let home = tempfile::tempdir().unwrap();
    let day = home.path().join("sessions/2026/12/07");
    fs::create_dir_all(&day).unwrap();
    fs::write(
        day.join("rollout-2026-12-07T01-00-00-abc-123.jsonl"),
        "{\"type\":\"session_meta\",\"payload\":{\"cli_version\":\"0.172.0\"}}\n{}\n",
    )
    .unwrap();
    assert_eq!(
        running_version(home.path(), "abc-123").as_deref(),
        Some("0.172.0")
    );
    assert_eq!(running_version(home.path(), "other"), None);
}
