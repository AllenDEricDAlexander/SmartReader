//! Only the repository, version, and installer selected by the native application
//! determine the URL. The webview never supplies a file, a key, or a remote URL.
use super::{UpdateResult, INVALID};
use base64::{engine::general_purpose::STANDARD, Engine};
use minisign_verify::Signature;
use semver::Version;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use tauri::utils::{config::BundleType, platform::bundle_type};

pub(super) const RELEASES: &str = "https://github.com/AllenDEricDAlexander/SmartReader/releases";
pub(super) const MAX_PACKAGE: usize = 256 * 1024 * 1024;

#[derive(Clone, Copy)]
pub(super) struct Target {
    key: &'static str,
    suffix: &'static str,
}

impl Target {
    pub(super) fn current() -> UpdateResult<Self> {
        Self::select(std::env::consts::ARCH, bundle_type())
    }

    pub(super) fn select(arch: &str, bundle: Option<BundleType>) -> UpdateResult<Self> {
        let (key, suffix) = match (arch, bundle) {
            ("aarch64", Some(BundleType::App)) => ("darwin-aarch64", "aarch64.app.tar.gz"),
            ("x86_64", Some(BundleType::App)) => ("darwin-x86_64", "x86_64.app.tar.gz"),
            ("x86_64", Some(BundleType::Nsis)) => ("windows-x86_64", "windows_x64-setup.exe"),
            ("x86_64", Some(BundleType::Deb)) => ("linux-x86_64-deb", "linux_amd64.deb"),
            ("x86_64", Some(BundleType::Rpm)) => ("linux-x86_64-rpm", "linux_x86_64.rpm"),
            _ => return Err("unsupported"),
        };
        Ok(Self { key, suffix })
    }
}

#[derive(Deserialize)]
struct Manifest {
    version: String,
    notes: Option<String>,
    pub_date: Option<String>,
    platforms: HashMap<String, Asset>,
}

#[derive(Clone, Deserialize)]
pub(super) struct Asset {
    pub url: String,
    pub signature: String,
    pub size: usize,
    pub sha256: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub current_version: String,
    pub version: String,
    notes: Option<String>,
    published_at: Option<String>,
    size: usize,
}

#[derive(Clone)]
pub(super) struct Release {
    pub info: UpdateInfo,
    pub asset: Asset,
}

pub(super) fn select_release(
    json: &[u8],
    current: &Version,
    target: Target,
) -> UpdateResult<Option<Release>> {
    let mut manifest: Manifest = serde_json::from_slice(json).map_err(|_| INVALID)?;
    let version = Version::parse(&manifest.version).map_err(|_| INVALID)?;
    if !version.pre.is_empty() || !version.build.is_empty() {
        return Err(INVALID);
    }
    if version.cmp_precedence(current).is_le() {
        return Ok(None);
    }
    let asset = manifest.platforms.remove(target.key).ok_or(INVALID)?;
    let file = format!("SmartReader_v{version}_{}", target.suffix);
    if asset.url != format!("{RELEASES}/download/v{version}/{file}")
        || !(1..=MAX_PACKAGE).contains(&asset.size)
        || asset.sha256.len() != 64
        || !asset.sha256.bytes().all(|c| c.is_ascii_hexdigit())
        || asset.signature.is_empty()
        || asset.signature.len() > 8192
    {
        return Err(INVALID);
    }
    Ok(Some(Release {
        info: UpdateInfo {
            current_version: current.to_string(),
            version: manifest.version,
            notes: manifest.notes.map(|s| s.chars().take(4096).collect()),
            published_at: manifest.pub_date,
            size: asset.size,
        },
        asset,
    }))
}

impl Release {
    // Call only after Tauri has authenticated the signature, including its
    // trusted comment and version. Also bind that signature to the platform.
    pub(super) fn verify_filename(&self) -> UpdateResult<()> {
        let signature = STANDARD
            .decode(&self.asset.signature)
            .map_err(|_| "integrity")?;
        let decoded = std::str::from_utf8(&signature).map_err(|_| "integrity")?;
        let signature = Signature::decode(decoded).map_err(|_| "integrity")?;
        let mut names = signature
            .trusted_comment()
            .split('\t')
            .filter_map(|f| f.strip_prefix("file:"));
        if names.next() != self.asset.url.rsplit('/').next() || names.next().is_some() {
            return Err("integrity");
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn fixture(target: Target) -> serde_json::Value {
        json!({
            "version": "0.3.1",
            "notes": "测试",
            "platforms": {(target.key): {
                "url": format!("{RELEASES}/download/v0.3.1/SmartReader_v0.3.1_{}",target.suffix),
                "signature": "opaque", "size": 1024, "sha256": "a".repeat(64)
            }}
        })
    }

    #[test]
    fn supports_exactly_the_release_installers() {
        for (arch, bundle) in [
            ("aarch64", BundleType::App),
            ("x86_64", BundleType::App),
            ("x86_64", BundleType::Nsis),
            ("x86_64", BundleType::Deb),
            ("x86_64", BundleType::Rpm),
        ] {
            let target = Target::select(arch, Some(bundle)).unwrap();
            let bytes = serde_json::to_vec(&fixture(target)).unwrap();
            let info = select_release(&bytes, &Version::new(0, 3, 0), target)
                .unwrap()
                .unwrap()
                .info;
            assert_eq!(info.version, "0.3.1");
            assert_eq!(info.size, 1024);
        }
        assert!(Target::select("arm", Some(BundleType::App)).is_err());
        assert!(Target::select("x86_64", None).is_err());
    }

    #[test]
    fn compares_semver_and_never_selects_downgrades_or_unstable_versions() {
        let target = Target::select("aarch64", Some(BundleType::App)).unwrap();
        let mut manifest = fixture(target);
        let check = |m: &serde_json::Value, v: Version| {
            select_release(&serde_json::to_vec(m).unwrap(), &v, target)
        };
        assert!(check(&manifest, Version::new(0, 3, 1)).unwrap().is_none());
        assert!(check(&manifest, Version::new(0, 3, 10)).unwrap().is_none());
        for v in ["0.3.2-beta.1", "0.3.1+dev", "invalid", "v0.4.0"] {
            manifest["version"] = json!(v);
            assert!(check(&manifest, Version::new(0, 3, 0)).is_err());
        }
    }

    #[test]
    fn rejects_untrusted_platforms_and_invalid_assets() {
        let target = Target::select("aarch64", Some(BundleType::App)).unwrap();
        for (key, value) in [
            ("url", json!("https://example.org/file")),
            (
                "url",
                json!(format!(
                    "{RELEASES}/download/v0.3.1/SmartReader_v0.3.1_x86_64.app.tar.gz"
                )),
            ),
            ("size", json!(0)),
            ("size", json!(MAX_PACKAGE + 1)),
            ("signature", json!("")),
            ("sha256", json!("x".repeat(64))),
        ] {
            let mut m = fixture(target);
            m["platforms"][target.key][key] = value;
            assert!(select_release(
                &serde_json::to_vec(&m).unwrap(),
                &Version::new(0, 3, 0),
                target
            )
            .is_err());
        }
        let other = Target::select("x86_64", Some(BundleType::Deb)).unwrap();
        assert!(select_release(
            &serde_json::to_vec(&fixture(other)).unwrap(),
            &Version::new(0, 3, 0),
            target
        )
        .is_err());
    }
}
