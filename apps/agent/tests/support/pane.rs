//! Runs the companion executable the way a hook does in tmux pane `%7`, with its state in an isolated directory.
use serde_json::Value;
use std::{
    path::Path,
    process::{Command, Output},
};
#[path = "process.rs"]
pub mod process;

pub fn run(directory: &Path, args: &[&str], input: &Value) -> Output {
    process::run(
        Command::new(env!("CARGO_BIN_EXE_lazysh-agent"))
            .args(args)
            .env("LAZYSH_STATE_DIR", directory)
            .env("CLAUDE_CONFIG_DIR", directory)
            .env("CODEX_HOME", directory)
            .env("COPILOT_HOME", directory)
            .env("GEMINI_CLI_HOME", directory)
            .env("TMUX_PANE", "%7"),
        &serde_json::to_vec(input).unwrap(),
    )
}

/// The stdout of a run that must succeed.
#[allow(dead_code)]
pub fn stdout(directory: &Path, args: &[&str], input: &Value) -> Vec<u8> {
    let output = run(directory, args, input);
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    output.stdout
}
