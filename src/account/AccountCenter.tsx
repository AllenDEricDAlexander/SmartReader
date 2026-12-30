import {invoke} from '@tauri-apps/api/core';
import {ArrowUpRight, KeyRound, Laptop, LogOut, Mail, Smartphone, UserRound} from 'lucide-react';
import {type FormEvent, useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react';
import {LibraryDialog} from '../library/LibraryDialog';
import {isTauriRuntimeAvailable} from '../platform/tauriRuntime';
import {Devices, type Device} from './Devices';
import {PasswordForm} from './PasswordForm';
import './accountCenter.css';

type Profile = {
    customerNo: string;
    nickname: string | null;
    email: string | null;
    phoneE164: string | null;
    eduVerified: boolean;
    passwordConfigured: boolean;
};

type Identity = Pick<Profile, 'customerNo' | 'nickname'>;
type Action = 'profile' | 'login' | 'cancel' | 'save' | 'password' | 'devices' | 'logout';
const sections = [
    {id: 'profile', label: '个人资料', Icon: UserRound},
    {id: 'password', label: '登录密码', Icon: KeyRound},
    {id: 'devices', label: '登录设备', Icon: Laptop},
] as const;
type Section = typeof sections[number]['id'];

const expiredMessage = '登录已失效，请重新登录。';
const credentialSaveMessage = '登录凭据已更新，但无法保存到钥匙串。请重试或退出本机登录。';
// Native account commands return these controlled messages. Other IPC errors
// can contain implementation details, so show the action-specific fallback.
const accountErrorMessages = new Set([
    '无法连接账号服务，请检查内网连接和证书后重试。',
    '账号服务响应异常，请稍后重试。',
    '本机登录数据无效，请退出后重新登录。',
    '无法访问登录钥匙串，请检查 SmartReader 的钥匙串权限。',
    '授权失败，请稍后重试。',
    '无法保存本机登录数据。',
    credentialSaveMessage,
    '账号服务请求失败，请稍后重试。',
    '无法访问应用配置目录。',
    '已有登录正在进行。',
    '登录已取消。',
    '昵称需为 1 至 128 个字符。',
    '无法接收本机登录回调，请重试。',
    '无法初始化登录。',
    '无法保存本机设备标识。',
    '未获得授权，请重新登录。',
    '登录已超时，请重试。',
]);

function confirmedIdentity(value: unknown): Identity | null {
    if (!value || typeof value !== 'object' || !('customerNo' in value)
        || typeof value.customerNo !== 'string' || !value.customerNo.trim()
        || !('nickname' in value) || (value.nickname !== null && typeof value.nickname !== 'string')) {
        return null;
    }
    return {customerNo: value.customerNo.trim(), nickname: value.nickname};
}

function displayName(identity: Identity) {
    return identity.nickname?.trim() || identity.customerNo || '我的账号';
}

export function AccountCenter({activePage}: {activePage?: string} = {}) {
    return isTauriRuntimeAvailable() ? <AccountEntry activePage={activePage}/> : null;
}

function AccountEntry({activePage}: {activePage?: string}) {
    const [open, setOpen] = useState(false);
    const [identity, setIdentity] = useState<Identity | null>(null);
    const identityRequest = useRef(0);
    const previousPage = useRef(activePage);
    useEffect(() => {
        if (previousPage.current !== activePage) {
            previousPage.current = activePage;
            setOpen(false);
        }
    }, [activePage]);
    useEffect(() => {
        if (open) return;
        const request = ++identityRequest.current;
        // Only consult the confirmed identity for this process. Credentials
        // and profile recovery belong to the explicitly opened account dialog.
        void invoke<unknown>('account_identity').then(saved => {
            if (identityRequest.current === request) setIdentity(confirmedIdentity(saved));
        }).catch(() => { /* Local reading is independent of account access. */ });
        return () => { identityRequest.current += 1; };
    }, [open]);
    const receiveIdentity = useCallback((value: Identity | null) => {
        identityRequest.current += 1;
        setIdentity(confirmedIdentity(value));
    }, []);

    const label = identity ? displayName(identity) : '账号';
    return <>
        <button type="button" className="home-sidebar-action account-entry" aria-label={label} title={label}
                aria-haspopup="dialog" onClick={event => {
                    // WebKit does not focus a button on pointer activation.
                    event.currentTarget.focus({preventScroll: true});
                    identityRequest.current += 1;
                    setOpen(true);
                }}>
            {identity ? <span className="account-avatar" aria-hidden="true">{Array.from(label)[0]}</span>
                : <UserRound size={16} aria-hidden="true"/>}
            <span className="home-nav-label">{label}</span>
        </button>
        {open && <AccountDialog onIdentity={receiveIdentity} onClose={() => setOpen(false)}/>}
    </>;
}

function AccountDialog({onClose, onIdentity}: {onClose(): void; onIdentity(value: Identity | null): void}) {
    const [section, setSection] = useState<Section>('profile');
    const [profile, setProfile] = useState<Profile | null>();
    const [nickname, setNickname] = useState('');
    const [devices, setDevices] = useState<Device[] | null>(null);
    const [pending, setPending] = useState<Action | null>('profile');
    const [error, setError] = useState<string | null>(null);
    const [status, setStatus] = useState<string | null>(null);
    const active = useRef<{action: Action} | null>(null);
    const primaryButton = useRef<HTMLButtonElement>(null);

    const receiveProfile = useCallback((next: Profile | null) => {
        onIdentity(next);
        setProfile(next);
        if (!next) setSection('profile');
        setNickname(next?.nickname ?? '');
    }, [onIdentity]);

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
            if (active.current !== request) return;
            if (reason === expiredMessage) {
                receiveProfile(null);
                setError(reason);
                return;
            }
            if (reason === credentialSaveMessage) {
                // The native process retains the refreshed credentials. Let
                // the existing retry path save them without another login.
                setProfile(undefined);
                setSection('profile');
                setNickname('');
                setDevices(null);
                setError(reason);
                return;
            }
            setError(action !== 'password' && typeof reason === 'string' && accountErrorMessages.has(reason) ? reason : fallback);
        } finally {
            if (active.current === request) {
                active.current = null;
                setPending(null);
            }
        }
    }, [receiveProfile]);

    const loadProfile = useCallback(() => perform(
        'profile', () => invoke<Profile | null>('account_profile'), receiveProfile, '读取账号失败，请重试。',
    ), [perform, receiveProfile]);

    useLayoutEffect(() => {
        // Wait until this setup survives StrictMode's immediate cleanup so
        // opening the dialog cannot start two native credential reads.
        let cancelled = false;
        queueMicrotask(() => {
            if (!cancelled) void loadProfile();
        });
        return () => {
            cancelled = true;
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
        const request = active.current;
        await invoke('account_cancel_login');
        if (close || active.current !== request) return null;
        return invoke<Profile | null>('account_profile');
    }, (next) => {
        if (close) onClose();
        else receiveProfile(next);
    }, '取消登录失败，请重试。');

    const requestClose = () => {
        if (active.current?.action === 'login') void cancelLogin(true);
        else if (active.current?.action !== 'cancel') {
            active.current = null;
            onClose();
        }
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

    const savePassword = (password: string) => void perform(
        'password', () => invoke<Profile>('account_change_password', {password}), next => {
            setProfile(next);
            onIdentity(next);
            setSection('profile');
            setStatus(profile?.passwordConfigured ? '登录密码已修改。' : '登录密码已设置。');
        }, '未能保存密码，请确认登录状态和网络连接后重试。',
    );

    const selectSection = (next: Section) => {
        if (section === next || pending) return;
        setSection(next);
        setError(null);
        setStatus(null);
        if (next === 'devices') void loadDevices();
    };

    const logout = () => perform('logout', () => invoke<boolean>('account_logout'), (confirmed) => {
        receiveProfile(null);
        setDevices(null);
        setStatus(confirmed ? '已退出登录。' : '本机已退出，暂未确认服务端会话是否结束。');
    }, '退出登录失败，请重试。');

    const busy = pending !== null;
    const saving = pending === 'password' || pending === 'save' || pending === 'logout';
    return <LibraryDialog title={profile === null ? '登录 SmartReader' : '我的账号'}
                          busy={saving || pending === 'cancel'} onClose={requestClose}>
        <div className="account-panel">
            {profile && <>
                <div className="account-identity">
                    <span className="account-avatar" aria-hidden="true">{Array.from(displayName(profile))[0]}</span>
                    <div>
                        <strong title={displayName(profile)}>{displayName(profile)}</strong>
                        <p className="account-description">账号 {profile.customerNo}</p>
                    </div>
                    <button type="button" disabled={busy} onClick={() => void logout()}>
                        <LogOut size={14}/>{pending === 'logout' ? '正在退出…' : '退出登录'}
                    </button>
                </div>
                <nav aria-label="账号设置" className="account-nav">
                    {sections.map(({id, label, Icon}) => <button key={id} type="button"
                        aria-current={section === id ? 'page' : undefined} disabled={busy}
                        onClick={() => selectSection(id)}>
                        <Icon size={15}/>{label}
                    </button>)}
                </nav>
            </>}
            <div className="account-content">
                {error && <p className="account-feedback" role="alert">{error}</p>}
                {status && <p className="account-feedback" role="status">{status}</p>}
                {profile === undefined ? <>
                    <p className="account-description" role={pending === 'profile' ? 'status' : undefined}>
                        {pending === 'profile' ? '正在检查登录状态…' : '暂时无法确认登录状态。你可以继续使用本地功能。'}
                    </p>
                    {pending !== 'profile' && <div className="account-retry">
                        <button type="button" disabled={busy} onClick={() => void logout()}>
                            {pending === 'logout' ? '正在退出…' : '退出本机登录'}
                        </button>
                        <button type="button" className="library-primary" disabled={busy}
                                onClick={() => void loadProfile()}>重试</button>
                    </div>}
                </> : !profile ? <div className="account-guest">
                    <span className="account-avatar"><UserRound size={24}/></span>
                    <div>
                        <strong>{busy ? '等待浏览器授权' : '使用邮箱或手机号登录'}</strong>
                        <p className="account-description" role={pending === 'login' ? 'status' : undefined}>
                            {busy ? '请在浏览器完成登录或注册，然后返回 SmartReader。'
                                : '首次使用可在浏览器注册。无需登录也能阅读本地文献，登录不会上传文献或笔记。'}
                        </p>
                    </div>
                </div> : section === 'profile' ? <>
                    <form className="account-nickname" onSubmit={saveNickname}>
                        <label>
                            <span>昵称</span>
                            <input value={nickname} maxLength={128} disabled={busy}
                                   onChange={event => setNickname(event.currentTarget.value)}/>
                        </label>
                        <button type="submit" className="library-primary"
                                disabled={busy || !nickname.trim() || nickname.trim() === profile.nickname}>
                            {pending === 'save' ? '正在保存…' : '保存昵称'}
                        </button>
                    </form>
                    <dl className="account-attributes">
                        <dt><Mail size={15}/>邮箱</dt>
                        <dd>{profile.email || '未绑定'}{profile.eduVerified && <span>学术邮箱已验证</span>}</dd>
                        <dt><Smartphone size={15}/>手机号</dt><dd>{profile.phoneE164 || '未绑定'}</dd>
                        <dt><KeyRound size={15}/>登录密码</dt>
                        <dd>{profile.passwordConfigured ? '已设置' : '未设置'}
                            <button type="button" disabled={busy} onClick={() => selectSection('password')}>
                                {profile.passwordConfigured ? '修改密码' : '设置密码'}
                            </button>
                        </dd>
                    </dl>
                </> : section === 'password'
                    ? <PasswordForm configured={profile.passwordConfigured} busy={busy} onSave={savePassword}/>
                    : <Devices devices={devices} loading={pending === 'devices'} refresh={() => void loadDevices()}/>}
            </div>
            <footer className="account-actions">
                {pending === 'login' || pending === 'cancel'
                    ? <button type="button" ref={primaryButton} disabled={pending === 'cancel'} onClick={() => void cancelLogin(false)}>
                        {pending === 'cancel' ? '正在取消…' : '取消登录'}
                    </button>
                    : <>
                        <button type="button" ref={profile ? primaryButton : undefined} disabled={saving} onClick={requestClose}>
                            {profile ? '完成' : '继续使用'}
                        </button>
                        {profile === null && <button type="button" ref={primaryButton} className="library-primary"
                            disabled={busy} onClick={() => void login()}>在浏览器登录 <ArrowUpRight size={14}/></button>}
                    </>}
            </footer>
        </div>
    </LibraryDialog>;
}
