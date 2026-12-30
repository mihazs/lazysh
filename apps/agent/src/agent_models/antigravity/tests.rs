use super::*;
use std::{fs, path::Path};

/// A screen or listing recorded from `agy` 1.6.4.
fn recorded(name: &str) -> Vec<String> {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/agy-model")
        .join(format!("{name}.txt"));
    fs::read_to_string(path)
        .unwrap()
        .lines()
        .map(str::to_owned)
        .collect()
}

#[test]
fn the_recorded_list_groups_effort_suffixes_into_one_model_with_its_levels() {
    let found = listed(&format!(
        "Fetching available models...\n{}\n",
        recorded("models").join("\n")
    ));
    let shown: Vec<_> = models(&found)
        .into_iter()
        .map(|model| {
            let levels: Vec<String> = model.efforts.into_iter().map(|level| level.id).collect();
            (model.id, model.name, levels.join(" "))
        })
        .collect();
    let expected = [
        ("gemini-3.8-flash", "Gemini 3.8 Flash", "low medium high"),
        ("gemini-3.1-pro", "Gemini 3.1 Pro", "low high"),
        ("claude-sonnet-5-5", "claude-sonnet-5-5", "low max"),
        ("claude-sonnet-4-6", "claude-sonnet-4-6", ""),
        ("gemini-pro-orchestrator", "Orchestrator", ""),
    ]
    .map(|(id, name, levels)| (id.to_owned(), name.to_owned(), levels.to_owned()));
    assert_eq!(shown, expected);
    // One suffixed id is a model of its own, not a family with one level.
    assert_eq!(models(&listed("solo-high\tsolo-high\n"))[0].id, "solo-high");
}

#[test]
fn only_an_empty_prompt_is_idle_and_the_answer_is_read_at_any_width() {
    for (name, ready) in [
        ("switched", true),
        ("narrow-switched", true),
        ("draft", false),
        ("busy", false),
        ("picker", false),
        ("narrow-typed", false),
    ] {
        assert_eq!(idle(&recorded(name)), ready, "{name}");
    }
    assert_eq!(
        prompt(&recorded("narrow-typed")).as_deref(),
        Some(">/modelgemini-3.8-flash-medium")
    );
    assert_eq!(
        answer(&recorded("narrow-switched")).as_deref(),
        Some("ModelalreadysettoGemini3.8Flash(Medium)")
    );
    assert!(
        answer(&recorded("invalid")).is_some_and(|said| said.starts_with("Invalidmodel\"nope\""))
    );
}

#[test]
fn only_an_observed_version_of_the_same_major_can_switch() {
    for (version, ok) in [
        ("1.6.4\n", true),
        ("1.7.0", true),
        ("1.6.3", false),
        ("1.0.2", false),
        ("2.0.0", false),
        ("agy", false),
    ] {
        assert_eq!(supported(version), ok, "{version}");
    }
}
