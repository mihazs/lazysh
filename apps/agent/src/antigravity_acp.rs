//! Explicit, bounded ACP initialization. This does not create or control a session.
use crate::{Error, Result};
use serde_json::{json, Value};
use std::{process::Stdio, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{Child, Command},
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
    runtime.block_on(probe_program(Command::new("agy"), BUDGET))
}

async fn probe_program(mut command: Command, budget: Duration) -> Result<Value> {
    let mut child = spawn(&mut command)?;
    let result = timeout(budget, async {
        let mut input = child.stdin.take().ok_or_else(failure)?;
        input.write_all(b"{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"initialize\",\"params\":{\"protocolVersion\":1,\"clientCapabilities\":{},\"clientInfo\":{\"name\":\"lazysh\",\"version\":\"1\"}}}\n").await.map_err(|_| failure())?;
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
            return validate_capabilities(&message);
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

pub(crate) fn spawn(command: &mut Command) -> Result<Child> {
    command
        .arg("acp")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| failure())
}

pub(crate) fn validate_capabilities(message: &Value) -> Result<Value> {
    let result = message
        .get("result")
        .and_then(Value::as_object)
        .ok_or_else(failure)?;
    if message.get("error").is_some()
        || message.get("method").is_some()
        || message.get("jsonrpc").and_then(Value::as_str) != Some("2.0")
        || result.get("protocolVersion").and_then(Value::as_u64) != Some(1)
    {
        return Err(failure());
    }
    let empty = serde_json::Map::new();
    let agent = match result.get("agentCapabilities") {
        Some(value) => value.as_object().ok_or_else(failure)?,
        None => &empty,
    };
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
    use std::fs;

    async fn fixture(script: &str, budget: Duration) -> Result<Value> {
        let directory = tempfile::tempdir().unwrap();
        let program = directory.path().join("agy");
        fs::write(&program, format!("#!/bin/sh\n{script}\n")).unwrap();
        let mut command = Command::new("/bin/sh");
        command.arg(program);
        probe_program(command, budget).await
    }

    #[test]
    fn omitted_capabilities_use_defaults_and_malformed_values_are_rejected() {
        let response = |result: Value| json!({"jsonrpc":"2.0","id":1,"result":result});
        let absent = validate_capabilities(&response(json!({"protocolVersion":1}))).unwrap();
        let empty = validate_capabilities(&response(
            json!({"protocolVersion":1,"agentCapabilities":{}}),
        ))
        .unwrap();
        assert_eq!(absent, empty);
        assert_eq!(
            absent["sessions"],
            json!({"load":false,"resume":false,"list":false,"close":false})
        );
        assert_eq!(
            absent["prompts"],
            json!({"image":false,"embeddedContext":false})
        );
        for bad in [Value::Null, json!("invalid"), json!([]), json!(false)] {
            assert!(validate_capabilities(&response(
                json!({"protocolVersion":1,"agentCapabilities":bad})
            ))
            .is_err());
        }
        assert!(validate_capabilities(&response(json!({"protocolVersion":2}))).is_err());
    }

    #[tokio::test]
    async fn correlates_initialization_and_returns_only_capabilities() {
        let value = fixture(
            r#"IFS= read -r request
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
    async fn rejects_responses_with_error_or_method() {
        for extra in [
            r#","error":{"code":-1,"message":"failed"}"#,
            r#","method":"session/update""#,
        ] {
            let frame = format!(
                r#"{{"jsonrpc":"2.0","id":1,"result":{{"protocolVersion":1,"agentCapabilities":{{}}}}{extra}}}"#
            );
            let script = format!("IFS= read -r request; printf '%s\\n' '{frame}'");
            assert!(fixture(&script, BUDGET).await.is_err());
        }
    }

    #[tokio::test]
    async fn keeps_input_open_while_server_replies() {
        let script = r#"python3 -c '
import os,select,sys
while os.read(0, 1) != b"\n":
    pass
ready, _, _ = select.select([0], [], [], 0.05)
if ready and os.read(0, 1) == b"":
    sys.exit(1)
print("{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"protocolVersion\":1,\"agentCapabilities\":{}}}", flush=True)
'"#;
        assert!(fixture(script, BUDGET).await.is_ok());
    }

    #[tokio::test]
    async fn terminates_the_provider_after_a_valid_response() {
        let directory = tempfile::tempdir().unwrap();
        let program = directory.path().join("agy");
        let pid_file = directory.path().join("pid");
        let script = format!(
            "#!/bin/sh\nIFS= read -r request\necho $$ > '{}'\nprintf '%s\\n' '{{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{{\"protocolVersion\":1,\"agentCapabilities\":{{}}}}}}'\nexec sleep 10\n",
            pid_file.display()
        );
        fs::write(&program, script).unwrap();
        let mut command = Command::new("/bin/sh");
        command.arg(program);
        probe_program(command, BUDGET).await.unwrap();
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
