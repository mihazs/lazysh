//! Lossless row-interned redacted captures of Claude Code 2.1.326's restore chooser.
pub(super) fn capture(name: &str) -> String {
    let fixture: serde_json::Value = serde_json::from_str(include_str!(
        "../../src/test/agentDialogs/claude-2.1.326-rewind-restore.json"
    ))
    .unwrap();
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
