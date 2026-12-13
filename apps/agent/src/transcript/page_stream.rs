//! Progress and one verified bounded page from an owned Codex rollout.
use super::{
    codex_conversation, codex_lineage::ReadMode, herdr_session, watch::Options, window::Window,
    Error, Result, TranscriptAgent, TranscriptPage,
};
use serde_json::json;
use std::{
    cell::{Cell, RefCell},
    io::{self, Write},
    sync::mpsc::{Receiver, TryRecvError},
    time::{Duration, Instant},
};

pub(super) struct Scan<'a, W> {
    out: RefCell<&'a mut W>,
    closed: &'a Receiver<()>,
    cancelled: Cell<bool>,
    scanned: Cell<u64>,
    last: Cell<Instant>,
    interval: Duration,
}
impl<'a, W: Write> Scan<'a, W> {
    pub(super) fn new(
        out: &'a mut W,
        closed: &'a Receiver<()>,
        last: Instant,
        interval: Duration,
    ) -> Self {
        Self {
            out: RefCell::new(out),
            closed,
            cancelled: Cell::new(false),
            scanned: Cell::new(0),
            last: Cell::new(last),
            interval,
        }
    }
    pub(super) fn check_open(&self) -> Result<()> {
        if !matches!(self.closed.try_recv(), Err(TryRecvError::Empty)) {
            self.cancelled.set(true);
        }
        if self.cancelled.get() {
            Err(Error::Io(io::ErrorKind::BrokenPipe.into()))
        } else {
            Ok(())
        }
    }
    pub(super) fn last_frame(&self) -> Instant {
        self.last.get()
    }
    /// Frames indicate that captured source bytes actually advanced. A blocked read
    /// stays quiet and can be retired by the owner instead of appearing healthy.
    pub(super) fn read(&self, bytes: u64, heartbeat: bool) -> Result<()> {
        self.check_open()?;
        if bytes == 0 {
            return Ok(());
        }
        let total = self
            .scanned
            .get()
            .checked_add(bytes)
            .ok_or(Error::TooLarge)?;
        self.scanned.set(total);
        if self.last.get().elapsed() >= self.interval {
            let frame = if heartbeat {
                json!({"type":"heartbeat"})
            } else {
                json!({"type":"progress","scannedBytes":total})
            };
            super::watch::write_frame(&mut **self.out.borrow_mut(), &frame)?;
            self.last.set(Instant::now());
        }
        Ok(())
    }
}

fn run(
    limit: u8,
    closed: &Receiver<()>,
    out: &mut impl Write,
    interval: Duration,
    read: impl FnOnce(&dyn Fn(u64) -> Result<()>) -> Result<TranscriptPage>,
) -> Result<()> {
    use super::watch::write_frame;
    if !matches!(closed.try_recv(), Err(TryRecvError::Empty)) {
        return Ok(());
    }
    write_frame(
        out,
        &json!({
            "type":"hello", "mode":"page", "protocol":super::watch::PROTOCOL,
            "agent":"codex", "limit":limit, "companion":env!("CARGO_PKG_VERSION"),
        }),
    )?;
    let observed = {
        let scan = Scan::new(out, closed, Instant::now(), interval);
        let observed = read(&|bytes| scan.read(bytes, false));
        if scan.check_open().is_err() {
            return Ok(());
        }
        observed
    };
    let result = observed.and_then(|page| write_frame(out, &json!({"type":"page","page":page})));
    if let Err(error) = result {
        write_frame(out, &json!({"type":"end","reason":error.class()}))?;
        return Err(error);
    }
    Ok(())
}

/// Opt-in page mode keeps stdin open for cancellation, like the live transcript watch.
pub fn run_stdio(options: Options, window: &Window, reported: bool) -> Result<()> {
    let ready = matches!(options.agent, TranscriptAgent::Codex)
        && options.allow_large_history
        && options.database_session.is_none()
        && (1..=100).contains(&options.limit);
    if !ready {
        return Err(Error::InvalidArgument);
    }
    run(
        options.limit,
        &crate::stdin_closed(),
        &mut io::stdout().lock(),
        Duration::from_secs(1),
        |observe| {
            let mode = ReadMode::Streaming(observe);
            match (&options.path, &options.session_id) {
                (Some(path), None) => {
                    if reported
                        && matches!(path.symlink_metadata(), Err(error) if error.kind() == io::ErrorKind::NotFound)
                    {
                        return Ok(TranscriptPage::empty_conversation(TranscriptAgent::Codex));
                    }
                    codex_conversation::conversation_with_mode(
                        path,
                        options.limit,
                        options.inline_images,
                        window,
                        mode,
                    )
                }
                (None, Some(id)) => herdr_session::read_herdr_conversation_with_mode(
                    TranscriptAgent::Codex,
                    id,
                    options.limit,
                    window,
                    mode,
                ),
                _ => Err(Error::InvalidArgument),
            }
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;
    use std::sync::mpsc;

    fn frames(out: &[u8]) -> Vec<Value> {
        out.split(|&byte| byte == b'\n')
            .filter(|line| !line.is_empty())
            .map(|line| serde_json::from_slice(line).unwrap())
            .collect()
    }

    #[test]
    fn a_page_follows_real_progress_and_keeps_the_ordinary_page_contract() {
        let (_keep_open, closed) = mpsc::channel();
        let mut out = Vec::new();
        run(1, &closed, &mut out, Duration::ZERO, |observe| {
            observe(4)?;
            observe(0)?;
            observe(8)?;
            Ok(TranscriptPage::empty_conversation(TranscriptAgent::Codex))
        })
        .unwrap();
        let frames = frames(&out);
        assert_eq!(frames.len(), 4);
        assert_eq!(frames[0]["type"], "hello");
        assert_eq!(frames[0]["mode"], "page");
        assert_eq!(frames[1], json!({"type":"progress","scannedBytes":4}));
        assert_eq!(frames[2], json!({"type":"progress","scannedBytes":12}));
        assert_eq!(frames[3]["type"], "page");
        assert_eq!(frames[3]["page"]["view"], "active_branch");
    }

    #[test]
    fn cancellation_after_scan_cannot_publish_a_page() {
        let (cancel, closed) = mpsc::channel();
        let mut out = Vec::new();
        run(1, &closed, &mut out, Duration::ZERO, |observe| {
            observe(16)?;
            cancel.send(()).unwrap();
            assert!(observe(1).is_err());
            Ok(TranscriptPage::empty_conversation(TranscriptAgent::Codex))
        })
        .unwrap();
        let frames = frames(&out);
        assert_eq!(frames.len(), 2);
        assert_eq!(frames[1], json!({"type":"progress","scannedBytes":16}));
    }

    #[test]
    fn verification_error_after_progress_does_not_publish_a_page() {
        let (_keep_open, closed) = mpsc::channel();
        let mut out = Vec::new();
        let result = run(1, &closed, &mut out, Duration::ZERO, |observe| {
            observe(16)?;
            Err(Error::InvalidEvent)
        });
        assert!(matches!(result, Err(Error::InvalidEvent)));
        let frames = frames(&out);
        assert_eq!(frames.len(), 3);
        assert_eq!(frames[2], json!({"type":"end","reason":"InvalidEvent"}));
    }
}
