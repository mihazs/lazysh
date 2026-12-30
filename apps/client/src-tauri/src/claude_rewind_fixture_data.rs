//! Lossless row-interned redacted captures of Claude Code's restore chooser (2.1.326 and 2.1.354).
pub(super) fn capture(name: &str) -> String {
    frame(
        include_str!("../../src/test/agentDialogs/claude-2.1.326-rewind-restore.json"),
        name,
    )
}
#[cfg(test)]
pub(super) fn capture_2_1_354(name: &str) -> String {
    frame(
        include_str!("../../src/test/agentDialogs/claude-2.1.354-rewind-restore.json"),
        name,
    )
}
fn frame(fixture: &str, name: &str) -> String {
    let fixture: serde_json::Value = serde_json::from_str(fixture).unwrap();
    fixture["frames"][name]
        .as_array()
        .unwrap()
        .iter()
        .map(|index| {
            fixture["rows"][index.as_u64().unwrap() as usize]
                .as_str()
                .unwrap()
        })
        .collect::<Vec<_>>()
        .join("\n")
}
