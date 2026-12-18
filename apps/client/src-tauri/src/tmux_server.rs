//! The tmux-family server selection lives in `lazysh-multiplexer-protocol`; only the lookup that reads the terminal's binding stays here.
use crate::{
    bindings::Bindings,
    ssh::{Result, SshError},
};
pub(crate) use lazysh_multiplexer_protocol::tmux_server::{Binary, TmuxServer};

/// The server this terminal is bound to. `binary` names the family a caller expects; a different one never reuses the binding.
pub(crate) fn for_session(
    bindings: &Bindings,
    requested: Option<&str>,
    binary: Option<Binary>,
) -> Result<TmuxServer> {
    let attached = bindings
        .tmux_server
        .lock()
        .map_err(|_| SshError::new("tmux_unavailable", "Cannot read tmux server context"))?
        .clone();
    TmuxServer::attached_or(attached, requested, binary)
}
