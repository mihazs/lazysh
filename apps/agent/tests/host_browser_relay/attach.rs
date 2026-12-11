//! Attaching to a browser the user already runs (docs/host-browser.md, "Attaching to the normal profile"): the
//! relay finds it, lists its own pages, drives the one shown and leaves it as it found it. The user's browser is
//! the stand-in of `support/fake_chrome_pipe.py` in its WebSocket mode, a separate process that outlives every relay.
use super::navigation::Client;
use super::*;
use std::os::unix::process::CommandExt;

// Owned real startup uses the same 90 s policy as host_browser::START_TIMEOUT. Fake fixtures retain WAIT.
const REAL_BROWSER_START_WAIT: Duration = Duration::from_secs(90);

/// Which browser the user runs: what it is started with and where it publishes its debug port.
#[derive(Clone, Copy)]
pub(super) enum Flavor {
    Chrome,
    Firefox,
}
impl Flavor {
    fn id_prefix(self) -> &'static str {
        match self {
            Self::Chrome => "chrome",
            Self::Firefox => "firefox",
        }
    }
    fn port_file(self) -> &'static str {
        match self {
            Self::Chrome => "DevToolsActivePort",
            Self::Firefox => "WebDriverBiDiServer.json",
        }
    }
    /// The flags that make a browser the user's own: a directory of its own and a debug port.
    fn flags(self, profile: &Path) -> Vec<String> {
        let profile = profile.display().to_string();
        match self {
            Self::Chrome => vec![
                format!("--user-data-dir={profile}"),
                "--remote-debugging-port=0".into(),
            ],
            Self::Firefox => ["--profile", &profile, "--remote-debugging-port", "0"]
                .map(String::from)
                .into(),
        }
    }
    fn port(self, text: &str) -> Option<u16> {
        let port = match self {
            Self::Chrome => {
                let mut lines = text.lines();
                let port = lines.next()?.trim().parse().ok()?;
                let path = lines.next()?.trim();
                let endpoint = path.strip_prefix("/devtools/browser/")?;
                if endpoint.is_empty()
                    || path.len() > 256
                    || endpoint.contains("..")
                    || endpoint
                        .bytes()
                        .any(|b| !b.is_ascii_alphanumeric() && !b"/-_.".contains(&b))
                {
                    return None;
                }
                port
            }
            Self::Firefox => {
                let endpoint = serde_json::from_str::<Value>(text).ok()?;
                if endpoint["ws_host"].as_str()? != "127.0.0.1" {
                    return None;
                }
                u16::try_from(endpoint["ws_port"].as_u64()?).ok()?
            }
        };
        (port != 0).then_some(port)
    }
}

/// The user's own browser, which a test starts and which the relay must never stop.
pub(super) struct UserBrowser {
    child: Child,
    profile: PathBuf,
    flavor: Flavor,
    reaped: bool,
}
impl UserBrowser {
    pub(super) fn start(fixture: &Fixture, profile: &Path, envs: &[(&str, &str)]) -> Self {
        Self::start_as(Flavor::Chrome, fixture, profile, envs)
    }
    /// The fixture's stand-in, as a browser of this flavor.
    pub(super) fn start_as(
        flavor: Flavor,
        fixture: &Fixture,
        profile: &Path,
        envs: &[(&str, &str)],
    ) -> Self {
        let mut command = Command::new(&fixture.fake);
        command
            .env("FAKE_BROWSER_DIR", fixture.directory.path())
            .env("FAKE_TRANSPORT", "ws")
            .envs(envs.iter().copied());
        Self::spawn(command, profile, flavor)
    }
    /// `command` with the flags that make a browser the user's own.
    pub(super) fn spawn(command: Command, profile: &Path, flavor: Flavor) -> Self {
        Self::spawn_with_wait(command, profile, flavor, WAIT)
    }
    fn spawn_with_wait(
        mut command: Command,
        profile: &Path,
        flavor: Flavor,
        startup_wait: Duration,
    ) -> Self {
        fs::create_dir_all(profile).unwrap();
        let child = command
            .args(flavor.flags(profile))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .process_group(0)
            .spawn()
            .unwrap();
        let mut browser = Self {
            child,
            profile: profile.to_path_buf(),
            flavor,
            reaped: false,
        };
        let deadline = Instant::now() + startup_wait;
        loop {
            if let Some(status) = browser.child.try_wait().expect("owned browser exit status") {
                browser.reaped = true;
                panic!(
                    "owned browser exited before its {} marker: {status}",
                    flavor.port_file()
                );
            }
            match browser.marker_port() {
                Ok(_) => return browser,
                Err(reason) => assert!(
                    Instant::now() < deadline,
                    "the browser never published a complete valid {} marker ({reason})",
                    flavor.port_file()
                ),
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }
    /// A browser in its usual directory that has these pages open, separated by spaces.
    fn with_pages(fixture: &Fixture, pages: &str) -> Self {
        let profile = fixture.standard_profile("chromium");
        Self::start(fixture, &profile, &[("FAKE_PAGES", pages)])
    }
    fn marker_port(&self) -> Result<u16, &'static str> {
        let file =
            fs::read_to_string(self.profile.join(self.flavor.port_file())).map_err(|error| {
                if error.kind() == std::io::ErrorKind::NotFound {
                    "missing"
                } else {
                    "unreadable"
                }
            })?;
        self.flavor.port(&file).ok_or("incomplete or invalid")
    }
    fn read_port(&self) -> Option<u16> {
        self.marker_port().ok()
    }
    fn port(&self) -> u16 {
        self.read_port()
            .expect("the owned browser marker is no longer valid")
    }
    pub(super) fn id(&self) -> String {
        format!("{}-{}", self.flavor.id_prefix(), self.port())
    }
    pub(super) fn alive(&self) -> bool {
        support::alive(self.child.id())
    }
}
impl Drop for UserBrowser {
    fn drop(&mut self) {
        // An exited and reaped child no longer reserves its process-group ID.
        if !self.reaped {
            // SAFETY: the unreaped child reserves the group this struct started.
            unsafe { libc::killpg(self.child.id() as i32, libc::SIGKILL) };
            let _ = self.child.wait();
        }
    }
}

impl Fixture {
    /// The directories the relay looks for the user's browsers in, kept inside the fixture.
    pub(super) fn home(&self) -> [(&'static str, PathBuf); 2] {
        [
            ("HOME", self.directory.path().join("home")),
            ("XDG_CONFIG_HOME", self.directory.path().join("config")),
        ]
    }
    pub(super) fn standard_profile(&self, name: &str) -> PathBuf {
        self.directory.path().join("config").join(name)
    }
    pub(super) fn discover(&self) -> std::process::Output {
        let mut command = agent(&self.state);
        for (name, path) in self.home() {
            command.env(name, path);
        }
        command.args(["host-browser", "discover"]).output().unwrap()
    }
    /// What `host-browser discover` lists, as (id, name).
    pub(super) fn discovered(&self) -> Vec<(String, String)> {
        let output = self.discover();
        assert!(output.status.success(), "{output:?}");
        let report: Value = serde_json::from_slice(&output.stdout).unwrap();
        report["browsers"]
            .as_array()
            .unwrap()
            .iter()
            .map(|browser| {
                (
                    browser["id"].as_str().unwrap().to_string(),
                    browser["name"].as_str().unwrap().to_string(),
                )
            })
            .collect()
    }
    pub(super) fn attach_relay(&self) -> Relay {
        let homes = self.home();
        let envs: Vec<(&str, &Path)> = homes
            .iter()
            .map(|(name, path)| (*name, path.as_path()))
            .collect();
        Relay::start(&self.state, &envs, &[])
    }
    /// A relay that attached to `id`, and a client that has its first frame and tab list.
    pub(super) fn attached(&self, id: &str) -> Client {
        let mut relay = self.attach_relay();
        relay.send(open_attach(id, true));
        let mut client = Client::new(relay);
        client.until("the first page", |known| {
            known.frames > 0 && !known.tabs().is_empty()
        });
        client
    }
    /// The calls of `method` once the browser has received `count` of them: it is another process, which reads what
    /// the relay wrote a moment after the relay has exited.
    pub(super) fn eventually(&self, method: &str, count: usize) -> Vec<Value> {
        let deadline = Instant::now() + WAIT;
        while self.methods_named(method).len() < count && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        // What the relay sent after them has been read by now, or it was never sent.
        std::thread::sleep(QUIET / 2);
        self.methods_named(method)
    }
    pub(super) fn methods_named(&self, method: &str) -> Vec<Value> {
        self.commands()
            .into_iter()
            .filter(|command| command["method"] == method)
            .collect()
    }
}

impl Fixture {
    /// The client may know which browsers there are, never where or how to reach them (`secrets`); and a browser
    /// that has quit is not listed again.
    pub(super) fn assert_discovery_is_opaque_and_current(
        &self,
        browser: UserBrowser,
        secrets: &[&str],
    ) {
        let text = String::from_utf8(self.discover().stdout).unwrap();
        assert!(
            secrets.iter().all(|secret| !text.contains(secret)),
            "{text}"
        );
        let id = browser.id();
        drop(browser);
        assert!(!self.discovered().iter().any(|(listed, _)| *listed == id));
    }
    /// Each of `cases` is an `open` that ends with its reason before anything is contacted.
    pub(super) fn assert_attach_ends_before_contact(
        &self,
        browser: &UserBrowser,
        cases: Vec<(Value, &str)>,
    ) {
        for (message, reason) in cases {
            let mut relay = self.attach_relay();
            relay.send(message);
            assert_eq!(closed(&relay)["reason"], reason);
            assert!(!relay.exit().success());
        }
        assert!(self.commands().is_empty(), "the browser was contacted");
        assert!(browser.alive());
    }
    /// An attach that ends with `reason` after one connection and before a single command is sent: it does not try
    /// again, because each attempt raises a dialog on the host's screen.
    pub(super) fn assert_ends_on_one_connection(&self, browser: &UserBrowser, reason: &str) {
        let mut relay = self.attach_relay();
        relay.send(open_attach(&browser.id(), true));
        assert_eq!(closed(&relay)["reason"], reason);
        assert!(!relay.exit().success());
        std::thread::sleep(QUIET);
        assert_eq!(self.recorded("connections").unwrap().lines().count(), 1);
        assert!(self.commands().is_empty(), "the browser was commanded");
        assert!(browser.alive());
    }
    /// A real browser, started the way the user starts it on the fixture page of a server that stays up, is listed,
    /// then shown and left running by two views in a row (the second proves the first gave the browser back).
    pub(super) fn assert_real_browser_survives_two_views(
        binary: PathBuf,
        flavor: Flavor,
        (args, envs): (&[&str], &[(&str, &str)]),
        name: &str,
    ) {
        let (port, _server) = lazysh_common::test_support::loopback_page(
            GREEN_PAGE,
            REAL_BROWSER_START_WAIT.as_secs() + 60,
        );
        let fixture = Self::enabled();
        let mut command = Command::new(binary);
        command
            .args(args)
            .envs(fixture.home())
            .envs(envs.iter().copied())
            .arg(format!("http://127.0.0.1:{port}/"));
        let profile = match flavor {
            Flavor::Chrome => fixture.standard_profile("chromium"),
            Flavor::Firefox => fixture.home()[0].1.join(".mozilla/firefox/abc.default"),
        };
        let browser =
            UserBrowser::spawn_with_wait(command, &profile, flavor, REAL_BROWSER_START_WAIT);
        assert!(fixture
            .discovered()
            .contains(&(browser.id(), name.to_string())));
        for _ in 0..2 {
            let mut relay = fixture.attach_relay();
            relay.send(open_attach(&browser.id(), true));
            wait_for_fixture(&mut relay, port);
            relay.stop();
            std::thread::sleep(Duration::from_millis(500));
            assert!(browser.alive(), "the user's browser was stopped");
        }
    }
}

impl Client {
    /// Show the page `second`, then send the browser to an address: the controls follow what the browser does.
    pub(super) fn switches_and_navigates(&mut self, second: &str) {
        self.send(json!({"type": "activateTab", "id": second}));
        self.until("the second page shown", |known| {
            known.shown()["id"] == second
        });
        self.send(json!({"type": "navigate", "url": "http://c.test/x"}));
        self.until("the address followed", |known| {
            known.shown()["url"] == "http://c.test/x"
        });
    }
}

/// The `open` that attaches to `id`, for the browser its prefix names.
pub(super) fn open_attach(id: &str, acknowledged: bool) -> Value {
    json!({
        "type": "open", "browser": id.split('-').next(), "viewport": {"width": 412, "height": 915},
        "attach": {"id": id, "acknowledged": acknowledged},
    })
}

const TWO_PAGES: &str = "http://a.test/one http://b.test/two";

#[test]
fn an_owned_browser_waits_for_a_complete_debug_port_marker() {
    for (flavor, partial, complete) in [
        (Flavor::Chrome, "", "9222\n/devtools/browser/fixture\n"),
        (
            Flavor::Chrome,
            "9222\n",
            "9222\n/devtools/browser/fixture\n",
        ),
        (
            Flavor::Firefox,
            r#"{"ws_host":"127.0.0.1","ws_port":"#,
            r#"{"ws_host":"127.0.0.1","ws_port":9222}"#,
        ),
    ] {
        let profile = tempfile::tempdir().unwrap();
        let marker = profile.path().join(flavor.port_file());
        fs::write(&marker, partial).unwrap();
        let (ready, received) = mpsc::channel();
        std::thread::scope(|scope| {
            scope.spawn(|| {
                let mut command = Command::new("sh");
                command.args(["-c", "exec sleep 30", "fixture"]);
                let browser = UserBrowser::spawn(command, profile.path(), flavor);
                ready.send(browser).unwrap();
            });
            let early = received.recv_timeout(Duration::from_millis(500));
            fs::write(&marker, complete).unwrap();
            assert!(
                matches!(early, Err(mpsc::RecvTimeoutError::Timeout)),
                "the fixture became ready on a partial {} marker",
                flavor.port_file()
            );
            assert_eq!(received.recv_timeout(WAIT).unwrap().port(), 9222);
        });
    }
}

#[test]
fn a_real_startup_budget_allows_a_marker_after_the_generic_fixture_wait() {
    let profile = tempfile::tempdir().unwrap();
    let marker = profile.path().join(Flavor::Firefox.port_file());
    std::thread::scope(|scope| {
        scope.spawn(|| {
            std::thread::sleep(WAIT + Duration::from_secs(1));
            fs::write(&marker, r#"{"ws_host":"127.0.0.1","ws_port":9222}"#).unwrap();
        });
        let mut command = Command::new("sh");
        command.args(["-c", "exec sleep 120", "fixture"]);
        let browser = UserBrowser::spawn_with_wait(
            command,
            profile.path(),
            Flavor::Firefox,
            REAL_BROWSER_START_WAIT,
        );
        assert_eq!(browser.port(), 9222);
    });
}

#[test]
fn a_browser_that_exits_or_never_publishes_a_valid_marker_fails_with_closed_diagnostics() {
    for (command, marker, expected) in [
        (
            "exit 7",
            None,
            "exited before its WebDriverBiDiServer.json marker: exit status: 7",
        ),
        ("exec sleep 10", None, "marker (missing)"),
        (
            "exec sleep 10",
            Some(r#"{"ws_host":"10.0.0.5","ws_port":9222}"#),
            "marker (incomplete or invalid)",
        ),
    ] {
        let profile = tempfile::tempdir().unwrap();
        if let Some(content) = marker {
            fs::write(profile.path().join(Flavor::Firefox.port_file()), content).unwrap();
        }
        let result = std::panic::catch_unwind(|| {
            let mut child = Command::new("sh");
            child.args(["-c", command, "fixture"]);
            UserBrowser::spawn_with_wait(
                child,
                profile.path(),
                Flavor::Firefox,
                if command == "exit 7" {
                    WAIT
                } else {
                    Duration::from_millis(200)
                },
            );
        });
        let message = result
            .expect_err("the fixture must refuse")
            .downcast::<String>()
            .unwrap();
        assert!(message.contains(expected));
        assert!(!message.contains("10.0.0.5"));
    }
}

#[test]
fn owned_port_markers_require_a_valid_nonzero_port_and_address() {
    for invalid in [
        "",
        "9222",
        "9222\n",
        "9222\n/devtools/browser/",
        "9222\nother",
        "9222\n/devtools/browser/not valid",
        "9222\n/devtools/browser/../fixture",
        "0\n/devtools/browser/fixture",
        "65536\n/devtools/browser/fixture",
        "not-a-port\n/devtools/browser/fixture",
    ] {
        assert_eq!(Flavor::Chrome.port(invalid), None, "{invalid:?}");
    }
    for invalid in [
        "",
        r#"{"ws_host":"127.0.0.1","ws_port":"#,
        r#"{"ws_host":"127.0.0.1"}"#,
        r#"{"ws_port":9222}"#,
        r#"{"ws_host":"localhost","ws_port":9222}"#,
        r#"{"ws_host":"127.0.0.1","ws_port":0}"#,
        r#"{"ws_host":"127.0.0.1","ws_port":65536}"#,
        r#"{"ws_host":"127.0.0.1","ws_port":"9222"}"#,
    ] {
        assert_eq!(Flavor::Firefox.port(invalid), None, "{invalid:?}");
    }
    assert_eq!(
        Flavor::Chrome.port("9222\n/devtools/browser/fixture"),
        Some(9222)
    );
    assert_eq!(
        Flavor::Firefox.port(r#"{"ws_host":"127.0.0.1","ws_port":9222}"#),
        Some(9222)
    );
}

#[test]
fn discovery_lists_the_browsers_the_user_runs_and_only_those() {
    let fixture = Fixture::enabled();
    let standard = UserBrowser::start(&fixture, &fixture.standard_profile("chromium"), &[]);
    // Started with a directory of its own, as Chrome 136 or newer requires for its debug port.
    let custom = fixture.directory.path().join("debug-profile");
    let own = UserBrowser::start(&fixture, &custom, &[]);
    // What a browser that has quit or been unticked leaves behind: a port file that nothing listens on.
    let stale = fixture.standard_profile("google-chrome");
    fs::create_dir_all(&stale).unwrap();
    let free = {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.local_addr().unwrap().port()
    };
    fs::write(
        stale.join("DevToolsActivePort"),
        format!("{free}\n/devtools/browser/gone\n"),
    )
    .unwrap();

    let found = fixture.discovered();
    assert!(found.contains(&(standard.id(), "Chromium".to_string())));
    assert!(found.contains(&(own.id(), "Chrome-family browser".to_string())));
    assert!(!found.iter().any(|(id, _)| *id == format!("chrome-{free}")));
    fixture
        .assert_discovery_is_opaque_and_current(standard, &["devtools/browser", "debug-profile"]);
}

#[test]
fn discovery_is_refused_while_the_host_browser_switch_is_off() {
    let fixture = Fixture::new();
    let output = fixture.discover();
    assert!(!output.status.success());
    assert!(!String::from_utf8_lossy(&output.stdout).contains("browsers"));
}

#[test]
fn attaching_lists_the_open_pages_drives_them_and_leaves_the_browser_as_it_was() {
    let fixture = Fixture::enabled();
    let browser = UserBrowser::with_pages(&fixture, TWO_PAGES);
    let mut client = fixture.attached(&browser.id());
    assert_eq!(client.known.state["capabilities"]["attached"], true);
    assert_eq!(client.known.ids(), ["T1", "T2"]);
    assert!(client.known.at("Open: a.test/one", "http://a.test/one"));

    client.switches_and_navigates("T2");

    // A page the user opened is theirs: the client cannot close it.
    client.send(json!({"type": "closeTab", "id": "T1"}));
    client.until("the refusal", |known| known.refused("OperationRefused", 1));
    assert!(fixture.methods_named("Target.closeTarget").is_empty());

    // A page this view opened is its own to close.
    client.send(json!({"type": "newTab"}));
    client.until("a third page", |known| known.ids() == ["T1", "T2", "T3"]);
    client.send(json!({"type": "closeTab", "id": "T3"}));
    client.until("the third page gone", |known| known.ids() == ["T1", "T2"]);
    // One left open when the view ends is closed with it, and nothing else is.
    client.send(json!({"type": "newTab"}));
    client.until("a fourth page", |known| known.ids().contains(&"T4"));
    client.relay.stop();

    let closed: Vec<_> = fixture
        .eventually("Target.closeTarget", 2)
        .iter()
        .map(|call| call["params"]["targetId"].as_str().unwrap().to_string())
        .collect();
    assert_eq!(closed, ["T3", "T4"]);
    assert!(fixture.methods_named("Browser.close").is_empty());
    assert!(!fixture
        .eventually("Emulation.clearDeviceMetricsOverride", 1)
        .is_empty());
    fixture.assert_allowed();
    assert!(browser.alive(), "the user's browser was stopped");

    // Attaching again finds the browser as it was: the user's two pages and nothing the view opened.
    let again = fixture.attached(&browser.id());
    assert_eq!(again.known.ids(), ["T1", "T2"]);
    again.relay.stop();
}

#[test]
fn a_stopped_relay_closes_the_pages_it_opened_and_nothing_else() {
    let fixture = Fixture::enabled();
    let browser = UserBrowser::with_pages(&fixture, TWO_PAGES);
    let mut client = fixture.attached(&browser.id());
    client.send(json!({"type": "newTab"}));
    client.until("a third page", |known| known.ids() == ["T1", "T2", "T3"]);
    client.relay.signal(libc::SIGTERM);
    client.relay.exit();
    let calls = fixture.eventually("Target.closeTarget", 1);
    assert_eq!(calls.len(), 1, "{calls:?}");
    assert_eq!(calls[0]["params"]["targetId"], "T3");
    assert!(browser.alive());
}

#[test]
fn a_browser_with_more_pages_than_the_list_holds_loses_none() {
    let fixture = Fixture::enabled();
    let pages: Vec<String> = (1..=18).map(|n| format!("http://p{n}.test/")).collect();
    let browser = UserBrowser::with_pages(&fixture, &pages.join(" "));
    let mut client = fixture.attached(&browser.id());
    assert_eq!(client.known.ids().len(), 16);
    // A page opened beyond the limit is closed again in a browser the relay owns, never in the user's.
    client.send(json!({"type": "navigate", "url": "http://x.test/popup"}));
    client.settled();
    client.settled();
    assert_eq!(client.known.ids().len(), 16);
    assert!(fixture.methods_named("Target.closeTarget").is_empty());
    client.relay.stop();
}

#[test]
fn an_attach_that_is_not_acknowledged_or_not_discovered_connects_to_nothing() {
    let fixture = Fixture::enabled();
    let browser = UserBrowser::start(&fixture, &fixture.standard_profile("chromium"), &[]);
    let id = browser.id();
    let mut with_a_port = open_attach(&id, true);
    with_a_port["attach"]["port"] = json!(browser.port());
    // An id is for the browser that discovery gave it to.
    let mut firefox = open_attach(&id, true);
    firefox["browser"] = json!("firefox");
    fixture.assert_attach_ends_before_contact(
        &browser,
        vec![
            (open_attach(&id, false), "AttachNotAcknowledged"),
            (open_attach("chrome-1", true), "AttachTargetNotFound"),
            // The client picks an id; it cannot name a port or a path.
            (with_a_port, "OpenExpected"),
            (firefox, "AttachTargetNotFound"),
        ],
    );
}

#[test]
fn an_attach_with_the_switch_off_starts_and_contacts_nothing() {
    let fixture = Fixture::enabled();
    let browser = UserBrowser::start(&fixture, &fixture.standard_profile("chromium"), &[]);
    support::switch(&fixture.state, "1", "false");
    let mut relay = fixture.attach_relay();
    relay.open_refused("chrome", "about:blank");
    assert_eq!(closed(&relay)["reason"], "HostBrowserDisabled");
    assert!(fixture.commands().is_empty());
    assert!(browser.alive());
}

#[test]
fn waiting_for_the_user_to_allow_the_connection_is_a_state_and_then_it_streams() {
    let fixture = Fixture::enabled();
    let browser = UserBrowser::start(
        &fixture,
        &fixture.standard_profile("chromium"),
        &[("FAKE_APPROVAL", "2")],
    );
    let mut relay = fixture.attach_relay();
    relay.send(open_attach(&browser.id(), true));
    assert_eq!(relay.next_json("state")["state"], "awaitingApproval");
    assert_eq!(relay.next_json("state")["state"], "running");
    relay.next("frame");
    relay.stop();
}

#[test]
fn a_refused_connection_ends_the_attempt_and_cancelling_while_waiting_leaves_at_once() {
    let fixture = Fixture::enabled();
    let denied = UserBrowser::start(
        &fixture,
        &fixture.standard_profile("chromium"),
        &[("FAKE_APPROVAL", "deny")],
    );
    fixture.assert_ends_on_one_connection(&denied, "AttachRefused");

    let waiting = UserBrowser::start(
        &fixture,
        &fixture.standard_profile("google-chrome"),
        &[("FAKE_APPROVAL", "60")],
    );
    let mut relay = fixture.attach_relay();
    relay.send(open_attach(&waiting.id(), true));
    assert_eq!(relay.next_json("state")["state"], "awaitingApproval");
    relay.close_input();
    let deadline = Instant::now() + WAIT;
    while relay.child.try_wait().unwrap().is_none() {
        assert!(Instant::now() < deadline, "the relay kept waiting");
        std::thread::sleep(Duration::from_millis(20));
    }
    assert!(waiting.alive());
}

#[test]
fn a_server_that_does_not_answer_the_upgrade_with_the_accept_key_is_an_invalid_endpoint_not_a_refusal(
) {
    let fixture = Fixture::enabled();
    let browser = UserBrowser::start(
        &fixture,
        &fixture.standard_profile("chromium"),
        &[("FAKE_WS_ACCEPT", "wrong")],
    );
    fixture.assert_ends_on_one_connection(&browser, "BrowserEndpointInvalid");
}

#[test]
fn a_browser_that_quits_after_discovery_is_unreachable_not_a_refusal() {
    let fixture = Fixture::enabled();
    let browser = UserBrowser::start(
        &fixture,
        &fixture.standard_profile("chromium"),
        &[("FAKE_APPROVAL", "quit")],
    );
    let mut relay = fixture.attach_relay();
    relay.send(open_attach(&browser.id(), true));
    assert_eq!(closed(&relay)["reason"], "BrowserEndpointUnreachable");
    assert!(!relay.exit().success());
}

#[test]
fn a_client_cannot_make_an_attached_browser_do_more_than_the_closed_list() {
    let fixture = Fixture::enabled();
    // The user's page, and the developer tools and an extension page that are not tabs.
    let browser = UserBrowser::with_pages(
        &fixture,
        "http://a.test/one devtools://devtools/inspector.html chrome-extension://abc/page.html",
    );
    let mut client = fixture.attached(&browser.id());
    assert_eq!(client.known.ids(), ["T1"]);
    for hostile in [
        json!({"type": "cdp", "method": "Browser.close"}),
        json!({"type": "cdp", "method": "Storage.getCookies"}),
        json!({"type": "evaluate", "expression": "document.cookie"}),
        json!({"type": "closeTab", "id": "T1"}),
        json!({"type": "closeTab", "id": "T2"}),
        json!({"type": "activateTab", "id": "T2"}),
        json!({"type": "activateTab", "id": "T3"}),
        json!({"type": "activateTab", "id": "../T1"}),
        json!({"type": "navigate", "url": "file:///etc/passwd"}),
        json!({"type": "navigate", "url": "javascript:alert(1)"}),
        json!({"type": "navigate", "url": "chrome://settings"}),
    ] {
        client.send(hostile);
    }
    // Messages are handled in order: once this page exists, every one before it has been.
    client.send(json!({"type": "newTab"}));
    client.until("the new page", |known| known.ids() == ["T1", "T4"]);
    client.relay.stop();

    // The browser was told to close only the page the view opened, and nothing else beyond the closed list.
    let closed: Vec<_> = fixture.eventually("Target.closeTarget", 1);
    assert_eq!(closed.len(), 1, "{closed:?}");
    assert_eq!(closed[0]["params"]["targetId"], "T4");
    for call in fixture.commands() {
        let method = call["method"].as_str().unwrap();
        assert!(
            !["Browser.close", "Storage.", "Runtime.", "Network."]
                .iter()
                .any(|bad| method.starts_with(bad)),
            "{call}"
        );
        let params = &call["params"];
        match method {
            "Target.activateTarget" => assert!(
                ["T1", "T4"].contains(&params["targetId"].as_str().unwrap()),
                "{call}"
            ),
            "Page.navigate" => assert!(
                params["url"].as_str().unwrap().starts_with("http"),
                "{call}"
            ),
            _ => {}
        }
    }
    fixture.assert_allowed();
    // Downloads are denied for as long as the relay is connected.
    let downloads = fixture.methods_named("Browser.setDownloadBehavior");
    assert_eq!(downloads.len(), 1);
    assert_eq!(downloads[0]["params"]["behavior"], "deny");
    assert!(browser.alive());
}

/// The real browser: a Chromium the user started with a debug port is found, shown and left running.
#[test]
fn a_real_chromium_that_is_already_running_is_attached_and_left_running() {
    let Some(binary) = chrome() else {
        eprintln!("skipped: no Chrome or Chromium on PATH");
        return;
    };
    Fixture::assert_real_browser_survives_two_views(
        binary,
        Flavor::Chrome,
        (
            &[
                "--headless=new",
                "--no-sandbox",
                "--no-first-run",
                "--disable-gpu",
            ],
            &[],
        ),
        "Chromium",
    );
}
