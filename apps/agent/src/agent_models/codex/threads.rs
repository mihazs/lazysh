//! Codex's own switch between the threads of a session (#4157): `/subagents` opens "Subagents", a list with one row per thread
//! (`Main [default]` and each sub-agent by its path) that names the thread's id; Down and Up move the highlight, Enter makes that
//! thread the one the terminal shows (observed on 0.174.0: the prompt then reads "Viewing sub-agent - direct input is disabled").
//! `/agent` is not this: it opens the agent command center. The thread is picked by the id the list prints, never by its position or
//! its name, and the switch is only said to have happened after the list is opened again and marks that thread `(current)`.
use super::*;
use serde::Serialize;

const POPUP: &str = "switch between this session's subagents";
const VIEWING: &str = "Viewing sub-agent";
const TITLE: &str = "Subagents";
const FOOTER: &str = "enter select";

/// The answer of `open-codex-thread`: `opened` once the list read back shows the thread as the current one, else `refused` with a
/// fixed reason (`no_input_path`, `unsupported_version`, `pane_busy`, `dialog_closed`, `unknown_thread`, `not_confirmed`).
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadOutcome {
    pub schema_version: u8,
    pub result: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<&'static str>,
}
impl ThreadOutcome {
    fn opened() -> Self {
        Self {
            schema_version: 1,
            result: "opened",
            reason: None,
        }
    }
    fn refused(reason: &'static str) -> Self {
        Self {
            schema_version: 1,
            result: "refused",
            reason: Some(reason),
        }
    }
}

/// One row of the list: the thread id it prints, whether the highlight is on it and whether it is the thread being shown.
#[derive(Debug, Eq, PartialEq)]
struct Thread {
    id: String,
    highlighted: bool,
    current: bool,
}

/// The open list, read off the screen: none until its title and its footer are both there (mid-redraw, or no list). Only the last
/// "Subagents" title counts, as the history above it can hold a line of the same words.
fn list(screen: &[String]) -> Option<Vec<Thread>> {
    let start = screen.iter().rposition(|line| line.trim() == TITLE)?;
    let mut rows = Vec::new();
    for line in &screen[start + 1..] {
        let trimmed = line.trim_start();
        if trimmed.starts_with(FOOTER) {
            return Some(rows);
        }
        let (highlighted, body) = trimmed
            .strip_prefix('›')
            .map_or((false, trimmed), |rest| (true, rest.trim_start()));
        let Some((number, rest)) = body.split_once(". ") else {
            continue;
        };
        if number.is_empty() || !number.bytes().all(|byte| byte.is_ascii_digit()) {
            continue;
        }
        let Some(id) = rest
            .split_whitespace()
            .last()
            .filter(|id| lazysh_common::valid_thread_id(id))
        else {
            continue;
        };
        rows.push(Thread {
            id: id.to_owned(),
            highlighted,
            current: rest.contains("(current)"),
        });
    }
    None
}

/// The prompt box at rest for this driver: empty, or the placeholder, or the line a sub-agent view shows in place of one. A draft,
/// an approval, a question and any dialog fail it. A turn that is running does not: the list is a view, not a prompt.
fn at_prompt(screen: &[String]) -> bool {
    list(screen).is_none()
        && dialog(screen).is_none()
        && typed(screen)
            .is_some_and(|text| text.is_empty() || text == PLACEHOLDER || text.starts_with(VIEWING))
}

/// Closes the list with Escape, only while it is open: at the prompt Escape would arm "edit previous message".
fn close<P: Pane>(pane: &mut P) -> Result<()> {
    let mut screen = pane.screen()?;
    for _ in 0..2 {
        if list(&screen).is_none() {
            break;
        }
        screen = press(pane, Key::Escape, screen)?;
    }
    Ok(())
}

/// Opens the list the way a person does: `/subagents`, then Enter once the slash menu has offered it (Enter right behind the typed
/// characters is taken for part of a paste and does not submit).
fn open_list<P: Pane>(pane: &mut P) -> Result<Option<Vec<String>>> {
    pane.key(Key::OpenSubagents)?;
    let offered = wait(pane, WAIT, |screen| {
        screen.iter().any(|line| line.contains(POPUP))
    })?;
    if offered.is_none() {
        pane.key(Key::ClearLine)?;
        return Ok(None);
    }
    sleep(SETTLE);
    pane.key(Key::Enter)?;
    wait(pane, WAIT, |screen| list(screen).is_some())
}

/// Shows the sub-agent `thread` in the pane's Codex, and says so only after reading the list again.
pub(super) fn open<P: Pane>(pane: &mut P, thread: &str) -> Result<ThreadOutcome> {
    if !at_prompt(&pane.screen()?) {
        return Ok(ThreadOutcome::refused("pane_busy"));
    }
    let Some(mut screen) = open_list(pane)? else {
        return Ok(ThreadOutcome::refused("dialog_closed"));
    };
    for _ in 0..MAX_STEPS {
        let Some(rows) = list(&screen) else {
            return Ok(ThreadOutcome::refused("dialog_closed"));
        };
        let (Some(at), Some(want)) = (
            rows.iter().position(|row| row.highlighted),
            rows.iter().position(|row| row.id == thread),
        ) else {
            close(pane)?;
            return Ok(ThreadOutcome::refused(
                if rows.iter().any(|row| row.id == thread) {
                    "dialog_closed"
                } else {
                    "unknown_thread"
                },
            ));
        };
        if at == want {
            break;
        }
        let next = press(
            pane,
            if want > at { Key::Down } else { Key::Up },
            screen.clone(),
        )?;
        // A key that moved nothing leaves the list where it was, and the driver would repeat it forever.
        if next == screen {
            close(pane)?;
            return Ok(ThreadOutcome::refused("not_confirmed"));
        }
        screen = next;
    }
    let landed = list(&screen)
        .and_then(|rows| rows.into_iter().find(|row| row.highlighted))
        .is_some_and(|row| row.id == thread);
    if !landed {
        close(pane)?;
        return Ok(ThreadOutcome::refused("not_confirmed"));
    }
    pane.key(Key::Enter)?;
    let closed = wait(pane, WAIT, |screen| list(screen).is_none())?;
    if closed.is_none() {
        close(pane)?;
        return Ok(ThreadOutcome::refused("not_confirmed"));
    }
    // The list read again must name the thread as the one shown.
    let Some(screen) = open_list(pane)? else {
        return Ok(ThreadOutcome::refused("not_confirmed"));
    };
    let shown =
        list(&screen).is_some_and(|rows| rows.iter().any(|row| row.current && row.id == thread));
    close(pane)?;
    Ok(if shown {
        ThreadOutcome::opened()
    } else {
        ThreadOutcome::refused("not_confirmed")
    })
}

/// `open` on the pane a hook report names, in tmux, Zellij or Herdr.
pub(crate) fn open_thread(target: &Target, thread: &str) -> Result<ThreadOutcome> {
    if !lazysh_common::valid_thread_id(thread) {
        return Err(Error::InvalidArgument);
    }
    let Some(root) = config_dir("CODEX_HOME", ".codex") else {
        return Err(Error::InvalidArgument);
    };
    let known = target
        .session_id
        .as_deref()
        .and_then(|id| running_version(&root, id))
        .and_then(|version| version_of(&version));
    if known.is_some_and(|(major, minor, _)| (major, minor) != (0, 174)) {
        return Ok(ThreadOutcome::refused("unsupported_version"));
    }
    match super::super::multiplexers::open(target)? {
        Some(mut pane) => open(&mut pane, thread),
        None => Ok(ThreadOutcome::refused("no_input_path")),
    }
}

#[cfg(test)]
mod tests;
