//! A fixture launcher for Claude Code's documented exec form: `command` is spawned directly with `args` as the
//! argument vector, no shell. The real Claude Code needs an account, so this stands for it; what it shows is that
//! the rendered handler needs no quoting for any path the file system allows.
use serde_json::Value;
use std::{
    io::{ErrorKind, Write},
    path::Path,
    process::{Command, Stdio},
    time::{Duration, Instant},
};

/// Runs `handler` with `payload` on stdin and an empty `PATH`, so only the absolute path can reach the companion.
pub fn run(handler: &Value, state: &Path, payload: &Value) {
    let args = handler["args"]
        .as_array()
        .expect("the exec form carries args")
        .iter()
        .map(|arg| arg.as_str().unwrap());
    let mut command = Command::new(handler["command"].as_str().unwrap());
    command
        .args(args)
        .env("PATH", "")
        .env("LAZYSH_STATE_DIR", state)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    // A sibling fork can still hold the freshly copied companion open for writing (ETXTBSY) for a moment.
    let deadline = Instant::now() + Duration::from_secs(10);
    let mut child = loop {
        match command.spawn() {
            Err(error)
                if error.kind() == ErrorKind::ExecutableFileBusy && Instant::now() < deadline =>
            {
                std::thread::sleep(Duration::from_millis(10))
            }
            spawned => break spawned.unwrap(),
        }
    };
    let _ = child
        .stdin
        .take()
        .unwrap()
        .write_all(&serde_json::to_vec(payload).unwrap());
    let output = child.wait_with_output().unwrap();
    assert!(
        output.status.success() && output.stdout.is_empty() && output.stderr.is_empty(),
        "status={:?} stdout={:?} stderr={:?}",
        output.status.code(),
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
}
