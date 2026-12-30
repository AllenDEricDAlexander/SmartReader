import {invoke} from '@tauri-apps/api/core';
import {act, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {StrictMode} from 'react';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {isTauriRuntimeAvailable} from '../platform/tauriRuntime';
import {AccountCenter} from './AccountCenter';

vi.mock('@tauri-apps/api/core', () => ({invoke: vi.fn()}));
vi.mock('../platform/tauriRuntime', () => ({isTauriRuntimeAvailable: vi.fn()}));

const profile = {
    customerNo: 'CU1001',
    nickname: '测试用户',
    email: 'reader@example.test',
    phoneE164: null,
    eduVerified: false,
    passwordConfigured: false,
};

function openAccount(name = '账号') {
    const trigger = screen.getByRole('button', {name});
    fireEvent.click(trigger);
    return trigger;
}

beforeEach(() => {
    vi.mocked(isTauriRuntimeAvailable).mockReturnValue(true);
    vi.mocked(invoke).mockReset().mockResolvedValue(null).mockResolvedValueOnce(null);
});

describe('AccountCenter', () => {
    it('stays out of web mode and reads only the local identity before opening', async () => {
        vi.mocked(isTauriRuntimeAvailable).mockReturnValueOnce(false);
        const view = render(<AccountCenter/>);
        expect(screen.queryByRole('button', {name: '账号'})).toBeNull();
        view.rerender(<AccountCenter/>);
        expect(invoke).toHaveBeenCalledExactlyOnceWith('account_identity');

        vi.mocked(invoke).mockResolvedValueOnce(null);
        const trigger = openAccount();
        expect(await screen.findByRole('button', {name: '在浏览器登录'})).toBeInTheDocument();
        expect(invoke).toHaveBeenNthCalledWith(2, 'account_profile');
        fireEvent.keyDown(screen.getByRole('dialog'), {key: 'Escape'});
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(trigger).toHaveFocus();
    });

    it('signs in, edits a nickname, loads devices on demand, and signs out', async () => {
        vi.mocked(invoke).mockResolvedValueOnce(null).mockResolvedValueOnce(profile)
            .mockResolvedValueOnce({...profile, nickname: '新昵称'})
            .mockResolvedValueOnce([{channel: 'desktop', currentDevice: true, online: true}])
            .mockResolvedValueOnce(true);
        render(<AccountCenter/>);
        openAccount();

        fireEvent.click(await screen.findByRole('button', {name: '在浏览器登录'}));
        expect(await screen.findByRole('button', {name: '测试用户'})).toBeInTheDocument();
        expect(invoke).toHaveBeenNthCalledWith(3, 'account_login');
        fireEvent.change(screen.getByRole('textbox', {name: '昵称'}), {target: {value: ' 新昵称 '}});
        fireEvent.click(screen.getByRole('button', {name: '保存昵称'}));
        expect(await screen.findByText('昵称已保存。')).toBeInTheDocument();
        expect(screen.getByRole('button', {name: '新昵称'})).toBeInTheDocument();
        expect(invoke).toHaveBeenNthCalledWith(4, 'account_update', {nickname: '新昵称'});

        fireEvent.click(screen.getByRole('button', {name: '登录设备'}));
        expect(await screen.findByText('当前设备')).toBeInTheDocument();
        expect(invoke).toHaveBeenNthCalledWith(5, 'account_devices');
        fireEvent.click(screen.getByRole('button', {name: '退出登录'}));
        expect(await screen.findByText('已退出登录。')).toBeInTheDocument();
        expect(screen.getByRole('button', {name: '账号'})).toBeInTheDocument();
        expect(screen.getByRole('button', {name: '在浏览器登录'})).toBeInTheDocument();
        expect(invoke).toHaveBeenNthCalledWith(6, 'account_logout');
    });

    it('stays usable when account lookup fails and exposes local sign-out', async () => {
        vi.mocked(invoke).mockRejectedValueOnce('无法连接账号服务，请检查内网连接和证书后重试。').mockResolvedValueOnce(false);
        render(<AccountCenter/>);
        openAccount();

        expect(await screen.findByRole('alert')).toHaveTextContent('无法连接账号服务，请检查内网连接和证书后重试。');
        expect(screen.getByRole('button', {name: '继续使用'})).toBeEnabled();
        expect(screen.getByRole('button', {name: '重试'})).toBeEnabled();
        fireEvent.click(screen.getByRole('button', {name: '退出本机登录'}));
        expect(await screen.findByText('本机已退出，暂未确认服务端会话是否结束。')).toBeInTheDocument();
    });

    it('cancels browser login and disregards the cancelled request result', async () => {
        let finishLogin!: (value: typeof profile) => void;
        const lateLogin = new Promise<typeof profile>((resolve) => { finishLogin = resolve; });
        vi.mocked(invoke).mockResolvedValueOnce(null).mockReturnValueOnce(lateLogin)
            .mockResolvedValueOnce(undefined).mockResolvedValueOnce(null);
        render(<AccountCenter/>);
        openAccount();

        const login = await screen.findByRole('button', {name: '在浏览器登录'});
        login.focus();
        fireEvent.click(login);
        expect(screen.getByText('等待浏览器授权')).toBeInTheDocument();
        const cancel = screen.getByRole('button', {name: '取消登录'});
        await waitFor(() => expect(cancel).toHaveFocus());
        fireEvent.click(cancel);
        expect(await screen.findByRole('button', {name: '在浏览器登录'})).toBeInTheDocument();
        expect(invoke).toHaveBeenNthCalledWith(4, 'account_cancel_login');
        await act(async () => finishLogin(profile));
        expect(screen.queryByText('测试用户')).toBeNull();
    });

    it('releases a waiting authorization when leaving the home sidebar', async () => {
        vi.mocked(invoke).mockResolvedValueOnce(null)
            .mockImplementationOnce(() => new Promise(() => {})).mockResolvedValueOnce(undefined);
        const view = render(<AccountCenter/>);
        openAccount();
        fireEvent.click(await screen.findByRole('button', {name: '在浏览器登录'}));
        view.unmount();
        expect(invoke).toHaveBeenNthCalledWith(4, 'account_cancel_login');
    });

    it('restores the sidebar name locally without loading a profile', async () => {
        vi.mocked(invoke).mockReset().mockResolvedValueOnce(profile);
        render(<AccountCenter/>);
        expect(await screen.findByRole('button', {name: profile.nickname})).toBeInTheDocument();
        expect(invoke).toHaveBeenCalledExactlyOnceWith('account_identity');
        expect(screen.queryByText('用户中心')).toBeNull();
    });

    it('recovers a legacy identity only on explicit open and handles a missing nickname', async () => {
        vi.mocked(invoke).mockReset().mockResolvedValueOnce({customerNo: '', nickname: null})
            .mockResolvedValueOnce({...profile, nickname: null});
        render(<AccountCenter/>);
        await act(async () => undefined);
        expect(screen.getByRole('button', {name: '账号'})).toBeInTheDocument();
        expect(invoke).toHaveBeenCalledExactlyOnceWith('account_identity');
        openAccount();
        expect(await screen.findByRole('button', {name: profile.customerNo})).toBeInTheDocument();
        expect(invoke).toHaveBeenNthCalledWith(2, 'account_profile');
    });

    it.each([
        null,
        {customerNo: '', nickname: '旧账号'},
        {customerNo: '   ', nickname: '旧账号'},
        {nickname: '缺失编号'},
        {customerNo: 'CU1001'},
        {customerNo: 1001, nickname: '异常编号'},
        {customerNo: 'CU1001', nickname: 123},
    ])('keeps the entry neutral for unconfirmed identity %j on navigation and remount', async identity => {
        vi.mocked(invoke).mockReset().mockResolvedValue(identity);
        const first = render(<AccountCenter activePage="home"/>);
        await act(async () => undefined);
        expect(screen.getByRole('button', {name: '账号'})).toBeInTheDocument();
        first.rerender(<AccountCenter activePage="recent"/>);
        first.rerender(<AccountCenter activePage="home"/>);
        first.unmount();
        render(<AccountCenter activePage="home"/>);
        await act(async () => undefined);
        expect(screen.getByRole('button', {name: '账号'})).toBeInTheDocument();
        expect(vi.mocked(invoke).mock.calls).toEqual([['account_identity'], ['account_identity']]);
    });

    it('does not open a profile on identity failure, while an explicit keychain denial allows manual retry or local use', async () => {
        vi.mocked(invoke).mockReset()
            .mockRejectedValueOnce('synthetic identity detail')
            .mockRejectedValueOnce('无法访问登录钥匙串，请检查 SmartReader 的钥匙串权限。')
            .mockResolvedValueOnce(null);
        render(<AccountCenter/>);
        await act(async () => undefined);
        expect(screen.getByRole('button', {name: '账号'})).toBeInTheDocument();
        expect(invoke).toHaveBeenCalledExactlyOnceWith('account_identity');
        openAccount();
        expect(await screen.findByRole('alert')).toHaveTextContent('无法访问登录钥匙串，请检查 SmartReader 的钥匙串权限。');
        expect(screen.getByRole('button', {name: '继续使用'})).toBeEnabled();
        expect(screen.getByRole('button', {name: '重试'})).toBeEnabled();
        await act(async () => undefined);
        expect(invoke).toHaveBeenCalledTimes(2);
        fireEvent.click(screen.getByRole('button', {name: '重试'}));
        expect(await screen.findByRole('button', {name: '在浏览器登录'})).toBeInTheDocument();
        expect(invoke).toHaveBeenNthCalledWith(3, 'account_profile');
    });

    it('does not read the keychain twice on StrictMode setup and requires explicit retry after denial', async () => {
        const keychainDenied = '无法访问登录钥匙串，请检查 SmartReader 的钥匙串权限。';
        const saveFailed = '登录凭据已更新，但无法保存到钥匙串。请重试或退出本机登录。';
        let profileAttempts = 0;
        vi.mocked(invoke).mockReset().mockImplementation(async command => {
            if (command === 'account_profile') {
                profileAttempts += 1;
                if (profileAttempts === 1) throw keychainDenied;
                if (profileAttempts === 2) throw saveFailed;
            }
            return null;
        });
        render(<StrictMode><AccountCenter/></StrictMode>);
        await act(async () => undefined);
        expect(profileAttempts).toBe(0);
        const trigger = openAccount();
        expect(await screen.findByRole('alert')).toHaveTextContent(keychainDenied);
        await act(async () => undefined);
        expect(profileAttempts).toBe(1);
        fireEvent.click(screen.getByRole('button', {name: '重试'}));
        await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(saveFailed));
        expect(profileAttempts).toBe(2);
        expect(screen.getByRole('button', {name: '退出本机登录'})).toBeEnabled();
        fireEvent.click(screen.getByRole('button', {name: '继续使用'}));
        await act(async () => undefined);
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(profileAttempts).toBe(2);
        expect(trigger).toHaveFocus();
    });

    it('cancels StrictMode profile setup when the dialog closes before the queued read', async () => {
        vi.mocked(invoke).mockReset().mockResolvedValue(null);
        render(<StrictMode><AccountCenter/></StrictMode>);
        openAccount();
        fireEvent.keyDown(screen.getByRole('dialog'), {key: 'Escape'});
        await act(async () => undefined);
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(vi.mocked(invoke).mock.calls.every(([command]) => command === 'account_identity')).toBe(true);
    });

    it('recovers a login whose refreshed credentials could not be saved by retrying the profile instead of browser authorization', async () => {
        const saveFailed = '登录凭据已更新，但无法保存到钥匙串。请重试或退出本机登录。';
        vi.mocked(invoke).mockResolvedValueOnce(null).mockRejectedValueOnce(saveFailed).mockResolvedValueOnce(profile);
        render(<AccountCenter/>);
        openAccount();
        fireEvent.click(await screen.findByRole('button', {name: '在浏览器登录'}));
        expect(await screen.findByRole('alert')).toHaveTextContent(saveFailed);
        expect(screen.queryByRole('button', {name: '在浏览器登录'})).toBeNull();
        expect(screen.getByRole('button', {name: '退出本机登录'})).toBeEnabled();
        expect(screen.getByRole('button', {name: '继续使用'})).toBeEnabled();
        fireEvent.click(screen.getByRole('button', {name: '重试'}));
        expect(await screen.findByRole('button', {name: profile.nickname})).toBeInTheDocument();
        expect(vi.mocked(invoke).mock.calls.map(([command]) => command)).toEqual([
            'account_identity', 'account_profile', 'account_login', 'account_profile',
        ]);
    });

    it('masks unknown profile errors and lets the user close without initiating another profile read', async () => {
        vi.mocked(invoke).mockRejectedValueOnce('synthetic private detail').mockResolvedValueOnce(null);
        render(<AccountCenter/>);
        openAccount();
        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent('读取账号失败，请重试。');
        expect(alert).not.toHaveTextContent('synthetic private detail');
        fireEvent.click(screen.getByRole('button', {name: '继续使用'}));
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(vi.mocked(invoke).mock.calls.filter(([command]) => command === 'account_profile')).toHaveLength(1);
    });

    it('keeps a known session name on remount without loading a profile', async () => {
        vi.mocked(invoke).mockReset().mockResolvedValue({customerNo: profile.customerNo, nickname: profile.nickname});
        const first = render(<AccountCenter/>);
        expect(await screen.findByRole('button', {name: profile.nickname})).toBeInTheDocument();
        first.unmount();
        render(<AccountCenter/>);
        expect(await screen.findByRole('button', {name: profile.nickname})).toBeInTheDocument();
        expect(vi.mocked(invoke).mock.calls).toEqual([['account_identity'], ['account_identity']]);
    });

    it('drops a late initial identity after explicit sign-in', async () => {
        let finishIdentity!: (value: unknown) => void;
        const lateIdentity = new Promise(resolve => { finishIdentity = resolve; });
        vi.mocked(invoke).mockReset().mockReturnValueOnce(lateIdentity).mockResolvedValueOnce(null).mockResolvedValueOnce(profile);
        render(<AccountCenter/>);
        openAccount();
        fireEvent.click(await screen.findByRole('button', {name: '在浏览器登录'}));
        expect(await screen.findByRole('button', {name: profile.nickname})).toBeInTheDocument();
        await act(async () => finishIdentity({customerNo: 'OLD', nickname: '迟到身份'}));
        expect(screen.getByRole('button', {name: profile.nickname})).toBeInTheDocument();
        expect(screen.queryByRole('button', {name: '迟到身份'})).toBeNull();
        expect(invoke).toHaveBeenCalledTimes(3);
    });

    it('ignores a profile response that completes after the dialog has been closed', async () => {
        let finishProfile!: (value: typeof profile) => void;
        vi.mocked(invoke).mockReturnValueOnce(new Promise(resolve => { finishProfile = resolve; }));
        render(<AccountCenter/>);
        openAccount();
        await waitFor(() => expect(invoke).toHaveBeenNthCalledWith(2, 'account_profile'));
        fireEvent.keyDown(screen.getByRole('dialog'), {key: 'Escape'});
        expect(screen.queryByRole('dialog')).toBeNull();
        await act(async () => finishProfile(profile));
        expect(screen.getByRole('button', {name: '账号'})).toBeInTheDocument();
        expect(screen.queryByRole('button', {name: profile.nickname})).toBeNull();
        expect(vi.mocked(invoke).mock.calls.filter(([command]) => command === 'account_profile')).toHaveLength(1);
    });

    it('does not initiate a cancellation recovery profile read after leaving the page', async () => {
        let finishCancel!: (value: void) => void;
        const lateCancel = new Promise<void>(resolve => { finishCancel = resolve; });
        vi.mocked(invoke).mockResolvedValueOnce(null)
            .mockImplementationOnce(() => new Promise(() => {}))
            .mockReturnValueOnce(lateCancel);
        const view = render(<AccountCenter activePage="home"/>);
        openAccount();
        fireEvent.click(await screen.findByRole('button', {name: '在浏览器登录'}));
        fireEvent.click(screen.getByRole('button', {name: '取消登录'}));
        expect(invoke).toHaveBeenNthCalledWith(4, 'account_cancel_login');
        view.rerender(<AccountCenter activePage="recent"/>);
        expect(screen.queryByRole('dialog')).toBeNull();
        await act(async () => finishCancel(undefined));
        expect(vi.mocked(invoke).mock.calls.filter(([command]) => command === 'account_profile')).toHaveLength(1);
        expect(screen.getByRole('button', {name: '账号'})).toBeInTheDocument();
    });

    it('validates both password fields, sets a first password and clears the form', async () => {
        vi.mocked(invoke).mockResolvedValueOnce(profile).mockResolvedValueOnce({...profile, passwordConfigured: true});
        render(<AccountCenter/>);
        openAccount();
        fireEvent.click(await screen.findByRole('button', {name: '设置密码'}));
        const first = screen.getByLabelText('新密码');
        const second = screen.getByLabelText('确认新密码');
        expect(first).toHaveAttribute('type', 'password');
        const submit = (value: string, confirmation: string) => {
            fireEvent.change(first, {target: {value}});
            fireEvent.change(second, {target: {value: confirmation}});
            fireEvent.click(screen.getByRole('button', {name: '设置密码'}));
        };
        submit('short', 'short');
        expect(screen.getByRole('alert')).toHaveTextContent('8 个字符');
        submit('密'.repeat(25), '密'.repeat(25));
        expect(screen.getByRole('alert')).toHaveTextContent('72 字节');
        submit('example1 ', 'example1 ');
        expect(screen.getByRole('alert')).toHaveTextContent('首尾');
        submit('example1', 'example2');
        expect(screen.getByRole('alert')).toHaveTextContent('不一致');
        expect(invoke).toHaveBeenCalledTimes(2);
        submit('example1', 'example1');
        expect(await screen.findByText('登录密码已设置。')).toBeInTheDocument();
        expect(invoke).toHaveBeenLastCalledWith('account_change_password', {password: 'example1'});
        fireEvent.click(screen.getByRole('button', {name: '修改密码'}));
        expect(screen.getByLabelText('新密码')).toHaveValue('');
        expect(screen.getByLabelText('确认新密码')).toHaveValue('');
    });

    it('changes an existing password and keeps any unsaved nickname separate', async () => {
        const configured = {...profile, passwordConfigured: true};
        vi.mocked(invoke).mockResolvedValueOnce(configured).mockResolvedValueOnce(configured);
        render(<AccountCenter/>);
        openAccount();
        fireEvent.change(await screen.findByLabelText('昵称'), {target: {value: '未保存'}});
        fireEvent.click(screen.getByRole('button', {name: '修改密码'}));
        for (const label of ['新密码', '确认新密码']) {
            fireEvent.change(screen.getByLabelText(label), {target: {value: 'example2'}});
        }
        fireEvent.click(screen.getByRole('button', {name: '修改密码'}));
        expect(await screen.findByText('登录密码已修改。')).toBeInTheDocument();
        expect(screen.getByLabelText('昵称')).toHaveValue('未保存');
        expect(invoke).toHaveBeenLastCalledWith('account_change_password', {password: 'example2'});
    });
});
