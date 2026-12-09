//! A private tmux, Zellij or Herdr server whose one pane runs the model dialog stand-in, so a model switch can be driven through the
//! real multiplexer. Each server has its own socket directory and HOME inside a temporary directory, and every command gets that
//! environment explicitly: nothing here can reach the caller's own sessions. `start` answers none where the binary is not installed.
use std::{
    path::Path,
    process::{Child, Command, Stdio},
    thread::sleep,
    time::{Duration, Instant},
};

#[derive(Clone, Copy, Debug)]
pub enum Kind {
    Tmux,
    Zellij,
    Herdr,
}
pub const KINDS: [Kind; 3] = [Kind::Tmux, Kind::Zellij, Kind::Herdr];

pub struct Rig {
    kind: Kind,
    root: tempfile::TempDir,
    label: String,
    /// The pane in the multiplexer's own words: `%1`, a Zellij terminal number or a Herdr pane id.
    pane: String,
    herdr: Option<Child>,
    /// The hex of every byte the stand-in received.
    log: std::path::PathBuf,
}
impl Rig {
    /// The environment of the private server, for the companion that drives it.
    pub fn env(&self) -> Vec<(&'static str, String)> {
        let home = self.root.path().display().to_string();
        vec![
            ("HOME", home.clone()),
            ("XDG_CONFIG_HOME", home.clone()),
            ("XDG_RUNTIME_DIR", format!("{home}/run")),
            ("ZELLIJ_SOCKET_DIR", format!("{home}/zellij")),
            ("HERDR_SOCKET_PATH", format!("{home}/herdr.sock")),
        ]
    }
    /// `--pane-id` and, for tmux, `--server`: how the companion is told which pane to drive.
    pub fn pane_args(&self) -> Vec<String> {
        let (id, server) = match self.kind {
            Kind::Tmux => (self.pane.clone(), Some(format!("tmux:{}", self.label))),
            Kind::Zellij => (format!("zellij:t:{}", self.pane), None),
            Kind::Herdr => (format!("herdr:real:{}", self.pane), None),
        };
        ["--pane-id".to_owned(), id]
            .into_iter()
            .chain(
                server
                    .into_iter()
                    .flat_map(|server| ["--server".to_owned(), server]),
            )
            .collect()
    }
    fn command(&self, program: &str, args: &[&str]) -> Command {
        let mut command = Command::new(program);
        command
            .args(args)
            .env_clear()
            .env("PATH", std::env::var_os("PATH").unwrap_or_default())
            .envs(self.env());
        command
    }
    fn run(&self, program: &str, args: &[&str]) -> String {
        let output = self.command(program, args).output().unwrap();
        assert!(
            output.status.success(),
            "{program} {args:?}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).trim().to_owned()
    }
    /// What the pane shows, read with the multiplexer's own tool.
    pub fn screen(&self) -> String {
        let pane = &self.pane;
        match self.kind {
            Kind::Tmux => self.run(
                "tmux",
                &["-L", &self.label, "capture-pane", "-p", "-t", pane],
            ),
            Kind::Zellij => self.run(
                "zellij",
                &[
                    "--session",
                    "t",
                    "action",
                    "dump-screen",
                    "--pane-id",
                    &format!("terminal_{pane}"),
                ],
            ),
            Kind::Herdr => self.run(
                "herdr",
                &[
                    "--session",
                    "real",
                    "pane",
                    "read",
                    pane,
                    "--source",
                    "visible",
                    "--format",
                    "text",
                ],
            ),
        }
    }
    /// The bytes the stand-in has received so far, as `2f 6d ...`.
    pub fn received(&self) -> String {
        std::fs::read_to_string(&self.log)
            .unwrap_or_default()
            .trim()
            .to_owned()
    }
}
impl Drop for Rig {
    fn drop(&mut self) {
        match self.kind {
            Kind::Tmux => drop(
                self.command("tmux", &["-L", &self.label, "kill-server"])
                    .output(),
            ),
            Kind::Zellij => drop(
                self.command("zellij", &["kill-all-sessions", "-y"])
                    .output(),
            ),
            Kind::Herdr => {
                if let Some(server) = self.herdr.as_mut() {
                    let _ = server.kill();
                    let _ = server.wait();
                }
            }
        }
    }
}

fn wait(what: &str, ready: impl Fn() -> bool) {
    let end = Instant::now() + Duration::from_secs(15);
    while !ready() {
        assert!(Instant::now() < end, "{what} did not come up");
        sleep(Duration::from_millis(100));
    }
}

/// Starts a private server of `kind` with one pane running the stand-in; `draft` shows a typed draft in its prompt box.
#[allow(dead_code)] // The Codex cases start their own stand-in with `start_when`.
pub fn start(kind: Kind, stand_in: &Path, draft: bool) -> Option<Rig> {
    start_when(kind, stand_in, draft, "Claude Code")
}

/// `start` for a stand-in of another agent: the pane is ready once its screen shows `ready`.
pub fn start_when(kind: Kind, stand_in: &Path, draft: bool, ready: &str) -> Option<Rig> {
    let program = ["tmux", "zellij", "herdr"][kind as usize];
    if Command::new(program).arg("--version").output().is_err() {
        eprintln!("{program} is not installed; skipped");
        return None;
    }
    // A short path: a Unix socket name is limited to about a hundred bytes.
    let root = tempfile::Builder::new()
        .prefix("lm")
        .tempdir_in("/tmp")
        .unwrap();
    let log = root.path().join("bytes");
    let label = format!("lm{}", root.path().file_name().unwrap().to_string_lossy());
    let mut rig = Rig {
        kind,
        root,
        label,
        pane: String::new(),
        herdr: None,
        log: log.clone(),
    };
    // Run through its own shebang: `sh` is dash on Debian and Ubuntu, which cannot read the Codex stand-in's bash.
    let script = format!(
        "{} {}{}",
        stand_in.display(),
        log.display(),
        if draft { " draft" } else { "" }
    );
    for directory in ["run", "zellij", "herdr"] {
        std::fs::create_dir_all(rig.root.path().join(directory)).unwrap();
    }
    match kind {
        Kind::Tmux => {
            rig.run(
                "tmux",
                &[
                    "-L",
                    &rig.label,
                    "new-session",
                    "-d",
                    "-x",
                    "100",
                    "-y",
                    "30",
                    "-s",
                    "t",
                    &script,
                ],
            );
            rig.pane = rig.run(
                "tmux",
                &[
                    "-L",
                    &rig.label,
                    "display-message",
                    "-p",
                    "-t",
                    "t",
                    "#{pane_id}",
                ],
            );
        }
        Kind::Zellij => {
            rig.run("zellij", &["attach", "--create-background", "t"]);
            wait("the private Zellij session", || {
                rig.command("zellij", &["--session", "t", "action", "list-panes"])
                    .output()
                    .is_ok_and(|output| {
                        String::from_utf8_lossy(&output.stdout).contains("terminal_0")
                    })
            });
            let pane = rig.run(
                "zellij",
                &["--session", "t", "run", "--", "sh", "-c", &script],
            );
            rig.pane = pane
                .strip_prefix("terminal_")
                .unwrap_or_else(|| panic!("zellij named the new pane {pane:?}"))
                .to_owned();
        }
        Kind::Herdr => {
            let home = rig.root.path().display().to_string();
            std::fs::write(
                format!("{home}/herdr/config.toml"),
                "onboarding = false\n[terminal]\ndefault_shell = '/bin/sh'\nshell_mode = 'non_login'\n[update]\nversion_check = false\nmanifest_check = false\n",
            )
            .unwrap();
            let mut server = rig.command("herdr", &["--session", "real", "server"]);
            rig.herdr = Some(
                server
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn()
                    .unwrap(),
            );
            wait("the private Herdr server", || {
                rig.command("herdr", &["--session", "real", "api", "snapshot"])
                    .output()
                    .is_ok_and(|output| output.status.success())
            });
            let created = rig.run(
                "herdr",
                &["--session", "real", "workspace", "create", "--cwd", &home],
            );
            let created: serde_json::Value = serde_json::from_str(&created).unwrap();
            rig.pane = created["result"]["root_pane"]["pane_id"]
                .as_str()
                .unwrap()
                .to_owned();
            rig.run(
                "herdr",
                &["--session", "real", "pane", "run", &rig.pane, &script],
            );
        }
    }
    // The companion reads the screen once, so the stand-in must have drawn its prompt box first.
    wait("the stand-in", || rig.screen().contains(ready));
    Some(rig)
}
