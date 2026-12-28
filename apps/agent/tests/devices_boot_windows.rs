//! `devices boot` on a Windows host: the emulator it starts keeps running, and the reply must not
//! wait for it. Needs `cargo build -p lazysh-agent --example fake_android_sdk` first.
#![cfg(windows)]

use std::{
    fs,
    path::Path,
    process::Command,
    time::{Duration, Instant},
};

#[test]
fn the_boot_reply_comes_back_while_the_emulator_keeps_running() {
    let companion = Path::new(env!("CARGO_BIN_EXE_lazysh-agent"));
    let fake = companion
        .with_file_name("examples")
        .join("fake_android_sdk.exe");
    let sdk = tempfile::tempdir().unwrap();
    let pids = tempfile::tempdir().unwrap();
    fs::create_dir(sdk.path().join("emulator")).unwrap();
    fs::copy(fake, sdk.path().join("emulator").join("emulator.exe")).unwrap();

    // `output` waits for the pipes to close, as an SSH exec channel does.
    let started = Instant::now();
    let output = Command::new(companion)
        .args([
            "devices",
            "boot",
            "--platform",
            "android",
            "--id",
            "Pixel_API_36",
        ])
        .env("ANDROID_HOME", sdk.path())
        .env("LAZYSH_FAKE_SDK_PIDS", pids.path())
        .output()
        .unwrap();
    let waited = started.elapsed();

    // The emulator holds its own executable open, so it is ended before the folder is removed.
    let booted: Vec<String> = fs::read_dir(pids.path())
        .unwrap()
        .filter_map(|entry| {
            let name = entry.unwrap().file_name().into_string().unwrap();
            name.strip_prefix("boot-").map(String::from)
        })
        .collect();
    for pid in &booted {
        let _ = Command::new("taskkill").args(["/F", "/PID", pid]).output();
    }
    assert!(output.status.success(), "{output:?}");
    assert_eq!(booted.len(), 1, "the emulator was started");
    let reply: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(reply["status"], "requested", "{reply}");
    assert!(
        waited < Duration::from_secs(10),
        "the reply took {waited:?}"
    );
}
