use super::*;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
};

async fn mock(responses: Vec<(&'static str, u16, Value)>) -> (String, tokio::task::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let root = format!("http://{}", listener.local_addr().unwrap());
    let task = tokio::spawn(async move {
        for (expected, status, body) in responses {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut data = Vec::new();
            loop {
                let mut buf = [0; 4096];
                let len = stream.read(&mut buf).await.unwrap();
                assert!(len > 0);
                data.extend_from_slice(&buf[..len]);
                let text = String::from_utf8_lossy(&data);
                if let Some((headers, payload)) = text.split_once("\r\n\r\n") {
                    let length = headers
                        .to_lowercase()
                        .lines()
                        .find_map(|s| s.strip_prefix("content-length: ")?.parse::<usize>().ok())
                        .unwrap_or(0);
                    if payload.len() >= length {
                        assert!(text.contains(expected));
                        break;
                    }
                }
            }
            let response = format!("HTTP/1.1 {status} Test\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",body.to_string().len());
            stream.write_all(response.as_bytes()).await.unwrap();
        }
    });
    (root, task)
}

#[tokio::test]
async fn guest_needs_no_connection() {
    assert!(cached_identity(None).unwrap().is_none());
    let result = request::<Profile>("invalid", &mut None, Request::Profile).await;
    assert!(matches!(result, Ok(None)));
}

#[tokio::test]
async fn restore_rotate_retry_and_logout() {
    vault::save(Some("initial")).unwrap();
    let before_migration = cached_identity(None).unwrap().unwrap();
    assert!(before_migration.nickname.is_none() && before_migration.customer_no.is_empty());
    let (root,task) = mock(vec![
        ("initial",200,json!({"access_token":"first","refresh_token":"rotated","expires_in":1800})),
        ("Bearer first",200,json!({"success":true,"data":{"customerNo":"abc","nickname":"before","eduVerified":false}})),
        ("Bearer first",401,json!({})),
        ("rotated",200,json!({"access_token":"second","refresh_token":"latest","expires_in":1800})),
        ("Bearer second",200,json!({"success":true,"data":{"customerNo":"abc","eduVerified":false,"internal":"hidden"}})),
        ("PATCH /api/v1/zongren/app/me ",200,json!({"success":true,"data":{"customerNo":"abc","eduVerified":false,"nickname":"Alice"}})),
        ("GET /api/v1/zongren/app/me/devices ",200,json!({"success":true,"data":[{"currentDevice":true,"online":true}]})),
        ("latest",200,json!({"success":true})),
    ]).await;
    let mut session = None;
    let restored = request_profile(&root, &mut session, Request::Profile)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(restored.customer_no, "abc");
    assert_eq!(load_credential().unwrap().unwrap().refresh_token, "rotated");
    assert_eq!(
        cached_identity(None).unwrap().unwrap().nickname.as_deref(),
        Some("before")
    );
    let profile = request::<Profile>(&root, &mut session, Request::Profile)
        .await
        .unwrap()
        .unwrap();
    assert!(!serde_json::to_value(profile)
        .unwrap()
        .as_object()
        .unwrap()
        .contains_key("internal"));
    assert_eq!(load_credential().unwrap().unwrap().refresh_token, "latest");
    assert_eq!(
        cached_identity(None).unwrap().unwrap().nickname.as_deref(),
        Some("before")
    );
    let updated = request_profile(&root, &mut session, Request::Nickname("Alice"))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(updated.nickname.as_deref(), Some("Alice"));
    let identity = serde_json::to_value(cached_identity(None).unwrap()).unwrap();
    assert_eq!(identity, json!({"nickname":"Alice","customerNo":"abc"}));
    let devices = request::<Vec<DeviceSession>>(&root, &mut session, Request::Devices)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        serde_json::to_value(group_devices(&devices)).unwrap()[0]["currentDevice"],
        true
    );
    assert!(logout(&root, &mut session).await.unwrap());
    assert!(session.is_none() && vault::load().unwrap().is_none());
    assert!(cached_identity(None).unwrap().is_none());
    task.await.unwrap();
}

#[tokio::test]
async fn password_change_sends_only_password_and_returns_profile() {
    let (root, task) = mock(vec![
        (r#"{"password":"test-only-password"}"#, 200, json!({"success":true,"data":{
            "customerNo":"abc", "nickname":"Reader", "eduVerified":false, "passwordConfigured":true
        }})),
        (r#"{"password":"test-only-password"}"#, 400, json!({"error":"private-server-text"})),
    ]).await;
    let mut session = Some(Session {
        access: "test-only".into(),
        refresh: "refresh".into(),
        renew_at: Instant::now() + Duration::from_secs(60),
        identity: None,
    });
    let profile = change_password(&root, &mut session, "test-only-password")
        .await
        .unwrap();
    assert!(profile.password_configured);
    let result = change_password(&root, &mut session, "test-only-password").await;
    assert!(matches!(result, Err("保存密码失败，请稍后重试。")));
    task.await.unwrap();
}

#[tokio::test]
async fn invalid_password_does_not_contact_server() {
    for password in [
        "short".to_owned(),
        "trailing-space ".to_owned(),
        "\u{feff}hidden-space".to_owned(),
        "密".repeat(25),
    ] {
        assert!(change_password("invalid", &mut None, &password)
            .await
            .is_err_and(|message| message.contains("密码")));
    }
    assert!(matches!(
        change_password("invalid", &mut None, &"密".repeat(24)).await,
        Err(EXPIRED)
    ));
}

#[test]
fn device_sessions_group_by_real_device_and_keep_current_first() {
    let sessions = serde_json::from_value::<Vec<DeviceSession>>(json!([
        {"appCode":"smart_reader","channel":"desktop","deviceId":"this-mac","deviceName":"desktop-this-mac","sessionId":"older","platform":"macOS","lastActiveAt":"2026-12-17T21:00:20.125Z","online":false,"currentDevice":false},
        {"appCode":"smart_reader","channel":"desktop","deviceId":"this-mac","deviceName":"desktop-this-mac","sessionId":"current","platform":"Desktop","lastActiveAt":"2026-12-17T21:00:20Z","online":true,"currentDevice":true},
        {"appCode":"smart_reader","channel":"desktop","deviceId":"other-mac","deviceName":"Family Mac","platform":"macOS","lastActiveAt":"2026-12-18T00:00:20Z","online":true,"currentDevice":false},
        {"appCode":"smart_reader","channel":"desktop","deviceId":"other-mac","deviceName":"Old Family Mac name","platform":"macOS","lastActiveAt":"2026-12-17T20:00:20Z","online":false,"currentDevice":false},
        {"appCode":"smart_reader","channel":"web","deviceId":"this-mac","deviceName":"Chrome","platform":"Custom User Agent","lastActiveAt":"2026-12-17T20:00:20Z","online":false,"currentDevice":false},
        {"appCode":"another_app","channel":"desktop","deviceId":"this-mac","deviceName":"Work Mac","platform":"macOS","lastActiveAt":"2026-12-17T19:00:20Z","online":false,"currentDevice":false}
    ])).unwrap();
    let result = serde_json::to_value(group_devices(&sessions)).unwrap();
    let devices = result.as_array().unwrap();
    assert_eq!(devices.len(), 4);
    let current = &devices[0];
    assert_eq!(current["currentDevice"], true);
    assert_eq!(current["online"], true);
    assert!(current["deviceName"].is_null());
    assert!(current["platform"].is_string());
    assert_eq!(current["lastActiveAt"], "2026-12-17T21:00:20.125Z");
    assert_eq!(devices[1]["deviceName"], "Family Mac");
    assert_eq!(devices[2]["deviceName"], "Chrome");
    assert!(devices[2]["platform"].is_null());
    assert_eq!(devices[3]["deviceName"], "Work Mac");
    assert!(devices
        .iter()
        .all(|device| device.get("deviceId").is_none() && device.get("sessionId").is_none()));
}

#[test]
fn missing_and_default_device_ids_are_never_guessed() {
    let raw = json!([
        {"appCode":"smart_reader","channel":"desktop","deviceId":"default","online":false,"currentDevice":false},
        {"appCode":"smart_reader","channel":"desktop","deviceId":"default","online":false,"currentDevice":false},
        {"appCode":"smart_reader","channel":"web","online":false,"currentDevice":false},
        {"appCode":"smart_reader","channel":"web","deviceId":" ","online":false,"currentDevice":false}
    ]);
    let sessions = serde_json::from_value::<Vec<DeviceSession>>(raw).unwrap();
    assert_eq!(group_devices(&sessions).len(), 4);
}

#[tokio::test]
async fn offline_preserves_session_until_local_logout() {
    vault::save(Some("saved")).unwrap();
    let mut session = None;
    assert!(matches!(
        request::<Profile>("invalid", &mut session, Request::Profile).await,
        Err(NETWORK)
    ));
    assert!(vault::load().unwrap().is_some());
    assert!(!logout("invalid", &mut session).await.unwrap());
    assert!(vault::load().unwrap().is_none());
}

#[tokio::test]
async fn corrupt_cached_credentials_can_be_cleared() {
    vault::save(Some("{incomplete")).unwrap();
    assert!(matches!(cached_identity(None), Err(INVALID_CREDENTIAL)));
    assert!(!logout("invalid", &mut None).await.unwrap());
    assert!(cached_identity(None).unwrap().is_none());
}

#[tokio::test]
async fn rejected_refresh_returns_to_guest() {
    vault::save(Some("expired")).unwrap();
    let (root, task) = mock(vec![("expired", 400, json!({"error":"invalid_grant"}))]).await;
    assert!(matches!(
        request::<Profile>(&root, &mut None, Request::Profile).await,
        Ok(None)
    ));
    assert!(vault::load().unwrap().is_none());
    task.await.unwrap();
}
