import {invoke} from '@tauri-apps/api/core';
import {act, fireEvent, render, screen, waitFor} from '@testing-library/react';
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

function openAccount(name = '登录') {
    const trigger = screen.getByRole('button', {name});
    trigger.focus();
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
        expect(screen.queryByRole('button', {name: '登录'})).toBeNull();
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
        expect(screen.getByRole('button', {name: '登录'})).toBeInTheDocument();
        expect(screen.getByRole('button', {name: '在浏览器登录'})).toBeInTheDocument();
        expect(invoke).toHaveBeenNthCalledWith(6, 'account_logout');
    });

    it('stays usable when account lookup fails and exposes local sign-out', async () => {
        vi.mocked(invoke).mockRejectedValueOnce('请连接内网后重试。').mockResolvedValueOnce(false);
        render(<AccountCenter/>);
        openAccount();

        expect(await screen.findByRole('alert')).toHaveTextContent('请连接内网后重试。');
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

    it('loads a legacy identity once and handles a missing nickname', async () => {
        vi.mocked(invoke).mockReset().mockResolvedValueOnce({customerNo: '', nickname: null})
            .mockResolvedValueOnce({...profile, nickname: null});
        render(<AccountCenter/>);
        expect(await screen.findByRole('button', {name: profile.customerNo})).toBeInTheDocument();
        expect(invoke).toHaveBeenNthCalledWith(2, 'account_profile');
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
