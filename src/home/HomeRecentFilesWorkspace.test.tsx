import {fireEvent, screen, within} from '@testing-library/react';
import type {ComponentProps} from 'react';
import {describe, expect, it, vi} from 'vitest';
import type {PersistedDocument} from '../persistence/persistenceApi';
import {paperFixture} from '../library/libraryUiTestUtils';
import {paperToPersistedDocument} from '../library/libraryPersistence';
import type {Tag} from '../tags/tagModels';
import {renderApp} from '../test/renderApp';
import {HomeRecentFilesWorkspace} from './HomeRecentFilesWorkspace';

const documents: PersistedDocument[] = [
    {
        documentKey: 'desktop:/Users/mario/Papers/Beta Research.pdf',
        path: '/Users/mario/Papers/Beta Research.pdf',
        displayName: 'Beta Research.pdf',
        fileSize: 1024,
        modifiedAt: '2026-07-03T09:30:00+08:00',
        pageCount: 100,
        lastPage: 15,
        progress: 0.15,
        missing: false,
        lastOpenedAt: '2026-07-03T09:30:00+08:00',
        tagIds: [1],
    },
    {
        documentKey: 'desktop:/Users/mario/Archive/Alpha Notes.pdf',
        path: '/Users/mario/Archive/Alpha Notes.pdf',
        displayName: 'Alpha Notes.pdf',
        fileSize: 2048,
        modifiedAt: '2026-07-05T11:00:00+08:00',
        pageCount: 20,
        lastPage: 20,
        progress: 1,
        missing: false,
        lastOpenedAt: '2026-07-05T11:00:00+08:00',
        tagIds: [1, 2],
    },
    {
        documentKey: 'desktop:/Users/mario/Drafts/Gamma Draft.pdf',
        path: '/Users/mario/Drafts/Gamma Draft.pdf',
        displayName: 'Gamma Draft.pdf',
        fileSize: 4096,
        modifiedAt: '2026-07-01T08:00:00+08:00',
        pageCount: 50,
        lastPage: 0,
        progress: 0,
        missing: false,
        lastOpenedAt: '2026-07-01T08:00:00+08:00',
        tagIds: [],
    },
    {
        documentKey: 'browser:untitled-local',
        path: null,
        displayName: 'Local Browser Upload.pdf',
        fileSize: null,
        modifiedAt: null,
        pageCount: null,
        lastPage: 0,
        progress: 0,
        missing: false,
        lastOpenedAt: null,
        tagIds: [],
    },
];

const tags: Tag[] = [
    {
        id: 1,
        name: 'AI',
        color: '#8b5cf6',
        documentCount: 1,
        annotationCount: 0,
        createdAt: '2026-07-01T00:00:00Z',
        updatedAt: '2026-07-01T00:00:00Z',
    },
    {
        id: 2,
        name: '医学',
        color: '#10b981',
        documentCount: 1,
        annotationCount: 0,
        createdAt: '2026-07-01T00:00:00Z',
        updatedAt: '2026-07-01T00:00:00Z',
    },
];

function renderWorkspace(overrides: Partial<ComponentProps<typeof HomeRecentFilesWorkspace>> = {}) {
    const props: ComponentProps<typeof HomeRecentFilesWorkspace> = {
        documents,
        favoriteDocumentKeys: new Set(['desktop:/Users/mario/Archive/Alpha Notes.pdf']),
        tags,
        onOpenPdf: vi.fn(),
        onReopenDocument: vi.fn(),
        onToggleFavorite: vi.fn(),
        onToggleDocumentTag: vi.fn(),
        onLocateFile: vi.fn(),
        onRemoveRecentDocuments: vi.fn(),
        onClearRecentDocuments: vi.fn(),
        onOpenTags: vi.fn(),
        ...overrides,
    };

    renderApp(<HomeRecentFilesWorkspace {...props} />);

    return props;
}

function listedNames() {
    return screen
        .getAllByTestId('recent-workspace-document')
        .map((element) => within(element).getByTestId('recent-workspace-document-name').textContent);
}

describe('HomeRecentFilesWorkspace', () => {
    it('renders the recent files workspace with all documents in recent-open order', () => {
        renderWorkspace();

        expect(screen.getByRole('heading', {name: '最近文件'})).toBeInTheDocument();
        expect(screen.getByText('共 4 个最近文件，当前显示 4 个')).toBeInTheDocument();
        expect(screen.getByRole('searchbox', {name: '搜索最近文件'})).toHaveValue('');
        expect(screen.getByRole('combobox', {name: '排序方式'})).toHaveValue('recent');
        expect(screen.getByRole('combobox', {name: '阅读进度筛选'})).toHaveValue('all');
        expect(screen.getByRole('combobox', {name: '标签筛选'})).toHaveValue('all');
        expect(screen.getByRole('combobox', {name: '收藏状态筛选'})).toHaveValue('all');
        expect(screen.getByRole('button', {name: '列表视图'})).toHaveAttribute('aria-pressed', 'true');
        expect(screen.getByRole('button', {name: '卡片视图'})).toHaveAttribute('aria-pressed', 'false');
        expect(listedNames()).toEqual([
            'Alpha Notes.pdf',
            'Beta Research.pdf',
            'Gamma Draft.pdf',
            'Local Browser Upload.pdf',
        ]);
    });

    it('searches by file name and path and can clear filters without changing view mode', () => {
        renderWorkspace();

        fireEvent.click(screen.getByRole('button', {name: '卡片视图'}));
        fireEvent.change(screen.getByRole('searchbox', {name: '搜索最近文件'}), {
            target: {value: 'drafts'},
        });

        expect(screen.getByText('共 4 个最近文件，当前显示 1 个')).toBeInTheDocument();
        expect(listedNames()).toEqual(['Gamma Draft.pdf']);

        fireEvent.click(screen.getByRole('button', {name: '清除筛选'}));

        expect(screen.getByRole('searchbox', {name: '搜索最近文件'})).toHaveValue('');
        expect(screen.getByRole('button', {name: '卡片视图'})).toHaveAttribute('aria-pressed', 'true');
        expect(screen.getByText('共 4 个最近文件，当前显示 4 个')).toBeInTheDocument();
    });

    it('shows a no-result state for unmatched filters', () => {
        renderWorkspace();

        fireEvent.change(screen.getByRole('searchbox', {name: '搜索最近文件'}), {
            target: {value: 'does-not-exist'},
        });

        expect(screen.getByText('没有匹配的最近文件')).toBeInTheDocument();
        expect(screen.getByRole('button', {name: '清除筛选'})).toBeEnabled();
    });

    it('shows the no-record empty state and opens a PDF from the empty action', () => {
        const props = renderWorkspace({documents: []});

        expect(screen.getByText('暂无最近文件')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', {name: '打开文件'}));

        expect(props.onOpenPdf).toHaveBeenCalledTimes(1);
    });

    it('filters by progress buckets', () => {
        renderWorkspace();

        fireEvent.change(screen.getByRole('combobox', {name: '阅读进度筛选'}), {
            target: {value: 'notStarted'},
        });
        expect(listedNames()).toEqual(['Gamma Draft.pdf', 'Local Browser Upload.pdf']);

        fireEvent.change(screen.getByRole('combobox', {name: '阅读进度筛选'}), {
            target: {value: 'reading'},
        });
        expect(listedNames()).toEqual(['Beta Research.pdf']);

        fireEvent.change(screen.getByRole('combobox', {name: '阅读进度筛选'}), {
            target: {value: 'completed'},
        });
        expect(listedNames()).toEqual(['Alpha Notes.pdf']);
    });

    it('filters by favorite state', () => {
        renderWorkspace();

        fireEvent.change(screen.getByRole('combobox', {name: '收藏状态筛选'}), {
            target: {value: 'favorite'},
        });
        expect(listedNames()).toEqual(['Alpha Notes.pdf']);

        fireEvent.change(screen.getByRole('combobox', {name: '收藏状态筛选'}), {
            target: {value: 'notFavorite'},
        });
        expect(listedNames()).toEqual([
            'Beta Research.pdf',
            'Gamma Draft.pdf',
            'Local Browser Upload.pdf',
        ]);
    });

    it('sorts by name and reading progress', () => {
        renderWorkspace();

        fireEvent.change(screen.getByRole('combobox', {name: '排序方式'}), {
            target: {value: 'name'},
        });
        expect(listedNames()).toEqual([
            'Alpha Notes.pdf',
            'Beta Research.pdf',
            'Gamma Draft.pdf',
            'Local Browser Upload.pdf',
        ]);

        fireEvent.change(screen.getByRole('combobox', {name: '排序方式'}), {
            target: {value: 'progressDesc'},
        });
        expect(listedNames()).toEqual([
            'Alpha Notes.pdf',
            'Beta Research.pdf',
            'Gamma Draft.pdf',
            'Local Browser Upload.pdf',
        ]);

        fireEvent.change(screen.getByRole('combobox', {name: '排序方式'}), {
            target: {value: 'progressAsc'},
        });
        expect(listedNames()).toEqual([
            'Gamma Draft.pdf',
            'Local Browser Upload.pdf',
            'Beta Research.pdf',
            'Alpha Notes.pdf',
        ]);
    });

    it('switches to card view while keeping visible documents', () => {
        renderWorkspace();

        fireEvent.click(screen.getByRole('button', {name: '卡片视图'}));

        expect(screen.getByRole('button', {name: '列表视图'})).toHaveAttribute('aria-pressed', 'false');
        expect(screen.getByRole('button', {name: '卡片视图'})).toHaveAttribute('aria-pressed', 'true');
        expect(screen.getByTestId('recent-workspace-results')).toHaveClass('recent-workspace-grid');
        expect(listedNames()).toEqual([
            'Alpha Notes.pdf',
            'Beta Research.pdf',
            'Gamma Draft.pdf',
            'Local Browser Upload.pdf',
        ]);
    });

    it('wires continue reading and favorite toggles', () => {
        const props = renderWorkspace();

        fireEvent.click(screen.getByRole('button', {name: '继续阅读 Beta Research.pdf'}));
        expect(props.onReopenDocument).toHaveBeenCalledWith(documents[0]);

        fireEvent.click(screen.getByRole('button', {name: '收藏 Beta Research.pdf'}));
        expect(props.onToggleFavorite).toHaveBeenCalledWith(
            'desktop:/Users/mario/Papers/Beta Research.pdf',
            true,
        );

        fireEvent.click(screen.getByRole('button', {name: '取消收藏 Alpha Notes.pdf'}));
        expect(props.onToggleFavorite).toHaveBeenCalledWith(
            'desktop:/Users/mario/Archive/Alpha Notes.pdf',
            false,
        );
    });

    it('opens the row menu and wires locate and remove fallback actions', () => {
        const props = renderWorkspace();

        fireEvent.click(screen.getByRole('button', {name: '更多操作 Beta Research.pdf'}));

        const menu = screen.getByRole('menu');
        fireEvent.click(within(menu).getByRole('menuitem', {name: '定位文件'}));
        expect(props.onLocateFile).toHaveBeenCalledWith(documents[0]);
        expect(screen.queryByRole('menu')).not.toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', {name: '更多操作 Beta Research.pdf'}));
        fireEvent.click(screen.getByRole('menuitem', {name: '从最近记录移除'}));
        expect(props.onRemoveRecentDocuments).toHaveBeenCalledWith([documents[0]]);
    });

    it('renders table headers, tag chips, and the derived right rail', () => {
        renderWorkspace();

        expect(screen.getByRole('columnheader', {name: '文件名'})).toBeInTheDocument();
        expect(screen.getByRole('columnheader', {name: '本地路径'})).toBeInTheDocument();
        expect(screen.getByRole('columnheader', {name: '最近打开'})).toBeInTheDocument();
        expect(screen.getByRole('columnheader', {name: '标签'})).toBeInTheDocument();
        expect(screen.getAllByRole('button', {name: 'AI'})[0]).toBeInTheDocument();
        expect(screen.getByRole('complementary', {name: '最近文件辅助信息'})).toBeInTheDocument();
        expect(screen.getByText('本地统计')).toBeInTheDocument();
    });

    it('filters by tag and untagged state', () => {
        renderWorkspace();

        fireEvent.change(screen.getByRole('combobox', {name: '标签筛选'}), {
            target: {value: '2'},
        });
        expect(listedNames()).toEqual(['Alpha Notes.pdf']);

        fireEvent.change(screen.getByRole('combobox', {name: '标签筛选'}), {
            target: {value: 'untagged'},
        });
        expect(listedNames()).toEqual(['Gamma Draft.pdf', 'Local Browser Upload.pdf']);
    });

    it('toggles a document tag from the inline tag picker', () => {
        const props = renderWorkspace();

        fireEvent.click(screen.getByRole('button', {name: '编辑标签 Beta Research.pdf'}));
        fireEvent.click(screen.getByRole('menuitemcheckbox', {name: '切换标签 医学'}));

        expect(props.onToggleDocumentTag).toHaveBeenCalledWith(documents[0], tags[1], true);
        const menu = screen.getByRole('menu');
        fireEvent.scroll(menu);
        expect(menu).toBeInTheDocument();
        fireEvent.keyDown(menu, {key: 'Escape'});
        expect(screen.getByRole('button', {name: '编辑标签 Beta Research.pdf'})).toHaveFocus();
    });

    it('supports batch tag binding, batch tag removal, and batch remove recent', () => {
        const props = renderWorkspace();

        fireEvent.click(screen.getByRole('checkbox', {name: '选择 Beta Research.pdf'}));
        fireEvent.click(screen.getByRole('checkbox', {name: '选择 Gamma Draft.pdf'}));
        fireEvent.change(screen.getByRole('combobox', {name: '批量选择标签'}), {
            target: {value: '2'},
        });
        fireEvent.click(screen.getByRole('button', {name: '批量绑定标签'}));
        expect(props.onToggleDocumentTag).toHaveBeenCalledWith(documents[0], tags[1], true);
        expect(props.onToggleDocumentTag).toHaveBeenCalledWith(documents[2], tags[1], true);

        fireEvent.click(screen.getByRole('button', {name: '批量移除标签'}));
        expect(props.onToggleDocumentTag).toHaveBeenCalledWith(documents[0], tags[1], false);
        expect(props.onToggleDocumentTag).toHaveBeenCalledWith(documents[2], tags[1], false);

        fireEvent.click(screen.getByRole('button', {name: '批量移出最近'}));
        fireEvent.click(screen.getByRole('button', {name: '确认移出'}));
        expect(props.onRemoveRecentDocuments).toHaveBeenCalledWith([documents[0], documents[2]]);
    });

    it('compares exactly two managed papers in selection order across list and card views', () => {
        const firstPaper = paperFixture('first');
        const secondPaper = paperFixture('second');
        const first = paperToPersistedDocument(firstPaper);
        const second = paperToPersistedDocument(secondPaper);
        const onComparePapers = vi.fn();
        renderWorkspace({
            documents: [first, second, documents[0]],
            papersByKey: new Map([[first.documentKey, firstPaper], [second.documentKey, secondPaper],
                [documents[0].documentKey, paperFixture('legacy-alias')]]),
            onComparePapers,
        });

        fireEvent.click(screen.getByRole('checkbox', {name: '选择 second.pdf'}));
        expect(screen.queryByRole('button', {name: '对比所选'})).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole('checkbox', {name: '选择 Beta Research.pdf'}));
        expect(screen.queryByRole('button', {name: '对比所选'})).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole('checkbox', {name: '选择 Beta Research.pdf'}));

        fireEvent.click(screen.getByRole('button', {name: '卡片视图'}));
        expect(screen.getByRole('checkbox', {name: '选择 second.pdf'})).toBeChecked();
        fireEvent.click(screen.getByRole('checkbox', {name: '选择 first.pdf'}));
        fireEvent.click(screen.getByRole('button', {name: '对比所选'}));
        expect(onComparePapers).toHaveBeenCalledExactlyOnceWith(['second', 'first']);

        fireEvent.click(screen.getByRole('checkbox', {name: '选择 Beta Research.pdf'}));
        expect(screen.queryByRole('button', {name: '对比所选'})).not.toBeInTheDocument();
    });

    it('removes the compare action when a selected paper loses access even before its recent record disappears', () => {
        const firstPaper = paperFixture('first');
        const secondPaper = paperFixture('second');
        const first = paperToPersistedDocument(firstPaper);
        const second = paperToPersistedDocument(secondPaper);
        const onComparePapers = vi.fn();
        const props: ComponentProps<typeof HomeRecentFilesWorkspace> = {
            documents: [first, second], favoriteDocumentKeys: new Set(), tags,
            papersByKey: new Map([[first.documentKey, firstPaper], [second.documentKey, secondPaper]]),
            onComparePapers, onOpenPdf: vi.fn(), onReopenDocument: vi.fn(),
            onToggleFavorite: vi.fn(), onLocateFile: vi.fn(),
        };
        const view = renderApp(<HomeRecentFilesWorkspace {...props}/>);
        fireEvent.click(screen.getByRole('checkbox', {name: '选择 first.pdf'}));
        fireEvent.click(screen.getByRole('checkbox', {name: '选择 second.pdf'}));
        expect(screen.getByRole('button', {name: '对比所选'})).toBeInTheDocument();

        view.rerender(<HomeRecentFilesWorkspace {...props}
                                            papersByKey={new Map([[first.documentKey, firstPaper]])}/>);
        expect(screen.queryByRole('button', {name: '对比所选'})).not.toBeInTheDocument();
        expect(onComparePapers).not.toHaveBeenCalled();
    });

    it('selects a page or all filtered results without losing selections on other pages', () => {
        const many = Array.from({length: 12}, (_, index) => ({
            ...documents[0],
            documentKey: `desktop:/books/book-${index}.pdf`, displayName: `book-${String(index).padStart(2, '0')}.pdf`,
        }));
        const props = renderWorkspace({documents: many});

        fireEvent.click(screen.getByRole('checkbox', {name: '选择当前页全部文件'}));
        expect(screen.getByText('已选择 10 个文件')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', {name: '下一页'}));
        expect(listedNames()).toHaveLength(2);
        fireEvent.click(screen.getByRole('checkbox', {name: '选择当前页全部文件'}));
        expect(screen.getByText('已选择 12 个文件')).toBeInTheDocument();

        fireEvent.change(screen.getByRole('searchbox', {name: '搜索最近文件'}), {target: {value: 'book-00'}});
        expect(screen.getByText('已选择 12 个文件')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', {name: '批量移出最近'}));
        fireEvent.click(screen.getByRole('button', {name: '确认移出'}));
        expect(props.onRemoveRecentDocuments).toHaveBeenCalledWith(many);
    });

    it('shows library metadata without inventing it for legacy records and filters real sources', () => {
        const managed = {...documents[0], documentKey: 'paper:managed', displayName: 'managed.pdf', path: null};
        const paper = paperFixture('managed');
        paper.metadata = {...paper.metadata, authors: ['作者甲'], journal: '期刊乙'};
        paper.pinned = true;
        const legacy = {...documents[1], documentKey: 'path:/legacy.pdf'};
        renderWorkspace({documents: [managed, legacy], papersByKey: new Map([['paper:managed', paper]])});
        const row = screen.getByRole('button', {name: '打开 managed.pdf'}).closest('tr')!;
        expect(within(row).getByText('作者甲')).toBeInTheDocument();
        expect(within(row).getByText('期刊乙')).toBeInTheDocument();
        expect(within(row).getByText('本地文献库')).toBeInTheDocument();
        expect(within(screen.getByRole('button', {name: '打开 Alpha Notes.pdf'}).closest('tr')!).getAllByText('—')).toHaveLength(2);
        fireEvent.change(screen.getByRole('combobox', {name: '文件来源筛选'}), {target: {value: 'paper'}});
        expect(listedNames()).toEqual(['managed.pdf']);
        fireEvent.change(screen.getByRole('combobox', {name: '文件来源筛选'}), {target: {value: 'desktop'}});
        expect(listedNames()).toEqual(['Alpha Notes.pdf']);
    });

    it('clears recent history after confirmation and restores focus on Escape', () => {
        const props = renderWorkspace();

        const clearButton = screen.getByRole('button', {name: '清空历史记录'});
        clearButton.focus();
        fireEvent.click(clearButton);
        const dialog = screen.getByRole('dialog', {name: '清空历史记录'});
        expect(dialog).toBeInTheDocument();
        fireEvent.keyDown(dialog, {key: 'Escape'});
        expect(screen.queryByRole('dialog', {name: '清空历史记录'})).not.toBeInTheDocument();
        expect(clearButton).toHaveFocus();

        fireEvent.click(clearButton);
        fireEvent.click(screen.getByRole('button', {name: '确认清空'}));

        expect(props.onClearRecentDocuments).toHaveBeenCalledTimes(1);
    });
});
