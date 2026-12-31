use super::*;

struct Item {
    name: &'static str,
    efforts: &'static [&'static str],
    default: &'static str,
    more: bool,
}
const ALL: &[&str] = &["low", "medium", "high", "xhigh", "max"];
const ITEMS: &[Item] = &[
    Item {
        name: "Opus 5.5",
        efforts: ALL,
        default: "medium",
        more: false,
    },
    Item {
        name: "Sonnet 5.5",
        efforts: ALL,
        default: "medium",
        more: false,
    },
    Item {
        name: "Haiku 5.5",
        efforts: ALL,
        default: "medium",
        more: false,
    },
    Item {
        name: "Sonnet 4.6",
        efforts: &["low", "medium", "high", "max"],
        default: "high",
        more: true,
    },
    Item {
        name: "Haiku 4.5",
        efforts: &[],
        default: "",
        more: true,
    },
];

fn models() -> Vec<Model> {
    ITEMS
        .iter()
        .map(|item| Model {
            id: format!(
                "claude-{}",
                item.name.to_lowercase().replace([' ', '.'], "-")
            ),
            name: item.name.to_owned(),
            description: None,
            section: Some(if item.more { "more" } else { "main" }),
            default_effort: Some(item.default.to_owned()).filter(|d| !d.is_empty()),
            efforts: item
                .efforts
                .iter()
                .map(|id| Effort {
                    id: (*id).to_owned(),
                    name: None,
                    description: None,
                })
                .collect(),
            ..Model::default()
        })
        .collect()
}

/// A pane that behaves like the Claude Code 2.1.326 screens recorded in `src/test/agentDialogs/claude-2.1.326-model.txt`
/// and in a live session: the highlight wraps, "More models" opens in place, Enter writes the default, `s` is session only.
struct Fake {
    current: usize,
    effort: String,
    highlight: usize,
    shown_effort: String,
    open: bool,
    expanded: bool,
    history: Vec<String>,
    keys: Vec<Key>,
    busy: bool,
    draft: &'static str,
    ignore_open: bool,
    /// What the agent claims it switched to, whatever was highlighted.
    claim: Option<usize>,
    default_written: bool,
    /// The dialog opens with this entry highlighted (it reopens where it was left).
    opens_on: Option<usize>,
}
impl Fake {
    fn new() -> Self {
        Self {
            current: 1,
            effort: "high".into(),
            highlight: 1,
            shown_effort: "high".into(),
            open: false,
            expanded: false,
            history: vec![],
            keys: vec![],
            busy: false,
            draft: "",
            ignore_open: false,
            claim: None,
            default_written: false,
            opens_on: None,
        }
    }
    /// Entries of the list: the main models, the "More models" row, then the overflow models when opened.
    fn entries(&self) -> Vec<Option<usize>> {
        let main = ITEMS
            .iter()
            .enumerate()
            .filter(|(_, item)| !item.more)
            .map(|(at, _)| Some(at));
        let more = ITEMS
            .iter()
            .enumerate()
            .filter(|(_, item)| item.more && self.expanded)
            .map(|(at, _)| Some(at));
        main.chain([None]).chain(more).collect()
    }
    fn land(&mut self) {
        if let Some(at) = self.entries()[self.highlight] {
            if !ITEMS[at].efforts.contains(&self.shown_effort.as_str()) {
                self.shown_effort = ITEMS[at].default.to_owned();
            }
        }
    }
    fn finish(&mut self, session_only: bool) {
        self.open = false;
        self.history.push("❯ /model".into());
        let Some(at) = self.entries()[self.highlight] else {
            return;
        };
        let shown = self.claim.unwrap_or(at);
        if !session_only {
            self.default_written = true;
        }
        if shown == self.current && self.shown_effort == self.effort {
            self.history
                .push(format!("  ⎿  Kept model as {}", ITEMS[shown].name));
            return;
        }
        self.current = shown;
        self.effort = self.shown_effort.clone();
        let with = if self.effort.is_empty() {
            String::new()
        } else {
            format!(" with {} effort", self.effort)
        };
        self.history.push(format!(
            "  ⎿  Set model to {} for this session only{with}",
            ITEMS[shown].name
        ));
    }
}
impl Pane for Fake {
    fn screen(&mut self) -> Result<Vec<String>> {
        let rule = "─".repeat(100);
        let mut screen = vec!["▐▛███▛█   Claude Code v2.1.326".to_owned()];
        if self.open {
            screen.extend([
                "   Select model".into(),
                "   Switch between Claude models.".into(),
            ]);
            let mut number = 0;
            for (at, entry) in self.entries().into_iter().enumerate() {
                let pointer = if at == self.highlight { "❯" } else { " " };
                match entry {
                    Some(item) => {
                        number += 1;
                        let tick = if item == self.current { " ✔" } else { "" };
                        screen.push(format!(
                            "   {pointer} {number}.  {}{tick}           Some description",
                            ITEMS[item].name
                        ));
                    }
                    None => screen.push(format!(
                        "   {pointer} {}   More models",
                        if self.expanded { "▾" } else { "▸" }
                    )),
                }
            }
            let on_more = self.entries()[self.highlight].is_none();
            if !self.shown_effort.is_empty() && !on_more {
                let word = if self.shown_effort == "xhigh" {
                    "xHigh".to_owned()
                } else {
                    self.shown_effort[..1].to_uppercase() + &self.shown_effort[1..]
                };
                screen.push(format!("   ● {word} effort ←/→ to adjust"));
            }
            screen.push(
                if on_more {
                    "   Enter to expand · Esc to cancel"
                } else {
                    "   Enter to set as default · s to use this session only · Esc to cancel"
                }
                .into(),
            );
            return Ok(screen);
        }
        screen.extend(self.history.clone());
        if self.busy {
            screen.push("✻ Thinking… (esc to interrupt)".into());
        }
        screen.extend([rule.clone(), format!("❯ {}", self.draft), rule]);
        screen.push(format!("                    ● {} · /effort", self.effort));
        Ok(screen)
    }
    fn key(&mut self, key: Key) -> Result<()> {
        self.keys.push(key);
        let count = self.entries().len();
        match (key, self.open) {
            (Key::OpenModel, false) if !self.ignore_open => self.history.push("pending".into()),
            (Key::Enter, false) if self.history.last().is_some_and(|line| line == "pending") => {
                self.history.pop();
                self.open = true;
                self.highlight = self.opens_on.unwrap_or(self.current);
                self.land();
                self.shown_effort = self.effort.clone();
            }
            (Key::Down, true) => {
                self.highlight = (self.highlight + 1) % count;
                self.land();
            }
            (Key::Right | Key::Left, true) => {
                if let Some(at) = self.entries()[self.highlight] {
                    let levels = ITEMS[at].efforts;
                    if let Some(now) = levels.iter().position(|level| *level == self.shown_effort) {
                        let next = if key == Key::Right {
                            (now + 1).min(levels.len() - 1)
                        } else {
                            now.saturating_sub(1)
                        };
                        self.shown_effort = levels[next].to_owned();
                    }
                }
            }
            (Key::Enter, true) if self.entries()[self.highlight].is_none() => {
                self.expanded = !self.expanded;
            }
            (Key::Enter, true) => self.finish(false),
            (Key::SessionOnly, true) => self.finish(true),
            (Key::Escape, true) => self.open = false,
            _ => {}
        }
        Ok(())
    }
}
fn pick<'a>(models: &'a [Model], name: &str) -> &'a Model {
    models.iter().find(|model| model.name == name).unwrap()
}
fn go(fake: &mut Fake, name: &str, effort: Option<&str>) -> Outcome {
    let models = models();
    drive(fake, &models, pick(&models, name), effort).unwrap()
}
fn used(fake: &Fake, key: Key) -> usize {
    fake.keys.iter().filter(|used| **used == key).count()
}

#[test]
fn a_main_model_and_effort_are_set_for_the_session_and_read_back() {
    let mut fake = Fake::new();
    let outcome = go(&mut fake, "Opus 5.5", Some("max"));
    assert_eq!((outcome.result, outcome.reason), ("applied", None));
    assert_eq!(
        outcome.observed,
        Some(Observed {
            model: "claude-opus-5-5".into(),
            effort: Some("max".into())
        })
    );
    assert_eq!((fake.current, fake.effort.as_str()), (0, "max"));
    // Enter opened the dialog once and nothing else pressed it: Enter inside the dialog writes the saved default.
    assert_eq!(
        (
            used(&fake, Key::OpenModel),
            used(&fake, Key::Enter),
            used(&fake, Key::SessionOnly)
        ),
        (1, 1, 1)
    );
    assert!(!fake.default_written);
}

#[test]
fn a_model_in_the_overflow_list_opens_it_in_place_and_stays_session_only() {
    let mut fake = Fake::new();
    let outcome = go(&mut fake, "Sonnet 4.6", Some("max"));
    assert_eq!(
        outcome.observed,
        Some(Observed {
            model: "claude-sonnet-4-6".into(),
            effort: Some("max".into())
        })
    );
    assert_eq!(used(&fake, Key::Enter), 2);
    assert!(!fake.default_written);
}

#[test]
fn a_model_without_efforts_is_set_and_reads_back_without_one() {
    let mut fake = Fake::new();
    let outcome = go(&mut fake, "Haiku 4.5", None);
    assert_eq!(outcome.result, "applied");
    assert_eq!(outcome.observed.unwrap().model, "claude-haiku-4-5");
}

#[test]
fn a_dialog_that_reopens_on_the_more_models_row_is_driven_the_same_way() {
    let mut fake = Fake {
        opens_on: Some(3),
        ..Fake::new()
    };
    let outcome = go(&mut fake, "Opus 5.5", Some("low"));
    assert_eq!(
        outcome.observed,
        Some(Observed {
            model: "claude-opus-5-5".into(),
            effort: Some("low".into())
        })
    );
    assert!(!fake.default_written);
}

#[test]
fn asking_for_what_is_already_set_reads_back_the_same_value() {
    let models = models();
    let mut fake = Fake::new();
    let outcome = drive(
        &mut fake,
        &models,
        pick(&models, "Sonnet 5.5"),
        Some("high"),
    )
    .unwrap();
    assert_eq!(
        outcome.observed,
        Some(Observed {
            model: "claude-sonnet-5-5".into(),
            effort: Some("high".into())
        })
    );
}

#[test]
fn a_running_turn_or_a_typed_draft_gets_no_key_at_all() {
    for (busy, draft) in [(true, ""), (false, "fix the build")] {
        let mut fake = Fake {
            busy,
            draft,
            ..Fake::new()
        };
        let outcome = go(&mut fake, "Opus 5.5", None);
        assert_eq!(
            (outcome.result, outcome.reason),
            ("refused", Some("pane_busy"))
        );
        assert!(fake.keys.is_empty());
    }
}

#[test]
fn a_dialog_that_never_opens_clears_the_typed_text_and_says_so() {
    let mut fake = Fake {
        ignore_open: true,
        ..Fake::new()
    };
    let outcome = go(&mut fake, "Opus 5.5", None);
    assert_eq!(outcome.reason, Some("dialog_closed"));
    assert_eq!(fake.keys.last(), Some(&Key::ClearLine));
}

#[test]
fn a_different_read_back_than_the_one_asked_for_is_not_reported_as_applied() {
    let mut fake = Fake {
        claim: Some(2),
        ..Fake::new()
    };
    let outcome = go(&mut fake, "Opus 5.5", None);
    assert_eq!(
        (outcome.result, outcome.reason),
        ("refused", Some("not_confirmed"))
    );
    assert_eq!(
        outcome.observed.map(|seen| seen.model),
        Some("claude-haiku-5-5".into())
    );
}

#[test]
fn a_model_the_dialog_does_not_show_leaves_the_dialog_without_choosing() {
    let models = models();
    let ghost = Model {
        id: "claude-ghost-1".into(),
        name: "Ghost 1".into(),
        description: None,
        section: Some("main"),
        default_effort: None,
        efforts: vec![],
        ..Model::default()
    };
    let mut fake = Fake::new();
    let outcome = drive(&mut fake, &models, &ghost, None).unwrap();
    assert_eq!(outcome.reason, Some("unknown_model"));
    assert!(!fake.open && !fake.default_written);
    assert_eq!(used(&fake, Key::SessionOnly), 0);
}

#[test]
fn the_idle_prompt_is_the_one_empty_prompt_box_and_a_fresh_session_placeholder() {
    let rule = "─".repeat(40);
    let screen = |prompt: &str| {
        vec![
            rule.clone(),
            format!("❯ {prompt}"),
            rule.clone(),
            "  status".to_owned(),
        ]
    };
    assert!(idle(&screen("")));
    assert!(idle(&screen("Try \"how do I log an error?\"")));
    assert!(!idle(&screen("half a sentence")));
    assert!(!idle(&[
        "Do you want to proceed?".to_owned(),
        "❯ 1. Yes".to_owned(),
        "  2. No".to_owned()
    ]));
}

/// The plumbing against a real tmux server: the fixed text is typed literally and the screen is read back.
#[test]
fn the_tmux_pane_types_the_fixed_text_and_reads_the_screen() {
    if Command::new("tmux").arg("-V").output().is_err() {
        return;
    }
    let label = format!("lazysh-models-{}", std::process::id());
    let tmux = |args: &[&str]| {
        Command::new("tmux")
            .args(["-L", &label])
            .args(args)
            .output()
            .unwrap()
    };
    assert!(tmux(&[
        "new-session",
        "-d",
        "-x",
        "80",
        "-y",
        "10",
        "-s",
        "t",
        "cat"
    ])
    .status
    .success());
    let pane = String::from_utf8(tmux(&["display-message", "-p", "-t", "t", "#{pane_id}"]).stdout)
        .unwrap();
    let mut pane = TmuxPane {
        label: Some(&label),
        pane: pane.trim(),
    };
    pane.key(Key::OpenModel).unwrap();
    pane.key(Key::SessionOnly).unwrap();
    let screen = wait(&mut pane, WAIT, |screen| {
        screen.iter().any(|line| line.starts_with("/models"))
    })
    .unwrap();
    tmux(&["kill-server"]);
    assert!(
        screen.is_some(),
        "the pane did not show /model followed by s"
    );
}

/// The screen recorded from a real Claude Code 2.1.326 (the client's dialog fixtures), not one drawn for this test.
#[test]
fn the_recorded_model_dialog_reads_as_rows_a_highlight_and_an_effort() {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../client/src/test/agentDialogs/claude-2.1.326-model.txt");
    let screen: Vec<String> = std::fs::read_to_string(path)
        .unwrap()
        .lines()
        .map(|line| line.trim_end().to_owned())
        .collect();
    assert!(dialog_open(&screen) && !idle(&screen));
    let dialog = parse_dialog(&screen).unwrap();
    let labels: Vec<&str> = dialog.rows.iter().map(|row| row.label.as_str()).collect();
    assert_eq!(
        labels,
        [
            "Default (recommended)",
            "Opus 5.5",
            "Fable 5.2",
            "Sonnet 5.5",
            "Haiku 5.5",
            "More models"
        ]
    );
    assert_eq!(
        dialog.highlighted().map(|row| row.label.as_str()),
        Some("Sonnet 5.5")
    );
    assert_eq!(dialog.rows.last().unwrap().more, Some(true));
    assert_eq!(dialog.effort.as_deref(), Some("high"));
}

/// A Zellij or Herdr id is not a tmux target: handed to `tmux send-keys -t` it could type into an unrelated tmux pane.
#[test]
fn only_a_tmux_pane_id_is_a_tmux_target() {
    let target = |pane: &str, server: Option<&str>| Target {
        pane_id: Some(pane.to_owned()),
        server: server.map(str::to_owned),
        session_id: None,
    };
    assert!(tmux_pane(&target("%7", None)).is_some());
    assert!(tmux_pane(&target("%7", Some("tmux:work"))).is_some());
    assert!(tmux_pane(&target("zellij:work:3", None)).is_none());
    assert!(tmux_pane(&target("herdr:work:w1:p1", None)).is_none());
}

/// Claude Code 2.1.354 as recorded from the real binary (signed in nowhere, against a local stand-in model): each key the
/// screen answers to shows the next screen. Typing `/model` shows nothing new until Enter.
struct Recorded {
    screen: String,
    next: std::collections::VecDeque<(Key, String)>,
}
impl Pane for Recorded {
    fn screen(&mut self) -> Result<Vec<String>> {
        Ok(self.screen.lines().map(str::to_owned).collect())
    }
    fn key(&mut self, key: Key) -> Result<()> {
        if key == Key::OpenModel {
            return Ok(());
        }
        let (expected, screen) = self.next.pop_front().expect("one key too many");
        assert_eq!(key, expected);
        self.screen = screen;
        Ok(())
    }
}
macro_rules! recorded {
    ($name:literal) => {
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests/fixtures/claude-2.1.354-model-switch/",
            $name,
            ".txt"
        ))
    };
}
fn switch_on_recording(
    next: Vec<(Key, String)>,
    name: &str,
    effort: Option<&str>,
) -> (String, Option<String>) {
    let models: Vec<Model> = ["Opus 5.6", "Sonnet 5.6"]
        .into_iter()
        .map(|name| Model {
            id: name.to_owned(),
            name: name.to_owned(),
            section: Some("main"),
            efforts: ["low", "medium", "high"]
                .map(|id| Effort {
                    id: id.to_owned(),
                    name: None,
                    description: None,
                })
                .into(),
            ..Model::default()
        })
        .collect();
    let mut pane = Recorded {
        screen: recorded!("narrow-answered").to_owned(),
        next: next.into(),
    };
    let outcome = drive(&mut pane, &models, pick(&models, name), effort).unwrap();
    assert_eq!((outcome.result, outcome.reason), ("applied", None));
    assert!(pane.next.is_empty(), "stopped early");
    let observed = outcome.observed.unwrap();
    (observed.model, observed.effort)
}

#[test]
fn a_cached_conversation_is_asked_to_switch_model_and_the_switch_is_confirmed() {
    // The recorded dialog with the highlight on another row, as Down leaves it.
    let dialog = |row: &str| {
        recorded!("dialog")
            .replace("❯ 4.", "  4.")
            .replace(&format!("  {row}."), &format!("❯ {row}."))
    };
    // The question is drawn under the answer to the switch before it, which must not be taken for this one's.
    let earlier: Vec<&str> = recorded!("answered").lines().take(3).collect();
    let asked = format!("{}\n{}", earlier.join("\n"), recorded!("switch-asked"));
    let observed = switch_on_recording(
        vec![
            (Key::Enter, dialog("4")),
            (Key::Down, dialog("5")),
            (Key::Down, dialog("1")),
            (Key::Down, dialog("2")),
            (Key::SessionOnly, asked),
            (Key::Enter, recorded!("answered").to_owned()),
        ],
        "Opus 5.6",
        None,
    );
    assert_eq!(observed, ("Opus 5.6".into(), None));
}

#[test]
fn a_phone_wide_pane_wraps_the_effort_line_and_the_answer_and_both_are_read() {
    let medium = recorded!("narrow-dialog");
    let high = medium.replace(
        "◐ Medium effort (default) ←/→ to\n  adjust",
        "● High effort ←/→ to adjust",
    );
    assert_ne!(high, medium);
    let observed = switch_on_recording(
        vec![
            (Key::Enter, medium.to_owned()),
            (Key::Right, high),
            (Key::SessionOnly, recorded!("narrow-answered").to_owned()),
        ],
        "Sonnet 5.6",
        Some("high"),
    );
    assert_eq!(observed, ("Sonnet 5.6".into(), Some("high".into())));
}
