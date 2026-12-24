use base64::{engine::general_purpose::STANDARD, Engine};
use lazysh_agent::transcript::{read_grok_images, read_page, TranscriptAgent};
use serde_json::{json, Value};
use std::{fs, io::Cursor};
const PROGRESSIVE: &[u8] =
    include_bytes!("../../client/e2e/fixtures/recorded-images/regions-progressive.jpg");
const APNG: &[u8] =
    include_bytes!("../../client/e2e/fixtures/recorded-images/regions-animated.png");
fn image(bytes: &[u8], mime: &str) -> Value {
    json!({"type":"image","mimeType":mime,"data":STANDARD.encode(bytes),"uri":"https://never-fetched.invalid/private"})
}
fn event(content: Value) -> Value {
    json!({"timestamp":1,"method":"session/update","params":{"sessionId":"owned-image","update":{"sessionUpdate":"user_message_chunk","content":content}}})
}
#[path = "support/jsonl.rs"]
mod jsonl;
#[path = "support/recorded_image.rs"]
mod recorded_image;
use recorded_image::{JPEG, PNG};

fn source() -> (tempfile::TempDir, std::path::PathBuf) {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("updates.jsonl");
    (directory, path)
}

#[test]
fn preview_admission_is_explicit_keeps_original_bytes_and_legacy_output_inert() {
    let (_directory, path) = source();
    for (bytes, mime) in [
        (PNG, "image/png"),
        (JPEG, "image/jpeg"),
        (PROGRESSIVE, "image/jpeg"),
    ] {
        jsonl::write(&path, &[event(image(bytes, mime))]);
        let before = fs::read(&path).unwrap();
        let legacy = read_page(&path, TranscriptAgent::GrokAcp, 0, 50).unwrap();
        assert!(legacy.messages[0]["blocks"][0]
            .get("imagePreview")
            .is_none());
        let admitted = read_grok_images(&path, 0, 50, false, None).unwrap();
        let preview = &admitted.messages[0]["blocks"][0]["imagePreview"];
        recorded_image::assert_regions_preview(preview, bytes, mime);
        assert!(preview.get("uri").is_none());
        assert_eq!(fs::read(&path).unwrap(), before);
    }
}

#[test]
fn corrupt_oversize_animated_and_other_media_remain_metadata_without_hiding_text() {
    let (_directory, path) = source();
    let mut wrong = image(PNG, "image/jpeg");
    wrong["data"] = json!("not-base64");
    let mut audio = image(PNG, "image/png");
    audio["type"] = json!("audio");
    let mut over = image(PNG, "image/png");
    over["data"] = json!("AAAA".repeat(16385));
    let mut sizes = Vec::new();
    // Past the largest image a reduced copy is made of.
    for (w, h) in [(8193, 1), (4097, 4097)] {
        let mut encoded = Cursor::new(Vec::new());
        image::DynamicImage::new_luma8(w, h)
            .write_to(&mut encoded, image::ImageFormat::Png)
            .unwrap();
        sizes.push(image(&encoded.into_inner(), "image/png"));
    }
    for content in [
        wrong,
        audio,
        over,
        image(APNG, "image/png"),
        image(&PNG[..PNG.len() / 2], "image/png"),
        image(PNG, "image/jpeg"),
        json!({"type":"image","uri":"file:///must-not-read.png"}),
    ]
    .into_iter()
    .chain(sizes)
    {
        jsonl::write(
            &path,
            &[
                event(json!({"type":"text","text":"Keep original text"})),
                event(content),
            ],
        );
        let page = read_grok_images(&path, 0, 50, false, None).unwrap();
        assert_eq!(page.messages.len(), 2);
        assert_eq!(page.messages[0]["blocks"][0]["text"], "Keep original text");
        assert_eq!(page.messages[1]["blocks"][0]["type"], "image");
        assert!(page.messages[1]["blocks"][0].get("imagePreview").is_none());
    }
    let tool = json!({"timestamp":1,"method":"session/update","params":{"sessionId":"owned-image","update":{"sessionUpdate":"tool_call_update","toolCallId":"tool","content":[{"type":"content","content":image(PNG,"image/png")}],"status":"completed"}}});
    jsonl::write(&path, &[tool]);
    let page = read_grok_images(&path, 0, 50, false, None).unwrap();
    assert!(page.messages[0]["blocks"][0].get("imagePreview").is_none());
}

#[cfg(unix)]
#[test]
fn image_records_preserve_checkpoint_offsets_and_continuation() {
    let (_directory, path) = source();
    jsonl::write(
        &path,
        &[
            event(image(PNG, "image/png")),
            event(image(JPEG, "image/jpeg")),
        ],
    );
    let first = read_grok_images(&path, 0, 1, true, None).unwrap();
    assert!(first.has_more);
    let next = read_grok_images(
        &path,
        first.next_offset,
        1,
        true,
        first.checkpoint.as_deref(),
    )
    .unwrap();
    assert!(!next.has_more);
    assert_eq!(next.next_offset, fs::metadata(&path).unwrap().len());
    assert!(next.messages[0]["blocks"][0]["imagePreview"].is_object());
}

#[test]
fn admitted_data_is_charged_to_existing_page_budget_without_skipping_images() {
    let row = event(image(&recorded_image::noisy_png(), "image/png"));
    let (_directory, path) = source();
    jsonl::write(&path, &vec![row; 30]);
    let (ids, cursor) = recorded_image::collect_image_ids(&path, TranscriptAgent::GrokAcp);
    assert_eq!(ids.len(), 30);
    assert_eq!(cursor, fs::metadata(&path).unwrap().len());
}

#[test]
fn cli_rejects_unsupported_options_and_legacy_json_is_unchanged() {
    let (_directory, path) = source();
    jsonl::write(&path, &[event(image(PNG, "image/png"))]);

    let legacy = recorded_image::transcript("grok-acp", &path, &[]);
    assert!(legacy.status.success());
    let parsed: Value = serde_json::from_slice(&legacy.stdout).unwrap();
    assert_eq!(
        parsed,
        serde_json::to_value(read_page(&path, TranscriptAgent::GrokAcp, 0, 50).unwrap()).unwrap()
    );
    let included = recorded_image::transcript("grok-acp", &path, &["--inline-images"]);
    assert!(included.status.success());
    assert!(
        serde_json::from_slice::<Value>(&included.stdout).unwrap()["messages"][0]["blocks"][0]
            ["imagePreview"]
            .is_object()
    );
    for (agent, extra) in [
        ("pi", vec![]),
        ("grok-acp", vec!["--view", "conversation"]),
        ("grok-acp", vec!["--session-id", "recording"]),
    ] {
        recorded_image::assert_rejected(agent, &path, &extra);
    }
}
