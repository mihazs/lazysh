use std::{
    io,
    os::windows::{ffi::OsStrExt, io::AsRawHandle},
    path::Path,
};
use windows_sys::Win32::{
    Foundation::{CloseHandle, SetHandleInformation, HANDLE_FLAG_INHERIT},
    System::Threading::{CreateProcessW, PROCESS_INFORMATION, STARTF_USESTDHANDLES, STARTUPINFOW},
};

/// Start `program` with no handle of this process at all, its standard streams empty. `Command`
/// cannot: it always passes on every inheritable handle, and a shell may have left this process more
/// than the three standard ones. `args` are joined unquoted, so none may hold a space or a quote.
pub(crate) fn spawn_inheriting_nothing(
    program: &Path,
    args: &[&str],
    flags: u32,
) -> io::Result<()> {
    let name: Vec<u16> = program.as_os_str().encode_wide().chain([0]).collect();
    // A Windows path cannot hold a quote.
    let mut line: Vec<u16> = "\""
        .encode_utf16()
        .chain(program.as_os_str().encode_wide())
        .chain(format!("\" {}", args.join(" ")).encode_utf16())
        .chain([0])
        .collect();
    // SAFETY: both structures are plain data for which zero is a valid value.
    let (mut startup, mut process): (STARTUPINFOW, PROCESS_INFORMATION) =
        unsafe { std::mem::zeroed() };
    startup.cb = std::mem::size_of::<STARTUPINFOW>() as u32;
    // Null standard handles, stated: otherwise the child is given this process's handle values.
    startup.dwFlags = STARTF_USESTDHANDLES;
    // SAFETY: the strings are NUL-terminated and the command line is writable, as the call requires;
    // every pointer outlives the call.
    let created = unsafe {
        CreateProcessW(
            name.as_ptr(),
            line.as_mut_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            0,
            flags,
            std::ptr::null(),
            std::ptr::null(),
            &startup,
            &mut process,
        )
    };
    if created == 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: the two handles the call returned, closed once.
    unsafe {
        CloseHandle(process.hThread);
        CloseHandle(process.hProcess);
    }
    Ok(())
}

/// Windows hands every inheritable handle to a child even when its streams are null, so a child that
/// outlives this process would hold the reply's pipes, and with them the SSH exec channel.
// shortcut: only the three standard handles; a child that needs none at all, or a shell that leaks
// further ones, takes `spawn_inheriting_nothing`.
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
