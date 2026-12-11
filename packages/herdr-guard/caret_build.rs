// Copyright 2026 lazysh contributors. SPDX-License-Identifier: Apache-2.0
//! Compile the pinned upstream modules with the owned caret extension, keeping the original files byte-identical.
use std::{
    env, fs,
    path::{Path, PathBuf},
};

fn replace(source: &mut String, anchor: &str, value: &str) {
    assert_eq!(
        source.matches(anchor).count(),
        1,
        "caret module anchor changed: {anchor}"
    );
    *source = source.replacen(anchor, value, 1);
}

fn module(source: &Path, child: &str, generated: Option<&str>, text: &mut String) {
    let anchor = format!("mod {child};");
    let public = text.contains(&format!("pub {anchor}"));
    let visibility = if public { "pub " } else { "" };
    let replacement = match generated {
        Some(file) => {
            format!(
                "{visibility}mod {child} {{ include!(concat!(env!(\"OUT_DIR\"), \"/{file}\")); }}"
            )
        }
        None => format!(
            "#[path = {:?}]\n{visibility}mod {child};",
            source.join(format!("{child}.rs"))
        ),
    };
    // Public modules retain the visibility on their original declaration.
    if public {
        replace(text, &format!("pub {anchor}"), &replacement);
    } else {
        replace(text, &anchor, &replacement);
    }
}

fn generate_module(
    root: &Path,
    out: &Path,
    source: &str,
    output: &str,
    children: &[(&str, Option<&str>)],
    extension: Option<&str>,
) {
    println!("cargo:rerun-if-changed={source}");
    let path = root.join(source);
    let mut text = fs::read_to_string(&path).expect("read pinned caret module");
    let child_root = if path.ends_with("mod.rs") {
        path.parent().unwrap().to_owned()
    } else {
        path.with_extension("")
    };
    for (child, generated) in children {
        module(&child_root, child, *generated, &mut text);
    }
    if let Some(extension) = extension {
        println!("cargo:rerun-if-changed=../herdr-guard/caret/{extension}");
        text.push_str(&format!("\ninclude!(concat!(env!(\"CARGO_MANIFEST_DIR\"), \"/../herdr-guard/caret/{extension}\"));\n"));
    }
    fs::write(out.join(output), text).expect("write managed caret module");
}

pub fn generate() {
    println!("cargo:rerun-if-changed=../herdr-guard/caret_build.rs");
    let root = PathBuf::from(env::var_os("CARGO_MANIFEST_DIR").expect("manifest dir"));
    let out = PathBuf::from(env::var_os("OUT_DIR").expect("output dir"));
    generate_module(
        &root,
        &out,
        "src/pane.rs",
        "caret_pane.rs",
        &[
            ("agent_detection", None),
            ("background_agent", None),
            ("cursor", None),
            ("input", None),
            ("kitty_keyboard", None),
            ("osc", None),
            ("state", None),
            ("terminal", Some("caret_terminal.rs")),
            ("xtgettcap", None),
        ],
        Some("pane.rs"),
    );
    generate_module(
        &root,
        &out,
        "src/pane/terminal.rs",
        "caret_terminal.rs",
        &[("migration_tests", None), ("windows_recent_fallback", None)],
        Some("terminal.rs"),
    );
    generate_module(
        &root,
        &out,
        "src/terminal/mod.rs",
        "caret_runtime_module.rs",
        &[
            ("history_read", None),
            ("id", None),
            ("runtime", Some("caret_runtime.rs")),
            ("runtime_registry", None),
            ("state", None),
            ("title", None),
        ],
        None,
    );
    generate_module(
        &root,
        &out,
        "src/terminal/runtime.rs",
        "caret_runtime.rs",
        &[],
        Some("runtime.rs"),
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rewrites_only_the_unique_module_with_the_original_visibility() {
        let path = Path::new("pinned");
        let mut source = "mod child;\npub mod state;\n".to_owned();
        module(path, "child", Some("owned.rs"), &mut source);
        module(path, "state", None, &mut source);
        assert!(source.contains("mod child { include!"));
        assert!(source.contains("pub mod state;"));
        assert!(source.contains("state.rs"));
    }

    #[test]
    fn missing_or_duplicate_module_anchor_is_rejected() {
        for source in ["mod other;", "mod child;\nmod child;"] {
            assert!(std::panic::catch_unwind(|| {
                module(Path::new("pinned"), "child", None, &mut source.to_owned());
            })
            .is_err());
        }
    }
}
