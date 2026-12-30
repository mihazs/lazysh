#![cfg(any(target_os = "linux", all(windows, feature = "update-test-endpoint")))]
//! A lazysh app newer than the companion updates it: the real `lazysh-agent` is the old companion on
//! a host with an isolated home, the new release is published on a local fake HTTPS release server,
//! and the app is whatever `LAZYSH_APP_VERSION` says. Built with the `update-test-endpoint` seam.
//! Linux uses a stripped old companion; Windows uses a stripped release test build. macOS cannot run the
//! stripped binary after its signature is gone.
use lazysh_companion_release::fake::Fault;
use serde_json::{json, Value};
use std::{
    fs,
    process::Output,
    thread,
    time::{Duration, Instant},
};
#[path = "support/update_host.rs"]
#[allow(dead_code)]
mod host;
use host::{companion, fixture::listing, fixture::THIS, release_of, stub, Host, NAME, NEW};
#[cfg(target_os = "linux")]
#[path = "support/openssh.rs"]
mod openssh;

#[test]
fn a_newer_app_updates_the_companion_once_however_many_connect_at_once() {
    let host = Host::new();
    let connects: Vec<_> = thread::scope(|scope| {
        let all: Vec<_> = (0..8)
            .map(|_| scope.spawn(|| host.run(Some(NEW), &["snapshot", "--limit", "5"])))
            .collect();
        all.into_iter().map(|run| run.join().unwrap()).collect()
    });
    for output in &connects {
        assert!(output.status.success(), "{output:?}");
    }
    // The ones that reached the old companion were told what is going on, and nothing else changed.
    let told: Vec<Value> = connects
        .iter()
        .filter_map(|output| serde_json::from_slice::<Value>(&output.stdout).ok())
        .filter_map(|reply| reply.get("update").cloned())
        .collect();
    assert!(!told.is_empty());
    for update in &told {
        assert!(["started", "running"].contains(&update["state"].as_str().unwrap()));
        assert_eq!(update["from"], THIS);
        assert_eq!(update["to"], NEW);
    }
    assert_eq!(host.settled()["state"], "done");
    assert_eq!(host.installed_version(), format!("lazysh-agent {NEW}"));
    assert_eq!(host.fixture.previous().unwrap(), host.old, "rollback copy");
    assert_eq!(host.fixture.server.companion_downloads(), 1, "one update");
    // The runner is finished with the managed folder: no staging left behind.
    let leftovers: Vec<_> = listing(&host.fixture.managed())
        .into_iter()
        .filter(|name| name.starts_with(".update-"))
        .collect();
    assert_eq!(leftovers, Vec::<String>::new());
}

#[test]
fn the_reply_comes_back_before_the_update_ends() {
    // `Command::output` waits for the pipes to close: a runner that kept the exec channel's
    // descriptors would hold this call open until it finished. The download is slow enough that
    // the two cannot be confused.
    let host = Host::new();
    host.fixture
        .server
        .fault(Some(Fault::SlowAsset(Duration::from_secs(10))));
    let started = Instant::now();
    let update = host.connect(NEW).unwrap();
    assert_eq!(update["state"], "started");
    assert!(started.elapsed() < Duration::from_secs(5));
    assert_eq!(host.settled()["state"], "done");
}

/// Under `sshd.exe`'s shell the companion can hold inheritable handles beside its standard ones. The
/// runner must get none of them, or the exec channel stays open until the update ends.
#[cfg(windows)]
#[test]
fn a_further_inheritable_handle_does_not_reach_the_update() {
    use std::{io::Read, os::windows::io::AsRawHandle};
    use windows_sys::Win32::Foundation::{SetHandleInformation, HANDLE_FLAG_INHERIT};
    let host = Host::new();
    host.fixture
        .server
        .fault(Some(Fault::SlowAsset(Duration::from_secs(10))));
    let (mut reader, writer) = std::io::pipe().unwrap();
    // SAFETY: only the flag of a handle this test owns changes.
    let flagged = unsafe {
        SetHandleInformation(
            writer.as_raw_handle().cast(),
            HANDLE_FLAG_INHERIT,
            HANDLE_FLAG_INHERIT,
        )
    };
    assert_ne!(flagged, 0);
    let started = Instant::now();
    assert_eq!(host.connect(NEW).unwrap()["state"], "started");
    drop(writer);
    // Ends once every process that was handed the pipe has closed it.
    reader.read_to_end(&mut Vec::new()).unwrap();
    assert!(started.elapsed() < Duration::from_secs(5));
    assert_eq!(host.settled()["state"], "done");
}

/// Windows OpenSSH runs each command in a job that kills its processes when the channel ends and
/// lets them break away. Closing such a job after the reply must not end the update.
#[cfg(windows)]
#[test]
fn the_update_outlives_the_job_that_ends_with_its_command() {
    use std::{
        io::Write,
        os::windows::{io::AsRawHandle, process::CommandExt},
        process::{Command, Stdio},
    };
    use windows_sys::Win32::{Foundation::CloseHandle, System::JobObjects::*};
    let host = Host::new();
    host.fixture
        .server
        .fault(Some(Fault::SlowAsset(Duration::from_secs(5))));
    // The shell `sshd.exe` starts. It waits for a line, so the job holds it before the companion runs.
    let mut shell = Command::new(std::env::var_os("ComSpec").unwrap())
        .raw_arg(format!(
            r#"/d /s /c "set /p go= & "{}" snapshot --limit 5""#,
            host.fixture.managed().join(NAME).display()
        ))
        .env_clear()
        .envs(host.environment(Some(NEW)))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    // SAFETY: the job is new, the limits are a zeroed C struct of the size passed, and the shell's
    // handle is open while `shell` lives.
    let job = unsafe {
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        limits.BasicLimitInformation.LimitFlags =
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_BREAKAWAY_OK;
        assert_ne!(
            SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                std::ptr::from_ref(&limits).cast(),
                size_of_val(&limits) as u32,
            ),
            0
        );
        assert_ne!(
            AssignProcessToJobObject(job, shell.as_raw_handle().cast()),
            0
        );
        job
    };
    shell.stdin.take().unwrap().write_all(b"go\r\n").unwrap();
    let output = shell.wait_with_output().unwrap();
    // SAFETY: the only handle of the job, closed once.
    unsafe { CloseHandle(job) };
    let reply: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(reply["update"]["state"], "started", "{output:?}");
    assert_eq!(host.settled()["state"], "done");
}

#[test]
fn the_app_that_waited_for_an_update_is_told_it_finished() {
    let host = Host::new();
    let now = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    let done = |finished: &str| json!({"schemaVersion":1,"from":"0.1.0","to":THIS,"state":"done","finishedAt":finished});
    host.write_state("app-update.json", &done(&now));
    let update = host.connect(THIS).unwrap();
    assert_eq!(
        (
            update["state"].as_str(),
            update["from"].as_str(),
            update["to"].as_str()
        ),
        (Some("done"), Some("0.1.0"), Some(THIS))
    );
    // Only for a while: later the companion is simply up to date.
    host.write_state("app-update.json", &done("2000-01-01T00:00:00Z"));
    assert_eq!(host.connect(THIS), None);
    host.assert_offline();
}

#[test]
fn an_app_that_is_not_newer_changes_nothing() {
    let host = Host::new();
    for app in [THIS, "0.0.9"] {
        assert_eq!(host.connect(app), None, "{app}");
    }
    host.assert_offline();
    assert_eq!(host.record(), None);
    assert_eq!(host.run(None, &["--version"]).status.code(), Some(0));
    assert!(!host.state().join("auto-update.json").exists());
}

#[test]
fn an_app_version_that_is_not_a_stable_release_is_ignored() {
    let host = Host::new();
    for app in ["1.2", "banana", "99.0.0-rc1", "099.0.0", "99.0.0 ", ""] {
        let update = host.connect(app).unwrap();
        assert_eq!(update["state"], "skipped", "{app:?}");
        assert_eq!(update["reason"], "invalidAppVersion");
        // What the app sent is not repeated back.
        assert_eq!(update["to"], THIS);
    }
    host.assert_offline();
}

#[test]
fn off_and_notify_never_update_and_install_is_the_default() {
    let host = Host::new();
    let status = host.run(None, &["auto-update", "status"]);
    let status: Value = serde_json::from_slice(&status.stdout).unwrap();
    assert_eq!(
        (status["policy"].clone(), status["revision"].clone()),
        (json!("install"), json!(0))
    );
    assert!(
        !host.state().join("auto-update.json").exists(),
        "reading the default creates nothing"
    );
    for (revision, policy, reason) in [(0, "off", "policyOff"), (1, "notify", "policyNotify")] {
        let set = host.run(
            None,
            &[
                "auto-update",
                "set",
                "--expected-revision",
                &revision.to_string(),
                "--policy",
                policy,
            ],
        );
        assert!(set.status.success(), "{set:?}");
        let update = host.connect(NEW).unwrap();
        assert_eq!(
            (update["state"].as_str(), update["reason"].as_str()),
            (Some("skipped"), Some(reason))
        );
    }
    host.assert_offline();
    assert_eq!(host.record(), None);
    assert_eq!(host.installed_version(), format!("lazysh-agent {THIS}"));
    // A stale revision does not overwrite what another session set.
    let conflict = host.run(
        None,
        &[
            "auto-update",
            "set",
            "--expected-revision",
            "0",
            "--policy",
            "install",
        ],
    );
    assert!(!conflict.status.success());
    // Turning it back on is what lets the next newer app update.
    let on = host.run(
        None,
        &[
            "auto-update",
            "set",
            "--expected-revision",
            "2",
            "--policy",
            "install",
        ],
    );
    assert!(on.status.success());
    assert_eq!(host.connect(NEW).unwrap()["state"], "started");
    assert_eq!(host.settled()["state"], "done");
}

#[test]
fn a_policy_file_that_cannot_be_read_blocks_updates() {
    let host = Host::new();
    for contents in [
        json!({"schemaVersion": 1, "revision": 0, "policy": "always"}),
        json!([]),
    ] {
        host.write_state("auto-update.json", &contents);
        let update = host.connect(NEW).unwrap();
        assert_eq!(update["reason"], "policyUnreadable");
    }
    host.assert_offline();
}

#[test]
fn a_corrupted_download_is_refused_and_not_tried_again_for_the_same_app() {
    let host = Host::new();
    host.fixture.server.fault(Some(Fault::TamperedAsset));
    assert_eq!(host.connect(NEW).unwrap()["state"], "started");
    let record = host.settled();
    Host::assert_outcome(&record, "failed", "verificationFailed");
    // Nothing was installed and nothing is left behind.
    assert_eq!(host.installed_version(), format!("lazysh-agent {THIS}"));
    assert_eq!(host.fixture.previous(), None);
    assert!(listing(&host.fixture.managed())
        .iter()
        .all(|name| !name.starts_with(".update-")));
    // The same app asking again is told what happened, without another request to the release host.
    let asked = host.fixture.server.requests().len();
    let again = host.connect(NEW).unwrap();
    Host::assert_outcome(&again, "failed", "verificationFailed");
    assert_eq!(host.fixture.server.requests().len(), asked);
    // A newer app is a new question.
    host.fixture.server.fault(None);
    host.fixture
        .server
        .publish(vec![release_of("99.1.0", &companion("99.1.0"))]);
    // The previous worker can publish its terminal record before releasing the runner lock.
    let deadline = Instant::now() + Duration::from_secs(5);
    let update = loop {
        let update = host.connect("99.1.0").unwrap();
        if update["state"] != "running" || Instant::now() >= deadline {
            break update;
        }
        thread::sleep(Duration::from_millis(50));
    };
    assert_eq!(update["state"], "started");
    assert_eq!(host.settled_for("99.1.0")["state"], "done");
    assert_eq!(host.installed_version(), "lazysh-agent 99.1.0");
}

#[test]
fn an_update_that_does_not_come_up_is_rolled_back() {
    let scratch = tempfile::tempdir().unwrap();
    let flaky = stub::build(scratch.path(), NEW, true);
    let host = Host::with(&[release_of(NEW, &flaky)]);
    assert_eq!(host.connect(NEW).unwrap()["state"], "started");
    let record = host.settled();
    Host::assert_outcome(&record, "failed", "rolledBack");
    assert_eq!(
        fs::read(host.fixture.managed().join(NAME)).unwrap(),
        host.old
    );
    assert_eq!(host.installed_version(), format!("lazysh-agent {THIS}"));
}

#[test]
fn delayed_runner_does_not_retry_a_blocked_or_backed_off_release() {
    for fault in [Fault::ApiDigest, Fault::Status(503, None)] {
        let host = Host::new();
        host.fixture.server.fault(Some(fault));
        let args = ["auto-update", "run", "--app-version", NEW];
        assert!(host.run(None, &args).status.success());
        let settled = host.record().unwrap();
        assert!(settled["blocked"] == true || settled["notBefore"].is_string());
        let requests = host.fixture.server.requests().len();
        host.fixture.server.fault(None);
        assert!(host.run(None, &args).status.success());
        assert_eq!(
            host.fixture.server.requests().len(),
            requests,
            "delayed runner retried despite recorded refusal"
        );
        assert_eq!(host.record().unwrap(), settled);
        assert_eq!(host.installed_version(), format!("lazysh-agent {THIS}"));
    }
}

#[test]
fn delayed_runner_does_not_repeat_a_recently_completed_update() {
    let host = Host::new();
    let done = json!({"schemaVersion":1,"from":THIS,"to":NEW,"state":"done","finishedAt":chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)});
    host.write_state("app-update.json", &done);
    assert!(host
        .run(None, &["auto-update", "run", "--app-version", NEW])
        .status
        .success());
    host.assert_offline();
    assert_eq!(host.record().unwrap(), done);
}

#[test]
fn an_unreachable_release_host_is_a_quiet_skip_with_backoff() {
    let host = Host::new();
    host.fixture.server.fault(Some(Fault::Status(503, None)));
    host.connect(NEW);
    let record = host.settled();
    Host::assert_outcome(&record, "skipped", "networkUnavailable");
    assert!(record["notBefore"].is_string());
    assert_eq!(host.connect(NEW).unwrap()["state"], "skipped");
}

#[test]
fn an_agent_turn_in_progress_holds_the_update_until_it_ends() {
    let host = Host::new();
    host.ingest("working");
    host.connect(NEW);
    let record = host.settled();
    Host::assert_outcome(&record, "skipped", "activeTurn");
    host.assert_offline();
    assert_eq!(
        host.connect(NEW).unwrap()["reason"],
        "activeTurn",
        "not looked at again at once"
    );
    // The turn ends and the wait is over.
    host.ingest("done");
    fs::remove_file(host.state().join("app-update.json")).unwrap();
    assert_eq!(host.connect(NEW).unwrap()["state"], "started");
    assert_eq!(host.settled()["state"], "done");
}

#[test]
fn unreadable_session_store_defers_an_update_without_contacting_the_release_host() {
    let host = Host::new();
    host.write_state("events.sqlite3", &json!({"not": "a database"}));
    let output = host.run(None, &["auto-update", "run", "--app-version", NEW]);
    assert!(output.status.success(), "{output:?}");
    Host::assert_outcome(&host.record().unwrap(), "skipped", "activeTurn");
    host.assert_offline();
}

#[test]
fn a_runner_that_died_stays_blocked_until_reconciled() {
    let host = Host::new();
    let died = |started: &str| json!({"schemaVersion":1,"from":THIS,"to":NEW,"state":"running","pid":2147483646,"startedAt":started});
    host.write_state(
        "app-update.json",
        &died(&chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)),
    );
    let update = host.connect(NEW).unwrap();
    Host::assert_outcome(&update, "failed", "interrupted");
    host.assert_offline();
    host.write_state("app-update.json", &died("2000-01-01T00:00:00Z"));
    Host::assert_outcome(&host.connect(NEW).unwrap(), "failed", "interrupted");
    let output = host.run(None, &["auto-update", "run", "--app-version", NEW]);
    assert!(output.status.success());
    let record = host.record().unwrap();
    Host::assert_outcome(&record, "failed", "uncertain");
    assert_eq!(record["blocked"], true);
    host.assert_offline();
}

#[test]
fn a_release_the_user_rolled_back_from_is_not_installed_again() {
    let host = Host::new();
    host.write_state(
        "update-state.json",
        &json!({"schemaVersion":1,"lastCheck":host::recent_check(),
            "lastOperation":{"action":"rollback","outcome":"rolledBack","from":NEW,"to":THIS}}),
    );
    assert_eq!(host.connect(NEW).unwrap()["reason"], "rolledBack");
    host.assert_offline();
}

#[test]
fn no_hook_and_no_policy_command_starts_an_update() {
    let host = Host::new();
    let event = json!({"schemaVersion":1,"sessionId":"s","agent":"A","project":"/p","state":"working","summary":"s"});
    let ingest = host.run_with(
        Some(NEW),
        &["ingest", "--agent", "generic"],
        event.to_string().as_bytes(),
    );
    assert!(ingest.status.success());
    let status = host.run(Some(NEW), &["auto-update", "status"]);
    assert!(status.status.success());
    thread::sleep(Duration::from_millis(500));
    host.assert_offline();
    assert_eq!(host.record(), None);
}

/// The same host, reached the way the app reaches it: `ssh` to a private OpenSSH server running as
/// this user. An exec channel only closes when every process holding it has exited, so a runner that
/// did not let go of it would keep each of these calls waiting until the update ended.
#[test]
#[cfg(target_os = "linux")]
fn a_newer_app_over_ssh_gets_its_reply_at_once_and_the_host_updates_once() {
    let Some(sshd) = openssh::Sshd::start() else {
        eprintln!("skipped: needs OpenSSH sshd, ssh and ssh-keygen");
        return;
    };
    let host = Host::new();
    let remote = {
        let mut words = vec!["env".to_owned(), "-i".to_owned()];
        words.extend(
            host.environment(Some(NEW))
                .iter()
                .map(|(k, v)| format!("{k}={v}")),
        );
        words.push(
            host.fixture
                .managed()
                .join(NAME)
                .to_str()
                .unwrap()
                .to_owned(),
        );
        words.extend(["snapshot", "--limit", "5"].map(str::to_owned));
        words.join(" ")
    };
    let begun = Instant::now();
    let replies: Vec<Output> = thread::scope(|scope| {
        let all: Vec<_> = (0..6).map(|_| scope.spawn(|| sshd.exec(&remote))).collect();
        all.into_iter().map(|reply| reply.join().unwrap()).collect()
    });
    assert!(begun.elapsed() < Duration::from_secs(20));
    for reply in &replies {
        assert!(reply.status.success(), "{reply:?}");
        let reply: Value = serde_json::from_slice(&reply.stdout).unwrap();
        assert_eq!(reply["update"]["to"], NEW);
    }
    assert_eq!(host.settled()["state"], "done");
    assert_eq!(host.installed_version(), format!("lazysh-agent {NEW}"));
    assert_eq!(host.fixture.server.companion_downloads(), 1);
}

#[test]
fn queued_runner_respects_policy_disabled_before_it_starts() {
    for policy in ["off", "notify"] {
        let host = Host::new();
        let set = host.run(
            None,
            &[
                "auto-update",
                "set",
                "--expected-revision",
                "0",
                "--policy",
                policy,
            ],
        );
        assert!(set.status.success());
        let result = host.run(None, &["auto-update", "run", "--app-version", NEW]);
        assert!(result.status.success());
        let record: Value = serde_json::from_slice(&result.stdout).unwrap();
        assert_eq!(record["state"], "skipped");
        assert_eq!(record["reason"], "policyChanged");
        host.assert_offline();
    }
    let host = Host::new();
    host.write_state(
        "auto-update.json",
        &json!({"schemaVersion": 99, "revision": 0, "policy": "install"}),
    );
    let result = host.run(None, &["auto-update", "run", "--app-version", NEW]);
    assert!(result.status.success());
    host.assert_offline();
}

#[test]
fn legacy_interrupted_record_fences_both_handshake_and_direct_runner() {
    let host = Host::new();
    host.write_state(
        &format!("legacy-update-{NEW}.json"),
        &json!({"schemaVersion": 1, "version": NEW, "state": "running", "failures": 0, "notBefore": 0}),
    );
    let from_handshake = host.connect(NEW).unwrap();
    Host::assert_outcome(&from_handshake, "skipped", "legacyGuard");
    let direct = host.run(None, &["auto-update", "run", "--app-version", NEW]);
    assert!(direct.status.success(), "{direct:?}");
    let reply: Value = serde_json::from_slice(&direct.stdout).unwrap();
    Host::assert_outcome(&reply, "skipped", "legacyGuard");
    assert!(
        host.record().is_none(),
        "existing runner state is not replaced"
    );
    host.assert_offline();
}

#[test]
fn internal_runner_rejects_non_newer_versions() {
    let host = Host::new();
    let result = host.run(None, &["auto-update", "run", "--app-version", THIS]);
    assert!(!result.status.success());
    host.assert_offline();
}
