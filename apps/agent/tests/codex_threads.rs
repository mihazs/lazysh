//! `open-codex-thread` through a real tmux, Zellij and Herdr server: the keys a person presses reach a pane that runs a stand-in
//! for Codex 0.174.0's `/subagents` list, and the answer is `opened` only when the list read back marks the thread as shown.
use std::{path::Path, process::Command};
#[path = "support/binary.rs"]
mod binary;
#[path = "support/model_panes.rs"]
mod model_panes;
#[allow(dead_code)]
#[path = "support/quota_host.rs"]
mod quota_host;

const ALPHA: &str = "00000000-0000-4000-8000-000000000002";
const BETA: &str = "00000000-0000-4000-8000-000000000003";
const TEXT: &str = "2f 73 75 62 61 67 65 6e 74 73";

fn stand_in() -> std::path::PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/codex-subagents-stand-in.sh")
}
fn open(rig: &model_panes::Rig, thread: &str) -> serde_json::Value {
    let mut args = vec!["open-codex-thread", "--thread", thread];
    let pane_args = rig.pane_args();
    args.extend(pane_args.iter().map(String::as_str));
    let home = tempfile::tempdir().unwrap();
    quota_host::json(
        &Command::new(binary::path())
            .args(args)
            .envs(rig.env())
            .env("CODEX_HOME", home.path())
            .env("LAZYSH_STATE_DIR", home.path().join("state"))
            .output()
            .unwrap(),
    )
}

#[test]
fn a_sub_agent_is_opened_through_each_multiplexer_with_the_keys_a_person_presses() {
    for kind in model_panes::KINDS {
        let Some(rig) = model_panes::start_when(kind, &stand_in(), false, "OpenAI Codex") else {
            continue;
        };
        let outcome = open(&rig, BETA);
        assert_eq!(outcome["result"], "opened", "{kind:?}: {outcome}");
        // Open and Enter, Down twice and Enter, then open and Enter again to read the list back, and Escape on it.
        assert_eq!(
            rig.received(),
            format!("{TEXT} 0d 1b 5b 42 1b 5b 42 0d {TEXT} 0d 1b"),
            "{kind:?}"
        );
        assert!(
            rig.screen().contains("Viewing sub-agent"),
            "{kind:?}: {}",
            rig.screen()
        );
        // From a sub-agent to the one before it is one Up.
        let before = rig.received().len();
        assert_eq!(open(&rig, ALPHA)["result"], "opened", "{kind:?}");
        assert!(
            rig.received()[before..].contains("1b 5b 41"),
            "{kind:?}: {}",
            rig.received()
        );
    }
}

#[test]
fn a_thread_the_list_does_not_name_leaves_the_pane_where_it_was() {
    for kind in model_panes::KINDS {
        let Some(rig) = model_panes::start_when(kind, &stand_in(), false, "OpenAI Codex") else {
            continue;
        };
        let outcome = open(&rig, "00000000-0000-4000-8000-0000000000ff");
        assert_eq!(
            (outcome["result"].as_str(), outcome["reason"].as_str()),
            (Some("refused"), Some("unknown_thread")),
            "{kind:?}"
        );
        assert_eq!(rig.received(), format!("{TEXT} 0d 1b"), "{kind:?}");
        assert!(
            rig.screen().contains("Ask Codex to do anything"),
            "{kind:?}"
        );
    }
}

#[test]
fn a_pane_that_is_gone_or_not_named_has_no_input_path() {
    let home = tempfile::tempdir().unwrap();
    let outcome = quota_host::json(
        &Command::new(binary::path())
            .args(["open-codex-thread", "--thread", ALPHA])
            .env("CODEX_HOME", home.path())
            .env("LAZYSH_STATE_DIR", home.path().join("state"))
            .output()
            .unwrap(),
    );
    assert_eq!(outcome["reason"], "no_input_path");
}
