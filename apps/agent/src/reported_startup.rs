//! A private startup report is usable only while its live host scope is proven.
use crate::{reported_history::TmuxStartupScope, Error, Result, Store};
use chrono::{DateTime, Utc};
use serde_json::{json, Value};
use std::path::Path;

#[cfg(target_os = "linux")]
mod linux {
    use super::*;
    use sha2::{Digest, Sha256};
    use std::{
        process::Command,
        sync::{atomic::AtomicBool, Arc},
        time::Duration,
    };

    fn tmux(socket: &Path, args: &[&str], maximum: usize) -> Option<String> {
        let mut command = Command::new("tmux");
        command.arg("-S").arg(socket).args(args);
        let output = crate::devices::bounded_command(
            command,
            maximum,
            Arc::new(AtomicBool::new(false)),
            Duration::from_millis(500),
        )
        .ok()?;
        String::from_utf8(output).ok()
    }

    #[derive(Debug, PartialEq, Eq)]
    pub(super) struct Pane {
        pub(super) pid: u32,
        tty: String,
    }

    fn pane(socket: &Path, server_pid: u32, pane_id: &str) -> Option<Pane> {
        let reply=tmux(socket,&["display-message","-p","-t",pane_id,"#{pid}|#{pane_id}|#{pane_pid}|#{pane_tty}|#{pane_dead}|#{pane_in_mode}|#{synchronize-panes}"],256)?;
        let text = reply.strip_suffix('\n')?;
        let fields: Vec<_> = text.split('|').collect();
        let [server, id, pid, tty, "0", "0", "0"] = fields.as_slice() else {
            return None;
        };
        if server.parse::<u32>().ok() != Some(server_pid) || *id != pane_id {
            return None;
        }
        let tty = tty.strip_prefix("/dev/")?;
        // Device matching below uses the canonical kernel path derived from tty_nr.
        Some(Pane {
            pid: pid.parse().ok()?,
            tty: tty.into(),
        })
    }

    #[derive(PartialEq, Eq)]
    struct Cursor {
        x: usize,
        y: usize,
        width: usize,
        height: usize,
    }

    fn cursor(socket: &Path, server_pid: u32, pane_id: &str, pane_pid: u32) -> Option<Cursor> {
        let reply=tmux(socket,&["display-message","-p","-t",pane_id,"#{pid}|#{pane_id}|#{pane_pid}|#{cursor_x}|#{cursor_y}|#{pane_width}|#{pane_height}|#{pane_dead}|#{pane_in_mode}|#{synchronize-panes}"],128)?;
        let text = reply.strip_suffix('\n')?;
        let fields: Vec<_> = text.split('|').collect();
        let [server, id, pid, x, y, width, height, "0", "0", "0"] = fields.as_slice() else {
            return None;
        };
        if server.parse::<u32>().ok() != Some(server_pid)
            || *id != pane_id
            || pid.parse::<u32>().ok() != Some(pane_pid)
        {
            return None;
        }
        Some(Cursor {
            x: x.parse().ok()?,
            y: y.parse().ok()?,
            width: width.parse().ok()?,
            height: height.parse().ok()?,
        })
    }

    /// Closed Claude 2.1.326 empty screen profile from an owned tmux pane.
    fn empty_screen(input: &str, cursor: &Cursor) -> bool {
        use lazysh_common::terminal_ink::{HostScreen, SCREEN_COLUMNS, SCREEN_ROWS};
        if cursor.x != 2
            || !(40..=SCREEN_COLUMNS).contains(&cursor.width)
            || !(4..=SCREEN_ROWS).contains(&cursor.height)
            || cursor.y != cursor.height - 3
            || input.lines().count() != cursor.height
        {
            return false;
        }
        let screen = HostScreen::parse(input);
        let y = cursor.y;
        let rule =
            |row: &str| row.chars().count() == cursor.width && row.chars().all(|ch| ch == '─');
        let [top, editor, bottom, footer] = &screen.rows[y - 1..] else {
            return false;
        };
        let approved_footer = matches!(
            footer.trim(),
            "⏸ manual mode on · ? for shortcuts · ← for agents"
                | "⏸ manual mode on · ? for shortcuts"
                | "⏸ manual mode on · ? for shortcuts · ← for a…"
                | "⏵⏵ auto mode on (shift+tab to cycle) · ← for agents"
        );
        rule(top) && rule(bottom) && editor.trim_end() == "❯" && approved_footer
    }

    pub(super) fn empty_editor(
        socket: &Path,
        server_pid: u32,
        pane_id: &str,
        pane_pid: u32,
    ) -> bool {
        (|| {
            let before = cursor(socket, server_pid, pane_id, pane_pid)?;
            let screen = tmux(
                socket,
                &["capture-pane", "-p", "-e", "-t", pane_id],
                1024 * 1024,
            )?;
            let after = cursor(socket, server_pid, pane_id, pane_pid)?;
            Some(before == after && empty_screen(&screen, &after))
        })()
        .unwrap_or(false)
    }

    #[cfg(test)]
    #[test]
    fn only_the_blank_claude_editor_at_the_live_cursor_is_admitted() {
        let cursor = Cursor {
            x: 2,
            y: 3,
            width: 100,
            height: 6,
        };
        let rule = "─".repeat(cursor.width);
        let mode = "  ⏸ manual mode on · ? for shortcuts · ← for agents";
        let screen = format!("Claude Code\n\n{rule}\n❯ \x1b[7m \x1b[0m\n{rule}\n{mode}\n");
        assert!(empty_screen(&screen, &cursor));
        for changed in [
            screen.replace('❯', "❯ typed"),
            screen.replace(mode, "  Space to toggle · Esc to close"),
            screen.replacen(&rule, "Trust this folder", 1),
            screen.replace(mode, ""),
        ] {
            assert!(!empty_screen(&changed, &cursor));
        }
        assert!(!empty_screen(&screen, &Cursor { x: 3, ..cursor }));
    }

    #[cfg(test)]
    #[test]
    fn admits_the_recorded_narrow_android_claude_footer() {
        let cursor = Cursor {
            x: 2,
            y: 12,
            width: 49,
            height: 15,
        };
        let rule = "─".repeat(cursor.width);
        for footer in [
            "  ⏸ manual mode on · ? for shortcuts",
            "  ⏸ manual mode on · ? for shortcuts · ← for a…",
        ] {
            let screen = format!(
                "{}{rule}\n\x1b[0m❯ \x1b[7m \x1b[0m\n{rule}\n{footer}\n",
                "\n".repeat(11)
            );
            assert!(empty_screen(&screen, &cursor), "{footer}");
            assert!(!empty_screen(&screen.replace('❯', "❯ draft"), &cursor));
        }
    }

    pub(super) fn reference_witness(runtime: &str, reference: &str) -> String {
        format!("{:x}", Sha256::digest(format!("{runtime}:{reference}")))
    }

    pub(super) fn resolve(
        store: &mut Store,
        socket: &Path,
        server_pid: u32,
        pane_id: &str,
        now: DateTime<Utc>,
    ) -> Result<Option<(TmuxStartupScope, String, u32)>> {
        let Some(label) = socket
            .to_str()
            .and_then(|path| crate::pane_server::socket_label(path, "tmux"))
        else {
            return Ok(None);
        };
        let identify = || lazysh_common::tmux_server_instance::identify(server_pid, socket);
        let Some(instance) = identify() else {
            return Ok(None);
        };
        let Some(before) = pane(socket, server_pid, pane_id) else {
            return Ok(None);
        };
        let procfs = Path::new("/proc");
        // SAFETY: geteuid takes no arguments and cannot fail.
        let uid = unsafe { libc::geteuid() };
        let mut valid = store
            .startup_processes(pane_id, &instance, now)?
            .into_iter()
            .filter_map(|claim| {
                crate::live_agents::linux::tmux_claude(procfs, uid, &claim, before.pid, &before.tty)
                    .map(|start| (claim, start))
            });
        let Some((process, root_start)) = valid.next() else {
            return Ok(None);
        };
        if valid.next().is_some()
            || pane(socket, server_pid, pane_id).as_ref() != Some(&before)
            || identify().as_deref() != Some(&instance)
            || crate::live_agents::linux::tmux_claude(
                procfs,
                uid,
                &process,
                before.pid,
                &before.tty,
            ) != Some(root_start)
        {
            return Ok(None);
        }
        let witness = format!(
            "{:x}",
            Sha256::digest(format!(
                "{instance}:{pane_id}:{}:{root_start}:{}:{}:{}:{}",
                before.pid, before.tty, process.pid, process.start_time, process.uid
            ))
        );
        Ok(Some((
            TmuxStartupScope {
                pane_id: pane_id.into(),
                pane_server: format!("tmux:{label}"),
                server_instance: instance,
                process,
            },
            witness,
            before.pid,
        )))
    }
}

fn resolve(
    store: &mut Store,
    socket: &Path,
    server_pid: u32,
    pane_id: &str,
    now: DateTime<Utc>,
) -> Result<Option<(TmuxStartupScope, String, u32)>> {
    if !crate::pane_server::valid_pane(pane_id) || server_pid <= 1 || !socket.is_absolute() {
        return Err(Error::InvalidArgument);
    }
    #[cfg(target_os = "linux")]
    {
        linux::resolve(store, socket, server_pid, pane_id, now)
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (store, now);
        Ok(None)
    }
}

/// Native-only lookup. The client strips the process witness and pane PID
/// before returning the reference to the renderer.
pub fn lookup(
    store: &mut Store,
    socket: &Path,
    server_pid: u32,
    pane_id: &str,
    expect_witness: Option<&str>,
    now: DateTime<Utc>,
) -> Result<Option<Value>> {
    if expect_witness.is_some_and(|value| !lazysh_common::valid_sha256(value)) {
        return Err(Error::InvalidArgument);
    }
    #[cfg(target_os = "linux")]
    if let Some((scope, runtime, pane_pid)) = resolve(store, socket, server_pid, pane_id, now)? {
        if let Some(mut response) = store.reported_startup_reference(&scope, now)? {
            let reference = response["reference"]
                .as_str()
                .ok_or(Error::InvalidArgument)?;
            let witness = linux::reference_witness(&runtime, reference);
            if let Some(expected) = expect_witness {
                // No editor proof is exposed to the caller. Re-read the same
                // runtime around screen observation immediately before claim.
                if expected == witness
                    && linux::empty_editor(socket, server_pid, pane_id, pane_pid)
                    && resolve(store, socket, server_pid, pane_id, now)?.as_ref()
                        == Some(&(scope.clone(), runtime, pane_pid))
                    && linux::empty_editor(socket, server_pid, pane_id, pane_pid)
                    && store.claim_startup(&scope, reference, now)?
                {
                    return Ok(None);
                }
                return Err(Error::InvalidArgument);
            }
            response["witness"] = json!(witness);
            response["panePid"] = json!(pane_pid);
            return Ok(Some(response));
        }
    }
    #[cfg(not(target_os = "linux"))]
    let _ = (store, socket, server_pid, pane_id, now);
    if expect_witness.is_some() {
        return Err(Error::InvalidArgument);
    }
    Ok(Some(json!({"schemaVersion":1,"status":"missing"})))
}

pub fn reference_path(
    store: &mut Store,
    socket: &Path,
    server_pid: u32,
    pane_id: &str,
    reference: &str,
    now: DateTime<Utc>,
) -> Result<std::path::PathBuf> {
    let (scope, _, _) =
        resolve(store, socket, server_pid, pane_id, now)?.ok_or(Error::InvalidArgument)?;
    store.reported_startup_reference_path(reference, &scope, now)
}
