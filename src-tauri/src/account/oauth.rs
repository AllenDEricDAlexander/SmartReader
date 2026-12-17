use super::{Result, CLIENT_ID, ROOT};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use reqwest::Url;
use sha2::{Digest, Sha256};
use std::{path::Path, process::Command, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    net::{TcpListener, TcpStream},
    time::timeout,
};

const CALLBACK_ERROR: &str = "无法接收本机登录回调，请重试。";

fn random_string() -> Result<String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|_| "无法初始化登录。")?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

fn challenge(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

fn device_id(dir: &Path) -> Result<String> {
    let path = dir.join("account-device-id");
    if let Ok(id) = std::fs::read_to_string(&path) {
        if id.len() == 43 && URL_SAFE_NO_PAD.decode(&id).is_ok() {
            return Ok(id);
        }
    }
    let id = random_string()?;
    std::fs::create_dir_all(dir)
        .and_then(|_| std::fs::write(path, &id))
        .map_err(|_| "无法保存本机设备标识。")?;
    Ok(id)
}

fn authorize_url(redirect: &str, state: &str, verifier: &str, device: &str) -> Url {
    let mut url = Url::parse(&format!("{ROOT}/oauth2/authorize")).unwrap();
    url.query_pairs_mut().extend_pairs([
        ("response_type", "code"),
        ("client_id", CLIENT_ID),
        ("redirect_uri", redirect),
        ("code_challenge", &challenge(verifier)),
        ("code_challenge_method", "S256"),
        ("state", state),
        ("scope", "openid profile email phone offline_access"),
        ("channel", "desktop"),
        ("device_id", device),
        ("locale", "zh-CN"),
    ]);
    url
}

fn open_browser(url: Url) -> Result<()> {
    #[cfg(target_os = "macos")]
    let mut command = Command::new("/usr/bin/open");
    #[cfg(target_os = "windows")]
    let mut command = {
        let mut command = Command::new("rundll32.exe");
        command.arg("url.dll,FileProtocolHandler");
        command
    };
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let mut command = Command::new("xdg-open");
    command
        .arg(url.as_str())
        .output()
        .ok()
        .filter(|r| r.status.success())
        .map(|_| ())
        .ok_or("无法打开系统浏览器，请检查默认浏览器设置。")
}

fn parse_callback(line: &str, expected: &str) -> Option<Result<String>> {
    let query = line
        .strip_prefix("GET /callback?")?
        .strip_suffix(" HTTP/1.1\r\n")?;
    let mut state = None;
    let mut code = None;
    let mut denied = false;
    for (key, value) in reqwest::Url::parse(&format!("http://127.0.0.1/?{query}"))
        .ok()?
        .query_pairs()
    {
        match key.as_ref() {
            "state" if state.is_none() => state = Some(value.into_owned()),
            "code" if code.is_none() => code = Some(value.into_owned()),
            "state" | "code" => return None,
            "error" => denied = true,
            _ => {}
        }
    }
    if state.as_deref() != Some(expected) {
        return None;
    }
    if denied {
        return Some(Err("未获得授权，请重新登录。"));
    }
    code.filter(|s| !s.is_empty()).map(Ok)
}

async fn receive(stream: &mut TcpStream, state: &str) -> Option<Result<String>> {
    use tokio::io::AsyncReadExt;
    let mut reader = BufReader::new(stream.take(16384));
    let mut line = String::new();
    reader.read_line(&mut line).await.ok()?;
    let result = parse_callback(&line, state);
    loop {
        line.clear();
        if reader.read_line(&mut line).await.ok()? == 0 {
            return None;
        }
        if line == "\r\n" {
            break;
        }
    }
    let (status, text) = match &result {
        Some(Ok(_)) => ("200 OK", "已收到授权，请返回 SmartReader 查看登录结果。"),
        Some(Err(_)) => ("200 OK", "授权未完成，请返回 SmartReader 重试。"),
        None => ("400 Bad Request", "无效的登录回调。"),
    };
    let reply = format!("HTTP/1.1 {status}\r\nContent-Type: text/plain; charset=utf-8\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{text}", text.len());
    let _ = stream.write_all(reply.as_bytes()).await;
    result
}

pub(super) async fn authorize(dir: &Path) -> Result<serde_json::Value> {
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|_| CALLBACK_ERROR)?;
    let redirect = format!(
        "http://{}/callback",
        listener.local_addr().map_err(|_| CALLBACK_ERROR)?
    );
    let verifier = random_string()?;
    let state = random_string()?;
    let url = authorize_url(&redirect, &state, &verifier, &device_id(dir)?);
    tokio::task::spawn_blocking(move || open_browser(url))
        .await
        .map_err(|_| CALLBACK_ERROR)??;
    let code = timeout(Duration::from_secs(300), async {
        loop {
            let (mut stream, _) = listener.accept().await.map_err(|_| CALLBACK_ERROR)?;
            if let Ok(Some(result)) =
                timeout(Duration::from_secs(3), receive(&mut stream, &state)).await
            {
                return result;
            }
        }
    })
    .await
    .map_err(|_| "登录已超时，请重试。")??;
    Ok(serde_json::json!({
        "grant_type": "authorization_code", "client_id": CLIENT_ID,
        "redirect_uri": redirect, "code_verifier": verifier, "code": code
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn s256_matches_rfc7636_and_keeps_verifier_private() {
        let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
        assert_eq!(
            challenge(verifier),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
        let url = authorize_url("http://127.0.0.1:1234/callback", "nonce", verifier, "test");
        assert!(!url.as_str().contains(verifier));
        assert!(url.as_str().contains("channel=desktop"));
        assert_ne!(random_string().unwrap(), random_string().unwrap());
    }

    #[test]
    fn callback_requires_unique_matching_state_and_code() {
        for query in [
            "code=a",
            "state=y&code=a",
            "state=x&state=x&code=a",
            "state=x&code=a&code=b",
            "state=x&code=",
        ] {
            assert!(parse_callback(&format!("GET /callback?{query} HTTP/1.1\r\n"), "x").is_none());
        }
        assert!(
            parse_callback("GET /callback?state=x&error=denied HTTP/1.1\r\n", "x")
                .unwrap()
                .is_err()
        );
    }

    #[tokio::test]
    async fn local_callback_does_not_echo_code() {
        use tokio::io::AsyncReadExt;
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut browser = TcpStream::connect(listener.local_addr().unwrap())
            .await
            .unwrap();
        let (mut app, _) = listener.accept().await.unwrap();
        browser
            .write_all(
                b"GET /callback?state=x&code=example%2Bcode HTTP/1.1\r\nHost: localhost\r\n\r\n",
            )
            .await
            .unwrap();
        assert_eq!(
            receive(&mut app, "x").await.unwrap().unwrap(),
            "example+code"
        );
        drop(app);
        let mut reply = String::new();
        browser.read_to_string(&mut reply).await.unwrap();
        assert!(reply.contains("200 OK") && !reply.contains("example"));
    }
}
