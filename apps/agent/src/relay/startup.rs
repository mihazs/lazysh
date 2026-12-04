//! Opt-in startup for the revision-pinned relay under a Linux systemd user manager.
use super::*;
use std::path::Path;

#[derive(clap::Subcommand)]
pub enum StartupCommand {
    /// Enable the current relay revision at user-manager startup.
    Enable {
        #[arg(long)]
        expected_revision: u64,
    },
    /// Disable and remove the managed startup service.
    Disable,
}

pub(super) fn run(command: StartupCommand, directory: &Path) -> Result<serde_json::Value> {
    #[cfg(target_os = "linux")]
    {
        linux::run(command, directory)
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (command, directory);
        Err(Error::Relay("RelayStartupUnsupported"))
    }
}

#[cfg(target_os = "linux")]
mod linux {
    use super::*;
    use std::{
        fs,
        io::Write,
        os::unix::fs::OpenOptionsExt,
        process::{Command, Stdio},
    };

    const UNIT: &str = "lazysh-agent-relay.service";
    const MARKER: &str = "# lazysh-agent-managed: relay startup";

    fn failed() -> Error {
        Error::Relay("RelayStartupFailed")
    }

    pub(super) fn run(command: StartupCommand, directory: &Path) -> Result<serde_json::Value> {
        let path = dirs::config_dir()
            .filter(|path| path.is_absolute())
            .ok_or(Error::Relay("RelayStartupUnsupported"))?
            .join("systemd/user")
            .join(UNIT);
        fs::create_dir_all(path.parent().ok_or_else(failed)?)?;
        // Serialize changes to this unit without taking the sender's drain lock.
        let lock = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(path.with_extension("lock"))?;
        if !lock.metadata()?.is_file() {
            return Err(failed());
        }
        lock.try_lock()
            .map_err(|_| Error::Relay("RelayStartupBusy"))?;
        let previous = managed_unit(&path)?;
        match command {
            StartupCommand::Enable { expected_revision } => {
                let status = Store::open(directory)?.relay_status()?;
                if status.revision != expected_revision {
                    return Err(Error::Relay("RelayConfigurationConflict"));
                }
                if !status.enabled {
                    return Err(Error::Relay("RelayDisabled"));
                }
                let text = unit(
                    &std::env::current_exe()?,
                    &directory.canonicalize()?,
                    expected_revision,
                )?;
                let enabled = systemctl(&["is-enabled", "--quiet", UNIT]);
                write_unit(&path, &text)?;
                if !systemctl(&["daemon-reload"]) || !systemctl(&["enable", UNIT]) {
                    if !enabled {
                        systemctl(&["disable", UNIT]);
                    }
                    if let Some(previous) = previous {
                        write_unit(&path, &previous)?;
                    } else {
                        fs::remove_file(&path)?;
                    }
                    systemctl(&["daemon-reload"]);
                    return Err(failed());
                }
                Ok(serde_json::json!({"enabled":true,"revision":expected_revision}))
            }
            StartupCommand::Disable => {
                if previous.is_some() {
                    if !systemctl(&["disable", "--now", UNIT]) {
                        return Err(failed());
                    }
                    fs::remove_file(&path)?;
                    if !systemctl(&["daemon-reload"]) {
                        return Err(failed());
                    }
                }
                Ok(serde_json::json!({"enabled":false}))
            }
        }
    }

    fn systemctl(args: &[&str]) -> bool {
        Command::new("systemctl")
            .arg("--user")
            .args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|status| status.success())
    }

    fn managed_unit(path: &Path) -> Result<Option<String>> {
        match fs::symlink_metadata(path) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Ok(metadata) if metadata.is_file() && metadata.len() <= 16 * 1024 => {
                let text = fs::read_to_string(path)?;
                if text.lines().next() == Some(MARKER) {
                    Ok(Some(text))
                } else {
                    Err(Error::Relay("RelayStartupUnitConflict"))
                }
            }
            _ => Err(Error::Relay("RelayStartupUnitConflict")),
        }
    }

    fn write_unit(path: &Path, text: &str) -> Result<()> {
        let parent = path.parent().ok_or_else(failed)?;
        fs::create_dir_all(parent)?;
        let mut file = tempfile::NamedTempFile::new_in(parent)?;
        file.write_all(text.as_bytes())?;
        file.persist(path).map_err(|_| failed())?;
        Ok(())
    }

    fn unit(executable: &Path, directory: &Path, revision: u64) -> Result<String> {
        let literal = |path: &Path| {
            path.to_str()
                .filter(|text| {
                    path.is_absolute()
                        && !text
                            .chars()
                            .any(|c| c.is_control() || matches!(c, '"' | '\'' | '\\'))
                })
                .map(|text| text.replace('%', "%%"))
                .ok_or(Error::Relay("RelayStartupPathUnsupported"))
        };
        let executable = literal(executable)?;
        let directory = literal(directory)?;
        Ok(format!("{MARKER}\n[Unit]\nDescription=lazysh notification relay sender\n\n[Service]\nEnvironment=\"LAZYSH_STATE_DIR={directory}\"\nEnvironment=LAZYSH_RELAY_AUTOSTART=0\nExecStart=\"{executable}\" relay run --expected-revision {revision}\n\n[Install]\nWantedBy=default.target\n"))
    }
}
