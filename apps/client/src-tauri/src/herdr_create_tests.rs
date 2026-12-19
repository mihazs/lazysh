use super::*;
use crate::tmux_server::Binary;
use futures_util::FutureExt;
use std::collections::VecDeque;
#[cfg(unix)]
use std::path::PathBuf;
#[cfg(unix)]
use std::process::Command;

#[test]
fn windows_launch_preserves_typed_arguments_and_does_not_change_posix_validation() {
    let request: CreateRequest = serde_json::from_value(serde_json::json!({
        "target":{"type":"directory","label":"Work","directory":r"C:\My work & notes","create":true},
        "terminalId":"0123456789abcdef0123456789abcdef",
        "agent":{"kind":"codex","name":"codex-owned","args":["--model","owned model"],"prompt":"A & B\nsecond line"},
    })).unwrap();
    let launch = windows_terminal_launch(&request).unwrap();
    assert_eq!(launch.directory, r"C:\My work & notes");
    assert_eq!(launch.executable, "codex");
    assert_eq!(
        launch.args,
        ["--model", "owned model", "A & B\nsecond line"]
    );
    assert_eq!(launch.terminal_id, Some("0123456789abcdef0123456789abcdef"));
    assert!(launch.create && launch.has_shim_options);
    assert!(launch.worktree.is_none());
    assert!(terminal_words(&request).is_err());
}

#[test]
fn windows_launch_checks_drive_paths_and_preserves_git_worktree_words() {
    for path in [
        r"C:relative",
        r"\rooted",
        r"\\server\share\repo",
        r"\\?\C:\device",
        r"C:\repo\..\elsewhere",
        "C:/repo/./other",
        "C:/repo/file:stream",
    ] {
        assert!(windows_launch_path(path).is_err(), "{path:?}");
    }
    let request: CreateRequest = serde_json::from_value(serde_json::json!({
        "target":{"type":"worktree","repository":"D:/dev/Main repo","branch":"feature/branch","base":"main","path":r"D:\dev\worktrees\ship it"},
        "agent":{"kind":"claude","name":"claude-owned","prompt":"A retained prompt"}
    })).unwrap();
    let launch = windows_terminal_launch(&request).unwrap();
    assert_eq!(launch.directory, r"D:\dev\worktrees\ship it");
    assert_eq!(
        launch.worktree,
        Some([
            "D:/dev/Main repo",
            "feature/branch",
            r"D:\dev\worktrees\ship it",
            "main"
        ])
    );
    assert_eq!(launch.args, ["A retained prompt"]);
    assert!(!launch.create);
    assert!(launch.terminal_id.is_none());
    assert!(launch.has_shim_options);
}

#[test]
fn windows_repository_reads_drive_paths_and_crlf_from_git() {
    let mut remote = Scripted {
        replies: [
            (0, "C:/My repo\r\n".into()),
            (0, "main\r\n".into()),
            (
                0,
                "worktree C:/My repo\0branch refs/heads/main\0\0worktree C:/Other repo\0\0".into(),
            ),
        ]
        .into(),
        ..Default::default()
    };
    let result = now(repository_paths(&mut remote, r"C:\My repo\src", true)).unwrap();
    assert_eq!(result.root, "C:/My repo");
    assert_eq!(result.head, "main");
    assert_eq!(result.worktrees, ["C:/My repo", "C:/Other repo"]);
    assert_eq!(remote.calls[0][2], r"C:\My repo\src");
}

#[test]
fn windows_launch_checks_terminal_identity_and_marks_resume_as_a_shim_option() {
    let mut value = serde_json::json!({
        "target":{"type":"directory","label":"Work","directory":"C:/work"},
        "terminalId":"invalid",
        "agent":{"kind":"claude","name":"claude-owned","resume":"019aaaaa-0000-7000-8000-000000000000"}
    });
    let request = serde_json::from_value(value.clone()).unwrap();
    assert!(windows_terminal_launch(&request).is_err());
    value["terminalId"] = "0123456789abcdef0123456789abcdef".into();
    let request = serde_json::from_value(value).unwrap();
    let launch = windows_terminal_launch(&request).unwrap();
    assert_eq!(
        launch.args,
        ["--resume", "019aaaaa-0000-7000-8000-000000000000"]
    );
    assert!(launch.has_shim_options);
}

/// Runs each step exactly as the SSH exec channel would: the login shell gets
/// `-c <script>`.
#[cfg(unix)]
struct Local<F: Fn(&mut Command)> {
    login: Vec<String>,
    configure: F,
}
#[cfg(unix)]
fn sh<F: Fn(&mut Command)>(configure: F) -> Local<F> {
    Local {
        login: args(&["/bin/sh"]),
        configure,
    }
}
#[cfg(unix)]
impl<F: Fn(&mut Command)> Remote for Local<F> {
    async fn run(&mut self, argv: &[String], _timeout: Duration) -> Result<Output> {
        let mut command = Command::new(&self.login[0]);
        (self.configure)(&mut command);
        let output = command
            .args(&self.login[1..])
            .arg("-c")
            .arg(script("", argv))
            .output()?;
        assert!(
            output.status.success(),
            "wrapper must always exit 0 under {:?}: {}",
            self.login,
            String::from_utf8_lossy(&output.stderr)
        );
        parse_status(&String::from_utf8(output.stdout).unwrap())
    }
}
#[cfg(unix)]
fn on_path(name: &str) -> Option<PathBuf> {
    std::env::split_paths(&std::env::var_os("PATH")?)
        .map(|dir| dir.join(name))
        .find(|path| path.is_file())
}
/// `/bin/sh` plus every installed bash, zsh and fish, invoked as sshd invokes a
/// login shell (`<shell> -c <command>`), without user startup files. Fish is
/// skipped explicitly when absent, unless `LAZYSH_REQUIRE_FISH` is set (CI).
#[cfg(unix)]
pub(crate) fn login_shells() -> Vec<Vec<String>> {
    let mut shells = vec![args(&["/bin/sh"])];
    for (name, flags) in [
        ("bash", &["--norc"][..]),
        ("zsh", &["-f"]),
        ("fish", &["--no-config"]),
    ] {
        match on_path(name) {
            Some(path) => {
                let mut login = vec![path.to_string_lossy().into_owned()];
                login.extend(args(flags));
                shells.push(login);
            }
            None if name == "fish" && std::env::var_os("LAZYSH_REQUIRE_FISH").is_some() => {
                panic!("LAZYSH_REQUIRE_FISH is set but fish is not on PATH")
            }
            None => eprintln!("skipping the {name} login shell: not installed"),
        }
    }
    shells
}
/// Scripted replies; records every argv it receives.
#[derive(Default)]
struct Scripted {
    replies: VecDeque<(i32, String)>,
    calls: Vec<Vec<String>>,
}
impl Remote for Scripted {
    async fn run(&mut self, argv: &[String], _timeout: Duration) -> Result<Output> {
        self.calls.push(argv.to_vec());
        let (status, text) = self.replies.pop_front().expect("unexpected remote step");
        Ok(Output { status, text })
    }
}
fn now<T>(future: impl std::future::Future<Output = T>) -> T {
    future
        .now_or_never()
        .expect("test remote completes synchronously")
}
fn request(value: serde_json::Value) -> CreateRequest {
    serde_json::from_value(value).unwrap()
}
const CREATED: &str = r#"{"id":"cli:workspace:create","result":{"type":"workspace_created","workspace":{"workspace_id":"w7"},"tab":{"tab_id":"w7:t1"},"root_pane":{"pane_id":"w7:p1"}}}"#;
fn worktree_request(agent: serde_json::Value) -> CreateRequest {
    request(serde_json::json!({
        "target":{"type":"worktree","repository":"/srv/repo","branch":"feat/x","base":"main","path":"/srv/repo-worktrees/feat-x"},
        "agent":agent,
    }))
}

#[test]
fn plan_shows_exact_quoted_argv_for_hostile_literals() {
    let plan = herdr_workspace_plan(
        "s'$(x)".into(),
        request(serde_json::json!({
            "target":{"type":"directory","label":"a;$(touch nope)'","directory":"/srv/it's here"},
            "agent":{"kind":"claude","name":"claude-1a2b","prompt":"say 'hi' $(id)"},
        })),
    )
    .unwrap();
    let commands: Vec<_> = plan
        .steps
        .iter()
        .map(|s| (s.stage, s.command.as_str()))
        .collect();
    assert_eq!(
        commands,
        [
            ("agentCheck", "'command' '-v' '--' 'claude'"),
            ("workspace", "'herdr' '--session' 's'\\''$(x)' 'workspace' 'create' '--no-focus' '--label' 'a;$(touch nope)'\\''' '--cwd' '/srv/it'\\''s here'"),
            ("agent", "'herdr' '--session' 's'\\''$(x)' 'agent' 'start' 'claude-1a2b' '--kind' 'claude' '--pane' '<new-workspace-pane>' '--timeout' '60000' '--' 'say '\\''hi'\\'' $(id)'"),
        ]
    );
    assert_eq!(plan.steps[1].argv[7], "a;$(touch nope)'");
}

const TAB_CREATED: &str = r#"{"id":"cli:tab:create","result":{"type":"tab_created","tab":{"tab_id":"w2:t3","workspace_id":"w2"},"root_pane":{"pane_id":"w2:p9"}}}"#;
fn tab_request(workspace: &str) -> CreateRequest {
    request(serde_json::json!({
        "target":{"type":"directory","label":"api","directory":"/srv/api"},
        "placement":{"type":"tab","workspace":workspace},
        "agent":{"kind":"claude","name":"claude-1a2b","prompt":"go"},
    }))
}

#[test]
fn tab_placement_plans_a_tab_in_the_chosen_workspace_and_runs_the_agent_in_its_root_pane() {
    let plan = herdr_workspace_plan("s".into(), tab_request("w2")).unwrap();
    let stages: Vec<_> = plan.steps.iter().map(|s| s.stage).collect();
    assert_eq!(stages, ["agentCheck", "tab", "agent"]);
    assert_eq!(
        plan.steps[1].argv,
        args(&[
            "herdr",
            "--session",
            "s",
            "tab",
            "create",
            "--no-focus",
            "--workspace",
            "w2",
            "--label",
            "api",
            "--cwd",
            "/srv/api"
        ])
    );
    // The default placement is today's: a new workspace.
    let default = serde_json::json!({"target":{"type":"directory","label":"api","directory":"/srv/api"},"placement":{"type":"workspace"}});
    assert_eq!(
        herdr_workspace_plan("s".into(), request(default))
            .unwrap()
            .steps[0]
            .stage,
        "workspace"
    );

    let mut remote = Scripted {
        replies: [
            (0, String::new()),
            (0, TAB_CREATED.into()),
            (
                0,
                r#"{"result":{"type":"agent_started","agent":{"name":"claude-1a2b"}}}"#.into(),
            ),
        ]
        .into(),
        ..Default::default()
    };
    let outcome = now(execute(&mut remote, &Host::Herdr("s"), &tab_request("w2"))).unwrap();
    assert_eq!(remote.calls[2][9], "w2:p9");
    assert_eq!(outcome.workspace_id.as_deref(), Some("w2"));
    assert_eq!(outcome.tab_id.as_deref(), Some("w2:t3"));
    assert_eq!(outcome.pane_id.as_deref(), Some("w2:p9"));
    assert_eq!(outcome.agent.as_deref(), Some("claude-1a2b"));
    assert!(outcome.failure.is_none());
}

const NOT_READY: &str = r#"{"id":"cli:agent:start","error":{"code":"agent_not_ready","message":"agent claude-1a2b is blocked during startup and is not ready for prompts"}}"#;
fn agent_info(name: &str, kind: &str, pane: &str) -> String {
    serde_json::json!({"result":{"type":"agent_info","agent":{"name":name,"agent":kind,"pane_id":pane,"terminal_id":"w7:t4","agent_status":"blocked"}}}).to_string()
}
fn blank_claude() -> CreateRequest {
    request(serde_json::json!({
        "target":{"type":"directory","label":"api","directory":"/srv/api"},
        "agent":{"kind":"claude","name":"claude-1a2b"},
    }))
}
fn launch_waiting_at_startup(
    request: &CreateRequest,
    seen: Option<(i32, String)>,
    refusal: &str,
) -> (Outcome, Vec<Vec<String>>) {
    let mut remote = Scripted {
        replies: [(0, String::new()), (0, CREATED.into()), (1, refusal.into())]
            .into_iter()
            .chain(seen)
            .collect(),
        ..Default::default()
    };
    let outcome = now(execute(&mut remote, &Host::Herdr("s"), request)).unwrap();
    (outcome, remote.calls)
}

#[test]
fn a_blank_launch_waiting_at_a_startup_choice_is_the_agent_in_the_pane_it_made() {
    let seen = Some((0, agent_info("claude-1a2b", "claude", "w7:p1")));
    let (outcome, calls) = launch_waiting_at_startup(&blank_claude(), seen, NOT_READY);
    assert!(outcome.failure.is_none());
    assert_eq!(outcome.agent.as_deref(), Some("claude-1a2b"));
    assert_eq!(outcome.pane_id.as_deref(), Some("w7:p1"));
    assert_eq!(outcome.terminal_id.as_deref(), Some("w7:t4"));
    assert_eq!(
        calls[3],
        args(&["herdr", "--session", "s", "agent", "get", "claude-1a2b"])
    );
}

#[test]
fn a_startup_wait_is_acknowledged_only_for_the_blank_agent_the_launch_made() {
    let get = |name, kind, pane| Some((0, agent_info(name, kind, pane)));
    let prompted = request(serde_json::json!({
        "target":{"type":"directory","label":"api","directory":"/srv/api"},
        "agent":{"kind":"claude","name":"claude-1a2b","prompt":"go"},
    }));
    let with_arguments = request(serde_json::json!({
        "target":{"type":"directory","label":"api","directory":"/srv/api"},
        "agent":{"kind":"claude","name":"claude-1a2b","args":["--model","x"]},
    }));
    let opencode = request(serde_json::json!({
        "target":{"type":"directory","label":"api","directory":"/srv/api"},
        "agent":{"kind":"opencode","name":"claude-1a2b"},
    }));
    let cases = [
        // Not blank, or not an agent with a startup screen of its own: the launch keeps failing as before, with no second look.
        (
            prompted,
            get("claude-1a2b", "claude", "w7:p1"),
            NOT_READY,
            0,
        ),
        (
            with_arguments,
            get("claude-1a2b", "claude", "w7:p1"),
            NOT_READY,
            0,
        ),
        (
            opencode,
            get("claude-1a2b", "opencode", "w7:p1"),
            NOT_READY,
            0,
        ),
        // Another refusal is not a wait.
        (
            blank_claude(),
            get("claude-1a2b", "claude", "w7:p1"),
            r#"{"error":{"code":"agent_name_not_found","message":"gone"}}"#,
            0,
        ),
        // The look must find this agent, of this kind, in this pane.
        (
            blank_claude(),
            get("claude-9z", "claude", "w7:p1"),
            NOT_READY,
            1,
        ),
        (
            blank_claude(),
            get("claude-1a2b", "codex", "w7:p1"),
            NOT_READY,
            1,
        ),
        (
            blank_claude(),
            get("claude-1a2b", "claude", "w7:p2"),
            NOT_READY,
            1,
        ),
        (
            blank_claude(),
            Some((
                1,
                r#"{"error":{"code":"agent_not_found","message":"gone"}}"#.into(),
            )),
            NOT_READY,
            1,
        ),
        (blank_claude(), Some((0, "not json".into())), NOT_READY, 1),
    ];
    for (request, seen, refusal, looks) in cases {
        let looked = seen.clone();
        let (outcome, calls) = launch_waiting_at_startup(&request, seen, refusal);
        let failure = outcome
            .failure
            .unwrap_or_else(|| panic!("{request:?} {looked:?}"));
        assert_eq!(failure.stage, "agent");
        let code = if refusal == NOT_READY {
            "agent_not_ready"
        } else {
            "agent_name_not_found"
        };
        assert!(failure.message.starts_with(code), "{}", failure.message);
        assert_eq!(calls.len(), 3 + looks);
        assert_eq!((outcome.agent, outcome.terminal_id), (None, None));
        // The worktree and pane that exist are still reported.
        assert_eq!(outcome.pane_id.as_deref(), Some("w7:p1"));
    }
}

#[test]
fn a_started_agent_reports_the_terminal_it_runs_in() {
    let reply = r#"{"result":{"type":"agent_started","agent":{"name":"claude-1a2b","pane_id":"w7:p1","terminal_id":"w7:t4"}}}"#;
    for (reply, terminal) in [
        (reply.to_owned(), Some("w7:t4")),
        (reply.replace("w7:t4", "t4; rm -rf"), None),
        (reply.replace(r#","terminal_id":"w7:t4""#, ""), None),
    ] {
        let mut remote = Scripted {
            replies: [(0, String::new()), (0, CREATED.into()), (0, reply)].into(),
            ..Default::default()
        };
        let outcome = now(execute(&mut remote, &Host::Herdr("s"), &blank_claude())).unwrap();
        assert!(outcome.failure.is_none());
        assert_eq!(outcome.terminal_id.as_deref(), terminal);
    }
}

#[test]
fn tab_placement_rejects_bad_workspace_other_multiplexers_and_a_reply_for_another_workspace() {
    for bad in ["", "w2;rm", "w2:p1", "x2"] {
        assert!(
            herdr_workspace_plan("s".into(), tab_request(bad)).is_err(),
            "{bad}"
        );
    }
    for host in [Host::Tmux("w", TmuxServer::default()), Host::Zellij("w")] {
        assert!(plan_steps(&host, &tab_request("w2"), NEW_PANE).is_err());
    }
    // A tab reply that belongs to another workspace never feeds the agent step.
    let mut remote = Scripted {
        replies: [(0, String::new()), (0, TAB_CREATED.into())].into(),
        ..Default::default()
    };
    let error = now(execute(&mut remote, &Host::Herdr("s"), &tab_request("w3"))).unwrap_err();
    assert!(error.message().contains("Unrecognized Herdr tab reply"));
    assert_eq!(remote.calls.len(), 2);
}

#[test]
fn tab_placement_keeps_reporting_the_folder_when_the_tab_stage_fails() {
    let request = request(serde_json::json!({
        "target":{"type":"directory","label":"api","directory":"/srv/new","create":true},
        "placement":{"type":"tab","workspace":"w2"},
    }));
    let mut remote = Scripted {
        replies: [
            (0, String::new()),
            (
                1,
                r#"{"error":{"code":"workspace_not_found","message":"gone"}}"#.into(),
            ),
        ]
        .into(),
        ..Default::default()
    };
    let outcome = now(execute(&mut remote, &Host::Herdr("s"), &request)).unwrap();
    assert_eq!(outcome.folder.as_deref(), Some("/srv/new"));
    assert_eq!(outcome.workspace_id, None);
    assert_eq!(outcome.failure.unwrap().stage, "tab");
}

#[test]
fn rejects_hostile_or_invalid_branches_paths_and_agent_fields() {
    for name in [
        "",
        "-x",
        "--force",
        "HEAD",
        "@",
        "a..b",
        "a b",
        "a~1",
        "a^",
        "a:b",
        "a?",
        "a*",
        "a[",
        "a\\b",
        "a/",
        "/a",
        "a//b",
        ".a",
        "a/.b",
        "a.lock",
        "a/b.lock/c",
        "a@{1}",
        "a.",
        "a\nb",
        "a\tb",
        "a\u{7f}",
    ] {
        assert!(branch(name).is_err(), "accepted branch {name:?}");
    }
    for name in [
        "main",
        "feat/x",
        "fix/ssh-host_binding.2",
        "$(touch${IFS}x)",
        "a@b",
        "ü",
    ] {
        assert!(branch(name).is_ok(), "rejected branch {name:?}");
    }
    assert!(branch(&"a".repeat(201)).is_err());
    for path in [
        "", "relative", "./x", "/a/../b", "/a/./b", "/a\nb", "/a\\b", " ",
    ] {
        assert!(absolute_path(path).is_err(), "accepted path {path:?}");
    }
    for revision in ["-b", "--orphan", "a b", "", "x\n"] {
        assert!(base(revision).is_err(), "accepted base {revision:?}");
    }
    for agent in [
        serde_json::json!({"kind":"bash","name":"bash-1"}),
        serde_json::json!({"kind":"codex","name":"Codex"}),
        serde_json::json!({"kind":"codex","name":"codex 1"}),
        serde_json::json!({"kind":"codex","name":"x".repeat(33)}),
        serde_json::json!({"kind":"codex","name":"codex-1","prompt":"-p"}),
        serde_json::json!({"kind":"codex","name":"codex-1","prompt":"two\nlines"}),
        serde_json::json!({"kind":"codex","name":"codex-1","prompt":"back\\slash"}),
        serde_json::json!({"kind":"opencode","name":"opencode-1","prompt":"no argv prompt"}),
    ] {
        assert!(
            herdr_workspace_plan("default".into(), worktree_request(agent.clone())).is_err(),
            "accepted {agent}"
        );
    }
    assert!(serde_json::from_value::<CreateRequest>(serde_json::json!({
        "target":{"type":"directory","label":"x","directory":"/x","command":"rm -rf /"}
    }))
    .is_err());
}

#[cfg(unix)]
#[test]
fn wrapper_preserves_literal_argv_and_status_through_real_sh() {
    let hostile = "a'b $(touch nope) `id` \"q\" ; | &".to_owned();
    let dir = tempfile::tempdir().unwrap();
    let mut local = sh(|c: &mut Command| {
        c.current_dir(dir.path());
    });
    let out = now(local.run(
        &["printf".into(), "%s|".into(), hostile.clone()],
        Duration::ZERO,
    ))
    .unwrap();
    assert_eq!(
        (out.status, out.text.as_str()),
        (0, format!("{hostile}|").as_str())
    );
    let out = now(local.run(
        &["sh".into(), "-c".into(), "echo bad >&2; exit 3".into()],
        Duration::ZERO,
    ))
    .unwrap();
    assert_eq!((out.status, out.text.as_str()), (3, "bad\n"));
    assert!(!dir.path().join("nope").exists());
    assert!(parse_status("no marker").is_err());
}

#[cfg(unix)]
#[test]
fn every_step_runs_as_the_connections_herdr_under_each_login_shell() {
    use crate::herdr_backend::{
        sandbox::Sandbox,
        HerdrBackend::{Managed, System},
    };
    let step = |sandbox: &Sandbox, login: &[String], backend, prelude: &str| {
        let mut command = Command::new(&login[0]);
        sandbox.configure(&mut command);
        let argv = args(&["herdr", "--session", "it's", "workspace", "create"]);
        let output = command
            .args(&login[1..])
            .arg("-c")
            .arg(script(prelude, &argv))
            .output()
            .unwrap();
        assert!(output.status.success(), "{login:?} {backend:?}");
        parse_status(&String::from_utf8(output.stdout).unwrap()).unwrap()
    };
    for login in login_shells() {
        for (backend, name) in [(System, "system"), (Managed, "managed")] {
            let sandbox = Sandbox::new(true);
            let prelude = prelude(backend, true).unwrap();
            let out = step(&sandbox, &login, backend, &prelude);
            assert_eq!(
                (out.status, out.text),
                (0, format!("{name} --session it's workspace create\n")),
                "{login:?}"
            );
        }
        // The managed Herdr is missing: the step fails with a message and the system Herdr never runs.
        let sandbox = Sandbox::new(false);
        let out = step(&sandbox, &login, Managed, &prelude(Managed, true).unwrap());
        assert_eq!(out.status, 127, "{login:?}");
        assert!(out.text.contains("not installed"), "{login:?} {}", out.text);
        assert!(sandbox.invocations().is_empty(), "{login:?}");
    }
    assert_eq!(prelude(System, false).unwrap(), "");
    assert_eq!(
        prelude(Managed, false).unwrap_err().kind(),
        "herdr_managed_unsupported_host"
    );
}

/// Values a hostile host directory name, branch or prompt could carry. The
/// fish cases broke out of POSIX `'\''` quoting nested inside `sh -c '…'`.
#[cfg(unix)]
const HOSTILE: &[&str] = &[
    "a' ; touch INJECTED1 ; '",
    "a'; touch INJECTED3 #",
    "it's",
    "$(touch INJECTED4)",
    "`touch INJECTED5`",
    "\\'",
    "\\\\'\\",
    "back\\slash",
    "\"q\" $HOME ~ * ? [a] {b,c} (d) %self $status",
    "; | & < > ! #",
    "two\nlines",
    "",
];

#[cfg(unix)]
#[test]
fn login_shells_read_each_argv_word_literally() {
    for login in login_shells() {
        let home = tempfile::tempdir().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let mut local = Local {
            login: login.clone(),
            configure: |c: &mut Command| {
                c.current_dir(dir.path()).env("HOME", home.path());
            },
        };
        let mut argv = args(&["printf", "%s|"]);
        argv.extend(args(HOSTILE));
        let out = now(local.run(&argv, Duration::ZERO)).unwrap();
        let expected: String = HOSTILE.iter().map(|v| format!("{v}|")).collect();
        assert_eq!(
            (out.status, out.text.as_str()),
            (0, expected.as_str()),
            "{login:?}"
        );
        let created: Vec<_> = std::fs::read_dir(dir.path()).unwrap().collect();
        assert!(created.is_empty(), "{login:?} created {created:?}");
    }
}

/// The worktree step succeeded and the workspace step failed: report, never roll back.
fn kept_worktree_after_workspace_failure(remote: &mut impl Remote, message: &str) {
    let outcome = now(execute(
        remote,
        &Host::Herdr("default"),
        &worktree_request(serde_json::Value::Null),
    ))
    .unwrap();
    assert_eq!(
        outcome.worktree.as_deref(),
        Some("/srv/repo-worktrees/feat-x")
    );
    assert_eq!(
        outcome.failure,
        Some(Failure {
            stage: "workspace",
            message: message.into()
        })
    );
}

#[test]
fn reports_partial_success_without_rolling_back() {
    // First-step failure: nothing exists, so it is an error.
    let mut remote = Scripted {
        replies: [(
            128,
            "fatal: a branch named 'feat/x' already exists\n".into(),
        )]
        .into(),
        ..Default::default()
    };
    let error = now(execute(
        &mut remote,
        &Host::Herdr("default"),
        &worktree_request(serde_json::Value::Null),
    ))
    .unwrap_err();
    assert_eq!(
        serde_json::to_value(&error).unwrap()["message"],
        "fatal: a branch named 'feat/x' already exists"
    );
    assert_eq!(remote.calls.len(), 1);

    // Worktree kept when the workspace step fails.
    let mut remote = Scripted {
        replies: [
            (0, String::new()),
            (
                1,
                r#"{"error":{"code":"server_not_running","message":"no server"}}"#.into(),
            ),
        ]
        .into(),
        ..Default::default()
    };
    kept_worktree_after_workspace_failure(&mut remote, "server_not_running: no server");
    assert_eq!(
        remote.calls[0],
        args(&[
            "git",
            "-C",
            "/srv/repo",
            "worktree",
            "add",
            "-b",
            "feat/x",
            "--",
            "/srv/repo-worktrees/feat-x",
            "main"
        ])
    );

    // A missing agent binary fails first, before any worktree or workspace exists.
    let mut remote = Scripted {
        replies: [(1, String::new())].into(),
        ..Default::default()
    };
    let error = now(execute(
        &mut remote,
        &Host::Herdr("default"),
        &worktree_request(serde_json::json!({"kind":"codex","name":"codex-a1"})),
    ))
    .unwrap_err();
    assert_eq!(
        serde_json::to_value(&error).unwrap()["message"],
        "codex was not found on the host PATH (command -v)"
    );
    assert_eq!(remote.calls, [args(&["command", "-v", "--", "codex"])]);

    // A failing worktree step after a passing agent check still created nothing.
    let mut remote = Scripted {
        replies: [
            (0, "/usr/bin/codex\n".into()),
            (128, "fatal: invalid reference: main\n".into()),
        ]
        .into(),
        ..Default::default()
    };
    assert!(now(execute(
        &mut remote,
        &Host::Herdr("default"),
        &worktree_request(serde_json::json!({"kind":"codex","name":"codex-a1"})),
    ))
    .is_err());

    // The agent starts in the created root pane, and Herdr errors stay readable.
    let mut remote = Scripted {
        replies: [
            (0, "/usr/bin/codex\n".into()),
            (0, String::new()),
            (0, CREATED.into()),
            (
                1,
                format!(
                    "{{\"error\":{{\"code\":\"timeout\",\"message\":\"{}\"}}}}",
                    "x".repeat(5000)
                ),
            ),
        ]
        .into(),
        ..Default::default()
    };
    let outcome = now(execute(
        &mut remote,
        &Host::Herdr("default"),
        &worktree_request(serde_json::json!({"kind":"codex","name":"codex-a1","prompt":"go"})),
    ))
    .unwrap();
    assert_eq!(remote.calls[3][9], "w7:p1");
    assert_eq!(
        remote.calls[3][10..],
        args(&["--timeout", "60000", "--", "go"])
    );
    let failure = outcome.failure.unwrap();
    assert_eq!(failure.stage, "agent");
    assert!(
        failure.message.starts_with("timeout: xxx")
            && failure.message.chars().count() == MESSAGE_LIMIT + 1
    );
    assert_eq!(outcome.pane_id.as_deref(), Some("w7:p1"));

    // A transport loss after the worktree exists is a reported partial result.
    struct Lost(Scripted);
    impl Remote for Lost {
        async fn run(&mut self, argv: &[String], timeout: Duration) -> Result<Output> {
            if self.0.replies.is_empty() {
                return Err(SshError::new("disconnected", "Session closed"));
            }
            self.0.run(argv, timeout).await
        }
    }
    let mut remote = Lost(Scripted {
        replies: [(0, String::new())].into(),
        ..Default::default()
    });
    kept_worktree_after_workspace_failure(&mut remote, "Session closed");

    // A workspace reply with inconsistent identity is not trusted.
    let mut remote = Scripted {
        replies: [(0, CREATED.replace("w7:p1", "w8:p1"))].into(),
        ..Default::default()
    };
    let directory =
        request(serde_json::json!({"target":{"type":"directory","label":"x","directory":"/x"}}));
    assert!(now(execute(&mut remote, &Host::Herdr("default"), &directory)).is_err());
}

#[cfg(unix)]
#[test]
fn agent_detection_marks_only_executables_found_by_command_v_as_installed() {
    let dir = tempfile::tempdir().unwrap();
    std::os::unix::fs::symlink("/bin/sh", dir.path().join("sh")).unwrap();
    for name in ["codex", "cursor-agent"] {
        let path = dir.path().join(name);
        std::fs::write(&path, "#!/bin/sh\n").unwrap();
        std::fs::set_permissions(&path, std::os::unix::fs::PermissionsExt::from_mode(0o755))
            .unwrap();
    }
    std::fs::write(dir.path().join("claude"), "not executable").unwrap();
    for login in login_shells() {
        let mut local = Local {
            login: login.clone(),
            configure: |c: &mut Command| {
                c.env_clear()
                    .env("PATH", dir.path())
                    .env("HOME", dir.path());
            },
        };
        let kinds = now(agent_kinds(&mut local)).unwrap();
        let found: Vec<_> = kinds
            .iter()
            .filter(|k| k.installed)
            .map(|k| (k.kind, k.executable, k.prompt))
            .collect();
        assert_eq!(
            found,
            [("codex", "codex", true), ("cursor", "cursor-agent", false)],
            "{login:?}"
        );
        // Every supported agent is listed, so the launcher can show the missing ones as unavailable.
        assert_eq!(kinds.len(), AGENTS.len(), "{login:?}");
        assert!(kinds.iter().any(|k| k.kind == "claude" && !k.installed));
    }
}

/// Steps and reads on this device run through the real local host: argv stays literal,
/// the exit status is data, and the shell builtin `command` resolves as it does over SSH.
// Unix only: a Herdr create plan is POSIX (`/`-rooted paths without backslashes, `command -v`, quoting for sh), so a Windows
// local host never runs it.
#[cfg(unix)]
mod local {
    use super::*;
    use crate::host::tests::local::{lease, Isolated};
    use tauri::Manager;

    async fn step(host: &crate::host::Host, argv: &[&str]) -> Output {
        let access = lease();
        OnHost {
            host,
            access: &access,
        }
        .run(&args(argv), Duration::from_secs(20))
        .await
        .unwrap()
    }
    async fn resolved(
        home: &Isolated,
    ) -> (tauri::App<tauri::test::MockRuntime>, crate::host::Host) {
        let (app, id) = home.session().await;
        let host = crate::host::Host::resolve(&app.state(), &app.state(), &id, &lease())
            .await
            .unwrap();
        (app, host)
    }

    #[tokio::test]
    async fn steps_run_as_literal_argv_with_their_status_and_resolve_the_command_builtin() {
        let home = Isolated::new();
        let (_app, host) = resolved(&home).await;
        let literal = "a b 'c' \"d\" $(touch nope);#";
        let done = step(&host, &["printf", "%s", literal]).await;
        assert_eq!((done.status, done.text.as_str()), (0, literal));
        assert!(!home.path().join("nope").exists());
        let done = step(&host, &["sh", "-c", "echo out; echo err >&2; exit 3"]).await;
        assert_eq!(done.status, 3);
        assert!(done.text.contains("out") && done.text.contains("err"));
        let found = step(&host, &["command", "-v", "--", "sh"]).await;
        assert_eq!(found.status, 0);
        assert!(found.text.trim().ends_with("/sh"), "{}", found.text);
        let missing = step(&host, &["command", "-v", "--", "lazysh-no-such-tool-1660"]).await;
        assert_ne!(missing.status, 0);
        let access = lease();
        for kind in agent_kinds(&mut OnHost {
            host: &host,
            access: &access,
        })
        .await
        .unwrap()
        .into_iter()
        .filter(|kind| kind.installed)
        {
            assert_eq!(
                step(&host, &["command", "-v", "--", kind.executable])
                    .await
                    .status,
                0
            );
        }
    }

    #[tokio::test]
    async fn a_local_repository_reports_its_root_head_and_worktrees() {
        let home = Isolated::new();
        let (_app, host) = resolved(&home).await;
        let root = home.path().join("repo dir 'q'");
        let path = |p: &std::path::Path| p.to_str().unwrap().to_owned();
        let git = |dir: &std::path::Path, rest: &[&str]| {
            let output = home
                .command("git")
                .args([
                    "-C",
                    &path(dir),
                    "-c",
                    "user.name=t",
                    "-c",
                    "user.email=t@example.com",
                ])
                .args(rest)
                .output()
                .unwrap();
            assert!(output.status.success(), "{output:?}");
        };
        std::fs::create_dir(&root).unwrap();
        git(&root, &["init", "-q", "-b", "trunk"]);
        git(&root, &["commit", "-q", "--allow-empty", "-m", "first"]);
        let linked = home.path().join("linked");
        git(
            &root,
            &["worktree", "add", "-q", "-b", "feature", &path(&linked)],
        );
        let access = lease();
        let mut on = OnHost {
            host: &host,
            access: &access,
        };
        let found = repository(&mut on, &path(&linked)).await.unwrap();
        // Git reports the resolved paths, so compare with the canonical ones.
        let canonical = |p: &std::path::Path| path(&std::fs::canonicalize(p).unwrap());
        assert_eq!(found.root, canonical(&linked));
        assert_eq!((found.head.as_str(), found.detached), ("feature", false));
        assert_eq!(found.main, canonical(&root));
        assert_eq!(found.worktrees, [canonical(&root), canonical(&linked)]);
        let error = repository(&mut on, &path(home.path())).await.unwrap_err();
        assert_eq!(error.kind(), "not_a_repository");
    }
}

#[test]
fn bounded_keeps_host_text_but_strips_controls() {
    assert_eq!(bounded("  a\u{1b}[31mb\nc\r "), "a [31mb\nc");
}

fn entry(value: serde_json::Value) -> Entry {
    serde_json::from_value(value).unwrap()
}
/// A directory launch whose label, directory and prompt carry what tmux, Zellij
/// and the shell each treat specially.
fn hostile_launch() -> CreateRequest {
    request(serde_json::json!({
        "target":{"type":"directory","label":"a#{x};","directory":"/srv/it's #{y};"},
        "agent":{"kind":"claude","name":"claude-1a2b","prompt":"say 'hi'\n$(id);"},
    }))
}
fn plan_of(
    multiplexer: serde_json::Value,
    request: CreateRequest,
) -> Result<Vec<(&'static str, Vec<String>)>> {
    let plan = multiplexer_launch_plan(entry(multiplexer), request)?;
    Ok(plan.steps.into_iter().map(|s| (s.stage, s.argv)).collect())
}

#[test]
fn tmux_and_zellij_plans_run_the_agent_argv_with_every_hostile_literal_intact() {
    let tmux = plan_of(
        serde_json::json!({"kind":"tmux","name":"s 'q;","tmuxServer":"srv"}),
        hostile_launch(),
    )
    .unwrap();
    assert_eq!(
        tmux,
        [
            ("agentCheck", args(&["command", "-v", "--", "claude"])),
            ("folderCheck", args(&["test", "-d", "/srv/it's #{y};"])),
            (
                "window",
                args(&[
                    "tmux",
                    "-u",
                    "-L",
                    "srv",
                    "new-window",
                    "-P",
                    "-F",
                    "#{pane_id}",
                    "-t",
                    "=s 'q;:",
                    "-n",
                    "a##{x}\\;",
                    "-c",
                    "/srv/it's ##{y}\\;",
                    "--",
                    "claude",
                    "say 'hi'\n$(id)\\;",
                ])
            ),
        ]
    );
    let zellij = multiplexer_launch_plan(
        entry(serde_json::json!({"kind":"zellij","name":"s 'q;"})),
        hostile_launch(),
    )
    .unwrap();
    assert_eq!(
        zellij.steps[2].argv,
        args(&[
            "zellij",
            "--session=s 'q;",
            "run",
            "--cwd=/srv/it's #{y};",
            "--name=a#{x};",
            "--",
            "claude",
            "say 'hi'\n$(id);",
        ])
    );
    // The plan shows the argv exactly as it is sent.
    assert_eq!(
        zellij.steps[2].command,
        "'zellij' '--session=s '\\''q;' 'run' '--cwd=/srv/it'\\''s #{y};' '--name=a#{x};' '--' 'claude' 'say '\\''hi'\\''\n$(id);'"
    );
    // The default tmux server is named, never implied.
    let default = plan_of(
        serde_json::json!({"kind":"tmux","name":"w"}),
        hostile_launch(),
    )
    .unwrap();
    assert_eq!(default[2].1[..4], args(&["tmux", "-u", "-L", "default"]));
}

#[test]
fn an_rmux_plan_names_rmux_and_escapes_only_what_rmux_expands() {
    let rmux = plan_of(
        serde_json::json!({"kind":"rmux","name":"s 'q;","tmuxServer":"srv"}),
        hostile_launch(),
    )
    .unwrap();
    // rmux stores the window name as typed and reads the start directory as a literal
    // format (`#{l:...}`); a trailing `;` is escaped for both.
    assert_eq!(
        rmux,
        [
            ("agentCheck", args(&["command", "-v", "--", "claude"])),
            ("folderCheck", args(&["test", "-d", "/srv/it's #{y};"])),
            (
                "window",
                args(&[
                    "rmux",
                    "-u",
                    "-L",
                    "srv",
                    "new-window",
                    "-P",
                    "-F",
                    "#{pane_id}",
                    "-t",
                    "=s 'q;:",
                    "-n",
                    "a#{x}\\;",
                    "-c",
                    "#{l:/srv/it's ##{y#};}",
                    "--",
                    "claude",
                    "say 'hi'\n$(id)\\;",
                ])
            ),
        ]
    );
    let default = plan_of(
        serde_json::json!({"kind":"rmux","name":"w"}),
        hostile_launch(),
    )
    .unwrap();
    assert_eq!(default[2].1[..4], args(&["rmux", "-u", "-L", "default"]));
}

#[test]
fn a_worktree_launch_creates_the_worktree_before_the_window_or_pane() {
    for (multiplexer, stage) in [
        (serde_json::json!({"kind":"tmux","name":"w"}), "window"),
        (serde_json::json!({"kind":"rmux","name":"w"}), "window"),
        (serde_json::json!({"kind":"zellij","name":"w"}), "pane"),
    ] {
        let steps = plan_of(
            multiplexer,
            worktree_request(serde_json::json!({"kind":"codex","name":"codex-a1"})),
        )
        .unwrap();
        let stages: Vec<_> = steps.iter().map(|s| s.0).collect();
        assert_eq!(stages, ["agentCheck", "worktree", stage]);
        // The agent starts in the new worktree, labelled with its branch.
        assert!(steps[2]
            .1
            .iter()
            .any(|a| a.contains("/srv/repo-worktrees/feat-x")));
        assert!(steps[2].1.iter().any(|a| a.contains("feat/x")));
    }
}

#[test]
fn a_launch_needs_an_agent_an_existing_session_and_a_valid_prompt() {
    let bare =
        || request(serde_json::json!({"target":{"type":"directory","label":"x","directory":"/x"}}));
    for kind in ["tmux", "rmux", "zellij"] {
        let error = plan_of(serde_json::json!({"kind":kind,"name":"w"}), bare()).unwrap_err();
        assert_eq!(error.message(), "Choose an agent to start", "{kind}");
        let creating = plan_of(
            serde_json::json!({"kind":kind,"name":"w","createIfMissing":true}),
            hostile_launch(),
        )
        .unwrap_err();
        assert_eq!(
            creating.message(),
            "Start agents in an existing multiplexer session"
        );
        assert!(plan_of(
            serde_json::json!({"kind":kind,"name":"w"}),
            hostile_launch()
        )
        .is_ok());
    }
    assert!(plan_of(
        serde_json::json!({"kind":"zellij","name":"--x"}),
        hostile_launch()
    )
    .is_err());
    assert!(plan_of(
        serde_json::json!({"kind":"tmux","name":"w","tmuxServer":"a/b"}),
        hostile_launch()
    )
    .is_err());
    let prompted = |kind: &str, prompt: &str| {
        plan_of(
            serde_json::json!({"kind":"tmux","name":"w"}),
            request(serde_json::json!({
                "target":{"type":"directory","label":"x","directory":"/x"},
                "agent":{"kind":kind,"name":"agent-1","prompt":prompt},
            })),
        )
    };
    // Line breaks and tabs reach the agent verbatim; other controls, a backslash, an
    // option-like prompt and a CLI without an initial prompt are refused.
    assert!(prompted("codex", "one\n\ttwo").is_ok());
    for (kind, prompt) in [
        ("codex", "bell\u{7}"),
        ("codex", "back\\slash"),
        ("codex", "-p"),
        ("codex", &"x".repeat(2001)),
        ("opencode", "no argv prompt"),
    ] {
        assert!(
            prompted(kind, prompt).is_err(),
            "{kind} accepted {prompt:?}"
        );
    }
    // Herdr's `agent start` still takes one line.
    let multiline = request(serde_json::json!({
        "target":{"type":"directory","label":"x","directory":"/x"},
        "agent":{"kind":"codex","name":"agent-1","prompt":"two\nlines"},
    }));
    assert!(herdr_workspace_plan("default".into(), multiline).is_err());
}

/// A directory launch whose agent takes the person's own arguments, then a prompt.
fn argument_launch(arguments: serde_json::Value) -> CreateRequest {
    request(serde_json::json!({
        "target":{"type":"directory","label":"x","directory":"/x"},
        "agent":{"kind":"claude","name":"claude-1a2b","prompt":"go","args":arguments},
    }))
}

#[test]
fn agent_arguments_are_separate_argv_words_between_the_executable_and_the_prompt() {
    let words = [
        "--dangerously-skip-permissions",
        "--model",
        "two words",
        "it's $(id) #{x}",
        "tail;",
    ];
    let tmux = plan_of(
        serde_json::json!({"kind":"tmux","name":"w"}),
        argument_launch(serde_json::json!(words)),
    )
    .unwrap();
    // tmux parses a trailing semicolon again, so it is escaped like the prompt's.
    assert_eq!(
        tmux[2].1[14..],
        args(&[
            "--",
            "claude",
            "--dangerously-skip-permissions",
            "--model",
            "two words",
            "it's $(id) #{x}",
            "tail\\;",
            "go"
        ])
    );
    let zellij = plan_of(
        serde_json::json!({"kind":"zellij","name":"w"}),
        argument_launch(serde_json::json!(words)),
    )
    .unwrap();
    assert_eq!(
        zellij[2].1[5..],
        args(&[
            "--",
            "claude",
            "--dangerously-skip-permissions",
            "--model",
            "two words",
            "it's $(id) #{x}",
            "tail;",
            "go"
        ])
    );
    let herdr =
        herdr_workspace_plan("default".into(), argument_launch(serde_json::json!(words))).unwrap();
    let agent = &herdr.steps.last().unwrap();
    assert_eq!(agent.stage, "agent");
    assert_eq!(
        agent.argv[12..],
        args(&[
            "--",
            "--dangerously-skip-permissions",
            "--model",
            "two words",
            "it's $(id) #{x}",
            "tail;",
            "go"
        ])
    );
}

#[test]
fn a_launch_without_arguments_plans_the_same_steps_as_one_with_an_empty_list() {
    for multiplexer in [
        serde_json::json!({"kind":"tmux","name":"w"}),
        serde_json::json!({"kind":"zellij","name":"w"}),
    ] {
        assert_eq!(
            plan_of(multiplexer.clone(), argument_launch(serde_json::json!([]))).unwrap(),
            plan_of(
                multiplexer,
                request(serde_json::json!({
                    "target":{"type":"directory","label":"x","directory":"/x"},
                    "agent":{"kind":"claude","name":"claude-1a2b","prompt":"go"},
                }))
            )
            .unwrap()
        );
    }
}

#[test]
fn agent_arguments_are_bounded_and_refused_when_they_could_not_run_as_one_literal_word() {
    let many: Vec<String> = (0..33).map(|n| format!("--a{n}")).collect();
    let refused = [
        serde_json::json!(many),
        serde_json::json!(["x".repeat(513)]),
        serde_json::json!(["é".repeat(257)]),
        serde_json::json!(["a\nb"]),
        serde_json::json!(["bell\u{7}"]),
        serde_json::json!(["nul\u{0}"]),
        serde_json::json!(["back\\slash"]),
        serde_json::json!([""]),
        serde_json::json!(["  "]),
    ];
    for arguments in refused {
        for multiplexer in [
            serde_json::json!({"kind":"tmux","name":"w"}),
            serde_json::json!({"kind":"zellij","name":"w"}),
        ] {
            assert!(
                plan_of(multiplexer, argument_launch(arguments.clone())).is_err(),
                "{arguments}"
            );
        }
        assert!(
            herdr_workspace_plan("default".into(), argument_launch(arguments.clone())).is_err(),
            "{arguments}"
        );
    }
    // The limits themselves are allowed.
    let most: Vec<String> = (0..32).map(|_| "x".repeat(512)).collect();
    assert!(plan_of(
        serde_json::json!({"kind":"tmux","name":"w"}),
        argument_launch(serde_json::json!(most))
    )
    .is_ok());
}

const SESSION: &str = "019a1b2c-3d4e-4f60-8a9b-0c1d2e3f4a5b";
fn resumed(kind: &str, extra: serde_json::Value) -> CreateRequest {
    let mut agent = serde_json::json!({"kind":kind,"name":format!("{kind}-1a2b"),"resume":SESSION});
    agent
        .as_object_mut()
        .unwrap()
        .extend(extra.as_object().unwrap().clone());
    request(serde_json::json!({
        "target":{"type":"directory","label":"app","directory":"/srv/app"},
        "agent":agent,
    }))
}

#[test]
fn a_resume_launch_runs_the_agents_own_resume_command_in_the_new_pane() {
    let none = serde_json::json!({});
    for (kind, words) in [
        ("claude", ["--resume", SESSION]),
        ("codex", ["resume", SESSION]),
    ] {
        for multiplexer in [
            serde_json::json!({"kind":"tmux","name":"w"}),
            serde_json::json!({"kind":"zellij","name":"w"}),
        ] {
            let steps = plan_of(multiplexer.clone(), resumed(kind, none.clone())).unwrap();
            let launch = &steps.last().unwrap().1;
            let tail = launch.len() - 3;
            assert_eq!(launch[tail..], [kind, words[0], words[1]], "{multiplexer}");
            assert_eq!(
                steps[0],
                ("agentCheck", args(&["command", "-v", "--", kind]))
            );
        }
        let mut child = resumed(kind, none.clone());
        let identity = "0123456789abcdef0123456789abcdef";
        child.terminal_id = Some(identity.into());
        let terminal = posix_terminal_plan(child).unwrap();
        let launch = &terminal.steps.last().unwrap().argv;
        assert_eq!(
            launch[launch.len() - 4..],
            [
                format!("LAZYSH_TERMINAL={identity}"),
                kind.to_owned(),
                words[0].to_owned(),
                words[1].to_owned()
            ]
        );
        // Herdr's `agent start` hands everything after `--` to the agent.
        let herdr = herdr_workspace_plan("default".into(), resumed(kind, none.clone())).unwrap();
        let start = &herdr.steps.last().unwrap().argv;
        assert_eq!(start[start.len() - 3..], ["--", words[0], words[1]]);
    }
}

#[test]
fn a_resume_launch_refuses_what_the_agent_cannot_continue_before_anything_is_created() {
    let refused =
        |request| plan_of(serde_json::json!({"kind":"tmux","name":"w"}), request).unwrap_err();
    assert_eq!(
        refused(resumed("claude", serde_json::json!({"prompt":"hi"}))).message(),
        "A resumed session takes no initial prompt"
    );
    assert_eq!(
        refused(resumed("opencode", serde_json::json!({}))).message(),
        "This agent cannot resume an earlier session"
    );
    // An option-like, short, long or odd ID never reaches the agent's argv.
    for id in [
        "-abcdefgh",
        "--resume",
        "abc",
        &"a".repeat(65),
        "abcd efgh",
        "abcdefg\n",
        "abcd;efgh",
    ] {
        let request = resumed("codex", serde_json::json!({"resume":id}));
        assert_eq!(
            refused(request).message(),
            "Enter the ID of an earlier session",
            "{id:?}"
        );
    }
    assert!(herdr_workspace_plan(
        "default".into(),
        resumed("claude", serde_json::json!({"resume":"-x-x-x-x-x"}))
    )
    .is_err());
}

/// A directory launch with `create` set or not, for the folder-step tests.
fn folder_launch(create: bool) -> CreateRequest {
    request(serde_json::json!({
        "target":{"type":"directory","label":"x","directory":"/srv/new 'dir","create":create},
        "agent":{"kind":"codex","name":"codex-a1"},
    }))
}

#[test]
fn a_new_folder_is_created_and_an_existing_one_is_checked_before_anything_starts() {
    let stages = |multiplexer: &serde_json::Value, create| {
        let plan = plan_of(multiplexer.clone(), folder_launch(create)).unwrap();
        plan.iter().map(|(stage, _)| *stage).collect::<Vec<_>>()
    };
    for (kind, last) in [("tmux", "window"), ("zellij", "pane")] {
        let multiplexer = serde_json::json!({"kind":kind,"name":"w"});
        // mkdir -p replaces the check: a folder that is about to be created needs none.
        assert_eq!(
            stages(&multiplexer, true),
            ["agentCheck", "folder", last],
            "{kind}"
        );
        assert_eq!(
            stages(&multiplexer, false),
            ["agentCheck", "folderCheck", last],
            "{kind}"
        );
        let plan = plan_of(multiplexer, folder_launch(true)).unwrap();
        assert_eq!(plan[1].1, args(&["mkdir", "-p", "--", "/srv/new 'dir"]));
    }
    // Herdr's plan keeps its shape unless a folder is created, and a worktree creates its own path.
    let herdr = |create| -> Vec<&'static str> {
        herdr_workspace_plan("default".into(), folder_launch(create))
            .unwrap()
            .steps
            .iter()
            .map(|s| s.stage)
            .collect()
    };
    assert_eq!(herdr(false), ["agentCheck", "workspace", "agent"]);
    assert_eq!(herdr(true), ["agentCheck", "folder", "workspace", "agent"]);
    let worktree = plan_of(
        serde_json::json!({"kind":"tmux","name":"w"}),
        worktree_request(serde_json::json!({"kind":"codex","name":"codex-a1"})),
    )
    .unwrap();
    assert_eq!(
        worktree.iter().map(|s| s.0).collect::<Vec<_>>(),
        ["agentCheck", "worktree", "window"]
    );
    // A relative or traversing path is refused whether it is created or not.
    for directory in ["relative", "/srv/../etc", "/srv/./x"] {
        let bad = request(serde_json::json!({
            "target":{"type":"directory","label":"x","directory":directory,"create":true},
            "agent":{"kind":"codex","name":"codex-a1"},
        }));
        assert!(
            plan_of(serde_json::json!({"kind":"tmux","name":"w"}), bad).is_err(),
            "{directory}"
        );
    }
}

#[test]
fn a_missing_existing_folder_stops_a_launch_and_a_created_folder_is_kept_when_the_pane_fails() {
    for host in [Host::Tmux("w", TmuxServer::default()), Host::Zellij("w")] {
        // `test -d` fails: nothing was created, and tmux would otherwise start in another directory.
        let mut remote = Scripted {
            replies: [(0, "/usr/bin/codex\n".into()), (1, String::new())].into(),
            ..Default::default()
        };
        let error = now(execute(&mut remote, &host, &folder_launch(false))).unwrap_err();
        assert_eq!(error.message(), "/srv/new 'dir is not a folder on the host");
        assert_eq!(remote.calls.len(), 2);
        // The folder was created and the window or pane failed: reported with what exists.
        let mut remote = Scripted {
            replies: [
                (0, "/usr/bin/codex\n".into()),
                (0, String::new()),
                (1, "no space left\n".into()),
            ]
            .into(),
            ..Default::default()
        };
        let outcome = now(execute(&mut remote, &host, &folder_launch(true))).unwrap();
        assert_eq!(outcome.folder.as_deref(), Some("/srv/new 'dir"));
        assert_eq!(outcome.pane_id, None);
        assert_eq!(
            outcome.failure.map(|f| (f.stage, f.message)),
            Some((
                if matches!(host, Host::Tmux(..)) {
                    "window"
                } else {
                    "pane"
                },
                "no space left".to_owned()
            ))
        );
    }
}

#[test]
fn a_launch_binds_to_the_named_tmux_server_and_session() {
    let named = entry(serde_json::json!({"kind":"tmux","name":"w","tmuxServer":"srv"}));
    assert!(matches!(
        Host::of(&named, None).unwrap(),
        Host::Tmux("w", ref server) if server.argv()[3] == "srv"
    ));
    let rmux = entry(serde_json::json!({"kind":"rmux","name":"w","tmuxServer":"srv"}));
    assert!(matches!(
        Host::of(&rmux, None).unwrap(),
        Host::Tmux("w", ref server)
            if server.binary() == Binary::Rmux && server.argv() == ["rmux", "-u", "-L", "srv"]
    ));
    let herdr = entry(serde_json::json!({"kind":"herdr","name":"w"}));
    assert!(matches!(Host::of(&herdr, None).unwrap(), Host::Herdr("w")));
    assert!(Host::of(
        &entry(serde_json::json!({"kind":"herdr","name":"../x"})),
        None
    )
    .is_err());
}

#[test]
fn a_missing_agent_refuses_a_tmux_or_zellij_launch_before_anything_is_created() {
    for host in [Host::Tmux("w", TmuxServer::default()), Host::Zellij("w")] {
        let mut remote = Scripted {
            replies: [(1, String::new())].into(),
            ..Default::default()
        };
        let error = now(execute(
            &mut remote,
            &host,
            &worktree_request(serde_json::json!({"kind":"codex","name":"codex-a1"})),
        ))
        .unwrap_err();
        assert_eq!(
            error.message(),
            "codex was not found on the host PATH (command -v)"
        );
        // No worktree, window or pane step ran.
        assert_eq!(remote.calls, [args(&["command", "-v", "--", "codex"])]);
    }
}

#[test]
fn a_launch_reports_the_new_pane_and_keeps_what_it_created_when_the_pane_fails() {
    // The agent check and the worktree pass; the window or pane step prints `reply`.
    let after_worktree = |reply: &str| Scripted {
        replies: [
            (0, "/usr/bin/codex\n".into()),
            (0, String::new()),
            (0, reply.into()),
        ]
        .into(),
        ..Default::default()
    };
    let agent = || serde_json::json!({"kind":"codex","name":"codex-a1","prompt":"go"});
    for (host, reply, pane) in [
        (
            Host::Tmux("w", TmuxServer::default()),
            "warning\n%12\n",
            "%12",
        ),
        (Host::Zellij("w"), "terminal_3\n", "terminal_3"),
    ] {
        let mut remote = after_worktree(reply);
        let outcome = now(execute(&mut remote, &host, &worktree_request(agent()))).unwrap();
        assert_eq!(outcome.failure, None);
        assert_eq!(
            (
                outcome.worktree.as_deref(),
                outcome.pane_id.as_deref(),
                outcome.agent.as_deref()
            ),
            (
                Some("/srv/repo-worktrees/feat-x"),
                Some(pane),
                Some("codex-a1")
            )
        );
        assert_eq!(
            remote.calls[2][remote.calls[2].len() - 2..],
            args(&["codex", "go"])
        );
    }
    // An unreadable reply is a failure of the pane stage after the worktree, never trusted.
    for reply in ["", "%", "%1x", "12", "terminal_1", "%99999999999999999999"] {
        let mut remote = after_worktree(reply);
        let outcome = now(execute(
            &mut remote,
            &Host::Tmux("w", TmuxServer::default()),
            &worktree_request(agent()),
        ))
        .unwrap();
        assert_eq!(
            outcome.failure.map(|f| f.stage),
            Some("window"),
            "{reply:?}"
        );
        assert_eq!(
            outcome.worktree.as_deref(),
            Some("/srv/repo-worktrees/feat-x")
        );
        assert_eq!(outcome.pane_id, None);
    }
    // With nothing created yet, a tmux or Zellij error is the call's error.
    let directory = || {
        request(serde_json::json!({
            "target":{"type":"directory","label":"x","directory":"/x"},
            "agent":{"kind":"codex","name":"codex-a1"},
        }))
    };
    for host in [Host::Tmux("w", TmuxServer::default()), Host::Zellij("w")] {
        let mut remote = Scripted {
            replies: [
                (0, "/usr/bin/codex\n".into()),
                (0, String::new()),
                (1, "can't find session: w\n".into()),
            ]
            .into(),
            ..Default::default()
        };
        let error = now(execute(&mut remote, &host, &directory())).unwrap_err();
        assert_eq!(error.message(), "can't find session: w");
    }
}

fn terminal_plan(request: CreateRequest) -> Result<Vec<(&'static str, Vec<String>)>> {
    let plan = posix_terminal_plan(request)?;
    Ok(plan.steps.into_iter().map(|s| (s.stage, s.argv)).collect())
}

#[test]
fn a_terminal_plan_ends_with_one_sh_whose_arguments_are_the_folder_and_the_agent_argv() {
    let plan = terminal_plan(hostile_launch()).unwrap();
    assert_eq!(
        plan,
        [
            ("agentCheck", args(&["command", "-v", "--", "claude"])),
            ("folderCheck", args(&["test", "-d", "/srv/it's #{y};"])),
            (
                "terminal",
                args(&[
                    "sh",
                    "-c",
                    TERMINAL_WRAPPER,
                    "sh",
                    "/srv/it's #{y};",
                    "claude",
                    "say 'hi'\n$(id);",
                ])
            ),
        ]
    );
    // The review shows the argv exactly as the host's login shell will read it.
    let shown = posix_terminal_plan(hostile_launch()).unwrap().steps;
    assert_eq!(
        shown[2].command,
        "'sh' '-c' 'cd \"$1\" && shift && exec \"$@\"' 'sh' '/srv/it'\\''s #{y};' 'claude' 'say '\\''hi'\\''\n$(id);'"
    );
    // A new folder or a worktree is prepared before the terminal, as for a multiplexer.
    let stages =
        |plan: Vec<(&'static str, Vec<String>)>| plan.iter().map(|s| s.0).collect::<Vec<_>>();
    assert_eq!(
        stages(terminal_plan(folder_launch(true)).unwrap()),
        ["agentCheck", "folder", "terminal"]
    );
    let worktree = worktree_request(serde_json::json!({"kind":"codex","name":"codex-a1"}));
    assert_eq!(
        stages(terminal_plan(worktree).unwrap()),
        ["agentCheck", "worktree", "terminal"]
    );
}

const TERMINAL_ID: &str = "0123456789abcdef0123456789abcdef";
fn identified(id: &str) -> CreateRequest {
    request(serde_json::json!({
        "target":{"type":"directory","label":"x","directory":"/srv/x"},
        "agent":{"kind":"claude","name":"claude-1a2b"},
        "terminalId":id,
    }))
}

#[test]
fn a_terminal_launch_exports_its_identifier_to_the_agent_and_no_other_launch_accepts_one() {
    let plan = terminal_plan(identified(TERMINAL_ID)).unwrap();
    assert_eq!(
        plan.last().unwrap().1,
        args(&[
            "sh",
            "-c",
            TERMINAL_WRAPPER,
            "sh",
            "/srv/x",
            "env",
            &format!("LAZYSH_TERMINAL={TERMINAL_ID}"),
            "claude",
        ])
    );
    // The review shows the identifier, and the command the new terminal runs carries it.
    let shown = posix_terminal_plan(identified(TERMINAL_ID)).unwrap().steps;
    assert!(shown[2]
        .command
        .contains(&format!("'LAZYSH_TERMINAL={TERMINAL_ID}'")));
    assert!(terminal_command(&identified(TERMINAL_ID))
        .unwrap()
        .contains(&format!("'LAZYSH_TERMINAL={TERMINAL_ID}'")));
    // Without one, the plan is what older clients got.
    assert!(!terminal_command(&hostile_launch())
        .unwrap()
        .contains("LAZYSH_TERMINAL"));
    for id in [
        "",
        &TERMINAL_ID.to_uppercase(),
        &TERMINAL_ID[1..],
        &format!("{TERMINAL_ID}0"),
        "0123456789abcdef0123456789abcde;",
    ] {
        assert!(terminal_plan(identified(id)).is_err(), "{id:?}");
    }
    let multiplexer = serde_json::json!({"kind":"tmux","name":"w"});
    assert!(plan_of(multiplexer, identified(TERMINAL_ID)).is_err());
}

#[test]
fn a_terminal_launch_needs_an_agent_and_refuses_what_a_multiplexer_launch_refuses() {
    let bare =
        request(serde_json::json!({"target":{"type":"directory","label":"x","directory":"/x"}}));
    assert_eq!(
        terminal_plan(bare).unwrap_err().message(),
        "Choose an agent to start"
    );
    for directory in ["relative", "/srv/../etc", "/srv/./x"] {
        let bad = request(serde_json::json!({
            "target":{"type":"directory","label":"x","directory":directory},
            "agent":{"kind":"codex","name":"codex-a1"},
        }));
        assert!(terminal_command(&bad).is_err(), "{directory}");
        assert!(terminal_plan(bad).is_err(), "{directory}");
    }
    let prompted = |kind: &str, prompt: &str| {
        terminal_command(&request(serde_json::json!({
            "target":{"type":"directory","label":"x","directory":"/x"},
            "agent":{"kind":kind,"name":"agent-1","prompt":prompt},
        })))
    };
    assert!(prompted("codex", "one\n\ttwo").is_ok());
    for (kind, prompt) in [
        ("codex", "back\\slash"),
        ("codex", "-p"),
        ("opencode", "no argv prompt"),
    ] {
        assert!(
            prompted(kind, prompt).is_err(),
            "{kind} accepted {prompt:?}"
        );
    }
}

/// What the new terminal runs, through every login shell the SSH exec channel could start: the agent
/// becomes the terminal's process in the chosen folder and gets its prompt as one literal argument.
#[cfg(unix)]
#[test]
fn the_terminal_command_starts_the_agent_in_the_folder_with_every_word_literal() {
    use std::os::unix::fs::PermissionsExt;
    const AGENT: &str = "#!/bin/sh\nprintf '%s|' \"$PWD\" \"$@\"\n";
    // Names the launch accepts (no control character or backslash) that a shell would read specially.
    const WORDS: &[&str] = &[
        "it's",
        "a'; touch INJECTED1 #",
        "$(touch INJECTED2)",
        "`touch INJECTED3`",
        "; | & < > ! #",
        "\"q\" $HOME ~ * ? [a] {b,c} (d) %self $status",
        "say 'hi'\n$(touch INJECTED4);\tx",
    ];
    for login in login_shells() {
        let root = tempfile::tempdir().unwrap();
        let home = tempfile::tempdir().unwrap();
        let cwd = tempfile::tempdir().unwrap();
        let bin = root.path().join("bin");
        std::fs::create_dir(&bin).unwrap();
        let stub = bin.join("claude");
        std::fs::write(&stub, AGENT).unwrap();
        std::fs::set_permissions(&stub, std::fs::Permissions::from_mode(0o755)).unwrap();
        for (index, prompt) in WORDS.iter().enumerate() {
            let name = WORDS[(index + 1) % WORDS.len()].replace(['\n', '\t'], " ");
            let folder = root.path().join(&name);
            std::fs::create_dir_all(&folder).unwrap();
            let directory = folder.canonicalize().unwrap().to_str().unwrap().to_owned();
            let command = terminal_command(&request(serde_json::json!({
                "target":{"type":"directory","label":"x","directory":directory},
                "agent":{"kind":"claude","name":"claude-1a2b","prompt":prompt},
            })))
            .unwrap();
            let output = Command::new(&login[0])
                .args(&login[1..])
                .arg("-c")
                .arg(&command)
                .current_dir(cwd.path())
                .env("HOME", home.path())
                .env("PATH", format!("{}:/usr/bin:/bin", bin.display()))
                .output()
                .unwrap();
            assert_eq!(
                (
                    output.status.success(),
                    String::from_utf8_lossy(&output.stdout).into_owned()
                ),
                (true, format!("{directory}|{prompt}|")),
                "{login:?} {prompt:?}"
            );
        }
        let root_files: Vec<_> = std::fs::read_dir(root.path())
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .filter(|name| name.starts_with("INJECTED"))
            .collect();
        let cwd_files: Vec<_> = std::fs::read_dir(cwd.path()).unwrap().collect();
        assert!(
            root_files.is_empty() && cwd_files.is_empty(),
            "{login:?} created {root_files:?} {cwd_files:?}"
        );
    }
}

#[test]
fn a_terminal_launch_prepares_the_folder_and_worktree_and_leaves_the_terminal_to_the_caller() {
    let replies = |replies: &[(i32, &str)]| Scripted {
        replies: replies.iter().map(|(s, t)| (*s, (*t).to_owned())).collect(),
        ..Default::default()
    };
    let mut remote = replies(&[(0, "/usr/bin/codex\n"), (0, "")]);
    let outcome = now(execute(&mut remote, &Host::Terminal, &folder_launch(true))).unwrap();
    assert_eq!(outcome.failure, None);
    assert_eq!(outcome.folder.as_deref(), Some("/srv/new 'dir"));
    assert_eq!(
        remote.calls,
        [
            args(&["command", "-v", "--", "codex"]),
            args(&["mkdir", "-p", "--", "/srv/new 'dir"]),
        ]
    );
    // A missing agent or folder stops the launch before anything exists on the host.
    let error = now(execute(
        &mut replies(&[(1, "")]),
        &Host::Terminal,
        &folder_launch(false),
    ))
    .unwrap_err();
    assert_eq!(
        error.message(),
        "codex was not found on the host PATH (command -v)"
    );
    let error = now(execute(
        &mut replies(&[(0, "/usr/bin/codex\n"), (1, "")]),
        &Host::Terminal,
        &folder_launch(false),
    ))
    .unwrap_err();
    assert_eq!(error.message(), "/srv/new 'dir is not a folder on the host");
    // A worktree is created before the terminal, whose step the caller runs: it is not run here.
    let mut remote = replies(&[(0, "/usr/bin/codex\n"), (0, "")]);
    let outcome = now(execute(
        &mut remote,
        &Host::Terminal,
        &worktree_request(serde_json::json!({"kind":"codex","name":"codex-a1"})),
    ))
    .unwrap();
    assert_eq!(
        outcome.worktree.as_deref(),
        Some("/srv/repo-worktrees/feat-x")
    );
    assert_eq!(remote.calls.len(), 2);
}

#[cfg(unix)]
#[test]
#[ignore = "requires git and herdr on PATH; runs an isolated headless server"]
fn real_herdr_worktree_workspace_and_agent() {
    use std::process::Stdio;
    // Herdr's socket path must fit sun_path, so keep the root short.
    let temp = tempfile::Builder::new()
        .prefix("lzh")
        .tempdir_in("/tmp")
        .unwrap();
    let root = temp.path().to_path_buf();
    let bin = root.join("bin");
    std::fs::create_dir(&bin).unwrap();
    let marker = root.join("agent-started");
    let stub = bin.join("codex");
    // Prints Codex's composer so Herdr's managed start sees a ready agent.
    std::fs::write(
        &stub,
        "#!/bin/sh\n{ printf '%s\\n' \"$PWD\"; for a in \"$@\"; do printf 'arg:%s\\n' \"$a\"; done; } > \"$LAZYSH_STUB_OUT\"\nprintf '\\n\\342\\200\\272 Ask Codex to do anything\\n'\nwhile IFS= read -r line; do :; done\n",
    )
    .unwrap();
    std::fs::set_permissions(&stub, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    let path = format!("{}:/usr/local/bin:/usr/bin:/bin", bin.display());
    let herdr = Command::new("sh")
        .args(["-c", "command -v herdr"])
        .output()
        .unwrap();
    let herdr_dir = std::path::Path::new(String::from_utf8(herdr.stdout).unwrap().trim())
        .parent()
        .unwrap()
        .to_path_buf();
    let path = format!("{path}:{}", herdr_dir.display());
    let configure = |command: &mut Command| {
        command
            .current_dir(&root)
            .env("HOME", &root)
            .env("ZDOTDIR", &root)
            .env("SHELL", "/bin/sh")
            .env("PATH", &path)
            .env("XDG_CONFIG_HOME", &root)
            .env("HERDR_CONFIG_PATH", root.join("config.toml"))
            .env("LAZYSH_STUB_OUT", &marker)
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_AUTHOR_NAME", "lazysh")
            .env("GIT_AUTHOR_EMAIL", "lazysh@example.invalid")
            .env("GIT_COMMITTER_NAME", "lazysh")
            .env("GIT_COMMITTER_EMAIL", "lazysh@example.invalid")
            .env_remove("ENV")
            .env_remove("BASH_ENV");
        crate::herdr::isolate_test_socket(command, &root);
    };
    let mut server = Command::new("herdr");
    configure(&mut server);
    let server = server
        .args(["--session", "default", "server"])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    struct Server(std::process::Child);
    impl Drop for Server {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
    let _guard = Server(server);
    let mut remote = sh(configure);
    let shell = |remote: &mut Local<_>, text: &str| {
        let out = now(remote.run(&args(&["sh", "-c", text]), Duration::ZERO)).unwrap();
        assert_eq!(out.status, 0, "{text}: {}", out.text);
        out.text
    };
    let mut ready = false;
    for _ in 0..200 {
        if now(remote.run(
            &args(&["herdr", "--session", "default", "api", "snapshot"]),
            Duration::ZERO,
        ))
        .unwrap()
        .status
            == 0
        {
            ready = true;
            break;
        }
        std::thread::sleep(Duration::from_millis(25));
    }
    assert!(ready, "isolated Herdr server did not become ready");
    let snapshot = |remote: &mut Local<_>| -> serde_json::Value {
        serde_json::from_str(&shell(remote, "herdr --session default api snapshot")).unwrap()
    };
    let repo = root.join("repo");
    shell(
        &mut remote,
        &format!(
            "git init -q -b main {0} && mkdir {0}/sub && echo x > {0}/sub/f && git -C {0} add . && git -C {0} commit -qm init",
            quote(repo.to_str().unwrap())
        ),
    );
    let repo_text = repo.to_str().unwrap().to_owned();
    let info = now(repository(&mut remote, &format!("{repo_text}/sub"))).unwrap();
    assert_eq!(
        info,
        Repository {
            root: repo_text.clone(),
            main: repo_text.clone(),
            head: "main".into(),
            detached: false,
            worktrees: vec![repo_text.clone()],
        }
    );
    assert_eq!(
        now(repository(&mut remote, root.to_str().unwrap()))
            .unwrap_err()
            .kind(),
        "not_a_repository"
    );
    let kinds = now(agent_kinds(&mut remote)).unwrap();
    assert!(kinds.iter().any(|k| k.kind == "codex"), "{kinds:?}");

    // A hostile but valid branch name and prompt stay literal end to end.
    let branch_name = "feat/$(touch${IFS}pwned)'q";
    let worktree = format!("{repo_text}-worktrees/feat-$(touch${{IFS}}pwned)'q");
    let prompt = "review 'this' $(touch pwned2) `id`";
    let outcome = now(execute(
        &mut remote,
        &Host::Herdr("default"),
        &request(serde_json::json!({
            "target":{"type":"worktree","repository":repo_text,"branch":branch_name,"base":"main","path":worktree},
            "agent":{"kind":"codex","name":"codex-lazysh1","prompt":prompt},
        })),
    ))
    .unwrap();
    assert_eq!(outcome.failure, None, "{outcome:?}");
    assert_eq!(outcome.worktree.as_deref(), Some(worktree.as_str()));
    assert_eq!(outcome.agent.as_deref(), Some("codex-lazysh1"));
    let listed = shell(
        &mut remote,
        &format!("git -C {} worktree list --porcelain", quote(&repo_text)),
    );
    assert!(
        listed.contains(&format!("worktree {worktree}\n")),
        "{listed}"
    );
    assert!(
        listed.contains(&format!("branch refs/heads/{branch_name}\n")),
        "{listed}"
    );
    let tree = snapshot(&mut remote);
    let tree = &tree["result"]["snapshot"];
    let workspace = outcome.workspace_id.clone().unwrap();
    let pane = outcome.pane_id.clone().unwrap();
    assert!(tree["workspaces"]
        .as_array()
        .unwrap()
        .iter()
        .any(|w| w["workspace_id"] == workspace.as_str() && w["label"] == branch_name));
    assert!(tree["panes"]
        .as_array()
        .unwrap()
        .iter()
        .any(|p| p["pane_id"] == pane.as_str() && p["cwd"] == worktree.as_str()));
    assert!(tree["agents"]
        .as_array()
        .unwrap()
        .iter()
        .any(|a| a["pane_id"] == pane.as_str()
            && a["agent"] == "codex"
            && a["name"] == "codex-lazysh1"));
    assert_eq!(
        std::fs::read_to_string(&marker).unwrap(),
        format!("{worktree}\narg:{prompt}\n")
    );
    for name in ["pwned", "pwned2"] {
        assert!(!root.join(name).exists() && !std::path::Path::new(&worktree).join(name).exists());
    }

    // Resuming an earlier session hands the agent's own resume words to `agent start`.
    let resumed = now(execute(
        &mut remote,
        &Host::Herdr("default"),
        &request(serde_json::json!({
            "target":{"type":"directory","label":"resumed","directory":repo_text},
            "agent":{"kind":"codex","name":"codex-lazysh3","resume":SESSION},
        })),
    ))
    .unwrap();
    assert_eq!(resumed.failure, None, "{resumed:?}");
    assert_eq!(
        std::fs::read_to_string(&marker).unwrap(),
        format!("{repo_text}\narg:resume\narg:{SESSION}\n")
    );

    // The agent starts in a new tab of the workspace the worktree launch made, not in a new workspace.
    let tabbed = now(execute(
        &mut remote,
        &Host::Herdr("default"),
        &request(serde_json::json!({
            "target":{"type":"directory","label":"tabbed","directory":repo_text},
            "placement":{"type":"tab","workspace":workspace},
            "agent":{"kind":"codex","name":"codex-lazysh4"},
        })),
    ))
    .unwrap();
    assert_eq!(tabbed.failure, None, "{tabbed:?}");
    assert_eq!(tabbed.workspace_id.as_deref(), Some(workspace.as_str()));
    let tree = snapshot(&mut remote);
    let tree = &tree["result"]["snapshot"];
    let tab_pane = tabbed.pane_id.clone().unwrap();
    assert!(tree["tabs"]
        .as_array()
        .unwrap()
        .iter()
        .any(|t| t["tab_id"] == tabbed.tab_id.as_deref().unwrap() && t["label"] == "tabbed"));
    assert!(tree["agents"]
        .as_array()
        .unwrap()
        .iter()
        .any(|a| a["pane_id"] == tab_pane.as_str() && a["name"] == "codex-lazysh4"));
    assert_eq!(
        tree["workspaces"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|w| w["label"] == "tabbed")
            .count(),
        0
    );

    // A plain workspace without an agent, then a failing first step creates nothing.
    let plain = now(execute(
        &mut remote,
        &Host::Herdr("default"),
        &request(serde_json::json!({"target":{"type":"directory","label":"plain","directory":repo_text}})),
    ))
    .unwrap();
    assert!(plain.agent.is_none() && plain.failure.is_none() && plain.worktree.is_none());
    // A new folder is created, with its parents, before the workspace opens in it.
    let fresh = format!("{repo_text}-new/it's $(touch pwned3)/leaf");
    let folder = now(execute(
        &mut remote,
        &Host::Herdr("default"),
        &request(serde_json::json!({"target":{"type":"directory","label":"fresh","directory":fresh,"create":true}})),
    ))
    .unwrap();
    assert!(folder.failure.is_none() && folder.workspace_id.is_some());
    assert_eq!(folder.folder.as_deref(), Some(fresh.as_str()));
    assert!(std::path::Path::new(&fresh).is_dir());
    assert!(!root.join("pwned3").exists());
    let count = |remote: &mut Local<_>| {
        snapshot(remote)["result"]["snapshot"]["workspaces"]
            .as_array()
            .unwrap()
            .len()
    };
    let before = count(&mut remote);
    let duplicate = now(execute(
        &mut remote,
        &Host::Herdr("default"),
        &request(serde_json::json!({
            "target":{"type":"worktree","repository":repo_text,"branch":branch_name,"base":"main","path":format!("{repo_text}-worktrees/other")},
        })),
    ))
    .unwrap_err();
    assert!(serde_json::to_value(&duplicate).unwrap()["message"]
        .as_str()
        .unwrap()
        .contains("already exists"));
    assert_eq!(count(&mut remote), before);

    // An agent missing from PATH fails first: no worktree, branch or workspace.
    let kept = format!("{repo_text}-worktrees/kept");
    let missing = now(execute(
        &mut remote,
        &Host::Herdr("default"),
        &request(serde_json::json!({
            "target":{"type":"worktree","repository":repo_text,"branch":"kept","base":"HEAD","path":kept},
            "agent":{"kind":"maki","name":"maki-lazysh1"},
        })),
    ))
    .unwrap_err();
    assert!(serde_json::to_value(&missing).unwrap()["message"]
        .as_str()
        .unwrap()
        .starts_with("maki was not found"));
    assert!(!std::path::Path::new(&kept).exists());
    let branch_check = args(&[
        "git",
        "-C",
        &repo_text,
        "rev-parse",
        "--verify",
        "--quiet",
        "refs/heads/kept",
    ]);
    assert_ne!(
        now(remote.run(&branch_check, Duration::ZERO))
            .unwrap()
            .status,
        0
    );
    assert_eq!(count(&mut remote), before);
    shell(&mut remote, "herdr --session default server stop");
}

/// A private root with a stub `codex` that records its directory and argv, shared by
/// the real tmux and Zellij launch tests. It is short because sockets must fit `sun_path`.
#[cfg(unix)]
struct AgentRoot(tempfile::TempDir);
#[cfg(unix)]
impl AgentRoot {
    fn new() -> Self {
        let dir = tempfile::Builder::new()
            .prefix("lzh")
            .tempdir_in("/tmp")
            .unwrap();
        for name in ["bin", "records"] {
            std::fs::create_dir(dir.path().join(name)).unwrap();
        }
        let stub = dir.path().join("bin/codex");
        let records = quote(dir.path().join("records").to_str().unwrap());
        std::fs::write(
            &stub,
            format!("#!/bin/sh\nf=$(mktemp {records}/XXXXXX) || exit\nprintf '%s\\0' \"$(pwd -P)\" \"$@\" > \"$f\"\nexec sleep 3600\n"),
        )
        .unwrap();
        std::fs::set_permissions(&stub, std::os::unix::fs::PermissionsExt::from_mode(0o755))
            .unwrap();
        Self(dir)
    }
    fn path(&self) -> &std::path::Path {
        self.0.path()
    }
    /// The one environment of the multiplexer server, the plan steps and the observers.
    fn configure(&self, command: &mut Command) {
        let tools: Vec<_> = ["tmux", "rmux", "zellij"]
            .iter()
            .filter_map(|name| on_path(name)?.parent().map(|dir| dir.display().to_string()))
            .collect();
        let path = format!(
            "{}:{}:/usr/bin:/bin",
            self.path().join("bin").display(),
            tools.join(":")
        );
        let root = self.path();
        command
            .env_clear()
            .current_dir(root)
            .env("PATH", path)
            .env("HOME", root)
            .env("SHELL", "/bin/sh")
            .env("TERM", "xterm-256color")
            .env("TMUX_TMPDIR", root)
            .env("RMUX_TMPDIR", root)
            .env("XDG_RUNTIME_DIR", root)
            .env("XDG_CACHE_HOME", root)
            .env("XDG_CONFIG_HOME", root)
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_AUTHOR_NAME", "lazysh")
            .env("GIT_AUTHOR_EMAIL", "lazysh@example.invalid")
            .env("GIT_COMMITTER_NAME", "lazysh")
            .env("GIT_COMMITTER_EMAIL", "lazysh@example.invalid");
    }
    /// Starts a background server with no output pipe the harness could wait on.
    fn start(&self, program: &str, arguments: &[&str]) {
        let mut command = Command::new(program);
        self.configure(&mut command);
        let status = command
            .args(arguments)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .unwrap();
        assert!(status.success(), "{program} {arguments:?}");
    }
    /// What the stub recorded for the launch that ran in `directory`: its arguments.
    fn recorded(&self, directory: &str) -> Vec<String> {
        for _ in 0..400 {
            for entry in std::fs::read_dir(self.path().join("records")).unwrap() {
                let bytes = std::fs::read(entry.unwrap().path()).unwrap();
                let mut words: Vec<_> = bytes
                    .split(|byte| *byte == 0)
                    .map(|word| String::from_utf8(word.to_vec()).unwrap())
                    .collect();
                words.pop();
                if words.first().map(String::as_str) == Some(directory) {
                    return words.split_off(1);
                }
            }
            std::thread::sleep(Duration::from_millis(25));
        }
        panic!("the stub agent never recorded a launch in {directory}");
    }
}
/// Stops a private multiplexer server on drop, including after a failed assertion.
#[cfg(unix)]
struct Stop<'a>(&'a AgentRoot, &'static str, Vec<String>);
#[cfg(unix)]
impl Drop for Stop<'_> {
    fn drop(&mut self) {
        let mut command = Command::new(self.1);
        self.0.configure(&mut command);
        let _ = command.args(&self.2).output();
    }
}
#[cfg(unix)]
fn run_ok(remote: &mut impl Remote, argv: &[&str]) -> String {
    let out = now(remote.run(&args(argv), Duration::ZERO)).unwrap();
    assert_eq!(out.status, 0, "{argv:?}: {}", out.text);
    out.text
}

/// A directory launch and a worktree launch with hostile names start the stub in the
/// right directory with the prompt byte for byte; a missing agent or session creates nothing.
/// `panes` lists every `(pane id, directory)` of the session under test; `current`, when
/// the multiplexer follows a launch, the pane the session shows now.
#[cfg(unix)]
fn assert_agent_launches<R: Remote>(
    root: &AgentRoot,
    remote: &mut R,
    (host, gone): (&Host<'_>, &Host<'_>),
    panes: impl Fn(&mut R) -> Vec<(String, String)>,
    current: Option<&dyn Fn(&mut R) -> String>,
) {
    let repo = root.path().join("repo").to_str().unwrap().to_owned();
    run_ok(
        remote,
        &["sh", "-c", &format!("git init -q -b main {0} && echo x > {0}/f && git -C {0} add . && git -C {0} commit -qm init", quote(&repo))],
    );
    let directory = root.path().join("it's $(touch NO) #{x};");
    std::fs::create_dir(&directory).unwrap();
    let directory = directory.to_str().unwrap().to_owned();
    let prompt = "review 'this' $(touch pwned) `id`\nsecond line;";
    let arguments = ["--model", "two words", "it's $(touch NO3) #{x};"];
    let started = panes(remote);
    let outcome = now(execute(
        remote,
        host,
        &request(serde_json::json!({
            "target":{"type":"directory","label":"lbl 'q #{x};","directory":directory},
            "agent":{"kind":"codex","name":"codex-lazysh1","prompt":prompt,"args":arguments},
        })),
    ))
    .unwrap();
    assert_eq!(outcome.failure, None, "{outcome:?}");
    // The stub receives each argument as one word, in order, before the prompt.
    assert_eq!(
        root.recorded(&directory),
        arguments
            .iter()
            .copied()
            .chain([prompt])
            .collect::<Vec<_>>()
    );
    let after = panes(remote);
    assert_eq!(after.len(), started.len() + 1, "{after:?}");
    let pane = outcome.pane_id.unwrap();
    assert!(
        after.contains(&(pane.clone(), directory.clone())),
        "{after:?}"
    );
    if let Some(current) = current {
        assert_eq!(current(remote), pane);
    }

    // A new folder, with the parents it needs, is created and the agent starts in it.
    let fresh = root.path().join("fresh $(touch NO2)/it's #{n};/leaf");
    let fresh = fresh.to_str().unwrap().to_owned();
    let created = |create| {
        request(serde_json::json!({
            "target":{"type":"directory","label":"new folder","directory":fresh,"create":create},
            "agent":{"kind":"codex","name":"codex-lazysh4","prompt":"hello"},
        }))
    };
    // Without `create` a missing folder stops the launch: tmux would start in another directory.
    let count = panes(remote).len();
    let missing = now(execute(remote, host, &created(false))).unwrap_err();
    assert_eq!(
        missing.message(),
        format!("{fresh} is not a folder on the host")
    );
    assert!(!std::path::Path::new(&fresh).exists());
    assert_eq!(panes(remote).len(), count);
    let outcome = now(execute(remote, host, &created(true))).unwrap();
    assert_eq!(outcome.failure, None, "{outcome:?}");
    assert_eq!(outcome.folder.as_deref(), Some(fresh.as_str()));
    assert!(std::path::Path::new(&fresh).is_dir());
    assert_eq!(root.recorded(&fresh), ["hello"]);
    assert!(panes(remote).contains(&(outcome.pane_id.unwrap(), fresh.clone())));

    // An earlier session resumes through the agent's own argv, in a new pane of its folder.
    let resumed = root.path().join("resume $(touch NO3) #{r};");
    std::fs::create_dir(&resumed).unwrap();
    let resumed = resumed.to_str().unwrap().to_owned();
    let outcome = now(execute(
        remote,
        host,
        &request(serde_json::json!({
            "target":{"type":"directory","label":"resume","directory":resumed},
            "agent":{"kind":"codex","name":"codex-lazysh5","resume":SESSION},
        })),
    ))
    .unwrap();
    assert_eq!(outcome.failure, None, "{outcome:?}");
    assert_eq!(root.recorded(&resumed), ["resume", SESSION]);
    let pane = outcome.pane_id.unwrap();
    assert!(panes(remote).contains(&(pane.clone(), resumed.clone())));
    if let Some(current) = current {
        assert_eq!(current(remote), pane);
    }

    let branch = "feat/$(touch${IFS}pwned)'q";
    let worktree = format!("{repo}-worktrees/feat-$(touch${{IFS}}pwned)'q");
    let outcome = now(execute(
        remote,
        host,
        &request(serde_json::json!({
            "target":{"type":"worktree","repository":repo,"branch":branch,"base":"main","path":worktree},
            "agent":{"kind":"codex","name":"codex-lazysh2"},
        })),
    ))
    .unwrap();
    assert_eq!(outcome.failure, None, "{outcome:?}");
    assert_eq!(outcome.worktree.as_deref(), Some(worktree.as_str()));
    let listed = run_ok(
        remote,
        &["git", "-C", &repo, "worktree", "list", "--porcelain"],
    );
    assert!(
        listed.contains(&format!("worktree {worktree}\n")),
        "{listed}"
    );
    assert!(
        listed.contains(&format!("branch refs/heads/{branch}\n")),
        "{listed}"
    );
    assert!(root.recorded(&worktree).is_empty());
    let after = panes(remote);
    let pane = outcome.pane_id.unwrap();
    assert!(
        after.contains(&(pane.clone(), worktree.clone())),
        "{after:?}"
    );
    if let Some(current) = current {
        assert_eq!(current(remote), pane);
    }

    // A missing agent or session refuses the launch before a worktree, branch or pane exists.
    let count = after.len();
    let kept = format!("{repo}-worktrees/kept");
    let missing = now(execute(
        remote,
        host,
        &request(serde_json::json!({
            "target":{"type":"worktree","repository":repo,"branch":"kept","base":"HEAD","path":kept},
            "agent":{"kind":"maki","name":"maki-lazysh1"},
        })),
    ))
    .unwrap_err();
    assert!(missing.message().starts_with("maki was not found"));
    assert!(!std::path::Path::new(&kept).exists());
    let gone = now(execute(
        remote,
        gone,
        &request(serde_json::json!({
            "target":{"type":"directory","label":"x","directory":directory},
            "agent":{"kind":"codex","name":"codex-lazysh3"},
        })),
    ))
    .unwrap_err();
    assert_eq!(gone.kind(), "remote_command_failed");
    assert_eq!(panes(remote).len(), count);
    for name in ["pwned", "NO", "NO2", "NO3"] {
        assert!(
            !root.path().join(name).exists()
                && !std::path::Path::new(&directory).join(name).exists()
        );
    }
}

#[cfg(unix)]
#[test]
#[ignore = "requires git and tmux on PATH; runs an isolated temporary server"]
fn real_tmux_agent_window() {
    tmux_family_agent_window(Binary::Tmux);
}
#[cfg(unix)]
#[test]
#[ignore = "requires git and the pinned rmux on PATH; runs an isolated temporary daemon"]
fn real_rmux_agent_window() {
    tmux_family_agent_window(Binary::Rmux);
}
#[cfg(unix)]
fn tmux_family_agent_window(binary: Binary) {
    let program = binary.name();
    let root = AgentRoot::new();
    let label = format!("lz{}", &uuid::Uuid::new_v4().simple().to_string()[..8]);
    let session = "work 'q$(touch NO)";
    root.start(
        program,
        &[
            "-f",
            "/dev/null",
            "-u",
            "-L",
            &label,
            "new-session",
            "-d",
            "-s",
            session,
            "-x",
            "80",
            "-y",
            "24",
            "sleep 3600",
        ],
    );
    let _stop = Stop(&root, program, args(&["-L", &label, "kill-server"]));
    let server = TmuxServer::parse_for(binary, Some(&label)).unwrap();
    let mut remote = sh(|command| root.configure(command));
    assert_agent_launches(
        &root,
        &mut remote,
        (
            &Host::Tmux(session, server.clone()),
            &Host::Tmux("gone", server),
        ),
        |remote| {
            let rows = run_ok(
                remote,
                &[
                    program,
                    "-u",
                    "-L",
                    &label,
                    "list-panes",
                    "-a",
                    "-F",
                    "#{pane_id}\t#{pane_current_path}",
                ],
            );
            // tmux 3.4 lists a `$` before a letter, `_` or `{` as `\$`; no path here holds a
            // backslash, and the stub's own `pwd -P` already proved the real directory.
            rows.lines()
                .filter_map(|row| row.split_once('\t'))
                .map(|(pane, path)| (pane.to_owned(), path.replace("\\$", "$")))
                .collect()
        },
        // A tmux launch makes the new window the session's current one, so an attached client follows it.
        Some(&|remote| {
            run_ok(
                remote,
                &[
                    program,
                    "-u",
                    "-L",
                    &label,
                    "display-message",
                    "-p",
                    "-t",
                    &format!("={session}:"),
                    "#{pane_id}",
                ],
            )
            .trim()
            .to_owned()
        }),
    );
}

#[cfg(unix)]
#[test]
#[ignore = "requires git and zellij on PATH; runs an isolated temporary session"]
fn real_zellij_agent_pane() {
    let root = AgentRoot::new();
    let session = format!("lz-{}", &uuid::Uuid::new_v4().simple().to_string()[..8]);
    let config = root.path().join("config.kdl");
    std::fs::write(
        &config,
        "show_release_notes false\nshow_startup_tips false\n",
    )
    .unwrap();
    root.start(
        "zellij",
        &[
            "--config",
            config.to_str().unwrap(),
            "attach",
            "--create-background",
            &session,
        ],
    );
    let _stop = Stop(&root, "zellij", args(&["kill-session", &session]));
    let mut remote = sh(|command| root.configure(command));
    let panes = |remote: &mut Local<_>, session: &str| -> Vec<(String, String)> {
        let rows = run_ok(
            remote,
            &[
                "zellij",
                &format!("--session={session}"),
                "action",
                "list-panes",
                "--json",
            ],
        );
        // A session that has not laid out its first tab prints nothing.
        let Ok(rows) = serde_json::from_str::<serde_json::Value>(&rows) else {
            return vec![];
        };
        rows.as_array()
            .unwrap()
            .iter()
            .filter(|pane| pane["is_plugin"] == false)
            .map(|pane| {
                (
                    format!("terminal_{}", pane["id"]),
                    pane["pane_cwd"].as_str().unwrap_or_default().to_owned(),
                )
            })
            .collect()
    };
    // A fresh background session lists no pane until its server has laid out its first tab.
    let mut ready = false;
    for _ in 0..400 {
        ready = !panes(&mut remote, &session).is_empty();
        if ready {
            break;
        }
        std::thread::sleep(Duration::from_millis(25));
    }
    assert!(
        ready,
        "the background Zellij session never created its first pane"
    );
    assert_agent_launches(
        &root,
        &mut remote,
        (&Host::Zellij(&session), &Host::Zellij("lz-gone")),
        |remote| panes(remote, &session),
        None,
    );
}
