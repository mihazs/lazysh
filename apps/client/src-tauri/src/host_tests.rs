//! Real local sessions: `test:local` selects these through the `local::` path segment.
pub(crate) mod local {
    use crate::{
        app_lock::{AccessLease, AccessState, Guarded, GuardedError},
        host::{process_gone, Chunk, Cmd, Host, LocalHost, LocalStream},
        local::{adopted_test_session, local_disconnect, LocalState},
        ssh::{AppState, SshError},
    };
    use std::{
        fs,
        future::Future,
        path::{Path, PathBuf},
        process::Command,
        time::Duration,
    };
    use tauri::{test::MockRuntime, App, Manager};

    type Answer<T> = std::result::Result<Guarded<T>, GuardedError<SshError>>;
    // Boxed before awaiting: the command futures are too large for a test thread's stack in debug.
    pub(crate) fn ok<T>(answer: impl Future<Output = Answer<T>>) -> impl Future<Output = T> {
        let answer = Box::pin(answer);
        async move {
            match answer.await {
                Ok(value) => value.into_inner().unwrap(),
                Err(error) => panic!("{:?}", error.into_inner().unwrap()),
            }
        }
    }
    pub(crate) fn kind<T>(
        answer: impl Future<Output = Answer<T>>,
    ) -> impl Future<Output = &'static str> {
        let answer = Box::pin(answer);
        async move {
            match answer.await {
                Ok(_) => panic!("expected an error"),
                Err(error) => error.into_inner().unwrap().kind(),
            }
        }
    }
    pub(crate) fn lease() -> AccessLease {
        AccessState::disabled().lease(None).unwrap()
    }
    async fn app(directory: &Path) -> (App<MockRuntime>, String) {
        let app = tauri::test::mock_app();
        app.manage(AppState::new(directory.join("state")).unwrap());
        app.manage(LocalState::default());
        let id = adopted_test_session(&app.state::<LocalState>(), lease()).await;
        (app, id)
    }
    /// A temporary home for real tmux, Zellij and Herdr state. Host-tool commands of a session
    /// from [`Isolated::session`] and the test's own [`Isolated::command`]s see only this
    /// directory, never the user's multiplexers or their configuration.
    #[cfg_attr(not(unix), allow(dead_code))]
    pub(crate) struct Isolated(tempfile::TempDir);
    #[cfg_attr(not(unix), allow(dead_code))]
    impl Isolated {
        pub(crate) fn new() -> Self {
            let home = Self(tempfile::tempdir().unwrap());
            // No first-run dialogs or update checks over the attached screen.
            fs::create_dir(home.path().join("zellij")).unwrap();
            // Windows resolves LocalAppData and RoamingAppData as `%USERPROFILE%\AppData\...` and fails the
            // lookup when the folder is absent, which panics Zellij's project-directory initialization (#1925).
            if cfg!(windows) {
                fs::create_dir_all(home.path().join("AppData/Local")).unwrap();
                fs::create_dir_all(home.path().join("AppData/Roaming")).unwrap();
            }
            fs::write(
                home.path().join("zellij/config.kdl"),
                // Zellij 0.46 can float its setup wizard over a first run, which takes the client's focus.
                "show_release_notes false\nshow_startup_tips false\nshow_setup_screen false\n",
            )
            .unwrap();
            fs::write(
                home.path().join("config.toml"),
                "[update]\nversion_check = false\nmanifest_check = false\n",
            )
            .unwrap();
            home
        }
        pub(crate) fn path(&self) -> &Path {
            self.0.path()
        }
        fn variables(&self) -> Vec<(String, String)> {
            [
                "HOME",
                "TMUX_TMPDIR",
                "XDG_RUNTIME_DIR",
                "XDG_CACHE_HOME",
                "XDG_CONFIG_HOME",
            ]
            .map(|name| (name.to_owned(), path(self.path())))
            .into_iter()
            .chain(
                // Windows tools read their state from the profile folders, not from XDG variables.
                ["USERPROFILE", "APPDATA", "LOCALAPPDATA"]
                    .into_iter()
                    .filter(|_| cfg!(windows))
                    .map(|name| (name.to_owned(), path(self.path()))),
            )
            .chain([
                ("TERM".to_owned(), "xterm-256color".to_owned()),
                (
                    "ZELLIJ_CONFIG_DIR".to_owned(),
                    path(&self.path().join("zellij")),
                ),
                (
                    "HERDR_CONFIG_PATH".to_owned(),
                    path(&self.path().join("config.toml")),
                ),
            ])
            .collect()
        }
        /// An adopted local session, with its application state beside the isolated home.
        pub(crate) async fn session(&self) -> (App<MockRuntime>, String) {
            self.session_with(&[]).await
        }
        /// The same session with the test process's own `PATH`: a CI runner adds its tools
        /// there, and the login shell the host tools normally read drops them.
        pub(crate) async fn session_on_process_path(&self) -> (App<MockRuntime>, String) {
            let path = std::env::var("PATH").unwrap();
            self.session_with(&[("PATH", &path)]).await
        }
        pub(crate) async fn session_with(
            &self,
            extra: &[(&str, &str)],
        ) -> (App<MockRuntime>, String) {
            let (app, id) = app(self.path()).await;
            let mut variables = self.variables();
            variables.extend(
                extra
                    .iter()
                    .map(|(name, value)| ((*name).to_owned(), (*value).to_owned())),
            );
            app.state::<LocalState>().set_test_env(variables);
            (app, id)
        }
        /// A program started as the session's host tools start one, for setup and teardown.
        pub(crate) fn command(&self, program: &str) -> Command {
            let mut command = Command::new(program);
            command.envs(self.variables());
            for name in [
                "TMUX",
                "RMUX",
                "ZELLIJ",
                "ZELLIJ_SESSION_NAME",
                "HERDR_SOCKET_PATH",
                "HERDR_SESSION",
            ] {
                command.env_remove(name);
            }
            command
        }
    }
    /// A live local session resolved through the host context.
    async fn resolved() -> (tempfile::TempDir, App<MockRuntime>, String, Host) {
        let temp = tempfile::tempdir().unwrap();
        let (app, id) = app(temp.path()).await;
        let host = Host::resolve(&app.state(), &app.state(), &id, &lease())
            .await
            .unwrap();
        (temp, app, id, host)
    }
    fn path(path: &Path) -> String {
        path.to_str().unwrap().to_owned()
    }
    fn git(repository: &Path, args: &[&str]) {
        let output = Command::new("git")
            .arg("-C")
            .arg(repository)
            .args(args)
            .output()
            .unwrap();
        assert!(output.status.success(), "{output:?}");
    }
    /// Unix sleeps directly; Windows waits on a console-free ping.
    fn slow() -> Cmd {
        if cfg!(windows) {
            Cmd::new(&[], &["ping", "-n", "60", "127.0.0.1"])
        } else {
            Cmd::new(&[], &["sleep", "60"])
        }
    }

    #[tokio::test]
    async fn local_files_list_and_read_with_remote_bounds() {
        let temp = tempfile::tempdir().unwrap();
        let (app, id) = app(temp.path()).await;
        let root = temp.path().join("files");
        fs::create_dir_all(root.join("folder")).unwrap();
        fs::write(root.join("text & 100%.txt"), "hello 世界").unwrap();
        fs::write(root.join("binary"), [0xff, 0xfe]).unwrap();
        fs::write(root.join("large"), vec![b'a'; 1024 * 1024 + 1]).unwrap();
        let list = |directory: String| {
            crate::ssh::list_directory(lease(), app.state(), app.state(), id.clone(), directory)
        };
        let read = |file: &Path| {
            crate::ssh::read_file(lease(), app.state(), app.state(), id.clone(), path(file))
        };
        let entries = ok(list(path(&root))).await;
        let names = entries
            .iter()
            .map(|entry| (entry.name.as_str(), entry.is_dir, entry.size))
            .collect::<Vec<_>>();
        assert_eq!(names[0], ("folder", true, names[0].2));
        assert!(names.contains(&("text & 100%.txt", false, 12)));
        assert_eq!(ok(read(&root.join("text & 100%.txt"))).await, "hello 世界");
        assert_eq!(kind(read(&root.join("binary"))).await, "binary_file");
        assert_eq!(kind(read(&root.join("large"))).await, "file_too_large");
        assert_eq!(kind(read(&root.join("folder"))).await, "not_regular_file");
        #[cfg(unix)]
        let linked = std::os::unix::fs::symlink(root.join("binary"), root.join("link"));
        #[cfg(windows)]
        let linked = std::os::windows::fs::symlink_file(root.join("binary"), root.join("link"));
        match linked {
            Ok(()) => assert_eq!(kind(read(&root.join("link"))).await, "not_regular_file"),
            // Windows needs Developer Mode or elevation to create the link at all.
            Err(error) if cfg!(windows) => eprintln!("symlink case skipped: {error}"),
            Err(error) => panic!("{error}"),
        }
        let crowded = root.join("crowded");
        fs::create_dir(&crowded).unwrap();
        for index in 0..10_001 {
            fs::write(crowded.join(index.to_string()), b"").unwrap();
        }
        assert_eq!(kind(list(path(&crowded))).await, "directory_too_large");
        // Relative paths start in the home directory, as SFTP paths do.
        assert!(Box::pin(list(".".into())).await.is_ok());
        // `~` expands against the same absolute home the relative paths start in.
        let home = crate::local::home_dir().unwrap();
        let reported = ok(crate::ssh::host_home(
            lease(),
            app.state(),
            app.state(),
            id.clone(),
        ))
        .await;
        assert_eq!(std::path::PathBuf::from(reported), home);
    }

    /// A staging area and the transfers it owns, beside a live local session.
    async fn staging(directory: &Path) -> (crate::file_transfer::Transfers, PathBuf) {
        let downloads = directory.join("Downloads");
        (
            crate::file_transfer::Transfers::new(
                directory.join("staging"),
                Some(downloads.clone()),
            ),
            downloads,
        )
    }
    fn request<'a>(
        id: &'a str,
        file: &Path,
        follow_link: bool,
        allow_large: bool,
    ) -> crate::file_transfer::Request<'a> {
        crate::file_transfer::Request {
            session_id: "local",
            id,
            path: path(file),
            options: crate::file_transfer::Options {
                follow_link,
                allow_large,
            },
        }
    }

    #[tokio::test]
    async fn local_downloads_stage_exact_bytes_report_progress_and_never_run_or_overwrite() {
        let (temp, _app, _id, host) = resolved().await;
        let (transfers, downloads) = staging(temp.path()).await;
        let source = temp.path().join("Résumé 世界 & 100%.txt");
        let bytes: Vec<u8> = (0..3_000_000u32).map(|n| (n % 251) as u8).collect();
        fs::write(&source, &bytes).unwrap();
        let seen = std::sync::Mutex::new(Vec::new());
        let id = uuid::Uuid::new_v4().to_string();
        let staged = crate::file_transfer::download(
            &transfers,
            &host,
            &lease(),
            request(&id, &source, false, false),
            |progress| {
                seen.lock()
                    .unwrap()
                    .push(serde_json::to_value(progress).unwrap())
            },
        )
        .await
        .unwrap();
        let staged = serde_json::to_value(staged).unwrap();
        assert_eq!(staged["name"], "Résumé 世界 & 100%.txt");
        assert_eq!(staged["size"], bytes.len());
        let copy = temp
            .path()
            .join("staging")
            .join(&id)
            .join("Résumé 世界 & 100%.txt");
        assert_eq!(fs::read(&copy).unwrap(), bytes);
        #[cfg(unix)]
        assert_eq!(
            std::os::unix::fs::PermissionsExt::mode(&fs::metadata(&copy).unwrap().permissions())
                & 0o111,
            0,
            "a staged copy must never be executable"
        );
        let seen = seen.into_inner().unwrap();
        assert_eq!(seen.first().unwrap()["bytes"], 0);
        assert_eq!(seen.last().unwrap()["bytes"], bytes.len());
        assert_eq!(seen.last().unwrap()["total"], bytes.len());
        assert!(seen
            .windows(2)
            .all(|pair| pair[0]["bytes"].as_u64() <= pair[1]["bytes"].as_u64()));
        // Saving twice keeps both and never touches an existing file.
        fs::create_dir_all(&downloads).unwrap();
        fs::write(downloads.join("Résumé 世界 & 100%.txt"), "mine").unwrap();
        let saved =
            crate::file_transfer::save_to(&downloads, &copy, "Résumé 世界 & 100%.txt").unwrap();
        assert_eq!(saved.file_name().unwrap(), "Résumé 世界 & 100% (1).txt");
        assert_eq!(
            fs::read_to_string(downloads.join("Résumé 世界 & 100%.txt")).unwrap(),
            "mine"
        );
        // The same id cannot be reused, and a missing source leaves no staging directory.
        let reused = crate::file_transfer::download(
            &transfers,
            &host,
            &lease(),
            request(&id, &source, false, false),
            |_| {},
        )
        .await;
        assert_eq!(reused.unwrap_err().kind(), "transfer_unavailable");
        let missing_id = uuid::Uuid::new_v4().to_string();
        let missing = crate::file_transfer::download(
            &transfers,
            &host,
            &lease(),
            request(&missing_id, &temp.path().join("absent"), false, false),
            |_| {},
        )
        .await;
        assert!(missing.is_err());
        assert!(!temp.path().join("staging").join(&missing_id).exists());
    }

    #[tokio::test]
    async fn local_downloads_refuse_directories_unconfirmed_links_and_unconfirmed_large_files() {
        let (temp, _app, _id, host) = resolved().await;
        let (transfers, _) = staging(temp.path()).await;
        let folder = temp.path().join("folder");
        fs::create_dir(&folder).unwrap();
        let target = temp.path().join("target.txt");
        fs::write(&target, "linked").unwrap();
        let big = temp.path().join("big.bin");
        fs::File::create(&big)
            .unwrap()
            .set_len(crate::file_transfer::LARGE + 1)
            .unwrap();
        let run = |file: PathBuf, follow: bool, large: bool| {
            let (transfers, host) = (&transfers, &host);
            async move {
                let id = uuid::Uuid::new_v4().to_string();
                let result = crate::file_transfer::download(
                    transfers,
                    host,
                    &lease(),
                    request(&id, &file, follow, large),
                    |_| {},
                )
                .await;
                (id, result)
            }
        };
        assert_eq!(
            run(folder.clone(), false, false)
                .await
                .1
                .unwrap_err()
                .kind(),
            "not_regular_file"
        );
        let (id, large) = run(big.clone(), false, false).await;
        assert_eq!(large.unwrap_err().kind(), "file_large");
        assert!(
            !temp.path().join("staging").join(id).exists(),
            "a refused download leaves nothing behind"
        );
        let (id, confirmed) = run(big, false, true).await;
        assert_eq!(
            serde_json::to_value(confirmed.unwrap()).unwrap()["size"],
            crate::file_transfer::LARGE + 1
        );
        assert!(temp.path().join("staging").join(id).exists());
        #[cfg(unix)]
        {
            let link = temp.path().join("link.txt");
            std::os::unix::fs::symlink(&target, &link).unwrap();
            let stat = host.stat_file(&lease(), path(&link)).await.unwrap();
            assert_eq!((stat.kind, stat.size), (crate::host::Kind::File, 6));
            assert_eq!(
                stat.link.as_deref().map(Path::new),
                Some(fs::canonicalize(&target).unwrap().as_path())
            );
            assert_eq!(
                run(link.clone(), false, false).await.1.unwrap_err().kind(),
                "symlink_unconfirmed"
            );
            let (id, followed) = run(link, true, false).await;
            followed.unwrap();
            assert_eq!(
                fs::read_to_string(temp.path().join("staging").join(id).join("link.txt")).unwrap(),
                "linked"
            );
        }
        assert_eq!(
            host.stat_file(&lease(), path(&folder)).await.unwrap().kind,
            crate::host::Kind::Directory
        );
        assert!(host
            .stat_file(&lease(), path(&temp.path().join("absent")))
            .await
            .is_err());
    }

    /// Downloads an 8 MiB file while `interfere` runs at every progress report with the bytes copied so far.
    async fn interrupted(
        interfere: impl Fn(&crate::file_transfer::Transfers, &Path, &str, u64),
    ) -> (tempfile::TempDir, String, SshError) {
        let (temp, _app, _id, host) = resolved().await;
        let (transfers, _) = staging(temp.path()).await;
        let source = temp.path().join("big.bin");
        fs::write(&source, vec![7u8; 8 * 1024 * 1024]).unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        let error = crate::file_transfer::download(
            &transfers,
            &host,
            &lease(),
            request(&id, &source, false, false),
            |value| {
                let bytes = serde_json::to_value(value).unwrap()["bytes"]
                    .as_u64()
                    .unwrap();
                interfere(&transfers, &source, &id, bytes);
            },
        )
        .await
        .unwrap_err();
        assert!(!temp.path().join("staging").join(&id).exists());
        (temp, id, error)
    }

    #[tokio::test]
    async fn cancelling_a_local_download_stops_it_and_removes_the_partial_copy() {
        // The user pressed Cancel once data was flowing.
        let (_temp, _id, error) = interrupted(|transfers, _, id, bytes| {
            if bytes > 0 {
                transfers.cancel(id, "local", &lease());
            }
        })
        .await;
        assert_eq!(error.kind(), "transfer_cancelled");
        // A finished download is discarded by the same call.
        let (temp, _app, _id, host) = resolved().await;
        let (transfers, _) = staging(temp.path()).await;
        let source = temp.path().join("done.bin");
        fs::write(&source, b"done").unwrap();
        let kept = uuid::Uuid::new_v4().to_string();
        crate::file_transfer::download(
            &transfers,
            &host,
            &lease(),
            request(&kept, &source, false, false),
            |_| {},
        )
        .await
        .unwrap();
        assert!(temp.path().join("staging").join(&kept).exists());
        transfers.cancel(&kept, "local", &lease());
        assert!(!temp.path().join("staging").join(&kept).exists());
    }

    #[tokio::test]
    async fn only_the_three_newest_finished_copies_stay_staged_for_other_apps() {
        let (temp, _app, _id, host) = resolved().await;
        let (transfers, _) = staging(temp.path()).await;
        let source = temp.path().join("note.txt");
        fs::write(&source, b"note").unwrap();
        let mut ids = Vec::new();
        for _ in 0..5 {
            let id = uuid::Uuid::new_v4().to_string();
            crate::file_transfer::download(
                &transfers,
                &host,
                &lease(),
                request(&id, &source, false, false),
                |_| {},
            )
            .await
            .unwrap();
            ids.push(id);
        }
        let staged = |id: &String| temp.path().join("staging").join(id).exists();
        assert_eq!(
            ids.iter().map(staged).collect::<Vec<_>>(),
            [false, false, true, true, true]
        );
    }

    #[tokio::test]
    async fn a_file_that_shrinks_during_a_local_download_fails_and_leaves_nothing() {
        let (_temp, _id, error) = interrupted(|_, source, _, bytes| {
            if bytes > 0 && bytes < 8 * 1024 * 1024 {
                fs::OpenOptions::new()
                    .write(true)
                    .open(source)
                    .unwrap()
                    .set_len(bytes)
                    .unwrap();
            }
        })
        .await;
        assert_eq!(error.kind(), "file_changed");
    }

    #[tokio::test]
    async fn local_repository_shows_changes_history_and_diffs_through_git_argv() {
        let temp = tempfile::tempdir().unwrap();
        let (app, id) = app(temp.path()).await;
        let repository = temp.path().join("repo & 100%");
        fs::create_dir(&repository).unwrap();
        git(&repository, &["init", "-q"]);
        git(&repository, &["config", "user.name", "Local Test"]);
        git(
            &repository,
            &["config", "user.email", "local@example.invalid"],
        );
        git(&repository, &["config", "core.autocrlf", "false"]);
        fs::write(repository.join("tracked.txt"), "before\n").unwrap();
        fs::write(repository.join("staged.txt"), "old\n").unwrap();
        let message = "say \"hi\" & 100% %PATH% $HOME";
        git(&repository, &["add", "--", "."]);
        git(&repository, &["commit", "-qm", message]);
        fs::write(repository.join("tracked.txt"), "after\n").unwrap();
        fs::write(repository.join("staged.txt"), "new\n").unwrap();
        git(&repository, &["add", "--", "staged.txt"]);
        let untracked = if cfg!(windows) {
            "new & 100% %PATH%.txt"
        } else {
            "new & 100% \"quoted\" $HOME.txt"
        };
        fs::write(repository.join(untracked), "untracked\n").unwrap();
        let directory = path(&repository);

        let status = ok(crate::repository::repository_status(
            app.state(),
            app.state(),
            id.clone(),
            directory.clone(),
            lease(),
        ))
        .await;
        let status = serde_json::to_value(status).unwrap();
        let root = status["path"].as_str().unwrap().to_owned();
        assert_eq!(
            fs::canonicalize(&root).unwrap(),
            fs::canonicalize(&repository).unwrap()
        );
        let changes = status["changes"].as_array().unwrap();
        let change = |file: &str| {
            changes
                .iter()
                .find(|change| change["path"] == file)
                .unwrap_or_else(|| panic!("{file} missing from {changes:?}"))
        };
        assert_eq!(change("tracked.txt")["worktree"], "M");
        assert_eq!(change("staged.txt")["index"], "M");
        assert_eq!(change(untracked)["index"], "?");

        let history = serde_json::to_value(
            ok(crate::repository::repository_history(
                app.state(),
                app.state(),
                id.clone(),
                root.clone(),
                None,
                None,
                lease(),
            ))
            .await,
        )
        .unwrap();
        assert_eq!(history[0]["subject"], message);
        let commit = history[0]["oid"].as_str().unwrap().to_owned();

        let diff = |file: &str, staged: bool| {
            crate::repository::repository_diff(
                app.state(),
                app.state(),
                id.clone(),
                root.clone(),
                file.to_owned(),
                staged,
                lease(),
            )
        };
        let unstaged = serde_json::to_value(ok(diff("tracked.txt", false)).await).unwrap();
        let patch = unstaged["patch"].as_str().unwrap();
        assert!(
            patch.contains("-before") && patch.contains("+after"),
            "{patch}"
        );
        let staged = serde_json::to_value(ok(diff("staged.txt", true)).await).unwrap();
        let patch = staged["patch"].as_str().unwrap();
        assert!(patch.contains("-old") && patch.contains("+new"), "{patch}");
        let whole = ok(crate::ssh::get_diff(
            lease(),
            app.state(),
            app.state(),
            id.clone(),
            directory.clone(),
            false,
        ))
        .await;
        assert!(
            whole.contains("+after") && !whole.contains("+new"),
            "{whole}"
        );

        let tree = serde_json::to_value(
            ok(crate::repository::repository_tree(
                app.state(),
                app.state(),
                id.clone(),
                root.clone(),
                commit,
                None,
                lease(),
            ))
            .await,
        )
        .unwrap();
        let blob = tree
            .as_array()
            .unwrap()
            .iter()
            .find(|entry| entry["path"] == "tracked.txt")
            .unwrap()["oid"]
            .as_str()
            .unwrap()
            .to_owned();
        let blob = serde_json::to_value(
            ok(crate::repository::repository_blob(
                app.state(),
                app.state(),
                id.clone(),
                root.clone(),
                blob,
                lease(),
            ))
            .await,
        )
        .unwrap();
        assert_eq!(blob["text"], "before\n");
        assert_eq!(blob["binary"], false);

        // `"` cannot be in an NTFS name, so it reaches Git as a pathspec that matches nothing.
        let quoted = serde_json::to_value(ok(diff("say \"hi\" & 100%.txt", false)).await).unwrap();
        assert_eq!(quoted["patch"], "");

        // UNC and device paths never reach Git, which would open an SMB share with them.
        #[cfg(windows)]
        for refused in [r"\\localhost\lazysh-missing\repo", r"\\?\C:\", r"\\.\C:\"] {
            let status = crate::repository::repository_status(
                app.state(),
                app.state(),
                id.clone(),
                refused.to_owned(),
                lease(),
            );
            assert_eq!(kind(status).await, "invalid_path", "{refused}");
            let whole = crate::ssh::get_diff(
                lease(),
                app.state(),
                app.state(),
                id.clone(),
                refused.to_owned(),
                false,
            );
            assert_eq!(kind(whole).await, "invalid_path", "{refused}");
        }
    }

    #[tokio::test]
    async fn local_exec_checks_revoked_lease_and_closed_session_before_spawn() {
        let (_temp, app, id, host) = resolved().await;
        let authority = AccessState::disabled();
        let stale = authority.lease(None).unwrap();
        authority.replace_renderer().unwrap();
        // If spawn is reached, this missing executable reports remote_command_failed.
        let command = Cmd::new(&[], &["lazysh-test-nonexistent-executable"]);
        let result = host
            .exec(&stale, &command, Duration::from_secs(1), 1024)
            .await;
        assert_eq!(result.unwrap_err().kind(), "app_locked");
        local_disconnect(app.state(), id).unwrap();
        let result = host
            .exec(&lease(), &command, Duration::from_secs(1), 1024)
            .await;
        assert_eq!(result.unwrap_err().kind(), "disconnected");
        let stream = local_arm(&host).spawn_stream(&lease(), &command).await;
        assert_eq!(stream.err().unwrap().kind(), "disconnected");
    }

    fn local_arm(host: &Host) -> &LocalHost {
        match host {
            Host::Local(local) => local,
            Host::Remote(_) => panic!("a local session resolves to the local arm"),
        }
    }
    async fn started(host: &Host, command: &Cmd) -> LocalStream {
        local_arm(host)
            .spawn_stream(&lease(), command)
            .await
            .unwrap()
    }
    /// All of a started command's output, and how it ended.
    async fn drained(mut stream: LocalStream) -> (Vec<u8>, &'static str) {
        let mut output = Vec::new();
        loop {
            match stream.next().await.unwrap() {
                Chunk::Data(data) => output.extend(data),
                Chunk::Failed => return (output, "failed"),
                Chunk::Closed => return (output, "closed"),
                Chunk::Other => {}
            }
        }
    }
    async fn acp_command(
        host: &Host,
        access: AccessLease,
        command: &Cmd,
    ) -> crate::acp_transport::AcpTransport {
        let process = local_arm(host)
            .spawn_stream(&access, command)
            .await
            .unwrap();
        crate::acp_transport::AcpTransport::own(
            crate::host::CommandStream::Local(Box::new(process)),
            access,
            host.closed(),
        )
    }
    fn prompt_fixture<'a>(
        app: &'a App<MockRuntime>,
        access: &AccessLease,
        host: &str,
        text: &str,
    ) -> impl Future<Output = Answer<()>> + 'a {
        crate::acp_sessions::acp_prompt(
            access.clone(),
            app.state(),
            app.state(),
            app.state(),
            host.into(),
            "fixture".into(),
            text.into(),
        )
    }
    async fn expect_acp(
        app: &App<MockRuntime>,
        access: &AccessLease,
        host: &str,
        expected: &[&str],
    ) {
        for item in expected {
            let frame = ok(crate::acp_sessions::acp_next(
                access.clone(),
                app.state(),
                host.into(),
                "fixture".into(),
            ))
            .await;
            assert_eq!(frame["type"], *item);
        }
    }
    async fn acp_cat(host: &Host, access: AccessLease) -> crate::acp_transport::AcpTransport {
        let process = local_arm(host)
            .spawn_stream(&access, &Cmd::new(&[], &["cat"]))
            .await
            .unwrap();
        crate::acp_transport::AcpTransport::own(
            crate::host::CommandStream::Local(Box::new(process)),
            access,
            host.closed(),
        )
    }

    #[tokio::test]
    async fn acp_duplex_sends_receives_and_stops_on_access_revocation() {
        let (_temp, _app, _id, host) = resolved().await;
        let authority = AccessState::disabled();
        let access = authority.lease(None).unwrap();
        let stream = acp_cat(&host, access).await;
        let request = b"{\"type\":\"start\",\"cwd\":\"/owned\"}\n".to_vec();
        stream.send(request.clone()).await.unwrap();
        assert_eq!(
            tokio::time::timeout(Duration::from_secs(2), stream.next())
                .await
                .unwrap()
                .unwrap(),
            Some(request)
        );
        authority.replace_renderer().unwrap();
        assert!(tokio::time::timeout(Duration::from_secs(3), stream.next())
            .await
            .unwrap()
            .is_err());
        assert!(stream.send(b"{}\n".to_vec()).await.is_err());
    }

    #[cfg(unix)]
    async fn real_acp_fixture(
        host: &mut Host,
        script: &str,
        forms: bool,
    ) -> (
        tempfile::TempDir,
        AccessLease,
        crate::acp_transport::AcpTransport,
    ) {
        use std::os::unix::fs::PermissionsExt;
        let fixture = tempfile::tempdir().unwrap();
        let agy = fixture.path().join("agy");
        fs::write(&agy, script).unwrap();
        fs::set_permissions(&agy, fs::Permissions::from_mode(0o755)).unwrap();
        let Host::Local(local) = host else {
            panic!("local host required")
        };
        local.env.push(("PATH".into(), path(fixture.path())));
        local.env.push(("HOME".into(), path(fixture.path())));
        let binary = std::env::var("LAZYSH_ACP_TEST_AGENT_BIN").unwrap();
        let access = lease();
        let mut command = Cmd::new(&[], &[&binary, "antigravity-acp-stream"]);
        if forms {
            command = command.arg("--forms");
        }
        let transport = acp_command(host, access.clone(), &command).await;
        transport
            .send(b"{\"type\":\"start\",\"cwd\":\"/owned\"}\n".to_vec())
            .await
            .unwrap();
        let mut ready = Vec::new();
        while !ready.contains(&b'\n') {
            ready.extend(
                tokio::time::timeout(Duration::from_secs(3), transport.next())
                    .await
                    .unwrap()
                    .unwrap()
                    .unwrap(),
            );
        }
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&ready).unwrap()["sessionId"],
            "owned-session"
        );
        (fixture, access, transport)
    }

    #[cfg(unix)]
    #[tokio::test]
    #[ignore = "requires LAZYSH_ACP_TEST_AGENT_BIN pointing to the built companion"]
    async fn acp_duplex_runs_real_companion_with_synthetic_provider() {
        let (_temp, app, id, mut host) = resolved().await;
        let (_fixture, access, transport) = real_acp_fixture(&mut host, r##"#!/bin/sh
IFS= read -r init
printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1}}'
IFS= read -r new
printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{"sessionId":"owned-session"}}'
IFS= read -r prompt
printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"owned-session","update":{}}}'
IFS= read -r cancel
case "$cancel" in *'"method":"session/cancel"'*) ;; *) exit 4 ;; esac
printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"stopReason":"cancelled"}}'
IFS= read -r end
"##, false).await;
        app.manage(crate::acp_sessions::AcpSessions::default());
        app.state::<crate::acp_sessions::AcpSessions>()
            .insert_test(&access, &id, transport)
            .await;
        ok(prompt_fixture(&app, &access, &id, "hello")).await;
        let accepted = ok(crate::acp_sessions::acp_next(
            access.clone(),
            app.state(),
            id.clone(),
            "fixture".into(),
        ))
        .await;
        assert_eq!(accepted["type"], "accepted");
        let update = ok(crate::acp_sessions::acp_next(
            access.clone(),
            app.state(),
            id.clone(),
            "fixture".into(),
        ))
        .await;
        assert_eq!(update["type"], "update");
        let handle = app.handle().clone();
        let waiter_access = access.clone();
        let waiter_host = id.clone();
        let waiter = tokio::spawn(async move {
            ok(crate::acp_sessions::acp_next(
                waiter_access,
                handle.state(),
                waiter_host,
                "fixture".into(),
            ))
            .await
        });
        tokio::task::yield_now().await;
        ok(crate::acp_sessions::acp_cancel(
            access.clone(),
            app.state(),
            id.clone(),
            "fixture".into(),
        ))
        .await;
        let accepted_cancel = tokio::time::timeout(Duration::from_secs(3), waiter)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(accepted_cancel["action"], "cancel");
        let finished = ok(crate::acp_sessions::acp_next(
            access.clone(),
            app.state(),
            id.clone(),
            "fixture".into(),
        ))
        .await;
        assert_eq!(finished["result"]["stopReason"], "cancelled");
        ok(crate::acp_sessions::acp_close(
            access,
            app.state(),
            id,
            "fixture".into(),
            None,
        ))
        .await;
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn acp_open_drops_question_forms_for_an_older_companion() {
        let (_temp, _app, _id, host) = resolved().await;
        let access = lease();
        for (refuses_forms, offered) in [(false, true), (true, false)] {
            let opened = crate::acp_sessions::start_stream(
                |forms| {
                    let script = if forms && refuses_forms {
                        "exit 2"
                    } else {
                        r#"read -r start; echo '{"type":"ready"}'; read -r end"#
                    };
                    let command = Cmd::new(&[], &["sh", "-c", script]);
                    let (host, access) = (&host, access.clone());
                    async move { Ok(acp_command(host, access, &command).await) }
                },
                &serde_json::json!({"type":"start","cwd":"/owned"}),
            )
            .await;
            let Ok((stream, forms, ready, _)) = opened else {
                panic!("stream did not start")
            };
            assert_eq!((forms, &ready["type"]), (offered, &"ready".into()));
            stream.close();
        }
    }

    // Build `lazysh-agent --features acp-form-test-fixtures`, then point
    // LAZYSH_ACP_TEST_AGENT_BIN at that binary and run this ignored test.
    #[cfg(unix)]
    #[tokio::test]
    #[ignore = "requires LAZYSH_ACP_TEST_AGENT_BIN built with acp-form-test-fixtures"]
    async fn acp_form_real_companion_negotiates_validates_and_expires() {
        tokio::time::timeout(Duration::from_secs(20), async {
        let (_temp, app, id, mut host) = resolved().await;
        let (_fixture, access, transport) = real_acp_fixture(&mut host, r##"#!/bin/sh
IFS= read -r init
case "$init" in *'"elicitation":{"form":{}}'*) ;; *) exit 2 ;; esac
printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1}}'
IFS= read -r new
printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{"sessionId":"owned-session"}}'
IFS= read -r prompt
printf '%s\n' '{"jsonrpc":"2.0","id":"q1","method":"elicitation/create","params":{"sessionId":"owned-session","mode":"form","message":"Choose","requestedSchema":{"type":"object","properties":{"choice":{"type":"string","enum":["a","b"]}},"required":["choice"]}}}'
IFS= read -r answer
case "$answer" in *'"id":"q1"'*'"action":"accept"'*'"choice":"b"'*) ;; *) exit 3 ;; esac
printf '%s\n' '{"jsonrpc":"2.0","id":"q2","method":"elicitation/create","params":{"sessionId":"owned-session","mode":"form","message":"Expire","requestedSchema":{"type":"object","properties":{}}}}'
IFS= read -r expired
case "$expired" in *'"id":"q2"'*'"action":"cancel"'*) ;; *) exit 4 ;; esac
printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"stopReason":"end_turn"}}'
IFS= read -r end
"##, true).await;
        app.manage(crate::acp_sessions::AcpSessions::default());
        app.state::<crate::acp_sessions::AcpSessions>()
            .insert_test_mode(&access, &id, transport, true)
            .await;
        ok(prompt_fixture(&app, &access, &id, "hello"))
        .await;
        expect_acp(&app, &access, &id, &["accepted"]).await;
        let form = ok(crate::acp_sessions::acp_next(
            access.clone(),
            app.state(),
            id.clone(),
            "fixture".into(),
        ))
        .await;
        assert_eq!(form["type"], "form");
        let token = form["request"]["token"].as_str().unwrap().to_owned();
        let answer = |choice: &str| {
            crate::acp_sessions::acp_answer_form(
                access.clone(),
                app.state(),
                id.clone(),
                "fixture".into(),
                token.clone(),
                "accept".into(),
                Some(serde_json::json!({"choice":choice})),
            )
        };
        assert_eq!(kind(answer("invalid")).await, "invalid_form_answer");
        ok(answer("b")).await;
        expect_acp(&app, &access, &id, &["formClosed", "form"]).await;
        let closed = tokio::time::timeout(
            Duration::from_secs(4),
            crate::acp_sessions::acp_next(
                access.clone(),
                app.state(),
                id.clone(),
                "fixture".into(),
            ),
        )
        .await
        .unwrap();
        let closed = ok(async { closed }).await;
        assert_eq!(closed["type"], "formClosed");
        assert_eq!(closed["request"]["reason"], "expired");
        expect_acp(&app, &access, &id, &["finished"]).await;
        ok(crate::acp_sessions::acp_close(
            access,
            app.state(),
            id,
            "fixture".into(),
            None,
        ))
        .await;
        }).await.expect("owned ACP form fixture timed out");
    }

    async fn register_acp(app: &App<MockRuntime>, host: &Host, id: &str, access: &AccessLease) {
        app.manage(crate::acp_sessions::AcpSessions::default());
        let stream = acp_cat(host, access.clone()).await;
        app.state::<crate::acp_sessions::AcpSessions>()
            .insert_test(access, id, stream)
            .await;
    }

    async fn register_receipt(
        app: &App<MockRuntime>,
        host: &Host,
        host_id: &str,
        access: &AccessLease,
        script: &str,
    ) {
        let transport =
            acp_command(host, access.clone(), &Cmd::new(&[], &["sh", "-c", script])).await;
        app.manage(crate::acp_sessions::AcpSessions::default());
        app.state::<crate::acp_sessions::AcpSessions>()
            .insert_test_mode(access, host_id, transport, true)
            .await;
    }
    async fn prompt_receipt(
        app: &App<MockRuntime>,
        access: &AccessLease,
        host_id: &str,
        expected: &str,
    ) {
        ok(prompt_fixture(app, access, host_id, "hello")).await;
        expect_acp(app, access, host_id, &["accepted", expected]).await;
    }
    async fn close_receipt(
        app: &App<MockRuntime>,
        access: AccessLease,
        host_id: String,
        kind: &str,
    ) {
        expect_acp(app, &access, &host_id, &[kind, "finished"]).await;
        ok(crate::acp_sessions::acp_close(
            access,
            app.state(),
            host_id,
            "fixture".into(),
            None,
        ))
        .await;
    }

    #[tokio::test]
    async fn acp_decision_requires_owned_live_receipt() {
        let (_temp, app, host_id, host) = resolved().await;
        let access = lease();
        let script = r##"IFS= read -r prompt
printf '%s\n' '{"type":"accepted","sessionId":"owned-session","action":"prompt"}'
printf '%s\n' '{"type":"permission","sessionId":"owned-session","request":{"token":"a4aa62a2-7370-4910-8417-a6bb3bf41929","title":"Read","toolCallId":"t","input":{"path":"/owned"},"options":[{"id":"yes","name":"Allow once","kind":"allow_once"}],"expiresInSeconds":60}}'
IFS= read -r decision
case "$decision" in *'"option":"yes"'*'"type":"decide"'*) ;; *) exit 2 ;; esac
printf '%s\n' '{"type":"permissionClosed","sessionId":"owned-session","request":{"token":"a4aa62a2-7370-4910-8417-a6bb3bf41929","reason":"selected"}}'
printf '%s\n' '{"type":"finished","sessionId":"owned-session","result":{"stopReason":"end_turn"}}'
IFS= read -r end
"##;
        register_receipt(&app, &host, &host_id, &access, script).await;
        let token = "a4aa62a2-7370-4910-8417-a6bb3bf41929";
        let decide = |host: &str, option: &str| {
            crate::acp_sessions::acp_decide(
                access.clone(),
                app.state(),
                host.into(),
                "fixture".into(),
                token.into(),
                option.into(),
            )
        };
        assert_eq!(kind(decide(&host_id, "yes")).await, "invalid_input");
        prompt_receipt(&app, &access, &host_id, "permission").await;
        assert_eq!(kind(decide("wrong-host", "yes")).await, "invalid_input");
        assert_eq!(kind(decide(&host_id, "unknown")).await, "invalid_input");
        ok(decide(&host_id, "yes")).await;
        assert_eq!(kind(decide(&host_id, "yes")).await, "invalid_input");
        close_receipt(&app, access, host_id, "permissionClosed").await;
    }

    #[tokio::test]
    async fn acp_form_answer_requires_owned_live_receipt() {
        let (_temp, app, host_id, host) = resolved().await;
        let access = lease();
        let script = r##"IFS= read -r prompt
printf '%s\n' '{"type":"accepted","sessionId":"owned-session","action":"prompt"}'
printf '%s\n' '{"type":"form","sessionId":"owned-session","request":{"token":"a4aa62a2-7370-4910-8417-a6bb3bf41929","message":"Choose","toolCallId":null,"schema":{"type":"object","properties":{}},"expiresInSeconds":60}}'
IFS= read -r decision
case "$decision" in *'"action":"decline"'*'"type":"formAnswer"'*) ;; *) exit 2 ;; esac
printf '%s\n' '{"type":"formClosed","sessionId":"owned-session","request":{"token":"a4aa62a2-7370-4910-8417-a6bb3bf41929","reason":"decline"}}'
printf '%s\n' '{"type":"finished","sessionId":"owned-session","result":{"stopReason":"end_turn"}}'
IFS= read -r end
"##;
        register_receipt(&app, &host, &host_id, &access, script).await;
        let token = "a4aa62a2-7370-4910-8417-a6bb3bf41929";
        let answer = |host: &str| {
            crate::acp_sessions::acp_answer_form(
                access.clone(),
                app.state(),
                host.into(),
                "fixture".into(),
                token.into(),
                "decline".into(),
                None,
            )
        };
        assert_eq!(kind(answer(&host_id)).await, "invalid_input");
        prompt_receipt(&app, &access, &host_id, "form").await;
        assert_eq!(kind(answer("wrong-host")).await, "invalid_input");
        assert_eq!(
            kind(crate::acp_sessions::acp_answer_form(
                access.clone(),
                app.state(),
                host_id.clone(),
                "fixture".into(),
                token.into(),
                "accept".into(),
                Some(serde_json::json!({"unexpected":true}))
            ))
            .await,
            "invalid_form_answer"
        );
        ok(answer(&host_id)).await;
        assert_eq!(kind(answer(&host_id)).await, "invalid_input");
        close_receipt(&app, access, host_id, "formClosed").await;
    }

    #[tokio::test]
    async fn acp_form_answer_rejects_revoked_access() {
        let (_temp, app, host_id, host) = resolved().await;
        let authority = AccessState::disabled();
        let access = authority.lease(None).unwrap();
        let script = r##"IFS= read -r prompt
printf '%s\n' '{"type":"accepted","sessionId":"owned-session","action":"prompt"}' '{"type":"form","sessionId":"owned-session","request":{"token":"a4aa62a2-7370-4910-8417-a6bb3bf41929","message":"Choose","toolCallId":null,"schema":{"type":"object","properties":{}},"expiresInSeconds":60}}'
IFS= read -r end
"##;
        register_receipt(&app, &host, &host_id, &access, script).await;
        prompt_receipt(&app, &access, &host_id, "form").await;
        authority.replace_renderer().unwrap();
        assert!(crate::acp_sessions::acp_answer_form(
            access,
            app.state(),
            host_id,
            "fixture".into(),
            "a4aa62a2-7370-4910-8417-a6bb3bf41929".into(),
            "decline".into(),
            None
        )
        .await
        .is_err());
    }

    #[tokio::test]
    async fn acp_commands_bind_host_and_retire_invalid_receipts() {
        let (_temp, app, id, host) = resolved().await;
        let access = lease();
        register_acp(&app, &host, &id, &access).await;
        for host_id in ["other-host", id.as_str()] {
            assert_eq!(
                kind(crate::acp_sessions::acp_decide(
                    access.clone(),
                    app.state(),
                    host_id.into(),
                    "fixture".into(),
                    "a4aa62a2-7370-4910-8417-a6bb3bf41929".into(),
                    "yes".into()
                ))
                .await,
                "invalid_input"
            );
        }
        assert_eq!(
            kind(crate::acp_sessions::acp_answer_form(
                access.clone(),
                app.state(),
                id.clone(),
                "fixture".into(),
                "a4aa62a2-7370-4910-8417-a6bb3bf41929".into(),
                "decline".into(),
                None
            ))
            .await,
            "invalid_input"
        );
        let wrong = prompt_fixture(&app, &access, "other-host", "hello");
        assert_eq!(kind(wrong).await, "invalid_input");
        ok(prompt_fixture(&app, &access, &id, "hello")).await;
        // The echo fixture sends a request instead of an allowed receipt: retire it.
        assert_eq!(
            kind(crate::acp_sessions::acp_next(
                access.clone(),
                app.state(),
                id.clone(),
                "fixture".into()
            ))
            .await,
            "invalid_input"
        );
        assert_eq!(
            kind(crate::acp_sessions::acp_cancel(
                access,
                app.state(),
                id,
                "fixture".into()
            ))
            .await,
            "invalid_input"
        );
    }

    #[tokio::test]
    async fn acp_close_interrupts_pending_reader() {
        let (_temp, app, id, host) = resolved().await;
        let access = lease();
        register_acp(&app, &host, &id, &access).await;
        let handle = app.handle().clone();
        let waiter_access = access.clone();
        let waiter_id = id.clone();
        let waiter = tokio::spawn(async move {
            kind(crate::acp_sessions::acp_next(
                waiter_access,
                handle.state(),
                waiter_id,
                "fixture".into(),
            ))
            .await
        });
        tokio::task::yield_now().await;
        ok(crate::acp_sessions::acp_close(
            access,
            app.state(),
            id,
            "fixture".into(),
            None,
        ))
        .await;
        let outcome = tokio::time::timeout(Duration::from_secs(3), waiter)
            .await
            .unwrap()
            .unwrap();
        assert!(matches!(outcome, "invalid_input" | "disconnected"));
    }

    #[tokio::test]
    async fn acp_duplex_stops_when_the_host_disconnects() {
        let (_temp, app, id, host) = resolved().await;
        let access = lease();
        let stream = acp_cat(&host, access).await;
        local_disconnect(app.state(), id).unwrap();
        assert!(tokio::time::timeout(Duration::from_secs(3), stream.next())
            .await
            .unwrap()
            .unwrap()
            .is_none());
        assert!(stream.send(b"{}\n".to_vec()).await.is_err());
    }

    #[tokio::test]
    async fn a_local_stream_hands_out_output_and_says_how_the_command_ended() {
        let (_temp, _app, _id, host) = resolved().await;
        let (output, end) =
            drained(started(&host, &Cmd::new(&[], &["git", "--version"])).await).await;
        assert!(String::from_utf8(output)
            .unwrap()
            .starts_with("git version"));
        assert_eq!(end, "closed");
        let failing = Cmd::new(&[], &["git", "--no-such-flag"]);
        let (output, end) = drained(started(&host, &failing).await).await;
        assert!(output.is_empty());
        assert_eq!(end, "failed");
    }
    #[tokio::test]
    async fn closing_or_dropping_a_local_stream_removes_a_child_that_ignores_end_of_input() {
        let (_temp, _app, _id, host) = resolved().await;
        let closed = started(&host, &slow()).await;
        let pid = closed.child.id().unwrap();
        closed.close().await;
        assert!(
            process_gone(pid).await,
            "closed child {pid} was not removed"
        );
        let dropped = started(&host, &slow()).await;
        let pid = dropped.child.id().unwrap();
        drop(dropped);
        assert!(
            process_gone(pid).await,
            "dropped child {pid} was not removed"
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn local_run_status_returns_a_failing_exit_as_data_where_run_refuses_it() {
        let (_temp, _app, _id, host) = resolved().await;
        let access = lease();
        let command = Cmd::new(&[], &["sh", "-c", "echo out; echo problem >&2; exit 3"]);
        let output = host.run_status(&access, &command).await.unwrap();
        assert_eq!(output.status, Some(3));
        assert_eq!(output.stdout, b"out\n");
        assert_eq!(output.stderr, b"problem\n");
        let refused = host.run(&access, &command).await.unwrap_err();
        assert_eq!(
            (refused.kind(), refused.message()),
            ("remote_command_failed", "problem")
        );
    }

    #[tokio::test]
    async fn local_exec_is_cancelled_by_closing_the_session() {
        let (_temp, app, id, host) = resolved().await;
        let access = lease();
        let slow = slow();
        let (result, ()) = tokio::join!(
            host.exec(&access, &slow, Duration::from_secs(60), 64 * 1024),
            async {
                tokio::time::sleep(Duration::from_millis(500)).await;
                local_disconnect(app.state(), id.clone()).unwrap();
            }
        );
        assert_eq!(result.unwrap_err().kind(), "disconnected");
        assert_eq!(
            Host::resolve(&app.state(), &app.state(), &id, &access)
                .await
                .err()
                .unwrap()
                .kind(),
            "disconnected"
        );
    }

    #[tokio::test]
    async fn local_exec_over_its_deadline_times_out_and_reaps_the_child() {
        let (temp, _app, _id, host) = resolved().await;
        let access = lease();
        let pid_file = temp.path().join("pid");
        let script;
        // PowerShell's first start on a busy runner can take most of a short deadline,
        // so it is warmed up outside the deadline, and a failed write ends the script
        // with its error on stderr instead of sleeping silently.
        let (command, deadline) = if cfg!(windows) {
            let warm = Command::new("powershell")
                .args(["-NoProfile", "-Command", "exit 0"])
                .status()
                .unwrap();
            assert!(warm.success(), "{warm:?}");
            script = format!(
                "$ErrorActionPreference = 'Stop'; Set-Content -LiteralPath '{}' -Value $PID; Start-Sleep 600",
                path(&pid_file)
            );
            (
                Cmd::new(&[], &["powershell", "-NoProfile", "-Command", &script]),
                Duration::from_secs(60),
            )
        } else {
            script = format!("echo $$ > '{}'; exec sleep 60", path(&pid_file));
            (
                Cmd::new(&[], &["sh", "-c", &script]),
                Duration::from_secs(15),
            )
        };
        let started = std::time::Instant::now();
        let result = host.exec(&access, &command, deadline, 64 * 1024).await;
        assert_eq!(
            result.as_ref().map(drop).unwrap_err().kind(),
            "timeout",
            "{result:?}"
        );
        assert!(started.elapsed() < deadline + Duration::from_secs(25));
        let pid: u32 = fs::read_to_string(&pid_file)
            .unwrap()
            .trim()
            .parse()
            .unwrap();
        assert!(
            process_gone(pid).await,
            "timed-out child {pid} was not reaped"
        );
        // A successful command still runs after a timeout in the same session.
        let version = host
            .run(&access, &Cmd::new(&[], &["git", "--version"]))
            .await
            .unwrap();
        assert!(version.starts_with("git version"), "{version}");
    }

    /// Removes what a test created outside its temporary directory, even when it fails.
    struct Remove(Vec<String>);
    impl Drop for Remove {
        fn drop(&mut self) {
            for file in &self.0 {
                let _ = fs::remove_file(file);
            }
        }
    }
    async fn upload(
        app: &App<MockRuntime>,
        id: &str,
        name: &str,
        data: &[u8],
        temporary: bool,
    ) -> Answer<crate::attachment_upload::Uploaded> {
        let reserved = ok(crate::attachment_upload::upload_reserve(
            lease(),
            app.state(),
            app.state(),
            id.into(),
            data.len(),
        ))
        .await;
        crate::attachment_upload::upload_file(
            lease(),
            app.state(),
            app.state(),
            id.into(),
            reserved.upload_id,
            name.into(),
            data.to_vec(),
            Some(temporary),
        )
        .await
    }

    /// A dangling link is a name in use: an upload neither follows nor replaces it.
    #[cfg(unix)]
    async fn refuses_a_dangling_link(app: &App<MockRuntime>, id: &str, directory: &Path) {
        let missing = directory.join("missing.txt");
        let link = directory.join("link.txt");
        std::os::unix::fs::symlink(&missing, &link).unwrap();
        assert_eq!(
            kind(upload(app, id, &path(&link), b"x", false)).await,
            "file_exists"
        );
        assert!(!missing.exists());
    }

    #[tokio::test]
    async fn local_uploads_create_private_distinct_files_and_never_replace_one() {
        let temp = tempfile::tempdir().unwrap();
        let (app, id) = app(temp.path()).await;
        let first = ok(upload(&app, &id, "shot.png", b"one", true)).await.path;
        let second = ok(upload(&app, &id, "shot.png", b"two", true)).await.path;
        let _remove = Remove(vec![first.clone(), second.clone()]);
        assert_ne!(first, second);
        let shared = if cfg!(unix) {
            PathBuf::from("/tmp")
        } else {
            std::env::temp_dir()
        };
        for (created, content) in [(&first, b"one"), (&second, b"two")] {
            let created = Path::new(created);
            assert_eq!(created.parent().unwrap(), shared);
            let name = created.file_name().unwrap().to_str().unwrap();
            assert!(
                name.starts_with("lazysh-") && name.ends_with("-shot.png"),
                "{name}"
            );
            assert_eq!(fs::read(created).unwrap(), content);
            #[cfg(unix)]
            assert_eq!(
                std::os::unix::fs::PermissionsExt::mode(
                    &fs::metadata(created).unwrap().permissions()
                ) & 0o777,
                0o600
            );
        }
        // An explicit path is created once and never replaced.
        let explicit = temp.path().join("explicit.txt");
        let uploaded = ok(upload(&app, &id, &path(&explicit), b"keep", false))
            .await
            .path;
        assert_eq!(Path::new(&uploaded), explicit);
        assert_eq!(
            kind(upload(&app, &id, &path(&explicit), b"replace", false)).await,
            "file_exists"
        );
        assert_eq!(fs::read(&explicit).unwrap(), b"keep");
        #[cfg(unix)]
        refuses_a_dangling_link(&app, &id, temp.path()).await;
        // Names are one file name, and a closed session takes no more uploads.
        assert_eq!(
            kind(upload(&app, &id, "folder/shot.png", b"x", true)).await,
            "invalid_path"
        );
        local_disconnect(app.state(), id.clone()).unwrap();
        assert_eq!(
            kind(crate::attachment_upload::upload_reserve(
                lease(),
                app.state(),
                app.state(),
                id,
                1
            ))
            .await,
            "disconnected"
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_filesystem_that_ignores_chmod_never_receives_a_private_attachment() {
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        let temp = tempfile::tempdir().unwrap();
        let create = |name: &str| {
            let file = fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o666)
                .open(temp.path().join(name))
                .unwrap();
            file.set_permissions(fs::Permissions::from_mode(0o644))
                .unwrap();
            file
        };
        let exposed = create("exposed");
        let refused = crate::host::local_fs::keep_private_with(&exposed, |_| {});
        assert_eq!(refused.unwrap_err().kind(), "upload_not_private");
        let repaired = create("repaired");
        crate::host::local_fs::keep_private(&repaired).unwrap();
        assert_eq!(
            repaired.metadata().unwrap().permissions().mode() & 0o777,
            0o600
        );
    }

    /// An HTTP server on this device's loopback that answers every request with `local`.
    async fn http_listener(address: &str) -> Option<u16> {
        let server = tokio::net::TcpListener::bind((address, 0)).await.ok()?;
        let port = server.local_addr().ok()?.port();
        tokio::spawn(async move {
            use tokio::io::{AsyncReadExt, AsyncWriteExt};
            while let Ok((mut socket, _)) = server.accept().await {
                tokio::spawn(async move {
                    let mut request = [0u8; 1024];
                    let _ = socket.read(&mut request).await;
                    let _ = socket
                        .write_all(
                            b"HTTP/1.1 200 OK\r\nContent-Length: 5\r\nConnection: close\r\n\r\nlocal",
                        )
                        .await;
                    let _ = socket.shutdown().await;
                });
            }
        });
        Some(port)
    }
    async fn get(port: u16) -> std::io::Result<String> {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let mut socket = tokio::net::TcpStream::connect(("127.0.0.1", port)).await?;
        socket
            .write_all(b"GET / HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n")
            .await?;
        let mut answer = String::new();
        socket.read_to_string(&mut answer).await?;
        Ok(answer)
    }
    async fn refuses(port: u16) -> bool {
        for _ in 0..50 {
            if tokio::net::TcpStream::connect(("127.0.0.1", port))
                .await
                .is_err()
            {
                return true;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        false
    }

    #[tokio::test]
    async fn local_previews_proxy_http_report_discovery_and_stop_with_the_session() {
        let temp = tempfile::tempdir().unwrap();
        let (app, id) = app(temp.path()).await;
        app.manage(crate::previews::PreviewState::default());
        let port = http_listener("127.0.0.1").await.unwrap();
        // Hosts without IPv6 loopback skip the second family.
        let v6 = http_listener("::1").await;
        let wanted: Vec<u16> = [Some(port), v6].into_iter().flatten().collect();
        let listeners = ok(crate::previews::discover_preview_ports(
            lease(),
            app.state(),
            app.state(),
            id.clone(),
            Some(wanted.clone()),
            Some(true),
        ))
        .await;
        let found = serde_json::to_value(listeners).unwrap();
        let found = found.as_array().unwrap();
        assert_eq!(found.len(), wanted.len(), "{found:?}");
        for row in found {
            assert_eq!(row["http"], true, "{row}");
        }
        assert!(found
            .iter()
            .any(|row| row["port"] == port && row["address"] == "127.0.0.1"));
        if let Some(v6) = v6 {
            assert!(found
                .iter()
                .any(|row| row["port"] == v6 && row["address"] == "[::1]"));
        }
        // A preview is a fresh loopback port in front of the dev server, which keeps its own.
        let start = || {
            crate::previews::start_preview(
                lease(),
                app.state(),
                app.state(),
                app.state(),
                id.clone(),
                port,
                None,
                None,
            )
        };
        let first = serde_json::to_value(ok(start()).await).unwrap();
        let second = serde_json::to_value(ok(start()).await).unwrap();
        let proxied = |preview: &serde_json::Value| preview["localPort"].as_u64().unwrap() as u16;
        assert_ne!(proxied(&first), port);
        assert_ne!(proxied(&first), proxied(&second));
        assert!(get(proxied(&first)).await.unwrap().ends_with("local"));
        assert!(get(port).await.unwrap().ends_with("local"));
        let listed = ok(crate::previews::list_previews(
            lease(),
            app.state(),
            app.state(),
            app.state(),
            id.clone(),
        ))
        .await;
        assert_eq!(listed.len(), 2);
        crate::previews::stop_preview(
            app.state(),
            id.clone(),
            first["id"].as_str().unwrap().into(),
        )
        .await
        .unwrap();
        assert!(refuses(proxied(&first)).await);
        assert!(get(proxied(&second)).await.unwrap().ends_with("local"));
        // Closing the session stops the proxy that is left.
        local_disconnect(app.state(), id).unwrap();
        assert!(refuses(proxied(&second)).await);
        assert!(get(port).await.unwrap().ends_with("local"));
    }

    /// A WSL session on a machine without WSL: `wsl.exe` is a script that checks the argument
    /// shape, runs the command from the home directory and answers `wslpath`, and the share root
    /// is `/`, so every Linux path of the "distribution" is a path of this machine.
    /// This fixture uses the host's real Linux identity and GNU utilities; native-linux-runtimes
    /// checks its complete case inventory and runs it. Neutral WSL target tests are separate.
    #[cfg(target_os = "linux")]
    mod wsl {
        use super::*;
        use crate::local::Wsl;
        use std::os::unix::fs::PermissionsExt;

        fn script(path: &Path, text: &str) -> PathBuf {
            fs::write(path, text).unwrap();
            fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
            path.to_owned()
        }
        /// Written once: executing a script that another test is still writing fails with
        /// "text file busy". A session passes `WSL_LOG` and `WSL_DRIVE` in its environment.
        fn fake_wsl() -> PathBuf {
            static SCRIPT: std::sync::OnceLock<(tempfile::TempDir, PathBuf)> =
                std::sync::OnceLock::new();
            SCRIPT
                .get_or_init(|| {
                    let dir = tempfile::tempdir().unwrap();
                    let path = script(
                        &dir.path().join("wsl.exe"),
                        r#"#!/bin/sh
{ for argument in "$@"; do printf '%s\n' "$argument"; done; echo --; } >> "${WSL_LOG:-/dev/null}"
[ "$1 $2 $3 $4 $5" = '-d Ubuntu --cd ~ -e' ] || { echo "unexpected wsl.exe arguments: $*" >&2; exit 2; }
shift 5
cd "$HOME" || exit 3
if [ "$1" = wslpath ]; then
  [ "$2 $3" = '-u -a' ] || exit 4
  printf '%s%s\n' "$WSL_DRIVE" "$(printf '%s' "$4" | cut -c3- | tr '\\' '/')"
  exit 0
fi
exec "$@"
"#,
                    );
                    (dir, path)
                })
                .1
                .clone()
        }
        fn log(dir: &Path) -> String {
            fs::read_to_string(dir.join("wsl.log")).unwrap_or_default()
        }
        /// The environment the fake `wsl.exe` of a session in `dir` reads.
        fn environment(dir: &Path) -> Vec<(String, String)> {
            vec![
                ("WSL_LOG".into(), path(&dir.join("wsl.log"))),
                ("WSL_DRIVE".into(), path(&dir.join("c"))),
            ]
        }
        fn companion_env(dir: &Path, data: &Path, bin: &str) -> Vec<(String, String)> {
            let mut env = environment(dir);
            env.extend([
                ("HOME".into(), path(dir)),
                ("XDG_DATA_HOME".into(), path(data)),
                ("PATH".into(), bin.into()),
            ]);
            env
        }
        fn system_tools(dir: &Path) -> PathBuf {
            let bin = dir.join("bin");
            fs::create_dir_all(&bin).unwrap();
            for name in ["sh", "uname", "id", "stat"] {
                std::os::unix::fs::symlink(format!("/usr/bin/{name}"), bin.join(name)).unwrap();
            }
            bin
        }
        fn isolated_wsl(dir: &Path, data: &Path, path_value: &str) -> PathBuf {
            script(
                &dir.join("isolated-wsl.exe"),
                &format!(
                    "#!/bin/sh\nunset ANDROID_HOME ANDROID_SDK_ROOT\nexport HOME={} XDG_DATA_HOME={} PATH={}\nshift 5\nexec \"$@\"\n",
                    crate::ssh::quote(&path(dir)),
                    crate::ssh::quote(&path(data)),
                    crate::ssh::quote(path_value),
                ),
            )
        }
        async fn session(root: &str) -> (tempfile::TempDir, App<MockRuntime>, String) {
            let temp = tempfile::tempdir().unwrap();
            let wsl = Wsl::with_root(fake_wsl(), "Ubuntu", PathBuf::from(root));
            let (app, id) = app(temp.path()).await;
            app.state::<LocalState>().bind_wsl(&id, wsl);
            app.state::<LocalState>()
                .set_test_env(environment(temp.path()));
            (temp, app, id)
        }
        fn managed_agent(app: &App<MockRuntime>, temp: &Path, text: &str) {
            let data = temp.join("data");
            let dir = data.join("lazysh/companion");
            fs::create_dir_all(&dir).unwrap();
            let agent = script(&dir.join("lazysh-agent"), text);
            fs::set_permissions(&agent, fs::Permissions::from_mode(0o700)).unwrap();
            app.state::<LocalState>()
                .set_test_env(companion_env(temp, &data, "/usr/bin:/bin"));
        }
        async fn host(app: &App<MockRuntime>, id: &str) -> Host {
            Host::resolve(&app.state(), &app.state(), id, &lease())
                .await
                .unwrap()
        }

        #[tokio::test]
        async fn every_command_runs_through_wsl_exe_from_the_home_directory_with_its_environment() {
            let (temp, app, id) = session("/").await;
            let mut host = host(&app, &id).await;
            static ENVIRONMENT: [(&str, &str); 1] = [("LAZYSH_FROM_COMMAND", "a b; $(x)")];
            let printed = Box::pin(host.run(
                &lease(),
                &Cmd::new(&ENVIRONMENT, &["printenv", "LAZYSH_FROM_COMMAND"]),
            ))
            .await
            .unwrap();
            assert_eq!(printed, "a b; $(x)\n");
            // No shell sits between lazysh and the program, so no argument is split or expanded.
            let printed = Box::pin(host.run(
                &lease(),
                &Cmd::new(&[], &["printf", "%s|", "a b", "c;d", "$HOME", "`x`"]),
            ))
            .await
            .unwrap();
            assert_eq!(printed, "a b|c;d|$HOME|`x`|");
            // The argument list wsl.exe received, one argument per line.
            assert!(
                log(temp.path()).starts_with(
                    "-d\nUbuntu\n--cd\n~\n-e\nenv\nLAZYSH_FROM_COMMAND=a b; $(x)\nprintenv\nLAZYSH_FROM_COMMAND\n--\n-d\nUbuntu\n--cd\n~\n-e\nprintf\n%s|\na b\n"
                ),
                "{}",
                log(temp.path())
            );
            // The home directory is the distribution user's, reported as the command ran in it.
            let home = Box::pin(host.home(&lease())).await.unwrap();
            assert_eq!(
                fs::canonicalize(home).unwrap(),
                fs::canonicalize(crate::local::home_dir().unwrap()).unwrap()
            );
            // With no companion in this distribution, the Windows companion cannot serve it.
            let bin = system_tools(temp.path());
            if let Host::Local(local) = &mut host {
                local.env.extend([
                    ("HOME".into(), path(temp.path())),
                    ("XDG_DATA_HOME".into(), path(&temp.path().join("data"))),
                    ("PATH".into(), path(&bin)),
                ]);
            }
            let companion = Box::pin(host.companion(&lease(), "lazysh-agent snapshot".into()))
                .await
                .unwrap_err();
            assert_eq!(companion.kind(), "remote_command_failed");
        }

        #[tokio::test]
        async fn a_wsl_session_runs_its_owned_managed_companion_with_literal_arguments() {
            let (temp, app, id) = session("/").await;
            managed_agent(
                &app,
                temp.path(),
                "#!/bin/sh\nprintf 'managed:%s:%s\\n' \"$1\" \"$2\"\n",
            );
            let host = host(&app, &id).await;
            let output =
                Box::pin(host.companion(&lease(), "lazysh-agent snapshot 'a b;$(x)'".into()))
                    .await
                    .unwrap();
            assert_eq!(output, "managed:snapshot:a b;$(x)\n");
            let mut stream = Box::pin(
                host.companion_stream(&lease(), "lazysh-agent watch 'stream value'".into()),
            )
            .await
            .unwrap();
            let mut output = Vec::new();
            loop {
                match stream.next().await.unwrap() {
                    Chunk::Data(bytes) => output.extend(bytes),
                    Chunk::Closed => break,
                    Chunk::Failed => panic!("the managed stream failed"),
                    Chunk::Other => {}
                }
            }
            assert_eq!(output, b"managed:watch:stream value\n");
            stream.close().await;

            // The usage collector page reads this session's companion, and an old one asks for an update.
            let status = || async {
                let answer = Box::pin(crate::usage_collector::usage_collector_status(
                    app.state(),
                    app.state(),
                    id.clone(),
                    lease(),
                ));
                serde_json::to_value(ok(answer).await).unwrap()
            };
            managed_agent(
                &app,
                temp.path(),
                r#"#!/bin/sh
[ "$*" = 'usage-collector status --limit 24' ] || exit 1
printf '%s' '{"schemaVersion":1,"observedAt":"2026-11-14T12:05:00Z","policyRevision":2,"accountQuotaEnabled":true,"collector":{"enabled":false,"intervalMinutes":30,"timer":{"state":"absent","linger":null}},"lastRun":null,"samples":{"state":"ok","count":0,"oldest":null,"newest":null,"bytes":0},"recent":[]}'
"#,
            );
            assert_eq!(status().await["state"], "ready");
            managed_agent(&app, temp.path(), "#!/bin/sh\nexit 2\n");
            assert_eq!(status().await["state"], "companion_required");
        }

        #[tokio::test]
        async fn a_host_whose_companion_cannot_resolve_relay_events_owns_none() {
            let (temp, app, id) = session("/").await;
            let event = "f4583e32-ccf0-46cb-9015-1bf5f5eb900d";
            let resolve = || {
                crate::ssh::agent_relay_resolve(
                    lease(),
                    app.state(),
                    app.state(),
                    id.clone(),
                    event.into(),
                    event.into(),
                    event.into(),
                )
            };
            for status in [2, 126, 127] {
                managed_agent(&app, temp.path(), &format!("#!/bin/sh\nexit {status}\n"));
                let owner = ok(Box::pin(resolve())).await;
                assert!(serde_json::to_value(owner).unwrap().is_null());
            }
            // A companion that fails for another reason is still a host that could not be asked.
            managed_agent(&app, temp.path(), "#!/bin/sh\nexit 1\n");
            assert!(Box::pin(resolve()).await.is_err());
        }

        #[tokio::test]
        async fn transcript_watch_page_preserves_legacy_local_companion_fallback() {
            use crate::transcript_watch::{agent_watch_start, TranscriptWatches, WatchTarget};

            let (temp, app, id) = session("/").await;
            app.manage(TranscriptWatches::default());
            let hello = r#"{"type":"hello","mode":"page","protocol":1,"agent":"codex","limit":50,"companion":"1.2.3"}"#;
            let page = r#"{"type":"page","page":{"schemaVersion":1,"agent":"codex","view":"active_branch","messages":[],"nextOffset":0,"hasMore":false,"truncated":false}}"#;
            let ready =
                |status| format!("#!/bin/sh\nprintf '%s\\n' '{hello}' '{page}'\nexit {status}\n");
            for (script, expected) in [
                ("#!/bin/sh\nexit 2\n".into(), "companion_required"),
                ("#!/bin/sh\nexit 1\n".into(), "remote_command_failed"),
                (ready(2), "remote_command_failed"),
                (ready(0), "page"),
            ] {
                managed_agent(&app, temp.path(), &script);
                let target = WatchTarget::Path {
                    agent: "codex".into(),
                    path: "/owned/rollout.jsonl".into(),
                    inline_images: false,
                    allow_large_history: true,
                    transcript_session_id: None,
                };
                let (send, mut read) = tokio::sync::mpsc::unbounded_channel();
                let events = tauri::ipc::Channel::new(move |body| {
                    let tauri::ipc::InvokeResponseBody::Json(raw) = body else {
                        unreachable!()
                    };
                    let _ = send.send(serde_json::from_str::<serde_json::Value>(&raw).unwrap());
                    Ok(())
                });
                ok(Box::pin(agent_watch_start(
                    lease(),
                    app.state(),
                    app.state(),
                    app.state(),
                    id.clone(),
                    target,
                    Some(crate::ssh::TranscriptWindow::default()),
                    events,
                )))
                .await;
                let last = tokio::time::timeout(Duration::from_secs(3), async {
                    loop {
                        let event = read.recv().await.unwrap();
                        if event["frame"]["type"] != "hello" {
                            break event;
                        }
                    }
                })
                .await
                .unwrap();
                assert_eq!(
                    last["reason"]
                        .as_str()
                        .or_else(|| last["frame"]["type"].as_str()),
                    Some(expected),
                    "{last}"
                );
            }
        }

        #[tokio::test]
        async fn wsl_companion_cannot_spawn_after_access_or_session_is_closed() {
            let (temp, app, id) = session("/").await;
            managed_agent(&app, temp.path(), "#!/bin/sh\nexit 0\n");
            let host = host(&app, &id).await;
            let before = log(temp.path());
            let authority = AccessState::disabled();
            let stale = authority.lease(None).unwrap();
            authority.replace_renderer().unwrap();
            assert_eq!(
                Box::pin(host.companion(&stale, "lazysh-agent snapshot".into()))
                    .await
                    .unwrap_err()
                    .kind(),
                "app_locked"
            );
            local_disconnect(app.state(), id).unwrap();
            assert_eq!(
                Box::pin(host.companion_stream(&lease(), "lazysh-agent watch".into()))
                    .await
                    .err()
                    .unwrap()
                    .kind(),
                "disconnected"
            );
            assert_eq!(log(temp.path()), before, "the launcher was invoked");
        }

        #[tokio::test]
        async fn a_long_acp_prompt_is_sent_in_parts_only_to_a_companion_that_takes_them() {
            for (status, frames) in [(2, 0), (0, 5)] {
                let (temp, app, id) = session("/").await;
                managed_agent(&app, temp.path(), &format!("#!/bin/sh\nexit {status}\n"));
                app.manage(crate::acp_sessions::AcpSessions::default());
                let access = lease();
                let received = temp.path().join("received");
                let cat = format!("exec /bin/cat >{}", crate::ssh::quote(&path(&received)));
                let transport = super::acp_command(
                    &host(&app, &id).await,
                    access.clone(),
                    &Cmd::new(&[], &["/bin/sh", "-c", &cat]),
                )
                .await;
                app.state::<crate::acp_sessions::AcpSessions>()
                    .insert_test(&access, &id, transport)
                    .await;
                let prompt = super::prompt_fixture(&app, &access, &id, &"x".repeat(40 * 1024));
                if frames == 0 {
                    assert_eq!(super::kind(prompt).await, "companion_outdated");
                } else {
                    super::ok(prompt).await;
                }
                let lines = || {
                    fs::read_to_string(&received)
                        .unwrap_or_default()
                        .lines()
                        .count()
                };
                tokio::time::timeout(Duration::from_secs(5), async {
                    while lines() < frames {
                        tokio::time::sleep(Duration::from_millis(10)).await;
                    }
                })
                .await
                .unwrap();
                assert_eq!(lines(), frames);
            }
        }

        #[tokio::test]
        async fn wsl_required_command_reports_old_managed_companion_without_replay() {
            let (temp, app, id) = session("/").await;
            let data = temp.path().join("data");
            let bin = system_tools(temp.path());
            let invoked = temp.path().join("invoked");
            script(
                &bin.join("lazysh-agent"),
                "#!/bin/sh\nprintf path >> \"$WSL_MARKER\"\n",
            );
            managed_agent(
                &app,
                temp.path(),
                "#!/bin/sh\nprintf managed >> \"$WSL_MARKER\"\nexit 2\n",
            );
            let mut env = companion_env(temp.path(), &data, &path(&bin));
            env.push(("WSL_MARKER".into(), path(&invoked)));
            app.state::<LocalState>().set_test_env(env);
            let host = host(&app, &id).await;
            let marker = "companion-required";
            let output =
                Box::pin(host.companion_required(&lease(), "lazysh-agent snapshot".into(), marker))
                    .await
                    .unwrap();
            assert_eq!(output.trim(), marker);
            assert_eq!(fs::read_to_string(invoked).unwrap(), "managed");
        }

        #[tokio::test]
        async fn a_wsl_companion_serves_event_journal_pages_and_an_old_one_is_reported_unsupported()
        {
            const JOURNAL: &str = "b714333f-82b1-4ee0-a383-6fd6dc1eca01";
            let (temp, app, id) = session("/").await;
            // A scripted companion: one page for the first read, a refusal of a cursor of another journal.
            managed_agent(
                &app,
                temp.path(),
                &format!(
                    r#"#!/bin/sh
printf '%s\n' "$*" >> "$HOME/arguments"
case "$*" in
  "event-journal --limit 50 --all-reasons") printf '%s' '{{"schemaVersion":1,"journalId":"{JOURNAL}","events":[{{"cursor":"1","id":"0a3c6b3e-2f6e-4b7e-9c1a-6a1b6f1d9e11","agent":"Codex","sessionId":"s","project":"/work","paneId":"%1","paneServer":"tmux:x","reason":"question","occurredAt":"2026-12-07T10:00:00.000000Z"}}],"nextAfter":"1","hasMore":false,"prunedThrough":"0","gap":false}}' ;;
  *) echo 'lazysh-agent: InvalidArgument: operation failed' >&2; exit 1 ;;
esac
"#
                ),
            );
            let read = |after: Option<&str>, journal: Option<&str>| {
                let (app, id) = (&app, id.clone());
                let (after, journal) = (after.map(str::to_owned), journal.map(str::to_owned));
                async move {
                    ok(Box::pin(crate::event_journal::companion_event_journal(
                        app.state(),
                        app.state(),
                        id,
                        after,
                        journal,
                        None,
                        lease(),
                    )))
                    .await
                }
            };
            let first = serde_json::to_value(read(None, None).await).unwrap();
            assert_eq!(first["events"][0]["reason"], "question");
            assert_eq!(first["nextAfter"], "1");
            let stale = serde_json::to_value(read(Some("1"), Some(JOURNAL)).await).unwrap();
            assert_eq!(stale, serde_json::json!({"reset": true}));
            assert_eq!(
                fs::read_to_string(temp.path().join("arguments")).unwrap(),
                format!("event-journal --limit 50 --all-reasons\nevent-journal --limit 50 --after 1 --journal-id {JOURNAL} --all-reasons\n")
            );
            // A companion with the journal but not the newer reasons is asked again without the flag.
            managed_agent(
                &app,
                temp.path(),
                &format!(
                    r#"#!/bin/sh
case "$*" in
  *--all-reasons) echo "error: unexpected argument '--all-reasons' found" >&2; exit 2 ;;
  *) printf '%s' '{{"schemaVersion":1,"journalId":"{JOURNAL}","events":[],"nextAfter":"7","hasMore":false,"prunedThrough":"0","gap":false}}' ;;
esac
"#
                ),
            );
            let without = serde_json::to_value(read(None, None).await).unwrap();
            assert_eq!(without["nextAfter"], "7");
            // A companion that predates the command: clap exits 2, which answers the marker, not an error.
            managed_agent(
                &app,
                temp.path(),
                "#!/bin/sh\necho \"error: unrecognized subcommand 'event-journal'\" >&2\nexit 2\n",
            );
            let old = serde_json::to_value(read(None, None).await).unwrap();
            assert_eq!(old, serde_json::json!({"unsupported": true}));
        }

        #[tokio::test]
        async fn wsl_companion_output_is_bounded_and_a_closed_stream_is_reaped() {
            let (temp, app, id) = session("/").await;
            managed_agent(&app, temp.path(), "#!/bin/sh\nif [ \"$1\" = flood ]; then head -c 2097152 /dev/zero; else echo $$; exec sleep 60; fi\n");
            let host = host(&app, &id).await;
            assert!(
                Box::pin(host.companion(&lease(), "lazysh-agent flood".into()))
                    .await
                    .is_err()
            );
            let mut stream = Box::pin(host.companion_stream(&lease(), "lazysh-agent watch".into()))
                .await
                .unwrap();
            let Chunk::Data(bytes) = stream.next().await.unwrap() else {
                panic!("missing process id")
            };
            let pid: u32 = std::str::from_utf8(&bytes).unwrap().trim().parse().unwrap();
            stream.close().await;
            assert!(
                process_gone(pid).await,
                "closed WSL launcher {pid} was not reaped"
            );
        }

        #[tokio::test]
        async fn wsl_account_usage_is_read_by_the_distributions_companion() {
            let (temp, app, id) = session("/").await;
            app.manage(crate::account_usage::UsageState::default());
            let data = temp.path().join("data");
            let bin = system_tools(temp.path());
            app.state::<LocalState>()
                .set_test_env(companion_env(temp.path(), &data, &path(&bin)));
            let read = || async {
                let response = ok(Box::pin(crate::account_usage::account_usage(
                    lease(),
                    app.state(),
                    app.state(),
                    app.state(),
                    id.clone(),
                )))
                .await;
                serde_json::to_value(response).unwrap()
            };
            // No companion in the distribution: said so, never this device's accounts.
            assert_eq!(read().await["state"], "companion_required");
            // The channel stays open while the companion reads: `timeout` ends `cat` only then.
            managed_agent(
                &app,
                temp.path(),
                r#"#!/bin/sh
printf '%s\n' "$*" > "$HOME/arguments"
timeout 0.5 cat >/dev/null
[ $? -eq 124 ] || exit 1
printf '%s' '{"schemaVersion":1,"source":"builtin","state":"ready","report":{"primary":"codex","entries":[{"id":"codex","name":"Distribution Codex","shortName":"Codex","plan":null,"status":"ready","stale":false,"fetchedAt":null,"rows":[]}]}}'
"#,
            );
            let ready = read().await;
            assert_eq!(ready["state"], "ready", "{ready}");
            assert_eq!(ready["report"]["entries"][0]["name"], "Distribution Codex");
            assert_eq!(
                fs::read_to_string(temp.path().join("arguments")).unwrap(),
                "account-usage --watch-channel\n"
            );
            // A companion that predates the command: clap exits 2.
            managed_agent(&app, temp.path(), "#!/bin/sh\nexit 2\n");
            assert_eq!(read().await["state"], "companion_required");
        }

        fn private_mode(file: &Path) -> u32 {
            fs::metadata(file).unwrap().permissions().mode() & 0o777
        }
        /// The error kind of an install of 9.9.9 that the host refuses.
        async fn refused(host: &Host) -> serde_json::Value {
            let failure = crate::companion::install::wsl::run_owned(
                host,
                &lease(),
                b"#!/bin/sh\necho 'lazysh-agent 9.9.9'\n".to_vec(),
                "9.9.9",
            )
            .await
            .unwrap_err();
            serde_json::to_value(failure).unwrap()["kind"].clone()
        }
        /// The bootstrap script runs as argv through `wsl.exe`, with `curl` replaced by a copy of an owned asset.
        fn installable(temp: &Path, app: &App<MockRuntime>, asset: &str) -> (PathBuf, PathBuf) {
            let bin = temp.join("curlbin");
            fs::create_dir_all(&bin).unwrap();
            script(
                &bin.join("curl"),
                "#!/bin/sh\nfor a; do case $a in -o) next=1;; *) [ -z \"${next-}\" ] || { cp \"$ASSET\" \"$a\"; next=; };; esac; done\n",
            );
            let asset_file = temp.join("asset");
            script(&asset_file, asset);
            let data = temp.join("data");
            let mut env = companion_env(temp, &data, &format!("{}:/usr/bin:/bin", path(&bin)));
            env.push(("ASSET".into(), path(&asset_file)));
            app.state::<LocalState>().set_test_env(env);
            (asset_file, data.join("lazysh/companion/lazysh-agent"))
        }
        #[tokio::test]
        async fn install_in_wsl_runs_the_pinned_bootstrap_inside_the_distribution_and_confirms_it()
        {
            let (temp, app, id) = session("/").await;
            let (asset, managed) = installable(
                temp.path(),
                &app,
                "#!/bin/sh\ncase \"$1\" in --version) echo 'lazysh-agent 9.9.9';; ingest) mkdir -p \"$LAZYSH_STATE_DIR\"; cat > \"$LAZYSH_STATE_DIR/e\";; snapshot) cat \"$LAZYSH_STATE_DIR/e\";; esac\n",
            );
            let host = host(&app, &id).await;
            let (installed, stages) = crate::companion::install::wsl::run_owned(
                &host,
                &lease(),
                fs::read(&asset).unwrap(),
                "9.9.9",
            )
            .await
            .unwrap();
            let installed = serde_json::to_value(installed).unwrap();
            assert_eq!(installed["status"], "installed");
            assert_eq!(installed["version"], "9.9.9");
            assert_eq!(fs::read(&managed).unwrap(), fs::read(&asset).unwrap());
            assert_eq!(private_mode(&managed), 0o700);
            assert!(
                stages
                    .iter()
                    .any(|stage| stage.contains("checkingInstalled")),
                "{stages:?}"
            );
            let calls = log(temp.path());
            assert!(
                calls.contains("-d\nUbuntu\n--cd\n~\n-e\nsh\n-c\n"),
                "every command ran as argv through wsl.exe in the distribution: {calls}"
            );
            // A second run finds the pinned version in place and changes nothing.
            let (again, _) = crate::companion::install::wsl::run_owned(
                &host,
                &lease(),
                fs::read(&asset).unwrap(),
                "9.9.9",
            )
            .await
            .unwrap();
            assert_eq!(serde_json::to_value(again).unwrap()["status"], "reused");
        }

        #[tokio::test]
        async fn install_in_wsl_refuses_a_download_that_does_not_match_the_pin_and_a_downgrade() {
            let (temp, app, id) = session("/").await;
            let (asset, managed) =
                installable(temp.path(), &app, "#!/bin/sh\necho 'lazysh-agent 9.9.9'\n");
            let host = host(&app, &id).await;
            // The distribution downloads other bytes than the release pins.
            fs::write(&asset, "#!/bin/sh\necho tampered\n").unwrap();
            assert_eq!(refused(&host).await, "companion_verification_failed");
            assert!(!managed.exists(), "a refused download installs nothing");
            // A newer managed companion is never replaced.
            fs::create_dir_all(managed.parent().unwrap()).unwrap();
            let newer = script(&managed, "#!/bin/sh\necho 'lazysh-agent 99.0.0'\n");
            fs::set_permissions(&newer, fs::Permissions::from_mode(0o700)).unwrap();
            assert_eq!(refused(&host).await, "companion_newer_installed");
        }

        #[tokio::test]
        async fn wsl_missing_or_unsafe_companions_never_fall_through_to_the_device() {
            let (temp, app, id) = session("/").await;
            let data = temp.path().join("data");
            let bin = system_tools(temp.path());
            let mut env = companion_env(temp.path(), &data, &path(&bin));
            env.push(("WSL_MARKER".into(), path(&temp.path().join("ran"))));
            app.state::<LocalState>().set_test_env(env);
            let host = host(&app, &id).await;
            let marker = "companion-required";
            let missing =
                Box::pin(host.companion_required(&lease(), "lazysh-agent snapshot".into(), marker))
                    .await
                    .unwrap();
            assert_eq!(missing.trim(), marker);
            let fallback = script(
                &bin.join("lazysh-agent"),
                "#!/bin/sh\nprintf path > \"$WSL_MARKER\"\nprintf 'path:%s\\n' \"$1\"\n",
            );
            assert_eq!(
                Box::pin(host.companion(&lease(), "lazysh-agent snapshot".into()))
                    .await
                    .unwrap(),
                "path:snapshot\n"
            );
            fs::remove_file(temp.path().join("ran")).unwrap();
            let dir = data.join("lazysh/companion");
            fs::create_dir_all(&dir).unwrap();
            let managed = script(&dir.join("lazysh-agent"), "#!/bin/sh\nexit 0\n");
            fs::set_permissions(&managed, fs::Permissions::from_mode(0o777)).unwrap();
            assert!(Box::pin(host.companion_required(
                &lease(),
                "lazysh-agent snapshot".into(),
                marker
            ))
            .await
            .is_err());
            assert!(
                !temp.path().join("ran").exists(),
                "an unsafe managed copy must not run the PATH fallback"
            );
            assert!(fallback.exists());
        }

        #[tokio::test]
        async fn files_and_a_repository_diff_are_read_inside_the_distribution() {
            let (temp, app, id) = session("/").await;
            let files = temp.path().join("my files & 100%");
            fs::create_dir_all(files.join("folder")).unwrap();
            fs::write(files.join("note.txt"), "hello 世界").unwrap();
            let list = |directory: &Path| {
                crate::ssh::list_directory(
                    lease(),
                    app.state(),
                    app.state(),
                    id.clone(),
                    path(directory),
                )
            };
            let names = ok(list(&files))
                .await
                .into_iter()
                .map(|entry| (entry.name, entry.is_dir))
                .collect::<Vec<_>>();
            assert_eq!(
                names,
                [("folder".to_owned(), true), ("note.txt".to_owned(), false)]
            );
            let read = crate::ssh::read_file(
                lease(),
                app.state(),
                app.state(),
                id.clone(),
                path(&files.join("note.txt")),
            );
            assert_eq!(ok(read).await, "hello 世界");

            let repository = temp.path().join("repo");
            fs::create_dir(&repository).unwrap();
            git(&repository, &["init", "-q"]);
            git(&repository, &["config", "user.name", "Wsl Test"]);
            git(
                &repository,
                &["config", "user.email", "wsl@example.invalid"],
            );
            fs::write(repository.join("tracked.txt"), "before\n").unwrap();
            git(&repository, &["add", "--", "."]);
            git(&repository, &["commit", "-qm", "first"]);
            fs::write(repository.join("tracked.txt"), "after\n").unwrap();
            let directory = path(&repository);
            let status = serde_json::to_value(
                ok(crate::repository::repository_status(
                    app.state(),
                    app.state(),
                    id.clone(),
                    directory.clone(),
                    lease(),
                ))
                .await,
            )
            .unwrap();
            assert_eq!(status["changes"][0]["path"], "tracked.txt");
            assert_eq!(status["changes"][0]["worktree"], "M");
            let diff = serde_json::to_value(
                ok(crate::repository::repository_diff(
                    app.state(),
                    app.state(),
                    id.clone(),
                    status["path"].as_str().unwrap().to_owned(),
                    "tracked.txt".to_owned(),
                    false,
                    lease(),
                ))
                .await,
            )
            .unwrap();
            assert!(diff.to_string().contains("+after"), "{diff}");
            // Git ran inside the distribution, not on this machine.
            assert!(log(temp.path()).contains("-e\nenv\nGIT_OPTIONAL_LOCKS=0\n"));
        }

        #[tokio::test]
        async fn only_this_distributions_paths_are_read_and_a_drive_path_is_translated_by_wslpath()
        {
            let (temp, app, id) = session("/").await;
            let note = temp.path().join("c").join("data").join("note.txt");
            fs::create_dir_all(note.parent().unwrap()).unwrap();
            fs::write(&note, "from the drive").unwrap();
            fs::write(temp.path().join("plain.txt"), "plain").unwrap();
            let read = |file: String| {
                crate::ssh::read_file(lease(), app.state(), app.state(), id.clone(), file)
            };
            let plain = path(&temp.path().join("plain.txt"));
            assert_eq!(ok(read(plain.clone())).await, "plain");
            let unc = format!(r"\\wsl.localhost\Ubuntu{}", plain.replace('/', r"\"));
            assert_eq!(ok(read(unc)).await, "plain");
            assert_eq!(ok(read(r"C:\data\note.txt".into())).await, "from the drive");
            assert!(log(temp.path()).contains("-e\nwslpath\n-u\n-a\nC:\\data\\note.txt\n"));
            let spawned = log(temp.path());

            for refused in [
                r"\\server\share\plain.txt".to_owned(),
                r"\\wsl.localhost\Debian\tmp\plain.txt".to_owned(),
                r"\\?\C:\Windows\win.ini".to_owned(),
                r"\\.\pipe\lazysh".to_owned(),
                format!("{}/../plain.txt", path(&temp.path().join("c"))),
                r"C:\data\..\..\Windows\win.ini".to_owned(),
                "plain.txt".to_owned(),
            ] {
                assert_eq!(
                    kind(read(refused.clone())).await,
                    "invalid_path",
                    "{refused}"
                );
            }
            // A directory for Git is a Linux path of the distribution.
            let status = crate::repository::repository_status(
                app.state(),
                app.state(),
                id.clone(),
                r"C:\data".into(),
                lease(),
            );
            assert_eq!(kind(status).await, "invalid_path");
            // Refusals never reach wsl.exe.
            assert_eq!(log(temp.path()), spawned);
        }

        #[tokio::test]
        async fn a_link_resolves_to_a_path_of_the_distribution_and_never_outside_it() {
            // The share root is compared with resolved link targets, so it is under the canonical temporary
            // directory: macOS's is behind the /var symlink.
            let temp = tempfile::Builder::new()
                .tempdir_in(std::env::temp_dir().canonicalize().unwrap())
                .unwrap();
            let share = temp.path().join("share");
            fs::create_dir_all(share.join("home/me")).unwrap();
            fs::write(share.join("home/me/target.txt"), "target").unwrap();
            std::os::unix::fs::symlink(
                share.join("home/me/target.txt"),
                share.join("home/me/inside"),
            )
            .unwrap();
            std::os::unix::fs::symlink(temp.path(), share.join("home/me/outside")).unwrap();
            let (app, id) = app(temp.path()).await;
            let wsl = Wsl::with_root(fake_wsl(), "Ubuntu", share);
            app.state::<LocalState>().bind_wsl(&id, wsl);
            let host = host(&app, &id).await;
            let stat = Box::pin(host.stat_file(&lease(), "/home/me/inside".into()))
                .await
                .unwrap();
            assert_eq!(stat.link.as_deref(), Some("/home/me/target.txt"));
            let stat = Box::pin(host.stat_file(&lease(), "/home/me/outside".into()))
                .await
                .unwrap_err();
            assert_eq!(stat.kind(), "invalid_path");
        }

        #[tokio::test]
        async fn wsl_capability_reports_only_a_checked_distribution_companion() {
            let temp = tempfile::tempdir().unwrap();
            let data = temp.path().join("data");
            let dir = data.join("lazysh/companion");
            let bin = temp.path().join("bin");
            fs::create_dir_all(&dir).unwrap();
            fs::create_dir_all(&bin).unwrap();
            let managed = script(&dir.join("lazysh-agent"), "#!/bin/sh\nexit 0\n");
            fs::set_permissions(&managed, fs::Permissions::from_mode(0o700)).unwrap();
            let fallback = script(&bin.join("lazysh-agent"), "#!/bin/sh\nexit 0\n");
            let path_value = format!("{}:/usr/bin:/bin", path(&bin));
            let wsl = Wsl::with_root(
                isolated_wsl(temp.path(), &data, &path_value),
                "Ubuntu",
                PathBuf::from("/"),
            );
            let source = |tools: crate::local::Tools| {
                serde_json::to_value(tools).unwrap()["companionSource"].clone()
            };
            assert_eq!(source(wsl.tools().await), "managed");
            fs::set_permissions(&managed, fs::Permissions::from_mode(0o777)).unwrap();
            assert_eq!(source(wsl.tools().await), serde_json::Value::Null);
            fs::remove_file(managed).unwrap();
            assert_eq!(source(wsl.tools().await), "path");
            fs::remove_file(fallback).unwrap();
            assert_eq!(source(wsl.tools().await), serde_json::Value::Null);
        }

        /// The fixture release installs inside the distribution beside nothing of the user's, answers as
        /// `herdr` there until the user has one of their own, and only it is removed (#5556).
        #[tokio::test]
        async fn a_wsl_session_installs_and_removes_only_the_managed_herdr_of_the_distribution() {
            let (temp, app, id) = session("/").await;
            let home = fs::canonicalize(temp.path()).unwrap();
            fs::set_permissions(&home, fs::Permissions::from_mode(0o700)).unwrap();
            let data = home.join("data");
            app.state::<LocalState>()
                .set_test_env(companion_env(&home, &data, "/usr/bin:/bin"));
            let host = host(&app, &id).await;
            // The stand-in release: the script checks the bytes, the CPU and that `--version` exits 0.
            let release = fs::read("/bin/echo").unwrap();
            let fixture = crate::companion::Owned::new(Path::new("/bin/echo"), "1.2.3");
            let managed = data.join("lazysh/herdr/herdr");
            let herdr = || Cmd::new(&[], &["herdr", "answers"]).herdr();

            let installed = fixture
                .on_device(&host, &lease())
                .await
                .unwrap_or_else(|failure| panic!("{}", failure.kind()));
            let installed = serde_json::to_value(installed).unwrap();
            assert_eq!(
                (installed["status"].as_str(), installed["path"].as_str()),
                (Some("installed"), Some(path(&managed).as_str()))
            );
            assert_eq!(fs::read(&managed).unwrap(), release);
            let printed = Box::pin(host.run(&lease(), &herdr())).await.unwrap();
            assert_eq!(printed, "answers\n");

            // A Herdr of the user's takes over, and removal leaves it alone.
            let own = home.join(".local/bin/herdr");
            fs::create_dir_all(own.parent().unwrap()).unwrap();
            fs::set_permissions(own.parent().unwrap(), fs::Permissions::from_mode(0o700)).unwrap();
            fs::set_permissions(home.join(".local"), fs::Permissions::from_mode(0o700)).unwrap();
            script(&own, "#!/bin/sh\necho own\n");
            let printed = Box::pin(host.run(&lease(), &herdr())).await.unwrap();
            assert_eq!(printed, "own\n");
            let removed = crate::companion::install::remove_on_device(&host, &lease())
                .await
                .unwrap();
            assert_eq!(serde_json::to_value(removed).unwrap()["status"], "removed");
            assert!(!managed.exists());
            assert_eq!(fs::read_to_string(&own).unwrap(), "#!/bin/sh\necho own\n");
            assert!(log(temp.path()).contains("lazysh-managed-herdr\ninstall\n"));
            assert!(
                fs::read_dir(&home).unwrap().all(|entry| !entry
                    .unwrap()
                    .file_name()
                    .to_string_lossy()
                    .starts_with(".lazysh-install-")),
                "the staged download stays behind"
            );
        }

        #[tokio::test]
        async fn a_wsl_attachment_is_a_private_new_file_in_the_distribution_and_never_replaces_one()
        {
            let (temp, app, id) = session("/").await;
            // Every byte value, and more than a pipe holds at once.
            let data: Vec<u8> = (0..=255).cycle().take(1024 * 1024).collect();
            let first = ok(upload(&app, &id, "shot.png", &data, true)).await.path;
            let empty = ok(upload(&app, &id, "shot.png", b"", true)).await.path;
            let _remove = Remove(vec![first.clone(), empty.clone()]);
            assert_ne!(first, empty);
            assert!(
                first.starts_with("/tmp/lazysh-") && first.ends_with("-shot.png"),
                "{first}"
            );
            assert_eq!(fs::read(&first).unwrap(), data);
            assert_eq!(fs::read(&empty).unwrap(), b"");
            assert_eq!(private_mode(Path::new(&first)), 0o600);
            assert_eq!(private_mode(Path::new(&empty)), 0o600);
            // It was written by a command inside the distribution.
            assert!(log(temp.path()).contains(&format!("\nsh\n{first}\nprivate\n")));

            // A drive path becomes its Linux path, and an explicit path is created once.
            fs::create_dir_all(temp.path().join("c/data")).unwrap();
            let linux = path(&temp.path().join("c/data/new.txt"));
            let uploaded = ok(upload(&app, &id, r"C:\data\new.txt", b"keep", false)).await;
            assert_eq!(uploaded.path, linux);
            for taken in [linux.as_str(), r"C:\data\new.txt"] {
                assert_eq!(
                    kind(upload(&app, &id, taken, b"replace", false)).await,
                    "file_exists"
                );
            }
            assert_eq!(fs::read(&linux).unwrap(), b"keep");
            refuses_a_dangling_link(&app, &id, temp.path()).await;
            for (refused, temporary, error) in [
                ("relative.txt", false, "invalid_path"),
                (r"\\server\share\x", false, "invalid_path"),
                ("/tmp/folder/", false, "invalid_path"),
                ("folder/shot.png", true, "invalid_path"),
                ("/no/such/folder/x", false, "remote_command_failed"),
            ] {
                assert_eq!(
                    kind(upload(&app, &id, refused, &data, temporary)).await,
                    error,
                    "{refused}"
                );
            }
        }

        #[tokio::test]
        async fn a_wsl_preview_reaches_a_listener_through_a_relay_inside_the_distribution() {
            use tokio::io::{AsyncReadExt, AsyncWriteExt};
            let (temp, app, id) = session("/").await;
            app.manage(crate::previews::PreviewState::default());
            let port = http_listener("127.0.0.1").await.unwrap();
            let listeners = ok(crate::previews::discover_preview_ports(
                lease(),
                app.state(),
                app.state(),
                id.clone(),
                Some(vec![port]),
                Some(true),
            ))
            .await;
            let found = serde_json::to_value(listeners).unwrap();
            assert_eq!(found[0]["port"], port, "{found}");
            assert_eq!(found[0]["http"], true, "{found}");
            assert!(log(temp.path()).contains("-e\nsh\n-c\nif command -v ss "));

            let preview = ok(crate::previews::start_preview(
                lease(),
                app.state(),
                app.state(),
                app.state(),
                id.clone(),
                port,
                None,
                None,
            ))
            .await;
            let proxied = serde_json::to_value(preview).unwrap()["localPort"]
                .as_u64()
                .unwrap() as u16;
            assert!(get(proxied).await.unwrap().ends_with("local"));
            assert!(log(temp.path()).contains(&format!("\nbash\n127.0.0.1\n{port}\n")));

            // Shutting down the input ends a relay whose server never closes.
            let server = tokio::net::TcpListener::bind(("127.0.0.1", 0))
                .await
                .unwrap();
            let silent = server.local_addr().unwrap().port();
            let host = host(&app, &id).await;
            let deadline = || tokio::time::Instant::now() + Duration::from_secs(10);
            let authority = lease();
            let (stream, accepted) = tokio::join!(
                Box::pin(host.connect_tcp(&authority, "127.0.0.1", silent, deadline())),
                server.accept()
            );
            let (mut stream, mut peer) = (stream.unwrap(), accepted.unwrap().0);
            stream.write_all(b"ping").await.unwrap();
            let mut received = [0u8; 4];
            peer.read_exact(&mut received).await.unwrap();
            assert_eq!(&received, b"ping");
            stream.shutdown().await.unwrap();
            let mut rest = Vec::new();
            tokio::time::timeout(Duration::from_secs(10), stream.read_to_end(&mut rest))
                .await
                .expect("the relay outlived its input")
                .unwrap();
            assert!(rest.is_empty());

            // A port nothing listens on fails to open, as an SSH channel does.
            drop(server);
            let Err(refused) =
                Box::pin(host.connect_tcp(&authority, "127.0.0.1", silent, deadline())).await
            else {
                panic!("connected to a closed port");
            };
            assert_eq!(refused.kind(), "remote_command_failed");
            local_disconnect(app.state(), id).unwrap();
            assert!(refuses(proxied).await);
        }

        #[tokio::test]
        async fn a_distribution_reports_attachments_previews_and_devices_only_with_its_own_tools() {
            let temp = tempfile::tempdir().unwrap();
            let data = temp.path().join("data");
            let bin = system_tools(temp.path());
            let tools = || async {
                let wsl = Wsl::with_root(
                    isolated_wsl(temp.path(), &data, &path(&bin)),
                    "Ubuntu",
                    PathBuf::from("/"),
                );
                serde_json::to_value(wsl.tools().await).unwrap()
            };
            let found = tools().await;
            assert_eq!(
                (&found["attachments"], &found["previews"], &found["devices"]),
                (&true.into(), &false.into(), &false.into())
            );
            std::os::unix::fs::symlink("/usr/bin/bash", bin.join("bash")).unwrap();
            script(&bin.join("adb"), "#!/bin/sh\nexit 0\n");
            // `adb` alone is not enough: the Devices view is the companion driving it.
            let found = tools().await;
            assert_eq!(
                (&found["previews"], &found["devices"]),
                (&true.into(), &false.into())
            );
            script(&bin.join("lazysh-agent"), "#!/bin/sh\nexit 0\n");
            assert_eq!(tools().await["devices"], true);
            fs::remove_file(bin.join("adb")).unwrap();
            assert_eq!(tools().await["devices"], false);
        }

        #[tokio::test]
        async fn wsl_devices_are_what_the_distributions_companion_lists() {
            let (temp, app, id) = session("/").await;
            managed_agent(
                &app,
                temp.path(),
                r#"#!/bin/sh
[ "$*" = 'devices list --platform android' ] || exit 1
printf '%s' '{"devices":[{"id":"emulator-5554"}],"avds":[]}'
"#,
            );
            let listed = ok(crate::devices::list_devices(
                lease(),
                app.state(),
                app.state(),
                id,
                "android".into(),
            ))
            .await;
            assert_eq!(listed["devices"][0]["id"], "emulator-5554");
        }

        #[tokio::test]
        async fn a_distribution_reports_files_and_repository_only_when_git_starts_inside_it() {
            let temp = tempfile::tempdir().unwrap();
            // Only git is in the distribution, whatever multiplexers this machine has.
            let bin = temp.path().join("bin");
            fs::create_dir(&bin).unwrap();
            std::os::unix::fs::symlink("/usr/bin/git", bin.join("git")).unwrap();
            let working = Wsl::with_root(
                isolated_wsl(temp.path(), &temp.path().join("data"), &path(&bin)),
                "Ubuntu",
                PathBuf::from("/"),
            );
            let reported = serde_json::to_value(working.tools().await).unwrap();
            assert_eq!(
                reported,
                serde_json::json!({"files": true, "repository": true, "companion": false, "companionSource": null, "attachments": false, "previews": false, "tmux": false, "herdr": false, "zellij": false, "rmux": false, "devices": false})
            );
            // `wsl.exe` fails when the distribution has no `git`.
            let missing = script(&temp.path().join("no-git.exe"), "#!/bin/sh\nexit 1\n");
            let reported = Wsl::with_root(missing, "Ubuntu", PathBuf::from("/"))
                .tools()
                .await;
            assert_eq!(
                serde_json::to_value(reported).unwrap(),
                serde_json::json!({"files": false, "repository": false, "companion": false, "companionSource": null, "attachments": false, "previews": false, "tmux": false, "herdr": false, "zellij": false, "rmux": false, "devices": false})
            );
        }
    }
}

/// Herdr is found on the PATH first and in its owner-checked user install directory last.
#[cfg(unix)]
mod herdr_install {
    use crate::host::with_herdr_install;
    use std::{ffi::OsString, fs, os::unix::fs::PermissionsExt, path::PathBuf};

    fn private_home() -> (tempfile::TempDir, PathBuf) {
        let temp = tempfile::tempdir().unwrap();
        // The admission walk refuses symbolic links, and some temporary roots are one.
        let home = fs::canonicalize(temp.path()).unwrap();
        fs::set_permissions(&home, fs::Permissions::from_mode(0o700)).unwrap();
        (temp, home)
    }
    fn join(directories: &[&std::path::Path]) -> OsString {
        std::env::join_paths(directories).unwrap()
    }

    fn install(home: &std::path::Path) -> PathBuf {
        let directory = home.join(".local/bin");
        fs::create_dir_all(&directory).unwrap();
        fs::write(directory.join("herdr"), "#!/bin/sh\n").unwrap();
        fs::set_permissions(directory.join("herdr"), fs::Permissions::from_mode(0o755)).unwrap();
        directory
    }

    #[test]
    fn the_user_install_directory_comes_after_the_path_and_a_path_hit_wins() {
        let (_temp, home) = private_home();
        let (empty, found) = (home.join("empty"), home.join("found"));
        fs::create_dir_all(&found).unwrap();
        fs::create_dir_all(&empty).unwrap();
        fs::write(found.join("herdr"), "").unwrap();
        let resolved =
            |path| with_herdr_install(Some(path), Some(home.clone()), Some(home.join("data")));
        // No install yet: the PATH is returned as it was.
        assert_eq!(resolved(join(&[&empty])), Some(join(&[&empty])));
        let directory = install(&home);
        assert_eq!(resolved(join(&[&empty])), Some(join(&[&empty, &directory])));
        assert_eq!(
            resolved(join(&[&found, &empty])).unwrap(),
            join(&[&found, &empty])
        );
        // A group-writable install directory is not trusted.
        fs::set_permissions(&directory, fs::Permissions::from_mode(0o775)).unwrap();
        assert_eq!(resolved(join(&[&empty])), Some(join(&[&empty])));
    }
    /// The Herdr this app installed on this Linux device answers only when the device has no other (#5315).
    #[cfg(target_os = "linux")]
    #[test]
    fn the_managed_herdr_of_this_device_comes_after_every_herdr_of_the_users() {
        let (_temp, home) = private_home();
        let (empty, data) = (home.join("empty"), home.join("data"));
        fs::create_dir_all(&empty).unwrap();
        let managed = data.join("lazysh/herdr");
        fs::create_dir_all(&managed).unwrap();
        fs::write(managed.join("herdr"), "#!/bin/sh\n").unwrap();
        fs::set_permissions(managed.join("herdr"), fs::Permissions::from_mode(0o700)).unwrap();
        let path = || {
            with_herdr_install(
                Some(join(&[&empty])),
                Some(home.clone()),
                Some(data.clone()),
            )
        };
        assert_eq!(path(), Some(join(&[&empty, &managed])));
        let user = install(&home);
        assert_eq!(path(), Some(join(&[&empty, &user])));
    }
}

mod sdk {
    use std::{ffi::OsString, fs, path::Path};

    fn assert_owned_device(output: &[u8]) {
        let json: serde_json::Value = serde_json::from_slice(output).unwrap();
        assert!(
            json["devices"]
                .as_array()
                .unwrap()
                .iter()
                .any(|device| device["id"] == "owned-device"),
            "{json}"
        );
    }

    #[tokio::test]
    #[ignore = "requires LAZYSH_TEST_AGENT_BIN pointing to a built companion"]
    async fn relative_sdk_and_path_match_the_real_companion_child_directory() {
        use crate::host::{adb_resolves, local_devices, Cmd, Host};
        use std::process::Command;

        const CHILD_AGENT: &str = "LAZYSH_SDK_MISSING_HOME_CHILD";
        if let Some(agent) = std::env::var_os(CHILD_AGENT) {
            assert!(crate::local::home_dir().is_none());
            assert!(local_devices().await);
            let (_keep_open, closed) = tokio::sync::watch::channel(false);
            let host = Host::device(&crate::local::LocalState::default(), closed, None);
            let command = Cmd::new(
                &[],
                &[
                    agent.to_str().unwrap(),
                    "devices",
                    "list",
                    "--platform",
                    "android",
                ],
            );
            let output = Box::pin(host.run(&super::local::lease(), &command))
                .await
                .unwrap();
            assert_owned_device(output.as_bytes());
            return;
        }

        let temp = tempfile::tempdir().unwrap();
        let home = temp.path().join("home");
        let app = temp.path().join("app");
        let tools = home.join("sdk/platform-tools");
        fs::create_dir_all(&tools).unwrap();
        fs::create_dir_all(&app).unwrap();
        let fixture = temp.path().join("adb_fixture.rs");
        fs::write(&fixture, r#"fn main() { if std::env::args().nth(1).as_deref() == Some("devices") { println!("List of devices attached\nowned-device device model:Owned"); } }"#).unwrap();
        let suffix = std::env::consts::EXE_SUFFIX;
        let adb = tools.join(format!("adb{suffix}"));
        assert!(Command::new("rustc")
            .arg(&fixture)
            .arg("-o")
            .arg(&adb)
            .status()
            .unwrap()
            .success());
        fs::create_dir_all(home.join("sdk/emulator")).unwrap();
        fs::copy(&adb, home.join(format!("sdk/emulator/emulator{suffix}"))).unwrap();
        fs::copy(&adb, tools.join(format!("emulator{suffix}"))).unwrap();
        fs::copy(&adb, home.join(format!("adb{suffix}"))).unwrap();
        fs::copy(&adb, home.join(format!("emulator{suffix}"))).unwrap();
        let agent = app.join(format!("lazysh-agent{suffix}"));
        fs::copy(
            std::env::var_os("LAZYSH_TEST_AGENT_BIN").expect("built companion path"),
            &agent,
        )
        .unwrap();

        for (sdk_variable, path) in [
            (Some("ANDROID_HOME"), OsString::from("sdk/platform-tools")),
            (
                Some("ANDROID_SDK_ROOT"),
                OsString::from("sdk/platform-tools"),
            ),
            (None, OsString::from("sdk/platform-tools")),
            (None, std::env::join_paths(["", ""]).unwrap()),
        ] {
            let sdk = sdk_variable.map(|_| OsString::from("sdk"));
            assert!(adb_resolves(sdk.clone(), &path, &home));
            assert!(!adb_resolves(sdk.clone(), &path, &app));
            let mut command = Command::new(&agent);
            command
                .args(["devices", "list", "--platform", "android"])
                .current_dir(&home)
                .env("LAZYSH_STATE_DIR", temp.path().join("state"))
                .env("PATH", &path)
                .env_remove("ANDROID_HOME")
                .env_remove("ANDROID_SDK_ROOT");
            if let Some(name) = sdk_variable {
                command.env(name, "sdk");
            }
            let output = command.output().unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
            assert_owned_device(&output.stdout);
        }

        // Only the child test sees an unavailable home and inherits our fixture working directory.
        let case = format!(
            "{}::relative_sdk_and_path_match_the_real_companion_child_directory",
            module_path!().split_once("::").unwrap().1
        );
        let output = Command::new(std::env::current_exe().unwrap())
            .args([&case, "--ignored", "--exact"])
            .current_dir(&home)
            .env(CHILD_AGENT, &agent)
            .env(
                if cfg!(windows) { "USERPROFILE" } else { "HOME" },
                temp.path().join("missing"),
            )
            .env("LAZYSH_STATE_DIR", temp.path().join("missing-home-state"))
            .env("ANDROID_HOME", "sdk")
            .env_remove("ANDROID_SDK_ROOT")
            .output()
            .unwrap();
        assert!(
            output.status.success() && String::from_utf8_lossy(&output.stdout).contains("1 passed"),
            "{}\n{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
    }

    fn adb_in(directory: &Path) {
        fs::create_dir_all(directory).unwrap();
        let name = if cfg!(windows) { "adb.exe" } else { "adb" };
        let path = directory.join(name);
        fs::write(&path, b"").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
        }
    }
    #[cfg(unix)]
    #[test]
    fn non_executable_adb_is_not_a_usable_device_capability() {
        use std::os::unix::fs::PermissionsExt;
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path().join("platform-tools");
        adb_in(&dir);
        let adb = dir.join("adb");
        fs::set_permissions(&adb, fs::Permissions::from_mode(0o644)).unwrap();
        assert_eq!(
            std::process::Command::new(&adb).spawn().unwrap_err().kind(),
            std::io::ErrorKind::PermissionDenied
        );
        assert!(!crate::host::adb_resolves(
            Some(temp.path().into()),
            &OsString::new(),
            temp.path()
        ));
    }
    #[cfg(unix)]
    #[test]
    fn device_tool_follows_executable_symlinks_and_skips_unusable_path_entries() {
        use std::os::unix::{
            fs::{symlink, PermissionsExt},
            process::CommandExt,
        };
        let temp = tempfile::tempdir().unwrap();
        let first = temp.path().join("first");
        let second = temp.path().join("second");
        adb_in(&first);
        adb_in(&second);
        fs::set_permissions(first.join("adb"), fs::Permissions::from_mode(0o644)).unwrap();
        fs::write(second.join("adb"), b"#!/bin/sh\nexit 0\n").unwrap();
        symlink(second.join("adb"), temp.path().join("linked-adb")).unwrap();
        assert!(crate::host::device_tool(
            &temp.path().join("linked-adb"),
            temp.path()
        ));
        let sdk = temp.path().join("sdk");
        fs::create_dir_all(sdk.join("platform-tools")).unwrap();
        let link = sdk.join("platform-tools/adb");
        symlink(first.join("adb"), &link).unwrap();
        let path = std::env::join_paths([&first, &second]).unwrap();
        assert!(crate::host::device_tool_on_path("adb", &path, temp.path()));
        assert!(!crate::host::adb_resolves(
            Some(sdk.clone().into()),
            &path,
            temp.path()
        ));
        fs::remove_file(&link).unwrap();
        symlink(second.join("adb"), &link).unwrap();
        assert!(crate::host::adb_resolves(
            Some(sdk.into()),
            &path,
            temp.path()
        ));
        let error = std::process::Command::new(temp.path().join("linked-adb"))
            .arg0("adb")
            .status()
            .unwrap();
        assert!(error.success());
    }
    #[cfg(unix)]
    #[test]
    fn relative_sdk_and_path_are_checked_from_the_child_directory() {
        let temp = tempfile::tempdir().unwrap();
        let home = temp.path().join("home");
        let app = temp.path().join("app");
        fs::create_dir_all(&app).unwrap();
        adb_in(&home.join("sdk/platform-tools"));
        fs::write(home.join("sdk/platform-tools/adb"), b"#!/bin/sh\nexit 0\n").unwrap();
        let path = OsString::from("sdk/platform-tools");
        assert!(crate::host::adb_resolves(None, &path, &home));
        assert!(!crate::host::adb_resolves(None, &path, &app));
        assert!(crate::host::adb_resolves(
            Some("sdk".into()),
            &OsString::new(),
            &home
        ));
        assert!(!crate::host::adb_resolves(
            Some("sdk".into()),
            &OsString::new(),
            &app
        ));
        assert!(std::process::Command::new("adb")
            .env("PATH", &path)
            .current_dir(&home)
            .status()
            .unwrap()
            .success());
        assert_eq!(
            std::process::Command::new("adb")
                .env("PATH", &path)
                .current_dir(&app)
                .status()
                .unwrap_err()
                .kind(),
            std::io::ErrorKind::NotFound
        );
        adb_in(&home);
        assert!(crate::host::adb_resolves(None, &OsString::new(), &home));
        assert!(!crate::host::adb_resolves(None, &OsString::new(), &app));
    }
    #[test]
    fn adb_is_found_only_where_the_companion_looks_for_it() {
        use crate::host::adb_resolves;
        let temp = tempfile::tempdir().unwrap();
        let (sdk, empty_sdk, bin) = (
            temp.path().join("sdk"),
            temp.path().join("empty-sdk"),
            temp.path().join("bin"),
        );
        fs::create_dir_all(&empty_sdk).unwrap();
        let path = std::env::join_paths([&bin]).unwrap();
        let sdk_root = |root: &Path| Some(OsString::from(root));
        assert!(!adb_resolves(None, &path, temp.path()));
        adb_in(&sdk.join("platform-tools"));
        // An SDK root is enough on its own, without any PATH.
        assert!(adb_resolves(sdk_root(&sdk), &OsString::new(), temp.path()));
        // adb on the PATH counts only when no SDK root is set: the companion never falls back.
        adb_in(&bin);
        assert!(adb_resolves(None, &path, temp.path()));
        assert!(!adb_resolves(sdk_root(&empty_sdk), &path, temp.path()));
    }
}

/// A local companion run answers the marker where the SSH wrapper does, and fails otherwise.
mod companion_answer {
    use crate::{host::companion_answer, ssh::ExecOutput};

    fn exit(status: Option<u32>, stdout: &str, stderr: &str) -> ExecOutput {
        ExecOutput {
            status,
            stdout: stdout.into(),
            stderr: stderr.into(),
        }
    }

    #[test]
    fn a_missing_or_older_companion_answers_the_marker_and_a_real_failure_keeps_its_message() {
        for status in [2, 126, 127] {
            assert_eq!(
                companion_answer(exit(Some(status), "", "usage"), "marker").unwrap(),
                "marker"
            );
        }
        assert_eq!(
            companion_answer(exit(Some(0), "{\"ok\":true}", ""), "marker").unwrap(),
            "{\"ok\":true}"
        );
        let failed = companion_answer(
            exit(
                Some(1),
                "",
                "lazysh-agent: HerdrFocusMissing: operation failed\n",
            ),
            "marker",
        )
        .unwrap_err();
        assert_eq!(failed.kind(), "remote_command_failed");
        assert_eq!(
            failed.message(),
            "lazysh-agent: HerdrFocusMissing: operation failed"
        );
        // A companion ended by a signal has no status and is not a marker.
        assert!(companion_answer(exit(None, "", ""), "marker").is_err());
    }
}
