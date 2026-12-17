use super::{
    local_agent_terminal, local_disconnect,
    tests::{events, until_within},
};
use crate::{
    herdr_create::{
        herdr_agent_kinds, terminal_launch_plan, terminal_launch_prepare, CreateRequest,
    },
    host::tests::local::{lease, ok, Isolated},
};
use serde_json::{json, Value};
use std::{fs, path::Path, process::Command, time::Duration};
use tauri::{test::MockRuntime, App, Manager};

const ID: &str = "0123456789abcdef0123456789abcdef";

fn request(folder: &Path, create: bool, prompt: &str) -> Value {
    json!({
        "target":{"type":"directory","label":"Test project","directory":folder,"create":create},
        "agent":{"kind":"codex","name":"codex-test","prompt":prompt},
        "terminalId":ID,
    })
}

fn decode(value: Value) -> CreateRequest {
    serde_json::from_value(value).unwrap()
}

async fn output(app: &App<MockRuntime>, source: &str, request: Value) -> String {
    let (channel, mut rx) = events();
    let connected = Box::pin(local_agent_terminal(
        lease(),
        channel,
        app.state(),
        source.into(),
        decode(request),
        180,
        24,
    ))
    .await
    .map_err(|error| error.into_inner())
    .unwrap()
    .into_inner()
    .unwrap();
    let value = serde_json::to_value(connected).unwrap();
    let child = value["sessionId"].as_str().unwrap();
    assert_ne!(source, child);
    let result = until_within(&mut rx, "LAZYSH_AGENT_END", Duration::from_secs(15)).await;
    local_disconnect(app.state(), child.into()).unwrap();
    result
}

#[tokio::test]
async fn native_windows_agent_exec_and_cmd_use_the_confirmed_directory_and_owned_conpty() {
    let home = Isolated::new();
    let bin = home.path().join("agent bin");
    fs::create_dir(&bin).unwrap();
    let source = bin.join("fixture.rs");
    fs::write(
        &source,
        r#"
fn main() {
    use std::io::IsTerminal;
    assert!(std::io::stdout().is_terminal());
    println!("CWD<{}>", std::env::current_dir().unwrap().display());
    for arg in std::env::args().skip(1) { println!("ARG<{arg}>"); }
    println!("ID<{}>", std::env::var("LAZYSH_TERMINAL").unwrap());
    println!("LAZYSH_AGENT_END");
    std::thread::sleep(std::time::Duration::from_secs(10));
}
"#,
    )
    .unwrap();
    let fixture = bin.join("codex.exe");
    let build = Command::new("rustc")
        .arg(&source)
        .arg("-o")
        .arg(&fixture)
        .output()
        .unwrap();
    assert!(
        build.status.success(),
        "{}",
        String::from_utf8_lossy(&build.stderr)
    );
    fs::write(
        bin.join("codex.cmd"),
        "@echo off\r\necho SHIM-ARGS[%*]\r\n\"%~dp0codex.exe\"\r\n",
    )
    .unwrap();
    let path = bin.to_str().unwrap();
    let (app, session) = home
        .session_with(&[("PATH", path), ("PATHEXT", ".EXE;.CMD")])
        .await;
    let folder = home.path().join("new project & folder");
    let prompt = "keep \"this\" %value% & text";
    let mut launch = request(&folder, true, prompt);
    launch["agent"]["args"] = json!(["--model", "fixture model"]);
    let rejected = request(&folder, false, prompt);
    assert!(Box::pin(terminal_launch_prepare(
        lease(),
        app.state(),
        app.state(),
        session.clone(),
        decode(rejected)
    ))
    .await
    .is_err());
    let reviewed = ok(terminal_launch_plan(
        lease(),
        app.state(),
        app.state(),
        Some(session.clone()),
        decode(launch.clone()),
    ))
    .await;
    let plan = serde_json::to_value(reviewed).unwrap();
    assert_eq!(
        plan["steps"][2]["argv"].as_array().unwrap()[1..],
        [json!("--model"), json!("fixture model"), json!(prompt)]
    );
    let outcome = ok(terminal_launch_prepare(
        lease(),
        app.state(),
        app.state(),
        session.clone(),
        decode(launch.clone()),
    ))
    .await;
    assert_eq!(
        serde_json::to_value(outcome).unwrap()["folder"],
        json!(folder)
    );
    let canonical = fs::canonicalize(&folder).unwrap();
    let cwd = format!("CWD<{}>", dunce::simplified(&canonical).display());
    let direct = output(&app, &session, launch).await;
    for expected in [
        cwd.as_str(),
        "ARG<--model>",
        "ARG<fixture model>",
        &format!("ARG<{prompt}>"),
        &format!("ID<{ID}>"),
    ] {
        assert!(direct.contains(expected), "{direct:?}");
    }

    app.state::<super::LocalState>().set_test_env(vec![
        ("PATH".into(), path.into()),
        ("PATHEXT".into(), ".CMD;.EXE".into()),
    ]);
    let kinds = ok(herdr_agent_kinds(
        app.state(),
        app.state(),
        session.clone(),
        Some(true),
        lease(),
    ))
    .await;
    let kinds = serde_json::to_value(kinds).unwrap();
    let codex = kinds
        .as_array()
        .unwrap()
        .iter()
        .find(|kind| kind["kind"] == "codex")
        .unwrap();
    assert_eq!(
        (
            codex["nativeWindows"].as_bool(),
            codex["installed"].as_bool(),
            codex["shim"].as_bool()
        ),
        (Some(true), Some(true), Some(true))
    );
    let changed = terminal_launch_plan(
        lease(),
        app.state(),
        app.state(),
        Some(session.clone()),
        decode(request(&folder, false, prompt)),
    );
    assert!(Box::pin(changed).await.is_err());
    let shim = output(&app, &session, request(&folder, false, "")).await;
    assert!(
        shim.contains("SHIM-ARGS[]") && shim.contains(&cwd) && !shim.contains("ARG<"),
        "{shim:?}"
    );
    local_disconnect(app.state(), session).unwrap();
}
