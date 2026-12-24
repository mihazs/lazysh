//! One accountless turn of the real Antigravity CLI (`agy`) against a loopback stand-in for its model
//! gateway: a model listing, one `read_file` call and a final reply.
#[path = "loopback_model.rs"]
mod loopback_model;
use serde_json::json;
use std::{
    path::Path,
    process::{Command, Stdio},
};

/// The model the stand-in lists, which every report must then name.
pub const MODEL: &str = "stand-in";

fn gateway(note: &Path) -> String {
    let call = json!({"functionCall":{"name":"read_file","args":{"Path":note}}});
    loopback_model::serve(move |request, body| {
        if request.starts_with("GET ") {
            let models = json!({"object":"list","data":[{"id":MODEL,"object":"model"}]});
            return ("application/json", models.to_string());
        }
        if request.contains("countTokens") {
            return ("application/json", r#"{"totalTokens":1}"#.into());
        }
        // The first request that offers tools asks for one; the request that carries its result ends the turn.
        let part = if body.contains("\"tools\"") && !body.contains("functionResponse") {
            call.clone()
        } else {
            json!({"text":"ok"})
        };
        let reply = json!({"candidates":[{"content":{"role":"model","parts":[part]},"finishReason":"STOP","index":0}],"modelVersion":MODEL});
        ("text/event-stream", format!("data: {reply}\n\n"))
    })
}

/// Runs one print-mode turn of `cli` in `project` with `home` as its whole profile; its hooks write to
/// `state`. Anything but the loopback gateway goes to a closed port.
pub fn turn(cli: &Path, home: &Path, state: &Path, project: &Path) {
    let note = project.join("note.txt");
    std::fs::write(&note, "note\n").unwrap();
    let child = Command::new(cli)
        .args(["--dangerously-skip-permissions", "-p", "read note.txt"])
        .current_dir(project)
        .env_clear()
        .env("PATH", "/usr/bin:/bin")
        .env("HOME", home)
        .env("LAZYSH_STATE_DIR", state)
        .env("AGY_LLM_GATEWAY_URL", gateway(&note))
        .env("AGY_LLM_GATEWAY_API_KEY", "stand-in")
        .env("HTTPS_PROXY", "http://127.0.0.1:9")
        .env("HTTP_PROXY", "http://127.0.0.1:9")
        .env("NO_PROXY", "127.0.0.1")
        .stdin(Stdio::null())
        .spawn()
        .unwrap();
    loopback_model::finish(child);
}
