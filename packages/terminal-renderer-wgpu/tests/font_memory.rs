//! What the machine's fonts cost a session (#5337): every renderer builds its own library, so a library
//! that copies its files adds a CJK and an emoji font to the heap once per session. Alone in its file, so
//! no other test allocates while this one measures.
#![cfg(target_os = "linux")]

use lazysh_terminal_renderer_wgpu::FontLibrary;

/// Heap and other memory no file backs, in MiB.
fn anonymous_mib() -> u64 {
    let rollup = std::fs::read_to_string("/proc/self/smaps_rollup").unwrap();
    let line = rollup.lines().find_map(|l| l.strip_prefix("Anonymous:"));
    let kib = line.unwrap().trim().trim_end_matches(" kB");
    kib.parse::<u64>().unwrap() / 1024
}

#[test]
fn a_session_that_draws_with_a_large_system_font_does_not_copy_it_into_its_heap() {
    let dir = std::env::temp_dir().join(format!("lazysh-font-memory-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    // The bundled font padded to the size of a CJK collection; a font reader ignores what follows.
    let path = dir.join("large.ttf");
    std::fs::write(
        &path,
        include_bytes!("../fonts/DejaVuSansMono.fallback.ttf"),
    )
    .unwrap();
    let file = std::fs::File::options().write(true).open(&path).unwrap();
    file.set_len(64 << 20).unwrap();

    let wanted = ["DejaVu Sans Mono".to_owned()];
    let before = anonymous_mib();
    let sessions: Vec<_> = (0..4)
        .map(|_| FontLibrary::discover(std::slice::from_ref(&dir), &wanted))
        .collect();
    let grown = anonymous_mib().saturating_sub(before);
    std::fs::remove_dir_all(&dir).unwrap();

    for library in &sessions {
        assert!(library.families().any(|f| f == "dejavu sans mono"));
    }
    assert!(
        grown < 32,
        "four libraries of a 64 MiB font took {grown} MiB"
    );
}
