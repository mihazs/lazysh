//! Codex 0.174.0 rewinds in the TUI (Esc Esc, pick a message, edit, resend) by starting a new rollout file for the same
//! thread: `rollout-<time>-<thread>_<segment>.jsonl`, with `history_base` naming the file it continues from and where. The
//! old file stays as it was. Hooks report `SessionEnd` for the old file and `SessionStart` with source `resume` and the new
//! `transcript_path`, under the same `session_id`. The fixtures in `fixtures/codex-rewind` are those files recorded from a
//! real session (ALPHA, BRAVO, CHARLIE; rewound to BRAVO and sent again, then rewound to CHARLIE and sent CHARLIE3), reduced
//! to the records the conversation reads and renamed.
#[path = "support/pane.rs"]
mod pane;
use pane::run;
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
};

const THREAD: &str = "01a00000-0000-7000-8000-000000000001";

/// The three rollout files in a Codex home, oldest first, and the home.
fn codex_home() -> (tempfile::TempDir, Vec<PathBuf>) {
    let home = tempfile::tempdir().unwrap();
    let source = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/codex-rewind/sessions/2026/12/07");
    let target = home.path().join("sessions/2026/12/07");
    fs::create_dir_all(&target).unwrap();
    let mut names: Vec<_> = fs::read_dir(&source)
        .unwrap()
        .map(|entry| entry.unwrap().file_name())
        .collect();
    names.sort();
    let paths = names
        .iter()
        .map(|name| {
            fs::copy(source.join(name), target.join(name)).unwrap();
            target.join(name)
        })
        .collect();
    (home, paths)
}

fn read(state: &Path, args: &[&str]) -> Value {
    let output = run(state, args, &Value::Null);
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    serde_json::from_slice(&output.stdout).unwrap()
}

fn texts(page: &Value) -> Vec<String> {
    page["messages"]
        .as_array()
        .unwrap()
        .iter()
        .map(|message| {
            message["blocks"][0]["text"]
                .as_str()
                .unwrap()
                .replace("Reply with just the word ", "")
        })
        .collect()
}

fn hook(state: &Path, event: &str, path: &Path, source: Option<&str>) {
    let mut payload = json!({"hook_event_name":event,"session_id":THREAD,"cwd":"/work/project","transcript_path":path});
    if let Some(source) = source {
        payload["source"] = json!(source);
    }
    let output = run(
        state,
        &["ingest", "--agent", "codex", "--reported-history"],
        &payload,
    );
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
}

#[test]
fn every_rollout_of_a_rewound_thread_reads_the_conversation_the_tui_shows() {
    let (home, paths) = codex_home();
    let state = home.path().join("state");
    let read_path = |path: &Path| {
        texts(&read(
            &state,
            &[
                "transcript",
                "--agent",
                "codex",
                "--view",
                "conversation",
                "--path",
                path.to_str().unwrap(),
            ],
        ))
    };
    assert_eq!(
        read_path(&paths[0]),
        ["ALPHA", "ALPHA", "BRAVO", "BRAVO", "CHARLIE", "CHARLIE"]
    );
    assert_eq!(
        read_path(&paths[1]),
        ["ALPHA", "ALPHA", "BRAVO", "BRAVO", "CHARLIE2", "CHARLIE2"]
    );
    // This file continues the one before it, which is named `_<segment>`: the first rewind's file is not a thread's first file.
    assert_eq!(
        read_path(&paths[2]),
        ["ALPHA", "ALPHA", "BRAVO", "BRAVO", "CHARLIE3", "CHARLIE3"]
    );
}

#[test]
fn the_view_follows_the_rollout_a_rewound_session_reports_next() {
    let (home, paths) = codex_home();
    let state = home.path().join("state");
    let report = || {
        read(
            &state,
            &["reported-history", "--reference", "--session-id", THREAD],
        )
    };
    hook(&state, "SessionStart", &paths[0], Some("startup"));
    hook(&state, "UserPromptSubmit", &paths[0], None);
    let first = report();
    assert_eq!(first["status"], "available");
    // The TUI rewound: the old rollout ends, the thread resumes in a new one under the same session id.
    for (index, path) in paths.iter().enumerate().skip(1) {
        hook(&state, "SessionEnd", &paths[index - 1], None);
        hook(&state, "SessionStart", path, Some("resume"));
        hook(&state, "UserPromptSubmit", path, None);
    }
    let current = report();
    assert_eq!(
        (&current["status"], &current["paneId"]),
        (&json!("available"), &json!("%7"))
    );
    assert_ne!(current["reference"], first["reference"]);
    let token = current["reference"].as_str().unwrap();
    let page = read(
        &state,
        &[
            "transcript",
            "--agent",
            "codex",
            "--reference",
            token,
            "--view",
            "conversation",
        ],
    );
    assert_eq!(
        texts(&page),
        ["ALPHA", "ALPHA", "BRAVO", "BRAVO", "CHARLIE3", "CHARLIE3"]
    );
    // The first reference no longer reads anything: it named the rollout the TUI left.
    let stale = run(
        &state,
        &[
            "transcript",
            "--agent",
            "codex",
            "--reference",
            first["reference"].as_str().unwrap(),
            "--view",
            "conversation",
        ],
        &Value::Null,
    );
    assert!(!stale.status.success());
    assert_eq!(
        read(&state, &["snapshot"])["sessions"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn a_session_reporting_a_file_that_is_not_one_of_its_rollouts_stays_ambiguous() {
    let (home, paths) = codex_home();
    let state = home.path().join("state");
    hook(&state, "SessionStart", &paths[0], Some("startup"));
    for other in [
        paths[0].with_file_name("rollout-2026-12-07T18-17-41-01a00000-0000-7000-8000-0000000000ff_01a00000-0000-7000-8000-000000000002.jsonl"),
        paths[0].with_file_name("elsewhere.jsonl"),
    ] {
        hook(&state, "SessionStart", &other, Some("resume"));
        assert_eq!(read(&state, &["reported-history", "--session-id", THREAD])["status"], "ambiguous");
        // Ambiguity is permanent for the retained lifetime, as before.
        hook(&state, "SessionStart", &paths[0], Some("resume"));
        assert_eq!(read(&state, &["reported-history", "--session-id", THREAD])["status"], "ambiguous");
        fs::remove_dir_all(&state).unwrap();
        hook(&state, "SessionStart", &paths[0], Some("startup"));
    }
}
