//! What the phone may send to the host browser while Control is on (docs/host-browser.md, "Input mapping").
//!
//! The renderer's message is checked against the closed set before it is framed for the relay, so a field or a
//! message the relay does not know never leaves the device. The relay checks the same bounds again and refuses
//! every message while Control is off; these bounds only keep a malformed one from being sent at all.
use serde_json::{Map, Value};

/// A page is at most 2048 CSS pixels wide, the relay takes wheel travel to 10000 and text to 4 KiB.
const MAX_COORDINATE: f64 = 2048.0;
const MAX_TRAVEL: f64 = 10_000.0;
const MAX_TEXT: usize = 4 << 10;
const MAX_KEY: usize = 16;

/// Whether `input` is exactly one of the five input messages, with every field inside its bounds.
pub(super) fn is_input(input: &Value) -> bool {
    let Some(fields) = input.as_object() else {
        return false;
    };
    let number = |key: &str, low: f64, high: f64| {
        fields
            .get(key)
            .and_then(Value::as_f64)
            .is_some_and(|value| (low..=high).contains(&value))
    };
    let whole = |key: &str, high: u64| {
        fields
            .get(key)
            .and_then(Value::as_u64)
            .is_some_and(|value| value <= high)
    };
    let word = |key: &str, allowed: &[&str]| {
        fields
            .get(key)
            .and_then(Value::as_str)
            .is_some_and(|value| allowed.contains(&value))
    };
    let point = || number("x", 0.0, MAX_COORDINATE) && number("y", 0.0, MAX_COORDINATE);
    let (names, valid): (&[&str], bool) = match fields.get("type").and_then(Value::as_str) {
        Some("pointer") => (
            &["type", "kind", "x", "y", "button", "clickCount"],
            word("kind", &["move", "press", "release"])
                && point()
                && word("button", &["none", "left", "right"])
                && whole("clickCount", 3),
        ),
        Some("wheel") => (
            &["type", "x", "y", "deltaX", "deltaY"],
            point()
                && number("deltaX", -MAX_TRAVEL, MAX_TRAVEL)
                && number("deltaY", -MAX_TRAVEL, MAX_TRAVEL),
        ),
        Some("pinch") => (&["type", "scale"], number("scale", 1.0, 5.0)),
        Some("key") => (
            &["type", "key", "modifiers"],
            whole("modifiers", 0b1111) && text(fields, "key", 1, MAX_KEY),
        ),
        Some("text") => (&["type", "text"], text(fields, "text", 1, MAX_TEXT)),
        _ => return false,
    };
    valid && fields.len() == names.len() && names.iter().all(|name| fields.contains_key(*name))
}

/// A string field of `least` to `most` bytes.
fn text(fields: &Map<String, Value>, key: &str, least: usize, most: usize) -> bool {
    fields
        .get(key)
        .and_then(Value::as_str)
        .is_some_and(|value| (least..=most).contains(&value.len()))
}
