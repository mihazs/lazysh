//! Managed hook setup on a real Windows volume: real ACLs, junctions, links, hard links, streams and the
//! commit boundary. Only the hosted Windows jobs run it.
#![cfg(windows)]
#[path = "../src/hook_setup/commit.rs"]
mod commit;
#[path = "../src/hook_setup/files.rs"]
mod files;
#[path = "../src/hook_setup/json.rs"]
mod json;
#[path = "../src/hook_setup/kimi_toml.rs"]
mod kimi_toml;
#[path = "../src/managed_directory_windows.rs"]
mod managed_directory;
#[path = "../src/hook_setup/record.rs"]
mod record;
#[path = "../src/hook_setup/render.rs"]
mod render;
#[path = "../src/hook_setup/state.rs"]
mod state;
use files::Action;
use lazysh_agent::{claude_config, hooks, kimi_code, reported_history, Error, Result};
use lazysh_common::windows_acl::{self, Need};
use serde_json::Value;
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::{Command, Stdio},
};
#[path = "support/binary.rs"]
mod binary;
#[path = "support/copilot_cli.rs"]
mod copilot_cli;
#[path = "support/exec_hook.rs"]
mod exec_hook;
#[path = "support/json_output.rs"]
mod json_output;
#[path = "support/loopback_model.rs"]
mod loopback_model;
#[path = "support/plugin_cases.rs"]
mod plugin_cases;
#[path = "support/scripted_model.rs"]
mod scripted_model;

/// The providers lazysh owns a whole file for: the plugins and Copilot CLI's hook file.
const WHOLE_FILE_AGENTS: [record::Agent; 4] = [
    record::Agent::Opencode,
    record::Agent::Cline,
    record::Agent::Amp,
    record::Agent::Copilot,
];
/// Spaces, a quote, `% ! ^ &`, a dollar sign and characters outside the ANSI code page.
const COMPANION: &str = "Companion's 100% ! ^ & $ path é ✓.exe";
/// Claude Code, the provider whose launcher runs the executable itself (exec form), no shell involved.
const JSON_AGENT: record::Agent = record::Agent::Claude;
/// The providers whose JSON file lazysh shares with its owner: each with values lazysh does not own, one of them
/// under an event lazysh also hooks, and the dialect its preview names.
const JSON_AGENTS: [(record::Agent, &str, &str); 5] = [
    (
        JSON_AGENT,
        r#"{"model":"opus","hooks":{"Stop":[{"hooks":[{"type":"command","command":"notify done"}]}]}}"#,
        "shell-free-exec",
    ),
    // Not `BeforeAgent`: the launcher case runs that event's first handler.
    (
        record::Agent::Gemini,
        r#"{"model":{"name":"pro"},"hooks":{"AfterAgent":[{"hooks":[{"type":"command","command":"notify done"}]}]}}"#,
        "powershell",
    ),
    (
        record::Agent::Codex,
        r#"{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"notify done"}]}]}}"#,
        "powershell",
    ),
    (
        record::Agent::Droid,
        r#"{"Stop":[{"hooks":[{"type":"command","command":"notify done"}]}]}"#,
        "cmd",
    ),
    (
        record::Agent::Cursor,
        r#"{"version":1,"hooks":{"stop":[{"command":"notify done"}]}}"#,
        "powershell",
    ),
];
fn foreign(agent: record::Agent) -> &'static str {
    JSON_AGENTS.iter().find(|(a, ..)| *a == agent).unwrap().1
}
/// `whole_file` providers and every JSON one: the admission rules hold for each.
fn with_json_agents(whole_file: &[record::Agent]) -> impl Iterator<Item = record::Agent> + '_ {
    let json = JSON_AGENTS.iter().map(|(agent, ..)| *agent);
    whole_file.iter().copied().chain(json)
}

fn icacls(path: &Path, args: &[&str]) -> String {
    let output = Command::new("icacls")
        .arg(path)
        .args(args)
        .output()
        .unwrap();
    // The listing starts with the path, which differs between the files being compared.
    let listing = String::from_utf8_lossy(&output.stdout).replace(&path.display().to_string(), "");
    let failure = String::from_utf8_lossy(&output.stderr);
    assert!(
        output.status.success(),
        "icacls {args:?}: {listing}{failure}"
    );
    listing
}
use windows_acl::fixtures::{junction, restrict};

struct Fixture {
    root: tempfile::TempDir,
    target: files::Target,
    companion: PathBuf,
}
impl Fixture {
    fn new(agent: record::Agent) -> Self {
        let root = tempfile::tempdir().unwrap();
        restrict(root.path());
        let profile = root.path().join("selected profile é");
        fs::create_dir(&profile).unwrap();
        let companion = root.path().join(COMPANION);
        fs::write(&companion, b"MZ stand-in for the companion executable").unwrap();
        if !agent.is_whole_file() {
            fs::write(profile.join(agent.provider_name()), foreign(agent)).unwrap();
        }
        Self {
            root,
            target: files::Target { agent, profile },
            companion,
        }
    }
    fn plan_for(&self, source: &Path, action: Action) -> String {
        files::inspect(self.target.clone(), source)
            .unwrap()
            .plan(action)
            .unwrap()
            .digest()
            .unwrap()
    }
    fn apply_for(&self, source: &Path, action: Action) -> commit::Outcome {
        let plan = self.plan_for(source, action);
        commit::apply(self.target.clone(), source, action, &plan).unwrap()
    }
    /// Installs the current companion while `at_provider` runs just before the provider file is committed.
    fn install_interrupted(&self, at_provider: impl Fn() + 'static) -> commit::Outcome {
        let plan = self.plan_for(&self.companion, Action::Install);
        commit::INTERRUPT.with(|slot| {
            *slot.borrow_mut() = Some(Box::new(move |point| {
                if point == commit::Boundary::BeforeProvider {
                    at_provider();
                }
                Ok(())
            }))
        });
        let outcome = commit::apply(self.target.clone(), &self.companion, Action::Install, &plan);
        commit::INTERRUPT.with(|slot| *slot.borrow_mut() = None);
        outcome.unwrap()
    }
    /// Installs the current companion, reuses it, then updates to a second companion. `check` sees the provider
    /// file after the install and after the update; the replaced file keeps the DACL it had. Returns the second.
    fn install_reuse_and_update(&self, check: impl Fn(&Path)) -> PathBuf {
        let installed = self.apply_current(Action::Install);
        assert_eq!(installed.status, "configured");
        assert!(installed.metadata_committed && installed.provider_committed);
        let provider = self.provider();
        check(&self.companion);
        // The record is private, and the provider is not wider than the profile it sits in.
        windows_acl::admit_path(&self.manifest(), Need::Private).unwrap();
        windows_acl::admit_path(&provider, Need::NoForeignChange).unwrap();
        assert_eq!(self.apply_current(Action::Install).status, "reused");

        // An update replaces the file by name, and the replacement keeps what the old one granted.
        icacls(&provider, &["/grant", "*S-1-1-0:R"]);
        let before = icacls(&provider, &[]);
        assert!(before.contains("Everyone:(R)"), "{before}");
        let second = self.root.path().join("second companion's é.exe");
        fs::copy(&self.companion, &second).unwrap();
        assert_eq!(
            self.apply_for(&second, Action::Install).status,
            "configured"
        );
        check(&second);
        assert_eq!(icacls(&provider, &[]), before);
        second
    }
    fn apply_current(&self, action: Action) -> commit::Outcome {
        self.apply_for(&self.companion, action)
    }
    fn inspect_error(&self) -> &'static str {
        match files::inspect(self.target.clone(), &self.companion) {
            Err(Error::Installation(class)) => class,
            Err(other) => panic!("not a fixed class: {other:?}"),
            Ok(_) => panic!("the unsafe profile was admitted"),
        }
    }
    fn provider(&self) -> PathBuf {
        let agent = self.target.agent;
        match agent.asset_directory() {
            Some(plugins) => self.target.profile.join(plugins),
            None => self.target.profile.clone(),
        }
        .join(agent.provider_name())
    }
    fn manifest(&self) -> PathBuf {
        self.target
            .profile
            .join(format!(".lazysh-hooks-{}.json", self.target.agent.name()))
    }
}

#[test]
fn owned_hook_files_install_reuse_update_and_remove_and_keep_the_replaced_files_acl() {
    for agent in WHOLE_FILE_AGENTS {
        let fixture = Fixture::new(agent);
        let provider = fixture.provider();
        let second = fixture.install_reuse_and_update(|companion| {
            assert_eq!(
                fs::read_to_string(&provider).unwrap(),
                render::owned_file(agent, companion).unwrap()
            );
        });
        let removed = fixture.apply_for(&second, Action::Remove);
        assert_eq!(removed.status, "removed");
        assert!(!provider.exists());
    }
}

#[test]
fn a_junction_or_symbolic_link_in_the_profile_path_is_refused_before_anything_is_written() {
    for agent in with_json_agents(&[record::Agent::Opencode]) {
        let mut fixture = Fixture::new(agent);
        let real = fixture.target.profile.clone();
        let contents = || {
            let provider = fs::read(real.join(agent.provider_name())).ok();
            (fs::read_dir(&real).unwrap().count(), provider)
        };
        let before = contents();
        let through_junction = fixture.root.path().join("by junction");
        junction(&through_junction, &real);
        let through_symlink = fixture.root.path().join("by symlink");
        std::os::windows::fs::symlink_dir(&real, &through_symlink)
            .expect("symbolic links need an elevated runner or Developer Mode");
        for linked in [through_junction, through_symlink] {
            fixture.target.profile = linked.clone();
            assert_eq!(fixture.inspect_error(), "InstallUnsafeNamespace");
            // A link above the profile is a link in its path too.
            fixture.target.profile = linked.join("below");
            assert_eq!(fixture.inspect_error(), "InstallUnsafeNamespace");
        }
        assert_eq!(contents(), before, "{}", agent.name());
    }
}

#[test]
fn an_alternate_data_stream_or_device_name_in_the_profile_path_is_refused() {
    for agent in with_json_agents(&[record::Agent::Opencode]) {
        let mut fixture = Fixture::new(agent);
        for name in [
            "selected profile é:stream",
            "selected profile é::$DATA",
            "NUL.txt",
            "trailing.",
        ] {
            fixture.target.profile = fixture.root.path().join(name);
            assert_eq!(fixture.inspect_error(), "InstallUnsafeNamespace", "{name}");
        }
        assert!(!fixture.manifest().exists());
    }
}

#[test]
fn a_foreign_owner_a_foreign_grant_a_link_or_a_hard_link_refuses_the_provider_file_unchanged() {
    for agent in with_json_agents(&[record::Agent::Opencode, record::Agent::Copilot]) {
        let fixture = Fixture::new(agent);
        fixture.apply_current(Action::Install);
        let provider = fixture.provider();
        let original = fs::read(&provider).unwrap();
        let unchanged = || {
            assert_eq!(fs::read(&provider).unwrap(), original);
            assert!(fixture.manifest().exists());
        };

        // Everyone may change it.
        icacls(&provider, &["/grant", "*S-1-1-0:M"]);
        assert_eq!(fixture.inspect_error(), "HooksUnhandledAcl");
        icacls(&provider, &["/remove:g", "*S-1-1-0"]);
        assert!(files::inspect(fixture.target.clone(), &fixture.companion).is_ok());
        unchanged();

        // Another account owns it.
        icacls(&provider, &["/setowner", "*S-1-5-32-545"]);
        assert_eq!(fixture.inspect_error(), "HooksUnhandledAcl");
        unchanged();
        icacls(
            &provider,
            &[
                "/setowner",
                &format!("*{}", windows_acl::current_user().unwrap()),
            ],
        );

        // A second name for the same data.
        let alias = fixture.root.path().join("alias");
        fs::hard_link(&provider, &alias).unwrap();
        assert_eq!(fixture.inspect_error(), "HooksUnsafeFile");
        fs::remove_file(&alias).unwrap();
        assert!(files::inspect(fixture.target.clone(), &fixture.companion).is_ok());

        // The provider name is a link to something else.
        let elsewhere = fixture.root.path().join("elsewhere.js");
        fs::rename(&provider, &elsewhere).unwrap();
        std::os::windows::fs::symlink_file(&elsewhere, &provider)
            .expect("symbolic links need an elevated runner or Developer Mode");
        assert_eq!(fixture.inspect_error(), "HooksUnsafeFile");
        assert_eq!(fs::read(&elsewhere).unwrap(), original);
    }
}

#[test]
fn a_foreign_grant_on_the_profile_directory_or_the_executable_is_refused() {
    for agent in with_json_agents(&[record::Agent::Opencode, record::Agent::Copilot]) {
        let fixture = Fixture::new(agent);
        for (path, class) in [
            (fixture.target.profile.clone(), "InstallUnsafeNamespace"),
            (fixture.companion.clone(), "HooksUnsafeBinary"),
        ] {
            icacls(&path, &["/grant", "*S-1-1-0:M"]);
            assert_eq!(fixture.inspect_error(), class);
            icacls(&path, &["/remove:g", "*S-1-1-0"]);
            assert!(files::inspect(fixture.target.clone(), &fixture.companion).is_ok());
        }
    }
}

#[test]
fn a_provider_created_between_inspection_and_commit_is_preserved_and_never_replaced() {
    let fixture = Fixture::new(record::Agent::Opencode);
    let provider = fixture.provider();
    let created = provider.clone();
    let outcome = fixture.install_interrupted(move || {
        fs::write(&created, "foreign plugin written during the commit").unwrap()
    });
    assert_eq!(outcome.status, "uncertain");
    assert_eq!(
        fs::read_to_string(&provider).unwrap(),
        "foreign plugin written during the commit"
    );
}

#[test]
fn a_retained_profile_cannot_be_moved_or_replaced_and_a_stage_never_replaces_a_name() {
    let fixture = Fixture::new(record::Agent::Opencode);
    let retained = managed_directory::Directory::profile(&fixture.target.profile).unwrap();
    let moved = fixture.root.path().join("moved");
    assert!(
        fs::rename(&fixture.target.profile, &moved).is_err(),
        "a held profile must not be renamed away"
    );
    retained.check().unwrap();
    retained
        .open_file("first", managed_directory::open::CREATE_NEW)
        .unwrap();
    retained
        .open_file("second", managed_directory::open::CREATE_NEW)
        .unwrap();
    let error = retained.rename("first", "second", true).unwrap_err();
    assert_eq!(error.kind(), std::io::ErrorKind::AlreadyExists);
    assert!(fixture.target.profile.join("first").exists());
    retained.rename("first", "second", false).unwrap();
    assert!(!fixture.target.profile.join("first").exists());
    drop(retained);
    fs::rename(&fixture.target.profile, &moved).unwrap();
}

#[test]
fn a_stage_name_and_other_names_that_alias_a_stream_or_a_directory_are_refused() {
    let fixture = Fixture::new(record::Agent::Opencode);
    let retained = managed_directory::Directory::profile(&fixture.target.profile).unwrap();
    for name in [
        "x:stream",
        "..",
        ".",
        "a\\b",
        "CON",
        "lazysh.js:$DATA",
        "dot.",
    ] {
        assert!(
            retained
                .open_file(name, managed_directory::open::CREATE_NEW)
                .is_err(),
            "{name}"
        );
    }
}

fn companion_copy(directory: &Path) -> PathBuf {
    let companion = directory.join(COMPANION);
    fs::copy(binary::path(), &companion).unwrap();
    companion
}
fn cli(
    companion: &Path,
    action: &str,
    agent: &str,
    profile: Option<&Path>,
    plan: Option<&str>,
) -> Value {
    let mut command = Command::new(companion);
    command.args(["hooks", action, "--agent", agent]);
    if let Some(profile) = profile {
        command.arg("--profile-root").arg(profile);
    }
    if let Some(plan) = plan {
        command.args(["--expected-plan", plan]);
    }
    json_output::decode(command.output().unwrap())
}

#[test]
fn the_real_companion_previews_and_manages_the_qualified_providers_and_keeps_the_others_print_only()
{
    let root = tempfile::tempdir().unwrap();
    restrict(root.path());
    let companion = companion_copy(root.path());
    assert!(
        fs::metadata(&companion).unwrap().len() <= 64 * 1024 * 1024,
        "the companion is over the 64 MiB bound hook setup binds"
    );
    for agent in ["kimi-code", "grok", "antigravity"] {
        let preview = cli(&companion, "preview", agent, None, None);
        assert_eq!(preview["binaryBinding"], "unboundTemplate", "{agent}");
        assert_eq!(preview["managedSetupSupported"], false, "{agent}");
        let status = cli(&companion, "status", agent, Some(root.path()), None);
        assert_eq!(status["supported"], false, "{agent}");
        assert_eq!(status["reason"], "HooksAclUnsupported", "{agent}");
        let refused = Command::new(&companion)
            .args(["hooks", "install", "--agent", agent, "--profile-root"])
            .arg(root.path())
            .args(["--expected-plan", &"0".repeat(64)])
            .output()
            .unwrap();
        assert!(!refused.status.success(), "{agent}");
    }
    for agent in [
        "claude", "copilot", "gemini", "codex", "droid", "cursor", "opencode", "cline", "amp",
    ] {
        let profile = root.path().join(format!("{agent} profile é"));
        fs::create_dir(&profile).unwrap();
        let preview = cli(&companion, "preview", agent, None, None);
        assert_eq!(preview["binaryBinding"], "currentExecutable", "{agent}");
        let binary = preview["binary"].as_str().unwrap();
        if agent == "claude" {
            // Claude Code runs the path itself: the executable is a JSON string and the arguments a vector.
            assert_eq!(preview["dialect"], "shell-free-exec");
            for entry in preview["asset"].as_array().unwrap() {
                let handler = &entry["group"]["hooks"][0];
                assert_eq!(handler["command"], binary, "{entry}");
                assert_eq!(
                    handler["args"],
                    serde_json::json!(["ingest", "--agent", "claude"]),
                    "{entry}"
                );
            }
            fs::write(profile.join("settings.json"), foreign(JSON_AGENT)).unwrap();
        } else if agent == "copilot" {
            let handler = &preview["asset"]["hooks"]["Stop"][0];
            assert_eq!(handler["exec"], binary);
            assert_eq!(
                handler["args"],
                serde_json::json!(["ingest", "--agent", "copilot"])
            );
        } else if let Some((name, foreign, dialect)) =
            JSON_AGENTS.iter().find(|(name, ..)| name.name() == agent)
        {
            assert_eq!(preview["dialect"], *dialect, "{agent}");
            let asset = preview["asset"].to_string();
            let call = format!(" ingest --agent {agent}");
            assert!(asset.contains(&call), "{agent}: {asset}");
            fs::write(profile.join(name.provider_name()), foreign).unwrap();
        } else {
            assert!(
                preview["asset"]
                    .as_str()
                    .unwrap()
                    .contains(&serde_json::to_string(binary).unwrap()),
                "{agent}"
            );
        }
        let status = cli(&companion, "status", agent, Some(&profile), None);
        assert_eq!(status["supported"], true, "{agent}");
        let configured = cli(
            &companion,
            "install",
            agent,
            Some(&profile),
            status["installPlan"].as_str(),
        );
        assert_eq!(configured["outcome"]["status"], "configured", "{agent}");
        let status = cli(&companion, "status", agent, Some(&profile), None);
        assert_eq!(status["state"], "configured", "{agent}");
        let reused = cli(
            &companion,
            "install",
            agent,
            Some(&profile),
            status["installPlan"].as_str(),
        );
        assert_eq!(reused["outcome"]["status"], "reused", "{agent}");
        let removed = cli(
            &companion,
            "remove",
            agent,
            Some(&profile),
            status["removePlan"].as_str(),
        );
        assert_eq!(removed["outcome"]["status"], "removed", "{agent}");
    }
}

#[test]
fn rendered_plugins_run_their_quoted_companion_through_the_bun_launcher() {
    let runtime = Command::new("bun")
        .args(["-p", "process.execPath"])
        .output()
        .expect("plugin acceptance requires Bun");
    assert!(runtime.status.success());
    let runtime = PathBuf::from(String::from_utf8(runtime.stdout).unwrap().trim());
    for (agent, script, expected_agent, expected_session) in plugin_cases::cases() {
        let directory = tempfile::tempdir().unwrap();
        restrict(directory.path());
        let companion = companion_copy(directory.path());
        let plugin = directory.path().join("lazysh.js");
        fs::write(&plugin, render::owned_file(agent, &companion).unwrap()).unwrap();
        let state = directory.path().join("state é");
        plugin_cases::load(&runtime, script, &plugin, &state, false);
        let report = snapshot(&companion, &state);
        plugin_cases::assert_working(&report, expected_agent, &expected_session);
    }
}

/// The newest session the companion reports from the events in `state`.
fn snapshot(companion: &Path, state: &Path) -> Value {
    json_output::decode(
        Command::new(companion)
            .args(["snapshot", "--limit", "1"])
            .env("LAZYSH_STATE_DIR", state)
            .output()
            .unwrap(),
    )
}

fn settings(fixture: &Fixture) -> Value {
    serde_json::from_str(&fs::read_to_string(fixture.provider()).unwrap()).unwrap()
}
/// Every group lazysh owns in `settings` names `companion` as the executable of an exec-form handler.
fn assert_owned_exec_groups(settings: &Value, companion: &Path) {
    let events = settings["hooks"].as_object().unwrap();
    let mut owned = 0;
    for groups in events.values() {
        for handler in groups
            .as_array()
            .unwrap()
            .iter()
            .map(|group| &group["hooks"][0])
            .filter(|handler| handler["args"].is_array())
        {
            assert_eq!(handler["command"], companion.to_str().unwrap());
            assert_eq!(
                handler["args"],
                serde_json::json!(["ingest", "--agent", "claude"])
            );
            owned += 1;
        }
    }
    assert!(owned > 1, "the exec-form groups are in the settings");
}

#[test]
fn claude_hooks_install_reuse_update_and_remove_keep_foreign_values_and_the_files_acl() {
    let fixture = Fixture::new(JSON_AGENT);
    let second = fixture.install_reuse_and_update(|companion| {
        let installed = settings(&fixture);
        assert_eq!(installed["model"], "opus");
        assert!(
            installed["hooks"]["Stop"]
                .as_array()
                .unwrap()
                .iter()
                .any(|group| group["hooks"][0]["command"] == "notify done"),
            "the foreign Stop group stays"
        );
        assert_owned_exec_groups(&installed, companion);
    });
    assert_eq!(fixture.apply_for(&second, Action::Remove).status, "removed");
    assert_eq!(
        settings(&fixture),
        serde_json::from_str::<Value>(foreign(JSON_AGENT)).unwrap()
    );
}

#[test]
fn a_foreign_edit_of_a_json_provider_during_the_commit_is_preserved_and_never_replayed() {
    for (agent, ..) in JSON_AGENTS {
        let fixture = Fixture::new(agent);
        let provider = fixture.provider();
        let edited = provider.clone();
        // Windows may refuse the foreign write while the commit holds the file; then there is no race to survive.
        let wrote = std::rc::Rc::new(std::cell::Cell::new(false));
        let flag = wrote.clone();
        let outcome = fixture.install_interrupted(move || {
            flag.set(fs::write(&edited, "{\"model\":\"foreign concurrent edit\"}").is_ok())
        });
        if wrote.get() {
            assert_eq!(outcome.status, "uncertain", "{}", agent.name());
            assert!(!outcome.provider_committed);
            assert_eq!(
                fs::read_to_string(&provider).unwrap(),
                "{\"model\":\"foreign concurrent edit\"}"
            );
        } else {
            assert_eq!(outcome.status, "configured", "{}", agent.name());
        }
    }
}

/// The companion recorded the lifecycle event of `session` in `state`.
fn assert_working(fixture: &Fixture, state: &Path, session: &str) {
    let report = json_output::decode(
        Command::new(&fixture.companion)
            .args(["snapshot", "--limit", "1"])
            .env("LAZYSH_STATE_DIR", state)
            .output()
            .unwrap(),
    );
    assert_eq!(report["sessions"][0]["sessionId"], session);
    assert_eq!(report["sessions"][0]["state"], "working");
}

/// The launcher is a fixture (the real Claude Code has its own ignored case below): it spawns the installed handler's
/// `command` with its `args` and no shell, which is what the documented exec form does on every platform. The
/// companion path has spaces, an apostrophe, `%`, `!`, `^`, `&`, `$` and characters outside the ANSI code page.
#[test]
fn the_installed_claude_handlers_run_the_companion_through_the_exec_form_launcher_fixture() {
    let fixture = Fixture::new(JSON_AGENT);
    // The real companion stands where the stand-in file was, under the same awkward name.
    fs::copy(binary::path(), &fixture.companion).unwrap();
    fixture.apply_current(Action::Install);
    let installed = settings(&fixture);
    assert_owned_exec_groups(&installed, &fixture.companion);
    let state = fixture.root.path().join("state é");
    exec_hook::run(
        &installed["hooks"]["UserPromptSubmit"][0]["hooks"][0],
        &state,
        &serde_json::json!({"hook_event_name":"UserPromptSubmit","session_id":"owned-exec","cwd":"C:\\owned\\project"}),
    );
    assert_working(&fixture, &state, "owned-exec");
}

/// The launcher is a fixture (the real Gemini CLI has its own ignored case below): it runs the installed command the way
/// Gemini CLI's hook runner does on Windows, `powershell -NoProfile -NonInteractive -Command` with the exit
/// code check it appends, so the real PowerShell parses the quoted companion path.
#[test]
fn the_installed_gemini_handler_runs_the_companion_through_the_powershell_launcher_fixture() {
    let fixture = Fixture::new(record::Agent::Gemini);
    fs::copy(binary::path(), &fixture.companion).unwrap();
    fixture.apply_current(Action::Install);
    let installed = settings(&fixture);
    let command = installed["hooks"]["BeforeAgent"][0]["hooks"][0]["command"]
        .as_str()
        .unwrap();
    let state = fixture.root.path().join("state é");
    let mut child = Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command"])
        .arg(format!(
            "{command}; if ($LASTEXITCODE -ne 0) {{ exit $LASTEXITCODE }}"
        ))
        .env("LAZYSH_STATE_DIR", &state)
        .stdin(Stdio::piped())
        .spawn()
        .unwrap();
    let payload = serde_json::json!({"hook_event_name":"BeforeAgent","session_id":"owned-gemini","cwd":"C:\\owned\\project"});
    child
        .stdin
        .take()
        .unwrap()
        .write_all(&serde_json::to_vec(&payload).unwrap())
        .unwrap();
    assert!(child.wait().unwrap().success());
    assert_working(&fixture, &state, "owned-gemini");
}

/// The real Copilot CLI, without an account: CI installs the pinned release and names it in
/// `LAZYSH_TEST_COPILOT_CLI`. Its own launcher starts `exec` from the installed file, under the awkward path.
#[test]
#[ignore = "needs a real GitHub Copilot CLI"]
fn the_real_copilot_cli_runs_the_installed_hooks_of_a_companion_under_an_awkward_path() {
    let cli = PathBuf::from(std::env::var_os("LAZYSH_TEST_COPILOT_CLI").unwrap());
    let fixture = Fixture::new(record::Agent::Copilot);
    fs::copy(binary::path(), &fixture.companion).unwrap();
    fixture.apply_current(Action::Install);
    let state = fixture.root.path().join("state é");
    let project = fixture.root.path().join("project");
    fs::create_dir(&project).unwrap();
    copilot_cli::turn(&cli, &fixture.target.profile, &state, &project);
    let report = snapshot(&fixture.companion, &state);
    assert_eq!(
        report["sessions"][0]["agent"], "GitHub Copilot CLI",
        "{report}"
    );
    assert_eq!(report["sessions"][0]["state"], "done", "{report}");
}

/// Every command in `value`, wherever the provider's format keeps it.
fn commands(value: &Value) -> Vec<String> {
    match value {
        Value::Array(items) => items.iter().flat_map(commands).collect(),
        Value::Object(fields) => fields
            .iter()
            .flat_map(|(key, value)| match value.as_str() {
                Some(command) if key == "command" => vec![command.to_owned()],
                _ => commands(value),
            })
            .collect(),
        _ => Vec::new(),
    }
}

/// For these providers a removal keeps the event names it added, with empty arrays; only Claude Code's are deleted.
fn without_empty_events(mut value: Value) -> Value {
    if let Value::Object(fields) = &mut value {
        fields.retain(|_, field| field.as_array().is_none_or(|items| !items.is_empty()));
        for field in fields.values_mut() {
            *field = without_empty_events(field.take());
        }
    }
    value
}

#[test]
fn shell_provider_hooks_install_reuse_update_and_remove_keep_foreign_values_and_the_files_acl() {
    for (agent, foreign, _) in JSON_AGENTS.into_iter().skip(1) {
        let fixture = Fixture::new(agent);
        let second = fixture.install_reuse_and_update(|companion| {
            let installed = commands(&settings(&fixture));
            assert!(
                installed.contains(&"notify done".to_owned()),
                "{installed:?}"
            );
            let expected = render::entries(agent, companion).unwrap();
            let expected = commands(&expected[0].group);
            let owned = installed.iter().filter(|c| **c != "notify done");
            assert!(owned.clone().count() > 1, "{installed:?}");
            for command in owned {
                assert_eq!(command, &expected[0]);
            }
        });
        assert_eq!(fixture.apply_for(&second, Action::Remove).status, "removed");
        assert_eq!(
            without_empty_events(settings(&fixture)),
            serde_json::from_str::<Value>(foreign).unwrap()
        );
    }
}

/// A fixture whose profile holds only lazysh's hooks, installed for the real companion under the awkward name.
fn installed_for_a_turn(agent: record::Agent, profile: &str) -> (Fixture, PathBuf, PathBuf) {
    let mut fixture = Fixture::new(agent);
    fixture.target.profile = fixture.root.path().join(profile);
    fs::create_dir(&fixture.target.profile).unwrap();
    fs::write(
        fixture.provider(),
        if agent == record::Agent::Cursor {
            r#"{"version":1}"#
        } else {
            "{}"
        },
    )
    .unwrap();
    fs::copy(binary::path(), &fixture.companion).unwrap();
    assert_eq!(fixture.apply_current(Action::Install).status, "configured");
    let state = fixture.root.path().join("state é");
    let project = fixture.root.path().join("project");
    fs::create_dir(&project).unwrap();
    (fixture, state, project)
}

fn assert_reported(fixture: &Fixture, state: &Path, expected: &str) {
    let report = snapshot(&fixture.companion, state);
    let agent = fixture.target.agent.name();
    let reported = report["sessions"][0]["agent"].as_str().unwrap_or_default();
    // The label is the display name ("Cursor CLI" for `cursor`).
    assert!(reported.to_ascii_lowercase().starts_with(agent), "{report}");
    assert_eq!(report["sessions"][0]["state"], expected, "{report}");
}

/// Runs one turn of a real CLI to a successful end, with no input.
fn finish_turn(command: &mut Command) {
    loopback_model::finish(command.stdin(Stdio::null()).spawn().unwrap());
}

/// The real Codex CLI, without an account: CI installs the pinned release and names it in
/// `LAZYSH_TEST_CODEX_CLI`. Its own launcher runs the installed command line; hook trust is bypassed for this
/// one turn, since trusting is the user's review in the interactive interface.
#[test]
#[ignore = "needs a real Codex CLI"]
fn the_real_codex_cli_runs_the_installed_hooks_of_a_companion_under_an_awkward_path() {
    let cli = std::env::var_os("LAZYSH_TEST_CODEX_CLI").unwrap();
    let (fixture, state, project) = installed_for_a_turn(record::Agent::Codex, "codex home é");
    let config = format!(
        "model = \"scripted\"\nmodel_provider = \"loopback\"\n[model_providers.loopback]\nname = \"loopback\"\nbase_url = \"{}\"\nwire_api = \"responses\"\n",
        scripted_model::serve()
    );
    fs::write(fixture.target.profile.join("config.toml"), config).unwrap();
    finish_turn(
        Command::new(cli)
            .args([
                "exec",
                "--skip-git-repo-check",
                "--dangerously-bypass-hook-trust",
                "say ok",
            ])
            .current_dir(&project)
            .env("CODEX_HOME", &fixture.target.profile)
            .env("LAZYSH_STATE_DIR", &state),
    );
    assert_reported(&fixture, &state, "done");
}

/// The real Droid CLI, without an account, named in `LAZYSH_TEST_DROID_CLI`: `droid exec` with a custom
/// loopback model sends the prompt, stop and session-end hooks through its own `cmd` launcher.
#[test]
#[ignore = "needs a real Droid CLI"]
fn the_real_droid_cli_runs_the_installed_hooks_of_a_companion_under_an_awkward_path() {
    let cli = std::env::var_os("LAZYSH_TEST_DROID_CLI").unwrap();
    let (fixture, state, project) = installed_for_a_turn(record::Agent::Droid, ".factory");
    let settings = serde_json::json!({"customModels":[{"model":"scripted","baseUrl":scripted_model::serve(),"apiKey":"unused","provider":"generic-chat-completion-api"}]});
    fs::write(
        fixture.target.profile.join("settings.json"),
        settings.to_string(),
    )
    .unwrap();
    finish_turn(
        Command::new(cli)
            .args(["exec", "-m", "custom:scripted-0", "say ok"])
            .current_dir(&project)
            .env("USERPROFILE", fixture.root.path())
            .env("HOME", fixture.root.path())
            .env("LAZYSH_STATE_DIR", &state)
            .env_remove("FACTORY_API_KEY"),
    );
    assert_reported(&fixture, &state, "done");
}

/// The real Claude Code, without an account: CI installs the pinned release and names it in
/// `LAZYSH_TEST_CLAUDE_CLI`. It spawns the installed `command` and `args` itself, under the awkward path.
#[test]
#[ignore = "needs a real Claude Code"]
fn the_real_claude_code_runs_the_installed_hooks_of_a_companion_under_an_awkward_path() {
    let cli = std::env::var_os("LAZYSH_TEST_CLAUDE_CLI").unwrap();
    let (fixture, state, project) = installed_for_a_turn(JSON_AGENT, "claude config é");
    finish_turn(
        Command::new(cli)
            .args(["-p", "say ok"])
            .current_dir(&project)
            .env("CLAUDE_CONFIG_DIR", &fixture.target.profile)
            .env("ANTHROPIC_BASE_URL", scripted_model::serve_root())
            .env("ANTHROPIC_API_KEY", "sk-ant-synthetic")
            .env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1")
            .env("DISABLE_AUTOUPDATER", "1")
            .env("LAZYSH_STATE_DIR", &state),
    );
    assert_reported(&fixture, &state, "done");
    // The title is the prompt, so the prompt hook arrived too, not only the end of the session.
    assert_eq!(
        snapshot(&fixture.companion, &state)["sessions"][0]["title"],
        "say ok"
    );
}

/// The real Gemini CLI, without an account: CI installs the pinned release and names its `bundle/gemini.js` in
/// `LAZYSH_TEST_GEMINI_CLI`. Its own hook runner starts PowerShell with the installed command line.
#[test]
#[ignore = "needs a real Gemini CLI"]
fn the_real_gemini_cli_runs_the_installed_hooks_of_a_companion_under_an_awkward_path() {
    let cli = std::env::var_os("LAZYSH_TEST_GEMINI_CLI").unwrap();
    let (fixture, state, project) = installed_for_a_turn(record::Agent::Gemini, ".gemini");
    let mut chosen = settings(&fixture);
    chosen["security"] = serde_json::json!({"auth":{"selectedType":"gemini-api-key"}});
    chosen["privacy"] = serde_json::json!({"usageStatisticsEnabled":false});
    chosen["general"] = serde_json::json!({"enableAutoUpdate":false});
    fs::write(fixture.provider(), chosen.to_string()).unwrap();
    finish_turn(
        Command::new("node")
            .arg(cli)
            .args(["-m", "gemini-2.5-flash", "--skip-trust", "-p", "say ok"])
            .current_dir(&project)
            .env("GEMINI_CLI_HOME", fixture.root.path())
            .env("GEMINI_API_KEY", "synthetic")
            .env("GOOGLE_GEMINI_BASE_URL", scripted_model::serve_root())
            .env("GEMINI_CLI_NO_RELAUNCH", "true")
            // On a GitHub runner Gemini CLI withholds unlisted variables, the state directory among them,
            // from its hooks.
            .env_remove("GITHUB_SHA")
            .env_remove("SURFACE")
            .env("LAZYSH_STATE_DIR", &state),
    );
    assert_reported(&fixture, &state, "done");
    assert_eq!(
        snapshot(&fixture.companion, &state)["sessions"][0]["title"],
        "say ok"
    );
}

/// The launcher is a fixture (the real Cursor CLI needs an account) that repeats what its 2026.12.23-045d656
/// bundle does on Windows: the payload goes to a temporary file, which PowerShell pipes into the hook command.
/// The command already starts with `&`, so the bundle uses it as written.
#[test]
fn the_installed_cursor_command_runs_the_companion_through_the_powershell_launcher_fixture() {
    let (fixture, state, project) = installed_for_a_turn(record::Agent::Cursor, ".cursor");
    let command = &settings(&fixture)["hooks"]["beforeSubmitPrompt"][0]["command"];
    let payload = fixture.root.path().join("payload.json");
    let event = serde_json::json!({"hook_event_name":"beforeSubmitPrompt","conversation_id":"owned-cursor","generation_id":"one","workspace_roots":[project]});
    fs::write(&payload, event.to_string()).unwrap();
    let output = Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command"])
        .arg(format!(
            "$OutputEncoding = [System.Text.UTF8Encoding]::new($false); [Console]::InputEncoding = $OutputEncoding; Get-Content -LiteralPath '{}' -Raw -Encoding UTF8 | & {{ $input | {} }}",
            payload.display(),
            command.as_str().unwrap()
        ))
        .env("LAZYSH_STATE_DIR", &state)
        .output()
        .unwrap();
    assert!(
        output.status.success() && output.stderr.is_empty(),
        "{output:?}"
    );
    assert_reported(&fixture, &state, "working");
}

#[test]
fn discovery_finds_agents_through_pathext_and_user_profile_and_offers_setup_only_for_qualified_providers(
) {
    let root = tempfile::tempdir().unwrap();
    let home = root.path().join("home é");
    // A directory name may hold `;`, which a Windows PATH entry quotes.
    let bin = root.path().join("bin; with space");
    fs::create_dir_all(&bin).unwrap();
    for name in [
        "opencode.cmd",
        "amp.EXE",
        "claude.exe",
        "codex.exe",
        "droid.exe",
        "cursor-agent.cmd",
        "aider.exe",
        // Not in PATHEXT, so not something Windows would run by this name.
        "cline",
        "cline.ps1",
        "copilot.cmd",
    ] {
        fs::write(bin.join(name), b"never executed").unwrap();
    }
    for name in [
        ".config\\opencode",
        ".config\\amp",
        ".claude",
        ".cline",
        ".copilot",
    ] {
        fs::create_dir_all(home.join(name)).unwrap();
    }
    let discover = |version: &str| {
        json_output::decode(
            Command::new(binary::path())
                .env_clear()
                .env("USERPROFILE", &home)
                .env("PATH", format!("\"{}\"", bin.display()))
                .env("PATHEXT", ".EXE;.CMD;.PS1x;.TOOLONGEXT")
                .args(["hooks", "discover", "--schema-version", version])
                .output()
                .unwrap(),
        )
    };
    let result = discover("6");
    assert_eq!(result["supported"], true);
    assert_eq!(result["managedSetupSupported"], true);
    assert_eq!(result["truncated"], false);
    let row = |agent: &str| {
        result["agents"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["agent"] == agent)
            .unwrap_or_else(|| panic!("{agent} is not listed: {result}"))
    };
    for (agent, setup, executable) in [
        ("opencode", "managed", "opencode.cmd"),
        ("amp", "managed", "amp.exe"),
        ("claude", "managed", "claude.exe"),
        ("copilot", "managed", "copilot.cmd"),
        ("codex", "managed", "codex.exe"),
        ("droid", "managed", "droid.exe"),
        ("cursor", "managed", "cursor-agent.cmd"),
        ("aider", "healthOnly", "aider.exe"),
    ] {
        let row = row(agent);
        assert_eq!(row["setup"], setup, "{agent}");
        assert!(
            row["executable"]["path"]
                .as_str()
                .unwrap()
                .to_lowercase()
                .ends_with(&format!(
                    "{}\\{executable}",
                    bin.file_name().unwrap().to_str().unwrap()
                )),
            "{agent}: {row}"
        );
    }
    assert!(row("cline")["executable"].is_null());
    assert_eq!(row("cline")["setup"], "managed");
    for (agent, profile) in [
        ("opencode", home.join(".config").join("opencode")),
        ("amp", home.join(".config").join("amp")),
        ("claude", home.join(".claude")),
        ("cline", home.join(".cline")),
        ("copilot", home.join(".copilot")),
    ] {
        assert_eq!(
            row(agent)["profiles"][0],
            serde_json::json!({"path":profile,"source":"USERPROFILE","state":"directory"}),
            "{agent}"
        );
    }
    // Schema 1 predates Amp setup, so Amp stays manual there; no schema offers a provider Windows does not qualify.
    assert_eq!(
        discover("1")["agents"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["agent"] == "amp")
            .unwrap()["setup"],
        "manual"
    );
    for agent in ["kimi", "grok", "antigravity"] {
        assert!(
            result["agents"]
                .as_array()
                .unwrap()
                .iter()
                .all(|row| row["agent"] != agent || row["setup"] != "managed"),
            "{agent}"
        );
    }
}
