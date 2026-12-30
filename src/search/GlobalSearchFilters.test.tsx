import {fireEvent, render, screen, within} from '@testing-library/react';
import {type ComponentProps, useState} from 'react';
import {describe, expect, it, vi} from 'vitest';
import type {PersistedAnnotationRecord, PersistedBookmarkRecord, PersistedDocument} from '../persistence/persistenceApi';
import {GlobalSearchPanel} from './GlobalSearchPanel';
import {buildGlobalSearchResults, type GlobalSearchResult} from './globalSearch';

type PanelProps = ComponentProps<typeof GlobalSearchPanel>;

const document: PersistedDocument = {
    documentKey: 'desktop:/papers/attention.pdf',
    displayName: 'Attention 研究.pdf',
    path: '/papers/attention.pdf',
    fileSize: 1024,
    modifiedAt: null,
    lastOpenedAt: null,
    pageCount: 15,
    lastPage: 3,
    progress: 0.2,
    missing: false,
    tagIds: [],
};

const bookmark: PersistedBookmarkRecord = {
    id: 1,
    documentKey: document.documentKey,
    documentDisplayName: document.displayName,
    documentPath: document.path,
    documentMissing: false,
    page: 5,
    title: 'Attention 书签',
    note: '关注跨语言依赖和注意力机制',
    createdAt: '2026-07-01T00:00:00Z',
    updatedAt: '2026-07-01T00:00:00Z',
};

const annotation: PersistedAnnotationRecord = {
    id: 2,
    documentKey: document.documentKey,
    documentDisplayName: document.displayName,
    documentPath: document.path,
    documentMissing: false,
    page: 7,
    type: 'note',
    color: '#facc15',
    text: 'Attention 批注',
    quote: '原文介绍注意力机制的实验',
    areas: [],
    tagIds: [],
    createdAt: '2026-07-01T00:00:00Z',
    updatedAt: '2026-07-01T00:00:00Z',
};

const libraryResult: GlobalSearchResult = {
    id: 'library:paper:1:8',
    source: 'library',
    title: 'Attention 文献',
    subtitle: '第 8 页 · attention context',
    actionLabel: '打开文献',
    documentKey: 'paper:1',
    path: null,
    page: 8,
};

function props(overrides: Partial<PanelProps> = {}): PanelProps {
    return {
        open: true,
        query: 'attention',
        recentDocuments: [document],
        favoriteDocuments: [],
        bookmarks: [bookmark],
        annotations: [annotation],
        libraryResults: [libraryResult],
        bookmarkError: null,
        annotationError: null,
        activeSession: {documentKey: document.documentKey, title: document.displayName},
        onQueryChange: vi.fn(),
        onSelectResult: vi.fn(),
        onClose: vi.fn(),
        ...overrides,
    };
}

function resultButtons() {
    return screen.getAllByRole('button').filter((button) => button.classList.contains('global-search-result'));
}

describe('global search sources and quick opening', () => {
    it('counts all five sources and filters without changing the original selection target', () => {
        const panelProps = props();
        render(<GlobalSearchPanel {...panelProps}/>);

        const filters = screen.getByRole('group', {name: '搜索来源'});
        expect(within(filters).getByRole('button', {name: '全部，显示 5 条结果'})).toHaveAttribute('aria-pressed', 'true');
        for (const source of ['文件', '书签', '批注', '全文', '文献全文']) {
            expect(within(filters).getByRole('button', {name: `${source}，显示 1 条结果`})).toBeEnabled();
        }
        expect(resultButtons()).toHaveLength(5);

        fireEvent.click(within(filters).getByRole('button', {name: '文献全文，显示 1 条结果'}));
        expect(resultButtons()).toHaveLength(1);
        expect(screen.getByText('当前显示 1 条结果 · 1 条可打开 · 文献全文')).toBeInTheDocument();
        fireEvent.click(resultButtons()[0]);
        expect(panelProps.onSelectResult).toHaveBeenCalledWith(libraryResult);
        expect(panelProps.onClose).not.toHaveBeenCalled();

        fireEvent.click(within(filters).getByRole('button', {name: '书签，显示 1 条结果'}));
        fireEvent.click(screen.getByRole('button', {name: /书签.*Attention 书签.*第 5 页.*跳转书签/}));
        expect(panelProps.onSelectResult).toHaveBeenLastCalledWith(expect.objectContaining({
            id: 'bookmark:1', documentKey: document.documentKey, path: document.path, page: 5,
        }));
    });

    it('marks the first available result and opens it on input Enter while skipping missing results', () => {
        const panelProps = props({libraryResults: [{...libraryResult, missing: true, actionLabel: '文件缺失'}]});
        render(<GlobalSearchPanel {...panelProps}/>);

        const input = screen.getByRole('searchbox', {name: '全局搜索关键词'});
        const results = resultButtons();
        expect(results[0]).toBeDisabled();
        expect(results[0]).not.toHaveAttribute('data-first-available');
        expect(results[1]).toHaveAttribute('data-first-available', 'true');
        fireEvent.keyDown(input, {key: 'Enter'});
        expect(panelProps.onSelectResult).toHaveBeenCalledTimes(1);
        expect(panelProps.onSelectResult).toHaveBeenCalledWith(expect.objectContaining({
            id: `file:${document.documentKey}`, page: 3,
        }));

        fireEvent.click(screen.getByRole('button', {name: '批注，显示 1 条结果'}));
        input.focus();
        fireEvent.keyDown(input, {key: 'Enter'});
        expect(panelProps.onSelectResult).toHaveBeenLastCalledWith(expect.objectContaining({id: 'annotation:2', page: 7}));
    });

    it('explains all-missing results and never opens one from the input or result list', () => {
        const panelProps = props({
            recentDocuments: [{...document, missing: true}],
            libraryResults: [], bookmarks: [], annotations: [], activeSession: null,
        });
        render(<GlobalSearchPanel {...panelProps}/>);

        expect(screen.getByText('匹配的文件均已缺失，暂时无法打开。')).toBeInTheDocument();
        expect(screen.getByText('当前显示 1 条结果 · 0 条可打开')).toBeInTheDocument();
        fireEvent.keyDown(screen.getByRole('searchbox'), {key: 'Enter'});
        fireEvent.keyDown(screen.getByRole('searchbox'), {key: 'ArrowDown'});
        fireEvent.click(resultButtons()[0]);
        expect(screen.getByRole('searchbox')).toHaveFocus();
        expect(panelProps.onSelectResult).not.toHaveBeenCalled();
    });

    it('keeps missing status for a favorite that is absent from recents', () => {
        const results = buildGlobalSearchResults({
            query: 'attention', recentDocuments: [], bookmarks: [], annotations: [], activeSession: null,
            favoriteDocuments: [{
                documentKey: document.documentKey, displayName: document.displayName, path: document.path,
                lastPage: 3, progress: 0.2, pageCount: 15, missing: true, lastOpenedAt: null, tagIds: [],
            }],
        });
        expect(results).toHaveLength(1);
        expect(results[0]).toMatchObject({missing: true, actionLabel: '文件缺失'});
    });

    it('recovers from a source without results and clears the query and filter together', () => {
        function ControlledPanel() {
            const [query, setQuery] = useState('attention');
            return <GlobalSearchPanel {...props({annotations: [], query, onQueryChange: setQuery})}/>;
        }
        render(<ControlledPanel/>);
        fireEvent.click(screen.getByRole('button', {name: '批注，显示 0 条结果'}));
        expect(screen.getByText('没有找到匹配结果。')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', {name: '查看全部结果'}));
        expect(resultButtons()).toHaveLength(4);

        fireEvent.click(screen.getByRole('button', {name: '书签，显示 1 条结果'}));
        fireEvent.click(screen.getByRole('button', {name: '清空搜索关键词'}));
        expect(screen.getByRole('searchbox')).toHaveValue('');
        expect(screen.getByRole('searchbox')).toHaveFocus();
        expect(screen.queryByRole('group', {name: '搜索来源'})).not.toBeInTheDocument();
        expect(screen.queryByRole('button', {name: /打开文献/})).not.toBeInTheDocument();
        expect(screen.getByText('输入关键词搜索文件、书签、批注和当前文档全文。')).toBeInTheDocument();
    });

    it('resets the selected source on reopen and follows fresh results without retaining removed document text', () => {
        const panelProps = props();
        const view = render(<GlobalSearchPanel {...panelProps}/>);
        fireEvent.click(screen.getByRole('button', {name: '文献全文，显示 1 条结果'}));
        view.rerender(<GlobalSearchPanel {...panelProps} open={false}/>);
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        view.rerender(<GlobalSearchPanel {...props({
            libraryResults: [], annotations: [], bookmarks: [], activeSession: null,
        })}/>);
        expect(screen.getByRole('button', {name: '全部，显示 1 条结果'})).toHaveAttribute('aria-pressed', 'true');
        expect(screen.queryByText('Attention 文献')).not.toBeInTheDocument();
        expect(resultButtons()).toHaveLength(1);
    });

    it('surfaces Chinese matches in hidden bookmark notes and annotation quotes with the original page targets', () => {
        const panelProps = props({query: '注意力机制', libraryResults: [], activeSession: null});
        render(<GlobalSearchPanel {...panelProps}/>);
        expect(resultButtons()).toHaveLength(2);
        for (const result of resultButtons()) {
            expect(within(result).getByText('注意力机制', {selector: 'mark'})).toBeInTheDocument();
        }
        fireEvent.click(resultButtons()[1]);
        expect(panelProps.onSelectResult).toHaveBeenCalledWith(expect.objectContaining({
            id: 'annotation:2', page: 7, documentKey: document.documentKey,
        }));
    });

    it('highlights mixed-case English fields and handles literal punctuation without interpreting a regular expression', () => {
        const view = render(<GlobalSearchPanel {...props({query: 'AtTeNtIoN'})}/>);
        const file = screen.getByRole('button', {name: /文件.*Attention 研究.pdf.*打开文件/});
        const matches = within(file).getAllByText(/^attention$/i, {selector: 'mark'});
        expect(matches).toHaveLength(2);
        expect(matches.map((match) => match.textContent)).toEqual(['Attention', 'attention']);
        expect(within(file).getByText(document.displayName)).toBeInTheDocument();
        expect(within(file).queryByText(document.displayName, {selector: 'mark'})).not.toBeInTheDocument();
        view.rerender(<GlobalSearchPanel {...props({
            query: '[研究]', recentDocuments: [{...document, displayName: '[研究] Attention.pdf'}],
            libraryResults: [], bookmarks: [], annotations: [], activeSession: null,
        })}/>);
        expect(screen.getByText('[研究]', {selector: 'mark'})).toBeInTheDocument();
        expect(screen.queryByText('[研究] Attention.pdf', {selector: 'mark'})).not.toBeInTheDocument();
        expect(resultButtons()).toHaveLength(1);
    });

    it('keeps a late match visible in long fields while preserving the full original name and selection', () => {
        const longTitle = `${'很长的研究背景'.repeat(60)} Attention [a+b] ATTENTION 结论`;
        const result = {...libraryResult, title: longTitle, subtitle: `${'上下文'.repeat(80)} [a+b] 匹配片段`};
        const panelProps = props({
            query: '[a+b]', libraryResults: [result], recentDocuments: [], bookmarks: [], annotations: [], activeSession: null,
        });
        render(<GlobalSearchPanel {...panelProps}/>);
        const hit = screen.getByRole('button', {name: new RegExp(`文献全文.*${longTitle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`)});
        expect(within(hit).getByText(longTitle)).toBeInTheDocument();
        expect(within(hit).getAllByText('[a+b]', {selector: 'mark'})).toHaveLength(2);
        const previews = [...hit.querySelectorAll('.global-search-visible-field')];
        for (const preview of previews) {
            expect(preview.textContent).toContain('[a+b]');
            expect(preview.textContent!.length).toBeLessThan(145);
            expect(preview).toHaveAttribute('data-truncated', 'true');
            expect(preview.textContent).toMatch(/^…/);
        }
        fireEvent.click(hit);
        expect(panelProps.onSelectResult).toHaveBeenCalledWith(result);
    });

    it('highlights every literal occurrence without changing case or marking surrounding text', () => {
        render(<GlobalSearchPanel {...props({
            query: 'AtTeNtIoN', recentDocuments: [{...document, displayName: 'Attention + attention + ATTENTION.pdf'}],
            libraryResults: [], bookmarks: [], annotations: [], activeSession: null,
        })}/>);
        const title = within(resultButtons()[0]).getAllByText(/^attention$/i, {selector: 'mark'});
        expect(title.map((node) => node.textContent)).toEqual(['Attention', 'attention', 'ATTENTION', 'attention']);
        expect(resultButtons()[0]).toHaveAccessibleName('文件Attention + attention + ATTENTION.pdf/papers/attention.pdf打开文件');
    });

    it('returns focus to the query after changing source and lets Enter and arrows act immediately', () => {
        const panelProps = props();
        render(<GlobalSearchPanel {...panelProps}/>);
        const filter = screen.getByRole('button', {name: '书签，显示 1 条结果'});
        filter.focus();
        fireEvent.click(filter);
        const input = screen.getByRole('searchbox');
        expect(input).toHaveFocus();
        fireEvent.keyDown(input, {key: 'Enter'});
        expect(panelProps.onSelectResult).toHaveBeenCalledWith(expect.objectContaining({id: 'bookmark:1'}));
        fireEvent.keyDown(input, {key: 'ArrowDown'});
        expect(resultButtons()[0]).toHaveFocus();
        fireEvent.keyDown(resultButtons()[0], {key: 'ArrowUp'});
        expect(input).toHaveFocus();
    });

    it('keeps retry focus inside the dialog when the retry button disables and disappears', () => {
        function RetryPanel() {
            const [loading, setLoading] = useState(false);
            return <GlobalSearchPanel {...props({
                loading, bookmarkError: loading ? null : '书签加载失败，请重试。',
                onRetry: () => setLoading(true),
            })}/>;
        }
        render(<RetryPanel/>);
        const retry = screen.getByRole('button', {name: '重试加载'});
        retry.focus();
        fireEvent.click(retry);
        expect(screen.queryByRole('button', {name: '重试加载'})).not.toBeInTheDocument();
        const input = screen.getByRole('searchbox');
        expect(input).toHaveFocus();
        fireEvent.keyDown(input, {key: 'Tab'});
        expect(screen.getByRole('button', {name: '清空搜索关键词'})).toHaveFocus();
        input.focus();
        fireEvent.compositionStart(input);
        fireEvent.keyDown(input, {key: 'Enter'});
        fireEvent.compositionEnd(input);
        expect(input).toHaveFocus();
    });

    it('labels capped counts as the displayed results instead of a complete matching total', () => {
        render(<GlobalSearchPanel {...props({
            recentDocuments: Array.from({length: 15}, (_, index) => ({
                ...document, documentKey: `desktop:/papers/attention-${index}.pdf`, displayName: `Attention ${index}.pdf`,
            })),
            libraryResults: [], bookmarks: [], annotations: [], activeSession: null,
        })}/>);
        expect(screen.getByRole('button', {name: '文件，显示 8 条结果'})).toHaveAccessibleDescription('各来源有展示上限，可缩小关键词继续查找。');
        expect(screen.getByText('当前显示 8 条结果 · 8 条可打开')).toBeInTheDocument();
        expect(resultButtons()).toHaveLength(8);
    });

    it('resets the scroll position on query and source changes before input Enter opens the first result', () => {
        const panelProps = props();
        const view = render(<GlobalSearchPanel {...panelProps}/>);
        const list = screen.getByRole('dialog').querySelector<HTMLDivElement>('.global-search-results')!;
        list.scrollTop = 480;
        view.rerender(<GlobalSearchPanel {...panelProps} query="ATTENTION"/>);
        expect(list.scrollTop).toBe(0);

        list.scrollTop = 360;
        fireEvent.click(screen.getByRole('button', {name: '书签，显示 1 条结果'}));
        expect(list.scrollTop).toBe(0);
        const input = screen.getByRole('searchbox');
        expect(input).toHaveFocus();
        const reveal = vi.fn();
        Object.defineProperty(resultButtons()[0], 'scrollIntoView', {value: reveal, configurable: true});
        fireEvent.keyDown(input, {key: 'Enter'});
        expect(reveal).toHaveBeenCalledWith({block: 'nearest'});
        expect(panelProps.onSelectResult).toHaveBeenCalledWith(expect.objectContaining({id: 'bookmark:1'}));
    });

    it('adds visible ellipses at a truncated subtitle boundary while retaining the matching text and full subtitle', () => {
        const subtitle = `attention ${'context '.repeat(50)}`;
        render(<GlobalSearchPanel {...props({
            libraryResults: [{...libraryResult, subtitle}], recentDocuments: [], bookmarks: [], annotations: [], activeSession: null,
        })}/>);
        const hit = resultButtons()[0];
        expect(within(hit).getByText(subtitle.trim())).toBeInTheDocument();
        const preview = hit.querySelector<HTMLElement>('[title] + span .global-search-visible-field')
            ?? hit.querySelector<HTMLElement>('.global-search-result-main > span .global-search-visible-field');
        expect(preview).not.toBeNull();
        expect(preview!.textContent).toMatch(/…$/);
        expect(within(preview!).getByText('attention', {selector: 'mark'})).toBeInTheDocument();
    });

    it('protects composition Enter, arrows and Escape including legacy keyCode 229', () => {
        const panelProps = props();
        render(<GlobalSearchPanel {...panelProps}/>);
        const input = screen.getByRole('searchbox');
        fireEvent.compositionStart(input);
        for (const key of ['Enter', 'ArrowDown', 'Escape']) {
            fireEvent.keyDown(input, {key});
        }
        expect(input).toHaveFocus();
        expect(panelProps.onSelectResult).not.toHaveBeenCalled();
        expect(panelProps.onClose).not.toHaveBeenCalled();
        fireEvent.compositionEnd(input);
        fireEvent.keyDown(input, {key: 'Enter', keyCode: 229});
        fireEvent.keyDown(input, {key: 'ArrowDown', keyCode: 229});
        fireEvent.keyDown(input, {key: 'Escape', isComposing: true});
        expect(input).toHaveFocus();
        expect(panelProps.onSelectResult).not.toHaveBeenCalled();
        expect(panelProps.onClose).not.toHaveBeenCalled();
        fireEvent.keyDown(input, {key: 'Enter'});
        expect(panelProps.onSelectResult).toHaveBeenCalledTimes(1);
    });

    it('keeps keyboard focus inside the dialog and restores the trigger after Escape', () => {
        function SearchWithTrigger() {
            const [open, setOpen] = useState(false);
            return <>
                <button type="button" onClick={() => setOpen(true)}>打开搜索</button>
                <GlobalSearchPanel {...props({open, onClose: () => setOpen(false)})}/>
            </>;
        }
        render(<SearchWithTrigger/>);
        const trigger = screen.getByRole('button', {name: '打开搜索'});
        trigger.focus();
        fireEvent.click(trigger);
        const input = screen.getByRole('searchbox');
        expect(input).toHaveFocus();
        fireEvent.keyDown(input, {key: 'ArrowDown'});
        expect(resultButtons()[0]).toHaveFocus();
        fireEvent.keyDown(resultButtons()[0], {key: 'End'});
        expect(resultButtons().at(-1)).toHaveFocus();
        fireEvent.keyDown(resultButtons().at(-1)!, {key: 'Tab'});
        expect(screen.getByRole('button', {name: '关闭全局搜索'})).toHaveFocus();
        fireEvent.keyDown(screen.getByRole('button', {name: '关闭全局搜索'}), {key: 'Tab', shiftKey: true});
        expect(resultButtons().at(-1)).toHaveFocus();
        fireEvent.keyDown(resultButtons().at(-1)!, {key: 'Home'});
        expect(resultButtons()[0]).toHaveFocus();
        fireEvent.keyDown(resultButtons()[0], {key: 'ArrowUp'});
        expect(input).toHaveFocus();
        fireEvent.keyDown(input, {key: 'Escape'});
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(trigger).toHaveFocus();
    });

    it('shows provider errors alongside successful results and updates source counts when data arrives', () => {
        const panelProps = props({libraryResults: [], bookmarkError: '书签加载失败，请重试。', bookmarks: []});
        const view = render(<GlobalSearchPanel {...panelProps}/>);
        expect(screen.getByText('书签加载失败，请重试。')).toBeInTheDocument();
        expect(screen.getByRole('button', {name: '文献全文，显示 0 条结果'})).toBeInTheDocument();
        expect(screen.getByRole('button', {name: /文件.*打开文件/})).toBeEnabled();

        view.rerender(<GlobalSearchPanel {...panelProps} libraryResults={[libraryResult]}/>);
        expect(screen.getByRole('button', {name: '文献全文，显示 1 条结果'})).toBeInTheDocument();
        expect(screen.getByText('书签加载失败，请重试。')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', {name: '文献全文，显示 1 条结果'}));
        expect(screen.getByRole('button', {name: /文献全文.*打开文献/})).toBeEnabled();
    });

    it('preserves the original empty-input Tab loop without exposing stale library hits', () => {
        render(<GlobalSearchPanel {...props({query: ''})}/>);
        const input = screen.getByRole('searchbox');
        const close = screen.getByRole('button', {name: '关闭全局搜索'});
        expect(screen.queryByRole('group', {name: '搜索来源'})).not.toBeInTheDocument();
        expect(screen.queryByRole('button', {name: /打开文献/})).not.toBeInTheDocument();
        fireEvent.keyDown(input, {key: 'Tab'});
        expect(close).toHaveFocus();
        fireEvent.keyDown(close, {key: 'Tab'});
        expect(input).toHaveFocus();
    });

    it('waits for loading before showing no matches, keeps existing results usable, and supports retry', () => {
        const panelProps = props({
            query: '未命中', loading: true, libraryResults: [], activeSession: null,
            bookmarkError: '书签加载失败，请重试。', onRetry: vi.fn(),
        });
        const view = render(<GlobalSearchPanel {...panelProps}/>);
        expect(screen.getByText('正在加载搜索内容…')).toBeInTheDocument();
        expect(screen.queryByText('没有找到匹配结果。')).not.toBeInTheDocument();
        expect(screen.getByRole('button', {name: '重试加载'})).toBeDisabled();

        view.rerender(<GlobalSearchPanel {...panelProps} loading={false}/>);
        expect(screen.getByText('没有找到匹配结果。')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', {name: '重试加载'}));
        expect(panelProps.onRetry).toHaveBeenCalledTimes(1);

        view.rerender(<GlobalSearchPanel {...panelProps} query="attention"/>);
        expect(screen.getByText('正在加载搜索内容…')).toBeInTheDocument();
        const result = screen.getByRole('button', {name: /文件.*打开文件/});
        expect(result).toBeEnabled();
        fireEvent.click(result);
        expect(panelProps.onSelectResult).toHaveBeenCalledWith(expect.objectContaining({id: `file:${document.documentKey}`}));
    });
});
