#[path = "support/process.rs"]
mod process;
use serde_json::{json, Value};
use std::{
    fs,
    io::Write,
    path::Path,
    process::{Child, Command, Output, Stdio},
    thread,
    time::{Duration, Instant},
};

/// A companion command that runs in no multiplexer pane, whatever the test process itself runs in.
fn command(directory: &Path) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_lazysh-agent"));
    command.env("LAZYSH_STATE_DIR", directory);
    for name in [
        "TMUX_PANE",
        "LAZYSH_TERMINAL",
        "ZELLIJ_SESSION_NAME",
        "ZELLIJ_PANE_ID",
        "HERDR_ENV",
        "HERDR_PANE_ID",
        "HERDR_SOCKET_PATH",
        "CLAUDE_CONFIG_DIR",
        "CODEX_HOME",
        "ANTHROPIC_API_KEY",
    ] {
        command.env_remove(name);
    }
    command
}
fn run(directory: &Path, args: &[&str], input: &[u8]) -> Output {
    process::run(command(directory).args(args), input)
}
fn payload() -> Value {
    json!({"hook_event_name":"PermissionRequest","session_id":"session-one","cwd":"/work/project","tool_name":"Bash","tool_input":{"command":"echo PRIVATE_APPROVAL_TOOL_INPUT_MARKER"}})
}
/// What Codex 0.167.0 sends a `PermissionRequest` hook for a shell command: the Claude fields plus its own.
fn codex_payload() -> Value {
    let mut request = payload();
    request["turn_id"] = json!("01a1dbb4-4d22-7680-b65d-781eb7bcc66a");
    request["transcript_path"] = json!("/home/user/.codex/sessions/2026/11/14/rollout.jsonl");
    request["model"] = json!("gpt-5");
    request["permission_mode"] = json!("default");
    request["tool_input"]["description"] = json!("Create the marker file?");
    request
}
/// What Copilot CLI 1.0.105 sends a `permissionRequest` hook for a shell command: its own camelCase fields.
fn copilot_payload() -> Value {
    json!({"hookName":"permissionRequest","sessionId":"session-one","timestamp":1_794_795_539_667_u64,"cwd":"/work/project","toolName":"bash","toolInput":{"command":"echo PRIVATE_APPROVAL_TOOL_INPUT_MARKER"},"permissionSuggestions":[]})
}
const AGENTS: [&str; 3] = ["claude", "codex", "copilot"];
fn payload_for(agent: &str) -> Value {
    match agent {
        "codex" => codex_payload(),
        "copilot" => copilot_payload(),
        _ => payload(),
    }
}
fn tool_input_of(agent: &str) -> Value {
    payload_for(agent)[if agent == "copilot" {
        "toolInput"
    } else {
        "tool_input"
    }]
    .clone()
}
/// Claude Code and Codex nest the decision under `hookSpecificOutput`; Copilot reads it at the top level.
fn decision_output(agent: &str, decision: Value) -> Value {
    if agent == "copilot" {
        decision
    } else {
        json!({"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":decision}})
    }
}
fn behavior_of(agent: &str, output: &Output) -> Value {
    assert!(output.status.success());
    let value: Value = serde_json::from_slice(&output.stdout).unwrap();
    if agent == "copilot" {
        assert!(value.get("hookSpecificOutput").is_none());
        value["behavior"].clone()
    } else {
        value["hookSpecificOutput"]["decision"]["behavior"].clone()
    }
}
struct Hook(Option<Child>);
impl Drop for Hook {
    fn drop(&mut self) {
        if let Some(child) = self.0.as_mut() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}
impl Hook {
    fn finish(mut self) -> Output {
        self.0.take().unwrap().wait_with_output().unwrap()
    }
}
fn start(directory: &Path, timeout: &str) -> Hook {
    start_with(directory, timeout, &payload())
}

#[cfg(target_os = "linux")]
#[test]
fn a_pending_request_binds_its_own_tmux_server_and_rejects_tampering() {
    let dir = tempfile::tempdir().unwrap();
    let label = format!("lazysh-approval-{}", std::process::id());
    let command = |name: &str, args: &[&str]| {
        Command::new("tmux")
            .env_remove("TMUX")
            .env_remove("TMUX_PANE")
            .env("TMUX_TMPDIR", dir.path())
            .args(["-L", name])
            .args(args)
            .output()
            .unwrap()
    };
    let tmux = |args: &[&str]| command(&label, args);
    let other = |args: &[&str]| command("lazysh-approval-other", args);
    struct Server<'a>(&'a dyn Fn(&[&str]) -> Output);
    impl Drop for Server<'_> {
        fn drop(&mut self) {
            (self.0)(&["kill-server"]);
        }
    }
    assert!(tmux(&["-f", "/dev/null", "new-session", "-d"])
        .status
        .success());
    let _server = Server(&tmux);
    assert!(other(&["-f", "/dev/null", "new-session", "-d"])
        .status
        .success());
    let _other_server = Server(&other);
    let info = tmux(&[
        "display-message",
        "-p",
        "#{socket_path},#{pid},0 #{pane_id}",
    ]);
    let text = String::from_utf8(info.stdout).unwrap();
    let (environment, pane) = text.trim().split_once(' ').unwrap();
    let hook = start_in(
        dir.path(),
        "claude",
        "30",
        &payload(),
        &[("TMUX", environment), ("TMUX_PANE", pane)],
    );
    let request = pending(dir.path());
    assert_eq!(request["paneServer"], format!("tmux:{label}"));
    assert_eq!(request["paneServerInstance"].as_str().unwrap().len(), 64);
    let second = other(&[
        "display-message",
        "-p",
        "#{socket_path},#{pid},0 #{pane_id}",
    ]);
    let second_text = String::from_utf8(second.stdout).unwrap();
    let (second_environment, second_pane) = second_text.trim().split_once(' ').unwrap();
    assert_eq!(pane, second_pane);
    let other_dir = tempfile::tempdir().unwrap();
    let other_hook = start_in(
        other_dir.path(),
        "claude",
        "30",
        &payload(),
        &[("TMUX", second_environment), ("TMUX_PANE", second_pane)],
    );
    let other_request = pending(other_dir.path());
    assert_ne!(
        request["paneServerInstance"],
        other_request["paneServerInstance"]
    );
    assert_ne!(request["paneServer"], other_request["paneServer"]);
    let db = rusqlite::Connection::open(dir.path().join("approvals/events.sqlite3")).unwrap();
    db.execute(
        "UPDATE approvals SET pane_server_instance=?1",
        ["a".repeat(64)],
    )
    .unwrap();
    assert!(!run(dir.path(), &["approval-list"], b"").status.success());
    db.execute(
        "UPDATE approvals SET pane_server_instance=?1",
        [request["paneServerInstance"].as_str().unwrap()],
    )
    .unwrap();
    for server in ["tmux:other", "tmux:../unsafe"] {
        db.execute("UPDATE approvals SET pane_server=?1", [server])
            .unwrap();
        assert!(!run(dir.path(), &["approval-list"], b"").status.success());
    }
    db.execute(
        "UPDATE approvals SET pane_server=?1",
        [request["paneServer"].as_str().unwrap()],
    )
    .unwrap();
    assert!(resolve(dir.path(), &request, "allow").status.success());
    assert_eq!(decision(hook), json!({"behavior":"allow"}));
    assert!(resolve(other_dir.path(), &other_request, "deny")
        .status
        .success());
    assert_eq!(
        decision(other_hook),
        json!({"behavior":"deny","message":"Permission denied or expired in lazysh."})
    );
}

#[test]
fn a_standalone_lazysh_terminal_does_not_reject_an_approval() {
    let dir = tempfile::tempdir().unwrap();
    let hook = start_in(
        dir.path(),
        "claude",
        "10",
        &payload(),
        &[("LAZYSH_TERMINAL", "0123456789abcdef0123456789abcdef")],
    );
    let request = pending(dir.path());
    assert_eq!(request["paneId"], Value::Null);
    assert!(resolve(dir.path(), &request, "allow").status.success());
    assert_eq!(decision(hook), json!({"behavior":"allow"}));
}
fn start_with(directory: &Path, timeout: &str, payload: &Value) -> Hook {
    start_agent(directory, "claude", timeout, payload)
}
fn start_agent(directory: &Path, agent: &str, timeout: &str, payload: &Value) -> Hook {
    start_in(directory, agent, timeout, payload, &[("TMUX_PANE", "%7")])
}
/// A hook started with exactly the environment a multiplexer exports to the pane it runs in.
fn start_in(
    directory: &Path,
    agent: &str,
    timeout: &str,
    payload: &Value,
    pane: &[(&str, &str)],
) -> Hook {
    let mut hook = command(directory);
    hook.envs(pane.iter().copied()).args([
        "approval-request",
        "--agent",
        agent,
        "--timeout-seconds",
        timeout,
    ]);
    spawn_hook(hook, payload)
}
/// Starts a hook process with `payload` on its stdin, the way an agent does.
fn spawn_hook(mut hook: Command, payload: &Value) -> Hook {
    let mut child = hook
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(&serde_json::to_vec(payload).unwrap())
        .unwrap();
    Hook(Some(child))
}
fn list(directory: &Path) -> Value {
    let output = run(directory, &["approval-list"], b"");
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    serde_json::from_slice(&output.stdout).unwrap()
}
fn pending(directory: &Path) -> Value {
    let started = Instant::now();
    loop {
        let snapshot = list(directory);
        if let Some(request) = snapshot["requests"].as_array().unwrap().first() {
            return request.clone();
        }
        assert!(
            started.elapsed() < Duration::from_secs(5),
            "hook did not publish a request"
        );
        thread::sleep(Duration::from_millis(20));
    }
}
/// The listed request of `agent` (the oldest one when the agent has several).
fn pending_of(directory: &Path, agent: &str, count: usize) -> Vec<Value> {
    let started = Instant::now();
    loop {
        let found: Vec<Value> = list(directory)["requests"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|request| request["agent"] == agent)
            .cloned()
            .collect();
        if found.len() >= count {
            return found;
        }
        assert!(
            started.elapsed() < Duration::from_secs(5),
            "hook did not publish a request"
        );
        thread::sleep(Duration::from_millis(20));
    }
}
fn resolve(directory: &Path, request: &Value, decision: &str) -> Output {
    resolve_with(directory, request, decision, &[])
}
fn resolve_with(directory: &Path, request: &Value, decision: &str, extra: &[&str]) -> Output {
    let mut args = vec![
        "approval-resolve",
        "--id",
        request["id"].as_str().unwrap(),
        "--expected-hash",
        request["expectedHash"].as_str().unwrap(),
        "--session-id",
        request["sessionId"].as_str().unwrap(),
        "--decision",
        decision,
    ];
    // A request listed without a pane is answered without one; the companion refuses any pane for it.
    if let Some(pane) = request["paneId"].as_str() {
        args.extend(["--pane-id", pane]);
    }
    args.extend_from_slice(extra);
    run(directory, &args, b"")
}
fn decision(hook: Hook) -> Value {
    let output = hook.finish();
    assert!(output.status.success());
    serde_json::from_slice::<Value>(&output.stdout).unwrap()["hookSpecificOutput"]["decision"]
        .clone()
}

#[test]
fn exact_request_resolves_once_and_does_not_copy_tool_input_to_event_summaries() {
    for agent in AGENTS {
        an_exact_request_resolves_once(agent);
    }
}
fn an_exact_request_resolves_once(agent: &str) {
    let dir = tempfile::tempdir().unwrap();
    let hook = start_agent(dir.path(), agent, "10", &payload_for(agent));
    let request = pending(dir.path());
    assert_eq!(request["agent"], agent);
    assert_eq!(request["toolInput"], tool_input_of(agent));
    assert_eq!(request["paneId"], "%7");
    assert_eq!(request["expectedHash"].as_str().unwrap().len(), 64);
    for (field, wrong) in [
        ("expectedHash", "0".repeat(64)),
        ("sessionId", "another-session".into()),
        ("paneId", "%8".into()),
    ] {
        let mut altered = request.clone();
        altered[field] = json!(wrong);
        let output = resolve(dir.path(), &altered, "allow");
        assert!(!output.status.success());
        assert!(output.stdout.is_empty());
        assert!(
            !String::from_utf8_lossy(&output.stderr).contains("PRIVATE_APPROVAL_TOOL_INPUT_MARKER")
        );
    }
    let output = resolve(dir.path(), &request, "allow");
    assert!(output.status.success());
    assert_eq!(
        serde_json::from_slice::<Value>(&output.stdout).unwrap(),
        json!({"schemaVersion":1,"accepted":true})
    );
    let output = hook.finish();
    assert!(output.status.success());
    assert_eq!(
        serde_json::from_slice::<Value>(&output.stdout).unwrap(),
        decision_output(agent, json!({"behavior":"allow"}))
    );
    assert!(!resolve(dir.path(), &request, "allow").status.success());
    assert_eq!(list(dir.path())["requests"], json!([]));
    let event_database = fs::read(dir.path().join("events.sqlite3")).unwrap();
    assert!(!event_database
        .windows(34)
        .any(|window| window == b"PRIVATE_APPROVAL_TOOL_INPUT_MARKER"));
    let approval_database = fs::read(dir.path().join("approvals/events.sqlite3")).unwrap();
    assert!(!approval_database
        .windows(34)
        .any(|window| window == b"PRIVATE_APPROVAL_TOOL_INPUT_MARKER"));
}

#[test]
fn concurrent_remote_decisions_have_one_winner() {
    for agent in AGENTS {
        decisions_have_one_winner(agent);
    }
}
fn decisions_have_one_winner(agent: &str) {
    let dir = tempfile::tempdir().unwrap();
    let hook = start_agent(dir.path(), agent, "10", &payload_for(agent));
    let request = pending(dir.path());
    let jobs: Vec<_> = (0..8)
        .map(|index| {
            let directory = dir.path().to_path_buf();
            let request = request.clone();
            thread::spawn(move || {
                let decision = if index % 2 == 0 { "allow" } else { "deny" };
                (decision, resolve(&directory, &request, decision))
            })
        })
        .collect();
    let winners: Vec<_> = jobs
        .into_iter()
        .map(|job| job.join().unwrap())
        .filter(|(_, output)| output.status.success())
        .collect();
    assert_eq!(winners.len(), 1);
    assert_eq!(behavior_of(agent, &hook.finish()), winners[0].0);
}

#[test]
fn cancelled_hooks_release_their_lease_and_tokens_never_target_a_new_hook() {
    for agent in AGENTS {
        a_cancelled_hook_cannot_be_answered(agent);
    }
}
fn a_cancelled_hook_cannot_be_answered(agent: &str) {
    let dir = tempfile::tempdir().unwrap();
    let mut hook = start_agent(dir.path(), agent, "10", &payload_for(agent));
    let old = pending(dir.path());
    hook.0.as_mut().unwrap().kill().unwrap();
    hook.0.as_mut().unwrap().wait().unwrap();
    assert_eq!(list(dir.path())["requests"], json!([]));
    assert!(!resolve(dir.path(), &old, "allow").status.success());
    let hook = start_agent(dir.path(), agent, "10", &payload_for(agent));
    let fresh = pending(dir.path());
    assert_ne!(old["id"], fresh["id"]);
    assert_ne!(old["expectedHash"], fresh["expectedHash"]);
    assert!(!resolve(dir.path(), &old, "allow").status.success());
    assert!(resolve(dir.path(), &fresh, "deny").status.success());
    assert_eq!(behavior_of(agent, &hook.finish()), "deny");
}

#[test]
fn timeout_denies_and_invalid_payloads_do_not_create_state() {
    let dir = tempfile::tempdir().unwrap();
    let started = Instant::now();
    let hook = start(dir.path(), "1");
    let output = hook.finish();
    assert!(started.elapsed() >= Duration::from_millis(900));
    assert!(started.elapsed() < Duration::from_secs(5));
    assert!(output.status.success());
    assert_eq!(
        serde_json::from_slice::<Value>(&output.stdout).unwrap()["hookSpecificOutput"]["decision"]
            ["behavior"],
        "deny"
    );
    assert_eq!(list(dir.path())["requests"], json!([]));
    for invalid in [
        json!({"hook_event_name":"PreToolUse"}),
        json!({"hook_event_name":"PermissionRequest","session_id":"s","cwd":"/w","tool_name":"Bash","tool_input":{"command":"x".repeat(16385)}}),
    ] {
        let path = dir.path().join("invalid-state");
        let output = run(
            &path,
            &["approval-request", "--agent", "claude"],
            &serde_json::to_vec(&invalid).unwrap(),
        );
        assert!(!output.status.success());
        assert!(output.stdout.is_empty());
        assert!(!path.exists());
    }
}

#[test]
fn expired_tokens_are_rejected_even_while_the_originating_lease_is_held() {
    use chrono::{Duration as ChronoDuration, SecondsFormat, Utc};
    use lazysh_agent::approvals::Request;
    use sha2::{Digest, Sha256};

    let dir = tempfile::tempdir().unwrap();
    assert_eq!(list(dir.path())["requests"], json!([]));
    let database = rusqlite::Connection::open(dir.path().join("approvals/events.sqlite3")).unwrap();
    // Hold native leases ourselves so scheduling cannot close a short-lived hook
    // before the resolver checks expiry. Both rows have valid identity hashes.
    for expired in [false, true] {
        let now = Utc::now();
        let created = now - ChronoDuration::seconds(2);
        let expires = now + ChronoDuration::seconds(if expired { -1 } else { 60 });
        let mut request = Request {
            id: uuid::Uuid::new_v4().to_string(),
            expected_hash: String::new(),
            agent: "claude",
            session_id: "session-one".into(),
            project: "/work/project".into(),
            pane_id: Some("%7".into()),
            pane_server: None,
            pane_server_instance: None,
            tool_name: "Bash".into(),
            tool_input: payload()["tool_input"].clone(),
            options: vec![],
            account_dir: None,
            created_at: created.to_rfc3339_opts(SecondsFormat::Millis, true),
            expires_at: expires.to_rfc3339_opts(SecondsFormat::Millis, true),
        };
        request.expected_hash = format!(
            "{:x}",
            Sha256::digest(serde_json::to_vec(&request).unwrap())
        );
        let lease = tempfile::NamedTempFile::new_in(dir.path().join("approvals"))
            .unwrap()
            .persist(dir.path().join(format!("approvals/{}.lease", request.id)))
            .unwrap();
        lease.try_lock().unwrap();
        database.execute(
            "INSERT INTO approvals(id,hash,session_id,project,pane_id,tool_name,tool_input,created,expires) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
            rusqlite::params![request.id, request.expected_hash, request.session_id, request.project, request.pane_id, request.tool_name, request.tool_input.to_string(), created.timestamp_millis(), expires.timestamp_millis()],
        ).unwrap();
        let output = resolve(
            dir.path(),
            &serde_json::to_value(&request).unwrap(),
            "allow",
        );
        // Explicitly unlock even if a spawned process briefly inherited the fd.
        lease.unlock().unwrap();
        assert_eq!(output.status.success(), !expired);
        if expired {
            assert!(output.stdout.is_empty());
        } else {
            assert_eq!(
                serde_json::from_slice::<Value>(&output.stdout).unwrap(),
                json!({"schemaVersion":1,"accepted":true})
            );
        }
    }
}

#[test]
fn config_is_an_opt_in_fragment_with_no_settings_mutation() {
    for agent in AGENTS {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("unused");
        let output = run(&path, &["approval-config", "--agent", agent], b"");
        assert!(output.status.success());
        assert!(!path.exists());
        let fragment: Value = serde_json::from_slice(&output.stdout).unwrap();
        // Only the permission event: a pre-tool hook would run before every tool.
        assert_eq!(fragment["hooks"].as_object().unwrap().len(), 1);
        // Run the pasted entry the way the agent does, with the payload on stdin: it must wait for the request of
        // that agent and outlive its own deadline.
        let (program, args, seconds, agent_timeout) = hook_launch(&fragment, agent);
        assert!(agent_timeout > seconds);
        let binary = Path::new(env!("CARGO_BIN_EXE_lazysh-agent"))
            .parent()
            .unwrap();
        let path_var = format!("{}:{}", binary.display(), std::env::var("PATH").unwrap());
        let mut launched = Command::new(program);
        launched
            .args(args)
            .env("LAZYSH_STATE_DIR", dir.path())
            .env("TMUX_PANE", "%7")
            .env("PATH", path_var);
        let hook = spawn_hook(launched, &payload_for(agent));
        let request = pending(dir.path());
        assert_eq!(request["agent"], agent);
        assert!(resolve(dir.path(), &request, "deny").status.success());
        assert_eq!(behavior_of(agent, &hook.finish()), "deny");
    }
}
/// A printed fragment as its agent launches it: the program and arguments, the seconds the hook waits for a decision
/// and the agent's own timeout for the hook. Claude Code and Codex give a command string to a shell; Copilot runs
/// `exec` with `args` and no shell.
fn hook_launch(fragment: &Value, agent: &str) -> (String, Vec<String>, u64, u64) {
    let wait = |words: &[String]| -> u64 {
        let at = words
            .iter()
            .position(|word| word.starts_with("--timeout-seconds"));
        words[at.unwrap() + 1].trim().parse().unwrap()
    };
    if agent == "copilot" {
        assert_eq!(fragment["version"], 1);
        let hook = &fragment["hooks"]["permissionRequest"][0];
        assert_eq!(hook["type"], "command");
        let args: Vec<String> = serde_json::from_value(hook["args"].clone()).unwrap();
        let seconds = wait(&args);
        return (
            hook["exec"].as_str().unwrap().into(),
            args,
            seconds,
            hook["timeoutSec"].as_u64().unwrap(),
        );
    }
    let hook = &fragment["hooks"]["PermissionRequest"][0]["hooks"][0];
    let command = hook["command"].as_str().unwrap();
    let words: Vec<String> = command.split_whitespace().map(str::to_owned).collect();
    let seconds = wait(&words);
    (
        "sh".into(),
        vec!["-c".into(), command.into()],
        seconds,
        hook["timeout"].as_u64().unwrap(),
    )
}

#[test]
fn listing_refuses_modified_tool_content_instead_of_showing_it_with_an_old_hash() {
    let dir = tempfile::tempdir().unwrap();
    let hook = start(dir.path(), "10");
    let request = pending(dir.path());
    let db = rusqlite::Connection::open(dir.path().join("approvals/events.sqlite3")).unwrap();
    db.execute(
        "UPDATE approvals SET tool_input=?1 WHERE id=?2",
        rusqlite::params![
            "{\"command\":\"something else\"}",
            request["id"].as_str().unwrap()
        ],
    )
    .unwrap();
    let output = run(dir.path(), &["approval-list"], b"");
    assert!(!output.status.success());
    assert!(output.stdout.is_empty());
    drop(hook);
    assert_eq!(list(dir.path())["requests"], json!([]));
}

#[cfg(unix)]
#[test]
fn lease_links_are_rejected_without_reading_or_removing_the_target() {
    let dir = tempfile::tempdir().unwrap();
    let hook = start(dir.path(), "10");
    let request = pending(dir.path());
    let lease = dir
        .path()
        .join("approvals")
        .join(format!("{}.lease", request["id"].as_str().unwrap()));
    let outside = dir.path().join("outside");
    fs::write(&outside, b"SECRET_FILE").unwrap();
    fs::remove_file(&lease).unwrap();
    std::os::unix::fs::symlink(&outside, &lease).unwrap();
    let output = resolve(dir.path(), &request, "allow");
    assert!(!output.status.success());
    assert!(output.stdout.is_empty());
    assert_eq!(fs::read(&outside).unwrap(), b"SECRET_FILE");
    drop(hook);
}

fn suggested() -> Value {
    let mut request = payload();
    request["permission_suggestions"] = json!([
        {"type":"addRules","rules":[{"toolName":"Bash","ruleContent":"echo PRIVATE_APPROVAL_TOOL_INPUT_MARKER","extra":1}],"behavior":"allow","destination":"localSettings","extra":true},
        {"type":"addRules","rules":[{"toolName":"Bash"}],"behavior":"deny","destination":"localSettings"},
        {"type":"setMode","mode":"bypassPermissions","destination":"session"},
        {"type":"setMode","mode":"acceptEdits","destination":"session"},
        {"type":"replaceRules","rules":[{"toolName":"Bash"}],"behavior":"allow","destination":"userSettings"},
        {"type":"addDirectories","directories":["/work/shared"],"destination":"projectSettings"},
        {"type":"addRules","rules":[{"toolName":"Bash"}],"behavior":"allow","destination":"elsewhere"}
    ]);
    request
}

#[test]
fn suggested_permission_updates_are_listed_and_an_allow_returns_exactly_the_chosen_one() {
    let dir = tempfile::tempdir().unwrap();
    let hook = start_with(dir.path(), "10", &suggested());
    let request = pending(dir.path());
    // Only allow rules, a non-bypass mode and directories survive, rebuilt without unknown fields.
    assert_eq!(
        request["options"],
        json!([
            {"type":"addRules","rules":[{"toolName":"Bash","ruleContent":"echo PRIVATE_APPROVAL_TOOL_INPUT_MARKER"}],"behavior":"allow","destination":"localSettings"},
            {"type":"setMode","mode":"acceptEdits","destination":"session"},
            {"type":"addDirectories","directories":["/work/shared"],"destination":"projectSettings"}
        ])
    );
    // The index must exist, belongs to an allow, and a message belongs to a deny; each refusal leaves it pending.
    for (decision, extra) in [
        ("allow", vec!["--option", "3"]),
        ("deny", vec!["--option", "0"]),
        ("allow", vec!["--message", "no"]),
        ("deny", vec!["--message", "bad\nline"]),
        ("deny", vec!["--message", &"x".repeat(501)]),
    ] {
        let output = resolve_with(dir.path(), &request, decision, &extra);
        assert!(!output.status.success(), "{decision} {extra:?}");
        assert!(output.stdout.is_empty());
    }
    assert_eq!(list(dir.path())["requests"].as_array().unwrap().len(), 1);
    let output = resolve_with(dir.path(), &request, "allow", &["--option", "1"]);
    assert!(output.status.success());
    assert_eq!(
        decision(hook),
        json!({"behavior":"allow","updatedPermissions":[{"type":"setMode","mode":"acceptEdits","destination":"session"}]})
    );
}

#[test]
fn a_plain_allow_adds_no_rule_and_a_deny_message_reaches_the_agent() {
    let dir = tempfile::tempdir().unwrap();
    let hook = start_with(dir.path(), "10", &suggested());
    let request = pending(dir.path());
    assert!(resolve(dir.path(), &request, "allow").status.success());
    assert_eq!(decision(hook), json!({"behavior":"allow"}));
    let hook = start(dir.path(), "10");
    let request = pending(dir.path());
    assert_eq!(request["options"], json!([]));
    let output = resolve_with(
        dir.path(),
        &request,
        "deny",
        &["--message", "Use the staging database instead"],
    );
    assert!(output.status.success());
    assert_eq!(
        decision(hook),
        json!({"behavior":"deny","message":"Use the staging database instead"})
    );
}

#[test]
fn requests_stored_by_an_older_companion_still_resolve() {
    let dir = tempfile::tempdir().unwrap();
    assert_eq!(list(dir.path())["requests"], json!([]));
    let database = rusqlite::Connection::open(dir.path().join("approvals/events.sqlite3")).unwrap();
    database
        .execute_batch(
            "DROP TRIGGER approval_result; ALTER TABLE approvals DROP COLUMN options; ALTER TABLE approvals DROP COLUMN option; ALTER TABLE approvals DROP COLUMN message; ALTER TABLE approvals DROP COLUMN agent;",
        )
        .unwrap();
    drop(database);
    let hook = start_with(dir.path(), "10", &suggested());
    let request = pending(dir.path());
    assert_eq!(request["options"].as_array().unwrap().len(), 3);
    assert_eq!(request["agent"], "claude");
    assert!(
        resolve_with(dir.path(), &request, "allow", &["--option", "0"])
            .status
            .success()
    );
    assert_eq!(decision(hook)["updatedPermissions"][0]["type"], "addRules");
}

#[test]
fn a_codex_or_copilot_decision_carries_only_what_the_agent_accepts() {
    for agent in ["codex", "copilot"] {
        let dir = tempfile::tempdir().unwrap();
        // Claude's suggestions (and Copilot's own, in its spelling) are not offered: Codex fails closed on
        // `updatedPermissions` and Copilot's decision takes a behavior and a message only.
        let mut offered = payload_for(agent);
        offered["permission_suggestions"] = suggested()["permission_suggestions"].clone();
        offered["permissionSuggestions"] = json!([{"type":"addRules","rules":[{"toolName":"bash"}],"behavior":"allow","destination":"session"}]);
        let hook = start_agent(dir.path(), agent, "10", &offered);
        let request = pending(dir.path());
        assert_eq!(request["options"], json!([]));
        assert!(
            !resolve_with(dir.path(), &request, "allow", &["--option", "0"])
                .status
                .success()
        );
        assert!(resolve(dir.path(), &request, "allow").status.success());
        assert_eq!(
            serde_json::from_slice::<Value>(&hook.finish().stdout).unwrap(),
            decision_output(agent, json!({"behavior":"allow"}))
        );
        let hook = start_agent(dir.path(), agent, "10", &payload_for(agent));
        let request = pending(dir.path());
        assert!(resolve_with(
            dir.path(),
            &request,
            "deny",
            &["--message", "Use the staging database"]
        )
        .status
        .success());
        // No `interrupt` for Copilot: a denial never stops the whole agent.
        assert_eq!(
            serde_json::from_slice::<Value>(&hook.finish().stdout).unwrap(),
            decision_output(
                agent,
                json!({"behavior":"deny","message":"Use the staging database"})
            )
        );
    }
}

#[test]
fn prompts_of_every_agent_pending_together_are_each_answered_by_their_own_identity() {
    let dir = tempfile::tempdir().unwrap();
    let claude = start(dir.path(), "10");
    let copilot = start_agent(dir.path(), "copilot", "10", &copilot_payload());
    let first = start_agent(dir.path(), "codex", "10", &codex_payload());
    let second = start_agent(dir.path(), "codex", "10", &codex_payload());
    let claude_request = pending_of(dir.path(), "claude", 1).remove(0);
    let copilot_request = pending_of(dir.path(), "copilot", 1).remove(0);
    let codex_requests = pending_of(dir.path(), "codex", 2);
    // The same session, pane and tool input still make four different requests.
    let ids: std::collections::HashSet<_> = codex_requests
        .iter()
        .chain([&claude_request, &copilot_request])
        .map(|request| request["id"].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(ids.len(), 4);
    // One agent's hash never answers another agent's request, even with the other's id.
    let mut crossed = codex_requests[0].clone();
    crossed["expectedHash"] = claude_request["expectedHash"].clone();
    assert!(!resolve(dir.path(), &crossed, "allow").status.success());
    let mut crossed = copilot_request.clone();
    crossed["expectedHash"] = claude_request["expectedHash"].clone();
    assert!(!resolve(dir.path(), &crossed, "allow").status.success());
    assert!(resolve(dir.path(), &codex_requests[1], "deny")
        .status
        .success());
    assert!(resolve(dir.path(), &copilot_request, "deny")
        .status
        .success());
    assert_eq!(list(dir.path())["requests"].as_array().unwrap().len(), 2);
    assert!(resolve(dir.path(), &claude_request, "allow")
        .status
        .success());
    assert!(resolve(dir.path(), &codex_requests[0], "allow")
        .status
        .success());
    assert_eq!(decision(claude)["behavior"], "allow");
    assert_eq!(behavior_of("copilot", &copilot.finish()), "deny");
    // The two Codex hooks cannot be told apart, but each gets exactly one answer.
    let mut answers = [
        decision(first)["behavior"].clone(),
        decision(second)["behavior"].clone(),
    ];
    answers.sort_by_key(Value::to_string);
    assert_eq!(answers, [json!("allow"), json!("deny")]);
}

#[test]
fn an_expired_codex_or_copilot_request_gives_no_decision_so_the_agent_asks_in_its_own_prompt() {
    for agent in ["codex", "copilot"] {
        let dir = tempfile::tempdir().unwrap();
        let started = Instant::now();
        let output = start_agent(dir.path(), agent, "1", &payload_for(agent)).finish();
        assert!(started.elapsed() >= Duration::from_millis(900), "{agent}");
        assert!(output.status.success(), "{agent}");
        assert!(output.stdout.is_empty(), "{agent}");
        assert_eq!(list(dir.path())["requests"], json!([]));
    }
}

#[test]
fn a_copilot_hook_refuses_input_that_is_not_its_own_permission_request_and_keeps_no_state() {
    let mut other_event = copilot_payload();
    other_event["hookName"] = json!("preToolUse");
    let mut no_tool = copilot_payload();
    no_tool.as_object_mut().unwrap().remove("toolName");
    let mut array_input = copilot_payload();
    array_input["toolInput"] = json!(["echo"]);
    let mut oversized = copilot_payload();
    oversized["toolInput"] = json!({"command":"x".repeat(16385)});
    let mut relative_project = copilot_payload();
    relative_project["cwd"] = json!(7);
    for invalid in [
        // Claude's and Codex's spelling is not Copilot's.
        payload(),
        codex_payload(),
        other_event,
        no_tool,
        array_input,
        oversized,
        relative_project,
    ] {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("invalid-state");
        let output = run(
            &path,
            &["approval-request", "--agent", "copilot"],
            &serde_json::to_vec(&invalid).unwrap(),
        );
        // Copilot treats a failing hook as no decision and keeps its own permission flow.
        assert!(!output.status.success());
        assert_ne!(
            output.status.code(),
            Some(2),
            "Copilot reads exit 2 as a denial"
        );
        assert!(output.stdout.is_empty());
        assert!(!path.exists());
    }
}

#[test]
fn a_waiting_copilot_hook_reports_its_session_as_needing_attention_without_the_tool_input() {
    let dir = tempfile::tempdir().unwrap();
    let hook = start_agent(dir.path(), "copilot", "10", &copilot_payload());
    let request = pending(dir.path());
    let output = run(dir.path(), &["snapshot", "--limit", "5"], b"");
    assert!(output.status.success());
    let snapshot: Value = serde_json::from_slice(&output.stdout).unwrap();
    let row = &snapshot["sessions"][0];
    assert_eq!(row["agent"], "GitHub Copilot CLI");
    assert_eq!(row["sessionId"], "session-one");
    assert_eq!(row["state"], "needs_attention");
    assert_eq!(row["paneId"], "%7");
    assert!(!String::from_utf8_lossy(&output.stdout).contains("PRIVATE_APPROVAL_TOOL_INPUT_MARKER"));
    assert!(resolve(dir.path(), &request, "deny").status.success());
    hook.finish();
}

/// A `herdr` that lists exactly these sessions, as `herdr session list --json` does; returns the `PATH` that finds it.
#[cfg(unix)]
fn fake_herdr(directory: &Path, sessions: &Value) -> String {
    use std::os::unix::fs::PermissionsExt;
    let bin = directory.join("bin");
    fs::create_dir_all(&bin).unwrap();
    let script = bin.join("herdr");
    fs::write(
        &script,
        format!("#!/bin/sh\n[ \"$*\" = 'session list --json' ] || exit 1\ncat <<'JSON'\n{sessions}\nJSON\n"),
    )
    .unwrap();
    fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();
    format!("{}:{}", bin.display(), std::env::var("PATH").unwrap())
}
#[cfg(unix)]
fn herdr_pane<'a>(path: &'a str, pane: &'a str) -> Vec<(&'a str, &'a str)> {
    vec![
        ("HERDR_ENV", "1"),
        ("HERDR_PANE_ID", pane),
        ("HERDR_SOCKET_PATH", "/run/herdr/work.sock"),
        ("PATH", path),
    ]
}
#[cfg(unix)]
fn herdr_sessions() -> Value {
    json!({"sessions":[
        {"default":true,"name":"default","running":true,"socket_path":"/run/herdr/default.sock"},
        {"default":false,"name":"work","running":true,"socket_path":"/run/herdr/work.sock"}
    ]})
}

#[cfg(unix)]
#[test]
fn a_zellij_or_herdr_pane_is_bound_into_the_decision_and_no_other_pane_can_answer_it() {
    let dir = tempfile::tempdir().unwrap();
    let path = fake_herdr(dir.path(), &herdr_sessions());
    let zellij = vec![("ZELLIJ_SESSION_NAME", "work"), ("ZELLIJ_PANE_ID", "3")];
    for (pane, identity, others) in [
        (
            zellij,
            "zellij:work:3",
            vec!["zellij:work:4", "zellij:other:3", "%3", "herdr:work:w3V:p1"],
        ),
        (
            herdr_pane(&path, "w3V:p1"),
            "herdr:work:w3V:p1",
            vec![
                "herdr:work:w3V:p2",
                "herdr:work:w4V:p1",
                "herdr:default:w3V:p1",
                "%1",
                "zellij:work:3",
                "herdr:work:w3V:p1:x",
            ],
        ),
    ] {
        let state = dir.path().join(identity.replace(':', "-"));
        let hook = start_in(&state, "claude", "10", &payload(), &pane);
        let request = pending(&state);
        assert_eq!(request["paneId"], identity);
        // A pane replaced by another pane (or session) of the same multiplexer, another multiplexer and no pane all fail closed.
        for other in others.iter().map(|other| json!(other)).chain([Value::Null]) {
            let mut altered = request.clone();
            altered["paneId"] = other;
            let output = resolve(&state, &altered, "allow");
            assert!(!output.status.success(), "{altered}");
            assert!(output.stdout.is_empty());
        }
        assert_eq!(list(&state)["requests"].as_array().unwrap().len(), 1);
        // The board row is named as its lifecycle hooks name it: by a Zellij pane, never by a Herdr one.
        let board: Value = serde_json::from_slice(&run(&state, &["snapshot"], b"").stdout).unwrap();
        assert_eq!(
            board["sessions"][0]["paneId"],
            if identity.starts_with("herdr:") {
                Value::Null
            } else {
                json!(identity)
            }
        );
        assert!(resolve(&state, &request, "allow").status.success());
        assert_eq!(decision(hook), json!({"behavior":"allow"}));
        assert!(!resolve(&state, &request, "allow").status.success());
    }
}

#[cfg(unix)]
#[test]
fn a_herdr_pane_that_cannot_be_named_exactly_is_listed_without_a_pane_that_no_pane_id_answers() {
    let dir = tempfile::tempdir().unwrap();
    let work = |running: bool, name: &str| json!({"default":false,"name":name,"running":running,"socket_path":"/run/herdr/work.sock"});
    let missing = dir.path().join("empty");
    fs::create_dir_all(&missing).unwrap();
    // Each case lists a different set of sessions (or none), then breaks the pane's own environment.
    for (index, (sessions, pane_id, env_value)) in [
        (json!({"sessions":[work(false, "work")]}), "w3V:p1", "1"),
        (json!({"sessions":[]}), "w3V:p1", "1"),
        (
            json!({"sessions":[work(true, "work"), work(true, "other")]}),
            "w3V:p1",
            "1",
        ),
        (json!({"sessions":[work(true, "bad:name")]}), "w3V:p1", "1"),
        (json!({"sessions":[work(true, "work")]}), "p1", "1"),
        (json!({"sessions":[work(true, "work")]}), "w3V:p1", "0"),
        (json!({"nope":true}), "w3V:p1", "1"),
    ]
    .into_iter()
    .enumerate()
    {
        let path = fake_herdr(&dir.path().join(index.to_string()), &sessions);
        let mut pane = herdr_pane(&path, pane_id);
        pane[0].1 = env_value;
        let state = dir.path().join(format!("state-{index}"));
        let hook = start_in(&state, "claude", "10", &payload(), &pane);
        let request = pending(&state);
        assert_eq!(request["paneId"], Value::Null, "case {index}");
        let mut invented = request.clone();
        invented["paneId"] = json!("herdr:work:w3V:p1");
        assert!(!resolve(&state, &invented, "allow").status.success());
        assert!(resolve(&state, &request, "deny").status.success());
        assert_eq!(decision(hook)["behavior"], "deny");
    }
    // No herdr binary at all fails closed the same way.
    let pane = herdr_pane(missing.to_str().unwrap(), "w3V:p1");
    let hook = start_in(
        &dir.path().join("state-none"),
        "claude",
        "10",
        &payload(),
        &pane,
    );
    assert_eq!(
        pending(&dir.path().join("state-none"))["paneId"],
        Value::Null
    );
    drop(hook);
}

#[cfg(unix)]
#[test]
fn tmux_names_the_pane_before_zellij_and_herdr_and_a_malformed_tmux_pane_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    let path = fake_herdr(dir.path(), &herdr_sessions());
    let mut pane = herdr_pane(&path, "w3V:p1");
    pane.extend([
        ("ZELLIJ_SESSION_NAME", "work"),
        ("ZELLIJ_PANE_ID", "3"),
        ("TMUX_PANE", "%9"),
    ]);
    let hook = start_in(dir.path(), "claude", "10", &payload(), &pane);
    assert_eq!(pending(dir.path())["paneId"], "%9");
    drop(hook);
    let refused = dir.path().join("refused");
    let output = start_in(
        &refused,
        "claude",
        "10",
        &payload(),
        &[("TMUX_PANE", "7;cmd")],
    )
    .finish();
    assert!(!output.status.success());
    assert!(output.stdout.is_empty());
    assert!(!refused.exists());
}

/// The results `approval-history` prints, newest first.
fn history(directory: &Path) -> Vec<Value> {
    let output = run(directory, &["approval-history"], b"");
    assert!(output.status.success());
    let text = String::from_utf8(output.stdout).unwrap();
    assert!(!text.contains("PRIVATE_APPROVAL_TOOL_INPUT_MARKER"));
    serde_json::from_str::<Value>(&text).unwrap()["results"]
        .as_array()
        .unwrap()
        .clone()
}
#[test]
fn an_approval_dialog_the_client_answered_is_listed_under_its_session_and_pane() {
    let dir = tempfile::tempdir().unwrap();
    // The hook report that names the session's project.
    let mut report = payload();
    report["hook_event_name"] = json!("UserPromptSubmit");
    report["prompt"] = json!("go");
    assert!(run(
        dir.path(),
        &["ingest", "--agent", "codex"],
        &serde_json::to_vec(&report).unwrap()
    )
    .status
    .success());
    let hash = "A".repeat(64);
    let record = |agent: &str, pane: &str, hash: &str| {
        run(
            dir.path(),
            &[
                "approval-record",
                "--agent",
                agent,
                "--session-id=session-one",
                &format!("--pane-id={pane}"),
                "--expected-hash",
                hash,
                "--decision",
                "deny",
            ],
            b"",
        )
        .status
        .success()
    };
    assert!(record("codex", "%7", &hash));
    for (agent, pane, hash) in [
        ("other", "%7", hash.as_str()),
        ("codex", "%7;cmd", hash.as_str()),
        ("codex", "%7", "abc"),
    ] {
        assert!(!record(agent, pane, hash), "{agent} {pane} {hash}");
    }
    let results = history(dir.path());
    assert_eq!(results.len(), 1, "{results:?}");
    let row = &results[0];
    assert_eq!(
        json!([
            row["agent"],
            row["sessionId"],
            row["project"],
            row["paneId"],
            row["toolName"],
            row["result"],
            row["expectedHash"]
        ]),
        json!([
            "codex",
            "session-one",
            "/work/project",
            "%7",
            "dialog",
            "deny",
            "a".repeat(64)
        ])
    );
}

#[test]
fn every_ended_request_records_its_result_once_without_the_tool_input() {
    let dir = tempfile::tempdir().unwrap();
    for decision_name in ["allow", "deny"] {
        let hook = start(dir.path(), "30");
        let request = pending(dir.path());
        assert!(resolve(dir.path(), &request, decision_name)
            .status
            .success());
        decision(hook);
        assert!(!resolve(dir.path(), &request, decision_name)
            .status
            .success());
        let latest = history(dir.path()).remove(0);
        for field in ["id", "expectedHash", "agent", "sessionId", "toolName"] {
            assert_eq!(latest[field], request[field], "{field}");
        }
        assert_eq!(latest["result"], decision_name);
        assert!(latest["endedAt"].is_string());
    }
    decision(start(dir.path(), "1"));
    let cancelled = start(dir.path(), "30");
    pending(dir.path());
    drop(cancelled);
    let results: Vec<_> = history(dir.path())
        .iter()
        .map(|result| result["result"].clone())
        .collect();
    assert_eq!(results, ["withdrawn", "expired", "deny", "allow"]);
}
#[test]
fn the_result_record_keeps_only_the_latest_five_hundred() {
    let dir = tempfile::tempdir().unwrap();
    assert!(history(dir.path()).is_empty());
    rusqlite::Connection::open(dir.path().join("approvals/events.sqlite3"))
        .unwrap()
        .execute_batch("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<500)
            INSERT INTO approval_results SELECT 'old-'||i,'hash','claude','session','/p',NULL,'Bash','allow',0 FROM n;")
        .unwrap();
    decision(start(dir.path(), "1"));
    let output = run(dir.path(), &["approval-history", "--limit", "500"], b"");
    let value: Value = serde_json::from_slice(&output.stdout).unwrap();
    let results = value["results"].as_array().unwrap();
    assert_eq!(results.len(), 500);
    assert_eq!(results[0]["result"], "expired");
    assert_eq!(results[499]["id"], "old-2");
}

/// The listing names the usage entry that reads the hook agent's own login, and nothing when the agent spends
/// something else. The directory itself never leaves the host.
#[cfg(target_os = "linux")]
#[test]
fn a_listed_request_names_the_usage_entry_of_the_login_it_spends_and_no_other() {
    let home = tempfile::tempdir().unwrap();
    let path = |name: &str| home.path().join(name).to_str().unwrap().to_owned();
    for directory in [
        ".claude",
        ".codex",
        "work",
        "helper",
        "second",
        "proxied",
        "unlisted",
        ".config/lazysh",
    ] {
        fs::create_dir_all(path(directory)).unwrap();
    }
    fs::write(
        path(".config/lazysh/account-usage.toml"),
        format!(
            "[[anthropic.accounts]]\nlabel = \"work\"\ncredentials_path = \"{}\"\n\
             [[anthropic.accounts]]\nlabel = \"helper\"\ncredentials_path = \"{}\"\n\
             [[openai.accounts]]\nlabel = \"second\"\ncodex_auth_path = \"{}\"\n\
             [[openai.accounts]]\nlabel = \"proxied\"\ncodex_auth_path = \"{}\"\n",
            path("work/.credentials.json"),
            path("helper/.credentials.json"),
            path("second/auth.json"),
            path("proxied/auth.json"),
        ),
    )
    .unwrap();
    fs::write(
        path("helper/settings.json"),
        r#"{"apiKeyHelper":"/bin/key"}"#,
    )
    .unwrap();
    fs::write(path("proxied/config.toml"), "model_provider = \"ollama\"\n").unwrap();
    let (work, helper) = (path("work"), path("helper"));
    let (second, proxied, unlisted) = (path("second"), path("proxied"), path("unlisted"));
    type Case<'a> = (&'a str, Vec<(&'a str, &'a str)>, Option<&'a str>);
    let cases: [Case; 10] = [
        ("claude", vec![], Some("anthropic")),
        (
            "claude",
            vec![("CLAUDE_CONFIG_DIR", &work)],
            Some("anthropic@work"),
        ),
        ("claude", vec![("CLAUDE_CONFIG_DIR", &helper)], None),
        ("claude", vec![("CLAUDE_CONFIG_DIR", &unlisted)], None),
        ("claude", vec![("ANTHROPIC_API_KEY", "fixture")], None),
        ("codex", vec![], Some("openai")),
        (
            "codex",
            vec![("CODEX_HOME", &second)],
            Some("openai@second"),
        ),
        ("codex", vec![("CODEX_HOME", &proxied)], None),
        (
            "codex",
            vec![("OPENAI_BASE_URL", "http://127.0.0.1:1")],
            None,
        ),
        ("copilot", vec![], None),
    ];
    let (user, config) = (path(""), path(".config"));
    for (agent, environment, expected) in cases {
        let state = tempfile::tempdir().unwrap();
        let mut own = vec![
            ("HOME", user.as_str()),
            ("XDG_CONFIG_HOME", config.as_str()),
        ];
        own.extend(environment.iter().copied());
        let _hook = start_in(state.path(), agent, "30", &payload_for(agent), &own);
        let deadline = Instant::now() + Duration::from_secs(10);
        let request = loop {
            // The listing runs as the host's companion does, without the hook's own variables.
            let output = process::run(
                command(state.path())
                    .env("HOME", &user)
                    .env("XDG_CONFIG_HOME", &config)
                    .arg("approval-list"),
                b"",
            );
            let listed: Value = serde_json::from_slice(&output.stdout).unwrap_or_default();
            if let Some(request) = listed["requests"].get(0) {
                break request.clone();
            }
            assert!(Instant::now() < deadline, "no request for {agent}");
            thread::sleep(Duration::from_millis(20));
        };
        assert_eq!(
            request["usageAccount"].as_str(),
            expected,
            "{agent} {environment:?}"
        );
        assert!(request.get("accountDir").is_none(), "{request}");
        let home = user.trim_end_matches('/');
        assert!(!request.to_string().contains(home), "{request}");
    }
}
