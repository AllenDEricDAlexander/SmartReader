import {act, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import {StrictMode} from 'react';
import {describe, expect, it, vi} from 'vitest';
import {LibraryDialog} from '../library/LibraryDialog';
import {CheckUpdatesButton} from '../settings/CheckUpdatesButton';
import {type UpdateApi, UpdateError, type UpdateInfo, type UpdateProgress} from './updateApi';
import {UpdateProvider} from './UpdateProvider';

const release: UpdateInfo = {
    currentVersion: '0.3.0',
    version: '0.3.1',
    publishedAt: '2026-12-30T00:00:00.000Z',
    notes: '<img src=x onerror=alert(1)>\n- 新增软件更新。',
    size: 10485760,
};

function deferred<T>() {
    let resolve!: (value: T | PromiseLike<T>) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((success, failure) => {
        resolve = success;
        reject = failure;
    });
    return {promise, resolve, reject};
}

function mockApi() {
    return {
        check: vi.fn<UpdateApi['check']>().mockResolvedValue(release),
        download: vi.fn<UpdateApi['download']>().mockResolvedValue(),
        cancel: vi.fn<UpdateApi['cancel']>().mockResolvedValue(),
        discard: vi.fn<UpdateApi['discard']>().mockResolvedValue(),
        install: vi.fn<UpdateApi['install']>().mockResolvedValue(),
        openReleases: vi.fn<UpdateApi['openReleases']>().mockResolvedValue(),
    };
}

function renderUpdater(api = mockApi(), prepareToInstall = vi.fn().mockResolvedValue(undefined)) {
    const view = render(
        <UpdateProvider api={api} prepareToInstall={prepareToInstall}>
            <section aria-label="首页"><CheckUpdatesButton placement="status-bar"/></section>
            <section aria-label="关于"><CheckUpdatesButton/></section>
        </UpdateProvider>,
    );
    const home = within(screen.getByRole('region', {name: '首页'}));
    const about = within(screen.getByRole('region', {name: '关于'}));
    return {...view, api, prepareToInstall, home, about};
}

describe('startup update check', () => {
    function startup(api: UpdateApi, enabled?: boolean) {
        return (
            <StrictMode>
                <UpdateProvider api={api} checkOnStartup={enabled} prepareToInstall={vi.fn()}>
                    <input aria-label="标题"/>
                    <CheckUpdatesButton/>
                </UpdateProvider>
            </StrictMode>
        );
    }

    it('checks once without taking focus and reuses the offer for the details dialog', async () => {
        const api = mockApi();
        const pending = deferred<UpdateInfo | null>();
        api.check.mockReturnValueOnce(pending.promise);
        const view = render(startup(api, true));
        const input = screen.getByRole('textbox');
        input.focus();
        await waitFor(() => expect(api.check).toHaveBeenCalledTimes(1));
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(screen.queryByRole('status')).not.toBeInTheDocument();
        await act(async () => pending.resolve(release));
        view.rerender(startup(api, true));
        expect(screen.getByRole('status')).toHaveTextContent('发现新版本 0.3.1');
        expect(input).toHaveFocus();
        expect(input.closest('.update-workspace')).not.toHaveAttribute('inert');
        expect(api.discard).not.toHaveBeenCalled();
        const details = screen.getByRole('button', {name: '查看更新'});
        details.focus();
        fireEvent.click(details);
        expect(screen.getByRole('dialog', {name: '发现新版本'})).toBeInTheDocument();
        expect(api.check).toHaveBeenCalledTimes(1);
        expect(api.download).not.toHaveBeenCalled();
        expect(api.install).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', {name: '稍后更新'}));
        expect(input).toHaveFocus();
        expect(screen.queryByRole('status')).not.toBeInTheDocument();
    });

    it('waits for preferences, respects a saved opt-out, and defers enabling until the next launch', async () => {
        const api = mockApi();
        const view = render(startup(api));
        await act(async () => {});
        view.rerender(startup(api, false));
        view.rerender(startup(api, true));
        await act(async () => {});
        expect(api.check).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', {name: '检查更新'}));
        expect(await screen.findByRole('dialog', {name: '发现新版本'})).toBeInTheDocument();
        expect(api.check).toHaveBeenCalledOnce();
        view.unmount();
        render(startup(api, true));
        expect(await screen.findByRole('button', {name: '查看更新'})).toBeInTheDocument();
        expect(api.check).toHaveBeenCalledTimes(2);
    });

    it.each(['latest', 'offline'] as const)('keeps %s silent and permits a fresh manual check', async result => {
        const api = mockApi();
        if (result === 'latest') api.check.mockResolvedValueOnce(null);
        else api.check.mockRejectedValueOnce(new UpdateError('网络不可用'));
        render(startup(api, true));
        await act(async () => {});
        expect(api.check).toHaveBeenCalledOnce();
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        expect(screen.queryByRole('status')).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', {name: '检查更新'}));
        expect(await screen.findByRole('dialog', {name: '发现新版本'})).toBeInTheDocument();
        expect(api.check).toHaveBeenCalledTimes(2);
    });

    it('joins a pending startup request and reports its result to a manual caller', async () => {
        const api = mockApi();
        const pending = deferred<UpdateInfo | null>();
        api.check.mockReturnValueOnce(pending.promise);
        render(startup(api, true));
        await waitFor(() => expect(api.check).toHaveBeenCalledOnce());
        fireEvent.click(screen.getByRole('button', {name: '检查更新'}));
        expect(screen.getByRole('dialog', {name: '检查更新'})).toBeInTheDocument();
        await act(async () => pending.resolve(null));
        expect(screen.getByRole('dialog', {name: 'SmartReader 已是最新版本'})).toBeInTheDocument();
        expect(api.check).toHaveBeenCalledOnce();
    });

    it('does not schedule a second check after a manual check wins the startup race', async () => {
        const api = mockApi();
        const view = render(startup(api));
        fireEvent.click(screen.getByRole('button', {name: '检查更新'}));
        fireEvent.click(await screen.findByRole('button', {name: '稍后更新'}));
        view.rerender(startup(api, true));
        await act(async () => {});
        expect(api.check).toHaveBeenCalledOnce();
        expect(screen.queryByRole('status')).not.toBeInTheDocument();
    });

    it('discards late automatic results on opt-out without disturbing a subsequent manual request', async () => {
        const api = mockApi();
        const pending = deferred<UpdateInfo | null>();
        const discarded = deferred<void>();
        api.discard.mockReturnValueOnce(discarded.promise);
        api.check.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(null);
        const view = render(startup(api, true));
        await waitFor(() => expect(api.check).toHaveBeenCalledOnce());
        view.rerender(startup(api, false));
        expect(api.discard).toHaveBeenCalledOnce();
        fireEvent.click(screen.getByRole('button', {name: '检查更新'}));
        expect(api.check).toHaveBeenCalledTimes(1);
        await act(async () => discarded.resolve());
        await screen.findByRole('dialog', {name: 'SmartReader 已是最新版本'});
        await act(async () => pending.resolve(release));
        expect(screen.getByRole('dialog', {name: 'SmartReader 已是最新版本'})).toBeInTheDocument();
        expect(screen.queryByRole('button', {name: '查看更新'})).not.toBeInTheDocument();
        expect(api.check).toHaveBeenCalledTimes(2);
    });

    it('does not allow the startup notice to bypass a busy library dialog', async () => {
        const api = mockApi();
        const dialog = render(<LibraryDialog title="确认迁移本地数据" busy onClose={vi.fn()}>正在迁移</LibraryDialog>);
        render(startup(api, true));
        const view = await screen.findByRole('button', {name: '查看更新'});
        fireEvent.click(view);
        expect(screen.queryByRole('dialog', {name: '发现新版本'})).not.toBeInTheDocument();
        expect(screen.getByRole('dialog', {name: '确认迁移本地数据'})).toHaveAttribute('aria-busy', 'true');
        dialog.unmount();
        fireEvent.click(view);
        expect(screen.getByRole('dialog', {name: '发现新版本'})).toBeInTheDocument();
        expect(api.check).toHaveBeenCalledOnce();
    });

    it('allows dismissal, honors IME composition, and never downloads on its own', async () => {
        const api = mockApi();
        const view = render(startup(api, true));
        const dismiss = await screen.findByRole('button', {name: '关闭更新提示'});
        dismiss.focus();
        fireEvent.keyDown(dismiss, {key: 'Escape', isComposing: true});
        expect(dismiss).toBeInTheDocument();
        fireEvent.keyDown(dismiss, {key: 'Escape'});
        view.rerender(startup(api, true));
        expect(screen.queryByRole('status')).not.toBeInTheDocument();
        expect(api.download).not.toHaveBeenCalled();
        expect(api.check).toHaveBeenCalledOnce();
    });

    it('does not discard a package saved for later when startup checks are switched off', async () => {
        const api = mockApi();
        const view = render(startup(api, true));
        await screen.findByRole('button', {name: '查看更新'});
        fireEvent.click(screen.getByRole('button', {name: '检查更新'}));
        fireEvent.click(screen.getByRole('button', {name: '下载更新'}));
        fireEvent.click(await screen.findByRole('button', {name: '稍后安装'}));
        view.rerender(startup(api, false));
        expect(screen.getByRole('button', {name: '更新已下载'})).toBeInTheDocument();
        expect(api.discard).not.toHaveBeenCalled();
        expect(api.check).toHaveBeenCalledOnce();
    });
});

describe('UpdateProvider', () => {
    it('uses one manually triggered check for both entries and restores focus when closed', async () => {
        const pending = deferred<UpdateInfo | null>();
        const api = mockApi();
        api.check.mockReturnValueOnce(pending.promise);
        const {home, about, container} = renderUpdater(api);
        expect(api.check).not.toHaveBeenCalled();

        const homeCheck = home.getByRole('button', {name: '检查更新'});
        const aboutCheck = about.getByRole('button', {name: '检查更新'});
        fireEvent.click(homeCheck);
        fireEvent.click(aboutCheck);
        expect(api.check).toHaveBeenCalledTimes(1);
        const checking = screen.getByRole('dialog', {name: '检查更新'});
        expect(checking).toHaveAttribute('aria-busy', 'true');
        expect(container.querySelector('.update-workspace')).toHaveAttribute('inert');
        fireEvent.keyDown(checking, {key: 'Escape'});
        expect(checking).toBeInTheDocument();

        await act(async () => pending.resolve(null));
        const latest = within(screen.getByRole('dialog', {name: 'SmartReader 已是最新版本'}));
        expect(latest.getByText('已完成检查')).toBeInTheDocument();
        fireEvent.click(latest.getByRole('button', {name: 'GitHub 发布页'}));
        expect(api.openReleases).toHaveBeenCalledTimes(1);
        fireEvent.click(latest.getByRole('button', {name: '关闭'}));

        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(container.querySelector('.update-workspace')).not.toHaveAttribute('inert');
        expect(homeCheck).toHaveFocus();
    });

    it('shows release metadata as safe text and installs only after an explicit confirmation', async () => {
        const api = mockApi();
        const downloaded = deferred<void>();
        const prepared = deferred<void>();
        const prepare = vi.fn().mockReturnValue(prepared.promise);
        const {home, about} = renderUpdater(api, prepare);
        let onProgress!: (progress: UpdateProgress) => void;
        api.download.mockImplementationOnce((_version, report) => {
            onProgress = report;
            return downloaded.promise;
        });

        fireEvent.click(home.getByRole('button', {name: '检查更新'}));
        let dialog = within(await screen.findByRole('dialog', {name: '发现新版本'}));
        expect(dialog.getByText('0.3.0')).toBeInTheDocument();
        expect(dialog.getByText('0.3.1')).toBeInTheDocument();
        expect(dialog.getByText('10.0 MiB')).toBeInTheDocument();
        expect(dialog.getByRole('region', {name: '更新说明'})).toHaveTextContent('<img src=x onerror=alert(1)>');
        expect(dialog.queryByRole('img')).not.toBeInTheDocument();
        expect(api.download).not.toHaveBeenCalled();

        fireEvent.click(dialog.getByRole('button', {name: '下载更新'}));
        dialog = within(screen.getByRole('dialog', {name: '正在下载更新'}));
        act(() => onProgress({received: 5242880, total: 10485760}));
        expect(dialog.getByRole('progressbar')).toHaveAttribute('value', '5242880');
        expect(dialog.getByText('50%')).toBeInTheDocument();
        act(() => onProgress({received: 6291456, total: null}));
        expect(dialog.getByRole('progressbar')).not.toHaveAttribute('value');
        expect(dialog.getByText('已接收 6.0 MiB')).toBeInTheDocument();
        expect(api.install).not.toHaveBeenCalled();

        await act(async () => downloaded.resolve());
        dialog = within(screen.getByRole('dialog', {name: '更新已下载'}));
        expect(dialog.getByText('安装包已就绪')).toBeInTheDocument();
        expect(prepare).not.toHaveBeenCalled();
        fireEvent.click(dialog.getByRole('button', {name: '稍后安装'}));
        expect(api.discard).not.toHaveBeenCalled();
        fireEvent.click(about.getByRole('button', {name: '更新已下载'}));
        expect(api.check).toHaveBeenCalledTimes(1);

        dialog = within(screen.getByRole('dialog', {name: '更新已下载'}));
        const install = dialog.getByRole('button', {name: '安装并重启'});
        expect(dialog.getByRole('button', {name: '稍后安装'})).toHaveFocus();
        fireEvent.click(install);
        fireEvent.click(install);
        expect(prepare).toHaveBeenCalledTimes(1);
        expect(api.install).not.toHaveBeenCalled();
        expect(screen.getByRole('dialog', {name: '正在准备安装'})).toHaveAttribute('aria-busy', 'true');

        await act(async () => prepared.resolve());
        expect(api.install).toHaveBeenCalledExactlyOnceWith('0.3.1');
        expect(screen.getByRole('dialog', {name: '正在安装更新'})).toHaveAttribute('aria-busy', 'true');
    });

    it('waits for the cancelled download to settle and rejects stale progress before retry', async () => {
        const api = mockApi();
        const first = deferred<void>();
        const second = deferred<void>();
        const cancel = deferred<void>();
        const reports: Array<(progress: UpdateProgress) => void> = [];
        api.download.mockImplementationOnce((_version, report) => {
            reports.push(report);
            return first.promise;
        }).mockImplementationOnce((_version, report) => {
            reports.push(report);
            return second.promise;
        });
        api.cancel.mockReturnValueOnce(cancel.promise);
        const {home} = renderUpdater(api);
        fireEvent.click(home.getByRole('button', {name: '检查更新'}));
        fireEvent.click(within(await screen.findByRole('dialog', {name: '发现新版本'}))
            .getByRole('button', {name: '下载更新'}));
        fireEvent.click(screen.getByRole('button', {name: '取消下载'}));
        expect(api.cancel).toHaveBeenCalledTimes(1);

        await act(async () => cancel.resolve());
        act(() => reports[0]({received: 10485760, total: 10485760}));
        expect(screen.getByRole('dialog', {name: '正在取消下载'})).toBeInTheDocument();
        expect(screen.queryByRole('button', {name: '下载更新'})).not.toBeInTheDocument();
        await act(async () => first.reject(new UpdateError('已取消下载。')));
        expect(screen.getByRole('status')).toHaveTextContent('已取消下载。');

        fireEvent.click(screen.getByRole('button', {name: '下载更新'}));
        expect(api.download).toHaveBeenCalledTimes(2);
        act(() => reports[0]({received: 10485760, total: 10485760}));
        act(() => reports[1]({received: 1048576, total: 10485760}));
        expect(screen.getByRole('progressbar')).toHaveAttribute('value', '1048576');
        await act(async () => second.resolve());
        expect(screen.getByRole('dialog', {name: '更新已下载'})).toBeInTheDocument();
    });

    it('uses safe API errors and lets an unsaved-work blocker recover without redownloading', async () => {
        const api = mockApi();
        api.check.mockRejectedValueOnce(new Error('private/raw/error'));
        api.download.mockRejectedValueOnce(new UpdateError('更新包校验未通过。'));
        api.install.mockRejectedValueOnce(new Error('private/raw/install/error'));
        const prepare = vi.fn().mockRejectedValueOnce(new Error('书稿包含未保存的修改。')).mockResolvedValue(undefined);
        const {home} = renderUpdater(api, prepare);
        fireEvent.click(home.getByRole('button', {name: '检查更新'}));
        expect(await screen.findByRole('alert')).toHaveTextContent('检查更新失败，请重试。');
        expect(screen.queryByText('private/raw/error')).not.toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', {name: '重新检查'}));
        await screen.findByRole('dialog', {name: '发现新版本'});
        fireEvent.click(screen.getByRole('button', {name: '下载更新'}));
        expect(await screen.findByRole('alert')).toHaveTextContent('更新包校验未通过。');
        expect(screen.getByRole('button', {name: '重新检查更新'})).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', {name: '下载更新'}));
        await screen.findByRole('dialog', {name: '更新已下载'});
        fireEvent.click(screen.getByRole('button', {name: '安装并重启'}));
        expect(await screen.findByRole('alert')).toHaveTextContent('书稿包含未保存的修改。');
        expect(api.install).not.toHaveBeenCalled();
        expect(screen.getByRole('button', {name: '安装并重启'})).toBeEnabled();
        fireEvent.click(screen.getByRole('button', {name: '安装并重启'}));
        expect(await screen.findByRole('alert')).toHaveTextContent('安装更新失败，请重新检查更新。');
        expect(screen.queryByText('private/raw/install/error')).not.toBeInTheDocument();
        expect(api.download).toHaveBeenCalledTimes(2);
    });

    it('protects modal keyboard focus, including custom shortcut modifiers', async () => {
        const {home} = renderUpdater();
        const trigger = home.getByRole('button', {name: '检查更新'});
        fireEvent.click(trigger);
        const dialog = await screen.findByRole('dialog', {name: '发现新版本'});
        const withinDialog = within(dialog);
        const close = withinDialog.getByRole('button', {name: '稍后更新'});
        const confirm = withinDialog.getByRole('button', {name: '下载更新'});
        const notes = withinDialog.getByRole('region', {name: '更新说明'});
        expect(close).toHaveFocus();
        fireEvent.keyDown(close, {key: 'Tab'});
        expect(confirm).toHaveFocus();
        fireEvent.keyDown(confirm, {key: 'Tab'});
        expect(notes).toHaveFocus();
        const globalShortcut = vi.fn();
        window.addEventListener('keydown', globalShortcut, true);
        try {
            fireEvent.keyDown(notes, {key: 'w', metaKey: true});
            expect(globalShortcut).not.toHaveBeenCalled();
        } finally {
            window.removeEventListener('keydown', globalShortcut, true);
        }
        fireEvent.keyDown(notes, {key: 'Escape'});
        expect(trigger).toHaveFocus();
    });

    it('restores the desktop trigger after StrictMode replays the dialog effects', async () => {
        const api = mockApi();
        render(
            <StrictMode>
                <UpdateProvider api={api} prepareToInstall={vi.fn()}>
                    <CheckUpdatesButton/>
                </UpdateProvider>
            </StrictMode>,
        );
        const trigger = screen.getByRole('button', {name: '检查更新'});
        fireEvent.click(trigger);
        const available = await screen.findByRole('dialog', {name: '发现新版本'});
        fireEvent.click(within(available).getByRole('button', {name: '稍后更新'}));
        expect(trigger).toHaveFocus();
    });

    it('discards an obsolete check when unmounted without StrictMode cleanup calls before user actions', async () => {
        const api = mockApi();
        const pending = deferred<UpdateInfo | null>();
        api.check.mockReturnValueOnce(pending.promise);
        const {unmount} = render(
            <StrictMode>
                <UpdateProvider api={api} prepareToInstall={vi.fn()}>
                    <CheckUpdatesButton/>
                </UpdateProvider>
            </StrictMode>,
        );
        expect(api.discard).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', {name: '检查更新'}));
        unmount();
        expect(api.discard).toHaveBeenCalledTimes(1);
        await act(async () => pending.resolve(release));
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('preserves a caller-supplied check callback and the browser fallback', async () => {
        const api = mockApi();
        const legacy = vi.fn().mockResolvedValue(undefined);
        const {unmount} = render(
            <UpdateProvider api={api} prepareToInstall={vi.fn()}>
                <CheckUpdatesButton onCheckUpdates={legacy}/>
            </UpdateProvider>,
        );
        fireEvent.click(screen.getByRole('button', {name: '检查更新'}));
        await waitFor(() => expect(legacy).toHaveBeenCalledTimes(1));
        expect(api.check).not.toHaveBeenCalled();
        unmount();

        render(<UpdateProvider prepareToInstall={vi.fn()}><CheckUpdatesButton/></UpdateProvider>);
        fireEvent.click(screen.getByRole('button', {name: '检查更新'}));
        expect(screen.getByRole('status')).toHaveTextContent('当前版本暂未接入自动检查更新。');
    });
});
