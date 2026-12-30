import {fireEvent, render, screen, within} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';
import {paperToPersistedDocument} from '../library/libraryPersistence';
import {paperFixture} from '../library/libraryUiTestUtils';
import {HomeFavoriteFilesWorkspace} from './HomeFavoriteFilesWorkspace';
import {HomeRecentFilesWorkspace} from './HomeRecentFilesWorkspace';

const paper = paperFixture('random-id', '视觉记忆与训练');
paper.metadata.authors = ['李亦然', 'Mira James'];
paper.metadata.doi = '10.1234/VMT.2026';
paper.metadata.keywords = ['空间记忆'];
const document = paperToPersistedDocument(paper);
const records = [document, paperToPersistedDocument(paperFixture('other', '另一篇文献'))];

describe.each(['最近文件', '收藏文件'])('%s 的元数据查找', (view) => {
    function workspace(visible: boolean) {
        const props = {
            documents: records,
            papersByKey: new Map(visible ? [[document.documentKey, paper]] : []),
            tags: [], onOpenPdf: vi.fn(), onOpenTags: vi.fn(), onLocateFile: vi.fn(), onToggleFavorite: vi.fn(),
        };
        return view === '最近文件'
            ? <HomeRecentFilesWorkspace {...props} onReopenDocument={vi.fn()} favoriteDocumentKeys={new Set()}/>
            : <HomeFavoriteFilesWorkspace {...props} onOpenDocument={vi.fn()}/>;
    }

    it('matches normalized bibliographic fields and shows the reason in both views', () => {
        render(workspace(true));
        const input = screen.getByRole('searchbox', {name: '搜索' + view});
        const results = screen.getByRole('table', {name: view + '列表'});
        for (const [term, field] of [
            ['视觉 记忆', '视觉记忆与训练'], ['MIRA', 'Mira James'], ['10.1234/vmt', '10.1234/VMT.2026'], ['空间', '空间记忆'],
        ]) {
            fireEvent.change(input, {target: {value: term}});
            expect(within(results).getByText(field)).toBeInTheDocument();
            expect(within(results).getByText('random-id.pdf')).toBeInTheDocument();
            expect(within(results).queryByText('other.pdf')).not.toBeInTheDocument();
        }
        fireEvent.click(screen.getByRole('button', {name: '卡片视图'}));
        expect(screen.getByText('空间记忆')).toBeInTheDocument();
        fireEvent.change(screen.getByRole('combobox', {name: '文件来源筛选'}), {target: {value: 'desktop'}});
        expect(screen.queryByText('空间记忆')).not.toBeInTheDocument();
        fireEvent.click(screen.getAllByRole('button', {name: '清除筛选'})[0]);
        expect(input).toHaveValue('');
        expect(screen.getByRole('button', {name: '卡片视图'})).toHaveAttribute('aria-pressed', 'true');
    });

    it('drops metadata matches immediately when the visible library changes', () => {
        const {rerender} = render(workspace(true));
        const input = screen.getByRole('searchbox', {name: '搜索' + view});
        fireEvent.change(input, {target: {value: '李亦然'}});
        expect(screen.getByText('李亦然')).toBeInTheDocument();
        rerender(workspace(false));
        expect(screen.queryByText('李亦然')).not.toBeInTheDocument();
        expect(screen.queryByRole('table', {name: view + '列表'})).not.toBeInTheDocument();
    });
});
