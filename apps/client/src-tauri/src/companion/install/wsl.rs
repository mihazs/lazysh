//! Install in WSL: the same pinned bootstrap script as the SSH host route, run as argv inside the
//! distribution through `wsl.exe`. There is no session to upload over, so the host always downloads.
use super::{host::*, *};
use crate::host::Host;
type Step<'a> = &'a (dyn Fn(Stage) + Sync);
fn step(work: &mut Work, send: Step, stage: Stage) {
    work.phase = Some(stage);
    send(stage);
}
pub(crate) async fn run(
    host: &Host,
    lease: &AccessLease,
    progress: Channel<Progress>,
) -> std::result::Result<Installed, InstallFailure> {
    run_with(host, lease, progress, &release::Publisher::new()?).await
}
async fn run_with(
    host: &Host,
    lease: &AccessLease,
    progress: Channel<Progress>,
    publisher: &release::Publisher,
) -> std::result::Result<Installed, InstallFailure> {
    let send = |stage| {
        if lease.check().is_ok() {
            let _ = progress.send(Progress::new(stage));
        }
    };
    let mut work = Work::default();
    let outcome = tokio::time::timeout(
        Duration::from_secs(OPERATION_SECONDS),
        perform(host, lease, publisher, &send, &mut work),
    )
    .await
    .unwrap_or_else(|_| {
        Err(error(
            "companion_install_timeout",
            "Companion installation timed out",
        ))
    });
    lease.check().map_err(SshError::from)?;
    outcome.or_else(|error| match work.possible_commit.take() {
        Some((version, path)) => Ok(result(
            "uncertain",
            &version,
            &path,
            Some(if work.checking_installed {
                "verificationUnavailable"
            } else {
                "commitResponseLost"
            }),
        )),
        None => Err(InstallFailure {
            error,
            phase: work.phase,
            detail: work.detail,
            lookup: work.lookup,
        }),
    })
}
/// The version a command line printed, empty when it failed (no companion, or one too old to answer).
async fn version(host: &Host, lease: &AccessLease, line: String) -> Result<String> {
    let output = host
        .exec_line(lease, &line, Duration::from_secs(15), 16_384)
        .await?;
    Ok(match output.status {
        Some(0) => String::from_utf8_lossy(&output.stdout).into_owned(),
        _ => String::new(),
    })
}
async fn perform(
    host: &Host,
    lease: &AccessLease,
    publisher: &release::Publisher,
    send: Step<'_>,
    work: &mut Work,
) -> Result<Installed> {
    step(work, send, Stage::Detecting);
    let unix = host.wsl_unix(lease).await?;
    step(work, send, Stage::CheckingRelease);
    let selection = publisher
        .select(&unix.target())
        .await
        .map_err(|error| release::selection_error(error, &mut work.detail, &mut work.lookup))?;
    reject_newer(
        &version(host, lease, unix.command("lazysh-agent --version")?).await?,
        &selection.version,
    )?;
    step(work, send, Stage::Verifying);
    publisher.recheck(&selection).await?;
    let destination = unix.managed();
    work.possible_commit = Some((selection.version.clone(), destination.clone()));
    step(work, send, Stage::Installing);
    let output = host
        .exec_line(
            lease,
            &bootstrap_command(&unix, &selection)?,
            Duration::from_secs(EXEC_SECONDS),
            OUTPUT_LIMIT,
        )
        .await?;
    let Some(line) = settle(&output, work, "update")? else {
        return Ok(result(
            "uncertain",
            &selection.version,
            &destination,
            Some("committedDurabilityUnknown"),
        ));
    };
    let reused = reused(&line)?;
    if reused {
        work.possible_commit = None;
    }
    work.checking_installed = true;
    step(work, send, Stage::CheckingInstalled);
    let confirmed = version(host, lease, unix.managed_command("lazysh-agent --version")?).await?;
    if confirmed.trim() != format!("lazysh-agent {}", selection.version) {
        return Err(invalid());
    }
    Ok(result(
        if reused { "reused" } else { "installed" },
        &selection.version,
        &destination,
        None,
    ))
}
/// The install against an owned release (`binary` published as `version`), for tests with a fake `wsl.exe`.
#[cfg(test)]
pub(crate) async fn run_owned(
    host: &Host,
    lease: &AccessLease,
    binary: Vec<u8>,
    version: &str,
) -> std::result::Result<(Installed, Vec<String>), InstallFailure> {
    let stages = Arc::new(std::sync::Mutex::new(Vec::new()));
    let seen = stages.clone();
    let progress = Channel::new(move |event| {
        if let tauri::ipc::InvokeResponseBody::Json(json) = event {
            seen.lock().unwrap().push(json);
        }
        Ok(())
    });
    let publisher = release::Publisher::owned(binary, version.into());
    let installed = run_with(host, lease, progress, &publisher).await?;
    let stages = stages.lock().unwrap().clone();
    Ok((installed, stages))
}
