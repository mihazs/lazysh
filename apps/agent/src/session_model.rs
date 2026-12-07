//! The model an agent's hook reports for a session (#3928): one bounded identifier kept beside the report, so the Agent view
//! can name the model of an agent that has no conversation reader. Only the newest value is kept; effort is never derived from it.
use crate::Event;
use rusqlite::{params, Transaction};
use serde_json::Value;

const MAX: usize = 64;

// Additive like `session_title`: a companion that predates it never reads or writes this table.
pub(crate) const SCHEMA: &str = "CREATE TABLE IF NOT EXISTS session_model (
    agent TEXT NOT NULL, session_id TEXT NOT NULL, model TEXT NOT NULL,
    PRIMARY KEY (agent,session_id));";

/// A model identifier such as `gemini-3.6-flash-medium`: printable, bounded, and without anything a label cannot hold.
pub(crate) fn valid(text: &str) -> bool {
    !text.is_empty()
        && text.len() <= MAX
        && text
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "-_.:/ ".contains(c))
}

/// The `modelName` of a hook payload; one that is not an identifier is dropped, never a reason to refuse the report.
pub(crate) fn from_payload(payload: &Value) -> Option<Box<str>> {
    payload
        .get("modelName")?
        .as_str()
        .filter(|name| valid(name))
        .map(Box::from)
}

pub(crate) fn write(
    transaction: &Transaction<'_>,
    event: &Event,
    model: &str,
) -> rusqlite::Result<()> {
    transaction
        .execute(
            "INSERT INTO session_model VALUES (?1,?2,?3)
            ON CONFLICT(agent,session_id) DO UPDATE SET model=excluded.model",
            params![event.agent, event.session_id, model],
        )
        .map(drop)
}
