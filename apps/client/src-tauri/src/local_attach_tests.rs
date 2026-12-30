//! Attaching multiplexer sessions from `local_connect`: the argv a typed entry becomes, the
//! terminal identity tmux navigation needs, and real tmux, Herdr and Zellij on a local PTY.
use crate::multiplexer::Entry;
use serde_json::json;

fn entry(value: serde_json::Value) -> Result<Entry, serde_json::Error> {
    serde_json::from_value(value)
}
fn argv(value: serde_json::Value) -> Vec<String> {
    entry(value).unwrap().argv().unwrap()
}

#[test]
fn an_attach_entry_becomes_argv_with_every_name_literal() {
    for name in [
        "plain",
        "with space",
        "it's \"quoted\"",
        "$(touch NO) `x` * | & #{session_name}",
        "-leading-dash",
    ] {
        assert_eq!(
            argv(json!({"kind":"tmux","name":name,"tmuxServer":"work space"})),
            [
                "tmux",
                "-u",
                "-L",
                "work space",
                "attach-session",
                "-t",
                &format!("={name}")
            ]
        );
        assert_eq!(
            argv(json!({"kind":"tmux","name":name,"createIfMissing":true})),
            [
                "tmux",
                "-u",
                "-L",
                "default",
                "new-session",
                "-A",
                "-s",
                name
            ]
        );
    }
    // tmux parses a trailing semicolon again after the process launcher split argv.
    assert_eq!(argv(json!({"kind":"tmux","name":"a;"}))[6], "=a\\;",);
    for name in ["plain", "with space", "it's \"quoted\""] {
        assert_eq!(
            argv(json!({"kind":"zellij","name":name})),
            ["zellij", "attach", name]
        );
        assert_eq!(
            argv(json!({"kind":"zellij","name":name,"createIfMissing":true})),
            ["zellij", "attach", "--create", name]
        );
    }
    // Existing-only uses Herdr's connect-only `client` mode; the plain command starts a missing server.
    assert_eq!(
        argv(json!({"kind":"herdr","name":"work_1.a-b"})),
        ["herdr", "--session", "work_1.a-b", "client"]
    );
    assert_eq!(
        argv(json!({"kind":"herdr","name":"work_1.a-b","createIfMissing":true})),
        ["herdr", "--session", "work_1.a-b"]
    );
}

#[test]
fn a_local_rmux_attach_uses_its_own_server_and_literal_session_name() {
    assert_eq!(
        argv(json!({"kind":"rmux","name":"work;","tmuxServer":"isolated","createIfMissing":true})),
        [
            "rmux",
            "-u",
            "-L",
            "isolated",
            "new-session",
            "-A",
            "-s",
            "work\\;"
        ]
    );
    assert_eq!(
        argv(json!({"kind":"rmux","name":"work","tmuxServer":"isolated"})),
        [
            "rmux",
            "-u",
            "-L",
            "isolated",
            "attach-session",
            "-t",
            "=work"
        ]
    );
}

#[test]
fn an_attach_entry_refuses_unknown_fields_and_invalid_targets() {
    // The renderer names a session; it never supplies a program, argument or shell text.
    for extra in ["command", "argv", "program", "cwd"] {
        assert!(
            entry(json!({"kind":"tmux","name":"a",extra:"x"})).is_err(),
            "{extra}"
        );
    }
    assert!(entry(json!({"kind":"screen","name":"a"})).is_err());
    for invalid in [
        json!({"kind":"zellij","name":"--bad"}),
        json!({"kind":"herdr","name":"with space"}),
        json!({"kind":"herdr","name":".."}),
        json!({"kind":"herdr","name":"a".repeat(65)}),
        json!({"kind":"tmux","name":""}),
        json!({"kind":"tmux","name":"   "}),
        json!({"kind":"tmux","name":"line\nbreak"}),
        json!({"kind":"tmux","name":"a".repeat(201)}),
        json!({"kind":"tmux","name":"a","tmuxServer":"a/b"}),
        json!({"kind":"zellij","name":"a","tmuxServer":"other"}),
        json!({"kind":"rmux","name":"a","tmuxServer":"a/b"}),
    ] {
        let rejected = entry(invalid.clone()).map_or(true, |entry| entry.argv().is_err());
        assert!(rejected, "{invalid}");
    }
}

/// What a native Windows attach starts, decided on any host: the platform and search paths are
/// arguments, so a Linux run exercises the Windows rules against real files.
#[test]
fn a_windows_attach_runs_the_found_program_and_never_tmux() {
    use super::desktop::attach_program;
    use std::ffi::OsStr;

    let directory = tempfile::tempdir().unwrap();
    for file in ["zellij.exe", "herdr.com", "tmux.exe"] {
        std::fs::write(directory.path().join(file), b"").unwrap();
    }
    let path = directory.path().as_os_str();
    let pathext = Some(OsStr::new(".COM;.EXE;.BAT"));
    let start = |program: &str| attach_program(program, true, path, pathext);
    assert_eq!(
        start("zellij").unwrap(),
        directory.path().join("zellij.exe").into_os_string()
    );
    assert_eq!(
        start("herdr").unwrap(),
        directory.path().join("herdr.com").into_os_string()
    );
    // A tmux build on the PATH (MSYS2, Cygwin) is not a supported native target.
    assert!(start("tmux").unwrap_err().contains("WSL"));
    let empty = tempfile::tempdir().unwrap();
    let missing = attach_program("zellij", true, empty.path().as_os_str(), pathext);
    assert!(missing.unwrap_err().starts_with("zellij was not found"));
    // Elsewhere the PTY searches the login PATH itself.
    assert_eq!(
        attach_program("tmux", false, empty.path().as_os_str(), None).unwrap(),
        OsStr::new("tmux")
    );
}

/// Discovery, one-shot actions and attach resolve one program the same way: the same file, in the
/// same PATH and PATHEXT order, and a batch shim or a bare name is none of them.
#[test]
fn discovery_actions_and_attach_find_the_same_native_program() {
    use super::desktop::attach_program;
    use crate::native_program::{on_path, start};
    use std::ffi::OsStr;

    let (first, second) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    for (directory, file) in [
        (&first, "herdr.com"),
        (&second, "herdr.exe"),
        (&first, "zellij.cmd"),
        (&second, "zellij.bat"),
        (&second, "zellij"),
    ] {
        std::fs::write(directory.path().join(file), b"").unwrap();
    }
    let path = std::env::join_paths([first.path(), second.path()]).unwrap();
    for pathext in [
        None,
        Some(".EXE;.COM"),
        Some(".COM;.EXE"),
        Some(".BAT;.CMD"),
    ] {
        let pathext = pathext.map(OsStr::new);
        for program in ["herdr", "zellij", "missing"] {
            let found = attach_program(program, true, &path, pathext);
            assert_eq!(on_path(true, &path, pathext, program), found.is_ok());
            // An action starts the file attach starts; a program not found keeps its name.
            assert_eq!(
                start(true, &path, pathext, program),
                found.unwrap_or_else(|_| program.into()),
                "{program} {pathext:?}"
            );
        }
    }
    assert!(on_path(true, &path, Some(OsStr::new(".EXE;.COM")), "herdr"));
    assert_eq!(
        start(true, &path, Some(OsStr::new(".EXE;.COM")), "herdr"),
        // The first PATH directory wins over a better extension further on.
        first.path().join("herdr.com").into_os_string()
    );
    assert!(!on_path(true, &path, None, "zellij"));
    // Elsewhere the name itself is looked up and started.
    assert!(!on_path(false, &path, None, "herdr"));
    assert_eq!(start(false, &path, None, "herdr"), OsStr::new("herdr"));
}

/// Jumps the terminal's tmux client to the session `beta` through the app's navigation, and has tmux confirm
/// that the displayed client, not the control client, moved.
#[cfg(any(windows, target_os = "linux"))]
async fn jump_to_beta(
    state: &super::LocalState,
    id: &str,
    lease: &crate::app_lock::AccessLease,
    app: &crate::ssh::AppState,
    tmux: impl Fn(&[&str]) -> String,
) {
    use crate::tmux_jump::{request, Target};
    let snapshot = |target| request(lease, app, state, id, target);
    let before = serde_json::to_value(snapshot(None).await.unwrap()).unwrap();
    let beta = before["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["name"] == "beta")
        .unwrap();
    let text = |value: &serde_json::Value| value.as_str().unwrap().to_owned();
    snapshot(Some(Target::new(
        text(&before["generation"]),
        text(&beta["id"]),
        text(&beta["windows"][0]["id"]),
        None,
    )))
    .await
    .unwrap();
    let displayed = tmux(&[
        "list-clients",
        "-f",
        "#{==:#{client_control_mode},0}",
        "-F",
        "#{session_name}",
    ]);
    assert_eq!(displayed, "beta");
}

/// Real multiplexers on a local PTY: ConPTY on Windows, a Unix PTY elsewhere. The cases share
/// one body per platform-neutral step, so a Windows run exercises what the Linux run does.
#[cfg(any(unix, windows))]
mod real {
    use super::{
        super::{
            desktop,
            tests::{access_lease, events, until_within},
            LocalState,
        },
        *,
    };
    use crate::{
        host::{
            tests::local::{lease, ok, Isolated},
            Cmd, Host,
        },
        multiplexer::{
            multiplexer_sessions, multiplexer_tree, tmux_action, MultiplexerKind, TmuxAction,
        },
        zellij::{zellij_action, zellij_tabs, ZellijAction},
    };
    use std::{future::Future, time::Duration};
    use tauri::Manager;

    /// Retries `probe` until it finds something, or fails the test after 20 seconds.
    pub(super) async fn eventually_async<T, F: Future<Output = Option<T>>>(
        what: &str,
        mut probe: impl FnMut() -> F,
    ) -> T {
        tokio::time::timeout(Duration::from_secs(20), async {
            loop {
                if let Some(found) = probe().await {
                    return found;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        })
        .await
        .unwrap_or_else(|_| panic!("{what}"))
    }
    #[cfg_attr(not(unix), allow(dead_code))]
    pub(super) async fn eventually<T>(what: &str, mut probe: impl FnMut() -> Option<T>) -> T {
        eventually_async(what, || std::future::ready(probe())).await
    }
    pub(super) fn unique(prefix: &str) -> String {
        format!("{prefix}{}", uuid::Uuid::new_v4().simple())
    }
    pub(super) async fn attach(
        state: &LocalState,
        value: serde_json::Value,
    ) -> (
        String,
        tokio::sync::mpsc::UnboundedReceiver<serde_json::Value>,
        crate::app_lock::AccessLease,
    ) {
        let lease = access_lease();
        let (channel, rx) = events();
        let connected = desktop::connect(
            state,
            lease.clone(),
            None,
            Some(entry(value).unwrap()),
            None,
            80,
            24,
            channel,
        )
        .await
        .unwrap();
        desktop::adopt(state, &connected.session_id, &lease).unwrap();
        (connected.session_id, rx, lease)
    }
    /// The attached screen: the alternate screen switch a multiplexer client sends once attached.
    async fn attached_screen(rx: &mut tokio::sync::mpsc::UnboundedReceiver<serde_json::Value>) {
        until_within(rx, "\u{1b}[?1049h", Duration::from_secs(20)).await;
    }
    /// The names `multiplexer_sessions` lists for the local session `host`; a session that is still starting lists none.
    async fn listed(
        app: &tauri::App<tauri::test::MockRuntime>,
        host: &str,
        kind: MultiplexerKind,
    ) -> Vec<String> {
        // Boxed before awaiting: the command futures are too large for a test thread's stack in debug.
        let sessions = Box::pin(multiplexer_sessions(
            app.state(),
            app.state(),
            host.to_owned(),
            kind,
            lease(),
        ))
        .await;
        let sessions = sessions
            .ok()
            .and_then(|sessions| sessions.into_inner().ok());
        serde_json::to_value(sessions.unwrap_or_default())
            .unwrap()
            .as_array()
            .unwrap()
            .iter()
            .map(|row| row["name"].as_str().unwrap().to_owned())
            .collect()
    }

    #[tokio::test]
    #[ignore = "requires zellij on PATH; runs an isolated temporary session on a local PTY"]
    async fn real_local_zellij_lists_attaches_and_switches_a_tab() {
        let home = Isolated::new();
        let (app, host) = home.session().await;
        let name = unique("z");
        let (id, mut rx, _lease) = attach(
            &app.state::<LocalState>(),
            json!({"kind":"zellij","name":name,"createIfMissing":true}),
        )
        .await;
        attached_screen(&mut rx).await;
        eventually_async("the attached Zellij session was not listed", || async {
            listed(&app, &host, MultiplexerKind::Zellij)
                .await
                .contains(&name)
                .then_some(())
        })
        .await;
        // A session that has not reported its tabs yet answers with an unreadable list.
        let active = |count: usize, position: u64| {
            let (app, host, name) = (&app, &host, &name);
            async move {
                let tabs = Box::pin(zellij_tabs(
                    app.state(),
                    app.state(),
                    host.clone(),
                    name.clone(),
                    lease(),
                ))
                .await
                .ok()?
                .into_inner()
                .ok()?;
                let tabs = serde_json::to_value(tabs).unwrap();
                let tabs = tabs.as_array().unwrap();
                (tabs.len() == count
                    && tabs
                        .iter()
                        .any(|tab| tab["active"] == true && tab["position"] == position))
                .then_some(())
            }
        };
        eventually_async("the first tab", || active(1, 0)).await;
        let act = |action| {
            ok(zellij_action(
                app.state(),
                app.state(),
                host.clone(),
                name.clone(),
                action,
                lease(),
            ))
        };
        act(ZellijAction::NewTab {
            name: "second".into(),
            directory: home.path().to_str().unwrap().into(),
        })
        .await;
        eventually_async("the new tab", || active(2, 1)).await;
        act(ZellijAction::GoToTab { index: 1 }).await;
        eventually_async("the first tab by number", || active(2, 0)).await;
        desktop::disconnect(&app.state::<LocalState>(), &id);
        // Cleanup that must not fail the test.
        let _ = home
            .command("zellij")
            .args(["delete-session", "--force", &name])
            .output();
    }

    #[tokio::test]
    #[ignore = "requires herdr on PATH; runs an isolated Herdr session on a local PTY"]
    async fn real_local_herdr_lists_attaches_and_creates_a_workspace() {
        let home = Isolated::new();
        let (app, host) = home.session().await;
        let name = unique("lazysh-");
        let (id, mut rx, _lease) = attach(
            &app.state::<LocalState>(),
            json!({"kind":"herdr","name":name,"createIfMissing":true}),
        )
        .await;
        attached_screen(&mut rx).await;
        eventually_async("the attached Herdr session was not listed", || async {
            listed(&app, &host, MultiplexerKind::Herdr)
                .await
                .contains(&name)
                .then_some(())
        })
        .await;
        // Seed a workspace through the same local host context used by the navigation commands.
        let herdr = |args: &[&str]| {
            let mut argv = vec!["herdr", "--session", &name];
            argv.extend_from_slice(args);
            let cmd = Cmd::new(&[], &argv).herdr();
            let (app, host) = (&app, &host);
            async move {
                let host = Host::resolve(&app.state(), &app.state(), host, &lease())
                    .await
                    .unwrap();
                host.run(&lease(), &cmd).await.unwrap()
            }
        };
        let label = unique("ws-");
        herdr(&[
            "workspace",
            "create",
            "--no-focus",
            "--label",
            &label,
            "--cwd",
            home.path().to_str().unwrap(),
        ])
        .await;
        eventually_async("the new workspace", || async {
            herdr(&["api", "snapshot"])
                .await
                .contains(&label)
                .then_some(())
        })
        .await;
        let tree = ok(crate::herdr::herdr_tree(
            app.state(),
            app.state(),
            id.clone(),
            name.clone(),
            lease(),
        ))
        .await;
        let workspace = tree
            .workspaces
            .iter()
            .find(|item| item.label == label)
            .unwrap();
        ok(crate::herdr::herdr_action(
            app.state(),
            app.state(),
            id.clone(),
            name.clone(),
            crate::herdr::HerdrAction::FocusWorkspace {
                target: workspace.workspace_id.clone(),
            },
            lease(),
        ))
        .await;
        let focused = ok(crate::herdr::herdr_tree(
            app.state(),
            app.state(),
            id.clone(),
            name.clone(),
            lease(),
        ))
        .await;
        assert!(focused
            .workspaces
            .iter()
            .any(|item| item.workspace_id == workspace.workspace_id && item.focused));
        desktop::disconnect(&app.state::<LocalState>(), &id);
        // Existing-only attach reaches the same running server through `client`.
        let (id, mut rx, _lease) = attach(
            &app.state::<LocalState>(),
            json!({"kind":"herdr","name":name,"createIfMissing":false}),
        )
        .await;
        attached_screen(&mut rx).await;
        desktop::disconnect(&app.state::<LocalState>(), &id);
        herdr(&["server", "stop"]).await;
    }

    /// rmux is the one tmux-family multiplexer with a native Windows build. Jump To needs the display client's PID and
    /// terminal, which a ConPTY does not give, so a jump here is the workspace tree's window selection.
    #[tokio::test]
    #[ignore = "requires the pinned rmux on PATH; runs an isolated rmux daemon on a local PTY"]
    async fn local_rmux_lists_attaches_acts_and_jumps() {
        let home = Isolated::new();
        let (app, host) = home.session_on_process_path().await;
        let server = unique("lazysh-");
        struct Stop<'a>(&'a Isolated, &'a str);
        impl Drop for Stop<'_> {
            fn drop(&mut self) {
                let _ = self
                    .0
                    .command("rmux")
                    .args(["-L", self.1, "kill-server"])
                    .output();
            }
        }
        let _stop = Stop(&home, &server);
        let name = unique("r");
        let (id, mut rx, _lease) = attach(
            &app.state::<LocalState>(),
            json!({"kind":"rmux","name":name,"tmuxServer":server,"createIfMissing":true}),
        )
        .await;
        attached_screen(&mut rx).await;
        let tree = || async {
            let tree = ok(multiplexer_tree(
                app.state(),
                app.state(),
                host.clone(),
                Some(server.clone()),
                Some(MultiplexerKind::Rmux),
                lease(),
            ))
            .await;
            serde_json::to_value(tree).unwrap()
        };
        let listed = eventually_async("the attached rmux session was not listed", || async {
            let tree = tree().await;
            (tree["sessions"][0]["name"] == name.as_str()).then_some(tree)
        })
        .await;
        assert_eq!(listed["rmuxAvailable"], true, "{listed}");
        // The attached terminal reports what its own control client can do: the app shows Jump To from this list.
        let bound = ok(multiplexer_tree(
            app.state(),
            app.state(),
            id.clone(),
            Some(server.clone()),
            Some(MultiplexerKind::Rmux),
            lease(),
        ))
        .await;
        let bound = serde_json::to_value(bound).unwrap();
        let tool = bound["tools"]
            .as_array()
            .unwrap()
            .iter()
            .find(|tool| tool["kind"] == "rmux")
            .unwrap();
        // Only a Linux local session with the qualified rmux 0.11.0 gets a control client of its own.
        let missing = if cfg!(target_os = "linux") && tool["version"] == "0.11.0" {
            json!(["history"])
        } else {
            json!(["jump", "confirmedInput"])
        };
        assert_eq!(tool["missing"], missing, "{bound}");
        let act = |action| {
            ok(tmux_action(
                app.state(),
                app.state(),
                host.clone(),
                action,
                Some(server.clone()),
                Some(MultiplexerKind::Rmux),
                lease(),
            ))
        };
        act(TmuxAction::CreateWindow {
            target: listed["sessions"][0]["id"].as_str().unwrap().into(),
            name: "second".into(),
            directory: home.path().to_str().unwrap().into(),
        })
        .await;
        let windows = tree().await["sessions"][0]["windows"].clone();
        assert_eq!(windows[1]["name"], "second", "{windows}");
        let shown = || {
            let output = home
                .command("rmux")
                .args(["-L", &server, "display-message", "-p", "-t", &name])
                .arg("#{window_id}")
                .output()
                .unwrap();
            String::from_utf8(output.stdout).unwrap().trim().to_owned()
        };
        assert_eq!(shown(), windows[0]["id"].as_str().unwrap());
        let second = windows[1]["id"].as_str().unwrap().to_owned();
        act(TmuxAction::SelectWindow {
            target: second.clone(),
        })
        .await;
        assert_eq!(shown(), second);
        // Closing the terminal detaches; the daemon keeps the session for the next attach.
        desktop::disconnect(&app.state::<LocalState>(), &id);
        let (id, mut rx, _lease) = attach(
            &app.state::<LocalState>(),
            json!({"kind":"rmux","name":name,"tmuxServer":server}),
        )
        .await;
        attached_screen(&mut rx).await;
        assert_eq!(shown(), second);
        desktop::disconnect(&app.state::<LocalState>(), &id);
    }

    /// No native Windows tmux exists: it is neither offered nor attached, only reached through a WSL target.
    #[cfg(windows)]
    #[tokio::test]
    #[ignore = "requires zellij and herdr on PATH; runs the native Windows multiplexer lookup"]
    async fn real_windows_local_session_offers_no_tmux_and_refuses_a_tmux_attach() {
        let home = Isolated::new();
        let (app, host) = home.session().await;
        let tree = ok(crate::multiplexer::multiplexer_tree(
            app.state(),
            app.state(),
            host,
            None,
            None,
            lease(),
        ))
        .await;
        let tree = serde_json::to_value(&tree).unwrap();
        assert_eq!(
            (
                &tree["tmuxAvailable"],
                &tree["zellijAvailable"],
                &tree["herdrAvailable"]
            ),
            (&false.into(), &true.into(), &true.into()),
            "{tree}"
        );
        assert!(
            tree["tools"]
                .as_array()
                .unwrap()
                .iter()
                .all(|tool| tool["kind"] != "tmux"),
            "{tree}"
        );
        let (channel, _rx) = events();
        let refused = desktop::connect(
            &app.state::<LocalState>(),
            access_lease(),
            None,
            Some(entry(json!({"kind":"tmux","name":"work"})).unwrap()),
            None,
            80,
            24,
            channel,
        )
        .await
        .err()
        .expect("a tmux attach is refused on native Windows");
        assert!(refused.contains("WSL"), "{refused}");
    }

    /// The whole WSL target on a real distribution: Install in WSL, a hook of an agent in a tmux pane, the
    /// attach, Jump To, and the report matched to the attached server.
    #[cfg(windows)]
    #[tokio::test]
    #[ignore = "needs a WSL distribution with tmux and curl; downloads the latest companion release"]
    async fn real_wsl_target_installs_the_companion_jumps_in_tmux_and_matches_its_reports() {
        use crate::tmux_jump::chat;
        let found = super::super::targets::detect(true)
            .await
            .into_iter()
            .find(|found| found.is_wsl())
            .expect("no WSL distribution is installed");
        let wsl = found.wsl().unwrap();
        let state = LocalState::default();
        let lease = access_lease();
        let (_open, cancel) = tokio::sync::watch::channel(false);
        let host = crate::host::Host::device(&state, cancel, Some(wsl.clone()));
        let installed = crate::companion::install::wsl::run(
            &host,
            &lease,
            tauri::ipc::Channel::new(|_| Ok(())),
        )
        .await
        .map_err(|_| "the install failed")
        .unwrap();
        println!("{}", serde_json::to_value(installed).unwrap());
        assert!(
            wsl.tools().await.companion,
            "no companion after the install"
        );

        let server = unique("lazysh-wsl-");
        let tmux = |args: &[&str]| {
            let argv = ["tmux", "-L", &server]
                .iter()
                .chain(args)
                .map(|word| (*word).to_owned())
                .collect::<Vec<_>>();
            let argv = wsl.argv(&[], &argv);
            let output = std::process::Command::new(&argv[0])
                .args(&argv[1..])
                .output()
                .unwrap();
            assert!(output.status.success(), "{args:?}: {output:?}");
            String::from_utf8(output.stdout).unwrap().trim().to_owned()
        };
        let agent = host.wsl_unix(&lease).await.unwrap().managed();
        let hook = format!(
            r#"printf %s '{{"hook_event_name":"UserPromptSubmit","session_id":"real","cwd":"/tmp","prompt":"x"}}' | '{agent}' ingest --agent claude; sleep 600"#
        );
        tmux(&["new-session", "-d", "-s", "alpha", &hook]);
        tmux(&["new-session", "-d", "-s", "beta"]);

        let (channel, mut rx) = events();
        let id = desktop::connect(
            &state,
            lease.clone(),
            None,
            Some(entry(json!({"kind":"tmux","name":"alpha","tmuxServer":server})).unwrap()),
            Some(found.id()),
            80,
            24,
            channel,
        )
        .await
        .unwrap()
        .session_id;
        desktop::adopt(&state, &id, &lease).unwrap();
        // tmux's status line names the attached session.
        until_within(&mut rx, "alpha", Duration::from_secs(30)).await;
        let directory = tempfile::tempdir().unwrap();
        let app = crate::ssh::AppState::new(directory.path().into()).unwrap();
        super::jump_to_beta(&state, &id, &lease, &app, &tmux).await;

        let reports = host
            .companion(&lease, "lazysh-agent snapshot --limit 50".into())
            .await
            .unwrap();
        let mut reports: serde_json::Value = serde_json::from_str(&reports).unwrap();
        println!("{reports}");
        chat::retain_attached_server(&mut reports, &id, &lease, &app, &state)
            .await
            .unwrap();
        let kept = reports["sessions"].as_array().unwrap();
        assert!(
            kept.iter().any(|row| row["sessionId"] == "real"),
            "{kept:?}"
        );
        desktop::disconnect(&state, &id);
        tmux(&["kill-server"]);
    }
}

#[cfg(unix)]
mod runtime {
    use super::{
        super::{
            desktop,
            tests::{access_lease, events, until},
            LocalState,
        },
        real::{attach, eventually, unique},
        *,
    };
    use crate::{
        ssh::AppState,
        tmux_jump::{request, Identity, Target},
    };
    use std::{os::unix::fs::PermissionsExt, process::Command, time::Duration};

    /// Keeps real multiplexers away from the user's own state: private home, config,
    /// runtime and socket directories.
    struct Isolated {
        temp: tempfile::TempDir,
        /// Searched before the inherited PATH, for a specific build of a tool.
        tools: Option<std::path::PathBuf>,
    }
    impl Isolated {
        fn new() -> Self {
            let temp = tempfile::tempdir().unwrap();
            for directory in ["tmux", "zellij-sockets", "runtime"] {
                let path = temp.path().join(directory);
                std::fs::create_dir(&path).unwrap();
                std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).unwrap();
            }
            std::fs::create_dir(temp.path().join("zellij")).unwrap();
            std::fs::write(
                temp.path().join("zellij/config.kdl"),
                "show_release_notes false\nshow_startup_tips false\n",
            )
            .unwrap();
            std::fs::write(
                temp.path().join("config.toml"),
                "[update]\nversion_check = false\nmanifest_check = false\n",
            )
            .unwrap();
            Self { temp, tools: None }
        }
        /// Makes `binary` the `herdr` every command of this home and every local terminal runs.
        fn with_herdr(mut self, binary: &std::path::Path) -> Self {
            let tools = self.temp.path().join("tools");
            std::fs::create_dir(&tools).unwrap();
            std::os::unix::fs::symlink(binary, tools.join("herdr")).unwrap();
            self.tools = Some(tools);
            self
        }
        fn env(&self) -> Vec<(String, String)> {
            let at = |name: &str| self.temp.path().join(name).to_str().unwrap().to_owned();
            let home = self.temp.path().to_str().unwrap().to_owned();
            vec![
                ("HOME".into(), home.clone()),
                ("ZDOTDIR".into(), home.clone()),
                ("XDG_CONFIG_HOME".into(), home.clone()),
                ("XDG_CACHE_HOME".into(), home.clone()),
                ("XDG_DATA_HOME".into(), home.clone()),
                ("XDG_STATE_HOME".into(), home),
                ("XDG_RUNTIME_DIR".into(), at("runtime")),
                ("TMUX_TMPDIR".into(), at("tmux")),
                ("RMUX_TMPDIR".into(), at("tmux")),
                ("ZELLIJ_SOCKET_DIR".into(), at("zellij-sockets")),
                ("HERDR_CONFIG_PATH".into(), at("config.toml")),
                ("SHELL".into(), "/bin/sh".into()),
                // Not the login PATH: CI installs these tools beside the runner's own PATH.
                (
                    "PATH".into(),
                    std::env::join_paths(self.tools.iter().cloned().chain(std::env::split_paths(
                        &std::env::var_os("PATH").unwrap_or_default(),
                    )))
                    .unwrap()
                    .into_string()
                    .unwrap(),
                ),
            ]
        }
        fn state(&self) -> LocalState {
            let state = LocalState::default();
            state.set_test_env(self.env());
            state
        }
        /// Cleanup that must not fail the test.
        fn quiet(&self, program: &str, args: &[&str]) {
            let _ = self.command(program).args(args).output();
        }
        fn stop_tmux(&self, server: &str) {
            self.quiet("tmux", &["-L", server, "kill-server"]);
        }
        fn command(&self, program: &str) -> Command {
            let mut command = Command::new(program);
            for name in crate::host::INHERITED {
                command.env_remove(name);
            }
            command.env_remove("HERDR_SESSION").env_remove("HERDR_ENV");
            command.envs(self.env()).current_dir(self.temp.path());
            command
        }
    }
    fn text(command: &mut Command) -> String {
        let output = command.output().unwrap();
        assert!(output.status.success(), "{command:?}: {output:?}");
        String::from_utf8(output.stdout).unwrap().trim().to_owned()
    }
    /// One guard action on a local terminal, as the `herdr_chat` command takes it.
    async fn guard(
        app: &AppState,
        state: &LocalState,
        id: &str,
        lease: &crate::app_lock::AccessLease,
        action: serde_json::Value,
    ) -> Result<serde_json::Value, String> {
        crate::herdr_guard::chat(
            lease,
            app,
            state,
            id,
            serde_json::from_value(action).unwrap(),
        )
        .await
        .map(|reply| serde_json::to_value(reply).unwrap())
        .map_err(|error| error.kind().to_owned())
    }
    /// Prepares and confirms one turn for `context`; returns the bound reply.
    async fn bound_turn(
        app: &AppState,
        state: &LocalState,
        id: &str,
        lease: &crate::app_lock::AccessLease,
        context: &serde_json::Value,
    ) -> serde_json::Value {
        let prepare = json!({"kind":"prepare","source":context});
        let prepared = guard(app, state, id, lease, prepare).await.unwrap();
        let confirm = json!({"kind":"confirm","candidate":prepared["candidate"],"source":context});
        guard(app, state, id, lease, confirm).await.unwrap()
    }
    /// Closes the terminal and waits for its guard to report unavailable.
    async fn guard_ends_with_the_terminal(
        app: &AppState,
        state: &LocalState,
        id: &str,
        lease: &crate::app_lock::AccessLease,
    ) {
        desktop::disconnect(state, id);
        tokio::time::timeout(Duration::from_secs(10), async {
            while guard(app, state, id, lease, json!({"kind":"status"}))
                .await
                .is_ok_and(|status| status["available"] == true)
            {
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        })
        .await
        .expect("the closed terminal kept its guard");
    }
    fn app_state() -> (tempfile::TempDir, AppState) {
        let directory = tempfile::tempdir().unwrap();
        let app = AppState::new(directory.path().into()).unwrap();
        (directory, app)
    }
    #[tokio::test]
    async fn the_pty_identity_is_the_child_and_its_terminal() {
        let state = LocalState::default();
        let (channel, mut rx) = events();
        let mut command = portable_pty::CommandBuilder::new("/bin/sh");
        command.args(["-c", "printf 'TTY_%s_END\\n' \"$(tty)\"; exec sleep 30"]);
        command.env("PATH", "/usr/bin:/bin");
        let connected = desktop::start(&state, command, 80, 24, channel)
            .await
            .unwrap();
        let printed = until(&mut rx, "_END").await;
        let tty = printed.split("TTY_").nth(1).unwrap().split("_END").next();
        let identity: Identity = desktop::display_identity(&state, &connected.session_id).unwrap();
        assert_eq!(Some(identity.tty.as_str()), tty);
        // The TTY can arrive before the shell execs into `sleep`.
        eventually("PTY child must exec sleep", || {
            let command = std::fs::read_to_string(format!("/proc/{}/comm", identity.pid))
                .or_else(|_| {
                    Ok::<_, std::io::Error>(text(Command::new("ps").args([
                        "-o",
                        "comm=",
                        "-p",
                        &identity.pid.to_string(),
                    ])))
                })
                .unwrap();
            command.trim().ends_with("sleep").then_some(())
        })
        .await;
        desktop::disconnect(&state, &connected.session_id);
    }

    #[tokio::test]
    async fn a_multiplexer_session_attaches_on_the_default_shell_only() {
        let (channel, _rx) = events();
        let error = desktop::connect(
            &LocalState::default(),
            access_lease(),
            None,
            Some(entry(json!({"kind":"tmux","name":"work"})).unwrap()),
            Some("pwsh"),
            80,
            24,
            channel,
        )
        .await
        .err()
        .expect("a target other than the default refuses an attach");
        assert!(error.contains("own shell"), "{error}");
    }

    #[tokio::test]
    #[ignore = "requires tmux on PATH; runs an isolated tmux server and a local PTY"]
    async fn real_local_attach_tmux_streams_output_and_navigation_moves_the_displayed_client() {
        jump_to_moves_the_displayed_client("tmux").await;
    }

    #[cfg(target_os = "linux")]
    #[tokio::test]
    #[ignore = "requires rmux 0.11.0 on PATH; runs an isolated rmux daemon and local PTY"]
    async fn rmux_0_11_jump_to_moves_the_displayed_client() {
        jump_to_moves_the_displayed_client("rmux").await;
    }

    async fn jump_to_moves_the_displayed_client(mux: &str) {
        let home = Isolated::new();
        let state = home.state();
        let server = unique("lazysh-");
        let run = |args: &[&str]| text(home.command(mux).args(["-L", &server]).args(args));
        // Spaces and quotes stay one literal name through argv.
        let first = "al pha's \"q\"";
        run(&["new-session", "-d", "-x", "80", "-y", "24", "-s", first]);
        run(&["new-session", "-d", "-x", "80", "-y", "24", "-s", "beta"]);
        let (id, mut rx, lease) =
            attach(&state, json!({"kind":mux,"name":first,"tmuxServer":server})).await;
        // The multiplexer switches to the alternate screen once the client is attached.
        until(&mut rx, "\u{1b}[?1049h").await;
        let app = tempfile::tempdir().unwrap();
        let app = AppState::new(app.path().into()).unwrap();
        let snapshot = |target| request(&lease, &app, &state, &id, target);
        let before = serde_json::to_value(snapshot(None).await.unwrap()).unwrap();
        let sessions = before["sessions"].as_array().unwrap();
        let find = |name: &str| sessions.iter().find(|row| row["name"] == name).unwrap();
        assert_eq!(before["current"]["sessionId"], find(first)["id"]);
        let (beta, window) = (
            find("beta")["id"].as_str().unwrap().to_owned(),
            find("beta")["windows"][0]["id"]
                .as_str()
                .unwrap()
                .to_owned(),
        );
        let tty = desktop::display_identity(&state, &id).unwrap().tty;
        // rmux ignores `display-message -c` for session formats, so the client list is read.
        let displayed = || {
            let clients = run(&["list-clients", "-F", "#{client_tty}|#{session_name}"]);
            let row = clients
                .lines()
                .find_map(|row| row.strip_prefix(&format!("{tty}|")));
            row.expect("the displayed client is listed").to_owned()
        };
        assert_eq!(displayed(), first);
        let after = snapshot(Some(Target::new(
            before["generation"].as_str().unwrap().to_owned(),
            beta.clone(),
            window,
            None,
        )))
        .await
        .unwrap();
        assert_eq!(
            serde_json::to_value(after).unwrap()["current"]["sessionId"],
            beta
        );
        // The displayed client, not the control client, moved: checked on the same server.
        assert_eq!(displayed(), "beta");
        desktop::disconnect(&state, &id);
        home.quiet(mux, &["-L", &server, "kill-server"]);
    }

    #[tokio::test]
    #[ignore = "requires tmux on PATH; runs an isolated tmux server and a local PTY"]
    async fn real_local_tmux_chat_targets_only_the_attached_pane() {
        chat_targets_only_the_attached_pane("tmux").await;
    }

    #[cfg(target_os = "linux")]
    #[tokio::test]
    #[ignore = "requires rmux 0.11.0 on PATH; runs isolated rmux daemons and a local PTY"]
    async fn rmux_0_11_chat_targets_only_the_attached_pane() {
        chat_targets_only_the_attached_pane("rmux").await;
    }

    async fn chat_targets_only_the_attached_pane(mux: &str) {
        let home = Isolated::new();
        let state = home.state();
        let server = unique("lazysh-chat-");
        let other = unique("lazysh-other-");
        let output = home.temp.path().join("received");
        let untouched = home.temp.path().join("other");
        // rmux confirms input only to a pane that runs the recorded agent's program, so the receiver carries its name.
        let receiver = home.temp.path().join("claude");
        std::fs::copy("/bin/cat", &receiver).unwrap();
        for (name, path) in [(&server, &output), (&other, &untouched)] {
            let command = format!(
                "stty raw -echo; exec {} > {}",
                crate::ssh::quote(receiver.to_str().unwrap()),
                crate::ssh::quote(path.to_str().unwrap())
            );
            text(
                home.command(mux)
                    .args(["-L", name, "new-session", "-d", "-s", "work", &command]),
            );
        }
        eventually("both owned receivers start", || {
            (output.exists() && untouched.exists()).then_some(())
        })
        .await;
        let (id, mut rx, lease) = attach(
            &state,
            json!({"kind":mux,"name":"work","tmuxServer":server}),
        )
        .await;
        until(&mut rx, "\u{1b}[?1049h").await;
        let (_directory, app) = app_state();
        let call = |value| async {
            let action = serde_json::from_value(value).unwrap();
            crate::tmux_jump::chat::request(&id, action, &lease, &app, &state).await
        };
        let snapshot =
            serde_json::to_value(call(json!({"kind":"snapshot"})).await.unwrap()).unwrap();
        let other_pane = text(home.command(mux).args([
            "-L",
            &other,
            "display-message",
            "-p",
            "-t",
            "work",
            "#{pane_id}",
        ]));
        assert_eq!(snapshot["destination"]["paneId"], other_pane);
        let source = json!({"agent":"claude","path":"/owned/transcript","view":"conversation","inlineImages":false});
        let bound = serde_json::to_value(
            call(json!({"kind":"bind","source":source,"destination":snapshot["destination"]}))
                .await
                .unwrap(),
        )
        .unwrap();
        let input = json!({"kind":"input","receipt":bound["receipt"],"source":source,"operation":1,"input":{"kind":"send","text":"owned message"}});
        call(input.clone()).await.unwrap();
        eventually("the exact owned input arrives", || {
            (std::fs::read(&output).ok()?.as_slice() == b"owned message\r").then_some(())
        })
        .await;
        assert!(call(input).await.is_err());
        assert_eq!(std::fs::read(&output).unwrap(), b"owned message\r");
        assert!(std::fs::read(&untouched).unwrap().is_empty());
        // Two servers with one label-free pane id are told apart by the live process, not by the label.
        let live = |name: &str| {
            let row = text(home.command(mux).args([
                "-L",
                name,
                "display-message",
                "-p",
                "#{pid}|#{socket_path}",
            ]));
            let (pid, socket) = row.split_once('|').unwrap();
            lazysh_common::tmux_server_instance::identify(
                pid.parse().unwrap(),
                std::path::Path::new(socket),
            )
        };
        let bound = crate::tmux_jump::chat::server_instance(&id, &lease, &app, &state)
            .await
            .unwrap();
        assert!(bound.is_some());
        assert_eq!(bound, live(&server));
        assert_ne!(bound, live(&other));
        let row = |instance: &Option<String>| json!({"sessionId":"s","paneId":snapshot["destination"]["paneId"],"paneServer":format!("{mux}:default"),"paneServerInstance":instance});
        let mut reports = json!({"sessions":[row(&bound), row(&live(&other))]});
        crate::tmux_jump::chat::retain_attached_server(&mut reports, &id, &lease, &app, &state)
            .await
            .unwrap();
        assert_eq!(reports["sessions"], json!([row(&bound)]));
        // Stop sends the agent's own key, and Grok Build's only to a recorded screen that one Ctrl+C cancels.
        if mux == "tmux" {
            let tmux = |args: &[&str]| text(home.command(mux).args(["-L", &server]).args(args));
            // The recorded screens are wider than the attached client.
            tmux(&["resize-window", "-t", "work", "-x", "120", "-y", "40"]);
            let drawn = home.temp.path().join("screen");
            for (agent, screen, key) in [
                ("gemini", "esc to cancel", Some(0x1b)),
                (
                    "grok-acp",
                    include_str!("../../../agent/tests/fixtures/grok-stop/running.txt"),
                    Some(0x03),
                ),
                (
                    "grok-acp",
                    include_str!("../../../agent/tests/fixtures/grok-stop/running-draft.txt"),
                    None,
                ),
                (
                    "grok-acp",
                    include_str!("../../../agent/tests/fixtures/grok-stop/cancelled.txt"),
                    None,
                ),
            ] {
                std::fs::write(&drawn, screen).unwrap();
                std::fs::remove_file(&output).unwrap();
                let pane = format!(
                    "cat {}; stty raw -echo; exec cat > {}",
                    crate::ssh::quote(drawn.to_str().unwrap()),
                    crate::ssh::quote(output.to_str().unwrap())
                );
                tmux(&["respawn-pane", "-k", "-t", "work", &pane]);
                eventually("the pane is ready for input", || {
                    output.exists().then_some(())
                })
                .await;
                let source = json!({"agent":agent,"path":"/owned/transcript","view":"conversation","inlineImages":false});
                let held = serde_json::to_value(
                    call(json!({"kind":"bind","source":source,"destination":snapshot["destination"]}))
                        .await
                        .unwrap(),
                )
                .unwrap();
                let stop = call(json!({"kind":"input","receipt":held["receipt"],"source":source,"operation":1,"input":{"kind":"request_stop"}})).await;
                assert_eq!(stop.is_ok(), key.is_some(), "{agent}: {screen}");
                match key {
                    Some(key) => captured(&output, &[key]).await,
                    None => assert!(std::fs::read(&output).unwrap().is_empty()),
                }
                call(json!({"kind":"release","receipt":held["receipt"]}))
                    .await
                    .unwrap();
            }
        }
        desktop::disconnect(&state, &id);
        assert!(call(json!({"kind":"snapshot"})).await.is_err());
        home.quiet(mux, &["-L", &server, "kill-server"]);
        home.quiet(mux, &["-L", &other, "kill-server"]);
    }

    #[tokio::test]
    #[ignore = "requires tmux on PATH; runs an isolated tmux server and a local PTY"]
    async fn real_local_attach_tmux_creates_a_missing_session_only_when_asked() {
        let home = Isolated::new();
        let state = home.state();
        let server = unique("lazysh-");
        let name = "made it";
        let (id, mut rx, _lease) = attach(
            &state,
            json!({"kind":"tmux","name":name,"tmuxServer":server,"createIfMissing":true}),
        )
        .await;
        until(&mut rx, "\u{1b}[?1049h").await;
        let sessions = || {
            text(home.command("tmux").args([
                "-L",
                &server,
                "list-sessions",
                "-F",
                "#{session_name}",
            ]))
        };
        assert_eq!(sessions(), name);
        // Without `createIfMissing` a missing session is refused before any terminal starts.
        let (channel, _events) = events();
        let refused = desktop::connect(
            &state,
            access_lease(),
            None,
            Some(entry(json!({"kind":"tmux","name":"absent","tmuxServer":server})).unwrap()),
            None,
            80,
            24,
            channel,
        )
        .await
        .err()
        .expect("a missing session must be refused");
        assert!(
            refused.starts_with("Cannot enter the selected multiplexer"),
            "{refused}"
        );
        assert_eq!(sessions(), name, "the missing session was created");
        desktop::disconnect(&state, &id);
        home.stop_tmux(&server);
    }

    /// The distribution is this device, reached through the argv shape `wsl.exe` takes.
    #[cfg(target_os = "linux")]
    #[tokio::test]
    #[ignore = "requires tmux on PATH; runs an isolated tmux server and a local PTY"]
    async fn real_a_wsl_tmux_terminal_jumps_and_identifies_its_server_inside_its_distribution() {
        let home = Isolated::new();
        let program = home.temp.path().join("wsl.exe");
        std::fs::write(
            &program,
            format!(
                "#!/bin/sh\n[ \"$1 $2 $3 $4 $5\" = '-d Ubuntu --cd ~ -e' ] || exit 2\nshift 5\nunset TMUX TMUX_PANE\nexport TMUX_TMPDIR='{}'\nexec \"$@\"\n",
                home.temp.path().join("tmux").display()
            ),
        )
        .unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
        let wsl = super::super::Wsl::with_root(program, "Ubuntu", "/".into());
        let server = unique("lazysh-wsl-");
        let tmux = |args: &[&str]| text(home.command("tmux").args(["-L", &server]).args(args));
        for name in ["al pha", "beta"] {
            tmux(&["new-session", "-d", "-x", "80", "-y", "24", "-s", name]);
        }
        let state = home.state();
        let lease = access_lease();
        let (channel, mut rx) = events();
        let id = desktop::attach_session(
            &state,
            lease.clone(),
            entry(json!({"kind":"tmux","name":"al pha","tmuxServer":server})).unwrap(),
            Some(wsl),
            80,
            24,
            channel,
        )
        .await
        .unwrap()
        .session_id;
        desktop::adopt(&state, &id, &lease).unwrap();
        until(&mut rx, "\u{1b}[?1049h").await;
        let (_directory, app) = app_state();
        super::jump_to_beta(&state, &id, &lease, &app, &tmux).await;

        // The identity read through `wsl.exe` is the one a hook beside that server records.
        let row = tmux(&["display-message", "-p", "#{pid}|#{socket_path}"]);
        let (pid, socket) = row.split_once('|').unwrap();
        let live = lazysh_common::tmux_server_instance::identify(
            pid.parse().unwrap(),
            std::path::Path::new(socket),
        )
        .unwrap();
        let report = |instance: &str| json!({"sessionId":"s","paneId":"%0","paneServer":"tmux:default","paneServerInstance":instance});
        let mut reports = json!({"sessions":[report(&live), report(&"0".repeat(64))]});
        crate::tmux_jump::chat::retain_attached_server(&mut reports, &id, &lease, &app, &state)
            .await
            .unwrap();
        assert_eq!(reports["sessions"], json!([report(&live)]));
        desktop::disconnect(&state, &id);
        home.stop_tmux(&server);
    }

    #[tokio::test]
    #[ignore = "requires pinned rmux on PATH; runs an isolated rmux daemon and local PTY"]
    async fn real_local_rmux_creates_and_reattaches_a_literal_session() {
        let home = Isolated::new();
        let state = home.state();
        let server = unique("lazysh-");
        struct Stop<'a>(&'a Isolated, &'a str);
        impl Drop for Stop<'_> {
            fn drop(&mut self) {
                self.0.quiet("rmux", &["-L", self.1, "kill-server"]);
            }
        }
        let _stop = Stop(&home, &server);
        let name = "owned name;";
        let (id, mut rx, _) = attach(
            &state,
            json!({"kind":"rmux","name":name,"tmuxServer":server,"createIfMissing":true}),
        )
        .await;
        until(&mut rx, "\u{1b}[?1049h").await;
        assert_eq!(
            text(home.command("rmux").args([
                "-L",
                &server,
                "list-sessions",
                "-F",
                "#{session_name}"
            ])),
            name
        );
        desktop::disconnect(&state, &id);
        let (id, mut rx, _) = attach(
            &state,
            json!({"kind":"rmux","name":name,"tmuxServer":server}),
        )
        .await;
        until(&mut rx, "\u{1b}[?1049h").await;
        desktop::disconnect(&state, &id);
    }

    #[tokio::test]
    #[ignore = "requires herdr on PATH; runs an isolated Herdr session on a local PTY"]
    async fn real_local_attach_herdr_streams_the_stock_client() {
        let home = Isolated::new();
        let state = home.state();
        let name = unique("lazysh-");
        // Stock Herdr starts a missing session; without `createIfMissing` it must already run.
        let (id, mut rx, lease) = attach(
            &state,
            json!({"kind":"herdr","name":name,"createIfMissing":true}),
        )
        .await;
        // The stock client switches to the alternate screen once it is attached.
        until(&mut rx, "\u{1b}[?1049h").await;
        let snapshot = eventually("the attached Herdr session never answered", || {
            let output = home
                .command("herdr")
                .args(["--session", &name, "api", "snapshot"])
                .output()
                .unwrap();
            output
                .status
                .success()
                .then(|| String::from_utf8(output.stdout).unwrap())
        })
        .await;
        assert!(snapshot.contains("session_snapshot"), "{snapshot}");
        // Stock Herdr has no guard: the attach is ordinary and offers no guarded input.
        let (_directory, app) = app_state();
        let status = guard(&app, &state, &id, &lease, json!({"kind":"status"})).await;
        assert_eq!(status.unwrap()["available"], false);
        desktop::disconnect(&state, &id);
        home.quiet("herdr", &["--session", &name, "server", "stop"]);
    }

    /// A `herdr` that admits the guard, opens its display with the private first frame and
    /// then shows `PUBLIC_SCREEN`; the claim names `owner_boot` as the connection's boot.
    /// It logs each invocation's arguments, with `--guarded-attach` for an attach.
    fn guarded_herdr_script(owner_boot: &str) -> String {
        let (boot, ticket, ownership) = ("ab".repeat(32), "cd".repeat(32), "ef".repeat(32));
        format!(
            r#"#!/bin/sh
printf '%s\n' "$*" >> "$HOME/invocations"
case "$*" in
  --version) echo 'herdr 1';;
  *"api guarded"*)
    body=$(cat)
    case "$body" in
      *lazysh.guard.prepare*)
        at=$(printf '%s' "$body" | sed 's/.*"preparation":\([0-9]*\).*/\1/')
        source=$(printf '%s' "$body" | sed 's/.*"source":"\([0-9a-f]*\)".*/\1/')
        printf '{{"id":"guard","result":{{"type":"guard_prepared","guard":{{"boot":"{boot}","receipt":"{ownership}","preparation":%s,"source":"%s","target":{{"workspace":"w1","tab":"w1:t1","pane":"w1:p1","terminal":"term1","runtime_generation":1,"viewport":{{"x":0,"y":0,"width":80,"height":24}}}}}}}}}}' "$at" "$source";;
      *lazysh.guard.release*)
        echo release >> "$HOME/releases"
        printf '{{"id":"guard","result":{{"type":"ok"}}}}';;
      *cancel_preparation*)
        printf '{{"id":"guard","error":{{"code":"guard_invalid","message":"guard_invalid"}}}}' >&2; exit 1;;
      *lazysh.guard.claim*)
        printf '{{"id":"guard","result":{{"type":"guard_claimed","owner":{{"boot":"{owner_boot}","ownership":"{ownership}","last_preparation":0}}}}}}';;
    esac;;
  *--guarded-attach*)
    body='{{"boot":"{boot}","ticket":"{ticket}"}}'
    printf '\036LAZYSH-GUARD-1:%08x:%s\037PUBLIC_SCREEN\n' "${{#body}}" "$body"
    exec sleep 30;;
  *" focus "*|*" close "*) ;;
  *) printf 'ORDINARY_SCREEN\n'; exec sleep 30;;
esac
"#
        )
    }
    /// Connects a local Herdr terminal to a `herdr` that runs `script`.
    async fn attach_scripted(
        script: &str,
    ) -> (
        Isolated,
        LocalState,
        Result<String, String>,
        tokio::sync::mpsc::UnboundedReceiver<serde_json::Value>,
        crate::app_lock::AccessLease,
    ) {
        let home = Isolated::new();
        let path = home.temp.path().join("herdr-script");
        std::fs::write(&path, script).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        let home = home.with_herdr(&path);
        let state = home.state();
        let lease = access_lease();
        let (channel, rx) = events();
        let connected = desktop::connect(
            &state,
            lease.clone(),
            None,
            Some(entry(json!({"kind":"herdr","name":"scripted","createIfMissing":true})).unwrap()),
            None,
            80,
            24,
            channel,
        )
        .await
        .map(|connected| connected.session_id);
        (home, state, connected, rx, lease)
    }
    fn invocations(home: &Isolated) -> Vec<String> {
        std::fs::read_to_string(home.temp.path().join("invocations"))
            .unwrap_or_default()
            .lines()
            .map(str::to_owned)
            .collect()
    }

    #[tokio::test]
    async fn a_guarded_local_herdr_keeps_its_first_frame_off_the_terminal_and_binds_the_guard() {
        let (home, state, connected, mut rx, lease) =
            attach_scripted(&guarded_herdr_script(&"ab".repeat(32))).await;
        let id = connected.unwrap();
        desktop::adopt(&state, &id, &lease).unwrap();
        let shown = until(&mut rx, "PUBLIC_SCREEN").await;
        for private in ["LAZYSH-GUARD-1", &"ab".repeat(32), &"cd".repeat(32)] {
            assert!(!shown.contains(private), "the terminal showed {private}");
        }
        let (_directory, app) = app_state();
        let status = guard(&app, &state, &id, &lease, json!({"kind":"status"})).await;
        assert_eq!(status.unwrap()["available"], true);
        // The version check, the guard probe, the attach and the claim; never an ordinary attach.
        let ran = invocations(&home);
        assert_eq!(
            ran.iter()
                .filter(|line| line.contains("api guarded"))
                .count(),
            2,
            "{ran:?}"
        );
        assert_eq!(
            ran.iter()
                .filter(|line| !line.contains("api guarded"))
                .collect::<Vec<_>>(),
            ["--version", "--session scripted --guarded-attach"]
        );
        guard_ends_with_the_terminal(&app, &state, &id, &lease).await;
    }

    #[tokio::test]
    async fn a_local_focus_or_close_retires_the_guarded_herdr_turn() {
        use crate::herdr::{herdr_action, HerdrAction};
        use tauri::Manager;
        let (home, state, connected, mut rx, lease) =
            attach_scripted(&guarded_herdr_script(&"ab".repeat(32))).await;
        let id = connected.unwrap();
        desktop::adopt(&state, &id, &lease).unwrap();
        until(&mut rx, "PUBLIC_SCREEN").await;
        let (_directory, app_state) = app_state();
        let app = tauri::test::mock_app();
        app.manage(app_state);
        app.manage(state);
        let (app_state, state) = (app.state::<AppState>(), app.state::<LocalState>());
        let guard = |action| guard(&app_state, &state, &id, &lease, action);
        let context = source("A");
        for action in [
            HerdrAction::FocusWorkspace {
                target: "w1".into(),
            },
            HerdrAction::CloseTab {
                target: "w1:t1".into(),
            },
        ] {
            let bound = bound_turn(&app_state, &state, &id, &lease, &context).await;
            crate::host::tests::local::ok(herdr_action(
                app.state(),
                app.state(),
                id.clone(),
                "scripted".into(),
                action,
                lease.clone(),
            ))
            .await;
            let sent = guard(
                json!({"kind":"input","receipt":bound["receipt"],"source":context,"operation":1,
                "input":{"kind":"send","text":"late"}}),
            )
            .await;
            assert_eq!(sent.unwrap_err(), "herdr_chat_stale");
        }
        // The host was told to drop both turns.
        let releases = std::fs::read_to_string(home.temp.path().join("releases")).unwrap();
        assert_eq!(releases.lines().count(), 2);
        desktop::disconnect(&state, &id);
    }

    #[tokio::test]
    async fn a_guard_claim_the_host_does_not_confirm_closes_the_terminal_without_an_ordinary_attach(
    ) {
        // The claim answers for a different boot than the ticket named.
        let (home, _state, connected, mut rx, _lease) =
            attach_scripted(&guarded_herdr_script(&"12".repeat(32))).await;
        assert!(connected.is_err(), "the unconfirmed guard attached anyway");
        loop {
            let event = rx.recv().await.unwrap();
            if event["type"] == "closed" {
                break;
            }
        }
        let ran = invocations(&home);
        assert!(
            ran.iter().all(|line| line != "--session scripted"),
            "fell back to an ordinary attach: {ran:?}"
        );
    }

    #[tokio::test]
    async fn a_local_herdr_without_the_guard_stays_an_ordinary_attach() {
        // Stock Herdr rejects the unknown `api guarded` subcommand.
        let script = "#!/bin/sh\nprintf '%s\\n' \"$*\" >> \"$HOME/invocations\"\ncase \"$*\" in\n  --version) echo 'herdr 1'; exit 0;;\n  *\"api guarded\"*) cat >/dev/null; echo 'unknown subcommand' >&2; exit 2;;\nesac\nprintf 'ORDINARY_SCREEN\\n'; exec sleep 30\n";
        let (home, state, connected, mut rx, lease) = attach_scripted(script).await;
        let id = connected.unwrap();
        desktop::adopt(&state, &id, &lease).unwrap();
        until(&mut rx, "ORDINARY_SCREEN").await;
        let (_directory, app) = app_state();
        let status = guard(&app, &state, &id, &lease, json!({"kind":"status"})).await;
        assert_eq!(status.unwrap()["available"], false);
        assert!(invocations(&home)
            .iter()
            .any(|line| line == "--session scripted"));
        desktop::disconnect(&state, &id);
    }

    fn source(selector: &str) -> serde_json::Value {
        json!({"agent":"hermes","path":"/owned/{literal}<transcript>","view":"records","inlineImages":false,"transcriptSessionId":selector})
    }
    async fn captured(path: &std::path::Path, expected: &[u8]) {
        eventually("the guarded input never reached the pane", || {
            let bytes = std::fs::read(path).unwrap_or_default();
            assert!(
                bytes.len() <= expected.len(),
                "extra or repeated input reached the pane"
            );
            (bytes == expected).then_some(())
        })
        .await;
    }

    #[tokio::test]
    #[ignore = "requires LAZYSH_TEST_HERDR built from the guarded source; runs an isolated Herdr server and a local PTY"]
    async fn guarded_herdr_input_on_a_local_pty_reaches_only_the_confirmed_pane() {
        let binary =
            std::path::PathBuf::from(std::env::var("LAZYSH_TEST_HERDR").expect("guarded Herdr"));
        let home = Isolated::new().with_herdr(&binary);
        std::fs::write(
            home.temp.path().join("config.toml"),
            "onboarding = false\n[terminal]\ndefault_shell = '/bin/sh'\nshell_mode = 'non_login'\n[update]\nversion_check = false\nmanifest_check = false\n",
        )
        .unwrap();
        let state = home.state();
        // A Unix socket path holds at most 107 bytes, and these live in the home directory.
        let name = unique("g")[..9].to_owned();
        let herdr = |args: &[&str]| {
            let mut command = home.command("herdr");
            command.args(["--session", &name]).args(args);
            command
        };
        // An owned server with one workspace that the terminal then attaches to.
        // Stops the owned server and its panes when the test ends, including by a failed assertion.
        struct Server(std::process::Child, Command);
        impl Drop for Server {
            fn drop(&mut self) {
                let _ = self.1.output();
                let _ = self.0.kill();
                let _ = self.0.wait();
            }
        }
        let _server = Server(
            herdr(&["server"])
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn()
                .unwrap(),
            herdr(&["server", "stop"]),
        );
        eventually("the owned Herdr server never answered", || {
            herdr(&["api", "snapshot"])
                .output()
                .unwrap()
                .status
                .success()
                .then_some(())
        })
        .await;
        let directory = home.temp.path().to_str().unwrap();
        text(&mut herdr(&[
            "workspace",
            "create",
            "--label",
            "GUARD_LOCAL",
            "--cwd",
            directory,
        ]));
        let (id, mut rx, lease) = attach(
            &state,
            // The server runs already, so this is the existing-only attach of a listed session.
            json!({"kind":"herdr","name":name,"createIfMissing":false}),
        )
        .await;
        let shown = until(&mut rx, "GUARD_LOCAL").await;
        // The private first frame never reaches the terminal.
        assert!(!shown.contains("LAZYSH-GUARD-1"), "{shown}");
        let (_directory, app) = app_state();
        let guard = |action| guard(&app, &state, &id, &lease, action);
        assert_eq!(
            guard(json!({"kind":"status"})).await.unwrap()["available"],
            true
        );
        let context = source("A{literal}<selector>");
        let inspected = guard(json!({"kind":"prepare","source":context}))
            .await
            .unwrap();
        let pane = inspected["destination"]["pane"].as_str().unwrap();
        // The pane runs a process that records the bytes it receives.
        let bytes = home.temp.path().join("input-bytes");
        let pid = home.temp.path().join("input-pid");
        let quote = |path: &std::path::Path| crate::ssh::quote(path.to_str().unwrap());
        let script = format!(
            "stty raw -echo; echo $$ > {}; exec cat > {}",
            quote(&pid),
            quote(&bytes)
        );
        let command = format!("sh -c {}", crate::ssh::quote(&script));
        text(&mut herdr(&["pane", "run", pane, &command]));
        eventually("the pane process never started", || {
            pid.exists().then_some(())
        })
        .await;
        let bound = bound_turn(&app, &state, &id, &lease, &context).await;
        assert_eq!(
            bound["destination"]["pane"],
            inspected["destination"]["pane"]
        );
        let text_in = "literal{safe}<text>\nsecond\t";
        guard(
            json!({"kind":"input","receipt":bound["receipt"],"source":context,"operation":1,
            "input":{"kind":"send","text":text_in}}),
        )
        .await
        .unwrap();
        let mut expected = format!("{text_in}\r").into_bytes();
        captured(&bytes, &expected).await;
        let input = |receipt: &serde_json::Value, operation: u32, input: serde_json::Value| {
            guard(
                json!({"kind":"input","receipt":receipt,"source":context,"operation":operation,"input":input}),
            )
        };
        // A dialog answer has no guard input and never reaches the pane.
        assert!(input(&bound["receipt"], 2, json!({"kind":"cycle_mode"}))
            .await
            .is_err());
        input(&bound["receipt"], 2, json!({"kind":"request_stop"}))
            .await
            .unwrap();
        expected.push(0x1b);
        captured(&bytes, &expected).await;
        // A spent operation number is refused, and that refusal retires the receipt.
        assert!(input(&bound["receipt"], 2, json!({"kind":"request_stop"}))
            .await
            .is_err());
        assert!(input(&bound["receipt"], 3, json!({"kind":"request_stop"}))
            .await
            .is_err());
        captured(&bytes, &expected).await;
        // A released receipt delivers nothing either.
        let fresh = bound_turn(&app, &state, &id, &lease, &context).await;
        guard(json!({"kind":"release","receipt":fresh["receipt"]}))
            .await
            .unwrap();
        assert!(input(&fresh["receipt"], 1, json!({"kind":"request_stop"}))
            .await
            .is_err());
        captured(&bytes, &expected).await;
        guard_ends_with_the_terminal(&app, &state, &id, &lease).await;
    }

    #[tokio::test]
    #[ignore = "requires zellij on PATH; runs an isolated temporary session on a local PTY"]
    async fn real_local_attach_zellij_creates_a_session_with_a_literal_name() {
        let home = Isolated::new();
        let state = home.state();
        let name = format!("{} it's \"q\"", unique("z"));
        let (id, mut rx, _lease) = attach(
            &state,
            json!({"kind":"zellij","name":name,"createIfMissing":true}),
        )
        .await;
        until(&mut rx, "\u{1b}[?1049h").await;
        eventually(
            "the attached Zellij session was not listed under its literal name",
            || {
                let names = text(home.command("zellij").args([
                    "list-sessions",
                    "--no-formatting",
                    "--short",
                ]));
                names.lines().any(|line| line == name).then_some(())
            },
        )
        .await;
        desktop::disconnect(&state, &id);
        home.quiet("zellij", &["delete-session", "--force", &name]);
    }
}

/// The connect-time preflight and the PTY start against stand-in tools on a private PATH, so the
/// refusals and the argument lists are observed without a real tmux, Herdr or Zellij.
#[cfg(unix)]
mod stand_ins {
    use super::{
        super::{
            desktop,
            tests::{access_lease, events, until},
            LocalState,
        },
        *,
    };
    use std::{os::unix::fs::PermissionsExt, path::Path};

    const REFUSED: &str = "Cannot enter the selected multiplexer";
    // The flags `session` and `broken` sit beside the tool directory.
    const TMUX: &str = r#"T="$(dirname "$0")/.."
case "$*" in
  -V) [ -e "$T/broken" ] && exit 1; echo 'tmux 3.4';;
  *has-session*) [ -e "$T/session" ];;
  *) printf 'STAND_IN %s\n' "$*"; exec sleep 30;;
esac"#;
    const LISTS_ALPHA_AND_BETA: &str = r#"case "$*" in
  --version|-V) echo "tool 1";;
  "list-sessions --no-formatting") printf 'alpha [Created 1s ago]\nbeta [Created 2s ago]\ngone [Created 1h ago] (EXITED - attach to resurrect)\n';;
  *"api guarded"*) cat >/dev/null; exit 2;;
  "session list --json") echo '{"sessions":[{"name":"alpha","running":true},{"name":"gone","running":false}]}';;
  *) printf 'STAND_IN %s\n' "$*"; exec sleep 30;;
esac"#;

    fn install(directory: &Path, tool: &str, body: &str) {
        std::fs::create_dir_all(directory).unwrap();
        let path = directory.join(tool);
        // Every call is logged beside the tool, so a test can see what was and was not run.
        std::fs::write(
            &path,
            format!("#!/bin/sh\necho \"$*\" >> \"$0.log\"\n{body}\n"),
        )
        .unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    struct Tools {
        temp: tempfile::TempDir,
    }
    impl Tools {
        fn new(tools: &[(&str, &str)]) -> Self {
            let temp = tempfile::tempdir().unwrap();
            for (tool, body) in tools {
                install(&temp.path().join("bin"), tool, body);
            }
            Self { temp }
        }
        fn bin(&self) -> std::path::PathBuf {
            self.temp.path().join("bin")
        }
        /// The tools alone for a PATH, or with the system's `sleep` after them.
        fn state(&self, system: bool) -> LocalState {
            let path = if system {
                format!("{}:/usr/bin:/bin", self.bin().display())
            } else {
                self.bin().display().to_string()
            };
            let state = LocalState::default();
            state.set_test_env(vec![("PATH".into(), path)]);
            state
        }
        fn calls(&self, tool: &str) -> String {
            std::fs::read_to_string(self.bin().join(format!("{tool}.log"))).unwrap_or_default()
        }
        fn flag(&self, name: &str, on: bool) {
            let path = self.temp.path().join(name);
            if on {
                std::fs::write(path, "").unwrap();
            } else {
                let _ = std::fs::remove_file(path);
            }
        }
    }
    async fn connect(
        state: &LocalState,
        value: serde_json::Value,
    ) -> (
        Result<String, String>,
        tokio::sync::mpsc::UnboundedReceiver<serde_json::Value>,
    ) {
        let (channel, rx) = events();
        let connected = desktop::connect(
            state,
            access_lease(),
            None,
            Some(entry(value).unwrap()),
            None,
            80,
            24,
            channel,
        )
        .await;
        (connected.map(|connected| connected.session_id), rx)
    }

    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn a_local_rmux_attach_refuses_an_unsupported_contract_and_missing_session() {
        let script = r#"T="$(dirname "$0")/.."
case "$*" in
  "capabilities --json") if [ -e "$T/broken" ]; then echo '{}'; else echo '{"version":"0.10.0","binary_contract_version":1,"wire_version":8,"public_contract":["control-mode"],"control_mode":{"entrypoint":"rmux -C"}}'; fi;;
  *has-session*) exit 1;;
  *) printf 'STAND_IN %s\n' "$*"; exec sleep 30;;
esac"#;
        let tools = Tools::new(&[("rmux", script)]);
        let state = tools.state(true);
        tools.flag("broken", true);
        let (bad, _) = connect(
            &state,
            json!({"kind":"rmux","name":"work","createIfMissing":true}),
        )
        .await;
        assert!(bad.unwrap_err().starts_with(REFUSED));
        assert_eq!(tools.calls("rmux"), "capabilities --json\n");
        tools.flag("broken", false);
        let (missing, _) = connect(&state, json!({"kind":"rmux","name":"work"})).await;
        assert!(missing.unwrap_err().contains("not running"));
        assert!(tools
            .calls("rmux")
            .contains("-u -N -L default has-session -t =work"));
        let (created, mut rx) = connect(
            &state,
            json!({"kind":"rmux","name":"work","createIfMissing":true}),
        )
        .await;
        let id = created.unwrap();
        until(&mut rx, "STAND_IN -u -L default new-session -A -s work").await;
        desktop::disconnect(&state, &id);
    }

    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn a_local_rmux_attach_starts_a_rmux_control_client_only_for_a_qualified_version() {
        let script = r#"T="$(dirname "$0")/.."
case "$*" in
  "capabilities --json") if [ -e "$T/v11" ]; then v='0.11.0'; w=9; else v='0.10.0'; w=8; fi
    echo "{\"version\":\"$v\",\"binary_contract_version\":1,\"wire_version\":$w,\"public_contract\":[\"control-mode\"],\"control_mode\":{\"entrypoint\":\"rmux -C\"}}";;
  *"-C attach-session"*) exit 1;;
  *) exec sleep 30;;
esac"#;
        // A tmux stand-in that would answer a control client records any call it gets.
        let tools = Tools::new(&[("rmux", script), ("tmux", "exit 1")]);
        let state = tools.state(true);
        let attach = json!({"kind":"rmux","name":"work","createIfMissing":true});
        let (old, _rx) = connect(&state, attach.clone()).await;
        desktop::disconnect(&state, &old.unwrap());
        assert!(!tools.calls("rmux").contains("-C attach-session"));
        tools.flag("v11", true);
        let (new, _rx) = connect(&state, attach).await;
        desktop::disconnect(&state, &new.unwrap());
        assert!(tools
            .calls("rmux")
            .contains("-u -L default -C attach-session -f no-output,ignore-size -t =work"));
        assert_eq!(tools.calls("tmux"), "");
    }

    #[tokio::test]
    async fn a_tmux_attach_needs_a_working_tool_and_an_existing_session_unless_it_creates_one() {
        let tools = Tools::new(&[("tmux", TMUX)]);
        let state = tools.state(true);
        let work = json!({"kind":"tmux","name":"work space"});
        // The session is missing: refused before any attach, after the version gate.
        let (refused, _rx) = connect(&state, work.clone()).await;
        assert!(refused.unwrap_err().starts_with(REFUSED));
        assert_eq!(
            tools.calls("tmux"),
            "-V\n-u -L default has-session -t =work space\n"
        );
        // The session exists: the PTY runs the attach as one literal argument list.
        tools.flag("session", true);
        let (connected, mut rx) = connect(&state, work.clone()).await;
        let id = connected.unwrap();
        until(
            &mut rx,
            "STAND_IN -u -L default attach-session -t =work space",
        )
        .await;
        desktop::disconnect(&state, &id);
        // A tool that fails its version check is refused even when the session exists.
        tools.flag("broken", true);
        let (refused, _rx) = connect(&state, work).await;
        assert!(refused.unwrap_err().starts_with(REFUSED));
        // `createIfMissing` needs no session: tmux creates it, and no existence check runs.
        tools.flag("broken", false);
        tools.flag("session", false);
        let _ = std::fs::remove_file(tools.bin().join("tmux.log"));
        let (created, mut rx) = connect(
            &state,
            json!({"kind":"tmux","name":"fresh","createIfMissing":true}),
        )
        .await;
        let id = created.unwrap();
        until(&mut rx, "STAND_IN -u -L default new-session -A -s fresh").await;
        assert_eq!(tools.calls("tmux").lines().next(), Some("-V"));
        assert!(!tools.calls("tmux").contains("has-session"));
        desktop::disconnect(&state, &id);
    }

    #[tokio::test]
    async fn a_zellij_or_herdr_attach_needs_a_running_listed_session_unless_it_creates_one() {
        let tools = Tools::new(&[
            ("zellij", LISTS_ALPHA_AND_BETA),
            ("herdr", LISTS_ALPHA_AND_BETA),
        ]);
        let state = tools.state(true);
        for (kind, listed, attach) in [
            ("zellij", "beta", "STAND_IN attach beta"),
            ("herdr", "alpha", "STAND_IN --session alpha"),
        ] {
            let (refused, _rx) = connect(&state, json!({"kind":kind,"name":"gone"})).await;
            assert!(refused.unwrap_err().starts_with(REFUSED), "{kind}");
            let (connected, mut rx) = connect(&state, json!({"kind":kind,"name":listed})).await;
            let id = connected.unwrap();
            until(&mut rx, attach).await;
            desktop::disconnect(&state, &id);
            let (created, mut rx) = connect(
                &state,
                json!({"kind":kind,"name":"gone","createIfMissing":true}),
            )
            .await;
            let id = created.unwrap();
            until(&mut rx, "STAND_IN").await;
            desktop::disconnect(&state, &id);
        }
    }

    #[tokio::test]
    async fn a_missing_tool_is_refused_without_starting_a_terminal() {
        let tools = Tools::new(&[]);
        // Neither the tools nor the system's directories are on the PATH.
        let state = tools.state(false);
        std::fs::create_dir_all(tools.bin()).unwrap();
        for kind in ["tmux", "herdr", "zellij"] {
            let (refused, mut rx) = connect(&state, json!({"kind":kind,"name":"work"})).await;
            assert!(refused.unwrap_err().starts_with(REFUSED), "{kind}");
            // No terminal was started, so nothing was ever sent to it.
            assert!(rx.try_recv().is_err(), "{kind}");
        }
    }

    #[tokio::test]
    async fn herdr_attaches_from_the_user_install_after_the_path() {
        let temp = tempfile::tempdir().unwrap();
        // macOS TMPDIR is below the /var -> /private/var symlink, which the owner-checked
        // install admission rejects by design; use the canonical directory.
        let root = std::fs::canonicalize(temp.path()).unwrap();
        let (home, empty) = (root.join("home"), root.join("empty"));
        std::fs::create_dir(&empty).unwrap();
        install(
            &home.join(".local/bin"),
            "herdr",
            r#"printf 'INSTALLED %s\n' "$*"; read _"#,
        );
        let herdr = entry(json!({"kind":"herdr","name":"work_1"})).unwrap();
        let state = LocalState::default();
        let (channel, mut rx) = events();
        let command =
            desktop::attach_command(&herdr, Some(empty.clone().into()), Some(home.clone()))
                .unwrap();
        let id = desktop::start(&state, command, 80, 24, channel)
            .await
            .unwrap()
            .session_id;
        until(&mut rx, "INSTALLED --session work_1").await;
        desktop::disconnect(&state, &id);
    }
}

/// A WSL target attaches a multiplexer session inside its distribution. There is no WSL here: the
/// distribution is a fake `wsl.exe` that checks the argument shape and runs the command with a
/// stand-in tmux first on its PATH, so the real distribution's behavior stays unverified.
#[cfg(target_os = "linux")]
mod wsl {
    use super::{
        super::{
            desktop,
            tests::{access_lease, events, until},
            LocalState, Wsl,
        },
        *,
    };
    use std::os::unix::fs::PermissionsExt;

    fn script(path: &std::path::Path, text: &str) {
        std::fs::write(path, text).unwrap();
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
    }

    #[tokio::test]
    async fn a_wsl_target_lists_and_attaches_the_multiplexers_its_distribution_has() {
        let temp = tempfile::tempdir().unwrap();
        let root = std::fs::canonicalize(temp.path()).unwrap();
        let (bin, log) = (root.join("bin"), root.join("wsl.log"));
        std::fs::create_dir(&bin).unwrap();
        // Only `env` and the stand-in tmux exist in the distribution, so this device's herdr and zellij are not seen.
        std::os::unix::fs::symlink("/usr/bin/env", bin.join("env")).unwrap();
        script(
            &bin.join("tmux"),
            "#!/bin/sh\n[ \"$1\" = -V ] && { echo 'tmux 3.4'; exit 0; }\nfor a; do [ \"$a\" = attach-session ] && { printf 'ATTACHED %s\\n' \"$*\"; read _; exit 0; }; done\nexit 0\n",
        );
        let program = root.join("wsl.exe");
        script(
            &program,
            &format!(
                "#!/bin/sh\n{{ printf '%s\\n' \"$@\"; echo --; }} >> '{}'\n[ \"$1 $2 $3 $4 $5\" = '-d Ubuntu --cd ~ -e' ] || exit 2\nshift 5\nexport PATH='{}'\nexec \"$@\"\n",
                log.display(),
                bin.display()
            ),
        );
        let wsl = Wsl::with_root(program, "Ubuntu", "/".into());

        // The target offers exactly the multiplexers the distribution has, not those on this device's PATH.
        let tools = serde_json::to_value(wsl.tools().await).unwrap();
        assert_eq!(
            (&tools["tmux"], &tools["herdr"], &tools["zellij"]),
            (&true.into(), &false.into(), &false.into()),
            "{tools}"
        );
        let state = LocalState::default();
        let (_open, cancel) = tokio::sync::watch::channel(false);
        let host = crate::host::Host::device(&state, cancel, Some(wsl.clone()));
        let found = crate::multiplexer::local_discovery(
            &host,
            &access_lease(),
            &crate::tmux_server::TmuxServer::default(),
        )
        .await
        .unwrap();
        assert!(
            found.starts_with("tmux\t1\ttmux 3.4\nherdr\t0\nzellij\t0\nrmux\t0\n"),
            "{found}"
        );

        // `wsl.exe` runs the typed argv in the distribution; the session's host tools run there too.
        let lease = access_lease();
        let (channel, mut rx) = events();
        let connected = desktop::attach_session(
            &state,
            lease.clone(),
            entry(json!({"kind":"tmux","name":"work"})).unwrap(),
            Some(wsl),
            80,
            24,
            channel,
        )
        .await
        .unwrap();
        until(&mut rx, "ATTACHED -u -L default attach-session -t =work").await;
        desktop::adopt(&state, &connected.session_id, &lease).unwrap();
        let (_, bound) = crate::local::host_session(&state, &connected.session_id, &lease).unwrap();
        assert!(bound.is_some());
        let logged = std::fs::read_to_string(&log).unwrap();
        let (_, after) = logged
            .split_once("-d\nUbuntu\n--cd\n~\n-e\nenv\nTERM=xterm-256color\nLAZYSH_TMUX_CLIENT=")
            .unwrap_or_else(|| panic!("{logged}"));
        let (mark, command) = after.split_once('\n').unwrap();
        assert_eq!(mark.len(), 32, "{logged}");
        assert!(
            command.starts_with("tmux\n-u\n-L\ndefault\nattach-session\n-t\n=work\n"),
            "{logged}"
        );
        desktop::disconnect(&state, &connected.session_id);
    }
}
