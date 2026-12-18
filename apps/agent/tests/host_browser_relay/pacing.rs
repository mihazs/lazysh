//! What a real Chromium sends the relay while a page animates, with and without the browser's own pacing: the
//! relay runs over a tap on the browser's pipe (`tests/support/tap_chrome_pipe.py`) that counts the screencast
//! frames the browser sends, and the same Chromium is made to look like one that has no pacing of its own.
use super::navigation::{Client, Site, GREEN};
use super::*;

const TAP: &str = include_str!("../support/tap_chrome_pipe.py");
/// What the tap recorded: how many frames the browser sent the relay, and their bytes on the pipe.
struct Sent {
    frames: usize,
    bytes: usize,
}
impl Sent {
    fn read(directory: &Path) -> Self {
        let text = fs::read_to_string(directory.join("frames")).unwrap_or_default();
        let sizes: Vec<usize> = text.lines().filter_map(|line| line.parse().ok()).collect();
        Self {
            frames: sizes.len(),
            bytes: sizes.iter().sum(),
        }
    }
}

fn chromium_major(binary: &Path) -> Option<u32> {
    let output = Command::new(binary).arg("--version").output().ok()?;
    let text = String::from_utf8_lossy(&output.stdout).into_owned();
    text.split_whitespace()
        .find_map(|word| word.split('.').next()?.parse().ok())
}

/// One run of the animating page on the lowest rung, as a hidden-viewer-aware client sees it. `product` is what
/// the browser is said to be, or `None` for what it is. Returns what the browser sent while the page animated
/// and the viewer was shown. A host without Chromium 154 or newer has nothing to compare.
fn animated_run(product: Option<&str>) -> Option<Sent> {
    let Some(binary) = chrome() else {
        eprintln!("skipped: no Chrome or Chromium on PATH");
        return None;
    };
    if chromium_major(&binary).is_none_or(|major| major < 154) {
        eprintln!("skipped: the Chromium on PATH is older than 154");
        return None;
    }
    let site = Site::start();
    let fixture = Fixture::with_fake(TAP);
    enable(&fixture.state);
    let directory = fixture.directory.path();
    let home = directory.join("home");
    let config = home.join(".config");
    fs::create_dir_all(&config).unwrap();
    let mut envs = vec![
        ("HOME", home.as_path()),
        ("XDG_CONFIG_HOME", config.as_path()),
        ("XDG_CACHE_HOME", home.as_path()),
        ("XDG_DATA_HOME", home.as_path()),
        ("TAP_BROWSER", binary.as_path()),
        ("TAP_DIR", directory),
    ];
    if let Some(product) = product {
        envs.push(("TAP_PRODUCT", Path::new(product)));
    }
    let tap = fixture.fake.to_str().unwrap().to_string();
    let mut relay = Relay::start(&fixture.state, &envs, &["--binary", &tap, "--no-sandbox"]);
    relay.open(&site.url("/popup"));
    let mut client = Client::new(relay);
    client.until("the first page", |known| known.shows(GREEN));
    client.send(json!({"type": "quality", "rung": "minimal"}));
    client.until("the lowest rung", |known| known.frames > 0);
    // The frames of the page that is already settled are not what is measured.
    let (settled, started) = (Sent::read(directory), Instant::now());
    client.send(json!({"type": "navigate", "url": site.url("/animation")}));
    while started.elapsed() < Duration::from_millis(1500) {
        if let Some(message) = client.relay.within(Duration::from_millis(50)) {
            client.absorb(message);
        }
    }
    let animated = Sent::read(directory);

    // A hidden viewer receives nothing more, and the final repaint arrives when it shows the view again.
    client.send(json!({"type": "pause"}));
    assert_eq!(client.relay.next_json("state")["state"], "paused");
    std::thread::sleep(Duration::from_millis(300));
    let hidden = Sent::read(directory).frames;
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(
        Sent::read(directory).frames,
        hidden,
        "a hidden view still received frames"
    );
    client.send(json!({"type": "resume"}));
    assert_eq!(client.relay.next_json("state")["state"], "running");
    client.until("the final repaint after the animation", |known| {
        known.shows(GREEN)
    });
    client.relay.stop();
    Some(Sent {
        frames: animated.frames - settled.frames,
        bytes: animated.bytes - settled.bytes,
    })
}

/// The browser's own pacing sends the relay a fraction of the frames that its older behavior does, and the final
/// repaint still arrives. Both runs use the same Chromium, one told to look like Chromium 153.
#[test]
fn a_real_chromium_sends_far_fewer_frames_with_its_own_pacing_and_still_ends_on_the_final_repaint()
{
    let Some(paced) = animated_run(None) else {
        return;
    };
    let older = animated_run(Some("Chrome/153.0.7999.0")).expect("the first run found a browser");
    eprintln!(
        "browser to relay in 1.5 s of animation: {} frames {} bytes paced, {} frames {} bytes older",
        paced.frames, paced.bytes, older.frames, older.bytes
    );
    assert!(paced.frames > 0, "the paced browser sent nothing");
    assert!(
        paced.frames * 2 < older.frames && paced.bytes * 2 < older.bytes,
        "{} frames and {} bytes paced against {} and {} older",
        paced.frames,
        paced.bytes,
        older.frames,
        older.bytes
    );
}
