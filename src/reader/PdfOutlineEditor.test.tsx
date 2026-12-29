import {act, fireEvent, render, renderHook, screen, waitFor} from '@testing-library/react';
import {useEffect} from 'react';
import {describe, expect, it, vi} from 'vitest';
import {addDocumentSession, createEmptyDocumentState} from '../documents/documentSessionStore';
import type {PdfOutlinePersistence, PersistedPdfOutlineItem} from '../persistence/persistenceApi';
import type {ViewerOutlineItem} from '../viewer/viewerTypes';
import {useReaderOutline} from './hooks/useReaderOutline';
import {PdfOutlineDrawer} from './PdfOutlineDrawer';

const sessions = ['one', 'two'].map(paperId => addDocumentSession(createEmptyDocumentState(),
    {kind: 'library', paperId, name: 'Book.pdf'}).sessions[0]);
const embedded: ViewerOutlineItem[] = [
    {id: '0', title: '前言', page: 1, children: []},
    {id: '1', title: '正文', page: 1, children: [{id: '1.0', title: '第一节', page: 2, children: []}]},
    {id: '2', title: '附录', page: null, children: []},
];

function storage(initial: PersistedPdfOutlineItem[] | null = null) {
    let saved = initial;
    return {
        loadPdfOutlineOverride: vi.fn(async (_key: string) => saved),
        savePdfOutlineOverride: vi.fn(async (_key: string, items: PersistedPdfOutlineItem[] | null) => { saved = items; }),
    };
}

function Drawer({api, items = embedded, page = 1, error, jump = vi.fn()}: {
    api: PdfOutlinePersistence; items?: ViewerOutlineItem[]; page?: number; error?: string; jump?(page: number): void;
}) {
    const outline = useReaderOutline(sessions, sessions[0], api)!;
    useEffect(() => { outline.load(); }, []);
    return <PdfOutlineDrawer open documentTitle="Book.pdf" currentPage={page} pageCount={8}
                             outline={outline} items={items} error={error} onJumpToPage={jump} onClose={vi.fn()}/>;
}

const button = (name: string) => screen.getByRole('button', {name});
const click = (name: string) => fireEvent.click(button(name));
const open = async (name = '编辑目录') => fireEvent.click(await screen.findByRole('button', {name}));
const fill = (field: string, value: string) => fireEvent.change(screen.getByLabelText(field), {target: {value}});

describe('PDF directory editing in the reader drawer', () => {
    it('edits the chosen same-page chapter, validates drafts and persists a nested correction across remounts', async () => {
        const api = storage();
        const jump = vi.fn();
        const view = render(<Drawer api={api} jump={jump}/>);
        await open('正文，第 1 页');
        expect(button('前言，第 1 页')).not.toHaveAttribute('aria-current');
        expect(button('正文，第 1 页')).toHaveAttribute('aria-current', 'page');
        click('编辑目录');
        expect(screen.getByLabelText('章节标题')).toHaveValue('正文');
        fill('章节标题', ' 第一章 ');
        fill('PDF 页码', '3');
        click('新增子级');
        click('保存目录');
        expect(screen.getByRole('alert')).toHaveTextContent('请输入章节标题');
        fill('章节标题', '第二节');
        fill('PDF 页码', '9');
        click('保存目录');
        expect(screen.getByRole('alert')).toHaveTextContent('1 到 8');
        expect(api.savePdfOutlineOverride).not.toHaveBeenCalled();
        view.rerender(<Drawer api={api} page={6} jump={jump}/>);
        click('使用当前页（6）');
        click('预览 第二节，第 6 页');
        expect(jump).toHaveBeenLastCalledWith(6);
        click('保存目录');
        await screen.findByText('自定义');
        expect(api.savePdfOutlineOverride).toHaveBeenCalledExactlyOnceWith('paper:one', [
            {title: '前言', page: 1, depth: 0}, {title: '第一章', page: 3, depth: 0},
            {title: '第一节', page: 2, depth: 1}, {title: '第二节', page: 6, depth: 1},
            {title: '附录', page: null, depth: 0},
        ]);
        view.unmount();
        render(<Drawer api={api} jump={jump} page={6}/>);
        await open('第二节，第 6 页');
        expect(jump).toHaveBeenLastCalledWith(6);
        click('收起 第一章');
        expect(button('第一章，第 3 页')).toHaveAttribute('aria-current', 'location');
        expect(embedded[1].title).toBe('正文');
        expect(embedded[1].children).toHaveLength(1);
    });

    it('reveals a newly saved nested chapter even when its parent shares its page', async () => {
        render(<Drawer api={storage()} page={2}/>);
        await open();
        click('新增子级');
        fill('章节标题', '小节');
        click('保存目录');
        const chapter = await screen.findByRole('button', {name: '小节，第 2 页'});
        expect(chapter).toHaveAttribute('aria-current', 'page');
        expect(button('第一节，第 2 页')).not.toHaveAttribute('aria-current');
        click('编辑目录');
        expect(screen.getByLabelText('章节标题')).toHaveValue('小节');
    });

    it('keeps operations in the draft until save, including branch deletion and page offsets', async () => {
        const api = storage();
        render(<Drawer api={api}/>);
        await open();
        click('编辑 正文');
        click('删除');
        click('连同子项删除');
        expect(screen.queryByText('第一节')).not.toBeInTheDocument();
        click('取消');
        expect(button('第一节，第 2 页')).toBeEnabled();
        expect(api.savePdfOutlineOverride).not.toHaveBeenCalled();
        click('编辑目录');
        click('编辑 正文');
        click('删除');
        click('仅删除本项');
        click('批量校正');
        fireEvent.change(screen.getByRole('combobox', {name: '调整范围'}), {target: {value: 'selected'}});
        fill('页码偏移', '+7');
        expect(screen.getByRole('alert')).toHaveTextContent('超出');
        expect(button('应用到草稿')).toBeDisabled();
        fill('页码偏移', '+3');
        click('应用到草稿');
        click('保存目录');
        await screen.findByText('自定义');
        expect(api.savePdfOutlineOverride).toHaveBeenCalledExactlyOnceWith('paper:one', [
            {title: '前言', page: 1, depth: 0}, {title: '第一节', page: 5, depth: 0}, {title: '附录', page: null, depth: 0},
        ]);
    });

    it('can deliberately hide all entries and later restore the embedded tree', async () => {
        const api = storage();
        const view = render(<Drawer api={api}/>);
        await open();
        click('清空目录');
        click('确认清空');
        click('保存目录');
        expect(await screen.findByText('自定义目录已清空。')).toBeInTheDocument();
        expect(api.savePdfOutlineOverride).toHaveBeenCalledWith('paper:one', []);
        view.unmount();
        render(<Drawer api={api}/>);
        await open();
        click('恢复原目录');
        click('确认恢复');
        expect(await screen.findByText('正文')).toBeInTheDocument();
        expect(api.savePdfOutlineOverride).toHaveBeenLastCalledWith('paper:one', null);
        expect(screen.queryByText('自定义')).not.toBeInTheDocument();
    });

    it.each([undefined, '内置目录读取失败'])('can create an outline when missing or unreadable (%s) and retry a failed save', async error => {
        const api = storage();
        api.savePdfOutlineOverride.mockRejectedValueOnce(new Error('disk full'));
        render(<Drawer api={api} items={[]} error={error} page={8}/>);
        await open('新建目录');
        expect(screen.getByLabelText('PDF 页码')).toHaveValue('8');
        fill('章节标题', '我的章节');
        click('保存目录');
        expect(await screen.findByRole('alert')).toHaveTextContent('草稿已保留');
        expect(screen.getByLabelText('章节标题')).toHaveValue('我的章节');
        click('保存目录');
        expect(await screen.findByRole('button', {name: '我的章节，第 8 页'})).toBeEnabled();
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('does not overwrite an unreadable override and lets the reader retry without closing the PDF', async () => {
        const api = storage([{title: '修正', page: 3, depth: 0}]);
        api.loadPdfOutlineOverride.mockRejectedValueOnce(new Error('offline'));
        render(<Drawer api={api}/>);
        expect(await screen.findByRole('alert')).toHaveTextContent('自定义目录读取失败');
        expect(button('前言，第 1 页')).toBeEnabled();
        expect(screen.queryByRole('button', {name: '编辑目录'})).not.toBeInTheDocument();
        click('重试');
        expect(await screen.findByRole('button', {name: '修正，第 3 页'})).toBeEnabled();
        expect(api.savePdfOutlineOverride).not.toHaveBeenCalled();
    });

    it('isolates tab drafts and discards late results for closed or locked documents even after reopening', async () => {
        const api = storage();
        let resolve!: (items: PersistedPdfOutlineItem[]) => void;
        api.loadPdfOutlineOverride.mockReturnValueOnce(new Promise(done => {resolve = done;}));
        const {result, rerender} = renderHook(({tabs, active}) => useReaderOutline(tabs, active, api),
            {initialProps: {tabs: sessions, active: sessions[0]}});
        act(() => { result.current!.load(); });
        rerender({tabs: [sessions[1]], active: sessions[1]});
        rerender({tabs: sessions, active: sessions[0]});
        act(() => { result.current!.load(); });
        await waitFor(() => expect(result.current!.custom).toBeNull());
        await act(async () => resolve([{title: '旧目录', page: 1, depth: 0}]));
        expect(result.current!.custom).toBeNull();
        const draft = {selected: 0, rows: [{title: '未保存', page: '1', depth: 0}]};
        act(() => result.current!.edit(draft));
        rerender({tabs: sessions, active: sessions[1]});
        expect(result.current!.draft).toBeUndefined();
        rerender({tabs: sessions, active: sessions[0]});
        expect(result.current!.draft).toEqual(draft);
        rerender({tabs: [sessions[1]], active: sessions[1]});
        rerender({tabs: sessions, active: sessions[0]});
        expect(result.current!.draft).toBeUndefined();
    });
});
