use serde::{Deserialize, Serialize};
use std::{cmp::Reverse, collections::HashMap};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct DeviceSession {
    app_code: Option<String>,
    channel: Option<String>,
    device_id: Option<String>,
    device_name: Option<String>,
    platform: Option<String>,
    current_device: bool,
    online: bool,
    last_active_at: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Device {
    device_name: Option<String>,
    channel: Option<String>,
    platform: Option<String>,
    current_device: bool,
    online: bool,
    last_active_at: Option<String>,
}

impl DeviceSession {
    fn key(&self) -> Option<(&str, &str, &str)> {
        let app = nonempty(self.app_code.as_deref())?;
        let channel = nonempty(self.channel.as_deref())?;
        let id = nonempty(self.device_id.as_deref())?;
        // 宗人会将未提供的设备标识统一写成 default。
        (!id.eq_ignore_ascii_case("default")).then_some((app, channel, id))
    }

    fn display_name(&self) -> Option<String> {
        let name = nonempty(self.device_name.as_deref())?;
        if let (Some(channel), Some(id)) = (self.channel.as_deref(), self.device_id.as_deref()) {
            if name
                .strip_prefix(channel)
                .and_then(|suffix| suffix.strip_prefix('-'))
                == Some(id)
            {
                return None;
            }
        }
        Some(name.to_owned())
    }

    fn display_platform(&self) -> Option<String> {
        // 宗人也可能在 platform 中返回用户代理原文。界面只展示可识别的系统名称。
        let known = match self
            .platform
            .as_deref()
            .unwrap_or_default()
            .trim()
            .to_ascii_lowercase()
            .as_str()
        {
            "macos" => Some("macOS"),
            "windows" => Some("Windows"),
            "linux" => Some("Linux"),
            "ios" => Some("iOS"),
            "android" => Some("Android"),
            _ => None,
        };
        let platform = match (known, self.current_device) {
            (None, true) => match std::env::consts::OS {
                "macos" => "macOS",
                "windows" => "Windows",
                "linux" => "Linux",
                other => other,
            },
            (None, false) => return None,
            (Some(platform), _) => platform,
        };
        Some(platform.to_owned())
    }
}

fn nonempty(value: Option<&str>) -> Option<&str> {
    value.map(str::trim).filter(|value| !value.is_empty())
}

fn activity(value: Option<&str>) -> Option<OffsetDateTime> {
    value.and_then(|value| OffsetDateTime::parse(value, &Rfc3339).ok())
}

pub(super) fn group_devices(sessions: &[DeviceSession]) -> Vec<Device> {
    let mut sessions: Vec<_> = sessions.iter().collect();
    sessions.sort_by_cached_key(|session| {
        Reverse((
            session.current_device,
            session.online,
            activity(session.last_active_at.as_deref()),
        ))
    });

    let mut devices: Vec<Device> = Vec::new();
    let mut by_device: HashMap<_, usize> = HashMap::new();
    for session in sessions {
        if let Some(key) = session.key() {
            if let Some(index) = by_device.get(&key) {
                let device = &mut devices[*index];
                if activity(session.last_active_at.as_deref())
                    > activity(device.last_active_at.as_deref())
                {
                    device.last_active_at.clone_from(&session.last_active_at);
                }
                if device.platform.is_none() {
                    device.platform = session.display_platform();
                }
                continue;
            }
            by_device.insert(key, devices.len());
        }
        devices.push(Device {
            device_name: session.display_name(),
            channel: nonempty(session.channel.as_deref()).map(str::to_owned),
            platform: session.display_platform(),
            current_device: session.current_device,
            online: session.online,
            last_active_at: session.last_active_at.clone(),
        });
    }
    devices
}
