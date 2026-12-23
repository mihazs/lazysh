//! Read-only installation metadata; never a profile admission or live-reporting proof.
use serde_json::{json, Value};

pub fn run(schema_version: u8) -> Value {
    #[cfg(any(target_os = "linux", target_os = "macos", windows))]
    {
        inspect(schema_version, |name| std::env::var_os(name))
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
    {
        json!({"schemaVersion":schema_version,"supported":false,"managedSetupSupported":false,"agents":[],"truncated":false})
    }
}

#[cfg(any(target_os = "linux", target_os = "macos", windows))]
pub(crate) fn inspect(
    schema_version: u8,
    environment: impl FnMut(&str) -> Option<std::ffi::OsString>,
) -> Value {
    metadata::discover(schema_version, environment)
}

#[cfg(any(target_os = "linux", target_os = "macos", windows))]
mod metadata {
    use super::*;
    #[cfg(unix)]
    use std::os::unix::fs::PermissionsExt;
    use std::{
        collections::HashSet,
        ffi::OsString,
        fs, io,
        path::{Component, Path, PathBuf},
    };
    const MAX_PATH: usize = 4096;
    const MAX_PATH_BYTES: usize = 32768;
    const MAX_PATH_ENTRIES: usize = 64;
    const MAX_RELEASES: usize = 16;
    const MAX_OUTPUT: usize = 65536;
    const MAX_PATHEXT: usize = 16;
    /// The variable that names the user's home for the host's shells; a Windows session defines no `HOME`.
    const HOME: &str = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    /// Windows resolves a bare command name through `PATHEXT`; this is its documented default.
    const DEFAULT_PATHEXT: &str = ".COM;.EXE;.BAT;.CMD";

    fn absolute(text: &str) -> bool {
        if cfg!(windows) {
            // A drive or UNC path without device namespaces or stream names, the rule the app applies too.
            lazysh_common::valid_windows_profile_path(text)
        } else {
            Path::new(text).is_absolute()
                && !text.split('/').any(|part| part == "." || part == "..")
        }
    }
    #[cfg(unix)]
    fn runnable(meta: &fs::Metadata) -> bool {
        meta.permissions().mode() & 0o111 != 0
    }
    // The extension, not a mode bit, makes a Windows file runnable: the scan already tries only `PATHEXT` names.
    #[cfg(not(unix))]
    fn runnable(_: &fs::Metadata) -> bool {
        true
    }
    /// The agent's profile type, so the host's own qualification decides what the app may manage.
    fn profile_type(agent: &str) -> Option<super::super::AgentProfile> {
        clap::ValueEnum::from_str(if agent == "kimi" { "kimi-code" } else { agent }, false).ok()
    }

    struct Scan<F> {
        environment: F,
        truncated: bool,
        schema_version: u8,
    }
    impl<F: FnMut(&str) -> Option<OsString>> Scan<F> {
        fn variable(&mut self, name: &str) -> Option<OsString> {
            (self.environment)(name)
                .filter(|value| value.to_str().is_none_or(|s| !s.trim().is_empty()))
        }
        fn path(&mut self, value: OsString) -> Option<PathBuf> {
            let text = value.to_str()?;
            if text.len() > MAX_PATH {
                self.truncated = true;
                return None;
            }
            let path = Path::new(text);
            (absolute(text)
                && !text.chars().any(char::is_control)
                && !path
                    .components()
                    .any(|part| matches!(part, Component::ParentDir)))
            .then(|| path.components().collect())
        }
        fn profile(&mut self, raw: Option<OsString>, source: &str, suffix: &str) -> Value {
            let path = raw.and_then(|value| self.path(value)).map(|path| {
                // Join each segment so a Windows path never mixes the `/` of a suffix with its `\`.
                suffix
                    .split('/')
                    .filter(|part| !part.is_empty())
                    .fold(path, |path, part| path.join(part))
            });
            if path
                .as_ref()
                .is_some_and(|p| p.as_os_str().len() > MAX_PATH)
            {
                self.truncated = true;
            }
            let Some(path) = path.filter(|p| p.as_os_str().len() <= MAX_PATH) else {
                return json!({"path":null,"source":source,"state":"invalid"});
            };
            let state = match fs::symlink_metadata(&path) {
                Ok(meta) if meta.is_dir() => "directory",
                Ok(_) => "invalid",
                Err(error) if error.kind() == io::ErrorKind::NotFound => "missing",
                Err(_) => "unavailable",
            };
            json!({"path":path,"source":source,"state":state})
        }
        fn home(&mut self, suffix: &str) -> Value {
            let home = self.variable(HOME);
            if home.is_none() {
                return json!({"path":null,"source":HOME,"state":"unavailable"});
            }
            self.profile(home, HOME, suffix)
        }
        fn selected(&mut self, variable: &str, fallback: &str, suffix: &str) -> Value {
            match self.variable(variable) {
                Some(value) => self.profile(Some(value), variable, suffix),
                None => self.home(fallback),
            }
        }
        fn literal_profile(&mut self, variable: &str, fallback: &str) -> Value {
            // Pinned Kimi, Copilot and Grok resolvers preserve nonempty overrides verbatim.
            match (self.environment)(variable) {
                Some(value) if !value.is_empty() => self.profile(Some(value), variable, ""),
                _ => self.home(fallback),
            }
        }
        fn cline_profile(&mut self) -> Value {
            let Some(value) = (self.environment)("CLINE_DIR") else {
                return self.home(".cline");
            };
            // Cline uses ECMAScript String.trim: BOM is whitespace, NEL is not.
            let value = match value.to_str() {
                Some(text) => OsString::from(text.trim_matches(|c| {
                    matches!(c,
                        '\u{0009}'..='\u{000d}' | '\u{0020}' | '\u{00a0}' | '\u{1680}' |
                        '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' |
                        '\u{205f}' | '\u{3000}' | '\u{feff}'
                    )
                })),
                None => value,
            };
            if value.is_empty() {
                self.home(".cline")
            } else {
                self.profile(Some(value), "CLINE_DIR", "")
            }
        }
        fn config(&mut self, suffix: &str) -> Value {
            match self.variable("XDG_CONFIG_HOME") {
                Some(value) => self.profile(Some(value), "XDG_CONFIG_HOME", suffix),
                None => self.home(&format!(".config/{suffix}")),
            }
        }
        fn amp_profile(&mut self) -> Value {
            match (self.environment)("XDG_CONFIG_HOME") {
                Some(value) if !value.is_empty() => {
                    self.profile(Some(value), "XDG_CONFIG_HOME", "amp")
                }
                _ => self.home(".config/amp"),
            }
        }
        fn profiles(&mut self, agent: &str) -> Vec<Value> {
            vec![match agent {
                "claude" => self.selected("CLAUDE_CONFIG_DIR", ".claude", ""),
                "codex" => self.selected("CODEX_HOME", ".codex", ""),
                "cline" => self.cline_profile(),
                "copilot" if self.schema_version >= 2 => {
                    self.literal_profile("COPILOT_HOME", ".copilot")
                }
                "amp" if self.schema_version >= 3 => self.amp_profile(),
                "antigravity" if self.schema_version >= 6 => self.home(".gemini/config"),
                "grok" if self.schema_version >= 5 => self.literal_profile("GROK_HOME", ".grok"),
                "kimi" => {
                    let mut profiles = vec![
                        self.literal_profile("KIMI_CODE_HOME", ".kimi-code"),
                        self.literal_profile("KIMI_SHARE_DIR", ".kimi"),
                    ];
                    // Missing HOME yields one identical diagnostic for both dialects.
                    profiles.dedup();
                    return profiles;
                }
                "droid" => self.home(".factory"),
                "gemini" => self.selected("GEMINI_CLI_HOME", ".gemini", ".gemini"),
                // CLI-config overrides do not establish relocation of ~/.cursor/hooks.json.
                "cursor" => self.home(".cursor"),
                "opencode" => {
                    if let Some(value) = self.variable("OPENCODE_CONFIG_DIR") {
                        let custom = self.profile(Some(value), "OPENCODE_CONFIG_DIR", "");
                        if custom["state"] == "invalid" {
                            return vec![custom];
                        }
                        let global = self.config("opencode");
                        if custom["path"] != global["path"] {
                            return vec![custom, global];
                        }
                        custom
                    } else {
                        self.config("opencode")
                    }
                }
                _ => return vec![],
            }]
        }
        fn paths(&mut self) -> Vec<PathBuf> {
            let Some(raw) = self.variable("PATH") else {
                return vec![];
            };
            let Some(text) = raw.to_str() else {
                self.truncated = true;
                return vec![];
            };
            let mut result = vec![];
            let mut seen = HashSet::new();
            let mut bytes = 0;
            // The host's own splitting: `:` on POSIX, `;` with quoted entries on Windows.
            for (index, entry) in std::env::split_paths(text).enumerate() {
                bytes += entry.as_os_str().len() + 1;
                if index >= MAX_PATH_ENTRIES || bytes > MAX_PATH_BYTES {
                    self.truncated = true;
                    break;
                }
                if let Some(path) = self.path(entry.into_os_string()) {
                    if seen.insert(path.clone()) {
                        result.push(path);
                    }
                }
            }
            result
        }
        fn executable(&mut self, path: &Path) -> bool {
            if path.as_os_str().len() > MAX_PATH {
                self.truncated = true;
                return false;
            }
            match fs::metadata(path) {
                Ok(meta) => meta.is_file() && runnable(&meta),
                Err(error) => {
                    if error.kind() != io::ErrorKind::NotFound {
                        self.truncated = true;
                    }
                    false
                }
            }
        }
        /// The suffixes a command name may carry: none on a POSIX host, the bounded `PATHEXT` on Windows.
        fn extensions(&mut self) -> Vec<String> {
            if !cfg!(windows) {
                return vec![String::new()];
            }
            let raw = self
                .variable("PATHEXT")
                .and_then(|value| value.into_string().ok())
                .unwrap_or_else(|| DEFAULT_PATHEXT.into());
            let mut result: Vec<String> = vec![];
            for extension in raw.split(';') {
                let valid = extension.len() > 1
                    && extension.len() <= 8
                    && extension.starts_with('.')
                    && extension[1..].bytes().all(|c| c.is_ascii_alphanumeric());
                if !valid || result.iter().any(|seen| seen == extension) {
                    continue;
                }
                if result.len() >= MAX_PATHEXT {
                    self.truncated = true;
                    break;
                }
                result.push(extension.into());
            }
            result
        }
        fn standalone(&mut self, profiles: &[Value]) -> Option<PathBuf> {
            let profile = profiles.iter().find(|p| p["state"] == "directory")?["path"].as_str()?;
            let releases = Path::new(profile).join("packages/standalone/releases");
            // Only the documented immediate release entries; no recursive home scan.
            if releases.as_os_str().len() > MAX_PATH {
                self.truncated = true;
                return None;
            }
            match fs::symlink_metadata(&releases) {
                Ok(meta) if meta.is_dir() => {}
                Ok(_) => return None,
                Err(error) => {
                    if error.kind() != io::ErrorKind::NotFound {
                        self.truncated = true;
                    }
                    return None;
                }
            }
            let entries = match fs::read_dir(&releases) {
                Ok(entries) => entries,
                Err(_) => {
                    self.truncated = true;
                    return None;
                }
            };
            let mut paths = vec![];
            for (index, entry) in entries.enumerate() {
                if index >= MAX_RELEASES {
                    self.truncated = true;
                    break;
                }
                match entry {
                    Ok(entry)
                        if entry.file_name().to_str().is_some_and(|s| {
                            s.len() <= 128
                                && s.bytes()
                                    .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
                        }) =>
                    {
                        if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
                            paths.push(entry.path().join("bin/codex"));
                        }
                    }
                    _ => self.truncated = true,
                }
            }
            paths.sort();
            paths.into_iter().find(|path| self.executable(path))
        }
    }
    pub(super) fn discover(
        schema_version: u8,
        environment: impl FnMut(&str) -> Option<OsString>,
    ) -> Value {
        let mut scan = Scan {
            environment,
            truncated: false,
            schema_version,
        };
        let paths = scan.paths();
        let extensions = &scan.extensions();
        let mut agents = vec![];
        for (agent, command, setup) in [
            ("claude", "claude", "managed"),
            ("codex", "codex", "managed"),
            ("droid", "droid", "managed"),
            ("gemini", "gemini", "managed"),
            ("cursor", "cursor-agent", "managed"),
            ("opencode", "opencode", "managed"),
            ("cline", "cline", "managed"),
            ("kimi", "kimi", "manual"),
            ("copilot", "copilot", "manual"),
            ("amp", "amp", "manual"),
            ("grok", "grok", "manual"),
            ("antigravity", "agy", "manual"),
            ("aider", "aider", "healthOnly"),
        ] {
            // Clients that predate Grok setup reject a row they do not know, so only version 5 names it.
            if (agent == "grok" && schema_version < 5)
                || (agent == "antigravity" && schema_version < 6)
            {
                continue;
            }
            let profiles = scan.profiles(agent);
            // Each schema keeps every earlier schema's managed providers; Kimi Code 2.4 is the profile listed first.
            let mut setup = if (agent == "copilot" && schema_version >= 2)
                || (agent == "amp" && schema_version >= 3)
                || (agent == "kimi" && schema_version >= 4)
                || (agent == "grok" && schema_version >= 5)
                || (agent == "antigravity" && schema_version >= 6)
            {
                "managed"
            } else {
                setup
            };
            // A host qualifies providers one by one (Windows manages Claude Code, Copilot CLI and the plugin providers).
            if profile_type(agent).is_some_and(|profile| !super::super::qualified(profile)) {
                setup = "manual";
            }
            // Search directories first: a legacy alias earlier on PATH wins
            // over a current alias later on PATH. Within a directory prefer agent.
            let aliases: &[&str] = if agent == "cursor" {
                &["agent", "cursor-agent"]
            } else {
                std::slice::from_ref(&command)
            };
            let on_path = paths
                .iter()
                .flat_map(|dir| {
                    aliases.iter().flat_map(move |alias| {
                        extensions
                            .iter()
                            .map(move |extension| dir.join(format!("{alias}{extension}")))
                    })
                })
                .find(|path| scan.executable(path));
            let executable = on_path
                .map(|path| json!({"path":path,"source":"path"}))
                .or_else(|| {
                    (agent == "codex" && !cfg!(windows))
                        .then(|| scan.standalone(&profiles))
                        .flatten()
                        .map(|path| json!({"path":path,"source":"codexStandalone"}))
                });
            let diagnostic = profiles.iter().any(|profile| {
                profile["source"] != HOME
                    && matches!(profile["state"].as_str(), Some("invalid" | "unavailable"))
            });
            if executable.is_none()
                && !profiles.iter().any(|p| p["state"] == "directory")
                && !diagnostic
            {
                continue;
            }
            let row =
                json!({"agent":agent,"setup":setup,"executable":executable,"profiles":profiles});
            agents.push(row);
            if serde_json::to_vec(&agents)
                .expect("finite discovery JSON")
                .len()
                > MAX_OUTPUT - 256
            {
                agents.pop();
                scan.truncated = true;
            }
        }
        let managed = <super::super::AgentProfile as clap::ValueEnum>::value_variants()
            .iter()
            .any(|profile| super::super::qualified(*profile));
        json!({"schemaVersion":schema_version,"supported":true,"managedSetupSupported":managed,"agents":agents,"truncated":scan.truncated})
    }
}
