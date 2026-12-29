//! Apple Color Emoji drawn by CoreText, for the bitmaps `swash` does not decode: iOS stores them as
//! Apple's `emjc`, not PNG (#5350).

use std::ffi::{c_char, c_void, CStr};
use std::ptr::{null, null_mut};
use swash::zeno::Placement;
use swash::{FontRef, StringId};

const NAME: &CStr = c"AppleColorEmoji";
const UTF8: u32 = 0x0800_0100;
/// `kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big`: premultiplied RGBA bytes.
const RGBA: u32 = 1 | (4 << 12);

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct Point {
    x: f64,
    y: f64,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct Rect {
    origin: Point,
    width: f64,
    height: f64,
}

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFStringCreateWithCString(alloc: *const c_void, s: *const c_char, enc: u32)
        -> *const c_void;
    fn CFRelease(value: *const c_void);
}

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGColorSpaceCreateDeviceRGB() -> *const c_void;
    fn CGBitmapContextCreate(
        data: *mut u8,
        width: usize,
        height: usize,
        bits_per_component: usize,
        bytes_per_row: usize,
        space: *const c_void,
        info: u32,
    ) -> *const c_void;
}

#[link(name = "CoreText", kind = "framework")]
extern "C" {
    fn CTFontCreateWithName(name: *const c_void, size: f64, matrix: *const c_void)
        -> *const c_void;
    fn CTFontGetBoundingRectsForGlyphs(
        font: *const c_void,
        orientation: u32,
        glyphs: *const u16,
        rects: *mut Rect,
        count: isize,
    ) -> Rect;
    fn CTFontDrawGlyphs(
        font: *const c_void,
        glyphs: *const u16,
        positions: *const Point,
        count: usize,
        context: *const c_void,
    );
}

/// Glyph `glyph` of `face` at `size` pixels as premultiplied RGBA, when `face` is the system's Apple
/// Color Emoji (another font's glyph numbers would mean other pictures).
pub(crate) fn emoji(face: FontRef<'_>, glyph: u16, size: f32) -> Option<(Vec<u8>, Placement)> {
    let name = face
        .localized_strings()
        .find_by_id(StringId::PostScript, None)?;
    if !name.chars().eq("AppleColorEmoji".chars()) {
        return None;
    }
    // SAFETY: the signatures are CoreFoundation's, CoreGraphics' and CoreText's; every object made
    // here is released here, and `rgba` outlives the context that draws into it.
    unsafe {
        let string = CFStringCreateWithCString(null(), NAME.as_ptr(), UTF8);
        if string.is_null() {
            return None;
        }
        let font = CTFontCreateWithName(string, f64::from(size), null());
        CFRelease(string);
        if font.is_null() {
            return None;
        }
        let bounds = CTFontGetBoundingRectsForGlyphs(font, 0, &glyph, null_mut(), 1);
        let (left, bottom) = (bounds.origin.x.floor(), bounds.origin.y.floor());
        let top = (bounds.origin.y + bounds.height).ceil();
        let width = ((bounds.origin.x + bounds.width).ceil() - left) as usize;
        let height = (top - bottom) as usize;
        let mut out = None;
        // An empty glyph, or a size no cell of a terminal has.
        if (1..=1024).contains(&width) && (1..=1024).contains(&height) {
            let mut rgba = vec![0u8; width * height * 4];
            let space = CGColorSpaceCreateDeviceRGB();
            let context =
                CGBitmapContextCreate(rgba.as_mut_ptr(), width, height, 8, width * 4, space, RGBA);
            if !context.is_null() {
                let origin = Point {
                    x: -left,
                    y: -bottom,
                };
                CTFontDrawGlyphs(font, &glyph, &origin, 1, context);
                CFRelease(context);
                out = Some((
                    rgba,
                    Placement {
                        left: left as i32,
                        top: top as i32,
                        width: width as u32,
                        height: height as u32,
                    },
                ));
            }
            CFRelease(space);
        }
        CFRelease(font);
        out
    }
}
