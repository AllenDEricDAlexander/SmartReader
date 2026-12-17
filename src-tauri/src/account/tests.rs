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
    let result = request::<Profile>("invalid", &mut None, Request::Profile).await;
    assert!(matches!(result, Ok(None)));
}

#[tokio::test]
async fn restore_rotate_retry_and_logout() {
    vault::save(Some("initial")).unwrap();
    let (root,task) = mock(vec![
        ("initial",200,json!({"access_token":"first","refresh_token":"rotated","expires_in":1800})),
        ("Bearer first",200,json!({"success":true,"data":{"customerNo":"abc","eduVerified":false}})),
        ("Bearer first",401,json!({})),
        ("rotated",200,json!({"access_token":"second","refresh_token":"latest","expires_in":1800})),
        ("Bearer second",200,json!({"success":true,"data":{"customerNo":"abc","eduVerified":false,"internal":"hidden"}})),
        ("PATCH /api/v1/zongren/app/me ",200,json!({"success":true,"data":{"customerNo":"abc","eduVerified":false,"nickname":"Alice"}})),
        ("GET /api/v1/zongren/app/me/devices ",200,json!({"success":true,"data":[{"currentDevice":true,"online":true}]})),
        ("latest",200,json!({"success":true})),
    ]).await;
    let mut session = None;
    let restored = request::<Profile>(&root, &mut session, Request::Profile)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(restored.customer_no, "abc");
    assert_eq!(vault::load().unwrap().as_deref(), Some("rotated"));
    let profile = request::<Profile>(&root, &mut session, Request::Profile)
        .await
        .unwrap()
        .unwrap();
    assert!(!serde_json::to_value(profile)
        .unwrap()
        .as_object()
        .unwrap()
        .contains_key("internal"));
    assert_eq!(vault::load().unwrap().as_deref(), Some("latest"));
    let updated = request::<Profile>(&root, &mut session, Request::Nickname("Alice"))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(updated.nickname.as_deref(), Some("Alice"));
    let devices = request::<Vec<Device>>(&root, &mut session, Request::Devices)
        .await
        .unwrap()
        .unwrap();
    assert!(devices[0].current_device);
    assert!(logout(&root, &mut session).await.unwrap());
    assert!(session.is_none() && vault::load().unwrap().is_none());
    task.await.unwrap();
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
