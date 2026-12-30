//! Native-only update session. The frontend can select a version, never a
//! download URL, signature, local path, executable, or restart command.
mod release;
mod transport;

use release::{select_release, Release, Target, UpdateInfo};
use std::sync::Mutex;
use tauri::{ipc::Channel, AppHandle, Manager, State};
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::sync::oneshot;
use transport::Progress;

const INVALID: &str = "invalid";
const STALE: &str = "stale";
const BUSY: &str = "busy";
const CANCELLED: &str = "cancelled";
const INSTALLATION: &str = "installation";
type UpdateResult<T> = Result<T, &'static str>;

#[derive(Default)]
pub struct Updates(Mutex<Session>);

#[derive(Default)]
struct Session {
    generation: u64,
    pending: Option<oneshot::Sender<()>>,
    offer: Option<Release>,
    verified: Option<Vec<u8>>,
    installing: bool,
}

impl Updates {
    fn session(&self) -> UpdateResult<std::sync::MutexGuard<'_, Session>> {
        self.0.lock().map_err(|_| BUSY)
    }

    fn start(&self, version: Option<&str>) -> UpdateResult<Request> {
        let mut session = self.session()?;
        if session.pending.is_some() || session.installing {
            return Err(BUSY);
        }
        let release = match version {
            Some(version) => Some(session.matching(version)?.clone()),
            None => {
                session.offer = None;
                None
            }
        };
        session.verified = None;
        session.generation += 1;
        let (tx, stop) = oneshot::channel();
        session.pending = Some(tx);
        Ok(Request {
            generation: session.generation,
            release,
            stop,
        })
    }

    fn finish(&self, generation: u64) -> UpdateResult<std::sync::MutexGuard<'_, Session>> {
        let mut session = self.session()?;
        if generation != session.generation || session.pending.take().is_none() {
            return Err(CANCELLED);
        }
        Ok(session)
    }

    fn cancel(&self, discard: bool) -> UpdateResult<()> {
        let mut session = self.session()?;
        if session.installing {
            return Err(BUSY);
        }
        if let Some(tx) = session.pending.take() {
            let _ = tx.send(());
        }
        session.verified = None;
        if discard {
            session.offer = None;
        }
        Ok(())
    }
}

struct Request {
    generation: u64,
    release: Option<Release>,
    stop: oneshot::Receiver<()>,
}

impl Session {
    fn matching(&self, version: &str) -> UpdateResult<&Release> {
        self.offer
            .as_ref()
            .filter(|release| release.info.version == version)
            .ok_or(STALE)
    }

    fn take_for_install(&mut self, version: &str) -> UpdateResult<(Release, Vec<u8>)> {
        if self.installing || self.pending.is_some() {
            return Err(BUSY);
        }
        let release = self.matching(version)?.clone();
        let bytes = self.verified.take().ok_or(STALE)?;
        self.installing = true;
        Ok((release, bytes))
    }
}

pub fn installing(app: &AppHandle) -> bool {
    app.state::<Updates>()
        .session()
        .is_ok_and(|state| state.installing)
}

fn native_update(app: &AppHandle, release: &Release) -> UpdateResult<Update> {
    // Reconstruct the plugin update from the native, strictly selected asset.
    // restore_update enforces version-bound signatures even on a cached package.
    app.updater()
        .map_err(|_| "unsupported")?
        .restore_update(serde_json::json!({
            "version": release.info.version,
            "signature": release.asset.signature,
            "url": release.asset.url,
        }))
        .map_err(|_| INVALID)?
        .ok_or(STALE)
}

#[tauri::command]
pub async fn check_app_update(
    app: AppHandle,
    state: State<'_, Updates>,
) -> UpdateResult<Option<UpdateInfo>> {
    let target = Target::current()?;
    let Request {
        generation, stop, ..
    } = state.start(None)?;
    let result = tokio::select! {
        _ = stop => return Err(CANCELLED),
        response = transport::manifest() => response.and_then(|body| {
            select_release(&body, &app.package_info().version, target)
        })
    };
    let mut session = state.finish(generation)?;
    session.offer = result?;
    Ok(session.offer.as_ref().map(|offer| offer.info.clone()))
}

async fn fetch_verified(
    app: AppHandle,
    release: Release,
    progress: Channel<Progress>,
) -> UpdateResult<Vec<u8>> {
    let update = native_update(&app, &release)?;
    let bytes = transport::download(&release, progress).await?;
    tauri::async_runtime::spawn_blocking(move || {
        transport::verify_bytes(&bytes, release.asset.size, &release.asset.sha256)?;
        update.verify(&bytes).map_err(|_| "integrity")?;
        release.verify_filename()?;
        Ok(bytes)
    })
    .await
    .map_err(|_| "integrity")?
}

#[tauri::command]
pub async fn download_app_update(
    app: AppHandle,
    state: State<'_, Updates>,
    version: String,
    progress: Channel<Progress>,
) -> UpdateResult<()> {
    let Request {
        generation,
        stop,
        release,
    } = state.start(Some(&version))?;
    let release = release.ok_or(STALE)?;
    let result = tokio::select! {
        _ = stop => return Err(CANCELLED),
        result = fetch_verified(app,release,progress) => result,
    };
    let mut session = state.finish(generation)?;
    session.verified = Some(result?);
    Ok(())
}

#[tauri::command]
pub fn cancel_app_update(state: State<'_, Updates>) -> UpdateResult<()> {
    state.cancel(false)
}

#[tauri::command]
pub fn discard_app_update(state: State<'_, Updates>) -> UpdateResult<()> {
    state.cancel(true)
}

#[tauri::command]
pub async fn install_app_update(
    app: AppHandle,
    state: State<'_, Updates>,
    version: String,
) -> UpdateResult<()> {
    // Never let the installer treat an unbundled development directory as a .app.
    if cfg!(debug_assertions) {
        return Err("unsupported");
    }
    #[cfg(target_os = "macos")]
    {
        let exe = tauri::utils::platform::current_exe().map_err(|_| "unsupported")?;
        if !exe.ends_with("SmartReader.app/Contents/MacOS/smartreader") {
            return Err("unsupported");
        }
    }
    let (release, bytes) = state.session()?.take_for_install(&version)?;
    let handle = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        // The plugin verifies the package again immediately before installation.
        native_update(&handle, &release)?
            .install(bytes)
            .map_err(|_| INSTALLATION)
    })
    .await
    .unwrap_or(Err(INSTALLATION));
    if let Err(error) = result {
        state.session()?.installing = false;
        return Err(error);
    }
    // Windows hands off to NSIS and exits from install(). Other platforms
    // restart only after the native installation has finished successfully.
    app.request_restart();
    Ok(())
}

#[tauri::command]
pub async fn open_app_releases() -> UpdateResult<()> {
    tauri::async_runtime::spawn_blocking(|| crate::desktop_links::open_browser(release::RELEASES))
        .await
        .map_err(|_| "browser")?
        .map_err(|_| "browser")
}

#[cfg(test)]
mod tests {
    use super::*;
    use semver::Version;
    use serde_json::json;

    fn offer(state: &Updates) {
        let request = state.start(None).unwrap();
        let manifest = json!({
            "version":"2.0.0",
            "platforms":{"darwin-aarch64":{
                "url":format!("{}/download/v2.0.0/SmartReader_v2.0.0_aarch64.app.tar.gz", release::RELEASES),
                "signature":"invalid", "size":10, "sha256":"0".repeat(64)
            }}
        });
        let target =
            Target::select("aarch64", Some(tauri::utils::config::BundleType::App)).unwrap();
        state.finish(request.generation).unwrap().offer = select_release(
            &serde_json::to_vec(&manifest).unwrap(),
            &Version::new(1, 0, 0),
            target,
        )
        .unwrap();
    }

    #[test]
    fn cancelled_download_cannot_complete_a_newer_request() {
        let state = Updates::default();
        offer(&state);
        let mut prior = state.start(Some("2.0.0")).unwrap();
        assert!(matches!(state.start(None), Err(BUSY)));
        state.cancel(false).unwrap();
        assert!(prior.stop.try_recv().is_ok());
        let current = state.start(Some("2.0.0")).unwrap();
        assert!(matches!(state.finish(prior.generation), Err(CANCELLED)));
        state.finish(current.generation).unwrap().verified = Some(vec![1]);
        state.cancel(true).unwrap();
        state.cancel(true).unwrap();
        assert!(state.session().unwrap().verified.is_none());
        assert!(matches!(state.start(Some("2.0.0")), Err(STALE)));
    }

    #[test]
    fn requires_downloaded_bytes_matching_version_and_exclusive_install() {
        let state = Updates::default();
        assert!(matches!(state.start(Some("2.0.0")), Err(STALE)));
        offer(&state);
        assert!(matches!(
            state.session().unwrap().take_for_install("2.0.0"),
            Err(STALE)
        ));
        let download = state.start(Some("2.0.0")).unwrap();
        assert!(download.release.unwrap().verify_filename().is_err());
        state.finish(download.generation).unwrap().verified = Some(vec![2]);
        assert!(matches!(
            state.session().unwrap().take_for_install("2.0.1"),
            Err(STALE)
        ));
        let (_release, bytes) = state.session().unwrap().take_for_install("2.0.0").unwrap();
        assert_eq!(bytes, vec![2]);
        assert!(matches!(
            state.session().unwrap().take_for_install("2.0.0"),
            Err(BUSY)
        ));
        assert_eq!(state.cancel(true), Err(BUSY));
        assert!(matches!(state.start(None), Err(BUSY)));
    }

    #[test]
    fn configured_endpoint_and_signature_policy_match_native_transport() {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../../tauri.conf.json")).unwrap();
        let updater = &config["plugins"]["updater"];
        assert_eq!(
            updater["endpoints"],
            json!([format!("{}/latest/download/latest.json", release::RELEASES)])
        );
        assert_eq!(updater["requireSignedVersion"], true);
        let parsed: tauri_plugin_updater::Config = serde_json::from_value(updater.clone()).unwrap();
        assert!(parsed.require_signed_version && !parsed.allow_downgrades);
    }
}
