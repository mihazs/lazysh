use super::*;
use std::sync::{Arc, Mutex as StdMutex};

fn lease() -> AccessLease {
    crate::app_lock::AccessState::disabled()
        .lease(None)
        .unwrap()
}
/// A watch that runs until it is cancelled, then ends with `finish`.
async fn start(
    registry: &Registry,
    session: &str,
    finish: &'static str,
) -> (Result<String>, Arc<StdMutex<Vec<String>>>) {
    let seen = Arc::new(StdMutex::new(Vec::new()));
    let sink = seen.clone();
    let events = Channel::new(move |body| {
        if let tauri::ipc::InvokeResponseBody::Json(text) = body {
            sink.lock().unwrap().push(text);
        }
        Ok(())
    });
    let token = registry
        .start(
            &lease(),
            session.into(),
            events,
            |mut cancel| async move {
                let _ = cancel.changed().await;
                Ok(finish.to_owned())
            },
            |error| error.kind().to_owned(),
        )
        .await;
    (token, seen)
}

#[tokio::test]
async fn a_stop_ends_the_watch_and_its_last_event_reaches_the_renderer() {
    let registry = Registry::new(2);
    let (token, seen) = start(&registry, "a", "stopped").await;
    registry.stop("a", &token.unwrap()).await.unwrap();
    assert_eq!(*seen.lock().unwrap(), ["\"stopped\""]);
}

#[tokio::test]
async fn a_session_has_one_watch_a_newer_one_replaces_it_and_other_sessions_keep_theirs() {
    let registry = Registry::new(2);
    let (first, first_seen) = start(&registry, "a", "replaced").await;
    let (other, other_seen) = start(&registry, "b", "other").await;
    let (second, _) = start(&registry, "a", "second").await;
    let (first, other, second) = (first.unwrap(), other.unwrap(), second.unwrap());
    // The replaced watch ends by itself; stopping it late is harmless and never ends its successor.
    tokio::time::timeout(Duration::from_secs(2), async {
        while first_seen.lock().unwrap().is_empty() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .unwrap();
    registry.stop("a", &first).await.unwrap();
    assert!(other_seen.lock().unwrap().is_empty());
    registry.stop("b", &other).await.unwrap();
    assert_eq!(*other_seen.lock().unwrap(), ["\"other\""]);
    registry.stop("a", &second).await.unwrap();
}

#[tokio::test]
async fn a_watch_belongs_to_its_session_and_the_number_of_watches_is_bounded() {
    let registry = Registry::new(2);
    let (a, _) = start(&registry, "a", "x").await;
    let (b, _) = start(&registry, "b", "y").await;
    let (a, b) = (a.unwrap(), b.unwrap());
    assert_eq!(
        registry.stop("b", &a).await.unwrap_err().kind(),
        "invalid_input"
    );
    assert_eq!(
        start(&registry, "c", "z").await.0.unwrap_err().kind(),
        "busy"
    );
    registry.stop("a", &a).await.unwrap();
    registry.stop("b", &b).await.unwrap();
    assert!(start(&registry, "c", "z").await.0.is_ok());
    assert!(registry.stop("a", "unknown").await.is_ok());
}

#[tokio::test]
async fn the_app_lock_cancels_every_watch() {
    let registry = Registry::new(4);
    let (_, one) = start(&registry, "a", "one").await;
    let (_, two) = start(&registry, "b", "two").await;
    registry.cancel_for_lock().await;
    tokio::time::timeout(Duration::from_secs(2), async {
        while registry
            .watches
            .lock()
            .await
            .values()
            .any(|watch| !*watch.done.borrow())
        {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .unwrap();
    // The lock ends the access the events travel under, so a locked app is told nothing.
    let _ = (one, two);
}

#[test]
fn an_oversized_line_is_refused_even_when_the_newline_arrives_in_the_same_chunk() {
    assert_eq!(line_end(b"abc\n", 3).unwrap(), Some(3));
    assert_eq!(
        line_end(b"abcd\n", 3).unwrap_err().kind(),
        "output_too_large"
    );
    assert_eq!(line_end(b"abcd", 3).unwrap_err().kind(), "output_too_large");
}
