use super::*;
use crate::tmux_server::TmuxServer;
use futures_util::FutureExt;
use std::collections::VecDeque;

#[derive(Default)]
struct Scripted {
    replies: VecDeque<Result<Output>>,
    calls: Vec<Vec<String>>,
}
impl Scripted {
    fn replying(replies: impl IntoIterator<Item = (i32, &'static str)>) -> Self {
        Self {
            replies: replies
                .into_iter()
                .map(|(status, text)| {
                    Ok(Output {
                        status,
                        text: text.into(),
                    })
                })
                .collect(),
            calls: vec![],
        }
    }
}
impl Remote for Scripted {
    async fn run(&mut self, argv: &[String], _timeout: Duration) -> Result<Output> {
        self.calls.push(argv.to_vec());
        self.replies.pop_front().expect("unexpected remote step")
    }
}
fn request(command: &str) -> RunRequest {
    RunRequest {
        name: "make".into(),
        directory: "/srv/it's here".into(),
        command: command.into(),
        workspace: Some("w1".into()),
    }
}
fn run(host: &Host, remote: &mut Scripted, request: &RunRequest) -> Result<Outcome> {
    execute(remote, host, request, std::future::ready(None))
        .now_or_never()
        .expect("the scripted host completes synchronously")
}
fn words(call: &[String]) -> Vec<&str> {
    call.iter().map(String::as_str).collect()
}

const HOSTILE: &str = "echo 'a' \"b\" ; $(touch nope) `id` \\n | cat;";

#[test]
fn tmux_creates_a_background_window_whose_first_process_runs_the_command_as_one_literal() {
    let host = Host::Tmux("work", TmuxServer::default());
    let mut remote = Scripted::replying([(0, "@4\n")]);
    let outcome = run(&host, &mut remote, &request(HOSTILE)).unwrap();
    assert_eq!(
        outcome,
        Outcome {
            tab: Some("@4".into()),
            ..Outcome::default()
        }
    );
    assert_eq!(remote.calls.len(), 1, "nothing is typed into any pane");
    let create = words(&remote.calls[0]);
    let at = create
        .iter()
        .position(|word| *word == "new-window")
        .unwrap();
    assert_eq!(
        &create[at..],
        [
            "new-window",
            "-d",
            "-P",
            "-F",
            IDENTITY,
            "-t",
            "=work:",
            "-n",
            "make",
            "-c",
            "/srv/it's here",
            "--",
            "sh",
            "-c",
            create[at + 14],
            "sh",
            &tmux_word(HOSTILE)
        ]
    );
    assert!(create[at + 14]
        .strip_prefix(": lazysh-")
        .and_then(|script| script.strip_suffix(&format!(" ; {SHELL_SCRIPT}")))
        .is_some_and(|id| uuid::Uuid::parse_str(id).is_ok()));
}

#[test]
fn a_tmux_launch_produces_a_receipt_for_its_exact_root_pane() {
    let host = Host::Tmux("work", TmuxServer::default());
    let mut remote = Scripted::replying([(0, "$1|@4|%6|20|30|40\n")]);
    let outcome = run(&host, &mut remote, &request("make")).unwrap();
    assert_eq!(outcome.tab.as_deref(), Some("@4"));
    let token = outcome.output_target.unwrap().token().to_owned();
    assert!(remote.calls[0].iter().any(|word| word.contains(&token)));
}

#[test]
fn tmux_output_reads_only_the_original_pane_and_refuses_a_replacement() {
    let target = Target::from_launch(
        &TmuxServer::default(),
        "lazysh-receipt".into(),
        "$1|@4|%6|20|30|40",
    )
    .unwrap();
    let original = "$1|@4|%6|20|30|40|sh -c script lazysh-receipt 'make | cat'";
    let replaced = "$1|@4|%6|20|30|41|sh -c script lazysh-receipt make";
    let mut stable = Scripted::replying([(0, original), (0, "owned output\n"), (0, original)]);
    let output = target.read(&mut stable).now_or_never().unwrap().unwrap();
    assert_eq!(
        serde_json::to_value(output).unwrap(),
        serde_json::json!({"text":"owned output\n","truncated":false})
    );
    assert_eq!(stable.calls[1].last().unwrap(), "%6");
    assert!(stable.calls[1].contains(&"capture-pane".into()));
    let mut stale = Scripted::replying([(0, replaced)]);
    assert!(target.read(&mut stale).now_or_never().unwrap().is_err());
    assert_eq!(stale.calls.len(), 1);
    let mut retired = Scripted::replying([(0, original), (0, "foreign output"), (0, replaced)]);
    assert!(target.read(&mut retired).now_or_never().unwrap().is_err());
}

#[test]
fn tmux_keeps_a_trailing_semicolon_literal() {
    let host = Host::Tmux("work", TmuxServer::default());
    let mut remote = Scripted::replying([(0, "@4\n")]);
    run(&host, &mut remote, &request("make;")).unwrap();
    assert_eq!(remote.calls[0].last().unwrap(), "make\\;");
}

#[test]
fn herdr_creates_a_background_tab_then_runs_the_command_in_its_root_pane() {
    let host = Host::Herdr("main");
    let created = r#"{"id":"cli:tab:create","result":{"type":"tab_created","tab":{"tab_id":"w1:t5"},"root_pane":{"pane_id":"w1:p8"}}}"#;
    let mut remote = Scripted::replying([(0, created), (0, "{}")]);
    let outcome = run(&host, &mut remote, &request(HOSTILE)).unwrap();
    assert_eq!(outcome.tab.as_deref(), Some("w1:t5"));
    assert_eq!(
        remote.calls[0],
        [
            "herdr",
            "--session",
            "main",
            "tab",
            "create",
            "--no-focus",
            "--workspace",
            "w1",
            "--label",
            "make",
            "--cwd",
            "/srv/it's here"
        ]
    );
    assert_eq!(
        remote.calls[1],
        [
            "herdr",
            "--session",
            "main",
            "pane",
            "run",
            "w1:p8",
            HOSTILE
        ]
    );
}

#[test]
fn zellij_starts_the_tab_with_the_command_as_a_positional_argument() {
    let host = Host::Zellij("dev");
    let mut remote = Scripted::replying([(0, "7\n")]);
    let outcome = run(&host, &mut remote, &request(HOSTILE)).unwrap();
    assert_eq!(outcome.tab.as_deref(), Some("7"));
    assert_eq!(remote.calls.len(), 1);
    let argv = &remote.calls[0];
    assert_eq!(
        &argv[..6],
        [
            "zellij",
            "--session=dev",
            "action",
            "new-tab",
            "--name=make",
            "--cwd=/srv/it's here"
        ]
    );
    // The fixed script never contains the typed text; the command is `$1`.
    assert_eq!(&argv[6..10], ["--", "sh", "-c", SHELL_SCRIPT]);
    assert_eq!(argv[10..], ["sh", HOSTILE]);
}

#[test]
fn refuses_unusable_input_before_anything_runs() {
    let tmux = Host::Tmux("work", TmuxServer::default());
    let long = "x".repeat(COMMAND_LIMIT + 1);
    for command in [
        "",
        "   ",
        "a\nb",
        "a\rb",
        "a\0b",
        "a\tb",
        "-rf",
        long.as_str(),
    ] {
        let mut remote = Scripted::default();
        assert!(
            run(&tmux, &mut remote, &request(command)).is_err(),
            "{command:?}"
        );
        assert!(remote.calls.is_empty());
    }
    let mut relative = request("ls");
    relative.directory = "src".into();
    let mut parent = request("ls");
    parent.directory = "/srv/../etc".into();
    let mut nameless = request("ls");
    nameless.name = " ".into();
    let mut no_workspace = request("ls");
    no_workspace.workspace = None;
    for bad in [relative, parent, nameless] {
        assert!(run(&tmux, &mut Scripted::default(), &bad).is_err());
    }
    assert!(run(
        &Host::Herdr("main"),
        &mut Scripted::default(),
        &no_workspace
    )
    .is_err());
    // A new terminal session has no tabs to create.
    let mut remote = Scripted::default();
    assert!(run(&Host::Terminal, &mut remote, &request("ls")).is_err());
    assert!(remote.calls.is_empty());
    // The limit itself is accepted.
    let mut remote = Scripted::replying([(0, "@1")]);
    assert!(run(&tmux, &mut remote, &request(&"x".repeat(COMMAND_LIMIT))).is_ok());
}

#[test]
fn a_failure_before_the_tab_exists_is_an_error_and_after_it_names_the_stage() {
    let host = Host::Tmux("work", TmuxServer::default());
    let mut remote = Scripted::replying([(1, "can't find session: work")]);
    let error = run(&host, &mut remote, &request("ls")).unwrap_err();
    assert!(error.message().contains("can't find session"));
    assert_eq!(remote.calls.len(), 1);
    let mut remote = Scripted::replying([(0, "no window here")]);
    assert!(run(&host, &mut remote, &request("ls")).is_err());

    let herdr = Host::Herdr("main");
    let created = r#"{"result":{"type":"tab_created","tab":{"tab_id":"w1:t5"},"root_pane":{"pane_id":"w1:p8"}}}"#;
    let mut remote = Scripted::replying([(0, created), (1, "pane gone")]);
    let outcome = run(&herdr, &mut remote, &request("ls")).unwrap();
    // The tab is kept and named, and the command's stage is the one that failed.
    assert_eq!(outcome.tab.as_deref(), Some("w1:t5"));
    let failure = outcome.failure.unwrap();
    assert_eq!(failure.stage, "run");
    assert!(failure.message.contains("pane gone"));
}

#[test]
fn focus_selects_only_the_tab_it_was_given() {
    let tmux = Host::Tmux("work", TmuxServer::default());
    let mut remote = Scripted::replying([(0, "")]);
    focus(&mut remote, &tmux, "@4")
        .now_or_never()
        .unwrap()
        .unwrap();
    assert_eq!(
        &remote.calls[0][remote.calls[0].len() - 3..],
        ["select-window", "-t", "@4"]
    );
    let mut remote = Scripted::replying([(0, "")]);
    let herdr = Host::Herdr("main");
    focus(&mut remote, &herdr, "w1:t5")
        .now_or_never()
        .unwrap()
        .unwrap();
    assert_eq!(
        remote.calls[0],
        ["herdr", "--session", "main", "tab", "focus", "w1:t5"]
    );
    for (host, tab) in [
        (&tmux, "@4;x"),
        (&tmux, "%1"),
        (&herdr, "w1:p1"),
        (&herdr, "--all"),
    ] {
        let mut remote = Scripted::default();
        assert!(focus(&mut remote, host, tab)
            .now_or_never()
            .unwrap()
            .is_err());
        assert!(remote.calls.is_empty());
    }
    let mut remote = Scripted::default();
    focus(&mut remote, &Host::Zellij("dev"), "7")
        .now_or_never()
        .unwrap()
        .unwrap();
    assert!(remote.calls.is_empty());
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires tmux on PATH"]
async fn real_tmux_output_stays_with_the_launched_pane_after_focus_changes() {
    use crate::host::tests::local::Isolated;

    struct PrivateTmux(Isolated);
    impl PrivateTmux {
        fn command(&self, argv: &[String]) -> Output {
            let result = self.0.command(&argv[0]).args(&argv[1..]).output().unwrap();
            Output {
                status: result.status.code().unwrap(),
                text: String::from_utf8_lossy(if result.status.success() {
                    &result.stdout
                } else {
                    &result.stderr
                })
                .into_owned(),
            }
        }
        fn tmux(&self, words: &[&str]) {
            let mut argv = TmuxServer::default().argv();
            argv.extend(args(words));
            let result = self.command(&argv);
            assert_eq!(result.status, 0, "{}", result.text);
        }
    }
    impl Remote for PrivateTmux {
        async fn run(&mut self, argv: &[String], _: Duration) -> Result<Output> {
            Ok(self.command(argv))
        }
    }
    impl Drop for PrivateTmux {
        fn drop(&mut self) {
            let mut argv = TmuxServer::default().argv();
            argv.push("kill-server".into());
            let _ = self.command(&argv);
        }
    }

    let mut remote = PrivateTmux(Isolated::new());
    remote.tmux(&[
        "-f",
        "/dev/null",
        "new-session",
        "-d",
        "-s",
        "work",
        "-n",
        "foreign",
        "sleep 30",
    ]);
    remote.tmux(&["set-option", "-g", "default-shell", "/bin/sh"]);
    remote.tmux(&["set-environment", "-g", "SHELL", "/bin/sh"]);
    let host = Host::Tmux("work", TmuxServer::default());
    let launch = RunRequest {
        directory: remote.0.path().to_str().unwrap().into(),
        ..request("printf 'owned quick output with shell name %s\\n' \"$0\"")
    };
    let outcome = execute(&mut remote, &host, &launch, std::future::ready(None))
        .await
        .unwrap();
    let tab = outcome.tab.unwrap();
    let Some(Launched::Tmux(target)) = outcome.output_target else {
        panic!("a tmux launch keeps its pane")
    };

    remote.tmux(&["select-window", "-t", &tab]);
    remote.tmux(&["select-window", "-t", "=work:foreign"]);
    let mut original = false;
    for _ in 0..25 {
        let output = target.read(&mut remote).await.unwrap();
        let output = serde_json::to_value(output).unwrap();
        if output["text"]
            .as_str()
            .unwrap()
            .contains("owned quick output with shell name sh")
        {
            original = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(40)).await;
    }
    assert!(original);
    remote.tmux(&["respawn-pane", "-k", "-t", &tab, "sleep 30"]);
    assert!(target.read(&mut remote).await.is_err());
}

/// A stand-in for the companion's pinned actor: ready, then one line per request.
async fn pinned(answers: Vec<&'static str>) -> Option<Actor> {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    let (near, far) = tokio::io::duplex(64 * 1024);
    tokio::spawn(async move {
        let (read, mut write) = tokio::io::split(far);
        let mut requests = BufReader::new(read).lines();
        write.write_all(b"{\"event\":\"ready\"}\n").await.unwrap();
        for answer in answers {
            requests.next_line().await.unwrap();
            write
                .write_all(format!("{answer}\n").as_bytes())
                .await
                .unwrap();
        }
        let _ = requests.next_line().await;
    });
    let lease = crate::app_lock::AccessState::disabled()
        .lease(None)
        .unwrap();
    let (cancel, closed) = tokio::sync::watch::channel(false);
    let actor = Actor::start(near, lease, closed).await.unwrap();
    std::mem::forget(cancel);
    Some(actor)
}
const LAUNCH: &str = r#"{"id":1,"outcome":"launch","launch":{"workspaceId":"w1","tabId":"w1:t2","paneId":"w1:p3","terminalId":"term"}}"#;

#[tokio::test]
async fn a_pinned_herdr_launch_runs_in_its_own_pane_and_reads_it_back_until_it_is_replaced() {
    let host = Host::Herdr("main");
    let mut remote = Scripted::replying([(0, "")]);
    let actor = pinned(vec![
        LAUNCH,
        r#"{"id":2,"outcome":"output","output":{"text":"done\n","truncated":false,"revision":1}}"#,
        r#"{"id":3,"outcome":"refused","reason":"occupant_changed"}"#,
    ]);
    let outcome = execute(&mut remote, &host, &request("make"), actor)
        .await
        .unwrap();
    assert_eq!(outcome.tab.as_deref(), Some("w1:t2"));
    assert_eq!(remote.calls.len(), 1, "no second tab is created");
    assert_eq!(
        words(&remote.calls[0])[3..],
        ["pane", "run", "w1:p3", "make"]
    );
    let launched = outcome.output_target.unwrap();
    let output = launched.read(&mut remote).await.unwrap();
    assert_eq!(
        serde_json::to_value(output).unwrap(),
        serde_json::json!({"text":"done\n","truncated":false})
    );
    assert!(launched.read(&mut remote).await.is_err());
}

#[tokio::test]
async fn a_companion_without_tab_creation_leaves_the_launch_as_it_was_without_output() {
    let host = Host::Herdr("main");
    let reply = r#"{"result":{"tab":{"tab_id":"w1:t2"},"root_pane":{"pane_id":"w1:p3"}}}"#;
    let mut remote = Scripted::replying([(0, reply), (0, "")]);
    let actor = pinned(vec![r#"{"event":"retired","reason":"malformed_request"}"#]);
    let outcome = execute(&mut remote, &host, &request("make"), actor)
        .await
        .unwrap();
    assert_eq!(outcome.tab.as_deref(), Some("w1:t2"));
    assert!(remote.calls[0].contains(&"create".into()));
    assert!(outcome.output_target.is_none());
}

#[tokio::test]
async fn an_unconfirmed_herdr_tab_is_never_created_a_second_time() {
    let host = Host::Herdr("main");
    let mut remote = Scripted::default();
    let actor = pinned(vec![r#"{"id":1,"outcome":"uncertain"}"#]);
    let error = execute(&mut remote, &host, &request("make"), actor)
        .await
        .unwrap_err();
    assert_eq!(error.kind(), "herdr_pane_input_uncertain");
    assert!(remote.calls.is_empty());
}
