use super::*;
use serde_json::json;

#[test]
fn mosh_guard_startup_requires_the_exact_positive_fd_capability() {
    assert!(startup_fd_capability(
        r#"{"schemaVersion":1,"startupFd":true}"#
    ));
    for rejected in [
        "",
        "guard_invalid",
        r#"{"schemaVersion":1,"startupFd":false}"#,
        r#"{"schemaVersion":2,"startupFd":true}"#,
        r#"{"schemaVersion":1,"startupFd":1}"#,
        r#"{"schemaVersion":1,"startupFd":true,"ticket":"private"}"#,
        r#"{"schemaVersion":1,"startupFd":true,"startupFd":false}"#,
    ] {
        assert!(!startup_fd_capability(rejected));
    }
}

#[cfg(unix)]
#[test]
fn guard_commands_run_the_exact_guarded_argv_on_the_chosen_herdr_and_never_the_other() {
    use crate::herdr_backend::{
        sandbox::{assert_both_backends, Sandbox},
        HerdrBackend::{Managed, System},
    };
    assert_both_backends(&[
        command("owned", false),
        command("owned", true),
        attach_command("owned"),
    ]);
    let sandbox = Sandbox::new(true);
    for (backend, name) in [(System, "system"), (Managed, "managed")] {
        let receipt = attach_receipt(backend, "own'ed $(x)").unwrap();
        assert_eq!(
            sandbox.run_wrapped(&receipt),
            (
                format!("{name} --session own'ed $(x) --guarded-attach --startup-fd 3\n"),
                true
            )
        );
    }
}

fn private_frame() -> Vec<u8> {
    encode_frame(json!({"boot":"ab".repeat(32),"ticket":"cd".repeat(32)}))
}
fn encode_frame(body: serde_json::Value) -> Vec<u8> {
    let body = serde_json::to_vec(&body).unwrap();
    let mut bytes = PREFIX.to_vec();
    bytes.extend_from_slice(format!("{:08x}:", body.len()).as_bytes());
    bytes.extend_from_slice(&body);
    bytes.push(0x1f);
    bytes
}
fn source(selector: &str) -> Source {
    serde_json::from_value(json!({"agent":"hermes","path":"/owned/{literal}<source>","view":"records","inlineImages":false,"transcriptSessionId":selector})).unwrap()
}

fn target() -> Target {
    serde_json::from_value(json!({"workspace":"w1","tab":"w1:t2","pane":"w1:p3","terminal":"term4","runtime_generation":u64::MAX,"viewport":{"x":0,"y":1,"width":80,"height":24}})).unwrap()
}

#[test]
fn fresh_dialog_requires_positive_private_process_proof_and_never_exports_it() {
    let fresh: Source = serde_json::from_value(
        json!({"agent":"claude","path":"","view":"dialog","inlineImages":false}),
    )
    .unwrap();
    let mut prepared = target();
    assert!(!prepared.proves_source(&fresh)); // Old running guard returns only the ordinary target.
    prepared.dialog_process = Some(("codex".into(), 2, 3, 4));
    assert!(!prepared.proves_source(&fresh));
    prepared.dialog_process = Some(("claude".into(), 2, 3, 4));
    assert!(prepared.proves_source(&fresh));
    assert!(!prepared.proves_source(&source("ordinary-session")));
    let public = serde_json::to_value(prepared.public()).unwrap();
    assert!(public.get("dialog_process").is_none() && public.get("dialogProcess").is_none());
    prepared.dialog_process.as_mut().unwrap().3 = 0;
    assert!(!prepared.proves_source(&fresh));
}

fn fresh_source(agent: &str, extra: serde_json::Value) -> serde_json::Value {
    let mut source = json!({"agent":agent,"path":"","view":"fresh","inlineImages":false});
    source
        .as_object_mut()
        .unwrap()
        .extend(extra.as_object().unwrap().clone());
    source
}

#[test]
fn a_fresh_managed_runtime_is_named_by_the_guard_process_proof_and_never_by_a_tmux_pid() {
    for agent in ["claude", "codex"] {
        let source: Source = serde_json::from_value(fresh_source(agent, json!({}))).unwrap();
        assert!(source.validate_managed().is_ok(), "{agent}");
        // The tmux host names a fresh pane by its own process id; without one it is refused there.
        assert!(source.validate().is_err(), "{agent}");
        assert!(source.is_fresh());
        assert_eq!(source.prompt_agent(), Some(agent));
        assert_eq!(source.dialog_agent(), None);
        let mut prepared = target();
        prepared.prompt_process = Some((agent.into(), 2, 3, 4));
        assert!(prepared.proves_source(&source));
        prepared.prompt_process = Some((
            if agent == "claude" { "codex" } else { "claude" }.into(),
            2,
            3,
            4,
        ));
        assert!(!prepared.proves_source(&source));
        let stage = Input::StagePrompt {
            text: "first".into(),
            start: true,
            last: true,
        };
        assert!(guarded_input(&stage, &source).is_ok());
        assert_eq!(
            serde_json::to_value(GuardInput::from_source(&stage, &source).unwrap()).unwrap()
                ["agent"],
            agent
        );
        assert!(guarded_input(
            &Input::Send {
                text: "typed".into()
            },
            &source
        )
        .is_err());
        assert!(serde_json::from_value::<Action>(
            json!({"kind":"prepare","source":fresh_source(agent,json!({}))})
        )
        .unwrap()
        .validate()
        .is_ok());
    }
    for refused in [
        fresh_source("claude", json!({"panePid":4242})),
        fresh_source("claude", json!({"path":"/owned/a.jsonl"})),
        fresh_source("claude", json!({"inlineImages":true})),
        fresh_source("claude", json!({"startup":true})),
        fresh_source("hermes", json!({"transcriptSessionId":"s"})),
        fresh_source("opencode", json!({})),
    ] {
        let parsed = serde_json::from_value::<Source>(refused.clone());
        assert!(
            parsed.is_err() || parsed.unwrap().validate_managed().is_err(),
            "{refused}"
        );
        let prepare = serde_json::from_value::<Action>(json!({"kind":"prepare","source":refused}));
        assert!(prepare.is_err() || prepare.unwrap().validate().is_err());
    }
}

#[test]
fn managed_prompt_runtime_receipt_is_opaque_stable_and_changes_on_replacement() {
    let boot = Secret::try_from("ab".repeat(32)).unwrap();
    let other_boot = Secret::try_from("cd".repeat(32)).unwrap();
    let mut owned = target();
    assert!(owned.public_prompt(&boot).prompt_runtime.is_none());
    owned.prompt_process = Some(("codex".into(), 2, 3, 4));
    let original = owned.public_prompt(&boot).prompt_runtime.unwrap();
    assert!(lazysh_common::valid_sha256(&original));
    let public = serde_json::to_value(owned.public_prompt(&boot)).unwrap();
    assert_eq!(public["promptRuntime"], original);
    assert!(!public.to_string().contains(&boot.0));
    assert!(public.get("prompt_process").is_none() && public.get("promptProcess").is_none());
    owned.viewport.width += 1;
    assert_eq!(
        owned.public_prompt(&boot).prompt_runtime.as_deref(),
        Some(original.as_str())
    );
    assert_ne!(
        owned.public_prompt(&other_boot).prompt_runtime.as_deref(),
        Some(original.as_str())
    );
    owned.prompt_process.as_mut().unwrap().3 += 1;
    assert_ne!(
        owned.public_prompt(&boot).prompt_runtime.as_deref(),
        Some(original.as_str())
    );
    owned.prompt_process.as_mut().unwrap().3 = 0;
    assert!(owned.public_prompt(&boot).prompt_runtime.is_none());
}

#[test]
fn observed_reply_names_the_attached_server_beside_the_exact_destination() {
    let value = serde_json::to_value(Reply::Observed {
        server: "original".into(),
        destination: target().public(),
    })
    .unwrap();
    assert_eq!(value["kind"], "observed");
    assert_eq!(value["server"], "original");
    assert_eq!(value["destination"]["pane"], "w1:p3");
    assert_eq!(
        value["destination"]["runtimeGeneration"],
        u64::MAX.to_string()
    );
}

#[test]
fn observe_reply_requires_a_strict_target_and_preserves_generation() {
    let value = json!({"id":"guard","result":{"type":"guard_observed","guard":{"target":{
        "workspace":"w1","tab":"w1:t2","pane":"w1:p3","terminal":"term4",
        "runtime_generation":u64::MAX,"viewport":{"x":0,"y":1,"width":80,"height":24}
    }}}});
    let bytes = serde_json::to_vec(&value).unwrap();
    let WireResult::GuardObserved { guard } = response(Some(0), &bytes, b"").unwrap() else {
        panic!("expected observation")
    };
    assert!(guard.target.valid());
    assert_eq!(
        guard.target.public().runtime_generation,
        u64::MAX.to_string()
    );
    let mut invalid = value;
    invalid["result"]["guard"]["extra"] = json!(true);
    assert!(matches!(
        response(Some(0), &serde_json::to_vec(&invalid).unwrap(), b""),
        Err(Fault::Protocol)
    ));
}

#[test]
fn history_scroll_rejects_invalid_generation_coordinates_and_lines() {
    let destination = serde_json::to_value(target().public()).unwrap();
    let action = |destination, x, y, lines| json!({"kind":"scroll_history","destination":destination,"x":x,"y":y,"lines":lines});
    for (x, y, lines) in [(0, 1, 1), (79, 24, -200), (1, 2, 200)] {
        let parsed: Action =
            serde_json::from_value(action(destination.clone(), x, y, lines)).unwrap();
        assert!(parsed.validate().is_ok());
    }
    for (x, y, lines) in [
        (0, 0, 1),
        (80, 1, 1),
        (0, 25, 1),
        (0, 1, 0),
        (0, 1, 201),
        (0, 1, -201),
    ] {
        let parsed: Action =
            serde_json::from_value(action(destination.clone(), x, y, lines)).unwrap();
        assert!(matches!(parsed.validate(), Err(Fault::Invalid)));
    }
    for generation in ["0", "01", "+1", "18446744073709551616"] {
        let mut bad = destination.clone();
        bad["runtimeGeneration"] = json!(generation);
        let parsed: Action = serde_json::from_value(action(bad, 0, 1, 1)).unwrap();
        assert!(matches!(parsed.validate(), Err(Fault::Invalid)));
    }
    let mut bad = action(destination, 0, 1, 1);
    bad["extra"] = json!(true);
    assert!(serde_json::from_value::<Action>(bad).is_err());
    assert!(serde_json::from_value::<Action>(json!({"kind":"observe","extra":true})).is_err());
}

#[test]
fn only_a_complete_first_frame_can_supply_private_authority() {
    let mut bytes = private_frame();
    for split in 0..bytes.len() {
        assert!(frame(&bytes[..split]).unwrap().is_none());
    }
    let length = bytes.len();
    bytes.extend_from_slice(b"public rendered terminal bytes");
    let (ticket, used) = frame(&bytes).unwrap().unwrap();
    assert_eq!(used, length);
    assert!(ticket.boot.0 == "ab".repeat(32) && ticket.ticket.0 == "cd".repeat(32));
    assert_eq!(&bytes[used..], b"public rendered terminal bytes");
    let mut spoof = b"untrusted output before frame".to_vec();
    spoof.extend_from_slice(&bytes);
    assert!(matches!(frame(&spoof), Err(Fault::Protocol)));
}

#[test]
fn malformed_and_excessive_startup_fails_without_marker_search() {
    let valid = private_frame();
    let mut uppercase = valid.clone();
    uppercase[PREFIX.len()] = b'A';
    let mut oversized = PREFIX.to_vec();
    oversized.extend_from_slice(b"00000201:");
    let mut terminator = valid.clone();
    *terminator.last_mut().unwrap() = b'\n';
    for malformed in [uppercase, oversized, terminator] {
        assert!(matches!(frame(&malformed), Err(Fault::Protocol)));
    }
    for body in [
        json!({"boot":null,"ticket":"ab".repeat(32)}),
        json!({"boot":"AB".repeat(32),"ticket":"ab".repeat(32)}),
        json!({"boot":"ab".repeat(32),"ticket":"cd".repeat(32),"extra":true}),
    ] {
        assert!(matches!(frame(&encode_frame(body)), Err(Fault::Protocol)));
    }
}

#[test]
fn exact_fixed_probe_reply_is_distinct_from_legacy_or_forged_output() {
    let failure = br#"{"id":"guard","error":{"code":"guard_invalid","message":"guard_invalid"}}"#;
    assert!(matches!(
        response(Some(1), b"", failure),
        Err(Fault::Invalid)
    ));
    for (status, stdout, stderr) in [
        (Some(0), failure.as_slice(), b"".as_slice()),
        (Some(1), b"unexpected stdout".as_slice(), failure.as_slice()),
        (Some(2), b"".as_slice(), b"herdr api commands: schema snapshot".as_slice()),
        (Some(1), b"".as_slice(), br#"{"id":"other","error":{"code":"guard_invalid","message":"guard_invalid"}}"#.as_slice()),
        (Some(1), b"".as_slice(), br#"{"id":"guard","error":{"code":"guard_invalid","message":"private diagnostic"}}"#.as_slice()),
        (Some(1), b"".as_slice(), br#"{"id":"guard","result":null,"error":{"code":"guard_invalid","message":"guard_invalid"}}"#.as_slice()),
    ] {
        assert!(matches!(response(status, stdout, stderr), Err(Fault::Protocol)));
    }
}

#[test]
fn shared_source_preserves_selector_and_literal_data_without_public_credentials() {
    let original = source("A{literal}<selector>");
    original.validate().unwrap();
    let digest = source_hash(&original).unwrap();
    assert!(lazysh_common::valid_sha256(&digest));
    assert_ne!(digest, source_hash(&source("B")).unwrap());
    assert_eq!(
        digest,
        source_hash(&source("A{literal}<selector>")).unwrap()
    );
    assert_eq!(
        serde_json::to_value(&original).unwrap()["path"],
        "/owned/{literal}<source>"
    );
    let secret = "ef".repeat(32);
    let target = target();
    assert!(target.valid());
    let reply = serde_json::to_value(Reply::Prepared {
        candidate: uuid::Uuid::new_v4().to_string(),
        destination: target.public(),
    })
    .unwrap();
    assert_eq!(
        reply["destination"]["runtimeGeneration"],
        u64::MAX.to_string()
    );
    assert!(!reply.to_string().contains(&secret));
    assert!(!reply.to_string().contains("boot") && !reply.to_string().contains("ownership"));
}

#[tokio::test]
async fn dropped_waiter_does_not_release_an_owned_queued_permit() {
    let (binding, mut queue, lease) = queued_binding();
    let (cancel, mut cancellation) = watch::channel(false);
    let worker = binding.clone();
    let original = lease.clone();
    let first = tokio::spawn(async move {
        worker
            .call(&original, &mut cancel.subscribe(), Action::Status)
            .await
    });
    let work = queue.recv().await.unwrap();
    first.abort();
    let _ = first.await;
    assert!(work.reply.is_closed());
    assert_eq!(binding.busy.load(Ordering::SeqCst), EXCLUSIVE);
    let second = binding
        .call(&lease, &mut cancellation, Action::Status)
        .await
        .err()
        .unwrap();
    assert_eq!(second.kind(), "herdr_chat_busy");
    drop(work);
    assert_eq!(binding.busy.load(Ordering::SeqCst), FREE);
}

#[test]
fn startup_rejects_a_large_chunk_before_extending_and_preserves_coalesced_credit() {
    let mut buffer = private_frame();
    let previous = buffer.clone();
    assert_eq!(
        extend_startup(&mut buffer, &vec![b'x'; STARTUP_LIMIT + 1]),
        Err(Fault::Protocol)
    );
    assert_eq!(buffer, previous);
    let mut coalesced = private_frame();
    coalesced.extend(vec![b'r'; ssh::OUTPUT_WINDOW as usize]);
    let mut received = Vec::new();
    extend_startup(&mut received, &coalesced).unwrap();
    let (_, used) = frame(&received).unwrap().unwrap();
    assert_eq!(&received[used..], vec![b'r'; ssh::OUTPUT_WINDOW as usize]);
    let partial = private_frame();
    let mut held = partial[..partial.len() - 1].to_vec();
    let snapshot = held.clone();
    assert_eq!(
        extend_startup(&mut held, &vec![b'x'; STARTUP_LIMIT]),
        Err(Fault::Protocol)
    );
    assert_eq!(held, snapshot);
}

#[tokio::test]
async fn guard_prepare_reopens_only_after_an_explicit_peer_session_refusal() {
    use crate::ssh::test_support::{ready_lease, unlocked_access};
    use russh::ChannelOpenFailure::{AdministrativelyProhibited, ConnectFailed};
    let access = unlocked_access();
    let lease = ready_lease(&access);
    let prepare = "lazysh.guard.prepare";
    for (method, refusals, opens, expected) in [
        (prepare, &[ConnectFailed][..], 2, None),
        (
            prepare,
            &[ConnectFailed, ConnectFailed][..],
            2,
            Some(Fault::Unavailable),
        ),
        (
            prepare,
            &[AdministrativelyProhibited][..],
            1,
            Some(Fault::Unavailable),
        ),
        (
            "lazysh.guard.input",
            &[ConnectFailed][..],
            1,
            Some(Fault::Unavailable),
        ),
        (prepare, &[][..], 1, Some(Fault::Protocol)),
    ] {
        let fixture = ssh::guard_admission_fixture(lease.clone()).await;
        let valid_reply = br#"{"id":"guard","result":{"type":"ok"}}"#;
        let reply: &[u8] = if expected == Some(Fault::Protocol) {
            b"malformed response after exec"
        } else {
            valid_reply
        };
        fixture.refuse_guard_opens(refusals, reply);
        let mut cancel = fixture.session.cancel.subscribe();
        let params = json!({"owned":true});
        let outcome = rpc(
            &Route::Ssh(fixture.session.handle.clone()),
            "original",
            &lease,
            &mut cancel,
            method,
            &params,
            &mut None,
        )
        .await;
        let (actual_opens, execs, body) = fixture.guard_exchange_receipt();
        assert_eq!(actual_opens, opens, "{method}: {refusals:?}");
        match expected {
            None => assert!(matches!(outcome, Ok(WireResult::Ok {}))),
            Some(fault) => assert!(matches!(outcome, Err(actual) if actual == fault)),
        }
        if expected == Some(Fault::Unavailable) {
            assert_eq!(execs, 0);
            assert!(body.is_empty());
        } else {
            assert_eq!(execs, 1);
            assert_eq!(
                serde_json::from_slice::<serde_json::Value>(&body).unwrap(),
                json!({"id":"guard","method":method,"params":params})
            );
        }
    }
}

#[cfg(desktop)]
fn fixture_codex_recovery(source: Source, local: Local, next: u32) -> Control {
    let mut destination = target();
    destination.prompt_process = Some(("codex".into(), 2, 3, 4));
    let owner = crate::app_lock::AccessState::disabled()
        .lease(None)
        .unwrap();
    let secret = Secret::try_from("ab".repeat(32)).unwrap();
    Control {
        startup: Startup {
            boot: secret.clone(),
            ownership: secret.clone(),
            name: "owned".into(),
        },
        route: Route::Local(local),
        preparation: 1,
        capabilities: GuardCapabilities::default(),
        blocking_notes: false,
        blocking_pages: false,
        async_other: false,
        fresh_codex_signin: false,
        prompt_stream: true,
        discard_rejected_codex: true,
        claude_rewind: false,
        bound: Some(Bound {
            token: uuid::Uuid::new_v4().to_string(),
            remote: secret,
            target: destination,
            source,
            owner,
            next,
            confirmed: true,
            prompt: None,
            fresh_spent: false,
        }),
    }
}

#[tokio::test]
async fn revoked_original_binding_lease_cannot_dispatch_through_a_fresh_call_lease() {
    use crate::ssh::test_support::{ready_lease, unlocked_access};
    let original = unlocked_access();
    let owner = ready_lease(&original);
    let fixture = ssh::guard_admission_fixture(owner.clone()).await;
    let call_lease = crate::app_lock::AccessState::disabled()
        .lease(None)
        .unwrap();
    let source = source("A");
    let token = uuid::Uuid::new_v4().to_string();
    let secret = Secret::try_from("ab".repeat(32)).unwrap();
    let mut control = Control {
        startup: Startup {
            boot: secret.clone(),
            ownership: secret.clone(),
            name: "original".into(),
        },
        route: Route::Ssh(fixture.session.handle.clone()),
        preparation: 1,
        capabilities: GuardCapabilities::default(),
        blocking_notes: false,
        blocking_pages: false,
        async_other: false,
        fresh_codex_signin: false,
        prompt_stream: false,
        discard_rejected_codex: false,
        claude_rewind: false,
        bound: Some(Bound {
            token: token.clone(),
            remote: secret,
            target: target(),
            source: source.clone(),
            owner,
            next: 1,
            confirmed: true,
            prompt: None,
            fresh_spent: false,
        }),
    };
    assert!(!control.affects_binding(&Action::Observe {}));
    assert!(!control.affects_binding(&Action::Capabilities));
    assert!(!control.affects_binding(&Action::BlockingQuestionCapability));
    assert!(!control.affects_binding(&Action::BlockingQuestionPagesCapability));
    assert!(!control.affects_binding(&Action::AsyncOtherCapability));
    let edit = Input::EditAsyncOther {
        key: crate::tmux_jump::chat::OtherEditKey::End,
        seen: vec![],
    };
    let custom = Input::TypeAsyncQuestion {
        text: "Other".into(),
        seen: include_str!("../../src/test/agentDialogs/codex-0.175.0-async-other.txt")
            .lines()
            .map(str::to_owned)
            .collect(),
    };
    assert!(!control.supports_input(&edit));
    control.capabilities.advanced_async_questions = true;
    control.capabilities.async_questions = true;
    assert!(!control.supports_input(&edit));
    assert!(!control.supports_input(&custom));
    control.async_other = true;
    assert!(control.supports_input(&edit));
    assert!(control.supports_input(&custom));
    assert!(!control.affects_binding(&Action::ObserveAsyncOther {
        receipt: token.clone(),
        source: source.clone(),
        seen: vec![],
    }));
    control.capabilities = GuardCapabilities::default();
    control.async_other = false;
    let notes = Input::ToggleBlockingNotes {
        seen: include_str!("../../src/test/agentDialogs/codex-0.175.0-blocking-choices.txt")
            .lines()
            .map(str::to_owned)
            .collect(),
    };
    assert!(!control.supports_input(&notes));
    assert!(control.supports_input(&Input::pick_for_test(0, true)));
    control.blocking_notes = true;
    assert!(control.supports_input(&notes));
    let nav = Input::NavigateBlockingQuestion {
        next: true,
        seen: vec![],
    };
    assert!(!control.supports_input(&nav));
    control.blocking_pages = true;
    assert!(control.supports_input(&nav));
    control.blocking_pages = false;
    control.blocking_notes = false;
    assert!(!control.affects_binding(&Action::ScrollHistory {
        destination: target().public(),
        x: 0,
        y: 1,
        lines: 1,
    }));
    assert!(control
        .bound
        .as_ref()
        .is_some_and(|bound| bound.token == token && bound.confirmed));
    fixture.hold();
    let mut cancel = fixture.session.cancel.subscribe();
    let worker = tokio::spawn(async move {
        control
            .action(
                Action::Input {
                    receipt: token,
                    source,
                    operation: 1,
                    input: Input::RequestStop,
                },
                &call_lease,
                &mut cancel,
                &mut None,
            )
            .await
    });
    fixture.opened().await;
    original.lock().unwrap();
    fixture.release().await;
    assert!(tokio::time::timeout(Duration::from_secs(10), worker)
        .await
        .unwrap()
        .unwrap()
        .is_err());
    fixture.closed().await;
    assert_eq!(
        fixture.private_execs(),
        0,
        "revoked binding dispatched a new private RPC"
    );
}

#[tokio::test]
async fn incomplete_startup_observes_original_cancellation_and_closes_without_claim() {
    use crate::ssh::test_support::assert_pending;
    let access = crate::ssh::test_support::unlocked_access();
    let lease = crate::ssh::test_support::ready_lease(&access);
    let fixture = ssh::guard_admission_fixture(lease.clone()).await;
    fixture.quiet();
    let mut channel = fixture.channel(&lease).await;
    channel.exec(true, "owned partial startup").await.unwrap();
    let partial = &private_frame()[..PREFIX.len() + 9];
    channel.data(partial).await.unwrap();
    let mut acquisition = Box::pin(acquire(
        &fixture.session,
        &lease,
        "original",
        &mut channel,
        Vec::new(),
        HandshakeOutput::Terminal,
    ));
    assert_pending(acquisition.as_mut()).await;
    access.lock().unwrap();
    assert!(acquisition.await.is_err());
    drop(channel);
    fixture.closed().await;
    assert_eq!(fixture.private_execs(), 0);
}

#[tokio::test]
async fn startup_deadline_and_eof_never_fall_back_or_claim() {
    let access = crate::ssh::test_support::unlocked_access();
    let lease = crate::ssh::test_support::ready_lease(&access);
    for close in [false, true] {
        let fixture = ssh::guard_admission_fixture(lease.clone()).await;
        fixture.quiet();
        let mut channel = fixture.channel(&lease).await;
        channel.exec(true, "owned missing startup").await.unwrap();
        if close {
            channel.close().await.unwrap();
        }
        let started = tokio::time::Instant::now();
        assert!(acquire(
            &fixture.session,
            &lease,
            "original",
            &mut channel,
            Vec::new(),
            HandshakeOutput::Terminal,
        )
        .await
        .is_err());
        assert!(started.elapsed() < DEADLINE + Duration::from_secs(1));
        drop(channel);
        fixture.closed().await;
        assert_eq!(fixture.private_execs(), 0);
    }
}

#[tokio::test]
async fn a_held_ready_response_at_the_absolute_deadline_is_uncertain_without_repoll() {
    let (sender, response) = oneshot::channel();
    assert!(sender.send(WireResult::Ok {}).is_ok());
    let deadline = tokio::time::Instant::now() + Duration::from_millis(10);
    // Hold the already-ready result until the actual deadline, reproducing the
    // timeout_at ready-inner-first boundary without a network/cause claim.
    tokio::time::sleep_until(deadline).await;
    let polls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let observed = polls.clone();
    let result = response_before(deadline, async move {
        observed.fetch_add(1, Ordering::SeqCst);
        response.await.map_err(|_| Fault::Unavailable)
    })
    .await;
    assert!(matches!(result, Err(Fault::Uncertain)));
    assert_eq!(polls.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn view_retirement_keeps_input_reserved_after_actor_reply_until_view_finishes() {
    for body in [
        json!({"kind":"retire_for_view"}),
        json!({"kind":"retireForView"}),
    ] {
        assert!(serde_json::from_value::<Action>(body).is_err());
    }
    let (binding, mut queue, lease) = queued_binding();
    let (cancel, mut cancellation) = watch::channel(false);
    let permit = binding.reserve(EXCLUSIVE).unwrap();
    let owner = permit.clone();
    let caller = binding.clone();
    let original = lease.clone();
    let retirement = tokio::spawn(async move {
        caller
            .call_reserved(&original, &mut cancellation, Action::RetireForView, owner)
            .await
    });
    let work = queue.recv().await.unwrap();
    assert!(matches!(work.action, Action::RetireForView));
    work.reply
        .send(Ok(Reply::Released))
        .unwrap_or_else(|_| panic!("owned waiter disappeared"));
    drop(work._permit);
    retirement.await.unwrap().unwrap();
    assert_eq!(
        binding
            .call(&lease, &mut cancel.subscribe(), Action::Status)
            .await
            .err()
            .unwrap()
            .kind(),
        "herdr_chat_busy"
    );
    drop(permit);
    assert_eq!(binding.busy.load(Ordering::SeqCst), FREE);
}

#[tokio::test]
async fn a_view_change_waits_for_the_turn_in_flight_instead_of_being_refused() {
    let (binding, _queue, _lease) = queued_binding();
    let turn = binding.reserve(EXCLUSIVE).unwrap();
    // An input call is refused while the turn runs, a view change waits for it to end.
    assert!(binding.reserve(EXCLUSIVE).is_err());
    let waiting = {
        let binding = binding.clone();
        tokio::spawn(async move {
            binding
                .reserve_waiting(EXCLUSIVE, Duration::from_secs(30), |_| true)
                .await
                .map(|_| ())
        })
    };
    tokio::task::yield_now().await;
    assert!(!waiting.is_finished());
    drop(turn);
    waiting.await.unwrap().unwrap();
    // A turn that never ends still ends the wait with the busy refusal.
    let _held = binding.reserve(EXCLUSIVE).unwrap();
    assert_eq!(
        binding
            .reserve_waiting(EXCLUSIVE, Duration::from_millis(20), |_| true)
            .await
            .err()
            .unwrap()
            .kind(),
        "herdr_chat_busy"
    );
}

#[tokio::test]
async fn a_release_waits_for_the_turn_in_flight_so_the_binding_is_not_left_held() {
    let (binding, mut queue, lease) = queued_binding();
    let (_stop, mut cancel) = watch::channel(false);
    let writer = binding.reserve(EXCLUSIVE).unwrap();
    let release = binding.call(
        &lease,
        &mut cancel,
        Action::Release {
            receipt: "22345678-1234-4234-8234-123456789abc".into(),
        },
    );
    tokio::pin!(release);
    tokio::select! { biased;
        _ = &mut release => panic!("expected to wait for the turn in flight"),
        _ = std::future::ready(()) => {},
    }
    drop(writer);
    let (result, ()) = tokio::join!(release, async {
        let work = queue.recv().await.unwrap();
        assert!(matches!(work.action, Action::Release { .. }));
        work.reply
            .send(Ok(Reply::Released))
            .unwrap_or_else(|_| panic!("release waiter disappeared"));
    });
    assert!(result.is_ok());
}

fn first_prompt_chunk() -> Action {
    Action::Input {
        receipt: "22345678-1234-4234-8234-123456789abc".into(),
        source: source("owned"),
        operation: 1,
        input: Input::StagePrompt {
            text: "owned native draft".into(),
            start: true,
            last: true,
        },
    }
}

#[tokio::test]
async fn a_staged_prompt_waits_before_dispatch_when_fresh_observation_owns_the_turn() {
    wait_behind_fresh_observation(first_prompt_chunk(), EXCLUSIVE).await;
}

fn observe_rejected_codex_prompt() -> Action {
    serde_json::from_value(json!({
        "kind":"observe_rejected_codex", "receipt":"22345678-1234-4234-8234-123456789abc",
        "source":{"agent":"codex","path":"/owned/codex.jsonl","view":"conversation","inlineImages":false},
        "provided":70000
    }))
    .unwrap()
}

#[tokio::test]
async fn rejected_editor_observation_waits_for_the_fresh_poll_without_waiting_for_writes() {
    let (binding, mut queue, lease) = queued_binding();
    let (_open, mut cancel) = watch::channel(false);
    let writer = binding.reserve(EXCLUSIVE).unwrap();
    let error = binding
        .call(&lease, &mut cancel, observe_rejected_codex_prompt())
        .await
        .err()
        .unwrap();
    assert_eq!(error.kind(), "herdr_chat_busy");
    assert!(matches!(
        queue.try_recv(),
        Err(mpsc::error::TryRecvError::Empty)
    ));
    drop(writer);
    wait_behind_fresh_observation(observe_rejected_codex_prompt(), OBSERVING_FRESH).await;
}

#[tokio::test]
async fn a_reported_conversation_binds_after_a_passive_observation_instead_of_being_refused() {
    let source: Source = serde_json::from_value(json!({
        "agent":"codex", "path":"00000000-0000-4000-8000-000000000001",
        "view":"conversation", "inlineImages":false
    }))
    .unwrap();
    for action in [
        Action::PromptStreamCapability,
        Action::Prepare {
            source: source.clone(),
        },
        Action::Confirm {
            candidate: "22345678-1234-4234-8234-123456789abc".into(),
            source,
        },
        Action::Capabilities,
    ] {
        wait_behind_fresh_observation(action, EXCLUSIVE).await;
    }
}

#[tokio::test]
async fn a_send_waits_behind_a_passive_observation_instead_of_being_refused() {
    let send = Action::Input {
        receipt: "22345678-1234-4234-8234-123456789abc".into(),
        source: source("owned"),
        operation: 1,
        input: Input::Send {
            text: "owned".into(),
        },
    };
    wait_behind_fresh_observation(send, EXCLUSIVE).await;
}

async fn wait_behind_fresh_observation(action: Action, permit_kind: u8) {
    let (binding, mut queue, lease) = queued_binding();
    let (stop, mut cancel) = watch::channel(false);
    let worker = binding.clone();
    let original = lease.clone();
    let mut observer_cancel = stop.subscribe();
    let observation = tokio::spawn(async move {
        worker
            .call(&original, &mut observer_cancel, Action::Observe {})
            .await
    });
    let read = queue.recv().await.unwrap();
    assert!(matches!(read.action, Action::Observe {}));
    let waiting = binding.call(&lease, &mut cancel, action);
    tokio::pin!(waiting);
    tokio::select! { biased;
        result = &mut waiting => panic!("foreground refused before the observation completed: {:?}", result.err().map(|error|error.kind().to_string())),
        _ = std::future::ready(()) => {},
    }
    assert!(matches!(
        queue.try_recv(),
        Err(mpsc::error::TryRecvError::Empty)
    ));
    read.reply
        .send(Ok(Reply::Released))
        .unwrap_or_else(|_| panic!("observation waiter disappeared"));
    drop(read._permit);
    assert!(observation.await.unwrap().is_ok());

    let (result, ()) = tokio::join!(waiting, async {
        let work = queue.recv().await.unwrap();
        match work.action {
            Action::Input {
                operation: 1,
                input: Input::StagePrompt { .. } | Input::Send { .. },
                ..
            }
            | Action::PromptStreamCapability
            | Action::Prepare { .. }
            | Action::Confirm { .. }
            | Action::Capabilities => {
                assert_eq!(permit_kind, EXCLUSIVE);
            }
            Action::ObserveRejectedCodex {
                provided: 70_000, ..
            } => {
                assert_eq!(permit_kind, OBSERVING_FRESH);
            }
            _ => panic!("unexpected queued operation"),
        }
        assert_eq!(binding.busy.load(Ordering::SeqCst), permit_kind);
        // A Busy delivered after dispatch is still returned to the caller.
        work.reply
            .send(Err(Fault::Busy.error()))
            .unwrap_or_else(|_| panic!("guarded waiter disappeared"));
    });
    assert_eq!(result.err().unwrap().kind(), "herdr_chat_busy");
    assert!(matches!(
        queue.try_recv(),
        Err(mpsc::error::TryRecvError::Empty)
    ));
}

#[tokio::test]
async fn staged_prompt_does_not_wait_for_writers_or_dispatch_after_cancellation() {
    let (binding, mut queue, lease) = queued_binding();
    let (stop, mut cancel) = watch::channel(false);
    let writer = binding.reserve(EXCLUSIVE).unwrap();
    let error = binding
        .call(&lease, &mut cancel, first_prompt_chunk())
        .await
        .err()
        .unwrap();
    assert_eq!(error.kind(), "herdr_chat_busy");
    drop(writer);

    let observation = binding.reserve(OBSERVING_FRESH).unwrap();
    let stage = binding.call(&lease, &mut cancel, first_prompt_chunk());
    tokio::pin!(stage);
    tokio::select! { biased;
        _ = &mut stage => panic!("expected to wait for the owned observation"),
        _ = std::future::ready(()) => {},
    }
    stop.send(true).unwrap();
    drop(observation);
    assert_eq!(stage.await.err().unwrap().kind(), "herdr_chat_unavailable");
    assert!(matches!(
        queue.try_recv(),
        Err(mpsc::error::TryRecvError::Empty)
    ));
}

fn queued_binding() -> (Binding, mpsc::Receiver<Work>, AccessLease) {
    let (requests, queue) = mpsc::channel(1);
    let binding = Binding {
        requests,
        busy: Arc::default(),
        released: Arc::default(),
    };
    let lease = crate::app_lock::AccessState::disabled()
        .lease(None)
        .unwrap();
    (binding, queue, lease)
}

#[test]
fn the_herdr_guard_takes_dialog_answers_with_a_closed_key_set_and_nothing_else() {
    let block = json!(["Select model", "1. One", "2. Two", "Enter to select"]);
    let input = |view, input| {
        json!({"kind":"input","receipt":"22345678-1234-4234-8234-123456789abc",
            "source":{"agent":"claude","path":"/owned","view":view,"inlineImages":false},"operation":1,"input":input})
    };
    let valid = |view, answer| {
        serde_json::from_value::<Action>(input(view, answer))
            .unwrap()
            .validate()
            .is_ok()
    };
    for answer in [
        json!({"kind":"select","option":2,"of":2}),
        json!({"kind":"submit","of":2}),
        json!({"kind":"pick","rows":1,"enter":true,"seen":block}),
        json!({"kind":"pick","rows":-2,"enter":false,"seen":block}),
        json!({"kind":"dismiss","seen":block}),
        json!({"kind":"request_stop"}),
    ] {
        assert!(valid("records", answer.clone()), "{answer}");
    }
    // A transcript-less dialog can pick or dismiss only; the exact program/target and trust block are rechecked on the managed host.
    let dialog = json!({"kind":"input","receipt":"22345678-1234-4234-8234-123456789abc",
        "source":{"agent":"claude","path":"","view":"dialog","inlineImages":false},"operation":1,
        "input":{"kind":"dismiss","seen":block}});
    let action: Action = serde_json::from_value(dialog.clone()).unwrap();
    assert!(action.validate().is_ok());
    for answer in [
        json!({"kind":"send","text":"no prompt"}),
        json!({"kind":"request_stop"}),
        json!({"kind":"select","option":1,"of":2}),
        json!({"kind":"pick","rows":1,"enter":false,"space":true,"seen":block}),
    ] {
        let mut denied = dialog.clone();
        denied["input"] = answer;
        assert!(matches!(
            serde_json::from_value::<Action>(denied).unwrap().validate(),
            Err(Fault::Invalid)
        ));
    }
    for answer in [
        json!({"kind":"select","option":3,"of":2}),
        json!({"kind":"select","option":1,"of":10}),
        json!({"kind":"submit","of":9}),
        json!({"kind":"pick","rows":0,"enter":false,"seen":block}),
        json!({"kind":"pick","rows":31,"enter":true,"seen":block}),
        json!({"kind":"pick","rows":1,"enter":true,"seen":["Select model","1. One"]}),
        json!({"kind":"pick","rows":1,"enter":true,"across":true,"seen":block}),
        json!({"kind":"dismiss","seen":[]}),
        json!({"kind":"back","seen":block}),
        json!({"kind":"next","seen":block}),
        json!({"kind":"cycle_mode"}),
        json!({"kind":"clear_input","lines":1}),
        json!({"kind":"type","text":"free text"}),
    ] {
        let action = serde_json::from_value::<Action>(input("records", answer.clone()));
        assert!(
            action.map_or(true, |action| matches!(
                action.validate(),
                Err(Fault::Invalid)
            )),
            "{answer}"
        );
    }
}

#[test]
fn a_long_prompt_is_a_tmux_paste_and_a_herdr_pane_refuses_it() {
    let long = Input::SendLong {
        text: "x".repeat(5000),
    };
    assert!(long.validate().is_ok());
    assert!(guarded_input(&long, &source("records")).is_err());
    assert!(guarded_input(&Input::Send { text: "ok".into() }, &source("records")).is_ok());
    let action: Action = serde_json::from_value(json!({"kind":"input","receipt":"22345678-1234-4234-8234-123456789abc",
        "source":{"agent":"claude","path":"/records/a.jsonl","view":"conversation","inlineImages":false},"operation":1,
        "input":{"kind":"send_long","text":"y".repeat(5000)}}))
    .unwrap();
    assert!(action.validate().is_err());
}

#[test]
fn the_managed_guard_admits_a_draft_insert_up_to_the_send_limit_only() {
    let insert = |len| Input::Insert {
        text: "x".repeat(len),
    };
    assert!(guarded_input(&insert(1), &source("records")).is_ok());
    assert!(guarded_input(&insert(4096), &source("records")).is_ok());
    assert!(guarded_input(&insert(4097), &source("records")).is_err());
    assert!(guarded_input(
        &Input::Insert {
            text: "a\rb".into()
        },
        &source("records")
    )
    .is_err());
}

/// A display that yields its chunks one read at a time, as a PTY does.
struct Chunks(std::collections::VecDeque<Vec<u8>>);
impl io::Read for Chunks {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        let Some(mut chunk) = self.0.pop_front() else {
            return Ok(0);
        };
        if chunk.len() > out.len() {
            self.0.push_front(chunk.split_off(out.len()));
        }
        out[..chunk.len()].copy_from_slice(&chunk);
        Ok(chunk.len())
    }
}
fn chunked(bytes: &[u8], size: usize) -> Chunks {
    Chunks(bytes.chunks(size).map(<[u8]>::to_vec).collect())
}
fn displayed(reader: &mut impl io::Read) -> io::Result<Vec<u8>> {
    let (mut shown, mut buffer) = (Vec::new(), [0u8; 64]);
    loop {
        match reader.read(&mut buffer)? {
            0 => return Ok(shown),
            count => shown.extend_from_slice(&buffer[..count]),
        }
    }
}

#[test]
fn a_local_display_never_shows_its_private_first_frame() {
    let mut stream = private_frame();
    stream.extend_from_slice(b"public rendered terminal bytes");
    // The frame may arrive in any split, including one that ends exactly where it ends.
    for size in [1, 3, 7, private_frame().len(), stream.len()] {
        let (ticket, delivered) = oneshot::channel();
        let mut reader = StartupReader::new(chunked(&stream, size), ticket);
        assert_eq!(
            displayed(&mut reader).unwrap(),
            b"public rendered terminal bytes",
            "split {size}"
        );
        let ticket = delivered.blocking_recv().unwrap();
        assert!(ticket.boot.0 == "ab".repeat(32) && ticket.ticket.0 == "cd".repeat(32));
    }
}

#[test]
fn a_local_display_that_does_not_open_with_the_frame_is_refused() {
    let mut late = b"untrusted output before the frame".to_vec();
    late.extend_from_slice(&private_frame());
    let mut oversized = PREFIX.to_vec();
    oversized.extend_from_slice(format!("{:08x}:", FRAME_BODY + 1).as_bytes());
    for stream in [late, oversized] {
        let (ticket, mut delivered) = oneshot::channel();
        let mut reader = StartupReader::new(chunked(&stream, 5), ticket);
        let error = displayed(&mut reader).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::InvalidData);
        assert!(delivered.try_recv().is_err());
    }
}

#[test]
fn a_local_display_that_ends_before_its_frame_supplies_no_ticket() {
    let (ticket, mut delivered) = oneshot::channel();
    let partial = &private_frame()[..private_frame().len() - 1];
    let mut reader = StartupReader::new(chunked(partial, 4), ticket);
    assert!(displayed(&mut reader).unwrap().is_empty());
    drop(reader);
    assert!(matches!(
        delivered.try_recv(),
        Err(oneshot::error::TryRecvError::Closed)
    ));
}

#[cfg(unix)]
mod local_exchange {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    const READY_PROBE: &str = "--lazysh-fixture-ready";

    /// A `herdr` on the PATH of the exchange that runs `script` and records where `$LOG` points.
    struct FakeHerdr {
        directory: tempfile::TempDir,
    }
    impl FakeHerdr {
        fn new(script: &str) -> Self {
            let directory = tempfile::tempdir().unwrap();
            std::fs::create_dir(directory.path().join("bin")).unwrap();
            let herdr = directory.path().join("bin/herdr");
            std::fs::write(
                &herdr,
                format!("#!/bin/sh\n[ \"$1\" = {READY_PROBE} ] && exit 0\n{script}\n"),
            )
            .unwrap();
            std::fs::set_permissions(&herdr, std::fs::Permissions::from_mode(0o755)).unwrap();
            Self { directory }
        }
        fn at(&self, name: &str) -> std::path::PathBuf {
            self.directory.path().join(name)
        }
        fn local(&self) -> Local {
            // A concurrent fork can retain the script's write descriptor until exec.
            let executable = self.at("bin/herdr");
            let deadline = std::time::Instant::now() + Duration::from_secs(1);
            loop {
                match std::process::Command::new(&executable)
                    .arg(READY_PROBE)
                    .status()
                {
                    Ok(status) => {
                        assert!(status.success(), "fake Herdr readiness probe failed");
                        break;
                    }
                    Err(error)
                        if error.kind() == io::ErrorKind::ExecutableFileBusy
                            && std::time::Instant::now() < deadline =>
                    {
                        std::thread::sleep(Duration::from_millis(10));
                    }
                    Err(error) => panic!("fake Herdr readiness probe: {error}"),
                }
            }
            Local {
                env: vec![
                    (
                        "PATH".into(),
                        format!("{}:/usr/bin:/bin", self.at("bin").display()),
                    ),
                    ("LOG".into(), self.directory.path().display().to_string()),
                ],
            }
        }
        async fn call(&self, name: &str) -> WireOutcome<WireResult> {
            let lease = crate::app_lock::AccessState::disabled()
                .lease(None)
                .unwrap();
            let (_open, mut cancel) = watch::channel(false);
            rpc(
                &Route::Local(self.local()),
                name,
                &lease,
                &mut cancel,
                "lazysh.guard.release",
                &json!({"receipt":"r"}),
                &mut None,
            )
            .await
        }
    }

    #[tokio::test]
    async fn the_request_reaches_herdr_on_stdin_and_the_name_stays_one_argument() {
        let herdr = FakeHerdr::new(
            r#"printf '%s\n' "$@" > "$LOG/argv"; cat > "$LOG/stdin"; printf '{"id":"guard","result":{"type":"ok"}}'"#,
        );
        assert!(matches!(
            herdr.call("own'ed $(touch NO) `x`").await,
            Ok(WireResult::Ok {})
        ));
        assert_eq!(
            std::fs::read_to_string(herdr.at("argv")).unwrap(),
            "--session\nown'ed $(touch NO) `x`\napi\nguarded\n"
        );
        let request: serde_json::Value =
            serde_json::from_slice(&std::fs::read(herdr.at("stdin")).unwrap()).unwrap();
        assert_eq!(
            request,
            json!({"id":"guard","method":"lazysh.guard.release","params":{"receipt":"r"}})
        );
        assert!(!herdr.at("NO").exists());
    }

    /// A real guard worker over `herdr`; it closes when the returned sender is dropped.
    fn owned_guard(herdr: &FakeHerdr) -> (watch::Sender<bool>, watch::Receiver<bool>, Binding) {
        let secret = Secret::try_from("ab".repeat(32)).unwrap();
        let (open, cancel) = watch::channel(false);
        let guard = start(
            Startup {
                boot: secret.clone(),
                ownership: secret,
                name: "owned".into(),
            },
            Route::Local(herdr.local()),
            open.subscribe(),
        );
        (open, cancel, guard)
    }

    /// A started guard whose stand-in host records each request and answers it from `cases`.
    fn probing_guard(
        cases: &str,
    ) -> (
        FakeHerdr,
        Binding,
        watch::Sender<bool>,
        watch::Receiver<bool>,
    ) {
        let herdr = FakeHerdr::new(&format!(
            "body=$(cat)\nprintf '%s\\n' \"$body\" >> \"$LOG/calls\"\ncase \"$body\" in\n{cases}\nesac"
        ));
        let (open, cancel, guard) = owned_guard(&herdr);
        (herdr, guard, open, cancel)
    }

    /// A guard that has the capability answers it; an older one refuses the unknown method.
    fn capability_reply(supported: bool, kind: &str) -> String {
        if supported {
            format!(r#"printf '{{"id":"guard","result":{{"type":"{kind}","supported":true}}}}'"#)
        } else {
            r#"printf '{"id":"guard","error":{"code":"invalid_request","message":"invalid_request"}}' >&2; exit 1"#
                .into()
        }
    }

    fn recorded_calls(herdr: &FakeHerdr) -> Vec<serde_json::Value> {
        std::fs::read_to_string(herdr.at("calls"))
            .unwrap()
            .lines()
            .map(|request| serde_json::from_str(request).unwrap())
            .collect()
    }

    /// Reads who holds the input turn at the instant the guard's worker publishes its reply.
    struct AtReply(Arc<AtomicU8>, AtomicU8);
    impl std::task::Wake for AtReply {
        fn wake(self: Arc<Self>) {
            self.1
                .store(self.0.load(Ordering::SeqCst), Ordering::SeqCst);
        }
    }

    #[tokio::test]
    async fn the_turn_is_free_by_the_time_its_reply_arrives() {
        let lease = crate::app_lock::AccessState::disabled()
            .lease(None)
            .unwrap();
        let herdr = FakeHerdr::new("exit 1");
        let (_open, mut cancel, guard) = owned_guard(&herdr);
        const UNSEEN: u8 = u8::MAX;
        let at = Arc::new(AtReply(guard.busy.clone(), AtomicU8::new(UNSEEN)));
        let waker = std::task::Waker::from(at.clone());
        let mut call = std::pin::pin!(guard.call(&lease, &mut cancel, Action::Status));
        assert!(std::future::Future::poll(
            call.as_mut(),
            &mut std::task::Context::from_waker(&waker)
        )
        .is_pending());
        while at.1.load(Ordering::SeqCst) == UNSEEN {
            std::thread::sleep(Duration::from_millis(1));
        }
        assert_eq!(at.1.load(Ordering::SeqCst), FREE);
    }

    #[tokio::test]
    async fn managed_codex_recovery_probe_preserves_streaming_on_legacy_guards() {
        let lease = crate::app_lock::AccessState::disabled()
            .lease(None)
            .unwrap();
        for supported in [false, true] {
            let probe_reply =
                capability_reply(supported, "guard_rejected_codex_recovery_capability");
            let (herdr, guard, _open, mut cancel) = probing_guard(&format!(
                r#"    *lazysh.guard.rejected_codex_recovery_capability*) {probe_reply} ;;
    *lazysh.guard.prompt_stream_capability*) printf '{{"id":"guard","result":{{"type":"guard_prompt_stream_capability","supported":true}}}}' ;;
    *) exit 1 ;;"#
            ));
            let reply = guard
                .call(&lease, &mut cancel, Action::PromptStreamCapability)
                .await
                .unwrap();
            assert!(matches!(reply, Reply::PromptStreamCapability {
                supported: true, discard_rejected_codex: actual
            } if actual == supported));
            let calls = recorded_calls(&herdr);
            let methods: Vec<_> = calls.iter().map(|request| &request["method"]).collect();
            if supported {
                assert_eq!(methods, ["lazysh.guard.rejected_codex_recovery_capability"]);
            } else {
                assert_eq!(
                    methods,
                    [
                        "lazysh.guard.rejected_codex_recovery_capability",
                        "lazysh.guard.prompt_stream_capability"
                    ]
                );
            }
        }
    }

    #[tokio::test]
    async fn a_fresh_preparation_asks_for_the_first_prompt_record_only_where_the_guard_has_one() {
        let lease = crate::app_lock::AccessState::disabled()
            .lease(None)
            .unwrap();
        for supported in [false, true] {
            let probe_reply = capability_reply(supported, "guard_first_prompt_capability");
            let (herdr, guard, _open, mut cancel) = probing_guard(&format!(
                r#"    *lazysh.guard.rejected_codex_recovery_capability*) printf '{{"id":"guard","result":{{"type":"guard_rejected_codex_recovery_capability","supported":true}}}}' ;;
    *lazysh.guard.first_prompt_capability*) {probe_reply} ;;
    *) printf '{{"id":"guard","error":{{"code":"guard_first_prompt_spent","message":"guard_first_prompt_spent"}}}}' >&2; exit 1 ;;"#
            ));
            guard
                .call(&lease, &mut cancel, Action::PromptStreamCapability)
                .await
                .unwrap();
            let source = serde_json::from_value(fresh_source("claude", json!({}))).unwrap();
            let refused = guard
                .call(&lease, &mut cancel, Action::Prepare { source })
                .await
                .map(|_| ())
                .unwrap_err();
            assert_eq!(refused.kind, "herdr_chat_first_prompt_spent");
            let prepare = recorded_calls(&herdr).pop().unwrap();
            assert_eq!(prepare["method"], "lazysh.guard.prepare");
            assert_eq!(
                prepare["params"].get("first_prompt"),
                supported.then_some(&json!(true))
            );
        }
    }

    #[tokio::test]
    async fn a_fresh_codex_first_prompt_keeps_its_binding_spent_until_the_rejected_editor_is_cleared(
    ) {
        let lease = crate::app_lock::AccessState::disabled()
            .lease(None)
            .unwrap();
        let digest = format!("{:x}", Sha256::digest(b"first"));
        let herdr = FakeHerdr::new(&format!(
            r#"body=$(cat)
printf '%s\n' "$body" >> "$LOG/calls"
case "$body" in
    *commit_prompt*) printf '{{"id":"guard","result":{{"type":"guard_prompt_committed","prompt_sha256":"{digest}"}}}}' ;;
    *'"phase":"start"'*) printf '{{"id":"guard","result":{{"type":"guard_rejected_codex_recovery","progress":"pending"}}}}' ;;
    *'"phase":"clear"'*) printf '{{"id":"guard","result":{{"type":"guard_rejected_codex_recovery","progress":"ended"}}}}' ;;
    *'"phase":"verify"'*) printf '{{"id":"guard","result":{{"type":"guard_rejected_codex_recovery","progress":"cleared"}}}}' ;;
    *lazysh.guard.release*) printf '{{"id":"guard","result":{{"type":"ok"}}}}' ;;
    *) exit 1 ;;
esac"#
        ));
        let source: Source = serde_json::from_value(fresh_source("codex", json!({}))).unwrap();
        let editor = || Input::DiscardRejectedCodex {
            seen: vec![
                "refusal".into(),
                "› [Pasted Content 1100000 chars]".into(),
                "  gpt-5.4 · /owned".into(),
            ],
            provided: 1_100_000,
            x: 2,
            y: 1,
            width: 73,
        };
        let (_open, mut cancel) = watch::channel(false);
        for recoverable in [false, true] {
            let mut control = fixture_codex_recovery(source.clone(), herdr.local(), 5);
            control.discard_rejected_codex = recoverable;
            let bound = control.bound.as_mut().unwrap();
            bound.prompt = Some(PromptTransfer {
                digest: Sha256::new().chain_update(b"first"),
                sealed: Some(digest.clone()),
            });
            let token = bound.token.clone();
            let input = |operation, input| Action::Input {
                receipt: token.clone(),
                source: source.clone(),
                operation,
                input,
            };
            // Before the first commit, nothing of the launch is recoverable.
            assert!(!control.supports_input(&editor()));
            let commit = input(
                5,
                Input::CommitPrompt {
                    seen: vec!["top".into(), "editor".into(), "footer".into()],
                },
            );
            let committed = control.action(commit, &lease, &mut cancel, &mut None).await;
            assert!(
                matches!(&committed, Ok(Reply::Delivered { prompt_sha256: Some(sent), .. }) if *sent == digest),
                "{:?}",
                committed.as_ref().err()
            );
            if !recoverable {
                assert!(
                    control.bound.is_none(),
                    "a guard without recovery releases the spent launch"
                );
                continue;
            }
            let bound = control.bound.as_ref().unwrap();
            assert!(bound.fresh_spent && bound.token == token);
            let stage = Input::StagePrompt {
                text: "second".into(),
                start: true,
                last: true,
            };
            assert!(!control.supports_input(&stage));
            assert!(!control.supports_input(&Input::pick_for_test(0, true)));
            assert!(matches!(
                control
                    .action(input(6, stage), &lease, &mut cancel, &mut None)
                    .await,
                Err(Fault::Invalid)
            ));
            assert!(control.supports_input(&editor()));
            let before = std::fs::read_to_string(herdr.at("calls"))
                .unwrap()
                .lines()
                .count();
            assert!(matches!(
                control
                    .action(input(6, editor()), &lease, &mut cancel, &mut None)
                    .await,
                Ok(Reply::Delivered {
                    prompt_sha256: None,
                    ..
                })
            ));
            assert!(
                control.bound.is_none(),
                "the cleared first-prompt binding is released"
            );
            let calls = std::fs::read_to_string(herdr.at("calls")).unwrap();
            let phases: Vec<_> = calls
                .lines()
                .skip(before)
                .map(|line| {
                    let call: serde_json::Value = serde_json::from_str(line).unwrap();
                    call["params"]["input"]["phase"]
                        .as_str()
                        .map(str::to_owned)
                        .unwrap_or_else(|| call["method"].as_str().unwrap().to_owned())
                })
                .collect();
            assert_eq!(phases, ["start", "clear", "verify", "lazysh.guard.release"]);
        }
    }

    #[tokio::test]
    async fn managed_codex_observation_keeps_the_guard_and_rejects_mismatched_editor() {
        let herdr = FakeHerdr::new(
            r#"body=$(cat)
printf '%s\n' "$body" >> "$LOG/calls"
case "$body" in
    *'"provided":123'*) printf '{"id":"guard","error":{"code":"invalid_request","message":"invalid_request"}}' >&2; exit 1 ;;
    *lazysh.guard.observe_rejected_codex*) printf '{"id":"guard","result":{"type":"guard_rejected_codex_observed","editor":{"seen":["refusal","› [Pasted Content 1100000 chars]","  gpt-5.4 · /owned"],"provided":1100000,"x":2,"y":1,"width":73}}}' ;;
    *) exit 1 ;;
esac"#,
        );
        let source: Source = serde_json::from_value(json!({
            "agent":"codex","path":"/owned/codex.jsonl","view":"conversation","inlineImages":false
        }))
        .unwrap();
        let mut control = fixture_codex_recovery(source.clone(), herdr.local(), 4);
        let bound = control.bound.as_ref().unwrap();
        let token = bound.token.clone();
        let lease = bound.owner.clone();
        let (_open, mut cancel) = watch::channel(false);
        let observe = |receipt: String, provided| Action::ObserveRejectedCodex {
            receipt,
            source: source.clone(),
            provided,
        };
        assert!(matches!(
            control
                .action(
                    observe(uuid::Uuid::new_v4().to_string(), 1_100_000),
                    &lease,
                    &mut cancel,
                    &mut None
                )
                .await,
            Err(Fault::Stale)
        ));
        assert!(!herdr.at("calls").exists());

        for (provided, valid) in [(1_100_000, true), (1_099_999, false), (123, false)] {
            let action = observe(token.clone(), provided);
            assert!(action.validate().is_ok());
            let reply = control
                .action(action, &lease, &mut cancel, &mut None)
                .await
                .unwrap();
            assert!(
                matches!(reply, Reply::RejectedCodexObserved { editor } if editor.is_some() == valid)
            );
        }
        assert_eq!(control.bound.as_ref().unwrap().next, 4);
        let calls = std::fs::read_to_string(herdr.at("calls")).unwrap();
        assert_eq!(calls.lines().count(), 3);
        for line in calls.lines() {
            let data: serde_json::Value = serde_json::from_str(line).unwrap();
            assert_eq!(data["method"], "lazysh.guard.observe_rejected_codex");
            assert_eq!(data["params"]["source"], source_hash(&source).unwrap());
            assert!(
                data["params"].get("operation").is_none() && data["params"].get("input").is_none()
            );
        }
    }

    #[tokio::test]
    async fn a_refusal_on_stderr_with_exit_one_keeps_its_meaning() {
        for (code, expected) in [
            ("guard_stale", Fault::Stale),
            ("guard_busy", Fault::Busy),
            ("guard_uncertain", Fault::Uncertain),
            ("anything_else", Fault::Protocol),
        ] {
            let herdr = FakeHerdr::new(&format!(
                r#"cat > /dev/null; printf '{{"id":"guard","error":{{"code":"{code}","message":"{code}"}}}}' >&2; exit 1"#
            ));
            assert_eq!(herdr.call("n").await.err(), Some(expected), "{code}");
        }
        // Output on the wrong stream, or with the wrong status, is not a reply.
        let herdr = FakeHerdr::new(
            r#"cat > /dev/null; printf '{"id":"guard","result":{"type":"ok"}}'; exit 3"#,
        );
        assert_eq!(herdr.call("n").await.err(), Some(Fault::Protocol));
    }

    #[tokio::test]
    async fn a_reply_over_the_budget_is_a_protocol_fault() {
        // The request is drained first: a child that exits before reading it breaks the pipe under load.
        let herdr = FakeHerdr::new("cat > /dev/null; head -c 40000 /dev/zero | tr '\\0' x");
        assert_eq!(herdr.call("n").await.err(), Some(Fault::Protocol));
    }

    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn a_busy_stand_in_still_allows_the_oversized_reply_test() {
        let _ = crate::host::login_path().await;
        let herdr = FakeHerdr::new("cat > /dev/null; head -c 40000 /dev/zero");
        let program = herdr.at("bin/herdr");
        let writer = std::fs::OpenOptions::new()
            .write(true)
            .open(&program)
            .unwrap();
        let before = std::process::Command::new(&program).status().unwrap_err();
        assert_eq!(before.kind(), io::ErrorKind::ExecutableFileBusy);
        let release = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(250));
            drop(writer);
        });
        let result = herdr.call("n").await;
        release.join().unwrap();
        assert_eq!(result.err(), Some(Fault::Protocol));
    }

    #[tokio::test]
    async fn an_exchange_past_its_deadline_is_uncertain_and_its_process_ends() {
        let herdr = FakeHerdr::new(r#"echo $$ > "$LOG/pid"; exec sleep 30"#);
        let started = tokio::time::Instant::now();
        assert_eq!(herdr.call("n").await.err(), Some(Fault::Uncertain));
        assert!(started.elapsed() < DEADLINE + Duration::from_secs(2));
        let pid = std::fs::read_to_string(herdr.at("pid")).unwrap();
        // A killed child may linger as a zombie until it is reaped; it must not run.
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                let state = std::process::Command::new("ps")
                    .args(["-o", "stat=", "-p", pid.trim()])
                    .output()
                    .unwrap();
                let state = String::from_utf8_lossy(&state.stdout);
                if state.trim().is_empty() || state.trim().starts_with('Z') {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        })
        .await
        .expect("the guard process outlived its exchange");
    }

    #[tokio::test]
    async fn only_the_exact_invalid_probe_reply_admits_the_guard_on_this_device() {
        let lease = crate::app_lock::AccessState::disabled()
            .lease(None)
            .unwrap();
        let probe = |script: &'static str| {
            let lease = lease.clone();
            async move {
                let herdr = FakeHerdr::new(script);
                let (_open, mut cancel) = watch::channel(false);
                available_local(herdr.local(), "n", &lease, &mut cancel).await
            }
        };
        assert!(
            probe(r#"cat > /dev/null; printf '{"id":"guard","error":{"code":"guard_invalid","message":"guard_invalid"}}' >&2; exit 1"#).await
        );
        // Stock Herdr does not know the subcommand, and a Herdr that is not there cannot start.
        assert!(!probe("cat > /dev/null; echo 'unknown option' >&2; exit 2").await);
        assert!(!probe(r#"printf '{"id":"guard","result":{"type":"ok"}}'"#).await);
        let missing = Local {
            env: vec![("PATH".into(), "/nonexistent".into())],
        };
        let (_open, mut cancel) = watch::channel(false);
        assert!(!available_local(missing, "n", &lease, &mut cancel).await);
    }
}

#[test]
fn ordinary_picker_matches_the_managed_herdr_wire_shape_without_unsupported_flags() {
    for (rows, enter) in [(2, false), (0, true)] {
        let ordinary = Input::pick_for_test(rows, enter);
        assert!(guarded_input(&ordinary, &source("records")).is_ok());
        assert_eq!(
            serde_json::to_value(&ordinary).unwrap(),
            json!({"kind":"pick","rows":rows,"enter":enter,"seen":Input::seen_for_test()})
        );
    }
    let space: Input = serde_json::from_value(json!({
        "kind":"pick","rows":0,"enter":false,"space":true,"seen":Input::seen_for_test()
    }))
    .unwrap();
    assert!(space.validate().is_ok());
    assert_eq!(serde_json::to_value(&space).unwrap()["space"], true);
    assert!(guarded_input(&space, &source("records")).is_ok());
    assert!(!GuardCapabilities::default().supports(&space));
}

#[test]
fn guarded_features_are_positive_exact_and_do_not_authorize_unknown_server_actions() {
    let value = json!({"id":"guard","result":{"type":"guard_capabilities","capabilities":{
        "pick_space":true,"async_questions":true,"advanced_async_questions":true
    }}});
    let WireResult::GuardCapabilities { capabilities } =
        response(Some(0), &serde_json::to_vec(&value).unwrap(), b"").unwrap()
    else {
        panic!("expected feature proof")
    };
    assert!(capabilities.valid());
    let ordinary = Input::pick_for_test(1, false);
    let space: Input = serde_json::from_value(
        json!({"kind":"pick","rows":0,"enter":false,"space":true,"seen":Input::seen_for_test()}),
    )
    .unwrap();
    let advanced: Input =
        serde_json::from_value(json!({"kind":"skip_async_question","seen":["question"]})).unwrap();
    for input in [&space, &advanced] {
        assert!(!GuardCapabilities::default().supports(input));
        assert!(capabilities.supports(input));
    }
    assert!(GuardCapabilities::default().supports(&ordinary));
    let mut malformed = value.clone();
    malformed["result"]["capabilities"]["unexpected"] = json!(true);
    assert!(matches!(
        response(Some(0), &serde_json::to_vec(&malformed).unwrap(), b""),
        Err(Fault::Protocol)
    ));
    assert!(!GuardCapabilities {
        advanced_async_questions: true,
        ..GuardCapabilities::default()
    }
    .valid());
}

#[test]
fn blocking_question_capability_is_an_independent_exact_wire_result() {
    for supported in [true, false] {
        let result = json!({"id":"guard","result":{"type":"guard_blocking_question_capability","supported":supported}});
        assert!(matches!(
            response(Some(0), &serde_json::to_vec(&result).unwrap(), b""),
            Ok(WireResult::GuardBlockingQuestionCapability { supported: actual }) if actual == supported
        ));
        let mut extra = result.clone();
        extra["result"]["unexpected"] = json!(true);
        assert!(response(Some(0), &serde_json::to_vec(&extra).unwrap(), b"").is_err());
    }
    let seen = include_str!("../../src/test/agentDialogs/codex-0.175.0-blocking-choices.txt")
        .lines()
        .map(str::to_owned)
        .collect();
    let notes = Input::ToggleBlockingNotes { seen };
    assert!(guarded_input(&notes, &source("records")).is_err());
    let codex: Source = serde_json::from_value(
        json!({"agent":"codex","path":"/owned","view":"records","inlineImages":false}),
    )
    .unwrap();
    assert!(guarded_input(&notes, &codex).is_ok());
}

#[test]
fn edited_other_observation_is_an_exact_wire_result() {
    let capability =
        json!({"id":"guard","result":{"type":"guard_async_other_capability","supported":true}});
    assert!(matches!(
        response(Some(0), &serde_json::to_vec(&capability).unwrap(), b""),
        Ok(WireResult::GuardAsyncOtherCapability { supported: true })
    ));
    let mut observed = json!({"id":"guard","result":{"type":"guard_async_other_observed","editor":{"value":"Mosaic","atEnd":true}}});
    assert!(matches!(
        response(Some(0), &serde_json::to_vec(&observed).unwrap(), b""),
        Ok(WireResult::GuardAsyncOtherObserved { editor: Some(_) })
    ));
    observed["result"]["editor"]["extra"] = json!(true);
    assert!(response(Some(0), &serde_json::to_vec(&observed).unwrap(), b"").is_err());
}

#[test]
fn the_managed_guard_takes_one_horizontal_key_only_on_claude_settings_or_codex_status() {
    let card: Vec<String> = include_str!(
        "../../../../packages/herdr-guard/fixtures/claude-2.1.326-settings-usage-narrow.txt"
    )
    .lines()
    .map(str::to_owned)
    .collect();
    let tab = |rows, enter| Input::Pick {
        rows,
        enter,
        space: false,
        across: true,
        seen: card.clone(),
    };
    let on = |agent, view| -> Source {
        serde_json::from_value(
            json!({"agent":agent,"path":"/owned","view":view,"inlineImages":false}),
        )
        .unwrap()
    };
    assert!(guarded_input(&tab(1, false), &on("claude", "records")).is_ok());
    // The tab strip of a startup dialog does not exist, and a Settings key never selects a setting.
    assert!(guarded_input(&tab(1, false), &on("claude", "dialog")).is_err());
    assert!(guarded_input(&tab(1, false), &on("opencode", "records")).is_err());
    let claude = on("claude", "records");
    assert!(tab(-1, false).validate_for(&claude).is_ok());
    for refused in [tab(1, true), tab(2, false), tab(0, false)] {
        assert!(refused.validate_for(&claude).is_err());
    }
}

#[test]
fn the_managed_guard_takes_a_typed_secret_only_on_codexs_first_run_dialog() {
    let secret = Input::TypeSecret {
        text: "sk-test".into(),
        seen: [
            "Use your own OpenAI API key",
            "╭API key──╮",
            "│Paste it │",
            "╰─────────╯",
        ]
        .map(str::to_owned)
        .to_vec(),
    };
    let on = |agent, view| -> Source {
        serde_json::from_value(json!({"agent":agent,"path":"","view":view,"inlineImages":false}))
            .unwrap()
    };
    assert!(guarded_input(&secret, &on("codex", "dialog")).is_ok());
    assert!(guarded_input(&secret, &on("claude", "dialog")).is_err());
    assert!(guarded_input(&secret, &on("codex", "records")).is_err());
}

#[test]
fn claude_settings_tabs_capability_is_an_independent_exact_wire_result() {
    let result = json!({"id":"guard","result":{"type":"guard_claude_settings_tabs_capability","supported":true}});
    assert!(matches!(
        response(Some(0), &serde_json::to_vec(&result).unwrap(), b""),
        Ok(WireResult::GuardClaudeSettingsTabsCapability { supported: true })
    ));
    let mut extra = result;
    extra["result"]["unexpected"] = json!(true);
    assert!(response(Some(0), &serde_json::to_vec(&extra).unwrap(), b"").is_err());
}

#[test]
fn the_managed_guard_takes_a_rewind_key_only_on_its_own_claude_screen() {
    let result =
        json!({"id":"guard","result":{"type":"guard_claude_rewind_capability","supported":true}});
    assert!(matches!(
        response(Some(0), &serde_json::to_vec(&result).unwrap(), b""),
        Ok(WireResult::GuardClaudeRewindCapability { supported: true })
    ));
    let seen = crate::claude_rewind_fixture_data::capture("code")
        .lines()
        .skip(1)
        .map(str::to_owned)
        .collect::<Vec<_>>();
    let restore = Input::ClaudeRewind {
        key: crate::tmux_jump::chat::ClaudeRewindAction::RestoreBoth,
        seen,
        text: None,
    };
    let conversation: Source = serde_json::from_value(json!({"agent":"claude","path":"/owned/a.jsonl","view":"conversation","inlineImages":false})).unwrap();
    assert!(guarded_input(&restore, &conversation).is_ok());
    assert!(guarded_input(&restore, &source("records")).is_err());
    assert_eq!(
        serde_json::to_value(GuardInput::from_source(&restore, &conversation).unwrap()).unwrap()
            ["key"],
        "restore_both"
    );
}

#[test]
fn managed_prompt_wire_derives_the_agent_and_checks_each_seal_before_commit() {
    let capability =
        br#"{"id":"guard","result":{"type":"guard_prompt_stream_capability","supported":true}}"#;
    assert!(matches!(
        response(Some(0), capability, b""),
        Ok(WireResult::GuardPromptStreamCapability { supported: true })
    ));
    let malformed =
        br#"{"id":"guard","result":{"type":"guard_prompt_stream_capability","supported":"true"}}"#;
    assert!(response(Some(0), malformed, b"").is_err());
    let conversation: Source = serde_json::from_value(json!({"agent":"claude","path":"/owned/a.jsonl","view":"conversation","inlineImages":false})).unwrap();
    let mut prepared = target();
    assert!(prepared.prompt_process.is_none());
    prepared.prompt_process = Some(("claude".into(), 1, 2, 3));
    assert!(prepared.proves_source(&conversation));
    assert!(!prepared.proves_source(&source("records")));
    assert!(serde_json::to_value(prepared.public())
        .unwrap()
        .get("prompt_process")
        .is_none());
    assert!(serde_json::to_value(prepared.public())
        .unwrap()
        .get("promptProcess")
        .is_none());
    let stage = Input::StagePrompt {
        text: "one\n🙂".into(),
        start: true,
        last: true,
    };
    assert!(guarded_input(&stage, &conversation).is_ok());
    assert_eq!(
        serde_json::to_value(GuardInput::from_source(&stage, &conversation).unwrap()).unwrap(),
        json!({"kind":"stage_prompt","agent":"claude","text":"one\n🙂","start":true,"last":true})
    );
    let mut transfer = None;
    let digest = format!("{:x}", Sha256::digest("one\n🙂".as_bytes()));
    let ack = WireResult::GuardPromptStaged {
        staged_sha256: Some(digest.clone()),
    };
    assert_eq!(
        acknowledge_prompt(&mut transfer, &stage, ack).unwrap(),
        (Some(digest.clone()), None)
    );
    assert_eq!(
        serde_json::to_value(Reply::Delivered {
            next_operation: 2,
            staged_sha256: Some(digest.clone()),
            prompt_sha256: None
        })
        .unwrap(),
        json!({"kind":"delivered","nextOperation":2,"stagedSha256":digest})
    );
    let commit = Input::CommitPrompt {
        seen: vec!["top".into(), "editor".into(), "footer".into()],
    };
    assert_eq!(
        acknowledge_prompt(
            &mut transfer,
            &commit,
            WireResult::GuardPromptCommitted {
                prompt_sha256: digest.clone()
            }
        )
        .unwrap(),
        (None, Some(digest))
    );
    assert!(transfer.is_none());
    assert_eq!(
        acknowledge_prompt(
            &mut transfer,
            &stage,
            WireResult::GuardPromptStaged {
                staged_sha256: None
            }
        )
        .err(),
        Some(Fault::Protocol)
    );
    assert!(guarded_input(&stage, &source("records")).is_err());
    let reply=br#"{"id":"guard","error":{"code":"guard_prompt_refused","message":"guard_prompt_refused"}}"#;
    assert_eq!(
        response(Some(1), &[], reply).err(),
        Some(Fault::PromptRefused)
    );
}

#[test]
fn managed_codex_recovery_waits_for_host_end_and_empty_without_retrying_faults() {
    use RecoveryPhase::{Clear, Start, Verify};
    use RecoveryProgress::{Cleared, Ended, Pending};

    let mut recovery = RejectedCodexRecovery {
        phase: Start,
        pending: 0,
    };
    let proof = |progress| Ok(WireResult::GuardRejectedCodexRecovery { progress });
    for (phase, progress) in [
        (Start, Pending),
        (Clear, Pending),
        (Clear, Ended),
        (Verify, Pending),
    ] {
        assert_eq!(recovery.phase, phase);
        assert_eq!(recovery.advance(proof(progress)), Ok(false));
    }
    assert_eq!(recovery.phase, Verify);
    assert_eq!(recovery.advance(proof(Cleared)), Ok(true));

    for phase in [Start, Clear, Verify] {
        let mut recovery = RejectedCodexRecovery { phase, pending: 0 };
        for fault in [Fault::Stale, Fault::Uncertain, Fault::Protocol] {
            assert_eq!(recovery.advance(Err(fault)), Err(fault));
            assert_eq!(recovery.phase, phase);
        }
    }

    let mut recovery = RejectedCodexRecovery {
        phase: Clear,
        pending: 0,
    };
    assert_eq!(recovery.advance(proof(Cleared)), Err(Fault::Protocol));
    for _ in 0..15 {
        assert_eq!(recovery.advance(proof(Pending)), Ok(false));
        assert_eq!(recovery.phase, Clear);
    }
    assert_eq!(recovery.advance(proof(Pending)), Err(Fault::Uncertain));
}

#[test]
fn managed_codex_recovery_wire_requires_the_capability_and_exact_progress() {
    let feature = json!({"id":"guard","result":{"type":"guard_rejected_codex_recovery_capability","supported":true}});
    assert!(matches!(
        response(Some(0), &serde_json::to_vec(&feature).unwrap(), b""),
        Ok(WireResult::GuardRejectedCodexRecoveryCapability { supported: true })
    ));
    let mut progress = json!({"id":"guard","result":{"type":"guard_rejected_codex_recovery","progress":"cleared"}});
    assert!(matches!(
        response(Some(0), &serde_json::to_vec(&progress).unwrap(), b""),
        Ok(WireResult::GuardRejectedCodexRecovery {
            progress: RecoveryProgress::Cleared
        })
    ));
    progress["result"]["progress"] = json!("ok");
    assert!(response(Some(0), &serde_json::to_vec(&progress).unwrap(), b"").is_err());
    let request = GuardInput::RejectedCodexRecovery {
        kind: "rejected_codex_recovery",
        phase: RecoveryPhase::Clear,
        seen: &["› [Pasted Content 1100000 chars]".into()],
        provided: 1_100_000,
        x: 2,
        y: 11,
        width: 73,
    };
    assert_eq!(
        serde_json::to_value(request).unwrap(),
        json!({"kind": "rejected_codex_recovery", "phase": "clear", "seen": ["› [Pasted Content 1100000 chars]"], "provided": 1100000, "x": 2, "y": 11, "width": 73})
    );
}
