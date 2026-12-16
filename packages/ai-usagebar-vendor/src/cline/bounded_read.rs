//! Run one blocking credential-store read on its own thread so a stalled filesystem cannot stall
//! the caller.
//!
//! Windows has no non-blocking open: a file on an unreachable share, a cloud placeholder that is
//! still downloading or a driver that never answers keeps `open` and `read` inside the kernel.
//! The caller waits at most the deadline. The reader thread owns its handle and buffer, so
//! nothing is freed under a pending request; the caller asks Windows to cancel that thread's
//! pending synchronous I/O and walks away. Readers alive at once are capped, so a driver that
//! never answers costs a bounded number of threads and handles and later reads fail fast.
//!
//! Shortcut: cancellation is best effort (a driver may ignore it, and a request that lands
//! between two calls finds nothing pending). The reader checks the shared deadline before each
//! new filesystem phase. The cap still bounds resources held by an operation already in flight.

use std::io::{self, Read};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc;
use std::thread::{Builder, JoinHandle};
use std::time::{Duration, Instant};

/// A credential store is a small local JSON file; a read this slow is stalled, not slow.
pub const DEADLINE: Duration = Duration::from_secs(3);

/// Readers alive at once for the credential stores, running or stranded.
pub static STORE_READERS: Gate = Gate::new(4);

/// Caps the readers alive at once.
pub struct Gate {
    live: AtomicUsize,
    max: usize,
}

impl Gate {
    pub const fn new(max: usize) -> Self {
        Self {
            live: AtomicUsize::new(0),
            max,
        }
    }

    fn enter(&'static self) -> Option<Slot> {
        if self.live.fetch_add(1, Ordering::AcqRel) < self.max {
            return Some(Slot(self));
        }
        self.live.fetch_sub(1, Ordering::AcqRel);
        None
    }
}

/// Held by the reader thread, so a stranded reader keeps counting until it really ends.
struct Slot(&'static Gate);

impl Drop for Slot {
    fn drop(&mut self) {
        self.0.live.fetch_sub(1, Ordering::AcqRel);
    }
}

/// Run `work` on a reader thread with the caller's absolute deadline.
/// Return `None` on a miss, a panic, a timeout or a full gate.
pub fn run<T: Send + 'static>(
    gate: &'static Gate,
    timeout: Duration,
    work: impl FnOnce(Instant) -> Option<T> + Send + 'static,
) -> Option<T> {
    let deadline = Instant::now() + timeout;
    let slot = gate.enter()?;
    let (done, result) = mpsc::sync_channel(1);
    let reader = Builder::new()
        .name("cline-store-reader".into())
        .spawn(move || {
            let _slot = slot;
            let _ = done.send(work(deadline));
        })
        .ok()?;
    match result.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
        Ok(found) => {
            let _ = reader.join();
            found
        }
        Err(_) => {
            cancel_pending_io(&reader);
            None
        }
    }
}

/// Each filesystem phase checks before starting. A call already in progress may still be blocked.
pub fn before_deadline<T>(
    deadline: Option<Instant>,
    phase: impl FnOnce() -> Option<T>,
) -> Option<T> {
    if has_time(deadline) { phase() } else { None }
}

fn has_time(deadline: Option<Instant>) -> bool {
    deadline.is_none_or(|deadline| Instant::now() < deadline)
}

/// Read at most the size limit, checking between the underlying reads of the string.
pub fn read_text(reader: impl Read, limit: u64, deadline: Option<Instant>) -> Option<String> {
    let mut text = String::new();
    DeadlineReader { reader, deadline }
        .take(limit + 1)
        .read_to_string(&mut text)
        .ok()?;
    (text.len() as u64 <= limit).then_some(text)
}

struct DeadlineReader<R> {
    reader: R,
    deadline: Option<Instant>,
}

impl<R: Read> Read for DeadlineReader<R> {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        if !has_time(self.deadline) {
            return Err(io::ErrorKind::TimedOut.into());
        }
        self.reader.read(buffer)
    }
}

fn cancel_pending_io(reader: &JoinHandle<()>) {
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        // SAFETY: the thread handle stays valid while `reader` lives and the call only reads it.
        let _ =
            unsafe { windows_sys::Win32::System::IO::CancelSynchronousIo(reader.as_raw_handle()) };
    }
    #[cfg(not(windows))]
    let _ = reader;
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicBool;

    /// Wait for a reader that was left behind to give its slot back.
    fn wait_until_idle(gate: &Gate) {
        let start = Instant::now();
        while gate.live.load(Ordering::Acquire) != 0 {
            assert!(
                start.elapsed() < Duration::from_secs(10),
                "the reader never released its slot"
            );
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    #[test]
    fn a_read_that_finishes_in_time_returns_its_value_and_its_slot() {
        static GATE: Gate = Gate::new(1);
        assert_eq!(
            run(&GATE, DEADLINE, |deadline| {
                before_deadline(Some(deadline), || Some("store"))
            }),
            Some("store"),
        );
        assert_eq!(GATE.live.load(Ordering::Acquire), 0);
        assert_eq!(run(&GATE, DEADLINE, |_| None::<&str>), None);
        assert_eq!(GATE.live.load(Ordering::Acquire), 0);
    }

    #[test]
    fn a_stalled_read_returns_at_the_deadline_and_frees_its_slot_when_it_ends() {
        static GATE: Gate = Gate::new(1);
        let (release, held) = mpsc::channel::<()>();
        let start = Instant::now();
        let found = run(&GATE, Duration::from_millis(50), move |_| {
            let _ = held.recv();
            Some("late")
        });
        assert_eq!(found, None);
        assert!(
            start.elapsed() < Duration::from_secs(5),
            "the caller must not wait for the stalled reader"
        );
        assert_eq!(
            GATE.live.load(Ordering::Acquire),
            1,
            "a stranded reader keeps its slot"
        );
        release.send(()).unwrap();
        wait_until_idle(&GATE);
    }

    #[test]
    fn an_abandoned_reader_does_not_start_another_phase() {
        static GATE: Gate = Gate::new(1);
        let (release, held) = mpsc::channel::<()>();
        let (next_phase, observed) = mpsc::channel();
        let result = run(&GATE, Duration::from_millis(20), move |deadline| {
            held.recv().ok()?;
            before_deadline(Some(deadline), || next_phase.send(()).ok())
        });
        assert_eq!(result, None);
        release.send(()).unwrap();
        wait_until_idle(&GATE);
        assert!(
            observed.try_recv().is_err(),
            "the abandoned reader started a later filesystem phase"
        );
        assert_eq!(run(&GATE, DEADLINE, |_| Some(())), Some(()));
    }

    struct ShortRead {
        first: Option<(mpsc::Sender<()>, mpsc::Receiver<()>)>,
        next: mpsc::Sender<()>,
    }

    impl Read for ShortRead {
        fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize> {
            if let Some((started, release)) = self.first.take() {
                started.send(()).unwrap();
                release.recv().unwrap();
                bytes[0] = b'x';
                return Ok(1);
            }
            self.next.send(()).unwrap();
            Ok(0)
        }
    }

    #[test]
    fn an_abandoned_short_read_does_not_start_another_read() {
        static GATE: Gate = Gate::new(1);
        let (started, active) = mpsc::channel();
        let (release, held) = mpsc::channel();
        let (next, observed) = mpsc::channel();
        let caller = std::thread::spawn(move || {
            run(&GATE, DEADLINE, |deadline| {
                let reader = ShortRead {
                    first: Some((started, held)),
                    next,
                };
                read_text(reader, 15, Some(deadline))
            })
        });

        active.recv_timeout(DEADLINE).unwrap();
        assert_eq!(caller.join().unwrap(), None);
        release.send(()).unwrap();
        wait_until_idle(&GATE);
        assert!(
            observed.try_recv().is_err(),
            "the abandoned short read caused another underlying read"
        );
    }

    #[test]
    fn a_full_gate_refuses_new_reads_without_running_them() {
        static GATE: Gate = Gate::new(1);
        let (release, held) = mpsc::channel::<()>();
        assert_eq!(
            run(&GATE, Duration::from_millis(20), move |_| {
                let _ = held.recv();
                Some(())
            }),
            None
        );
        let ran = std::sync::Arc::new(AtomicBool::new(false));
        let flag = ran.clone();
        let refused = run(&GATE, DEADLINE, move |_| {
            flag.store(true, Ordering::Release);
            Some(())
        });
        assert_eq!(refused, None);
        assert!(!ran.load(Ordering::Acquire));
        release.send(()).unwrap();
        wait_until_idle(&GATE);
        assert_eq!(run(&GATE, DEADLINE, |_| Some(())), Some(()));
    }

    #[test]
    fn a_panicking_read_is_a_miss_and_frees_its_slot() {
        static GATE: Gate = Gate::new(1);
        assert_eq!(
            run(&GATE, DEADLINE, |_| -> Option<()> { panic!("owned") }),
            None
        );
        wait_until_idle(&GATE);
    }
}
