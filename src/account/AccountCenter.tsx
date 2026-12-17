import {invoke} from '@tauri-apps/api/core';
import {ArrowUpRight, ChevronDown, Laptop, UserRound} from 'lucide-react';
import {type FormEvent, useCallback, useEffect, useRef, useState} from 'react';
import {LibraryDialog} from '../library/LibraryDialog';
import {isTauriRuntimeAvailable} from '../platform/tauriRuntime';
import './accountCenter.css';

type Profile = {
    customerNo: string;
    nickname: string | null;
    email: string | null;
    phoneE164: string | null;
    eduVerified: boolean;
};

type Device = {
    deviceName: string | null;
    channel: string | null;
    currentDevice: boolean;
    online: boolean;
    lastActiveAt: string | null;
};

type Action = 'profile' | 'login' | 'cancel' | 'save' | 'devices' | 'logout';

function deviceLabel(device: Device) {
    if (device.deviceName) return device.deviceName;
    switch (device.channel) {
        case 'desktop': return '桌面端';
        case 'mobile': return '移动端';
        case 'web': return '网页端';
        default: return '未知设备';
    }
}

function lastActiveLabel(value: string | null) {
    if (!value) return null;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return null;
    return new Intl.DateTimeFormat('zh-CN', {dateStyle: 'medium', timeStyle: 'short'}).format(date);
}

export function AccountCenter() {
    const [open, setOpen] = useState(false);
    if (!isTauriRuntimeAvailable()) return null;

    return <>
        <button type="button" className="home-sidebar-action" aria-label="用户中心" title="用户中心"
                aria-haspopup="dialog" onClick={() => setOpen(true)}>
            <UserRound size={16} aria-hidden="true"/>
            <span className="home-nav-label">用户中心</span>
        </button>
        {open && <AccountDialog onClose={() => setOpen(false)}/>}
    </>;
}

function AccountDialog({onClose}: {onClose(): void}) {
    const [profile, setProfile] = useState<Profile | null>();
    const [nickname, setNickname] = useState('');
    const [devices, setDevices] = useState<Device[] | null>(null);
    const [pending, setPending] = useState<Action | null>('profile');
    const [error, setError] = useState<string | null>(null);
    const [status, setStatus] = useState<string | null>(null);
    const active = useRef<{action: Action} | null>(null);
    const primaryButton = useRef<HTMLButtonElement>(null);

    const receiveProfile = useCallback((next: Profile | null) => {
        setProfile(next);
        setNickname(next?.nickname ?? '');
    }, []);

    const perform = useCallback(async <T,>(
        action: Action, task: () => Promise<T>, done: (value: T) => void, fallback: string,
    ) => {
        const current = active.current;
        if (current && (action !== 'cancel' || current.action !== 'login')) return;
        const request = {action};
        active.current = request;
        setPending(action);
        setError(null);
        setStatus(null);
        try {
            const result = await task();
            if (active.current === request) done(result);
        } catch (reason) {
            if (active.current === request) setError(typeof reason === 'string' && reason ? reason : fallback);
        } finally {
            if (active.current === request) {
                active.current = null;
                setPending(null);
            }
        }
    }, []);

    const loadProfile = useCallback(() => perform(
        'profile', () => invoke<Profile | null>('account_profile'), receiveProfile, '读取账号失败，请重试。',
    ), [perform, receiveProfile]);

    useEffect(() => {
        void loadProfile();
        return () => {
            if (active.current?.action === 'login') void invoke('account_cancel_login').catch(() => undefined);
            active.current = null;
        };
    }, [loadProfile]);

    useEffect(() => {
        if (document.activeElement === document.body) primaryButton.current?.focus();
    }, [pending]);

    const login = () => perform(
        'login', () => invoke<Profile>('account_login'), receiveProfile, '登录失败，请重试。',
    );

    const cancelLogin = (close: boolean) => perform('cancel', async () => {
        await invoke('account_cancel_login');
        if (close) return null;
        return invoke<Profile | null>('account_profile');
    }, (next) => {
        if (close) onClose();
        else receiveProfile(next);
    }, '取消登录失败，请重试。');

    const requestClose = () => {
        if (active.current?.action === 'login') void cancelLogin(true);
        else if (active.current?.action !== 'cancel') onClose();
    };

    const saveNickname = (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        const value = nickname.trim();
        if (!value || value === profile?.nickname) return;
        void perform('save', () => invoke<Profile>('account_update', {nickname: value}), (next) => {
            receiveProfile(next);
            setStatus('昵称已保存。');
        }, '保存昵称失败，请重试。');
    };

    const loadDevices = () => perform(
        'devices', () => invoke<Device[]>('account_devices'), setDevices, '读取登录设备失败，请重试。',
    );

    const logout = () => perform('logout', () => invoke<boolean>('account_logout'), (confirmed) => {
        receiveProfile(null);
        setDevices(null);
        setStatus(confirmed ? '已退出登录。' : '本机已退出，暂未确认服务端会话是否结束。');
    }, '退出登录失败，请重试。');

    return <LibraryDialog title="用户中心" busy={pending === 'cancel'} onClose={requestClose}>
        <p className="account-environment">宗人 · 内网测试环境</p>
        {error && <p className="account-feedback" role="alert">{error}</p>}
        {status && <p className="account-feedback" role="status">{status}</p>}
        {profile === undefined ? (
            <>
                <p className="account-description" role={pending === 'profile' ? 'status' : undefined}>
                    {pending === 'profile' ? '正在检查登录状态…' : '暂时无法确认登录状态。你可以继续使用本地功能。'}
                </p>
                <footer className="library-dialog-actions account-actions">
                    {pending !== 'profile' && <>
                        <button type="button" disabled={pending !== null} onClick={() => void logout()}>
                            {pending === 'logout' ? '正在退出…' : '退出本机登录'}
                        </button>
                        <button type="button" className="library-primary" disabled={pending !== null}
                                onClick={() => void loadProfile()}>重试</button>
                    </>}
                    <button type="button" onClick={requestClose}>继续使用</button>
                </footer>
            </>
        ) : profile === null ? (
            <>
                <div className="account-identity">
                    <div className="account-avatar"><UserRound size={22} aria-hidden="true"/></div>
                    <div>
                        <strong>{pending === 'login' ? '等待浏览器授权' : '登录宗人账号'}</strong>
                        <p className="account-description" role={pending === 'login' ? 'status' : undefined}>
                            {pending === 'login'
                                ? '请在系统浏览器完成登录或注册，随后返回 SmartReader。'
                                : '登录后可查看账号资料和登录设备。PDF、文献和笔记仍保存在本机。'}
                        </p>
                    </div>
                </div>
                <footer className="library-dialog-actions account-actions">
                    {pending === 'login' || pending === 'cancel'
                        ? <button type="button" ref={primaryButton} disabled={pending === 'cancel'} onClick={() => void cancelLogin(false)}>
                            {pending === 'cancel' ? '正在取消…' : '取消登录'}
                        </button>
                        : <>
                            <button type="button" onClick={requestClose}>继续使用</button>
                            <button type="button" ref={primaryButton} className="library-primary" disabled={pending !== null}
                                    onClick={() => void login()}>在浏览器登录 <ArrowUpRight size={14} aria-hidden="true"/></button>
                        </>}
                </footer>
            </>
        ) : (
            <>
                <div className="account-identity">
                    <div className="account-avatar"><UserRound size={22} aria-hidden="true"/></div>
                    <div>
                        <strong>{profile.nickname || '宗人账号'}</strong>
                        <p className="account-description">账号 {profile.customerNo}</p>
                    </div>
                </div>
                <form className="account-nickname" onSubmit={saveNickname}>
                    <label>
                        <span>昵称</span>
                        <input value={nickname} maxLength={128} disabled={pending !== null}
                               onChange={(event) => setNickname(event.currentTarget.value)}/>
                    </label>
                    <button type="submit" disabled={pending !== null || !nickname.trim() || nickname.trim() === profile.nickname}>
                        {pending === 'save' ? '正在保存…' : '保存昵称'}
                    </button>
                </form>
                <dl className="account-attributes">
                    <dt>邮箱</dt><dd>{profile.email || '未绑定'}</dd>
                    <dt>手机号</dt><dd>{profile.phoneE164 || '未绑定'}</dd>
                    <dt>学术邮箱验证</dt><dd>{profile.eduVerified ? '已验证' : '未验证'}</dd>
                </dl>
                <section className="account-devices" aria-label="登录设备">
                    <button type="button" className="account-devices-toggle" aria-expanded={devices !== null}
                            disabled={pending !== null} onClick={() => devices ? setDevices(null) : void loadDevices()}>
                        <Laptop size={15} aria-hidden="true"/>
                        <span>{pending === 'devices' ? '正在读取登录设备…' : '登录设备'}</span>
                        <ChevronDown size={15} aria-hidden="true"/>
                    </button>
                    {devices !== null && (devices.length > 0
                        ? <ul>
                            {devices.map((device, index) => {
                                const lastActive = lastActiveLabel(device.lastActiveAt);
                                return <li key={index}>
                                    <span>{deviceLabel(device)}{lastActive && <small>最近活跃 {lastActive}</small>}</span>
                                    <span className="account-device-status">
                                        {device.currentDevice ? '当前设备' : device.online ? '在线' : '离线'}
                                    </span>
                                </li>;
                            })}
                        </ul>
                        : <p className="account-description">暂无登录设备。</p>)}
                </section>
                <footer className="library-dialog-actions account-actions">
                    <button type="button" disabled={pending !== null} onClick={() => void logout()}>
                        {pending === 'logout' ? '正在退出…' : '退出登录'}
                    </button>
                    <button type="button" ref={primaryButton} onClick={requestClose}>完成</button>
                </footer>
            </>
        )}
    </LibraryDialog>;
}
