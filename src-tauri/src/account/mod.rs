mod devices;
mod oauth;

use devices::{group_devices, Device, DeviceSession};
use reqwest::{Client, StatusCode};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::{Duration, Instant};
use tauri::{Manager, State};
use tokio::sync::{watch, Mutex};

const ROOT: &str = "https://control.stellar.k8s.internal.egon.top/zongren";
const CLIENT_ID: &str = "smart_reader_app";
const APP: &str = "/api/v1/zongren/app";
const NETWORK: &str = "无法连接账号服务，请检查内网连接和证书后重试。";
const INVALID: &str = "账号服务响应异常，请稍后重试。";
const EXPIRED: &str = "登录已失效，请重新登录。";
const INVALID_CREDENTIAL: &str = "本机登录数据无效，请退出后重新登录。";
type Result<T> = std::result::Result<T, &'static str>;

#[derive(Default)]
pub struct Account {
    // Hold this lock across refresh and replacement. A rotated token cannot be reused.
    session: Mutex<Option<Session>>,
    login: Mutex<Option<watch::Sender<bool>>>,
}

struct Session {
    access: String,
    refresh: String,
    renew_at: Instant,
    identity: Option<Identity>,
}

#[derive(Deserialize)]
struct Tokens {
    access_token: String,
    refresh_token: String,
    expires_in: u64,
}

// Only these fields may cross the desktop IPC boundary.
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    customer_no: String,
    nickname: Option<String>,
    email: Option<String>,
    phone_e164: Option<String>,
    edu_verified: bool,
    #[serde(default)]
    password_configured: bool,
}

#[derive(Clone, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Identity {
    nickname: Option<String>,
    customer_no: String,
}

impl From<&Profile> for Identity {
    fn from(profile: &Profile) -> Self {
        Self {
            nickname: profile.nickname.clone(),
            customer_no: profile.customer_no.clone(),
        }
    }
}

#[derive(Deserialize, Serialize)]
struct StoredCredential {
    refresh_token: String,
    identity: Option<Identity>,
}

#[derive(Deserialize)]
struct Envelope<T> {
    success: bool,
    data: Option<T>,
}

#[cfg(all(target_os = "macos", not(test)))]
mod vault {
    use super::Result;
    use security_framework::passwords::{
        delete_generic_password, get_generic_password, set_generic_password,
    };

    const SERVICE: &str = "com.smartreader.app.zongren.ziwei-test";
    const KEY: &str = "smart_reader_app.refresh";
    const MISSING: i32 = -25300; // errSecItemNotFound
    const ERROR: &str = "无法访问登录钥匙串，请检查 SmartReader 的钥匙串权限。";

    pub fn load() -> Result<Option<String>> {
        match get_generic_password(SERVICE, KEY) {
            Ok(bytes) => String::from_utf8(bytes).map(Some).map_err(|_| ERROR),
            Err(e) if e.code() == MISSING => Ok(None),
            Err(_) => Err(ERROR),
        }
    }

    pub fn save(token: Option<&str>) -> Result<()> {
        match token {
            Some(value) => set_generic_password(SERVICE, KEY, value.as_bytes()).map_err(|_| ERROR),
            None => match delete_generic_password(SERVICE, KEY) {
                Ok(()) => Ok(()),
                Err(e) if e.code() == MISSING => Ok(()),
                Err(_) => Err(ERROR),
            },
        }
    }
}

// Keep other platforms session-only until a native credential store is available.
#[cfg(all(not(target_os = "macos"), not(test)))]
mod vault {
    use super::Result;
    pub fn load() -> Result<Option<String>> {
        Ok(None)
    }
    pub fn save(_: Option<&str>) -> Result<()> {
        Ok(())
    }
}

fn client() -> Result<Client> {
    Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(12))
        .build()
        .map_err(|_| NETWORK)
}

async fn exchange(root: &str, body: Value) -> Result<Session> {
    let response = client()?
        .post(format!("{root}/oauth2/token"))
        .json(&body)
        .send()
        .await
        .map_err(|_| NETWORK)?;
    if !response.status().is_success() {
        let error = response.json::<Value>().await.ok();
        return if error.as_ref().and_then(|v| v["error"].as_str()) == Some("invalid_grant") {
            Err(EXPIRED)
        } else {
            Err("授权失败，请稍后重试。")
        };
    }
    let tokens = response.json::<Tokens>().await.map_err(|_| INVALID)?;
    if tokens.access_token.is_empty() || tokens.refresh_token.is_empty() || tokens.expires_in == 0 {
        return Err(INVALID);
    }
    Ok(Session {
        access: tokens.access_token,
        refresh: tokens.refresh_token,
        renew_at: Instant::now()
            .checked_add(Duration::from_secs(tokens.expires_in.saturating_sub(60)))
            .ok_or(INVALID)?,
        identity: None,
    })
}

fn load_credential() -> Result<Option<StoredCredential>> {
    let Some(raw) = vault::load()? else {
        return Ok(None);
    };
    let credential = if raw.starts_with('{') {
        serde_json::from_str(&raw).map_err(|_| INVALID_CREDENTIAL)?
    } else {
        // 0.2.10 原先在同一个钥匙串条目直接保存 JWT。
        StoredCredential {
            refresh_token: raw,
            identity: None,
        }
    };
    Ok(Some(credential))
}

fn save_credential(session: &Session) -> Result<()> {
    let raw = serde_json::to_string(&StoredCredential {
        refresh_token: session.refresh.clone(),
        identity: session.identity.clone(),
    })
    .map_err(|_| "无法保存本机登录数据。")?;
    vault::save(Some(&raw))
}

fn replace(session: &mut Option<Session>, next: Session) -> Result<()> {
    save_credential(&next)?;
    *session = Some(next);
    Ok(())
}

fn remember_identity(session: &mut Option<Session>, profile: &Profile) {
    if let Some(session) = session {
        let identity = Identity::from(profile);
        if session.identity.as_ref() != Some(&identity) {
            session.identity = Some(identity);
            // 此处仅更新侧栏身份缓存，资料操作已经由服务端成功处理。
            let _ = save_credential(session);
        }
    }
}

fn clear(session: &mut Option<Session>) -> Result<()> {
    vault::save(None)?;
    *session = None;
    Ok(())
}

async fn renew(root: &str, session: &mut Option<Session>) -> Result<bool> {
    let credential = match session {
        Some(s) => StoredCredential {
            refresh_token: s.refresh.clone(),
            identity: s.identity.clone(),
        },
        None => match load_credential()? {
            Some(value) => value,
            None => return Ok(false),
        },
    };
    match exchange(
        root,
        json!({"grant_type":"refresh_token","client_id":CLIENT_ID,"refresh_token":credential.refresh_token}),
    )
    .await
    {
        Ok(mut next) => {
            next.identity = credential.identity;
            replace(session, next)?;
            Ok(true)
        }
        Err(EXPIRED) => {
            clear(session)?;
            Ok(false)
        }
        Err(error) => Err(error),
    }
}

enum Request<'a> {
    Profile,
    Nickname(&'a str),
    Password(&'a str),
    Devices,
}

async fn fetch<T: DeserializeOwned>(root: &str, access: &str, action: &Request<'_>) -> Result<T> {
    let http = client()?;
    let me = format!("{root}{APP}/me");
    let request = match action {
        Request::Profile => http.get(me),
        Request::Nickname(name) => http.patch(me).json(&json!({"nickname":name})),
        Request::Password(password) => http.patch(me).json(&json!({"password":password})),
        Request::Devices => http.get(format!("{me}/devices")),
    };
    let response = request
        .bearer_auth(access)
        .send()
        .await
        .map_err(|_| NETWORK)?;
    if response.status() == StatusCode::UNAUTHORIZED {
        return Err(EXPIRED);
    }
    if !response.status().is_success() {
        if matches!(action, Request::Password(_)) {
            return Err("保存密码失败，请稍后重试。");
        }
        return Err("账号服务请求失败，请稍后重试。");
    }
    let envelope = response.json::<Envelope<T>>().await.map_err(|_| INVALID)?;
    envelope.data.filter(|_| envelope.success).ok_or(INVALID)
}

async fn request<T: DeserializeOwned>(
    root: &str,
    session: &mut Option<Session>,
    action: Request<'_>,
) -> Result<Option<T>> {
    let mut can_retry = session
        .as_ref()
        .is_some_and(|s| s.renew_at > Instant::now());
    if !can_retry && !renew(root, session).await? {
        return Ok(None);
    }
    loop {
        let access = &session.as_ref().ok_or(EXPIRED)?.access;
        match fetch(root, access, &action).await {
            Err(EXPIRED) if can_retry => {
                if !renew(root, session).await? {
                    return Ok(None);
                }
                can_retry = false;
            }
            Err(EXPIRED) => {
                clear(session)?;
                return Ok(None);
            }
            result => return result.map(Some),
        }
    }
}

#[tauri::command]
pub async fn account_profile(state: State<'_, Account>) -> Result<Option<Profile>> {
    let mut session = state.session.lock().await;
    request_profile(ROOT, &mut session, Request::Profile).await
}

async fn request_profile(
    root: &str,
    session: &mut Option<Session>,
    action: Request<'_>,
) -> Result<Option<Profile>> {
    let profile = request(root, session, action).await?;
    if let Some(profile) = &profile {
        remember_identity(session, profile);
    }
    Ok(profile)
}

#[tauri::command]
pub async fn account_identity(state: State<'_, Account>) -> Result<Option<Identity>> {
    let session = state.session.lock().await;
    cached_identity(session.as_ref())
}

fn cached_identity(session: Option<&Session>) -> Result<Option<Identity>> {
    let legacy_identity = || Identity {
        nickname: None,
        customer_no: String::new(),
    };
    if let Some(session) = session {
        return Ok(Some(
            session.identity.clone().unwrap_or_else(legacy_identity),
        ));
    }
    Ok(load_credential()?.map(|value| value.identity.unwrap_or_else(legacy_identity)))
}

#[tauri::command]
pub async fn account_login(app: tauri::AppHandle, state: State<'_, Account>) -> Result<Profile> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|_| "无法访问应用配置目录。")?;
    let (cancel, mut cancelled) = watch::channel(false);
    {
        let mut login = state.login.lock().await;
        if login.is_some() {
            return Err("已有登录正在进行。");
        }
        *login = Some(cancel);
    }
    let result = tokio::select! {
        biased;
        _ = cancelled.changed() => Err("登录已取消。"),
        result = async {
            let next = exchange(ROOT, oauth::authorize(&dir).await?).await?;
            let profile = fetch::<Profile>(ROOT, &next.access, &Request::Profile).await?;
            Ok((next, profile))
        } => result,
    };
    let mut session = state.session.lock().await;
    let mut login = state.login.lock().await;
    login.take();
    if *cancelled.borrow() {
        return Err("登录已取消。");
    }
    let (mut next, profile) = result?;
    next.identity = Some(Identity::from(&profile));
    replace(&mut session, next)?;
    Ok(profile)
}

#[tauri::command]
pub async fn account_cancel_login(state: State<'_, Account>) -> Result<()> {
    if let Some(cancel) = state.login.lock().await.as_ref() {
        let _ = cancel.send(true);
    }
    Ok(())
}

#[tauri::command]
pub async fn account_update(state: State<'_, Account>, nickname: String) -> Result<Profile> {
    let name = nickname.trim();
    if name.is_empty() || name.chars().count() > 128 {
        return Err("昵称需为 1 至 128 个字符。");
    }
    request_profile(
        ROOT,
        &mut *state.session.lock().await,
        Request::Nickname(name),
    )
    .await?
    .ok_or(EXPIRED)
}

#[tauri::command]
pub async fn account_change_password(
    state: State<'_, Account>,
    password: String,
) -> Result<Profile> {
    change_password(ROOT, &mut *state.session.lock().await, &password).await
}

async fn change_password(
    root: &str,
    session: &mut Option<Session>,
    password: &str,
) -> Result<Profile> {
    // 宗人会去掉首尾空格，BCrypt 只接受最多 72 个 UTF-8 字节。
    let trimmed = password.trim_matches(|c: char| c.is_whitespace() || c <= ' ' || c == '\u{feff}');
    if password != trimmed {
        return Err("密码首尾不能有空白字符。");
    }
    if password.chars().count() < 8 || password.len() > 72 {
        return Err("密码至少需要 8 个字符，且不能超过 72 个 UTF-8 字节。");
    }
    request_profile(root, session, Request::Password(password))
        .await?
        .ok_or(EXPIRED)
}

#[tauri::command]
pub async fn account_devices(state: State<'_, Account>) -> Result<Vec<Device>> {
    let sessions =
        request::<Vec<DeviceSession>>(ROOT, &mut *state.session.lock().await, Request::Devices)
            .await?
            .ok_or(EXPIRED)?;
    Ok(group_devices(&sessions))
}

#[tauri::command]
pub async fn account_logout(state: State<'_, Account>) -> Result<bool> {
    logout(ROOT, &mut *state.session.lock().await).await
}

async fn logout(root: &str, session: &mut Option<Session>) -> Result<bool> {
    let refresh = match session.as_ref() {
        Some(s) => Some(s.refresh.clone()),
        None => match load_credential() {
            Ok(value) => value.map(|credential| credential.refresh_token),
            Err(INVALID_CREDENTIAL) => {
                clear(session)?;
                return Ok(false);
            }
            Err(error) => return Err(error),
        },
    };
    clear(session)?;
    let Some(refresh) = refresh else {
        return Ok(true);
    };
    let Ok(http) = client() else {
        return Ok(false);
    };
    let Ok(response) = http
        .post(format!("{root}{APP}/auth/logout"))
        .json(&json!({"refreshToken":refresh,"allDevices":false}))
        .send()
        .await
    else {
        return Ok(false);
    };
    Ok(response.status().is_success()
        && response
            .json::<Envelope<Value>>()
            .await
            .is_ok_and(|r| r.success))
}

#[cfg(test)]
mod vault {
    use super::Result;
    use std::cell::RefCell;
    thread_local! { static SAVED: RefCell<Option<String>> = const { RefCell::new(None) }; }
    pub fn load() -> Result<Option<String>> {
        Ok(SAVED.with(|v| v.borrow().clone()))
    }
    pub fn save(value: Option<&str>) -> Result<()> {
        SAVED.with(|v| v.replace(value.map(str::to_string)));
        Ok(())
    }
}

#[cfg(test)]
mod tests;
