// Copyright 2026 lazysh contributors. SPDX-License-Identifier: Apache-2.0
//! Actor-owned authority. Targets are resolved without fallback; final live
//! validation and enqueue occur in one server turn, not a process attestation.

use super::prompt::{PromptStage, RejectedRecovery};
use super::protocol::{
    canonical_digest, valid_operation, Cancellation, DialogAgent, DialogKey, DialogProcess, Input,
    OwnershipReply, RejectedCodexPhase, RejectedCodexProgress, RejectedCodexRecovery, Secret,
    Target, BINDING_TTL, CHALLENGE_TTL, MAX_BINDINGS, REGISTER_TTL,
};
use std::collections::HashMap;
use std::time::{Duration, Instant};

type Outcome<T> = Result<T, &'static str>;
const RECOVERY_TTL: Duration = Duration::from_secs(10);

pub(crate) struct Registry {
    boot: Secret,
    clients: HashMap<u64, Owner>,
    /// The processes that already took a prompt: none of them has a first one left.
    // shortcut: held by this server only, so a live handoff forgets it (the app's durable receipt still blocks
    // its own repeat); persist it with the handoff state if a second app must stay refused across one.
    spent_first_prompts: Vec<DialogProcess>,
}
struct Owner {
    nonce: Secret,
    ticket: Option<Secret>,
    registered: Instant,
    presented: bool,
    ownership: Option<Secret>,
    ownership_cancellation: Option<Cancellation>,
    last_preparation: u64,
    preparing: Option<Preparation>,
    binding: Option<Binding>,
}
struct Preparation {
    operation: u64,
    source: String,
    cancellation: Cancellation,
}
struct Binding {
    receipt: Secret,
    source: String,
    target: Target,
    preparation: u64,
    preparation_cancellation: Cancellation,
    prepared: Instant,
    next_operation: u64,
    pending: Option<Pending>,
    staged: Option<PromptStage>,
    committed_codex_chars: Option<usize>,
    recovery: Option<RejectedRecovery>,
    first_prompt: bool,
}
struct Pending {
    challenge: Secret,
    admitted: Instant,
    input: Input,
}

pub(crate) struct Prepared {
    pub(crate) boot: Secret,
    pub(crate) receipt: Secret,
    pub(crate) target: Target,
    pub(crate) preparation: u64,
    pub(crate) source: String,
}
pub(crate) struct Challenge {
    pub(crate) client: u64,
    pub(crate) boot: Secret,
    pub(crate) nonce: Secret,
    pub(crate) target: Target,
}
impl Owner {
    fn revoke(&mut self) {
        self.ticket.take();
        self.ownership.take();
        self.preparing.take();
        self.binding.take();
    }
}
impl Registry {
    fn owner_by_credential(
        &mut self,
        credential: &Secret,
        receipt: bool,
    ) -> Option<(u64, &mut Owner)> {
        self.clients.iter_mut().find_map(|(&client, owner)| {
            let matches = if receipt {
                owner
                    .binding
                    .as_ref()
                    .is_some_and(|binding| &binding.receipt == credential)
            } else {
                owner.ownership.as_ref() == Some(credential)
            };
            matches.then_some((client, owner))
        })
    }

    pub(crate) fn new() -> std::io::Result<Self> {
        Ok(Self {
            boot: Secret::generate()?,
            clients: HashMap::new(),
            spent_first_prompts: Vec::new(),
        })
    }
    #[cfg(test)]
    pub(crate) fn boot(&self) -> Secret {
        self.boot.clone()
    }

    pub(crate) fn register(&mut self, client: u64, nonce: Secret, now: Instant) -> Outcome<Secret> {
        self.expire(now);
        if client == 0
            || client == u64::MAX
            || self.clients.contains_key(&client)
            || self.clients.len() >= MAX_BINDINGS
            || self.clients.values().any(|owner| owner.nonce == nonce)
        {
            return Err("guard_unavailable");
        }
        let ticket = Secret::generate().map_err(|_| "guard_unavailable")?;
        self.clients.insert(
            client,
            Owner {
                nonce,
                ticket: Some(ticket.clone()),
                registered: now,
                presented: false,
                ownership: None,
                ownership_cancellation: None,
                last_preparation: 0,
                preparing: None,
                binding: None,
            },
        );
        Ok(ticket)
    }

    pub(crate) fn take_ack(
        &mut self,
        client: u64,
        now: Instant,
    ) -> Option<super::protocol::Registered> {
        self.expire(now);
        let owner = self.clients.get_mut(&client)?;
        if owner.presented {
            return None;
        }
        let ticket = owner.ticket.as_ref()?.clone();
        owner.presented = true;
        Some(super::protocol::Registered {
            boot: self.boot.clone(),
            nonce: owner.nonce.clone(),
            ticket,
        })
    }

    pub(crate) fn claim(
        &mut self,
        boot: &Secret,
        ticket: &Secret,
        cancellation: Cancellation,
        now: Instant,
    ) -> Outcome<OwnershipReply> {
        self.expire(now);
        if boot != &self.boot {
            return Err("guard_stale");
        }
        let owner = self
            .clients
            .values_mut()
            .find(|owner| owner.presented && owner.ticket.as_ref() == Some(ticket))
            .ok_or("guard_stale")?;
        // Spend before entropy, publication or cancellation: an uncertain claim
        // never retries the startup ticket or creates replacement authority.
        owner.ticket.take();
        owner.ownership_cancellation = Some(cancellation.clone());
        if cancellation.cancelled() {
            return Err("guard_stale");
        }
        let ownership = Secret::generate().map_err(|_| "guard_unavailable")?;
        owner.ownership = Some(ownership.clone());
        Ok(OwnershipReply {
            boot: self.boot.clone(),
            ownership,
            last_preparation: 0,
        })
    }

    pub(crate) fn begin_preparation(
        &mut self,
        boot: &Secret,
        ownership: &Secret,
        operation: u64,
        source: String,
        cancellation: Cancellation,
        now: Instant,
    ) -> Outcome<u64> {
        self.expire(now);
        if boot != &self.boot || !valid_operation(operation) || !canonical_digest(&source) {
            return Err("guard_invalid");
        }
        let (client, owner) = self
            .owner_by_credential(ownership, false)
            .ok_or_else(|| super::preparation_stale(super::PreparationStage::Owner))?;
        if operation <= owner.last_preparation {
            return Err(super::preparation_stale(super::PreparationStage::Sequence));
        }
        if owner.preparing.is_some()
            || owner
                .binding
                .as_ref()
                .is_some_and(|binding| binding.pending.is_some())
        {
            return Err("guard_busy");
        }
        // Gaps are intentional: the actor spends its number before an RPC and
        // cannot know remote admission after a lost response. Never replay it.
        owner.last_preparation = operation;
        owner.binding.take();
        owner.preparing = Some(Preparation {
            operation,
            source,
            cancellation,
        });
        Ok(client)
    }

    pub(crate) fn complete_preparation(
        &mut self,
        client: u64,
        target: Option<Target>,
        now: Instant,
    ) -> Outcome<Prepared> {
        self.expire(now);
        let owner = self
            .clients
            .get_mut(&client)
            .ok_or_else(|| super::preparation_stale(super::PreparationStage::Client))?;
        let preparation = owner
            .preparing
            .take()
            .ok_or_else(|| super::preparation_stale(super::PreparationStage::Preparation))?;
        if owner.ownership.is_none() || preparation.cancellation.cancelled() {
            return Err(super::preparation_stale(super::PreparationStage::Cancelled));
        }
        let target = target
            .filter(Target::valid)
            .ok_or_else(|| super::preparation_stale(super::PreparationStage::Target))?;
        let receipt = Secret::generate().map_err(|_| "guard_unavailable")?;
        owner.binding = Some(Binding {
            receipt: receipt.clone(),
            source: preparation.source.clone(),
            target: target.clone(),
            preparation: preparation.operation,
            preparation_cancellation: preparation.cancellation,
            prepared: now,
            next_operation: 1,
            pending: None,
            staged: None,
            committed_codex_chars: None,
            recovery: None,
            first_prompt: false,
        });
        Ok(Prepared {
            boot: self.boot.clone(),
            receipt,
            target,
            preparation: preparation.operation,
            source: preparation.source,
        })
    }

    /// Set in the same server turn as the preparation of a fresh runtime.
    pub(crate) fn require_first_prompt(&mut self, client: u64) {
        if let Some(binding) = self
            .clients
            .get_mut(&client)
            .and_then(|owner| owner.binding.as_mut())
        {
            binding.first_prompt = true;
        }
    }

    /// Read only from the exact bound receipt; a stale observation never retires or advances it.
    pub(crate) fn observe_binding(
        &mut self,
        boot: &Secret,
        receipt: &Secret,
        source: &str,
        now: Instant,
    ) -> Outcome<(u64, Target)> {
        self.expire(now);
        if boot != &self.boot {
            return Err("guard_stale");
        }
        let (client, owner) = self
            .owner_by_credential(receipt, true)
            .ok_or("guard_stale")?;
        let binding = owner
            .binding
            .as_ref()
            .filter(|bound| bound.source == source && bound.pending.is_none())
            .ok_or("guard_stale")?;
        Ok((client, binding.target.clone()))
    }

    pub(crate) fn observe_rejected_codex_binding(
        &mut self,
        boot: &Secret,
        receipt: &Secret,
        source: &str,
        provided: usize,
        now: Instant,
    ) -> Outcome<(u64, Target, bool)> {
        let (client, target) = self.observe_binding(boot, receipt, source, now)?;
        let has_attempt = self
            .clients
            .get(&client)
            .and_then(|owner| owner.binding.as_ref())
            .is_some_and(|bound| {
                bound.staged.is_none()
                    && bound.recovery.is_none()
                    && bound.committed_codex_chars == Some(provided)
            });
        Ok((client, target, has_attempt))
    }

    pub(crate) fn admit(
        &mut self,
        boot: &Secret,
        receipt: &Secret,
        source: &str,
        operation: u64,
        input: Input,
        now: Instant,
    ) -> Outcome<Challenge> {
        self.expire(now);
        if boot != &self.boot || !input.valid() || !valid_operation(operation) {
            return Err("guard_invalid");
        }
        let (client, bound) = self
            .clients
            .iter()
            .find_map(|(&client, owner)| {
                owner
                    .binding
                    .as_ref()
                    .filter(|binding| &binding.receipt == receipt)
                    .map(|binding| (client, binding))
            })
            .ok_or("guard_stale")?;
        // A second managed owner cannot interleave keys with a stage or explicit recovery,
        // including its first challenge. Unrelated terminal bindings remain usable.
        let exclusive = |input: &Input| {
            input.is_prompt_stage() || matches!(input, Input::RejectedCodexRecovery(_))
        };
        if self.clients.iter().any(|(&other, owner)| {
            other != client
                && owner.binding.as_ref().is_some_and(|binding| {
                    binding.target.terminal == bound.target.terminal
                        && binding.target.runtime_generation == bound.target.runtime_generation
                        && (binding.staged.is_some()
                            || binding.recovery.is_some()
                            || binding.pending.as_ref().is_some_and(|pending| {
                                exclusive(&input) || exclusive(&pending.input)
                            }))
                })
        }) {
            return Err("guard_busy");
        }
        let owner = self.clients.get_mut(&client).ok_or("guard_stale")?;
        let binding = owner.binding.as_mut().ok_or("guard_stale")?;
        if binding.source != source
            || binding.next_operation != operation
            || binding.pending.is_some()
        {
            owner.binding.take();
            return Err("guard_stale");
        }
        if binding
            .target
            .dialog_process
            .is_some_and(|process| !input.fresh_dialog_action(process.0))
        {
            return Err("guard_invalid");
        }
        // A secret goes only to a process proven at preparation to be the first-run dialog's agent.
        if matches!(input, Input::TypeSecret { .. }) && binding.target.dialog_process.is_none() {
            return Err("guard_invalid");
        }
        if input.is_prompt_stage() && binding.target.prompt_process.is_none() {
            return Err("guard_invalid");
        }
        // Refused before anything is staged. Only one binding of a process can hold a stage, so no later commit races past this.
        if matches!(input, Input::StagePrompt { .. })
            && binding.first_prompt
            && binding
                .target
                .prompt_process
                .is_some_and(|process| self.spent_first_prompts.contains(&process))
        {
            return Err("guard_first_prompt_spent");
        }
        let stage_valid = match &input {
            Input::StagePrompt { start, agent, .. } => {
                binding
                    .target
                    .prompt_process
                    .is_some_and(|process| process.0 == *agent)
                    && *start == binding.staged.is_none()
                    && binding
                        .staged
                        .as_ref()
                        .is_none_or(|stage| !stage.sealed() && stage.process.0 == *agent)
            }
            Input::CommitPrompt { .. } => binding.staged.as_ref().is_some_and(PromptStage::sealed),
            Input::CancelPrompt {} => binding.staged.is_some(),
            _ => binding.staged.is_none(),
        };
        if !stage_valid {
            return Err("guard_busy");
        }
        if let Input::RejectedCodexRecovery(proposal) = &input {
            if binding.target.dialog_process.is_some()
                || !binding
                    .target
                    .prompt_process
                    .is_some_and(|process| process.0 == DialogAgent::Codex)
            {
                return Err("guard_invalid");
            }
            let allowed = if proposal.phase == RejectedCodexPhase::Start {
                binding.recovery.is_none()
                    && binding.committed_codex_chars == Some(proposal.provided)
            } else {
                binding.recovery.is_some()
            };
            if !allowed {
                return Err("guard_stale");
            }
        } else {
            if binding.recovery.is_some() {
                return Err("guard_busy");
            }
            // Any intervening input or new stage retires the previous attempt.
            binding.committed_codex_chars = None;
        }
        binding.next_operation += 1;
        let nonce = match Secret::generate() {
            Ok(nonce) => nonce,
            Err(_) => {
                owner.binding.take();
                return Err("guard_unavailable");
            }
        };
        let target = binding.target.clone();
        binding.pending = Some(Pending {
            challenge: nonce.clone(),
            admitted: now,
            input,
        });
        Ok(Challenge {
            client,
            boot: self.boot.clone(),
            nonce,
            target,
        })
    }

    pub(crate) fn pending_matches(
        &mut self,
        client: u64,
        boot: &Secret,
        challenge: &Secret,
        now: Instant,
    ) -> bool {
        self.expire(now);
        boot == &self.boot
            && self
                .clients
                .get(&client)
                .and_then(|owner| owner.binding.as_ref())
                .and_then(|binding| binding.pending.as_ref())
                .is_some_and(|pending| &pending.challenge == challenge)
    }

    pub(crate) fn commit(
        &mut self,
        client: u64,
        boot: &Secret,
        challenge: &Secret,
        live_target: &Target,
        now: Instant,
    ) -> Outcome<Input> {
        if !self.pending_matches(client, boot, challenge, now) {
            return Err("guard_stale");
        }
        let owner = self.clients.get_mut(&client).ok_or("guard_stale")?;
        let binding = owner.binding.as_mut().ok_or("guard_stale")?;
        let pending = binding.pending.take().ok_or("guard_stale")?;
        if &binding.target != live_target {
            owner.binding.take();
            return Err("guard_stale");
        }
        Ok(pending.input)
    }

    /// Called in the same server turn as commit(), after exact runtime/process proof.
    pub(crate) fn stage_prompt(
        &mut self,
        client: u64,
        process: DialogProcess,
        text: &str,
        start: bool,
        last: bool,
        now: Instant,
    ) -> Outcome<Option<String>> {
        let binding = self
            .clients
            .get_mut(&client)
            .and_then(|owner| owner.binding.as_mut())
            .ok_or("guard_stale")?;
        if start != binding.staged.is_none() || binding.target.prompt_process != Some(process) {
            return Err("guard_stale");
        }
        let stage = binding
            .staged
            .get_or_insert_with(|| PromptStage::new(process, now));
        if stage.process != process {
            return Err("guard_stale");
        }
        stage.append(text, last, now)
    }

    pub(crate) fn staged_process(&self, client: u64) -> Option<DialogProcess> {
        Some(
            self.clients
                .get(&client)?
                .binding
                .as_ref()?
                .staged
                .as_ref()?
                .process,
        )
    }

    pub(crate) fn consume_prompt(
        &mut self,
        client: u64,
        process: DialogProcess,
    ) -> Outcome<(bytes::Bytes, String, usize)> {
        let stage = self
            .clients
            .get_mut(&client)
            .and_then(|owner| owner.binding.as_mut())
            .and_then(|binding| binding.staged.take())
            .ok_or("guard_stale")?;
        if stage.process != process {
            return Err("guard_stale");
        }
        let characters = stage.characters;
        let (frame, digest) = stage.finish()?;
        Ok((frame, digest, characters))
    }

    /// A process whose agent has reported no session takes one first prompt, whichever display sends it.
    pub(crate) fn first_prompt_spent(&self, process: DialogProcess) -> bool {
        self.spent_first_prompts.contains(&process)
    }

    /// Called only after the staged prompt was admitted to the original runtime's input queue.
    pub(crate) fn record_prompt_admission(&mut self, client: u64, characters: usize, now: Instant) {
        if let Some(binding) = self
            .clients
            .get_mut(&client)
            .and_then(|owner| owner.binding.as_mut())
        {
            let Some(process) = binding.target.prompt_process else {
                return;
            };
            if process.0 == DialogAgent::Codex {
                binding.committed_codex_chars = Some(characters);
                // A large transfer outlasts a lease counted from preparation; the refusal comes after it.
                binding.prepared = now;
            }
            if !self.spent_first_prompts.contains(&process) {
                self.spent_first_prompts.push(process);
            }
        }
    }

    /// Called only after the client's own refused editor was positively observed, so the
    /// confirmation can wait for the user while their view keeps watching it.
    pub(crate) fn renew_rejected_codex(&mut self, client: u64, now: Instant) {
        if let Some(binding) = self
            .clients
            .get_mut(&client)
            .and_then(|owner| owner.binding.as_mut())
        {
            binding.prepared = now;
        }
    }

    /// Called in the same actor turn as commit, using the exact receipt's live runtime.
    pub(crate) fn recover_rejected_codex(
        &mut self,
        client: u64,
        proposal: RejectedCodexRecovery,
        snapshot: &crate::pane::VisibleCaretSnapshot,
        now: Instant,
    ) -> Outcome<(RejectedCodexProgress, Option<DialogKey>)> {
        let binding = self
            .clients
            .get_mut(&client)
            .and_then(|owner| owner.binding.as_mut())
            .ok_or("guard_stale")?;
        if proposal.phase == RejectedCodexPhase::Start {
            if binding.recovery.is_some()
                || binding.committed_codex_chars.take() != Some(proposal.provided)
            {
                return Err("guard_stale");
            }
            binding.recovery =
                Some(RejectedRecovery::start(proposal, snapshot, now).ok_or("guard_stale")?);
            return Ok((RejectedCodexProgress::Pending, Some(DialogKey::EndOther)));
        }
        let recovery = binding.recovery.as_mut().ok_or("guard_stale")?;
        let step = recovery.step(&proposal, snapshot)?;
        if step.0 == RejectedCodexProgress::Cleared {
            binding.recovery = None;
        }
        Ok(step)
    }

    pub(crate) fn cancel_prompt(&mut self, client: u64) -> Outcome<()> {
        let binding = self
            .clients
            .get_mut(&client)
            .and_then(|owner| owner.binding.as_mut())
            .ok_or("guard_stale")?;
        binding.staged.take().map(|_| ()).ok_or("guard_stale")
    }

    pub(crate) fn release(&mut self, boot: &Secret, receipt: &Secret, now: Instant) -> Option<u64> {
        self.expire(now);
        if boot != &self.boot {
            return None;
        }
        let (client, owner) = self.owner_by_credential(receipt, true)?;
        owner.binding.take();
        Some(client)
    }

    fn current_owner(
        &mut self,
        boot: &Secret,
        ownership: &Secret,
        now: Instant,
    ) -> Option<(u64, &mut Owner)> {
        self.expire(now);
        if boot != &self.boot {
            return None;
        }
        self.owner_by_credential(ownership, false)
    }

    pub(crate) fn observed_client(
        &mut self,
        boot: &Secret,
        ownership: &Secret,
        now: Instant,
    ) -> Outcome<u64> {
        self.current_owner(boot, ownership, now)
            .map(|(client, _)| client)
            .ok_or("guard_stale")
    }

    pub(crate) fn cancel_preparation(
        &mut self,
        boot: &Secret,
        ownership: &Secret,
        operation: u64,
        now: Instant,
    ) -> Option<u64> {
        let (client, owner) = self.current_owner(boot, ownership, now)?;
        let preparing = owner
            .preparing
            .as_ref()
            .is_some_and(|preparing| preparing.operation == operation);
        let bound = owner
            .binding
            .as_ref()
            .is_some_and(|binding| binding.preparation == operation);
        if preparing {
            owner.preparing.take();
        }
        if bound {
            owner.binding.take();
        }
        (preparing || bound).then_some(client)
    }

    pub(crate) fn revoke_ownership(
        &mut self,
        boot: &Secret,
        ownership: &Secret,
        now: Instant,
    ) -> Option<u64> {
        let (client, owner) = self.current_owner(boot, ownership, now)?;
        owner.revoke();
        Some(client)
    }

    pub(crate) fn revoke_client(&mut self, client: u64) {
        if let Some(owner) = self.clients.get_mut(&client) {
            owner.revoke();
        }
    }
    pub(crate) fn disconnected(&mut self, client: u64) {
        self.clients.remove(&client);
    }

    pub(crate) fn expire(&mut self, now: Instant) {
        // Retired owners remain until transport disconnect, so expiry cannot
        // reopen registration or reset preparation numbers on that connection.
        for owner in self.clients.values_mut() {
            if owner
                .ownership_cancellation
                .as_ref()
                .is_some_and(Cancellation::cancelled)
            {
                owner.revoke();
            }
            if owner.ticket.is_some()
                && now.saturating_duration_since(owner.registered) >= REGISTER_TTL
            {
                owner.ticket.take();
            }
            if owner
                .preparing
                .as_ref()
                .is_some_and(|preparing| preparing.cancellation.cancelled())
            {
                owner.preparing.take();
            }
            if owner.binding.as_ref().is_some_and(|binding| {
                binding.preparation_cancellation.cancelled()
                    || now.saturating_duration_since(
                        binding
                            .staged
                            .as_ref()
                            .map_or(binding.prepared, |stage| stage.touched),
                    ) >= BINDING_TTL
                    || binding.pending.as_ref().is_some_and(|pending| {
                        now.saturating_duration_since(pending.admitted) >= CHALLENGE_TTL
                    })
                    || binding.recovery.as_ref().is_some_and(|recovery| {
                        now.saturating_duration_since(recovery.started) >= RECOVERY_TTL
                    })
            }) {
                owner.binding.take();
            }
        }
    }
}

#[cfg(test)]
#[path = "state_tests.rs"]
pub(crate) mod tests;
