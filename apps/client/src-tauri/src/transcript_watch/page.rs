//! A single verified conversation window on an owned companion stream.
use super::{
    closed, HerdrCheck, WatchEvent, WatchTarget, COMPANION_REQUIRED, MAX_LINE, QUIET, RECHECK,
};
use crate::{
    app_lock::AccessLease,
    host::{Chunk, CommandStream, Host},
    ssh::{AppState, Result, SshError, TranscriptWindow},
};
use russh::ChannelMsg;
use serde_json::Value;
use std::sync::Arc;
use tauri::ipc::Channel;
use tokio::{sync::watch, time::Instant};

pub(super) const SLOT: &str = "transcript-page";

pub(super) fn command(
    target: &WatchTarget,
    base: String,
    window: TranscriptWindow,
) -> Result<String> {
    let (agent, large) = match target {
        WatchTarget::Path {
            agent,
            allow_large_history,
            ..
        }
        | WatchTarget::Reference {
            agent,
            allow_large_history,
            ..
        }
        | WatchTarget::Herdr {
            agent,
            allow_large_history,
            ..
        } => (agent.as_str(), *allow_large_history),
        WatchTarget::HerdrEvents { .. } | WatchTarget::ZellijEvents { .. } => ("", false),
    };
    if agent != "codex" || !large {
        return Err(SshError::new(
            "invalid_input",
            "A page stream requires a Codex conversation",
        ));
    }
    Ok(base + " --once-page" + &window.flags()?)
}

fn invalid() -> SshError {
    SshError::new("invalid_output", "Invalid conversation page stream")
}

#[derive(Default)]
struct Wire {
    remote_marker: bool,
    hello: bool,
    scanned: u64,
    page: Option<Value>,
}

enum Line {
    Progress(Value),
    Buffered,
    End(WatchEvent),
}

impl Wire {
    fn line(&mut self, line: &[u8], expected_branch: Option<&str>) -> Result<Line> {
        let line = line.strip_suffix(b"\r").unwrap_or(line);
        if self.page.is_some() {
            return Err(invalid());
        }
        if self.remote_marker && !self.hello && line == COMPANION_REQUIRED.as_bytes() {
            return Ok(Line::End(WatchEvent::Unavailable {
                reason: "companion_required",
            }));
        }
        let frame: Value = serde_json::from_slice(line).map_err(|_| invalid())?;
        let fields = frame.as_object().ok_or_else(invalid)?.len();
        match frame["type"].as_str() {
            Some("hello")
                if !self.hello
                    && fields == 6
                    && frame["mode"] == "page"
                    && frame["protocol"] == 1
                    && frame["agent"] == "codex"
                    && frame["limit"] == 50
                    && frame["companion"]
                        .as_str()
                        .is_some_and(|version| !version.is_empty() && version.len() <= 128) =>
            {
                self.hello = true;
                Ok(Line::Progress(frame))
            }
            Some("progress") if self.hello && fields == 2 => {
                let scanned = frame["scannedBytes"].as_u64().ok_or_else(invalid)?;
                if scanned <= self.scanned || scanned > (1u64 << 53) - 1 {
                    return Err(invalid());
                }
                self.scanned = scanned;
                Ok(Line::Progress(frame))
            }
            Some("page") if self.hello && fields == 2 => {
                let page = &frame["page"];
                let messages = page["messages"].as_array().ok_or_else(invalid)?;
                // Herdr may already report the agent before its first record has been written.
                let empty = messages.is_empty()
                    && page["nextOffset"] == 0
                    && page["truncated"] == false
                    && page["hasNewer"].is_null()
                    && page["branchId"].is_null();
                if page["schemaVersion"] != 1
                    || page["agent"] != "codex"
                    || page["view"] != "active_branch"
                    || page["nextOffset"].as_u64().is_none()
                    || page["hasMore"] != false
                    || !page["truncated"].is_boolean()
                    || messages.len() > 50
                    || expected_branch.is_some_and(|id| page["branchId"] != id && !empty)
                {
                    return Err(invalid());
                }
                self.page = Some(frame);
                Ok(Line::Buffered)
            }
            Some("end") if self.hello && fields == 2 => match frame["reason"].as_str() {
                Some("TooLarge" | "InvalidEvent" | "InvalidArgument" | "IoError") => {
                    Ok(Line::End(WatchEvent::Frame { frame }))
                }
                _ => Err(invalid()),
            },
            _ => Err(invalid()),
        }
    }

    fn finish(self, pending: &[u8]) -> Result<WatchEvent> {
        if !pending.is_empty() {
            return Err(invalid());
        }
        let frame = self.page.ok_or_else(invalid)?;
        Ok(WatchEvent::Frame { frame })
    }
}

pub(super) struct Request {
    pub command: String,
    pub host: Host,
    pub herdr: Option<HerdrCheck>,
    pub state: AppState,
    pub session_id: String,
}

impl Request {
    async fn check_pane(&self, access: &AccessLease) -> Result<()> {
        if let Some(pane) = &self.herdr {
            crate::herdr::check_selected_host(
                &self.host,
                &pane.server,
                &pane.pane,
                &pane.terminal,
                &pane.agent,
                &pane.session,
                access,
            )
            .await?;
        }
        Ok(())
    }

    async fn keep_checking(&self, access: &AccessLease) -> Result<()> {
        if self.herdr.is_none() {
            return std::future::pending().await;
        }
        let mut ticks = tokio::time::interval_at(Instant::now() + RECHECK, RECHECK);
        loop {
            ticks.tick().await;
            self.check_pane(access).await?;
        }
    }

    async fn stream(&self, access: &AccessLease) -> Result<CommandStream> {
        match &self.host {
            Host::Remote(session) => {
                let command = crate::companion::required_command(
                    session,
                    self.command.clone(),
                    COMPANION_REQUIRED,
                    access,
                )
                .await?;
                CommandStream::remote(session, access, command).await
            }
            #[cfg(desktop)]
            Host::Local(_) => {
                self.host
                    .companion_stream(access, self.command.clone())
                    .await
            }
        }
    }

    pub(super) async fn run(
        self,
        access: AccessLease,
        events: Channel<WatchEvent>,
        mut cancel: watch::Receiver<bool>,
    ) -> Result<WatchEvent> {
        let mut gone = self.host.closed();
        if *cancel.borrow() || *gone.borrow() {
            return Ok(closed("stopped"));
        }
        let start = async {
            self.check_pane(&access).await?;
            self.stream(&access).await
        };
        let mut stream = tokio::select! { biased;
            _ = access.cancelled() => return Ok(closed("stopped")),
            _ = cancel.changed() => return Ok(closed("stopped")),
            _ = gone.changed() => return Ok(closed("disconnected")),
            result = start => result?,
        };
        let result = tokio::select! { biased;
            _ = access.cancelled() => Ok(closed("stopped")),
            _ = cancel.changed() => Ok(closed("stopped")),
            _ = gone.changed() => Ok(closed("disconnected")),
            result = self.keep_checking(&access) => result.map(|()| closed("stopped")),
            result = receive(&mut stream, &access, &events, self.herdr.as_ref().map(|pane| pane.session.as_str())) => result,
        };
        stream.close().await;
        let event = result?;
        if matches!(&event, WatchEvent::Frame { frame } if frame["type"] == "page") {
            let verify = async {
                self.check_pane(&access).await?;
                match &self.host {
                    Host::Remote(session)
                        if !Arc::ptr_eq(session, &self.state.session(&self.session_id).await?) =>
                    {
                        return Err(SshError::new(
                            "disconnected",
                            "The conversation host session changed",
                        ));
                    }
                    Host::Remote(_) => {}
                    #[cfg(desktop)]
                    Host::Local(_) => {}
                }
                access.check()?;
                Ok(())
            };
            tokio::select! { biased;
                _ = access.cancelled() => return Ok(closed("stopped")),
                _ = cancel.changed() => return Ok(closed("stopped")),
                _ = gone.changed() => return Ok(closed("disconnected")),
                result = verify => result?,
            }
        }
        Ok(event)
    }
}

async fn receive(
    stream: &mut CommandStream,
    access: &AccessLease,
    events: &Channel<WatchEvent>,
    expected_branch: Option<&str>,
) -> Result<WatchEvent> {
    let mut pending = Vec::new();
    let mut wire = Wire {
        remote_marker: matches!(stream, CommandStream::Remote(_)),
        ..Wire::default()
    };
    let mut exited = false;
    let mut deadline = Instant::now() + QUIET;
    loop {
        let chunk = tokio::select! { biased;
            _ = tokio::time::sleep_until(deadline) => return Err(SshError::new("timeout", "The conversation read stopped progressing")),
            next = next(stream, &mut exited) => next?,
        };
        let data = match chunk {
            Chunk::Data(data) => data,
            Chunk::Closed => return wire.finish(&pending),
            Chunk::Failed => {
                #[cfg(desktop)]
                if let CommandStream::Local(local) = stream {
                    // The local command runner has the same closed exit classes as the
                    // remote marker wrapper. Once it spoke this protocol, its failure is real.
                    if !wire.hello && pending.is_empty() && local.companion_unavailable()? {
                        return Ok(WatchEvent::Unavailable {
                            reason: "companion_required",
                        });
                    }
                }
                return Err(SshError::new(
                    "remote_command_failed",
                    "The conversation read failed",
                ));
            }
            Chunk::Other => continue,
        };
        for byte in data {
            if byte != b'\n' {
                if pending.len() >= MAX_LINE {
                    return Err(SshError::new(
                        "output_too_large",
                        "A conversation page frame exceeds its limit",
                    ));
                }
                pending.push(byte);
                continue;
            }
            let line = wire.line(&pending, expected_branch)?;
            pending.clear();
            match line {
                Line::Buffered => {}
                Line::End(event) => return Ok(event),
                Line::Progress(frame) => {
                    deadline = Instant::now() + QUIET;
                    access
                        .with_current(|| events.send(WatchEvent::Frame { frame }))?
                        .map_err(|_| {
                            SshError::new("disconnected", "The conversation read closed")
                        })?;
                }
            }
        }
    }
}

async fn next(stream: &mut CommandStream, exited: &mut bool) -> Result<Chunk> {
    match stream {
        CommandStream::Remote(channel) => Ok(match channel.wait().await {
            Some(ChannelMsg::Data { data }) => Chunk::Data(data.to_vec()),
            Some(ChannelMsg::ExitStatus { exit_status: 0 }) => {
                *exited = true;
                Chunk::Other
            }
            Some(ChannelMsg::ExitStatus { .. }) => Chunk::Failed,
            Some(ChannelMsg::Close) | None if *exited => Chunk::Closed,
            Some(ChannelMsg::Close) | None => Chunk::Failed,
            _ => Chunk::Other,
        }),
        #[cfg(desktop)]
        CommandStream::Local(_) => stream.next().await,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn after_hello() -> Wire {
        let mut wire = Wire::default();
        let hello = br#"{"type":"hello","mode":"page","protocol":1,"agent":"codex","limit":50,"companion":"1.2.3"}"#;
        assert!(matches!(wire.line(hello, None), Ok(Line::Progress(_))));
        wire
    }

    fn page() -> Value {
        json!({"type":"page","page":{"schemaVersion":1,"agent":"codex","view":"active_branch","branchId":"owned","messages":[],"nextOffset":27,"hasMore":false,"truncated":false}})
    }

    #[test]
    fn holds_the_single_page_until_a_complete_stream_end() {
        let mut wire = after_hello();
        let page = serde_json::to_vec(&page()).unwrap();
        assert!(matches!(
            wire.line(&page, Some("owned")),
            Ok(Line::Buffered)
        ));
        assert!(wire.line(&page, Some("owned")).is_err());
        assert!(
            matches!(wire.finish(b""), Ok(WatchEvent::Frame {frame}) if frame["page"]["branchId"] == "owned")
        );
        let mut wire = after_hello();
        wire.line(&page, None).unwrap();
        assert!(wire.finish(b"partial").is_err());
        assert!(after_hello().finish(b"").is_err());
    }

    #[test]
    fn rejects_stale_progress_and_pages_for_another_branch() {
        let mut wire = after_hello();
        let progress = br#"{"type":"progress","scannedBytes":12}"#;
        assert!(matches!(wire.line(progress, None), Ok(Line::Progress(_))));
        assert!(wire.line(progress, None).is_err());
        let page = serde_json::to_vec(&page()).unwrap();
        assert!(wire.line(&page, Some("other")).is_err());
        assert!(Wire::default().line(&page, None).is_err());
    }

    #[test]
    fn admits_herdr_before_the_first_record_without_accepting_unbound_history() {
        let mut welcome = page();
        welcome["page"].as_object_mut().unwrap().remove("branchId");
        let read =
            |page: &Value| after_hello().line(&serde_json::to_vec(page).unwrap(), Some("owned"));
        assert!(read(&welcome).is_err());
        welcome["page"]["nextOffset"] = json!(0);
        assert!(matches!(read(&welcome), Ok(Line::Buffered)));
        welcome["page"]["messages"] = json!([{"id":"unverified"}]);
        assert!(read(&welcome).is_err());
    }

    #[test]
    fn recognizes_old_companion_only_from_its_exact_pre_hello_marker() {
        let fallback = COMPANION_REQUIRED.as_bytes();
        assert!(matches!(
            (Wire {
                remote_marker: true,
                ..Wire::default()
            })
            .line(fallback, None),
            Ok(Line::End(WatchEvent::Unavailable {
                reason: "companion_required"
            }))
        ));
        assert!(Wire::default().line(fallback, None).is_err());
        let mut shown = after_hello();
        shown.remote_marker = true;
        assert!(shown.line(fallback, None).is_err());
        let end = br#"{"type":"end","reason":"InvalidEvent"}"#;
        assert!(
            matches!(after_hello().line(end, None), Ok(Line::End(WatchEvent::Frame {frame})) if frame["reason"] == "InvalidEvent")
        );
        assert!(Wire::default().line(end, None).is_err());
        assert!(after_hello()
            .line(br#"{"type":"end","reason":"untrusted"}"#, None)
            .is_err());
    }

    #[test]
    fn preserves_the_opaque_window_anchor_and_refuses_other_targets() {
        let target = WatchTarget::Reference {
            agent: "codex".into(),
            reference: "11111111-1111-4111-8111-111111111111".into(),
            inline_images: false,
            allow_large_history: true,
        };
        let window = serde_json::from_value(json!({"before":"anchor ' /"})).unwrap();
        let base = super::super::target_command(&target).unwrap();
        let line = command(&target, base, window).unwrap();
        assert_eq!(
            crate::companion::words(&line).unwrap(),
            [
                "lazysh-agent",
                "transcript-watch",
                "--agent",
                "codex",
                "--reference",
                "11111111-1111-4111-8111-111111111111",
                "--limit",
                "50",
                "--allow-large-history",
                "--once-page",
                "--before=anchor ' /"
            ]
        );
        assert!(command(
            &WatchTarget::HerdrEvents {
                herdr_session: "owned".into()
            },
            String::new(),
            TranscriptWindow::default()
        )
        .is_err());
    }
}
