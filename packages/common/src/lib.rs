#[cfg(feature = "acp-form")]
pub mod acp_form;
pub mod audio;
pub mod boot_identity;
pub mod fs;
pub mod host_browser;
pub mod private_state;
pub mod record_checkpoint;
#[cfg(feature = "repository-review")]
pub mod repository_review;
#[cfg(feature = "service")]
pub mod server;
#[cfg(feature = "secrets")]
pub mod service_secrets;
pub mod storage_filesystem;
pub mod storage_namespace;
#[cfg(feature = "test-support")]
pub mod test_support;
pub mod tmux_server_instance;
pub mod windows_acl;

pub fn valid_name(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 255
        && value != "."
        && value != ".."
        && !value
            .chars()
            .any(|c| c.is_control() || c == '/' || c == '\\')
}

#[macro_export]
macro_rules! impl_from_error {
    ($error:ty, $variant:ident, $source:ty) => {
        impl From<$source> for $error {
            fn from(error: $source) -> Self {
                Self::$variant(error)
            }
        }
    };
}

#[cfg(target_os = "ios")]
pub type IosHandle<T> = T;
#[cfg(not(target_os = "ios"))]
pub type IosHandle<T> = std::marker::PhantomData<fn() -> T>;

#[cfg(feature = "url")]
pub mod urls;

mod hex_digest;
pub use hex_digest::valid_sha256;

pub mod boxed_stream_prompt;
pub mod claude_mirrored_prompt;
#[cfg(feature = "claude-rewind")]
pub mod claude_rewind;
pub mod codex_async_question;
pub mod codex_blocking_question;
pub mod codex_empty_prompt;
mod guarded_target;
pub mod opencode_stream_prompt;
pub mod terminal_ink;
pub mod tmux_prompt_editor;
pub use guarded_target::{secret_box_seen, valid_guarded_process, valid_guarded_target};

mod windows_profile_path;
pub use windows_profile_path::valid_windows_profile_path;

mod pane_identity;
pub use pane_identity::{valid_herdr_session, valid_pane_identity, valid_thread_id};

/// The name (`pts/<n>` or `tty<n>`) of a Linux `tty_nr` as `/proc/<pid>/stat` reports it: major in bits 8..20, minor split
/// around it. Only pseudo-terminals and virtual consoles are named.
pub fn tty_device(tty_nr: u64) -> Option<String> {
    let major = (tty_nr >> 8) & 0xfff;
    let minor = (tty_nr & 0xff) | ((tty_nr >> 12) & 0xfff00);
    match major {
        136..=143 => Some(format!("pts/{}", minor + (major - 136) * 256)),
        4 if (1..=63).contains(&minor) => Some(format!("tty{minor}")),
        _ => None,
    }
}

/// Exact public Herdr workspace, tab or pane identifier; no labels or aliases.
pub fn valid_herdr_id(value: &str, kind: Option<char>) -> bool {
    let mut parts = value.split(':');
    let valid = |part: &str, prefix| {
        part.starts_with(prefix)
            && part.len() > 1
            && part[1..]
                .bytes()
                .all(|byte| b"123456789ABCDEFGHJKMNPQRSTVWXYZ0".contains(&byte))
    };
    value.len() <= 50
        && valid(parts.next().unwrap_or(""), 'w')
        && match kind {
            None => parts.next().is_none(),
            Some(kind) => {
                parts.next().is_some_and(|part| valid(part, kind)) && parts.next().is_none()
            }
        }
}
