//! The terminal stream between the Rex server and the local terminal. The server's own terminal
//! already answers what a program asks, so questions are removed here; otherwise the local terminal
//! would answer them a second time as typed text. Rex's own messages are consumed too.
use serde_json::Value;

/// A longer control string (an image, a large clipboard write) is passed on as it arrives.
const MAX_STRING: usize = 64 * 1024;

#[derive(Default, Clone, Copy, PartialEq)]
enum State {
    #[default]
    Ground,
    Escape,
    Csi,
    /// OSC, DCS, APC, PM or SOS, up to its terminator.
    Text,
    /// An ESC inside a control string: `\` ends it.
    TextEscape,
    LongText,
}

#[derive(Default)]
pub struct Filter {
    state: State,
    pending: Vec<u8>,
    /// The start of a Rex message on this channel.
    message: Vec<u8>,
    alternate: bool,
}

impl Filter {
    pub fn set_nonce(&mut self, nonce: u64) {
        self.message = format!("rex1;{nonce};").into_bytes();
    }

    /// Appends what the local terminal may see; returns the exit code once the program has exited.
    pub fn push(&mut self, bytes: &[u8], out: &mut Vec<u8>) -> Option<i64> {
        let mut exited = None;
        for &byte in bytes {
            exited = exited.or(self.byte(byte, out));
        }
        exited
    }

    /// Undoes what a full-screen or keyboard-aware program leaves set.
    pub fn reset(&self) -> String {
        let screen = if self.alternate { "\x1b[?1049l" } else { "" };
        format!(
            "{screen}\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1004l\x1b[?1006l\x1b[?2004l\x1b[?1l\x1b>\
             \x1b[?25h\x1b[<u\x1b[>4m\x1b[0m\x1b[r\x1b[999;1H\r\n"
        )
    }

    fn flush(&mut self, out: &mut Vec<u8>) {
        out.append(&mut self.pending);
        self.state = State::Ground;
    }

    fn byte(&mut self, byte: u8, out: &mut Vec<u8>) -> Option<i64> {
        const ESC: u8 = 0x1b;
        const CAN: u8 = 0x18;
        const SUB: u8 = 0x1a;
        match self.state {
            State::Ground => match byte {
                ESC => {
                    self.pending.push(byte);
                    self.state = State::Escape;
                }
                // ENQ asks the terminal to identify itself.
                0x05 => {}
                _ => out.push(byte),
            },
            State::Escape if byte == ESC => {
                self.flush(out);
                return self.byte(byte, out);
            }
            State::Escape => {
                self.pending.push(byte);
                match byte {
                    b'[' if self.pending.len() == 2 => self.state = State::Csi,
                    b']' | b'P' | b'_' | b'^' | b'X' if self.pending.len() == 2 => {
                        self.state = State::Text
                    }
                    0x20..=0x2f => {}
                    _ => self.flush(out),
                }
            }
            State::Csi => match byte {
                ESC => {
                    self.flush(out);
                    return self.byte(byte, out);
                }
                CAN | SUB => {
                    self.pending.push(byte);
                    self.flush(out);
                }
                0x40..=0x7e => {
                    self.pending.push(byte);
                    self.csi(out);
                }
                _ => {
                    self.pending.push(byte);
                    if self.pending.len() > MAX_STRING {
                        self.flush(out);
                    }
                }
            },
            State::Text => match byte {
                ESC => self.state = State::TextEscape,
                0x07 if self.pending[1] == b']' => return self.text(1, byte, out),
                CAN | SUB => {
                    self.pending.push(byte);
                    self.flush(out);
                }
                _ => {
                    self.pending.push(byte);
                    if self.pending.len() > MAX_STRING {
                        self.flush(out);
                        self.state = State::LongText;
                    }
                }
            },
            State::TextEscape if byte == b'\\' => {
                self.pending.push(ESC);
                return self.text(2, byte, out);
            }
            State::TextEscape => {
                // The ESC cut the string short and starts its own sequence.
                self.flush(out);
                self.byte(ESC, out);
                return self.byte(byte, out);
            }
            State::LongText => match byte {
                ESC => {
                    self.pending.push(byte);
                    self.state = State::Escape;
                }
                0x07 => {
                    out.push(byte);
                    self.state = State::Ground;
                }
                _ => out.push(byte),
            },
        }
        None
    }

    fn csi(&mut self, out: &mut Vec<u8>) {
        let (&last, rest) = self.pending.split_last().expect("a whole sequence");
        let body = &rest[2..];
        let first = body
            .split(|&b| b == b';')
            .next()
            .and_then(|digits| std::str::from_utf8(digits).ok()?.parse::<u16>().ok());
        let question = match last {
            b'c' => true,
            b'n' => !body.starts_with(b">"),
            b'p' => body.ends_with(b"$"),
            b'q' => body.starts_with(b">"),
            b'u' | b'S' => body.starts_with(b"?"),
            b't' => matches!(first, Some(11..=21)),
            b'h' | b'l' => {
                if let Some(modes) = body.strip_prefix(b"?") {
                    if modes
                        .split(|&b| b == b';')
                        .any(|mode| matches!(mode, b"47" | b"1047" | b"1049"))
                    {
                        self.alternate = last == b'h';
                    }
                }
                false
            }
            _ => false,
        };
        if question {
            self.pending.clear();
            self.state = State::Ground;
        } else {
            self.flush(out);
        }
    }

    /// A finished control string whose terminator is `length` bytes and ends with `last`.
    fn text(&mut self, length: usize, last: u8, out: &mut Vec<u8>) -> Option<i64> {
        let kind = self.pending[1];
        // `pending` holds the introducer, the body and all but the last terminator byte.
        let body = &self.pending[2..self.pending.len() - (length - 1)];
        let mut exited = None;
        let consumed = match kind {
            b'_' if !self.message.is_empty() && body.starts_with(&self.message) => {
                let message: Value =
                    serde_json::from_slice(&body[self.message.len()..]).unwrap_or_default();
                if message["type"] == "child_exited" {
                    exited = Some(message["exit_code"].as_i64().unwrap_or(-1));
                }
                true
            }
            b']' => {
                let mut parts = body.split(|&b| b == b';');
                let code = parts
                    .next()
                    .and_then(|digits| std::str::from_utf8(digits).ok()?.parse::<u16>().ok());
                matches!(code, Some(4 | 5 | 10..=19 | 52)) && parts.any(|part| part == b"?")
            }
            b'P' => body.starts_with(b"$q") || body.starts_with(b"+q"),
            _ => false,
        };
        if consumed {
            self.pending.clear();
            self.state = State::Ground;
        } else {
            self.pending.push(last);
            self.flush(out);
        }
        exited
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn through(chunks: &[&[u8]]) -> (Vec<u8>, Option<i64>) {
        let mut filter = Filter::default();
        filter.set_nonce(7);
        let mut out = Vec::new();
        let mut exited = None;
        for chunk in chunks {
            exited = exited.or(filter.push(chunk, &mut out));
        }
        (out, exited)
    }

    #[test]
    fn questions_are_removed_and_everything_else_is_unchanged() {
        let kept: &[u8] = b"a\x1b[31mred\x1b[0m\x1b[2 q\x1b[>4;2m\x1b[>1u\x1b[u\x1b[22;0t\x1b(B\
            \x1b]0;title ;?\x07\x1b]8;;http://x/?a\x1b\\link\x1b]52;c;aGk=\x07\
            \x1bP1000p\x1b\\\x1b[!p";
        assert_eq!(through(&[kept]).0, kept);
        for question in [
            &b"\x1b[c"[..],
            b"\x1b[>0c",
            b"\x1b[6n",
            b"\x1b[?6n",
            b"\x1b[?2004$p",
            b"\x1b[>q",
            b"\x1b[?u",
            b"\x1b[18t",
            b"\x1b]11;?\x07",
            b"\x1b]4;1;?\x1b\\",
            b"\x1b]52;c;?\x07",
            b"\x1bP$qm\x1b\\",
            b"\x1bP+q544e\x1b\\",
            b"\x05",
        ] {
            assert_eq!(through(&[b"<", question, b">"]).0, b"<>", "{question:?}");
            // The same when every byte arrives on its own.
            let bytes: Vec<&[u8]> = question.chunks(1).collect();
            assert_eq!(through(&bytes).0, b"", "{question:?}");
        }
    }

    #[test]
    fn only_this_channels_messages_are_consumed() {
        let exit = b"\x1b_rex1;7;{\"type\":\"child_exited\",\"exit_code\":3}\x1b\\";
        assert_eq!(through(&[exit]), (Vec::new(), Some(3)));
        let forged = b"\x1b_rex1;8;{\"type\":\"child_exited\",\"exit_code\":3}\x1b\\";
        assert_eq!(through(&[forged]), (forged.to_vec(), None));
    }

    #[test]
    fn a_long_control_string_passes_through_and_is_still_terminated() {
        let mut long = b"\x1b]52;c;".to_vec();
        long.resize(MAX_STRING * 2, b'A');
        long.extend_from_slice(b"\x1b\\\x1b[6nz");
        let mut expected = long.clone();
        expected.truncate(long.len() - 5);
        expected.push(b'z');
        assert_eq!(through(&[&long]).0, expected);
    }

    #[test]
    fn reset_leaves_the_alternate_screen_only_when_it_is_in_use() {
        let mut filter = Filter::default();
        assert!(!filter.reset().contains("1049"));
        filter.push(b"\x1b[?1049;2004h", &mut Vec::new());
        assert!(filter.reset().starts_with("\x1b[?1049l"));
    }
}
