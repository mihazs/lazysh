use std::{
    io::{BufRead, BufReader},
    os::unix::fs::symlink,
    path::Path,
    process::{Child, Command, Stdio},
};

/// An agent process named `launcher` (a copy of `sh` in `directory`) that pipes `payload` to `lazysh-agent ingest --agent
/// <agent>` (one ingest per newline-separated payload), prints its pid, and stays alive until its stdin closes or it is killed. Returns it once the pid is read.
pub fn spawn(directory: &Path, state: &Path, launcher: &str, agent: &str, payload: &str) -> Child {
    spawn_with(directory, state, launcher, agent, payload, &[])
}

/// `spawn` with extra environment variables for the agent and the hooks it runs.
pub fn spawn_with(
    directory: &Path,
    state: &Path,
    launcher: &str,
    agent: &str,
    payload: &str,
    environment: &[(&str, &str)],
) -> Child {
    let shell = directory.join(launcher);
    symlink("/bin/sh", &shell).unwrap();
    let mut child = Command::new(&shell)
        .env("LAZYSH_STATE_DIR", state)
        .env("AGENT", env!("CARGO_BIN_EXE_lazysh-agent"))
        .env("PAYLOAD", payload)
        .envs(environment.iter().copied())
        .args([
            "-c",
            &format!(
                r#"IFS='
'; for p in $PAYLOAD; do printf '%s' "$p" | "$AGENT" ingest --agent {agent}; done; echo $$; read hold"#
            ),
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut line = String::new();
    BufReader::new(child.stdout.take().unwrap())
        .read_line(&mut line)
        .unwrap();
    assert_eq!(line.trim().parse::<u32>().unwrap(), child.id());
    child
}
