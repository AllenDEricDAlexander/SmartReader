import {act, fireEvent, render, renderHook, screen, waitFor} from '@testing-library/react';
import {StrictMode} from 'react';
import {afterEach, expect, it, vi} from 'vitest';
import {libraryUiFixture, paperFixture} from '../library/libraryUiTestUtils';
import {paperToPersistedDocument} from '../library/readerSessionPersistence';
import {createPersistenceApi, type PersistenceApi} from '../persistence/persistenceApi';
import {defaultReaderPreferences} from '../preferences/preferencesStore';
import {App} from './App';
import {useReaderStartup} from './useReaderStartup';

afterEach(() => vi.restoreAllMocks());

function native() {
    return {
        ...createPersistenceApi(async () => { throw new Error('unexpected native request'); }),
        loadPreferences: vi.fn(async () => defaultReaderPreferences),
        listTags: vi.fn(async () => []),
        loadCacheStats: vi.fn(async () => ({fileCount: 0, totalBytes: 100, usedBytes: 0})),
        listRecentDocuments: vi.fn(async () => []),
        listFavoriteDocuments: vi.fn<PersistenceApi['listFavoriteDocuments']>(async () => []),
        saveReaderSession: vi.fn(async () => undefined),
        loadReaderSession: vi.fn(async () => null),
        loadBookmarkDashboard: vi.fn(async () => ({totalBookmarks: 0, groups: []})),
        listAllAnnotations: vi.fn(async () => []),
        loadPdfOutlineOverride: async () => null,
    };
}

async function setup(restore = false) {
    let sequence = 0;
    const create = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:arch-' + ++sequence);
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const persistence = native();
    const research = await libraryUiFixture([{
        ...paperFixture('read', '阅读测试'), lastReadAt: '2026-12-01', lastPage: 6, pageCount: 20,
    }]);
    const readPdf = vi.spyOn(research.library, 'readPdf');
    if (restore) {
        await research.library.saveReaderSession({activePaperId: 'read', openPaperIds: ['read']});
        readPdf.mockRejectedValueOnce(new Error('本次读取未完成'));
    }
    render(<StrictMode><App research={research} persistence={persistence}
        bridge={{openNativePdf: vi.fn(), readDesktopPdf: vi.fn()}}
        viewerRenderer={({onPageChange}) => <button onClick={() => onPageChange(7, 20)}>报告进度</button>}/>
    </StrictMode>);
    return {create, revoke, readPdf, persistence};
}

it('starts one read per native dataset under StrictMode, loading cross-document details only when requested', async () => {
    const {persistence, create, revoke} = await setup();
    await waitFor(() => expect(persistence.loadReaderSession).toHaveBeenCalledOnce());
    for (const read of [persistence.loadPreferences, persistence.listRecentDocuments, persistence.listTags,
        persistence.listFavoriteDocuments, persistence.loadCacheStats]) expect(read).toHaveBeenCalledOnce();
    expect(persistence.loadBookmarkDashboard).not.toHaveBeenCalled();
    expect(persistence.listAllAnnotations).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', {name: /继续阅读 阅读测试/}));
    const progress = await screen.findByRole('button', {name: '报告进度'});
    fireEvent.click(progress);
    fireEvent.click(progress);
    expect(create).toHaveBeenCalledOnce();
    expect(screen.getByLabelText('阅读状态')).toHaveTextContent('第 7 / 20 页');
    fireEvent.keyDown(window, {key: 'k', ctrlKey: true});
    await waitFor(() => expect(persistence.listAllAnnotations).toHaveBeenCalledOnce());
    expect(persistence.loadBookmarkDashboard).toHaveBeenCalledOnce();
    fireEvent.keyDown(screen.getByRole('searchbox', {name: '全局搜索关键词'}), {key: 'Escape'});
    fireEvent.click(screen.getByRole('button', {name: '关闭文档 read.pdf'}));
    expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:arch-1');
});

it('recovers a failed managed restore in the same tab', async () => {
    const {create, readPdf} = await setup(true);
    fireEvent.click(await screen.findByRole('tab', {name: 'read.pdf'}));
    fireEvent.click(await screen.findByRole('button', {name: '重试'}));
    await screen.findByRole('button', {name: '报告进度'});
    expect(screen.getByLabelText('阅读状态')).toHaveTextContent('第 6 / 20 页');
    expect(readPdf).toHaveBeenCalledTimes(2);
    expect(create).toHaveBeenCalledOnce();
});

it('ignores a pending managed retry after its tab is closed', async () => {
    const {create, readPdf} = await setup(true);
    fireEvent.click(await screen.findByRole('tab', {name: 'read.pdf'}));
    let resolve!: (value: Uint8Array) => void;
    readPdf.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    fireEvent.click(await screen.findByRole('button', {name: '重试'}));
    fireEvent.click(screen.getByRole('button', {name: '关闭文档 read.pdf'}));
    await act(async () => resolve(Uint8Array.of(1)));
    expect(screen.queryByRole('tab', {name: 'read.pdf'})).toBeNull();
    expect(create).not.toHaveBeenCalled();
});

it('does not replace a changed favorite with stale startup results or lose other native favorites', async () => {
    const base = native();
    const row = {...paperToPersistedDocument(paperFixture()), documentKey: 'desktop:/one'};
    const other = {...row, documentKey: 'desktop:/two'};
    let release!: () => void;
    base.listFavoriteDocuments.mockImplementationOnce(() => new Promise(done => { release = () => done([other]); }))
        .mockResolvedValueOnce([row, other, paperToPersistedDocument(paperFixture('stale'))]);
    const {result} = renderHook(() => useReaderStartup(base, base, true));
    await waitFor(() => expect(base.listFavoriteDocuments).toHaveBeenCalledOnce());
    act(() => result.current.setFavoriteDocuments([row]));
    await act(async () => release());
    expect(result.current.favoriteDocuments).toEqual([row, other]);
    expect(base.listFavoriteDocuments).toHaveBeenCalledTimes(2);
});

async function delayedRestore() {
    const research = await libraryUiFixture([
        {...paperFixture('new', '手动打开'), lastReadAt: '2026-12-09', lastPage: 2, pageCount: 20},
        paperFixture('first'), paperFixture('second'),
    ]);
    await research.library.saveReaderSession({activePaperId: 'first', openPaperIds: ['first', 'second']});
    const persistence = native();
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:ready');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const read = vi.spyOn(research.library, 'readPdf');
    const mount = () => render(<App research={research} persistence={persistence}
        bridge={{openNativePdf: vi.fn(), readDesktopPdf: vi.fn()}}
        viewerRenderer={() => <span>文档就绪</span>}/>);
    return {mount, persistence, read};
}

it('does not let a late startup snapshot replace a document opened explicitly while history was loading', async () => {
    const {mount, persistence, read} = await delayedRestore();
    let release!: () => void;
    persistence.listRecentDocuments.mockImplementationOnce(() => new Promise(done => { release = () => done([]); }));
    mount();
    await waitFor(() => expect(persistence.loadReaderSession).toHaveBeenCalledOnce());
    fireEvent.click(await screen.findByRole('button', {name: /继续阅读 手动打开/}));
    await screen.findByText('文档就绪');
    await act(async () => release());
    expect(read).toHaveBeenCalledExactlyOnceWith('new');
    expect(screen.getByRole('tab', {name: 'new.pdf'})).toHaveAttribute('aria-selected', 'true');
});

it('skips background reads for a tab closed while the selected file was still loading', async () => {
    const {mount, read} = await delayedRestore();
    let release!: () => void;
    read.mockImplementationOnce(() => new Promise(done => { release = () => done(Uint8Array.of(1)); }));
    mount();
    fireEvent.click(await screen.findByRole('button', {name: '关闭文档 second.pdf'}));
    await act(async () => release());
    expect(read).toHaveBeenCalledExactlyOnceWith('first');
    expect(screen.queryByRole('tab', {name: 'second.pdf'})).toBeNull();
});

it('shows the existing recovery error if the explicit restore request fails', async () => {
    const {mount, persistence} = await delayedRestore();
    persistence.loadPreferences.mockResolvedValue({...defaultReaderPreferences, sessionRestoreEnabled: false});
    mount();
    fireEvent.click(await screen.findByRole('button', {name: '会话恢复 2'}));
    persistence.loadReaderSession.mockRejectedValueOnce(new Error('unavailable'));
    fireEvent.click(screen.getByRole('button', {name: '恢复上次会话'}));
    expect(await screen.findByText('会话恢复失败，请检查文献是否仍可访问。')).toBeInTheDocument();
});
