use serde_json::json;
use std::{
    fs,
    path::Path,
    process::{Command, Output},
};
#[path = "support/binary.rs"]
mod binary;
#[allow(dead_code)]
#[path = "support/quota_host.rs"]
mod quota_host;

fn models(agent: &str, codex_home: &Path) -> Output {
    Command::new(binary::path())
        .args(["models", "--agent", agent])
        .env("CODEX_HOME", codex_home)
        .env("LAZYSH_STATE_DIR", codex_home.join("state"))
        .output()
        .unwrap()
}
#[test]
fn codex_lists_its_visible_models_in_its_own_order_with_their_effort_levels() {
    let home = tempfile::tempdir().unwrap();
    fs::copy(
        Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/codex-models-cache.json"),
        home.path().join("models_cache.json"),
    )
    .unwrap();
    let listed = quota_host::json(&models("codex", home.path()));
    assert_eq!(
        listed["actions"],
        json!({"listModels": true, "setModel": false, "setEffort": false})
    );
    assert_eq!(listed["fetchedAt"], "2026-11-28T08:08:01.155062984Z");
    assert_eq!(
        listed["models"],
        json!([
            {"id": "gpt-6.2-sol", "name": "GPT-6.2-Sol", "description": "Fast, go-to model for coding.", "defaultEffort": "medium",
             "efforts": [
                {"id": "low", "description": "Fast responses with lighter reasoning"},
                {"id": "medium", "description": "Balances speed and reasoning depth"},
                {"id": "max", "description": "Maximum reasoning depth"}]},
            {"id": "gpt-6.1-terra", "name": "GPT-6.1-Terra", "description": "Balanced model for everyday work.", "defaultEffort": "low",
             "efforts": [
                {"id": "low", "description": "Fast responses with lighter reasoning"},
                {"id": "high", "description": "Greater reasoning depth for complex problems"}]},
            {"id": "plain-model", "name": "plain-model", "description": null, "defaultEffort": null, "efforts": []}
        ])
    );
}

#[test]
fn a_host_where_codex_never_ran_answers_with_a_reason_instead_of_failing() {
    let home = tempfile::tempdir().unwrap();
    let listed = quota_host::json(&models("codex", home.path()));
    assert_eq!(listed["models"], json!([]));
    assert_eq!(listed["reason"], "ModelCacheMissing");
    assert_eq!(listed["actions"]["listModels"], false);
}

#[test]
fn claude_code_answers_not_supported_with_a_reason() {
    let home = tempfile::tempdir().unwrap();
    let listed = quota_host::json(&models("claude", home.path()));
    assert_eq!(listed["reason"], "NoLocalModelList");
    assert_eq!(
        listed["actions"],
        json!({"listModels": false, "setModel": false, "setEffort": false})
    );
}

#[test]
fn a_damaged_or_oversized_cache_is_an_error_not_a_guess() {
    let home = tempfile::tempdir().unwrap();
    let cache = home.path().join("models_cache.json");
    for (bytes, name) in [
        (b"not json".to_vec(), "damaged"),
        (
            br#"{"models":[{"slug":"bad\nname","visibility":"list"}]}"#.to_vec(),
            "control character",
        ),
        (vec![b' '; 4 * 1024 * 1024 + 1], "oversized"),
    ] {
        fs::write(&cache, bytes).unwrap();
        let output = models("codex", home.path());
        assert!(!output.status.success(), "{name} cache was accepted");
        assert!(output.stdout.is_empty(), "{name} cache printed a catalog");
    }
}
