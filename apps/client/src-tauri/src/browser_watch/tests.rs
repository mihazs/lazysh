use super::*;
use serde_json::json;

fn line(value: Value) -> Vec<u8> {
    value.to_string().into_bytes()
}
fn event(value: Value) -> BrowserEvent {
    match read(&line(value)).unwrap() {
        Line::Event(event) => event,
        Line::Quiet => panic!("expected an event"),
    }
}
fn open(url: &str) -> Value {
    json!({"type":"open","id":"a1","url":url,"launcher":"xdg-open","pid":42,"chain":["python3","aws","zsh"],"listeners":[{"port":36871,"address":"0.0.0.0","process":"aws"}],"at":"2026-11-13T10:00:00Z"})
}

#[test]
fn an_open_request_carries_only_the_link_the_launcher_and_the_names_of_who_asked() {
    let expected = BrowserEvent::Open(OpenRequest {
        id: "a1".into(),
        url: "https://idp.example/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A36871%2Fcb"
            .into(),
        launcher: "xdg-open".into(),
        chain: vec!["python3".into(), "aws".into(), "zsh".into()],
    });
    assert_eq!(
        event(open(
            "https://idp.example/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A36871%2Fcb"
        )),
        expected
    );
    // What the renderer is sent, field by field: nothing else leaves this module.
    assert_eq!(
        serde_json::to_value(&expected).unwrap(),
        json!({"type":"open","id":"a1","url":"https://idp.example/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A36871%2Fcb","launcher":"xdg-open","chain":["python3","aws","zsh"]})
    );
}

#[test]
fn a_link_that_is_not_a_plain_web_address_is_never_sent_on() {
    for url in [
        "file:///etc/passwd",
        "javascript:alert(1)",
        "intent://scan#Intent;scheme=zxing;end",
        "https://user:secret@idp.example/",
        "https://idp.example/with space",
        "https://idp.example/\\evil",
        "ftp://idp.example/",
        "",
    ] {
        assert!(
            matches!(read(&line(open(url))).unwrap(), Line::Quiet),
            "{url} must be ignored"
        );
    }
    let long = format!("https://idp.example/{}", "a".repeat(5000));
    assert!(matches!(read(&line(open(&long))).unwrap(), Line::Quiet));
}

#[test]
fn names_are_plain_text_and_a_request_without_an_id_or_launcher_is_ignored() {
    let mut frame = open("https://idp.example/");
    frame["chain"] = json!(["ok", "\u{202e}evil", "tab\there", "x".repeat(65), 7, "fine"]);
    let BrowserEvent::Open(request) = event(frame) else {
        panic!()
    };
    assert_eq!(request.chain, ["ok", "fine"]);
    let mut many = open("https://idp.example/");
    many["chain"] = json!((0..20).map(|n| format!("p{n}")).collect::<Vec<_>>());
    let BrowserEvent::Open(request) = event(many) else {
        panic!()
    };
    assert_eq!(request.chain.len(), 8);
    for field in ["id", "launcher"] {
        let mut frame = open("https://idp.example/");
        frame.as_object_mut().unwrap().remove(field);
        assert!(matches!(read(&line(frame)).unwrap(), Line::Quiet));
    }
    let mut frame = open("https://idp.example/");
    frame["launcher"] = json!("x".repeat(33));
    assert!(matches!(read(&line(frame)).unwrap(), Line::Quiet));
}

#[test]
fn the_other_frames_start_stop_or_say_nothing() {
    assert_eq!(
        event(json!({"type":"hello","protocol":1,"version":"1","pid":1})),
        BrowserEvent::Ready
    );
    assert_eq!(
        event(json!({"type":"hello","protocol":2})),
        BrowserEvent::Unavailable {
            reason: "unsupported_protocol"
        }
    );
    assert_eq!(
        read(COMPANION_REQUIRED.as_bytes())
            .ok()
            .map(|line| matches!(
                line,
                Line::Event(BrowserEvent::Unavailable {
                    reason: "companion_required"
                })
            )),
        Some(true)
    );
    for reason in ["replaced", "terminated", "stdin-closed", "failed"] {
        assert_eq!(event(json!({"type":"end","reason":reason})), closed(reason));
    }
    assert_eq!(
        event(json!({"type":"end","reason":"something new"})),
        closed("ended")
    );
    assert!(matches!(
        read(&line(json!({"type":"heartbeat","at":"x"}))).unwrap(),
        Line::Quiet
    ));
    assert!(matches!(
        read(&line(json!({"type":"progress"}))).unwrap(),
        Line::Quiet
    ));
    for bad in [
        "{ not json",
        "[]",
        "{\"type\":3}",
        "usage: lazysh-agent",
        "",
    ] {
        assert_eq!(read(bad.as_bytes()).err().unwrap().kind(), "invalid_output");
    }
}

#[test]
fn events_leave_in_the_shape_the_renderer_reads() {
    assert_eq!(
        serde_json::to_value(BrowserEvent::Ready).unwrap(),
        json!({"type":"ready"})
    );
    assert_eq!(
        serde_json::to_value(BrowserEvent::Unavailable {
            reason: "companion_required"
        })
        .unwrap(),
        json!({"type":"unavailable","reason":"companion_required"})
    );
    assert_eq!(
        serde_json::to_value(closed("replaced")).unwrap(),
        json!({"type":"closed","reason":"replaced"})
    );
}

#[test]
fn the_shim_status_keeps_two_facts_and_says_when_the_companion_lacks_the_command() {
    let report = json!({"schemaVersion":1,"action":"status","installed":true,"shims":[{"path":"/home/me/.local/share/lazysh/x"}],"startup":[],"watcher":{"attached":false}}).to_string();
    assert_eq!(
        shim_status(&report).unwrap(),
        Some(ShimStatus {
            installed: true,
            attached: false
        })
    );
    assert_eq!(
        serde_json::to_value(shim_status(&report).unwrap()).unwrap(),
        json!({"installed":true,"attached":false})
    );
    assert_eq!(
        shim_status(&format!("{COMPANION_REQUIRED}\n")).unwrap(),
        None
    );
    for bad in [
        "",
        "not json",
        "{}",
        "{\"installed\":1,\"watcher\":{\"attached\":true}}",
        "{\"installed\":true}",
    ] {
        assert_eq!(
            shim_status(bad).err().unwrap().kind(),
            "invalid_output",
            "{bad}"
        );
    }
}

#[test]
fn browser_requests_are_refused_until_the_protocol_is_negotiated() {
    let request = event(open("https://example.com/"));
    let mut ready = false;
    assert_eq!(
        admit(&request, &mut ready).unwrap_err().kind(),
        "invalid_output"
    );
    admit(&BrowserEvent::Ready, &mut ready).unwrap();
    admit(&request, &mut ready).unwrap();
}
