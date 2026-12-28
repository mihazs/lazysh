use std::{io, os::windows::io::AsRawHandle};
use windows_sys::Win32::Foundation::{SetHandleInformation, HANDLE_FLAG_INHERIT};

/// Windows hands every inheritable handle to a child even when its streams are null, so a child that
/// outlives this process would hold the reply's pipes, and with them the SSH exec channel.
// shortcut: only the three standard handles; a shell that leaks further ones needs CreateProcessW
// with an explicit handle list.
pub(crate) fn keep_standard_handles() {
    for handle in [
        io::stdin().as_raw_handle(),
        io::stdout().as_raw_handle(),
        io::stderr().as_raw_handle(),
    ] {
        // SAFETY: only the flag of this process's own standard handle changes. A missing handle
        // fails the call and has nothing to keep.
        unsafe { SetHandleInformation(handle.cast(), HANDLE_FLAG_INHERIT, 0) };
    }
}
