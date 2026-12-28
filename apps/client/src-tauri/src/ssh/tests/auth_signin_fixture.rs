//! Owned OpenSSH acceptance of the whole sign-in (#1515), end to end over real SSH: a fake identity provider (a loopback
//! HTTP server with `authorize` and `token`), a fake CLI that behaves like `aws sso login` (a callback server on
//! `0.0.0.0`, a printed authorize URL, the redirect URI repeated at the token endpoint) or uses a device code, an owned
//! `sshd`, and the app's real terminal output path, scanner and tunnel engine. Nothing needs a credential and nothing
//! leaves loopback. A tool that only calls `xdg-open` goes through the real companion's wrapper and `browser-watch`.
//!
//! Limits, stated: the host and the device are one machine here, so the device listener takes another port than the host's
//! callback server (the engine's own test override), and the fake "browser" swaps the port when it follows the redirect.
//! The decision to allow a tunnel is the renderer's (TypeScript); this test makes the call the Allow button makes, and
//! the banner itself is covered by the web tests with a mocked bridge. The Android and iOS browsers are not here.
use super::watch_events;
use super::*;
use crate::auth_tunnel::testing::{callback_request, event_log as collector, event_where as until};
use crate::auth_tunnel::{begin, AuthTunnelState, Config, Consent, Hint, Limits};
use crate::browser_watch::{browser_watch_start, browser_watch_stop, BrowserWatches};
use crate::previews::PreviewState;
use serde_json::{json, Value};
use std::path::Path;
use tauri::Manager;

type App = tauri::App<tauri::test::MockRuntime>;
type Seen = Arc<std::sync::Mutex<Vec<Value>>>;

/// The fake identity provider and fake CLI are shared with the Appium whole-app journey (`apps/client/mobile-e2e`).
const IDP: &str = include_str!("../../../../../../tests/support/auth-signin/fake_idp.py");
const CLI: &str = include_str!("../../../../../../tests/support/auth-signin/fake_cli.py");

/// What is true of every fake sign-in: where its files are, and the host's loopback.
struct Rig {
    directory: std::path::PathBuf,
    idp: String,
    _idp: owned_sshd::Process,
}
impl Rig {
    fn start(directory: &Path) -> Self {
        let script = directory.join("fake_idp.py");
        fs::write(&script, IDP).unwrap();
        fs::write(directory.join("fake_cli.py"), CLI).unwrap();
        let mut child = std::process::Command::new("python3")
            .arg(&script)
            .stdout(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        let mut line = String::new();
        std::io::BufRead::read_line(
            &mut std::io::BufReader::new(child.stdout.take().unwrap()),
            &mut line,
        )
        .unwrap();
        Self {
            directory: directory.to_owned(),
            idp: format!(
                "http://127.0.0.1:{}",
                line.trim()
                    .parse::<u16>()
                    .expect("the fake identity provider prints its port")
            ),
            _idp: owned_sshd::Process(child),
        }
    }
    /// Types the fake CLI's command into the terminal, as a person would.
    /// `browser_idp` is the provider's address as the browser sees it, empty for the address the CLI uses.
    async fn run(
        &self,
        app: &App,
        session: &str,
        mode: &str,
        result: &Path,
        seconds: u32,
        browser_idp: &str,
    ) {
        // Named on the command itself: a login shell may reset the PATH that sshd set.
        let command = format!(
            "env PATH={0}/bin:/usr/bin:/bin XDG_RUNTIME_DIR={0}/run python3 {0}/fake_cli.py {mode} {1} {2} {seconds} {browser_idp}\n",
            self.directory.display(),
            self.idp,
            result.display()
        );
        crate::ssh::write_stdin(access_lease(), app.state(), session.into(), command, None)
            .await
            .unwrap();
    }
}

fn output(seen: &Seen) -> String {
    let bytes: Vec<u8> = seen
        .lock()
        .unwrap()
        .iter()
        .filter(|event| event["type"] == "data")
        .flat_map(|event| {
            event["data"]
                .as_array()
                .unwrap()
                .iter()
                .map(|byte| byte.as_u64().unwrap() as u8)
        })
        .collect();
    String::from_utf8_lossy(&bytes).into_owned()
}
async fn printed(seen: &Seen, text: &str) {
    timeout(Duration::from_secs(15), async {
        while !output(seen).contains(text) {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap_or_else(|_| panic!("the terminal never printed {text:?}: {}", output(seen)));
}
fn query_of(url: &str, name: &str) -> String {
    reqwest::Url::parse(url)
        .unwrap()
        .query_pairs()
        .find(|(key, _)| key == name)
        .map(|(_, value)| value.into_owned())
        .unwrap_or_default()
}
async fn closed(port: u16) {
    timeout(Duration::from_secs(5), async {
        while tokio::net::TcpStream::connect(("127.0.0.1", port))
            .await
            .is_ok()
        {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap_or_else(|_| panic!("the device listener on {port} must close"));
}
/// The person's browser: it asks the identity provider, follows the redirect to `localhost:HOST_PORT` as it does on a device,
/// where that address is the device's own loopback (here, the tunnel's port), and returns what the host command answered.
async fn browse(url: &str, device_port: u16) -> String {
    // `idp.test` is this machine; the URL keeps its own port.
    let client = reqwest::Client::builder()
        .resolve("idp.test", "127.0.0.1:0".parse().unwrap())
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap();
    let response = client.get(url).send().await.unwrap();
    assert_eq!(
        response.status(),
        302,
        "the identity provider redirects the browser to the callback address"
    );
    let location = response.headers()["location"].to_str().unwrap().to_owned();
    let target = reqwest::Url::parse(&location).unwrap();
    let request = callback_request(
        device_port,
        &format!("{}?{}", target.path(), target.query().unwrap()),
        "Sec-Fetch-Mode: navigate\r\n",
    );
    String::from_utf8_lossy(
        &crate::auth_tunnel::testing::exchange("127.0.0.1".parse().unwrap(), device_port, &request)
            .await,
    )
    .into_owned()
}

fn hint(port: u16, path: &str, evidence: &str) -> Hint {
    serde_json::from_value(json!({"port": port, "path": path, "evidence": evidence})).unwrap()
}
fn allow() -> Consent {
    serde_json::from_value(json!({"kind": "allow"})).unwrap()
}
async fn tunnel(
    app: &App,
    session: &str,
    hint: Hint,
    device_port: u16,
) -> (crate::auth_tunnel::AuthTunnel, Seen) {
    let (events, seen) = collector();
    let tunnel = begin(
        &access_lease(),
        &app.state(),
        &app.state(),
        &app.state(),
        session.into(),
        hint,
        allow(),
        events,
        Config {
            limits: Limits::quick(),
            device_port: Some(device_port),
        },
        |_| {},
    )
    .await
    .unwrap();
    (tunnel, seen)
}

/// The sshd environment: a private home, empty shell profile and runtime directory, so the person's own shell setup
/// and browser watcher cannot take part, with the companion under test also installed as `xdg-open`.
pub(super) fn environment(directory: &Path) -> String {
    let environment = super::browser_watch_fixture::with_runtime_directory(
        directory,
        &super::transcript_image_fixture::companion_path(directory),
    );
    std::os::unix::fs::symlink(
        directory.join("bin/lazysh-agent"),
        directory.join("bin/xdg-open"),
    )
    .unwrap();
    environment
}

pub(super) async fn verify(
    app: &App,
    host: &Host,
    key: &russh::keys::PrivateKey,
    directory: &Path,
) {
    app.manage(AuthTunnelState::default());
    app.manage(PreviewState::default());
    let rig = Rig::start(directory);
    let key = key.to_openssh(Default::default()).unwrap().to_string();
    let terminal = || async {
        let (events, seen) = collector();
        let connected = start_session(
            &app.state(),
            host.id.clone(),
            None,
            Some(key.clone()),
            None,
            100,
            30,
            events,
        )
        .await
        .unwrap();
        (connected.session_id, seen)
    };

    // 1. The printed address becomes a hint; nothing listens on the device until the user allows; allowing carries the
    //    callback to the host command, which finishes its login with the redirect URI it started with.
    let (session, seen) = terminal().await;
    let result = directory.join("callback.json");
    rig.run(app, &session, "callback", &result, 20, "").await;
    let hint_event = until(&seen, |event| event["type"] == "authHint").await;
    let found = &hint_event["hint"];
    let (host_port, device_port) = (
        found["port"].as_u64().unwrap() as u16,
        owned_sshd::free_port(),
    );
    assert_eq!(
        (
            found["path"].as_str(),
            found["source"].as_str(),
            found["pkce"].as_bool()
        ),
        (Some("/oauth/callback"), Some("url"), Some(true))
    );
    let authorize = output(&seen)
        .lines()
        .find(|line| line.contains("/authorize?"))
        .unwrap()
        .trim()
        .to_owned();
    assert!(
        !hint_event
            .to_string()
            .contains(&query_of(&authorize, "state")),
        "the hint never carries the state: {hint_event}"
    );
    assert!(
        !hint_event
            .to_string()
            .contains(&query_of(&authorize, "code_challenge")),
        "nor the challenge: {hint_event}"
    );
    tokio::time::sleep(Duration::from_millis(400)).await;
    assert!(
        tokio::net::TcpStream::connect(("127.0.0.1", device_port))
            .await
            .is_err(),
        "nothing is tunnelled without consent"
    );
    assert!(!result.exists());
    let (flow, flow_seen) = tunnel(
        app,
        &session,
        hint(host_port, "/oauth/callback", "url"),
        device_port,
    )
    .await;
    assert_eq!(flow.port, device_port);
    let page = browse(&authorize, device_port).await;
    assert!(
        page.starts_with("HTTP/1.0 200") || page.starts_with("HTTP/1.1 200"),
        "{page}"
    );
    assert!(page.contains("You can close this window."));
    printed(&seen, "Login complete").await;
    let login: Value = serde_json::from_str(&fs::read_to_string(&result).unwrap()).unwrap();
    assert!(login["access_token"]
        .as_str()
        .unwrap()
        .starts_with("TOKEN-"));
    assert_eq!(
        login["redirect_uri"],
        format!("http://127.0.0.1:{host_port}/oauth/callback"),
        "the redirect URI reaches the token endpoint unchanged"
    );
    until(&flow_seen, |event| event["type"] == "callback").await;
    until(&flow_seen, |event| {
        event["type"] == "ended" && event["reason"] == "callbackDelivered"
    })
    .await;
    closed(device_port).await;
    assert!(
        app.state::<AuthTunnelState>().is_empty().await,
        "the tunnel leaves nothing behind"
    );
    // What the app kept: the fixed texts of the engine and the scanner's hint, never a code, a state or a verifier.
    let everything = format!(
        "{}{}",
        flow_seen
            .lock()
            .unwrap()
            .iter()
            .map(Value::to_string)
            .collect::<String>(),
        hint_event
    );
    for secret in [
        query_of(&authorize, "state"),
        login["access_token"].as_str().unwrap().to_owned(),
    ] {
        assert!(!everything.contains(&secret), "{secret} reached an event");
    }

    // 2. A login that uses a device code prints no redirect: nothing is detected, so nothing could be tunnelled.
    let (session, seen) = terminal().await;
    let device = directory.join("device.json");
    rig.run(app, &session, "device", &device, 20, "").await;
    printed(&seen, "Login complete").await;
    assert!(device.exists());
    assert!(
        seen.lock()
            .unwrap()
            .iter()
            .all(|event| event["type"] != "authHint"),
        "a device-code login is not a sign-in tunnel"
    );

    // 3. A tool that prints no address and only calls `xdg-open`: the request arrives through the real wrapper and
    //    `browser-watch`, the tunnel is bound before the page opens on the device, and the login completes.
    app.manage(BrowserWatches::default());
    let (session, seen) = terminal().await;
    let (events, watched) = watch_events::collector();
    let watch = browser_watch_start(
        access_lease(),
        app.state(),
        app.state(),
        session.clone(),
        events,
    )
    .await
    .unwrap()
    .into_inner()
    .unwrap();
    watch_events::until(&watched, |event| event["type"] == "ready").await;
    let result = directory.join("open.json");
    // A real provider is not on the host's loopback: a loopback page would need a tunnel of its own.
    let provider = rig.idp.replace("127.0.0.1", "idp.test");
    rig.run(app, &session, "open", &result, 20, &provider).await;
    let (open, _) = watch_events::until(&watched, |event| event["type"] == "open").await;
    assert_eq!(open["launcher"], "xdg-open");
    let url = open["url"].as_str().unwrap();
    // What the banner asks the native side about the page: the port its redirect needs on the device.
    let inspection = serde_json::to_value(
        crate::auth_browser::inspect_auth_url(access_lease(), url.to_owned())
            .unwrap()
            .into_inner()
            .unwrap(),
    )
    .unwrap();
    let ports = inspection["callbackPorts"].as_array().unwrap();
    assert_eq!(ports.len(), 1, "{inspection}");
    let host_port = ports[0].as_u64().unwrap() as u16;
    let device_port = owned_sshd::free_port();
    let (_, flow_seen) = tunnel(
        app,
        &session,
        hint(host_port, "/oauth/callback", "launcher"),
        device_port,
    )
    .await;
    assert!(!result.exists(), "the page has not opened yet");
    let page = browse(url, device_port).await;
    assert!(page.contains("You can close this window."), "{page}");
    printed(&seen, "Login complete").await;
    let login: Value = serde_json::from_str(&fs::read_to_string(&result).unwrap()).unwrap();
    assert_eq!(
        login["redirect_uri"],
        format!("http://127.0.0.1:{host_port}/oauth/callback")
    );
    until(&flow_seen, |event| {
        event["type"] == "ended" && event["reason"] == "callbackDelivered"
    })
    .await;
    closed(device_port).await;
    assert!(
        !output(&seen).contains("/authorize?")
            && seen
                .lock()
                .unwrap()
                .iter()
                .all(|event| event["type"] != "authHint"),
        "the address was never in the terminal: only the launcher reported it"
    );
    browser_watch_stop(app.state(), session, watch)
        .await
        .unwrap();
}
