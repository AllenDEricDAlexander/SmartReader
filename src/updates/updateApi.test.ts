import {beforeEach, expect, it, vi} from 'vitest';
import {invoke} from '@tauri-apps/api/core';
import {desktopUpdateApi, UpdateError, type UpdateProgress} from './updateApi';

vi.mock('@tauri-apps/api/core', () => ({
    invoke: vi.fn(),
    Channel: class {
        constructor(readonly onmessage: (value: UpdateProgress) => void) {}
    },
}));

beforeEach(() => { vi.resetAllMocks(); });

it('sends only version and progress channel and uses separate explicit install and cancel commands', async () => {
    const onProgress = vi.fn();
    await desktopUpdateApi.check();
    await desktopUpdateApi.download('0.3.1', onProgress);
    const progress = vi.mocked(invoke).mock.calls[1][1] as {progress: {onmessage(value: UpdateProgress): void}};
    progress.progress.onmessage({received: 4, total: 10});
    expect(onProgress).toHaveBeenCalledWith({received: 4, total: 10});
    await desktopUpdateApi.cancel();
    await desktopUpdateApi.install('0.3.1');
    await desktopUpdateApi.discard();
    await desktopUpdateApi.openReleases();
    expect(vi.mocked(invoke).mock.calls).toEqual([
        ['check_app_update', undefined],
        ['download_app_update', {version: '0.3.1', progress: progress.progress}],
        ['cancel_app_update', undefined],
        ['install_app_update', {version: '0.3.1'}],
        ['discard_app_update', undefined],
        ['open_app_releases', undefined],
    ]);
});

it('translates only allowlisted codes without displaying raw native errors', async () => {
    vi.mocked(invoke).mockRejectedValueOnce('integrity').mockRejectedValueOnce('unavailable')
        .mockRejectedValueOnce(new Error('internal')).mockRejectedValueOnce('constructor');
    await expect(desktopUpdateApi.download('0.3.1', vi.fn())).rejects.toThrow('校验未通过');
    await expect(desktopUpdateApi.check()).rejects.toThrow('GitHub 发布页');
    await expect(desktopUpdateApi.install('0.3.1')).rejects.toEqual(new UpdateError('更新操作失败，请稍后重试。'));
    await expect(desktopUpdateApi.check()).rejects.toThrow('更新操作失败');
});
