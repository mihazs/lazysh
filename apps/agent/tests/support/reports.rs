//! The reports a companion stored, as `lazysh-agent snapshot` lists them.
use serde_json::Value;
use std::{path::Path, process::Command};

pub fn stored(state: &Path) -> Value {
    let mut snapshot = Command::new(env!("CARGO_BIN_EXE_lazysh-agent"));
    snapshot
        .args(["snapshot", "--limit", "10"])
        .env("LAZYSH_STATE_DIR", state)
        .env("CLAUDE_CONFIG_DIR", state)
        .env("CODEX_HOME", state);
    let output = crate::process::run(&mut snapshot, b"");
    assert!(output.status.success(), "{output:?}");
    let mut snapshot: Value = serde_json::from_slice(&output.stdout).unwrap();
    snapshot["sessions"].take()
}
