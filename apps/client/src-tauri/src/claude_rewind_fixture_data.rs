//! Lossless row-interned captures of Claude Code's restore chooser: 2.1.326 redacted, 2.1.354 also recorded by
//! `docs/reference/agent-file-edit-records/rewind.py`.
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
#[cfg(test)]
pub(super) fn summary_capture(name: &str) -> String {
    frame(
        include_str!("../../src/test/agentDialogs/claude-2.1.354-rewind-summary.json"),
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
