//! Which account a waiting permission hook's agent spends, so an approval card shows that account's usage and no other.
use crate::approvals::ApprovalAgent;
use serde_json::Value;
use std::{env, fs, path::PathBuf};

/// Set in the agent's environment, each of these makes it spend something other than the login in its directory.
const CLAUDE_OVERRIDES: [&str; 7] = [
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "ANTHROPIC_BASE_URL",
    "CLAUDE_CODE_OAUTH_TOKEN",
    "CLAUDE_CODE_USE_BEDROCK",
    "CLAUDE_CODE_USE_VERTEX",
    "CLAUDE_CODE_USE_FOUNDRY",
];
const CODEX_OVERRIDES: [&str; 2] = ["CODEX_API_KEY", "OPENAI_BASE_URL"];
const MAX_DIRECTORY: usize = 4096;

/// The directory the hook's agent signs in from, taken from the hook's own environment. `None` whenever that login is
/// not provably what the session spends.
pub(crate) fn directory(agent: ApprovalAgent) -> Option<String> {
    let (variable, default, overrides): (_, _, &[&str]) = match agent {
        ApprovalAgent::Claude => ("CLAUDE_CONFIG_DIR", ".claude", &CLAUDE_OVERRIDES),
        ApprovalAgent::Codex => ("CODEX_HOME", ".codex", &CODEX_OVERRIDES),
        ApprovalAgent::Copilot => return None,
    };
    let set = |name: &str| env::var_os(name).filter(|value| !value.is_empty());
    if overrides.iter().any(|name| set(name).is_some()) {
        return None;
    }
    let explicit = set(variable).map(PathBuf::from);
    let default = dirs::home_dir()?.join(default);
    // macOS keys the Keychain login of an explicit CLAUDE_CONFIG_DIR by directory, even the default one, so the
    // unscoped login the report reads may be another account.
    if cfg!(target_os = "macos")
        && agent == ApprovalAgent::Claude
        && explicit.as_ref() == Some(&default)
    {
        return None;
    }
    let directory = explicit.unwrap_or(default);
    let own_provider = match agent {
        ApprovalAgent::Codex => fs::read_to_string(directory.join("config.toml"))
            .map_or(true, |text| codex_uses_openai(&text)),
        _ => fs::read_to_string(directory.join("settings.json"))
            .map_or(true, |text| !text.contains("\"apiKeyHelper\"")),
    };
    let text = directory.to_str()?;
    (own_provider && directory.is_absolute() && text.len() <= MAX_DIRECTORY)
        .then(|| text.to_owned())
}

/// Whether Codex's `config.toml` (its selected profile first) still spends the OpenAI login. An unreadable file says no.
fn codex_uses_openai(text: &str) -> bool {
    let Ok(config) = text.parse::<toml_edit::DocumentMut>() else {
        return false;
    };
    config
        .get("profile")
        .and_then(|name| name.as_str())
        .and_then(|name| config.get("profiles")?.get(name)?.get("model_provider"))
        .or_else(|| config.get("model_provider"))
        .is_none_or(|provider| provider.as_str() == Some("openai"))
}

/// Replaces a listed request's directory with `usageAccount`, the usage report entry that reads it. A request without
/// such an entry names no account.
pub(crate) fn publish(request: &mut Value) {
    let Some(request) = request.as_object_mut() else {
        return;
    };
    let Some(directory) = request.remove("accountDir") else {
        return;
    };
    let provider = match request.get("agent").and_then(Value::as_str) {
        Some("claude") => "anthropic",
        Some("codex") => "openai",
        _ => return,
    };
    if let Some(entry) = directory.as_str().and_then(|directory| {
        lazysh_account_usage::entry_for_directory(provider, directory.as_ref())
    }) {
        request.insert("usageAccount".into(), entry.into());
    }
}
