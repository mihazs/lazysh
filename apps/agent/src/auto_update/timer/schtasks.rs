//! Windows: a Scheduled Task of the current user, created with `schtasks /Create /XML` without
//! elevation, at logon and then hourly. `schtasks` reads the definition as UTF-16.
//! Not exercised on a Windows host by this repository's tests: the XML is validated as written, and
//! the commands below follow the documented `schtasks` syntax.
use super::{failed, render, tool, State};
use crate::{Error, Result};

pub const KIND: &str = "schtasks";

fn schtasks(args: &[&str]) -> Option<super::Output> {
    tool("schtasks", args)
}
/// The task's own definition as the scheduler reports it, when there is one.
fn definition() -> Option<String> {
    schtasks(&["/Query", "/TN", render::TASK_NAME, "/XML"])
        .filter(|output| output.success)
        .map(|output| output.stdout)
}

fn command(xml: &str) -> Option<&str> {
    Some(xml.split_once("<Command>")?.1.split_once("</Command>")?.0)
}

fn matches_command(xml: &str, exe: &str) -> bool {
    let wanted = render::task_xml(exe);
    // The scheduler escapes the command the way the template does.
    command(&wanted).is_some_and(|wanted| command(xml) == Some(wanted))
}

pub fn state(exe: Option<&str>) -> State {
    let supported = schtasks(&["/?"]).is_some_and(|output| output.success);
    let found = definition().filter(|xml| xml.contains(render::MARKER));
    let installed = found.is_some();
    let exact = exe.is_some_and(|exe| {
        found
            .as_deref()
            .is_some_and(|xml| matches_command(xml, exe))
    });
    State {
        supported,
        installed,
        enabled: installed
            && found
                .as_deref()
                .is_some_and(|xml| !xml.contains("<Enabled>false</Enabled>")),
        drift: installed && !exact,
    }
}

pub fn enable(exe: &str) -> Result<()> {
    if !schtasks(&["/?"]).is_some_and(|output| output.success) {
        return Err(Error::AutoUpdate("timerUnsupported"));
    }
    // A task of that name that is not ours is somebody else's.
    if definition().is_some_and(|xml| !xml.contains(render::MARKER)) {
        return Err(failed());
    }
    let mut file = tempfile::Builder::new()
        .prefix("lazysh-task-")
        .suffix(".xml")
        .tempfile()
        .map_err(|_| failed())?;
    let bytes = render::utf16le_with_bom(&render::task_xml(exe));
    std::io::Write::write_all(&mut file, &bytes).map_err(|_| failed())?;
    // Close our handle first: schtasks must be able to open the file while we still own (and later delete) it.
    let path = file.into_temp_path();
    create("schtasks", &path.to_string_lossy()).map_err(|reason| {
        // The error itself is a fixed word; this line is what says why the scheduler refused.
        eprintln!("lazysh-agent: schtasks /Create failed: {reason}");
        failed()
    })
}

/// `schtasks /Create` of the definition in `path`; the scheduler's own reason when it refuses.
fn create(program: &str, path: &str) -> std::result::Result<(), String> {
    match tool(
        program,
        &["/Create", "/TN", render::TASK_NAME, "/XML", path, "/F"],
    ) {
        Some(output) if output.success => Ok(()),
        Some(output) => Err(format!(
            "exit {}: {}{}",
            output.code.map_or("none".into(), |code| code.to_string()),
            output.stderr.trim(),
            output.stdout.trim()
        )),
        None => Err("could not start or timed out".into()),
    }
}

pub fn disable() -> Result<()> {
    if definition().is_some_and(|xml| xml.contains(render::MARKER)) {
        schtasks(&["/Delete", "/TN", render::TASK_NAME, "/F"]);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn a_refusing_scheduler_has_its_reason_reported() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let fake = dir.path().join("schtasks");
        std::fs::write(
            &fake,
            "#!/bin/sh\necho 'ERROR: The task XML is malformed.' >&2\nexit 7\n",
        )
        .unwrap();
        std::fs::set_permissions(&fake, std::fs::Permissions::from_mode(0o755)).unwrap();
        let reason = create(fake.to_str().unwrap(), "task.xml").unwrap_err();
        assert!(
            reason.contains("exit 7") && reason.contains("The task XML is malformed."),
            "{reason}"
        );
    }

    #[test]
    fn a_command_with_the_original_path_as_its_prefix_is_drift() {
        let exe = r"C:\Users\A&B\lazysh-agent.exe";
        assert!(matches_command(&render::task_xml(exe), exe));
        let changed = render::task_xml(&format!("{exe}-drift"));
        assert!(!matches_command(&changed, exe));
    }
}
