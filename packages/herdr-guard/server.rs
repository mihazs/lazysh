// Copyright 2026 lazysh contributors. SPDX-License-Identifier: Apache-2.0
//! Runs inside the actual HeadlessServer actor; never resolves global fallback.

use super::HeadlessServer;
use crate::guarded_input::protocol::{Secret, REGISTERED_KIND};
use crate::protocol::ServerMessage;

impl HeadlessServer {
    pub(super) fn guard_register(&mut self, client: u64, nonce: Secret) {
        if let Some(registry) = &mut self.guarded_input {
            let _ = registry.register(client, nonce, std::time::Instant::now());
        }
    }

    pub(super) fn guard_startup_ack(&mut self, client: u64) -> bool {
        let Some(ack) = self
            .guarded_input
            .as_mut()
            .and_then(|registry| registry.take_ack(client, std::time::Instant::now()))
        else {
            return true; // Ordinary client, or guarded startup will reject its missing acknowledgement.
        };
        let Ok(data) = serde_json::to_string(&ack) else {
            return false;
        };
        self.send_to_client(
            client,
            ServerMessage::EndpointControl {
                kind: REGISTERED_KIND.into(),
                data,
            },
        )
    }
}

impl HeadlessServer {
    pub(super) fn guard_target(
        &self,
        client_id: u64,
        dialog_agent: Option<DialogAgent>,
        prompt_agent: Option<DialogAgent>,
    ) -> Option<crate::guarded_input::protocol::Target> {
        self.guard_display_target(client_id, false, dialog_agent, prompt_agent)
    }

    fn guard_display_target(
        &self,
        client_id: u64,
        allow_history: bool,
        dialog_agent: Option<DialogAgent>,
        prompt_agent: Option<DialogAgent>,
    ) -> Option<crate::guarded_input::protocol::Target> {
        use crate::guarded_input::protocol::{Target, Viewport};
        if self.shutting_down || self.handoff_in_progress {
            return None;
        }
        let client = self.clients.get(&client_id)?;
        if !client.is_active_shell_client()
            || client.writer.is_none()
            || client.shell_endpoint_command_in_flight
        {
            return None;
        }
        let location = client.shell_location.as_ref()?;
        let workspace = location.focused_workspace_id.as_ref()?;
        let tab_id = location.focused_tab_id()?;
        let (workspace_index, tab_index) = self.app.parse_tab_id(tab_id)?;
        if &self.app.public_workspace_id(workspace_index) != workspace {
            return None;
        }
        let tab = self
            .app
            .state
            .workspaces
            .get(workspace_index)?
            .tabs
            .get(tab_index)?;
        let pane = tab.layout.focused();
        let pane_id = self.app.public_pane_id(workspace_index, pane)?;
        let terminal_id = tab.terminal_id(pane)?;
        let terminal = terminal_id.to_string();
        let runtime_generation = self.app.terminal_runtimes.generation(terminal_id)?;
        if self.popup_owner_tab_id.as_deref() == Some(tab_id) && self.app.state.popup_pane.is_some()
        {
            return None;
        }
        let runtime = self.app.state.runtime_for_pane_in_workspace(
            &self.app.terminal_runtimes,
            workspace_index,
            pane,
        )?;
        if runtime.synchronized_output_active()
            || (!allow_history
                && runtime
                    .scroll_metrics()
                    .is_some_and(|scroll| scroll.offset_from_bottom != 0))
        {
            return None;
        }
        let snapshot = client.shell_snapshot.as_ref()?;
        let surface = client.render_state.last_pane_surface()?;
        if snapshot.boot_id != surface.boot_id
            || snapshot.revision != surface.projection_revision
            || snapshot.focused_workspace_id.as_ref() != Some(workspace)
            || snapshot.focused_tab_id.as_deref() != Some(tab_id)
            || snapshot.focused_pane_id.as_ref() != Some(&pane_id)
            || surface.popup.is_some()
        {
            return None;
        }
        let layout = crate::ui::compute_tab_surface_for(
            &self.app.state,
            &self.app.terminal_runtimes,
            Some(crate::ui::TabSurfaceTarget {
                workspace_index,
                tab_index,
            }),
            ratatui::layout::Rect::new(0, 0, client.terminal_size.0, client.terminal_size.1),
            false,
            client.cell_size,
        );
        let info = layout
            .pane_infos
            .iter()
            .find(|info| info.id == pane && info.is_focused)?;
        let mut rendered = surface
            .panes
            .iter()
            .filter(|entry| entry.pane_id == pane_id);
        let visible = rendered.next()?;
        if rendered.next().is_some()
            || !visible.focused
            || visible.inner_rect.x != info.inner_rect.x
            || visible.inner_rect.y != info.inner_rect.y
            || visible.inner_rect.width != info.inner_rect.width
            || visible.inner_rect.height != info.inner_rect.height
        {
            return None;
        }
        let target = Target {
            workspace: workspace.clone(),
            tab: tab_id.into(),
            pane: pane_id,
            terminal,
            runtime_generation,
            dialog_process: match dialog_agent {
                Some(agent) => Some(dialog_process(runtime.child_pid()?, agent)?),
                None => None,
            },
            prompt_process: match prompt_agent {
                Some(agent) => Some(dialog_process(runtime.child_pid()?, agent)?),
                None => None,
            },
            viewport: Viewport {
                x: info.inner_rect.x,
                y: info.inner_rect.y,
                width: info.inner_rect.width,
                height: info.inner_rect.height,
            },
        };
        target.valid().then_some(target)
    }
}

use crate::api::schema::{ErrorBody, ErrorResponse, Method, ResponseResult, SuccessResponse};
use crate::guarded_input::claude_rewind::ClaudeRewindAction;
use crate::guarded_input::protocol::{
    codex_key_box_at_end, dialog_at_end, observed_async_other, observed_claude_rewind,
    observed_empty_other_for_text, shows_once, Cancellation, ClientChallenge, Commit, DialogAgent,
    DialogKey, DialogProcess, Input, OtherEditKey, PreparedReply, PromptDigest, CHALLENGE_KIND,
    CHALLENGE_TTL,
};
use std::time::Instant;

/// The foreground process must still belong to this pane and have its original start token.
#[cfg(unix)]
fn dialog_process(shell: u32, agent: DialogAgent) -> Option<DialogProcess> {
    use crate::detect::Agent;
    use crate::guarded_input::session_generation::foreground_generation;

    let expected = match agent {
        DialogAgent::Claude => Agent::Claude,
        DialogAgent::Codex => Agent::Codex,
    };
    let (group, process) = foreground_generation(shell, expected)?;
    Some((agent, group, process.pid, process.start))
}

#[cfg(not(unix))]
fn dialog_process(_shell: u32, _agent: DialogAgent) -> Option<DialogProcess> {
    None
}

pub(super) struct PendingReply {
    sender: std::sync::mpsc::Sender<String>,
    id: String,
    cancellation: Cancellation,
    admitted: Instant,
    boot: Secret,
    receipt: Secret,
    challenge: Secret,
    dialog_agent: Option<DialogAgent>,
    prompt_agent: Option<DialogAgent>,
}

fn response(id: String, outcome: Result<ResponseResult, &'static str>) -> String {
    match outcome {
        Ok(result) => serde_json::to_string(&SuccessResponse { id, result }),
        Err(code) => serde_json::to_string(&ErrorResponse {
            id,
            error: ErrorBody {
                code: code.into(),
                message: code.into(),
            },
        }),
    }
    .unwrap_or_else(|_| {
        "{\"id\":\"\",\"error\":{\"code\":\"guard_unavailable\",\"message\":\"guard_unavailable\"}}"
            .into()
    })
}

impl HeadlessServer {
    pub(super) fn guard_finish(&mut self, client: u64, outcome: Result<(), &'static str>) {
        self.guard_finish_result(client, outcome.map(|()| ResponseResult::Ok {}));
    }

    fn guard_finish_result(&mut self, client: u64, outcome: Result<ResponseResult, &'static str>) {
        if let Some(pending) = self.guard_replies.remove(&client) {
            if outcome.is_err() {
                if let Some(registry) = &mut self.guarded_input {
                    registry.release(&pending.boot, &pending.receipt, Instant::now());
                }
            }
            let _ = pending.sender.send(response(pending.id, outcome));
        }
    }

    pub(super) fn guard_expire(&mut self) {
        let now = Instant::now();
        if let Some(registry) = &mut self.guarded_input {
            registry.expire(now);
        }
        let registry = &mut self.guarded_input;
        let expired = self
            .guard_replies
            .iter()
            .filter_map(|(&client, pending)| {
                (pending.cancellation.cancelled()
                    || now.saturating_duration_since(pending.admitted) >= CHALLENGE_TTL
                    || !registry.as_mut().is_some_and(|registry| {
                        registry.pending_matches(client, &pending.boot, &pending.challenge, now)
                    }))
                .then_some(client)
            })
            .collect::<Vec<_>>();
        for client in expired {
            self.guard_finish(client, Err("guard_stale"));
        }
    }

    fn guard_pane_runtime<'a>(
        app: &'a crate::app::App,
        pane_id: &str,
    ) -> Result<
        (
            usize,
            crate::layout::PaneId,
            &'a crate::terminal::TerminalRuntime,
        ),
        &'static str,
    > {
        let (workspace, pane) = app.parse_pane_id(pane_id).ok_or("guard_stale")?;
        let runtime = app
            .state
            .runtime_for_pane_in_workspace(&app.terminal_runtimes, workspace, pane)
            .ok_or("guard_stale")?;
        Ok((workspace, pane, runtime))
    }

    fn guard_observation_snapshot(
        &self,
        client: u64,
        target: &crate::guarded_input::protocol::Target,
        allow_history: bool,
    ) -> Result<Option<crate::pane::VisibleCaretSnapshot>, &'static str> {
        if self
            .guard_display_target(
                client,
                allow_history,
                None,
                target.prompt_process.map(|process| process.0),
            )
            .as_ref()
            != Some(target)
        {
            return Err("guard_stale");
        }
        let (_, _, runtime) = Self::guard_pane_runtime(&self.app, &target.pane)?;
        Ok(runtime.visible_caret_snapshot())
    }

    pub(super) fn guard_api(&mut self, message: crate::api::ApiRequestMessage) -> bool {
        self.guard_expire();
        let mut publication: Option<Cancellation> = None;
        let scroll = matches!(&message.request.method, Method::GuardScrollHistory(_));
        let stream_probe = matches!(
            &message.request.method,
            Method::GuardPromptStreamCapability(_)
        );
        let rejected_codex_probe = matches!(
            &message.request.method,
            Method::GuardRejectedCodexRecoveryCapability(_)
        );
        let async_other_probe = matches!(
            &message.request.method,
            Method::GuardAsyncOtherCapability(_)
        );
        let fresh_update_skip_probe = matches!(
            &message.request.method,
            Method::GuardFreshCodexUpdateSkipCapability(_)
        );
        let first_prompt_probe = matches!(
            &message.request.method,
            Method::GuardFirstPromptCapability(_)
        );
        let fresh_theme_probe = matches!(
            &message.request.method,
            Method::GuardFreshThemeCapability(_)
        );
        let fresh_signin_probe = matches!(
            &message.request.method,
            Method::GuardFreshCodexSigninCapability(_)
        );
        let claude_settings_probe = matches!(
            &message.request.method,
            Method::GuardClaudeSettingsTabsCapability(_)
        );
        let claude_rewind_probe = matches!(
            &message.request.method,
            Method::GuardClaudeRewindCapability(_)
        );
        let blocking_pages_probe = matches!(
            &message.request.method,
            Method::GuardBlockingQuestionPagesCapability(_)
        );
        let blocking_question_probe = matches!(
            &message.request.method,
            Method::GuardBlockingQuestionCapability(_)
        );
        let outcome = match message.request.method {
            Method::GuardClaim(params) => {
                publication = Some(params.cancellation.clone());
                self.guarded_input
                    .as_mut()
                    .ok_or("guard_unavailable")
                    .and_then(|registry| {
                        registry.claim(
                            &params.boot,
                            &params.ticket,
                            params.cancellation,
                            Instant::now(),
                        )
                    })
                    .map(|owner| ResponseResult::GuardClaimed { owner })
            }
            Method::GuardCapabilities(params)
            | Method::GuardBlockingQuestionCapability(params)
            | Method::GuardBlockingQuestionPagesCapability(params)
            | Method::GuardAsyncOtherCapability(params)
            | Method::GuardFreshCodexUpdateSkipCapability(params)
            | Method::GuardFreshThemeCapability(params)
            | Method::GuardFreshCodexSigninCapability(params)
            | Method::GuardClaudeSettingsTabsCapability(params)
            | Method::GuardClaudeRewindCapability(params)
            | Method::GuardPromptStreamCapability(params)
            | Method::GuardRejectedCodexRecoveryCapability(params)
            | Method::GuardFirstPromptCapability(params) => self
                .guarded_input
                .as_mut()
                .ok_or("guard_unavailable")
                .and_then(|registry| {
                    registry.observed_client(&params.boot, &params.ownership, Instant::now())
                })
                .map(|_| {
                    if stream_probe {
                        ResponseResult::GuardPromptStreamCapability {
                            supported: crate::guarded_input::prompt::STREAM_SUPPORTED,
                        }
                    } else if rejected_codex_probe {
                        ResponseResult::GuardRejectedCodexRecoveryCapability {
                            supported: crate::guarded_input::prompt::STREAM_SUPPORTED,
                        }
                    } else if first_prompt_probe {
                        ResponseResult::GuardFirstPromptCapability { supported: true }
                    } else if fresh_update_skip_probe {
                        ResponseResult::GuardFreshCodexUpdateSkipCapability { supported: true }
                    } else if fresh_theme_probe {
                        ResponseResult::GuardFreshThemeCapability { supported: true }
                    } else if fresh_signin_probe {
                        ResponseResult::GuardFreshCodexSigninCapability { supported: true }
                    } else if claude_settings_probe {
                        ResponseResult::GuardClaudeSettingsTabsCapability { supported: true }
                    } else if claude_rewind_probe {
                        // The platform whose live-process and caret proof the owned acceptance exercises.
                        ResponseResult::GuardClaudeRewindCapability {
                            supported: cfg!(target_os = "linux"),
                        }
                    } else if async_other_probe {
                        ResponseResult::GuardAsyncOtherCapability { supported: true }
                    } else if blocking_pages_probe {
                        ResponseResult::GuardBlockingQuestionPagesCapability { supported: true }
                    } else if blocking_question_probe {
                        ResponseResult::GuardBlockingQuestionCapability { supported: true }
                    } else {
                        ResponseResult::GuardCapabilities {
                            capabilities:
                                crate::guarded_input::protocol::GuardCapabilities::CURRENT,
                        }
                    }
                }),
            Method::GuardObserve(params) => self
                .guarded_input
                .as_mut()
                .ok_or("guard_unavailable")
                .and_then(|registry| {
                    registry.observed_client(&params.boot, &params.ownership, Instant::now())
                })
                .and_then(|client| {
                    self.guard_display_target(client, true, None, None)
                        .ok_or("guard_stale")
                })
                .map(|target| ResponseResult::GuardObserved {
                    guard: crate::guarded_input::protocol::ObservedReply { target },
                }),
            Method::GuardObserveAsyncOther(params) => {
                if !params.valid() {
                    Err("guard_invalid")
                } else {
                    self.guarded_input
                        .as_mut()
                        .ok_or("guard_unavailable")
                        .and_then(|registry| {
                            registry.observe_binding(
                                &params.boot,
                                &params.receipt,
                                &params.source,
                                Instant::now(),
                            )
                        })
                        .and_then(|(client, target)| {
                            let editor = self
                                .guard_observation_snapshot(client, &target, true)?
                                .and_then(|snapshot| observed_async_other(snapshot, &params.seen));
                            Ok(ResponseResult::GuardAsyncOtherObserved { editor })
                        })
                }
            }
            Method::GuardObserveRejectedCodex(params) => {
                if !crate::guarded_input::prompt::STREAM_SUPPORTED || !params.valid() {
                    Err("guard_invalid")
                } else {
                    self.guarded_input
                        .as_mut()
                        .ok_or("guard_unavailable")
                        .and_then(|registry| {
                            registry.observe_rejected_codex_binding(
                                &params.boot,
                                &params.receipt,
                                &params.source,
                                params.provided,
                                Instant::now(),
                            )
                        })
                        .and_then(|(client, target, has_attempt)| {
                            let snapshot =
                                self.guard_observation_snapshot(client, &target, false)?;
                            let editor = snapshot.filter(|_| has_attempt).and_then(|snapshot| {
                                crate::guarded_input::prompt::observe_rejected_codex(
                                    &snapshot,
                                    params.provided,
                                )
                                .map(|(observation, _)| observation)
                            });
                            if let (Some(_), Some(registry)) = (&editor, &mut self.guarded_input) {
                                registry.renew_rejected_codex(client, Instant::now());
                            }
                            Ok(ResponseResult::GuardRejectedCodexObserved { editor })
                        })
                }
            }
            Method::GuardScrollHistory(params) => {
                if !params.valid() || params.cancellation.cancelled() {
                    Err("guard_invalid")
                } else {
                    self.guarded_input
                        .as_mut()
                        .ok_or("guard_unavailable")
                        .and_then(|registry| {
                            registry.observed_client(
                                &params.boot,
                                &params.ownership,
                                Instant::now(),
                            )
                        })
                        .and_then(|client| {
                            let current = self
                                .guard_display_target(client, true, None, None)
                                .ok_or("guard_stale")?;
                            if current != params.target {
                                return Err("guard_stale");
                            }
                            let (workspace, tab) =
                                self.app.parse_tab_id(&current.tab).ok_or("guard_stale")?;
                            let pane = self
                                .app
                                .state
                                .workspaces
                                .get(workspace)
                                .and_then(|workspace| workspace.tabs.get(tab))
                                .ok_or("guard_stale")?
                                .layout
                                .focused();
                            let runtime = self
                                .app
                                .state
                                .runtime_for_pane_in_workspace(
                                    &self.app.terminal_runtimes,
                                    workspace,
                                    pane,
                                )
                                .ok_or("guard_stale")?;
                            if params.lines < 0 {
                                runtime.scroll_up(usize::from(params.lines.unsigned_abs()));
                            } else {
                                runtime.scroll_down(usize::from(params.lines.unsigned_abs()));
                            }
                            Ok(ResponseResult::Ok {})
                        })
                }
            }
            Method::GuardPrepare(params) => {
                publication = Some(params.cancellation.clone());
                let now = Instant::now();
                self.guarded_input
                    .as_mut()
                    .ok_or("guard_unavailable")
                    .and_then(|registry| {
                        registry.begin_preparation(
                            &params.boot,
                            &params.ownership,
                            params.preparation,
                            params.source,
                            params.cancellation,
                            now,
                        )
                    })
                    .and_then(|client| {
                        // Spending the number and retiring the prior B precedes
                        // lookup, so a failed explicit preparation cannot replay it.
                        let target =
                            self.guard_target(client, params.dialog_agent, params.prompt_agent);
                        let registry = self.guarded_input.as_mut().ok_or("guard_unavailable")?;
                        let prepared = registry.complete_preparation(client, target, now)?;
                        if params.first_prompt {
                            registry.require_first_prompt(client);
                        }
                        Ok(prepared)
                    })
                    .map(|prepared| ResponseResult::GuardPrepared {
                        guard: PreparedReply {
                            boot: prepared.boot,
                            receipt: prepared.receipt,
                            target: prepared.target,
                            preparation: prepared.preparation,
                            source: prepared.source,
                        },
                    })
            }
            Method::GuardRelease(params) => {
                let retired = self.guarded_input.as_mut().and_then(|registry| {
                    registry.release(&params.boot, &params.receipt, Instant::now())
                });
                if let Some(client) = retired {
                    self.guard_finish(client, Err("guard_stale"));
                }
                Ok(ResponseResult::Ok {})
            }
            Method::GuardCancelPreparation(params) => {
                let retired = self.guarded_input.as_mut().and_then(|registry| {
                    registry.cancel_preparation(
                        &params.boot,
                        &params.ownership,
                        params.preparation,
                        Instant::now(),
                    )
                });
                if let Some(client) = retired {
                    self.guard_finish(client, Err("guard_stale"));
                }
                Ok(ResponseResult::Ok {})
            }
            Method::GuardRevoke(params) => {
                let retired = self.guarded_input.as_mut().and_then(|registry| {
                    registry.revoke_ownership(&params.boot, &params.ownership, Instant::now())
                });
                if let Some(client) = retired {
                    self.guard_finish(client, Err("guard_stale"));
                }
                Ok(ResponseResult::Ok {})
            }
            Method::GuardInput(params) => {
                if (params.input.is_prompt_stage()
                    || matches!(params.input, Input::RejectedCodexRecovery(_)))
                    && !crate::guarded_input::prompt::STREAM_SUPPORTED
                {
                    let _ = message
                        .respond_to
                        .send(response(message.request.id, Err("guard_invalid")));
                    return false;
                }
                let now = Instant::now();
                let admitted = self
                    .guarded_input
                    .as_mut()
                    .ok_or("guard_unavailable")
                    .and_then(|registry| {
                        registry.admit(
                            &params.boot,
                            &params.receipt,
                            &params.source,
                            params.operation,
                            params.input,
                            now,
                        )
                    });
                match admitted {
                    Ok(challenge) => {
                        let client = challenge.client;
                        if self.guard_replies.contains_key(&client) {
                            self.guard_finish(client, Err("guard_stale"));
                        }
                        self.guard_replies.insert(
                            client,
                            PendingReply {
                                sender: message.respond_to,
                                id: message.request.id,
                                cancellation: params.cancellation.clone(),
                                admitted: now,
                                boot: challenge.boot.clone(),
                                receipt: params.receipt,
                                challenge: challenge.nonce.clone(),
                                dialog_agent: challenge
                                    .target
                                    .dialog_process
                                    .map(|process| process.0),
                                prompt_agent: challenge
                                    .target
                                    .prompt_process
                                    .map(|process| process.0),
                            },
                        );
                        if params.cancellation.cancelled()
                            || self
                                .guard_target(
                                    client,
                                    challenge.target.dialog_process.map(|process| process.0),
                                    challenge.target.prompt_process.map(|process| process.0),
                                )
                                .as_ref()
                                != Some(&challenge.target)
                        {
                            self.guard_finish(client, Err("guard_stale"));
                        } else {
                            let data = serde_json::to_string(&ClientChallenge {
                                boot: challenge.boot,
                                nonce: challenge.nonce,
                                target: challenge.target,
                            });
                            let sent = match data {
                                Ok(data) => self.send_to_client(
                                    client,
                                    ServerMessage::EndpointControl {
                                        kind: CHALLENGE_KIND.into(),
                                        data,
                                    },
                                ),
                                Err(_) => false,
                            };
                            if !sent {
                                self.guard_finish(client, Err("guard_stale"));
                            }
                        }
                        return false;
                    }
                    Err(code) => Err(code),
                }
            }
            _ => Err("guard_unavailable"),
        };
        let repaint = scroll && outcome.is_ok();
        if message
            .respond_to
            .send(response(message.request.id, outcome))
            .is_err()
        {
            if let Some(cancellation) = publication {
                cancellation.cancel();
            }
        }
        self.guard_expire();
        repaint
    }

    pub(super) fn guard_commit(&mut self, client: u64, commit: Commit) {
        let now = Instant::now();
        // A delayed old commit must never retire a newer B or its pending input.
        if !self.guard_replies.get(&client).is_some_and(|pending| {
            pending.boot == commit.boot && pending.challenge == commit.challenge
        }) {
            return;
        }
        if !commit.accepted
            || self.guard_replies.get(&client).is_none_or(|pending| {
                pending.cancellation.cancelled()
                    || now.saturating_duration_since(pending.admitted) >= CHALLENGE_TTL
            })
        {
            self.guard_finish(client, Err("guard_stale"));
            return;
        }
        let dialog_agent = self
            .guard_replies
            .get(&client)
            .and_then(|pending| pending.dialog_agent);
        let prompt_agent = self
            .guard_replies
            .get(&client)
            .and_then(|pending| pending.prompt_agent);
        let Some(target) = self.guard_target(client, dialog_agent, prompt_agent) else {
            self.guard_finish(client, Err("guard_stale"));
            return;
        };
        let input = self
            .guarded_input
            .as_mut()
            .ok_or("guard_unavailable")
            .and_then(|registry| {
                registry.commit(client, &commit.boot, &commit.challenge, &target, now)
            });
        // No await/callback between live target/runtime validation, taking
        // pending authority and the single exact-runtime queue admission.
        let outcome = input.and_then(|input| {
            let (workspace, pane, runtime) = Self::guard_pane_runtime(&self.app, &target.pane)?;
            if let Input::RejectedCodexRecovery(proposal) = input {
                let snapshot = runtime.visible_caret_snapshot().ok_or("guard_stale")?;
                let registry = self.guarded_input.as_mut().ok_or("guard_unavailable")?;
                let (progress, key) =
                    registry.recover_rejected_codex(client, proposal, &snapshot, now)?;
                if let Some(key) = key {
                    let expected = target.prompt_process.ok_or("guard_stale")?;
                    if runtime
                        .child_pid()
                        .and_then(|shell| dialog_process(shell, expected.0))
                        != Some(expected)
                    {
                        return Err("guard_stale");
                    }
                    runtime
                        .try_send_bytes(bytes::Bytes::from(dialog_key_bytes(runtime, key)))
                        .map_err(|_| "guard_uncertain")?;
                }
                return Ok(ResponseResult::GuardRejectedCodexRecovery { progress });
            }
            match &input {
                Input::StagePrompt {
                    agent,
                    text,
                    start,
                    last,
                } => {
                    if !runtime.bracketed_paste_enabled() {
                        return Err("guard_prompt_refused");
                    }
                    let process = runtime
                        .child_pid()
                        .and_then(|shell| dialog_process(shell, *agent))
                        .ok_or("guard_stale")?;
                    let sealed = self
                        .guarded_input
                        .as_mut()
                        .ok_or("guard_unavailable")?
                        .stage_prompt(client, process, text, *start, *last, now)?
                        .map(PromptDigest::try_from)
                        .transpose()?;
                    return Ok(ResponseResult::GuardPromptStaged {
                        staged_sha256: sealed,
                    });
                }
                Input::CancelPrompt {} => {
                    self.guarded_input
                        .as_mut()
                        .ok_or("guard_unavailable")?
                        .cancel_prompt(client)?;
                    return Ok(ResponseResult::Ok {});
                }
                Input::CommitPrompt { seen } => {
                    use crate::guarded_input::prompt::positive_empty_prompt;
                    let registry = self.guarded_input.as_mut().ok_or("guard_prompt_refused")?;
                    let process = registry
                        .staged_process(client)
                        .ok_or("guard_prompt_refused")?;
                    let still_agent = || {
                        runtime
                            .child_pid()
                            .and_then(|shell| dialog_process(shell, process.0))
                            == Some(process)
                    };
                    // The same test the client's agent list uses for a pane with no session yet.
                    let unreported = self
                        .app
                        .state
                        .workspaces
                        .get(workspace)
                        .and_then(|workspace| workspace.pane_state(pane))
                        .and_then(|pane| self.app.state.terminals.get(&pane.attached_terminal_id))
                        .is_some_and(|terminal| {
                            terminal.persisted_agent_session.is_none()
                                && terminal
                                    .hook_authority
                                    .as_ref()
                                    .is_none_or(|authority| authority.session_ref.is_none())
                        });
                    let untouched =
                        crate::guarded_input::input_mark::untouched_since(pane, process.1);
                    if unreported && registry.first_prompt_spent(process)
                        || !still_agent()
                        || !runtime.visible_caret_snapshot().is_some_and(|snapshot| {
                            positive_empty_prompt(snapshot, process.0, seen, untouched)
                        })
                    {
                        return Err("guard_prompt_refused");
                    }
                    let (frame, digest, characters) = registry
                        .consume_prompt(client, process)
                        .map_err(|_| "guard_prompt_refused")?;
                    let digest =
                        PromptDigest::try_from(digest).map_err(|_| "guard_prompt_refused")?;
                    if runtime.validate_input_submission(&frame).is_err()
                        || !still_agent()
                        || !runtime.bracketed_paste_enabled()
                    {
                        return Err("guard_prompt_refused");
                    }
                    // Single actual queue admission; the PTY actor owns paste then delayed
                    // Enter, without another caller's keys entering between those parts.
                    // Success is an admission receipt, not a claim that the agent persisted it.
                    // The paste and its Enter leave the proven editor empty, so they are not typing.
                    crate::guarded_input::input_mark::keeping(pane, || {
                        runtime.queue_user_input_submission(
                            frame,
                            bytes::Bytes::from_static(b"\r"),
                            std::time::Duration::from_millis(300),
                            None,
                        )
                    })
                    .map_err(|_| "guard_prompt_refused")?;
                    registry.record_prompt_admission(client, characters, now);
                    return Ok(ResponseResult::GuardPromptCommitted {
                        prompt_sha256: digest,
                    });
                }
                _ => {}
            }
            // A dialog the screen no longer shows exactly once is not the one the answer was read from: nothing is written.
            if let Input::EditAsyncOther { key, seen } = &input {
                let editor = runtime
                    .visible_caret_snapshot()
                    .and_then(|snapshot| observed_async_other(snapshot, seen))
                    .ok_or("guard_stale")?;
                if editor.value.is_empty() || (*key != OtherEditKey::End && !editor.at_end) {
                    return Err("guard_stale");
                }
            } else if let Input::ClaudeRewind { key, seen } = &input {
                // A restore is destructive: the pane's live process must be Claude and its caret on that exact row now.
                let claude = runtime
                    .child_pid()
                    .and_then(|shell| dialog_process(shell, DialogAgent::Claude));
                if claude.is_none()
                    || !runtime
                        .visible_caret_snapshot()
                        .is_some_and(|snapshot| observed_claude_rewind(snapshot, *key, seen))
                {
                    return Err("guard_stale");
                }
            } else if let Some((seen, text)) = input.other_text() {
                if !runtime
                    .visible_caret_snapshot()
                    .is_some_and(|snapshot| observed_empty_other_for_text(snapshot, seen, text))
                {
                    return Err("guard_stale");
                }
            } else if input.seen().is_some_and(|seen| {
                let screen = runtime.visible_text();
                !shows_once(&screen, seen)
                    || ((target.dialog_process.is_some() || input.requires_tail())
                        && !dialog_at_end(&screen, seen)
                        && !(target.dialog_process.is_some()
                            && codex_key_box_at_end(&screen, seen)))
            }) || input.overflows_answer_row(runtime.current_size().1)
            {
                return Err("guard_stale");
            }
            let keys = input.dialog_keys();
            let submit = matches!(&input, Input::Send { .. });
            let bytes = match input {
                Input::Send { text }
                | Input::Insert { text }
                | Input::TypeAsyncQuestion { text, .. }
                | Input::TypeBlockingNotes { text, .. } => {
                    let slash = submit && text.trim_end_matches(' ') == "/status";
                    let mut text = if slash || text.contains(['\n', '\t']) {
                        let text = if slash { "/status" } else { &text };
                        crate::server::terminal_attach::paste_payload_for_runtime(runtime, text)
                    } else {
                        text
                    };
                    if submit {
                        text.push('\r');
                    }
                    text.into_bytes()
                }
                // One write, as typed: Codex's key box takes the line and its Enter together (checked on 0.180.0).
                Input::TypeSecret { mut text, .. } => {
                    text.push('\r');
                    text.into_bytes()
                }
                Input::RequestStop
                | Input::Dismiss { .. }
                | Input::ClaudeRewind {
                    key: ClaudeRewindAction::Dismiss,
                    ..
                } => vec![0x1b],
                _ if !keys.is_empty() => keys
                    .into_iter()
                    .flat_map(|key| dialog_key_bytes(runtime, key))
                    .collect(),
                _ => return Err("guard_invalid"),
            };
            if let Some(expected) = target.dialog_process.or(target.prompt_process) {
                if runtime
                    .child_pid()
                    .and_then(|shell| dialog_process(shell, expected.0))
                    != Some(expected)
                {
                    return Err("guard_stale");
                }
            }
            let send = || runtime.try_send_bytes(bytes::Bytes::from(bytes));
            // A startup dialog takes its keys before the agent has an editor to type into.
            if target.dialog_process.is_some() {
                crate::guarded_input::input_mark::keeping(pane, send)
            } else {
                send()
            }
            .map_err(|_| "guard_uncertain")
            .map(|()| ResponseResult::Ok {})
        });
        self.guard_finish_result(client, outcome);
    }
}

/// A digit is its own byte; the arrows and Enter follow the terminal modes the pane has now (application cursor keys).
fn dialog_key_bytes(runtime: &crate::terminal::TerminalRuntime, key: DialogKey) -> Vec<u8> {
    use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
    let code = match key {
        DialogKey::Digit(digit) => return vec![digit],
        DialogKey::Up => KeyCode::Up,
        DialogKey::Down => KeyCode::Down,
        DialogKey::Enter => KeyCode::Enter,
        DialogKey::Space => KeyCode::Char(' '),
        DialogKey::Tab => KeyCode::Tab,
        DialogKey::Left => KeyCode::Left,
        DialogKey::Right => KeyCode::Right,
        DialogKey::ShiftLeft | DialogKey::ShiftRight => {
            let code = if key == DialogKey::ShiftLeft {
                KeyCode::Left
            } else {
                KeyCode::Right
            };
            return runtime.encode_terminal_key(KeyEvent::new(code, KeyModifiers::SHIFT).into());
        }
        DialogKey::SkipQuestion | DialogKey::ClearQuestion | DialogKey::EndOther => {
            let code = match key {
                DialogKey::SkipQuestion => ']',
                DialogKey::ClearQuestion => 'u',
                _ => 'e',
            };
            return runtime.encode_terminal_key(
                KeyEvent::new(KeyCode::Char(code), KeyModifiers::CONTROL).into(),
            );
        }
    };
    runtime.encode_terminal_key(KeyEvent::new(code, KeyModifiers::NONE).into())
}
