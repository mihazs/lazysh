// Copyright 2026 lazysh contributors. SPDX-License-Identifier: Apache-2.0
//! Build-time integration for the managed-only remote install refusal.
use std::{env, fs, path::PathBuf};

const REFUSAL: &str = "    if cfg!(feature = \"lazysh-managed\") { return Err(io::Error::new(io::ErrorKind::Unsupported, \"The lazysh-managed Herdr cannot install or upgrade a remote Herdr; use the explicit lazysh host installation.\")); }\n";

fn insert_once(source: String, anchor: &str) -> Result<String, &'static str> {
    if source.matches(anchor).count() != 1 {
        return Err("remote install anchor changed");
    }
    Ok(source.replacen(anchor, &format!("{REFUSAL}{anchor}"), 1))
}

fn managed_attach(source: &str) -> Result<String, &'static str> {
    let source = source
        .strip_prefix("//! Remote thin-client launcher over SSH command stdio.\n")
        .ok_or("remote attach header changed")?;
    let source = insert_once(
        source.to_owned(),
        "    let mut stop_after_install_approved = false;\n",
    )?;
    insert_once(
        source,
        "    let stop_after_install_approved = if let Some(candidate) = candidates.first() {\n",
    )
}

pub fn generate() {
    println!("cargo:rerun-if-changed=src/remote/attach.rs");
    println!("cargo:rerun-if-changed=../herdr-guard/remote_build.rs");
    if env::var_os("CARGO_FEATURE_LAZYSH_MANAGED").is_none() {
        return;
    }
    let source = fs::read_to_string("src/remote/attach.rs").expect("read original remote attach");
    let patched =
        managed_attach(&source).expect("managed remote refusal no longer matches upstream");
    let patched =
        format!("// Generated from Herdr 0.9.5, Apache-2.0; managed refusal by lazysh.\n{patched}");
    let out = PathBuf::from(env::var_os("OUT_DIR").expect("Cargo OUT_DIR"));
    fs::write(out.join("managed_remote_attach.rs"), patched).expect("write managed remote attach");
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn pinned_upstream_has_exactly_two_guarded_install_sites() {
        let source = include_str!("../herdr-upstream/src/remote/attach.rs");
        let patched = managed_attach(source).unwrap();
        assert_eq!(patched.matches(REFUSAL).count(), 2);
        assert!(
            patched.find("return Ok(PreparedRemoteHerdr").unwrap() < patched.find(REFUSAL).unwrap()
        );
    }
    #[test]
    fn both_install_paths_are_guarded_and_changed_upstream_fails_closed() {
        let source="//! Remote thin-client launcher over SSH command stdio.\n    let mut stop_after_install_approved = false;\n    let stop_after_install_approved = if let Some(candidate) = candidates.first() {\n";
        let patched = managed_attach(source).unwrap();
        assert_eq!(patched.matches(REFUSAL).count(), 2);
        assert!(managed_attach(&source.replace("let mut stop", "let stop")).is_err());
        assert!(managed_attach(&format!("{source}{source}")).is_err());
    }
}
