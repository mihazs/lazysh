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
pub(super) fn selection_error(error: shared::Error, detail: &mut Option<&'static str>) -> SshError {
    *detail = error.detail.map(shared::Detail::as_str);
    rejected()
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
        self.inner.select(target, shared::Which::Stable).await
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
    fn selection_errors_keep_only_the_closed_publisher_detail() {
        let mut detail = None;
        let error = selection_error(
            shared::Error::network(shared::Detail::RateLimited),
            &mut detail,
        );
        assert_eq!(detail, Some("rateLimited"));
        assert_eq!(error.kind(), "companion_release_unavailable");

        selection_error(
            shared::Error::verification(shared::Detail::DigestMismatch),
            &mut detail,
        );
        assert_eq!(detail, Some("digestMismatch"));
        selection_error(shared::Error::unavailable(), &mut detail);
        assert_eq!(detail, None);
    }
}
