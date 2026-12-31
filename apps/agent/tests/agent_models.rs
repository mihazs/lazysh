use serde_json::json;
use std::{
    fs,
    path::Path,
    process::{Command, Output},
};
#[path = "support/binary.rs"]
mod binary;
#[path = "support/model_panes.rs"]
mod model_panes;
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
    claude_in(home, args, &[])
}
/// The companion with `environment` added, for a private multiplexer server.
fn claude_in(home: &Path, args: &[&str], environment: &[(&str, String)]) -> Output {
    Command::new(binary::path())
        .args(args)
        .envs(environment.iter().map(|(name, value)| (name, value)))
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
    // What the transcript calls it after `/model`, which is how the app finds it again (#5798).
    assert_eq!(by_id("claude-opus-5-5")["reportedAs"], "Opus 5.5");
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
fn a_zellij_or_herdr_pane_can_switch_and_a_pane_the_companion_cannot_type_into_cannot() {
    let home = claude_home(Some(CATALOG));
    for pane in ["zellij:work:3", "zellij:my:odd name:12", "herdr:work:w1:p1"] {
        let listed = list_claude(home.path(), &["--pane-id", pane]);
        assert_eq!(listed["capability"]["readOnly"], json!(null), "{pane}");
        assert_eq!(
            listed["actions"],
            json!({"listModels": true, "setModel": true, "setEffort": true}),
            "{pane}"
        );
    }
    // A Zellij or Herdr pane names its own session, so a tmux server beside it is no input path; so is rmux.
    for extra in [
        &["--pane-id", "zellij:work:3", "--server", "tmux:work"][..],
        &["--pane-id", "herdr:work:w1:p1", "--server", "tmux:work"][..],
    ] {
        assert_eq!(
            list_claude(home.path(), extra)["capability"]["readOnly"],
            "no_input_path"
        );
    }
    // A terminal lazysh starts itself (only the app can write to its bytes) and a malformed id are not panes at all.
    for pane in [
        "lazysh:0123456789abcdef0123456789abcdef",
        "zellij:work",
        "zellij:work:x",
        "herdr:work:3",
        "terminal_3",
    ] {
        let output = claude(
            home.path(),
            &["models", "--agent", "claude", "--pane-id", pane],
        );
        assert!(!output.status.success(), "{pane}");
    }
}

/// The recorded keys of a model switch: the fixed text and Enter that open the dialog, Down, Left and Left, then `s`. Never an Enter inside it.
const SWITCH_KEYS: &str = "2f 6d 6f 64 65 6c 0d 1b 5b 42 1b 5b 44 1b 5b 44 73";
fn stand_in() -> std::path::PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/claude-model-dialog-stand-in.sh")
}
fn switch(rig: &model_panes::Rig, home: &Path, subcommand: &str) -> serde_json::Value {
    let mut args = vec![subcommand, "--agent", "claude"];
    let pane_args = rig.pane_args();
    args.extend(pane_args.iter().map(String::as_str));
    if subcommand == "set-model" {
        args.extend(["--model", "claude-sonnet-5-5", "--effort", "low"]);
    }
    quota_host::json(&claude_in(home, &args, &rig.env()))
}

#[test]
fn a_model_and_effort_are_switched_through_each_multiplexer_with_the_keys_a_person_presses() {
    let home = claude_home(Some(CATALOG));
    for kind in model_panes::KINDS {
        let Some(rig) = model_panes::start(kind, &stand_in(), false) else {
            continue;
        };
        let listed = switch(&rig, home.path(), "models");
        assert_eq!(listed["capability"]["readOnly"], json!(null), "{kind:?}");
        let outcome = switch(&rig, home.path(), "set-model");
        assert_eq!(
            (outcome["result"].as_str(), outcome["observed"].clone()),
            (
                Some("applied"),
                json!({"model": "claude-sonnet-5-5", "effort": "low"})
            ),
            "{kind:?}: {outcome}"
        );
        assert_eq!(rig.received(), SWITCH_KEYS, "{kind:?}");
        assert!(
            rig.screen()
                .contains("Set model to Sonnet 5.5 for this session only"),
            "{kind:?}"
        );
    }
}

#[test]
fn a_typed_draft_gets_no_key_through_any_multiplexer() {
    let home = claude_home(Some(CATALOG));
    for kind in model_panes::KINDS {
        let Some(rig) = model_panes::start(kind, &stand_in(), true) else {
            continue;
        };
        let outcome = switch(&rig, home.path(), "set-model");
        assert_eq!(
            (outcome["result"].as_str(), outcome["reason"].as_str()),
            (Some("refused"), Some("pane_busy")),
            "{kind:?}"
        );
        assert_eq!(
            rig.received(),
            "",
            "{kind:?} typed into a pane with a draft"
        );
    }
}

#[test]
fn a_zellij_or_herdr_pane_that_is_gone_is_refused_before_any_key() {
    let home = claude_home(Some(CATALOG));
    let Some(rig) = model_panes::start(model_panes::Kind::Zellij, &stand_in(), false) else {
        return;
    };
    // The plugin pane Zellij opens first, and a number no pane has: both answer success to a write, so only the pane list tells.
    for pane in ["zellij:t:4", "zellij:t:77"] {
        let args = [
            "set-model",
            "--agent",
            "claude",
            "--pane-id",
            pane,
            "--model",
            "claude-sonnet-5-5",
        ];
        let outcome = quota_host::json(&claude_in(home.path(), &args, &rig.env()));
        assert_eq!(
            (outcome["result"].as_str(), outcome["reason"].as_str()),
            (Some("refused"), Some("no_input_path")),
            "{pane}"
        );
    }
    assert_eq!(rig.received(), "");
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
    // Antigravity has its own mechanism; its read-only case is in `antigravity_lists_agy_models_...`.
    for agent in ["opencode", "copilot", "droid", "amp"] {
        let reason = "agent_cannot_switch";
        let listed = quota_host::json(&claude(
            home.path(),
            &["models", "--agent", agent, "--pane-id", "%1"],
        ));
        assert_eq!(
            (
                listed["agent"].as_str(),
                listed["capability"]["readOnly"].as_str()
            ),
            (Some(agent), Some(reason)),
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
        assert_eq!(refused["reason"], reason, "{agent}");
    }
}

/// Kimi Code and Pi have a mechanism, so without a pane to type into the reason is the input path, and there is no list.
#[test]
fn kimi_code_and_pi_without_a_pane_are_read_only_for_the_input_path() {
    let home = claude_home(None);
    for agent in ["kimi", "pi"] {
        let listed = quota_host::json(&claude(home.path(), &["models", "--agent", agent]));
        assert_eq!(listed["capability"]["readOnly"], "no_input_path", "{agent}");
        let args = ["set-model", "--agent", agent, "--model", "x"];
        let refused = quota_host::json(&claude(home.path(), &args));
        assert_eq!(refused["reason"], "no_input_path", "{agent}");
    }
}

#[test]
fn a_kimi_code_switch_reaches_alt_s_through_each_multiplexer() {
    let home = claude_home(None);
    let stand_in =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/kimi-model-dialog-stand-in.sh");
    for kind in model_panes::KINDS {
        let Some(rig) = model_panes::start_when(kind, &stand_in, false, "Welcome to Kimi Code!")
        else {
            continue;
        };
        let pane = rig.pane_args();
        let mut args = vec![
            "set-model",
            "--agent",
            "kimi",
            "--model",
            "mock/Standin%20Alpha",
        ];
        args.extend(pane.iter().map(String::as_str));
        let outcome = quota_host::json(&claude_in(home.path(), &args, &rig.env()));
        assert_eq!(
            (outcome["result"].as_str(), outcome["observed"].clone()),
            (
                Some("applied"),
                json!({"model": "mock/Standin%20Alpha", "effort": "on"})
            ),
            "{kind:?}: {outcome}, received {}",
            rig.received()
        );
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

fn cline(store: Option<&str>) -> (tempfile::TempDir, Output) {
    let home = tempfile::tempdir().unwrap();
    let settings = home.path().join("data/settings");
    fs::create_dir_all(&settings).unwrap();
    if let Some(store) = store {
        fs::write(settings.join("providers.json"), store).unwrap();
    }
    let output = Command::new(binary::path())
        .args(["models", "--agent", "cline", "--pane-id", "%1"])
        .env("CLINE_DIR", home.path())
        .env_remove("CLINE_DATA_DIR")
        .env_remove("CLINE_PROVIDER_SETTINGS_PATH")
        .env("LAZYSH_STATE_DIR", home.path().join("state"))
        .output()
        .unwrap();
    (home, output)
}
const CLINE_STORE: &str = r#"{"version":1,"lastUsedProvider":"openrouter","providers":{
  "cline":{"settings":{"provider":"cline","model":"other/model","auth":{"accessToken":"SECRET-TOKEN"}}},
  "openrouter":{"settings":{"provider":"openrouter","model":"anthropic/claude-sonnet-4.5","apiKey":"SECRET-KEY","reasoning":{"enabled":true,"effort":"high","budgetTokens":4096}}}}}"#;

#[test]
fn cline_reports_the_configured_model_and_effort_read_only_and_never_a_secret() {
    let (_home, output) = cline(Some(CLINE_STORE));
    assert!(!String::from_utf8_lossy(&output.stdout).contains("SECRET"));
    let listed = quota_host::json(&output);
    assert_eq!(
        listed["current"],
        json!({"model": "anthropic/claude-sonnet-4.5", "effort": "high"})
    );
    assert_eq!(listed["models"], json!([]));
    assert_eq!(listed["capability"]["readOnly"], "agent_cannot_switch");
    assert_eq!(
        listed["actions"],
        json!({"listModels": false, "setModel": false, "setEffort": false})
    );
}

#[test]
fn cline_with_reasoning_turned_off_reports_none_and_without_it_no_effort() {
    for (reasoning, effort) in [
        (
            r#","reasoning":{"enabled":false,"effort":"high"}"#,
            json!("none"),
        ),
        ("", json!(null)),
    ] {
        let store = format!(
            r#"{{"lastUsedProvider":"a","providers":{{"a":{{"settings":{{"model":"m"{reasoning}}}}}}}}}"#
        );
        let listed = quota_host::json(&cline(Some(&store)).1);
        assert_eq!(listed["current"]["model"], "m");
        assert_eq!(listed["current"]["effort"], effort);
    }
}

#[test]
fn cline_without_a_store_or_a_configured_model_answers_with_a_reason() {
    for (store, reason) in [
        (None, "ProviderSettingsMissing"),
        (Some(r#"{"providers":{}}"#), "NoConfiguredModel"),
        (
            Some(r#"{"lastUsedProvider":"a","providers":{"a":{"settings":{}}}}"#),
            "NoConfiguredModel",
        ),
    ] {
        let listed = quota_host::json(&cline(store).1);
        assert_eq!(listed["reason"], reason);
        assert!(listed.get("current").is_none());
    }
}

#[test]
fn a_damaged_or_oversized_cline_store_is_an_error_not_a_guess() {
    let oversized = " ".repeat(1024 * 1024 + 1);
    for store in [
        "not json",
        r#"{"lastUsedProvider":"a","providers":{"a":{"settings":{"model":"bad\nname"}}}}"#,
        &oversized,
    ] {
        let output = cline(Some(store)).1;
        assert!(!output.status.success(), "{store:.20}");
        assert!(output.stdout.is_empty());
    }
}

#[test]
fn gemini_cli_without_a_tmux_pane_is_read_only_and_never_takes_an_effort() {
    let home = claude_home(None);
    let listed = quota_host::json(&claude(home.path(), &["models", "--agent", "gemini"]));
    assert_eq!(listed["capability"]["readOnly"], "no_input_path");
    assert_eq!(listed["models"], json!([]));
    // A Zellij pane is typed into by Claude Code only: Gemini's dialog walk is tmux-only, so it never reaches tmux with that id.
    let listed = quota_host::json(&claude(
        home.path(),
        &["models", "--agent", "gemini", "--pane-id", "zellij:work:3"],
    ));
    assert_eq!(listed["capability"]["readOnly"], "no_input_path");
    for (args, reason) in [
        (&["--model", "gemini-2.5-pro"][..], "no_input_path"),
        (
            &["--model", "gemini-2.5-pro", "--effort", "high"][..],
            "unsupported_effort",
        ),
    ] {
        let mut command = vec!["set-model", "--agent", "gemini"];
        command.extend(args);
        let refused = quota_host::json(&claude(home.path(), &command));
        assert_eq!(
            (refused["result"].as_str(), refused["reason"].as_str()),
            (Some("refused"), Some(reason)),
            "{args:?}"
        );
    }
}

/// A Grok home as 1.0.116 writes it: the fetched list, the configured models and one session's record.
fn grok_home() -> tempfile::TempDir {
    let fixtures = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/grok-model");
    let home = tempfile::tempdir().unwrap();
    let session = home.path().join("sessions/%2Fwork%2Ffixture/s-1");
    fs::create_dir_all(&session).unwrap();
    for (from, to) in [
        ("models_cache.json", home.path().join("models_cache.json")),
        ("config.toml", home.path().join("config.toml")),
        ("summary-switched.json", session.join("summary.json")),
    ] {
        fs::copy(fixtures.join(from), to).unwrap();
    }
    home
}
fn grok(home: &Path, args: &[&str]) -> serde_json::Value {
    let output = Command::new(binary::path())
        .args(["models", "--agent", "grok"])
        .args(args)
        .env("GROK_HOME", home)
        .env("LAZYSH_STATE_DIR", home.join("state"))
        .output()
        .unwrap();
    quota_host::json(&output)
}

#[test]
fn grok_lists_its_own_models_and_switches_only_a_recorded_session_of_a_checked_version() {
    let home = grok_home();
    let listed = grok(home.path(), &["--pane-id", "%1", "--session-id", "s-1"]);
    assert_eq!(listed["capability"]["canModel"], true);
    assert_eq!(listed["capability"]["mechanism"], "grokModelCommand");
    assert_eq!(
        listed["current"],
        json!({"model": "alpha", "effort": "low"})
    );
    assert_eq!(listed["models"].as_array().unwrap().len(), 6);
    assert_eq!(listed["models"][3]["reportedAs"], "fixture-alpha");
    for args in [
        &["--pane-id", "%1"][..],
        &["--pane-id", "%1", "--session-id", "unknown"],
        &["--session-id", "s-1"],
    ] {
        assert_eq!(
            grok(home.path(), args)["capability"]["readOnly"],
            "no_input_path",
            "{args:?}"
        );
    }
    let cache = home.path().join("models_cache.json");
    let older = fs::read_to_string(&cache)
        .unwrap()
        .replace("\"1.0.116\"", "\"1.0.39\"");
    fs::write(cache, older).unwrap();
    let listed = grok(home.path(), &["--pane-id", "%1", "--session-id", "s-1"]);
    assert_eq!(listed["capability"]["readOnly"], "unsupported_version");
    let empty = tempfile::tempdir().unwrap();
    let listed = grok(empty.path(), &["--pane-id", "%1"]);
    assert_eq!(listed["capability"]["readOnly"], "catalog_missing");
}

#[test]
fn a_store_written_by_cline_3_0_77_reports_the_model_picked_in_its_settings() {
    let store = include_str!("fixtures/model-change/cline-3.0.77-providers.json");
    let listed = quota_host::json(&cline(Some(store)).1);
    assert_eq!(
        listed["current"],
        json!({"model": "stand-in-b", "effort": "none"})
    );
}

/// A PATH whose `agy` answers `--version` with `version` and `models` with the list recorded from 1.6.4.
#[cfg(unix)]
fn agy_path(directory: &Path, version: &str) -> String {
    use std::os::unix::fs::PermissionsExt;
    let program = directory.join("agy");
    let list = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/agy-model/models.txt");
    fs::write(
        &program,
        format!(
            "#!/bin/sh\n[ \"$1\" = --version ] && echo {version} && exit\necho 'Fetching available models...'\ncat '{}'\n",
            list.display()
        ),
    )
    .unwrap();
    fs::set_permissions(&program, fs::Permissions::from_mode(0o755)).unwrap();
    format!(
        "{}:{}",
        directory.display(),
        std::env::var("PATH").unwrap_or_default()
    )
}

#[cfg(unix)]
#[test]
fn antigravity_lists_agy_models_with_their_levels_only_for_an_observed_version() {
    let home = claude_home(None);
    let list = |version: &str| {
        let path = agy_path(home.path(), version);
        let args = ["models", "--agent", "antigravity", "--pane-id", "%1"];
        quota_host::json(&claude_in(home.path(), &args, &[("PATH", path)]))
    };
    let listed = list("1.6.4");
    assert_eq!(
        listed["actions"],
        json!({"listModels": true, "setModel": true, "setEffort": true})
    );
    assert_eq!(listed["models"][0]["id"], "gemini-3.8-flash");
    assert_eq!(
        listed["models"][0]["efforts"],
        json!([{"id": "low", "description": null}, {"id": "medium", "description": null}, {"id": "high", "description": null}])
    );
    let old = list("1.4.7");
    assert_eq!(old["capability"]["readOnly"], "unsupported_version");
    assert_eq!(old["models"], json!([]));
    assert_eq!(
        old["actions"],
        json!({"listModels": false, "setModel": false, "setEffort": false})
    );
    let path = agy_path(home.path(), "1.4.7");
    let args = [
        "set-model",
        "--agent",
        "antigravity",
        "--pane-id",
        "%1",
        "--model",
        "x",
    ];
    let refused = quota_host::json(&claude_in(home.path(), &args, &[("PATH", path)]));
    assert_eq!(refused["reason"], "unsupported_version");
}

#[cfg(unix)]
#[test]
fn an_antigravity_model_and_effort_are_switched_through_each_multiplexer_and_never_over_a_draft() {
    let home = claude_home(None);
    let path = agy_path(home.path(), "1.6.4");
    let stand_in =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/agy-model-stand-in.sh");
    for kind in model_panes::KINDS {
        for (draft, expected) in [
            (
                false,
                json!({"schemaVersion": 1, "result": "applied", "observed": {"model": "gemini-3.8-flash", "effort": "high"}}),
            ),
            (
                true,
                json!({"schemaVersion": 1, "result": "refused", "reason": "pane_busy"}),
            ),
        ] {
            let Some(rig) =
                model_panes::start_when(kind, &stand_in, draft, "Antigravity CLI 1.6.4")
            else {
                continue;
            };
            let mut args = vec!["set-model", "--agent", "antigravity"];
            let pane_args = rig.pane_args();
            args.extend(pane_args.iter().map(String::as_str));
            args.extend(["--model", "gemini-3.8-flash", "--effort", "high"]);
            let mut environment = rig.env();
            environment.push(("PATH", path.clone()));
            let outcome = quota_host::json(&claude_in(home.path(), &args, &environment));
            assert_eq!(outcome, expected, "{kind:?}");
            let typed = if draft {
                ""
            } else {
                "/model gemini-3.8-flash-high"
            };
            assert_eq!(rig.received(), typed, "{kind:?}");
        }
    }
}
