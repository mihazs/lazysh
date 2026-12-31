// Copyright 2026 lazysh contributors. SPDX-License-Identifier: Apache-2.0
//! Compile the pinned upstream modules with the owned caret extension, keeping the original files byte-identical.
use std::{
    env, fs,
    path::{Path, PathBuf},
};

fn replace(source: &mut String, anchor: &str, value: &str) {
    assert_eq!(
        source.matches(anchor).count(),
        1,
        "caret module anchor changed: {anchor}"
    );
    *source = source.replacen(anchor, value, 1);
}

fn module(source: &Path, child: &str, generated: Option<&str>, text: &mut String) {
    let anchor = format!("mod {child};");
    let visibility = ["pub(crate) ", "pub(super) ", "pub ", ""]
        .into_iter()
        .find(|visibility| {
            text.lines()
                .any(|line| line == format!("{visibility}{anchor}"))
        })
        .expect("pinned module declaration");
    let replacement = match generated {
        Some(file) => {
            format!(
                "{visibility}mod {child} {{ include!(concat!(env!(\"OUT_DIR\"), \"/{file}\")); }}"
            )
        }
        None => {
            let file = source.join(format!("{child}.rs"));
            let path = if source.join(child).join("mod.rs").is_file() {
                source.join(child).join("mod.rs")
            } else {
                file
            };
            format!("#[path = {:?}]\n{visibility}mod {child};", path)
        }
    };
    replace(text, &format!("{visibility}{anchor}"), &replacement);
}

fn adapt(out: &Path, output: &str, patch: impl FnOnce(&mut String)) {
    let path = out.join(output);
    let mut text = fs::read_to_string(&path).expect("read generated Herdr module");
    patch(&mut text);
    fs::write(path, text).expect("write generated Herdr module");
}

fn generate_agent_exit(root: &Path, out: &Path) {
    adapt(out, "caret_pane.rs", |text| {
        replace(text, "    process_exited: bool,\n}\n\nasync fn apply_agent_detection_publish_update", "    process_exited: bool,\n    exited_process: Option<crate::guarded_input::session_generation::ProcessGeneration>,\n}\n\nasync fn apply_agent_detection_publish_update");
        for indent in [28, 36] {
            let field = format!(
                "{}process_exited: publish_process_exited,\n{}}},",
                " ".repeat(indent),
                " ".repeat(indent - 4)
            );
            replace(
                text,
                &field,
                &format!(
                    "{}exited_process: agent_job.generation(),\n{field}",
                    " ".repeat(indent)
                ),
            );
        }
        replace(text, "        *foreground_shell_exit_reported = true;\n    }\n    publish_state_changed_event(", "        *foreground_shell_exit_reported = true;\n        if let (Some(agent), Some(process)) = (agent, update.exited_process) {\n            let _ = state_events.send(AppEvent::TrackedAgentExit { pane_id, agent, process, observed_at }).await;\n            return;\n        }\n    }\n    publish_state_changed_event(");
    });
    generate_module(
        root,
        out,
        "src/app/mod.rs",
        "managed_app.rs",
        &[
            ("actions", Some("managed_actions.rs")),
            ("agent_resume", None),
            ("agent_suspend_tests", None),
            ("agent_view", None),
            ("agents", None),
            ("api", Some("managed_app_api.rs")),
            ("api_helpers", None),
            ("creation", None),
            ("custom_commands", None),
            ("git_refresh", None),
            ("ids", None),
            ("popup", None),
            ("runtime", None),
            ("session", None),
            ("state", None),
            ("tab_bar_status", None),
            ("terminal_targets", None),
            ("terminal_titles", None),
            ("theme_sync", None),
            ("window_title", None),
            ("worktrees", None),
        ],
        None,
    );
    adapt(out, "managed_app.rs", |text| {
        // Inner docs cannot follow the include! token in the crate's module.
        replace(text, "//! Application orchestration.\n//!\n//! - `state.rs` — AppState, Mode, and pure data structs\n//! - `actions.rs` — state mutations (testable without PTYs/async)", "// Application orchestration.");
    });
    generate_module(
        root,
        out,
        "src/app/api.rs",
        "managed_app_api.rs",
        &[
            ("agent_view", None),
            ("agents", None),
            ("env", None),
            ("integrations", None),
            ("layouts", None),
            ("panes", Some("managed_app_panes.rs")),
            ("plugins", None),
            ("responses", None),
            ("session", None),
            ("tabs", None),
            ("workspaces", None),
            ("worktrees", Some("managed_app_worktrees.rs")),
        ],
        None,
    );
    generate_module(
        root,
        out,
        "src/app/api/worktrees.rs",
        "managed_app_worktrees.rs",
        &[("deferred", None), ("reads", None)],
        None,
    );
    generate_module(
        root,
        out,
        "src/app/actions.rs",
        "managed_actions.rs",
        &[],
        None,
    );
    adapt(out, "managed_actions.rs", |text| {
        replace(text, "//! Pure state mutations on AppState.\n//! These don't need channels, async, or PTY runtime.", "// Pure state mutations on AppState.");
        replace(text, "            AppEvent::StateChanged {\n                pane_id,", "            AppEvent::TrackedAgentExit { pane_id, agent, process, observed_at } => self\n                .update_terminal_state(pane_id, |terminal| terminal.apply_tracked_exit(agent, process, observed_at))\n                .into_iter().collect(),\n            AppEvent::ReportedCodexExit { pane_id, process, observed_at } => self\n                .update_terminal_state(pane_id, |terminal| terminal.apply_reported_codex_exit(process, observed_at))\n                .into_iter().collect(),\n            AppEvent::StateChanged {\n                pane_id,");
    });
    generate_module(
        root,
        out,
        "src/terminal/state.rs",
        "managed_terminal_state.rs",
        &[],
        Some("session_state.rs"),
    );
    adapt(out, "managed_terminal_state.rs", |text| {
        replace(
            text,
            "#[path = \"metadata.rs\"]",
            &format!("#[path = {:?}]", root.join("src/terminal/metadata.rs")),
        );
        replace(text, "    recent_agent_process_exit: Option<RecentAgentProcessExit>,", "    recent_agent_process_exit: Option<RecentAgentProcessExit>,\n    session_process: Option<ReportedSessionProcess>,\n    reported_codex_exit: Option<ProcessGeneration>,");
        replace(
            text,
            "            recent_agent_process_exit: None,",
            "            recent_agent_process_exit: None,\n            session_process: None,\n            reported_codex_exit: None,",
        );
    });
    generate_session_report(root, out);
}

fn generate_session_report(root: &Path, out: &Path) {
    generate_module(
        root,
        out,
        "src/app/api/panes.rs",
        "managed_app_panes.rs",
        &[],
        Some("session_report.rs"),
    );
    adapt(out, "managed_app_panes.rs", |text| {
        replace(text, "        params: PaneReportAgentSessionParams,\n    ) -> String", "        params: PaneReportAgentSessionParams,\n        lineage: Option<crate::guarded_input::session_generation::PeerLineage>,\n    ) -> String");
        replace(text, "        self.handle_internal_event(crate::events::AppEvent::AgentSessionReported {", "        let process = match self.codex_report_process(ws_idx, pane_id, &params.source, &agent_label, lineage) {\n            Ok(process) => process,\n            Err(message) => return encode_error(id, \"agent_process_unverified\", message),\n        };\n        self.handle_internal_event(crate::events::AppEvent::AgentSessionReported {");
        replace(text, "            ),\n        });\n        let applied =\n            report_is_newer && self.session_report_applied(ws_idx, pane_id, session_ref.as_ref());", "            ),\n        });\n        let applied =\n            report_is_newer && self.session_report_applied(ws_idx, pane_id, session_ref.as_ref());\n        if applied {\n            if let (Some(process), Some(session)) = (process, session_ref) {\n                self.record_codex_session_process(ws_idx, pane_id, session, process);\n            }\n        }");
    });
}

/// Place the owned items before a trailing top-level `mod tests`, so all-target Clippy sees no items after the test module.
fn insert_before_tests(text: &mut String, include: &str) {
    let at = text
        .rfind("\n#[cfg(test)]\nmod tests {")
        .map_or(text.len(), |at| at + 1);
    text.insert_str(at, &format!("\n{include}\n"));
}

fn generate_module(
    root: &Path,
    out: &Path,
    source: &str,
    output: &str,
    children: &[(&str, Option<&str>)],
    extension: Option<&str>,
) {
    println!("cargo:rerun-if-changed={source}");
    let path = root.join(source);
    let mut text = fs::read_to_string(&path).expect("read pinned caret module");
    let child_root = if path.ends_with("mod.rs") {
        path.parent().unwrap().to_owned()
    } else {
        path.with_extension("")
    };
    for (child, generated) in children {
        module(&child_root, child, *generated, &mut text);
    }
    if let Some(extension) = extension {
        println!("cargo:rerun-if-changed=../herdr-guard/caret/{extension}");
        insert_before_tests(
            &mut text,
            &format!("include!(concat!(env!(\"CARGO_MANIFEST_DIR\"), \"/../herdr-guard/caret/{extension}\"));\n"),
        );
    }
    fs::write(out.join(output), text).expect("write managed caret module");
}

pub fn generate() {
    println!("cargo:rerun-if-changed=../herdr-guard/caret_build.rs");
    let root = PathBuf::from(env::var_os("CARGO_MANIFEST_DIR").expect("manifest dir"));
    let out = PathBuf::from(env::var_os("OUT_DIR").expect("output dir"));
    generate_module(
        &root,
        &out,
        "src/pane.rs",
        "caret_pane.rs",
        &[
            ("agent_detection", None),
            ("background_agent", None),
            ("cursor", None),
            ("input", None),
            ("kitty_keyboard", None),
            ("osc", None),
            ("state", None),
            ("terminal", Some("caret_terminal.rs")),
            ("xtgettcap", None),
        ],
        Some("pane.rs"),
    );
    // Both ways a pane takes input record that someone typed (see input_mark.rs).
    adapt(&out, "caret_pane.rs", |text| {
        replace(text, "        self.io.try_send_bytes(bytes)\n", "        crate::guarded_input::input_mark::note(self.pane_id, &bytes);\n        self.io.try_send_bytes(bytes)\n");
        replace(text, "        self.io\n            .queue_user_input_submission(text, enter, delay, deadline)", "        crate::guarded_input::input_mark::note(self.pane_id, &text);\n        self.io\n            .queue_user_input_submission(text, enter, delay, deadline)");
    });
    generate_module(
        &root,
        &out,
        "src/pane/terminal.rs",
        "caret_terminal.rs",
        &[("migration_tests", None), ("windows_recent_fallback", None)],
        Some("terminal.rs"),
    );
    generate_module(
        &root,
        &out,
        "src/terminal/mod.rs",
        "caret_runtime_module.rs",
        &[
            ("history_read", None),
            ("id", None),
            ("runtime", Some("caret_runtime.rs")),
            ("runtime_registry", None),
            ("state", Some("managed_terminal_state.rs")),
            ("title", None),
        ],
        None,
    );
    generate_module(
        &root,
        &out,
        "src/terminal/runtime.rs",
        "caret_runtime.rs",
        &[],
        Some("runtime.rs"),
    );
    generate_agent_exit(&root, &out);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rewrites_only_the_unique_module_with_the_original_visibility() {
        let path = Path::new("pinned");
        let mut source = "mod child;\npub mod state;\n".to_owned();
        module(path, "child", Some("owned.rs"), &mut source);
        module(path, "state", None, &mut source);
        assert!(source.contains("mod child { include!"));
        assert!(source.contains("pub mod state;"));
        assert!(source.contains("state.rs"));
    }

    #[test]
    fn missing_or_duplicate_module_anchor_is_rejected() {
        for source in ["mod other;", "mod child;\nmod child;"] {
            assert!(std::panic::catch_unwind(|| {
                module(Path::new("pinned"), "child", None, &mut source.to_owned());
            })
            .is_err());
        }
    }

    #[test]
    fn owned_items_land_before_the_trailing_test_module() {
        let include = "include!(\"owned.rs\");\n";
        let mut with_tests = "fn a() {}\n#[cfg(test)]\nmod tests {}\n".to_owned();
        insert_before_tests(&mut with_tests, include);
        let (owned, tests) = (
            with_tests.find("owned.rs").unwrap(),
            with_tests.find("mod tests").unwrap(),
        );
        assert!(owned < tests);
        assert!(with_tests.ends_with("mod tests {}\n"));
        let mut without_tests = "fn a() {}\n".to_owned();
        insert_before_tests(&mut without_tests, include);
        assert!(without_tests.ends_with("owned.rs\");\n\n"));
    }
}
