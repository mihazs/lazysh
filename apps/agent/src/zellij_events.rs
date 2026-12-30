//! `zellij-events`: says when a Zellij session's focused pane or attached displays change, so the app reads the
//! pane again at once. It prints the `herdr-events` frames that carry no pane data: `hello`, `changed`,
//! `heartbeat`, `end` and `unsupported` (Zellij before 0.46.0 has no `events`); see `docs/companion.md`.
use crate::{Error, Result};
use serde_json::{json, Value};
use std::{
    io::Write,
    process::Stdio,
    sync::mpsc::{Receiver, TryRecvError},
    time::Duration,
};
use tokio::{io::AsyncReadExt, process::Command, time::Instant};

/// At most one `changed` in this long, however many events a switch emits.
const SPACING: Duration = Duration::from_millis(250);
const HEARTBEAT: Duration = Duration::from_secs(5);

/// The command: follows the named session on stdout; stdin closing ends it.
pub fn run_stdio(session: &str) -> Result<()> {
    let command = crate::zellij_clients::events(
        session,
        &[
            "pane_focused",
            "client_attached",
            "client_detached",
            "session_renamed",
        ],
    )?;
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    runtime.block_on(follow(
        command,
        &mut std::io::stdout().lock(),
        &crate::stdin_closed(),
        HEARTBEAT,
    ))
}

fn emit(out: &mut impl Write, frame: Value) -> Result<()> {
    writeln!(out, "{frame}")?;
    out.flush()?;
    Ok(())
}

/// Only the line breaks of Zellij's output are read: what a frame means is "read the pane again".
async fn follow(
    mut command: Command,
    out: &mut impl Write,
    closed: &Receiver<()>,
    heartbeat: Duration,
) -> Result<()> {
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()?;
    let mut output = child.stdout.take().ok_or(Error::InvalidEvent)?;
    let mut buffer = [0; 4096];
    let (mut live, mut changed, mut written) = (false, false, Instant::now());
    let mut tick = tokio::time::interval(SPACING);
    loop {
        tokio::select! {
            read = output.read(&mut buffer) => {
                let count = read?;
                if count == 0 {
                    break;
                }
                let mut lines = buffer[..count].iter().filter(|byte| **byte == b'\n').count();
                // The first line is Zellij's `initial_state`: the subscription runs.
                if !live && lines > 0 {
                    (live, lines, written) = (true, lines - 1, Instant::now());
                    emit(out, json!({"type":"hello","protocol":1}))?;
                }
                changed |= lines > 0;
            }
            _ = tick.tick() => {
                if !matches!(closed.try_recv(), Err(TryRecvError::Empty)) {
                    return Ok(());
                }
                if changed || written.elapsed() >= heartbeat {
                    let kind = if changed { "changed" } else { "heartbeat" };
                    emit(out, json!({"type":kind}))?;
                    (changed, written) = (false, Instant::now());
                }
            }
        }
    }
    if changed {
        emit(out, json!({"type":"changed"}))?;
    }
    emit(
        out,
        if live {
            json!({"type":"end","reason":"disconnected"})
        } else {
            json!({"type":"unsupported","reason":"events"})
        },
    )
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    async fn frames(script: &str) -> Vec<String> {
        let mut command = Command::new("sh");
        command.args(["-c", script]);
        let (_open, closed) = std::sync::mpsc::channel();
        let mut out = Vec::new();
        follow(command, &mut out, &closed, Duration::from_millis(600))
            .await
            .unwrap();
        String::from_utf8(out)
            .unwrap()
            .lines()
            .map(|line| serde_json::from_str::<Value>(line).unwrap()["type"].to_string())
            .collect()
    }

    #[tokio::test]
    async fn reports_the_subscription_then_each_burst_of_events_once_and_the_quiet_channel() {
        let script = "echo initial; sleep 1; printf 'focus\\ntab\\n'; sleep 0.4";
        assert_eq!(
            frames(script).await,
            [r#""hello""#, r#""heartbeat""#, r#""changed""#, r#""end""#]
        );
    }

    #[tokio::test]
    async fn a_zellij_without_events_is_unsupported() {
        assert_eq!(frames("exit 2").await, [r#""unsupported""#]);
    }

    #[tokio::test]
    async fn closing_stdin_ends_a_silent_stream() {
        let mut command = Command::new("sleep");
        command.arg("30");
        let (open, closed) = std::sync::mpsc::channel::<()>();
        drop(open);
        let mut out = Vec::new();
        tokio::time::timeout(
            Duration::from_secs(5),
            follow(command, &mut out, &closed, HEARTBEAT),
        )
        .await
        .unwrap()
        .unwrap();
        assert!(out.is_empty());
    }
}
