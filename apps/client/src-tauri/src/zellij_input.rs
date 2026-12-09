//! Agent input for a Zellij session.
//!
//! Zellij can write to one named pane (`--pane-id terminal_N`) whatever is focused, so the pane of the followed agent takes
//! the message through Zellij's own `action` commands. There is no guard on the host: this side re-reads the pane list and
//! sends only to a live terminal pane of that session whose foreground process is the agent, then types the text and
//! presses Enter as two separate calls. The check and the write are different host calls, so a pane replaced between them
//! is the one window left open, as for stock Herdr. A failure of the first write proves nothing was typed; a failure after
//! it is reported as unconfirmed.
//!
//! A dialog answer is the keys a person presses (an option's digit, Up, Down, Enter) sent with Zellij's own `send-keys`, which
//! encodes an arrow for the cursor-key mode of that pane, or one typed line and its Enter. `zellij_agent_screen` reads the
//! pane's own viewport (`dump-screen`) so the Agent view can show the dialog that is open and read the highlight back between
//! keys; it grants nothing.
use crate::agent_screen::HostScreen;
use crate::herdr_stock_input::{agent_input_command, agent_screen_command, run_agent_input};
use crate::ssh::{self, quote, Result, Session, SshError};
use crate::{
    app_lock::AccessLease,
    tmux_jump::chat::{Input, RewindKey, SEND_MAX},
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
            && matches!(self.agent.as_str(), "claude" | "codex")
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
/// Zellij numbers terminal and plugin panes separately; only a live terminal pane running the agent takes input.
fn ready(listing: &str, target: &Target) -> Result<()> {
    let panes: serde_json::Value = serde_json::from_str(listing).map_err(|_| invalid())?;
    let pane = panes
        .as_array()
        .ok_or_else(invalid)?
        .iter()
        .find(|row| row["id"] == target.pane && row["is_plugin"] == false);
    match pane {
        Some(row) if row["exited"] != false || row["is_held"] == true => {
            Err(stale("The Zellij pane of this agent has exited"))
        }
        Some(row)
            if row["pane_command"]
                .as_str()
                .is_some_and(|c| runs_agent(c, &target.agent)) =>
        {
            Ok(())
        }
        Some(_) => Err(stale("The Zellij pane no longer runs this agent")),
        None => Err(stale("The Zellij pane of this agent is gone")),
    }
}
/// The one or two host calls of an input, in order. Escape is the byte 27, Enter the byte 13. Long pastes and mode keys have
/// no Zellij profile and stay in the terminal.
fn steps(target: &Target, input: &Input) -> Option<Vec<String>> {
    let pane = target.pane_arg();
    let enter = target.action(&format!("write {pane} 13"));
    match input {
        // Rewind is Codex's: its keys are never sent to another agent's pane.
        Input::Rewind { .. } if target.agent != "codex" => None,
        // A typed answer is one validated line: it goes in like a prompt, line and Enter.
        Input::Send { text } | Input::Type { text } => {
            // A multi-line prompt goes in as one bracketed paste, so its newlines are not Enter; a line is typed.
            let verb = if text.contains(['\n', '\t']) {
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
            key: RewindKey::Open,
            ..
        } => Some(vec![target.action(&format!("write {pane} 27"))]),
        // Side by side options need Left and Right, which no Zellij dialog was recorded to take: they stay in the terminal.
        Input::Pick { across: true, .. } => None,
        // Named keys, not bytes: Zellij writes an arrow as the pane's program asked for it (`ESC [ B`, or `ESC O B` in application mode).
        Input::Select { .. } | Input::Submit { .. } | Input::Pick { .. } | Input::Rewind { .. } => {
            Some(vec![target.action(&format!(
                "send-keys {pane} {}",
                input.dialog_keys().join(" ").to_lowercase()
            ))])
        }
        // The composer text goes into the agent's own box without Enter: one bracketed paste, and Ctrl+U (byte 21) to empty it first.
        Input::Insert { text } if text.len() <= SEND_MAX => Some(vec![
            target.action(&format!("paste {pane} -- {}", quote(text)))
        ]),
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

/// The host call that prints the viewport of the one pane the target names, with its styles (`--ansi`) when asked: they say which
/// text is faint, a suggested prompt (#4121).
fn screen_command(target: &Target, styled: bool) -> String {
    let ansi = if styled { "--ansi " } else { "" };
    target.action(&format!("dump-screen {ansi}{}", target.pane_arg()))
}
/// Re-reads the session's panes and proves the target is a live terminal pane running the agent. Nothing is written yet: a host
/// that does not answer, or a session that is gone, is a plain refusal.
async fn live(session: &Session, lease: &AccessLease, target: &Target) -> Result<()> {
    let listing = ssh::exec_for_access(session, list_command(target), lease)
        .await
        .map_err(|error| match error.kind() {
            "remote_command_failed" => stale(error.message()),
            _ => error,
        })?;
    ready(&listing, target)
}

pub(crate) async fn deliver(
    session: &Session,
    lease: &AccessLease,
    target: &Target,
    input: &Input,
) -> Result<()> {
    let steps = steps(target, input)
        .filter(|_| target.valid() && input.validate().is_ok())
        .ok_or_else(invalid)?;
    live(session, lease, target).await?;
    for (index, step) in steps.into_iter().enumerate() {
        ssh::exec_for_access(session, step, lease)
            .await
            .map_err(|error| match (index, error.kind()) {
                // Zellij's own refusal of the first write, before the text left this host call.
                (0, "remote_command_failed") => {
                    SshError::new("zellij_chat_rejected", error.message())
                }
                _ => unconfirmed(),
            })?;
    }
    Ok(())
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
    let output = match ssh::exec_for_access(session, screen_command(target, true), lease).await {
        Err(error) if error.kind() == "remote_command_failed" => {
            ssh::exec_for_access(session, screen_command(target, false), lease).await?
        }
        read => read?,
    };
    Ok(HostScreen::parse(&output))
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
        ] {
            assert_eq!(
                steps(&target(), &input).unwrap(),
                [format!(
                    "zellij --session='it'\\''s' action send-keys --pane-id terminal_7 {keys}"
                )]
            );
        }
        // Options side by side (OpenCode's buttons) need Left and Right, which no Zellij dialog was recorded to take.
        let across = Input::Pick {
            rows: 1,
            enter: true,
            space: false,
            across: true,
            seen: vec![],
        };
        assert!(steps(&target(), &across).is_none());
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
        // The composer text goes into the box as one paste without Enter, and Ctrl+U (byte 21) empties it first: once per line, once per break, once more.
        assert_eq!(
            steps(
                &target(),
                &Input::Insert {
                    text: "two\nlines".into()
                }
            )
            .unwrap(),
            ["zellij --session='it'\\''s' action paste --pane-id terminal_7 -- 'two\nlines'"]
        );
        assert_eq!(
            steps(
                &target(),
                &Input::Clear {
                    lines: 2,
                    end: false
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
                    end: true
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
        // Long pastes and the mode key have no Zellij profile and never reach the host.
        for input in [
            Input::SendLong { text: "x".into() },
            Input::Insert {
                text: "x".repeat(SEND_MAX + 1),
            },
            Input::CycleMode {},
        ] {
            assert_eq!(steps(&target(), &input), None);
        }
    }
    #[test]
    fn the_screen_command_reads_only_the_one_pane_the_target_names() {
        assert_eq!(
            screen_command(&target(), false),
            "zellij --session='it'\\''s' action dump-screen --pane-id terminal_7"
        );
        assert_eq!(
            screen_command(&target(), true),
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
        for broken in ["", "{}", "not json"] {
            assert_eq!(
                ready(broken, &at(7)).unwrap_err().kind(),
                "zellij_chat_invalid"
            );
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
    #[cfg(unix)]
    #[test]
    #[ignore = "requires zellij on PATH; runs an isolated background session with a fixture agent"]
    fn real_zellij_pane_takes_one_delivery_of_a_prompt_and_of_stop_and_refuses_a_shell_or_missing_pane(
    ) {
        use std::process::Command;
        let temp = tempfile::tempdir().unwrap();
        let name = format!("ls-{}", uuid::Uuid::new_v4().simple());
        let config = temp.path().join("config.kdl");
        std::fs::write(
            &config,
            "show_release_notes false\nshow_startup_tips false\n",
        )
        .unwrap();
        let run = |text: &str| {
            let mut command = Command::new("sh");
            command
                .arg("-c")
                .arg(text)
                .current_dir(temp.path())
                .env("TERM", "xterm-256color");
            for key in [
                "XDG_RUNTIME_DIR",
                "XDG_CACHE_HOME",
                "XDG_CONFIG_HOME",
                "HOME",
            ] {
                command.env(key, temp.path());
            }
            command
                .env_remove("ZELLIJ")
                .env_remove("ZELLIJ_SESSION_NAME")
                .env_remove("ZELLIJ_PANE_ID");
            command.output().unwrap()
        };
        struct Server<'a>(String, &'a dyn Fn(&str) -> std::process::Output);
        impl Drop for Server<'_> {
            fn drop(&mut self) {
                (self.1)(&format!("zellij kill-session -- {}", quote(&self.0)));
            }
        }
        let _server = Server(name.clone(), &run);
        let started = run(&format!(
            "zellij --config {} attach --create-background {}",
            quote(config.to_str().unwrap()),
            quote(&name)
        ));
        assert!(
            started.status.success(),
            "{}",
            String::from_utf8_lossy(&started.stderr)
        );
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
        let out = temp.path().join("received");
        let script = temp.path().join("claude");
        std::fs::write(
            &script,
            format!(
                "#!/bin/sh\nstty -echo\ncat > {}\n",
                quote(out.to_str().unwrap())
            ),
        )
        .unwrap();
        std::fs::set_permissions(&script, std::os::unix::fs::PermissionsExt::from_mode(0o755))
            .unwrap();
        // The session answers `run` with nothing while it is still settling its first pane; the pane id is what it
        // prints once the pane exists, so wait for that and say what it printed if it never does.
        let mut answer = None;
        let mut last = None;
        for _ in 0..250 {
            let output = run(&format!(
                "zellij --session={} run --name agent -- {}",
                quote(&name),
                quote(script.to_str().unwrap())
            ));
            let text = String::from_utf8_lossy(&output.stdout).trim().to_owned();
            if let Some(id) = text
                .strip_prefix("terminal_")
                .and_then(|id| id.parse::<u32>().ok())
            {
                answer = Some(id);
                break;
            }
            last = Some((
                output.status,
                text,
                String::from_utf8_lossy(&output.stderr).into_owned(),
            ));
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        let agent: u32 = answer.unwrap_or_else(|| {
            panic!("zellij never printed the agent pane id; last run: {last:?}")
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
                    output.status.success(),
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
        // answer is its line and Enter. The terminal holds them until the Enter, as it holds any line.
        deliver(Input::pick_for_test(2, false));
        deliver(Input::Select { option: 2, of: 3 });
        deliver(Input::pick_for_test(0, true));
        deliver(Input::Type {
            text: "-x it's".into(),
        });
        received(b"it's $(not run) -x\n--help\n\x1btwo\nlines\n\x1b[B\x1b[B2\n-x it's\n");
        // The screen read prints the viewport of the agent's own pane: a fixture Codex draws a question and the read gets its rows back.
        let codex = temp.path().join("codex");
        std::fs::write(
            &codex,
            "#!/bin/sh\nprintf '  Question 1/1 (1 unanswered)\\n  Which color?\\n\\n  › 1. Red  Choose red.\\n    2. Green  Choose green.\\n\\n  esc to interrupt\\n'\nsleep 600\n",
        )
        .unwrap();
        std::fs::set_permissions(&codex, std::os::unix::fs::PermissionsExt::from_mode(0o755))
            .unwrap();
        let drawn: u32 = String::from_utf8(
            run(&format!(
                "zellij --session={} run --name codex -- {}",
                quote(&name),
                quote(codex.to_str().unwrap())
            ))
            .stdout,
        )
        .unwrap()
        .trim()
        .strip_prefix("terminal_")
        .unwrap()
        .parse()
        .unwrap();
        let asker = Target {
            agent: "codex".into(),
            ..target(drawn)
        };
        let mut rows = Vec::new();
        for _ in 0..250 {
            rows = HostScreen::parse(&String::from_utf8_lossy(
                &run(&screen_command(&asker, false)).stdout,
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
        std::fs::create_dir(temp.path().join("raw")).unwrap();
        let raw_out = temp.path().join("raw-received");
        let raw = temp.path().join("raw/claude");
        std::fs::write(
            &raw,
            format!(
                "#!/bin/sh\nstty raw -echo\nprintf '\\033[?2004h'\ncat > {}\n",
                quote(raw_out.to_str().unwrap())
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
        let mut verdict = Err(invalid());
        for _ in 0..250 {
            verdict = ready(&listing(), &target(boxed));
            if verdict.is_ok() && std::fs::metadata(&raw_out).is_ok() {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        verdict.unwrap();
        for input in [
            Input::Clear {
                lines: 1,
                end: false,
            },
            Input::Insert {
                text: "-x it's $(no)\ntwo".into(),
            },
        ] {
            for step in steps(&target(boxed), &input).unwrap() {
                let output = run(&step);
                assert!(
                    output.status.success(),
                    "{step}: {}",
                    String::from_utf8_lossy(&output.stderr)
                );
            }
        }
        let wanted = b"\x15\x15\x15\x1b[200~-x it's $(no)\ntwo\x1b[201~";
        for _ in 0..250 {
            if std::fs::read(&raw_out).unwrap_or_default() == wanted {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        assert_eq!(std::fs::read(&raw_out).unwrap(), wanted);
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
