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
fn codex_home() -> tempfile::TempDir {
    let home = tempfile::tempdir().unwrap();
    fs::copy(
        Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/codex-models-cache.json"),
        home.path().join("models_cache.json"),
    )
    .unwrap();
    home
}
#[test]
fn codex_lists_its_visible_models_in_its_own_order_with_their_effort_levels() {
    let home = codex_home();
    let listed = quota_host::json(&models("codex", home.path()));
    assert_eq!(
        listed["actions"],
        json!({"listModels": true, "setModel": false, "setEffort": false})
    );
    assert_eq!(listed["capability"]["readOnly"], "no_input_path");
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

fn codex(home: &Path, args: &[&str]) -> serde_json::Value {
    let output = Command::new(binary::path())
        .args(args)
        .args(["--agent", "codex", "--pane-id", "%3"])
        .env("CODEX_HOME", home)
        .env("LAZYSH_STATE_DIR", home.join("state"))
        .output()
        .unwrap();
    quota_host::json(&output)
}

#[test]
fn a_codex_pane_can_switch_and_its_version_decides_whether_it_may() {
    let home = codex_home();
    let listed = codex(home.path(), &["models"]);
    assert_eq!(listed["capability"]["canModel"], true);
    assert_eq!(listed["capability"]["mechanism"], "tmuxModelDialog");
    assert_eq!(
        listed["actions"],
        json!({"listModels": true, "setModel": true, "setEffort": true})
    );
    // Codex 0.172 drew the lists differently, and a version nobody measured stays read-only.
    let day = home.path().join("sessions/2026/12/07");
    fs::create_dir_all(&day).unwrap();
    for (id, version) in [("old-1", "0.172.0"), ("new-1", "0.174.2")] {
        fs::write(
            day.join(format!("rollout-2026-12-07T01-00-00-{id}.jsonl")),
            format!("{{\"payload\":{{\"cli_version\":\"{version}\"}}}}\n"),
        )
        .unwrap();
    }
    let read_only =
        |id| codex(home.path(), &["models", "--session-id", id])["capability"]["readOnly"].clone();
    assert_eq!(read_only("old-1"), "unsupported_version");
    assert_eq!(read_only("new-1"), serde_json::Value::Null);
    assert_eq!(read_only("unknown-session"), serde_json::Value::Null);
    let refused = codex(
        home.path(),
        &[
            "set-model",
            "--session-id",
            "old-1",
            "--model",
            "gpt-6.2-sol",
            "--effort",
            "low",
        ],
    );
    assert_eq!(refused["reason"], "unsupported_version");
}

#[test]
fn a_codex_change_naming_what_the_cache_does_not_have_is_refused_before_any_key() {
    let home = codex_home();
    for (model, effort, reason) in [
        ("gpt-nope", Some("low"), "unknown_model"),
        ("gpt-6.2-sol", Some("high"), "unsupported_effort"),
        ("plain-model", Some("low"), "unsupported_effort"),
        ("gpt-6.1-terra", Some("max"), "unsupported_effort"),
    ] {
        let mut args = vec!["set-model", "--model", model];
        args.extend(effort.into_iter().flat_map(|effort| ["--effort", effort]));
        let refused = codex(home.path(), &args);
        assert_eq!(
            (refused["result"].as_str(), refused["reason"].as_str()),
            (Some("refused"), Some(reason)),
            "{model} {effort:?}"
        );
    }
}

#[test]
fn a_host_where_codex_never_ran_answers_with_a_reason_instead_of_failing() {
    let home = tempfile::tempdir().unwrap();
    let listed = quota_host::json(&models("codex", home.path()));
    assert_eq!(listed["models"], json!([]));
    assert_eq!(listed["reason"], "ModelCacheMissing");
    assert_eq!(listed["actions"]["listModels"], false);
}

const CATALOG: &str = "tests/fixtures/claude-model-catalog.json";
fn claude_home(catalog: Option<&str>) -> tempfile::TempDir {
    let home = tempfile::tempdir().unwrap();
    if let Some(catalog) = catalog {
        let dir = home.path().join("cache/model-catalog");
        fs::create_dir_all(&dir).unwrap();
        fs::copy(
            Path::new(env!("CARGO_MANIFEST_DIR")).join(catalog),
            dir.join("abc-def-cc.json"),
        )
        .unwrap();
    }
    home
}
fn claude(home: &Path, args: &[&str]) -> Output {
    Command::new(binary::path())
        .args(args)
        .env("CLAUDE_CONFIG_DIR", home)
        .env("LAZYSH_STATE_DIR", home.join("state"))
        .output()
        .unwrap()
}
const PANE: [&str; 4] = ["--pane-id", "%9", "--server", "tmux:lazysh-no-such-server"];
fn list_claude(home: &Path, extra: &[&str]) -> serde_json::Value {
    quota_host::json(&claude(
        home,
        &[&["models", "--agent", "claude"], extra].concat(),
    ))
}
fn ids(listed: &serde_json::Value) -> Vec<&str> {
    listed["models"]
        .as_array()
        .unwrap()
        .iter()
        .map(|model| model["id"].as_str().unwrap())
        .collect()
}

#[test]
fn claude_code_lists_the_models_of_its_own_catalog_with_the_efforts_of_each() {
    let home = claude_home(Some(CATALOG));
    let listed = list_claude(home.path(), &PANE);
    assert_eq!(listed["source"], "claudeModelCatalog");
    assert_eq!(
        listed["capability"],
        json!({"version": 1, "canModel": true, "canEffort": true, "midTurn": "refuse", "mechanism": "tmuxModelDialog"})
    );
    assert_eq!(
        listed["actions"],
        json!({"listModels": true, "setModel": true, "setEffort": true})
    );
    // The entry whose name has a control character is dropped, not repaired.
    assert_eq!(
        ids(&listed),
        [
            "claude-opus-5-5",
            "claude-sonnet-5-5",
            "claude-future-9",
            "claude-sonnet-4-6",
            "claude-haiku-4-5-20251001"
        ]
    );
    let by_id = |id: &str| {
        listed["models"]
            .as_array()
            .unwrap()
            .iter()
            .find(|model| model["id"] == id)
            .unwrap()
            .clone()
    };
    let levels = |id: &str| {
        by_id(id)["efforts"]
            .as_array()
            .unwrap()
            .iter()
            .map(|effort| effort["id"].as_str().unwrap().to_owned())
            .collect::<Vec<_>>()
    };
    assert_eq!(
        levels("claude-sonnet-4-6"),
        ["low", "medium", "high", "max"]
    );
    assert_eq!(levels("claude-haiku-4-5-20251001"), Vec::<String>::new());
    assert_eq!(by_id("claude-opus-5-5")["section"], "main");
    assert_eq!(by_id("claude-sonnet-4-6")["section"], "more");
    assert_eq!(by_id("claude-opus-5-5")["defaultEffort"], "medium");
    assert_eq!(
        by_id("claude-opus-5-5")["efforts"][3],
        json!({"id": "xhigh", "name": "Extra", "description": null})
    );
}

#[test]
fn the_running_version_filters_the_models_and_a_version_never_observed_is_read_only() {
    let home = claude_home(Some(CATALOG));
    let sessions = home.path().join("sessions");
    fs::create_dir_all(&sessions).unwrap();
    fs::write(
        sessions.join("1.json"),
        r#"{"pid":1,"sessionId":"abc-1","version":"2.1.326"}"#,
    )
    .unwrap();
    fs::write(
        sessions.join("2.json"),
        r#"{"pid":2,"sessionId":"abc-2","version":"2.2.0"}"#,
    )
    .unwrap();
    fs::write(
        sessions.join("3.json"),
        r#"{"pid":3,"sessionId":"abc-3","version":"2.1.100"}"#,
    )
    .unwrap();
    let listed = list_claude(
        home.path(),
        &[&PANE[..], &["--session-id", "abc-1"]].concat(),
    );
    assert_eq!(listed["capability"].get("readOnly"), None);
    assert!(!ids(&listed).contains(&"claude-future-9"));
    let listed = list_claude(
        home.path(),
        &[&PANE[..], &["--session-id", "abc-3"]].concat(),
    );
    assert!(
        !ids(&listed).contains(&"claude-opus-5-5"),
        "Opus 5.5 needs Claude Code 2.1.280"
    );
    let listed = list_claude(
        home.path(),
        &[&PANE[..], &["--session-id", "abc-2"]].concat(),
    );
    assert_eq!(listed["capability"]["readOnly"], "unsupported_version");
    assert_eq!(listed["actions"]["setModel"], false);
}

#[test]
fn a_pane_without_an_input_path_lists_the_models_but_cannot_switch() {
    let home = claude_home(Some(CATALOG));
    for extra in [&[][..], &["--pane-id", "%3", "--server", "rmux:work"][..]] {
        let listed = list_claude(home.path(), extra);
        assert_eq!(listed["capability"]["readOnly"], "no_input_path");
        assert_eq!(
            listed["actions"],
            json!({"listModels": true, "setModel": false, "setEffort": false})
        );
        assert_eq!(ids(&listed).len(), 5);
    }
    let refused = quota_host::json(&claude(
        home.path(),
        &[
            "set-model",
            "--agent",
            "claude",
            "--model",
            "claude-opus-5-5",
        ],
    ));
    assert_eq!(
        (refused["result"].as_str(), refused["reason"].as_str()),
        (Some("refused"), Some("no_input_path"))
    );
}

#[test]
fn a_missing_unreadable_or_foreign_catalog_gives_a_reason_and_no_models() {
    let missing = claude_home(None);
    let listed = list_claude(missing.path(), &PANE);
    assert_eq!(
        (
            listed["capability"]["readOnly"].as_str(),
            listed["models"].clone()
        ),
        (Some("catalog_missing"), json!([]))
    );
    for (name, bytes, reason) in [
        ("oversized", vec![b' '; 1024 * 1024 + 1], "catalog_missing"),
        ("damaged", b"not json".to_vec(), "catalog_missing"),
        (
            "version 3",
            br#"{"version":3,"fetchedAt":1,"catalog":{}}"#.to_vec(),
            "unsupported_version",
        ),
    ] {
        let home = claude_home(None);
        let dir = home.path().join("cache/model-catalog");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("x-cc.json"), bytes).unwrap();
        let listed = list_claude(home.path(), &PANE);
        assert_eq!(listed["capability"]["readOnly"], reason, "{name}");
        assert_eq!(listed["models"], json!([]), "{name}");
    }
}

#[test]
fn the_newest_catalog_wins() {
    let home = claude_home(Some(CATALOG));
    let dir = home.path().join("cache/model-catalog");
    fs::write(dir.join("newer-cc.json"), r#"{"version":2,"fetchedAt":1796619936231,"catalog":{"config":{"models":[{"id":"claude-only","name":"Only","section":"main"}]}}}"#).unwrap();
    assert_eq!(ids(&list_claude(home.path(), &PANE)), ["claude-only"]);
}

#[test]
fn a_change_naming_a_model_or_effort_the_list_does_not_have_is_refused_before_any_key() {
    let home = claude_home(Some(CATALOG));
    for (model, effort, reason) in [
        ("claude-nope", None, "unknown_model"),
        (
            "claude-haiku-4-5-20251001",
            Some("high"),
            "unsupported_effort",
        ),
        ("claude-sonnet-4-6", Some("xhigh"), "unsupported_effort"),
    ] {
        let mut args = vec!["set-model", "--agent", "claude", "--model", model];
        args.extend(PANE);
        args.extend(effort.into_iter().flat_map(|effort| ["--effort", effort]));
        let refused = quota_host::json(&claude(home.path(), &args));
        assert_eq!(
            (refused["result"].as_str(), refused["reason"].as_str()),
            (Some("refused"), Some(reason))
        );
    }
    // Effort is per model: an effort alone, or nothing at all, is not a request.
    for args in [
        &["set-model", "--agent", "claude", "--effort", "high"][..],
        &["set-model", "--agent", "claude"][..],
        &[
            "set-model",
            "--agent",
            "claude",
            "--model",
            "x",
            "--pane-id",
            "9",
        ][..],
    ] {
        assert!(!claude(home.path(), args).status.success(), "{args:?}");
    }
}

#[test]
fn an_agent_with_no_verified_mechanism_is_read_only_with_a_reason_instead_of_failing() {
    let home = claude_home(None);
    for agent in [
        "opencode",
        "antigravity",
        "gemini",
        "grok",
        "cline",
        "copilot",
        "droid",
        "pi",
    ] {
        let listed = quota_host::json(&claude(
            home.path(),
            &["models", "--agent", agent, "--pane-id", "%1"],
        ));
        assert_eq!(
            (
                listed["agent"].as_str(),
                listed["capability"]["readOnly"].as_str()
            ),
            (Some(agent), Some("agent_cannot_switch")),
            "{agent}"
        );
        assert_eq!(
            listed["actions"],
            json!({"listModels": false, "setModel": false, "setEffort": false})
        );
        let refused = quota_host::json(&claude(
            home.path(),
            &[
                "set-model",
                "--agent",
                agent,
                "--pane-id",
                "%1",
                "--model",
                "x",
            ],
        ));
        assert_eq!(refused["reason"], "agent_cannot_switch", "{agent}");
    }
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
