#!/usr/bin/env bash
# The local-session cases Linux and Windows must compile and run: a renamed, missing, unlisted or ignored one fails here,
# so the `local::` test step that follows cannot pass with a case silently gone. Add a new case to the list it compiles on.
set -euo pipefail

cases=(
  host::tests::local::a_file_that_shrinks_during_a_local_download_fails_and_leaves_nothing
  host::tests::local::a_local_stream_hands_out_output_and_says_how_the_command_ended
  host::tests::local::acp_close_interrupts_pending_reader
  host::tests::local::acp_commands_bind_host_and_retire_invalid_receipts
  host::tests::local::acp_decision_requires_owned_live_receipt
  host::tests::local::acp_duplex_sends_receives_and_stops_on_access_revocation
  host::tests::local::acp_duplex_stops_when_the_host_disconnects
  host::tests::local::acp_form_answer_rejects_revoked_access
  host::tests::local::acp_form_answer_requires_owned_live_receipt
  host::tests::local::cancelling_a_local_download_stops_it_and_removes_the_partial_copy
  host::tests::local::closing_or_dropping_a_local_stream_removes_a_child_that_ignores_end_of_input
  host::tests::local::local_downloads_refuse_directories_unconfirmed_links_and_unconfirmed_large_files
  host::tests::local::local_downloads_stage_exact_bytes_report_progress_and_never_run_or_overwrite
  host::tests::local::local_exec_checks_revoked_lease_and_closed_session_before_spawn
  host::tests::local::local_exec_is_cancelled_by_closing_the_session
  host::tests::local::local_exec_over_its_deadline_times_out_and_reaps_the_child
  host::tests::local::local_files_list_and_read_with_remote_bounds
  host::tests::local::local_previews_proxy_http_report_discovery_and_stop_with_the_session
  host::tests::local::local_repository_shows_changes_history_and_diffs_through_git_argv
  host::tests::local::local_uploads_create_private_distinct_files_and_never_replace_one
  host::tests::local::only_the_three_newest_finished_copies_stay_staged_for_other_apps
)
# Ignored on purpose (each needs a purpose-built companion); any other ignored case fails.
skipped=()
if [ "${RUNNER_OS:-Linux}" = Windows ]; then
  cases+=(
    local::windows_launch_tests::native_windows_agent_exec_and_cmd_use_the_confirmed_directory_and_owned_conpty
  )
else
  cases+=(
    host::tests::local::a_filesystem_that_ignores_chmod_never_receives_a_private_attachment
    host::tests::local::acp_duplex_runs_real_companion_with_synthetic_provider
    host::tests::local::acp_open_drops_question_forms_for_an_older_companion
    host::tests::local::acp_form_real_companion_negotiates_validates_and_expires
    host::tests::local::local_run_status_returns_a_failing_exit_as_data_where_run_refuses_it
    host::tests::local::wsl::a_distribution_reports_attachments_previews_and_devices_only_with_its_own_tools
    host::tests::local::wsl::a_long_acp_prompt_is_sent_in_parts_only_to_a_companion_that_takes_them
    host::tests::local::wsl::a_distribution_reports_files_and_repository_only_when_git_starts_inside_it
    host::tests::local::wsl::a_host_whose_companion_cannot_resolve_relay_events_owns_none
    host::tests::local::wsl::a_link_resolves_to_a_path_of_the_distribution_and_never_outside_it
    host::tests::local::wsl::a_wsl_attachment_is_a_private_new_file_in_the_distribution_and_never_replaces_one
    host::tests::local::wsl::a_wsl_companion_serves_event_journal_pages_and_an_old_one_is_reported_unsupported
    host::tests::local::wsl::a_wsl_preview_reaches_a_listener_through_a_relay_inside_the_distribution
    host::tests::local::wsl::a_wsl_session_installs_and_removes_only_the_managed_herdr_of_the_distribution
    host::tests::local::wsl::a_wsl_session_runs_its_owned_managed_companion_with_literal_arguments
    host::tests::local::wsl::every_command_runs_through_wsl_exe_from_the_home_directory_with_its_environment
    host::tests::local::wsl::files_and_a_repository_diff_are_read_inside_the_distribution
    host::tests::local::wsl::install_in_wsl_refuses_a_download_that_does_not_match_the_pin_and_a_downgrade
    host::tests::local::wsl::install_in_wsl_runs_the_pinned_bootstrap_inside_the_distribution_and_confirms_it
    host::tests::local::wsl::only_this_distributions_paths_are_read_and_a_drive_path_is_translated_by_wslpath
    host::tests::local::wsl::transcript_watch_page_preserves_legacy_local_companion_fallback
    host::tests::local::wsl::wsl_account_usage_is_read_by_the_distributions_companion
    host::tests::local::wsl::wsl_capability_reports_only_a_checked_distribution_companion
    host::tests::local::wsl::wsl_companion_cannot_spawn_after_access_or_session_is_closed
    host::tests::local::wsl::wsl_companion_output_is_bounded_and_a_closed_stream_is_reaped
    host::tests::local::wsl::wsl_devices_are_what_the_distributions_companion_lists
    host::tests::local::wsl::wsl_missing_or_unsafe_companions_never_fall_through_to_the_device
    host::tests::local::wsl::wsl_required_command_reports_old_managed_companion_without_replay
  )
  skipped=(
    host::tests::local::acp_duplex_runs_real_companion_with_synthetic_provider
    host::tests::local::acp_form_real_companion_negotiates_validates_and_expires
  )
fi

list() {
  cargo test --manifest-path apps/client/src-tauri/Cargo.toml --locked --lib -- --list "$@" host::tests::local:: local::windows_launch_tests:: |
    sed -n 's/: test$//p' | LC_ALL=C sort
}

actual=$(list)
diff -u <(printf '%s\n' "${cases[@]}" | LC_ALL=C sort) <(printf '%s\n' "$actual")
ignored=$(list --ignored)
diff -u <(printf '%s\n' "${skipped[@]}") <(printf '%s\n' "$ignored")
