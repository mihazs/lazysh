//! Agent input for a Zellij session.
//!
//! Zellij can write to one named pane (`--pane-id terminal_N`) whatever is focused, so the pane of the followed agent takes
//! the message through Zellij's own `action` commands. There is no guard on the host: this side re-reads the pane list and
//! sends only to a live terminal pane of that session whose foreground process is the agent, then types the text and
//! presses Enter as two separate calls. The check and the write are different host calls, so a pane replaced between them
//! is the one window left open, as for stock Herdr. A failure of the first write proves nothing was typed; a failure after
//! it is reported as unconfirmed. So is a write after which the pane is no longer listed live: Zellij takes `--pane-id` of
//! a pane that went with exit 0 and writes nowhere.
//!
//! A draft insert (`Input::Insert`) is the exception: it is one host call, a shell script that re-reads the pane list, checks the
//! pane with `awk` and only then pastes the text as a bracketed paste with no Enter, so the pane check and the write run
//! back to back on the host and a pane that is gone, held or no longer the agent when listed receives nothing. Zellij numbers
//! panes up in a session and takes `--pane-id` of a pane that went without an error, writing nowhere, so the script lists the
//! panes again after the paste, for one that went in between: a pane listed then is the one that was written to. Both agents
//! this target admits turn bracketed paste on, which keeps a draft's newlines text.
//!
//! A dialog answer is the keys a person presses (an option's digit, Up, Down, Enter) sent with Zellij's own `send-keys`, which
//! encodes an arrow for the cursor-key mode of that pane, or one typed line and its Enter. `zellij_agent_screen` reads the
//! pane's own viewport (`dump-screen`) so the Agent view can show the dialog that is open and read the highlight back between
//! keys; it grants nothing.
//!
//! A key of Codex's asynchronous question stack means something else on any other screen, so the pane is read right before it
//! and nothing is sent unless it still shows the rows the card was read from, once. Its "Other" answer also needs the caret
//! Zellij lists for the pane and the faint style, which alone tell the empty row from the typed word.
use crate::agent_screen::HostScreen;
use crate::herdr_stock_input::{
    agent_input_command, agent_screen_command, run_agent_input, status_card,
};
use crate::ssh::{self, quote, Result, Session, SshError};
use crate::{
    app_lock::AccessLease,
    tmux_jump::chat::{
        gemini_clear, shows_once, AsyncOtherEditor, EditorCursor, Input, OtherEditKey, RewindKey,
        SEND_MAX,
    },
};
use lazysh_common::codex_async_question::{
    async_editor_text_fits, async_editor_text_requires_proof,
};

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Target {
    zellij_session: String,
    /// The terminal pane number, as Zellij exports it to the pane's processes in `ZELLIJ_PANE_ID`.
    pane: u32,
    /// The agent the pane must be running: a prompt typed at a shell would run as a command.
    agent: String,
}
impl Target {
    pub(crate) fn valid(&self) -> bool {
        crate::multiplexer::validate_text(&self.zellij_session, 200, "").is_ok()
            && !self.zellij_session.starts_with('-')
            && matches!(self.agent.as_str(), "claude" | "codex" | "gemini")
    }
    fn action(&self, verb: &str) -> String {
        format!(
            "zellij --session={} action {verb}",
            quote(&self.zellij_session)
        )
    }
    fn pane_arg(&self) -> String {
        format!("--pane-id terminal_{}", self.pane)
    }
}

fn invalid() -> SshError {
    SshError::new(
        "zellij_chat_invalid",
        "Unsupported Zellij terminal input or target",
    )
}
fn stale(message: impl ToString) -> SshError {
    SshError::new("zellij_chat_stale", message)
}
fn gone() -> SshError {
    stale("The Zellij session of this agent is gone")
}
/// A write Zellij took prints nothing. 0.45.1 to 0.46.2 exit 0 without writing when the named session is gone and two or
/// more others run, and print those instead.
fn took(printed: &[u8]) -> bool {
    printed.iter().all(u8::is_ascii_whitespace)
}
fn unconfirmed() -> SshError {
    SshError::new(
        "zellij_chat_uncertain",
        "Zellij delivery could not be confirmed; it was not resent",
    )
}

/// The host call that lists the session's panes as JSON.
fn list_command(target: &Target) -> String {
    target.action("list-panes --json --command")
}
/// Whether a foreground command line is the agent: its program or the script it runs (`node …/codex.js`) is named for it.
/// shortcut: only the first two words are read and a file of that name opened in another program passes; upgrade when a
/// host reports the process id of a pane.
fn runs_agent(command: &str, agent: &str) -> bool {
    command.split_whitespace().take(2).any(|word| {
        word.split('/').any(|part| {
            let part = part
                .strip_suffix(".js")
                .or(part.strip_suffix(".mjs"))
                .unwrap_or(part);
            part == agent || (agent == "claude" && part == "claude-code")
        })
    })
}
/// The rows an input for Codex's asynchronous question stack was chosen from, its Enter included.
fn async_seen(input: &Input) -> Option<&[String]> {
    match input {
        Input::OpenAsyncQuestion { seen }
        | Input::TypeAsyncQuestion { seen, .. }
        | Input::NavigateAsyncQuestion { seen, .. }
        | Input::SkipAsyncQuestion { seen }
        | Input::ClearAsyncQuestion { seen }
        | Input::EditAsyncOther { seen, .. } => Some(seen),
        Input::Pick { seen, .. }
            if seen
                .first()
                .is_some_and(|row| row == "• Queued follow-up inputs") =>
        {
            Some(seen)
        }
        _ => None,
    }
}
fn number(value: &serde_json::Value) -> Option<usize> {
    usize::try_from(value.as_u64()?).ok()
}
/// The visible caret of the pane in a listing, in the pane's own cells; Zellij lists none while it is hidden. Zellij counts it
/// from the pane's frame when it draws one.
fn cursor(listing: &str, target: &Target) -> Option<EditorCursor> {
    let pane = live_pane(listing, target.pane).ok()?;
    let cell = |axis: usize, outer: &str, inner: &str| {
        number(&pane["cursor_coordinates_in_pane"][axis])?
            .checked_sub(number(&pane[inner])?.checked_sub(number(&pane[outer])?)?)
    };
    EditorCursor::new(
        cell(0, "pane_x", "pane_content_x")?,
        cell(1, "pane_y", "pane_content_y")?,
        number(&pane["pane_content_columns"])?,
        number(&pane["pane_content_rows"])?,
    )
}
/// Codex's "Other" row in a styled dump, when the pane's caret is on it and did not move across the read.
fn other_row(
    before: &str,
    dump: &str,
    after: &str,
    target: &Target,
    seen: &[String],
) -> Option<(EditorCursor, AsyncOtherEditor)> {
    let caret = cursor(before, target).filter(|caret| cursor(after, target) == Some(*caret))?;
    let mut rows: Vec<String> = dump.lines().map(str::to_owned).collect();
    // A framed pane is dumped with a blank row more than it has. A soft-wrapped line is joined and leaves too few: no proof.
    while rows.len() > caret.height
        && rows
            .last()
            .is_some_and(|row| HostScreen::parse(row).rows.iter().all(String::is_empty))
    {
        rows.pop();
    }
    Some((caret, caret.editor(&rows, seen)?))
}
/// Zellij numbers terminal and plugin panes separately; this finds the live terminal pane `id` of a listing.
fn live_pane(listing: &str, id: u32) -> Result<serde_json::Value> {
    // A gone session can list the running ones and exit 0 instead of its panes.
    let panes: serde_json::Value = serde_json::from_str(listing).map_err(|_| gone())?;
    let row = panes
        .as_array()
        .ok_or_else(invalid)?
        .iter()
        .find(|row| row["id"] == id && row["is_plugin"] == false)
        .ok_or_else(|| stale("The Zellij pane of this agent is gone"))?;
    if row["exited"] != false || row["is_held"] == true {
        return Err(stale("The Zellij pane of this agent has exited"));
    }
    Ok(row.clone())
}
/// Only a live terminal pane running the agent takes input.
fn ready(listing: &str, target: &Target) -> Result<()> {
    live_pane(listing, target.pane)?["pane_command"]
        .as_str()
        .is_some_and(|c| runs_agent(c, &target.agent))
        .then_some(())
        .ok_or_else(|| stale("The Zellij pane no longer runs this agent"))
}
/// The `awk` program of the insert guard: reads `list-panes --json` as Zellij pretty-prints it (a pane is a block opened by `  {`
/// and closed by `  }`, its own fields at four spaces) and succeeds only for a live terminal pane `id` running `agent`. It
/// mirrors `ready` and `runs_agent`, and a test runs both on one listing. An empty `agent` mirrors `live_pane` alone, for
/// the check after the paste: what the agent runs in the foreground by then is its own business.
const PANE_GUARD: &str = r#"
function runs(c, agent,   n, w, j, k, m, q, parts, part) {
  n = split(c, w, /[ \t]+/); k = 0
  for (j = 1; j <= n && k < 2; j++) {
    if (w[j] == "") continue
    k++; m = split(w[j], parts, "/")
    for (q = 1; q <= m; q++) {
      part = parts[q]; sub(/\.m?js$/, "", part)
      if (part == agent || (agent == "claude" && part == "claude-code")) return 1
    }
  }
  return 0
}
function field(line) { sub(/^    "[a-z_]+": /, "", line); sub(/,$/, "", line); return line }
/^  \{$/ { i = ""; p = ""; e = ""; h = ""; c = "" }
/^    "id": / { i = field($0) }
/^    "is_plugin": / { p = field($0) }
/^    "exited": / { e = field($0) }
/^    "is_held": / { h = field($0) }
/^    "pane_command": "/ { c = field($0); sub(/^"/, "", c); sub(/"$/, "", c) }
/^  \},?$/ { if (i == id && p == "false" && e == "false" && h != "true" && (agent == "" || runs(c, agent))) found = 1 }
END { exit !found }
"#;
/// Nothing was written: the session did not list its panes, or the pane failed the guard.
const NOT_LISTED: u32 = 71;
const NOT_THE_AGENT: u32 = 72;
/// The paste ran, but the pane is not listed live after it.
const NOT_RECEIVED: u32 = 73;
/// The one host call of a draft insert.
fn insert_command(target: &Target, text: &str) -> String {
    let script = format!(
        "pane() {{ printf '%s\\n' \"$listing\" | awk -v id={id} -v agent=\"$1\" {guard}; }}\nlisting=$({list}) || exit {NOT_LISTED}\npane {agent} || exit {NOT_THE_AGENT}\n{paste} || exit\nlisting=$({list}) || exit {NOT_RECEIVED}\npane '' || exit {NOT_RECEIVED}",
        list = list_command(target),
        id = target.pane,
        agent = quote(&target.agent),
        guard = quote(PANE_GUARD),
        paste = target.action(&format!("paste {} -- {}", target.pane_arg(), quote(text))),
    );
    format!("sh -c {}", quote(&script))
}
/// The one or two host calls of an input, in order. Escape is the byte 27, Enter the byte 13. Long pastes and mode keys have
/// no Zellij profile and stay in the terminal.
fn steps(target: &Target, input: &Input) -> Option<Vec<String>> {
    let pane = target.pane_arg();
    let enter = target.action(&format!("write {pane} 13"));
    let key = |name: &str| Some(vec![target.action(&format!("send-keys {pane} {name}"))]);
    match input {
        // Codex's own async keys. The typed line has no Enter: the card reads it back first.
        Input::OpenAsyncQuestion { .. } | Input::NavigateAsyncQuestion { next: true, .. } => {
            key("'Shift Left'")
        }
        Input::NavigateAsyncQuestion { next: false, .. } => key("'Shift Right'"),
        Input::SkipAsyncQuestion { .. } => key("'Ctrl ]'"),
        Input::ClearAsyncQuestion { .. }
        | Input::EditAsyncOther {
            key: OtherEditKey::Clear,
            ..
        } => key("'Ctrl u'"),
        Input::EditAsyncOther {
            key: OtherEditKey::End,
            ..
        } => key("'Ctrl e'"),
        Input::EditAsyncOther {
            key: OtherEditKey::Submit,
            ..
        } => key("enter"),
        Input::TypeAsyncQuestion { text, .. } => Some(vec![
            target.action(&format!("write-chars {pane} -- {}", quote(text)))
        ]),
        // A rewind's keys belong to the one recorded agent's pane.
        Input::Rewind { key, .. } if !key.for_agent(&target.agent) => None,
        Input::Rewind {
            key: RewindKey::Cancel | RewindKey::KimiOpen,
            ..
        } => None,
        // No Gemini CLI dialog takes a typed line.
        Input::Type { .. } if target.agent == "gemini" => None,
        // A typed answer is one validated line: it goes in like a prompt, line and Enter.
        Input::Send { text } | Input::Type { text } => {
            // A multi-line prompt goes in as one bracketed paste, so its newlines are not Enter; a line is typed.
            // Codex takes a line typed just before its Enter as a paste and keeps the Enter as a new line, and leaves literal
            // /status keys in its editor; a bracketed paste is submitted by the Enter after it (checked on Codex 0.180.0).
            // Gemini CLI takes its message as a paste too, as on tmux and Herdr.
            let verb = if text.contains(['\n', '\t'])
                || target.agent == "gemini"
                || (target.agent == "codex"
                    && (matches!(input, Input::Send { .. }) || text.trim_end() == "/status"))
            {
                "paste"
            } else {
                "write-chars"
            };
            Some(vec![
                target.action(&format!("{verb} {pane} -- {}", quote(text))),
                enter,
            ])
        }
        Input::RequestStop
        | Input::Dismiss { .. }
        | Input::Rewind {
            key: RewindKey::Open | RewindKey::ClaudeOpen,
            ..
        } => Some(vec![target.action(&format!("write {pane} 27"))]),
        // Copy all: Zellij hands Codex's OSC 52 write to the attached terminal, which asks before this device's clipboard.
        Input::CopyStatus { .. } if status_card(&target.agent, input).is_some() => {
            Some(vec![target.action(&format!("send-keys {pane} c"))])
        }
        // Other side by side options (OpenCode's buttons) have no recorded Zellij dialog: they stay in the terminal.
        Input::Pick { across: true, .. } if status_card(&target.agent, input).is_none() => None,
        // Named keys, not bytes: Zellij writes an arrow as the pane's program asked for it (`ESC [ B`, or `ESC O B` in application mode).
        _ if input.is_key_answer() => Some(vec![target.action(&format!(
            "send-keys {pane} {}",
            input.dialog_keys().join(" ").to_lowercase()
        ))]),
        Input::Clear { lines, .. } if target.agent == "gemini" => {
            let bytes = gemini_clear(*lines).into_iter().map(|key| match key {
                "C-u" => "21",
                "C-k" => "11",
                _ => "127",
            });
            Some(vec![target.action(&format!(
                "write {pane} {}",
                bytes.collect::<Vec<_>>().join(" ")
            ))])
        }
        Input::Clear { .. } => Some(vec![target.action(&format!(
            "write {pane} {}",
            [
                vec!["5"; usize::from(input.clear_end())],
                vec!["21"; input.clear_presses()?]
            ]
            .concat()
            .join(" ")
        ))]),
        _ => None,
    }
}

/// The plain viewport of the one pane the target names (also used by readiness probes).
fn screen_command(target: &Target) -> String {
    screen_command_with_style(target, false)
}
/// Include styles (`--ansi`) when asked: they say which text is faint, a suggested prompt (#4121).
fn screen_command_with_style(target: &Target, styled: bool) -> String {
    let ansi = if styled { "--ansi " } else { "" };
    target.action(&format!("dump-screen {ansi}{}", target.pane_arg()))
}
/// Re-reads the session's panes and proves the target is a live terminal pane running the agent. Nothing is written yet: a host
/// that does not answer, or a session that is gone, is a plain refusal.
async fn live(session: &Session, lease: &AccessLease, target: &Target) -> Result<String> {
    let listing = ssh::exec_for_access(session, list_command(target), lease)
        .await
        .map_err(|error| match error.kind() {
            "remote_command_failed" => stale(error.message()),
            _ => error,
        })?;
    ready(&listing, target)?;
    Ok(listing)
}

/// Reads Codex's "Other" row in the rows `seen`, with the pane's caret before and after the styled dump.
async fn editor(
    session: &Session,
    lease: &AccessLease,
    target: &Target,
    seen: &[String],
) -> Result<Option<(EditorCursor, AsyncOtherEditor)>> {
    let before = live(session, lease, target).await?;
    let dump =
        ssh::exec_for_access(session, screen_command_with_style(target, true), lease).await?;
    let after = live(session, lease, target).await?;
    Ok(other_row(&before, &dump, &after, target, seen))
}

/// Zellij takes a write to a pane that went with exit 0 and writes nowhere, so only a pane still live afterwards got it.
async fn received(session: &Session, lease: &AccessLease, target: &Target) -> Result<()> {
    let listing = ssh::exec_for_access(session, list_command(target), lease)
        .await
        .map_err(|_| unconfirmed())?;
    live_pane(&listing, target.pane)
        .map(drop)
        .map_err(|_| unconfirmed())
}

/// Pastes a draft into the agent's input box without Enter, in the one host call of `insert_command`.
async fn insert(session: &Session, lease: &AccessLease, target: &Target, text: &str) -> Result<()> {
    let output = ssh::exec_for_access_status(session, insert_command(target, text), lease)
        .await
        .map_err(|_| unconfirmed())?;
    match output.status {
        Some(0) if took(&output.stdout) => Ok(()),
        Some(0 | NOT_LISTED) => Err(gone()),
        Some(NOT_THE_AGENT) => Err(stale("The Zellij pane no longer runs this agent")),
        Some(NOT_RECEIVED) => Err(unconfirmed()),
        // Zellij's own refusal of the paste: it did not take the text.
        Some(_) => Err(SshError::new(
            "zellij_chat_rejected",
            String::from_utf8_lossy(&output.stderr).trim(),
        )),
        None => Err(unconfirmed()),
    }
}

pub(crate) async fn deliver(
    session: &Session,
    lease: &AccessLease,
    target: &Target,
    input: &Input,
) -> Result<()> {
    if let Input::Insert { text } = input {
        return if target.valid() && input.validate().is_ok() && text.len() <= SEND_MAX {
            insert(session, lease, target, text).await
        } else {
            Err(invalid())
        };
    }
    let asked = async_seen(input);
    let steps = steps(target, input)
        .filter(|_| target.valid() && input.validate().is_ok())
        .filter(|_| asked.is_none() || target.agent == "codex")
        .ok_or_else(invalid)?;
    // The status card's keys and every async question key go only to a pane that shows the rows they were chosen
    // from, once, right now.
    if let Some(seen) = status_card(&target.agent, input).or(asked) {
        if !shows_once(&screen(session, lease, target).await?.rows, seen) {
            return Err(stale("The Zellij pane no longer shows this screen"));
        }
    } else {
        live(session, lease, target).await?;
    }
    let proven = match input {
        Input::EditAsyncOther { key, seen } => editor(session, lease, target, seen)
            .await?
            .is_some_and(|(_, row)| {
                !row.value.is_empty() && (*key == OtherEditKey::End || row.at_end)
            }),
        Input::TypeAsyncQuestion { seen, text } if async_editor_text_requires_proof(seen, text) => {
            editor(session, lease, target, seen)
                .await?
                .is_some_and(|(caret, row)| {
                    row.value.is_empty() && async_editor_text_fits(seen, text, caret.width)
                })
        }
        // An ordinary free-text answer that would leave the editor's row could never be read back.
        Input::TypeAsyncQuestion { seen, text } => {
            live_pane(&live(session, lease, target).await?, target.pane)
                .ok()
                .and_then(|pane| number(&pane["pane_content_columns"]))
                .is_some_and(|width| async_editor_text_fits(seen, text, width))
        }
        _ => true,
    };
    if !proven {
        return Err(stale("The Zellij pane no longer shows this answer field"));
    }
    for (index, step) in steps.into_iter().enumerate() {
        // Gemini CLI reads an Enter that arrives with the text as a new line (#5483).
        if index > 0 && target.agent == "gemini" {
            tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        }
        let printed = ssh::exec_for_access(session, step, lease)
            .await
            .map_err(|error| match (index, error.kind()) {
                // Zellij's own refusal of the first write, before the text left this host call.
                (0, "remote_command_failed") => {
                    SshError::new("zellij_chat_rejected", error.message())
                }
                _ => unconfirmed(),
            })?;
        if !took(printed.as_bytes()) {
            return Err(if index == 0 { gone() } else { unconfirmed() });
        }
    }
    received(session, lease, target).await
}

/// Reads the viewport of the followed agent's pane as rows of text and where it is faint, only while the pane still runs the agent.
/// A Zellij that refuses `--ansi` is read without styles: the same rows, and nothing is faint. Display only: the pane is checked
/// again before every key.
pub(crate) async fn screen(
    session: &Session,
    lease: &AccessLease,
    target: &Target,
) -> Result<HostScreen> {
    if !target.valid() {
        return Err(invalid());
    }
    live(session, lease, target).await?;
    let output =
        match ssh::exec_for_access(session, screen_command_with_style(target, true), lease).await {
            Err(error) if error.kind() == "remote_command_failed" => {
                ssh::exec_for_access(session, screen_command(target), lease).await?
            }
            read => read?,
        };
    Ok(HostScreen::parse(&output))
}

/// Reads whether Codex's "Other" row in `seen` is empty or typed, and whether the caret is at its end. Nothing is written.
#[tauri::command]
pub async fn zellij_agent_other(
    state: tauri::State<'_, ssh::AppState>,
    session_id: String,
    target: Target,
    seen: Vec<String>,
    access: AccessLease,
) -> ssh::AccessResult<Option<AsyncOtherEditor>> {
    access
        .run(async {
            if !target.valid() || target.agent != "codex" {
                return Err(invalid());
            }
            let session = state.session(&session_id).await?;
            let found = editor(&session, &access, &target, &seen).await?;
            Ok(found.map(|(_, row)| row))
        })
        .await
}

agent_input_command!(
    /// Delivers one message (or Escape) to the pane of the followed agent in a Zellij session.
    zellij_agent_input,
    Target,
    deliver
);

agent_screen_command!(
    /// Reads the viewport of the followed agent's pane, as rows of text and where it is faint.
    zellij_agent_screen,
    Target,
    screen
);

#[cfg(test)]
mod tests {
    use super::*;

    fn target() -> Target {
        Target {
            zellij_session: "it's".into(),
            pane: 7,
            agent: "claude".into(),
        }
    }
    #[test]
    fn builds_zellijs_own_pane_commands_with_every_value_quoted() {
        let line = "a line 'quoted' $(not run) -x";
        assert_eq!(
            steps(&target(), &Input::Send { text: line.into() }).unwrap(),
            [
                "zellij --session='it'\\''s' action write-chars --pane-id terminal_7 -- 'a line '\\''quoted'\\'' $(not run) -x'",
                "zellij --session='it'\\''s' action write --pane-id terminal_7 13"
            ]
        );
        assert_eq!(
            steps(
                &target(),
                &Input::Send {
                    text: "two\nlines".into()
                }
            )
            .unwrap()[0],
            "zellij --session='it'\\''s' action paste --pane-id terminal_7 -- 'two\nlines'"
        );
        assert_eq!(
            steps(&target(), &Input::RequestStop).unwrap(),
            ["zellij --session='it'\\''s' action write --pane-id terminal_7 27"]
        );
        // A dialog answer is the keys a person presses, named for Zellij to encode for the pane; a typed answer is a line and its Enter.
        for (input, keys) in [
            (Input::Select { option: 3, of: 4 }, "3"),
            (Input::Submit { of: 2 }, "down down down enter"),
            (Input::pick_for_test(-2, false), "up up"),
            (Input::pick_for_test(0, true), "enter"),
        ]
        .into_iter()
        .chain(Input::step_cases_for_test())
        {
            assert_eq!(
                steps(&target(), &input).unwrap(),
                [format!(
                    "zellij --session='it'\\''s' action send-keys --pane-id terminal_7 {keys}"
                )]
            );
        }
        // Options side by side (OpenCode's buttons) have no recorded Zellij dialog; Codex's status tabs are the one exception.
        let across = |enter, rows| Input::Pick {
            rows,
            enter,
            space: false,
            across: true,
            seen: vec!["  >_ Session status v0.175.0".into()],
        };
        let status = Target {
            agent: "codex".into(),
            ..target()
        };
        assert!(steps(&target(), &across(false, 1)).is_none());
        assert!(steps(&status, &across(true, 1)).is_none());
        assert_eq!(
            steps(&status, &across(false, 2)).unwrap(),
            ["zellij --session='it'\\''s' action send-keys --pane-id terminal_7 right right"]
        );
        let copy = Input::CopyStatus {
            seen: vec!["  >_ Session status v0.175.0".into()],
        };
        assert!(steps(&target(), &copy).is_none());
        assert_eq!(
            steps(&status, &copy).unwrap(),
            ["zellij --session='it'\\''s' action send-keys --pane-id terminal_7 c"]
        );
        // Codex keeps the Enter typed after a line as a new line (#4536) and opens /status only from a paste.
        for text in ["run the tests", "/status", "/status "] {
            assert_eq!(
                steps(&status, &Input::Send { text: text.into() }).unwrap()[0],
                format!(
                    "zellij --session='it'\\''s' action paste --pane-id terminal_7 -- '{text}'"
                )
            );
        }
        assert_eq!(
            steps(
                &target(),
                &Input::Type {
                    text: "-x it's".into()
                }
            )
            .unwrap(),
            [
                "zellij --session='it'\\''s' action write-chars --pane-id terminal_7 -- '-x it'\\''s'",
                "zellij --session='it'\\''s' action write --pane-id terminal_7 13"
            ]
        );
        // Ctrl+U (byte 21) empties the agent's box: once per line, once per break, once more.
        assert_eq!(
            steps(
                &target(),
                &Input::Clear {
                    lines: 2,
                    end: false,
                    paste: false
                }
            )
            .unwrap(),
            ["zellij --session='it'\\''s' action write --pane-id terminal_7 21 21 21 21 21"]
        );
        assert_eq!(
            steps(
                &target(),
                &Input::Clear {
                    lines: 1,
                    end: true,
                    paste: false
                }
            )
            .unwrap(),
            ["zellij --session='it'\\''s' action write --pane-id terminal_7 5 21 21 21"]
        );
        // Codex's rewind is Escape (the byte 27), Left and Enter, and only for a pane that runs Codex.
        let codex = Target {
            agent: "codex".into(),
            ..target()
        };
        for (key, step) in [
            (RewindKey::Open, "write --pane-id terminal_7 27"),
            (RewindKey::Back, "send-keys --pane-id terminal_7 left"),
            (RewindKey::Confirm, "send-keys --pane-id terminal_7 enter"),
        ] {
            let input = Input::rewind_for_test(key);
            assert_eq!(
                steps(&codex, &input).unwrap(),
                [format!("zellij --session='it'\\''s' action {step}")]
            );
            assert_eq!(steps(&target(), &input), None);
        }
        assert_eq!(
            steps(&codex, &Input::rewind_for_test(RewindKey::Cancel)),
            None
        );
        for (key, step) in [
            (RewindKey::ClaudeOpen, "write --pane-id terminal_7 27"),
            (RewindKey::ClaudeBack, "send-keys --pane-id terminal_7 up"),
        ] {
            let input = Input::rewind_for_test(key);
            assert!(input.validate().is_ok());
            assert_eq!(
                steps(&target(), &input).unwrap(),
                [format!("zellij --session='it'\\''s' action {step}")]
            );
            assert_eq!(steps(&codex, &input), None);
        }
        // Long pastes and the mode key have no Zellij profile and never reach the host.
        for input in [
            Input::SendLong { text: "x".into() },
            Input::Insert {
                text: "x".repeat(SEND_MAX + 1),
            },
            Input::CycleMode {},
            Input::Insert { text: "x".into() },
        ] {
            assert_eq!(steps(&target(), &input), None);
        }
    }
    const QUEUE: &str = "• Queued follow-up inputs\n  ? 2 questions\n    shift+← to answer\n";
    /// The expanded choice question of Codex 0.175.0 with its blank "Other" selected, as the card reads it.
    const OTHER: &str = "• Queued follow-up inputs\n\n\n  1 of 2\n  Which color should we use?\n\n    1. Red\n    2. Green\n  › 3. Other\n\n  enter submit   ^] skip   shift+→ main prompt   shift+← next question\n";
    fn codex_listing(command: &str, caret: usize) -> String {
        format!(
            r#"[{{"id":7,"is_plugin":false,"exited":false,"is_held":false,"pane_command":"{command}","cursor_coordinates_in_pane":[{caret},9],"pane_x":0,"pane_content_x":0,"pane_y":1,"pane_content_y":2,"pane_content_columns":100,"pane_content_rows":11}}]"#
        )
    }
    fn seen(screen: &str) -> Vec<String> {
        screen.lines().map(str::to_owned).collect()
    }
    #[tokio::test]
    async fn a_gemini_pane_takes_its_rewind_paste_and_keys_and_a_message_with_its_enter_apart() {
        let gemini = Target {
            agent: "gemini".into(),
            ..target()
        };
        assert!(gemini.valid());
        assert!(runs_agent(
            "node /usr/lib/node_modules/.bin/gemini",
            "gemini"
        ));
        let keys = |input: Input| steps(&gemini, &input).map(|steps| steps.join("; "));
        let zellij = "zellij --session='it'\\''s' action";
        assert_eq!(
            keys(Input::pick_for_test(0, true)),
            Some(format!("{zellij} send-keys --pane-id terminal_7 enter"))
        );
        assert_eq!(
            keys(Input::Send { text: "hi".into() }),
            Some(format!(
                "{zellij} paste --pane-id terminal_7 -- 'hi'; {zellij} write --pane-id terminal_7 13"
            ))
        );
        // Gemini CLI's Ctrl+U stops at the start of a line, so Backspace and Ctrl+K join the lines.
        assert_eq!(
            keys(Input::Clear {
                lines: 2,
                end: true,
                paste: false
            }),
            Some(format!(
                "{zellij} write --pane-id terminal_7 21 127 21 127 11 11 11 11"
            ))
        );
        // No Gemini CLI dialog takes a typed line.
        assert_eq!(keys(Input::Type { text: "x".into() }), None);

        let access = crate::ssh::test_support::unlocked_access();
        let lease = crate::ssh::test_support::ready_lease(&access);
        let fixture = ssh::guard_admission_fixture(lease.clone()).await;
        let listing = r#"[{"id":7,"is_plugin":false,"exited":false,"is_held":false,"pane_command":"node /usr/bin/gemini"}]"#;
        fixture.script_sequence(&[(listing, 0), ("", 0), ("", 0), (listing, 0)]);
        let started = tokio::time::Instant::now();
        let send = Input::Send { text: "hi".into() };
        deliver(&fixture.session, &lease, &gemini, &send)
            .await
            .unwrap();
        // Gemini CLI reads an Enter that arrives with the text as a new line (#5483).
        assert!(started.elapsed() >= std::time::Duration::from_millis(200));
    }
    #[tokio::test]
    async fn async_question_keys_reach_only_a_codex_pane_that_still_shows_the_rows_and_caret() {
        let access = crate::ssh::test_support::unlocked_access();
        let lease = crate::ssh::test_support::ready_lease(&access);
        let fixture = ssh::guard_admission_fixture(lease.clone()).await;
        let codex = Target {
            agent: "codex".into(),
            ..target()
        };
        let listing = codex_listing("codex", 7);
        let typed_listing = codex_listing("codex", 13);
        let shell = codex_listing("/usr/bin/zsh", 7);
        // The framed pane is dumped with one blank row more than its eleven.
        let faint = OTHER.replace("3. Other", "3. \u{1b}[2mOther\u{1b}[m") + "\u{1b}[m\n";
        let typed = OTHER.replace("3. Other", "3. Mosaic");
        // Each host call answers with the next output; what was written is every command that was not a read.
        let deliver_with = async |outputs: &[&str], to: &Target, input: Input| {
            let before = fixture.sent().len();
            fixture.script_sequence(&outputs.iter().map(|out| (*out, 0)).collect::<Vec<_>>());
            let result = deliver(&fixture.session, &lease, to, &input).await;
            let writes: Vec<String> = fixture.sent()[before..]
                .iter()
                .filter(|sent| !sent.contains("list-panes") && !sent.contains("dump-screen"))
                .map(|sent| sent.split_once(" action ").unwrap().1.to_owned())
                .collect();
            (result.map_err(|error| error.kind()), writes)
        };
        let wrote = |action: &str| (Ok(()), vec![action.to_owned()]);
        let refused = |kind| (Err(kind), Vec::<String>::new());
        let open = || Input::OpenAsyncQuestion { seen: seen(QUEUE) };
        assert_eq!(
            deliver_with(&[&listing, QUEUE, "", &listing], &codex, open()).await,
            wrote("send-keys --pane-id terminal_7 'Shift Left'")
        );
        // A screen that moved on, a pane that runs something else and another agent's target write nothing.
        assert_eq!(
            deliver_with(&[&listing, "› idle\n"], &codex, open()).await,
            refused("zellij_chat_stale")
        );
        assert_eq!(
            deliver_with(&[&shell], &codex, open()).await,
            refused("zellij_chat_stale")
        );
        assert_eq!(
            deliver_with(&[], &target(), open()).await,
            refused("zellij_chat_invalid")
        );
        // The custom answer is typed, without Enter, only into the faint empty "Other" under the caret.
        let type_violet = || Input::TypeAsyncQuestion {
            text: "Violet".into(),
            seen: seen(OTHER),
        };
        let read = [
            listing.as_str(),
            OTHER,
            &listing,
            &faint,
            &listing,
            "",
            &listing,
        ];
        assert_eq!(
            deliver_with(&read, &codex, type_violet()).await,
            wrote("write-chars --pane-id terminal_7 -- 'Violet'")
        );
        // The same plain rows with the word in normal ink are a typed "Other", not the empty field.
        let read = [listing.as_str(), OTHER, &listing, OTHER, &listing];
        assert_eq!(
            deliver_with(&read, &codex, type_violet()).await,
            refused("zellij_chat_stale")
        );
        // A free-text answer that would leave its row in this 100-column pane is never typed.
        const TEXT: &str = "• Queued follow-up inputs\n\n  What name?\n\n  Type your answer\n\n  enter submit   ^] skip   shift+→ main prompt\n";
        let type_long = |length: usize| Input::TypeAsyncQuestion {
            text: "a".repeat(length),
            seen: seen(TEXT),
        };
        let read = [listing.as_str(), TEXT, &listing, "", &listing];
        assert_eq!(
            deliver_with(&read[..3], &codex, type_long(96)).await,
            refused("zellij_chat_stale")
        );
        assert_eq!(deliver_with(&read, &codex, type_long(95)).await.0, Ok(()));
        // An edited answer is cleared only with the caret at its end.
        let clear = || Input::EditAsyncOther {
            key: OtherEditKey::Clear,
            seen: seen(&typed),
        };
        let at_end = [
            typed_listing.as_str(),
            &typed,
            &typed_listing,
            &typed,
            &typed_listing,
            "",
            &typed_listing,
        ];
        assert_eq!(
            deliver_with(&at_end, &codex, clear()).await,
            wrote("send-keys --pane-id terminal_7 'Ctrl u'")
        );
        let middle = codex_listing("codex", 9);
        let read = [middle.as_str(), &typed, &middle, &typed, &middle];
        assert_eq!(
            deliver_with(&read, &codex, clear()).await,
            refused("zellij_chat_stale")
        );
    }
    #[test]
    fn the_screen_command_reads_only_the_one_pane_the_target_names() {
        assert_eq!(
            screen_command(&target()),
            "zellij --session='it'\\''s' action dump-screen --pane-id terminal_7"
        );
        assert_eq!(
            screen_command_with_style(&target(), true),
            "zellij --session='it'\\''s' action dump-screen --ansi --pane-id terminal_7"
        );
    }
    #[test]
    fn accepts_only_a_named_session_that_cannot_pass_as_an_option() {
        assert!(target().valid());
        for name in ["", "--help", "bad\nname"] {
            let broken = Target {
                zellij_session: name.into(),
                ..target()
            };
            assert!(!broken.valid(), "{name:?}");
        }
        assert!(
            serde_json::from_str::<Target>(r#"{"zellijSession":"a","pane":1,"extra":1}"#).is_err()
        );
        assert!(serde_json::from_str::<Target>(r#"{"zellijSession":"a","pane":-1}"#).is_err());
    }
    #[test]
    fn sends_only_to_a_live_terminal_pane_that_runs_the_agent() {
        let listing = r#"[
            {"id":3,"is_plugin":true,"exited":false,"is_held":false,"pane_command":"claude"},
            {"id":7,"is_plugin":false,"exited":false,"is_held":false,"pane_command":"/opt/claude-code/bin/claude --resume abc"},
            {"id":8,"is_plugin":false,"exited":true,"is_held":true,"pane_command":"claude"},
            {"id":9,"is_plugin":false,"exited":false,"is_held":true,"pane_command":"claude"},
            {"id":11,"is_plugin":false,"exited":false,"is_held":false,"pane_command":"/usr/bin/zsh"},
            {"id":12,"is_plugin":false,"exited":false,"is_held":false}
        ]"#;
        let at = |pane| Target { pane, ..target() };
        assert!(ready(listing, &at(7)).is_ok());
        // A plugin pane, an exited or held pane, a shell and a missing one all fail closed as stale.
        for pane in [3, 8, 9, 10, 11, 12] {
            assert_eq!(
                ready(listing, &at(pane)).unwrap_err().kind(),
                "zellij_chat_stale",
                "{pane}"
            );
        }
        assert_eq!(
            ready("{}", &at(7)).unwrap_err().kind(),
            "zellij_chat_invalid"
        );
        // A session that went answers with nothing, or with the sessions that still run.
        for gone in ["", "work-2 [Created 1s ago]\n"] {
            assert_eq!(ready(gone, &at(7)).unwrap_err().kind(), "zellij_chat_stale");
        }
    }
    #[test]
    fn names_the_agent_by_its_program_or_script_and_nothing_else() {
        for (command, agent, expected) in [
            ("claude", "claude", true),
            ("/opt/claude-code/bin/claude --resume x", "claude", true),
            (
                "node /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js",
                "claude",
                true,
            ),
            (
                "node /usr/lib/node_modules/@openai/codex/bin/codex.js",
                "codex",
                true,
            ),
            ("codex --model gpt", "codex", true),
            ("/usr/bin/zsh", "claude", false),
            ("vim notes.md", "claude", false),
            ("codex", "claude", false),
            ("less a b claude", "claude", false),
            ("", "claude", false),
        ] {
            assert_eq!(runs_agent(command, agent), expected, "{command}");
        }
    }
    #[tokio::test]
    async fn a_write_is_unconfirmed_unless_the_pane_is_still_live_after_it_and_is_never_resent() {
        let access = crate::ssh::test_support::unlocked_access();
        let lease = crate::ssh::test_support::ready_lease(&access);
        let row = |held, command: &str| {
            format!(
                r#"[{{"id":7,"is_plugin":false,"exited":false,"is_held":{held},"pane_command":"{command}"}}]"#
            )
        };
        let before = row(false, "claude");
        let send = Input::Send { text: "hi".into() };
        let key = Input::Select { option: 1, of: 2 };
        for (input, writes, after, listed, kind) in [
            (&send, 2, "[]".to_owned(), 0, Some("zellij_chat_uncertain")),
            (&key, 1, "[]".to_owned(), 0, Some("zellij_chat_uncertain")),
            (
                &key,
                1,
                row(true, "claude"),
                0,
                Some("zellij_chat_uncertain"),
            ),
            (&key, 1, String::new(), 1, Some("zellij_chat_uncertain")),
            // What the agent runs in the foreground after the write does not take it back.
            (&send, 2, row(false, "git status"), 0, None),
        ] {
            let fixture = ssh::guard_admission_fixture(lease.clone()).await;
            let mut answers = vec![(before.as_str(), 0)];
            answers.extend(vec![("", 0); writes]);
            answers.push((after.as_str(), listed));
            fixture.script_sequence(&answers);
            let sent = deliver(&fixture.session, &lease, &target(), input).await;
            assert_eq!(sent.err().map(|error| error.kind()), kind, "{after}");
            assert_eq!(fixture.sent().len(), writes + 2, "{after}");
        }
    }
    /// Runs the insert script of `insert_command` with a stand-in `zellij` that lists `listing` and records every `paste`;
    /// with `after`, that is what it lists once something was pasted.
    #[cfg(unix)]
    fn run_insert(
        listing: &str,
        after: Option<&str>,
        pane: u32,
        text: &str,
    ) -> (Option<i32>, String) {
        let dir = tempfile::tempdir().unwrap();
        let bin = dir.path().join("bin");
        std::fs::create_dir(&bin).unwrap();
        std::fs::write(dir.path().join("listing"), listing).unwrap();
        std::fs::write(dir.path().join("after"), after.unwrap_or(listing)).unwrap();
        let fake = bin.join("zellij");
        std::fs::write(
            &fake,
            format!(
                "#!/bin/sh\ncase \"$*\" in\n*list-panes*) cat {l};;\n*paste*) printf '%s\\n' \"$*\" >> {p}; cp {a} {l};;\nesac\n",
                a = quote(dir.path().join("after").to_str().unwrap()),
                l = quote(dir.path().join("listing").to_str().unwrap()),
                p = quote(dir.path().join("pasted").to_str().unwrap())
            ),
        )
        .unwrap();
        std::fs::set_permissions(&fake, std::os::unix::fs::PermissionsExt::from_mode(0o755))
            .unwrap();
        let output = std::process::Command::new("sh")
            .arg("-c")
            .arg(insert_command(&Target { pane, ..target() }, text))
            .env(
                "PATH",
                format!("{}:{}", bin.display(), std::env::var("PATH").unwrap()),
            )
            .output()
            .unwrap();
        (
            output.status.code(),
            std::fs::read_to_string(dir.path().join("pasted")).unwrap_or_default(),
        )
    }
    #[cfg(unix)]
    #[test]
    fn an_insert_pastes_once_without_enter_only_in_the_same_host_call_that_proved_the_pane() {
        let pane = |id, plugin, exited, held, command: &str| {
            format!(
                "  {{\n    \"id\": {id},\n    \"is_plugin\": {plugin},\n    \"exited\": {exited},\n    \"is_held\": {held},\n    \"attention\": {{\n      \"status\": \"Idle\"\n    }},\n    \"pane_command\": \"{command}\",\n    \"pane_cwd\": \"/\"\n  }}"
            )
        };
        let listing = [
            pane(3, true, false, false, "claude"),
            pane(
                7,
                false,
                false,
                false,
                "/opt/claude-code/bin/claude --resume abc",
            ),
            pane(8, false, true, true, "claude"),
            pane(9, false, false, true, "claude"),
            pane(11, false, false, false, "/usr/bin/zsh"),
        ]
        .join(",\n");
        let listing = format!("[\n{listing}\n]\n");
        let text = "two\nit's $(not run) -x";
        let (code, pasted) = run_insert(&listing, None, 7, text);
        assert_eq!(code, Some(0));
        assert_eq!(
            pasted,
            "--session=it's action paste --pane-id terminal_7 -- two\nit's $(not run) -x\n"
        );
        // The same decisions as `ready`: a plugin, exited or held pane, a shell and a missing pane receive nothing.
        for gone in [3, 8, 9, 10, 11] {
            assert_eq!(
                run_insert(&listing, None, gone, text),
                (Some(72), String::new()),
                "{gone}"
            );
        }
        assert_eq!(run_insert("", None, 7, text), (Some(72), String::new()));
        // The pane went, or was held, between the check and the paste: pasted once, and not reported as inserted.
        let held = format!("[\n{}\n]\n", pane(7, false, false, true, "claude"));
        for after in ["[\n]\n", &held, ""] {
            let (code, pasted) = run_insert(&listing, Some(after), 7, text);
            assert_eq!(code, Some(73), "{after}");
            assert_eq!(pasted.matches("action paste").count(), 1, "{after}");
        }
        // A tool the agent started in the foreground by then does not take the paste back.
        let busy = format!("[\n{}\n]\n", pane(7, false, false, false, "git status"));
        assert_eq!(run_insert(&listing, Some(&busy), 7, text).0, Some(0));
    }
    /// The line a fixture agent prints right after it enables bracketed paste.
    #[cfg(unix)]
    const STAND_IN_TOKEN: &str = "lazysh-ready";
    /// An isolated background Zellij session that dies with the value.
    #[cfg(unix)]
    struct Real {
        temp: tempfile::TempDir,
        name: String,
    }
    #[cfg(unix)]
    impl Real {
        fn start() -> Self {
            let temp = tempfile::tempdir().unwrap();
            let name = format!("ls-{}", uuid::Uuid::new_v4().simple());
            let config = temp.path().join("config.kdl");
            std::fs::write(
                &config,
                "show_release_notes false\nshow_startup_tips false\n",
            )
            .unwrap();
            let rig = Self { temp, name };
            let started = rig.run(&format!(
                "zellij --config {} attach --create-background {}",
                quote(config.to_str().unwrap()),
                quote(&rig.name)
            ));
            assert!(
                started.status.success(),
                "{}",
                String::from_utf8_lossy(&started.stderr)
            );
            rig
        }
        fn run(&self, text: &str) -> std::process::Output {
            let mut command = std::process::Command::new("sh");
            command
                .arg("-c")
                .arg(text)
                .current_dir(self.temp.path())
                .env("TERM", "xterm-256color");
            for key in [
                "XDG_RUNTIME_DIR",
                "XDG_CACHE_HOME",
                "XDG_CONFIG_HOME",
                "HOME",
            ] {
                command.env(key, self.temp.path());
            }
            command
                .env_remove("ZELLIJ")
                .env_remove("ZELLIJ_SESSION_NAME")
                .env_remove("ZELLIJ_PANE_ID");
            command.output().unwrap()
        }
        /// The script of a fixture agent: it sets the terminal flags `stty`, turns bracketed paste on as the real agents do, prints a
        /// visible token line, and copies what it receives to `out`. Zellij wraps a paste in its markers only for a pane that has already
        /// processed the enable sequence, and it reads the pane's output asynchronously, so nothing may be pasted before
        /// `await_stand_in` has seen the token on the pane's screen: a rendered token means every byte before it was processed.
        fn stand_in_script(stty: &str, out: &std::path::Path) -> String {
            format!(
                "stty {stty}\nprintf '\\033[?2004h{STAND_IN_TOKEN}\\n'\ncat > {}\n",
                quote(out.to_str().unwrap())
            )
        }
        /// Waits until Zellij itself shows the stand-in's token on the screen of pane `pane`.
        fn await_stand_in(&self, pane: u32) {
            let target = Target {
                zellij_session: self.name.clone(),
                pane,
                agent: "claude".into(),
            };
            for _ in 0..500 {
                let screen = self.run(&screen_command(&target)).stdout;
                if String::from_utf8_lossy(&screen).contains(STAND_IN_TOKEN) {
                    return;
                }
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            panic!("the fixture agent in pane {pane} never showed {STAND_IN_TOKEN} on its screen");
        }
        /// Starts the fixture agent as pane `program` and returns its id once Zellij has processed its enable sequence.
        fn stand_in_pane(&self, program: &str, stty: &str, out: &std::path::Path) -> u32 {
            let id = self
                .spawn(program, &Self::stand_in_script(stty, out))
                .unwrap_or_else(|last| {
                    panic!("zellij never printed the pane id of {program}: {last}")
                });
            self.await_stand_in(id);
            id
        }
        /// Runs the executable script `body` as a pane named `program` and returns the pane id Zellij prints once the
        /// session has settled its first pane, or what it printed instead.
        fn spawn(&self, program: &str, body: &str) -> std::result::Result<u32, String> {
            let script = self.temp.path().join(program);
            std::fs::write(&script, format!("#!/bin/sh\n{body}")).unwrap();
            std::fs::set_permissions(&script, std::os::unix::fs::PermissionsExt::from_mode(0o755))
                .unwrap();
            let mut last = String::new();
            for _ in 0..250 {
                let output = self.run(&format!(
                    "zellij --session={} run --name {program} -- {}",
                    quote(&self.name),
                    quote(script.to_str().unwrap())
                ));
                last = format!(
                    "{:?} {} {}",
                    output.status,
                    String::from_utf8_lossy(&output.stdout).trim(),
                    String::from_utf8_lossy(&output.stderr)
                );
                if let Some(id) = String::from_utf8_lossy(&output.stdout)
                    .trim()
                    .strip_prefix("terminal_")
                    .and_then(|id| id.parse().ok())
                {
                    return Ok(id);
                }
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            Err(last)
        }
    }
    #[cfg(unix)]
    impl Drop for Real {
        fn drop(&mut self) {
            self.run(&format!("zellij kill-session -- {}", quote(&self.name)));
        }
    }
    #[cfg(unix)]
    #[test]
    #[ignore = "requires zellij on PATH; runs an isolated background session with a fixture agent"]
    fn real_zellij_insert_pastes_a_draft_without_enter_and_gives_a_replaced_pane_nothing() {
        let rig = Real::start();
        let (temp, name) = (rig.temp.path(), rig.name.clone());
        let run = |text: &str| rig.run(text);
        // The fixture agent is named for it, turns bracketed paste on as the real agents do, and copies what it receives to a file.
        let agent_pane = |program: &str, out: &str| -> u32 {
            rig.stand_in_pane(program, "-echo -icanon", &temp.join(out))
        };
        let agent = agent_pane("claude", "received");
        let target = |pane| Target {
            zellij_session: name.clone(),
            pane,
            agent: "claude".into(),
        };
        let insert = |pane, text: &str| run(&insert_command(&target(pane), text)).status.code();
        let received = |expected: &[u8]| {
            for _ in 0..250 {
                if std::fs::read(temp.join("received")).unwrap_or_default() == expected {
                    return;
                }
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            panic!("pane received {:?}", std::fs::read(temp.join("received")));
        };
        // The pane takes a while to list as running the agent; the guard refuses until then and writes nothing.
        let draft = "draft 'one' $(not run)\nsecond\t--help";
        let mut code = None;
        for _ in 0..250 {
            code = insert(agent, draft);
            if code == Some(0) {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        assert_eq!(code, Some(0));
        // Exact bytes: one bracketed paste, no Enter after it.
        received(format!("\x1b[200~{draft}\x1b[201~").as_bytes());
        // A pane that went gets nothing and the next pane's bytes are untouched.
        let replacement = agent_pane("claude", "replacement");
        run(&format!(
            "zellij --session={} action close-pane --pane-id terminal_{agent}",
            quote(&name)
        ));
        for _ in 0..250 {
            if insert(agent, "stale") != Some(0) {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        assert_eq!(insert(agent, "stale"), Some(72));
        std::thread::sleep(std::time::Duration::from_millis(300));
        assert!(std::fs::read(temp.join("replacement"))
            .unwrap_or_default()
            .is_empty());
        assert_eq!(insert(replacement, "next"), Some(0));
        // A shell in a pane, even a live one, is not the agent.
        let shell: u32 = String::from_utf8(
            run(&format!(
                "zellij --session={} run --name shell -- sleep 600",
                quote(&name)
            ))
            .stdout,
        )
        .unwrap()
        .trim()
        .strip_prefix("terminal_")
        .unwrap()
        .parse()
        .unwrap();
        let mut code = None;
        for _ in 0..250 {
            code = insert(shell, "to a shell");
            if code == Some(72) {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        assert_eq!(code, Some(72));
    }
    #[cfg(unix)]
    #[test]
    #[ignore = "requires zellij on PATH; runs an isolated background session with a fixture agent"]
    fn real_zellij_pane_closed_between_the_check_and_the_write_is_not_reported_as_received() {
        let rig = Real::start();
        let (temp, name) = (rig.temp.path(), rig.name.clone());
        let agent = rig.stand_in_pane("claude", "-echo -icanon", &temp.join("received"));
        let target = Target {
            zellij_session: name.clone(),
            pane: agent,
            agent: "claude".into(),
        };
        let listing = || String::from_utf8(rig.run(&list_command(&target)).stdout).unwrap();
        for _ in 0..250 {
            if ready(&listing(), &target).is_ok() {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        ready(&listing(), &target).unwrap();
        // A `zellij` in front of the real one closes the agent's pane just before the paste the insert script runs.
        let real = String::from_utf8(rig.run("command -v zellij").stdout).unwrap();
        let real = quote(real.trim());
        let session = quote(&name);
        let bin = temp.join("bin");
        std::fs::create_dir(&bin).unwrap();
        std::fs::write(
            bin.join("zellij"),
            format!(
                "#!/bin/sh\ncase \"$*\" in *'action paste '*) {real} --session={session} action close-pane --pane-id terminal_{agent};; esac\nexec {real} \"$@\"\n"
            ),
        )
        .unwrap();
        std::fs::set_permissions(
            bin.join("zellij"),
            std::os::unix::fs::PermissionsExt::from_mode(0o755),
        )
        .unwrap();
        let inserted = rig.run(&format!(
            "PATH={}:\"$PATH\"; {}",
            quote(bin.to_str().unwrap()),
            insert_command(&target, "draft")
        ));
        assert_eq!(inserted.status.code(), Some(73));
        // Zellij itself accepts every write to the closed pane, so only the listing afterwards tells: what `deliver` reads.
        for step in steps(&target, &Input::Send { text: "hi".into() }).unwrap() {
            assert!(rig.run(&step).status.success(), "{step}");
        }
        assert_eq!(
            live_pane(&listing(), agent).unwrap_err().kind(),
            "zellij_chat_stale"
        );
    }
    #[cfg(unix)]
    #[test]
    #[ignore = "requires zellij on PATH; runs an isolated background session with a fixture agent"]
    fn real_zellij_pane_takes_one_delivery_of_a_prompt_and_of_stop_and_refuses_a_shell_or_missing_pane(
    ) {
        let rig = Real::start();
        let (temp, name) = (rig.temp.path(), rig.name.clone());
        let run = |text: &str| rig.run(text);
        // A background session answers its first `run` with nothing until its first terminal pane exists.
        for _ in 0..250 {
            let panes = run(&format!(
                "zellij --session={} action list-panes --json",
                quote(&name)
            ));
            if String::from_utf8_lossy(&panes.stdout).contains("\"is_plugin\": false") {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        // The fixture agent is a script named for it that copies what its terminal receives to a file.
        let out = temp.join("received");
        let agent: u32 = rig
            .spawn(
                "claude",
                &format!(
                    "stty -echo -icanon\ncat > {}\n",
                    quote(out.to_str().unwrap())
                ),
            )
            .unwrap_or_else(|last| {
                panic!("zellij never printed the agent pane id; last run: {last}")
            });
        let target = |pane| Target {
            zellij_session: name.clone(),
            pane,
            agent: "claude".into(),
        };
        let listing = || String::from_utf8(run(&list_command(&target(agent))).stdout).unwrap();
        let mut verdict = Err(invalid());
        for _ in 0..250 {
            verdict = ready(&listing(), &target(agent));
            if verdict.is_ok() {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        verdict.unwrap();
        let deliver = |input: Input| {
            for step in steps(&target(agent), &input).unwrap() {
                let output = run(&step);
                assert!(
                    output.status.success() && took(&output.stdout),
                    "{step}: {}",
                    String::from_utf8_lossy(&output.stderr)
                );
            }
        };
        let received = |expected: &[u8]| {
            for _ in 0..250 {
                if std::fs::read(&out).unwrap_or_default() == expected {
                    return;
                }
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            panic!(
                "pane received {:?}, wanted {:?}",
                std::fs::read(&out),
                expected
            );
        };
        deliver(Input::Send {
            text: "it's $(not run) -x".into(),
        });
        received(b"it's $(not run) -x\n");
        // Text that looks like an option is still text.
        deliver(Input::Send {
            text: "--help".into(),
        });
        received(b"it's $(not run) -x\n--help\n");
        deliver(Input::RequestStop);
        deliver(Input::Send {
            text: "two\nlines".into(),
        });
        // Escape stays in the line the agent has not finished reading; a bracketed paste keeps its newline as text.
        received(b"it's $(not run) -x\n--help\n\x1btwo\nlines\n");
        // A dialog answer reaches the pane as the keys a person presses: Zellij writes the arrows for this pane's cursor-key mode, and a typed
        // answer is its line and Enter.
        deliver(Input::pick_for_test(2, false));
        deliver(Input::Select { option: 2, of: 3 });
        deliver(Input::pick_for_test(0, true));
        deliver(Input::Type {
            text: "-x it's".into(),
        });
        received(b"it's $(not run) -x\n--help\n\x1btwo\nlines\n\x1b[B\x1b[B2\n-x it's\n");
        // Codex's async keys arrive as the bytes its terminal reads for them; the typed line carries no Enter of its own.
        for input in Input::async_key_cases_for_test() {
            deliver(input);
        }
        deliver(Input::pick_for_test(0, true));
        received(b"it's $(not run) -x\n--help\n\x1btwo\nlines\n\x1b[B\x1b[B2\n-x it's\n\x1b[1;2D\x1b[1;2C\x1d\x15\x05Lime\n");
        // A session that is gone takes nothing, even while two longer-named ones run and Zellij exits 0: the write and the
        // pane list are both told apart from a delivery, and no pane of another session is written.
        for suffix in ["-2", "-3"] {
            let other = run(&format!(
                "zellij attach --create-background {}",
                quote(&format!("{name}{suffix}"))
            ));
            assert!(other.status.success(), "{other:?}");
        }
        let ended = Target {
            zellij_session: name[..name.len() - 1].into(),
            ..target(agent)
        };
        let step = steps(
            &ended,
            &Input::Send {
                text: "stray".into(),
            },
        )
        .unwrap();
        let output = run(&step[0]);
        assert!(
            !output.status.success() || !took(&output.stdout),
            "{output:?}"
        );
        let listed = run(&list_command(&ended));
        assert!(
            !listed.status.success()
                || ready(&String::from_utf8_lossy(&listed.stdout), &ended).is_err(),
            "{listed:?}"
        );
        assert_ne!(run(&insert_command(&ended, "stray")).status.code(), Some(0));
        for suffix in ["-2", "-3"] {
            let session = quote(&format!("{name}{suffix}"));
            let screen = run(&format!(
                "zellij --session={session} action dump-screen --pane-id terminal_0"
            ));
            assert!(!String::from_utf8_lossy(&screen.stdout).contains("stray"));
            run(&format!("zellij kill-session -- {session}"));
        }
        assert!(!std::fs::read_to_string(&out).unwrap().contains("stray"));
        // The screen read prints the viewport of the agent's own pane: a fixture Codex draws a question and the read gets its rows back.
        let draw = |script: &str| {
            let codex = temp.join("codex");
            std::fs::write(&codex, script).unwrap();
            std::fs::set_permissions(&codex, std::os::unix::fs::PermissionsExt::from_mode(0o755))
                .unwrap();
            let pane = run(&format!(
                "zellij --session={} run --name codex -- {}",
                quote(&name),
                quote(codex.to_str().unwrap())
            ));
            let pane = String::from_utf8(pane.stdout).unwrap();
            Target {
                agent: "codex".into(),
                ..target(
                    pane.trim()
                        .strip_prefix("terminal_")
                        .unwrap()
                        .parse()
                        .unwrap(),
                )
            }
        };
        let asker = draw(
            "#!/bin/sh\nprintf '  Question 1/1 (1 unanswered)\\n  Which color?\\n\\n  › 1. Red  Choose red.\\n    2. Green  Choose green.\\n\\n  esc to interrupt\\n'\nsleep 600\n",
        );
        let mut rows = Vec::new();
        for _ in 0..250 {
            rows = HostScreen::parse(&String::from_utf8_lossy(
                &run(&screen_command(&asker)).stdout,
            ))
            .rows;
            // The whole last row, not a piece of it. It is short enough to fit the narrowest pane, because Zellij 0.45 drops the space at the wrap of a longer line.
            if rows
                .iter()
                .any(|row| row.trim_end() == "  esc to interrupt")
            {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        let text = |row: &str| rows.iter().any(|line| line.trim_end() == row);
        assert!(text("  Question 1/1 (1 unanswered)"), "{rows:?}");
        assert!(text("  › 1. Red  Choose red."), "{rows:?}");
        assert!(text("  esc to interrupt"), "{rows:?}");
        // The composer text goes into the agent's own box: Ctrl+U (byte 21) three times for a one-line box, then one bracketed paste with no Enter. The
        // fixture reads raw bytes and turns bracketed paste on, as the agent's TUI does.
        std::fs::create_dir(temp.join("raw")).unwrap();
        let raw_out = temp.join("raw-received");
        let raw = temp.join("raw/claude");
        std::fs::write(
            &raw,
            format!(
                "#!/bin/sh\n{}",
                Real::stand_in_script("raw -echo", &raw_out)
            ),
        )
        .unwrap();
        std::fs::set_permissions(&raw, std::os::unix::fs::PermissionsExt::from_mode(0o755))
            .unwrap();
        let boxed: u32 = String::from_utf8(
            run(&format!(
                "zellij --session={} run --name box -- {}",
                quote(&name),
                quote(raw.to_str().unwrap())
            ))
            .stdout,
        )
        .unwrap()
        .trim()
        .strip_prefix("terminal_")
        .unwrap()
        .parse()
        .unwrap();
        rig.await_stand_in(boxed);
        let mut verdict = Err(invalid());
        for _ in 0..250 {
            verdict = ready(&listing(), &target(boxed));
            if verdict.is_ok() {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        verdict.unwrap();
        let mut host_calls = steps(
            &target(boxed),
            &Input::Clear {
                lines: 1,
                end: false,
                paste: false,
            },
        )
        .unwrap();
        host_calls.push(insert_command(&target(boxed), "-x it's $(no)\ntwo"));
        for step in host_calls {
            let output = run(&step);
            assert!(
                output.status.success(),
                "{step}: {}",
                String::from_utf8_lossy(&output.stderr)
            );
        }
        let wanted = b"\x15\x15\x15\x1b[200~-x it's $(no)\ntwo\x1b[201~";
        for _ in 0..250 {
            if std::fs::read(&raw_out).unwrap_or_default() == wanted {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        assert_eq!(std::fs::read(&raw_out).unwrap(), wanted);
        // The caret and faint style Zellij reports for an "Other" row are enough to tell it is empty.
        let asker = draw(
            "#!/bin/sh\nstty -echo -icanon\nprintf '\\033[2J\\033[H\\342\\200\\242 Queued follow-up inputs\\r\\n\\r\\n  Which?\\r\\n\\r\\n    1. Red\\r\\n  \\342\\200\\272 2. \\033[2mOther\\033[m\\r\\n\\r\\n  enter submit   ^] skip\\r\\n  shift+\\342\\206\\222 main prompt\\033[6;8H'\nsleep 600\n",
        );
        let question = [
            "• Queued follow-up inputs",
            "",
            "  Which?",
            "",
            "    1. Red",
            "  › 2. Other",
            "",
            "  enter submit   ^] skip",
            "  shift+→ main prompt",
        ]
        .map(str::to_owned);
        let mut proof = None;
        for _ in 0..250 {
            let before = String::from_utf8(run(&list_command(&asker)).stdout).unwrap();
            let dump = run(&screen_command_with_style(&asker, true)).stdout;
            let after = String::from_utf8(run(&list_command(&asker)).stdout).unwrap();
            proof = other_row(
                &before,
                &String::from_utf8_lossy(&dump),
                &after,
                &asker,
                &question,
            );
            if proof.is_some() {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        let row = proof.expect("no proof of the Other row").1;
        assert!(row.value.is_empty() && row.at_end);
        // A pane running something else (a shell would take the prompt as a command) and a missing pane are refused.
        let other = String::from_utf8(
            run(&format!(
                "zellij --session={} run --name other -- sleep 600",
                quote(&name)
            ))
            .stdout,
        )
        .unwrap();
        let other: u32 = other
            .trim()
            .strip_prefix("terminal_")
            .unwrap()
            .parse()
            .unwrap();
        for pane in [other, agent + 50] {
            let mut kind = String::new();
            for _ in 0..250 {
                kind = ready(&listing(), &target(pane))
                    .unwrap_err()
                    .kind()
                    .to_string();
                if pane != other || kind == "zellij_chat_stale" {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            assert_eq!(kind, "zellij_chat_stale", "{pane}");
        }
    }
}
