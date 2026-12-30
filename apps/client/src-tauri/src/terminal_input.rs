use std::collections::VecDeque;
use std::time::Duration;
use tokio::{sync::oneshot, time::Instant};

// The reference behavior specifies a small inter-step delay without a duration.
pub(crate) const STEP_DELAY: Duration = Duration::from_millis(50);
/// How long a proof of the input's receiver may wait for the writer: an older one is dropped unwritten.
const PROOF_FRESH: Duration = Duration::from_millis(500);

pub(crate) struct InputSequence {
    steps: VecDeque<Vec<u8>>,
    offset: usize,
    ready_at: Instant,
    admitted_at: Instant,
    receipt: Option<Receipt>,
}

/// Input whose receiver was proved just before it was queued.
struct Receipt {
    expires: Instant,
    written: oneshot::Sender<bool>,
}
/// Every writer drops a sequence once it is done with it, so the drop is the answer.
impl Drop for InputSequence {
    fn drop(&mut self) {
        if let Some(receipt) = self.receipt.take() {
            let _ = receipt.written.send(self.steps.is_empty());
        }
    }
}

/// Bytes as they are: encoded input and terminal replies are not text (an X10 mouse report carries
/// bytes above 0x7f), so they must not pass through a `String`.
impl From<Vec<u8>> for InputSequence {
    fn from(data: Vec<u8>) -> Self {
        let now = Instant::now();
        Self {
            steps: if data.is_empty() {
                VecDeque::new()
            } else {
                [data].into()
            },
            offset: 0,
            ready_at: now,
            admitted_at: now,
            receipt: None,
        }
    }
}

impl From<String> for InputSequence {
    fn from(data: String) -> Self {
        data.into_bytes().into()
    }
}

impl InputSequence {
    pub(crate) fn parse(data: String, steps: Option<Vec<String>>) -> Result<Self, String> {
        let Some(steps) = steps else {
            if data.len() > 65536 {
                return Err("Paste at most 64 KiB at once".into());
            }
            return Ok(data.into());
        };
        if !data.is_empty()
            || steps.is_empty()
            || steps.len() > 8
            || steps.iter().any(String::is_empty)
            || steps.iter().map(String::len).sum::<usize>() > 65536
        {
            return Err("A terminal sequence needs 1–8 nonempty steps, at most 64 KiB total, and no separate data".into());
        }
        let now = Instant::now();
        Ok(Self {
            steps: steps.into_iter().map(String::into_bytes).collect(),
            offset: 0,
            ready_at: now,
            admitted_at: now,
            receipt: None,
        })
    }
    /// `data` for a writer that must reach it while the proof made just now still holds. The answer is true once every byte
    /// was handed to the transport, and false when the sequence went stale or the session ended first.
    pub(crate) fn proved(data: String) -> (Self, oneshot::Receiver<bool>) {
        let (written, answer) = oneshot::channel();
        let mut input = Self::from(data);
        input.receipt = Some(Receipt {
            expires: Instant::now() + PROOF_FRESH,
            written,
        });
        (input, answer)
    }
    /// Also true for a proved sequence no writer reached in time, so every writer drops it where it drops empty input.
    pub(crate) fn is_empty(&self) -> bool {
        self.steps.is_empty()
            || self.offset == 0
                && self
                    .receipt
                    .as_ref()
                    .is_some_and(|receipt| Instant::now() > receipt.expires)
    }
    pub(crate) fn is_paced(&self) -> bool {
        self.steps.len() > 1
    }
    pub(crate) fn admitted_at(&self) -> Instant {
        self.admitted_at
    }
    pub(crate) fn ready_at(&self) -> Instant {
        self.ready_at
    }
    pub(crate) fn delay(&self) -> Duration {
        self.ready_at.saturating_duration_since(Instant::now())
    }
    pub(crate) fn bytes(&self) -> &[u8] {
        &self.steps.front().expect("input step exists")[self.offset..]
    }
    pub(crate) fn advance(&mut self, count: usize) {
        assert!(count <= self.bytes().len());
        self.offset += count;
        if self.offset == self.steps.front().unwrap().len() {
            self.steps.pop_front();
            self.offset = 0;
            if !self.steps.is_empty() {
                self.ready_at = Instant::now() + STEP_DELAY;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test(start_paused = true)]
    async fn delay_starts_after_complete_dispatch_with_no_leading_or_trailing_wait() {
        let mut input = InputSequence::parse(
            String::new(),
            Some(vec!["\x1b[24~".into(), "h".into(), "\r".into()]),
        )
        .unwrap();
        assert_eq!(input.delay(), Duration::ZERO);
        input.advance(1);
        tokio::time::advance(Duration::from_secs(1)).await;
        assert_eq!(input.delay(), Duration::ZERO);
        assert_eq!(input.bytes(), b"[24~");
        input.advance(4);
        assert_eq!(input.delay(), STEP_DELAY);
        tokio::time::advance(STEP_DELAY - Duration::from_millis(1)).await;
        assert_eq!(input.delay(), Duration::from_millis(1));
        tokio::time::advance(Duration::from_millis(1)).await;
        input.advance(1);
        assert_eq!(input.delay(), STEP_DELAY);
        tokio::time::advance(STEP_DELAY).await;
        input.advance(1);
        assert!(input.is_empty());
        assert_eq!(input.delay(), Duration::ZERO);
    }
    #[tokio::test(start_paused = true)]
    async fn admission_and_literal_text_do_not_add_delay_or_split_unicode() {
        let text = " 你好,, 😀 ";
        let mut literal = InputSequence::parse(text.into(), None).unwrap();
        tokio::time::advance(Duration::from_secs(60)).await;
        assert_eq!(literal.delay(), Duration::ZERO);
        assert_eq!(literal.bytes(), text.as_bytes());
        literal.advance(text.len());
        assert!(literal.is_empty());
    }
    #[tokio::test(start_paused = true)]
    async fn proved_input_answers_whether_every_byte_was_written_in_time() {
        let (mut written, answer) = InputSequence::proved("ab".into());
        assert!(!written.is_empty());
        written.advance(1);
        // Once a byte is out the rest still goes: half a paste must not stay open.
        tokio::time::advance(PROOF_FRESH * 2).await;
        assert!(!written.is_empty());
        written.advance(1);
        drop(written);
        assert_eq!(answer.await, Ok(true));
        let (stale, answer) = InputSequence::proved("ab".into());
        tokio::time::advance(PROOF_FRESH + Duration::from_millis(1)).await;
        assert!(stale.is_empty());
        drop(stale);
        assert_eq!(answer.await, Ok(false));
    }
    #[test]
    fn encoded_input_that_is_not_text_keeps_every_byte() {
        // An X10 mouse report: bytes above 0x7f, a NUL and a byte no UTF-8 sequence starts with.
        let report = vec![0x1b, b'[', b'M', 0x20, 0xe8, 0x00, 0xff];
        let mut input = InputSequence::from(report.clone());
        assert_eq!(input.bytes(), report);
        input.advance(report.len());
        assert!(input.is_empty());
        assert!(InputSequence::from(Vec::new()).is_empty());
    }
    #[test]
    fn sequence_limits_preserve_one_queue_items_existing_byte_budget() {
        for steps in [
            vec![],
            vec![String::new()],
            vec!["a".into(); 9],
            vec!["x".repeat(65537)],
        ] {
            assert!(InputSequence::parse(String::new(), Some(steps)).is_err());
        }
        assert!(InputSequence::parse("data".into(), Some(vec!["a".into()])).is_err());
        assert!(InputSequence::parse(String::new(), Some(vec!["x".repeat(8192); 8])).is_ok());
        assert!(InputSequence::parse("x".repeat(65536), None).is_ok());
        assert!(InputSequence::parse("x".repeat(65537), None).is_err());
    }
}
