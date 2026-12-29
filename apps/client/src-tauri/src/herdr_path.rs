//! Resolve Herdr in the remote command environment without changing normal PATH precedence.
use crate::ssh::quote;

// The official installer defaults to ~/.local/bin. Only admit that fallback on
// positively identified Unix hosts when the entire path is owner-controlled.
// A pre-existing PATH command always wins. No renderer value enters this script.
/// Defines `herdr_on_path`, which succeeds only for an executable file named `herdr` on the PATH. `command -v` is not
/// used: bash and dash 0.5.11 (Ubuntu 22.04) name a non-executable file and stop at it, hiding a later executable one.
const ON_PATH: &str = "\nherdr_on_path() (\n  IFS=:; set -f\n  for d in $PATH; do [ -n \"$d\" ] || d=.; [ -f \"$d/herdr\" ] && [ -x \"$d/herdr\" ] && exit 0; done\n  exit 1\n)\n";
const SYSTEM: [&str; 4] = [
    ON_PATH,
    "if ! herdr_on_path; then\n  candidate=\"$HOME/.local/bin/herdr\"\n",
    OWNED,
    "  if [ \"$candidate_ok\" = 1 ]; then PATH=\"${PATH:+$PATH:}$HOME/.local/bin\"; export PATH; fi\nfi\n",
];
/// The previous manually managed location, retained for existing hosts.
pub(crate) const MANAGED_EXECUTABLE: &str = ".local/libexec/lazysh-herdr/herdr";
/// What the managed script does when its executable is absent or not owner-controlled.
pub(crate) const MANAGED_UNAVAILABLE: &str =
    "echo 'lazysh: the managed Herdr is not installed on this host' >&2; exit 127";
/// Sets `candidate_ok` to 1 only when `$candidate` is an executable regular file that
/// only this user (or root) can replace, below owner-controlled directories and no symlink.
const OWNED: &str = r#"
candidate_ok=1
case ${HOME-} in ''|/|*[[:cntrl:]]*|*:*|*/./*|*/../*|*/.|*/..) candidate_ok=0;; /*) ;; *) candidate_ok=0;; esac
case $(/usr/bin/uname -s 2>/dev/null) in Linux) stat_format=linux;; Darwin) stat_format=darwin;; *) candidate_ok=0;; esac
uid=$(/usr/bin/id -u 2>/dev/null) || candidate_ok=0
case "$uid" in ''|*[!0-9]*) candidate_ok=0;; esac
info_for() {
  if [ "$stat_format" = linux ]; then /usr/bin/stat -c '%u %a %h' "$1" 2>/dev/null
  else /usr/bin/stat -f '%u %Lp %l' "$1" 2>/dev/null; fi
}
path="$candidate"
while [ "$candidate_ok" = 1 ] && [ "$path" != / ]; do
  [ ! -L "$path" ] || { candidate_ok=0; break; }
  if [ "$path" = "$candidate" ]; then [ -f "$path" ] && [ -x "$path" ] || candidate_ok=0
  else [ -d "$path" ] && [ -x "$path" ] || candidate_ok=0; fi
  info=$(info_for "$path") || { candidate_ok=0; break; }
  owner=${info%% *}; fields=${info#* }; mode=${fields%% *}; links=${fields#* }
  case "$owner" in ''|*[!0-9]*) candidate_ok=0; break;; esac
  case "$mode" in ''|*[!0-7]*) candidate_ok=0; break;; esac
  case "$links" in ''|*[!0-9]*) candidate_ok=0; break;; esac
  if [ "$path" = "$candidate" ]; then
    [ "$owner" = "$uid" ] && [ "$links" = 1 ] && [ "$((0$mode & 022))" = 0 ] || candidate_ok=0
  else
    [ "$owner" = "$uid" ] || [ "$owner" = 0 ] || candidate_ok=0
    if [ "$((0$mode & 022))" != 0 ]; then
      [ "$owner" = 0 ] && [ "$((0$mode & 01000))" != 0 ] || candidate_ok=0
    fi
  fi
  path=${path%/*}; [ -n "$path" ] || path=/
done
"#;

fn check_live(
    session: &crate::ssh::Session,
    lease: &crate::app_lock::AccessLease,
) -> crate::ssh::Result<()> {
    lease.check()?;
    if *session.cancel.borrow() {
        return Err(crate::ssh::SshError::new("disconnected", "Session closed"));
    }
    Ok(())
}

// Per-SSH-handle host evidence: unknown until probed, then reused for the life
// of that connection. A reconnect creates a new handle and probes again.
const UNKNOWN: u8 = 0;
const UNIX: u8 = 1;
const NOT_UNIX: u8 = 2;

pub(crate) fn new_cache() -> std::sync::atomic::AtomicU8 {
    std::sync::atomic::AtomicU8::new(UNKNOWN)
}

/// The cached probe result for this SSH handle, if the host was already probed.
pub(crate) fn cached(handle: &crate::ssh::SshHandle) -> Option<bool> {
    match handle.herdr_unix.load(std::sync::atomic::Ordering::Acquire) {
        UNIX => Some(true),
        NOT_UNIX => Some(false),
        _ => None,
    }
}

pub(crate) async fn admit(
    session: &crate::ssh::Session,
    lease: &crate::app_lock::AccessLease,
) -> crate::ssh::Result<bool> {
    check_live(session, lease)?;
    if let Some(known) = cached(&session.handle) {
        return Ok(known);
    }
    let probed = crate::companion::positive_unix(session, lease).await;
    // Only a completed probe is cached; a transport error is retried next time.
    let definitive = probed.is_ok();
    let positive = optional_probe(probed)?;
    check_live(session, lease)?;
    if definitive {
        session.handle.herdr_unix.store(
            if positive { UNIX } else { NOT_UNIX },
            std::sync::atomic::Ordering::Release,
        );
    }
    Ok(positive)
}

fn optional_probe(result: crate::ssh::Result<bool>) -> crate::ssh::Result<bool> {
    match result {
        Err(error) if matches!(error.kind(), "cancelled" | "disconnected" | "app_locked") => {
            Err(error)
        }
        Err(_) => Ok(false),
        success => success,
    }
}

/// A test host that the Unix probe already identified.
#[cfg(test)]
pub(crate) fn mark_unix(handle: &crate::ssh::SshHandle) {
    handle
        .herdr_unix
        .store(UNIX, std::sync::atomic::Ordering::Release);
}

pub(crate) fn select(command: &str, positive_unix: bool) -> String {
    if positive_unix {
        with_path(command)
    } else {
        command.into()
    }
}

/// The `sh -c` script that runs its arguments in a WSL distribution, which gets no login PATH from
/// `wsl.exe`: as over SSH, and after every Herdr of the user's, the managed one installed there.
pub(crate) fn distribution_script() -> String {
    [
        SYSTEM.concat().as_str(),
        "if ! herdr_on_path; then\n  case ${XDG_DATA_HOME-} in /*) data=$XDG_DATA_HOME;; *) data=$HOME/.local/share;; esac\n  candidate=\"$data/lazysh/herdr/herdr\"\n",
        OWNED,
        "  if [ \"$candidate_ok\" = 1 ]; then PATH=\"${PATH:+$PATH:}${candidate%/*}\"; export PATH; fi\nfi\nexec \"$@\"",
    ]
    .concat()
}

pub(crate) fn with_path(command: &str) -> String {
    format!(
        "sh -c {}",
        quote(&format!("{}\n{command}", SYSTEM.concat()))
    )
}

/// Runs `command` with only the managed executable answering to `herdr`: its directory leads PATH and
/// `herdr` must then resolve to exactly that file, so no command, nested shell or companion started
/// from it can reach the host's own Herdr. `unavailable` runs instead when it cannot.
pub(crate) fn managed_with_path(command: &str, unavailable: &str) -> String {
    format!(
        "sh -c {}",
        quote(&format!("{}{command}", managed_script(unavailable)))
    )
}

/// The lines of [`managed_with_path`] that come before the command, for a larger `sh` script.
pub(crate) fn managed_script(unavailable: &str) -> String {
    format!(
        r#"
case $(/usr/bin/uname -s 2>/dev/null) in
  Linux) case ${{XDG_DATA_HOME-}} in /*) data=$XDG_DATA_HOME;; *) data=$HOME/.local/share;; esac;;
  Darwin) data=$(cd -P "$HOME" && pwd -P) || {{ {unavailable}; }}; data="$data/Library/Application Support";;
  *) {unavailable};;
esac
case $data in /*) ;; *) {unavailable};; esac
case $data in *:*|*[[:cntrl:]]*|*/./*|*/../*|*/.|*/..) {unavailable};; esac
while [ "${{data%/}}" != "$data" ]; do data=${{data%/}}; done
candidate="$data/lazysh/herdr/herdr"
if [ ! -e "$candidate" ] && [ ! -L "$candidate" ]; then
  candidate="$HOME/{MANAGED_EXECUTABLE}"
fi
{OWNED}
if [ "$candidate_ok" = 1 ] && PATH="${{candidate%/*}}${{PATH:+:$PATH}}" && export PATH && [ "$(command -v herdr)" = "$candidate" ]; then :; else {unavailable}; fi
"#
    )
}

/// The user install directory when it holds an executable Herdr and every component up to
/// `/` is owner-controlled: the same admission as `ADMIT`, checked with `std::fs` on this device.
#[cfg(all(desktop, unix))]
pub(crate) fn local_install_dir(home: &std::path::Path) -> Option<std::path::PathBuf> {
    admitted_dir(home, ".local/bin")
}
/// The directory of the managed Herdr below this device's data directory, admitted like the user install.
#[cfg(all(desktop, unix))]
pub(crate) fn local_managed_dir(data: &std::path::Path) -> Option<std::path::PathBuf> {
    admitted_dir(data, "lazysh/herdr")
}
#[cfg(all(desktop, unix))]
fn admitted_dir(base: &std::path::Path, below: &str) -> Option<std::path::PathBuf> {
    use std::{
        ffi::CString,
        os::unix::{ffi::OsStrExt, fs::MetadataExt},
        path::Path,
    };
    let text = base.to_str()?;
    if !cfg!(any(target_os = "linux", target_os = "macos"))
        || !text.starts_with('/')
        || text == "/"
        || text.contains(':')
        || text.chars().any(char::is_control)
        || text.split('/').any(|part| matches!(part, "." | ".."))
    {
        return None;
    }
    let uid = unsafe { libc::geteuid() };
    let directory = base.join(below);
    let candidate = directory.join("herdr");
    let mut path = candidate.as_path();
    loop {
        let own = std::fs::symlink_metadata(path).ok()?;
        let executable = unsafe {
            libc::access(
                CString::new(path.as_os_str().as_bytes()).ok()?.as_ptr(),
                libc::X_OK,
            )
        } == 0;
        let shared = own.mode() & 0o022 != 0;
        let admitted = if path == candidate {
            own.is_file() && executable && own.uid() == uid && own.nlink() == 1 && !shared
        } else {
            own.is_dir()
                && executable
                && (own.uid() == uid || own.uid() == 0)
                // A shared directory is trusted only as a root-owned sticky one, like /tmp.
                && (!shared || (own.uid() == 0 && own.mode() & 0o1000 != 0))
        };
        // `is_file`/`is_dir` on symlink_metadata are false for a link: links are refused.
        if !admitted {
            return None;
        }
        match path.parent() {
            Some(parent) if parent != Path::new("/") => path = parent,
            _ => return Some(directory),
        }
    }
}
#[cfg(all(desktop, not(unix)))]
pub(crate) fn local_install_dir(_home: &std::path::Path) -> Option<std::path::PathBuf> {
    None
}
#[cfg(all(desktop, not(unix)))]
pub(crate) fn local_managed_dir(_data: &std::path::Path) -> Option<std::path::PathBuf> {
    None
}

#[cfg(all(test, unix))]
mod tests {
    use super::{optional_probe, select, with_path};
    use std::{fs, os::unix::fs::PermissionsExt, process::Command};

    fn run(home: &str, path: &str, command: &str) -> std::process::Output {
        run_in("/bin/sh", home, path, command)
    }
    fn run_in(shell: &str, home: &str, path: &str, command: &str) -> std::process::Output {
        Command::new(shell)
            .args(["-c", &with_path(command)])
            .env_clear()
            .env("HOME", home)
            .env("PATH", path)
            .output()
            .unwrap()
    }
    fn executable(path: &std::path::Path, content: &str) {
        fs::write(path, content).unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
    }
    /// A non-executable `herdr` ahead on the PATH must not hide the owner-controlled default: bash names such a
    /// file from `command -v` (dash does not), so the admission has to check the executable bit itself.
    #[test]
    fn a_non_executable_herdr_on_the_path_does_not_hide_the_trusted_default() {
        let temp = tempfile::tempdir().unwrap();
        let home = fs::canonicalize(temp.path()).unwrap();
        fs::set_permissions(&home, fs::Permissions::from_mode(0o700)).unwrap();
        let (stock, local) = (home.join("bin"), home.join(".local/bin"));
        fs::create_dir_all(&stock).unwrap();
        fs::create_dir_all(&local).unwrap();
        fs::write(stock.join("herdr"), "#!/bin/sh\necho stock\n").unwrap();
        executable(&local.join("herdr"), "#!/bin/sh\necho default\n");
        // `with_path` runs its script under `sh`; the shim makes that `sh` a plain (non-POSIX-mode) bash.
        let shim = home.join("shim");
        fs::create_dir(&shim).unwrap();
        executable(&shim.join("sh"), "#!/bin/bash\nexec bash \"$@\"\n");
        for name in ["system sh", "bash"] {
            if name == "bash" && !std::path::Path::new("/bin/bash").exists() {
                continue;
            }
            let lead = if name == "bash" {
                format!("{}:", shim.display())
            } else {
                String::new()
            };
            let path = format!("{lead}{}:/usr/bin:/bin", stock.display());
            let out = run(home.to_str().unwrap(), &path, "herdr");
            assert_eq!(
                (
                    out.status.success(),
                    String::from_utf8_lossy(&out.stdout).trim().to_owned()
                ),
                (true, "default".to_owned()),
                "{name}: stderr {}",
                String::from_utf8_lossy(&out.stderr)
            );
        }
    }
    #[test]
    fn optional_probe_falls_back_without_swallowing_retired_sessions() {
        use crate::ssh::SshError;
        assert!(!optional_probe(Err(SshError::new("ssh_error", "denied"))).unwrap());
        for kind in ["cancelled", "disconnected", "app_locked"] {
            assert_eq!(
                optional_probe(Err(SshError::new(kind, "retired")))
                    .unwrap_err()
                    .kind(),
                kind
            );
        }
        assert!(optional_probe(Ok(true)).unwrap());
    }
    #[test]
    fn unknown_or_non_unix_preserves_the_original_command() {
        let raw = "herdr --session 'literal' api snapshot";
        assert_eq!(select(raw, false), raw);
        assert_ne!(select(raw, true), raw);
    }
    /// The Rust admission used on this device must agree with the remote `ADMIT` script.
    fn parity(home: &str, expected: bool) {
        assert_eq!(
            super::local_install_dir(std::path::Path::new(home)).is_some(),
            expected,
            "{home}"
        );
        assert_eq!(
            run(home, "/usr/bin:/bin", "herdr --version")
                .status
                .success(),
            expected,
            "{home}"
        );
    }
    #[test]
    fn trusted_default_is_found_after_path_and_hostile_paths_fail_closed() {
        let temp = tempfile::tempdir().unwrap();
        // macOS TMPDIR is below the /var -> /private/var symlink, which the
        // admission walk rejects by design; use the canonical directory.
        let home = fs::canonicalize(temp.path()).unwrap();
        fs::set_permissions(&home, fs::Permissions::from_mode(0o700)).unwrap();
        let local = home.join(".local/bin");
        fs::create_dir_all(&local).unwrap();
        let fallback = local.join("herdr");
        executable(
            &fallback,
            "#!/bin/sh\nif [ \"${1-}\" = fd ]; then printf receipt >&3; else printf fallback; fi",
        );
        let home = home.to_str().unwrap();
        parity(home, true);
        let result = run(home, "/usr/bin:/bin", "herdr --version");
        assert!(result.status.success());
        assert_eq!(result.stdout, b"fallback");
        let nested = run(home, "/usr/bin:/bin", "sh -c 'herdr --version'");
        assert!(nested.status.success());
        assert_eq!(nested.stdout, b"fallback");
        let fd = run(home, "/usr/bin:/bin", "herdr fd 3>&1");
        assert!(fd.status.success());
        assert_eq!(fd.stdout, b"receipt");
        let preferred = local.join("preferred");
        fs::create_dir(&preferred).unwrap();
        executable(&preferred.join("herdr"), "#!/bin/sh\nprintf preferred");
        let result = run(
            home,
            &format!("{}:/usr/bin:/bin", preferred.display()),
            "herdr --version",
        );
        assert!(result.status.success());
        assert_eq!(result.stdout, b"preferred");
        for invalid in [
            "relative",
            "/tmp/bad:segment",
            "/tmp/bad\nline",
            "/tmp/../home",
        ] {
            parity(invalid, false);
        }
        fs::set_permissions(&local, fs::Permissions::from_mode(0o777)).unwrap();
        parity(home, false);
        fs::set_permissions(&local, fs::Permissions::from_mode(0o755)).unwrap();
        fs::remove_file(&fallback).unwrap();
        std::os::unix::fs::symlink(preferred.join("herdr"), &fallback).unwrap();
        parity(home, false);
    }
}
