//! What the owned-OpenSSH watch fixtures share: events as the renderer would see them, and waiting for one.
use super::*;
use serde_json::Value;
use std::{sync::Mutex, time::Instant};

/// A channel whose events reach the test in the order the companion sent them.
pub(super) fn collector<E>() -> (Channel<E>, Arc<Mutex<Vec<Value>>>) {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let sink = seen.clone();
    let channel = Channel::new(move |body| {
        let tauri::ipc::InvokeResponseBody::Json(text) = body else {
            unreachable!()
        };
        sink.lock()
            .unwrap()
            .push(serde_json::from_str(&text).unwrap());
        Ok(())
    });
    (channel, seen)
}

/// The first event, from the start, that `wanted` accepts, and how long the wait took.
pub(super) async fn until(
    seen: &Arc<Mutex<Vec<Value>>>,
    wanted: impl Fn(&Value) -> bool,
) -> (Value, Duration) {
    let started = Instant::now();
    timeout(Duration::from_secs(8), async {
        let mut taken = 0;
        loop {
            let next = seen.lock().unwrap().get(taken).cloned();
            match next {
                Some(event) if wanted(&event) => return (event, started.elapsed()),
                Some(_) => taken += 1,
                None => tokio::time::sleep(Duration::from_millis(5)).await,
            }
        }
    })
    .await
    .expect("the expected event did not arrive")
}

/// Starts a watch while the host's companion is one that predates the command: it answers with a usage error (exit
/// status 2), and the client must report once that the companion is required. The real companion is put back afterwards.
pub(super) async fn reports_outdated_companion<E, F: std::future::Future<Output = ()>>(
    directory: &std::path::Path,
    start: impl FnOnce(Channel<E>) -> F,
) {
    use std::os::unix::fs::PermissionsExt;
    let executable = directory.join("bin/lazysh-agent");
    let held = directory.join("bin/held-companion");
    fs::rename(&executable, &held).unwrap();
    fs::write(&executable, "#!/bin/sh\nexit 2\n").unwrap();
    fs::set_permissions(&executable, fs::Permissions::from_mode(0o700)).unwrap();
    let (events, seen) = collector();
    start(events).await;
    let (unavailable, _) = until(&seen, |event| event["type"] == "unavailable").await;
    assert_eq!(unavailable["reason"], "companion_required");
    fs::remove_file(&executable).unwrap();
    fs::rename(&held, &executable).unwrap();
}
