//! Release lookup for the app's installer. The verification chain, HTTPS policy and download live in
//! `lazysh-companion-release`, shared with `lazysh-agent update`.
use super::*;
use lazysh_companion_release as shared;
pub(super) use shared::{version, Selection, MAX_BINARY};
use std::time::Duration;

fn rejected() -> SshError {
    error(
        "companion_release_unavailable",
        "No compatible verified companion installer is published",
    )
}
pub(super) fn selection_error(
    error: shared::Error,
    detail: &mut Option<&'static str>,
    lookup: &mut Option<shared::Lookup>,
) -> SshError {
    *detail = error.detail.map(shared::Detail::as_str);
    *lookup = error.lookup;
    #[cfg(all(target_os = "android", debug_assertions))]
    if let Some(kind) = error.io {
        eprintln!("{}", connect_report(kind, ("api.github.com", 443)));
    }
    rejected()
}

// The hosted Android install is refused now and then; logcat keeps what the UI drops, with where the
// publisher's name pointed at that moment (#5638).
#[cfg(any(test, all(target_os = "android", debug_assertions)))]
fn connect_report(kind: std::io::ErrorKind, publisher: (&str, u16)) -> String {
    let addresses: Vec<_> = std::net::ToSocketAddrs::to_socket_addrs(&publisher)
        .into_iter()
        .flatten()
        .map(|address| address.ip())
        .collect();
    format!(
        "lazysh companion release connect: {kind:?} {} {addresses:?}",
        publisher.0
    )
}

// Codes contain only local classifications, never request or response text.
fn recheck_error(code: &str) -> SshError {
    SshError::new(
        "companion_release_unavailable",
        format!("lazysh-tag-recheck-v1:{code}"),
    )
}
/// What a fixture publisher was asked for: the host route must never reach `downloads`.
#[cfg(test)]
#[derive(Default)]
pub(super) struct Calls {
    selects: std::sync::atomic::AtomicUsize,
    downloads: std::sync::atomic::AtomicUsize,
}
#[cfg(test)]
impl Calls {
    pub fn selects(&self) -> usize {
        self.selects.load(std::sync::atomic::Ordering::SeqCst)
    }
    pub fn downloads(&self) -> usize {
        self.downloads.load(std::sync::atomic::Ordering::SeqCst)
    }
    fn bump(counter: &std::sync::atomic::AtomicUsize) {
        counter.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    }
}
/// Where a Windows host downloads its companion: the release asset on GitHub, whose size and SHA-256 the app pinned.
/// Tests may name another base, served by the owned fake release server.
pub(super) fn windows_url(version: &str) -> String {
    let base = "https://github.com/mihazs/lazysh/releases/download";
    #[cfg(test)]
    let base = std::env::var("LAZYSH_TEST_COMPANION_DOWNLOAD_BASE").unwrap_or_else(|_| base.into());
    format!("{base}/v{version}/lazysh-{version}-windows-agent-x64.exe")
}
pub(super) struct Publisher {
    inner: shared::Publisher,
    #[cfg(test)]
    fixture: Option<(Selection, Vec<u8>)>,
    #[cfg(test)]
    pub calls: std::sync::Arc<Calls>,
}
impl Publisher {
    #[cfg(test)]
    pub(super) fn owned(bytes: Vec<u8>, version: String) -> Self {
        assert!(!bytes.is_empty() && bytes.len() as u64 <= MAX_BINARY);
        assert!(self::version(&version).is_some());
        let digest = shared::sha(&bytes);
        let selected = Selection {
            tag: format!("v{version}"),
            version,
            sha: "a".repeat(40),
            target: "linux-agent-x64".into(),
            asset_name: String::new(),
            asset_id: 1,
            digest,
            bytes: bytes.len() as u64,
        };
        let mut publisher = Self::new().unwrap();
        publisher.fixture = Some((selected, bytes));
        publisher
    }

    pub fn new() -> Result<Self> {
        let inner = shared::Publisher::new(shared::Config {
            user_agent: "lazysh-companion-installer".into(),
            env_proxy: false,
            timeout: Duration::from_secs(60),
            idle_timeout: None,
            // Set by the hosted Android case so its install is not throttled as an anonymous caller.
            token: std::env::var("LAZYSH_COMPANION_RELEASE_TOKEN").ok(),
        })
        .map_err(|_| rejected())?;
        Ok(Self {
            inner,
            #[cfg(test)]
            fixture: None,
            #[cfg(test)]
            calls: std::sync::Arc::default(),
        })
    }
    pub async fn select(&self, target: &str) -> shared::Result<Selection> {
        // Only the owned debug Android acceptance can select the version its host fixture verified.
        #[cfg(all(target_os = "android", debug_assertions))]
        let owned_version = std::env::var("LAZYSH_TEST_ANDROID_COMPANION_RELEASE").ok();
        #[cfg(not(all(target_os = "android", debug_assertions)))]
        let owned_version: Option<String> = None;
        self.select_release(target, owned_version.as_deref()).await
    }

    async fn select_release(
        &self,
        target: &str,
        owned_version: Option<&str>,
    ) -> shared::Result<Selection> {
        #[cfg(test)]
        if let Some((selection, _)) = &self.fixture {
            let _ = target;
            Calls::bump(&self.calls.selects);
            return Ok(selection.clone());
        }
        // The app installs only onto a positively identified Unix shell or an x64 Windows OpenSSH host. The managed Herdr
        // targets pass through to the shared chain, which refuses any the published release set does not list.
        if !matches!(
            target,
            "windows-agent-x64"
                | "linux-agent-x64"
                | "linux-agent-arm64"
                | "macos-agent-x64"
                | "macos-agent-arm64"
                | "linux-herdr-x64"
                | "linux-herdr-arm64"
                | "macos-herdr-x64"
                | "macos-herdr-arm64"
        ) {
            return Err(shared::Error::unavailable());
        }
        let which = match owned_version {
            Some(version) if target == "linux-agent-x64" => shared::Which::Tag {
                version,
                prerelease: false,
            },
            _ => shared::Which::Stable,
        };
        self.inner.select(target, which).await
    }
    pub async fn download(&self, selection: &Selection) -> Result<Vec<u8>> {
        #[cfg(test)]
        if let Some((_, bytes)) = &self.fixture {
            Calls::bump(&self.calls.downloads);
            if shared::sha(bytes) != selection.digest || bytes.len() as u64 != selection.bytes {
                return Err(rejected());
            }
            return Ok(bytes.clone());
        }
        let mut download = self
            .inner
            .download(selection)
            .await
            .map_err(|_| rejected())?;
        let mut bytes = Vec::with_capacity(selection.bytes as usize);
        while let Some(chunk) = download.chunk().await.map_err(|_| rejected())? {
            bytes.extend_from_slice(&chunk);
        }
        Ok(bytes)
    }
    pub async fn recheck(&self, selection: &Selection) -> Result<()> {
        #[cfg(test)]
        if self.fixture.is_some() {
            return Ok(());
        }
        self.inner
            .recheck(selection)
            .await
            .map_err(|code| recheck_error(&code))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn owned_android_release_stays_exact_when_latest_advances() {
        let target = "linux-agent-x64";
        let first = shared::fake::Release::new("2.43.2").binary(target, b"first");
        let second = shared::fake::Release::new("2.43.3").binary(target, b"second");
        let server = shared::fake::Server::start(vec![first.clone()]);
        let publisher = Publisher {
            inner: server.publisher(),
            fixture: None,
            calls: Default::default(),
        };
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let preflight = runtime.block_on(publisher.select(target)).unwrap();
        server.publish(vec![first, second]);
        let owned = runtime
            .block_on(publisher.select_release(target, Some(&preflight.version)))
            .unwrap();
        assert_eq!(owned.version, preflight.version);
        assert_eq!(
            runtime.block_on(publisher.download(&owned)).unwrap(),
            b"first"
        );
        assert_eq!(
            runtime.block_on(publisher.select(target)).unwrap().version,
            "2.43.3"
        );
        assert!(runtime
            .block_on(publisher.select_release(target, Some("latest")))
            .is_err());
        server.fault(Some(shared::fake::Fault::WrongTaggedRelease));
        assert!(runtime
            .block_on(publisher.select_release(target, Some("2.43.2")))
            .is_err());
    }

    #[test]
    fn connect_report_names_the_error_and_the_resolved_addresses() {
        assert_eq!(
            connect_report(std::io::ErrorKind::ConnectionRefused, ("127.0.0.1", 443)),
            "lazysh companion release connect: ConnectionRefused 127.0.0.1 [127.0.0.1]"
        );
    }

    #[test]
    fn selection_errors_keep_only_the_closed_publisher_observation() {
        let (mut detail, mut lookup) = (None, None);
        let error = selection_error(
            shared::Error {
                lookup: Some(shared::Lookup::Manifest),
                ..shared::Error::network(shared::Detail::Connect)
            },
            &mut detail,
            &mut lookup,
        );
        assert_eq!(
            (detail, lookup),
            (Some("connect"), Some(shared::Lookup::Manifest))
        );
        assert_eq!(error.kind(), "companion_release_unavailable");
        assert_eq!(
            error.message(),
            "No compatible verified companion installer is published"
        );
        let observation = serde_json::to_value(InstallFailure {
            error,
            phase: Some(Stage::CheckingRelease),
            detail,
            lookup,
        })
        .unwrap();
        assert_eq!(observation["phase"], "checkingRelease");
        assert_eq!(observation["detail"], "connect");
        assert_eq!(observation["lookup"], "manifest");

        selection_error(
            shared::Error::verification(shared::Detail::DigestMismatch),
            &mut detail,
            &mut lookup,
        );
        assert_eq!((detail, lookup), (Some("digestMismatch"), None));
        selection_error(shared::Error::unavailable(), &mut detail, &mut lookup);
        assert_eq!((detail, lookup), (None, None));
    }
}
