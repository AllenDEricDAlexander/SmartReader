import {act, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {libraryUiFixture, paperFixture} from '../library/libraryUiTestUtils';
import {createPersistenceApi, type PersistedDocument, type PersistenceApi} from '../persistence/persistenceApi';
import {defaultReaderPreferences} from '../preferences/preferencesStore';
import type {PdfRenderer} from '../viewer/PdfViewerBridge';
import {App} from './App';

const legacy: PersistedDocument = {
    documentKey: 'desktop:/papers/legacy.pdf', displayName: 'legacy.pdf', path: '/papers/legacy.pdf',
    lastPage: 8, pageCount: 20, progress: 0.4, missing: false, fileSize: 128, tagIds: [],
    modifiedAt: null, lastOpenedAt: '2026-12-02T01:02:03Z',
};
const viewer: PdfRenderer = ({onPageChange}) =>
    <button onClick={() => onPageChange(11, 20)}>前往第十一页</button>;

async function setup(overrides: Partial<PersistenceApi> = {}, mode: 'empty' | 'managed' | 'legacy' = 'empty') {
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:reading-entry');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const readDesktopPdf = vi.fn(async () => ({
        source: {kind: 'desktop-path' as const, path: legacy.path!, name: legacy.displayName},
        bytes: new Uint8Array([37, 80, 68, 70, 45]),
        fileSize: 5, modifiedAt: null,
    }));
    const persistence: PersistenceApi = {
        ...createPersistenceApi(async () => { throw new Error('Unexpected persistence request'); }),
        loadPreferences: async () => defaultReaderPreferences,
        listTags: async () => [],
        loadCacheStats: async () => ({fileCount: 0, totalBytes: 1000, usedBytes: 0}),
        listRecentDocuments: async () => [],
        listFavoriteDocuments: async () => [],
        getDocument: vi.fn(async () => legacy),
        saveDocument: vi.fn(async () => undefined),
        saveReaderSession: async () => undefined,
        loadReaderSession: async () => null,
        listBookmarks: async () => [],
        listAnnotations: async () => [],
        loadBookmarkDashboard: async () => ({totalBookmarks: 0, groups: []}),
        listAllAnnotations: async () => [],
        loadPdfOutlineOverride: async () => null,
        ...overrides,
    };
    const services = await libraryUiFixture(mode === 'managed' ? [{
        ...paperFixture('read', '阅读进度研究'), lastReadAt: '2026-12-01T12:00:00Z', lastPage: 6, pageCount: 20,
    }] : []);
    const readPdf = vi.spyOn(services.library, 'readPdf');
    render(<App research={mode === 'legacy' ? undefined : services} persistence={persistence} bridge={{openNativePdf: vi.fn(), readDesktopPdf}}
                viewerRenderer={viewer}/>);
    return {services, readPdf, readDesktopPdf, persistence};
}

afterEach(() => vi.restoreAllMocks());

function openSearch() {
    fireEvent.keyDown(window, {key: 'k', ctrlKey: true});
    return screen.getByRole('searchbox', {name: '全局搜索关键词'});
}

describe('首页和搜索的阅读入口', () => {
    it('resumes a managed document and uses its live tab for the next visit without rereading the file', async () => {
        const {readPdf} = await setup({}, 'managed');
        fireEvent.click(await screen.findByRole('button', {name: /继续阅读 阅读进度研究，第 6/}));
        await screen.findByRole('button', {name: '前往第十一页'});
        expect(screen.getByLabelText('阅读状态')).toHaveTextContent('第 6 / 20 页');
        fireEvent.click(screen.getByRole('button', {name: '前往第十一页'}));
        fireEvent.click(within(screen.getByLabelText('文档导航栏')).getByRole('button', {name: '首页'}));
        fireEvent.click(await screen.findByRole('button', {name: /继续阅读 阅读进度研究，第 11/}));
        await screen.findByRole('button', {name: '前往第十一页'});
        expect(screen.getByLabelText('阅读状态')).toHaveTextContent('第 11 / 20 页');
        expect(readPdf).toHaveBeenCalledOnce();
    });

    it('shows the current page after resume, a viewer jump, and switching tabs with an unfinished edit', async () => {
        await setup({listFavoriteDocuments: async () => [legacy]}, 'managed');
        fireEvent.click(await screen.findByRole('button', {name: /继续阅读 阅读进度研究/}));
        const page = await screen.findByRole('textbox', {name: 'Page number'});
        expect(page).toHaveValue('6');
        fireEvent.click(screen.getByRole('button', {name: '前往第十一页'}));
        expect(page).toHaveValue('11');
        fireEvent.change(openSearch(), {target: {value: 'legacy'}});
        fireEvent.click(screen.getByRole('button', {name: /文件.*legacy.pdf.*打开文件/}));
        await screen.findByRole('tab', {name: 'legacy.pdf'});
        expect(screen.getByLabelText('Page number')).toHaveValue('8');
        fireEvent.change(screen.getByLabelText('Page number'), {target: {value: '17'}});
        fireEvent.click(screen.getByRole('tab', {name: 'read.pdf'}));
        expect(screen.getByLabelText('Page number')).toHaveValue('11');
        fireEvent.click(screen.getByRole('tab', {name: 'legacy.pdf'}));
        expect(screen.getByLabelText('Page number')).toHaveValue('8');
    });

    it('allows replacing the page number and guards composed, invalid and out-of-range input', async () => {
        await setup({}, 'managed');
        fireEvent.click(await screen.findByRole('button', {name: /继续阅读 阅读进度研究/}));
        const page = await screen.findByRole<HTMLInputElement>('textbox', {name: 'Page number'});
        page.focus();
        expect([page.selectionStart, page.selectionEnd]).toEqual([0, 1]);
        for (const value of ['21', '0', '3.5', '1e1']) {
            fireEvent.change(page, {target: {value}});
            expect(page).toHaveAttribute('aria-invalid', 'true');
            expect(screen.queryByRole('button', {name: 'Go to page'})).not.toBeInTheDocument();
            fireEvent.keyDown(page, {key: 'Enter'});
            expect(screen.getByLabelText('阅读状态')).toHaveTextContent('第 6 / 20 页');
        }
        fireEvent.blur(page);
        expect(page).toHaveValue('6');
        fireEvent.change(page, {target: {value: '17'}});
        fireEvent.keyDown(page, {key: 'Enter', isComposing: true});
        fireEvent.keyDown(page, {key: 'Enter', keyCode: 229});
        expect(screen.getByLabelText('阅读状态')).toHaveTextContent('第 6 / 20 页');
        fireEvent.keyDown(page, {key: 'Enter'});
        expect(screen.getByLabelText('阅读状态')).toHaveTextContent('第 17 / 20 页');
        expect(page).toHaveValue('17');
    });

    it.each(['empty', 'legacy'] as const)('preserves page and tags when resuming a desktop record (%s)', async (mode) => {
        const record = {...legacy, tagIds: [9]};
        const {persistence} = await setup({
            listRecentDocuments: async () => [record], getDocument: async () => record,
        }, mode);
        fireEvent.click(await screen.findByRole('button', {name: /继续阅读 legacy.pdf，第 8/}));
        await screen.findByRole('button', {name: '前往第十一页'});
        expect(screen.getByLabelText('阅读状态')).toHaveTextContent('第 8 / 20 页');
        expect(persistence.saveDocument).toHaveBeenCalledWith(expect.objectContaining({
            lastPage: 8, progress: 0.4, tagIds: [9], documentKey: legacy.documentKey,
        }));
        fireEvent.click(within(screen.getByLabelText('文档导航栏')).getByRole('button', {name: '首页'}));
        expect(await screen.findByRole('button', {name: /继续阅读 legacy.pdf，第 8/})).toBeEnabled();
    });

    it('shows a recoverable error if a path disappears while opening from home', async () => {
        const {readDesktopPdf} = await setup({listRecentDocuments: async () => [legacy]});
        readDesktopPdf.mockRejectedValueOnce(new Error('private detail'));
        fireEvent.click(await screen.findByRole('button', {name: /继续阅读 legacy.pdf/}));
        const notice = await screen.findByRole('dialog', {name: '打开失败'});
        expect(notice).toHaveTextContent('请检查文件');
        expect(screen.queryByText(/private detail/)).not.toBeInTheDocument();
        fireEvent.click(within(notice).getByRole('button', {name: '关闭'}));
        expect(screen.getByRole('button', {name: '打开本地 PDF'})).toBeEnabled();
        expect(screen.queryByRole('button', {name: /继续阅读 legacy.pdf/})).not.toBeInTheDocument();
    });

    it.each(['收藏', '全局搜索'])('can reopen a hidden desktop record from %s without importing a new paper', async (entry) => {
        const {persistence, readDesktopPdf, services} = await setup({listFavoriteDocuments: async () => [legacy]});
        const favorite = await screen.findByRole('button', {name: '打开收藏文件 legacy.pdf'});
        expect(screen.queryByRole('button', {name: /继续阅读 legacy/})).not.toBeInTheDocument();
        if (entry === '收藏') fireEvent.click(favorite);
        else {
            fireEvent.change(openSearch(), {target: {value: 'legacy'}});
            fireEvent.click(screen.getByRole('button', {name: /文件.*legacy.pdf.*打开文件/}));
        }
        await screen.findByRole('button', {name: '前往第十一页'});
        expect(screen.getByLabelText('阅读状态')).toHaveTextContent('第 8 / 20 页');
        expect(readDesktopPdf).toHaveBeenCalledExactlyOnceWith(legacy.path);
        expect(persistence.getDocument).toHaveBeenCalledWith(legacy.documentKey);
        expect(services.library.getView().papers).toEqual([]);
    });

    it('reports a failed record lookup safely and never treats a search path as file access authority', async () => {
        const {readDesktopPdf} = await setup({
            listFavoriteDocuments: async () => [legacy],
            getDocument: async () => { throw new Error('private detail'); },
        });
        await screen.findByRole('button', {name: '打开收藏文件 legacy.pdf'});
        fireEvent.change(openSearch(), {target: {value: 'legacy'}});
        fireEvent.click(screen.getByRole('button', {name: /文件.*legacy.pdf.*打开文件/}));
        expect(await screen.findByRole('alert')).toHaveTextContent('无法打开');
        expect(screen.queryByText(/private detail/)).not.toBeInTheDocument();
        expect(readDesktopPdf).not.toHaveBeenCalled();
    });

    it('retries a failed collection without closing search or discarding the query', async () => {
        const listAllAnnotations = vi.fn<PersistenceApi['listAllAnnotations']>()
            .mockRejectedValueOnce(new Error('private detail')).mockResolvedValue([]);
        await setup({listAllAnnotations});
        const input = openSearch();
        fireEvent.change(input, {target: {value: 'research'}});
        const retry = await screen.findByRole('button', {name: '重试加载'});
        await waitFor(() => expect(retry).toBeEnabled());
        expect(screen.queryByText(/private detail/)).not.toBeInTheDocument();
        fireEvent.click(retry);
        await waitFor(() => expect(screen.queryByRole('button', {name: '重试加载'})).not.toBeInTheDocument());
        expect(input).toHaveValue('research');
        expect(listAllAnnotations).toHaveBeenCalledTimes(2);
        expect(await screen.findByText('没有找到匹配结果。')).toBeInTheDocument();
    });

    it('removes the resume title on lock and discards an in-flight open', async () => {
        const {services, readPdf} = await setup({}, 'managed');
        const {library} = services;
        const vault = await act(async () => {
            const folder = await library.createFolder('测试分组');
            await library.categorize(['read'], [folder.id], 'move');
            return library.encryptFolder(folder.id, 'test-only-passphrase');
        });
        let finish!: (bytes: Uint8Array) => void;
        const pending = new Promise<Uint8Array>(resolve => { finish = resolve; });
        readPdf.mockReturnValueOnce(pending);
        fireEvent.click(await screen.findByRole('button', {name: /继续阅读 阅读进度研究/}));
        await waitFor(() => expect(readPdf).toHaveBeenCalled());
        let locking!: Promise<void>;
        act(() => { locking = library.lockVault(vault.id); });
        expect(screen.queryByText('阅读进度研究')).not.toBeInTheDocument();
        await act(() => locking);
        await act(async () => { finish(new Uint8Array([37, 80, 68, 70, 45])); });
        expect(screen.queryByRole('tab', {name: 'read.pdf'})).not.toBeInTheDocument();
        expect(screen.queryByText('阅读进度研究')).not.toBeInTheDocument();
        expect(URL.createObjectURL).not.toHaveBeenCalled();
    });
});
