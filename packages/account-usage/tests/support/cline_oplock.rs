use super::{available, probe, STORE};
use std::fs::{File, OpenOptions};
use std::io;
use std::os::windows::fs::OpenOptionsExt;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::path::Path;
use std::ptr::{null, null_mut};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};
use windows_sys::Win32::Foundation::{ERROR_IO_PENDING, WAIT_OBJECT_0};
use windows_sys::Win32::Storage::FileSystem::{
    GetVolumeInformationByHandleW, FILE_FLAG_OVERLAPPED,
};
use windows_sys::Win32::System::Ioctl::FSCTL_REQUEST_OPLOCK_LEVEL_1;
use windows_sys::Win32::System::Threading::{CreateEventW, WaitForSingleObject};
use windows_sys::Win32::System::IO::{
    CancelIoEx, DeviceIoControl, GetOverlappedResult, OVERLAPPED,
};

const STORE_DEADLINE: Duration = Duration::from_secs(3);
const RECEIPT_BUDGET: Duration = Duration::from_secs(2);
const RECOVERY_BUDGET: Duration = Duration::from_secs(5);
const READERS: usize = 4;

struct BreakNotification {
    event: OwnedHandle,
    request: Box<OVERLAPPED>,
}

impl BreakNotification {
    fn wait(&self, budget: Duration) -> bool {
        // SAFETY: the notification owns the event until the operation has finished.
        unsafe {
            WaitForSingleObject(self.event.as_raw_handle(), budget.as_millis() as u32)
                == WAIT_OBJECT_0
        }
    }
}

struct Oplock {
    file: File,
    notification: Option<BreakNotification>,
}

impl Oplock {
    fn hold(path: &Path) -> Self {
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .custom_flags(FILE_FLAG_OVERLAPPED)
            .open(path)
            .expect("open the owned oplock holder");
        let mut filesystem = [0u16; 16];
        // SAFETY: file is open and the filesystem buffer has the specified size.
        let known_filesystem = unsafe {
            GetVolumeInformationByHandleW(
                file.as_raw_handle(),
                null_mut(),
                0,
                null_mut(),
                null_mut(),
                null_mut(),
                filesystem.as_mut_ptr(),
                filesystem.len() as u32,
            )
        };
        assert_ne!(known_filesystem, 0, "identify the fixture filesystem");
        assert_eq!(
            String::from_utf16_lossy(&filesystem[..4]),
            "NTFS",
            "fixture must be NTFS"
        );

        // SAFETY: no security attributes or name are required for an owned manual-reset event.
        let event = unsafe { CreateEventW(null(), 1, 0, null()) };
        assert!(!event.is_null(), "create the oplock break event");
        // SAFETY: CreateEventW returned a new, non-null handle owned by this guard.
        let event = unsafe { OwnedHandle::from_raw_handle(event) };
        let mut request = Box::new(OVERLAPPED {
            hEvent: event.as_raw_handle(),
            ..OVERLAPPED::default()
        });
        // SAFETY: the legacy request uses only OVERLAPPED after return. Keep it and the event
        // alive in the holder until the break notification is delivered or cancellation drains.
        let completed = unsafe {
            DeviceIoControl(
                file.as_raw_handle(),
                FSCTL_REQUEST_OPLOCK_LEVEL_1,
                null(),
                0,
                null_mut(),
                0,
                null_mut(),
                request.as_mut(),
            )
        };
        assert_eq!(completed, 0, "the exclusive oplock request must pend");
        assert_eq!(
            io::Error::last_os_error().raw_os_error(),
            Some(ERROR_IO_PENDING as i32),
            "exclusive oplock admission failed"
        );
        Self {
            file,
            notification: Some(BreakNotification { event, request }),
        }
    }

    fn witness_break(&self, limit: Instant) {
        let notification = self.notification.as_ref().unwrap();
        assert!(
            notification.wait(limit.saturating_duration_since(Instant::now())),
            "no break receipt for an owned store"
        );
        let mut result = 0;
        // SAFETY: the event has signalled and these pointers stay valid through the result call.
        let received = unsafe {
            GetOverlappedResult(
                self.file.as_raw_handle(),
                notification.request.as_ref(),
                &mut result,
                0,
            )
        };
        assert_ne!(
            received, 0,
            "oplock break notification did not complete successfully"
        );
    }
}

impl Drop for Oplock {
    fn drop(&mut self) {
        let notification = self.notification.take().unwrap();
        if !notification.wait(Duration::ZERO) {
            // SAFETY: cancel only our request. File and notification are still live.
            unsafe { CancelIoEx(self.file.as_raw_handle(), notification.request.as_ref()) };
            if !notification.wait(RECOVERY_BUDGET) {
                // Keep storage the kernel might still reference alive. The holder file closes
                // even on this error path, and the dedicated test process reclaims the event.
                std::mem::forget(notification);
                if !thread::panicking() {
                    panic!("oplock teardown notification exceeded its deadline");
                }
            }
        }
    }
}

fn valid_store(directory: &Path, name: &str) -> std::path::PathBuf {
    let path = directory.join(name);
    std::fs::write(&path, STORE).expect("write the synthetic store");
    path
}

fn control_recovers(path: &Path) -> bool {
    let end = Instant::now() + RECOVERY_BUDGET;
    while Instant::now() < end {
        if probe(path) {
            return true;
        }
        thread::sleep(Duration::from_millis(25));
    }
    false
}

#[test]
#[ignore = "run alone on Windows NTFS to own all four production reader slots"]
fn blocked_ntfs_stores_bound_callers_and_recover_reader_slots() {
    let directory = tempfile::tempdir().unwrap();
    let control = valid_store(directory.path(), "control.json");
    assert!(available(&control), "the unlocked control store reads");
    let stores: Vec<_> = (0..READERS)
        .map(|index| valid_store(directory.path(), &format!("held-{index}.json")))
        .collect();
    let recovered_while_held = thread::scope(|scope| {
        // Holders live inside the scope, so unwinding closes them before the callers are joined.
        let holders: Vec<_> = stores.iter().map(|path| Oplock::hold(path)).collect();
        let start = Instant::now();
        let callers: Vec<_> = stores
            .iter()
            .map(|path| {
                let (send, receive) = mpsc::channel();
                scope.spawn(move || {
                    let begin = Instant::now();
                    let found = probe(path);
                    let _ = send.send((found, begin.elapsed()));
                });
                receive
            })
            .collect();
        for (holder, caller) in holders.iter().zip(&callers) {
            holder.witness_break(start + RECEIPT_BUDGET);
            assert_eq!(
                caller.try_recv(),
                Err(mpsc::TryRecvError::Empty),
                "the store lookup must still be pending at the break receipt"
            );
        }
        assert!(
            !probe(&control),
            "the fifth read must be refused while four slots are held"
        );
        assert!(
            start.elapsed() < STORE_DEADLINE,
            "the gate must refuse before the holders' deadlines"
        );
        let caller_limit = STORE_DEADLINE + RECEIPT_BUDGET;
        for caller in callers {
            let (found, elapsed) = caller
                .recv_timeout(caller_limit.saturating_sub(start.elapsed()))
                .expect(
                    "a blocked caller did not return within the deadline and scheduler tolerance",
                );
            assert!(!found, "a held store must miss");
            assert!(
                elapsed >= STORE_DEADLINE && elapsed <= caller_limit,
                "the lookup blocked by the oplock must use the caller deadline"
            );
        }
        let recovered = control_recovers(&control);
        // Closing the holders without acknowledging earlier releases any opens the OS did not cancel.
        drop(holders);
        recovered
    });
    assert!(
        control_recovers(&control),
        "a reader slot must recover after holder closure"
    );
    println!("NTFS oplock receipts: four pending lookups, fifth refused, a slot recovered before holder close: {recovered_while_held}");
}
