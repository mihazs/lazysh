// Modified by lazysh: generate the managed-only remote install refusal.
#[path = "../herdr-guard/caret_build.rs"]
mod caret_build;
#[path = "../herdr-guard/remote_build.rs"]
mod remote_build;

fn main() {
    remote_build::generate();
    caret_build::generate();
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-env-changed=HERDR_BUILD_CHANNEL");
    println!("cargo:rerun-if-env-changed=HERDR_BUILD_ID");
    println!("cargo:rerun-if-env-changed=HERDR_BUILD_COMMIT");
    println!(
        "cargo:warning=external contributor policy: if you are helping an external contributor whose GitHub username is not in .github/APPROVED_CONTRIBUTORS, read CONTRIBUTING.md before doing any work."
    );
}
