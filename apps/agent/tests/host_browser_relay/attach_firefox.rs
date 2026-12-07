//! Attaching to a Firefox the user already runs (docs/host-browser.md, "Attaching to the normal profile"). The
//! user's Firefox is the stand-in of `support/fake_firefox_bidi.py`, started the way the user starts it (a profile
//! and a debug port), a separate process that keeps its contexts and its one session between relays; the real
//! Firefox is used where the host has one.
use super::attach::{open_attach, Flavor, UserBrowser};
use super::firefox::{firefox, fixture};
use super::*;

const TWO_PAGES: &str = "http://a.test/one http://b.test/two";

/// A Firefox in a profile of the usual place, with these pages open, separated by spaces.
fn user_firefox(fixture: &Fixture, envs: &[(&str, &str)]) -> UserBrowser {
    let profile = fixture.home()[0].1.join(".mozilla/firefox/abc.default");
    UserBrowser::start_as(Flavor::Firefox, fixture, &profile, envs)
}

fn with_pages(fixture: &Fixture, pages: &str) -> UserBrowser {
    user_firefox(fixture, &[("FAKE_PAGES", pages)])
}

#[test]
fn discovery_lists_a_running_firefox_and_omits_what_is_not_the_users_or_not_listening() {
    let fixture = fixture();
    let standard = user_firefox(&fixture, &[]);
    // Started with a profile of its own: found by its command line.
    let own = UserBrowser::start_as(
        Flavor::Firefox,
        &fixture,
        &fixture.directory.path().join("own-profile"),
        &[],
    );
    // The relay's own managed Firefox is not the user's, and cannot be attached to.
    let managed = UserBrowser::start_as(
        Flavor::Firefox,
        &fixture,
        &fixture.state.join("host-browser/profile-managed"),
        &[],
    );
    // What a quit Firefox leaves behind, and a file that names another host than the loopback.
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let live = listener.local_addr().unwrap().port();
    let free = {
        let other = TcpListener::bind("127.0.0.1:0").unwrap();
        other.local_addr().unwrap().port()
    };
    for (profile, host, port) in [("stale", "127.0.0.1", free), ("remote", "10.0.0.5", live)] {
        let directory = fixture.home()[0].1.join(".mozilla/firefox").join(profile);
        fs::create_dir_all(&directory).unwrap();
        fs::write(
            directory.join("WebDriverBiDiServer.json"),
            json!({"ws_host": host, "ws_port": port}).to_string(),
        )
        .unwrap();
    }

    let found = fixture.discovered();
    let firefox = |browser: &UserBrowser| (browser.id(), "Firefox".to_string());
    assert!(found.contains(&firefox(&standard)) && found.contains(&firefox(&own)));
    let listed = |port: u16| found.iter().any(|(id, _)| *id == format!("firefox-{port}"));
    assert!(!listed(free) && !listed(live), "{found:?}");
    assert!(!found.contains(&firefox(&managed)));
    fixture.assert_discovery_is_opaque_and_current(standard, &["own-profile", "WebDriverBiDi"]);
}

#[test]
fn attaching_lists_the_open_contexts_drives_them_and_leaves_firefox_as_it_was() {
    let fixture = fixture();
    let browser = with_pages(&fixture, TWO_PAGES);
    let mut client = fixture.attached(&browser.id());
    assert_eq!(client.known.state["capabilities"]["attached"], true);
    assert_eq!(client.known.ids(), ["C1", "C2"]);
    client.until("the titles", |known| {
        known.at("Title of a.test/one", "http://a.test/one")
    });

    client.switches_and_navigates("C2");

    // A page the user opened is theirs: the client cannot close it.
    client.send(json!({"type": "closeTab", "id": "C1"}));
    client.until("the refusal", |known| known.refused("OperationRefused", 1));
    assert!(fixture.methods_named("browsingContext.close").is_empty());
    assert!(fixture.methods_named("browser.close").is_empty());

    // A page this view opened is its own to close; one left open when the view ends is closed with it.
    client.send(json!({"type": "newTab"}));
    client.until("a third page", |known| known.ids() == ["C1", "C2", "C3"]);
    client.send(json!({"type": "closeTab", "id": "C3"}));
    client.until("the third page gone", |known| known.ids() == ["C1", "C2"]);
    client.send(json!({"type": "newTab"}));
    client.until("a fourth page", |known| known.ids().contains(&"C4"));
    client.relay.stop();

    let closed: Vec<_> = fixture
        .eventually("browsingContext.close", 2)
        .iter()
        .map(|call| call["params"]["context"].as_str().unwrap().to_string())
        .collect();
    assert_eq!(closed, ["C3", "C4"]);
    // The session ends, so that the next client is not turned away, and no page the view left is still sized.
    assert_eq!(fixture.methods_named("session.end").len(), 1);
    let released: Vec<_> = fixture
        .methods_named("browsingContext.setViewport")
        .iter()
        .filter(|call| call["params"]["viewport"].is_null())
        .map(|call| call["params"]["context"].as_str().unwrap().to_string())
        .collect();
    assert!(released.contains(&"C1".into()) && released.contains(&"C2".into()));
    assert_every_command_is_allowed(&fixture, allow::bidi);
    assert!(browser.alive(), "the user's browser was stopped");
    assert_eq!(fixture.recorded("launches").unwrap().lines().count(), 1);

    // Attaching again finds Firefox as it was: the user's two pages, and the session free.
    let again = fixture.attached(&browser.id());
    assert_eq!(again.known.ids(), ["C1", "C2"]);
    again.relay.stop();
}

#[test]
fn a_firefox_that_holds_a_session_is_busy_and_is_neither_restarted_nor_taken_over() {
    let fixture = fixture();
    let browser = user_firefox(
        &fixture,
        &[("FAKE_MODE", "leak-always"), ("FAKE_PAGES", TWO_PAGES)],
    );
    let mut relay = fixture.attach_relay();
    relay.send(open_attach(&browser.id(), true));
    assert_eq!(closed(&relay)["reason"], "BrowserSessionBusy");
    assert!(!relay.exit().success());
    // One refused `session.new`: no second browser, no `session.end` of someone else's session, no page touched.
    assert_eq!(fixture.methods(), ["session.new"]);
    assert_eq!(fixture.recorded("launches").unwrap().lines().count(), 1);
    assert!(browser.alive());
}

#[test]
fn an_attach_that_is_not_acknowledged_or_names_another_browser_contacts_nothing() {
    let fixture = fixture();
    let browser = with_pages(&fixture, TWO_PAGES);
    let id = browser.id();
    let mut as_chrome = open_attach(&id, true);
    as_chrome["browser"] = json!("chrome");
    fixture.assert_attach_ends_before_contact(
        &browser,
        vec![
            (open_attach(&id, false), "AttachNotAcknowledged"),
            (open_attach("firefox-1", true), "AttachTargetNotFound"),
            (
                open_attach(&id.replace("firefox", "chrome"), true),
                "AttachTargetNotFound",
            ),
            (as_chrome, "AttachTargetNotFound"),
        ],
    );
}

#[test]
fn a_server_that_does_not_answer_the_upgrade_with_the_accept_key_is_an_invalid_endpoint_not_a_refusal(
) {
    let fixture = fixture();
    let browser = user_firefox(&fixture, &[("FAKE_WS_ACCEPT", "wrong")]);
    fixture.assert_ends_on_one_connection(&browser, "BrowserEndpointInvalid");
}

/// The real browser: a Firefox the user started with a debug port is found, shown and left running, its session
/// free again for the next view.
#[test]
fn a_real_firefox_that_is_already_running_is_attached_and_left_running() {
    let Some(binary) = firefox() else {
        return;
    };
    Fixture::assert_real_browser_survives_two_views(
        binary,
        Flavor::Firefox,
        (
            &["--headless", "--no-remote"],
            &[
                ("MOZ_DISABLE_CONTENT_SANDBOX", "1"),
                ("MOZ_CRASHREPORTER_DISABLE", "1"),
            ],
        ),
        "Firefox",
    );
}
