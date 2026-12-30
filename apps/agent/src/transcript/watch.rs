//! `transcript-watch`: one long-lived stream of upserts for a Claude Code, Codex or OpenCode conversation.
//!
//! The watcher never tails the file itself. A change of the file's identity, length or
//! modification time re-projects the conversation with the same bounded readers the paged
//! `transcript` and `herdr-conversation` commands use, then sends only what differs from the last
//! window. Claude sessions with work also check bounded child and workflow metadata. Frames are one JSON
//! object per line; the contract is in `docs/companion.md`.
use super::{
    codex_lineage::ReadMode, herdr_session, page_stream::Scan, Error, Result, TranscriptAgent,
    TranscriptPage,
};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs::File,
    io::Write,
    path::{Path, PathBuf},
    sync::mpsc::{Receiver, RecvTimeoutError},
    time::{Duration, Instant, SystemTime},
};

/// Frame vocabulary version. Later versions only add frame types and fields; a client ignores
/// frame types it does not know.
pub const PROTOCOL: u8 = 1;
const HEARTBEAT: Duration = Duration::from_secs(5);
/// A page is at most 512 KiB, so a snapshot frame always fits.
const MAX_FRAME: usize = 1024 * 1024;
/// Consecutive failed checks before the stream ends, about 5 s when checks are cheap.
const MAX_FAILURES: u32 = 20;

pub enum Source {
    /// A transcript file chosen by the caller, as `transcript --view conversation` reads it.
    Path(PathBuf),
    /// A provider session id resolved inside the agent's own data root, as `herdr-conversation`.
    Session(String),
    /// One session of an OpenCode database, as `transcript --view conversation --session-id` reads it.
    Database { path: PathBuf, session: String },
}

pub struct Options {
    pub agent: TranscriptAgent,
    pub path: Option<PathBuf>,
    pub session_id: Option<String>,
    /// The OpenCode session to read from `path`, which then names the database.
    pub database_session: Option<String>,
    pub limit: u8,
    pub interval: Duration,
    /// Previews of the user's attached images, as `transcript --view conversation --inline-images`.
    pub inline_images: bool,
    pub allow_large_history: bool,
}

struct Entry {
    id: String,
    rev: u64,
    message: Value,
}

#[derive(Clone, Copy, PartialEq)]
struct Fingerprint {
    len: u64,
    modified: Option<SystemTime>,
    identity: Option<(u64, u64)>,
    /// A write-ahead log holds a database's newest rows until a checkpoint moves them into the file.
    wal: Option<(u64, Option<SystemTime>)>,
    sidecar: u64,
}

impl Fingerprint {
    fn of(file: &File) -> Result<Self> {
        let metadata = file.metadata()?;
        #[cfg(unix)]
        let identity = {
            use std::os::unix::fs::MetadataExt;
            Some((metadata.dev(), metadata.ino()))
        };
        #[cfg(not(unix))]
        let identity = None;
        Ok(Self {
            len: metadata.len(),
            modified: metadata.modified().ok(),
            identity,
            wal: None,
            sidecar: 0,
        })
    }

    fn of_database(path: &Path) -> Result<Self> {
        let mut seen = Self::of(&super::open_transcript(path)?)?;
        let mut wal = path.as_os_str().to_owned();
        wal.push("-wal");
        seen.wal = std::fs::metadata(wal)
            .ok()
            .map(|wal| (wal.len(), wal.modified().ok()));
        Ok(seen)
    }
}

pub struct Watcher {
    agent: TranscriptAgent,
    source: Source,
    limit: u8,
    inline_images: bool,
    allow_large_history: bool,
    generation: u64,
    sequence: u64,
    entries: Vec<Entry>,
    activity: Option<&'static str>,
    queued: Vec<Value>,
    work: Option<Vec<Value>>,
    session: Option<Value>,
    truncated: bool,
    seen: Option<Fingerprint>,
    located: Option<PathBuf>,
    /// Check cost pending the next cooldown, consumed when the wait is scheduled.
    cost: Duration,
    /// Codex's running turn items, ahead of their rollout records.
    #[cfg(unix)]
    live: super::codex_live::Live,
}

fn upsert(entry: &Entry) -> Value {
    json!({"id":entry.id,"rev":entry.rev,"message":entry.message})
}

/// How many entries left the head of the window when `incoming` is the old window shifted by that
/// many plus new entries at the tail. `None` when the order changed in any other way.
fn evicted(old: &[Entry], incoming: &[(String, Value)]) -> Option<usize> {
    (0..=old.len()).find(|&dropped| {
        let kept = &old[dropped..];
        (!kept.is_empty() || old.is_empty())
            && incoming.len() >= kept.len()
            && kept
                .iter()
                .zip(incoming)
                .all(|(old, (id, _))| old.id == *id)
            && incoming[kept.len()..]
                .iter()
                .all(|(id, _)| old.iter().all(|old| old.id != *id))
    })
}

impl Watcher {
    pub fn new(agent: TranscriptAgent, source: Source, limit: u8) -> Result<Self> {
        let database = matches!(source, Source::Database { .. });
        if !match agent {
            TranscriptAgent::Claude | TranscriptAgent::Codex => !database,
            TranscriptAgent::Opencode => database,
            _ => false,
        } || !(1..=100).contains(&limit)
        {
            return Err(Error::InvalidArgument);
        }
        Ok(Self {
            agent,
            source,
            limit,
            inline_images: false,
            allow_large_history: false,
            generation: 0,
            sequence: 0,
            entries: Vec::new(),
            activity: None,
            queued: Vec::new(),
            work: None,
            session: None,
            truncated: false,
            seen: None,
            located: None,
            cost: Duration::ZERO,
            #[cfg(unix)]
            live: Default::default(),
        })
    }

    /// Previews need a transcript file the caller named; a provider session id is resolved without them.
    pub fn with_images(mut self, inline_images: bool) -> Result<Self> {
        if inline_images && !matches!(self.source, Source::Path(_)) {
            return Err(Error::InvalidArgument);
        }
        self.inline_images = inline_images;
        Ok(self)
    }

    pub fn with_large_history(mut self, allow: bool) -> Result<Self> {
        if allow && !matches!(self.agent, TranscriptAgent::Codex) {
            return Err(Error::InvalidArgument);
        }
        self.allow_large_history = allow;
        Ok(self)
    }

    fn fingerprint(&mut self) -> Result<Fingerprint> {
        let path = match (&self.source, &self.located) {
            (Source::Database { path, .. }, _) => return Fingerprint::of_database(path),
            (Source::Path(path), _) | (Source::Session(_), Some(path)) => path.clone(),
            (Source::Session(id), None) => {
                let path = herdr_session::locate(self.agent, id)?;
                self.located = Some(path.clone());
                path
            }
        };
        let result = super::open_transcript(&path).and_then(|file| {
            let mut fingerprint = Fingerprint::of(&file)?;
            if matches!(self.agent, TranscriptAgent::Claude)
                && matches!(self.source, Source::Path(_))
            {
                fingerprint.sidecar = super::work::sidecar_fingerprint(&path, self.work.as_deref());
            } else if let (TranscriptAgent::Claude, Source::Session(id)) =
                (self.agent, &self.source)
            {
                fingerprint.sidecar =
                    herdr_session::workflow_fingerprint(id, &path, self.work.as_deref())?;
            }
            #[cfg(unix)]
            if matches!(self.agent, TranscriptAgent::Codex) {
                let running = matches!(self.activity, Some("working" | "waiting"));
                fingerprint.sidecar = self.live.follow(&path, running);
            }
            Ok(fingerprint)
        });
        if result.is_err() {
            // The session file may have been replaced: resolve it again on the next check.
            self.located = None;
        }
        result
    }

    #[cfg(test)]
    fn project(&self) -> Result<TranscriptPage> {
        self.project_mode(ReadMode::Large)
    }

    fn project_mode(&self, mode: ReadMode<'_>) -> Result<TranscriptPage> {
        if self.allow_large_history {
            return match &self.source {
                Source::Path(path) => super::codex_conversation::conversation_with_mode(
                    path,
                    self.limit,
                    self.inline_images,
                    &super::window::Window::Tail,
                    mode,
                ),
                Source::Session(id) => herdr_session::read_herdr_conversation_with_mode(
                    self.agent,
                    id,
                    self.limit,
                    &super::window::Window::Tail,
                    mode,
                ),
                Source::Database { .. } => Err(Error::InvalidArgument),
            };
        }
        match &self.source {
            Source::Path(path)
                if self.inline_images && matches!(self.agent, TranscriptAgent::Codex) =>
            {
                super::codex_conversation_images(path, self.limit)
            }
            Source::Path(path) if self.inline_images => {
                super::claude_conversation_images(path, self.limit)
            }
            Source::Path(path) => super::conversation(path, self.agent, self.limit),
            Source::Database { path, session } => {
                super::opencode_conversation(path, session, self.limit)
            }
            Source::Session(id) => {
                herdr_session::read_herdr_conversation(self.agent, id, self.limit)
            }
        }
    }

    /// Frames for what changed since the last call; empty when nothing did.
    pub fn poll(&mut self) -> Result<Vec<Value>> {
        self.poll_mode(ReadMode::Large)
    }

    fn poll_mode(&mut self, mode: ReadMode<'_>) -> Result<Vec<Value>> {
        let started = Instant::now();
        let seen = self.fingerprint();
        self.cost = self.cost.max(started.elapsed());
        let seen = seen?;
        if self.seen == Some(seen) {
            return Ok(Vec::new());
        }
        let page = self.project_mode(mode);
        self.cost = started.elapsed();
        let page = page?;
        // A replaced or shrunk file is a rewrite, never an append.
        let rewritten = self
            .seen
            .is_some_and(|old| old.identity != seen.identity || seen.len < old.len);
        self.seen = Some(seen);
        Ok(self.diff(page, rewritten))
    }

    /// The window with Codex's running items after what the rollout holds.
    #[cfg(unix)]
    fn with_live(&self, mut page: TranscriptPage) -> TranscriptPage {
        if matches!(page.activity, Some("working" | "waiting")) {
            self.live.append(&mut page.messages);
            let excess = page.messages.len().saturating_sub(self.limit.into());
            page.messages.drain(..excess);
            page.truncated |= excess > 0;
        }
        page
    }

    fn diff(&mut self, page: TranscriptPage, rewritten: bool) -> Vec<Value> {
        #[cfg(unix)]
        let page = self.with_live(page);
        // The last message with an id wins, in the position of the first, as the polling reader does.
        let mut incoming: Vec<(String, Value)> = Vec::new();
        let mut at: HashMap<String, usize> = HashMap::new();
        for message in page.messages {
            let id = message["id"].as_str().unwrap_or_default().to_owned();
            match at.get(&id) {
                Some(&index) => incoming[index].1 = message,
                None => {
                    at.insert(id.clone(), incoming.len());
                    incoming.push((id, message));
                }
            }
        }
        let activity_changed = self.activity != page.activity;
        self.activity = page.activity;
        let queued_changed = self.queued != page.queued;
        self.queued = page.queued;
        let work_changed = self.work != page.work;
        self.work.clone_from(&page.work);
        let session_changed = self.session != page.session;
        self.session = page.session;
        let truncated_changed = self.truncated != page.truncated;
        self.truncated = page.truncated;
        let dropped = if rewritten || self.generation == 0 {
            None
        } else {
            evicted(&self.entries, &incoming)
        };
        let old = std::mem::take(&mut self.entries);
        let mut upserts = Vec::new();
        let mut entries = Vec::with_capacity(incoming.len());
        let previous: HashMap<&str, &Entry> =
            old.iter().map(|entry| (entry.id.as_str(), entry)).collect();
        for (id, message) in incoming {
            let rev = match previous.get(id.as_str()) {
                Some(entry) if entry.message == message => {
                    entries.push(Entry {
                        id,
                        rev: entry.rev,
                        message,
                    });
                    continue;
                }
                Some(entry) => entry.rev + 1,
                None => 1,
            };
            entries.push(Entry { id, rev, message });
            upserts.push(entries.len() - 1);
        }
        let drops: Vec<&str> = dropped.map_or_else(Vec::new, |count| {
            old[..count].iter().map(|entry| entry.id.as_str()).collect()
        });
        let frame = if dropped.is_none() {
            self.generation += 1;
            self.sequence += 1;
            Some(json!({
                "type":"snapshot","gen":self.generation,"seq":self.sequence,
                "entries":entries.iter().map(upsert).collect::<Vec<_>>(),
                "activity":self.activity,"queued":self.queued,"session":self.session,"branchId":page.branch_id,"truncated":page.truncated,
                "work":self.work,
            }))
        } else if !upserts.is_empty()
            || !drops.is_empty()
            || activity_changed
            || queued_changed
            || work_changed
            || session_changed
            || truncated_changed
        {
            self.sequence += 1;
            let mut frame = json!({
                "type":"delta","gen":self.generation,"seq":self.sequence,
                "upserts":upserts.iter().map(|index| upsert(&entries[*index])).collect::<Vec<_>>(),
                "drops":drops,
            });
            if activity_changed {
                frame["activity"] = json!(self.activity);
            }
            if queued_changed {
                frame["queued"] = json!(self.queued);
            }
            if work_changed {
                frame["work"] = json!(self.work);
            }
            if session_changed {
                frame["session"] = json!(self.session);
            }
            if truncated_changed {
                frame["truncated"] = json!(self.truncated);
            }
            Some(frame)
        } else {
            None
        };
        self.entries = entries;
        frame.into_iter().collect()
    }
}

pub(super) fn write_frame(out: &mut impl Write, frame: &Value) -> Result<()> {
    let mut line = serde_json::to_vec(frame).map_err(|_| Error::InvalidEvent)?;
    if line.len() > MAX_FRAME {
        return Err(Error::InvalidEvent);
    }
    line.push(b'\n');
    out.write_all(&line)?;
    out.flush()?;
    Ok(())
}

/// Emit frames until `closed` fires or disconnects, the output breaks, or the source fails for
/// good: at once when nothing has been read yet, after `MAX_FAILURES` checks otherwise.
pub fn run(
    mut watcher: Watcher,
    interval: Duration,
    out: &mut impl Write,
    closed: &Receiver<()>,
) -> Result<()> {
    write_frame(
        out,
        &json!({"type":"hello","protocol":PROTOCOL,"agent":watcher.agent,"intervalMs":interval.as_millis() as u64,
            "limit":watcher.limit,"companion":env!("CARGO_PKG_VERSION")}),
    )?;
    let (mut failures, mut quiet) = (0, Instant::now());
    loop {
        let projection = if watcher.allow_large_history {
            let scan = Scan::new(out, closed, quiet, HEARTBEAT);
            if scan.check_open().is_err() {
                return Ok(());
            }
            let observe = |bytes| scan.read(bytes, true);
            let result = watcher.poll_mode(ReadMode::Streaming(&observe));
            if scan.check_open().is_err() {
                return Ok(());
            }
            quiet = scan.last_frame();
            result
        } else {
            watcher.poll()
        };
        match projection {
            Ok(frames) => {
                failures = 0;
                for frame in &frames {
                    write_frame(out, frame)?;
                    quiet = Instant::now();
                }
            }
            Err(error) => {
                failures += 1;
                if watcher.sequence == 0 || failures >= MAX_FAILURES {
                    write_frame(out, &json!({"type":"end","reason":error.class()}))?;
                    return Err(error);
                }
            }
        }
        // The wait after a slow projection can outlast several heartbeats, so they are sent during it.
        let check = Instant::now() + interval.max(std::mem::take(&mut watcher.cost) * 3);
        loop {
            if quiet.elapsed() >= HEARTBEAT {
                write_frame(out, &json!({"type":"heartbeat"}))?;
                quiet = Instant::now();
            }
            let wait = check
                .saturating_duration_since(Instant::now())
                .min(HEARTBEAT.saturating_sub(quiet.elapsed()));
            if !matches!(closed.recv_timeout(wait), Err(RecvTimeoutError::Timeout)) {
                return Ok(());
            }
            if Instant::now() >= check {
                break;
            }
        }
    }
}

/// The command entry point: stdout carries the frames and a closed stdin (the SSH channel going
/// away) ends the watch.
pub fn run_stdio(options: Options) -> Result<()> {
    let source = match (options.path, options.session_id, options.database_session) {
        (Some(path), None, None) => Source::Path(path),
        (Some(path), None, Some(session)) => Source::Database { path, session },
        (None, Some(id), None) => Source::Session(id),
        _ => return Err(Error::InvalidArgument),
    };
    let watcher = Watcher::new(options.agent, source, options.limit)?
        .with_images(options.inline_images)?
        .with_large_history(options.allow_large_history)?;
    run(
        watcher,
        options.interval,
        &mut std::io::stdout().lock(),
        &crate::stdin_closed(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, path::Path};

    fn record(id: &str, parent: Option<&str>, role: &str, text: &str) -> String {
        format!(
            "{}\n",
            json!({"type":role,"uuid":id,"parentUuid":parent,"message":{"content":text}})
        )
    }
    /// `count` alternating user and assistant records chained in order.
    fn chain(count: usize) -> String {
        (0..count)
            .map(|index| {
                record(
                    &format!("m{index}"),
                    index.checked_sub(1).map(|p| format!("m{p}")).as_deref(),
                    if index % 2 == 0 { "user" } else { "assistant" },
                    &format!("text {index}"),
                )
            })
            .collect()
    }
    fn watcher(path: &Path, limit: u8) -> Watcher {
        Watcher::new(TranscriptAgent::Claude, Source::Path(path.into()), limit).unwrap()
    }
    #[test]
    fn paging_boundary_changes_are_sent_even_without_message_changes() {
        let (_dir, path) = fixture(&chain(2));
        let mut stream = watcher(&path, 50);
        let mut page = stream.project().unwrap();
        page.truncated = true;
        let snapshot = stream.diff(page, false);
        assert_eq!(snapshot[0]["truncated"], true);
        let page = stream.project().unwrap();
        let delta = stream.diff(page, false);
        assert_eq!(delta[0]["type"], "delta");
        assert_eq!(delta[0]["truncated"], false);
    }
    fn ids(frame: &Value, key: &str) -> Vec<String> {
        frame[key]
            .as_array()
            .unwrap()
            .iter()
            .map(|entry| {
                entry
                    .as_str()
                    .map_or_else(|| entry["id"].as_str().unwrap().into(), String::from)
            })
            .collect()
    }
    fn fixture(content: &str) -> (tempfile::TempDir, PathBuf) {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("session.jsonl");
        fs::write(&path, content).unwrap();
        (directory, path)
    }
    fn append(path: &Path, text: &str) {
        let mut file = fs::OpenOptions::new().append(true).open(path).unwrap();
        file.write_all(text.as_bytes()).unwrap();
    }

    #[test]
    fn exact_prompt_digest_survives_watch_updates_and_a_replaced_branch() {
        use sha2::{Digest, Sha256};
        let prompt = "exact Unicode 界🐙\n".repeat(20_000);
        let hash = format!("{:x}", Sha256::digest(prompt.as_bytes()));
        let record = |id: &str, parent: Option<&str>, role: &str, text: &str| {
            format!(
                "{}\n",
                json!({"type":role,"uuid":id,"parentUuid":parent,"message":{"content":text}})
            )
        };
        let root = record("root", None, "user", "first");
        let answer = record("reply", Some("root"), "assistant", "answer");
        let (_dir, path) = fixture(&(root.clone() + &answer));
        let mut watch = watcher(&path, 50);
        let _ = watch.poll().unwrap();
        append(&path, &record("large", Some("reply"), "user", &prompt));
        let frame = watch.poll().unwrap();
        let large = &frame[0]["upserts"][0]["message"];
        assert_eq!(large["id"], "large");
        assert_eq!(large["promptSha256"], hash);
        assert!(large["blocks"][0]["text"].as_str().unwrap().len() <= 262_144);
        append(
            &path,
            &record("new", Some("reply"), "user", "different branch"),
        );
        let frame = watch.poll().unwrap();
        assert_eq!(frame[0]["type"], "snapshot");
        assert!(frame[0]["entries"]
            .as_array()
            .unwrap()
            .iter()
            .all(|entry| entry["message"]["promptSha256"] != hash));
    }

    /// Recorded from Claude Code 2.1.326: three prompts (the second changed a file), `/rewind` to the second one with
    /// "Restore code and conversation", and the prompt sent again. The old turns stay in the file as a dead branch.
    #[test]
    fn a_rewind_replaces_the_turns_it_left_with_the_branch_that_follows() {
        let recorded = include_str!("../../tests/fixtures/claude-rewind.jsonl");
        let lines: Vec<&str> = recorded.lines().collect();
        let resent = lines
            .iter()
            .rposition(|line| {
                line.contains(r#""parentUuid":"00000008-"#) && line.contains(r#""type":"user""#)
            })
            .unwrap();
        let before: String = lines[..resent]
            .iter()
            .map(|line| format!("{line}\n"))
            .collect();
        let (_directory, path) = fixture(&before);
        let mut watch = watcher(&path, 50);
        let first = watch.poll().unwrap();
        assert!(first[0]["entries"]
            .to_string()
            .contains("Reply with just the word LAST"));
        // Rewinding writes nothing until the prompt is sent again.
        assert!(watch.poll().unwrap().is_empty());
        append(
            &path,
            &lines[resent..]
                .iter()
                .map(|line| format!("{line}\n"))
                .collect::<String>(),
        );
        let frames = watch.poll().unwrap();
        assert_eq!(frames.len(), 1);
        // The dropped turns cannot be removed by a delta: the window is sent again, in a new generation.
        assert_eq!(
            (frames[0]["type"].as_str(), frames[0]["gen"].as_u64()),
            (Some("snapshot"), Some(2))
        );
        let shown = frames[0]["entries"].to_string();
        assert!(
            !shown.contains("Reply with just the word LAST")
                && !shown.contains(r#"\"text\":\"DONE2\""#)
        );
        // Both parallel tool calls of the new branch are paired with their own result.
        for result in [
            "toolu_01TS9zfZMHRcUZi4o4fqLz26",
            "toolu_014GFWPz6wLWj89ruxmJRXkQ",
        ] {
            assert_eq!(shown.matches(result).count(), 2, "{result}");
        }
        assert_eq!(
            frames[0]["branchId"],
            "0000001d-0000-4000-8000-000000000000"
        );
    }

    #[test]
    fn append_sends_only_the_new_entry_and_an_unchanged_file_sends_nothing() {
        let (_directory, path) = fixture(&chain(2));
        let mut watch = watcher(&path, 50);
        let first = watch.poll().unwrap();
        assert_eq!(first.len(), 1);
        assert_eq!(first[0]["type"], "snapshot");
        assert_eq!(
            (first[0]["gen"].as_u64(), first[0]["seq"].as_u64()),
            (Some(1), Some(1))
        );
        assert_eq!(ids(&first[0], "entries"), ["m0", "m1"]);
        assert!(watch.poll().unwrap().is_empty());
        append(&path, &record("m2", Some("m1"), "user", "next"));
        let next = watch.poll().unwrap();
        assert_eq!(next[0]["type"], "delta");
        assert_eq!(
            (next[0]["gen"].as_u64(), next[0]["seq"].as_u64()),
            (Some(1), Some(2))
        );
        assert_eq!(ids(&next[0], "upserts"), ["m2"]);
        assert_eq!(next[0]["upserts"][0]["rev"], 1);
        assert!(next[0]["drops"].as_array().unwrap().is_empty());
        assert!(watch.poll().unwrap().is_empty());
    }

    #[test]
    fn a_rewritten_record_keeps_its_id_and_raises_its_rev_in_place() {
        let (_directory, path) = fixture(&chain(3));
        let mut watch = watcher(&path, 50);
        watch.poll().unwrap();
        // Claude Code can record the same uuid again with newer content; the order is unchanged.
        append(&path, &record("m1", Some("m0"), "assistant", "revised"));
        let frame = &watch.poll().unwrap()[0];
        assert_eq!(
            (frame["type"].as_str(), frame["gen"].as_u64()),
            (Some("delta"), Some(1))
        );
        assert_eq!(ids(frame, "upserts"), ["m1"]);
        assert_eq!(frame["upserts"][0]["rev"], 2);
        assert_eq!(
            frame["upserts"][0]["message"]["blocks"][0]["text"],
            "revised"
        );
    }

    #[test]
    fn window_is_bounded_and_the_head_is_dropped_explicitly() {
        let (_directory, path) = fixture(&chain(3));
        let mut watch = watcher(&path, 3);
        watch.poll().unwrap();
        append(&path, &record("m3", Some("m2"), "assistant", "four"));
        let frame = &watch.poll().unwrap()[0];
        assert_eq!(frame["type"], "delta");
        assert_eq!(ids(frame, "drops"), ["m0"]);
        assert_eq!(ids(frame, "upserts"), ["m3"]);
        let (_directory, path) = fixture(&chain(300));
        let mut watch = watcher(&path, 5);
        assert_eq!(
            watch.poll().unwrap()[0]["entries"]
                .as_array()
                .unwrap()
                .len(),
            5
        );
        assert_eq!(watch.entries.len(), 5);
    }

    #[test]
    fn truncation_and_rotation_rebuild_with_a_new_generation() {
        let (directory, path) = fixture(&chain(4));
        let mut watch = watcher(&path, 50);
        watch.poll().unwrap();
        fs::write(&path, chain(2)).unwrap();
        let shrunk = watch.poll().unwrap();
        assert_eq!(
            (shrunk[0]["type"].as_str(), shrunk[0]["gen"].as_u64()),
            (Some("snapshot"), Some(2))
        );
        assert_eq!(ids(&shrunk[0], "entries"), ["m0", "m1"]);
        // A different file of the same size and a newer message at the same path.
        fs::rename(&path, directory.path().join("old.jsonl")).unwrap();
        fs::write(&path, chain(2).replace("text 1", "text X")).unwrap();
        // Without a file identity only the modification time tells the same-size replacement apart, and a
        // coarse filesystem clock (Windows) stamps both writes alike.
        let replacement = fs::File::options().write(true).open(&path).unwrap();
        replacement
            .set_modified(
                replacement.metadata().unwrap().modified().unwrap() + Duration::from_secs(2),
            )
            .unwrap();
        drop(replacement);
        let rotated = watch.poll().unwrap();
        // Only Unix exposes a file identity, so only there is a replaced file known to be a rewrite;
        // elsewhere the same change arrives as an in-place upsert of the entry that differs.
        #[cfg(unix)]
        assert_eq!(
            (rotated[0]["type"].as_str(), rotated[0]["gen"].as_u64()),
            (Some("snapshot"), Some(3))
        );
        let entries = rotated[0]["entries"]
            .as_array()
            .or_else(|| rotated[0]["upserts"].as_array())
            .unwrap();
        let revised = entries.iter().find(|entry| entry["id"] == "m1").unwrap();
        assert_eq!(revised["message"]["blocks"][0]["text"], "text X");
        assert_eq!(rotated[0]["seq"], 3);
    }

    #[test]
    fn a_partial_last_line_waits_for_its_newline() {
        let (_directory, path) = fixture(&chain(1));
        let mut watch = watcher(&path, 50);
        watch.poll().unwrap();
        let full = record("m1", Some("m0"), "assistant", "complete");
        let (head, tail) = full.split_at(full.len() / 2);
        append(&path, head);
        assert!(watch.poll().unwrap().is_empty());
        append(&path, tail);
        let frame = &watch.poll().unwrap()[0];
        assert_eq!(ids(frame, "upserts"), ["m1"]);
        assert_eq!(
            frame["upserts"][0]["message"]["blocks"][0]["text"],
            "complete"
        );
    }

    #[test]
    fn a_queued_prompt_is_sent_with_the_snapshot_and_as_a_change_of_its_own() {
        let queue = |operation: &str, content: &str| {
            json!({"type":"queue-operation","operation":operation,"sessionId":"s","content":content}).to_string() + "\n"
        };
        let (_directory, path) = fixture(&chain(2));
        let mut watch = watcher(&path, 50);
        assert_eq!(watch.poll().unwrap()[0]["queued"], json!([]));
        append(&path, &queue("enqueue", "next please"));
        let frames = watch.poll().unwrap();
        assert_eq!(frames[0]["type"], "delta");
        assert_eq!(
            frames[0]["queued"],
            json!([{"text":"next please","promptSha256":"30eb0b60f75f5834227540b647a1e987ad8546139208d7957ab0e0274046fbeb"}])
        );
        assert!(frames[0]["upserts"].as_array().unwrap().is_empty());
        append(&path, &queue("dequeue", "next please"));
        assert_eq!(watch.poll().unwrap()[0]["queued"], json!([]));
    }

    #[test]
    fn background_work_rides_the_snapshot_and_a_change_alone_is_a_delta() {
        let (_directory, path) = fixture(&chain(2));
        let mut watch = watcher(&path, 50);
        assert_eq!(watch.poll().unwrap()[0]["work"], Value::Null);
        let launch = json!({"type":"assistant","uuid":"w1","parentUuid":"m1","timestamp":"2026-11-11T10:00:00Z",
            "message":{"content":[{"type":"tool_use","id":"b1","name":"Bash","input":{"command":"sleep 9","run_in_background":true}}]}});
        append(&path, &format!("{launch}\n"));
        let frame = &watch.poll().unwrap()[0];
        assert_eq!(frame["work"][0]["state"], "running");
        let notice = json!({"type":"user","uuid":"w2","parentUuid":"w1","message":{"content":"<task-notification>\n<tool-use-id>b1</tool-use-id>\n<status>completed</status>\n</task-notification>"}});
        append(&path, &format!("{notice}\n"));
        assert_eq!(watch.poll().unwrap()[0]["work"][0]["state"], "done");
    }

    #[test]
    fn activity_change_alone_is_sent_and_a_large_file_is_one_bounded_snapshot() {
        let (_directory, path) = fixture(&chain(2));
        let mut watch = watcher(&path, 50);
        assert_eq!(watch.poll().unwrap()[0]["activity"], Value::Null);
        append(
            &path,
            &(record("m2", Some("m1"), "user", "go")
                + &json!({"type":"system","subtype":"turn_duration","uuid":"s1","parentUuid":"m2"})
                    .to_string() + "\n"),
        );
        let frame = &watch.poll().unwrap()[0];
        assert_eq!(frame["activity"], "idle");
        let big = "x".repeat(2000);
        let content: String = (0..1500usize)
            .map(|index| {
                record(
                    &format!("b{index}"),
                    index.checked_sub(1).map(|p| format!("b{p}")).as_deref(),
                    "user",
                    &big,
                )
            })
            .collect();
        let (_directory, path) = fixture(&content);
        assert!(fs::metadata(&path).unwrap().len() > 3_000_000);
        let frames = watcher(&path, 100).poll().unwrap();
        assert!(serde_json::to_vec(&frames[0]).unwrap().len() < MAX_FRAME);
        assert!(frames[0]["entries"].as_array().unwrap().len() <= 100);
    }

    #[test]
    fn session_changes_alone_are_sent_and_unknown_fields_stay_absent() {
        let (_directory, path) = fixture(&chain(2));
        let mut watch = watcher(&path, 50);
        assert_eq!(watch.poll().unwrap()[0]["session"], Value::Null);
        append(
            &path,
            &(json!({"type":"permission-mode","permissionMode":"plan"}).to_string()
                + "\n"
                + &json!({"type":"cost-state","totalCostUSD":1.25}).to_string()
                + "\n"),
        );
        let frame = &watch.poll().unwrap()[0];
        assert_eq!(frame["session"], json!({"mode":"plan","cost":{"usd":1.25}}));
        assert!(frame["upserts"].as_array().unwrap().is_empty());
        assert!(watch.poll().unwrap().is_empty());
    }

    /// Keeps what `run` writes; the closure sees the earlier output and the bytes about to join it.
    struct Tap<F>(Vec<u8>, F);
    impl<F: FnMut(&[u8], &[u8]) -> std::io::Result<()>> Write for Tap<F> {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            (self.1)(&self.0, bytes)?;
            self.0.extend_from_slice(bytes);
            Ok(bytes.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn an_unreadable_source_ends_at_once_and_a_stuck_one_after_the_retry_budget() {
        let directory = tempfile::tempdir().unwrap();
        let (_tx, closed) = std::sync::mpsc::channel();
        let mut out = Vec::new();
        let missing = watcher(&directory.path().join("gone.jsonl"), 50);
        assert!(run(missing, Duration::from_millis(1), &mut out, &closed).is_err());
        let lines = String::from_utf8(out).unwrap();
        assert_eq!(lines.lines().count(), 2);
        assert!(lines.lines().next().unwrap().contains("\"hello\""));
        assert!(lines.lines().last().unwrap().contains("\"end\""));
        // The file turns unreadable right after the first frames went out.
        let (_directory, path) = fixture(&chain(2));
        let mut out = Tap(
            Vec::new(),
            |written: &[u8], _: &[u8]| -> std::io::Result<()> {
                if written.contains(&b'\n') {
                    fs::write(&path, "{ not json\n")?;
                }
                Ok(())
            },
        );
        assert!(run(
            watcher(&path, 50),
            Duration::from_millis(1),
            &mut out,
            &closed
        )
        .is_err());
        let lines: Vec<Value> = String::from_utf8(out.0)
            .unwrap()
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        assert_eq!(lines[0]["type"], "hello");
        assert_eq!(lines[1]["type"], "snapshot");
        assert_eq!(
            lines.last().unwrap(),
            &json!({"type":"end","reason":"InvalidEvent"})
        );
    }

    #[test]
    fn a_quiet_check_releases_the_previous_projection_cooldown() {
        let (_directory, path) = fixture(&chain(2));
        let mut watch = watcher(&path, 50);
        watch.poll().unwrap();
        watch.cost = Duration::from_millis(500);
        let (hello, started) = std::sync::mpsc::channel();
        let (delta, received) = std::sync::mpsc::channel();
        let (close, closed) = std::sync::mpsc::channel();
        let writer = std::thread::spawn(move || {
            started.recv().unwrap();
            // Append after the first cooldown and before another would end.
            std::thread::sleep(Duration::from_millis(1750));
            append(
                &path,
                &record("m2", Some("m1"), "user", "after a quiet check"),
            );
            let result = received.recv_timeout(Duration::from_millis(900));
            close.send(()).unwrap();
            result
        });
        let mut out = Tap(Vec::new(), |written: &[u8], frame: &[u8]| {
            if written.is_empty() {
                hello.send(()).unwrap();
            }
            let frame: Value = serde_json::from_slice(frame).unwrap();
            if frame["type"] == "delta" {
                delta.send(ids(&frame, "upserts")).unwrap();
            }
            Ok(())
        });
        run(watch, Duration::from_millis(20), &mut out, &closed).unwrap();
        assert_eq!(writer.join().unwrap().unwrap(), ["m2"]);
    }

    #[test]
    fn a_heartbeat_is_sent_on_time_during_the_wait_that_follows_a_slow_projection() {
        let (_directory, path) = fixture(&chain(2));
        let mut watch = watcher(&path, 50);
        watch.poll().unwrap();
        // An unchanged file is not projected again, so the cost of a 10 s projection stays: a 30 s wait.
        watch.cost = Duration::from_secs(10);
        let (close, closed) = std::sync::mpsc::channel();
        // Ends the watch at the first heartbeat, as a client closing the channel would.
        let mut out = Tap(
            Vec::new(),
            |_: &[u8], frame: &[u8]| -> std::io::Result<()> {
                if frame.starts_with(br#"{"type":"heartbeat"}"#) {
                    let _ = close.send(());
                }
                Ok(())
            },
        );
        let started = Instant::now();
        run(watch, Duration::from_millis(1), &mut out, &closed).unwrap();
        let waited = started.elapsed();
        assert!(waited >= HEARTBEAT && waited < HEARTBEAT * 3, "{waited:?}");
    }

    #[test]
    fn only_claude_and_codex_sources_with_a_valid_limit_are_watched() {
        let path = || Source::Path("x".into());
        assert!(Watcher::new(TranscriptAgent::Pi, path(), 50).is_err());
        assert!(Watcher::new(TranscriptAgent::Claude, path(), 0).is_err());
        assert!(Watcher::new(TranscriptAgent::Codex, path(), 100).is_ok());
    }
}
