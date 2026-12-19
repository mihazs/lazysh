//! Owned OpenSSH acceptance of the built-in host setup (#3944): a fresh host with a fixture Claude profile, the
//! client installing the current-source companion and applying the one consented `setup`, a new login shell that
//! resolves the shim wrapper, a link taken by `browser-watch`, a hook event on the board, a second run that changes
//! nothing and `uninstall` that returns the startup files byte for byte. No browser opens and no agent CLI runs.
use super::agent_board_fixture::{board, hook, install_companion, App};
use super::watch_events::{collector, until};
use super::*;
use crate::browser_watch::{browser_watch_start, browser_watch_stop};
use serde_json::{json, Value};
use std::{collections::BTreeMap, path::Path};
use tauri::Manager;

/// The agent board's host (private HOME, no companion on the PATH) with a private runtime directory for the watcher.
pub(super) fn environment(directory: &Path) -> String {
    super::browser_watch_fixture::with_runtime_directory(
        directory,
        &super::agent_board_fixture::environment(directory),
    )
}

/// Every file setup may write, as bytes (`None` when absent): startup files of the shells and the agent profile.
const FILES: [&str; 7] = [
    ".bashrc",
    ".bash_profile",
    ".bash_login",
    ".profile",
    ".zshrc",
    ".zprofile",
    ".claude/settings.json",
];
fn files(directory: &Path) -> BTreeMap<&'static str, Option<Vec<u8>>> {
    FILES
        .into_iter()
        .map(|name| (name, fs::read(directory.join(name)).ok()))
        .collect()
}
/// `settings.json` as the agent reads it: setup may reformat it, never change its other keys.
fn settings(files: &BTreeMap<&'static str, Option<Vec<u8>>>) -> Value {
    serde_json::from_slice(files[".claude/settings.json"].as_ref().unwrap()).unwrap()
}

pub(super) async fn verify(app: &App, id: &str, directory: &Path) {
    let lease = access_lease();
    let session = app.state::<AppState>().session(id).await.unwrap();
    let setup = |request: Value| async {
        let outcome = crate::companion::setup::companion_setup(
            app.state(),
            app.state(),
            id.into(),
            serde_json::from_value(request).unwrap(),
            access_lease(),
        )
        .await
        .unwrap()
        .into_inner()
        .unwrap();
        serde_json::to_value(outcome).unwrap()
    };
    // A new interactive login shell is what a person gets from `ssh host`; the startup block ignores other shells.
    let shell = |command: &str| {
        let line = format!("bash -lic '{command}'");
        let session = session.clone();
        async move { exec(&session, &access_lease(), line).await.unwrap() }
    };

    // A fresh host: a Claude profile, startup files with awkward bytes, and no companion.
    fs::write(directory.join(".bashrc"), "# mine\nexport KEEP=1").unwrap();
    fs::write(directory.join(".zshrc"), "export Z=1\n\n\n").unwrap();
    fs::create_dir(directory.join(".claude")).unwrap();
    fs::write(
        directory.join(".claude/settings.json"),
        "{\"model\":\"keep\"}\n",
    )
    .unwrap();
    let fresh = files(directory);
    let before = shell("command -v lazysh-agent || echo none").await;
    assert_eq!(before.trim(), "none", "the fresh host has no companion");

    // The client puts the companion on the host; consent then applies the shim and the Claude hooks in one run.
    let companion = install_companion(&session).await;
    assert!(
        companion.starts_with(directory.join("data")),
        "the companion is managed: {companion:?}"
    );
    assert_eq!(
        files(directory),
        fresh,
        "installing the companion edits no startup file"
    );
    let checked = setup(json!({"action": "check"})).await;
    assert_eq!(checked["status"], "report", "{checked}");
    assert_eq!(checked["items"]["shim"]["state"], "absent", "{checked}");
    assert_eq!(checked["recorded"], json!({"shim": false, "hooks": []}));
    assert_eq!(checked["items"]["hooks"][0]["agent"], "claude");
    assert_eq!(checked["items"]["hooks"][0]["state"], "absent");
    assert_eq!(files(directory), fresh, "a check writes nothing");

    let wanted = json!({"action": "apply", "shim": true, "hooks": ["claude"]});
    let applied = setup(wanted.clone()).await;
    assert_eq!(applied["complete"], true, "{applied}");
    assert_eq!(applied["items"]["shim"]["state"], "installed", "{applied}");
    assert_eq!(
        applied["items"]["hooks"][0]["state"], "installed",
        "{applied}"
    );
    assert_eq!(
        applied["recorded"],
        json!({"shim": true, "hooks": ["claude"]})
    );
    let set_up = files(directory);

    // Wrappers resolve in a new shell; a plain `ssh host command` does not read the startup block (the documented limit), and they lead to the companion the client installed.
    let plain = exec(&session, &lease, "bash -lc 'command -v xdg-open'".into())
        .await
        .unwrap();
    assert!(!plain.contains(directory.to_str().unwrap()), "{plain}");
    let wrapper = shell("command -v xdg-open").await;
    let wrapper = Path::new(wrapper.trim());
    assert!(wrapper.starts_with(directory), "{wrapper:?}");
    assert_eq!(
        fs::canonicalize(wrapper).unwrap(),
        fs::canonicalize(&companion).unwrap()
    );

    // A link a host program asked for reaches the app through `browser-watch`.
    let (events, seen) = collector();
    let token = browser_watch_start(access_lease(), app.state(), app.state(), id.into(), events)
        .await
        .unwrap()
        .into_inner()
        .unwrap();
    until(&seen, |event| event["type"] == "ready").await;
    let url = "https://idp.example/authorize?client_id=setup";
    let taken = shell(&format!("xdg-open {url}")).await;
    assert_eq!(taken, "", "a taken link prints nothing");
    let (open, _) = until(&seen, |event| event["type"] == "open").await;
    assert_eq!(
        (open["url"].as_str(), open["launcher"].as_str()),
        (Some(url), Some("xdg-open"))
    );
    browser_watch_stop(app.state(), id.into(), token)
        .await
        .unwrap();

    // A hook event arrives through the command setup wrote into the profile, bound to the managed companion.
    let command = settings(&set_up)["hooks"]["UserPromptSubmit"][0]["hooks"][0]["command"]
        .as_str()
        .unwrap()
        .to_owned();
    assert!(command.contains(companion.to_str().unwrap()), "{command}");
    let payload =
        json!({"hook_event_name":"UserPromptSubmit","session_id":"setup-e2e","cwd":"/work/setup"});
    assert_eq!(hook(&session, &command, "%7", payload).await, "");
    let rows = board(app, id).await;
    assert_eq!(rows.len(), 1, "{rows:?}");
    assert_eq!(
        (&rows[0]["sessionId"], &rows[0]["agent"]),
        (&json!("setup-e2e"), &json!("Claude Code"))
    );

    // A second consent and a repair after an update change nothing.
    for request in [wanted, json!({"action": "repair"})] {
        let again = setup(request).await;
        assert_eq!(again["complete"], true, "{again}");
        assert_eq!(files(directory), set_up, "{again}");
    }
    let rechecked = setup(json!({"action": "check"})).await;
    assert_eq!(
        rechecked["items"]["shim"]["state"], "installed",
        "{rechecked}"
    );
    assert_eq!(
        rechecked["recorded"],
        json!({"shim": true, "hooks": ["claude"]})
    );

    // Removal gives every file back: startup files byte for byte, the profile with its own keys, nothing left over.
    let removed: Value = serde_json::from_str(
        &crate::companion::exec(&session, "lazysh-agent uninstall --json".into(), &lease)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(removed["complete"], true, "{removed}");
    let after = files(directory);
    for name in FILES
        .into_iter()
        .filter(|name| *name != ".claude/settings.json")
    {
        assert_eq!(after[name], fresh[name], "{name}");
    }
    // The hook installer leaves its event keys behind, empty: the agent's own settings and no command of ours remain.
    let mut left = settings(&after);
    let events = left.as_object_mut().unwrap().remove("hooks").unwrap();
    assert!(
        events
            .as_object()
            .unwrap()
            .values()
            .all(|handlers| handlers == &json!([])),
        "{events}"
    );
    assert_eq!(left, settings(&fresh));
    let profile = String::from_utf8_lossy(after[".claude/settings.json"].as_ref().unwrap());
    assert!(!profile.contains("lazysh"), "{profile}");
    let resolved = shell("command -v xdg-open").await;
    assert!(
        !resolved.contains(directory.to_str().unwrap()),
        "the wrapper is gone after uninstall: {resolved}"
    );
    let final_check = setup(json!({"action": "check"})).await;
    assert_eq!(
        final_check["recorded"],
        json!({"shim": false, "hooks": []}),
        "{final_check}"
    );
    assert_eq!(final_check["items"]["shim"]["state"], "absent");
}
