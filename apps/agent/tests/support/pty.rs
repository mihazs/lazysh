//! A real pseudo-terminal for the tests that need a process to have a controlling terminal.
use std::os::unix::process::CommandExt;
use std::process::Command;

/// A pseudo-terminal pair: the master's fd, the slave's fd and the slave's path.
pub fn open() -> (i32, i32, String) {
    let (mut master, mut slave) = (0, 0);
    // SAFETY: both pointers name live integers and the other arguments are null.
    let opened = unsafe {
        libc::openpty(
            &mut master,
            &mut slave,
            std::ptr::null_mut(),
            std::ptr::null(),
            std::ptr::null(),
        )
    };
    assert_eq!(opened, 0);
    let mut name = [0 as libc::c_char; 128];
    // SAFETY: `name` holds the 128 bytes it is told it may fill.
    assert_eq!(
        unsafe { libc::ttyname_r(slave, name.as_mut_ptr(), name.len()) },
        0
    );
    // SAFETY: ttyname_r wrote a NUL-terminated string.
    let path = unsafe { std::ffi::CStr::from_ptr(name.as_ptr()) }
        .to_str()
        .unwrap()
        .to_owned();
    (master, slave, path)
}

/// Makes `command` lead a new session whose controlling terminal is `slave`.
pub fn lead(command: &mut Command, master: i32, slave: i32) {
    // SAFETY: runs in the child between fork and exec and calls only async-signal-safe functions.
    unsafe {
        command.pre_exec(move || {
            if libc::setsid() < 0 || libc::ioctl(slave, libc::TIOCSCTTY, 0) < 0 {
                return Err(std::io::Error::last_os_error());
            }
            libc::close(master);
            Ok(())
        });
    }
}

pub fn close(master: i32, slave: i32) {
    // SAFETY: both fds came from `open` and are closed once.
    unsafe {
        libc::close(slave);
        libc::close(master);
    }
}
