//! The base layer of the host and multiplexer code: the error every host operation returns, POSIX
//! shell quoting, the native-built command and the trait that runs one on a host. It depends on
//! neither Tauri nor an SSH stack, so the multiplexer logic built on it compiles and tests without them.
pub use lazysh_access_lease::AccessLease;
use serde::Serialize;
use std::{future::Future, time::Duration};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ConnectReason {
    Lookup,
    Refused,
}

/// The error returned to the renderer: a stable `kind`, a message and the optional connection context.
#[derive(Debug, Clone, Serialize)]
pub struct SshError {
    pub kind: &'static str,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none", rename = "connectReason")]
    pub connect_reason: Option<ConnectReason>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fingerprint: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", rename = "hostId")]
    pub host_id: Option<String>,
}
impl SshError {
    pub fn kind(&self) -> &'static str {
        self.kind
    }
    pub fn message(&self) -> &str {
        &self.message
    }
    pub fn new(kind: &'static str, message: impl ToString) -> Self {
        Self {
            kind,
            message: message.to_string(),
            connect_reason: None,
            fingerprint: None,
            host_id: None,
        }
    }
    pub fn for_host(mut self, host_id: &str) -> Self {
        self.host_id = Some(host_id.into());
        self
    }
    pub fn with_connect_reason(mut self, reason: Option<ConnectReason>) -> Self {
        self.connect_reason = reason;
        self
    }
    pub fn with_fingerprint(mut self, fingerprint: String) -> Self {
        self.fingerprint = Some(fingerprint);
        self
    }
}
impl<E: std::fmt::Display> From<E> for SshError {
    fn from(e: E) -> Self {
        Self::new("ssh_error", e)
    }
}
pub type Result<T> = std::result::Result<T, SshError>;

/// One POSIX shell word: single-quoted, with each embedded quote closed, escaped and reopened.
pub fn quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

/// A native-built command: constant environment plus argv. Remote hosts receive it
/// rendered as a POSIX command line; local hosts execute the argv itself.
pub struct Cmd {
    env: &'static [(&'static str, &'static str)],
    argv: Vec<String>,
    /// Runs Herdr: it may live in the user install directory off the PATH.
    herdr: bool,
}
impl Cmd {
    pub fn new(env: &'static [(&'static str, &'static str)], argv: &[&str]) -> Self {
        Self {
            env,
            argv: argv.iter().map(|arg| (*arg).to_owned()).collect(),
            herdr: false,
        }
    }
    /// A command with no constant environment that is not Herdr, from an argv built elsewhere.
    pub fn from_argv(argv: Vec<String>) -> Self {
        Self {
            env: &[],
            argv,
            herdr: false,
        }
    }
    /// Marks a Herdr command: its owner-checked user install is searched after the PATH.
    pub fn herdr(mut self) -> Self {
        self.herdr = true;
        self
    }
    pub fn is_herdr(&self) -> bool {
        self.herdr
    }
    pub fn arg(mut self, arg: &str) -> Self {
        self.argv.push(arg.to_owned());
        self
    }
    pub fn env(&self) -> &'static [(&'static str, &'static str)] {
        self.env
    }
    pub fn argv(&self) -> &[String] {
        &self.argv
    }
    /// The POSIX command line sent over SSH; every argument is one shell word.
    pub fn render(&self) -> String {
        self.env
            .iter()
            .map(|(name, value)| format!("{name}={value}"))
            .chain(self.argv.iter().map(|arg| {
                // No `=`: zsh expands a word that starts with it (EQUALS).
                if !arg.is_empty()
                    && arg
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"-_./:,+@".contains(&b))
                {
                    arg.clone()
                } else {
                    quote(arg)
                }
            }))
            .collect::<Vec<_>>()
            .join(" ")
    }
}

/// A host that runs a native-built command: the SSH session over the wire, this device as argv.
/// Logic generic over it runs against either, and against a fake in tests.
pub trait CmdExec: Sync {
    /// Runs `cmd` to completion within `deadline` and returns its stdout, at most `limit` bytes.
    /// A failing exit status is an error; `lease` ends the command when app access changes.
    fn exec_cmd(
        &self,
        lease: &AccessLease,
        cmd: &Cmd,
        deadline: Duration,
        limit: usize,
    ) -> impl Future<Output = Result<String>> + Send;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quote_closes_escapes_and_reopens_around_a_single_quote() {
        assert_eq!(quote("it's"), r"'it'\''s'");
        assert_eq!(quote(""), "''");
    }

    #[test]
    fn render_leaves_plain_words_and_quotes_the_rest() {
        let cmd = Cmd::new(&[("LC_ALL", "C")], &["tmux", "send-keys"])
            .arg("=x")
            .arg("a b")
            .arg("");
        assert_eq!(cmd.render(), "LC_ALL=C tmux send-keys '=x' 'a b' ''");
    }

    #[test]
    fn error_serializes_with_its_context_and_skips_the_absent_fields() {
        let bare = serde_json::to_value(SshError::new("invalid_host", "no")).unwrap();
        assert_eq!(
            bare,
            serde_json::json!({ "kind": "invalid_host", "message": "no" })
        );
        let full = SshError::new("connect_failed", "down")
            .with_connect_reason(Some(ConnectReason::Refused))
            .with_fingerprint("SHA256:x".into())
            .for_host("h1");
        assert_eq!(
            serde_json::to_value(&full).unwrap(),
            serde_json::json!({
                "kind": "connect_failed", "message": "down", "connectReason": "refused",
                "fingerprint": "SHA256:x", "hostId": "h1",
            })
        );
        assert_eq!(full.connect_reason, Some(ConnectReason::Refused));
        assert_eq!(SshError::from("boom").kind(), "ssh_error");
    }
}
