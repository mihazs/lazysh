//! Explicit, bounded ACP initialization. This does not create or control a session.
use crate::{Error, Result};
use serde_json::{json, Value};
use std::{ffi::OsStr, process::Stdio, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::Command,
    time::timeout,
};

const MAX_OUTPUT: u64 = 64 * 1024;
const BUDGET: Duration = Duration::from_secs(5);

fn failure() -> Error {
    Error::Installation("AntigravityAcpUnavailable")
}

/// Probe the executable selected by the host's PATH only after explicit invocation.
pub fn probe() -> Result<Value> {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    runtime.block_on(probe_program(OsStr::new("agy"), BUDGET))
}

async fn probe_program(program: &OsStr, budget: Duration) -> Result<Value> {
    let mut child = Command::new(program)
        .arg("acp")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| failure())?;
    let result = timeout(budget, async {
        let mut input = child.stdin.take().ok_or_else(failure)?;
        input.write_all(b"{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"initialize\",\"params\":{\"protocolVersion\":1,\"clientCapabilities\":{},\"clientInfo\":{\"name\":\"lazysh\",\"version\":\"1\"}}}\n").await.map_err(|_| failure())?;
        drop(input);
        let output = child.stdout.take().ok_or_else(failure)?;
        let mut reader = BufReader::new(output.take(MAX_OUTPUT + 1));
        let mut consumed = 0;
        loop {
            let mut line = Vec::new();
            let read = reader.read_until(b'\n', &mut line).await.map_err(|_| failure())?;
            consumed += read as u64;
            if read == 0 || consumed > MAX_OUTPUT || !line.ends_with(b"\n") {
                return Err(failure());
            }
            let message: Value = serde_json::from_slice(&line).map_err(|_| failure())?;
            if message.get("id") != Some(&json!(1)) {
                continue;
            }
            return capabilities(&message);
        }
    })
    .await
    .map_err(|_| failure())
    .and_then(|result| result);
    // A successful initialization is not authority to keep the server alive.
    let _ = child.kill().await;
    let _ = child.wait().await;
    result
}

fn capabilities(message: &Value) -> Result<Value> {
    let result = message
        .get("result")
        .and_then(Value::as_object)
        .ok_or_else(failure)?;
    if message.get("jsonrpc").and_then(Value::as_str) != Some("2.0")
        || result.get("protocolVersion").and_then(Value::as_u64) != Some(1)
    {
        return Err(failure());
    }
    let agent = result
        .get("agentCapabilities")
        .and_then(Value::as_object)
        .ok_or_else(failure)?;
    let sessions = agent.get("sessionCapabilities").and_then(Value::as_object);
    let prompts = agent.get("promptCapabilities").and_then(Value::as_object);
    Ok(json!({
        "schemaVersion": 1,
        "protocolVersion": 1,
        "sessions": {
            "load": agent.get("loadSession").and_then(Value::as_bool).unwrap_or(false),
            "resume": sessions.is_some_and(|caps| caps.get("resume").is_some_and(Value::is_object)),
            "list": sessions.is_some_and(|caps| caps.get("list").is_some_and(Value::is_object)),
            "close": sessions.is_some_and(|caps| caps.get("close").is_some_and(Value::is_object)),
        },
        "prompts": {
            "image": prompts.and_then(|caps| caps.get("image")).and_then(Value::as_bool).unwrap_or(false),
            "embeddedContext": prompts.and_then(|caps| caps.get("embeddedContext")).and_then(Value::as_bool).unwrap_or(false),
        }
    }))
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::{fs, os::unix::fs::PermissionsExt};

    async fn fixture(script: &str, budget: Duration) -> Result<Value> {
        let directory = tempfile::tempdir().unwrap();
        let program = directory.path().join("agy");
        fs::write(&program, format!("#!/bin/sh\n{script}\n")).unwrap();
        fs::set_permissions(&program, fs::Permissions::from_mode(0o700)).unwrap();
        probe_program(program.as_os_str(), budget).await
    }

    #[tokio::test]
    async fn correlates_initialization_and_returns_only_capabilities() {
        let value = fixture(
            r#"cat >/dev/null
printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{"secret":"ignore"}}' '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1,"agentCapabilities":{"loadSession":true,"sessionCapabilities":{"resume":{},"list":{},"close":{}},"promptCapabilities":{"image":true,"embeddedContext":true}},"authMethods":[{"secret":"never return"}]}}'"#,
            BUDGET,
        ).await.unwrap();
        assert_eq!(
            value["sessions"],
            json!({"load":true,"resume":true,"list":true,"close":true})
        );
        assert_eq!(
            value["prompts"],
            json!({"image":true,"embeddedContext":true})
        );
        assert!(!value.to_string().contains("secret"));
    }

    #[tokio::test]
    async fn rejects_bad_unsupported_truncated_and_oversized_frames() {
        for script in [
            "printf 'not-json\\n'",
            "printf '%s\\n' '{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"protocolVersion\":2,\"agentCapabilities\":{}}}'",
            "printf '%s' '{\"jsonrpc\":\"2.0\",\"id\":1}'",
            "head -c 65537 /dev/zero",
            "printf '%s\\n' '{\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{\"protocolVersion\":1,\"agentCapabilities\":{}}}'",
            "exit 0",
        ] {
            assert!(fixture(script, BUDGET).await.is_err(), "{script}");
        }
    }

    #[tokio::test]
    async fn terminates_the_provider_after_a_valid_response() {
        let directory = tempfile::tempdir().unwrap();
        let program = directory.path().join("agy");
        let pid_file = directory.path().join("pid");
        let script = format!(
            "#!/bin/sh\necho $$ > '{}'\nprintf '%s\\n' '{{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{{\"protocolVersion\":1,\"agentCapabilities\":{{}}}}}}'\nexec sleep 10\n",
            pid_file.display()
        );
        fs::write(&program, script).unwrap();
        fs::set_permissions(&program, fs::Permissions::from_mode(0o700)).unwrap();
        probe_program(program.as_os_str(), BUDGET).await.unwrap();
        let pid: i32 = fs::read_to_string(pid_file)
            .unwrap()
            .trim()
            .parse()
            .unwrap();
        // kill(pid, 0) checks existence without sending a signal.
        assert_eq!(unsafe { libc::kill(pid, 0) }, -1);
    }

    #[tokio::test]
    async fn times_out_when_provider_does_not_respond() {
        assert!(fixture("exec sleep 10", Duration::from_millis(100))
            .await
            .is_err());
    }
}
