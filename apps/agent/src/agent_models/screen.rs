//! The adapter shared by agents whose model list exists only in their own `/model` dialog and whose session has no other way
//! in (Kimi Code, Pi). Both the list and a switch drive that dialog with the closed key set. Nothing is typed unless the screen
//! is the agent's own idle one (an empty prompt box, no turn, no dialog), which is also what proves the pane still runs it: the
//! app binds these panes by the program a multiplexer says they run, not by a report.
use super::claude::{wait, Key, Pane, MOVED, WAIT};
use super::{
    multiplexers, Capability, Change, Model, ModelAdapter, ModelAgent, ModelList, Observed,
    Outcome, Target,
};
use crate::{Error, Result};
use std::{fmt::Write, marker::PhantomData, thread::sleep, time::Duration};

const MECHANISM: &str = "paneModelDialog";
/// The app drops a longer list.
pub(super) const MAX_MODELS: usize = 64;
const SETTLE: Duration = Duration::from_millis(300);

/// One of the fixed refusal words of `set-model`.
pub(super) type Walk<T> = Result<std::result::Result<T, &'static str>>;

pub(super) struct Listed {
    pub models: Vec<Model>,
    /// What the session uses: after a switch, the agent's own read-back.
    pub current: Observed,
}

pub(super) trait ScreenAgent {
    const AGENT: ModelAgent;
    /// The prompt box is empty, no turn runs and nothing is open over it.
    const IDLE: fn(&[String]) -> bool;
    const DIALOG_OPEN: fn(&[String]) -> bool;
    /// Lists the models, or switches to the one `want` names. Dialogs it leaves open are closed by the caller.
    fn walk<P: Pane>(pane: &mut P, want: Option<&Change>) -> Walk<Listed>;
}

/// Leaves whatever dialog this walk opened, one Escape per screen.
pub(super) fn leave<P: Pane>(pane: &mut P, open: fn(&[String]) -> bool) -> Result<()> {
    for _ in 0..3 {
        if !open(&pane.screen()?) {
            break;
        }
        pane.key(Key::Escape)?;
        wait(pane, MOVED, |screen| !open(screen))?;
    }
    Ok(())
}

/// Types a slash command, waits until the prompt box holds exactly it, and only then presses Enter.
pub(super) fn open_dialog<P: Pane, D>(
    pane: &mut P,
    key: Key,
    command: &str,
    input: fn(&[String]) -> Option<String>,
    parse: fn(&[String]) -> Option<D>,
) -> Result<Option<D>> {
    pane.key(key)?;
    if wait(pane, WAIT, |screen| {
        input(screen).as_deref() == Some(command)
    })?
    .is_some()
    {
        // An Enter sent in the same breath as the text can be taken for a pasted newline.
        sleep(SETTLE);
        pane.key(Key::Enter)?;
        if let Some(screen) = wait(pane, WAIT, |screen| parse(screen).is_some())? {
            return Ok(parse(&screen));
        }
    }
    pane.key(Key::ClearLine)?;
    Ok(None)
}

/// Presses `key` and reads the dialog it changed to; none when it did not move (the end of a list that does not wrap).
pub(super) fn moved<P: Pane, D: PartialEq>(
    pane: &mut P,
    key: Key,
    before: &D,
    parse: fn(&[String]) -> Option<D>,
) -> Result<Option<D>> {
    pane.key(key)?;
    let screen = wait(pane, MOVED, |screen| {
        parse(screen).is_some_and(|dialog| dialog != *before)
    })?;
    Ok(screen.and_then(|screen| parse(&screen)))
}

/// A list id made of an agent's own names, which may hold spaces: every byte the app would not send back is percent-encoded.
pub(super) fn id(name: &str, provider: &str) -> String {
    let mut id = String::new();
    for byte in format!("{provider}/{name}").bytes() {
        if byte.is_ascii_graphic() && byte != b'%' {
            id.push(char::from(byte));
        } else {
            let _ = write!(id, "%{byte:02X}");
        }
    }
    id
}

fn run<A: ScreenAgent, P: Pane>(pane: &mut P, want: Option<&Change>) -> Walk<Listed> {
    if !(A::IDLE)(&pane.screen()?) {
        return Ok(Err("pane_busy"));
    }
    let walked = A::walk(pane, want)?;
    leave(pane, A::DIALOG_OPEN)?;
    Ok(walked)
}

fn list_on<A: ScreenAgent, P: Pane>(pane: &mut P) -> Result<ModelList> {
    let listed = match run::<A, P>(pane, None)? {
        Ok(listed) => listed,
        // The list only exists on the agent's own screen: while it works or holds a draft there is nothing to read.
        Err("pane_busy") => return Err(Error::Device("PaneBusy")),
        Err(_) => return Err(Error::Device("ModelDialogUnreadable")),
    };
    let capability = Capability {
        version: 1,
        can_model: true,
        can_effort: true,
        mid_turn: "refuse",
        mechanism: MECHANISM,
        read_only: None,
    };
    let mut list = ModelList::new(A::AGENT, Some("modelDialog"), listed.models, capability);
    list.current = Some(listed.current);
    Ok(list)
}

pub(super) fn set_on<A: ScreenAgent, P: Pane>(pane: &mut P, change: &Change) -> Result<Outcome> {
    Ok(match run::<A, P>(pane, Some(change))? {
        Ok(listed) => Outcome::applied(listed.current),
        Err(reason) => Outcome::refused(reason, None),
    })
}

pub(super) struct Screen<A>(pub PhantomData<A>);
impl<A: ScreenAgent> ModelAdapter for Screen<A> {
    fn list(&self, target: &Target) -> Result<ModelList> {
        match multiplexers::open(target)? {
            Some(mut pane) => list_on::<A, _>(&mut pane),
            None => Ok(ModelList::new(
                A::AGENT,
                None,
                Vec::new(),
                Capability::read_only(MECHANISM, "no_input_path"),
            )),
        }
    }

    fn set(&self, target: &Target, change: &Change) -> Result<Outcome> {
        if change.model.is_none() {
            return Ok(Outcome::refused("unknown_model", None));
        }
        match multiplexers::open(target)? {
            Some(mut pane) => set_on::<A, _>(&mut pane, change),
            None => Ok(Outcome::refused("no_input_path", None)),
        }
    }
}

#[cfg(test)]
pub(super) mod recorded {
    /// A screen recorded from the real program, as a multiplexer reads it.
    pub fn screen(name: &str) -> Vec<String> {
        let path = format!("{}/tests/fixtures/{name}.txt", env!("CARGO_MANIFEST_DIR"));
        std::fs::read_to_string(path)
            .expect("a recorded screen")
            .lines()
            .map(|line| line.trim_end().to_owned())
            .collect()
    }
}
