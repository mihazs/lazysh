//! The New agent launcher on a local session: the folder or worktree is prepared through the host
//! context, then the agent starts in a new local terminal (no multiplexer) or in the attached tmux
//! or Zellij session, or a Herdr workspace, in the chosen folder, with a stub agent.
#![cfg(unix)]
use super::tests::{events, until_within};
use crate::{
    herdr_create::{multiplexer_launch, terminal_launch_prepare, Outcome},
    host::tests::local::{lease, ok, Isolated},
    local::local_agent_terminal,
};
#[cfg(target_os = "linux")]
use std::path::PathBuf;
use std::{fs, os::unix::fs::PermissionsExt, path::Path, time::Duration};
use tauri::{test::MockRuntime, App, Manager};

/// A stub `claude` that records its folder and arguments in a new file of `records`, prints them and
/// the terminal identifier, then stays alive like an interactive agent, until its terminal ends.
fn install_agent(root: &Path) -> String {
    install_recording_agent(root, "claude", "exec sleep 3600")
}

fn install_recording_agent(root: &Path, executable: &str, ready: &str) -> String {
    let (bin, records) = (root.join("bin"), root.join("records"));
    fs::create_dir_all(&bin).unwrap();
    fs::create_dir_all(&records).unwrap();
    write_program(
        &bin.join(executable),
        &format!(
            "#!/bin/sh\nprintf 'AGENT<%s>' \"$(pwd -P)\"\nfor a in \"$@\"; do printf '<%s>' \"$a\"; done\nprintf 'END ID<%s>\\n' \"${{LAZYSH_TERMINAL-unset}}\"\nf=$(mktemp '{}/XXXXXX') || exit\nprintf '%s\\0' \"$(pwd -P)\" \"$@\" > \"$f\"\n{ready}\n",
            records.display()
        ),
    );
    format!(
        "{}:{}",
        bin.display(),
        std::env::var("PATH").unwrap_or_default()
    )
}
fn write_program(path: &Path, script: &str) {
    fs::write(path, script).unwrap();
    fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
}
/// The folder and arguments of every launch the stub saw so far.
fn recorded(root: &Path) -> Vec<Vec<String>> {
    fs::read_dir(root.join("records"))
        .unwrap()
        .filter_map(|entry| fs::read(entry.unwrap().path()).ok())
        .filter(|bytes| !bytes.is_empty())
        .map(|bytes| {
            bytes
                .split(|byte| *byte == 0)
                .filter(|word| !word.is_empty())
                .map(|word| String::from_utf8_lossy(word).into_owned())
                .collect()
        })
        .collect()
}
async fn launched(root: &Path, directory: &Path) -> Vec<String> {
    let want = fs::canonicalize(directory)
        .unwrap()
        .to_str()
        .unwrap()
        .to_owned();
    for _ in 0..400 {
        if let Some(found) = recorded(root).into_iter().find(|row| row[0] == want) {
            return found[1..].to_vec();
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!("no agent started in {want}: {:?}", recorded(root));
}
/// Runs the cleanup when the test ends, also when it fails.
struct Stop<'a>(&'a dyn Fn());
impl Drop for Stop<'_> {
    fn drop(&mut self) {
        (self.0)();
    }
}
fn request(value: serde_json::Value) -> crate::herdr_create::CreateRequest {
    serde_json::from_value(value).unwrap()
}
fn directory(path: &Path, create: bool, prompt: &str) -> serde_json::Value {
    serde_json::json!({
        "target":{"type":"directory","label":"x","directory":path.to_str().unwrap(),"create":create},
        "agent":{"kind":"claude","name":"claude-1a2b","prompt":prompt},
    })
}
fn git(root: &Path, args: &[&str]) {
    let status = std::process::Command::new("git")
        .current_dir(root)
        .args(args)
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_AUTHOR_NAME", "lazysh")
        .env("GIT_AUTHOR_EMAIL", "lazysh@example.invalid")
        .env("GIT_COMMITTER_NAME", "lazysh")
        .env("GIT_COMMITTER_EMAIL", "lazysh@example.invalid")
        .status()
        .unwrap();
    assert!(status.success(), "git {args:?}");
}
/// A repository with one commit on `main`, and the worktree request that branches from it.
fn repository(root: &Path) -> (std::path::PathBuf, std::path::PathBuf, serde_json::Value) {
    let repository = root.join("repo");
    fs::create_dir(&repository).unwrap();
    git(&repository, &["init", "-q", "-b", "main"]);
    git(
        &repository,
        &["commit", "-q", "--allow-empty", "-m", "first"],
    );
    let worktree = root.join("repo-worktrees/feat $(touch NO)'q");
    let request = serde_json::json!({
        "target":{"type":"worktree","repository":repository.to_str().unwrap(),"branch":"feat/x","base":"main","path":worktree.to_str().unwrap()},
        "agent":{"kind":"claude","name":"claude-1a2b"},
    });
    (repository, worktree, request)
}
async fn session(home: &Isolated, path: &str) -> (App<MockRuntime>, String) {
    home.session_with(&[("PATH", path)]).await
}
/// Opens the launch's new local terminal and returns its session id.
async fn start(
    app: &App<MockRuntime>,
    id: &str,
    value: serde_json::Value,
    channel: tauri::ipc::Channel<crate::ssh::SshEvent>,
) -> String {
    let connected = Box::pin(local_agent_terminal(
        lease(),
        channel,
        app.state(),
        id.into(),
        request(value),
        80,
        24,
    ))
    .await
    .map_err(|error| error.into_inner())
    .unwrap();
    let connected = serde_json::to_value(connected.into_inner().unwrap()).unwrap();
    connected["sessionId"].as_str().unwrap().to_owned()
}
fn assert_outcome(outcome: &Outcome) -> serde_json::Value {
    let value = serde_json::to_value(outcome).unwrap();
    assert!(value.get("failure").is_none(), "{value}");
    value
}

async fn launch_in_session(
    app: &App<MockRuntime>,
    id: &str,
    entry: &crate::multiplexer::Entry,
    value: serde_json::Value,
) -> Outcome {
    ok(multiplexer_launch(
        app.state(),
        app.state(),
        id.to_owned(),
        entry.clone(),
        request(value),
        lease(),
    ))
    .await
}

/// Prepares a new folder, then starts the agent in a new terminal there with a prompt that must stay literal
/// and a terminal identifier; returns that terminal's session id once the agent has printed both.
async fn prepare_and_start(app: &App<MockRuntime>, id: &str, folder: &Path) -> String {
    let prompt = "say 'hi' $(touch INJECTED2); `x`";
    let prepared = ok(terminal_launch_prepare(
        lease(),
        app.state(),
        app.state(),
        id.into(),
        request(directory(folder, true, prompt)),
    ))
    .await;
    assert_outcome(&prepared);
    assert!(folder.is_dir());

    let mut identified = directory(folder, false, prompt);
    identified["terminalId"] = "0123456789abcdef0123456789abcdef".into();
    let (channel, mut rx) = events();
    let terminal = start(app, id, identified, channel).await;
    let output = until_within(&mut rx, "ID<", Duration::from_secs(10)).await;
    let canonical = fs::canonicalize(folder).unwrap();
    assert!(
        output.contains(&format!(
            "AGENT<{}><{prompt}>END ID<0123456789abcdef0123456789abcdef>",
            canonical.display()
        )),
        "{output:?}"
    );
    terminal
}

#[tokio::test]
async fn a_local_launch_without_a_multiplexer_runs_the_agent_alone_in_a_new_terminal_in_its_folder()
{
    let home = Isolated::new();
    let path = install_agent(home.path());
    let (app, id) = session(&home, &path).await;
    let folder = home.path().join("new parent/it's $(touch INJECTED1) here");
    let terminal = prepare_and_start(&app, &id, &folder).await;
    crate::local::local_disconnect(app.state(), terminal).unwrap();
    // Nothing the names or the prompt held ran as shell syntax.
    for name in ["INJECTED1", "INJECTED2"] {
        assert!(!home.path().join(name).exists() && !folder.join(name).exists());
    }

    // The launch is refused for a session that does not exist, before any terminal starts.
    let (channel, _rx) = events();
    let gone = Box::pin(local_agent_terminal(
        lease(),
        channel,
        app.state(),
        "local:gone".into(),
        request(directory(&folder, false, "")),
        80,
        24,
    ))
    .await;
    assert!(gone.is_err());
}

#[tokio::test]
async fn a_local_launch_in_a_new_worktree_starts_the_agent_in_it_and_keeps_the_repository_untouched(
) {
    let home = Isolated::new();
    let path = install_agent(home.path());
    let (app, id) = session(&home, &path).await;
    let (repository, worktree, launch) = repository(home.path());
    let prepared = ok(terminal_launch_prepare(
        lease(),
        app.state(),
        app.state(),
        id.clone(),
        request(launch.clone()),
    ))
    .await;
    assert_outcome(&prepared);
    assert!(worktree.is_dir());
    let listed = std::process::Command::new("git")
        .current_dir(&repository)
        .args(["worktree", "list", "--porcelain"])
        .output()
        .unwrap();
    let listed = String::from_utf8_lossy(&listed.stdout);
    assert!(listed.contains("branch refs/heads/feat/x"), "{listed}");
    let (channel, mut rx) = events();
    start(&app, &id, launch, channel).await;
    let output = until_within(&mut rx, "ID<", Duration::from_secs(10)).await;
    assert!(
        output.contains(&format!(
            "AGENT<{}>END",
            fs::canonicalize(&worktree).unwrap().display()
        )),
        "{output:?}"
    );
    assert!(!home.path().join("NO").exists());
}

/// There is no WSL here: the distribution is a fake `wsl.exe` that checks the argument shape and runs the
/// command with its own home and a bare `PATH`, so `root/bin` is found only through that home's `.profile`.
#[cfg(target_os = "linux")]
async fn wsl_session(home: &Isolated, root: &Path) -> (App<MockRuntime>, String, PathBuf) {
    let distro_home = root.join("distro-home");
    fs::create_dir(&distro_home).unwrap();
    fs::write(
        distro_home.join(".profile"),
        format!("PATH='{}':\"$PATH\"\n", root.join("bin").display()),
    )
    .unwrap();
    let program = root.join("wsl.exe");
    write_program(
        &program,
        &format!(
            "#!/bin/sh\n[ \"$1 $2 $3 $4 $5\" = '-d Ubuntu --cd ~ -e' ] || exit 2\nshift 5\nexport HOME='{}' PATH=/usr/bin:/bin\ncd \"$HOME\" && exec \"$@\"\n",
            distro_home.display()
        ),
    );
    let (app, id) = home.session_with(&[]).await;
    app.state::<crate::local::LocalState>().bind_wsl(
        &id,
        crate::local::Wsl::with_root(program.clone(), "Ubuntu", "/".into()),
    );
    (app, id, program)
}

/// Whether the launcher's list of agents on the host of `id` has `kind` installed.
#[cfg(target_os = "linux")]
async fn listed(app: &App<MockRuntime>, id: &str, terminal: Option<bool>, kind: &str) {
    let kinds = ok(crate::herdr_create::herdr_agent_kinds(
        app.state(),
        app.state(),
        id.to_owned(),
        terminal,
        lease(),
    ))
    .await;
    let kinds = serde_json::to_value(kinds).unwrap();
    assert!(
        kinds
            .as_array()
            .unwrap()
            .iter()
            .any(|row| row["kind"] == kind && row["installed"] == true),
        "{kinds}"
    );
}

#[cfg(target_os = "linux")]
#[tokio::test]
async fn a_wsl_launch_without_a_multiplexer_runs_the_agent_in_a_new_terminal_of_the_distribution() {
    use crate::local::LocalState;
    let home = Isolated::new();
    let root = fs::canonicalize(home.path()).unwrap();
    install_agent(&root);
    let (app, id, _) = wsl_session(&home, &root).await;

    // The launcher's list and its checks look where the new terminal will.
    listed(&app, &id, Some(true), "claude").await;
    let folder = root.join("it's $(touch INJECTED1) here");
    let terminal = prepare_and_start(&app, &id, &folder).await;
    // The new terminal belongs to the distribution too, so its host tools run there.
    crate::local::adopt(app.state::<LocalState>().inner(), &terminal, &lease()).unwrap();
    let (_, wsl) =
        crate::local::host_session(app.state::<LocalState>().inner(), &terminal, &lease()).unwrap();
    assert!(wsl.is_some());
    crate::local::local_disconnect(app.state(), terminal).unwrap();
    for name in ["INJECTED1", "INJECTED2"] {
        assert!(!root.join(name).exists() && !folder.join(name).exists());
    }
}

/// Herdr and Zellij panes start with their server's `PATH`, not their client's. The stand-ins here do the same.
#[cfg(target_os = "linux")]
#[tokio::test]
async fn a_wsl_launch_in_herdr_or_zellij_starts_an_agent_on_the_login_path_only() {
    let home = Isolated::new();
    let root = fs::canonicalize(home.path()).unwrap();
    install_recording_agent(&root, "amp", "exit 0");
    write_program(
        &root.join("bin/zellij"),
        "#!/bin/sh\ncwd=${3#--cwd=}\nshift 5\ncd \"$cwd\" && env PATH=/usr/bin:/bin \"$@\" >/dev/null || exit\necho terminal_1\n",
    );
    write_program(
        &root.join("bin/herdr"),
        r#"#!/bin/sh
case "$3 $4" in
'workspace create')
  path=/usr/bin:/bin
  while [ $# -gt 0 ]; do case $1 in --env) path=${2#PATH=};; --cwd) cwd=$2;; esac; shift; done
  printf '%s\n%s\n' "$path" "$cwd" > "$HOME/pane"
  echo '{"result":{"type":"workspace_created","workspace":{"workspace_id":"w1"},"root_pane":{"pane_id":"w1:p1"}}}';;
'agent start')
  { read -r path; read -r cwd; } < "$HOME/pane"
  cd "$cwd" && env PATH="$path" amp >/dev/null || exit
  printf '{"result":{"type":"agent_started","agent":{"name":"%s"}}}\n' "$5";;
*) exit 2;;
esac
"#,
    );
    let (app, id, _) = wsl_session(&home, &root).await;
    listed(&app, &id, None, "amp").await;
    for kind in ["herdr", "zellij"] {
        launch_amp(
            &app,
            &id,
            &root,
            serde_json::json!({"kind":kind,"name":"lz"}),
        )
        .await;
    }
}

/// Starts `amp` in the multiplexer session `entry` names, in a new folder of its own, and waits for it.
#[cfg(target_os = "linux")]
async fn launch_amp(app: &App<MockRuntime>, id: &str, root: &Path, entry: serde_json::Value) {
    let folder = root.join(entry["kind"].as_str().unwrap());
    let value = serde_json::json!({
        "target":{"type":"directory","label":"x","directory":folder.to_str().unwrap(),"create":true},
        "agent":{"kind":"amp","name":"amp-1a2b"},
    });
    let entry: crate::multiplexer::Entry = serde_json::from_value(entry).unwrap();
    assert_outcome(&launch_in_session(app, id, &entry, value).await);
    assert!(launched(root, &folder).await.is_empty());
}

/// lazysh's own tmux session has a server with the bare `PATH` of `wsl.exe -e`.
#[cfg(target_os = "linux")]
#[tokio::test]
#[ignore = "requires tmux on PATH; runs an isolated tmux server"]
async fn real_local_launch_in_a_wsl_tmux_session_starts_an_agent_on_the_login_path_only() {
    let home = Isolated::new();
    let root = fs::canonicalize(home.path()).unwrap();
    install_recording_agent(&root, "amp", "exec sleep 3600");
    let (app, id, program) = wsl_session(&home, &root).await;
    let label = format!("lz{}", &uuid::Uuid::new_v4().simple().to_string()[..8]);
    let tmux = |args: &[&str]| {
        let mut command = home.command(program.to_str().unwrap());
        command.args(["-d", "Ubuntu", "--cd", "~", "-e", "tmux", "-L", &label]);
        assert!(command.args(args).status().unwrap().success(), "{args:?}");
    };
    tmux(&["new-session", "-d", "-s", "work", "sleep 3600"]);
    let _stop = Stop(&|| tmux(&["kill-server"]));
    listed(&app, &id, None, "amp").await;
    let entry = serde_json::json!({"kind":"tmux","name":"work","tmuxServer":label});
    launch_amp(&app, &id, &root, entry).await;
}

#[tokio::test]
#[ignore = "requires git and tmux on PATH; runs an isolated tmux server"]
async fn real_local_launch_starts_the_agent_in_a_tmux_window_of_the_chosen_folder() {
    let home = Isolated::new();
    let path = install_agent(home.path());
    let (app, id) = session(&home, &path).await;
    let (label, session_name) = (
        format!("lz{}", &uuid::Uuid::new_v4().simple().to_string()[..8]),
        "work 'q$(touch NO)",
    );
    let tmux = |args: &[&str]| {
        let mut command = home.command("tmux");
        command
            .env("PATH", &path)
            .args(["-f", "/dev/null", "-u", "-L", &label]);
        command.args(args).output().unwrap()
    };
    assert!(tmux(&[
        "new-session",
        "-d",
        "-s",
        session_name,
        "-x",
        "80",
        "-y",
        "24",
        "sleep 3600"
    ])
    .status
    .success());
    let _stop = Stop(&|| {
        tmux(&["kill-server"]);
    });
    let windows = || {
        let listed = tmux(&[
            "list-windows",
            "-t",
            &format!("={session_name}:"),
            "-F",
            "#{window_id}",
        ]);
        String::from_utf8_lossy(&listed.stdout).lines().count()
    };
    let entry: crate::multiplexer::Entry = serde_json::from_value(
        serde_json::json!({"kind":"tmux","name":session_name,"tmuxServer":label}),
    )
    .unwrap();
    let launch = |value| launch_in_session(&app, &id, &entry, value);
    // An existing folder, a new folder with its parents, and a new worktree.
    let existing = home.path().join("existing folder");
    fs::create_dir(&existing).unwrap();
    assert_outcome(&launch(directory(&existing, false, "hello")).await);
    assert_eq!(launched(home.path(), &existing).await, ["hello"]);
    let fresh = home.path().join("fresh $(touch NO2)/it's #{n};/leaf");
    assert_outcome(&launch(directory(&fresh, true, "")).await);
    assert!(fresh.is_dir());
    let (_, worktree, creation) = repository(home.path());
    assert_outcome(&launch(creation).await);
    launched(home.path(), &worktree).await;
    // The new windows belong to the attached session.
    assert_eq!(windows(), 4);
    for name in ["NO", "NO2"] {
        assert!(!home.path().join(name).exists());
    }
    // A folder that is not there stops the launch before a window exists.
    let missing = home.path().join("missing");
    let refused = Box::pin(multiplexer_launch(
        app.state(),
        app.state(),
        id.clone(),
        entry,
        request(directory(&missing, false, "")),
        lease(),
    ))
    .await;
    assert!(refused.is_err());
    assert_eq!(windows(), 4);
}

#[tokio::test]
#[ignore = "requires git and zellij on PATH; runs an isolated temporary session"]
async fn real_local_launch_starts_the_agent_in_a_zellij_pane_of_the_chosen_folder() {
    let home = Isolated::new();
    let path = install_agent(home.path());
    let (app, id) = session(&home, &path).await;
    let session_name = format!("lz-{}", &uuid::Uuid::new_v4().simple().to_string()[..8]);
    let zellij = |args: &[&str]| {
        let mut command = home.command("zellij");
        command.env("PATH", &path).args(args).output().unwrap()
    };
    assert!(zellij(&["attach", "--create-background", &session_name])
        .status
        .success());
    let _stop = Stop(&|| {
        zellij(&["delete-session", "--force", &session_name]);
    });
    // A fresh background session lists no pane until its server has laid out its first tab.
    let mut ready = false;
    for _ in 0..400 {
        let panes = zellij(&["--session", &session_name, "action", "list-panes", "--json"]);
        ready = !panes.stdout.is_empty();
        if ready {
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert!(
        ready,
        "the background Zellij session never created its first pane"
    );
    let entry: crate::multiplexer::Entry =
        serde_json::from_value(serde_json::json!({"kind":"zellij","name":session_name})).unwrap();
    let launch = |value| launch_in_session(&app, &id, &entry, value);
    let folder = home.path().join("it's a folder");
    let outcome = launch(directory(&folder, true, "hello")).await;
    assert_outcome(&outcome);
    assert_eq!(launched(home.path(), &folder).await, ["hello"]);
    let (_, worktree, creation) = repository(home.path());
    let outcome = launch(creation).await;
    assert_outcome(&outcome);
    assert!(launched(home.path(), &worktree).await.is_empty());
    assert_eq!(recorded(home.path()).len(), 2);
}

#[tokio::test]
#[ignore = "requires git and herdr on PATH; runs an isolated headless Herdr"]
async fn real_local_launch_starts_the_agent_in_a_herdr_workspace_of_the_chosen_folder() {
    use std::process::Stdio;

    let home = Isolated::new();
    // Managed Herdr waits for the agent's composer before reporting that it started.
    let path = install_recording_agent(
        home.path(),
        "codex",
        "printf '\\n\\342\\200\\272 Ask Codex to do anything\\n'\nwhile IFS= read -r line; do :; done",
    );
    let (app, id) = home
        .session_with(&[
            ("PATH", &path),
            ("XDG_STATE_HOME", home.path().to_str().unwrap()),
        ])
        .await;
    let name = format!("lz-{}", uuid::Uuid::new_v4().simple());
    let herdr = |args: &[&str]| {
        let mut cmd = home.command("herdr");
        crate::herdr::isolate_test_socket(&mut cmd, home.path());
        cmd.current_dir(home.path())
            .env("PATH", &path)
            .env("SHELL", "/bin/sh")
            .env_remove("ENV")
            .env_remove("BASH_ENV")
            .args(["--session", &name])
            .args(args);
        cmd
    };
    let _server = tokio::process::Command::from(herdr(&["server"]))
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let _stop = Stop(&|| {
        let _ = herdr(&["server", "stop"]).output();
    });
    let ready = async {
        loop {
            if herdr(&["api", "snapshot"])
                .output()
                .unwrap()
                .status
                .success()
            {
                return;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    };
    tokio::time::timeout(Duration::from_secs(5), ready)
        .await
        .expect("the isolated Herdr server did not become ready");
    let entry: crate::multiplexer::Entry =
        serde_json::from_value(serde_json::json!({"kind":"herdr","name":name})).unwrap();
    let launch = |value| launch_in_session(&app, &id, &entry, value);
    let folder = home.path().join("new workspace/it's a folder");
    let mut folder_request = directory(&folder, true, "");
    folder_request["agent"] = serde_json::json!({"kind":"codex","name":"codex-folder"});
    let outcome = assert_outcome(&launch(folder_request).await);
    assert!(outcome["workspaceId"].is_string() && outcome["paneId"].is_string());
    assert!(launched(home.path(), &folder).await.is_empty());

    let (_, worktree, mut creation) = repository(home.path());
    creation["agent"] = serde_json::json!({"kind":"codex","name":"codex-worktree"});
    let worktree_outcome = assert_outcome(&launch(creation).await);
    assert!(worktree_outcome["workspaceId"].is_string() && worktree_outcome["paneId"].is_string());
    assert_ne!(worktree_outcome["workspaceId"], outcome["workspaceId"]);
    assert!(launched(home.path(), &worktree).await.is_empty());
    assert_eq!(recorded(home.path()).len(), 2);
    assert!(!home.path().join("NO").exists());
}
