//! Local VT extensions, including host-owned file snapshots retained by the native image lifetime.
//
// Modified by lazysh: `Terminal::set_max_scrollback` below (libghostty-vt takes the
// scrollback byte limit at any time; the binding only set it when the terminal was
// created); upstream license retained. See ../../PROVENANCE.md.
//
// Modified by lazysh: load the default cursor style and blink bindings (#2218).
//
// Modified by lazysh: `Terminal::screen_row_ink` below (which cells of a row hold faint text, #4121).
#[path = "cursor_defaults.rs"]
mod cursor_defaults;

use super::{ffi, Error, GhosttyResultExt};
use crate::pane_graphics_files::{FileStore, OwnedExport};
use std::ffi::c_void;
use std::ptr;
use std::sync::{Arc, OnceLock};

static SOURCES: OnceLock<FileStore> = OnceLock::new();

// These getters never materialize native pixels. The image borrow protects the
// host's strong reference until we have acquired our own.
pub(super) fn image_source(
    image: ffi::GhosttyKittyGraphicsImage,
) -> Result<Option<Arc<OwnedExport>>, Error> {
    let mut context: *mut c_void = ptr::null_mut();
    let result = unsafe {
        ffi::ghostty_kitty_graphics_image_get(
            image,
            ffi::GhosttyKittyGraphicsImageData_GHOSTTY_KITTY_IMAGE_DATA_FILE_CONTEXT,
            (&mut context as *mut *mut c_void).cast(),
        )
    };
    if result == ffi::GhosttyResult_GHOSTTY_NO_VALUE {
        return Ok(None);
    }
    result.into_result()?;
    if context.is_null() {
        return Ok(None);
    }
    let mut identity = 0u64;
    unsafe {
        ffi::ghostty_kitty_graphics_image_get(
            image,
            ffi::GhosttyKittyGraphicsImageData_GHOSTTY_KITTY_IMAGE_DATA_FILE_IDENTITY,
            (&mut identity as *mut u64).cast(),
        )
        .into_result()?;
        let source = context.cast::<OwnedExport>();
        // All terminal snapshot callbacks in this wrapper produce this type.
        // Identity is immutable and does not depend on decoded pixel storage.
        if (*source).fingerprint() != identity {
            return Err(Error(ffi::GhosttyResult_GHOSTTY_INVALID_VALUE));
        }
        Arc::increment_strong_count(source);
        Ok(Some(Arc::from_raw(source)))
    }
}

pub(super) fn set_forwarding(terminal: ffi::GhosttyTerminal, enabled: bool) -> Result<(), Error> {
    let callback = if enabled && cfg!(target_os = "linux") {
        snapshot as *const () as *const c_void
    } else {
        ptr::null()
    };
    unsafe {
        ffi::ghostty_terminal_set(
            terminal,
            ffi::GhosttyTerminalOption_GHOSTTY_TERMINAL_OPT_KITTY_IMAGE_SNAPSHOT_FILE,
            callback,
        )
        .into_result()
    }
}

unsafe extern "C" fn snapshot(
    _terminal: ffi::GhosttyTerminal,
    _userdata: *mut c_void,
    request: *const ffi::GhosttyKittyImageSnapshotFileRequest,
    out: *mut ffi::GhosttyKittyImageFileBacking,
) -> bool {
    std::panic::catch_unwind(|| {
        if request.is_null() || out.is_null() || !cfg!(target_os = "linux") {
            return false;
        }
        let request = unsafe { &*request };
        if request.size != std::mem::size_of::<ffi::GhosttyKittyImageSnapshotFileRequest>() {
            return false;
        }
        let Ok(len) = usize::try_from(request.expected_len) else {
            return false;
        };
        let Ok(source) = SOURCES
            .get_or_init(FileStore::native_sources)
            .snapshot(request.fd, len)
        else {
            return false;
        };
        let source = Arc::new(source);
        let backing = ffi::GhosttyKittyImageFileBacking {
            identity: source.fingerprint(),
            len: source.len(),
            context: Arc::into_raw(source).cast_mut().cast(),
            read: Some(read),
            release: Some(release),
        };
        unsafe {
            out.write(backing);
        }
        true
    })
    .unwrap_or(false)
}

unsafe extern "C" fn read(context: *mut c_void, dest: *mut u8, len: usize) -> bool {
    std::panic::catch_unwind(|| {
        if context.is_null() || dest.is_null() {
            return false;
        }
        let source = unsafe { &*context.cast::<OwnedExport>() };
        if len != source.len() || len > isize::MAX as usize {
            return false;
        }
        source
            .read_into(unsafe { std::slice::from_raw_parts_mut(dest, len) })
            .is_ok()
    })
    .unwrap_or(false)
}

unsafe extern "C" fn release(context: *mut c_void) {
    let _ = std::panic::catch_unwind(|| {
        if !context.is_null() {
            drop(unsafe { Arc::from_raw(context.cast::<OwnedExport>()) });
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn invalid_requests_decline_without_transferring_ownership() {
        let mut out = ffi::GhosttyKittyImageFileBacking::default();
        let mut request = ffi::GhosttyKittyImageSnapshotFileRequest {
            size: std::mem::size_of::<ffi::GhosttyKittyImageSnapshotFileRequest>(),
            fd: -1,
            expected_len: 4,
        };
        unsafe {
            assert!(!snapshot(
                ptr::null_mut(),
                ptr::null_mut(),
                &request,
                &mut out
            ));
            assert!(out.context.is_null());
            request.size = 0;
            assert!(!snapshot(
                ptr::null_mut(),
                ptr::null_mut(),
                &request,
                &mut out
            ));
            assert!(!snapshot(
                ptr::null_mut(),
                ptr::null_mut(),
                ptr::null(),
                &mut out
            ));
            assert!(out.context.is_null());
            release(ptr::null_mut());
        }
    }
}

impl super::Terminal {
    /// Change the scrollback byte limit of a live terminal; a lower limit drops the oldest whole pages at once.
    pub fn set_max_scrollback(&mut self, bytes: usize) -> Result<(), Error> {
        unsafe {
            ffi::ghostty_terminal_set(
                self.raw,
                ffi::GhosttyTerminalOption_GHOSTTY_TERMINAL_OPT_SCROLLBACK_MAX_BYTES,
                (&bytes as *const usize).cast(),
            )
            .into_result()?;
        }
        self.max_scrollback = bytes;
        Ok(())
    }
}

impl super::Terminal {
    /// What a screen row holds, one character per column: `f` for text drawn faint (SGR 2), `t` for any other
    /// text, a space for a blank cell; trailing blanks are trimmed. A row past the end is empty (#4121).
    pub fn screen_row_ink(&self, row: u32) -> Result<String, Error> {
        if row as usize >= self.total_rows()? {
            return Ok(String::new());
        }
        let mut grid_ref = self.grid_ref(super::ghostty_screen_point(0, row))?;
        let (mut graphemes, mut ink) = (Vec::new(), String::new());
        for x in 0..self.cols()? {
            grid_ref.x = x;
            super::grid_ref_graphemes_into(&grid_ref, &mut graphemes)?;
            if !graphemes
                .iter()
                .any(|&code| char::from_u32(code).is_some_and(|c| !c.is_whitespace()))
            {
                ink.push(' ');
                continue;
            }
            let mut style = ffi::GhosttyStyle {
                size: std::mem::size_of::<ffi::GhosttyStyle>(),
                ..Default::default()
            };
            unsafe { ffi::ghostty_grid_ref_style(&grid_ref, &mut style).into_result()? };
            ink.push(if style.faint { 'f' } else { 't' });
        }
        ink.truncate(ink.trim_end().len());
        Ok(ink)
    }
}
