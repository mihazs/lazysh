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
    execute(remote, host, request)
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
            failure: None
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
            "#{window_id}",
            "-t",
            "=work:",
            "-n",
            "make",
            "-c",
            "/srv/it's here",
            "--",
            "sh",
            "-c",
            SHELL_SCRIPT,
            "sh",
            &tmux_word(HOSTILE)
        ]
    );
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
