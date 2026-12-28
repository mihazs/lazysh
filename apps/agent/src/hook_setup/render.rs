use super::{json::Entry, record::Agent};
use std::path::Path;

// Persisted v1 records must survive later additions to the public config printers.
pub(super) fn v1_entry(agent: Agent, binary: &Path, event: &str) -> Result<Entry, &'static str> {
    if agent == Agent::Antigravity {
        if event != "lazysh" {
            return Err("HooksInvalidTemplate");
        }
        let executable = binary.to_str().ok_or("HooksInvalidBinary")?;
        let executable = format!("'{}'", executable.replace('\'', "'\\''"));
        let command = format!(
            "{executable} ingest --agent antigravity >/dev/null 2>&1 || :; printf '{{}}\\n'"
        );
        let stop = format!("{executable} ingest --agent antigravity >/dev/null 2>&1 || :; printf '{{\"decision\":\"\"}}\\n'");
        let group = serde_json::json!({
            "PreInvocation":[{"type":"command","command":command,"timeout":5}],
            "PostToolUse":[{"matcher":"*","hooks":[{"type":"command","command":command,"timeout":5}]}],
            "Stop":[{"type":"command","command":stop,"timeout":5}]
        });
        return Ok(Entry {
            event: event.into(),
            group,
            created_event: false,
            created_hooks: false,
        });
    }
    let common = matches!(
        event,
        "UserPromptSubmit"
            | "PreToolUse"
            | "PostToolUse"
            | "PermissionRequest"
            | "Stop"
            | "SessionEnd"
    );
    let (valid, timeout) = match agent {
        Agent::Antigravity => unreachable!(),
        Agent::Claude => (
            common || matches!(event, "PostToolUseFailure" | "Notification"),
            5,
        ),
        Agent::Codex => (common || event == "Interrupt", 3),
        Agent::Droid => (
            matches!(
                event,
                "UserPromptSubmit"
                    | "PreToolUse"
                    | "PostToolUse"
                    | "Notification"
                    | "Stop"
                    | "SessionEnd"
            ),
            5,
        ),
        Agent::Gemini => (
            matches!(
                event,
                "BeforeAgent"
                    | "BeforeTool"
                    | "AfterTool"
                    | "Notification"
                    | "AfterAgent"
                    | "SessionEnd"
            ),
            5000,
        ),
        Agent::Cursor => (
            matches!(
                event,
                "beforeSubmitPrompt"
                    | "postToolUse"
                    | "postToolUseFailure"
                    | "afterAgentThought"
                    | "stop"
                    | "sessionEnd"
            ),
            5,
        ),
        Agent::KimiCode => (crate::kimi_code::EVENTS.contains(&event), 5),
        Agent::Opencode | Agent::Cline | Agent::Copilot | Agent::Amp | Agent::Grok => (false, 0),
    };
    if !valid {
        return Err("HooksInvalidTemplate");
    }
    let command = binary.to_str().ok_or("HooksInvalidBinary")?;
    let command = format!(
        "'{}' ingest --agent {}",
        command.replace('\'', "'\\''"),
        agent.name()
    );
    let group = if agent == Agent::Cursor {
        serde_json::json!({"command":command,"timeout":timeout})
    } else if agent == Agent::KimiCode {
        serde_json::json!({"event":event,"command":command,"timeout":timeout})
    } else {
        serde_json::json!({"hooks":[{"type":"command","command":command,"timeout":timeout}]})
    };
    Ok(Entry {
        event: event.into(),
        group,
        created_event: false,
        created_hooks: false,
    })
}

/// The template version a host persists for `agent`. Version 2 is the Windows form: Claude Code runs the
/// executable itself (`args` present, no shell) because its default launcher there is Git Bash, or PowerShell
/// without it, and no one quoting is true for both; Gemini CLI, Codex, Droid and Cursor CLI each run a command
/// line through one known shell. Every other host and provider keeps the POSIX command line of version 1.
pub(super) fn template_version(agent: Agent) -> u8 {
    if cfg!(windows)
        && matches!(
            agent,
            Agent::Claude | Agent::Gemini | Agent::Codex | Agent::Droid | Agent::Cursor
        )
    {
        2
    } else {
        1
    }
}

/// One persisted entry in `version` of the template; a version this agent never had is not a template.
pub(super) fn template_entry(
    agent: Agent,
    binary: &Path,
    event: &str,
    version: u8,
) -> Result<Entry, &'static str> {
    match (version, agent) {
        (1, _) => v1_entry(agent, binary, event),
        (2, Agent::Claude) => {
            let mut entry = v1_entry(agent, binary, event)?;
            let handler = entry
                .group
                .pointer_mut("/hooks/0")
                .and_then(serde_json::Value::as_object_mut)
                .ok_or("HooksInvalidTemplate")?;
            handler.insert(
                "command".into(),
                binary.to_str().ok_or("HooksInvalidBinary")?.into(),
            );
            handler.insert(
                "args".into(),
                serde_json::json!(["ingest", "--agent", "claude"]),
            );
            Ok(entry)
        }
        (2, Agent::Gemini | Agent::Codex | Agent::Droid | Agent::Cursor) => {
            let mut entry = v1_entry(agent, binary, event)?;
            *entry
                .group
                .pointer_mut(command_pointer(agent))
                .ok_or("HooksInvalidTemplate")? = windows_command(agent, binary)?.into();
            Ok(entry)
        }
        _ => Err("HooksInvalidTemplate"),
    }
}

/// Where an entry of `agent` keeps its command line.
fn command_pointer(agent: Agent) -> &'static str {
    if agent == Agent::Cursor {
        "/command"
    } else {
        "/hooks/0/command"
    }
}

/// The command line in the dialect of the shell the provider starts on Windows.
fn windows_command(agent: Agent, binary: &Path) -> Result<String, &'static str> {
    let path = binary.to_str().ok_or("HooksInvalidBinary")?;
    let program = if agent == Agent::Droid {
        // Droid runs `cmd.exe /d /s /c`. Inside double quotes only `%NAME%` still expands, which takes two
        // `%`, and Droid names its project directory `$..._PROJECT_DIR` in command text.
        if path.matches('%').count() > 1 || path.contains("_PROJECT_DIR") {
            return Err("HooksInvalidBinary");
        }
        format!("\"{path}\"")
    } else {
        // Gemini CLI replaces its `$…` placeholders in the text before PowerShell reads it.
        if agent == Agent::Gemini
            && (path.contains("$GEMINI_") || path.contains("$CLAUDE_PROJECT_DIR"))
        {
            return Err("HooksInvalidBinary");
        }
        // Gemini CLI, Codex and Cursor CLI run PowerShell. A single-quoted string there expands nothing and
        // ends only at a quote character, typographic ones included, each written twice.
        let mut quoted = String::new();
        for character in path.chars() {
            if matches!(character, '\'' | '\u{2018}'..='\u{201b}') {
                quoted.push(character);
            }
            quoted.push(character);
        }
        format!("& '{quoted}'")
    };
    Ok(format!("{program} ingest --agent {}", agent.name()))
}

pub(super) fn entries(agent: Agent, binary: &Path) -> Result<Vec<Entry>, &'static str> {
    entries_in(agent, binary, template_version(agent))
}

pub(super) fn entries_in(
    agent: Agent,
    binary: &Path,
    version: u8,
) -> Result<Vec<Entry>, &'static str> {
    if agent == Agent::Antigravity {
        return Ok(vec![v1_entry(agent, binary, "lazysh")?]);
    }
    let config = match agent {
        Agent::Antigravity => unreachable!(),
        Agent::Claude => crate::claude_config(),
        Agent::Codex => crate::hooks::codex_config(),
        Agent::Droid => crate::hooks::droid_config(),
        Agent::Gemini => crate::hooks::gemini_config(),
        Agent::Cursor => crate::hooks::cursor_config(),
        Agent::Opencode | Agent::Cline | Agent::Copilot | Agent::Amp | Agent::Grok => {
            return Ok(Vec::new())
        }
        Agent::KimiCode => {
            return crate::kimi_code::EVENTS
                .iter()
                .map(|event| template_entry(agent, binary, event, version))
                .collect()
        }
    };
    if agent == Agent::Cursor && config["version"] != 1 {
        return Err("HooksInvalidTemplate");
    }
    let events = if agent == Agent::Droid {
        &config
    } else {
        &config["hooks"]
    };
    let events = events.as_object().ok_or("HooksInvalidTemplate")?;
    events
        .iter()
        .map(|(event, groups)| {
            let groups = groups
                .as_array()
                .filter(|groups| groups.len() == 1)
                .ok_or("HooksInvalidTemplate")?;
            let entry = template_entry(agent, binary, event, version)?;
            let mut current = groups[0].clone();
            let pointer = command_pointer(agent);
            *current.pointer_mut(pointer).ok_or("HooksInvalidTemplate")? = entry
                .group
                .pointer(pointer)
                .ok_or("HooksInvalidTemplate")?
                .clone();
            if let Some(args) = entry.group.pointer("/hooks/0/args") {
                current["hooks"][0]["args"] = args.clone();
            }
            if current != entry.group {
                return Err("HooksInvalidTemplate");
            }
            Ok(entry)
        })
        .collect()
}
pub(super) fn owned_file(agent: Agent, binary: &Path) -> Result<String, &'static str> {
    let path = binary.to_str().ok_or("HooksInvalidBinary")?;
    if agent == Agent::Copilot {
        let mut config = crate::hooks::copilot_config();
        let expected = [
            "UserPromptSubmit",
            "PostToolUse",
            "PostToolUseFailure",
            "Stop",
            "SessionEnd",
            "notification",
        ];
        if config["version"] != 1 || config.as_object().is_none_or(|v| v.len() != 2) {
            return Err("HooksInvalidTemplate");
        }
        let events = config["hooks"]
            .as_object_mut()
            .ok_or("HooksInvalidTemplate")?;
        if events.len() != expected.len() {
            return Err("HooksInvalidTemplate");
        }
        for event in expected {
            let commands = events
                .get_mut(event)
                .and_then(serde_json::Value::as_array_mut)
                .ok_or("HooksInvalidTemplate")?;
            if commands.len() != 1
                || commands[0]
                    != serde_json::json!({"type":"command","exec":"lazysh-agent","args":["ingest","--agent","copilot"],"timeoutSec":5})
            {
                return Err("HooksInvalidTemplate");
            }
            commands[0]["exec"] = path.into();
        }
        return serde_json::to_string_pretty(&config)
            .map(|text| text + "\n")
            .map_err(|_| "HooksInvalidTemplate");
    }
    if agent == Agent::Grok {
        return grok_file(path);
    }
    let path = serde_json::to_string(path).map_err(|_| "HooksInvalidBinary")?;
    let (asset, command, replacement) = match agent {
        Agent::Opencode => (
            crate::hooks::opencode_plugin(),
            "['lazysh-agent', 'ingest', '--agent', 'opencode']",
            format!("[{path}, 'ingest', '--agent', 'opencode']"),
        ),
        Agent::Amp => (
            crate::hooks::amp_plugin(),
            "childProcess.spawn('lazysh-agent',",
            format!("childProcess.spawn({path},"),
        ),
        Agent::Cline => (
            crate::hooks::cline_plugin(),
            "childProcess.execFile('lazysh-agent',",
            format!("childProcess.execFile({path},"),
        ),
        _ => return Err("HooksInvalidTemplate"),
    };
    let body = asset["content"].as_str().ok_or("HooksInvalidTemplate")?;
    if body.matches(command).count() != 1 {
        return Err("HooksInvalidTemplate");
    }
    Ok(body.replace(command, &replacement))
}

/// Grok Build runs each command with `sh -c`, so the binary is single-quoted like the other shell dialects.
/// The opted-in report is the point of managed Grok setup: without it nothing binds the session log to the pane.
fn grok_file(binary: &str) -> Result<String, &'static str> {
    // Grok expands `$NAME`, `${NAME}` and `$$` in a command when it loads the file, quoted or not (`env_expand.rs`
    // of the pinned source); a bare `$` before anything else stays literal.
    if binary.as_bytes().windows(2).any(|pair| {
        pair[0] == b'$' && (pair[1].is_ascii_alphanumeric() || b"_{$".contains(&pair[1]))
    }) {
        return Err("HooksInvalidBinary");
    }
    let command = format!(
        "'{}' ingest --agent grok --reported-history",
        binary.replace('\'', "'\\''")
    );
    let mut config = crate::reported_history::grok_config();
    let events = config["hooks"]
        .as_object_mut()
        .ok_or("HooksInvalidTemplate")?;
    for groups in events.values_mut() {
        let handler = groups
            .pointer_mut("/0/hooks/0")
            .filter(|handler| {
                handler["command"] == "lazysh-agent ingest --agent grok --reported-history"
                    && handler["timeout"] == 5
            })
            .ok_or("HooksInvalidTemplate")?;
        handler["command"] = command.clone().into();
    }
    serde_json::to_string_pretty(&config)
        .map(|text| text + "\n")
        .map_err(|_| "HooksInvalidTemplate")
}

/// Provider envelope handling stays separate from ownership of individual groups.
pub(super) fn configuration(
    agent: Agent,
    input: &str,
    previous: &[Entry],
    next: &[Entry],
) -> Result<String, super::json::Fault> {
    if agent == Agent::Antigravity {
        return super::json::rewrite_named(input, previous, next);
    }
    if agent == Agent::KimiCode {
        return super::kimi_toml::rewrite(input, previous, next);
    }
    let input = if agent == Agent::Cursor && (!previous.is_empty() || !next.is_empty()) {
        super::json::cursor_document(input, !next.is_empty())?
    } else {
        input.into()
    };
    if agent == Agent::Droid {
        super::json::rewrite_standalone(&input, previous, next)
    } else {
        super::json::rewrite(&input, previous, next)
    }
}
