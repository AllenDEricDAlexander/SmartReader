import {fireEvent, render, screen, within} from '@testing-library/react';
import {useState} from 'react';
import {describe, expect, it, vi} from 'vitest';
import type {ViewerOutlineItem} from '../viewer/viewerTypes';
import {PdfOutlineDrawer} from './PdfOutlineDrawer';
import type {OutlineDraft} from './outlineEditing';
import {canJumpToOutlineItem, findOutlineMatches} from './outlineSearch';

const items: ViewerOutlineItem[] = [
    {
        id: 'chapter', title: '第一章 研究方法', page: 1, children: [
            {
                id: 'section', title: '实验设计', page: 2, children: [
                    {id: 'deep', title: '中文样本 Analysis', page: 4, children: []},
                    {id: 'same-page', title: '英文样本 Analysis', page: 4, children: []},
                ],
            },
        ],
    },
    {id: 'abstract', title: 'Abstract', page: 5, children: []},
    {id: 'group', title: 'Analysis 分组', page: null, children: []},
    {id: 'outside', title: 'Analysis 旧页码', page: 20, children: []},
];

const props = {
    open: true, documentTitle: 'Research.pdf', currentPage: 1, pageCount: 10,
    onJumpToPage: vi.fn(), onClose: vi.fn(),
};

function search(value: string) {
    const input = screen.getByRole('searchbox', {name: '查找目录'});
    fireEvent.change(input, {target: {value}});
    return input;
}

describe('PDF outline title search', () => {
    it('finds deeply collapsed Chinese titles and displays their full ancestor context', () => {
        const jump = vi.fn();
        const original = structuredClone(items);
        render(<PdfOutlineDrawer {...props} items={items} onJumpToPage={jump}/>);
        fireEvent.click(screen.getByRole('button', {name: '全部折叠'}));
        expect(screen.queryByText('实验设计')).not.toBeInTheDocument();
        search('中文样本');
        const results = within(screen.getByRole('navigation', {name: '目录查找结果'}));
        expect(results.getByText('第一章 研究方法 › 实验设计')).toBeInTheDocument();
        expect(results.queryByText('Abstract')).not.toBeInTheDocument();
        expect(screen.getByRole('status')).toHaveTextContent('1 个匹配，1 个可跳转');
        fireEvent.click(results.getByRole('button', {name: '中文样本 Analysis，第 4 页'}));
        expect(jump).toHaveBeenCalledExactlyOnceWith(4);
        fireEvent.click(screen.getByRole('button', {name: '清空目录查找'}));
        expect(screen.getByRole('button', {name: '展开 第一章 研究方法'})).toHaveAttribute('aria-expanded', 'false');
        expect(screen.queryByText('实验设计')).not.toBeInTheDocument();
        expect(items).toEqual(original);
    });

    it('matches English case, surrounding whitespace and full-width text without changing titles', () => {
        render(<PdfOutlineDrawer {...props} items={items}/>);
        search('  aBsTrAcT  ');
        expect(screen.getByRole('button', {name: 'Abstract，第 5 页'})).toBeEnabled();
        expect(screen.getByRole('status')).toHaveTextContent('1 个匹配');
        search('ＡＮＡＬＹＳＩＳ');
        expect(screen.getByRole('status')).toHaveTextContent('4 个匹配，2 个可跳转');
        expect(screen.getByRole('button', {name: '中文样本 Analysis，第 4 页'})).toBeEnabled();
        search('   ');
        expect(screen.getByRole('navigation', {name: '章节导航'})).toBeInTheDocument();
        expect(screen.queryByRole('navigation', {name: '目录查找结果'})).not.toBeInTheDocument();
    });

    it('lets Enter jump to the first available result and arrow keys skip unavailable targets', () => {
        const jump = vi.fn();
        const unavailableFirst = [items[2], items[3], items[0], items[1]];
        render(<PdfOutlineDrawer {...props} currentPage={4} items={unavailableFirst} onJumpToPage={jump}/>);
        const input = search('analysis');
        expect(screen.getByRole('button', {name: 'Analysis 分组'})).toBeDisabled();
        expect(screen.getByRole('button', {name: 'Analysis 旧页码，第 20 页'})).toBeDisabled();
        fireEvent.keyDown(input, {key: 'Enter'});
        expect(jump).toHaveBeenCalledExactlyOnceWith(4);
        const first = screen.getByRole('button', {name: '中文样本 Analysis，第 4 页'});
        const second = screen.getByRole('button', {name: '英文样本 Analysis，第 4 页'});
        fireEvent.keyDown(input, {key: 'ArrowDown'});
        expect(first).toHaveFocus();
        fireEvent.keyDown(first, {key: 'ArrowDown'});
        expect(second).toHaveFocus();
        fireEvent.keyDown(second, {key: 'Home'});
        expect(first).toHaveFocus();
        fireEvent.keyDown(first, {key: 'End'});
        expect(second).toHaveFocus();
        fireEvent.keyDown(second, {key: 'ArrowUp'});
        expect(first).toHaveFocus();
        fireEvent.keyDown(input, {key: 'ArrowUp'});
        expect(second).toHaveFocus();
        fireEvent.keyDown(second, {key: 'Enter'});
        expect(jump).toHaveBeenCalledTimes(2);
        expect(second).toHaveAttribute('aria-current', 'page');
    });

    it('keeps all unavailable results visible and never jumps to a missing or invalid page', () => {
        const jump = vi.fn();
        render(<PdfOutlineDrawer {...props} items={[items[2], items[3]]} onJumpToPage={jump}/>);
        const input = search('Analysis');
        expect(screen.getByRole('status')).toHaveTextContent('2 个匹配，0 个可跳转');
        expect(screen.getByText('此目录项没有目标页')).toBeInTheDocument();
        expect(screen.getByText('超出文档页数，请编辑目录校正页码')).toBeInTheDocument();
        fireEvent.keyDown(input, {key: 'Enter'});
        fireEvent.keyDown(input, {key: 'ArrowDown'});
        fireEvent.click(screen.getByRole('button', {name: 'Analysis 分组'}));
        fireEvent.click(screen.getByRole('button', {name: 'Analysis 旧页码，第 20 页'}));
        expect(jump).not.toHaveBeenCalled();
    });

    it('offers a clear route from zero matches back to the original tree and input focus', () => {
        const jump = vi.fn();
        render(<PdfOutlineDrawer {...props} items={items} onJumpToPage={jump}/>);
        fireEvent.click(screen.getByRole('button', {name: '全部展开'}));
        const input = search('不存在的章节');
        expect(screen.getByRole('status')).toHaveTextContent('0 个匹配，0 个可跳转');
        expect(screen.getByText('没有匹配的章节，试试其他标题关键词。')).toBeInTheDocument();
        fireEvent.keyDown(input, {key: 'Enter'});
        expect(jump).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', {name: '显示完整目录'}));
        expect(input).toHaveValue('');
        expect(input).toHaveFocus();
        expect(screen.getByRole('button', {name: '中文样本 Analysis，第 4 页'})).toBeInTheDocument();
    });

    it('preserves the chosen same-page chapter and expansion after clearing search', () => {
        render(<PdfOutlineDrawer {...props} currentPage={4} items={items}/>);
        fireEvent.click(screen.getByRole('button', {name: '全部展开'}));
        fireEvent.click(screen.getByRole('button', {name: '英文样本 Analysis，第 4 页'}));
        fireEvent.click(screen.getByRole('button', {name: '收起 实验设计'}));
        expect(screen.getByRole('button', {name: '实验设计，第 2 页'})).toHaveAttribute('aria-current', 'location');
        search('Abstract');
        fireEvent.click(screen.getByRole('button', {name: '清空目录查找'}));
        expect(screen.getByRole('button', {name: '实验设计，第 2 页'})).toHaveAttribute('aria-current', 'location');
        fireEvent.click(screen.getByRole('button', {name: '展开 实验设计'}));
        expect(screen.getByRole('button', {name: '英文样本 Analysis，第 4 页'})).toHaveAttribute('aria-current', 'page');
        expect(screen.getByRole('button', {name: '中文样本 Analysis，第 4 页'})).not.toHaveAttribute('aria-current');
    });

    it('does not jump or close during IME composition and retains the drawer Escape action', () => {
        const jump = vi.fn();
        const close = vi.fn();
        render(<PdfOutlineDrawer {...props} items={items} onJumpToPage={jump} onClose={close}/>);
        const input = search('样本');
        fireEvent.compositionStart(input);
        fireEvent.keyDown(input, {key: 'Enter'});
        fireEvent.keyDown(input, {key: 'Escape'});
        expect(jump).not.toHaveBeenCalled();
        expect(close).not.toHaveBeenCalled();
        fireEvent.compositionEnd(input);
        fireEvent.keyDown(input, {key: 'Enter', isComposing: true});
        fireEvent.keyDown(input, {key: 'Escape', isComposing: true});
        fireEvent.keyDown(input, {key: 'Enter', keyCode: 229});
        fireEvent.keyDown(input, {key: 'Escape', keyCode: 229});
        expect(jump).not.toHaveBeenCalled();
        expect(close).not.toHaveBeenCalled();
        fireEvent.keyDown(input, {key: 'Enter'});
        expect(jump).toHaveBeenCalledExactlyOnceWith(4);
        fireEvent.keyDown(input, {key: 'Escape'});
        expect(close).toHaveBeenCalledOnce();
    });

    it('clears queries for a replacement outline and an independently keyed document with the same title', () => {
        const view = render(<PdfOutlineDrawer key="one" {...props} items={items}/>);
        search('样本');
        const replacement = [{id: 'new', title: '另一份目录', page: 3, children: []}];
        view.rerender(<PdfOutlineDrawer key="one" {...props} items={replacement}/>);
        expect(screen.getByRole('searchbox', {name: '查找目录'})).toHaveValue('');
        expect(screen.getByRole('button', {name: '另一份目录，第 3 页'})).toBeInTheDocument();
        search('另一份');
        view.rerender(<PdfOutlineDrawer key="two" {...props} items={replacement}/>);
        expect(screen.getByRole('searchbox', {name: '查找目录'})).toHaveValue('');
        search('另一份');
        view.rerender(<PdfOutlineDrawer key="two" {...props} documentTitle="Next.pdf" items={replacement}/>);
        expect(screen.getByRole('searchbox', {name: '查找目录'})).toHaveValue('');
    });

    it('searches custom titles and keeps editor drafts separate from search and the source tree', () => {
        const editItems: ViewerOutlineItem[] = [{id: 'custom', title: '自定义章节', page: 6, children: []}];
        const save = vi.fn();
        function CustomDrawer() {
            const [draft, edit] = useState<OutlineDraft>();
            return <PdfOutlineDrawer {...props} items={items} outline={{custom: editItems, draft, edit, save, load: vi.fn()}}/>;
        }
        render(<CustomDrawer/>);
        search('自定义');
        expect(screen.getByRole('button', {name: '自定义章节，第 6 页'})).toBeEnabled();
        expect(screen.queryByText('Abstract')).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', {name: '编辑目录'}));
        expect(screen.getByRole('textbox', {name: '章节标题'})).toHaveValue('自定义章节');
        fireEvent.change(screen.getByRole('textbox', {name: '章节标题'}), {target: {value: '未保存的修订'}});
        expect(screen.getByRole('textbox', {name: '章节标题'})).toHaveValue('未保存的修订');
        fireEvent.click(screen.getByRole('button', {name: '取消'}));
        expect(screen.getByRole('searchbox', {name: '查找目录'})).toHaveValue('自定义');
        expect(screen.getByRole('button', {name: '自定义章节，第 6 页'})).toBeEnabled();
        expect(editItems[0].title).toBe('自定义章节');
        expect(save).not.toHaveBeenCalled();
    });

    it('resets search after loading, keeps retry available and removes all content when closed', () => {
        const load = vi.fn();
        const view = render(<PdfOutlineDrawer {...props} items={items}/>);
        search('样本');
        view.rerender(<PdfOutlineDrawer {...props} items={items} outline={{load, edit: vi.fn(), save: vi.fn()}}/>);
        expect(screen.getByRole('status')).toHaveTextContent('正在读取目录');
        expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
        view.rerender(<PdfOutlineDrawer {...props} items={items} outline={{loadFailed: true, load, edit: vi.fn(), save: vi.fn()}}/>);
        expect(screen.getByRole('searchbox', {name: '查找目录'})).toHaveValue('');
        search('样本');
        fireEvent.click(screen.getByRole('button', {name: '重试'}));
        expect(load).toHaveBeenCalledOnce();
        view.rerender(<PdfOutlineDrawer {...props} open={false} items={items}/>);
        expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
        expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
        expect(screen.queryByText('中文样本 Analysis')).not.toBeInTheDocument();
    });

    it('keeps preorder match identities and only accepts valid one-based page targets', () => {
        const matches = findOutlineMatches(items, 'analysis');
        expect(matches.map(({item}) => item.id)).toEqual(['deep', 'same-page', 'group', 'outside']);
        expect(matches[0].item).toBe(items[0].children[0].children[0]);
        expect(matches[0].ancestors).toEqual([items[0], items[0].children[0]]);
        expect(findOutlineMatches(items, ' ')).toEqual([]);
        for (const page of [null, 0, -1, 1.5, 11, Number.NaN]) {
            expect(canJumpToOutlineItem({id: 'invalid', title: 'Invalid', page, children: []}, 10)).toBe(false);
        }
        expect(canJumpToOutlineItem(items[1], null)).toBe(true);
        expect(canJumpToOutlineItem(items[1], 5)).toBe(true);
    });
});
