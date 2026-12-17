import {invoke} from '@tauri-apps/api/core';
import {open} from '@tauri-apps/plugin-dialog';
import {act, fireEvent, screen, waitFor, within} from '@testing-library/react';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {isTauriRuntimeAvailable} from '../platform/tauriRuntime';
import {renderApp} from '../test/renderApp';
import {CacheSettings} from './CacheSettings';

vi.mock('@tauri-apps/api/core', () => ({invoke: vi.fn()}));
vi.mock('@tauri-apps/plugin-dialog', () => ({open: vi.fn()}));
vi.mock('../platform/tauriRuntime', () => ({isTauriRuntimeAvailable: vi.fn()}));

const defaultLocation = {
    directory: '/Users/reader/Library/Application Support/com.smartreader.app',
    defaultDirectory: '/Users/reader/Library/Application Support/com.smartreader.app',
    databaseBytes: 384 * 1024 ** 2,
    fileCount: 2,
    cacheBytes: 8 * 1024 ** 2,
    isDefault: true,
    cleanupPending: false,
};
const customLocation = {...defaultLocation, directory: '/Volumes/Local Data/SmartReader', isDefault: false};
const cacheStats = {usedBytes: 0, totalBytes: 5 * 1024 ** 3, fileCount: 0};

beforeEach(() => {
    vi.mocked(invoke).mockReset();
    vi.mocked(open).mockReset();
    vi.mocked(isTauriRuntimeAvailable).mockReturnValue(false);
});

async function renderDesktop(location = defaultLocation) {
    vi.mocked(isTauriRuntimeAvailable).mockReturnValue(true);
    vi.mocked(invoke).mockResolvedValueOnce(location);
    renderApp(<CacheSettings openSessionCount={2} recentDocumentCount={3} cacheStats={cacheStats}/>);
    expect(await screen.findByText(location.directory)).toBeInTheDocument();
}

describe('CacheSettings', () => {
    it('shows the cache capacity, usage and file count moved from home', () => {
        renderApp(<CacheSettings openSessionCount={2} recentDocumentCount={3}
                                 cacheStats={{
                                     usedBytes: 1.24 * 1024 ** 3,
                                     totalBytes: 5 * 1024 ** 3,
                                     fileCount: 42
                                 }}/>);
        expect(screen.getByText('1.24 GB / 5 GB')).toBeInTheDocument();
        expect(screen.getByText('25%')).toBeInTheDocument();
        expect(screen.getByText('已缓存 42 个文件')).toBeInTheDocument();
        expect(screen.getByRole('progressbar', {name: '本地缓存使用量'})).toHaveAttribute('aria-valuenow', '25');
        expect(screen.getByText('2 个活动阅读会话')).toBeInTheDocument();
        expect(screen.getByText('内存 LRU · 128 MB 上限')).toBeInTheDocument();
        expect(screen.getByText('3 条记录')).toBeInTheDocument();
        expect(screen.queryByRole('heading', {name: '存储位置'})).not.toBeInTheDocument();
        expect(invoke).not.toHaveBeenCalled();
    });

    it.each([
        [8 * 1024 ** 3, 5 * 1024 ** 3, '100'],
        [0, 0, '0'],
        [Number.NaN, 5 * 1024 ** 3, '0'],
    ])('keeps usage within bounds for %s used bytes and %s total bytes', (usedBytes, totalBytes, expected) => {
        renderApp(<CacheSettings openSessionCount={0} recentDocumentCount={0}
                                 cacheStats={{usedBytes, totalBytes, fileCount: 0}}/>);
        expect(screen.getByRole('progressbar', {name: '本地缓存使用量'})).toHaveAttribute('aria-valuenow', expected);
    });

    it('explains that manual disk cache cleanup is unavailable', () => {
        renderApp(<CacheSettings openSessionCount={0} recentDocumentCount={0}/>);
        const cleanup = screen.getByRole('button', {name: '清理磁盘缓存'});
        expect(cleanup).toBeDisabled();
        expect(cleanup).toHaveAccessibleDescription('当前版本暂不支持手动清理磁盘缓存。');
    });

    it('confirms desktop migration and updates location and cache usage after success', async () => {
        await renderDesktop();
        vi.mocked(open).mockResolvedValueOnce(customLocation.directory);
        let complete!: (location: typeof customLocation) => void;
        vi.mocked(invoke).mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));

        fireEvent.click(screen.getByRole('button', {name: '选择文件夹'}));
        const dialog = await screen.findByRole('dialog', {name: '确认迁移本地数据'});
        expect(open).toHaveBeenCalledWith({directory: true, multiple: false});
        expect(within(dialog).getByText(customLocation.directory)).toBeInTheDocument();
        expect(within(dialog).getByText('392 MB')).toBeInTheDocument();
        expect(within(dialog).getByRole('button', {name: '取消'})).toHaveFocus();
        expect(invoke).toHaveBeenCalledTimes(1);

        const start = within(dialog).getByRole('button', {name: '开始迁移'});
        fireEvent.click(start);
        fireEvent.click(start);
        fireEvent.keyDown(dialog, {key: 'Escape'});
        expect(dialog).toHaveAttribute('aria-busy', 'true');
        expect(within(dialog).getByRole('status')).toHaveTextContent('正在迁移');
        expect(invoke).toHaveBeenCalledTimes(2);
        expect(invoke).toHaveBeenLastCalledWith('move_storage', {directory: customLocation.directory});

        await act(async () => complete({...customLocation, cacheBytes: 16 * 1024 ** 2, fileCount: 3}));
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(screen.getByText(customLocation.directory)).toBeInTheDocument();
        expect(screen.getByText('16 MB / 5 GB')).toBeInTheDocument();
        expect(screen.getByText('已缓存 3 个文件')).toBeInTheDocument();
        expect(screen.getByRole('status')).toHaveTextContent('迁移完成');
    });

    it('allows canceling the picker and confirmation and ignores the currently selected directory', async () => {
        await renderDesktop();
        const pick = screen.getByRole('button', {name: '选择文件夹'});
        vi.mocked(open).mockResolvedValueOnce(null).mockResolvedValueOnce(defaultLocation.directory)
            .mockResolvedValueOnce(customLocation.directory);
        fireEvent.click(pick);
        await waitFor(() => expect(pick).toBeEnabled());
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        fireEvent.click(pick);
        expect(await screen.findByRole('status')).toHaveTextContent('已在使用这个文件夹');

        fireEvent.click(pick);
        const dialog = await screen.findByRole('dialog', {name: '确认迁移本地数据'});
        fireEvent.keyDown(dialog, {key: 'Escape'});
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(invoke).toHaveBeenCalledTimes(1);
    });

    it('retains the active path after failure and warns about cleanup after restoring the default', async () => {
        await renderDesktop(customLocation);
        vi.mocked(invoke).mockRejectedValueOnce('目标文件夹已存在同名数据库。')
            .mockResolvedValueOnce({...defaultLocation, cleanupPending: true});
        fireEvent.click(screen.getByRole('button', {name: '恢复默认位置'}));
        const dialog = screen.getByRole('dialog');
        expect(within(dialog).getByText(defaultLocation.directory)).toBeInTheDocument();
        fireEvent.click(within(dialog).getByRole('button', {name: '开始迁移'}));
        expect(await within(dialog).findByRole('alert')).toHaveTextContent('目标文件夹已存在同名数据库。');
        expect(screen.getByText(customLocation.directory)).toBeInTheDocument();
        fireEvent.click(within(dialog).getByRole('button', {name: '开始迁移'}));
        await waitFor(() => expect(dialog).not.toBeInTheDocument());
        expect(screen.getByText(defaultLocation.directory)).toBeInTheDocument();
        expect(screen.getByText('新位置已启用，原位置仍有文件未清理。')).toBeInTheDocument();
    });

    it('can retry a failed location lookup while keeping the original cache metrics', async () => {
        vi.mocked(isTauriRuntimeAvailable).mockReturnValue(true);
        vi.mocked(invoke).mockRejectedValueOnce('unavailable').mockResolvedValueOnce(defaultLocation);
        renderApp(<CacheSettings openSessionCount={2} recentDocumentCount={3} cacheStats={cacheStats}/>);
        expect(await screen.findByRole('alert')).toHaveTextContent('无法读取当前存储位置');
        expect(screen.getByText('0 B / 5 GB')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', {name: '重试'}));
        expect(await screen.findByText(defaultLocation.directory)).toBeInTheDocument();
        expect(screen.getByText('8 MB / 5 GB')).toBeInTheDocument();
    });
});
