use super::*;
use std::{cell::Cell, rc::Rc};

macro_rules! recorded {
    ($name:literal) => {
        include_str!(concat!("../../../tests/fixtures/grok-model/", $name))
    };
}
fn lines(screen: &str) -> Vec<String> {
    screen.lines().map(str::to_owned).collect()
}

/// A pane that shows the recorded screens: `idle`, then `typed` once a line was typed, then `idle` again after Enter.
struct Fake {
    idle: &'static str,
    typed: &'static str,
    state: &'static str,
    line: String,
    keys: Vec<Key>,
    entered: Rc<Cell<bool>>,
}
impl Fake {
    fn new(typed: &'static str) -> Self {
        let idle = recorded!("idle.txt");
        Self {
            idle,
            typed,
            state: idle,
            line: String::new(),
            keys: Vec::new(),
            entered: Rc::default(),
        }
    }
}
impl Pane for Fake {
    fn screen(&mut self) -> Result<Vec<String>> {
        Ok(lines(self.state))
    }
    fn key(&mut self, key: Key) -> Result<()> {
        if key == Key::Enter {
            self.entered.set(true);
        }
        self.keys.push(key);
        self.state = self.idle;
        Ok(())
    }
    fn type_line(&mut self, line: &str) -> Result<()> {
        self.line = line.to_owned();
        self.state = self.typed;
        Ok(())
    }
}

fn recorded_catalog() -> Vec<Model> {
    let home = tempfile::tempdir().unwrap();
    for (name, content) in [
        ("models_cache.json", recorded!("models_cache.json")),
        ("config.toml", recorded!("config.toml")),
    ] {
        fs::write(home.path().join(name), content).unwrap();
    }
    let catalog = catalog(home.path());
    assert_eq!(catalog.version.as_deref(), Some("1.0.116"));
    catalog.models
}
fn run(fake: &mut Fake, id: &str, effort: Option<&str>, after: (&str, Option<&str>)) -> Outcome {
    let models = recorded_catalog();
    let model = models.iter().find(|model| model.id == id).unwrap();
    let effort = effort.map(|id| model.efforts.iter().find(|level| level.id == id).unwrap());
    let entered = Rc::clone(&fake.entered);
    let read = move || {
        entered
            .get()
            .then(|| (after.0.to_owned(), after.1.map(str::to_owned)))
    };
    drive(fake, model, effort, read).unwrap()
}

#[test]
fn the_catalog_joins_the_fetched_list_and_the_configured_models_with_their_levels() {
    let models = recorded_catalog();
    let found: Vec<_> = models
        .iter()
        .map(|model| {
            (
                model.id.as_str(),
                model.reported_as.as_deref(),
                model
                    .efforts
                    .iter()
                    .map(|level| level.id.as_str())
                    .collect::<Vec<_>>(),
                model.default_effort.as_deref(),
            )
        })
        .collect();
    assert_eq!(
        found,
        [
            (
                "fixture-endpoint-caps",
                None,
                vec!["low", "medium", "xhigh"],
                None
            ),
            ("fixture-endpoint-plain", None, vec![], None),
            (
                "fixture-endpoint-reason",
                None,
                vec!["low", "high"],
                Some("high")
            ),
            (
                "alpha",
                Some("fixture-alpha"),
                vec!["low", "medium", "high", "xhigh"],
                Some("high")
            ),
            ("beta", Some("fixture-beta"), vec![], None),
            (
                "gamma",
                Some("fixture-gamma"),
                vec!["low", "high"],
                Some("low")
            ),
        ]
    );
}

#[test]
fn a_hidden_model_and_an_id_that_cannot_be_typed_are_not_offered() {
    let mut models = Vec::new();
    merge(&mut models, "kept", &serde_json::json!({"name": "Kept"}));
    merge(&mut models, "gone", &serde_json::json!({"name": "Gone"}));
    merge(&mut models, "gone", &serde_json::json!({"hidden": true}));
    merge(&mut models, "two words", &serde_json::json!({}));
    merge(&mut models, "-flag", &serde_json::json!({}));
    assert_eq!(
        models.iter().map(|model| &model.id).collect::<Vec<_>>(),
        ["kept"]
    );
}

#[test]
fn only_an_empty_or_suggested_prompt_with_no_turn_is_typed_into() {
    for (screen, idle) in [
        (recorded!("idle.txt"), true),
        (recorded!("switched.txt"), true),
        (recorded!("suggestion.txt"), true),
        (recorded!("draft.txt"), false),
        (recorded!("busy.txt"), false),
        (recorded!("question.txt"), false),
        (recorded!("scrollback.txt"), false),
        (recorded!("menu-model.txt"), false),
    ] {
        assert_eq!(Screen::new(lines(screen)).idle(), idle, "{screen}");
    }
    let mut fake = Fake::new(recorded!("menu-model.txt"));
    fake.state = recorded!("draft.txt");
    let outcome = run(&mut fake, "beta", None, ("fixture-beta", None));
    assert_eq!(outcome.reason, Some("pane_busy"));
    assert!(fake.keys.is_empty() && fake.line.is_empty());
}

#[test]
fn a_switch_is_typed_as_one_line_and_applied_once_the_session_records_it() {
    for (typed, id, effort, line, reported) in [
        (
            recorded!("menu-model.txt"),
            "beta",
            None,
            "/model beta",
            "fixture-beta",
        ),
        (
            recorded!("menu-effort.txt"),
            "alpha",
            Some("xhigh"),
            "/model alpha xhigh",
            "fixture-alpha",
        ),
        (
            recorded!("menu-effort-active.txt"),
            "alpha",
            Some("low"),
            "/model alpha low",
            "fixture-alpha",
        ),
        // 44 columns: the prompt box grows a row and the description follows the level.
        (
            recorded!("narrow-menu-effort.txt"),
            "fixture-endpoint-reason",
            Some("low"),
            "/model fixture-endpoint-reason low",
            "fixture-endpoint-reason",
        ),
    ] {
        let mut fake = Fake::new(typed);
        let outcome = run(&mut fake, id, effort, (reported, effort));
        assert_eq!(
            (outcome.result, fake.line.as_str()),
            ("applied", line),
            "{:?}",
            outcome.reason
        );
        assert_eq!(fake.keys, [Key::Enter]);
        assert_eq!(
            outcome.observed,
            Some(Observed {
                model: id.to_owned(),
                effort: effort.map(str::to_owned)
            })
        );
    }
}

#[test]
fn enter_is_never_pressed_on_a_row_that_is_not_the_one_asked_for() {
    // `/model bet` highlights "Fixture Beta": pressing Enter there switched to Beta on 1.0.116.
    let mut fake = Fake::new(recorded!("menu-loose.txt"));
    let mut bet = Vec::new();
    merge(&mut bet, "bet", &serde_json::json!({"name": "Bet Short"}));
    let outcome = drive(&mut fake, &bet[0], None, || None).unwrap();
    assert_eq!(outcome.reason, Some("unknown_model"));
    assert_eq!(fake.keys, [Key::ClearLine]);
    assert!(!row_is("Grok 4 Fast", "Grok 4", Some("Quick")));
    assert!(row_is(
        "Grok 4 (current) Quick",
        "Grok 4",
        Some("Quick answers")
    ));
}

#[test]
fn a_switch_the_session_does_not_record_is_not_called_applied() {
    let mut fake = Fake::new(recorded!("menu-model.txt"));
    let outcome = run(&mut fake, "beta", None, ("fixture-alpha", Some("high")));
    assert_eq!(
        (outcome.result, outcome.reason),
        ("refused", Some("not_confirmed"))
    );
    assert_eq!(outcome.observed.unwrap().model, "fixture-alpha");
}

#[test]
fn a_line_that_never_shows_in_the_prompt_is_cleared_without_enter() {
    let mut fake = Fake::new(recorded!("idle.txt"));
    let outcome = run(&mut fake, "beta", None, ("fixture-beta", None));
    assert_eq!(outcome.reason, Some("dialog_closed"));
    assert_eq!(fake.keys, [Key::ClearLine]);
}

#[test]
fn the_session_record_names_the_model_and_effort_in_use() {
    let home = tempfile::tempdir().unwrap();
    for (content, expected) in [
        (recorded!("summary-fresh.json"), ("alpha", "high")),
        (recorded!("summary-switched.json"), ("fixture-alpha", "low")),
    ] {
        let path = home.path().join("summary.json");
        fs::write(&path, content).unwrap();
        let (model, effort) = grok_summary(&path).unwrap();
        assert_eq!((model.as_str(), effort.as_deref().unwrap()), expected);
        assert_eq!(
            listed(&recorded_catalog(), &model).unwrap().id,
            "alpha",
            "{model}"
        );
    }
}
