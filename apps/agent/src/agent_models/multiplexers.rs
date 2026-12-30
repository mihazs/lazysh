//! Where a model switch types its keys. One `Pane` per multiplexer the companion can already write to and read from on this
//! host: tmux (`send-keys`, `capture-pane`), Zellij (`action send-keys`, `write-chars`, `dump-screen`) and Herdr (`pane send-keys`,
//! `send-text`, `read`). Every adapter takes its pane from `open`, so a new agent or multiplexer is one change here, not one per
//! adapter. The key set is the closed `Key` enum: a driver can only say those things, never a string from the caller.
//!
//! A pane is named by the id the agent's own hook report carries: `%7` (with an optional `tmux:<label>` server), `zellij:<session>:<n>`
//! or `herdr:<session>:<pane id>`. Anything else (rmux, which has no verified binary here, and a terminal lazysh starts itself,
//! whose bytes only the app can write) has no input path and stays read-only.
use super::claude::{Key, Pane, TmuxPane};
use super::Target;
use crate::{Error, Result};
use std::process::Command;

/// The pane a model switch drives, named but not yet opened.
enum Route<'a> {
    Tmux {
        label: Option<&'a str>,
        pane: &'a str,
    },
    Zellij {
        session: &'a str,
        pane: u32,
    },
    Herdr {
        session: &'a str,
        pane: &'a str,
    },
}

fn route(target: &Target) -> Option<Route<'_>> {
    let id = target.pane_id.as_deref()?;
    let server = target.server.as_deref();
    if id.starts_with('%') {
        let label = match server {
            None => None,
            Some(server) => Some(server.strip_prefix("tmux:")?),
        };
        return Some(Route::Tmux { label, pane: id });
    }
    // A Zellij or Herdr pane names its own session; a server label beside it is a mistake, not a second route.
    if server.is_some() {
        return None;
    }
    if let Some(rest) = id.strip_prefix("zellij:") {
        let (session, pane) = rest.rsplit_once(':')?;
        return Some(Route::Zellij {
            session,
            pane: pane.parse().ok()?,
        });
    }
    let (session, pane) = id.strip_prefix("herdr:")?.split_once(':')?;
    Some(Route::Herdr { session, pane })
}

/// Whether the pane has an input path, without touching it: what the capability record says.
pub(super) fn has_input_path(target: &Target) -> bool {
    route(target).is_some()
}

/// The pane to drive, or none when it has no input path or is not a live terminal pane any more.
pub(super) fn open(target: &Target) -> Result<Option<Box<dyn Pane + '_>>> {
    Ok(match route(target) {
        None => None,
        Some(Route::Tmux { label, pane }) => Some(Box::new(TmuxPane { label, pane })),
        Some(Route::Zellij { session, pane }) => {
            let pane = ZellijPane {
                session: format!("--session={session}"),
                pane,
            };
            pane.live()?.then(|| Box::new(pane) as Box<dyn Pane>)
        }
        Some(Route::Herdr { session, pane }) => Some(Box::new(HerdrPane {
            session: format!("--session={session}"),
            pane,
        })),
    })
}
impl Pane for Box<dyn Pane + '_> {
    fn screen(&mut self) -> Result<Vec<String>> {
        (**self).screen()
    }
    fn key(&mut self, key: Key) -> Result<()> {
        (**self).key(key)
    }
    fn styled(&mut self) -> Result<Vec<String>> {
        (**self).styled()
    }
    fn type_line(&mut self, line: &str) -> Result<()> {
        (**self).type_line(line)
    }
}

/// What one key is on the wire: fixed text typed as characters, or a key a person presses, which the multiplexer encodes for the
/// pane's own keyboard mode (an arrow is `ESC [ B` or `ESC O B`, whichever the program asked for).
enum Input {
    Text(&'static str),
    Named(&'static str),
}

fn run(command: &mut Command) -> Result<Vec<u8>> {
    let output = command.output()?;
    if output.status.success() {
        Ok(output.stdout)
    } else {
        Err(Error::InvalidArgument)
    }
}
fn rows(bytes: &[u8]) -> Vec<String> {
    String::from_utf8_lossy(bytes)
        .lines()
        .map(|line| line.trim_end().to_owned())
        .collect()
}

/// A terminal pane of a Zellij session. `--session=<name>` is one argument, so a name can never read as an option.
struct ZellijPane {
    session: String,
    pane: u32,
}
impl ZellijPane {
    fn action(&self) -> Command {
        let mut command = Command::new("zellij");
        command.args([self.session.as_str(), "action"]);
        command
    }
    /// `dump-screen` and `write` of a pane that is gone, or a plugin, answer with nothing and success, so the pane list is the proof
    /// that this is a live terminal pane before a key is typed.
    fn live(&self) -> Result<bool> {
        let mut command = self.action();
        let listing = run(command.args(["list-panes", "--json", "--command"]))?;
        let panes: serde_json::Value =
            serde_json::from_slice(&listing).map_err(|_| Error::InvalidArgument)?;
        Ok(panes.as_array().is_some_and(|panes| {
            panes.iter().any(|pane| {
                pane["id"] == self.pane
                    && pane["is_plugin"] == false
                    && pane["exited"] == false
                    && pane["is_held"] != true
            })
        }))
    }
}
impl ZellijPane {
    fn dump(&self, style: &[&str]) -> Result<Vec<String>> {
        let mut command = self.action();
        let pane = format!("terminal_{}", self.pane);
        Ok(rows(&run(command
            .args(["dump-screen", "--pane-id", &pane])
            .args(style))?))
    }
}
impl Pane for ZellijPane {
    fn screen(&mut self) -> Result<Vec<String>> {
        self.dump(&[])
    }
    fn styled(&mut self) -> Result<Vec<String>> {
        self.dump(&["--ansi"])
    }
    fn key(&mut self, key: Key) -> Result<()> {
        let pane = format!("terminal_{}", self.pane);
        let mut command = self.action();
        // `send-keys "Alt s"` never reached Kimi Code, which asks for the kitty keyboard protocol Zellij speaks (0.46.0):
        // write that protocol's own bytes for it, `CSI 115;3u`.
        if matches!(key, Key::SessionOnlyAlt) {
            command.args(["write", "--pane-id", &pane]);
            command.args(["27", "91", "49", "49", "53", "59", "51", "117"]);
            return run(&mut command).map(drop);
        }
        match input(key, "enter", "esc", "ctrl u") {
            Input::Text(text) => command.args(["write-chars", "--pane-id", &pane, "--", text]),
            Input::Named(name) => command.args(["send-keys", "--pane-id", &pane, name]),
        };
        run(&mut command).map(drop)
    }
    fn type_line(&mut self, line: &str) -> Result<()> {
        let pane = format!("terminal_{}", self.pane);
        let mut command = self.action();
        run(command.args(["write-chars", "--pane-id", &pane, "--", line])).map(drop)
    }
}

/// A pane of a running Herdr session.
struct HerdrPane<'a> {
    session: String,
    pane: &'a str,
}
impl HerdrPane<'_> {
    fn herdr(&self, args: &[&str]) -> Result<Vec<u8>> {
        run(Command::new("herdr").arg(&self.session).args(args))
    }
}
impl HerdrPane<'_> {
    fn read(&self, format: &str) -> Result<Vec<String>> {
        let args = [
            "pane", "read", self.pane, "--source", "visible", "--format", format,
        ];
        Ok(rows(&self.herdr(&args)?))
    }
}
impl Pane for HerdrPane<'_> {
    fn screen(&mut self) -> Result<Vec<String>> {
        self.read("text")
    }
    fn styled(&mut self) -> Result<Vec<String>> {
        self.read("ansi")
    }
    fn key(&mut self, key: Key) -> Result<()> {
        let pane = self.pane;
        match input(key, "enter", "esc", "ctrl+u") {
            Input::Text(text) => self.herdr(&["pane", "send-text", pane, text]),
            Input::Named(name) => self.herdr(&["pane", "send-keys", pane, name]),
        }
        .map(drop)
    }
    fn type_line(&mut self, line: &str) -> Result<()> {
        self.herdr(&["pane", "send-text", self.pane, line])
            .map(drop)
    }
}

/// The key set, once: only the names of Enter, Escape and Ctrl-U differ between Zellij and Herdr.
fn input(key: Key, enter: &'static str, escape: &'static str, clear: &'static str) -> Input {
    match key {
        Key::OpenModel => Input::Text("/model"),
        Key::OpenSubagents => Input::Text("/subagents"),
        Key::SessionOnly => Input::Text("s"),
        Key::OpenThinking => Input::Text("/thinking"),
        Key::SessionOnlyAlt => Input::Named("alt+s"),
        Key::Enter => Input::Named(enter),
        Key::Escape => Input::Named(escape),
        Key::ClearLine => Input::Named(clear),
        Key::Up => Input::Named("up"),
        Key::Down => Input::Named("down"),
        Key::Left => Input::Named("left"),
        Key::Right => Input::Named("right"),
    }
}
