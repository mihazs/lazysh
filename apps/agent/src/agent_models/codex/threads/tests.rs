use super::*;
use std::fs;

const MAIN: &str = "00000000-0000-4000-8000-000000000001";
const ALPHA: &str = "00000000-0000-4000-8000-000000000002";
const BETA: &str = "00000000-0000-4000-8000-000000000003";

/// A screen recorded from Codex 0.174.0, read from the Agent view's dialog registry so each is kept once.
fn recorded(name: &str) -> Vec<String> {
    let file = format!("../client/src/test/agentDialogs/codex-0.174.0-subagents{name}.txt");
    fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join(file))
        .unwrap()
        .lines()
        .map(str::to_owned)
        .collect()
}
/// The recorded list as it reads once the first sub-agent is the one shown: the mark and the highlight move to its row.
fn viewing_alpha() -> Vec<String> {
    recorded("")
        .into_iter()
        .map(|line| {
            if line.contains("Main [default]") {
                line.replace("› ", "  ").replace(" (current)", "")
            } else if line.contains("/root/alpha_check") {
                line.replacen("  ", "› ", 1)
                    .replace("alpha_check ", "alpha_check (current)")
            } else {
                line
            }
        })
        .collect()
}
fn row(id: &str, highlighted: bool, current: bool) -> Thread {
    Thread {
        id: id.to_owned(),
        highlighted,
        current,
    }
}

#[test]
fn the_recorded_lists_name_each_thread_by_its_id_with_the_highlight_and_the_one_shown() {
    assert_eq!(
        list(&recorded("")).unwrap(),
        [
            row(MAIN, true, true),
            row(ALPHA, false, false),
            row(BETA, false, false)
        ]
    );
    assert_eq!(
        list(&viewing_alpha()).unwrap(),
        [
            row(MAIN, false, false),
            row(ALPHA, true, true),
            row(BETA, false, false)
        ]
    );
    // The sub-agent's own view is a prompt this driver can type into; the open list is not.
    let viewing = recorded("-viewing");
    assert!(list(&viewing).is_none() && at_prompt(&viewing));
    assert!(!at_prompt(&recorded("")));
}

#[derive(PartialEq)]
enum Shown {
    Prompt,
    Popup,
    List,
}
/// A pane that draws the 0.174.0 screens recorded in `tests/fixtures/codex-0.174.0-subagents-*.txt`: `/subagents` is offered by the
/// slash menu and opened by Enter, Down and Up move the highlight (not past either end), Enter shows the highlighted thread.
struct Fake {
    shown: Shown,
    threads: Vec<(&'static str, &'static str)>,
    current: usize,
    highlight: usize,
    draft: &'static str,
    busy: bool,
    keys: Vec<Key>,
    /// Enter closes the list but keeps the thread that was shown.
    stuck: bool,
    /// The slash menu never offers the command.
    silent: bool,
}
impl Fake {
    fn new() -> Self {
        Self {
            shown: Shown::Prompt,
            threads: vec![
                (MAIN, "Main [default]"),
                (ALPHA, "/root/alpha_check"),
                (BETA, "/root/beta_check"),
            ],
            current: 0,
            highlight: 0,
            draft: "",
            busy: false,
            keys: vec![],
            stuck: false,
            silent: false,
        }
    }
    fn rule() -> String {
        "─".repeat(100)
    }
}
impl Pane for Fake {
    fn screen(&mut self) -> Result<Vec<String>> {
        let mut rows = vec!["  >_ OpenAI Codex (v0.174.0)".to_owned()];
        if self.busy {
            rows.push("• Working (6s • esc to interrupt)".to_owned());
        }
        match self.shown {
            Shown::List => {
                rows.extend([
                    "  Subagents".to_owned(),
                    "  Select an agent to watch. alt+← previous, alt+→ next.".to_owned(),
                ]);
                for (at, (id, name)) in self.threads.iter().enumerate() {
                    let pointer = if at == self.highlight { '›' } else { ' ' };
                    let current = if at == self.current { " (current)" } else { "" };
                    rows.push(format!("{pointer} {}. • {name}{current}  {id}", at + 1));
                }
                rows.push("  enter select · esc back".to_owned());
            }
            _ => {
                let typed = match (self.shown == Shown::Popup, self.current, self.draft) {
                    (true, ..) => "/subagents".to_owned(),
                    (_, 0, "") => PLACEHOLDER.to_owned(),
                    (_, _, "") => "Viewing sub-agent — direct input is disabled".to_owned(),
                    (_, _, draft) => draft.to_owned(),
                };
                rows.extend([Self::rule(), format!("› {typed}"), Self::rule()]);
                if self.shown == Shown::Popup && !self.silent {
                    rows.push(format!("  /subagents  {POPUP}"));
                }
            }
        }
        Ok(rows)
    }
    fn key(&mut self, key: Key) -> Result<()> {
        self.keys.push(key);
        let last = self.threads.len() - 1;
        match (&self.shown, key) {
            (Shown::Prompt, Key::OpenSubagents) => self.shown = Shown::Popup,
            (Shown::Popup, Key::Enter) => {
                self.shown = Shown::List;
                self.highlight = self.current;
            }
            (Shown::Popup, Key::ClearLine) => self.shown = Shown::Prompt,
            (Shown::List, Key::Down) => self.highlight = (self.highlight + 1).min(last),
            (Shown::List, Key::Up) => self.highlight = self.highlight.saturating_sub(1),
            (Shown::List, Key::Enter) => {
                if !self.stuck {
                    self.current = self.highlight;
                }
                self.shown = Shown::Prompt;
            }
            (Shown::List, Key::Escape) => self.shown = Shown::Prompt,
            _ => {}
        }
        Ok(())
    }
}

#[test]
fn a_sub_agent_is_reached_by_its_id_and_confirmed_by_reading_the_list_again() {
    let mut pane = Fake::new();
    let outcome = open(&mut pane, BETA).unwrap();
    assert_eq!(outcome.result, "opened");
    assert_eq!(pane.current, 2);
    // The closed key set, in order: open, Enter, two Downs, Enter, open and Enter again to read back, and Escape on the list.
    assert_eq!(
        pane.keys,
        [
            Key::OpenSubagents,
            Key::Enter,
            Key::Down,
            Key::Down,
            Key::Enter,
            Key::OpenSubagents,
            Key::Enter,
            Key::Escape
        ]
    );
    assert!(pane.shown == Shown::Prompt);
}

#[test]
fn moving_from_one_sub_agent_to_an_earlier_one_goes_up_and_a_running_turn_does_not_stop_it() {
    let mut pane = Fake::new();
    (pane.current, pane.busy) = (2, true);
    assert_eq!(open(&mut pane, ALPHA).unwrap().result, "opened");
    assert_eq!(pane.current, 1);
    assert_eq!(pane.keys[2], Key::Up);
    assert_eq!(pane.keys.iter().filter(|key| **key == Key::Down).count(), 0);
}

#[test]
fn a_thread_the_list_does_not_name_is_refused_and_the_list_is_closed_without_choosing() {
    let mut pane = Fake::new();
    let outcome = open(&mut pane, "00000000-0000-4000-8000-0000000000ff").unwrap();
    assert_eq!(
        (outcome.result, outcome.reason),
        ("refused", Some("unknown_thread"))
    );
    assert_eq!(pane.current, 0);
    assert_eq!(pane.keys, [Key::OpenSubagents, Key::Enter, Key::Escape]);
}

#[test]
fn nothing_is_typed_over_a_draft_an_open_list_or_a_dialog() {
    for setup in [
        (|pane: &mut Fake| pane.draft = "half a sentence") as fn(&mut Fake),
        |pane| pane.shown = Shown::List,
    ] {
        let mut pane = Fake::new();
        setup(&mut pane);
        let outcome = open(&mut pane, ALPHA).unwrap();
        assert_eq!(
            (outcome.result, outcome.reason),
            ("refused", Some("pane_busy"))
        );
        assert!(pane.keys.is_empty());
    }
}

#[test]
fn a_menu_that_never_offers_the_command_is_cleared_and_nothing_else_is_pressed() {
    let mut pane = Fake::new();
    pane.silent = true;
    let outcome = open(&mut pane, ALPHA).unwrap();
    assert_eq!(outcome.reason, Some("dialog_closed"));
    assert_eq!(pane.keys, [Key::OpenSubagents, Key::ClearLine]);
}

#[test]
fn a_switch_the_list_does_not_confirm_is_not_reported_as_opened() {
    let mut pane = Fake::new();
    pane.stuck = true;
    let outcome = open(&mut pane, ALPHA).unwrap();
    assert_eq!(
        (outcome.result, outcome.reason),
        ("refused", Some("not_confirmed"))
    );
}

#[test]
fn a_pane_without_an_input_path_or_a_version_nobody_measured_is_refused_before_any_key() {
    let target = Target::new(None, None, None).unwrap();
    let outcome = open_thread(&target, ALPHA).unwrap();
    assert_eq!(outcome.reason, Some("no_input_path"));
    // A thread is an id the list prints, never text the caller makes up.
    assert!(open_thread(&target, "/root/alpha_check; id").is_err());
}
