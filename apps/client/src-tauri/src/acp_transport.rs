//! Owned duplex companion stream; no renderer API or provider credentials.
use crate::{
    app_lock::AccessLease,
    host::{Chunk, CommandStream, Host},
    ssh::{self, Result, SshError},
};
use std::time::Duration;
use tokio::{
    sync::{mpsc, oneshot, watch},
    task::JoinHandle,
};

const MAX_FRAME: usize = 64 * 1024;
const BUDGET: Duration = Duration::from_secs(10);

// Both native admission and companion negotiation use this single compile-time gate.
pub(crate) const FORM_FIXTURE: bool = cfg!(feature = "acp-form-test-fixtures");

fn companion_command(permissions: bool) -> &'static str {
    match (permissions, FORM_FIXTURE) {
        (false, false) => "lazysh-agent antigravity-acp-stream",
        (true, false) => "lazysh-agent antigravity-acp-stream --permissions",
        (false, true) => "lazysh-agent antigravity-acp-stream --test-forms",
        (true, true) => "lazysh-agent antigravity-acp-stream --permissions --test-forms",
    }
}

struct Write {
    bytes: Vec<u8>,
    done: oneshot::Sender<Result<()>>,
}

pub(crate) struct AcpTransport {
    writes: mpsc::Sender<Write>,
    output: tokio::sync::Mutex<mpsc::Receiver<Vec<u8>>>,
    task: JoinHandle<()>,
    lease: AccessLease,
}

impl AcpTransport {
    /// The host is already resolved from the user's guarded host session.
    pub(crate) async fn open(host: &Host, lease: &AccessLease, permissions: bool) -> Result<Self> {
        let closed = host.closed();
        let stream = ssh::until_closed(
            lease,
            closed.clone(),
            host.companion_stream(lease, companion_command(permissions).into()),
        )
        .await?;
        Ok(Self::own(stream, lease.clone(), closed))
    }

    pub(crate) fn own(
        stream: CommandStream,
        lease: AccessLease,
        closed: watch::Receiver<bool>,
    ) -> Self {
        let (writes, requests) = mpsc::channel(8);
        let (events, output) = mpsc::channel(32);
        let task = tokio::spawn(drive(stream, lease.clone(), closed, requests, events));
        Self {
            writes,
            output: tokio::sync::Mutex::new(output),
            task,
            lease,
        }
    }

    /// Send exactly one bounded newline-terminated frame.
    pub(crate) async fn send(&self, bytes: Vec<u8>) -> Result<()> {
        self.lease.check()?;
        if bytes.len() > MAX_FRAME
            || bytes.last() != Some(&b'\n')
            || bytes[..bytes.len().saturating_sub(1)].contains(&b'\n')
        {
            return Err(SshError::new("invalid_input", "Invalid ACP stream frame"));
        }
        let (done, result) = oneshot::channel();
        self.writes
            .send(Write { bytes, done })
            .await
            .map_err(|_| SshError::new("disconnected", "ACP stream closed"))?;
        result
            .await
            .map_err(|_| SshError::new("disconnected", "ACP stream closed"))??;
        self.lease.check()?;
        Ok(())
    }

    pub(crate) fn close(&self) {
        self.task.abort();
    }

    /// Read a transport chunk. Framing and session validation belong to the consumer.
    pub(crate) async fn next(&self) -> Result<Option<Vec<u8>>> {
        self.lease.check()?;
        let next = self.output.lock().await.recv().await;
        self.lease.check()?;
        Ok(next)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fixture_negotiation_requires_explicit_build_feature() {
        assert_eq!(FORM_FIXTURE, cfg!(feature = "acp-form-test-fixtures"));
        for permissions in [false, true] {
            let command = companion_command(permissions);
            assert_eq!(command.contains("--test-forms"), FORM_FIXTURE);
            assert_eq!(command.contains("--permissions"), permissions);
        }
        #[cfg(not(feature = "acp-form-test-fixtures"))]
        assert!(!FORM_FIXTURE);
    }
}
impl Drop for AcpTransport {
    fn drop(&mut self) {
        self.task.abort();
    }
}

async fn drive(
    mut stream: CommandStream,
    lease: AccessLease,
    mut closed: watch::Receiver<bool>,
    mut requests: mpsc::Receiver<Write>,
    events: mpsc::Sender<Vec<u8>>,
) {
    if lease.check().is_ok() && !*closed.borrow() {
        loop {
            tokio::select! { biased;
                _ = lease.cancelled() => break,
                _ = closed.changed() => break,
                request = requests.recv() => {
                    let Some(mut request) = request else { break };
                    let result = tokio::select! { biased;
                        _ = lease.cancelled() => Err(SshError::new("app_locked", "App access changed")),
                        _ = closed.changed() => Err(SshError::new("disconnected", "Session closed")),
                        _ = request.done.closed() => Err(SshError::new("disconnected", "ACP write abandoned")),
                        result = tokio::time::timeout(BUDGET, stream.write(&request.bytes)) => result.unwrap_or_else(|_| Err(SshError::new("timeout", "ACP write timed out"))),
                    };
                    let failed = result.is_err();
                    let _ = request.done.send(result);
                    if failed { break; }
                }
                chunk = stream.next() => match chunk {
                    Ok(Chunk::Data(data)) => if !matches!(lease.with_current(|| events.try_send(data)), Ok(Ok(()))) { break; },
                    Ok(Chunk::Other) => {},
                    _ => break,
                },
            }
        }
    }
    stream.close().await;
}
