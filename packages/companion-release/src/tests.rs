use crate::{
    error::{Detail, Error, Kind},
    http::{allowed, recheck_body, recheck_reference, recheck_transport, valid_etag, Body},
    metadata::{select, Selection, MAX_BINARY},
    version,
};
use serde_json::{json, Value};

fn extensions(target: &str) -> &'static [&'static str] {
    match target {
        "linux-x64" => &["deb", "AppImage"],
        "windows-x64" => &["exe"],
        "android-google-arm64" | "android-foss-arm64" => &["apk"],
        "linux-agent-x64" | "linux-agent-arm64" | "macos-agent-x64" | "macos-agent-arm64"
        | "linux-herdr-x64" => &["bin"],
        "windows-agent-x64" => &["exe"],
        _ => unreachable!(),
    }
}
fn fixture() -> (Value, Value, Value) {
    let source = "a".repeat(40);
    let checksum = "b".repeat(64);
    let mut platforms = Vec::new();
    let mut assets = Vec::new();
    for target in [
        "linux-x64",
        "windows-x64",
        "android-google-arm64",
        "android-foss-arm64",
        "linux-agent-x64",
        "linux-agent-arm64",
        "macos-agent-x64",
        "macos-agent-arm64",
        "windows-agent-x64",
        "linux-herdr-x64",
    ] {
        let files = extensions(target)
            .iter()
            .map(|ext| {
                let name = format!("lazysh-0.24.0-{target}.{ext}");
                assets.push(json!({"id":assets.len()+1,"name":name,"size":100,"digest":format!("sha256:{checksum}"),"state":"uploaded"}));
                json!({"name":name,"bytes":100,"sha256":checksum})
            })
            .collect::<Vec<_>>();
        platforms.push(json!({"schema":1,"sha":source,"version":"0.24.0","target":target,"signing":if target.starts_with("android"){"signed"}else if target.starts_with("macos"){"ad-hoc"}else{"unsigned"},"files":files}));
    }
    for name in [
        "release.json",
        "release-notes.md",
        "INSTALL-AND-UPDATE.md",
        "SHA256SUMS",
    ] {
        assets.push(json!({"id":assets.len()+1,"name":name,"size":100,"digest":format!("sha256:{checksum}"),"state":"uploaded"}));
    }
    (
        json!({"tag_name":"v0.24.0","draft":false,"prerelease":false,"assets":assets}),
        json!({"schema":1,"sha":source,"version":"0.24.0","platforms":platforms}),
        json!({"ref":"refs/tags/v0.24.0","object":{"type":"commit","sha":source}}),
    )
}
fn chosen_for(
    (release, manifest, reference): (Value, Value, Value),
    target: &str,
) -> crate::Result<Selection> {
    select(
        serde_json::from_value(release).unwrap(),
        serde_json::from_value(manifest).unwrap(),
        serde_json::from_value(reference).unwrap(),
        target,
        false,
    )
}
fn chosen(parts: (Value, Value, Value)) -> crate::Result<Selection> {
    chosen_for(parts, "linux-agent-x64")
}

#[tokio::test]
async fn recheck_failures_classify_status_body_and_json_without_remote_text() {
    for (status, code) in [(403, "403"), (429, "429"), (599, "599"), (600, "other")] {
        let response = http::Response::builder()
            .status(status)
            .header("x-private-header", "private-value")
            .body("private response body")
            .unwrap();
        assert_eq!(
            recheck_body(reqwest::Response::from(response))
                .await
                .err()
                .unwrap(),
            format!("status:{code}")
        );
    }
    for (body, length, code) in [("private-not-json", "16", "json"), ("{}", "17000", "body")] {
        let response = http::Response::builder()
            .header("content-length", length)
            .body(body)
            .unwrap();
        assert_eq!(
            recheck_body(reqwest::Response::from(response))
                .await
                .err()
                .unwrap(),
            code
        );
    }
}
#[test]
fn recheck_provenance_failures_are_closed_and_still_rejected() {
    let selection = chosen(fixture()).unwrap();
    for (field, code) in [("ref", "ref"), ("type", "type"), ("sha", "sha")] {
        let (_, _, mut reference) = fixture();
        if field == "ref" {
            reference[field] = json!("private-ref");
        } else {
            reference["object"][field] = json!("private-value");
        }
        assert_eq!(
            recheck_reference(serde_json::from_value(reference).unwrap(), &selection).unwrap_err(),
            code
        );
    }
    let (_, _, reference) = fixture();
    assert!(recheck_reference(serde_json::from_value(reference).unwrap(), &selection).is_ok());
    let invalid = reqwest::Client::new()
        .get("http://[private-invalid-url")
        .build()
        .unwrap_err();
    assert_eq!(recheck_transport(invalid), "transport:other");
}
#[test]
fn selected_receipt_source_tag_and_api_digest_must_agree() {
    let selection = chosen(fixture()).unwrap();
    assert_eq!(selection.version, "0.24.0");
    assert_eq!(selection.tag, "v0.24.0");
    assert_eq!(selection.asset_name, "lazysh-0.24.0-linux-agent-x64.bin");
    let expected = [
        Kind::Verification, // 0: tag points at another commit
        Kind::Unavailable,  // 1: annotated tag object
        Kind::Unavailable,  // 2: manifest version
        Kind::Unavailable,  // 3: platform not published
        Kind::Verification, // 4: GitHub digest differs from the receipt
        Kind::Verification, // 5: GitHub size differs from the receipt
        Kind::Unavailable,  // 6: larger than the cap
        Kind::Unavailable,  // 7: prerelease
        Kind::Unavailable,  // 8: duplicate asset
        Kind::Unavailable,  // 9: duplicate receipt
        Kind::Unavailable,  // 10: receipt schema
        Kind::Unavailable,  // 11: signing label of another platform
    ];
    for (mutation, kind) in expected.into_iter().enumerate() {
        let (mut r, mut m, mut t) = fixture();
        let selected = r["assets"]
            .as_array()
            .unwrap()
            .iter()
            .position(|v| v["name"] == "lazysh-0.24.0-linux-agent-x64.bin")
            .unwrap();
        match mutation {
            0 => t["object"]["sha"] = json!("c".repeat(40)),
            1 => t["object"]["type"] = json!("tag"),
            2 => m["version"] = json!("0.25.0"),
            3 => {
                m["platforms"].as_array_mut().unwrap().remove(4);
            }
            4 => r["assets"][selected]["digest"] = json!(format!("sha256:{}", "c".repeat(64))),
            5 => r["assets"][selected]["size"] = json!(101),
            6 => m["platforms"][4]["files"][0]["bytes"] = json!(MAX_BINARY + 1),
            7 => r["prerelease"] = json!(true),
            8 => {
                let duplicate = r["assets"][selected].clone();
                r["assets"].as_array_mut().unwrap().push(duplicate);
            }
            9 => {
                let duplicate = m["platforms"][4].clone();
                m["platforms"].as_array_mut().unwrap().push(duplicate);
            }
            10 => m["platforms"][4]["schema"] = json!(2),
            _ => m["platforms"][4]["signing"] = json!("ad-hoc"),
        }
        assert_eq!(
            chosen((r, m, t)).unwrap_err().kind,
            kind,
            "mutation {mutation}"
        );
    }
}
#[test]
fn disagreements_between_independent_sources_name_their_detail() {
    let (mut r, m, t) = fixture();
    let index = r["assets"]
        .as_array()
        .unwrap()
        .iter()
        .position(|v| v["name"] == "lazysh-0.24.0-linux-agent-x64.bin")
        .unwrap();
    r["assets"][index]["digest"] = json!(format!("sha256:{}", "c".repeat(64)));
    assert_eq!(
        chosen((r, m, t)).unwrap_err(),
        Error::verification(Detail::DigestMismatch)
    );
    let (mut r, m, t) = fixture();
    r["assets"][index]["size"] = json!(7);
    assert_eq!(
        chosen((r, m, t)).unwrap_err(),
        Error::verification(Detail::SizeMismatch)
    );
    let (r, m, mut t) = fixture();
    t["object"]["sha"] = json!("c".repeat(40));
    assert_eq!(
        chosen((r, m, t)).unwrap_err(),
        Error::verification(Detail::CommitMismatch)
    );
}
#[test]
fn every_published_agent_target_selects_its_own_extension() {
    for (target, name) in [
        ("linux-agent-arm64", "lazysh-0.24.0-linux-agent-arm64.bin"),
        ("macos-agent-x64", "lazysh-0.24.0-macos-agent-x64.bin"),
        ("macos-agent-arm64", "lazysh-0.24.0-macos-agent-arm64.bin"),
        ("windows-agent-x64", "lazysh-0.24.0-windows-agent-x64.exe"),
        ("linux-herdr-x64", "lazysh-0.24.0-linux-herdr-x64.bin"),
    ] {
        let selection = chosen_for(fixture(), target).unwrap();
        assert_eq!(
            (selection.target.as_str(), selection.asset_name.as_str()),
            (target, name)
        );
    }
    for target in [
        "linux-x64",
        "windows-x64",
        "android-google-arm64",
        "linux-agent-riscv64",
        "linux-herdr-notices-x64",
        "linux-herdr-arm64",
    ] {
        assert_eq!(
            chosen_for(fixture(), target).unwrap_err().kind,
            Kind::Unavailable
        );
    }
}
#[test]
fn unrelated_platforms_and_assets_do_not_change_selected_authority() {
    let (mut r, mut m, t) = fixture();
    m["platforms"].as_array_mut().unwrap().push(json!({"schema":1,"sha":"a".repeat(40),"version":"0.24.0","target":"macos-arm64","signing":"ad-hoc","files":[{"name":"lazysh-0.24.0-macos-arm64.dmg","bytes":1000000000,"sha256":"c".repeat(64)}]}));
    r["assets"].as_array_mut().unwrap().push(json!({"name":"lazysh-0.24.0-macos-arm64.dmg","id":999,"size":1000000000,"digest":format!("sha256:{}","c".repeat(64)),"state":"uploaded"}));
    r["assets"]
        .as_array_mut()
        .unwrap()
        .push(json!({"name":"unrelated-future-asset","opaque":"no authority"}));
    let selection = chosen((r, m, t)).unwrap();
    assert_eq!(selection.digest, "b".repeat(64));
    assert_eq!(selection.bytes, 100);
}
#[test]
fn url_boundaries_and_versions_do_not_admit_injection() {
    for bad in [
        "http://api.github.com",
        "https://api.github.com.evil.invalid",
        "https://user@api.github.com",
        "https://api.github.com:444",
        "https://release-assets.githubusercontent.com/#fragment",
    ] {
        assert!(!allowed(&bad.parse().unwrap()), "{bad}");
    }
    assert!(allowed(
        &"https://release-assets.githubusercontent.com/asset?signature=owned"
            .parse()
            .unwrap()
    ));
    for bad in ["01.2.3", "1.2.3-dev", "1.2.3/../../evil", "1.2", "1.2.3\n"] {
        assert!(version(bad).is_none());
    }
    assert_eq!(version("1.55.0"), Some([1, 55, 0]));
}
#[tokio::test]
async fn response_stream_rejects_truncation_extra_bytes_compression_and_size_headers() {
    for (length, expected, encoding) in [
        (3, 3, None),
        (2, 3, None),
        (4, 3, None),
        (3, 3, Some("gzip")),
    ] {
        let mut builder = http::Response::builder().status(200);
        if let Some(encoding) = encoding {
            builder = builder.header("content-encoding", encoding);
        }
        let response = reqwest::Response::from(builder.body(vec![b'x'; length]).unwrap());
        let result = async {
            let mut body = Body::new(response, 3, Some(expected))?;
            while body.chunk().await?.is_some() {}
            Ok::<(), Error>(())
        }
        .await;
        assert_eq!(result.is_ok(), length == 3 && encoding.is_none());
    }
    let response = reqwest::Response::from(
        http::Response::builder()
            .header("content-length", "999")
            .body(vec![0; 1])
            .unwrap(),
    );
    assert_eq!(
        Body::new(response, 3, None).err().unwrap(),
        Error::verification(Detail::SizeMismatch)
    );
}

#[cfg(feature = "test-support")]
#[test]
fn tagged_lookup_refuses_a_different_published_version() {
    use crate::{
        fake::{Fault, Release, Server},
        Which,
    };

    let server = Server::start(vec![
        Release::new("1.0.0").binary("linux-agent-x64", b"older"),
        Release::new("2.0.0").binary("linux-agent-x64", b"newer"),
    ]);
    let publisher = server.publisher();
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let select = || {
        publisher.select(
            "linux-agent-x64",
            Which::Tag {
                version: "1.0.0",
                prerelease: false,
            },
        )
    };
    assert_eq!(runtime.block_on(select()).unwrap().version, "1.0.0");
    let before = server.requests().len();
    server.fault(Some(Fault::WrongTaggedRelease));
    assert!(runtime.block_on(select()).is_err());
    assert_eq!(server.requests().len(), before + 1);
    assert_eq!(server.companion_downloads(), 0);
}

#[cfg(feature = "test-support")]
#[test]
fn failed_lookup_keeps_the_request_step_and_transport_detail() {
    use crate::{
        fake::{Fault, Release, Server},
        Lookup, Which,
    };

    let server = Server::start(vec![
        Release::new("1.0.0").binary("linux-agent-x64", b"companion")
    ]);
    let publisher = server.publisher();
    let runtime = tokio::runtime::Runtime::new().unwrap();
    for (fault, step, detail) in [
        (Fault::Status(503, None), Lookup::Release, Detail::Http),
        (Fault::TagUnavailable, Lookup::Tag, Detail::Http),
        (
            Fault::DropManifest(10),
            Lookup::Manifest,
            Detail::Interrupted,
        ),
    ] {
        server.fault(Some(fault));
        let error = runtime
            .block_on(publisher.select("linux-agent-x64", Which::Stable))
            .expect_err("unavailable request must stop selection");
        assert_eq!(
            (error.kind, error.lookup, error.detail),
            (Kind::Network, Some(step), Some(detail))
        );
    }
    assert_eq!(server.companion_downloads(), 0);
}

#[cfg(feature = "test-support")]
#[test]
fn a_plain_http_probe_does_not_spend_a_dropped_connection() {
    use crate::{
        fake::{Release, Server},
        Which,
    };
    use std::io::{Read, Write};

    let server = Server::start(vec![
        Release::new("1.0.0").binary("linux-agent-x64", b"companion")
    ]);
    server.drop_connections(3);
    let port = reqwest::Url::parse(&server.api).unwrap().port().unwrap();
    let mut probe = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
    probe.write_all(b"GET / HTTP/1.1\r\n\r\n").unwrap();
    // Returns once the server has closed the probe, so it was handled before the client connects.
    let _ = probe.read_to_end(&mut Vec::new());
    let runtime = tokio::runtime::Runtime::new().unwrap();
    runtime
        .block_on(server.publisher().select("linux-agent-x64", Which::Stable))
        .expect_err("all three client attempts are still dropped");
}

#[cfg(feature = "test-support")]
#[test]
fn another_listener_on_the_ipv6_loopback_port_is_never_reached() {
    use crate::{
        fake::{Release, Server},
        Which,
    };

    let server = Server::start(vec![
        Release::new("1.0.0").binary("linux-agent-x64", b"companion")
    ]);
    let port = reqwest::Url::parse(&server.api).unwrap().port().unwrap();
    // Never accepts, so a client that reaches it times out. A host without IPv6 cannot bind it.
    let _stranger = std::net::TcpListener::bind(("::1", port));
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let selection = runtime.block_on(server.publisher().select("linux-agent-x64", Which::Stable));
    assert_eq!(selection.unwrap().version, "1.0.0");
}

#[cfg(feature = "test-support")]
#[test]
fn a_failed_connection_is_retried_a_bounded_number_of_times() {
    use crate::{
        fake::{Release, Server},
        Lookup, Which,
    };

    let server = Server::start(vec![
        Release::new("1.0.0").binary("linux-agent-x64", b"companion")
    ]);
    let runtime = tokio::runtime::Runtime::new().unwrap();
    // A new publisher has no pooled connection, so the first request has to open one.
    let select = |dropped| {
        server.drop_connections(dropped);
        runtime.block_on(server.publisher().select("linux-agent-x64", Which::Stable))
    };
    assert_eq!(select(2).unwrap().version, "1.0.0");
    let error = select(3).expect_err("a server that never connects stays unavailable");
    assert_eq!(
        (error.kind, error.lookup),
        (Kind::Network, Some(Lookup::Release))
    );
}

#[cfg(feature = "test-support")]
#[tokio::test]
async fn a_refused_connection_keeps_its_os_error() {
    use crate::http::{Config, Endpoint, Publisher, Which};

    // Bound and dropped, so nothing listens on the port.
    let port = std::net::TcpListener::bind("127.0.0.1:0")
        .and_then(|listener| listener.local_addr())
        .unwrap()
        .port();
    let publisher = Publisher::with_endpoint(
        Config {
            user_agent: "test".into(),
            env_proxy: false,
            timeout: std::time::Duration::from_secs(5),
            idle_timeout: None,
            token: None,
        },
        Endpoint {
            api: format!("https://127.0.0.1:{port}/repos/mihazs/lazysh/"),
            ca_pem: rcgen::generate_simple_self_signed(["127.0.0.1".into()])
                .unwrap()
                .cert
                .pem()
                .into_bytes(),
        },
    )
    .unwrap();
    let error = publisher
        .select("linux-agent-x64", Which::Stable)
        .await
        .expect_err("nothing listens");
    assert_eq!(
        (error.detail, error.io),
        (
            Some(Detail::Connect),
            Some(std::io::ErrorKind::ConnectionRefused)
        )
    );
}

#[test]
fn only_entity_tags_made_of_safe_characters_are_kept_and_sent() {
    for good in ["\"abc123\"", "W/\"9f2c.4-b_e:1+x=/\""] {
        assert!(valid_etag(good), "{good}");
    }
    let long = format!("\"{}\"", "a".repeat(127));
    for bad in [
        "",
        "abc",
        "\"\"",
        "W/abc",
        "\"a b\"",
        "\"a\r\nX-Evil: 1\"",
        "\"a\"b\"",
        "w/\"abc\"",
        long.as_str(),
    ] {
        assert!(!valid_etag(bad), "{bad:?}");
    }
}

#[cfg(feature = "test-support")]
#[test]
fn a_configured_token_reaches_every_publisher_request_and_none_is_sent_without_one() {
    use crate::{
        fake::{Release, Server},
        http::{Config, Endpoint, Publisher, Which},
    };
    use std::time::Duration;

    let server = Server::start(vec![Release::new("1.0.0").binary("linux-agent-x64", b"bin")]);
    let publisher = |token: Option<&str>| {
        Publisher::with_endpoint(
            Config {
                user_agent: "owned-test".into(),
                env_proxy: false,
                timeout: Duration::from_secs(5),
                idle_timeout: None,
                token: token.map(str::to_owned),
            },
            Endpoint {
                api: server.api.clone(),
                ca_pem: server.ca_pem.as_bytes().to_vec(),
            },
        )
        .unwrap()
    };
    let runtime = tokio::runtime::Runtime::new().unwrap();
    for (token, expected) in [
        (None, None),
        (Some(""), None),
        (Some("t0ken"), Some("Bearer t0ken")),
    ] {
        let before = server.requests().len();
        let publisher = publisher(token);
        let selection = runtime
            .block_on(publisher.select("linux-agent-x64", Which::Stable))
            .unwrap();
        runtime.block_on(publisher.recheck(&selection)).unwrap();
        let sent = &server.requests()[before..];
        assert!(sent.len() >= 4);
        assert!(sent
            .iter()
            .all(|request| request.authorization.as_deref() == expected));
    }
}

#[cfg(feature = "test-support")]
#[tokio::test]
async fn the_release_download_url_serves_a_listed_file_with_the_same_faults_as_the_asset_api() {
    use crate::fake::{Fault, Release, Server};

    let server = Server::start(vec![
        Release::new("1.0.0").binary("windows-agent-x64", b"windows companion")
    ]);
    let client = reqwest::Client::builder()
        .add_root_certificate(reqwest::Certificate::from_pem(server.ca_pem.as_bytes()).unwrap())
        .build()
        .unwrap();
    let fetch = |path: &str| {
        let request = client.get(format!("{}/{path}", server.download));
        async move {
            let response = request.send().await.unwrap();
            let status = response.status().as_u16();
            (status, response.bytes().await.unwrap().to_vec())
        }
    };
    let file = "v1.0.0/lazysh-1.0.0-windows-agent-x64.exe";
    assert_eq!(fetch(file).await, (200, b"windows companion".to_vec()));
    assert_eq!(server.companion_downloads(), 1);
    for missing in [
        "v1.0.0/lazysh-1.0.0-linux-agent-x64.bin",
        "v2.0.0/lazysh-1.0.0-windows-agent-x64.exe",
    ] {
        assert_eq!(fetch(missing).await.0, 404, "{missing}");
    }
    server.fault(Some(Fault::TamperedAsset));
    let (status, bytes) = fetch(file).await;
    assert_eq!(status, 200);
    assert_ne!(bytes, b"windows companion");
    assert_eq!(bytes.len(), b"windows companion".len());
}
