//! One accountless turn of the real GitHub Copilot CLI against a scripted loopback model provider.
#[path = "loopback_model.rs"]
mod loopback_model;
use std::{
    path::Path,
    process::{Command, Stdio},
};

/// Answers every chat completion with one short text reply.
fn provider() -> String {
    let url = loopback_model::serve(|_, _| {
        let chunk = |delta: &str, finish: &str| {
            format!("data: {{\"id\":\"m\",\"object\":\"chat.completion.chunk\",\"created\":0,\"model\":\"mock\",\"choices\":[{{\"index\":0,\"delta\":{delta},\"finish_reason\":{finish}}}]}}\n\n")
        };
        let events = chunk(r#"{"role":"assistant","content":"ok"}"#, "null")
            + &chunk("{}", "\"stop\"")
            + "data: [DONE]\n\n";
        ("text/event-stream", events)
    });
    format!("{url}/v1")
}

/// Runs one print-mode turn of `cli` with `home` as `COPILOT_HOME`; its hooks write to `state`.
pub fn turn(cli: &Path, home: &Path, state: &Path, project: &Path) {
    let child = Command::new(cli)
        .args(["-p", "say ok", "--no-auto-update"])
        .current_dir(project)
        .env("COPILOT_HOME", home)
        .env("LAZYSH_STATE_DIR", state)
        .env("COPILOT_OFFLINE", "true")
        .env("COPILOT_PROVIDER_TYPE", "openai")
        .env("COPILOT_PROVIDER_BASE_URL", provider())
        .env("COPILOT_MODEL", "mock")
        .env_remove("COPILOT_GITHUB_TOKEN")
        .env_remove("GH_TOKEN")
        .env_remove("GITHUB_TOKEN")
        .stdin(Stdio::null())
        .spawn()
        .unwrap();
    loopback_model::finish(child);
}
