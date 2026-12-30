//! Proof that the agent of a plain session owns the session's own terminal (#1422).
//!
//! A plain SSH shell and a local session have no multiplexer pane, so the session's PTY is the only place input can go,
//! and it reaches the agent only while the agent's process group is that PTY's foreground group. The companion records
//! the agent's terminal, process group and start time (`paneTty`); this reads the group leader's `/proc/<pgrp>/stat` on
//! the host and reports whether, right now, the leader is the same process, sits on the same terminal the session's own
//! shell owns, and is that terminal's foreground group. It grants nothing: a writer proves again right before it writes,
//! and the proof and a later write are two calls, so a foreground change between them stays a window (see
//! `docs/chat-terminal-input.md`).
//!
//! `pty_agent_input` is the first writer, for a local session: the session's PTY writer thread itself proves the same
//! thing from `/proc` right before every write to the PTY master, so the write is delivery to the master (not queue
//! admission) and the foreground check and the write run back to back on that thread. What stays open is the window
//! between that check and the kernel handing the bytes to the group that is foreground then. An SSH session has no writer
//! on the host: each step is proved there and then queued with a receipt, so the window there is a network round trip. A
//! Mosh or ET terminal can deliver keystrokes long after they were typed and refuses.
//!
//! The session's terminal is read from the PTY master for a local session. For a terminal New agent launched over SSH it is
//! the one of the connection that carries its `LAZYSH_TERMINAL`; for any other SSH session the one terminal the processes of
//! the session's own connection hold, for Mosh the one below the `mosh-server` its bootstrap reported, for ET the one below
//! the `etterminal` its bootstrap marked, and more than one (or none) is an ambiguity that refuses. A Mosh session opened
//! straight into a multiplexer reports no server process, so it names no terminal and refuses.
use crate::{
    app_lock::AccessLease,
    host::{Cmd, Host},
    local::LocalState,
    ssh::{self, AccessResult, AppState, Result, SshError},
    terminal_input::{InputSequence, STEP_DELAY},
};
use lazysh_common::tty_device as device;
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use tauri::State;
use tokio::sync::oneshot;

/// The terminal the agent owns, as the companion recorded it (`paneTty` in the companion report).
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AgentTty {
    device: String,
    pgrp: u32,
    start: u64,
}

impl AgentTty {
    fn valid(&self) -> bool {
        let index = |digits: Option<&str>| {
            digits.is_some_and(|digits| {
                (1..=3).contains(&digits.len())
                    && digits.bytes().all(|byte| byte.is_ascii_digit())
                    && (digits == "0" || !digits.starts_with('0'))
            })
        };
        (index(self.device.strip_prefix("pts/")) || index(self.device.strip_prefix("tty")))
            && self.pgrp > 1
    }
}

/// Why a session cannot take input for the agent: a stable word the app maps to a message.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Refusal {
    /// The session names no terminal of its own (several PTYs under one session, no known server process, a non-Linux host).
    NoSessionTty,
    /// The agent is on another terminal than the session's shell.
    OtherTerminal,
    /// The agent's process group has no leader any more.
    Gone,
    /// A different process holds the group now: the start time changed or the leader is not the group's pid.
    Replaced,
    /// The agent's group is not the terminal's foreground group: a prompt typed now would reach something else.
    NotForeground,
}

#[derive(Serialize)]
pub struct Proof {
    bound: bool,
    reason: Option<Refusal>,
}

/// The fields of `/proc/<pid>/stat` the proof reads: pid, start time, terminal name and the terminal's foreground group.
struct Stat {
    pid: u32,
    start: u64,
    device: Option<String>,
    foreground: i64,
}

/// `comm` is parenthesised and may hold spaces and parentheses, so the numbered fields start after the last `)`.
fn parse_stat(text: &str) -> Option<Stat> {
    let end = text.rfind(')')?;
    let fields: Vec<&str> = text[end + 1..].split_whitespace().collect();
    Some(Stat {
        pid: text[..text.find(' ')?].parse().ok()?,
        start: fields.get(19)?.parse().ok()?,
        device: device(fields.get(4)?.parse().ok()?),
        foreground: fields.get(5)?.parse().ok()?,
    })
}

/// The writer's own copy of the proof: it reads the group leader from the host it runs on, right before a write.
pub(crate) struct Guard {
    agent: AgentTty,
    answer: oneshot::Sender<Delivery>,
}

/// What became of a guarded write, as the writer saw it.
#[derive(Serialize)]
pub struct Delivery {
    delivered: bool,
    /// Some bytes reached the PTY before the proof failed (a paste whose Enter was refused).
    partial: bool,
    reason: Option<Refusal>,
}

impl Guard {
    pub(crate) fn new(agent: AgentTty) -> (Self, oneshot::Receiver<Delivery>) {
        let (answer, receiver) = oneshot::channel();
        (Self { agent, answer }, receiver)
    }
    pub(crate) fn check(&self, session: Option<&str>) -> std::result::Result<(), Refusal> {
        let leader = std::fs::read_to_string(format!("/proc/{}/stat", self.agent.pgrp)).ok();
        prove(session, &self.agent, leader.as_deref())
    }
    /// Reports a refusal, or a write that went all the way; a write cut short by the session ending reports nothing.
    pub(crate) fn finish(self, refusal: Option<Refusal>, written: bool, complete: bool) {
        if refusal.is_some() || complete {
            let _ = self.answer.send(Delivery {
                delivered: refusal.is_none(),
                partial: refusal.is_some() && written,
                reason: refusal,
            });
        }
    }
}

/// Decides from the session's terminal and the group leader's stat, nothing else: a missing piece refuses.
fn prove(
    session: Option<&str>,
    agent: &AgentTty,
    leader: Option<&str>,
) -> std::result::Result<(), Refusal> {
    let session = session.ok_or(Refusal::NoSessionTty)?;
    if session != agent.device {
        return Err(Refusal::OtherTerminal);
    }
    let leader = leader.ok_or(Refusal::Gone)?;
    let stat = parse_stat(leader).ok_or(Refusal::Gone)?;
    if stat.pid != agent.pgrp || stat.start != agent.start {
        return Err(Refusal::Replaced);
    }
    if stat.device.as_deref() != Some(agent.device.as_str()) {
        return Err(Refusal::OtherTerminal);
    }
    if stat.foreground != i64::from(agent.pgrp) {
        return Err(Refusal::NotForeground);
    }
    Ok(())
}

/// Prints each terminal held below the session's root process, once. With no argument the root is the `sshd` process of the
/// connection this command runs on, found by climbing from this shell; with a pid it is that process, which must be a
/// `mosh-server`; with `NAME=value` it is the one `etterminal` started with that variable in its environment.
// shortcut: a pid reused by another `mosh-server` of the host would pass; record its start time at bootstrap before a
// Mosh writer relies on this (the remote writer refuses Mosh).
const SESSION_TTYS: &str = r#"case $1 in
  "") server= program= ;;
  *=*) program=etterminal
    server=$(echo $(for pid in $(ps -e -o pid= -o comm= | awk '$2 ~ /^etterminal/ { print $1 }'); do
      tr '\0' '\n' 2>/dev/null </proc/$pid/environ | grep -qxF -e "$1" && echo "$pid"
    done)) ;;
  *) server=$1 program=mosh-server ;;
esac
ps -e -o pid= -o ppid= -o tty= -o comm= | awk -v me="$$" -v server="$server" -v program="$program" '
{ parent[$1] = $2; tty[$1] = $3; name[$1] = $4 }
END {
  if (program != "") {
    root = server
    if (name[root] !~ ("^" program)) exit
  } else {
    root = me
    for (n = 0; n < 64 && root > 1 && name[root] !~ /^sshd/; n++) root = parent[root]
    if (name[root] !~ /^sshd/) exit
  }
  for (pid in parent) {
    at = pid
    for (n = 0; n < 64 && at > 1; n++) {
      if (at == root) { if (tty[pid] != "?" && tty[pid] != "-") print tty[pid]; break }
      at = parent[at]
    }
  }
}' | sort -u"#;

/// Prints the terminal of this connection whose processes carry the identifier `$1` as `LAZYSH_TERMINAL`. The connection is
/// shared with the other terminals opened on it, so only the terminals a direct session process holds are read (not the
/// ones an agent opens below itself), and only the one whose environment names this launch is its own.
const LAUNCHED_TTY: &str = r#"ps -e -o pid= -o ppid= -o tty= -o comm= | awk -v me="$$" '
function held(pid) { return tty[pid] != "" && tty[pid] != "?" && tty[pid] != "-" }
{ parent[$1] = $2; tty[$1] = $3; name[$1] = $4 }
END {
  root = me
  for (n = 0; n < 64 && root > 1 && name[root] !~ /^sshd/; n++) root = parent[root]
  if (name[root] !~ /^sshd/) exit
  for (pid in parent) {
    at = pid
    for (n = 0; n < 64 && at > 1 && at != root; n++) at = parent[at]
    if (at == root && held(pid)) below[pid] = 1
  }
  for (pid in below) if (!held(parent[pid])) channel[tty[pid]] = 1
  for (pid in below) if (tty[pid] in channel) print pid, tty[pid]
}' | while read -r pid terminal; do
  tr '\0' '\n' 2>/dev/null < "/proc/$pid/environ" | grep -qx "LAZYSH_TERMINAL=$1" && echo "$terminal"
done | sort -u"#;

/// The one terminal the output names, and none when it names zero or several.
fn single_terminal(output: &str) -> Option<String> {
    let names: BTreeSet<&str> = output
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect();
    match names.into_iter().collect::<Vec<_>>()[..] {
        [name] => Some(name.to_owned()),
        _ => None,
    }
}

pub(crate) async fn session_terminal(
    host: &Host,
    local: &LocalState,
    session_id: &str,
    access: &AccessLease,
) -> Result<Option<String>> {
    #[cfg(not(desktop))]
    let _ = (local, session_id);
    match host {
        Host::Remote(session) => {
            if let Some(id) = session.launched_terminal.get() {
                let command = Cmd::new(&[], &["sh", "-c", LAUNCHED_TTY, "sh", id]);
                return Ok(single_terminal(&host.run(access, &command).await?));
            }
            let server = if session.shell_on_this_connection() {
                ""
            } else {
                match session.shell_server.get() {
                    Some(server) => server,
                    None => return Ok(None),
                }
            };
            let command = Cmd::new(&[], &["sh", "-c", SESSION_TTYS, "sh", server]);
            Ok(single_terminal(&host.run(access, &command).await?))
        }
        #[cfg(desktop)]
        Host::Local(_) => crate::local::session_tty(local, session_id, access)
            .map_err(|error| SshError::new("disconnected", error)),
    }
}

/// The leader's stat, or none when the group is gone (the host's `cat` fails on a missing file, which is the answer).
async fn leader_stat(host: &Host, access: &AccessLease, pgrp: u32) -> Result<Option<String>> {
    match host
        .run(
            access,
            &Cmd::new(&[], &["cat", &format!("/proc/{pgrp}/stat")]),
        )
        .await
    {
        Ok(text) => Ok(Some(text)),
        Err(error) if error.kind() == "remote_command_failed" => Ok(None),
        Err(error) => Err(error),
    }
}

/// Reads the proof from the host as it is now.
async fn prove_now(
    host: &Host,
    local: &LocalState,
    session_id: &str,
    agent: &AgentTty,
    access: &AccessLease,
) -> Result<std::result::Result<(), Refusal>> {
    let session = session_terminal(host, local, session_id, access).await?;
    // Nothing else is read for a session that names no terminal of its own, or one the agent is not on.
    let leader = match session.as_deref() {
        Some(name) if name == agent.device => leader_stat(host, access, agent.pgrp).await?,
        _ => None,
    };
    Ok(prove(session.as_deref(), agent, leader.as_deref()))
}

/// Reports whether the session's own terminal currently belongs to the agent's foreground process group.
#[tauri::command]
pub async fn pty_foreground_proof(
    state: State<'_, AppState>,
    local: State<'_, LocalState>,
    session_id: String,
    agent: AgentTty,
    access: AccessLease,
) -> AccessResult<Proof> {
    access
        .run(async {
            if !agent.valid() {
                return Err(SshError::new(
                    "pty_foreground_invalid",
                    "Unsupported terminal record",
                ));
            }
            let host = Host::resolve(&state, &local, &session_id, &access).await?;
            let reason = prove_now(&host, &local, &session_id, &agent, &access)
                .await?
                .err();
            Ok(Proof {
                bound: reason.is_none(),
                reason,
            })
        })
        .await
}

fn uncertain() -> SshError {
    SshError::new(
        "pty_input_uncertain",
        "The terminal ended before the input was confirmed; it was not resent",
    )
}

/// The writer for a shell on its own SSH connection: each step is proved on the host and then queued with a receipt, so the
/// session's writer drops it when it cannot take it at once and the answer is what it wrote, not what was queued. The proof
/// and the bytes cross the network one after the other; that window stays open.
async fn write_remote(
    host: &Host,
    session: &ssh::Session,
    local: &LocalState,
    session_id: &str,
    agent: &AgentTty,
    steps: Vec<String>,
    access: &AccessLease,
) -> Result<Delivery> {
    // Mosh and ET keep keystrokes and send them after an outage, so no proof bounds when they arrive.
    if !session.shell_on_this_connection() {
        return Err(SshError::new(
            "pty_input_unsupported",
            "A Mosh or ET terminal can deliver input long after it was proved",
        ));
    }
    let mut written = false;
    for step in steps {
        if written {
            tokio::time::sleep(STEP_DELAY).await;
        }
        if let Err(reason) = prove_now(host, local, session_id, agent, access).await? {
            return Ok(Delivery {
                delivered: false,
                partial: written,
                reason: Some(reason),
            });
        }
        let (data, answer) = InputSequence::proved(step);
        if !session.queue_input(data, access.clone()) || !matches!(answer.await, Ok(true)) {
            return Err(uncertain());
        }
        written = true;
    }
    Ok(Delivery {
        delivered: true,
        partial: false,
        reason: None,
    })
}

/// A prompt as a bracketed paste, then Enter when `submit`: a paste keeps its newlines text, and no other escape may ride in it.
fn paste_steps(text: &str, submit: bool) -> Option<Vec<String>> {
    if text.is_empty()
        || text.len() > crate::tmux_jump::chat::SEND_MAX
        || text
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\n' | '\t'))
    {
        return None;
    }
    let mut steps = vec![format!("\x1b[200~{text}\x1b[201~")];
    steps.extend(submit.then(|| "\r".to_owned()));
    Some(steps)
}

/// Types `text` into the agent of a plain session, only while the agent is proved to be the foreground group of the
/// session's terminal. It answers `delivered` once the bytes left the session's writer, or the refusal that stopped them.
#[tauri::command]
pub async fn pty_agent_input(
    state: State<'_, AppState>,
    local: State<'_, LocalState>,
    session_id: String,
    agent: AgentTty,
    text: String,
    submit: bool,
    access: AccessLease,
) -> AccessResult<Delivery> {
    access
        .run(async {
            let steps = paste_steps(&text, submit)
                .filter(|_| agent.valid())
                .ok_or_else(|| {
                    SshError::new("pty_input_invalid", "Unsupported terminal input or record")
                })?;
            match &Host::resolve(&state, &local, &session_id, &access).await? {
                #[cfg(desktop)]
                Host::Local(_) => {
                    let steps = InputSequence::parse(String::new(), Some(steps))
                        .map_err(|message| SshError::new("pty_input_invalid", message))?;
                    let answer =
                        crate::local::write_guarded(&local, &session_id, steps, agent, &access)
                            .map_err(|error| SshError::new("disconnected", error))?;
                    answer.await.map_err(|_| uncertain())
                }
                host @ Host::Remote(session) => {
                    write_remote(host, session, &local, &session_id, &agent, steps, &access).await
                }
            }
        })
        .await
}

/// The record the companion would make for the live group `pid` leads, started `later` ticks later than it was.
#[cfg(all(test, target_os = "linux"))]
pub(crate) fn live_agent(pid: u32, later: u64) -> AgentTty {
    let stat = parse_stat(&std::fs::read_to_string(format!("/proc/{pid}/stat")).unwrap()).unwrap();
    AgentTty {
        device: stat.device.unwrap(),
        pgrp: pid,
        start: stat.start + later,
    }
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::*;
    use portable_pty::{native_pty_system, CommandBuilder, PtySize};
    use std::{io::Read, process::Command};

    fn agent(device: &str, pgrp: u32, start: u64) -> AgentTty {
        AgentTty {
            device: device.into(),
            pgrp,
            start,
        }
    }
    fn stat(pid: u32, comm: &str, tty_nr: u64, foreground: i64, start: u64) -> String {
        format!("{pid} ({comm}) S 1 {pid} 1 {tty_nr} {foreground} 0 0 0 0 0 0 0 0 0 20 0 1 0 {start} 0 0")
    }
    const PTS_3: u64 = (136 << 8) | 3;

    #[test]
    fn names_the_terminal_in_a_stat_with_a_hostile_command_name() {
        let parsed = parse_stat(&stat(7, "a) S 9 (b", PTS_3, 7, 99)).unwrap();
        assert_eq!((parsed.pid, parsed.start, parsed.foreground), (7, 99, 7));
        assert_eq!(parsed.device.as_deref(), Some("pts/3"));
        assert!(parse_stat("7 (short) S 1").is_none());
        assert_eq!(device((137 << 8) | 44).as_deref(), Some("pts/300"));
        assert_eq!(device((4 << 8) | 2).as_deref(), Some("tty2"));
        assert_eq!(device(0), None);
    }

    #[test]
    fn proves_only_the_recorded_leader_in_the_foreground_of_the_sessions_terminal() {
        let me = agent("pts/3", 7, 99);
        let live = stat(7, "claude", PTS_3, 7, 99);
        assert_eq!(prove(Some("pts/3"), &me, Some(&live)), Ok(()));
        assert_eq!(prove(None, &me, Some(&live)), Err(Refusal::NoSessionTty));
        assert_eq!(
            prove(Some("pts/4"), &me, Some(&live)),
            Err(Refusal::OtherTerminal)
        );
        assert_eq!(prove(Some("pts/3"), &me, None), Err(Refusal::Gone));
        assert_eq!(
            prove(Some("pts/3"), &me, Some("garbage")),
            Err(Refusal::Gone)
        );
        // A reused pid, and a leader that is not the group's own pid, are other processes.
        let reused = stat(7, "claude", PTS_3, 7, 100);
        assert_eq!(
            prove(Some("pts/3"), &me, Some(&reused)),
            Err(Refusal::Replaced)
        );
        let child = stat(8, "claude", PTS_3, 7, 99);
        assert_eq!(
            prove(Some("pts/3"), &me, Some(&child)),
            Err(Refusal::Replaced)
        );
        // The shell took the terminal back, or the agent moved to another terminal.
        let backgrounded = stat(7, "claude", PTS_3, 4, 99);
        assert_eq!(
            prove(Some("pts/3"), &me, Some(&backgrounded)),
            Err(Refusal::NotForeground)
        );
        let moved = stat(7, "claude", (136 << 8) | 5, 7, 99);
        assert_eq!(
            prove(Some("pts/3"), &me, Some(&moved)),
            Err(Refusal::OtherTerminal)
        );
        // A terminal with no foreground group reports -1.
        let none = stat(7, "claude", PTS_3, -1, 99);
        assert_eq!(
            prove(Some("pts/3"), &me, Some(&none)),
            Err(Refusal::NotForeground)
        );
    }

    #[test]
    fn refuses_a_record_that_names_no_real_terminal_or_group() {
        assert!(agent("pts/12", 2, 1).valid() && agent("tty2", 2, 1).valid());
        for bad in [
            "",
            "pts/",
            "pts/01",
            "pts/1234",
            "/dev/pts/1",
            "pts/1 ",
            "ttyS0",
            "pty/1",
        ] {
            assert!(!agent(bad, 2, 1).valid(), "{bad}");
        }
        assert!(!agent("pts/1", 0, 1).valid() && !agent("pts/1", 1, 1).valid());
    }

    #[test]
    fn a_session_names_one_terminal_or_none() {
        assert_eq!(single_terminal("pts/3\n").as_deref(), Some("pts/3"));
        assert_eq!(single_terminal(""), None);
        assert_eq!(single_terminal("pts/3\npts/4\n"), None);
    }

    /// A `ps` that prints a fixed process table, so the connection script runs as a real shell script against known processes.
    fn terminals_of(table: &str, me: &str, server: &str) -> Option<String> {
        let dir = tempdir();
        let ps = dir.join("ps");
        std::fs::write(&ps, format!("#!/bin/sh\ncat <<'EOF'\n{table}\nEOF\n")).unwrap();
        std::fs::set_permissions(&ps, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
        let path = format!("{}:{}", dir.display(), std::env::var("PATH").unwrap());
        // `$$` is the shell the script runs in: the table names it through the placeholder.
        let script = SESSION_TTYS.replace("$$", me);
        let output = Command::new("sh")
            .args(["-c", &script, "sh", server])
            .env("PATH", path)
            .output()
            .unwrap();
        std::fs::remove_dir_all(dir).unwrap();
        single_terminal(&String::from_utf8(output.stdout).unwrap())
    }
    #[test]
    fn the_session_script_names_the_terminal_of_the_one_etterminal_marked_for_the_session() {
        // A shell run under the name `etterminal` on a real pty, found through the real `ps` and `/proc`.
        let dir = tempdir();
        let etterminal = dir.join("etterminal");
        std::os::unix::fs::symlink("/bin/sh", &etterminal).unwrap();
        let marker = format!("LAZYSH_ET_SESSION={}", uuid::Uuid::new_v4().simple());
        let marked = || {
            let pair = native_pty_system().openpty(PtySize::default()).unwrap();
            let mut command = CommandBuilder::new(&etterminal);
            command.args(["-c", "sleep 30; true"]);
            let (name, value) = marker.split_once('=').unwrap();
            command.env(name, value);
            let child = pair.slave.spawn_command(command).unwrap();
            (pair.master, child)
        };
        let named = |server: &str| {
            let output = Command::new("sh")
                .args(["-c", SESSION_TTYS, "sh", server])
                .output()
                .unwrap();
            single_terminal(&String::from_utf8(output.stdout).unwrap())
        };
        let (master, mut child) = marked();
        let terminal = master.tty_name().unwrap();
        let terminal = terminal.to_str().unwrap().trim_start_matches("/dev/");
        assert_eq!(named(&marker).as_deref(), Some(terminal));
        // Another session's marker names nothing, and two `etterminal`s with this one are ambiguous.
        assert_eq!(named("LAZYSH_ET_SESSION=other"), None);
        let (_second, mut other) = marked();
        assert_eq!(named(&marker), None);
        for child in [&mut child, &mut other] {
            child.kill().unwrap();
            child.wait().unwrap();
        }
        std::fs::remove_dir_all(dir).unwrap();
    }

    fn tempdir() -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("lazysh-pty-proof-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        dir
    }

    #[test]
    fn the_connection_script_names_the_one_terminal_below_the_sessions_sshd() {
        let one = "  1     0 ?       systemd\n 10     1 ?       sshd\n 20    10 ?       sshd-session\n 30    20 pts/3   bash\n 40    30 pts/3   claude\n 50    20 ?       sh\n 60    50 ?       sh\n 99     1 pts/9   bash";
        assert_eq!(terminals_of(one, "60", "").as_deref(), Some("pts/3"));
        // A second terminal on the connection, a command with no sshd above it and a connection with none are all refusals.
        let two = format!("{one}\n 70    20 pts/4   bash");
        assert_eq!(terminals_of(&two, "60", ""), None);
        assert_eq!(terminals_of(one, "99", ""), None);
        let none = " 1 0 ? systemd\n 10 1 ? sshd\n 20 10 ? sshd-session\n 50 20 ? sh";
        assert_eq!(terminals_of(none, "50", ""), None);
    }

    #[test]
    fn the_session_script_names_the_one_terminal_below_the_reported_mosh_server() {
        let one = "  1     0 ?       systemd\n 80     1 ?       mosh-server\n 81    80 pts/5   bash\n 82    81 pts/5   claude\n 90     1 pts/9   bash";
        assert_eq!(terminals_of(one, "1", "80").as_deref(), Some("pts/5"));
        let two = format!("{one}\n 83    81 pts/6   bash");
        assert_eq!(terminals_of(&two, "1", "80"), None);
        // A pid that is gone, or that another program holds now, names nothing.
        assert_eq!(terminals_of(one, "1", "70"), None);
        assert_eq!(terminals_of(one, "1", "90"), None);
    }

    /// Spawns `program` as the only process of a real pseudo-terminal, which makes it that terminal's session leader and
    /// foreground group. Returns its record, the terminal name and what keeps the terminal and the process alive.
    struct Real {
        pid: u32,
        terminal: String,
        _master: Box<dyn portable_pty::MasterPty + Send>,
        child: Box<dyn portable_pty::Child + Send + Sync>,
    }
    fn real(script: &str) -> (Real, Box<dyn Read + Send>) {
        let pair = native_pty_system()
            .openpty(PtySize {
                rows: 24,
                cols: 80,
                pixel_width: 0,
                pixel_height: 0,
            })
            .unwrap();
        let mut command = CommandBuilder::new("/bin/sh");
        command.args(["-c", script]);
        let child = pair.slave.spawn_command(command).unwrap();
        drop(pair.slave);
        let terminal = pair
            .master
            .tty_name()
            .unwrap()
            .to_string_lossy()
            .trim_start_matches("/dev/")
            .to_owned();
        let reader = pair.master.try_clone_reader().unwrap();
        (
            Real {
                pid: child.process_id().unwrap(),
                terminal,
                _master: pair.master,
                child,
            },
            reader,
        )
    }
    fn stat_of(pid: u32) -> Option<String> {
        std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()
    }
    fn recorded(real: &Real) -> AgentTty {
        agent(
            &real.terminal,
            real.pid,
            parse_stat(&stat_of(real.pid).unwrap()).unwrap().start,
        )
    }

    #[test]
    fn a_real_pty_proves_its_foreground_leader_and_refuses_it_once_it_is_gone() {
        let (mut real, _output) = real("sleep 30; true");
        let me = recorded(&real);
        // The master's own name for the terminal is the one the proof compares.
        assert_eq!(
            prove(Some(&real.terminal), &me, stat_of(real.pid).as_deref()),
            Ok(())
        );
        assert_eq!(
            prove(Some("pts/9999"), &me, stat_of(real.pid).as_deref()),
            Err(Refusal::OtherTerminal)
        );
        real.child.kill().unwrap();
        real.child.wait().unwrap();
        assert_eq!(
            prove(Some(&real.terminal), &me, stat_of(real.pid).as_deref()),
            Err(Refusal::Gone)
        );
    }

    #[test]
    fn a_real_background_job_of_the_terminal_is_not_the_foreground() {
        // `set -m` gives the job its own group, which stays in the background while the shell waits on the terminal.
        let (mut real, mut output) = real("set -m; sleep 30 & echo job=$!; wait");
        let mut seen = String::new();
        let mut byte = [0u8; 1];
        while !seen.contains('\n') {
            output.read_exact(&mut byte).unwrap();
            seen.push(byte[0] as char);
        }
        let job: u32 = seen.trim().strip_prefix("job=").unwrap().parse().unwrap();
        let group = agent(
            &real.terminal,
            job,
            parse_stat(&stat_of(job).unwrap()).unwrap().start,
        );
        assert_eq!(
            prove(Some(&real.terminal), &group, stat_of(job).as_deref()),
            Err(Refusal::NotForeground)
        );
        // The shell itself is the foreground group of the terminal.
        assert_eq!(
            prove(
                Some(&real.terminal),
                &recorded(&real),
                stat_of(real.pid).as_deref()
            ),
            Ok(())
        );
        unsafe { libc::kill(job as i32, libc::SIGKILL) };
        real.child.kill().unwrap();
        real.child.wait().unwrap();
    }

    #[test]
    fn a_prompt_is_one_bracketed_paste_and_nothing_else_may_ride_in_it() {
        assert_eq!(
            paste_steps("a\n\tb", true).unwrap(),
            ["\x1b[200~a\n\tb\x1b[201~", "\r"]
        );
        assert_eq!(paste_steps("draft", false).unwrap().len(), 1);
        for bad in ["", "x\x1b[201~\rrm", "bell\x07", "cr\r", "nul\0"] {
            assert!(paste_steps(bad, true).is_none(), "{bad:?}");
        }
        assert!(paste_steps(&"x".repeat(crate::tmux_jump::chat::SEND_MAX + 1), true).is_none());
    }
}
