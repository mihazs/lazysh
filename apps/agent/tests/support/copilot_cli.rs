//! One accountless turn of the real GitHub Copilot CLI against a scripted loopback model provider.
use crate::{loopback_model, scripted_model};
use std::{
    path::Path,
    process::{Command, Stdio},
};

/// Runs one print-mode turn of `cli` with `home` as `COPILOT_HOME`; its hooks write to `state`.
pub fn turn(cli: &Path, home: &Path, state: &Path, project: &Path) {
    let child = Command::new(cli)
        .args(["-p", "say ok", "--no-auto-update"])
        .current_dir(project)
        .env("COPILOT_HOME", home)
        .env("LAZYSH_STATE_DIR", state)
        .env("COPILOT_OFFLINE", "true")
        .env("COPILOT_PROVIDER_TYPE", "openai")
        .env("COPILOT_PROVIDER_BASE_URL", scripted_model::serve())
        .env("COPILOT_MODEL", "mock")
        .env_remove("COPILOT_GITHUB_TOKEN")
        .env_remove("GH_TOKEN")
        .env_remove("GITHUB_TOKEN")
        .stdin(Stdio::null())
        .spawn()
        .unwrap();
    loopback_model::finish(child);
}
