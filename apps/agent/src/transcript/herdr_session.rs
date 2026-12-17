//! Exact Herdr-selected provider sessions; no path supplied by the caller.
use super::{codex_lineage::ReadMode, window::Window};
use super::{Error, Result, TranscriptAgent, TranscriptPage};
use std::path::{Path, PathBuf};

/// The directory the agent keeps its own sessions in: its configured home, else the default one.
pub(super) fn provider_root(agent: TranscriptAgent) -> Result<PathBuf> {
    let (variable, fallback, child) = match agent {
        TranscriptAgent::Claude => ("CLAUDE_CONFIG_DIR", ".claude", "projects"),
        TranscriptAgent::Codex => ("CODEX_HOME", ".codex", "sessions"),
        _ => return Err(Error::InvalidArgument),
    };
    let home = std::env::var_os(variable)
        .map(PathBuf::from)
        .or_else(|| dirs::home_dir().map(|path| path.join(fallback)))
        .ok_or(Error::InvalidArgument)?;
    Ok(home.join(child))
}

fn session_root(agent: TranscriptAgent, id: &str) -> Result<PathBuf> {
    let parsed = uuid::Uuid::parse_str(id).map_err(|_| Error::InvalidArgument)?;
    if parsed.to_string() != id {
        return Err(Error::InvalidArgument);
    }
    provider_root(agent)
}

pub fn read_herdr_conversation(
    agent: TranscriptAgent,
    id: &str,
    limit: u8,
) -> Result<TranscriptPage> {
    read_herdr_conversation_window(agent, id, limit, &Window::Tail)
}

pub fn read_herdr_conversation_window(
    agent: TranscriptAgent,
    id: &str,
    limit: u8,
    window: &Window,
) -> Result<TranscriptPage> {
    read_herdr_conversation_window_large(agent, id, limit, window, false)
}

pub fn read_herdr_conversation_window_large(
    agent: TranscriptAgent,
    id: &str,
    limit: u8,
    window: &Window,
    allow_large: bool,
) -> Result<TranscriptPage> {
    read_herdr_conversation_with_mode(agent, id, limit, window, allow_large.into())
}

pub(super) fn read_herdr_conversation_with_mode(
    agent: TranscriptAgent,
    id: &str,
    limit: u8,
    window: &Window,
    mode: ReadMode<'_>,
) -> Result<TranscriptPage> {
    let root = session_root(agent, id)?;
    if !(1..=100).contains(&limit) {
        return Err(Error::InvalidArgument);
    }
    match read_in_large(&root, agent, id, limit, window, mode) {
        // Not even the agent's session directory exists yet.
        Err(Error::Io(error)) if error.kind() == std::io::ErrorKind::NotFound => {
            Ok(TranscriptPage::empty_conversation(agent))
        }
        page => page,
    }
}

/// The file `read_herdr_conversation` would read, for cheap change checks only.
/// Content always comes from `read_herdr_conversation`, which re-validates the file.
pub(super) fn locate(agent: TranscriptAgent, id: &str) -> Result<PathBuf> {
    locate_in(&session_root(agent, id)?, agent, id)
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
pub(super) fn workflow_fingerprint(
    id: &str,
    path: &Path,
    work: Option<&[serde_json::Value]>,
) -> Result<u64> {
    use std::hash::{Hash, Hasher};
    use std::os::unix::fs::MetadataExt;
    let runs = work
        .into_iter()
        .flatten()
        .filter_map(|item| item["runId"].as_str())
        .filter(|run| super::work::valid_id(run) && run.starts_with("wf_"))
        .collect::<Vec<_>>();
    let has_agents = work.is_some_and(|items| items.iter().any(|item| item["kind"] == "agent"));
    if runs.is_empty() && !has_agents {
        return Ok(0);
    }
    fn stamp(hash: &mut impl Hasher, metadata: &std::fs::Metadata) {
        (
            metadata.dev(),
            metadata.ino(),
            metadata.len(),
            metadata.modified().ok(),
        )
            .hash(hash);
    }
    fn file(hash: &mut impl Hasher, dir: &crate::managed_directory::Directory, name: &str) {
        if let Ok(file) = dir.open_file(name, libc::O_RDONLY) {
            if let Ok(meta) = file.metadata() {
                if meta.is_file() && super::check_owner(&meta).is_ok() {
                    stamp(hash, &meta);
                }
            }
        }
    }
    let (_, root) = open_roots(
        &session_root(TranscriptAgent::Claude, id)?,
        TranscriptAgent::Claude,
    )?;
    let relative = path
        .strip_prefix(&root.path)
        .map_err(|_| Error::InvalidArgument)?;
    if relative.file_name().and_then(|name| name.to_str()) != Some(&format!("{id}.jsonl")) {
        return Err(Error::InvalidArgument);
    }
    let parent = root.child_or_self(relative.parent().ok_or(Error::InvalidArgument)?)?;
    let mut hash = std::collections::hash_map::DefaultHasher::new();
    stamp(&mut hash, &parent.file.metadata()?);
    if let Ok(session) = parent.child(id, false) {
        stamp(&mut hash, &session.file.metadata()?);
        if let Ok(dir) = session.child("workflows", false) {
            stamp(&mut hash, &dir.file.metadata()?);
            for run in &runs {
                file(&mut hash, &dir, &format!("{run}.json"));
            }
            dir.check()?;
        }
        if let Ok(subagents) = session.child("subagents", false) {
            stamp(&mut hash, &subagents.file.metadata()?);
            if has_agents {
                let mut names = super::anchored_listing::Listing::new(&subagents.file)?
                    .take(super::work::MAX_CHILDREN * 2)
                    .collect::<std::io::Result<Vec<_>>>()?
                    .into_iter()
                    .filter_map(|entry| entry.name.into_string().ok())
                    .filter(|name| {
                        name.starts_with("agent-")
                            && (name.ends_with(".jsonl") || name.ends_with(".meta.json"))
                    })
                    .collect::<Vec<_>>();
                names.sort();
                for name in names {
                    name.hash(&mut hash);
                    file(&mut hash, &subagents, &name);
                }
            }
            if let Ok(workflows) = subagents.child("workflows", false) {
                stamp(&mut hash, &workflows.file.metadata()?);
                for run in &runs {
                    if let Ok(dir) = workflows.child(run, false) {
                        stamp(&mut hash, &dir.file.metadata()?);
                        file(&mut hash, &dir, "journal.jsonl");
                        dir.check()?;
                    }
                }
                workflows.check()?;
            }
            subagents.check()?;
        }
        session.check()?;
    }
    parent.check()?;
    root.check()?;
    Ok(hash.finish())
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
pub(super) fn workflow_fingerprint(
    _: &str,
    _: &Path,
    _: Option<&[serde_json::Value]>,
) -> Result<u64> {
    Ok(0)
}

#[cfg(all(test, not(any(target_os = "linux", target_os = "macos"))))]
fn read_in(_: &Path, _: TranscriptAgent, _: &str, _: u8, _: &Window) -> Result<TranscriptPage> {
    Err(Error::InvalidArgument)
}
#[cfg(not(any(target_os = "linux", target_os = "macos")))]
fn read_in_large(
    _: &Path,
    _: TranscriptAgent,
    _: &str,
    _: u8,
    _: &Window,
    _: ReadMode<'_>,
) -> Result<TranscriptPage> {
    Err(Error::InvalidArgument)
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
fn locate_in(_: &Path, _: TranscriptAgent, _: &str) -> Result<PathBuf> {
    Err(Error::InvalidArgument)
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn locate_in(root: &Path, agent: TranscriptAgent, id: &str) -> Result<PathBuf> {
    find(&open_roots(root, agent)?.1, agent, id)
}

/// The provider home (Codex only) and the anchored directory holding the sessions.
#[cfg(any(target_os = "linux", target_os = "macos"))]
fn open_roots(
    root: &Path,
    agent: TranscriptAgent,
) -> Result<(
    Option<crate::managed_directory::Directory>,
    crate::managed_directory::Directory,
)> {
    use crate::managed_directory::Directory;
    let home = if matches!(agent, TranscriptAgent::Codex) {
        if root.file_name().is_none_or(|name| name != "sessions") {
            return Err(Error::InvalidArgument);
        }
        Some(Directory::profile(
            root.parent().ok_or(Error::InvalidArgument)?,
        )?)
    } else {
        None
    };
    let root = if let Some(home) = &home {
        home.child("sessions", false)?
    } else {
        Directory::profile(root)?
    };
    Ok((home, root))
}

#[cfg(all(test, any(target_os = "linux", target_os = "macos")))]
fn read_in(
    root: &Path,
    agent: TranscriptAgent,
    id: &str,
    limit: u8,
    window: &Window,
) -> Result<TranscriptPage> {
    read_in_large(root, agent, id, limit, window, ReadMode::Standard)
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn read_in_large(
    root: &Path,
    agent: TranscriptAgent,
    id: &str,
    limit: u8,
    window: &Window,
    mode: ReadMode<'_>,
) -> Result<TranscriptPage> {
    let (home, root) = open_roots(root, agent)?;
    let Some(path) = find_if_written(&root, agent, id)? else {
        // A session Herdr reported whose first message is not written yet.
        return Ok(TranscriptPage::empty_conversation(agent));
    };
    let relative = path
        .strip_prefix(&root.path)
        .map_err(|_| Error::InvalidArgument)?;
    let parent = root.child_or_self(relative.parent().ok_or(Error::InvalidArgument)?)?;
    let leaf = relative
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or(Error::InvalidArgument)?;
    let original = parent.open_file(leaf, libc::O_RDONLY)?;
    let metadata = original.metadata()?;
    if !metadata.is_file() {
        return Err(Error::InvalidArgument);
    }
    super::check_owner(&metadata)?;
    let source = super::SourceSnapshot::capture(&original)?;
    let mut page = match agent {
        TranscriptAgent::Claude => {
            // The same switch and cap as the ordinary read, so a session that opens there opens here.
            if source.len() > lazysh_common::record_checkpoint::MAX_SNAPSHOT {
                super::claude_large::read(
                    || Ok(parent.open_file(leaf, libc::O_RDONLY)?),
                    limit,
                    false,
                    window,
                    Some(id),
                )?
            } else {
                let bytes = super::anchored_capture(&parent, leaf)?;
                super::conversation::project_claude_bounded(
                    bytes,
                    limit,
                    false,
                    4 * 1024 * 1024,
                    super::conversation::MAX_RECORDS,
                    Some(id),
                    window,
                )?
            }
        }
        TranscriptAgent::Codex => {
            let page = super::codex_conversation::anchored(
                home.as_ref().ok_or(Error::InvalidArgument)?,
                &path,
                limit,
                &source,
                window,
                mode,
            )?;
            if page.branch_id.as_deref() != Some(id) {
                return Err(Error::InvalidEvent);
            }
            page
        }
        _ => return Err(Error::InvalidArgument),
    };
    if matches!(agent, TranscriptAgent::Claude) {
        if let Ok(session) = parent.child(id, false) {
            super::work::attach_children_anchored(&mut page, &session)?;
            session.check()?;
        }
    }
    let verify = || -> Result<()> {
        source.same_file(&parent.open_file(leaf, libc::O_RDONLY)?)?;
        parent.check()?;
        root.check()?;
        if let Some(home) = &home {
            home.check()?;
        }
        Ok(())
    };
    verify()?;
    if find(&root, agent, id)? != path {
        return Err(Error::InvalidEvent);
    }
    verify()?;
    Ok(page)
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn find(
    root: &crate::managed_directory::Directory,
    agent: TranscriptAgent,
    id: &str,
) -> Result<PathBuf> {
    find_if_written(root, agent, id)?.ok_or(Error::InvalidArgument)
}

/// The session file, or none while the agent has not written one yet.
#[cfg(any(target_os = "linux", target_os = "macos"))]
fn find_if_written(
    root: &crate::managed_directory::Directory,
    agent: TranscriptAgent,
    id: &str,
) -> Result<Option<PathBuf>> {
    use std::os::unix::fs::MetadataExt;
    let max_depth = if matches!(agent, TranscriptAgent::Claude) {
        1
    } else {
        3
    };
    let mut pending = vec![(PathBuf::new(), 0)];
    let mut examined = 0usize;
    let mut found = None;
    while let Some((relative, depth)) = pending.pop() {
        let directory = root.child_or_self(&relative)?;
        let before = directory.file.metadata()?;
        for entry in super::anchored_listing::Listing::new(&directory.file)? {
            examined += 1;
            if examined > 10_000 {
                return Err(Error::InvalidArgument);
            }
            let entry = entry?;
            let Some(name) = entry.name.to_str() else {
                continue;
            };
            let claude = matches!(agent, TranscriptAgent::Claude);
            let matches = if claude {
                name == format!("{id}.jsonl")
            } else {
                // A rewind in the Codex TUI continues the thread in a new `-<thread>_<segment>.jsonl` file.
                name.starts_with("rollout-")
                    && (name.ends_with(&format!("-{id}.jsonl"))
                        || name.ends_with(".jsonl") && name.contains(&format!("-{id}_")))
            };
            if matches {
                if !entry.is_file {
                    return Err(Error::InvalidEvent);
                }
                let path = directory.path.join(name);
                // The newest rollout of a thread is the conversation the TUI shows: the older ones are what it left.
                match found.take() {
                    None => found = Some(path),
                    // Paths sort by date folder and then by the start time in the name.
                    Some(older) if !claude => found = Some(older.max(path)),
                    Some(_) => return Err(Error::InvalidEvent),
                }
            } else if entry.is_dir && depth < max_depth {
                pending.push((relative.join(name), depth + 1));
            }
        }
        directory.check()?;
        let after = directory.file.metadata()?;
        if (
            before.mtime(),
            before.mtime_nsec(),
            before.ctime(),
            before.ctime_nsec(),
        ) != (
            after.mtime(),
            after.mtime_nsec(),
            after.ctime(),
            after.ctime_nsec(),
        ) {
            return Err(Error::InvalidEvent);
        }
    }
    Ok(found)
}

#[cfg(all(test, any(target_os = "linux", target_os = "macos")))]
mod tests {
    use super::*;
    use serde_json::json;
    use std::fs;

    const ID: &str = "11111111-1111-4111-8111-111111111111";
    const OTHER: &str = "22222222-2222-4222-8222-222222222222";

    fn claude_fixture(id: &str) -> (tempfile::TempDir, PathBuf, PathBuf) {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap().join("projects");
        let project = root.join("one");
        fs::create_dir_all(&project).unwrap();
        let file = project.join(format!("{id}.jsonl"));
        (temp, root, file)
    }

    fn codex_roots() -> (PathBuf, PathBuf, PathBuf, tempfile::TempDir, &'static Path) {
        let temp = tempfile::tempdir().unwrap();
        (
            temp.path().canonicalize().unwrap().join("codex"),
            temp.path().canonicalize().unwrap().join("alternate"),
            temp.path().canonicalize().unwrap().join("retired"),
            temp,
            Path::new("sessions/2026/11/10"),
        )
    }

    fn read_during_swap(
        home: &Path,
        alternate: &Path,
        retired: &Path,
        authority: &crate::managed_directory::Directory,
        selected: &Path,
        expected: &super::super::SourceSnapshot,
    ) -> Result<TranscriptPage> {
        fs::rename(home, retired).unwrap();
        fs::rename(alternate, home).unwrap();
        let result = super::super::anchored_codex(authority, selected, 50, expected, &Window::Tail);
        fs::rename(home, alternate).unwrap();
        fs::rename(retired, home).unwrap();
        result
    }

    #[test]
    fn claude_session_attaches_only_owned_unambiguous_children() {
        let (temp, root, file) = claude_fixture(ID);
        let user = json!({"type":"user","uuid":"m0","sessionId":ID,"message":{"content":"go"}});
        let agent = json!({"type":"assistant","uuid":"m1","parentUuid":"m0","sessionId":ID,"message":{"content":[{"type":"tool_use","id":"parent","name":"Agent","input":{"description":"delegate"}}]}});
        fs::write(&file, format!("{user}\n{agent}\n")).unwrap();
        let folder = file.with_extension("").join("subagents");
        fs::create_dir_all(&folder).unwrap();
        let child = json!({"type":"assistant","uuid":"c1","parentUuid":"c0","message":{"content":[{"type":"tool_use","id":"child-workflow","name":"Workflow","input":{"name":"child review"}}]}});
        let child_user = json!({"type":"user","uuid":"c0","message":{"content":"go"}});
        let content = format!("{child_user}\n{child}\n");
        fs::write(folder.join("agent-child.jsonl"), &content).unwrap();
        fs::write(
            folder.join("agent-child.meta.json"),
            json!({"toolUseId":"parent"}).to_string(),
        )
        .unwrap();
        let page = read_in(&root, TranscriptAgent::Claude, ID, 50, &Window::Tail).unwrap();
        let work = page.work.unwrap();
        assert!(work.iter().any(|item| item["title"] == "child review"));
        assert!(work.iter().all(|item| item.get("childPath").is_none()));
        let child_visible = || {
            read_in(&root, TranscriptAgent::Claude, ID, 50, &Window::Tail)
                .unwrap()
                .work
                .unwrap()
                .iter()
                .any(|item| item["title"] == "child review")
        };
        fs::write(folder.join("agent-duplicate.jsonl"), &content).unwrap();
        fs::write(
            folder.join("agent-duplicate.meta.json"),
            json!({"toolUseId":"parent"}).to_string(),
        )
        .unwrap();
        assert!(!child_visible());
        fs::remove_file(folder.join("agent-duplicate.jsonl")).unwrap();
        fs::remove_file(folder.join("agent-duplicate.meta.json")).unwrap();
        fs::remove_file(folder.join("agent-child.jsonl")).unwrap();
        let outside = temp.path().join("outside.jsonl");
        fs::write(&outside, &content).unwrap();
        std::os::unix::fs::symlink(outside, folder.join("agent-child.jsonl")).unwrap();
        assert!(!child_visible());
        std::fs::remove_file(folder.join("agent-child.jsonl")).unwrap();
        fs::write(folder.join("agent-child.jsonl"), &content).unwrap();
        let session_path = file.with_extension("");
        let retained = crate::managed_directory::Directory::profile(&session_path).unwrap();
        let mut page = read_in(&root, TranscriptAgent::Claude, ID, 50, &Window::Tail).unwrap();
        let before = page.work.clone();
        fs::rename(&session_path, temp.path().join("retired")).unwrap();
        let replacement = temp.path().join("replacement");
        fs::create_dir(&replacement).unwrap();
        std::os::unix::fs::symlink(replacement, &session_path).unwrap();
        assert!(super::super::work::attach_children_anchored(&mut page, &retained).is_err());
        assert_eq!(page.work, before);
    }

    #[test]
    fn claude_session_reads_workflow_progress_without_following_links() {
        let (temp, root, file) = claude_fixture(ID);
        let initial = json!({"type":"user","uuid":"m0","sessionId":ID,"message":{"content":"go"}});
        let call = json!({"type":"assistant","uuid":"m1","parentUuid":"m0","sessionId":ID,"message":{"content":[{"type":"tool_use","id":"w1","name":"Workflow","input":{"name":"review"}}]}});
        let result = json!({"type":"user","uuid":"m2","parentUuid":"m1","sessionId":ID,"message":{"content":[{"type":"tool_result","tool_use_id":"w1","content":"Transcript dir: /x/workflows/wf_owned"}]}});
        fs::write(&file, format!("{initial}\n{call}\n{result}\n")).unwrap();
        let journal = file.with_extension("").join("subagents/workflows/wf_owned");
        fs::create_dir_all(&journal).unwrap();
        fs::write(
            journal.join("journal.jsonl"),
            "{\"type\":\"started\",\"agentId\":\"worker\",\"label\":\"reviewer\"}\n",
        )
        .unwrap();
        fs::write(journal.join("agent-worker.jsonl"), "private child").unwrap();
        let page = read_in(&root, TranscriptAgent::Claude, ID, 50, &Window::Tail).unwrap();
        let work = page.work.unwrap();
        assert_eq!(work[0]["workflow"]["agents"][0]["label"], "reviewer");
        assert!(work[0]["workflow"]["agents"][0].get("childPath").is_none());
        fs::remove_dir_all(&journal).unwrap();
        let outside = temp.path().join("outside");
        fs::create_dir(&outside).unwrap();
        fs::write(
            outside.join("journal.jsonl"),
            "{\"type\":\"started\",\"agentId\":\"worker\",\"label\":\"outside\"}\n",
        )
        .unwrap();
        std::os::unix::fs::symlink(&outside, &journal).unwrap();
        let page = read_in(&root, TranscriptAgent::Claude, ID, 50, &Window::Tail).unwrap();
        assert!(page.work.unwrap()[0].get("workflow").is_none());
    }

    #[test]
    fn claude_requires_unique_exact_metadata_and_preserves_partial_tail() {
        let (_temp, root, file) = claude_fixture(ID);
        let record =
            json!({"type":"user","uuid":"first","sessionId":ID,"message":{"content":"hello"}});
        fs::write(&file, format!("{record}\n{{")).unwrap();
        let page = read_in(&root, TranscriptAgent::Claude, ID, 50, &Window::Tail).unwrap();
        assert_eq!(page.view, "active_branch");
        assert_eq!(page.messages[0]["blocks"][0]["text"], "hello");
        // A session with no file yet is an empty conversation, never another session's messages.
        let unwritten = read_in(&root, TranscriptAgent::Claude, OTHER, 50, &Window::Tail).unwrap();
        assert!(unwritten.messages.is_empty());
        let mut conflicting = record.clone();
        conflicting["sessionId"] = json!(OTHER);
        fs::write(&file, format!("{conflicting}\n")).unwrap();
        assert!(read_in(&root, TranscriptAgent::Claude, ID, 50, &Window::Tail).is_err());
        fs::write(&file, format!("{record}\n")).unwrap();
        let duplicate = root.join("two");
        fs::create_dir(&duplicate).unwrap();
        fs::write(duplicate.join(format!("{ID}.jsonl")), format!("{record}\n")).unwrap();
        assert!(read_in(&root, TranscriptAgent::Claude, ID, 50, &Window::Tail).is_err());
    }

    #[test]
    fn claude_selected_session_pages_large_conversation_without_losing_its_identity() {
        use std::io::Write;
        let (_temp, root, file) = claude_fixture(ID);
        let mut output = fs::File::create(&file).unwrap();
        let text = "x".repeat(224 * 1024);
        for number in 0..300 {
            let id = format!("message-{number}");
            let parent = (number > 0).then(|| format!("message-{}", number - 1));
            let record = json!({"type":"assistant","uuid":id,"parentUuid":parent,"sessionId":ID,"message":{"content":text}});
            writeln!(output, "{record}").unwrap();
        }
        assert!(output.metadata().unwrap().len() > 64 * 1024 * 1024);
        let tail = read_in(&root, TranscriptAgent::Claude, ID, 1, &Window::Tail).unwrap();
        assert_eq!(tail.messages[0]["id"], "message-299");
        assert!(tail.truncated);
        let earlier = read_in(
            &root,
            TranscriptAgent::Claude,
            ID,
            1,
            &Window::Before("message-299".into()),
        )
        .unwrap();
        assert_eq!(earlier.messages[0]["id"], "message-298");
        assert!(earlier.has_newer);
    }

    #[test]
    fn codex_checks_session_metadata_and_refuses_symlink_candidates() {
        let temp = tempfile::tempdir().unwrap();
        let home = temp.path().canonicalize().unwrap().join("codex");
        let root = home.join("sessions");
        let date = root.join("2026/11/10");
        fs::create_dir_all(&date).unwrap();
        let file = date.join(format!("rollout-2026-11-10T00-00-00-{ID}.jsonl"));
        let meta = |id| json!({"type":"session_meta","payload":{"id":id,"history_mode":"legacy"}});
        let event = json!({"type":"event_msg","payload":{"type":"user_message","message":"hello"}});
        fs::write(&file, format!("{}\n{event}\n", meta(ID))).unwrap();
        let page = read_in(&root, TranscriptAgent::Codex, ID, 50, &Window::Tail).unwrap();
        assert_eq!(page.branch_id.as_deref(), Some(ID));
        fs::write(&file, format!("{}\n{event}\n", meta(OTHER))).unwrap();
        assert!(read_in(&root, TranscriptAgent::Codex, ID, 50, &Window::Tail).is_err());
        fs::remove_file(&file).unwrap();
        std::os::unix::fs::symlink(temp.path().canonicalize().unwrap().join("outside"), &file)
            .unwrap();
        assert!(read_in(&root, TranscriptAgent::Codex, ID, 50, &Window::Tail).is_err());
    }

    #[test]
    fn selected_claude_session_with_more_than_20000_records_still_opens() {
        // The owner's long session failed with `InvalidArgument` once it passed 20,000 records, whatever their size.
        for (padding, over_snapshot) in [(0, false), (700, true)] {
            let (_temp, root, file) = claude_fixture(ID);
            let filler = "x".repeat(padding);
            let mut input = String::new();
            for index in 0..25_000 {
                let parent = (index > 0).then(|| format!("r{}", index - 1));
                let record = json!({"type":"system","uuid":format!("r{index}"),"parentUuid":parent,"sessionId":ID,"content":filler});
                input.push_str(&format!("{record}\n"));
            }
            let last = json!({"type":"user","uuid":"last","parentUuid":"r24999","sessionId":ID,"message":{"content":"hello"}});
            input.push_str(&format!("{last}\n"));
            fs::write(&file, &input).unwrap();
            assert_eq!(
                input.len() as u64 > lazysh_common::record_checkpoint::MAX_SNAPSHOT,
                over_snapshot
            );
            let page = read_in(&root, TranscriptAgent::Claude, ID, 50, &Window::Tail).unwrap();
            assert_eq!(page.messages.last().unwrap()["blocks"][0]["text"], "hello");
        }
    }

    #[test]
    fn selected_sessions_handle_large_unrelated_records_without_changing_default_limits() {
        let temp = tempfile::tempdir().unwrap();
        let claude = temp.path().canonicalize().unwrap().join("projects");
        let project = claude.join("one");
        fs::create_dir_all(&project).unwrap();
        let path = project.join(format!("{ID}.jsonl"));
        let large =
            json!({"type":"api-request-shape","payload":"x".repeat(300_000),"sessionId":ID});
        let mut input = format!("{large}\n");
        for index in 0..10_001 {
            input.push_str(&format!(
                "{{\"type\":\"system\",\"uuid\":\"{index}\",\"sessionId\":\"{ID}\"}}\n"
            ));
        }
        input.push_str(&format!(
            "{}\n",
            json!({"type":"user","uuid":"last","sessionId":ID,"message":{"content":"hello"}})
        ));
        fs::write(&path, input).unwrap();
        // A record may be as long as the snapshot, in the ordinary read as in the selected one.
        assert_eq!(
            super::super::conversation(&path, TranscriptAgent::Claude, 50)
                .unwrap()
                .messages[0]["blocks"][0]["text"],
            "hello"
        );
        assert_eq!(
            read_in(&claude, TranscriptAgent::Claude, ID, 50, &Window::Tail)
                .unwrap()
                .messages[0]["blocks"][0]["text"],
            "hello"
        );
        let oversized =
            json!({"type":"api-request-shape","payload":"x".repeat(4*1024*1024),"sessionId":ID});
        fs::write(&path, format!("{oversized}\n")).unwrap();
        assert!(read_in(&claude, TranscriptAgent::Claude, ID, 50, &Window::Tail).is_err());
        assert!(super::super::snapshot::read_bytes_bounded(
            &mut std::io::empty(),
            64 * 1024 * 1024 + 1,
            64 * 1024 * 1024
        )
        .is_err());
        let codex = temp.path().canonicalize().unwrap().join("codex/sessions");
        let date = codex.join("2026/11/10");
        fs::create_dir_all(&date).unwrap();
        let rollout = date.join(format!("rollout-2026-11-10T00-00-00-{ID}.jsonl"));
        let meta = json!({"type":"session_meta","payload":{"id":ID,"history_mode":"legacy"}});
        let ignored = json!({"type":"response_item","payload":{"type":"message","content":"x".repeat(300_000)}});
        let event = json!({"type":"event_msg","payload":{"type":"user_message","message":"hello"}});
        fs::write(&rollout, format!("{meta}\n{ignored}\n{event}\n")).unwrap();
        // Codex writes whole commands and compactions as one line, so its reader takes a record of any length (the Claude reader above still bounds it).
        assert_eq!(
            super::super::conversation(&rollout, TranscriptAgent::Codex, 50)
                .unwrap()
                .messages[0]["blocks"][0]["text"],
            "hello"
        );
        assert_eq!(
            read_in(&codex, TranscriptAgent::Codex, ID, 50, &Window::Tail)
                .unwrap()
                .messages[0]["blocks"][0]["text"],
            "hello"
        );
    }

    #[test]
    fn compacted_structural_records_keep_recorded_branch_identical() {
        let id = "5f0c1d2e-0000-4000-8000-000000000001";
        let (_temp, root, file) = claude_fixture(id);
        let fixture = include_str!("../../tests/fixtures/interaction-cards/claude.jsonl");
        let mut prefix = String::new();
        for line in fixture.lines() {
            prefix.push_str(line);
            prefix.push('\n');
            fs::write(&file, &prefix).unwrap();
            let ordinary = super::super::conversation(&file, TranscriptAgent::Claude, 50).unwrap();
            let selected = read_in(&root, TranscriptAgent::Claude, id, 50, &Window::Tail).unwrap();
            assert_eq!(
                serde_json::to_value(ordinary).unwrap(),
                serde_json::to_value(selected).unwrap()
            );
        }
    }

    #[test]
    fn a_rewound_codex_thread_reads_its_newest_rollout() {
        // Recorded from Codex 0.174.0: the first file, and the files its TUI started when the conversation was rewound.
        let (_, _, _, temp, _) = codex_roots();
        let sessions = temp.path().canonicalize().unwrap().join("codex/sessions");
        let date = sessions.join("2026/12/07");
        fs::create_dir_all(&date).unwrap();
        let thread = "01a00000-0000-7000-8000-000000000001";
        let folder = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures/codex-rewind/sessions/2026/12/07");
        let mut names: Vec<_> = fs::read_dir(folder.clone())
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        names.sort();
        let read =
            || read_in(&sessions, TranscriptAgent::Codex, thread, 50, &Window::Tail).unwrap();
        let last =
            |page: &TranscriptPage| page.messages.last().unwrap()["blocks"][0]["text"].clone();
        for (name, expected) in names.iter().zip(["CHARLIE", "CHARLIE2", "CHARLIE3"]) {
            fs::copy(folder.join(name), date.join(name)).unwrap();
            assert_eq!(last(&read()), expected);
        }
    }

    #[test]
    fn codex_rejects_transient_provider_home_replacement() {
        use crate::managed_directory::Directory;
        let (home, alternate, retired, _temp, relative) = codex_roots();
        let leaf = format!("rollout-2026-11-10T00-00-00-{ID}.jsonl");
        let meta = json!({"type":"session_meta","payload":{"id":ID,"history_mode":"legacy"}});
        for (base, message) in [(&home, "original"), (&alternate, "replacement")] {
            let date = base.join(relative);
            fs::create_dir_all(&date).unwrap();
            let event =
                json!({"type":"event_msg","payload":{"type":"user_message","message":message}});
            fs::write(date.join(&leaf), format!("{meta}\n{event}\n")).unwrap();
        }
        let home_authority = Directory::profile(&home).unwrap();
        let root = home_authority.child("sessions", false).unwrap();
        let parent = root.child_or_self(Path::new("2026/11/10")).unwrap();
        let original = parent.open_file(&leaf, libc::O_RDONLY).unwrap();
        let expected = super::super::SourceSnapshot::capture(&original).unwrap();
        let selected = home.join(relative).join(&leaf);
        let result = read_during_swap(
            &home,
            &alternate,
            &retired,
            &home_authority,
            &selected,
            &expected,
        );
        expected
            .same_file(&parent.open_file(&leaf, libc::O_RDONLY).unwrap())
            .unwrap();
        root.check().unwrap();
        if let Ok(page) = result {
            assert_eq!(page.messages[0]["blocks"][0]["text"], "original");
        }
    }

    #[test]
    fn codex_hard_linked_child_cannot_switch_fork_ancestor() {
        use crate::managed_directory::Directory;
        let (home, alternate, retired, _temp, relative) = codex_roots();
        let parent_leaf = format!("rollout-parent-{ID}.jsonl");
        let child_leaf = format!("rollout-child-{OTHER}.jsonl");
        let mut length = 0;
        for (base, text) in [(&home, "original"), (&alternate, "replaced")] {
            let date = base.join(relative);
            fs::create_dir_all(&date).unwrap();
            let meta = json!({"ordinal":0,"type":"session_meta","payload":{"id":ID,"history_mode":"paginated"}});
            let turn = json!({"ordinal":1,"type":"event_msg","payload":{"type":"task_started","turn_id":"parent"}});
            let event = json!({"ordinal":2,"type":"event_msg","payload":{"type":"item_completed","thread_id":ID,"turn_id":"parent","item":{"type":"UserMessage","id":"item","content":[{"type":"text","text":text}]},"completed_at_ms":1}});
            let bytes = format!("{meta}\n{turn}\n{event}\n");
            if length == 0 {
                length = bytes.len();
            } else {
                assert_eq!(length, bytes.len());
            }
            fs::write(date.join(&parent_leaf), bytes).unwrap();
        }
        let child = json!({"ordinal":3,"type":"session_meta","payload":{"id":OTHER,"history_mode":"paginated","history_base":{"thread_id":ID,"end_ordinal_exclusive":3,"end_byte_offset":length}}});
        let selected = home.join(relative).join(&child_leaf);
        fs::write(&selected, format!("{child}\n")).unwrap();
        fs::hard_link(&selected, alternate.join(relative).join(&child_leaf)).unwrap();
        let home_authority = Directory::profile(&home).unwrap();
        let root = home_authority.child("sessions", false).unwrap();
        let parent = root.child_or_self(Path::new("2026/11/10")).unwrap();
        let expected = super::super::SourceSnapshot::capture(
            &parent.open_file(&child_leaf, libc::O_RDONLY).unwrap(),
        )
        .unwrap();
        let before =
            super::super::anchored_codex(&home_authority, &selected, 50, &expected, &Window::Tail)
                .unwrap();
        assert_eq!(before.messages[0]["blocks"][0]["text"], "original");
        let result = read_during_swap(
            &home,
            &alternate,
            &retired,
            &home_authority,
            &selected,
            &expected,
        );
        if let Ok(page) = result {
            assert_eq!(page.messages[0]["blocks"][0]["text"], "original");
        }
    }

    #[test]
    fn incomplete_discovery_never_selects_a_candidate() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap().join("projects");
        fs::create_dir(&root).unwrap();
        let record =
            json!({"type":"user","uuid":"first","sessionId":ID,"message":{"content":"hello"}});
        fs::write(root.join(format!("{ID}.jsonl")), format!("{record}\n")).unwrap();
        for index in 0..10_000 {
            fs::write(root.join(format!("unrelated-{index}")), b"").unwrap();
        }
        assert!(read_in(&root, TranscriptAgent::Claude, ID, 50, &Window::Tail).is_err());
    }
}
