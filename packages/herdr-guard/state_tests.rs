// Copyright 2026 lazysh contributors. SPDX-License-Identifier: Apache-2.0
use super::*;
use crate::guarded_input::protocol::Viewport;

pub(crate) fn target() -> Target {
    Target {
        workspace: "workspace".into(),
        tab: "tab".into(),
        pane: "pane".into(),
        terminal: "terminal".into(),
        runtime_generation: 1,
        dialog_process: None,
        prompt_process: None,
        viewport: Viewport {
            x: 0,
            y: 0,
            width: 80,
            height: 24,
        },
    }
}
pub(crate) fn registered(now: Instant) -> (Registry, super::super::protocol::Registered) {
    let mut registry = Registry::new().unwrap();
    registry
        .register(7, Secret::generate().unwrap(), now)
        .unwrap();
    let ack = registry.take_ack(7, now).unwrap();
    (registry, ack)
}

pub(crate) fn assert_spent_ticket(
    registry: &mut Registry,
    boot: &Secret,
    ticket: &Secret,
    now: Instant,
) {
    assert_eq!(
        registry
            .claim(boot, ticket, Cancellation::default(), now)
            .err(),
        Some("guard_stale")
    );
}

pub(crate) fn claimed(
    now: Instant,
    cancellation: Cancellation,
) -> (Registry, OwnershipReply, Secret) {
    let (mut registry, ack) = registered(now);
    let owner = registry
        .claim(&ack.boot, &ack.ticket, cancellation, now)
        .unwrap();
    (registry, owner, ack.ticket)
}
fn second_owner(
    registry: &mut Registry,
    now: Instant,
    cancellation: Cancellation,
) -> OwnershipReply {
    registry
        .register(8, Secret::generate().unwrap(), now)
        .unwrap();
    let ack = registry.take_ack(8, now).unwrap();
    registry
        .claim(&ack.boot, &ack.ticket, cancellation, now)
        .unwrap()
}
pub(crate) fn prepare(
    registry: &mut Registry,
    owner: &OwnershipReply,
    number: u64,
    source: &str,
    target: Target,
    cancellation: Cancellation,
    now: Instant,
) -> Prepared {
    let client = registry
        .begin_preparation(
            &owner.boot,
            &owner.ownership,
            number,
            source.into(),
            cancellation,
            now,
        )
        .unwrap();
    registry
        .complete_preparation(client, Some(target), now)
        .unwrap()
}
fn prepared(now: Instant) -> (Registry, OwnershipReply, Prepared, String) {
    prepared_for(now, target())
}
fn prompt_target(process: DialogProcess) -> Target {
    Target {
        prompt_process: Some(process),
        ..target()
    }
}
fn prepared_for(now: Instant, target: Target) -> (Registry, OwnershipReply, Prepared, String) {
    let (mut registry, owner, _) = claimed(now, Cancellation::default());
    let source = "ab".repeat(32);
    let binding = prepare(
        &mut registry,
        &owner,
        1,
        &source,
        target,
        Cancellation::default(),
        now,
    );
    (registry, owner, binding, source)
}
fn admitted(registry: &mut Registry, binding: &Prepared, source: &str, now: Instant) -> Challenge {
    registry
        .admit(
            &binding.boot,
            &binding.receipt,
            source,
            1,
            Input::Send {
                text: "literal\ntext\t🙂".into(),
            },
            now,
        )
        .unwrap()
}

#[test]
fn claim_ticket_is_once_and_wrong_reader_cannot_commit() {
    let now = Instant::now();
    let (mut registry, owner, ticket) = claimed(now, Cancellation::default());
    assert_spent_ticket(&mut registry, &owner.boot, &ticket, now);
    let source = "ab".repeat(32);
    let binding = prepare(
        &mut registry,
        &owner,
        1,
        &source,
        target(),
        Cancellation::default(),
        now,
    );
    let challenge = admitted(&mut registry, &binding, &source, now);
    assert_eq!(
        registry
            .commit(8, &challenge.boot, &challenge.nonce, &target(), now)
            .err(),
        Some("guard_stale")
    );
    assert!(
        matches!(registry.commit(7, &challenge.boot, &challenge.nonce, &target(), now), Ok(Input::Send { text }) if text == "literal\ntext\t🙂")
    );
    assert_eq!(
        registry
            .commit(7, &challenge.boot, &challenge.nonce, &target(), now)
            .err(),
        Some("guard_stale")
    );
}

#[test]
fn binding_expiry_requires_explicit_prepare_but_not_new_client_or_lease() {
    let now = Instant::now();
    let (mut registry, owner, binding, source) = prepared(now);
    let later = now + BINDING_TTL;
    assert_eq!(
        registry
            .admit(
                &binding.boot,
                &binding.receipt,
                &source,
                1,
                Input::RequestStop,
                later
            )
            .err(),
        Some("guard_stale")
    );
    let replacement = prepare(
        &mut registry,
        &owner,
        3,
        &source,
        target(),
        Cancellation::default(),
        later,
    );
    assert!(replacement.receipt != binding.receipt);
    assert_eq!(registry.clients.len(), 1);
    assert!(registry
        .admit(
            &replacement.boot,
            &replacement.receipt,
            &source,
            1,
            Input::RequestStop,
            later
        )
        .is_ok());
}

#[test]
fn lost_and_out_of_order_preparations_cannot_overwrite_newer_binding() {
    let now = Instant::now();
    let (mut registry, owner, _) = claimed(now, Cancellation::default());
    let source = "ab".repeat(32);
    // Numbers 1 and 2 never arrived. Explicit 3 remains usable without guessing
    // whether the lost requests were admitted, and no request is replayed.
    let current = prepare(
        &mut registry,
        &owner,
        3,
        &source,
        target(),
        Cancellation::default(),
        now,
    );
    for number in [1, 2, 3] {
        assert_eq!(
            registry
                .begin_preparation(
                    &owner.boot,
                    &owner.ownership,
                    number,
                    source.clone(),
                    Cancellation::default(),
                    now
                )
                .err(),
            Some("guard_stale")
        );
    }
    assert!(registry
        .admit(
            &current.boot,
            &current.receipt,
            &source,
            1,
            Input::RequestStop,
            now
        )
        .is_ok());
}

#[test]
fn preparation_and_input_busy_are_not_queued_or_automatically_retried() {
    let now = Instant::now();
    let (mut registry, owner, _) = claimed(now, Cancellation::default());
    let source = "ab".repeat(32);
    registry
        .begin_preparation(
            &owner.boot,
            &owner.ownership,
            1,
            source.clone(),
            Cancellation::default(),
            now,
        )
        .unwrap();
    assert_eq!(
        registry
            .begin_preparation(
                &owner.boot,
                &owner.ownership,
                2,
                source.clone(),
                Cancellation::default(),
                now
            )
            .err(),
        Some("guard_busy")
    );
    let binding = registry
        .complete_preparation(7, Some(target()), now)
        .unwrap();
    let challenge = admitted(&mut registry, &binding, &source, now);
    assert_eq!(
        registry
            .begin_preparation(
                &owner.boot,
                &owner.ownership,
                3,
                source.clone(),
                Cancellation::default(),
                now
            )
            .err(),
        Some("guard_busy")
    );
    assert!(registry
        .commit(7, &challenge.boot, &challenge.nonce, &target(), now)
        .is_ok());
    let replacement = prepare(
        &mut registry,
        &owner,
        4,
        &source,
        target(),
        Cancellation::default(),
        now,
    );
    assert_eq!(replacement.preparation, 4);
}

#[test]
fn stale_release_cancellation_and_commit_do_not_retire_newer_input() {
    let now = Instant::now();
    let (mut registry, owner, _) = claimed(now, Cancellation::default());
    let source = "ab".repeat(32);
    let old_cancel = Cancellation::default();
    let old = prepare(
        &mut registry,
        &owner,
        1,
        &source,
        target(),
        old_cancel.clone(),
        now,
    );
    let old_challenge = admitted(&mut registry, &old, &source, now);
    assert!(registry
        .commit(7, &old_challenge.boot, &old_challenge.nonce, &target(), now)
        .is_ok());
    let current = prepare(
        &mut registry,
        &owner,
        2,
        &source,
        target(),
        Cancellation::default(),
        now,
    );
    let challenge = admitted(&mut registry, &current, &source, now);
    old_cancel.cancel();
    assert!(registry.release(&owner.boot, &old.receipt, now).is_none());
    assert!(registry
        .cancel_preparation(&owner.boot, &owner.ownership, 1, now)
        .is_none());
    assert_eq!(
        registry
            .commit(7, &old_challenge.boot, &old_challenge.nonce, &target(), now)
            .err(),
        Some("guard_stale")
    );
    assert!(registry
        .commit(7, &challenge.boot, &challenge.nonce, &target(), now)
        .is_ok());
}

#[test]
fn matching_cancel_and_revoke_fail_closed_without_reclaim_or_renewal() {
    let now = Instant::now();
    let (mut registry, owner, ticket) = claimed(now, Cancellation::default());
    let source = "ab".repeat(32);
    let old = prepare(
        &mut registry,
        &owner,
        1,
        &source,
        target(),
        Cancellation::default(),
        now,
    );
    assert_eq!(
        registry.cancel_preparation(&owner.boot, &owner.ownership, 1, now),
        Some(7)
    );
    assert_eq!(
        registry
            .admit(&old.boot, &old.receipt, &source, 1, Input::RequestStop, now)
            .err(),
        Some("guard_stale")
    );
    let current = prepare(
        &mut registry,
        &owner,
        2,
        &source,
        target(),
        Cancellation::default(),
        now,
    );
    assert_eq!(
        registry.revoke_ownership(&owner.boot, &owner.ownership, now),
        Some(7)
    );
    assert_eq!(
        registry
            .admit(
                &current.boot,
                &current.receipt,
                &source,
                1,
                Input::RequestStop,
                now
            )
            .err(),
        Some("guard_stale")
    );
    assert_eq!(
        registry
            .begin_preparation(
                &owner.boot,
                &owner.ownership,
                3,
                source,
                Cancellation::default(),
                now
            )
            .err(),
        Some("guard_stale")
    );
    assert_spent_ticket(&mut registry, &owner.boot, &ticket, now);
    assert_eq!(
        registry.register(7, Secret::generate().unwrap(), now).err(),
        Some("guard_unavailable")
    );
}

#[test]
fn captured_ownership_cancellation_cannot_be_replaced_by_fresh_flag() {
    let now = Instant::now();
    let cancelled = Cancellation::default();
    let (mut registry, owner, ticket) = claimed(now, cancelled.clone());
    let source = "ab".repeat(32);
    let binding = prepare(
        &mut registry,
        &owner,
        1,
        &source,
        target(),
        Cancellation::default(),
        now,
    );
    cancelled.cancel();
    assert_eq!(
        registry
            .admit(
                &binding.boot,
                &binding.receipt,
                &source,
                1,
                Input::RequestStop,
                now
            )
            .err(),
        Some("guard_stale")
    );
    assert_eq!(
        registry
            .begin_preparation(
                &owner.boot,
                &owner.ownership,
                2,
                source,
                Cancellation::default(),
                now
            )
            .err(),
        Some("guard_stale")
    );
    assert_spent_ticket(&mut registry, &owner.boot, &ticket, now);
    // This is the protocol's original cancellation lifetime, not execution of
    // lazysh's separate Tauri vault AccessLease or native SSH actor.
}

#[test]
fn uncertain_claim_expiry_and_disconnect_do_not_restore_ticket() {
    let now = Instant::now();
    let flag = Cancellation::default();
    let (mut registry, owner, ticket) = claimed(now, flag.clone());
    flag.cancel(); // Claimed response was lost/abandoned before publication.
    assert_eq!(
        registry
            .begin_preparation(
                &owner.boot,
                &owner.ownership,
                1,
                "ab".repeat(32),
                Cancellation::default(),
                now
            )
            .err(),
        Some("guard_stale")
    );
    assert_spent_ticket(&mut registry, &owner.boot, &ticket, now);
    registry.disconnected(7);
    assert_eq!(
        registry
            .begin_preparation(
                &owner.boot,
                &owner.ownership,
                2,
                "ab".repeat(32),
                Cancellation::default(),
                now
            )
            .err(),
        Some("guard_stale")
    );
    assert!(registry.clients.is_empty());
    registry
        .register(9, Secret::generate().unwrap(), now)
        .unwrap();
    let expired = registry.take_ack(9, now).unwrap();
    assert_eq!(
        registry
            .claim(
                &expired.boot,
                &expired.ticket,
                Cancellation::default(),
                now + REGISTER_TTL
            )
            .err(),
        Some("guard_stale")
    );
    assert_eq!(
        registry
            .register(9, Secret::generate().unwrap(), now + REGISTER_TTL)
            .err(),
        Some("guard_unavailable")
    );
}

#[test]
fn target_source_and_pending_deadline_reject_without_owner_renewal() {
    for alteration in [0, 1, 2] {
        let now = Instant::now();
        let (mut registry, owner, binding, source) = prepared(now);
        let challenge = admitted(&mut registry, &binding, &source, now);
        let mut current = target();
        let later = match alteration {
            0 => {
                current.terminal = "replacement".into();
                now
            }
            1 => {
                current.runtime_generation += 1;
                now
            }
            _ => now + CHALLENGE_TTL,
        };
        assert_eq!(
            registry
                .commit(7, &challenge.boot, &challenge.nonce, &current, later)
                .err(),
            Some("guard_stale")
        );
        let next = prepare(
            &mut registry,
            &owner,
            2,
            &source,
            target(),
            Cancellation::default(),
            later,
        );
        assert_eq!(
            registry
                .admit(
                    &next.boot,
                    &next.receipt,
                    &"cd".repeat(32),
                    1,
                    Input::RequestStop,
                    later
                )
                .err(),
            Some("guard_stale")
        );
    }
}

#[test]
fn competing_registration_and_saturated_transport_ids_cannot_recreate_authority() {
    let now = Instant::now();
    let mut registry = Registry::new().unwrap();
    for client in [0, u64::MAX] {
        assert_eq!(
            registry
                .register(client, Secret::generate().unwrap(), now)
                .err(),
            Some("guard_unavailable")
        );
    }
    let nonce = Secret::generate().unwrap();
    let ticket = registry.register(1, nonce.clone(), now).unwrap();
    registry.take_ack(1, now).unwrap();
    let owner = registry
        .claim(&registry.boot(), &ticket, Cancellation::default(), now)
        .unwrap();
    registry.disconnected(1);
    let new_ticket = registry.register(2, nonce, now).unwrap();
    registry.take_ack(2, now).unwrap();
    assert!(new_ticket != ticket);
    assert_spent_ticket(&mut registry, &owner.boot, &ticket, now);
    assert!(registry
        .claim(&owner.boot, &new_ticket, Cancellation::default(), now)
        .is_ok());
}

#[test]
fn observation_keeps_preparation_and_input_binding_and_rejects_foreign_ownership() {
    let now = Instant::now();
    let (mut registry, owner, binding, source) = prepared(now);
    assert_eq!(
        registry.observed_client(&owner.boot, &owner.ownership, now),
        Ok(7)
    );
    assert_eq!(registry.clients[&7].last_preparation, 1);
    assert_eq!(
        registry.clients[&7].binding.as_ref().unwrap().receipt,
        binding.receipt
    );
    assert_eq!(
        registry.observed_client(&owner.boot, &Secret::generate().unwrap(), now),
        Err("guard_stale")
    );
    assert_eq!(
        registry.observed_client(&Secret::generate().unwrap(), &owner.ownership, now),
        Err("guard_stale")
    );
    let challenge = admitted(&mut registry, &binding, &source, now);
    assert_eq!(challenge.client, 7);
}

#[test]
fn edited_other_observation_does_not_consume_or_retire_the_original_binding() {
    let now = Instant::now();
    let (mut registry, _, binding, source) = prepared(now);
    assert!(registry
        .observe_binding(&binding.boot, &binding.receipt, &source, now)
        .is_ok_and(|value| value == (7, target())));
    assert_eq!(
        registry
            .observe_binding(&binding.boot, &binding.receipt, &"cd".repeat(32), now)
            .err(),
        Some("guard_stale")
    );
    assert_eq!(
        registry
            .observe_binding(&binding.boot, &Secret::generate().unwrap(), &source, now)
            .err(),
        Some("guard_stale")
    );
    let challenge = admitted(&mut registry, &binding, &source, now);
    assert_eq!(
        registry
            .observe_binding(&binding.boot, &binding.receipt, &source, now)
            .err(),
        Some("guard_stale")
    );
    assert!(registry
        .commit(
            challenge.client,
            &challenge.boot,
            &challenge.nonce,
            &target(),
            now
        )
        .is_ok());
    assert!(registry
        .observe_binding(&binding.boot, &binding.receipt, &source, now)
        .is_ok_and(|value| value == (7, target())));
}

#[test]
fn a_prompt_stage_is_bound_to_one_receipt_process_and_idle_lease() {
    use crate::guarded_input::protocol::DialogAgent;
    let now = Instant::now();
    let process = (DialogAgent::Claude, 4, 5, 6);
    let (mut registry, _, binding, source) = prepared_for(now, prompt_target(process));
    let step = |registry: &mut Registry, operation, input, at| {
        let challenge = registry.admit(
            &binding.boot,
            &binding.receipt,
            &source,
            operation,
            input,
            at,
        )?;
        registry.commit(
            challenge.client,
            &binding.boot,
            &challenge.nonce,
            &binding.target,
            at,
        )?;
        Ok::<u64, &'static str>(challenge.client)
    };
    let stage = |start, last, text: &str| Input::StagePrompt {
        agent: process.0,
        text: text.into(),
        start,
        last,
    };
    let first = now + std::time::Duration::from_secs(30);
    let client = step(&mut registry, 1, stage(true, false, "one"), first).unwrap();
    assert_eq!(
        registry
            .stage_prompt(client, process, "one", true, false, first)
            .unwrap(),
        None
    );
    let blocked = registry.admit(
        &binding.boot,
        &binding.receipt,
        &source,
        2,
        Input::RequestStop,
        first,
    );
    assert_eq!(blocked.err(), Some("guard_busy"));
    // The original receipt's absolute age exceeds 60s, but owned stage activity
    // keeps only the staging lease alive: the original access cancellation still owns it.
    let later = now + std::time::Duration::from_secs(70);
    assert_eq!(
        step(&mut registry, 2, stage(false, true, " two"), later),
        Ok(client)
    );
    assert!(registry
        .stage_prompt(client, (process.0, 4, 5, 9), " two", false, true, later)
        .is_err());
    let digest = registry
        .stage_prompt(client, process, " two", false, true, later)
        .unwrap()
        .unwrap();
    assert!(registry.staged_process(client) == Some(process));
    let commit = Input::CommitPrompt {
        seen: vec!["top".into(), "editor".into(), "footer".into()],
    };
    assert_eq!(step(&mut registry, 3, commit, later), Ok(client));
    let (frame, sealed, _) = registry.consume_prompt(client, process).unwrap();
    assert_eq!(frame.as_ref(), b"\x1b[200~one two\x1b[201~");
    assert_eq!(sealed, digest);
    assert!(registry.consume_prompt(client, process).is_err());
    // Ordinary binding lifetime was not renewed by staging.
    assert!(registry
        .observe_binding(&binding.boot, &binding.receipt, &source, later)
        .is_err());
}

#[test]
fn a_refused_codex_prompt_stays_recoverable_after_a_long_transfer_while_it_is_watched() {
    let now = Instant::now();
    let (mut registry, _, binding, source) =
        prepared_for(now, prompt_target((DialogAgent::Codex, 4, 5, 6)));
    let watched = |registry: &mut Registry, at| {
        registry
            .observe_rejected_codex_binding(&binding.boot, &binding.receipt, &source, 599, at)
            .map(|(client, _, has_attempt)| (client, has_attempt))
    };
    // The last chunk arrives near the end of its own idle lease, long after preparation.
    let committed = now + BINDING_TTL * 3;
    let client = watched(&mut registry, now).unwrap().0;
    for (sent, last, at) in [
        ("one", false, now + BINDING_TTL / 2),
        ("two", true, committed),
    ] {
        registry
            .stage_prompt(
                client,
                (DialogAgent::Codex, 4, 5, 6),
                sent,
                sent == "one",
                last,
                at,
            )
            .unwrap();
    }
    registry
        .consume_prompt(client, (DialogAgent::Codex, 4, 5, 6))
        .unwrap();
    registry.record_prompt_admission(client, 599, committed);
    let seen = committed + BINDING_TTL - Duration::from_secs(1);
    assert_eq!(watched(&mut registry, seen), Ok((client, true)));
    registry.renew_rejected_codex(client, seen);
    let later = seen + BINDING_TTL - Duration::from_secs(1);
    assert_eq!(watched(&mut registry, later), Ok((client, true)));
    // An unwatched refusal still expires.
    assert!(watched(&mut registry, seen + BINDING_TTL).is_err());
}

#[test]
fn rejected_codex_recovery_is_exclusive_until_the_original_deadline() {
    let now = Instant::now();
    let target = prompt_target((DialogAgent::Codex, 4, 5, 6));
    let (mut registry, _, binding, source) = prepared_for(now, target.clone());
    let owner = second_owner(&mut registry, now, Cancellation::default());
    let other = prepare(
        &mut registry,
        &owner,
        1,
        &source,
        target.clone(),
        Cancellation::default(),
        now,
    );
    let send = |registry: &mut Registry, at| {
        registry.admit(
            &other.boot,
            &other.receipt,
            &source,
            1,
            Input::Send {
                text: "other".into(),
            },
            at,
        )
    };
    let mut seen = vec![
        "■ Message exceeds the maximum length of 500 characters (599 provided).".into(),
        "".into(),
        "› [Pasted Content 599 chars]".into(),
        "".into(),
        "  gpt-5.4 default · /owned".into(),
    ];
    seen.resize(24, String::new());
    let proposal = RejectedCodexRecovery {
        phase: RejectedCodexPhase::Start,
        provided: 599,
        x: 2,
        y: 2,
        width: 80,
        seen,
    };
    let start = |registry: &mut Registry| {
        registry.admit(
            &binding.boot,
            &binding.receipt,
            &source,
            1,
            Input::RejectedCodexRecovery(proposal.clone()),
            now,
        )
    };
    assert_eq!(start(&mut registry).err(), Some("guard_stale"));
    registry.record_prompt_admission(7, 599, now);
    let challenge = start(&mut registry).unwrap();
    assert_eq!(send(&mut registry, now).err(), Some("guard_busy"));
    let Input::RejectedCodexRecovery(input) = registry
        .commit(7, &challenge.boot, &challenge.nonce, &target, now)
        .unwrap()
    else {
        panic!("the committed recovery")
    };
    let styled = "[31m■ Message exceeds the maximum length of 500 characters (599 provided).[0m

› [36m[Pasted Content 599 chars][0m

  gpt-5.4 default · /owned";
    let snapshot = crate::pane::VisibleCaretSnapshot {
        text: styled.into(),
        cursor: crate::pane::TerminalCursorState {
            x: 2,
            y: 2,
            visible: true,
            shape: 0,
        },
        width: 80,
        height: 24,
        bracketed_paste: true,
    };
    let (progress, key) = registry
        .recover_rejected_codex(7, input, &snapshot, now)
        .unwrap();
    assert_eq!(progress, RejectedCodexProgress::Pending);
    assert!(key.is_some_and(|key| key == DialogKey::EndOther));
    assert_eq!(send(&mut registry, now).err(), Some("guard_busy"));
    assert!(send(&mut registry, now + RECOVERY_TTL).is_ok());
    assert_eq!(
        registry
            .observe_binding(&binding.boot, &binding.receipt, &source, now + RECOVERY_TTL)
            .err(),
        Some("guard_stale"),
    );
}

#[test]
fn cancel_expiry_source_and_runtime_change_discard_stages() {
    use crate::guarded_input::protocol::DialogAgent;
    let now = Instant::now();
    for action in ["cancel", "expiry", "source", "target"] {
        let process = (DialogAgent::Codex, 1, 2, 3);
        let (mut registry, _, binding, source) = prepared_for(now, prompt_target(process));
        let input = Input::StagePrompt {
            agent: process.0,
            text: "owned".into(),
            start: true,
            last: false,
        };
        let challenge = registry
            .admit(&binding.boot, &binding.receipt, &source, 1, input, now)
            .unwrap();
        registry
            .commit(
                challenge.client,
                &binding.boot,
                &challenge.nonce,
                &binding.target,
                now,
            )
            .unwrap();
        registry
            .stage_prompt(challenge.client, process, "owned", true, false, now)
            .unwrap();
        if action == "cancel" {
            let pending = registry
                .admit(
                    &binding.boot,
                    &binding.receipt,
                    &source,
                    2,
                    Input::CancelPrompt {},
                    now,
                )
                .unwrap();
            registry
                .commit(
                    pending.client,
                    &binding.boot,
                    &pending.nonce,
                    &binding.target,
                    now,
                )
                .unwrap();
            registry.cancel_prompt(pending.client).unwrap();
            assert!(registry
                .observe_binding(&binding.boot, &binding.receipt, &source, now)
                .is_ok());
        } else if action == "expiry" {
            registry.expire(now + BINDING_TTL);
            assert!(registry
                .observe_binding(&binding.boot, &binding.receipt, &source, now + BINDING_TTL)
                .is_err());
        } else {
            let append = Input::StagePrompt {
                agent: process.0,
                text: "tail".into(),
                start: false,
                last: true,
            };
            if action == "source" {
                assert_eq!(
                    registry
                        .admit(
                            &binding.boot,
                            &binding.receipt,
                            &"cd".repeat(32),
                            2,
                            append,
                            now
                        )
                        .err(),
                    Some("guard_stale")
                );
            } else {
                let pending = registry
                    .admit(&binding.boot, &binding.receipt, &source, 2, append, now)
                    .unwrap();
                let mut replaced = binding.target.clone();
                replaced.runtime_generation += 1;
                assert_eq!(
                    registry
                        .commit(
                            pending.client,
                            &binding.boot,
                            &pending.nonce,
                            &replaced,
                            now
                        )
                        .err(),
                    Some("guard_stale")
                );
            }
        }
        assert!(registry.staged_process(challenge.client).is_none());
        assert!(registry.consume_prompt(challenge.client, process).is_err());
    }
}

#[test]
fn a_stage_never_renews_original_ownership_or_allows_other_managed_inputs() {
    use crate::guarded_input::protocol::DialogAgent;
    let now = Instant::now();
    let ownership = Cancellation::default();
    let (mut registry, owner, _) = claimed(now, ownership.clone());
    let source = "ac".repeat(32);
    let binding = prepare(
        &mut registry,
        &owner,
        1,
        &source,
        prompt_target((DialogAgent::Claude, 1, 2, 3)),
        Cancellation::default(),
        now,
    );
    let other = 8;
    registry
        .register(other, Secret::generate().unwrap(), now)
        .unwrap();
    let ack = registry.take_ack(other, now).unwrap();
    let competing = registry
        .claim(&ack.boot, &ack.ticket, Cancellation::default(), now)
        .unwrap();
    let foreign = prepare(
        &mut registry,
        &competing,
        1,
        &source,
        target(),
        Cancellation::default(),
        now,
    );
    let stage = Input::StagePrompt {
        agent: DialogAgent::Claude,
        text: "owned".into(),
        start: true,
        last: true,
    };
    let pending = registry
        .admit(
            &binding.boot,
            &binding.receipt,
            &source,
            1,
            stage.clone(),
            now,
        )
        .unwrap();
    let competing_input = |registry: &mut Registry, input| {
        registry
            .admit(&foreign.boot, &foreign.receipt, &source, 1, input, now)
            .err()
    };
    assert_eq!(
        competing_input(&mut registry, Input::RequestStop),
        Some("guard_busy")
    );
    registry
        .commit(
            pending.client,
            &binding.boot,
            &pending.nonce,
            &binding.target,
            now,
        )
        .unwrap();
    registry
        .stage_prompt(
            pending.client,
            (DialogAgent::Claude, 1, 2, 3),
            "owned",
            true,
            true,
            now,
        )
        .unwrap();
    assert_eq!(competing_input(&mut registry, stage), Some("guard_busy"));
    ownership.cancel();
    registry.expire(now);
    assert!(registry.staged_process(pending.client).is_none());
    // The other client did not consume its operation number while blocked.
    assert_eq!(competing_input(&mut registry, Input::RequestStop), None);
}

#[test]
fn a_fresh_runtime_process_takes_one_first_prompt_across_every_binding() {
    use crate::guarded_input::protocol::DialogAgent;
    let now = Instant::now();
    let process = (DialogAgent::Claude, 4, 5, 6);
    let (mut registry, first, binding, source) = prepared_for(now, prompt_target(process));
    let second = second_owner(&mut registry, now, Cancellation::default());
    // Another display, bound before anything was committed.
    let other = prepare(
        &mut registry,
        &second,
        1,
        &source,
        prompt_target(process),
        Cancellation::default(),
        now,
    );
    registry.require_first_prompt(7);
    registry.require_first_prompt(8);
    let stage = Input::StagePrompt {
        agent: process.0,
        text: "one".into(),
        start: true,
        last: true,
    };
    let offer = |registry: &mut Registry, held: &Prepared| {
        registry.admit(&held.boot, &held.receipt, &source, 1, stage.clone(), now)
    };
    let pending = offer(&mut registry, &binding).unwrap();
    registry
        .commit(
            pending.client,
            &binding.boot,
            &pending.nonce,
            &binding.target,
            now,
        )
        .unwrap();
    registry
        .stage_prompt(pending.client, process, "one", true, true, now)
        .unwrap();
    registry.consume_prompt(pending.client, process).unwrap();
    registry.record_prompt_admission(pending.client, 3, now);
    let attempt = |registry: &mut Registry, held: &Prepared| offer(registry, held).err();
    assert_eq!(
        attempt(&mut registry, &other),
        Some("guard_first_prompt_spent")
    );
    assert!(registry.staged_process(8).is_none());
    // A later fresh preparation of either owner is refused the same way.
    let again = prepare(
        &mut registry,
        &first,
        2,
        &source,
        prompt_target(process),
        Cancellation::default(),
        now,
    );
    registry.require_first_prompt(7);
    assert_eq!(
        attempt(&mut registry, &again),
        Some("guard_first_prompt_spent")
    );
    // The reported conversation of that process is not fresh: it takes its next prompt.
    let conversation = prepare(
        &mut registry,
        &first,
        3,
        &source,
        prompt_target(process),
        Cancellation::default(),
        now,
    );
    assert_eq!(attempt(&mut registry, &conversation), None);
    registry.release(&conversation.boot, &conversation.receipt, now);
    // A replaced process has its own first prompt.
    let replaced = prepare(
        &mut registry,
        &second,
        2,
        &source,
        prompt_target((DialogAgent::Claude, 9, 9, 9)),
        Cancellation::default(),
        now,
    );
    registry.require_first_prompt(8);
    assert_eq!(attempt(&mut registry, &replaced), None);
}
