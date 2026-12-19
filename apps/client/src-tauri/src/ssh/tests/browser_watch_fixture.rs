//! Owned OpenSSH acceptance of the host browser watch: the real companion's `browser-watch` over one
//! real SSH exec channel, a real `xdg-open` wrapper (the companion binary under that name) handing it
//! a link, the client's own start and stop commands, and an older companion. No browser opens and no
//! identity provider runs.
use super::watch_events::{collector, reports_outdated_companion, until};
use super::*;
use crate::browser_watch::{
    browser_shim_status, browser_watch_start, browser_watch_stop, BrowserWatches,
};
use crate::companion::setup::companion_setup;
use serde_json::Value;
use std::{path::Path, time::Instant};
use tauri::Manager;

type App = tauri::App<tauri::test::MockRuntime>;

/// A private runtime directory: the watcher and the launcher both find their socket in it, so a
/// watcher of the person running the test is never replaced.
pub(super) fn environment(directory: &Path) -> String {
    with_runtime_directory(
        directory,
        &transcript_image_fixture::companion_path(directory),
    )
}
/// `environment`, the host's one `SetEnv` line, with `XDG_RUNTIME_DIR` set to a private directory added to it.
pub(super) fn with_runtime_directory(directory: &Path, environment: &str) -> String {
    use std::os::unix::fs::PermissionsExt;
    let run = directory.join("run");
    fs::create_dir(&run).unwrap();
    fs::set_permissions(&run, fs::Permissions::from_mode(0o700)).unwrap();
    // One SetEnv line: sshd may read only the first.
    format!(
        "{} XDG_RUNTIME_DIR={}\n",
        environment.trim_end(),
        run.display()
    )
}

fn kind(name: &'static str) -> impl Fn(&Value) -> bool {
    move |event| event["type"] == name
}

/// Runs the real wrapper as a host program would: `xdg-open URL` with the same runtime directory as the watcher.
fn launch(directory: &Path, arguments: &[&str]) -> std::process::Output {
    std::process::Command::new(directory.join("bin/xdg-open"))
        .args(arguments)
        .env_clear()
        .env("PATH", directory.join("bin"))
        .env("HOME", directory)
        .env("XDG_RUNTIME_DIR", directory.join("run"))
        .output()
        .unwrap()
}
fn socket_present(directory: &Path) -> bool {
    fs::read_dir(directory.join("run/lazysh"))
        .map(|entries| entries.flatten().next().is_some())
        .unwrap_or(false)
}

pub(super) async fn verify(app: &App, id: &str, directory: &Path) {
    let binary = fs::read_link(directory.join("bin/lazysh-agent")).unwrap();
    std::os::unix::fs::symlink(&binary, directory.join("bin/xdg-open")).unwrap();
    let start =
        |events| browser_watch_start(access_lease(), app.state(), app.state(), id.into(), events);

    // The shim is off until installed, and the status says whether a device watches the host.
    let status = || async {
        serde_json::to_value(
            browser_shim_status(access_lease(), app.state(), id.into())
                .await
                .unwrap()
                .into_inner()
                .unwrap(),
        )
        .unwrap()
    };
    assert_eq!(
        status().await,
        serde_json::json!({"installed": false, "attached": false})
    );

    // The companion answers, then a link a host program asked for arrives with who asked.
    let (events, seen) = collector();
    let token = start(events).await.unwrap().into_inner().unwrap();
    until(&seen, kind("ready")).await;
    let url = "https://idp.example/authorize?client_id=x&redirect_uri=http%3A%2F%2F127.0.0.1%3A36871%2Foauth%2Fcallback";
    let asked = Instant::now();
    let launched = launch(directory, &[url]);
    assert!(
        launched.status.success(),
        "the wrapper must take the link: {launched:?}"
    );
    assert!(
        launched.stdout.is_empty() && launched.stderr.is_empty(),
        "a taken link prints nothing: {launched:?}"
    );
    let (open, _) = until(&seen, kind("open")).await;
    eprintln!(
        "launcher to the client over real SSH: {:?}",
        asked.elapsed()
    );
    assert_eq!(open["url"], url);
    assert_eq!(open["launcher"], "xdg-open");
    assert!(
        open["chain"]
            .as_array()
            .is_some_and(|chain| !chain.is_empty()),
        "{open}"
    );
    assert_eq!(
        open.as_object()
            .unwrap()
            .keys()
            .cloned()
            .collect::<std::collections::BTreeSet<_>>(),
        ["chain", "id", "launcher", "type", "url"]
            .map(String::from)
            .into(),
        "nothing but those fields leaves the host side"
    );
    // The same link again within ten seconds is one request, not two.
    assert!(launch(directory, &[url]).status.success());
    // A link that is not a web page never reaches the client: the wrapper hands it on and the watcher stays silent.
    launch(directory, &["mailto:someone@example.invalid"]);
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(
        seen.lock()
            .unwrap()
            .iter()
            .filter(|event| event["type"] == "open")
            .count(),
        1
    );
    assert!(socket_present(directory));

    assert_eq!(
        status().await["attached"],
        true,
        "the watcher is attached while the channel runs"
    );
    let session = app.state::<AppState>().session(id).await.unwrap();
    let lease = access_lease();
    crate::companion::exec(
        &session,
        "lazysh-agent browser-shim install --json".into(),
        &lease,
    )
    .await
    .unwrap();
    assert_eq!(status().await["installed"], true);
    crate::companion::exec(
        &session,
        "lazysh-agent browser-shim uninstall --json".into(),
        &lease,
    )
    .await
    .unwrap();
    assert_eq!(status().await["installed"], false);
    verify_setup(app, id, directory).await;
    assert_eq!(
        status().await["installed"],
        false,
        "setup left nothing behind"
    );
    // Stopping closes the channel, which ends the host process and removes its socket.
    browser_watch_stop(app.state(), id.into(), token)
        .await
        .unwrap();
    until(&seen, kind("closed")).await;
    timeout(Duration::from_secs(5), async {
        while socket_present(directory) {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("closing the channel must end the host watcher");
    // With nobody watching, the wrapper does not take the link (it hands it to a real opener, of which there is none).
    assert!(!launch(directory, &[url]).stderr.is_empty());

    // The app lock cancels a running watch.
    let (events, seen) = collector();
    start(events).await.unwrap().into_inner().unwrap();
    until(&seen, kind("ready")).await;
    app.state::<BrowserWatches>().cancel_for_lock().await;
    until(&seen, kind("closed")).await;

    // A companion that predates the command answers with a usage error, which the client reports once.
    reports_outdated_companion(directory, |events| async {
        start(events).await.unwrap().into_inner().unwrap();
    })
    .await;
}

/// The client's `companion_setup` against the real companion over the real channel: what a check, an apply and a repair
/// report, that the shim is really there afterwards, and that an older companion is told apart from a broken one.
async fn verify_setup(app: &App, id: &str, directory: &Path) {
    use std::os::unix::fs::PermissionsExt;
    let setup = |request: Value| async move {
        let request = serde_json::from_value(request).unwrap();
        let outcome = companion_setup(app.state(), app.state(), id.into(), request, access_lease())
            .await
            .unwrap()
            .into_inner()
            .unwrap();
        serde_json::to_value(outcome).unwrap()
    };
    // A companion that predates `setup` answers with a usage error: that is "too old", not a failure.
    let executable = directory.join("bin/lazysh-agent");
    let held = directory.join("bin/held-setup-companion");
    fs::rename(&executable, &held).unwrap();
    fs::write(&executable, "#!/bin/sh\nexit 2\n").unwrap();
    fs::set_permissions(&executable, fs::Permissions::from_mode(0o700)).unwrap();
    let old = setup(serde_json::json!({"action": "apply", "shim": true})).await;
    fs::remove_file(&executable).unwrap();
    fs::rename(&held, &executable).unwrap();
    assert_eq!(old, serde_json::json!({"status": "companionTooOld"}));
    let shim = |report: &Value| report["items"]["shim"]["state"].clone();
    let checked = setup(serde_json::json!({"action": "check"})).await;
    if checked["status"] == "companionTooOld" {
        // The companion this fixture runs was built without `setup` (the command and this client slice land independently).
        return;
    }
    assert_eq!(checked["status"], "report");
    assert_eq!(
        (shim(&checked), checked["recorded"]["shim"].clone()),
        ("absent".into(), false.into()),
        "a host that was never set up reports nothing recorded"
    );
    let applied = setup(serde_json::json!({"action": "apply", "shim": true})).await;
    assert_eq!(
        (
            applied["complete"].clone(),
            shim(&applied),
            applied["recorded"]["shim"].clone()
        ),
        (true.into(), "installed".into(), true.into()),
        "{applied}"
    );
    let session = app.state::<AppState>().session(id).await.unwrap();
    let lease = access_lease();
    let report = crate::companion::exec(
        &session,
        "lazysh-agent browser-shim status --json".into(),
        &lease,
    )
    .await
    .unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&report).unwrap()["installed"],
        true
    );
    // Applying again is a no-op, and a repair finds nothing stale.
    let again = setup(serde_json::json!({"action": "apply", "shim": true})).await;
    assert_eq!(again["complete"], true);
    let repaired = setup(serde_json::json!({"action": "repair"})).await;
    assert_eq!(
        (repaired["complete"].clone(), shim(&repaired)),
        (true.into(), "installed".into())
    );
    let removed = setup(serde_json::json!({"action": "uninstall"})).await;
    assert_eq!(
        (
            removed["complete"].clone(),
            shim(&removed),
            removed.get("purged")
        ),
        (true.into(), "absent".into(), None),
        "{removed}"
    );
    let after = setup(serde_json::json!({"action": "check"})).await;
    assert_eq!(
        (after["recorded"]["shim"].clone(), shim(&after)),
        (false.into(), "absent".into())
    );
}
