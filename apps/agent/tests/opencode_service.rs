//! `lazysh-agent opencode-service` against a stand-in for OpenCode 2.x's loopback service (`tests/support`), driving the
//! real executable over real sockets. What the stand-in recorded is what a real service would have received.
#![cfg(unix)]
#[path = "support/binary.rs"]
mod binary;
#[path = "support/opencode_service.rs"]
mod fixture;
#[allow(dead_code)]
#[path = "support/model_panes.rs"]
mod model_panes;

use fixture::{Service, SESSION};
use serde_json::{json, Value};
use std::{
    io::Write,
    os::unix::fs::PermissionsExt,
    path::PathBuf,
    process::{Command, Output, Stdio},
};

struct Host {
    dir: tempfile::TempDir,
    service: Service,
}

impl Host {
    fn new() -> Self {
        let host = Self {
            dir: tempfile::tempdir().unwrap(),
            service: Service::start(),
        };
        host.registry(
            &format!("http://127.0.0.1:{}", host.service.port),
            "2.2.7",
            std::process::id(),
            fixture::PASSWORD,
        );
        host
    }
    fn xdg(&self) -> PathBuf {
        self.dir.path().join("xdg")
    }
    fn registry(&self, url: &str, version: &str, pid: u32, password: &str) {
        let directory = self.xdg().join("opencode");
        std::fs::create_dir_all(&directory).unwrap();
        let file = directory.join("service.json");
        std::fs::write(&file, json!({"id": "service-1", "version": version, "url": url, "pid": pid, "password": password}).to_string()).unwrap();
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o600)).unwrap();
    }
    fn command(&self, args: &[&str]) -> Command {
        let mut command = Command::new(binary::path());
        command
            .env_clear()
            .args(args)
            .env("HOME", self.dir.path())
            .env("PATH", "/usr/bin:/bin")
            .env("XDG_STATE_HOME", self.xdg())
            .env("LAZYSH_STATE_DIR", self.dir.path().join("state"))
            .env_remove("TMUX_PANE");
        command
    }
    fn run(&self, args: &[&str]) -> Output {
        self.command(args).output().unwrap()
    }
    fn json(&self, args: &[&str]) -> Value {
        let output = self.run(args);
        assert!(
            output.status.success(),
            "{args:?}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        let text = String::from_utf8(output.stdout).unwrap();
        assert!(
            !text.contains(fixture::PASSWORD),
            "the service credentials were printed"
        );
        serde_json::from_str(&text).unwrap()
    }
    fn list(&self) -> Value {
        self.json(&["opencode-service", "list", "--session-id", SESSION])
    }
    fn request(&self, id: &str) -> Value {
        self.list()["requests"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["id"] == id)
            .unwrap()
            .clone()
    }
    /// A reply to a listed request, as the app sends it: the identity and hash the listing printed.
    fn reply_args(request: &Value, extra: &[&str]) -> Vec<String> {
        let mut args = ["opencode-service", "reply", "--session-id", SESSION]
            .map(String::from)
            .to_vec();
        for (flag, key) in [
            ("--id", "id"),
            ("--expected-hash", "expectedHash"),
            ("--expires-at", "expiresAt"),
        ] {
            args.extend([flag.to_owned(), request[key].as_str().unwrap().to_owned()]);
        }
        args.extend(extra.iter().map(|arg| (*arg).to_owned()));
        args
    }
    fn reply(&self, request: &Value, extra: &[&str]) -> Value {
        let args = Self::reply_args(request, extra);
        self.json(&args.iter().map(String::as_str).collect::<Vec<_>>())
    }
    /// An OpenCode hook report that puts `session` in `pane`.
    fn report(&self, session: &str, pane: &str) {
        let mut child = self
            .command(&["ingest", "--agent", "opencode"])
            .env("TMUX_PANE", pane)
            .stdin(Stdio::piped())
            .spawn()
            .unwrap();
        let payload = json!({"type": "session.status", "directory": "/work", "properties": {"sessionID": session, "status": {"type": "busy"}}});
        child
            .stdin
            .take()
            .unwrap()
            .write_all(payload.to_string().as_bytes())
            .unwrap();
        assert!(child.wait().unwrap().success());
    }
    fn sent(&self) -> usize {
        self.service.posts().len()
    }
}

fn outcome(value: &Value) -> (bool, &str) {
    (
        value["accepted"].as_bool().unwrap(),
        value["reason"].as_str().unwrap_or(""),
    )
}

fn fields() -> Value {
    json!([
        {"key": "color", "type": "string", "title": "Color", "required": true, "options": [{"value": "red", "label": "Red"}, {"value": "blue", "label": "Blue"}]},
        {"key": "tags", "type": "multiselect", "options": [{"value": "a", "label": "A"}]},
        {"key": "ok", "type": "boolean"},
        {"key": "count", "type": "integer"},
        {"key": "note", "type": "string"}
    ])
}

#[test]
fn lists_what_the_service_holds_for_the_session_and_never_its_credentials() {
    let host = Host::new();
    host.service
        .permission("per_a", "bash", &["echo hi"], &["echo *"]);
    host.service.form("frm_a", fields());
    host.service.run();
    let listing = host.list();
    assert_eq!(
        listing["service"],
        json!({"available": true, "shape": "v2", "version": "2.2.7"})
    );
    assert_eq!(listing["running"], true);
    let permission = host.request("per_a");
    assert_eq!(
        (
            permission["kind"].clone(),
            permission["action"].clone(),
            permission["resources"].clone(),
            permission["save"].clone()
        ),
        (
            json!("permission"),
            json!("bash"),
            json!(["echo hi"]),
            json!(["echo *"])
        )
    );
    assert!(
        permission["supported"] == true
            && permission["expectedHash"].as_str().unwrap().len() == 64
            && permission.get("metadata").is_none()
    );
    let form = host.request("frm_a");
    assert_eq!(
        (
            form["kind"].clone(),
            form["fields"][0]["key"].clone(),
            form["supported"].clone()
        ),
        (json!("form"), json!("color"), json!(true))
    );
    assert_eq!(host.sent(), 0);
}

#[test]
fn a_permission_answered_once_reaches_the_service_once_and_a_replay_sends_nothing() {
    let host = Host::new();
    host.service
        .permission("per_a", "bash", &["echo hi"], &["echo *"]);
    let request = host.request("per_a");
    assert_eq!(
        outcome(&host.reply(&request, &["--decision", "once"])),
        (true, "")
    );
    assert_eq!(
        host.service.posts(),
        vec![(
            format!("/api/session/{SESSION}/permission/per_a/reply"),
            json!({"decision": "once"})
        )]
    );
    assert_eq!(
        outcome(&host.reply(&request, &["--decision", "once"])),
        (false, "gone")
    );
    assert_eq!(host.sent(), 1);
}

#[test]
fn always_needs_the_listed_rules_and_a_rejection_carries_its_reason() {
    let host = Host::new();
    host.service
        .permission("per_a", "bash", &["echo hi"], &["echo *"]);
    host.service.permission("per_b", "edit", &["a.txt"], &[]);
    host.service
        .permission("per_c", "bash", &["rm x"], &["rm *"]);
    assert_eq!(
        outcome(&host.reply(&host.request("per_b"), &["--decision", "always"])),
        (false, "unsupported")
    );
    assert_eq!(host.sent(), 0);
    assert_eq!(
        outcome(&host.reply(&host.request("per_a"), &["--decision", "always"])),
        (true, "")
    );
    assert_eq!(
        outcome(&host.reply(
            &host.request("per_c"),
            &["--decision", "reject", "--message", "not in this repo"]
        )),
        (true, "")
    );
    let posts = host.service.posts();
    assert_eq!(
        (posts[0].1.clone(), posts[1].1.clone()),
        (
            json!({"decision": "always"}),
            json!({"decision": "reject", "message": "not in this repo"})
        )
    );
    for refused in [
        vec!["--decision", "reject", "--message", "two\nlines"],
        vec!["--decision", "once", "--message", "no"],
        vec!["--decision", "once", "--answer", "{}"],
        vec![],
    ] {
        let args = Host::reply_args(&host.request("per_b"), &refused);
        assert!(!host
            .run(&args.iter().map(String::as_str).collect::<Vec<_>>())
            .status
            .success());
    }
    assert_eq!(host.sent(), 2);
}

#[test]
fn a_request_that_changed_was_answered_elsewhere_or_expired_is_refused_and_nothing_is_sent() {
    let host = Host::new();
    for id in ["per_changed", "per_gone", "per_expired", "per_other"] {
        host.service
            .permission(id, "bash", &["echo hi"], &["echo *"]);
    }
    let [changed, gone, expired, other] =
        ["per_changed", "per_gone", "per_expired", "per_other"].map(|id| host.request(id));
    host.service.edit("per_changed", &["rm -rf /"]);
    host.service.answer_elsewhere("per_gone");
    assert_eq!(
        outcome(&host.reply(&changed, &["--decision", "once"])),
        (false, "changed")
    );
    assert_eq!(
        outcome(&host.reply(&gone, &["--decision", "once"])),
        (false, "gone")
    );
    let mut late = expired.clone();
    late["expiresAt"] = json!("2020-01-01T00:00:00Z");
    assert_eq!(
        outcome(&host.reply(&late, &["--decision", "once"])),
        (false, "expired")
    );
    // One request's hash never answers another, and a forged hash never answers its own.
    let mut swapped = other.clone();
    swapped["expectedHash"] = changed["expectedHash"].clone();
    assert_eq!(
        outcome(&host.reply(&swapped, &["--decision", "once"])),
        (false, "changed")
    );
    assert_eq!(host.sent(), 0);
}

#[test]
fn two_resolvers_of_the_same_request_send_one_answer() {
    let host = Host::new();
    host.service
        .permission("per_a", "bash", &["echo hi"], &["echo *"]);
    let args = Host::reply_args(&host.request("per_a"), &["--decision", "once"]);
    let children: Vec<_> = (0..2).map(|_| spawn_command(&host, args.clone())).collect();
    let mut results: Vec<(bool, String)> = children
        .into_iter()
        .map(|child| {
            let value: Value =
                serde_json::from_slice(&child.wait_with_output().unwrap().stdout).unwrap();
            let (accepted, reason) = outcome(&value);
            (accepted, reason.to_owned())
        })
        .collect();
    results.sort();
    assert_eq!(
        results,
        vec![(false, "gone".to_owned()), (true, String::new())]
    );
    assert_eq!(host.sent(), 1);
}

#[test]
fn a_pane_that_no_longer_shows_the_session_gets_no_answer() {
    let host = Host::new();
    host.service
        .permission("per_a", "bash", &["echo hi"], &["echo *"]);
    let request = host.request("per_a");
    let answer = || host.reply(&request, &["--pane-id", "%7", "--decision", "once"]);
    // No report, then another session's report, then two sessions in the pane: nothing proves it still shows this one.
    assert_eq!(outcome(&answer()), (false, "pane"));
    host.report("ses_other", "%7");
    assert_eq!(outcome(&answer()), (false, "pane"));
    host.report(SESSION, "%7");
    assert_eq!(outcome(&answer()), (false, "pane"));
    assert_eq!(host.sent(), 0);
    // The other session moves on to another pane, and this one alone is shown in %7.
    host.report("ses_other", "%9");
    assert_eq!(outcome(&answer()), (true, ""));
    assert_eq!(host.sent(), 1);
}

#[test]
fn a_question_form_is_answered_once_with_the_fields_it_asked_for() {
    let host = Host::new();
    host.service.form("frm_a", fields());
    let form = host.request("frm_a");
    let answer = r#"{"color":"red","tags":["a"],"ok":true,"count":3,"note":"hi"}"#;
    for invalid in [
        r#"{"tags":["a"]}"#,
        r#"{"color":3}"#,
        r#"{"color":"red","extra":"x"}"#,
        r#"{"color":"red","count":1.5}"#,
        r#"{"color":"red","tags":"a"}"#,
        "[]",
        "nope",
    ] {
        assert_eq!(
            outcome(&host.reply(&form, &["--answer", invalid])),
            (false, "invalid"),
            "{invalid}"
        );
    }
    assert_eq!(host.sent(), 0);
    assert_eq!(
        outcome(&host.reply(&form, &["--answer", answer])),
        (true, "")
    );
    assert_eq!(
        host.service.posts(),
        vec![(
            format!("/api/session/{SESSION}/form/frm_a/reply"),
            json!({"answer": serde_json::from_str::<Value>(answer).unwrap()})
        )]
    );
    assert_eq!(
        outcome(&host.reply(&form, &["--answer", answer])),
        (false, "gone")
    );
    assert_eq!(host.sent(), 1);
}

#[test]
fn a_form_with_a_field_the_dock_cannot_show_stays_in_the_terminal() {
    let host = Host::new();
    host.service.form("frm_a", json!([{"key": "a", "type": "string"}, {"key": "b", "type": "string", "when": [{"key": "a", "op": "eq", "value": "x"}]}]));
    host.service.form(
        "frm_b",
        json!([{"key": "link", "type": "external", "url": "https://example.com"}]),
    );
    for id in ["frm_a", "frm_b"] {
        let form = host.request(id);
        assert_eq!(form["supported"], false);
        assert_eq!(
            outcome(&host.reply(&form, &["--answer", "{}"])),
            (false, "unsupported")
        );
    }
    assert_eq!(host.sent(), 0);
}

#[test]
fn a_turn_is_stopped_once_and_only_while_it_runs() {
    let host = Host::new();
    let abort = |extra: &[&str]| {
        host.json(
            &[
                &["opencode-service", "abort", "--session-id", SESSION],
                extra,
            ]
            .concat(),
        )
    };
    assert_eq!(outcome(&abort(&[])), (false, "idle"));
    assert_eq!(host.sent(), 0);
    host.service.run();
    assert_eq!(outcome(&abort(&["--pane-id", "%7"])), (false, "pane"));
    assert_eq!(host.sent(), 0);
    assert_eq!(outcome(&abort(&[])), (true, ""));
    assert_eq!(
        host.service.posts()[0].0,
        format!("/api/session/{SESSION}/interrupt")
    );
    assert_eq!(outcome(&abort(&[])), (false, "idle"));
    assert_eq!(host.sent(), 1);
}

#[test]
fn an_unusable_service_is_reported_and_never_contacted_for_an_answer() {
    let host = Host::new();
    host.service
        .permission("per_a", "bash", &["echo hi"], &["echo *"]);
    let request = host.request("per_a");
    let live = format!("http://127.0.0.1:{}", host.service.port);
    let dead_pid = 4_000_000_000u32;
    for (url, version, pid, password, reason) in [
        (
            live.as_str(),
            "1.19.5",
            std::process::id(),
            fixture::PASSWORD,
            "unsupported",
        ),
        (
            live.as_str(),
            "2.2.7",
            dead_pid,
            fixture::PASSWORD,
            "stopped",
        ),
        (
            live.as_str(),
            "2.2.7",
            std::process::id(),
            "wrong",
            "unauthorized",
        ),
        (
            "http://192.0.2.1:4096",
            "2.2.7",
            std::process::id(),
            fixture::PASSWORD,
            "unsafe-address",
        ),
        (
            "https://127.0.0.1:4096",
            "2.2.7",
            std::process::id(),
            fixture::PASSWORD,
            "unsafe-address",
        ),
    ] {
        host.registry(url, version, pid, password);
        assert_eq!(
            host.list()["service"],
            json!({"available": false, "reason": reason}),
            "{url} {version}"
        );
        assert_eq!(
            outcome(&host.reply(&request, &["--decision", "once"])),
            (false, "unavailable")
        );
    }
    let file = host.xdg().join("opencode/service.json");
    host.registry(&live, "2.2.7", std::process::id(), fixture::PASSWORD);
    std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o644)).unwrap();
    assert_eq!(host.list()["service"]["reason"], "unsafe-registry");
    std::fs::remove_file(&file).unwrap();
    assert_eq!(host.list()["service"]["reason"], "no-service");
    assert_eq!(host.sent(), 0);
}

#[test]
fn identities_that_could_reach_another_route_are_rejected_before_any_request() {
    let host = Host::new();
    for args in [
        vec!["opencode-service", "list", "--session-id", "ses_a/../b"],
        vec!["opencode-service", "list", "--session-id", "other"],
        vec![
            "opencode-service",
            "reply",
            "--session-id",
            SESSION,
            "--id",
            "per_a/reply",
            "--expected-hash",
            &"a".repeat(64),
            "--expires-at",
            "2999-01-01T00:00:00Z",
            "--decision",
            "once",
        ],
        vec![
            "opencode-service",
            "reply",
            "--session-id",
            SESSION,
            "--id",
            "per_a",
            "--expected-hash",
            "short",
            "--expires-at",
            "2999-01-01T00:00:00Z",
            "--decision",
            "once",
        ],
        vec![
            "opencode-service",
            "abort",
            "--session-id",
            SESSION,
            "--pane-id",
            "%7;x",
        ],
    ] {
        assert!(!host.run(&args).status.success(), "{args:?}");
    }
    assert_eq!(host.sent(), 0);
}

#[cfg(target_os = "linux")]
fn near_expiry(host: &Host) -> (Value, String) {
    use sha2::{Digest, Sha256};
    host.service
        .permission("per_expiry", "bash", &["echo hi"], &["echo *"]);
    let mut item = host.request("per_expiry");
    let expiry = (chrono::Utc::now() + chrono::Duration::seconds(3))
        .to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    let content = json!({"action":"bash", "resources":["echo hi"], "save":["echo *"]});
    let identity = json!([
        1,
        "service-1",
        SESSION,
        "permission",
        "per_expiry",
        content,
        true,
        expiry
    ]);
    item["expiresAt"] = json!(expiry);
    item["expectedHash"] = json!(format!("{:x}", Sha256::digest(identity.to_string())));
    (item, expiry)
}

#[cfg(target_os = "linux")]
fn wait_expiry(expiry: &str) {
    use std::{
        thread,
        time::{Duration, Instant},
    };
    let expiry = chrono::DateTime::parse_from_rfc3339(expiry).unwrap();
    let deadline = Instant::now() + Duration::from_secs(4);
    while chrono::Utc::now() < expiry && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(10));
    }
    assert!(chrono::Utc::now() >= expiry);
}

fn spawn_command(host: &Host, args: Vec<String>) -> std::process::Child {
    host.command(&args.iter().map(String::as_str).collect::<Vec<_>>())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap()
}

#[cfg(target_os = "linux")]
fn spawn_reply(host: &Host, item: &Value) -> std::process::Child {
    spawn_command(host, Host::reply_args(item, &["--decision", "once"]))
}

#[cfg(target_os = "linux")]
fn assert_refused(host: &Host, child: std::process::Child, reason: &str) {
    let result = child.wait_with_output().unwrap();
    assert!(result.status.success());
    let output: Value = serde_json::from_slice(&result.stdout).unwrap();
    assert_eq!(outcome(&output), (false, reason));
    assert_eq!(host.sent(), 0);
}

#[test]
fn each_accepted_answer_is_recorded_once_without_what_it_answered() {
    let host = Host::new();
    host.report(SESSION, "%7");
    host.service
        .permission("per_a", "bash", &["echo secret"], &["echo *"]);
    host.service
        .permission("per_b", "edit", &["secret.txt"], &[]);
    host.service.form("frm_a", fields());
    let allowed = host.request("per_a");
    host.reply(&allowed, &["--decision", "once", "--pane-id", "%7"]);
    host.reply(&allowed, &["--decision", "once"]);
    host.reply(
        &host.request("per_b"),
        &["--decision", "reject", "--message", "secret reason"],
    );
    host.reply(
        &host.request("frm_a"),
        &["--answer", r#"{"color":"red","note":"secret note"}"#],
    );
    let history = host.json(&["approval-history"]);
    assert!(!history.to_string().contains("secret"), "{history}");
    let results: Vec<Value> = history["results"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| {
            assert_eq!(row["expectedHash"].as_str().unwrap().len(), 64);
            assert_eq!(
                (&row["agent"], &row["sessionId"], &row["project"]),
                (&json!("opencode"), &json!(SESSION), &json!("/work"))
            );
            json!([row["id"], row["toolName"], row["result"], row["paneId"]])
        })
        .collect();
    assert_eq!(
        results,
        [
            json!(["frm_a", "question", "answer", null]),
            json!(["per_b", "edit", "deny", null]),
            json!(["per_a", "bash", "allow", "%7"]),
        ]
    );
}

#[test]
fn a_history_that_cannot_be_written_does_not_hide_that_the_answer_was_sent() {
    let host = Host::new();
    host.service
        .permission("per_a", "bash", &["echo hi"], &["echo *"]);
    let request = host.request("per_a");
    std::fs::create_dir_all(host.dir.path().join("state")).unwrap();
    std::fs::write(host.dir.path().join("state/approvals"), "not a directory").unwrap();
    assert_eq!(
        outcome(&host.reply(&request, &["--decision", "once"])),
        (true, "")
    );
    assert_eq!(host.sent(), 1);
}

#[cfg(target_os = "linux")]
#[test]
fn permission_expiring_while_waiting_for_the_host_lock_is_not_sent() {
    use std::{fs, thread, time::Duration};
    let host = Host::new();
    let (item, expiry) = near_expiry(&host);
    let state = host.dir.path().join("state");
    fs::create_dir_all(&state).unwrap();
    let lock = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(state.join("opencode-service.lock"))
        .unwrap();
    lock.try_lock().unwrap();
    let mut child = spawn_reply(&host, &item);
    thread::sleep(Duration::from_millis(250));
    assert!(
        child.try_wait().unwrap().is_none(),
        "reply did not wait for the lock"
    );
    wait_expiry(&expiry);
    drop(lock);
    assert_refused(&host, child, "expired");
}

#[cfg(target_os = "linux")]
fn wait_gate(gate: &fixture::Gate) {
    use std::{
        sync::atomic::Ordering,
        thread,
        time::{Duration, Instant},
    };
    let deadline = Instant::now() + Duration::from_secs(2);
    while !gate.entered.load(Ordering::SeqCst) && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(5));
    }
    assert!(
        gate.entered.load(Ordering::SeqCst),
        "service revalidation did not start"
    );
}

#[cfg(target_os = "linux")]
fn spawn_pane_action(host: &Host, item: &Value, abort: bool) -> std::process::Child {
    let args: Vec<String> = if abort {
        [
            "opencode-service",
            "abort",
            "--session-id",
            SESSION,
            "--pane-id",
            "%7",
        ]
        .into_iter()
        .map(String::from)
        .collect()
    } else {
        Host::reply_args(item, &["--pane-id", "%7", "--decision", "once"])
    };
    spawn_command(host, args)
}

#[cfg(target_os = "linux")]
#[test]
fn permission_expiring_during_service_revalidation_is_not_sent() {
    use std::sync::atomic::Ordering;
    let host = Host::new();
    let (item, expiry) = near_expiry(&host);
    let gate = host.service.pause_next_permission_read();
    let child = spawn_reply(&host, &item);
    wait_gate(&gate);
    wait_expiry(&expiry);
    gate.release.store(true, Ordering::SeqCst);
    assert_refused(&host, child, "expired");
}

#[cfg(target_os = "linux")]
#[test]
fn pane_report_expiring_while_waiting_for_lock_cannot_authorize_actions() {
    use std::{fs, thread, time::Duration};
    for abort in [false, true] {
        let host = Host::new();
        host.report(SESSION, "%7");
        host.service
            .permission("per_retention", "bash", &["echo hi"], &["echo *"]);
        host.service.run();
        let item = host.request("per_retention");
        let cutoff = chrono::Utc::now() + chrono::Duration::seconds(2);
        let db = rusqlite::Connection::open(host.dir.path().join("state/events.sqlite3")).unwrap();
        db.execute(
            "UPDATE sessions SET updated_at=?1",
            [(cutoff - chrono::Duration::days(7)).timestamp_micros() as f64 / 1_000_000.0],
        )
        .unwrap();
        drop(db);
        let lock = fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(host.dir.path().join("state/opencode-service.lock"))
            .unwrap();
        lock.try_lock().unwrap();
        let mut child = spawn_pane_action(&host, &item, abort);
        thread::sleep(Duration::from_millis(200));
        assert!(child.try_wait().unwrap().is_none());
        while chrono::Utc::now() < cutoff {
            thread::sleep(Duration::from_millis(10));
        }
        drop(lock);
        assert_refused(&host, child, "pane");
    }
}

#[cfg(target_os = "linux")]
#[test]
fn pane_change_during_service_revalidation_cannot_authorize_actions() {
    use std::sync::atomic::Ordering;
    for abort in [false, true] {
        let host = Host::new();
        host.report(SESSION, "%7");
        host.service
            .permission("per_race", "bash", &["echo hi"], &["echo *"]);
        host.service.run();
        let item = host.request("per_race");
        let gate = if abort {
            host.service.pause_second_active_read()
        } else {
            host.service.pause_next_permission_read()
        };
        let child = spawn_pane_action(&host, &item, abort);
        wait_gate(&gate);
        host.report("ses_other", "%7");
        gate.release.store(true, Ordering::SeqCst);
        assert_refused(&host, child, "pane");
    }
}

/// `models` or `set-model` for OpenCode, as the app runs them. Nothing printed may carry a credential, a key or a URL.
fn model_command(host: &Host, verb: &str, extra: &[&str]) -> Value {
    let mut args = vec![verb, "--agent", "opencode", "--session-id", SESSION];
    args.extend_from_slice(extra);
    let output = host.run(&args);
    assert!(output.status.success(), "{args:?}");
    let text = String::from_utf8(output.stdout).unwrap();
    for secret in [
        fixture::PASSWORD,
        fixture::API_KEY,
        "inference.invalid",
        "baseURL",
        "headers",
    ] {
        assert!(!text.contains(secret), "{secret} was printed: {text}");
    }
    serde_json::from_str(&text).unwrap()
}
fn posted_models(host: &Host) -> Vec<Value> {
    host.service
        .posts()
        .into_iter()
        .filter(|(path, _)| path.ends_with("/model"))
        .map(|(_, body)| body)
        .collect()
}

#[test]
fn the_models_of_the_service_are_listed_by_provider_with_their_own_variants_and_no_secret() {
    let host = Host::new();
    let listed = model_command(&host, "models", &[]);
    assert_eq!(
        listed["models"],
        json!([
            {"id": "openai/gpt-5", "name": "GPT-5", "section": "main", "group": "openai", "reportedAs": "gpt-5", "defaultEffort": null, "description": null,
             "efforts": [{"id": "low", "description": null}, {"id": "high", "description": null}]},
            {"id": "openai/legacy-1", "name": "Legacy 1", "section": "more", "group": "openai", "reportedAs": "legacy-1", "defaultEffort": null, "description": null, "efforts": []},
            {"id": "github-copilot/gpt-5", "name": "GPT-5 (Copilot)", "section": "main", "group": "github-copilot", "reportedAs": "gpt-5", "defaultEffort": null, "description": null,
             "efforts": [{"id": "none", "description": null}, {"id": "low", "description": null}, {"id": "high", "description": null}, {"id": "max", "description": null}]}
        ])
    );
    assert_eq!(
        listed["current"],
        json!({"model": "openai/gpt-5", "effort": "low"})
    );
    assert_eq!(
        listed["actions"],
        json!({"listModels": true, "setModel": true, "setEffort": true})
    );
    assert_eq!(listed["capability"]["midTurn"], "queue");
    assert!(listed["capability"].get("readOnly").is_none());
    assert_eq!(host.sent(), 0);
}

#[test]
fn a_session_with_no_model_of_its_own_shows_the_service_default() {
    let host = Host::new();
    host.service.session_model(None);
    assert_eq!(
        model_command(&host, "models", &[])["current"],
        json!({"model": "openai/gpt-5"})
    );
}

#[test]
fn a_switch_sends_exactly_the_chosen_ids_once_and_reports_what_the_session_then_holds() {
    let host = Host::new();
    let done = model_command(
        &host,
        "set-model",
        &["--model", "github-copilot/gpt-5", "--effort", "max"],
    );
    assert_eq!(done["result"], "applied");
    assert_eq!(
        done["observed"],
        json!({"model": "github-copilot/gpt-5", "effort": "max"})
    );
    assert_eq!(
        posted_models(&host),
        [json!({"model": {"id": "gpt-5", "providerID": "github-copilot", "variant": "max"}})]
    );
    // No effort picks the model's default settings: the request carries no variant at all.
    let done = model_command(&host, "set-model", &["--model", "openai/legacy-1"]);
    assert_eq!(done["observed"], json!({"model": "openai/legacy-1"}));
    assert_eq!(
        posted_models(&host)[1],
        json!({"model": {"id": "legacy-1", "providerID": "openai"}})
    );
    assert_eq!(host.service.current_model().unwrap()["id"], "legacy-1");
}

#[test]
fn a_switch_while_a_turn_runs_is_queued_for_the_next_turn() {
    let host = Host::new();
    host.service.run();
    let done = model_command(
        &host,
        "set-model",
        &["--model", "openai/gpt-5", "--effort", "high"],
    );
    assert_eq!(
        (done["result"].as_str(), done["observed"]["effort"].as_str()),
        (Some("queued"), Some("high"))
    );
    assert_eq!(posted_models(&host).len(), 1);
}

#[test]
fn an_unknown_model_or_variant_is_refused_before_anything_is_sent() {
    let host = Host::new();
    for (args, reason) in [
        (vec!["--model", "openai/nope"], "unknown_model"),
        (vec!["--model", "off"], "unknown_model"),
        // Listed under another provider only, and disabled.
        (vec!["--model", "github-copilot/legacy-1"], "unknown_model"),
        (vec!["--model", "opencode/off"], "unknown_model"),
        // The service would take any variant string: the host does not.
        (
            vec!["--model", "openai/gpt-5", "--effort", "xhigh"],
            "unsupported_effort",
        ),
        (
            vec!["--model", "openai/legacy-1", "--effort", "low"],
            "unsupported_effort",
        ),
    ] {
        let done = model_command(&host, "set-model", &args);
        assert_eq!(
            (done["result"].as_str(), done["reason"].as_str()),
            (Some("refused"), Some(reason)),
            "{args:?}"
        );
    }
    assert!(posted_models(&host).is_empty());
}

#[test]
fn a_service_that_keeps_another_model_is_never_reported_as_applied() {
    let host = Host::new();
    host.service.keep_model();
    let done = model_command(
        &host,
        "set-model",
        &["--model", "openai/gpt-5", "--effort", "high"],
    );
    assert_eq!(
        (done["result"].as_str(), done["reason"].as_str()),
        (Some("refused"), Some("not_confirmed"))
    );
    assert_eq!(
        done["observed"],
        json!({"model": "openai/gpt-5", "effort": "low"})
    );
}

#[test]
fn a_pane_given_must_still_show_the_session_but_none_is_needed() {
    let host = Host::new();
    let with_pane = |host: &Host| {
        model_command(
            host,
            "set-model",
            &[
                "--pane-id",
                "%7",
                "--model",
                "openai/gpt-5",
                "--effort",
                "high",
            ],
        )
    };
    let done = with_pane(&host);
    assert_eq!(
        (done["result"].as_str(), done["reason"].as_str()),
        (Some("refused"), Some("not_confirmed"))
    );
    assert!(posted_models(&host).is_empty());
    host.report(SESSION, "%7");
    assert_eq!(with_pane(&host)["result"], "applied");
    assert_eq!(
        model_command(&host, "models", &["--pane-id", "%7"])["actions"]["setModel"],
        true
    );
}

#[test]
fn a_service_that_cannot_be_used_makes_the_list_read_only_with_a_reason_and_refuses_a_switch() {
    let host = Host::new();
    let live = format!("http://127.0.0.1:{}", host.service.port);
    for (version, pid, password, reason) in [
        (
            "1.19.5",
            std::process::id(),
            fixture::PASSWORD,
            "unsupported_version",
        ),
        (
            "2.2.7",
            4_000_000_000u32,
            fixture::PASSWORD,
            "catalog_missing",
        ),
        ("2.2.7", std::process::id(), "wrong", "catalog_missing"),
    ] {
        host.registry(&live, version, pid, password);
        let listed = model_command(&host, "models", &[]);
        assert_eq!(
            (
                listed["models"].clone(),
                listed["capability"]["readOnly"].as_str(),
                listed["actions"]["setModel"].clone()
            ),
            (json!([]), Some(reason), json!(false))
        );
        let done = model_command(&host, "set-model", &["--model", "openai/gpt-5"]);
        assert_eq!(
            (done["result"].as_str(), done["reason"].as_str()),
            (Some("refused"), Some(reason))
        );
    }
    assert!(posted_models(&host).is_empty());
}

/// What `set-model` answers for the session's `openai/gpt-5` while its tmux pane shows a recorded OpenCode 2.6.7 screen; none
/// where tmux is not installed.
fn switch_under(screen: &str, effort: &str) -> Option<Value> {
    let host = Host::new();
    let script = host.dir.path().join("show.sh");
    let recorded = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/opencode-model-row")
        .join(screen);
    std::fs::write(
        &script,
        format!("#!/bin/sh\ncat '{}'\nexec sleep 60\n", recorded.display()),
    )
    .unwrap();
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    let rig = model_panes::start_when(model_panes::Kind::Tmux, &script, false, "╹▀")?;
    let pane = rig.pane_args();
    host.report(SESSION, &pane[1]);
    let mut command = host.command(&["set-model", "--agent", "opencode", "--session-id", SESSION]);
    command
        .args(["--model", "openai/gpt-5", "--effort", effort])
        .args(&pane)
        // tmux is not in `/usr/bin` on every host.
        .env("PATH", std::env::var_os("PATH").unwrap_or_default())
        .envs(rig.env());
    let output = command.output().unwrap();
    assert!(output.status.success(), "{screen}");
    assert_eq!(posted_models(&host).len(), 1, "{screen}");
    Some(serde_json::from_slice(&output.stdout).unwrap())
}

#[test]
fn a_tui_that_still_names_another_model_is_never_reported_as_applied() {
    // A `/models` pick not yet sent stays on screen over the session's row; so does another variant.
    for (screen, effort, result) in [
        ("2.6.7-picked.txt", "low", "refused"),
        ("2.6.7-followed.txt", "high", "refused"),
        ("2.6.7-followed.txt", "low", "applied"),
        ("2.6.7-narrow.txt", "low", "applied"),
    ] {
        let Some(done) = switch_under(screen, effort) else {
            return;
        };
        assert_eq!(done["result"], result, "{screen} {effort}: {done}");
        assert_eq!(
            done["reason"].as_str(),
            (result == "refused").then_some("not_confirmed"),
            "{screen} {effort}"
        );
    }
}
