use std::process::Command;

pub(crate) fn open_browser(url: &str) -> Result<(), &'static str> {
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
        .arg(url)
        .output()
        .ok()
        .filter(|r| r.status.success())
        .map(|_| ())
        .ok_or("无法打开系统浏览器，请检查默认浏览器设置。")
}
