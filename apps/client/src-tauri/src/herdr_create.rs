//! Explicit agent launch and Git worktree creation in a Herdr, tmux, rmux or Zellij session, or in a new terminal session when there is none.
//!
//! Every remote step is an exact argv run by `sh` as `"$@"`; the SSH login
//! shell parses each element as one quoted word and nothing else (see
//! [`script`]), and nothing is typed into an existing pane. An agent starts
//! only after the renderer showed this plan and the user confirmed it: through
//! `herdr agent start` in a new workspace's root pane, as the argv of a new tmux or
//! rmux window (`new-window`) or as the argv of a new Zellij pane (`run`). On this device a Herdr
//! plan runs the same argv directly, never through a shell. With no multiplexer the last step is the
//! argv of a new SSH terminal (`terminal`).
use crate::app_lock::AccessLease;
#[cfg(desktop)]
use crate::host::Cmd;
use crate::local::LocalState;
use crate::multiplexer::{tmux_word, Entry, MultiplexerKind};
use crate::ssh::{quote, AppState, Result, Session, SshError};
use crate::tmux_server::TmuxServer;
use serde::{Deserialize, Serialize};
use std::time::Duration;
use tauri::State;

const STATUS_MARK: &str = "lazysh-status:";
const OUTPUT_LIMIT: usize = 256 * 1024;
const MESSAGE_LIMIT: usize = 2000;
const AGENT_START_MS: u64 = 60_000;
/// Shown in a plan in place of the root pane ID that only exists after creation.
pub(crate) const NEW_PANE: &str = "<new-workspace-pane>";

/// Herdr 0.9.3 to 0.9.5 `agent start --kind` labels and their canonical executables.
/// `prompt` marks CLIs whose first positional argument is an initial prompt.
const AGENTS: &[(&str, &str, &str, bool)] = &[
    ("codex", "codex", "Codex", true),
    ("claude", "claude", "Claude Code", true),
    ("opencode", "opencode", "OpenCode", false),
    ("gemini", "gemini", "Gemini CLI", false),
    ("cursor", "cursor-agent", "Cursor Agent", false),
    ("copilot", "copilot", "GitHub Copilot CLI", false),
    ("droid", "droid", "Factory Droid", false),
    ("amp", "amp", "Amp", false),
    ("cline", "cline", "Cline", false),
    ("kimi", "kimi", "Kimi CLI", false),
    ("kiro", "kiro-cli", "Kiro CLI", false),
    ("qwen", "qwen", "Qwen Code", false),
    ("grok", "grok", "Grok", false),
    ("pi", "pi", "Pi", false),
    ("devin", "devin", "Devin", false),
    ("agy", "agy", "Antigravity", false),
    ("hermes", "hermes", "Hermes", false),
    ("kilo", "kilo", "Kilo Code", false),
    ("qodercli", "qodercli", "Qoder CLI", false),
    ("letta", "letta", "Letta Code", false),
    ("omp", "omp", "OmP", false),
    ("mastracode", "mastracode", "Mastra Code", false),
    ("maki", "maki", "Maki", false),
    ("muse", "muse", "Muse", false),
];

fn invalid(message: &str) -> SshError {
    SshError::new("invalid_target", message)
}
fn agent(kind: &str) -> Result<(&'static str, &'static str, bool)> {
    AGENTS
        .iter()
        .find(|row| row.0 == kind)
        .map(|row| (row.0, row.1, row.3))
        .ok_or_else(|| invalid("Unsupported agent kind"))
}

/// Free text is single-line, bounded and free of backslashes, so the plan's
/// POSIX-quoted command stays a faithful copy-paste of what runs.
pub(crate) fn text(value: &str, max: usize, message: &str) -> Result<()> {
    if value.trim().is_empty()
        || value.len() > max
        || value.chars().any(char::is_control)
        || value.contains('\\')
    {
        return Err(invalid(message));
    }
    Ok(())
}
pub(crate) fn absolute_path(value: &str) -> Result<()> {
    text(value, 4096, "Enter an absolute directory path")?;
    if !value.starts_with('/')
        || value
            .split('/')
            .skip(1)
            .any(|part| matches!(part, "." | ".."))
    {
        return Err(invalid("Enter an absolute directory path without . or .."));
    }
    Ok(())
}
/// `git check-ref-format --branch` rules, without consulting the repository.
pub(crate) fn branch(value: &str) -> Result<()> {
    let bad = || invalid("Enter a valid Git branch name");
    if value.is_empty() || value.len() > 200 || value == "HEAD" || value == "@" {
        return Err(bad());
    }
    if value.starts_with('-')
        || value.starts_with('/')
        || value.ends_with('/')
        || value.ends_with('.')
        || value.contains("..")
        || value.contains("//")
        || value.contains("@{")
        || value
            .chars()
            .any(|c| c.is_control() || " ~^:?*[\\".contains(c))
        || value
            .split('/')
            .any(|part| part.starts_with('.') || part.ends_with(".lock"))
    {
        return Err(bad());
    }
    Ok(())
}
pub(crate) fn base(value: &str) -> Result<()> {
    text(value, 256, "Enter a valid base revision")?;
    if value.starts_with('-') || value.chars().any(char::is_whitespace) {
        return Err(invalid("Enter a valid base revision"));
    }
    Ok(())
}
fn agent_name(value: &str) -> Result<()> {
    let mut bytes = value.bytes();
    if value.len() > 32
        || !bytes.next().is_some_and(|b| b.is_ascii_lowercase())
        || !bytes.all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_')
    {
        return Err(invalid("Invalid Herdr agent name"));
    }
    Ok(())
}
pub(crate) fn server(value: &str) -> Result<()> {
    crate::multiplexer::validate_text(value, 200, "Invalid Herdr name or path")
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum Target {
    Directory {
        label: String,
        directory: String,
        /// Create a missing folder (`mkdir -p`) instead of requiring it to exist.
        #[serde(default)]
        create: bool,
    },
    Worktree {
        repository: String,
        branch: String,
        base: String,
        path: String,
    },
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AgentRequest {
    kind: String,
    name: String,
    #[serde(default)]
    prompt: Option<String>,
    /// The person's own arguments (and the agent's YOLO flag when they chose it), one argv word each.
    #[serde(default)]
    args: Vec<String>,
    /// The ID of an earlier session to continue with the agent's own resume command
    /// (Claude Code and Codex); it replaces the prompt.
    #[serde(default)]
    resume: Option<String>,
}
/// Where a Herdr launch puts the agent: the root pane of a new workspace (the default) or of a
/// new tab in a workspace that already exists. tmux and Zellij have no such choice.
#[derive(Debug, Deserialize, Default)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum Placement {
    #[default]
    Workspace,
    Tab {
        workspace: String,
    },
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreateRequest {
    target: Target,
    #[serde(default)]
    placement: Placement,
    #[serde(default)]
    agent: Option<AgentRequest>,
    /// A new terminal session only: the random identifier exported as `LAZYSH_TERMINAL` to the agent, which the
    /// companion's hooks report as the pane identity so the Agent view can tell which report is this terminal's.
    #[serde(default)]
    terminal_id: Option<String>,
}
impl CreateRequest {
    pub(crate) fn terminal_id(&self) -> Option<&str> {
        self.terminal_id.as_deref()
    }
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Step {
    stage: &'static str,
    argv: Vec<String>,
    command: String,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    steps: Vec<Step>,
}
fn step(stage: &'static str, argv: Vec<String>) -> Step {
    let command = argv.iter().map(|a| quote(a)).collect::<Vec<_>>().join(" ");
    Step {
        stage,
        argv,
        command,
    }
}
pub(crate) fn args(values: &[&str]) -> Vec<String> {
    values.iter().map(|v| (*v).to_owned()).collect()
}

/// Where a launch runs: a multiplexer session, or a new terminal session when there is none.
pub(crate) enum Host<'a> {
    Herdr(&'a str),
    Tmux(&'a str, TmuxServer),
    Zellij(&'a str),
    Terminal,
}
impl<'a> Host<'a> {
    /// A launch needs the session a terminal is attached to, so it never creates
    /// one. Given the SSH session, tmux uses the server that terminal is bound to.
    pub(crate) fn of(entry: &'a Entry, session: Option<&Session>) -> Result<Self> {
        Self::resolved(entry, |entry| match session {
            Some(session) => crate::tmux_server::for_session(
                &session.bindings,
                entry.tmux_server.as_deref(),
                entry.kind.binary(),
            ),
            None => entry.server(),
        })
    }
    /// The same for a local terminal: tmux uses the server `attached` names, else the entry's own.
    #[cfg(desktop)]
    fn of_local(entry: &'a Entry, attached: Option<TmuxServer>) -> Result<Self> {
        Self::resolved(entry, |entry| {
            TmuxServer::attached_or(attached, entry.tmux_server.as_deref(), entry.kind.binary())
        })
    }
    fn resolved(
        entry: &'a Entry,
        server: impl FnOnce(&Entry) -> Result<TmuxServer>,
    ) -> Result<Self> {
        entry.validate()?;
        if entry.create_if_missing {
            return Err(invalid("Start agents in an existing multiplexer session"));
        }
        Ok(match entry.kind {
            MultiplexerKind::Herdr => Self::Herdr(&entry.name),
            MultiplexerKind::Tmux | MultiplexerKind::Rmux => {
                Self::Tmux(&entry.name, server(entry)?)
            }
            MultiplexerKind::Zellij => Self::Zellij(&entry.name),
            MultiplexerKind::Rex => return Err(invalid("Rex cannot start agents")),
        })
    }
}
/// Agent arguments are argv words, never a shell string: bounded, single-line and free of
/// backslashes like a prompt, so the plan's quoted command is a faithful copy of what runs.
fn agent_args(values: &[String]) -> Result<()> {
    if values.len() > 32 {
        return Err(invalid("Use at most 32 agent arguments"));
    }
    values.iter().try_for_each(|value| {
        text(
            value,
            512,
            "Enter agent arguments of up to 512 bytes, without line breaks, control characters or backslashes",
        )
    })
}

struct Validated<'a> {
    label: &'a str,
    directory: &'a str,
    /// Create the directory (`mkdir -p`) before anything starts in it.
    create: bool,
    worktree: Option<[&'a str; 4]>,
    /// Kind, executable, name and the words after the arguments: a prompt or a resume command.
    agent: Option<(&'static str, &'static str, &'a str, Vec<&'a str>)>,
    /// The agent's arguments, which go between its executable and its prompt.
    agent_args: &'a [String],
}
/// The agent's own words to continue an earlier session: Claude Code `--resume <id>`, Codex `resume <id>`.
fn resume_words<'a>(kind: &str, id: &'a str) -> Result<Vec<&'a str>> {
    let mut bytes = id.bytes();
    // The first character is not `-`, so the ID can never be read as an option.
    if !(8..=64).contains(&id.len())
        || !bytes.next().is_some_and(|b| b.is_ascii_alphanumeric())
        || !bytes.all(|b| b.is_ascii_alphanumeric() || b == b'-')
    {
        return Err(invalid("Enter the ID of an earlier session"));
    }
    match kind {
        "claude" => Ok(vec!["--resume", id]),
        "codex" => Ok(vec!["resume", id]),
        _ => Err(invalid("This agent cannot resume an earlier session")),
    }
}
/// `multiline` lets a prompt hold line breaks and tabs: only an argv word of a
/// tmux or Zellij launch carries them verbatim; Herdr's `agent start` takes one line.
fn validate(request: &CreateRequest, multiline: bool) -> Result<Validated<'_>> {
    validate_paths(request, multiline, absolute_path)
}
fn validate_paths(
    request: &CreateRequest,
    multiline: bool,
    validate_path: fn(&str) -> Result<()>,
) -> Result<Validated<'_>> {
    let (label, directory, create, worktree) = match &request.target {
        Target::Directory {
            label,
            directory,
            create,
        } => {
            text(label, 200, "Enter a workspace label")?;
            validate_path(directory)?;
            (label.as_str(), directory.as_str(), *create, None)
        }
        Target::Worktree {
            repository,
            branch: name,
            base: revision,
            path: worktree_path,
        } => {
            validate_path(repository)?;
            branch(name)?;
            base(revision)?;
            validate_path(worktree_path)?;
            (
                name.as_str(),
                worktree_path.as_str(),
                false,
                Some([
                    repository.as_str(),
                    name.as_str(),
                    worktree_path.as_str(),
                    revision.as_str(),
                ]),
            )
        }
    };
    let agent = match &request.agent {
        None => None,
        Some(value) => {
            let (kind, executable, prompts) = agent(&value.kind)?;
            agent_name(&value.name)?;
            agent_args(&value.args)?;
            let prompt = value.prompt.as_deref().filter(|p| !p.trim().is_empty());
            let mut words = vec![];
            if let Some(id) = value.resume.as_deref() {
                if prompt.is_some() {
                    return Err(invalid("A resumed session takes no initial prompt"));
                }
                words = resume_words(kind, id)?;
            } else if let Some(prompt) = prompt {
                if !prompts {
                    return Err(invalid("This agent does not accept an initial prompt"));
                }
                let (checked, message) = if multiline {
                    (
                        prompt.replace(['\n', '\t'], " "),
                        "Enter a prompt without control characters or backslashes",
                    )
                } else {
                    (
                        prompt.to_owned(),
                        "Enter a single-line prompt without backslashes",
                    )
                };
                text(&checked, 2000, message)?;
                if prompt.starts_with('-') {
                    return Err(invalid("A prompt cannot start with -"));
                }
                words.push(prompt);
            }
            Some((kind, executable, value.name.as_str(), words))
        }
    };
    Ok(Validated {
        label,
        directory,
        create,
        worktree,
        agent,
        agent_args: request.agent.as_ref().map_or(&[], |value| &value.args),
    })
}

pub(crate) fn windows_launch_path(value: &str) -> Result<()> {
    let bytes = value.as_bytes();
    if bytes.len() > 4096
        || !matches!(bytes, [drive, b':', b'\\' | b'/', ..] if drive.is_ascii_alphabetic())
        || value.chars().any(char::is_control)
        || value[3..].contains([':', '*', '?', '<', '>', '"', '|'])
        || value[3..]
            .split(['\\', '/'])
            .any(|part| matches!(part, "." | ".."))
    {
        return Err(invalid(
            "Enter an absolute Windows drive path without . or ..",
        ));
    }
    Ok(())
}

#[cfg(any(windows, test))]
#[derive(Debug)]
pub(crate) struct WindowsTerminalLaunch<'a> {
    pub(crate) directory: &'a str,
    pub(crate) executable: &'static str,
    pub(crate) args: Vec<&'a str>,
    pub(crate) terminal_id: Option<&'a str>,
    pub(crate) create: bool,
    pub(crate) worktree: Option<[&'a str; 4]>,
    pub(crate) has_shim_options: bool,
}

#[cfg(any(windows, test))]
pub(crate) fn windows_terminal_launch(
    request: &CreateRequest,
) -> Result<WindowsTerminalLaunch<'_>> {
    let valid = validate_paths(request, true, windows_launch_path)?;
    if !matches!(request.placement, Placement::Workspace) {
        return Err(invalid("Only Herdr starts an agent in a tab"));
    }
    let (_, executable, _, words) = valid
        .agent
        .ok_or_else(|| invalid("Choose an agent to start"))?;
    let terminal_id = request.terminal_id.as_deref();
    if terminal_id.is_some_and(|id| !valid_terminal_id(id)) {
        return Err(invalid("Invalid terminal identifier"));
    }
    Ok(WindowsTerminalLaunch {
        directory: valid.directory,
        executable,
        args: valid
            .agent_args
            .iter()
            .map(String::as_str)
            .chain(words)
            .collect(),
        terminal_id,
        create: valid.create,
        worktree: valid.worktree,
        has_shim_options: request.agent.as_ref().is_some_and(|agent| {
            !agent.args.is_empty()
                || agent.resume.is_some()
                || agent
                    .prompt
                    .as_ref()
                    .is_some_and(|prompt| !prompt.trim().is_empty())
        }),
    })
}

fn valid_terminal_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

#[cfg(windows)]
pub(crate) fn windows_launch_program(
    state: &LocalState,
    launch: &WindowsTerminalLaunch<'_>,
) -> Result<crate::native_program::WindowsAgentProgram> {
    let (path, pathext) = crate::local::windows_launch_env(state);
    let program =
        crate::native_program::windows_agent_program(&path, pathext.as_deref(), launch.executable)
            .map_err(|error| invalid(&error))?;
    if program.shim.is_some() && launch.has_shim_options {
        return Err(invalid(
            "Windows command shims cannot launch with agent arguments, a prompt, or a conversation identifier",
        ));
    }
    Ok(program)
}

#[cfg(windows)]
fn windows_plan(state: &LocalState, request: &CreateRequest) -> Result<Plan> {
    let launch = windows_terminal_launch(request)?;
    let program = windows_launch_program(state, &launch)?;
    let path = program.path.to_string_lossy();
    let native_step = |stage, argv: Vec<String>| Step {
        stage,
        command: argv
            .iter()
            .map(|word| format!("{word:?}"))
            .collect::<Vec<_>>()
            .join(" "),
        argv,
    };
    let mut steps = vec![native_step("agentCheck", args(&[&path]))];
    if let Some(worktree) = launch.worktree {
        steps.push(native_step("worktree", args(&worktree_words(worktree))));
    } else {
        steps.push(native_step(
            if launch.create {
                "folder"
            } else {
                "folderCheck"
            },
            args(&[launch.directory]),
        ));
    }
    let mut argv = args(&[&path]);
    if program.shim.is_none() {
        argv.extend(args(&launch.args));
    }
    steps.push(native_step("terminal", argv));
    Ok(Plan { steps })
}

fn worktree_words([repository, branch, path, base]: [&str; 4]) -> [&str; 10] {
    [
        "git", "-C", repository, "worktree", "add", "-b", branch, "--", path, base,
    ]
}

fn plan_steps(host: &Host, request: &CreateRequest, pane: &str) -> Result<Vec<Step>> {
    let valid = validate(request, !matches!(host, Host::Herdr(_)))?;
    if let Host::Herdr(name) = host {
        server(name)?;
    }
    // A tmux or Zellij launch is the agent's own argv: `executable [arguments] [prompt | resume words]`.
    let launch = match (host, &valid.agent) {
        (Host::Herdr(_), _) => vec![],
        (_, None) => return Err(invalid("Choose an agent to start")),
        (_, Some((_, executable, _, words))) => {
            let mut argv = vec![*executable];
            argv.extend(valid.agent_args.iter().map(String::as_str));
            argv.extend(words.iter().copied());
            argv.into_iter().map(str::to_owned).collect()
        }
    };
    let tab = match (&request.placement, host) {
        (Placement::Workspace, _) => None,
        (Placement::Tab { workspace }, Host::Herdr(_))
            if lazysh_common::valid_herdr_id(workspace, None) =>
        {
            Some(workspace.as_str())
        }
        (Placement::Tab { .. }, Host::Herdr(_)) => {
            return Err(invalid("Choose a workspace of this Herdr session"))
        }
        (Placement::Tab { .. }, _) => return Err(invalid("Only Herdr starts an agent in a tab")),
    };
    let terminal_id = match (host, request.terminal_id.as_deref()) {
        (_, None) => None,
        (Host::Terminal, Some(id)) if valid_terminal_id(id) => Some(id),
        _ => return Err(invalid("Invalid terminal identifier")),
    };
    let mut steps = vec![];
    // A missing agent fails before anything exists on the host.
    if let Some((_, executable, _, _)) = &valid.agent {
        steps.push(step(
            "agentCheck",
            args(&["command", "-v", "--", executable]),
        ));
    }
    if valid.create {
        steps.push(step(
            "folder",
            args(&["mkdir", "-p", "--", valid.directory]),
        ));
    } else if valid.worktree.is_none() && !matches!(host, Host::Herdr(_)) {
        // tmux and Zellij fall back to another directory for a start directory that does not exist,
        // and a terminal would only print the `cd` error.
        // The path is absolute, so `test` cannot read it as an operator (it takes no `--`).
        steps.push(step("folderCheck", args(&["test", "-d", valid.directory])));
    }
    if let Some(worktree) = valid.worktree {
        steps.push(step("worktree", args(&worktree_words(worktree))));
    }
    let name = match host {
        Host::Herdr(name) => name,
        Host::Tmux(session, server) => {
            let mut argv = server.argv();
            argv.extend(args(&[
                "new-window",
                "-P",
                "-F",
                "#{pane_id}",
                "-t",
                &tmux_word(&format!("={session}:")),
                "-n",
                &tmux_word(&server.binary().literal_name(valid.label)),
                "-c",
                &tmux_word(&server.binary().literal_directory(valid.directory)),
                "--",
            ]));
            argv.extend(launch.iter().map(|word| tmux_word(word)));
            steps.push(step("window", argv));
            return Ok(steps);
        }
        Host::Zellij(session) => {
            let mut argv = args(&[
                "zellij",
                &format!("--session={session}"),
                "run",
                &format!("--cwd={}", valid.directory),
                &format!("--name={}", valid.label),
                "--",
            ]);
            argv.extend(launch);
            steps.push(step("pane", argv));
            return Ok(steps);
        }
        Host::Terminal => {
            steps.push(step(
                "terminal",
                terminal_argv(valid.directory, terminal_id, launch),
            ));
            return Ok(steps);
        }
    };
    let mut create = args(&["herdr", "--session", name]);
    match tab {
        Some(workspace) => create.extend(args(&[
            "tab",
            "create",
            "--no-focus",
            "--workspace",
            workspace,
        ])),
        None => create.extend(args(&["workspace", "create", "--no-focus"])),
    }
    create.extend(args(&["--label", valid.label, "--cwd", valid.directory]));
    steps.push(step(
        if tab.is_some() { "tab" } else { "workspace" },
        create,
    ));
    if let Some((kind, _, agent, words)) = &valid.agent {
        let timeout = AGENT_START_MS.to_string();
        let mut argv = args(&[
            "herdr",
            "--session",
            name,
            "agent",
            "start",
            agent,
            "--kind",
            kind,
            "--pane",
            pane,
            "--timeout",
            &timeout,
        ]);
        let trailing: Vec<&str> = valid
            .agent_args
            .iter()
            .map(String::as_str)
            .chain(words.iter().copied())
            .collect();
        if !trailing.is_empty() {
            argv.push("--".to_owned());
            argv.extend(trailing.into_iter().map(str::to_owned));
        }
        steps.push(step("agent", argv));
    }
    Ok(steps)
}

/// Changes into the folder, then becomes the agent: the folder and every agent word are separate
/// arguments of `sh`, so none is parsed as shell syntax.
const TERMINAL_WRAPPER: &str = r#"cd "$1" && shift && exec "$@""#;
/// With an `id`, the agent starts under `env LAZYSH_TERMINAL=<id>`, so its hooks report `lazysh:<id>`.
fn terminal_argv(directory: &str, id: Option<&str>, launch: Vec<String>) -> Vec<String> {
    let mut argv = args(&["sh", "-c", TERMINAL_WRAPPER, "sh", directory]);
    if let Some(id) = id {
        argv.extend(args(&["env", &format!("LAZYSH_TERMINAL={id}")]));
    }
    argv.extend(launch);
    argv
}
/// The command of the new SSH terminal that runs a no-multiplexer launch, which the login shell
/// reads as one [`login_word`] per argv element. It is built here from the validated request, never
/// taken from the renderer.
pub(crate) fn terminal_command(request: &CreateRequest) -> Result<String> {
    Ok(terminal_words(request)?
        .iter()
        .map(|word| login_word(word))
        .collect::<Vec<_>>()
        .join(" "))
}
/// The argv of the no-multiplexer launch's last step, for a local terminal that starts it directly.
pub(crate) fn terminal_words(request: &CreateRequest) -> Result<Vec<String>> {
    plan_steps(&Host::Terminal, request, NEW_PANE)?
        .into_iter()
        .find(|step| step.stage == "terminal")
        .map(|step| step.argv)
        .ok_or_else(|| invalid("Choose an agent to start"))
}

/// `argv` run by a login `sh`. `wsl.exe -e` has no login `PATH`, so without it a distribution's agent in
/// `~/.local/bin` is neither found nor started.
// shortcut: reads `/etc/profile` and `~/.profile` only; run the user's own shell if a PATH set just for bash or zsh matters.
pub(crate) fn in_login_shell(argv: &[String]) -> Vec<String> {
    login_sh(r#""$@""#, argv)
}
/// `script` run by a login `sh` with `argv` as its positional parameters.
fn login_sh(script: &str, argv: &[String]) -> Vec<String> {
    let mut words = args(&["sh", "-lc", script, "sh"]);
    words.extend_from_slice(argv);
    words
}
/// A [`Remote`] whose steps see the login `PATH`, and so does the agent in a pane they create: a tmux window takes its
/// client's `PATH`, while a Herdr or Zellij pane starts with its server's and has to be given the login one.
struct LoginShell<R>(R);
impl<R: Remote> Remote for LoginShell<R> {
    async fn run(&mut self, argv: &[String], timeout: Duration) -> Result<Output> {
        let mut argv = argv.to_vec();
        let mut script = r#""$@""#;
        match argv.first().map(String::as_str) {
            // `herdr --session <name> workspace|tab create`
            Some("herdr") if argv.get(4).is_some_and(|word| word == "create") => {
                script = r#""$@" --env "PATH=$PATH""#;
            }
            Some("zellij") => {
                if let Some(end) = argv.iter().position(|word| word == "--") {
                    argv.splice(end + 1..end + 1, login_sh(r#"exec "$@""#, &[]));
                }
            }
            _ => {}
        }
        self.0.run(&login_sh(script, &argv), timeout).await
    }
}

/// One completed step: combined output and exit status.
pub(crate) struct Output {
    pub(crate) status: i32,
    pub(crate) text: String,
}
/// Where steps run. `OnHost` is the one implementation the commands use; the tests put a
/// scripted or lossy host behind the same seam.
pub(crate) trait Remote {
    async fn run(&mut self, argv: &[String], timeout: Duration) -> Result<Output>;
}
/// One word that POSIX shells (sh, dash, bash, zsh, ksh) and fish all read as
/// exactly `value`: single quotes hold everything except `'` and `\`, which go
/// in double quotes (`"'"`, `"\\"`), the only forms both families parse alike.
/// Fish treats `\'` and `\\` inside single quotes as escapes, so POSIX `'\''`
/// quoting is not exact there.
pub(crate) fn login_word(value: &str) -> String {
    let mut word = String::from("'");
    for c in value.chars() {
        match c {
            '\'' => word.push_str("'\"'\"'"),
            '\\' => word.push_str("'\"\\\\\"'"),
            c => word.push(c),
        }
    }
    word.push('\'');
    word
}
/// The SSH exec channel hands this string to the user's login shell, which
/// parses it exactly once: a fixed wrapper and each argv element as its own
/// [`login_word`]. `sh` then runs the argv as `"$@"`, so no element is ever
/// parsed as shell syntax, and appends the exit status.
///
/// `prelude` is whole lines of `sh` that run first and make `herdr` mean the connection's Herdr.
pub(crate) fn script(prelude: &str, argv: &[String]) -> String {
    let wrapper = format!("{prelude}\"$@\" 2>&1; s=$?; echo; echo {STATUS_MARK}$s");
    let mut command = format!("sh -c {} sh", login_word(&wrapper));
    for arg in argv {
        command.push(' ');
        command.push_str(&login_word(arg));
    }
    command
}
/// Lines that make every step of a plan run as `backend`. An unusable managed Herdr ends a step with
/// status 127 and a message instead of running anything.
fn prelude(backend: crate::herdr_backend::HerdrBackend, positive_unix: bool) -> Result<String> {
    backend.prelude(
        positive_unix,
        &format!("echo 'lazysh: the managed Herdr is not installed on this host'; echo; echo {STATUS_MARK}127; exit 0"),
    )
}
fn parse_status(raw: &str) -> Result<Output> {
    let invalid = || SshError::new("invalid_output", "Remote command status is missing");
    let body = raw.strip_suffix('\n').ok_or_else(invalid)?;
    let (text, status) = body
        .rsplit_once(&format!("\n{STATUS_MARK}"))
        .ok_or_else(invalid)?;
    Ok(Output {
        status: status.parse().map_err(|_| invalid())?,
        text: text.to_owned(),
    })
}
/// Host output stays verbatim but bounded and free of terminal controls.
pub(crate) fn bounded(message: &str) -> String {
    let clean: String = message
        .trim()
        .chars()
        .map(|c| if c.is_control() && c != '\n' { ' ' } else { c })
        .collect();
    if clean.chars().count() <= MESSAGE_LIMIT {
        return clean;
    }
    let mut short: String = clean.chars().take(MESSAGE_LIMIT).collect();
    short.push('…');
    short
}
pub(crate) fn failed(output: &Output) -> String {
    let message = herdr_error(&output.text).unwrap_or_else(|| bounded(&output.text));
    if message.is_empty() {
        format!("Exited with status {}", output.status)
    } else {
        message
    }
}
pub(crate) fn json(text: &str) -> Option<serde_json::Value> {
    let text = text.trim();
    serde_json::from_str(text).ok().or_else(|| {
        text.lines()
            .rev()
            .find_map(|line| serde_json::from_str(line.trim()).ok())
    })
}
fn herdr_error(text: &str) -> Option<String> {
    let value = json(text)?;
    let error = value.get("error")?;
    let code = error
        .get("code")
        .and_then(|v| v.as_str())
        .unwrap_or("error");
    let message = error.get("message").and_then(|v| v.as_str()).unwrap_or("");
    Some(bounded(&format!("{code}: {message}")))
}

#[derive(Debug, Serialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Failure {
    pub(crate) stage: &'static str,
    pub(crate) message: String,
}
#[derive(Debug, Serialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Outcome {
    #[serde(skip_serializing_if = "Option::is_none")]
    folder: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    worktree: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    workspace_id: Option<String>,
    /// Set instead of a new workspace when the agent went into a tab of an existing one.
    #[serde(skip_serializing_if = "Option::is_none")]
    tab_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pane_id: Option<String>,
    /// The terminal Herdr reported for the started agent: with `pane_id`, the one runtime the launch made.
    #[serde(skip_serializing_if = "Option::is_none")]
    terminal_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    agent: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    failure: Option<Failure>,
}
fn created(text: &str) -> Option<(String, String)> {
    let value = json(text)?;
    let result = value.get("result")?;
    if result.get("type")?.as_str()? != "workspace_created" {
        return None;
    }
    let workspace = result.pointer("/workspace/workspace_id")?.as_str()?;
    let pane = result.pointer("/root_pane/pane_id")?.as_str()?;
    (lazysh_common::valid_herdr_id(workspace, None)
        && lazysh_common::valid_herdr_id(pane, Some('p'))
        && pane.split(':').next() == Some(workspace))
    .then(|| (workspace.to_owned(), pane.to_owned()))
}
/// The new tab's ID and root pane from a `tab_created` reply, which must belong to `workspace`.
fn tab_created(text: &str, workspace: &str) -> Option<(String, String)> {
    let value = json(text)?;
    let result = value.get("result")?;
    if result.get("type")?.as_str()? != "tab_created" {
        return None;
    }
    let tab = result.pointer("/tab/tab_id")?.as_str()?;
    let pane = result.pointer("/root_pane/pane_id")?.as_str()?;
    (result.pointer("/tab/workspace_id")?.as_str()? == workspace
        && lazysh_common::valid_herdr_id(tab, Some('t'))
        && lazysh_common::valid_herdr_id(pane, Some('p'))
        && pane.split(':').next() == Some(workspace))
    .then(|| (tab.to_owned(), pane.to_owned()))
}
/// The agent a reply of `result_type` names `name`, as its (bounded) terminal and the pane that terminal is in.
fn agent_of(text: &str, result_type: &str, name: &str) -> Option<(String, String, String)> {
    let value = json(text)?;
    let field = |key| value.pointer(&format!("/result/agent/{key}"))?.as_str();
    let terminal = field("terminal_id")?;
    (value.pointer("/result/type")?.as_str()? == result_type
        && field("name")? == name
        && !terminal.is_empty()
        && terminal.len() <= 64
        && terminal
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b":-_".contains(&b)))
    .then(|| {
        (
            terminal.to_owned(),
            field("pane_id").unwrap_or("").to_owned(),
            field("agent").unwrap_or("").to_owned(),
        )
    })
}
fn started(text: &str, name: &str) -> bool {
    json(text).is_some_and(|value| {
        value.pointer("/result/type").and_then(|v| v.as_str()) == Some("agent_started")
            && value.pointer("/result/agent/name").and_then(|v| v.as_str()) == Some(name)
    })
}

/// A start without arguments, prompt or resume of an agent that waits at its own first screen.
fn is_blank_managed_start(agent: &AgentRequest) -> bool {
    matches!(agent.kind.as_str(), "claude" | "codex")
        && agent.prompt.is_none()
        && agent.resume.is_none()
        && agent.args.is_empty()
}
/// `herdr agent start` answers `agent_not_ready` while the new agent waits at a startup choice (folder trust, login),
/// though the agent runs in the pane. Only that answer of a blank start is looked at again.
fn waits_at_startup(output: &Output, request: &CreateRequest) -> bool {
    request.agent.as_ref().is_some_and(is_blank_managed_start)
        && json(&output.text).and_then(|value| {
            value
                .pointer("/error/code")?
                .as_str()
                .map(|code| code == "agent_not_ready")
        }) == Some(true)
}
/// The new tmux (`%<n>`) or Zellij (`terminal_<n>`) pane as the last line of a
/// launch reply, which merges stderr into stdout.
fn new_pane(text: &str, prefix: &str) -> Option<String> {
    let line = text
        .lines()
        .rev()
        .find(|line| !line.trim().is_empty())?
        .trim();
    let number = line.strip_prefix(prefix)?;
    (!number.is_empty() && number.len() < 20 && number.bytes().all(|b| b.is_ascii_digit()))
        .then(|| line.to_owned())
}

/// Runs the confirmed plan. A failure before the worktree, workspace, window or
/// pane exists is an error (nothing was created); later failures are reported
/// with what already exists, which is kept as-is: no worktree, branch or
/// workspace is removed automatically.
pub(crate) async fn execute(
    remote: &mut impl Remote,
    host: &Host<'_>,
    request: &CreateRequest,
) -> Result<Outcome> {
    let mut steps = plan_steps(host, request, NEW_PANE)?;
    let mut outcome = Outcome::default();
    let fail = |stage, message: String, outcome: Outcome, first: bool| {
        if first {
            Err(SshError::new("remote_command_failed", message))
        } else {
            Ok(Outcome {
                failure: Some(Failure { stage, message }),
                ..outcome
            })
        }
    };
    for index in 0..steps.len() {
        let first = outcome.folder.is_none()
            && outcome.worktree.is_none()
            && outcome.workspace_id.is_none();
        let stage = steps[index].stage;
        // The caller opens the terminal once everything before it exists.
        if stage == "terminal" {
            continue;
        }
        let timeout = match stage {
            "worktree" => Duration::from_secs(120),
            "agent" => Duration::from_millis(AGENT_START_MS + 15_000),
            _ => Duration::from_secs(20),
        };
        let output = match remote.run(&steps[index].argv, timeout).await {
            Ok(output) => output,
            // A lost transport after the first step must not hide what already exists.
            Err(error) if !first => return fail(stage, bounded(error.message()), outcome, first),
            Err(error) => return Err(error),
        };
        match stage {
            "folder" if output.status == 0 => {
                outcome.folder = Some(steps[index].argv[3].clone());
            }
            "folderCheck" if output.status == 0 => {}
            "folderCheck" => {
                let message = format!("{} is not a folder on the host", steps[index].argv[2]);
                return fail(stage, message, outcome, first);
            }
            "worktree" if output.status == 0 => {
                outcome.worktree = Some(steps[index].argv[8].clone());
            }
            "workspace" if output.status == 0 => match created(&output.text) {
                Some((workspace, pane)) => {
                    if let Some(last) = steps.last_mut().filter(|s| s.stage == "agent") {
                        last.argv[9].clone_from(&pane);
                    }
                    outcome.workspace_id = Some(workspace);
                    outcome.pane_id = Some(pane);
                }
                None => {
                    let message = bounded(&format!(
                        "Unrecognized Herdr workspace reply: {}",
                        output.text
                    ));
                    return fail(stage, message, outcome, first);
                }
            },
            "tab" if output.status == 0 => match tab_created(&output.text, &steps[index].argv[7]) {
                Some((tab, pane)) => {
                    if let Some(last) = steps.last_mut().filter(|s| s.stage == "agent") {
                        last.argv[9].clone_from(&pane);
                    }
                    outcome.workspace_id = Some(steps[index].argv[7].clone());
                    outcome.tab_id = Some(tab);
                    outcome.pane_id = Some(pane);
                }
                None => {
                    let message =
                        bounded(&format!("Unrecognized Herdr tab reply: {}", output.text));
                    return fail(stage, message, outcome, first);
                }
            },
            "window" | "pane" if output.status == 0 => {
                let prefix = if stage == "window" { "%" } else { "terminal_" };
                match new_pane(&output.text, prefix) {
                    Some(pane) => {
                        outcome.pane_id = Some(pane);
                        outcome.agent = request.agent.as_ref().map(|agent| agent.name.clone());
                    }
                    None => {
                        let message =
                            bounded(&format!("Unrecognized {stage} reply: {}", output.text));
                        return fail(stage, message, outcome, first);
                    }
                }
            }
            "agentCheck" if output.status == 0 => {}
            "agentCheck" => {
                let executable = steps[index].argv[3].clone();
                let message = format!("{executable} was not found on the host PATH (command -v)");
                return fail(stage, message, outcome, first);
            }
            "agent" if output.status == 0 && started(&output.text, &steps[index].argv[5]) => {
                outcome.terminal_id =
                    agent_of(&output.text, "agent_started", &steps[index].argv[5])
                        .map(|(terminal, ..)| terminal);
                outcome.agent = Some(steps[index].argv[5].clone());
            }
            "agent" if waits_at_startup(&output, request) => {
                // Not an error of the launch: look once at the exact agent in the pane this launch made.
                let (session, name, kind, pane) = (
                    &steps[index].argv[2],
                    &steps[index].argv[5],
                    &steps[index].argv[7],
                    &steps[index].argv[9],
                );
                let get = args(&["herdr", "--session", session, "agent", "get", name]);
                let seen = match remote.run(&get, Duration::from_secs(20)).await {
                    Ok(seen) if seen.status == 0 => agent_of(&seen.text, "agent_info", name),
                    _ => None,
                };
                let Some((terminal, ..)) = seen.filter(|(_, p, k)| p == pane && k == kind) else {
                    return fail(stage, failed(&output), outcome, first);
                };
                outcome.terminal_id = Some(terminal);
                outcome.agent = Some(name.clone());
            }
            _ => return fail(stage, failed(&output), outcome, first),
        }
    }
    Ok(outcome)
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentKind {
    kind: &'static str,
    label: &'static str,
    executable: &'static str,
    prompt: bool,
    /// Its canonical executable `command -v` resolves to an executable file on the host.
    installed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    native_windows: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    shim: Option<bool>,
}
/// Lists every supported agent and whether its canonical executable `command -v`
/// resolves to an executable file (dash's `command -v` also reports non-executable files).
pub(crate) async fn agent_kinds(remote: &mut impl Remote) -> Result<Vec<AgentKind>> {
    // Executable names are positional parameters, so the probe has no quotes.
    let mut argv = args(&[
        "sh",
        "-c",
        r#"for e in "$@"; do if p=$(command -v -- "$e" 2>/dev/null) && [ -x "$p" ]; then echo "$e"; fi; done"#,
        "sh",
    ]);
    argv.extend(AGENTS.iter().map(|row| row.1.to_owned()));
    let output = remote.run(&argv, Duration::from_secs(15)).await?;
    if output.status != 0 {
        return Err(SshError::new("remote_command_failed", failed(&output)));
    }
    let found: Vec<&str> = output.text.lines().collect();
    Ok(AGENTS
        .iter()
        .map(|&(kind, executable, label, prompt)| AgentKind {
            kind,
            label,
            executable,
            prompt,
            installed: found.contains(&executable),
            native_windows: None,
            shim: None,
        })
        .collect())
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Repository {
    root: String,
    main: String,
    head: String,
    detached: bool,
    worktrees: Vec<String>,
}
fn git_path(text: &str, validate: fn(&str) -> Result<()>) -> Result<String> {
    let path = text.strip_suffix('\n').unwrap_or(text);
    validate(path).map_err(|_| SshError::new("invalid_output", "Unsupported Git path"))?;
    Ok(path.to_owned())
}
/// Reads the Git repository containing `directory`: its top level, current
/// HEAD and the worktree paths Git already tracks (main worktree first).
#[cfg(test)]
pub(crate) async fn repository(remote: &mut impl Remote, directory: &str) -> Result<Repository> {
    repository_paths(remote, directory, false).await
}
async fn repository_paths(
    remote: &mut impl Remote,
    directory: &str,
    windows: bool,
) -> Result<Repository> {
    let validate = if windows {
        windows_launch_path
    } else {
        absolute_path
    };
    validate(directory)?;
    let git = |rest: &[&str], dir: &str| {
        let mut argv = args(&["git", "-C", dir]);
        argv.extend(args(rest));
        argv
    };
    let check = |output: Output| {
        if output.status == 0 {
            Ok(output.text)
        } else {
            Err(SshError::new("not_a_repository", failed(&output)))
        }
    };
    let timeout = Duration::from_secs(15);
    let reported_root = check(
        remote
            .run(&git(&["rev-parse", "--show-toplevel"], directory), timeout)
            .await?,
    )?;
    let root = if windows {
        reported_root.strip_suffix("\r\n").unwrap_or(&reported_root)
    } else {
        &reported_root
    };
    let root = git_path(root, validate)?;
    let symbolic = remote
        .run(
            &git(&["symbolic-ref", "--quiet", "--short", "HEAD"], &root),
            timeout,
        )
        .await?;
    let (head, detached) = if symbolic.status == 0 {
        (symbolic.text.trim().to_owned(), false)
    } else {
        let commit = check(
            remote
                .run(&git(&["rev-parse", "--short", "HEAD"], &root), timeout)
                .await?,
        )?;
        (commit.trim().to_owned(), true)
    };
    if base(&head).is_err() {
        return Err(SshError::new("invalid_output", "Unsupported Git HEAD"));
    }
    let list = check(
        remote
            .run(
                &git(&["worktree", "list", "--porcelain", "-z"], &root),
                timeout,
            )
            .await?,
    )?;
    let mut worktrees = vec![];
    for field in list.split('\0') {
        if let Some(path) = field.strip_prefix("worktree ") {
            if worktrees.len() >= 1000 {
                return Err(SshError::new("output_too_large", "Too many Git worktrees"));
            }
            if let Ok(path) = git_path(path, validate) {
                worktrees.push(path);
            }
        }
    }
    let main = worktrees.first().cloned().unwrap_or_else(|| root.clone());
    Ok(Repository {
        root,
        main,
        head,
        detached,
        worktrees,
    })
}

/// The steps of one command on the host of a session.
pub(crate) struct OnHost<'a> {
    pub(crate) host: &'a crate::host::Host,
    pub(crate) access: &'a AccessLease,
}
impl Remote for OnHost<'_> {
    async fn run(&mut self, argv: &[String], timeout: Duration) -> Result<Output> {
        match self.host {
            crate::host::Host::Remote(session) => {
                // Every step of the plan runs as the connection's Herdr, so an unusable managed one fails the first step, before any worktree exists.
                let backend = crate::herdr_backend::captured(&session.handle);
                let prelude = if backend.is_system() {
                    String::new()
                } else {
                    prelude(
                        backend,
                        crate::herdr_path::admit(session, self.access).await?,
                    )?
                };
                let raw = crate::ssh::exec_bounded(
                    session,
                    script(&prelude, argv),
                    self.access,
                    timeout,
                    OUTPUT_LIMIT,
                    None,
                )
                .await?;
                parse_status(&raw)
            }
            #[cfg(desktop)]
            crate::host::Host::Local(local) => {
                // `command` is a shell builtin: it runs in `sh` as the remote wrapper runs every step.
                let mut words: Vec<&str> = Vec::new();
                if argv.first().is_some_and(|first| first == "command") {
                    words.extend(["sh", "-c", r#""$@""#, "sh"]);
                }
                words.extend(argv.iter().map(String::as_str));
                let cmd = Cmd::new(&[], &words);
                let cmd = if argv.first().is_some_and(|first| first == "herdr") {
                    cmd.herdr()
                } else {
                    cmd
                };
                let done = local
                    .exec_status(self.access, &cmd, timeout, OUTPUT_LIMIT)
                    .await?;
                Ok(Output {
                    status: done.status.map_or(-1, |code| code as i32),
                    text: String::from_utf8_lossy(&done.stdout).into_owned()
                        + &String::from_utf8_lossy(&done.stderr),
                })
            }
        }
    }
}

#[tauri::command]
pub fn herdr_workspace_plan(name: String, request: CreateRequest) -> Result<Plan> {
    Ok(Plan {
        steps: plan_steps(&Host::Herdr(&name), &request, NEW_PANE)?,
    })
}
/// The plan [`multiplexer_launch`] runs in the session's multiplexer.
#[tauri::command]
pub fn multiplexer_launch_plan(multiplexer: Entry, request: CreateRequest) -> Result<Plan> {
    Ok(Plan {
        steps: plan_steps(&Host::of(&multiplexer, None)?, &request, NEW_PANE)?,
    })
}
/// The plan of a launch in a new terminal session: [`terminal_launch_prepare`] runs every step but the last,
/// which `agent_terminal` runs as a new SSH terminal.
#[tauri::command]
pub async fn terminal_launch_plan(
    access: AccessLease,
    state: State<'_, AppState>,
    local: State<'_, LocalState>,
    session_id: Option<String>,
    request: CreateRequest,
) -> crate::ssh::AccessResult<Plan> {
    access
        .run(async {
            if let Some(session_id) = session_id {
                let host = crate::host::Host::resolve(&state, &local, &session_id, &access).await?;
                #[cfg(windows)]
                if host.uses_windows_paths() {
                    return windows_plan(&local, &request);
                }
                let _ = host;
            }
            posix_terminal_plan(request)
        })
        .await
}
fn posix_terminal_plan(request: CreateRequest) -> Result<Plan> {
    Ok(Plan {
        steps: plan_steps(&Host::Terminal, &request, NEW_PANE)?,
    })
}
async fn run_plan(
    device: &crate::host::Host,
    access: &AccessLease,
    host: &Host<'_>,
    request: &CreateRequest,
) -> Result<Outcome> {
    let mut remote = OnHost {
        host: device,
        access,
    };
    // `wsl.exe -e` has no login `PATH`.
    if device.in_wsl() {
        execute(&mut LoginShell(remote), host, request).await
    } else {
        execute(&mut remote, host, request).await
    }
}
/// Runs `request` as a plan on the host of a session, SSH or local, as the `host` that `plan` picks for it.
async fn run_on_session<'p>(
    (state, local, access): (&AppState, &LocalState, &AccessLease),
    session_id: &str,
    request: &CreateRequest,
    plan: impl FnOnce(&crate::host::Host) -> Result<Host<'p>>,
) -> Result<Outcome> {
    let device = crate::host::Host::resolve(state, local, session_id, access).await?;
    let host = plan(&device)?;
    run_plan(&device, access, &host, request).await
}
#[tauri::command]
pub async fn herdr_workspace_create(
    state: State<'_, AppState>,
    local: State<'_, LocalState>,
    session_id: String,
    name: String,
    request: CreateRequest,
    access: AccessLease,
) -> crate::ssh::AccessResult<Outcome> {
    access
        .run(run_on_session(
            (&state, &local, &access),
            &session_id,
            &request,
            |_| Ok(Host::Herdr(&name)),
        ))
        .await
}
/// Prepares the worktree (if asked) and starts the agent in the multiplexer
/// session the terminal is attached to.
#[tauri::command]
pub async fn multiplexer_launch(
    state: State<'_, AppState>,
    local: State<'_, LocalState>,
    session_id: String,
    multiplexer: Entry,
    request: CreateRequest,
    access: AccessLease,
) -> crate::ssh::AccessResult<Outcome> {
    access
        .run(run_on_session(
            (&state, &local, &access),
            &session_id,
            &request,
            |device| match device {
                crate::host::Host::Remote(session) => Host::of(&multiplexer, Some(session)),
                #[cfg(desktop)]
                crate::host::Host::Local(_) => Host::of_local(
                    &multiplexer,
                    crate::local::tmux_server(&local, &session_id, &access)
                        .map_err(|error| SshError::new("disconnected", error))?,
                ),
            },
        ))
        .await
}
/// Checks the agent and prepares the folder or worktree of a launch in a new terminal session; nothing
/// runs in a terminal yet.
#[tauri::command]
pub async fn terminal_launch_prepare(
    access: AccessLease,
    state: State<'_, AppState>,
    local: State<'_, LocalState>,
    session_id: String,
    request: CreateRequest,
) -> crate::ssh::AccessResult<Outcome> {
    access
        .run(async {
            let host = crate::host::Host::resolve(&state, &local, &session_id, &access).await?;
            #[cfg(windows)]
            if host.uses_windows_paths() {
                return prepare_windows_launch(&host, &local, &access, &request).await;
            }
            run_plan(&host, &access, &Host::Terminal, &request).await
        })
        .await
}

#[cfg(windows)]
async fn prepare_windows_launch(
    host: &crate::host::Host,
    local: &LocalState,
    access: &AccessLease,
    request: &CreateRequest,
) -> Result<Outcome> {
    let launch = windows_terminal_launch(request)?;
    let program = windows_launch_program(local, &launch)?;
    if program.shim.is_some() {
        crate::native_program::system_command_interpreter().map_err(|error| invalid(&error))?;
    }
    if let Some(worktree) = launch.worktree {
        let [repository, _, path, _] = worktree;
        host.prepare_windows_agent_folder(access, repository, false)
            .await?;
        let output = OnHost { host, access }
            .run(&args(&worktree_words(worktree)), Duration::from_secs(120))
            .await?;
        if output.status != 0 {
            return Err(SshError::new("remote_command_failed", failed(&output)));
        }
        return Ok(Outcome {
            worktree: Some(path.to_owned()),
            ..Outcome::default()
        });
    }
    host.prepare_windows_agent_folder(access, launch.directory, launch.create)
        .await?;
    Ok(Outcome {
        folder: launch.create.then(|| launch.directory.to_owned()),
        ..Outcome::default()
    })
}
#[tauri::command]
pub async fn herdr_agent_kinds(
    state: State<'_, AppState>,
    local: State<'_, LocalState>,
    session_id: String,
    terminal_launch: Option<bool>,
    access: AccessLease,
) -> crate::ssh::AccessResult<Vec<AgentKind>> {
    access
        .run(async {
            let host = crate::host::Host::resolve(&state, &local, &session_id, &access).await?;
            #[cfg(windows)]
            if terminal_launch == Some(true) && host.uses_windows_paths() {
                let (path, pathext) = crate::local::windows_launch_env(&local);
                return Ok(AGENTS
                    .iter()
                    .map(|&(kind, executable, label, prompt)| {
                        let program = crate::native_program::windows_agent_program(
                            &path,
                            pathext.as_deref(),
                            executable,
                        )
                        .ok();
                        AgentKind {
                            kind,
                            executable,
                            label,
                            prompt,
                            installed: program.is_some(),
                            native_windows: Some(true),
                            shim: program.and_then(|program| program.shim.map(|_| true)),
                        }
                    })
                    .collect());
            }
            let mut remote = OnHost {
                host: &host,
                access: &access,
            };
            #[cfg(not(windows))]
            let _ = terminal_launch;
            if host.in_wsl() {
                agent_kinds(&mut LoginShell(remote)).await
            } else {
                agent_kinds(&mut remote).await
            }
        })
        .await
}
#[tauri::command]
pub async fn herdr_repository(
    state: State<'_, AppState>,
    local: State<'_, LocalState>,
    session_id: String,
    directory: String,
    access: AccessLease,
) -> crate::ssh::AccessResult<Repository> {
    access
        .run(async {
            let host = crate::host::Host::resolve(&state, &local, &session_id, &access).await?;
            repository_paths(
                &mut OnHost {
                    host: &host,
                    access: &access,
                },
                &directory,
                host.uses_windows_paths(),
            )
            .await
        })
        .await
}

#[cfg(test)]
#[path = "herdr_create_tests.rs"]
pub(crate) mod tests;
