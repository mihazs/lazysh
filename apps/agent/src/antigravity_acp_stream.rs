//! Explicit one-channel ACP session framing for managed host transports.
use crate::{
    antigravity_acp_session::{PromptDriver, PromptEvent, ResumeCandidate, SessionOwner},
    Error, Result,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::Path;
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::Command,
};

const MAX_FRAME: usize = 64 * 1024;

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
enum Request {
    Start {
        cwd: String,
        #[serde(rename = "sessionId")]
        session_id: Option<String>,
    },
    /// An earlier slice of the next `Prompt`, for a message that does not fit one frame.
    PromptPart {
        #[serde(rename = "sessionId")]
        session_id: String,
        text: String,
    },
    Prompt {
        #[serde(rename = "sessionId")]
        session_id: String,
        text: String,
    },
    Decide {
        #[serde(rename = "sessionId")]
        session_id: String,
        token: String,
        option: String,
    },
    FormAnswer {
        #[serde(rename = "sessionId")]
        session_id: String,
        token: String,
        action: String,
        content: Option<Value>,
    },
    Resume {
        #[serde(rename = "sessionId")]
        session_id: String,
        #[serde(default)]
        history: bool,
    },
    Cancel {
        #[serde(rename = "sessionId")]
        session_id: String,
    },
}

fn invalid() -> Error {
    Error::InvalidArgument
}

async fn read_request<R: tokio::io::AsyncBufRead + Unpin>(
    reader: &mut R,
    pending: &mut Vec<u8>,
) -> Result<Option<Request>> {
    loop {
        let available = reader.fill_buf().await.map_err(|_| invalid())?;
        if available.is_empty() {
            return if pending.is_empty() {
                Ok(None)
            } else {
                Err(invalid())
            };
        }
        let count = available
            .iter()
            .position(|b| *b == b'\n')
            .map_or(available.len(), |i| i + 1);
        if pending.len().saturating_add(count) > MAX_FRAME {
            return Err(invalid());
        }
        pending.extend_from_slice(&available[..count]);
        let complete = pending.last() == Some(&b'\n');
        reader.consume(count);
        if complete {
            return serde_json::from_slice(&std::mem::take(pending))
                .map(Some)
                .map_err(|_| invalid());
        }
    }
}

async fn emit<W: tokio::io::AsyncWrite + Unpin>(output: &mut W, value: Value) -> Result<()> {
    let mut frame = serde_json::to_vec(&value).map_err(|_| invalid())?;
    if frame.len() > MAX_FRAME {
        return Err(invalid());
    }
    frame.push(b'\n');
    output.write_all(&frame).await.map_err(|_| invalid())?;
    output.flush().await.map_err(|_| invalid())
}

async fn run<R: tokio::io::AsyncBufRead + Unpin, W: tokio::io::AsyncWrite + Unpin>(
    mut input: R,
    mut output: W,
    permissions: bool,
    forms: bool,
    program: &str,
) -> Result<()> {
    let mut pending = Vec::new();
    let Some(Request::Start { cwd, session_id }) = read_request(&mut input, &mut pending).await?
    else {
        return Err(invalid());
    };
    if !Path::new(&cwd).is_absolute() {
        return Err(invalid());
    }
    // This process is launched on the selected managed host; the stream itself
    // is the host authority, not an identity supplied in a request.
    let mut owner = SessionOwner::default();
    let (mut binding, history) = match session_id {
        Some(session) if !forms => {
            let (binding, history) = owner
                .restore(Command::new(program), "managed-channel", &cwd, session)
                .await?;
            (binding, Some(history))
        }
        Some(_) => return Err(invalid()),
        None => (
            owner
                .start_with_forms(Command::new(program), "managed-channel", &cwd, forms)
                .await?,
            None,
        ),
    };
    let session = binding.session_id().to_owned();
    emit(
        &mut output,
        json!({"type":"ready","schemaVersion":1,"sessionId":session}),
    )
    .await?;
    if let Some(entries) = history {
        emit(
            &mut output,
            json!({"type":"replayed","sessionId":session,"entries":entries}),
        )
        .await?;
    }
    let mut driver: Option<PromptDriver> = None;
    let mut parts = String::new();
    loop {
        tokio::select! {
            request = read_request(&mut input, &mut pending) => match request? {
                None => return Ok(()),
                Some(Request::PromptPart { session_id, text }) if session_id == session => parts.push_str(&text),
                Some(Request::Prompt { session_id, text }) if session_id == session => {
                    let text = std::mem::take(&mut parts) + &text;
                    if let Some(driver) = driver.as_mut() { driver.prompt(&text)?; }
                    else { driver = Some(owner.prompt_with_options(&binding, &text, permissions, forms)?); }
                    emit(&mut output, json!({"type":"accepted","action":"prompt","sessionId":session})).await?;
                }
                Some(Request::Decide { session_id, token, option }) if permissions && session_id == session => {
                    driver.as_ref().ok_or_else(invalid)?.decide(token, option)?;
                }
                Some(Request::FormAnswer { session_id, token, action, content }) if forms && session_id == session => {
                    driver.as_ref().ok_or_else(invalid)?.answer_form(token, action, content)?;
                }
                Some(Request::Resume { session_id, history }) if session_id == session && !forms => {
                    if driver.as_ref().is_some_and(|current| !current.idle()) {
                        emit(&mut output, json!({"type":"resumeUnavailable","sessionId":session})).await?;
                        continue;
                    }
                    let candidate = match ResumeCandidate::prepare(Command::new(program), history).await {
                        Ok(Some(candidate)) => candidate,
                        _ => {
                            emit(&mut output, json!({"type":"resumeUnavailable","sessionId":session})).await?;
                            continue;
                        }
                    };
                    if let Some(current) = driver.take() { current.close().await?; }
                    else { owner.close().await; }
                    let (next_binding, entries) = match candidate.attach(&mut owner, &binding, &cwd).await {
                        Ok(attached) => attached,
                        // A rejected replay must not cost the conversation: load it again without one.
                        Err(error) if history => {
                            let Ok(Some(candidate)) = ResumeCandidate::prepare(Command::new(program), true).await else {
                                return Err(error);
                            };
                            binding = candidate.discarding_history().attach(&mut owner, &binding, &cwd).await?.0;
                            emit(&mut output, json!({"type":"resumeUnavailable","sessionId":session})).await?;
                            continue;
                        }
                        Err(error) => return Err(error),
                    };
                    binding = next_binding;
                    let frame = if history {
                        json!({"type":"replayed","sessionId":session,"entries":entries})
                    } else {
                        json!({"type":"resumed","sessionId":session})
                    };
                    emit(&mut output, frame).await?;
                }
                Some(Request::Cancel { session_id }) if session_id == session => {
                    driver.as_ref().ok_or_else(invalid)?.cancel()?;
                    emit(&mut output, json!({"type":"accepted","action":"cancel","sessionId":session})).await?;
                }
                _ => return Err(invalid()),
            },
            event = async { match driver.as_mut() { Some(driver) => driver.next().await, None => std::future::pending().await } } => {
                match event {
                    Some(PromptEvent::Update(value)) => emit(&mut output, json!({"type":"update","sessionId":session,"event":value})).await?,
                    Some(PromptEvent::Finished(value)) => emit(&mut output, json!({"type":"finished","sessionId":session,"result":value["result"]})).await?,
                    Some(PromptEvent::Permission(value)) if permissions => emit(&mut output, json!({"type":"permission","sessionId":session,"request":value})).await?,
                    Some(PromptEvent::PermissionClosed(value)) if permissions => emit(&mut output, json!({"type":"permissionClosed","sessionId":session,"request":value})).await?,
                    Some(PromptEvent::Form(value)) if forms => emit(&mut output, json!({"type":"form","sessionId":session,"request":value})).await?,
                    Some(PromptEvent::FormClosed(value)) if forms => emit(&mut output, json!({"type":"formClosed","sessionId":session,"request":value})).await?,
                    Some(PromptEvent::Permission(_)) | Some(PromptEvent::PermissionClosed(_)) | Some(PromptEvent::Form(_)) | Some(PromptEvent::FormClosed(_)) | Some(PromptEvent::Failed) | None => return Err(invalid()),
                }
            }
        }
    }
}

fn run_stdio_mode(permissions: bool, forms: bool) -> Result<()> {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    runtime.block_on(run(
        BufReader::new(tokio::io::stdin()),
        tokio::io::stdout(),
        permissions,
        forms,
        "agy",
    ))
}

/// Run until the owner closes its input or the protocol fails.
pub fn run_stdio(permissions: bool) -> Result<()> {
    run_stdio_mode(permissions, false)
}

/// Test-only real-binary seam; the feature is never enabled in production builds.
#[cfg(feature = "acp-form-test-fixtures")]
pub fn run_test_forms_stdio(permissions: bool) -> Result<()> {
    run_stdio_mode(permissions, true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[tokio::test]
    async fn owned_form_stream_correlates_request_and_decision() {
        use std::{fs, os::unix::fs::PermissionsExt};
        use tokio::io::{AsyncBufReadExt, AsyncWriteExt};
        let temp = tempfile::tempdir().unwrap();
        let program = temp.path().join("fixture");
        fs::write(&program, r##"#!/bin/sh
IFS= read -r init
printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1}}'
IFS= read -r new
printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{"sessionId":"owned"}}'
IFS= read -r prompt
printf '%s\n' '{"jsonrpc":"2.0","id":"q1","method":"elicitation/create","params":{"sessionId":"owned","mode":"form","message":"Choose","requestedSchema":{"type":"object","properties":{}}}}'
IFS= read -r decision
case "$decision" in *'"id":"q1"'*'"action":"decline"'*) ;; *) exit 2 ;; esac
printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"stopReason":"end_turn"}}'
IFS= read -r end
"##).unwrap();
        fs::set_permissions(&program, fs::Permissions::from_mode(0o755)).unwrap();
        let (client_write, server_read) = tokio::io::duplex(65536);
        let (server_write, client_read) = tokio::io::duplex(65536);
        let program = program.to_str().unwrap().to_owned();
        let task = tokio::spawn(async move {
            run(
                BufReader::new(server_read),
                server_write,
                false,
                true,
                &program,
            )
            .await
        });
        let mut input = client_write;
        let mut output = BufReader::new(client_read);
        input
            .write_all(b"{\"type\":\"start\",\"cwd\":\"/owned\"}\n")
            .await
            .unwrap();
        let mut line = String::new();
        output.read_line(&mut line).await.unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&line).unwrap()["type"],
            "ready"
        );
        input
            .write_all(b"{\"type\":\"prompt\",\"sessionId\":\"owned\",\"text\":\"hi\"}\n")
            .await
            .unwrap();
        line.clear();
        output.read_line(&mut line).await.unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&line).unwrap()["type"],
            "accepted"
        );
        line.clear();
        output.read_line(&mut line).await.unwrap();
        let frame: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(frame["type"], "form");
        let answer = json!({"type":"formAnswer","sessionId":"owned","token":frame["request"]["token"],"action":"decline"});
        input
            .write_all(format!("{answer}\n").as_bytes())
            .await
            .unwrap();
        for expected in ["formClosed", "finished"] {
            line.clear();
            output.read_line(&mut line).await.unwrap();
            assert_eq!(
                serde_json::from_str::<Value>(&line).unwrap()["type"],
                expected
            );
        }
        drop(input);
        assert!(
            tokio::time::timeout(std::time::Duration::from_secs(2), task)
                .await
                .unwrap()
                .unwrap()
                .is_ok()
        );
    }

    #[tokio::test]
    async fn form_answer_frame_is_bounded_and_rejects_extra_authority() {
        let good = br#"{"type":"formAnswer","sessionId":"s","token":"t","action":"decline"}
"#;
        let mut reader = BufReader::new(good.as_slice());
        assert!(
            matches!(read_request(&mut reader, &mut Vec::new()).await.unwrap(), Some(Request::FormAnswer { action, content: None, .. }) if action == "decline")
        );
        let bad =
            br#"{"type":"formAnswer","sessionId":"s","token":"t","action":"accept","extra":true}
"#;
        let mut reader = BufReader::new(bad.as_slice());
        assert!(read_request(&mut reader, &mut Vec::new()).await.is_err());
    }

    #[tokio::test]
    async fn rejects_truncated_oversized_and_unknown_input() {
        for data in [
            b"{\"type\":\"start\"".to_vec(),
            vec![b'x'; MAX_FRAME + 1],
            b"{\"type\":\"start\",\"cwd\":\"/owned\",\"extra\":true}\n".to_vec(),
        ] {
            let mut reader = BufReader::new(data.as_slice());
            assert!(read_request(&mut reader, &mut Vec::new()).await.is_err());
        }
    }
}
