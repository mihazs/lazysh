//! A session's name: one bounded line the companion keeps beside its report, so two sessions of one folder
//! can be told apart. It comes from the first prompt a hook reports, or from a title an agent reports itself.
//! No model is involved, and only this line is kept: the rest of a prompt is still discarded.
use crate::Event;
use rusqlite::{params, Transaction};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Characters a title keeps, the ellipsis included.
pub(crate) const MAX: usize = 80;

// Additive like `session_waiting`: a companion that predates it never reads or writes this table.
pub(crate) const SCHEMA: &str = "CREATE TABLE IF NOT EXISTS session_title (
    agent TEXT NOT NULL, session_id TEXT NOT NULL, title TEXT NOT NULL, source TEXT NOT NULL,
    PRIMARY KEY (agent,session_id));";

/// A title and whether the agent named it itself (`vendor`) or it was cut from the first prompt.
/// Only the text is serialized: a snapshot never says which source chose it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(from = "String", into = "String")]
pub struct Title {
    text: String,
    vendor: bool,
}

impl Title {
    /// The title of a prompt, if the prompt says anything.
    pub fn prompt(text: &str) -> Option<Self> {
        clean(text).map(|text| Self {
            text,
            vendor: false,
        })
    }
    /// A title the agent reports for its own session.
    pub fn vendor(text: &str) -> Option<Self> {
        clean(text).map(|text| Self { text, vendor: true })
    }
    pub fn as_str(&self) -> &str {
        &self.text
    }
    /// Whether the agent named its session itself; serialization drops it, so a kept report carries it beside the title.
    pub(crate) fn is_vendor(&self) -> bool {
        self.vendor
    }
    pub(crate) fn with_source(mut self, vendor: bool) -> Self {
        self.vendor = vendor;
        self
    }
}

/// What a deserialized title is: an agent reporting its own, which the generic event cleans again.
impl From<String> for Title {
    fn from(text: String) -> Self {
        Self { text, vendor: true }
    }
}

impl From<Title> for String {
    fn from(title: Title) -> Self {
        title.text
    }
}

/// Markup the agent harness injects as a prompt (background task notices, messages from other sessions, system reminders,
/// slash-command echoes). It says nothing about what the session is for, so it never names one.
const HARNESS_TAGS: [&str; 11] = [
    "task-notification",
    "cross-session-message",
    "system-reminder",
    "command-name",
    "command-message",
    "command-args",
    "local-command-stdout",
    "local-command-stderr",
    "local-command-caveat",
    "user-prompt-submit-hook",
    "bash-input",
];

fn is_harness_markup(line: &str) -> bool {
    line.strip_prefix('<').is_some_and(|rest| {
        HARNESS_TAGS.iter().any(|tag| {
            rest.strip_prefix(tag)
                .is_some_and(|after| after.starts_with(['>', ' ', '/']))
        })
    })
}

/// One line: whitespace collapsed, control characters dropped, at most `MAX` characters. A bare slash
/// command (`/clear`) and a message the harness injected say nothing about the session, so they yield no title.
fn clean(text: &str) -> Option<String> {
    let masked: String = text
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let line = masked.split_whitespace().collect::<Vec<_>>().join(" ");
    if line.is_empty() || (line.starts_with('/') && !line.contains(' ')) || is_harness_markup(&line)
    {
        return None;
    }
    // shortcut: the cut is on a character, not a grapheme cluster; revisit if a combined emoji is cut visibly.
    Some(if line.chars().count() > MAX {
        line.chars().take(MAX - 1).chain(['…']).collect()
    } else {
        line
    })
}

/// The title of the prompt a hook payload carries in its `prompt` field.
pub(crate) fn from_payload(payload: &Value) -> Option<Title> {
    payload.get("prompt")?.as_str().and_then(Title::prompt)
}

/// A prompt title never replaces one already chosen; the agent's own title replaces a prompt title or an earlier own title.
pub(crate) fn write(
    transaction: &Transaction<'_>,
    event: &Event,
    title: &Title,
) -> rusqlite::Result<()> {
    transaction
        .execute(
            "INSERT INTO session_title VALUES (?1,?2,?3,?4)
            ON CONFLICT(agent,session_id) DO UPDATE SET title=excluded.title,source=excluded.source
            WHERE excluded.source='vendor' OR session_title.title LIKE '<%'",
            params![
                event.agent,
                event.session_id,
                title.text,
                if title.vendor { "vendor" } else { "prompt" }
            ],
        )
        .map(drop)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_title_is_one_bounded_line_without_control_characters() {
        let prompt = |text: &str| Title::prompt(text).map(|title| title.text);
        assert_eq!(
            prompt("  Fix the\n\tlogin \u{1b}bug\u{7}  ").as_deref(),
            Some("Fix the login bug")
        );
        for empty in ["", "   \n\t", "\u{1b}\u{7}", "/clear", "/compact"] {
            assert_eq!(prompt(empty), None, "{empty:?}");
        }
        assert_eq!(
            prompt("/review pull 12").as_deref(),
            Some("/review pull 12")
        );
        for long in ["x".repeat(500), "é".repeat(500), "語 ".repeat(500)] {
            let title = prompt(&long).unwrap();
            assert_eq!(title.chars().count(), MAX, "{title}");
            assert!(title.ends_with('…') && !title.chars().any(char::is_control));
        }
        let exact = "y".repeat(MAX);
        assert_eq!(prompt(&exact), Some(exact));
    }

    #[test]
    fn a_message_the_harness_injected_never_names_a_session() {
        let prompt = |text: &str| Title::prompt(text).map(|title| title.text);
        for injected in [
            "<task-notification>\n<task-id>b5pu6xs4s</task-id>\n<summary>done</summary>",
            "<cross-session-message from=\"uds:/run/user/1000/cc-socks/1.sock\" from-name=\"x\">hi",
            "<system-reminder>\nNote</system-reminder>",
            "<command-name>/model</command-name>",
            "  <local-command-stdout>ok</local-command-stdout>",
        ] {
            assert_eq!(prompt(injected), None, "{injected:?}");
        }
        // A user's own prompt that merely starts with markup is still a prompt.
        assert_eq!(
            prompt("<div> does not center").as_deref(),
            Some("<div> does not center")
        );
        assert_eq!(
            prompt("<task-notificationx> is not a tag we skip").as_deref(),
            Some("<task-notificationx> is not a tag we skip")
        );
    }

    #[test]
    fn a_real_prompt_replaces_a_stored_title_that_is_markup() {
        let connection = rusqlite::Connection::open_in_memory().unwrap();
        connection.execute_batch(SCHEMA).unwrap();
        connection
            .execute("INSERT INTO session_title VALUES ('a','s','<task-notification> <task-id>x','prompt')", [])
            .unwrap();
        let event = Event {
            request_id: None,
            session_id: "s".into(),
            agent: "a".into(),
            project: "/fixture".into(),
            state: crate::SessionState::Working,
            summary: "Synthetic".into(),
            pane_id: None,
            pane_server: None,
            pane_server_instance: None,
            pane_tty: None,
            waiting: None,
            title: None,
            model: None,
            process: None,
            child_id: None,
        };
        let transaction = connection.unchecked_transaction().unwrap();
        write(
            &transaction,
            &event,
            &Title::prompt("Fix the login bug").unwrap(),
        )
        .unwrap();
        write(
            &transaction,
            &event,
            &Title::prompt("A later prompt").unwrap(),
        )
        .unwrap();
        transaction.commit().unwrap();
        let stored: String = connection
            .query_row("SELECT title FROM session_title", [], |row| row.get(0))
            .unwrap();
        assert_eq!(stored, "Fix the login bug");
    }
}
