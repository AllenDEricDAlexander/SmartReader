import {Globe, Laptop, RefreshCw, Smartphone} from 'lucide-react';

export type Device = {
    deviceName: string | null;
    channel: string | null;
    platform: string | null;
    currentDevice: boolean;
    online: boolean;
    lastActiveAt: string | null;
};

const dateFormat = new Intl.DateTimeFormat('zh-CN', {dateStyle: 'medium', timeStyle: 'short'});

function DeviceRow({device}: {device: Device}) {
    const mobile = device.channel === 'mobile';
    const web = device.channel === 'web';
    const Icon = mobile ? Smartphone : web ? Globe : Laptop;
    const kind = mobile ? '移动端' : web ? '网页端' : device.channel === 'desktop' ? '桌面端' : '设备';
    const platform = device.platform;
    const name = device.deviceName || (platform ? `${platform} · ${kind}` : kind);
    const time = Date.parse(device.lastActiveAt ?? '');
    return <li>
        <Icon aria-hidden="true" size={19}/>
        <div>
            <strong>{name}</strong>
            <p className="account-description">{Number.isFinite(time) ? `最近活跃于 ${dateFormat.format(time)}` : '暂无活跃时间'}</p>
        </div>
        <span className={device.currentDevice ? 'is-current' : device.online ? 'is-online' : ''}>
            {device.currentDevice ? '当前设备' : device.online ? '在线' : '离线'}
        </span>
    </li>;
}

export function Devices({devices, loading, refresh}: {
    devices: Device[] | null;
    loading: boolean;
    refresh(): void;
}) {
    return <section className="account-devices" aria-label="设备列表">
        <div>
            <span aria-live="polite">{loading ? '正在读取设备…' : devices ? `共 ${devices.length} 台设备` : '暂时无法读取设备'}</span>
            <button type="button" onClick={refresh} disabled={loading}><RefreshCw size={13}/>刷新</button>
        </div>
        {devices?.length === 0 && <p className="account-description">暂无登录设备。</p>}
        {!!devices?.length && <ul>{devices.map((device, index) => <DeviceRow key={index} device={device}/>)}</ul>}
    </section>;
}
