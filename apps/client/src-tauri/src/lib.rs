mod account_usage;
mod acp_sessions;
mod acp_transport;
mod agent_models;
mod agent_screen;
mod app_icons;
mod app_lock;
mod apple_speech;
mod apple_status;
mod approvals;
mod attachment_upload;
mod auth_browser;
mod auth_hints;
mod auth_listeners;
mod auth_tunnel;
mod bindings;
mod browser_watch;
#[cfg(test)]
mod claude_rewind_fixture_data;
mod clipboard;
mod codex_native;
mod codex_service;
mod companion;
mod companion_notifications;
mod companion_settings;
mod companion_watch;
mod desktop_launch;
mod devices;
mod edge_gestures;
mod et;
mod event_journal;
mod file_transfer;
mod forward_agent;
mod herdr;
mod herdr_backend;
mod herdr_create;
mod herdr_guard;
mod herdr_pane_input;
mod herdr_path;
mod herdr_stock_input;
mod host;
mod host_browser;
mod host_clipboard;
mod identities;
mod keep_awake;
mod links;
mod local;
mod media;
mod mosh;
mod multiplexer;
mod multiplexer_history;
mod native_fonts;
#[cfg(desktop)]
mod native_program;
#[cfg(native_terminal_core)]
mod native_renderer;
mod native_terminal_surface;
mod notifications;
mod opencode_service;
mod previews;
mod private_keyboard;
mod pty_foreground;
mod push;
mod quick_terminal;
mod quick_terminal_output;
mod remote_notifications;
mod repository;
mod routing;
mod screen_reader;
mod session_background;
mod sftp_stream;
mod share;
mod soft_keyboard;
mod ssh;
mod sync;
mod terminal_core;
mod terminal_input;
mod theme_links;
mod theme_qr;
mod tmux_jump;
mod tmux_server;
mod transcript_watch;
mod ui_locale;
mod usage_collector;
mod vault;
mod voice;
mod zellij;
mod zellij_input;

/// Exact internal collection worker mode runs before any desktop UI is initialized.
#[cfg(desktop)]
pub fn account_usage_worker() -> Option<std::process::ExitCode> {
    lazysh_account_usage::worker_main()
}
#[cfg(not(desktop))]
pub fn account_usage_worker() -> Option<std::process::ExitCode> {
    None
}

/// A window created from its config cannot ask for page clipboard access, and WebKitGTK then refuses
/// `navigator.clipboard.readText()`, which the toolbar Paste button uses. `tauri.linux.conf.json` leaves
/// the window uncreated (`"create": false`); it is built here from the same config with that access.
/// A build with the native terminal makes the window and its web view transparent, so a surface below the
/// page shows through where the page paints nothing (#1331); the page paints everywhere else, as before.
/// WebKitGTK also refuses a permission request that nothing answers, so the microphone that dictation's
/// Record button opens (#13) and the camera that the theme QR scan opens (#5782) are granted here. A
/// cross-origin frame such as a preview still cannot ask for either.
#[cfg(target_os = "linux")]
fn build_unspawned_windows(app: &tauri::App) -> tauri::Result<()> {
    use tauri::webview::{PermissionKind, PermissionResponse};
    let config = app.config();
    for window in config.app.windows.iter().filter(|window| !window.create) {
        tauri::WebviewWindowBuilder::from_config(app.handle(), window)?
            .enable_clipboard_access()
            .on_permission_request(|_, kind| match kind {
                PermissionKind::Microphone | PermissionKind::Camera => PermissionResponse::Allow,
                _ => PermissionResponse::Default,
            })
            .transparent(cfg!(native_terminal_core))
            .build()?;
    }
    #[cfg(native_terminal_core)]
    native_terminal_surface::linux::record_display();
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(desktop)]
    let directory = match desktop_launch::parse(std::env::args_os(), std::env::current_dir) {
        Ok(directory) => directory,
        Err(error) => {
            eprintln!("lazysh: {error}");
            std::process::exit(2);
        }
    };
    #[cfg(mobile)]
    let directory = None;
    let builder = tauri::Builder::default();
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
        desktop_launch::secondary(app, args, cwd)
    }));
    builder
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_lazysh_apple_status::init())
        .plugin(tauri_plugin_lazysh_display_idle::init())
        .plugin(tauri_plugin_lazysh_auth_tab::init())
        .plugin(clipboard::init())
        .plugin(session_background::init())
        .plugin(auth_browser::init())
        .plugin(app_icons::init())
        .plugin(edge_gestures::init())
        .plugin(native_terminal_surface::init())
        .plugin(private_keyboard::init())
        .plugin(file_transfer::init())
        .plugin(screen_reader::init())
        .plugin(soft_keyboard::init())
        .plugin(tauri_plugin_lazysh_push::init())
        .plugin(tauri_plugin_lazysh_apple_speech::init())
        .plugin(
            tauri_plugin_opener::Builder::default()
                .open_js_links_on_click(false)
                .build(),
        )
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_lazysh_vault::init())
        .manage(app_lock::Runtime::default())
        .manage(keep_awake::Runtime::default())
        .manage(theme_links::ThemeLinks::default())
        .manage(theme_qr::QrState::default())
        .manage(previews::PreviewState::default())
        .manage(auth_tunnel::AuthTunnelState::default())
        .manage(auth_browser::Tab::default())
        .manage(devices::DeviceStreams::default())
        .manage(host_browser::HostBrowsers::default())
        .manage(transcript_watch::TranscriptWatches::default())
        .manage(acp_sessions::AcpSessions::default())
        .manage(codex_native::CodexNativeSessions::default())
        .manage(browser_watch::BrowserWatches::default())
        .manage(share::ShareState::default())
        .manage(voice::cloud::CloudState::default())
        .manage(sync::SyncState::default())
        .manage(local::LocalState::default())
        .manage(account_usage::UsageState::default())
        .manage(remote_notifications::RemoteState::default())
        .manage(desktop_launch::LaunchState::new(directory))
        .setup(|app| {
            use tauri::Manager;
            #[cfg(target_os = "linux")]
            build_unspawned_windows(app)?;
            #[cfg(all(
                any(target_os = "ios", target_os = "macos", target_os = "windows"),
                native_terminal_core
            ))]
            native_terminal_surface::desktop::install(app);
            #[cfg(feature = "sync-tls-acceptance")]
            sync::install_acceptance_root(app)?;
            #[cfg(feature = "gotify-tls-acceptance")]
            remote_notifications::install_acceptance_root(app)?;
            let mut state = ssh::AppState::new(app.path().app_config_dir()?)?;
            state.background = app
                .state::<session_background::Controller>()
                .inner()
                .clone();
            app.manage(state);
            local::install_cleanup(app)?;
            file_transfer::install(app)?;
            voice::cloud::install_cleanup(app)?;
            app.manage(voice::VoiceState::new(
                app.path().app_data_dir()?.join("voice-models"),
            )?);
            app_lock::install(app)?;
            remote_notifications::install(app);
            theme_links::install(app)?;
            Ok(())
        })
        .invoke_handler(|invoke: tauri::ipc::Invoke<tauri::Wry>| {
            if let Err(error) = app_lock::admit(&invoke) {
                invoke.resolver.reject(error);
                return true;
            }
            let handler: fn(tauri::ipc::Invoke<tauri::Wry>) -> bool = tauri::generate_handler![
                account_usage::account_usage,
                usage_collector::usage_collector_status,
                clipboard::clipboard_read,
                clipboard::clipboard_cancel,
                clipboard::clipboard_is_android,
                keep_awake::board_keep_awake_status,
                keep_awake::board_keep_awake_acquire,
                keep_awake::board_keep_awake_release,
                app_lock::app_lock_status,
                app_lock::app_lock_configure,
                app_lock::app_lock_ready,
                ui_locale::ui_locale_status,
                ui_locale::ui_locale_set,
                app_icons::app_icon_status,
                app_icons::set_app_icon,
                private_keyboard::terminal_private_keyboard,
                soft_keyboard::soft_keyboard,
                screen_reader::screen_reader_active,
                theme_links::theme_link_status,
                theme_links::theme_link_read,
                theme_links::theme_link_ack,
                theme_qr::theme_qr_decode,
                local::local_capability,
                desktop_launch::desktop_launch_read,
                desktop_launch::desktop_launch_ack,
                desktop_launch::desktop_launch_prepare_host,
                desktop_launch::desktop_launch_cancel,
                local::local_connect,
                local::local_agent_terminal,
                local::local_write,
                local::local_resize,
                local::local_ack,
                terminal_core::terminal_core_open,
                terminal_core::terminal_core_input,
                terminal_core::terminal_core_text,
                terminal_core::terminal_core_ansi_snapshot,
                terminal_core::terminal_core_release,
                terminal_core::terminal_core_snapshot,
                terminal_core::terminal_core_scroll,
                terminal_core::terminal_core_resize,
                terminal_core::terminal_core_set_active,
                terminal_core::terminal_core_theme,
                terminal_core::terminal_core_scrollback,
                terminal_core::terminal_core_selection_text,
                terminal_core::terminal_core_search,
                terminal_core::terminal_core_word_at,
                terminal_core::terminal_core_link_at,
                native_fonts::native_terminal_font_import,
                native_fonts::native_terminal_font_forget,
                terminal_core::terminal_core_line_at,
                terminal_core::terminal_core_line_ordinal,
                terminal_core::terminal_core_line_nth,
                terminal_core::terminal_core_buffer_range,
                terminal_core::terminal_core_copy_screen,
                terminal_core::terminal_core_select,
                terminal_core::terminal_core_close,
                terminal_core::terminal_core_available,
                terminal_core::native_terminal_probe,
                local::local_disconnect,
                apple_status::apple_status_capability,
                apple_status::apple_status_configure,
                apple_status::apple_status_publish,
                push::push_registration_status,
                push::push_registration_register,
                push::push_registration_provider,
                push::push_registration_enroll,
                push::push_registration_disable,
                push::push_registration_display,
                push::push_take_open,
                push::push_ack_open,
                apple_speech::apple_speech_capability,
                apple_speech::apple_speech_install,
                apple_speech::apple_speech_remove,
                apple_speech::apple_speech_transcribe,
                apple_speech::apple_speech_cancel,
                share::share_status,
                share::share_thumbnail,
                share::share_thumbnail_cancel,
                share::share_configure,
                share::share_forget,
                share::share_list,
                share::share_delete,
                share::share_upload_begin,
                share::share_upload_chunk,
                share::share_upload_finish,
                share::share_upload_cancel,
                mosh::transport_capabilities,
                ssh::connect_mosh,
                et::connect_et,
                links::open_web_url,
                auth_browser::inspect_auth_url,
                auth_browser::open_auth_url,
                devices::list_devices,
                devices::device_frame,
                devices::device_action,
                devices::ios_device_probe,
                devices::android_device_probe,
                devices::android_ui_tree,
                devices::android_ui_action,
                devices::android_device_action,
                devices::ios_device_action,
                devices::stream::device_stream_start,
                devices::stream::device_stream_next,
                devices::stream::device_stream_stop,
                host_browser::host_browser_start,
                host_browser::host_browser_next,
                host_browser::host_browser_ack,
                host_browser::host_browser_quality,
                host_browser::host_browser_navigate,
                host_browser::host_browser_pause,
                host_browser::host_browser_resume,
                host_browser::host_browser_control,
                host_browser::host_browser_input,
                host_browser::host_browser_stop,
                sync::sync_status,
                sync::sync_configure,
                sync::sync_recovery_key,
                sync::sync_forget,
                sync::sync_push,
                sync::sync_preview,
                sync::sync_apply,
                approvals::agent_approvals,
                event_journal::companion_event_journal,
                approvals::resolve_agent_approval,
                approvals::record_dialog_approval,
                agent_models::agent_models_list,
                agent_models::agent_models_set,
                agent_models::agent_codex_thread_open,
                codex_service::codex_service_list,
                codex_service::codex_service_reply,
                codex_service::codex_service_interrupt,
                opencode_service::opencode_service_list,
                opencode_service::opencode_service_reply,
                opencode_service::opencode_service_abort,
                notifications::notify_agent_attention,
                notifications::notification_test,
                remote_notifications::remote_notifications_status,
                remote_notifications::remote_notifications_configure,
                remote_notifications::remote_notifications_enroll,
                remote_notifications::remote_notifications_pause,
                remote_notifications::remote_notifications_resume,
                remote_notifications::remote_notifications_forget,
                edge_gestures::edge_gesture_exclusion,
                edge_gestures::edge_gesture_insets,
                edge_gestures::android_default_back,
                native_terminal_surface::native_terminal_surface_place,
                native_terminal_surface::native_terminal_surface_look,
                native_terminal_surface::native_terminal_surface_cell,
                native_terminal_surface::native_terminal_surface_remove,
                native_terminal_surface::native_terminal_surface_state,
                native_terminal_surface::native_terminal_surface_input,
                native_terminal_surface::native_terminal_surface_focus,
                session_background::open_notification_settings,
                session_background::request_notification_permission,
                voice::voice_models,
                voice::catalog::voice_model_catalog,
                voice::catalog::voice_download_model,
                voice::catalog::voice_download_cancel,
                voice::voice_import_begin,
                voice::voice_import_chunk,
                voice::voice_import_finish,
                voice::voice_remove_model,
                voice::voice_transcribe,
                voice::voice_cancel,
                voice::parakeet::voice_parakeet_status,
                voice::parakeet::voice_parakeet_install,
                voice::parakeet::voice_parakeet_remove,
                voice::parakeet::voice_parakeet_transcribe,
                voice::parakeet::voice_parakeet_cancel,
                voice::cloud::voice_cloud_status,
                voice::cloud::voice_cloud_enroll,
                voice::cloud::voice_cloud_refresh,
                voice::cloud::voice_cloud_forget,
                voice::cloud::voice_cloud_begin,
                voice::cloud::voice_cloud_transcribe,
                voice::cloud::voice_cloud_cancel,
                identities::generate_identity,
                identities::inspect_identity,
                vault::has_credentials,
                vault::credential_protection,
                vault::cancel_credential_auth,
                vault::export_saved_identity,
                vault::forget_credentials,
                repository::repository_status,
                repository::repository_history,
                repository::repository_tree,
                repository::repository_blob,
                repository::repository_image,
                media::file_media,
                media::media_playback,
                repository::repository_diff,
                multiplexer::multiplexer_tree,
                multiplexer_history::multiplexer_history,
                tmux_jump::tmux_jump_snapshot,
                tmux_jump::tmux_jump,
                tmux_jump::chat::tmux_chat,
                herdr_backend::herdr_backend_select,
                herdr_guard::herdr_chat,
                herdr_pane_input::herdr_pane_input,
                herdr_stock_input::herdr_agent_input,
                herdr_stock_input::herdr_agent_screen,
                herdr::herdr_fresh_agent_screen,
                zellij_input::zellij_agent_input,
                zellij_input::zellij_agent_screen,
                zellij_input::zellij_agent_other,
                pty_foreground::pty_foreground_proof,
                pty_foreground::pty_agent_input,
                herdr::herdr_tree,
                herdr::agent_herdr_conversation,
                acp_sessions::acp_open,
                acp_sessions::acp_prompt,
                acp_sessions::acp_resume,
                acp_sessions::acp_cancel,
                acp_sessions::acp_next,
                acp_sessions::acp_decide,
                acp_sessions::acp_answer_form,
                acp_sessions::acp_close,
                codex_native::codex_native_open,
                codex_native::codex_native_start,
                codex_native::codex_native_send,
                codex_native::codex_native_next,
                codex_native::codex_native_answer,
                codex_native::codex_native_stop,
                codex_native::codex_native_close,
                transcript_watch::agent_watch_start,
                transcript_watch::agent_watch_stop,
                browser_watch::browser_watch_start,
                browser_watch::browser_watch_stop,
                browser_watch::browser_shim_status,
                herdr::herdr_action,
                herdr_create::herdr_workspace_plan,
                herdr_create::herdr_workspace_create,
                herdr_create::multiplexer_launch_plan,
                herdr_create::multiplexer_launch,
                herdr_create::terminal_launch_plan,
                herdr_create::terminal_launch_prepare,
                herdr_create::herdr_agent_kinds,
                herdr_create::herdr_repository,
                quick_terminal::terminal_tab_run,
                quick_terminal::terminal_tab_focus,
                quick_terminal_output::terminal_tab_output,
                zellij::zellij_action,
                zellij::zellij_tabs,
                zellij::zellij_panes,
                zellij::zellij_jump_tabs,
                zellij::zellij_display_pane,
                multiplexer::multiplexer_sessions,
                multiplexer::tmux_action,
                ssh::attach_multiplexer,
                ssh::agent_terminal,
                previews::start_preview,
                previews::stop_preview,
                previews::list_previews,
                previews::discover_preview_ports,
                auth_listeners::check_auth_listener,
                auth_tunnel::start_auth_tunnel,
                auth_tunnel::stop_auth_tunnel,
                auth_tunnel::list_auth_tunnels,
                ssh::list_hosts,
                ssh::save_host,
                ssh::delete_host,
                ssh::trust_host_key,
                ssh::connect,
                ssh::file_control::restore_file_transfer,
                ssh::file_control::restore_host_tools,
                ssh::adopt_session,
                ssh::write_stdin,
                ssh::ack_output,
                ssh::resize,
                ssh::disconnect,
                ssh::probe_connections,
                ssh::list_directory,
                ssh::host_home,
                file_transfer::host_file_stat,
                file_transfer::host_file_download,
                file_transfer::host_file_cancel,
                file_transfer::host_file_deliver,
                ssh::read_file,
                attachment_upload::upload_reserve,
                attachment_upload::upload_cancel,
                attachment_upload::upload_file,
                host_clipboard::host_clipboard_copy,
                ssh::get_diff,
                ssh::list_multiplexer_sessions,
                ssh::attach_tmux,
                ssh::agent_snapshot,
                ssh::agent_reported_history,
                ssh::agent_relay_resolve,
                ssh::agent_reported_history_reference,
                tmux_jump::chat::agent_reported_startup,
                ssh::agent_reported_conversation,
                companion::install_companion,
                companion::install_companion_from_device,
                companion::check_companion_update,
                companion::rollback_companion,
                companion::install_managed_herdr,
                companion::remove_managed_herdr,
                companion::managed_herdr_offer,
                companion::install_setup_managed_herdr,
                companion::companion_version,
                companion::hooks::companion_hooks,
                companion::hooks::companion_hook_discovery,
                companion::setup::companion_setup,
                companion_settings::get_companion_schedule,
                companion_settings::update_companion_schedule,
                companion_settings::set_companion_timer,
                companion_settings::get_companion_settings,
                companion_settings::companion_update_notice,
                companion_settings::update_companion_settings,
                companion_settings::get_host_browser_settings,
                companion_settings::update_host_browser_settings,
                companion_notifications::get_notification_policy,
                companion_notifications::update_notification_policy,
                companion_notifications::get_account_quota_policy,
                companion_notifications::update_account_quota_policy,
                companion_settings::get_host_features,
                companion_settings::update_host_features,
                companion_settings::host_browser_clear_data,
                companion_settings::host_browser_discover,
                ssh::agent_transcript,
                ssh::agent_usage,
                ssh::agent_transcripts,
                ssh::agent_history
            ];
            handler(invoke)
        })
        .run(tauri::generate_context!())
        .expect("failed to start lazysh");
}

#[cfg(all(test, target_os = "linux"))]
mod linux_window_tests {
    use std::io::{Read, Write};
    use tauri::Manager;
    use webkit2gtk::{SettingsExt, WebViewExt};

    /// The app's page asks for each device and reports them with what its cross-origin frame got.
    const PAGE: &str = r#"<script>
        const frame = new Promise(resolve => onmessage = event => resolve(event.data));
        const open = media => navigator.mediaDevices.getUserMedia(media).then(stream => {
            stream.getTracks().forEach(track => track.stop());
            return 'opened';
        }, error => error.name);
        (async () => {
            const outcomes = [await open({audio: true}), await open({video: true}), await frame];
            document.title = 'media:' + outcomes.join(' ');
        })();
    </script><iframe sandbox="allow-scripts allow-forms allow-same-origin" src="FRAME"></iframe>"#;

    /// Another origin, in a frame sandboxed as `PreviewFrame.tsx` sandboxes a forwarded preview.
    const FRAME: &str = "<script>navigator.mediaDevices.getUserMedia({video: true}).then(
        () => 'opened', error => error.name).then(outcome => parent.postMessage(outcome, '*'))</script>";

    /// Each call answers on a loopback port of its own, so the two pages have different origins.
    fn serve(page: String) -> String {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("a loopback port");
        let url = format!("http://{}/", listener.local_addr().expect("its address"));
        std::thread::spawn(move || {
            for mut stream in listener.incoming().flatten() {
                let _ = stream.read(&mut [0; 4096]);
                let _ = write!(
                    stream,
                    "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nConnection: close\r\n\r\n{page}"
                );
            }
        });
        url
    }

    /// WebKit's mock capture devices stand in for a microphone and a camera. This cannot be a WebDriver
    /// case: WebKit grants an automated view both whatever the application answers.
    #[test]
    #[ignore = "needs a display (xvfb-run)"]
    fn the_bundled_window_grants_only_its_own_page_the_microphone_and_camera() {
        let mut context = tauri::test::mock_context(tauri::test::noop_assets());
        // WebKit keeps its data under this name; the mock identifier is empty.
        context.config_mut().identifier = "app.lazysh.client.window-test".into();
        context
            .config_mut()
            .app
            .windows
            .push(tauri::utils::config::WindowConfig {
                create: false,
                ..Default::default()
            });
        let (answered, answer) = std::sync::mpsc::channel();
        let app = tauri::Builder::default()
            .any_thread()
            .setup(move |app| {
                super::build_unspawned_windows(app)?;
                let handle = app.handle().clone();
                let window = app
                    .get_webview_window("main")
                    .expect("the configured window");
                window.with_webview(move |webview| {
                    let view = webview.inner();
                    view.settings()
                        .expect("settings")
                        .set_enable_mock_capture_devices(true);
                    view.connect_title_notify(move |view| {
                        let title = view.title().unwrap_or_default();
                        if let Some(outcome) = title.strip_prefix("media:") {
                            let _ = answered.send(outcome.to_owned());
                            handle.exit(0);
                        }
                    });
                    let page = PAGE.replace("FRAME", &serve(FRAME.into()));
                    view.load_uri(&serve(page));
                })?;
                Ok(())
            })
            .build(context)
            .expect("the application");
        let unanswered = app.handle().clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_secs(30));
            unanswered.exit(1);
        });
        app.run_return(|_, _| {});
        assert_eq!(
            answer.try_recv().as_deref(),
            Ok("opened opened NotAllowedError")
        );
    }
}
