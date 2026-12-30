//! Bounded HTTPS reads. Only release metadata and installer assets travel over
//! this client. It has no account credentials, cookies, or access to app data.
use super::{
    release::{Release, RELEASES},
    UpdateResult,
};
use reqwest::{redirect::Policy, Client, Url};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::time::{Duration, Instant};

const MANIFEST_LIMIT: usize = 256 * 1024;
const NETWORK: &str = "network";
const INTEGRITY: &str = "integrity";

#[derive(Clone, Serialize)]
pub struct Progress {
    received: usize,
    total: usize,
}

fn trusted_redirect(url: &Url) -> bool {
    url.scheme() == "https"
        && url.port_or_known_default() == Some(443)
        && url.username().is_empty()
        && url.password().is_none()
        && matches!(
            url.host_str(),
            Some(
                "github.com"
                    | "release-assets.githubusercontent.com"
                    | "objects.githubusercontent.com"
            )
        )
}

fn client() -> UpdateResult<Client> {
    Client::builder()
        .user_agent(concat!("SmartReader/", env!("CARGO_PKG_VERSION")))
        .https_only(true)
        .connect_timeout(Duration::from_secs(12))
        .read_timeout(Duration::from_secs(40))
        .referer(false)
        .redirect(Policy::custom(|attempt| {
            if attempt.previous().len() < 6 && trusted_redirect(attempt.url()) {
                attempt.follow()
            } else {
                attempt.stop()
            }
        }))
        .build()
        .map_err(|_| NETWORK)
}

async fn read(
    url: &str,
    limit: usize,
    timeout: Duration,
    mut report: impl FnMut(usize),
) -> UpdateResult<Vec<u8>> {
    let mut response = client()?
        .get(url)
        .timeout(timeout)
        .header("Cache-Control", "no-cache")
        .send()
        .await
        .map_err(|_| NETWORK)?;
    if response.status() != reqwest::StatusCode::OK {
        return Err("unavailable");
    }
    if response
        .content_length()
        .is_some_and(|size| size > limit as u64)
    {
        return Err(INTEGRITY);
    }
    let mut buffer = Vec::with_capacity(response.content_length().unwrap_or_default() as usize);
    let mut tick = Instant::now();
    while let Some(chunk) = response.chunk().await.map_err(|_| NETWORK)? {
        if chunk.len() > limit - buffer.len() {
            return Err(INTEGRITY);
        }
        buffer.extend_from_slice(&chunk);
        if tick.elapsed() >= Duration::from_millis(100) {
            report(buffer.len());
            tick = Instant::now();
        }
    }
    report(buffer.len());
    Ok(buffer)
}

pub(super) async fn manifest() -> UpdateResult<Vec<u8>> {
    read(
        &format!("{RELEASES}/latest/download/latest.json"),
        MANIFEST_LIMIT,
        Duration::from_secs(20),
        |_| {},
    )
    .await
}

pub(super) async fn download(
    release: &Release,
    progress: tauri::ipc::Channel<Progress>,
) -> UpdateResult<Vec<u8>> {
    let total = release.asset.size;
    read(
        &release.asset.url,
        total,
        Duration::from_secs(900),
        |received| {
            let _ = progress.send(Progress { received, total });
        },
    )
    .await
}

pub(super) fn verify_bytes(bytes: &[u8], length: usize, digest: &str) -> UpdateResult<()> {
    if bytes.len() != length || !format!("{:x}", Sha256::digest(bytes)).eq_ignore_ascii_case(digest)
    {
        return Err(INTEGRITY);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn limits_asset_redirects_to_github_https_endpoints() {
        for url in [
            "https://github.com/org/project/releases",
            "https://release-assets.githubusercontent.com/path?token=temporary",
            "https://objects.githubusercontent.com/f",
        ] {
            assert!(trusted_redirect(&Url::parse(url).unwrap()));
        }
        for url in [
            "http://github.com/path",
            "https://example.org/",
            "https://github.com.example.org/",
            "https://github.com:9000",
            "https://user@github.com/",
        ] {
            assert!(!trusted_redirect(&Url::parse(url).unwrap()));
        }
    }

    #[test]
    fn detects_truncation_wrong_length_and_corruption() {
        let good = b"synthetic package";
        let expected = format!("{:x}", Sha256::digest(good));
        assert!(verify_bytes(good, good.len(), &expected).is_ok());
        assert!(verify_bytes(good, good.len() + 1, &expected).is_err());
        assert!(verify_bytes(&good[1..], good.len(), &expected).is_err());
        assert!(verify_bytes(b"synthetic packagE", good.len(), &expected).is_err());
    }
}
