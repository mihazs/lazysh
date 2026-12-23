//! Admission for explicitly requested inline PNG/JPEG bytes; never follows URIs.
use base64::{engine::general_purpose::STANDARD, Engine};
use image::{DynamicImage, ImageDecoder};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    hash::{DefaultHasher, Hash, Hasher},
    io::Cursor,
    sync::{LazyLock, Mutex},
};

/// What a page carries for one image: the recorded bytes when they fit, else a reduced JPEG copy.
const MAX_INLINE_BYTES: usize = 48 * 1024;
const MAX_PIXELS: u64 = 1024 * 1024;
const MAX_SIDE: u32 = 2048;
/// The largest recorded image a reduced copy is made of.
const MAX_SOURCE_BYTES: usize = 8 * 1024 * 1024;
const MAX_SOURCE_PIXELS: u64 = 16 * 1024 * 1024;
const MAX_SOURCE_SIDE: u32 = 8192;

/// A watch reads the same records again on every change, so each image is decoded once per process.
// shortcut: a one-shot read decodes every large image of the branch (about 0.1 s per phone screenshot, release build);
// decode only the images of the returned page if opening a picture-heavy conversation gets slow.
// shortcut: cleared when full, so a session with more than 256 images decodes them again; an LRU if that shows.
static PREVIEWS: LazyLock<Mutex<Previews>> = LazyLock::new(Mutex::default);
/// By the hash and length of the recorded data.
type Previews = HashMap<(u64, usize), Option<Value>>;

pub(super) fn admit(content: &Value) -> Option<Value> {
    if content["type"] != "image" {
        return None;
    }
    admit_base64(content["mimeType"].as_str()?, content["data"].as_str()?)
}

pub(super) fn admit_data_url(url: &str) -> Option<Value> {
    [
        ("data:image/png;base64,", "image/png"),
        ("data:image/jpeg;base64,", "image/jpeg"),
    ]
    .into_iter()
    .find_map(|(prefix, mime)| {
        url.strip_prefix(prefix)
            .and_then(|data| admit_base64(mime, data))
    })
}

pub(super) fn admit_base64(mime: &str, data: &str) -> Option<Value> {
    if data.is_empty() || data.len() > MAX_SOURCE_BYTES.div_ceil(3) * 4 {
        return None;
    }
    let mut hasher = DefaultHasher::new();
    (mime, data).hash(&mut hasher);
    let key = (hasher.finish(), data.len());
    if let Some(preview) = PREVIEWS.lock().ok()?.get(&key) {
        return preview.clone();
    }
    let preview = preview(mime, data);
    let mut cache = PREVIEWS.lock().ok()?;
    if cache.len() >= 256 {
        cache.clear();
    }
    cache.insert(key, preview.clone());
    preview
}

fn preview(mime: &str, data: &str) -> Option<Value> {
    let bytes = STANDARD.decode(data).ok()?;
    if bytes.len() > MAX_SOURCE_BYTES || STANDARD.encode(&bytes) != data {
        return None;
    }
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(MAX_SOURCE_SIDE);
    limits.max_image_height = Some(MAX_SOURCE_SIDE);
    // Decoder-specific advisory budget, not a hard peak-allocation cap (JPEG
    // progressive coefficient buffers are not all charged by image::Limits).
    limits.max_alloc = Some(128 * 1024 * 1024);
    let (decoded, orientation) = match mime {
        "image/png" => {
            let decoder =
                image::codecs::png::PngDecoder::with_limits(Cursor::new(&bytes), limits).ok()?;
            if decoder.is_apng().ok()? {
                return None;
            }
            decode(decoder)?
        }
        "image/jpeg" => {
            let mut decoder = image::codecs::jpeg::JpegDecoder::new(Cursor::new(&bytes)).ok()?;
            decoder.set_limits(limits).ok()?;
            decode(decoder)?
        }
        _ => return None,
    };
    let (width, height) = (decoded.width(), decoded.height());
    if bytes.len() <= MAX_INLINE_BYTES
        && width.max(height) <= MAX_SIDE
        && u64::from(width) * u64::from(height) <= MAX_PIXELS
    {
        return Some(json!({"mimeType":mime,"data":data,"width":width,"height":height}));
    }
    reduced(decoded, orientation)
}

fn decode(mut decoder: impl ImageDecoder) -> Option<(DynamicImage, image::metadata::Orientation)> {
    let (width, height) = decoder.dimensions();
    let pixels = u64::from(width) * u64::from(height);
    if pixels == 0 || pixels > MAX_SOURCE_PIXELS || width.max(height) > MAX_SOURCE_SIDE {
        return None;
    }
    let orientation = decoder
        .orientation()
        .unwrap_or(image::metadata::Orientation::NoTransforms);
    Some((DynamicImage::from_decoder(decoder).ok()?, orientation))
}

/// The image as a JPEG within the page bounds, made smaller until it fits.
fn reduced(mut image: DynamicImage, orientation: image::metadata::Orientation) -> Option<Value> {
    // Re-encoding drops EXIF, so the camera's rotation is applied to the pixels.
    image.apply_orientation(orientation);
    let (width, height) = (f64::from(image.width()), f64::from(image.height()));
    let mut scale = (MAX_PIXELS as f64 / (width * height))
        .sqrt()
        .min(f64::from(MAX_SIDE) / width.max(height))
        .min(1.0);
    loop {
        let (w, h) = (
            ((width * scale) as u32).max(1),
            ((height * scale) as u32).max(1),
        );
        let small = image.thumbnail_exact(w, h).into_rgba8();
        // JPEG has no alpha: transparent parts are shown on white.
        let flat = image::RgbImage::from_fn(w, h, |x, y| {
            let [r, g, b, a] = small.get_pixel(x, y).0;
            let over =
                |c: u8| ((u32::from(c) * u32::from(a) + 255 * (255 - u32::from(a))) / 255) as u8;
            image::Rgb([over(r), over(g), over(b)])
        });
        let mut jpeg = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 70)
            .encode_image(&flat)
            .ok()?;
        if jpeg.len() <= MAX_INLINE_BYTES {
            return Some(json!({
                "mimeType":"image/jpeg","data":STANDARD.encode(jpeg),"width":w,"height":h
            }));
        }
        if w.max(h) <= 64 {
            return None;
        }
        scale *= 0.8;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageFormat, Rgb, RgbImage, Rgba, RgbaImage};

    fn noise(width: u32, height: u32) -> DynamicImage {
        let mut seed = 0x1234_5678_u32;
        RgbImage::from_fn(width, height, |_, _| {
            seed ^= seed << 13;
            seed ^= seed >> 17;
            seed ^= seed << 5;
            Rgb([seed as u8, (seed >> 8) as u8, (seed >> 16) as u8])
        })
        .into()
    }
    fn encode(image: &DynamicImage, format: ImageFormat) -> Vec<u8> {
        let mut out = Cursor::new(Vec::new());
        image.write_to(&mut out, format).unwrap();
        out.into_inner()
    }
    fn shown(preview: &Value) -> RgbImage {
        let bytes = STANDARD.decode(preview["data"].as_str().unwrap()).unwrap();
        assert!(bytes.len() <= MAX_INLINE_BYTES);
        assert_eq!(preview["mimeType"], "image/jpeg");
        let image = image::load_from_memory(&bytes).unwrap().into_rgb8();
        assert_eq!(preview["width"], image.width());
        assert_eq!(preview["height"], image.height());
        assert!(u64::from(image.width()) * u64::from(image.height()) <= MAX_PIXELS);
        image
    }

    #[test]
    fn a_screenshot_over_the_inline_bound_gets_a_reduced_copy_of_the_same_shape() {
        let png = encode(&noise(1080, 2400), ImageFormat::Png);
        assert!(png.len() > MAX_INLINE_BYTES);
        let image = shown(&admit_base64("image/png", &STANDARD.encode(png)).unwrap());
        let ratio = f64::from(image.height()) / f64::from(image.width());
        assert!((ratio - 2400.0 / 1080.0).abs() < 0.02);
    }

    #[test]
    fn a_reduced_copy_applies_the_camera_rotation() {
        let jpeg = encode(&noise(1600, 800), ImageFormat::Jpeg);
        // APP1/Exif with one IFD0 entry: orientation 6, a quarter turn.
        let exif = b"\xff\xe1\0\x22Exif\0\0MM\0*\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01\0\x06\0\0\0\0\0\0";
        let rotated = [&jpeg[..2], exif, &jpeg[2..]].concat();
        let image = shown(&admit_base64("image/jpeg", &STANDARD.encode(rotated)).unwrap());
        assert!(image.height() > image.width());
    }

    #[test]
    fn transparency_is_reduced_onto_white() {
        let clear = DynamicImage::from(RgbaImage::from_pixel(3000, 100, Rgba([0, 0, 0, 0])));
        let png = encode(&clear, ImageFormat::Png);
        let image = shown(&admit_base64("image/png", &STANDARD.encode(png)).unwrap());
        assert!(image.pixels().all(|pixel| pixel.0.iter().all(|c| *c > 250)));
    }

    #[test]
    fn an_image_over_the_source_bound_has_no_preview() {
        let wide = DynamicImage::from(RgbImage::new(MAX_SOURCE_SIDE + 1, 1));
        let large = DynamicImage::from(RgbImage::new(4097, 4097));
        for image in [wide, large] {
            let png = STANDARD.encode(encode(&image, ImageFormat::Png));
            assert_eq!(admit_base64("image/png", &png), None);
        }
        let mut padded = encode(&noise(8, 8), ImageFormat::Png);
        padded.resize(MAX_SOURCE_BYTES + 1, 0);
        assert_eq!(admit_base64("image/png", &STANDARD.encode(padded)), None);
    }
}
