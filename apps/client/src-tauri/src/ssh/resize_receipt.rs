//! Debug Android instrumentation for the owned keyboard-hide SSH session.
use serde::Serialize;
use std::collections::VecDeque;

const RETAINED: usize = 12;

#[derive(Serialize)]
struct Request {
    #[serde(skip)]
    ordinal: u64,
    columns: u32,
    rows: u32,
    queued: bool,
    outcome: Option<bool>,
}

#[derive(Serialize)]
struct Receipt {
    #[serde(skip)]
    session: String,
    count: u64,
    requests: VecDeque<Request>,
}

#[derive(Default)]
struct Recorder {
    active: Option<Receipt>,
    ordinal: u64,
}

impl Recorder {
    fn arm(&mut self, session: String) -> bool {
        if self.active.is_some() || session.is_empty() || session.len() > 128 {
            return false;
        }
        self.active = Some(Receipt {
            session,
            count: 0,
            requests: VecDeque::with_capacity(RETAINED),
        });
        true
    }

    fn begin(&mut self, session: &str, columns: u32, rows: u32) -> Option<u64> {
        let receipt = self
            .active
            .as_mut()
            .filter(|receipt| receipt.session == session)?;
        self.ordinal = self.ordinal.checked_add(1)?;
        receipt.count += 1;
        if receipt.requests.len() == RETAINED {
            receipt.requests.pop_front();
        }
        receipt.requests.push_back(Request {
            ordinal: self.ordinal,
            columns,
            rows,
            queued: false,
            outcome: None,
        });
        Some(self.ordinal)
    }

    fn update(&mut self, ordinal: Option<u64>, mark: impl FnOnce(&mut Request)) {
        if let Some(request) = self.active.as_mut().and_then(|receipt| {
            receipt
                .requests
                .iter_mut()
                .find(|request| Some(request.ordinal) == ordinal)
        }) {
            mark(request);
        }
    }

    fn take(&mut self, session: &str) -> Option<Receipt> {
        if self.active.as_ref()?.session == session {
            self.active.take()
        } else {
            None
        }
    }
}

#[cfg(all(debug_assertions, target_os = "android"))]
mod android {
    use super::*;
    use jni::{
        objects::{JClass, JString},
        sys::{jboolean, jstring, JNI_FALSE},
        JNIEnv,
    };
    use std::sync::{LazyLock, Mutex};

    static RECORDER: LazyLock<Mutex<Recorder>> = LazyLock::new(|| Mutex::new(Recorder::default()));

    pub(in crate::ssh) fn begin(session: &str, columns: u32, rows: u32) -> Option<u64> {
        RECORDER.lock().ok()?.begin(session, columns, rows)
    }

    pub(in crate::ssh) fn update(ordinal: Option<u64>, queued: bool, outcome: Option<bool>) {
        if ordinal.is_some() {
            if let Ok(mut recorder) = RECORDER.lock() {
                recorder.update(ordinal, |request| {
                    request.queued |= queued;
                    request.outcome = outcome;
                });
            }
        }
    }

    #[no_mangle]
    pub extern "system" fn Java_app_lazysh_client_NativeResizeReceipt_arm(
        mut env: JNIEnv,
        _: JClass,
        session: JString,
    ) -> jboolean {
        let Ok(session) = env.get_string(&session) else {
            return JNI_FALSE;
        };
        RECORDER
            .lock()
            .is_ok_and(|mut recorder| recorder.arm(session.into()))
            .into()
    }

    #[no_mangle]
    pub extern "system" fn Java_app_lazysh_client_NativeResizeReceipt_take(
        mut env: JNIEnv,
        _: JClass,
        session: JString,
    ) -> jstring {
        let receipt = (|| {
            let session: String = env.get_string(&session).ok()?.into();
            let receipt = RECORDER.lock().ok()?.take(&session)?;
            env.new_string(serde_json::to_string(&receipt).ok()?).ok()
        })();
        receipt.map_or(std::ptr::null_mut(), JString::into_raw)
    }
}

#[cfg(all(debug_assertions, target_os = "android"))]
pub(super) use android::{begin, update};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn captures_only_the_owned_window_and_bounds_overlapping_requests() {
        let mut recorder = Recorder::default();
        assert!(recorder.arm("owned-private-session".into()));
        assert!(!recorder.arm("another-session".into()));
        assert_eq!(recorder.begin("another-session", 80, 24), None);
        let expired = recorder.begin("owned-private-session", 49, 14);
        for row in 15..=30 {
            recorder.begin("owned-private-session", 49, row);
        }
        let pending = recorder.begin("owned-private-session", 49, 31);
        let rejected = recorder.begin("owned-private-session", 49, 32);
        let accepted = recorder.begin("owned-private-session", 49, 33);
        recorder.update(pending, |request| request.queued = true);
        recorder.update(rejected, |request| request.outcome = Some(false));
        recorder.update(accepted, |request| {
            request.queued = true;
            request.outcome = Some(true);
        });
        recorder.update(expired, |_| panic!("evicted request was updated"));
        assert!(recorder.take("another-session").is_none());
        let receipt =
            serde_json::to_value(recorder.take("owned-private-session").unwrap()).unwrap();
        assert_eq!(receipt["count"], 20);
        let requests = receipt["requests"].as_array().unwrap();
        assert_eq!(requests.len(), RETAINED);
        assert_eq!(
            &requests[RETAINED - 3..],
            [
                serde_json::json!({"columns":49,"rows":31,"queued":true,"outcome":null}),
                serde_json::json!({"columns":49,"rows":32,"queued":false,"outcome":false}),
                serde_json::json!({"columns":49,"rows":33,"queued":true,"outcome":true}),
            ],
        );
        assert!(!receipt.to_string().contains("owned-private-session"));

        assert!(recorder.arm("owned-private-session".into()));
        recorder.begin("owned-private-session", 50, 25);
        recorder.update(pending, |_| {
            panic!("retired request changed the next observation")
        });
        assert!(recorder.take("owned-private-session").is_some());
        assert!(recorder.take("owned-private-session").is_none());
    }
}
