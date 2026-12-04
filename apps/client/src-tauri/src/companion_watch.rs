//! What the long-lived companion channels share (`transcript-watch`, `browser-watch`).
//!
//! A [`Registry`] keeps one watch per session, ends it with the session or the app lock, and lets a late stop of a replaced
//! watch do nothing. [`Lines`] runs one companion command on its own SSH channel and hands back the lines it prints, with
//! the bounds every such channel needs: a line cap, a quiet limit, and an end on cancel, session close or app lock.
use crate::{
    app_lock::{AccessLease, Guarded, GuardedError},
    ssh::{self, OwnedChannel, Result, Session, SshError},
};
use russh::ChannelMsg;
use serde::Serialize;
use std::{collections::HashMap, future::Future, time::Duration};
use tauri::ipc::Channel;
use tokio::{
    sync::{watch, Mutex},
    time::{sleep_until, timeout, Instant},
};

/// What a watch command answers the renderer with.
pub(crate) type Protected<T> = std::result::Result<Guarded<T>, GuardedError<SshError>>;

pub(crate) fn watch_lifecycle() -> (
    String,
    watch::Sender<bool>,
    watch::Receiver<bool>,
    watch::Sender<bool>,
    watch::Receiver<bool>,
) {
    let token = uuid::Uuid::new_v4().to_string();
    let (cancel, request) = watch::channel(false);
    let (done, completion) = watch::channel(false);
    (token, cancel, request, done, completion)
}

struct Watch {
    session_id: String,
    cancel: watch::Sender<bool>,
    done: watch::Receiver<bool>,
}

/// The watches of one kind, at most `limit` at a time.
pub(crate) struct Registry {
    limit: usize,
    watches: Mutex<HashMap<String, Watch>>,
}
impl Registry {
    pub(crate) fn new(limit: usize) -> Self {
        Self {
            limit,
            watches: Mutex::default(),
        }
    }
    pub(crate) async fn cancel_for_lock(&self) {
        let mut watches = self.watches.lock().await;
        for watch in watches.values() {
            watch.cancel.send_replace(true);
        }
        watches.retain(|_, watch| !*watch.done.borrow());
    }
    /// Runs `run` as the session's watch, replacing the one it had (another session's watch stays), and sends its
    /// last event to `events` unless the app lock ended the access first. `failed` turns an error into that event.
    pub(crate) async fn start<E, Fut>(
        &self,
        access: &AccessLease,
        session_id: String,
        events: Channel<E>,
        run: impl FnOnce(watch::Receiver<bool>) -> Fut,
        failed: fn(&SshError) -> E,
    ) -> Result<String>
    where
        E: Serialize + Send + 'static,
        Fut: Future<Output = Result<E>> + Send + 'static,
    {
        let mut entries = self.watches.lock().await;
        entries.retain(|_, watch| {
            let same = watch.session_id == session_id;
            if same {
                watch.cancel.send_replace(true);
            }
            !same && !*watch.done.borrow()
        });
        if entries.len() >= self.limit {
            return Err(SshError::new("busy", "Too many watches are open"));
        }
        let (token, cancel, request, done, completion) = watch_lifecycle();
        access.check()?;
        access.with_current(|| {
            entries.insert(
                token.clone(),
                Watch {
                    session_id,
                    cancel,
                    done: completion,
                },
            );
        })?;
        let work = run(request);
        let source_access = access.clone();
        tauri::async_runtime::spawn(async move {
            let end = work.await.unwrap_or_else(|error| failed(&error));
            if source_access.check().is_ok() {
                let _ = events.send(end);
            }
            done.send_replace(true);
        });
        Ok(token)
    }
    /// Ends a watch and waits for its host process to go. A token that is not (or no longer) running is not an error.
    pub(crate) async fn stop(&self, session_id: &str, token: &str) -> Result<()> {
        let mut entries = self.watches.lock().await;
        let Some(watch) = entries.get(token) else {
            return Ok(());
        };
        if watch.session_id != session_id {
            return Err(SshError::new(
                "invalid_input",
                "This watch belongs to another session",
            ));
        }
        let (cancel, mut done) = (watch.cancel.clone(), watch.done.clone());
        entries.remove(token);
        drop(entries);
        cancel.send_replace(true);
        if !*done.borrow() {
            let _ = timeout(Duration::from_secs(5), done.changed()).await;
        }
        Ok(())
    }
}

/// What waiting for the next line ended with.
pub(crate) enum Next {
    Line(Vec<u8>),
    /// The channel is over: `stopped`, `disconnected` or `ended`.
    Over(&'static str),
}

fn line_end(bytes: &[u8], limit: usize) -> Result<Option<usize>> {
    let end = bytes.iter().position(|byte| *byte == b'\n');
    if end.unwrap_or(bytes.len()) > limit {
        Err(SshError::new(
            "output_too_large",
            "A line from the host exceeds its limit",
        ))
    } else {
        Ok(end)
    }
}

/// One companion command on its own channel, read a line at a time.
pub(crate) struct Lines {
    channel: OwnedChannel,
    access: AccessLease,
    cancel: watch::Receiver<bool>,
    gone: watch::Receiver<bool>,
    pending: Vec<u8>,
    heard: Instant,
    quiet: Duration,
    max_line: usize,
}
impl Lines {
    /// Starts `command` on the session. `marker` is what the companion wrapper prints when the host has no such
    /// subcommand. A stop or a closed session before it starts is the error kind `stopped` or `disconnected`.
    pub(crate) async fn open(
        access: &AccessLease,
        session: &Session,
        command: String,
        marker: &str,
        mut cancel: watch::Receiver<bool>,
        quiet: Duration,
        max_line: usize,
    ) -> Result<Self> {
        access.check()?;
        let mut gone = session.cancel.subscribe();
        let over = |cancel: &watch::Receiver<bool>, gone: &watch::Receiver<bool>| {
            if *cancel.borrow() {
                Some("stopped")
            } else {
                gone.borrow().then_some("disconnected")
            }
        };
        let stopped = |reason| SshError::new(reason, "The watch ended before it started");
        if let Some(reason) = over(&cancel, &gone) {
            return Err(stopped(reason));
        }
        let command = tokio::select! {biased;
            _ = access.cancelled() => return Err(stopped("stopped")),
            _ = cancel.changed() => return Err(stopped("stopped")),
            _ = gone.changed() => return Err(stopped("disconnected")),
            command = crate::companion::required_command(session, command, marker, access) => command?,
        };
        let channel = tokio::select! {biased;
            _ = access.cancelled() => return Err(stopped("stopped")),
            _ = cancel.changed() => return Err(stopped("stopped")),
            _ = gone.changed() => return Err(stopped("disconnected")),
            opened = ssh::open_owned_channel(&session.handle, access, Instant::now() + Duration::from_secs(10)) => opened?,
        };
        tokio::select! {biased;
            _ = access.cancelled() => return Err(stopped("stopped")),
            _ = cancel.changed() => return Err(stopped("stopped")),
            _ = gone.changed() => return Err(stopped("disconnected")),
            result = timeout(Duration::from_secs(10), channel.exec(true, command)) => {
                result.map_err(|_| SshError::new("timeout", "Starting the watch timed out"))?.map_err(SshError::from)?;
            }
        }
        Ok(Self {
            channel,
            access: access.clone(),
            cancel,
            gone,
            pending: Vec::new(),
            heard: Instant::now(),
            quiet,
            max_line,
        })
    }

    /// The next line without its newline. Safe to drop while waiting: nothing read is lost.
    pub(crate) async fn next(&mut self) -> Result<Next> {
        loop {
            if let Some(end) = line_end(&self.pending, self.max_line)? {
                let mut line: Vec<u8> = self.pending.drain(..=end).collect();
                line.pop();
                return Ok(Next::Line(line));
            }
            let message = tokio::select! {biased;
                _ = self.access.cancelled() => return Ok(Next::Over("stopped")),
                _ = self.cancel.changed() => return Ok(Next::Over("stopped")),
                _ = self.gone.changed() => return Ok(Next::Over("disconnected")),
                _ = sleep_until(self.heard + self.quiet) => return Err(SshError::new("timeout", "The host stopped answering")),
                message = self.channel.wait() => message,
            };
            self.heard = Instant::now();
            match message {
                Some(ChannelMsg::Data { data }) => self.pending.extend_from_slice(&data),
                Some(ChannelMsg::ExitStatus { exit_status }) if exit_status != 0 => {
                    return Err(SshError::new(
                        "remote_command_failed",
                        "The host stopped the watch",
                    ))
                }
                Some(ChannelMsg::Eof | ChannelMsg::Close) | None => return Ok(Next::Over("ended")),
                _ => {}
            }
        }
    }

    /// EOF ends the companion's stdin watcher, which ends the host process and frees what it held.
    pub(crate) async fn close(self) {
        let channel = self.channel;
        let _ = timeout(Duration::from_secs(2), async {
            let _ = channel.eof().await;
            channel.close().await
        })
        .await;
    }
}

#[cfg(test)]
mod tests;
