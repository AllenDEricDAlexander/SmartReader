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
async fn cold_start_and_sidebar_remounts_never_access_saved_credentials() {
    // Simulate process restarts with an absent, legacy, current or corrupt item.
    let saved = serde_json::to_string(&json!({
        "refresh_token": "fixture",
        "identity": {"nickname": "Reader", "customerNo": "abc"}
    }))
    .unwrap();
    for value in [None, Some("legacy"), Some(saved.as_str()), Some("{bad")] {
        vault::save(value).unwrap();
        let before = vault::accesses();
        vault::deny(true);
        for _ in 0..3 {
            let account = Account::default();
            for _ in 0..4 {
                assert!(account.session.lock().await.identity().is_none());
            }
        }
        assert_eq!(vault::accesses(), before);
        vault::deny(false);
    }
}

#[tokio::test]
async fn guest_opens_account_repeatedly_with_one_lookup_and_no_writes_or_network() {
    let mut session = SessionState::default();
    assert!(session.identity().is_none());
    assert_eq!(vault::accesses(), (0, 0));
    for _ in 0..3 {
        let result = request::<Profile>("invalid", &mut session, Request::Profile).await;
        assert!(matches!(result, Ok(None)));
    }
    assert!(logout("invalid", &mut session).await.unwrap());
    assert_eq!(vault::accesses(), (1, 0));
}

#[tokio::test]
async fn denied_access_requires_an_explicit_retry_and_does_not_clear_the_credential() {
    vault::save(Some("legacy")).unwrap();
    vault::deny(true);
    let mut session = SessionState::default();
    assert!(request_profile("invalid", &mut session, Request::Profile)
        .await
        .is_err());
    assert!(session.identity().is_none());
    assert_eq!(vault::accesses(), (1, 1));
    vault::deny(false);
    session.restore_if_needed().unwrap();
    assert!(session.refresh_token() == Some("legacy"));
    assert_eq!(vault::accesses(), (2, 1));
}

#[tokio::test]
async fn restore_rotate_retry_and_logout() {
    vault::save(Some("initial")).unwrap();
    let mut session = SessionState::default();
    assert!(session.identity().is_none());
    assert_eq!(vault::accesses(), (0, 1));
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
    let restored = request_profile(&root, &mut session, Request::Profile)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(restored.customer_no, "abc");
    assert_eq!(vault::accesses(), (1, 2));
    assert!(load_credential().unwrap().unwrap().refresh_token == "rotated");
    assert_eq!(
        session.identity().unwrap().nickname.as_deref(),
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
    assert!(load_credential().unwrap().unwrap().refresh_token == "latest");
    assert_eq!(
        session.identity().unwrap().nickname.as_deref(),
        Some("before")
    );
    let before_profile_edit = vault::accesses();
    let updated = request_profile(&root, &mut session, Request::Nickname("Alice"))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(updated.nickname.as_deref(), Some("Alice"));
    assert_eq!(vault::accesses(), before_profile_edit);
    let identity = serde_json::to_value(session.identity()).unwrap();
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
    assert!(session.identity().is_none() && vault::load().unwrap().is_none());
    let after_logout = vault::accesses();
    assert!(request_profile("invalid", &mut session, Request::Profile)
        .await
        .unwrap()
        .is_none());
    assert_eq!(vault::accesses(), after_logout);
    task.await.unwrap();
}

#[tokio::test]
async fn denied_rotation_write_retries_only_the_new_credential_without_reusing_the_old_one() {
    vault::save(Some("initial")).unwrap();
    let mut state = SessionState::default();
    state.restore_if_needed().unwrap();
    let (root, task) = mock(vec![
        (
            "initial",
            200,
            json!({"access_token":"fresh","refresh_token":"rotated","expires_in":1800}),
        ),
        (
            "Bearer fresh",
            200,
            json!({"success":true,"data":{"customerNo":"abc","eduVerified":false}}),
        ),
    ])
    .await;
    vault::deny(true);
    assert!(matches!(
        request_profile(&root, &mut state, Request::Profile).await,
        Err(SAVE_PENDING)
    ));
    assert!(state.refresh_token() == Some("rotated"));
    assert!(state.identity().is_none());
    assert_eq!(vault::accesses(), (1, 2));
    vault::deny(false);
    assert!(request_profile(&root, &mut state, Request::Profile)
        .await
        .unwrap()
        .is_some());
    assert_eq!(vault::accesses(), (1, 3));
    assert!(load_credential().unwrap().unwrap().refresh_token == "rotated");
    task.await.unwrap();
}

#[tokio::test]
async fn logout_after_a_denied_rotation_revokes_the_new_token_without_a_second_lookup() {
    vault::save(Some("initial")).unwrap();
    let mut state = SessionState::default();
    state.restore_if_needed().unwrap();
    let (root, task) = mock(vec![
        (
            "initial",
            200,
            json!({"access_token":"fresh","refresh_token":"rotated","expires_in":1800}),
        ),
        ("rotated", 200, json!({"success":true})),
    ])
    .await;
    vault::deny(true);
    assert!(matches!(renew(&root, &mut state).await, Err(SAVE_PENDING)));
    vault::deny(false);
    assert!(logout(&root, &mut state).await.unwrap());
    assert!(state.refresh_token().is_none());
    assert_eq!(vault::accesses(), (1, 3));
    assert!(vault::load().unwrap().is_none());
    task.await.unwrap();
}

#[tokio::test]
async fn unchanged_refresh_token_and_profile_changes_do_not_touch_the_vault_again() {
    vault::save(Some("same")).unwrap();
    let mut state = SessionState::default();
    state.restore_if_needed().unwrap();
    let (root, task) = mock(vec![
        ("same", 200, json!({"access_token":"fresh","refresh_token":"same","expires_in":1800})),
        ("Bearer fresh", 200, json!({"success":true,"data":{"customerNo":"abc","nickname":"Reader","eduVerified":false}})),
    ]).await;
    vault::deny(true);
    assert!(request_profile(&root, &mut state, Request::Profile)
        .await
        .unwrap()
        .is_some());
    assert_eq!(
        state.identity().unwrap().nickname.as_deref(),
        Some("Reader")
    );
    assert_eq!(vault::accesses(), (1, 1));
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
    let mut session = SessionState::Active {
        session: Session {
            access: "test-only".into(),
            refresh: "refresh".into(),
            renew_at: Instant::now() + Duration::from_secs(60),
            identity: None,
        },
        pending_save: false,
    };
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
        assert!(
            change_password("invalid", &mut SessionState::default(), &password)
                .await
                .is_err_and(|message| message.contains("密码"))
        );
    }
    assert!(matches!(
        change_password("invalid", &mut SessionState::default(), &"密".repeat(24)).await,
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
    let mut session = SessionState::default();
    assert!(matches!(
        request::<Profile>("invalid", &mut session, Request::Profile).await,
        Err(NETWORK)
    ));
    assert!(matches!(
        request::<Profile>("invalid", &mut session, Request::Profile).await,
        Err(NETWORK)
    ));
    assert_eq!(vault::accesses(), (1, 1));
    assert!(session.refresh_token() == Some("saved"));
    assert!(!logout("invalid", &mut session).await.unwrap());
    assert_eq!(vault::accesses(), (1, 2));
    assert!(vault::load().unwrap().is_none());
}

#[tokio::test]
async fn corrupt_cached_credentials_can_be_cleared() {
    vault::save(Some("{incomplete")).unwrap();
    let mut session = SessionState::default();
    assert!(session.identity().is_none());
    assert!(matches!(
        session.restore_if_needed(),
        Err(INVALID_CREDENTIAL)
    ));
    assert_eq!(vault::accesses(), (1, 1));
    assert!(!logout("invalid", &mut session).await.unwrap());
    assert_eq!(vault::accesses(), (1, 2));
    assert!(session.identity().is_none());
    assert!(vault::load().unwrap().is_none());
}

#[tokio::test]
async fn rejected_refresh_returns_to_guest() {
    let mut session = SessionState::default();
    vault::save(Some("expired")).unwrap();
    let (root, task) = mock(vec![("expired", 400, json!({"error":"invalid_grant"}))]).await;
    assert!(matches!(
        request::<Profile>(&root, &mut session, Request::Profile).await,
        Ok(None)
    ));
    assert!(vault::load().unwrap().is_none());
    task.await.unwrap();
}
