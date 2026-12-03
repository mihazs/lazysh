use super::push_delivery::Fixture;
use super::*;
use lazysh_notification_client::HostKind;

#[tokio::test]
async fn host_events_use_authenticated_dedicated_protocol_and_reach_encrypted_worker() {
    let mut fixture = Fixture::with_format(push::EventFormat::BoundV3).await;
    fixture.activate().await;
    let source_id = source(&fixture.service, SOURCE, "public").await;
    let (_tls, _file, _ca, publisher) = served_publisher(
        &fixture.service,
        fixture._directory.path(),
        fixture.service.router(),
        source_id,
    )
    .await;
    let status = publisher.host_status().await.unwrap();
    assert!(status.supported && status.enabled);
    assert_eq!(status.source_id, source_id);
    assert_eq!(status.account_id, publisher.binding().account_id);
    let request = serde_json::json!({"schemaVersion":1,"accountId":status.account_id,"sourceId":status.source_id,
        "generation":status.generation,"eventId":Uuid::new_v4(),"kind":"host_restarted"});
    assert_eq!(
        call(
            &fixture.service,
            "GET",
            "/v1/bound-host-events",
            ADMIN,
            serde_json::Value::Null
        )
        .await
        .0,
        StatusCode::UNAUTHORIZED
    );
    let mut wrong = request.clone();
    wrong["generation"] = serde_json::json!(status.generation + 1);
    assert_eq!(
        call(
            &fixture.service,
            "POST",
            "/v1/bound-host-events",
            SOURCE,
            wrong
        )
        .await
        .0,
        StatusCode::PRECONDITION_FAILED
    );
    let mut wrong = request.clone();
    wrong["kind"] = serde_json::json!("done");
    assert_eq!(
        call(
            &fixture.service,
            "POST",
            "/v1/bound-host-events",
            SOURCE,
            wrong
        )
        .await
        .0,
        StatusCode::UNPROCESSABLE_ENTITY
    );
    assert_ne!(
        call(
            &fixture.service,
            "POST",
            "/v1/bound-events",
            SOURCE,
            request
        )
        .await
        .0,
        StatusCode::OK
    );
    assert_no_events(&fixture.service).await;
    let (stop, receiver) = watch::channel(false);
    let service = fixture.service.clone();
    let worker = tokio::spawn(async move { service.worker(receiver).await });
    for kind in [HostKind::HostRestarted, HostKind::MultiplexerFailed] {
        let event = Uuid::new_v4();
        let receipt = publisher
            .publish_host(event, kind, publisher.binding(), status.generation)
            .await
            .unwrap();
        assert_eq!(receipt.receipt.kind, kind.as_str());
        let changed = match kind {
            HostKind::HostRestarted => HostKind::MultiplexerFailed,
            HostKind::MultiplexerFailed => HostKind::HostRestarted,
        };
        assert!(matches!(
            publisher
                .publish_host(event, changed, publisher.binding(), status.generation)
                .await,
            Err(client::BoundError::Conflict)
        ));
        let (_, body) = fixture.message().await;
        assert_eq!(body["schemaVersion"], 3);
        assert_eq!(body["kind"], kind.as_str());
        assert_eq!(body["eventId"], event.to_string());
        assert_eq!(body["sourceId"], source_id.to_string());
        assert_eq!(body["accountId"], status.account_id.to_string());
    }
    stop.send(true).unwrap();
    worker.await.unwrap().unwrap();
}

#[tokio::test]
async fn legacy_bound_push_refuses_host_events_without_affecting_agent_queue() {
    let mut fixture = Fixture::with_format(push::EventFormat::BoundV2).await;
    fixture.activate().await;
    let id = source(&fixture.service, SOURCE, "public").await;
    let (_tls, _file, _ca, publisher) = served_publisher(
        &fixture.service,
        fixture._directory.path(),
        fixture.service.router(),
        id,
    )
    .await;
    let status = publisher.host_status().await.unwrap();
    assert!(status.enabled && !status.supported);
    assert!(matches!(
        publisher
            .publish_host(
                Uuid::new_v4(),
                HostKind::HostRestarted,
                publisher.binding(),
                status.generation
            )
            .await,
        Err(client::BoundError::Unsupported)
    ));
    assert_no_events(&fixture.service).await;
    let agent = publisher
        .publish_bound(event(), publisher.binding(), status.generation)
        .await
        .unwrap();
    assert_eq!(agent.receipt.kind, "needs_attention");
}

#[tokio::test]
async fn older_relays_report_unsupported_and_do_not_receive_host_events() {
    let directory = tempfile::tempdir().unwrap();
    let config = config(directory.path(), "https://example.invalid");
    let service = Service::open(config).unwrap();
    let id = source(&service, SOURCE, "public").await;
    let (_tls, _file, _ca, publisher) =
        served_publisher(&service, directory.path(), Router::new(), id).await;
    assert!(matches!(
        publisher.host_status().await,
        Err(client::BoundError::Unsupported)
    ));
    assert!(matches!(
        publisher
            .publish_host(
                Uuid::new_v4(),
                HostKind::MultiplexerFailed,
                publisher.binding(),
                1
            )
            .await,
        Err(client::BoundError::Unsupported)
    ));
    assert_no_events(&service).await;
}
