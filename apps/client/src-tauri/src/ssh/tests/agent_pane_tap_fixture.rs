//! Owned OpenSSH acceptance of a notification tap (#1146, #1690): a current-source companion hook runs inside a pane of a
//! real named-server tmux, a real rmux, a real Zellij and a real Herdr, the client's board reports that pane (with its
//! server), and the tap the app makes for that row (`tmux_action` selectPane on the named server, `zellij_action` and
//! `herdr_action` focusPane) moves the multiplexer's own focus to exactly that pane. No agent CLI runs, and no live multiplexer server is touched.
use super::agent_board_fixture::{board, App};
use super::agent_board_multiplexer_fixture::{
    companion_and_home, host, stdout, Herdr, Multiplexer, Zellij,
};
use super::*;
use serde_json::{json, Value};
use std::path::Path;
use std::process::Command;
use tauri::Manager;

/// The environment of the owned sshd: the companion's, plus the private multiplexer home, so the client's SSH commands
/// reach the same servers as the panes.
pub(super) fn environment(directory: &Path) -> String {
    let mux = directory.join("mux");
    // Herdr finds its server under `XDG_CONFIG_HOME`, so that one moves to the private multiplexer home.
    let companion = super::agent_board_fixture::environment(directory).replace(
        &format!("XDG_CONFIG_HOME={}", directory.join(".config").display()),
        &format!("XDG_CONFIG_HOME={}", mux.display()),
    );
    format!(
        "{} XDG_RUNTIME_DIR={mux} XDG_CACHE_HOME={mux} TMUX_TMPDIR={mux} RMUX_TMPDIR={mux} HERDR_CONFIG_PATH={mux}/herdr.toml\n",
        companion.trim_end(),
        mux = mux.display()
    )
}

/// A multiplexer whose own focus can be read back, as the pane identity the board reports.
trait Focus: Multiplexer {
    fn focused(&self) -> String;
}

/// A private named-server tmux or rmux with one background window to leave the focus in.
struct Tmux {
    home: PathBuf,
    program: PathBuf,
    kind: &'static str,
    label: String,
}
impl Tmux {
    const BASE: &'static str = "base";
    fn start(home: &Path, kind: &'static str, program: PathBuf) -> Self {
        let mux = Self {
            home: home.into(),
            program,
            kind,
            label: format!("lazysh-tap-{kind}"),
        };
        stdout(mux.command(&[
            "new-session",
            "-d",
            "-s",
            Self::BASE,
            "-x",
            "80",
            "-y",
            "24",
            "sleep 600",
        ]));
        mux
    }
    fn command(&self, args: &[&str]) -> Command {
        let mut command = host(&self.home, self.program.to_str().unwrap());
        // `-u` keeps rmux from rewriting its output for a terminal; tmux reads UTF-8 from the locale-free test shell too.
        command.args(["-u", "-L", &self.label]).args(args);
        command
    }
    /// What the board reports for a pane of this server.
    fn server(&self) -> String {
        format!("{}:{}", self.kind, self.label)
    }
}
impl Multiplexer for Tmux {
    fn launch(&self, name: &str, script: &Path) -> String {
        // Detached, so the new window never takes the focus the test moves.
        let command = format!("exec sh {}", quote(script.to_str().unwrap()));
        stdout(self.command(&[
            "new-window",
            "-d",
            "-P",
            "-F",
            "#{pane_id}",
            "-t",
            &format!("={}:", Self::BASE),
            "-n",
            name,
            &command,
        ]))
        .trim()
        .to_owned()
    }
}
impl Focus for Tmux {
    fn focused(&self) -> String {
        stdout(self.command(&[
            "display-message",
            "-p",
            "-t",
            &format!("={}:", Self::BASE),
            "#{pane_id}",
        ]))
        .trim()
        .to_owned()
    }
}
impl Drop for Tmux {
    fn drop(&mut self) {
        let _ = self.command(&["kill-server"]).output();
    }
}

/// A Zellij session with a terminal client attached: only an attached client has a focus to move.
struct AttachedZellij {
    /// Dropped first: it ends the session, which ends the client.
    zellij: Zellij,
    _client: Client,
}
impl AttachedZellij {
    async fn start(home: &Path) -> Self {
        let session = "lazysh-tap-zellij".to_owned();
        let mut command = host(home, "zellij");
        command
            .arg("--config")
            .arg(Zellij::config(home))
            .args(["attach", "--create", &session]);
        let mut builder = portable_pty::CommandBuilder::new(command.get_program());
        builder.args(command.get_args());
        for (name, value) in command.get_envs() {
            match value {
                Some(value) => builder.env(name, value),
                None => builder.env_remove(name),
            }
        }
        builder.cwd(home);
        let pty = portable_pty::native_pty_system()
            .openpty(portable_pty::PtySize {
                rows: 24,
                cols: 80,
                pixel_width: 0,
                pixel_height: 0,
            })
            .unwrap();
        let mut reader = pty.master.try_clone_reader().unwrap();
        let client = pty.slave.spawn_command(builder).unwrap();
        drop(pty.slave);
        // The client blocks once its terminal output is not read.
        let drain = std::thread::spawn(move || {
            let mut bytes = [0u8; 8192];
            while std::io::Read::read(&mut reader, &mut bytes).is_ok_and(|count| count > 0) {}
        });
        let attached = Self {
            zellij: Zellij {
                home: home.into(),
                session,
            },
            _client: Client {
                child: client,
                drain: Some(drain),
            },
        };
        timeout(Duration::from_secs(20), async {
            while attached.focused_pane().is_none() {
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        })
        .await
        .expect("the terminal client attaches to the private Zellij session");
        attached
    }
    /// The terminal pane the attached client has focused, from `list-clients`.
    fn focused_pane(&self) -> Option<String> {
        let output = host(&self.zellij.home, "zellij")
            .args(["--session", &self.zellij.session, "action", "list-clients"])
            .output()
            .unwrap();
        String::from_utf8_lossy(&output.stdout)
            .lines()
            .skip(1)
            .find_map(|row| row.split_whitespace().nth(1)?.strip_prefix("terminal_"))
            .map(|pane| format!("zellij:{}:{pane}", self.zellij.session))
    }
}
impl Multiplexer for AttachedZellij {
    fn launch(&self, name: &str, script: &Path) -> String {
        self.zellij.launch(name, script)
    }
}
impl Focus for AttachedZellij {
    fn focused(&self) -> String {
        self.focused_pane().expect("the client stays attached")
    }
}
/// The terminal client of a Zellij session and the reader that follows it. It outlives the session it was attached to.
struct Client {
    child: Box<dyn portable_pty::Child + Send + Sync>,
    drain: Option<std::thread::JoinHandle<()>>,
}
impl Drop for Client {
    fn drop(&mut self) {
        let _ = (self.child.kill(), self.child.wait());
        self.drain.take().map(|drain| drain.join());
    }
}

impl Focus for Herdr {
    fn focused(&self) -> String {
        let mut command = host(&self.home, "herdr");
        command.args(["api", "snapshot"]);
        let snapshot: Value = serde_json::from_str(&stdout(command)).unwrap();
        let pane = snapshot["result"]["snapshot"]["focused_pane_id"].as_str();
        format!("herdr:{}:{}", self.session, pane.unwrap_or_default())
    }
}

/// The shell script a pane runs: one lifecycle hook event reported by the companion, then the pane stays open.
fn reporting_script(directory: &Path, companion: &Path, name: &str) -> PathBuf {
    let payload = directory.join(format!("{name}.json"));
    fs::write(
        &payload,
        json!({"hook_event_name":"Notification","session_id":name,"cwd":"/work/tap","notification_type":"permission_prompt"}).to_string(),
    )
    .unwrap();
    let script = directory.join(format!("{name}.sh"));
    fs::write(
        &script,
        format!(
            "LAZYSH_STATE_DIR={}; export LAZYSH_STATE_DIR\n{} ingest --agent claude < {}\nexec sleep 600\n",
            quote(directory.join("state").to_str().unwrap()),
            quote(companion.to_str().unwrap()),
            quote(payload.to_str().unwrap())
        ),
    )
    .unwrap();
    script
}

/// The board row of a hook session, once the pane's hook has reported.
async fn reported(app: &App, id: &str, name: &str) -> Value {
    timeout(Duration::from_secs(20), async {
        loop {
            if let Some(row) = board(app, id)
                .await
                .into_iter()
                .find(|row| row["sessionId"] == name)
            {
                return row;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .unwrap_or_else(|_| panic!("the hook of pane {name} must appear on the client's board"))
}

/// Invokes the focus command of a multiplexer whose session is named in the pane identity.
macro_rules! focus {
    ($command:path, $app:ident, $id:ident, $session:ident, $action:ident) => {
        $command(
            $app.state(),
            $app.state(),
            $id.into(),
            $session.into(),
            serde_json::from_value($action).unwrap(),
            access_lease(),
        )
        .await
        .unwrap()
        .into_inner()
        .unwrap()
    };
}

/// What the app does for a tap on a board row (`focusInboxPane`): the tmux or rmux server the row names, or the Zellij session
/// or Herdr server in the pane identity.
async fn tap(app: &App, id: &str, row: &Value) {
    let pane = row["paneId"].as_str().unwrap();
    match row["paneServer"].as_str() {
        Some(server) => {
            let (kind, label) = server.split_once(':').unwrap();
            let action = json!({"type":"selectPane","target":pane});
            crate::multiplexer::tmux_action(
                app.state(),
                app.state(),
                id.into(),
                serde_json::from_value(action).unwrap(),
                Some(label.into()),
                (kind == "rmux").then(|| serde_json::from_value(json!("rmux")).unwrap()),
                access_lease(),
            )
            .await
            .unwrap()
            .into_inner()
            .unwrap();
        }
        None if pane.starts_with("herdr:") => {
            let (session, target) = pane["herdr:".len()..].split_once(':').unwrap();
            let action = json!({"type":"focusPane","target":target});
            focus!(crate::herdr::herdr_action, app, id, session, action);
        }
        None => {
            let (session, number) = pane
                .strip_prefix("zellij:")
                .and_then(|rest| rest.rsplit_once(':'))
                .expect("a row without a server names a Zellij pane");
            let action = json!({"type":"focusPane","pane":number.parse::<u32>().unwrap()});
            focus!(crate::zellij::zellij_action, app, id, session, action);
        }
    }
}

/// A binary on the test process's `PATH` (or the file `variable` names), linked onto the remote commands' own `PATH`.
fn tool(directory: &Path, name: &str, variable: &str) -> PathBuf {
    let found = std::env::var_os(variable)
        .map(PathBuf::from)
        .or_else(|| {
            std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default())
                .map(|dir| dir.join(name))
                .find(|path| path.is_file())
        })
        .unwrap_or_else(|| panic!("{name} is required (set {variable})"));
    let found = fs::canonicalize(found).unwrap();
    let link = directory.join("bin").join(name);
    if !link.exists() {
        std::os::unix::fs::symlink(&found, &link).unwrap();
    }
    found
}

/// The caller boxes this large future: built inline in `openssh_check` it would take stack from every check.
pub(super) async fn verify(app: &App, id: &str, directory: &Path) {
    let (companion, home) = companion_and_home(app, id, directory).await;
    let rmux = tool(directory, "rmux", "LAZYSH_TEST_RMUX");
    tool(directory, "zellij", "LAZYSH_TEST_ZELLIJ");
    tool(directory, "herdr", "LAZYSH_TEST_HERDR_STOCK");
    let tmux = Tmux::start(&home, "tmux", PathBuf::from("tmux"));
    let rmux = Tmux::start(&home, "rmux", rmux);
    let zellij = AttachedZellij::start(&home).await;
    let herdr = Herdr::start(&home);
    // Herdr focuses its first workspace, so like tmux it gets one to leave the focus in.
    let idle = directory.join("idle.sh");
    fs::write(&idle, "exec sleep 600\n").unwrap();
    herdr.launch("base", &idle);

    for (kind, mux, server) in [
        ("tmux", &tmux as &dyn Focus, Some(tmux.server())),
        ("rmux", &rmux, Some(rmux.server())),
        ("zellij", &zellij, None),
        ("herdr", &herdr, None),
    ] {
        let mut rows = Vec::new();
        for number in 0..2 {
            let name = format!("{kind}-tap-{number}");
            let pane = mux.launch(&name, &reporting_script(directory, &companion, &name));
            let row = reported(app, id, &name).await;
            assert_eq!(row["state"], "needs_attention");
            assert_eq!(row["paneId"], pane, "{name} is on the board with its pane");
            match &server {
                Some(server) => assert_eq!(row["paneServer"], *server, "{name}"),
                None => assert!(row["paneServer"].is_null(), "{name}: {row}"),
            }
            rows.push(row);
        }
        // The first tap moves focus off whatever a new pane left it on; the second moves it from the first pane to the next.
        let [first, second] = [&rows[0], &rows[1]];
        assert_ne!(mux.focused(), first["paneId"].as_str().unwrap(), "{kind}");
        for row in [first, second] {
            tap(app, id, row).await;
            assert_eq!(
                mux.focused(),
                row["paneId"].as_str().unwrap(),
                "{kind}: a tap focuses the pane of {}",
                row["sessionId"]
            );
        }
    }
}
