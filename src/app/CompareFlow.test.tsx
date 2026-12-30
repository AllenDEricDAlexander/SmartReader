import {webcrypto} from 'node:crypto';
import {useEffect} from 'react';
import {act, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
import {libraryUiFixture, paperFixture} from '../library/libraryUiTestUtils';
import {createPersistenceApi} from '../persistence/persistenceApi';
import {defaultReaderPreferences} from '../preferences/preferencesStore';
import type {PdfRendererProps} from '../viewer/PdfViewerBridge';
import {ViewerController} from '../viewer/viewerController';
import {App} from './App';

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

function Page({fileUrl, onPageChange, annotations, onHighlightSelection, onLoadError, onZoomChange}: PdfRendererProps) {
    useEffect(() => onPageChange(1, 15), [fileUrl, onPageChange]);
    return <div data-testid="rendered-pdf" data-url={fileUrl}>
        {onHighlightSelection && <span>可新增批注</span>}
        <span>批注数量 {annotations.length}</span>
        <button type="button" onClick={() => onPageChange(7, 15)}>浏览到第七页</button>
        <button type="button" onClick={() => onPageChange(15, 15)}>浏览到末页</button>
        <button type="button" onClick={() => onZoomChange(1.4)}>模拟缩放</button>
        <button type="button" onClick={() => onLoadError?.({status: 'error', message: 'PDF 内容损坏'})}>模拟渲染错误</button>
    </div>;
}

async function setup(encrypted = false, withLibrary = true) {
    vi.stubGlobal('crypto', webcrypto);
    let sequence = 0;
    const create = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:pair-' + ++sequence);
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const research = await libraryUiFixture([
        paperFixture('a', '甲文献'), paperFixture('b', '乙文献'), paperFixture('c', '丙文献'),
    ]);
    const {library} = research;
    const protect = async () => {
        const folder = await library.createFolder('测试分类');
        await library.categorize(['b'], [folder.id], 'move');
        return library.encryptFolder(folder.id, 'local test only');
    };
    const vault = encrypted ? await protect() : null;
    const read = vi.spyOn(library, 'readPdf');
    const controller = new ViewerController();
    const zoom = vi.spyOn(controller, 'zoomIn');
    const persistence = {
        ...createPersistenceApi(async () => { throw new Error('unexpected native request'); }),
        loadPreferences: async () => defaultReaderPreferences,
        listTags: async () => [],
        loadCacheStats: async () => ({fileCount: 0, totalBytes: 100, usedBytes: 0}),
        listRecentDocuments: async () => [],
        listFavoriteDocuments: async () => [],
        saveReaderSession: async () => undefined,
        loadReaderSession: async () => null,
        loadBookmarkDashboard: async () => ({totalBookmarks: 0, groups: []}),
        listAllAnnotations: async () => [],
        loadPdfOutlineOverride: async () => null,
    };
    const view = render(<App research={withLibrary ? research : undefined} persistence={persistence} viewerController={controller}
                bridge={{openNativePdf: vi.fn(), readDesktopPdf: vi.fn()}}
                viewerRenderer={props => <Page {...props}/>}/>);
    if (withLibrary) await screen.findByRole('button', {name: '我的文献'});
    else await screen.findByLabelText('选择 PDF 文件');
    return {library, read, create, revoke, zoom, vault, controller, view};
}

const click = (name: string) => fireEvent.click(screen.getByRole('button', {name}));
const select = (name: string) => fireEvent.click(screen.getByRole('checkbox', {name: '选择 ' + name}));
const readerHome = () => within(screen.getByLabelText('文档导航栏')).getByRole('button', {name: '首页'});
const primary = () => within(screen.getByLabelText('PDF viewer surface'));
const peer = () => within(screen.getByRole('region', {name: '对照文献'}));
const page = (side: string) => screen.getByLabelText(side + '侧页码');
const doc = () => primary().getByTestId('rendered-pdf');
const other = () => peer().getByTestId('rendered-pdf');
const refTitle = () => screen.getByRole('button', {name: '更换对照文献'});

async function openOne(name = '甲文献') {
    click('我的文献');
    fireEvent.click(await screen.findByRole('button', {name: '阅读 ' + name}));
    await screen.findByTestId('rendered-pdf');
}

async function ready() {
    await waitFor(() => expect(screen.getByRole('button', {name: '联动翻页'})).toBeEnabled());
}

async function openPair() {
    click('我的文献');
    await screen.findByRole('checkbox', {name: '选择 乙文献'});
    select('乙文献');
    expect(screen.queryByRole('button', {name: '对比所选'})).not.toBeInTheDocument();
    select('甲文献');
    click('对比所选');
    await ready();
}

async function picker() {
    click(screen.queryByRole('button', {name: '更换对照文献'}) ? '更换对照文献' : '对比阅读');
    return within(await screen.findByRole('dialog', {name: '选择对照文献'}));
}

async function choose(name: string) {
    const dialog = await picker();
    fireEvent.click(dialog.getByRole('button', {name: '选择 ' + name}));
}

it('compares in the original reader, preserving the main PDF, its editing tools and normal zoom', async () => {
    const {read, create, revoke, controller} = await setup();
    expect(screen.queryByRole('button', {name: '对比阅读'})).not.toBeInTheDocument();
    expect(screen.queryByLabelText('文档导航栏')).not.toBeInTheDocument();
    await openOne();
    const original = doc();
    const zoom = vi.spyOn(controller, 'zoomTo');
    fireEvent.click(primary().getByText('模拟缩放'));
    await choose('乙文献');
    await ready();
    expect(doc()).toBe(original);
    expect(original).toHaveTextContent('可新增批注');
    expect(other()).not.toHaveTextContent('可新增批注');
    expect(screen.getByRole('button', {name: '新建批注'})).toBeEnabled();
    expect(screen.getByLabelText('Search text')).toBeEnabled();
    expect(screen.getByRole('button', {name: '当前阅读'})).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('tab', {name: '对比阅读'})).not.toBeInTheDocument();
    expect(screen.getByRole('tab', {name: 'a.pdf', selected: true})).toBeVisible();
    expect(screen.queryByRole('tab', {name: 'b.pdf'})).not.toBeInTheDocument();
    const url = other().dataset.url;
    fireEvent.click(primary().getByText('浏览到第七页'));
    click('左侧恢复原始大小');
    expect(page('左')).toHaveValue(7);
    expect(page('右')).toHaveValue(1);
    expect(screen.getByLabelText('左侧缩放比例')).toHaveTextContent('100%');
    click('退出对比');
    expect(zoom).toHaveBeenLastCalledWith(1.4);
    expect(screen.getByLabelText('Page number')).toHaveValue('7');
    expect(screen.getByRole('button', {name: '对比阅读'})).toHaveFocus();
    expect(screen.getByRole('button', {name: '当前阅读'})).toHaveAttribute('aria-expanded', 'true');
    expect(doc()).toBe(original);
    expect(read).toHaveBeenCalledTimes(2);
    expect(create).toHaveBeenCalledTimes(2);
    expect(revoke).toHaveBeenCalledExactlyOnceWith(url);
});

it('opens two checked documents in order in one real tab and resizes or swaps without remounting', async () => {
    const {read, create, revoke} = await setup();
    await openPair();
    expect(screen.getByLabelText('主文献工具栏')).toHaveTextContent('乙文献');
    expect(refTitle()).toHaveTextContent('甲文献');
    expect(read.mock.calls.map(([id]) => id)).toEqual(['b', 'a']);
    expect(screen.getByRole('tab', {name: 'b.pdf', selected: true})).toBeVisible();
    expect(screen.queryByRole('tab', {name: '对比阅读'})).not.toBeInTheDocument();
    const original = doc();
    const reference = other();
    const divider = screen.getByRole('separator', {name: '调整左右窗格宽度'});
    fireEvent.keyDown(divider, {key: 'ArrowRight'});
    expect(divider).toHaveAttribute('aria-valuenow', '55');
    fireEvent.keyDown(divider, {key: 'End'});
    expect(divider).toHaveAttribute('aria-valuenow', '68');
    fireEvent.doubleClick(divider);
    expect(divider).toHaveAttribute('aria-valuenow', '50');
    fireEvent.click(peer().getByText('浏览到第七页'));
    fireEvent.click(peer().getByText('模拟缩放'));
    click('交换左右');
    expect(page('左')).toHaveValue(7);
    expect(page('右')).toHaveValue(1);
    expect(screen.getByLabelText('左侧缩放比例')).toHaveTextContent('140%');
    expect(screen.getByLabelText('右侧缩放比例')).toHaveTextContent('100%');
    expect(doc()).toBe(original);
    expect(other()).toBe(reference);
    expect(create).toHaveBeenCalledTimes(2);
    expect(revoke).not.toHaveBeenCalled();
    fireEvent.click(readerHome());
    expect(revoke).toHaveBeenCalledExactlyOnceWith(reference.dataset.url);
    expect(screen.queryByRole('button', {name: '对比阅读'})).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', {name: 'b.pdf'}));
    await ready();
    expect(screen.getByLabelText('主文献工具栏')).toContainElement(page('右'));
    expect(read.mock.calls.map(([id]) => id)).toEqual(['b', 'a', 'a']);
    fireEvent.keyDown(window, {key: 'w', metaKey: true});
    expect(screen.queryByRole('tab', {name: 'b.pdf'})).not.toBeInTheDocument();
    await openOne('乙文献');
    expect(screen.queryByRole('region', {name: '对照文献'})).not.toBeInTheDocument();
});

it('limits typed page jumps to valid pages and keeps the two viewer controllers independent', async () => {
    const {controller} = await setup();
    const jump = vi.spyOn(ViewerController.prototype, 'jumpToPage');
    const fit = vi.spyOn(ViewerController.prototype, 'fitPage');
    await openPair();
    const tools = (side: string) => within(screen.getByRole('group', {name: side + '侧阅读工具'}));
    const go = (side: string) => tools(side).getByRole('button', {name: '跳转'});
    expect(tools('左').getByRole('button', {name: '左侧上一页'})).toBeDisabled();
    for (const value of ['2.5', '0', '16']) {
        fireEvent.change(page('左'), {target: {value}});
        expect(page('左')).toHaveAttribute('aria-invalid', 'true');
        expect(go('左')).toBeDisabled();
    }
    fireEvent.keyDown(page('左'), {key: 'Escape'});
    expect(page('左')).toHaveValue(1);
    fireEvent.change(page('左'), {target: {value: '8'}});
    fireEvent.click(go('左'));
    fireEvent.change(page('右'), {target: {value: '3'}});
    fireEvent.click(go('右'));
    expect(jump.mock.calls).toEqual([[8], [3]]);
    expect(jump.mock.contexts[0]).toBe(controller);
    expect(jump.mock.contexts[1]).not.toBe(controller);
    fireEvent.click(tools('右').getByRole('button', {name: '适合页面'}));
    expect(fit.mock.contexts[0]).toBe(jump.mock.contexts[1]);
    fireEvent.click(peer().getByText('浏览到末页'));
    expect(screen.getByRole('button', {name: '右侧下一页'})).toBeDisabled();
});

it('can open the reference at its page, switch tabs and keep reader commands on the primary PDF', async () => {
    const {zoom} = await setup();
    await openPair();
    fireEvent.click(peer().getByText('浏览到第七页'));
    click('单独阅读对照文献');
    const reader = await screen.findByRole('tab', {name: 'a.pdf', selected: true});
    expect(screen.queryByRole('region', {name: '对照文献'})).not.toBeInTheDocument();
    fireEvent.keyDown(window, {key: 'Tab', ctrlKey: true});
    await ready();
    expect(reader).toHaveAttribute('aria-selected', 'false');
    fireEvent.keyDown(window, {key: '=', metaKey: true});
    expect(zoom).toHaveBeenCalledOnce();
    expect(within(screen.getByLabelText('主文献工具栏')).getByRole('button', {name: '适合宽度'}))
        .toHaveAttribute('aria-pressed', 'false');
    fireEvent.keyDown(window, {key: ',', metaKey: true});
    expect(screen.getByRole('tab', {name: '设置', selected: true})).toBeVisible();
    click('关闭设置标签页');
    await ready();
    expect(refTitle()).toHaveTextContent('甲文献');
    click('关闭对照文献');
    expect(screen.getByRole('tab', {name: 'b.pdf', selected: true})).toBeVisible();
});

it('supports two pages of the same book and can continue on the reference page without a second tab', async () => {
    const {controller, read, create, revoke} = await setup();
    const jump = vi.spyOn(controller, 'jumpToPage');
    const restoreZoom = vi.spyOn(controller, 'zoomTo');
    await openOne();
    await choose('甲文献');
    await ready();
    expect(doc().dataset.url).toBe(other().dataset.url);
    expect(read).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledTimes(1);
    fireEvent.click(peer().getByText('浏览到第七页'));
    expect(page('左')).toHaveValue(1);
    expect(page('右')).toHaveValue(7);
    click('单独阅读对照文献');
    expect(jump).toHaveBeenCalledWith(7);
    expect(restoreZoom).toHaveBeenCalledBefore(jump);
    expect(screen.queryByRole('region', {name: '对照文献'})).not.toBeInTheDocument();
    expect(screen.getAllByRole('tab', {name: 'a.pdf'})).toHaveLength(1);
    expect(revoke).not.toHaveBeenCalled();
});

it('compares two pages of an unmanaged PDF without opening a second file or a library', async () => {
    const {create, revoke} = await setup(false, false);
    const file = new File(['%PDF-1.7'], 'sample.pdf', {type: 'application/pdf'});
    fireEvent.change(screen.getByLabelText('选择 PDF 文件'), {target: {files: [file]}});
    await screen.findByTestId('rendered-pdf');
    const dialog = await picker();
    fireEvent.click(dialog.getByRole('button', {name: '对照本篇'}));
    await ready();
    expect(refTitle()).toHaveTextContent('sample.pdf');
    expect(other().dataset.url).toBe(doc().dataset.url);
    expect(create).toHaveBeenCalledTimes(1);
    click('退出对比');
    expect(doc()).toBeVisible();
    expect(revoke).not.toHaveBeenCalled();
});

it('replaces only the reference, keeps notes current and frees temporary PDF URLs on unmount', async () => {
    const {library, read, revoke, view} = await setup();
    await openPair();
    const original = doc();
    const url = other().dataset.url;
    const paper = library.getPaper('a')!;
    const note = {
        id: -1, documentKey: 'paper:a', page: 2, type: 'note' as const, color: '#fff', text: '测试批注',
        quote: '测试引文', areas: [], createdAt: paper.addedAt, updatedAt: paper.updatedAt,
    };
    await act(() => library.updatePaper('a', {annotations: [note]}));
    expect(other()).toHaveTextContent('批注数量 1');
    expect(peer().getByText('测试批注')).toBeInTheDocument();
    await act(() => library.updatePaper('a', {annotations: []}));
    expect(other()).toHaveTextContent('批注数量 0');
    expect(peer().queryByText('测试批注')).not.toBeInTheDocument();
    await act(() => library.recordReading('a', 15, 2, 1.3));
    expect(read).toHaveBeenCalledTimes(2);
    click('联动翻页');
    await choose('丙文献');
    await ready();
    expect(screen.getByRole('button', {name: '联动翻页'})).toHaveAttribute('aria-pressed', 'false');
    expect(doc()).toBe(original);
    expect(read.mock.calls.map(([id]) => id)).toEqual(['b', 'a', 'c']);
    expect(revoke).toHaveBeenCalledExactlyOnceWith(url);
    const replacement = other().dataset.url;
    view.unmount();
    expect(revoke).toHaveBeenCalledWith(replacement);
    expect(revoke).toHaveBeenCalledWith(original.dataset.url);
});

it('handles temporary local PDFs without importing them and preserves the pair if validation fails', async () => {
    const {library, read, create} = await setup();
    await openOne();
    const dialog = await picker();
    const file = new File(['%PDF-1.7'], '临时参考.pdf', {type: 'application/pdf'});
    fireEvent.change(dialog.getByLabelText('选择本地对照 PDF'), {target: {files: [file]}});
    await ready();
    expect(refTitle()).toHaveTextContent('临时参考.pdf');
    expect(screen.queryByRole('button', {name: '单独阅读对照文献'})).not.toBeInTheDocument();
    expect(create).toHaveBeenCalledWith(file);
    const reference = other();
    const change = await picker();
    fireEvent.change(change.getByLabelText('选择本地对照 PDF'), {target: {files: [new File(['invalid'], 'invalid.pdf')]}});
    await change.findByRole('alert');
    fireEvent.keyDown(change.getByRole('searchbox'), {key: 'Escape'});
    expect(other()).toBe(reference);
    expect(read).toHaveBeenCalledTimes(1);
    expect(library.getView().papers).toHaveLength(3);
});

it('isolates read and render failures, retries in place and immediately revokes a broken URL', async () => {
    const {read, revoke} = await setup();
    await openOne();
    const original = doc();
    read.mockRejectedValueOnce(new Error('PDF 文件读取失败'));
    await choose('乙文献');
    expect(await peer().findByRole('alert')).toHaveTextContent('PDF 文件读取失败');
    expect(screen.getByRole('button', {name: '联动翻页'})).toBeDisabled();
    fireEvent.click(peer().getByRole('button', {name: '重试'}));
    await ready();
    const brokenUrl = other().dataset.url;
    fireEvent.click(peer().getByText('模拟渲染错误'));
    expect(peer().getByRole('alert')).toHaveTextContent('PDF 内容损坏');
    expect(revoke).toHaveBeenCalledExactlyOnceWith(brokenUrl);
    fireEvent.click(peer().getByRole('button', {name: '重试'}));
    await ready();
    expect(doc()).toBe(original);
    expect(other().dataset.url).not.toBe(brokenUrl);
    expect(revoke).toHaveBeenCalledTimes(1);
});

it('revokes the shared URL once and hides both views when a protected book is locked', async () => {
    const {library, vault, revoke} = await setup(true);
    await openOne('乙文献');
    await choose('乙文献');
    await ready();
    const url = doc().dataset.url;
    expect(other().dataset.url).toBe(url);
    await act(() => library.lockVault(vault!.id));
    expect(screen.queryByTestId('rendered-pdf')).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', {name: 'b.pdf'})).not.toBeInTheDocument();
    expect(revoke).toHaveBeenCalledExactlyOnceWith(url);
    await act(() => library.unlockVault(vault!.id, 'local test only'));
    expect(screen.queryByTestId('rendered-pdf')).not.toBeInTheDocument();
});

it.each(['lock', 'decrypt'])('forgets a private reference after %s even when its reader is hidden', async mode => {
    const {library, vault, read} = await setup(true);
    await openOne();
    await choose('乙文献');
    await ready();
    fireEvent.click(readerHome());
    if (mode === 'lock') {
        await act(() => library.lockVault(vault!.id));
        await act(() => library.unlockVault(vault!.id, 'local test only'));
    } else {
        await act(() => library.decryptFolder(vault!.id));
    }
    read.mockClear();
    fireEvent.click(screen.getByRole('tab', {name: 'a.pdf'}));
    await screen.findByTestId('rendered-pdf');
    expect(read).not.toHaveBeenCalled();
    expect(screen.queryByRole('region', {name: '对照文献'})).not.toBeInTheDocument();
    expect(screen.getByRole('button', {name: '对比阅读'})).toBeEnabled();
});

it.each(['lock', 'replace', 'unmount'])('discards a late reference read after %s', async mode => {
    const {library, vault, read, create, view} = await setup(mode === 'lock');
    await openOne();
    let finish!: (bytes: Uint8Array) => void;
    read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await choose('乙文献');
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    expect(peer().getByRole('status')).toHaveTextContent('正在读取对照文献');
    if (mode === 'lock') {
        await act(() => library.lockVault(vault!.id));
        await act(() => library.unlockVault(vault!.id, 'local test only'));
    } else if (mode === 'replace') {
        await choose('丙文献');
        await ready();
    } else {
        view.unmount();
    }
    await act(async () => { finish(new TextEncoder().encode('%PDF-1.7 late content')); });
    expect(create).toHaveBeenCalledTimes(mode === 'replace' ? 2 : 1);
    if (mode === 'replace') expect(refTitle()).toHaveTextContent('丙文献');
    else expect(screen.queryByRole('region', {name: '对照文献'})).not.toBeInTheDocument();
});
