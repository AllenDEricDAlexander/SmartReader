import {fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';
import {AnnotationManagerWorkspace} from './AnnotationManagerWorkspace';
import type {PersistedAnnotationRecord} from '../persistence/persistenceApi';

const sources = [
    {documentKey: 'paper:one', displayName: '库内文献', detail: 'one.pdf'},
    {documentKey: 'desktop:/old.pdf', displayName: '旧文献', detail: '/old.pdf'},
];
const base = {
    title: '笔记管理',
    annotations: [],
    error: null,
    canOpenAnnotation: () => true,
    onClose: vi.fn(),
    onOpenAnnotation: vi.fn()
};

describe('notes management export', () => {
    it('exports the selected library and legacy documents together', async () => {
        const onExportNotes = vi.fn().mockResolvedValue(true);
        render(<AnnotationManagerWorkspace {...base} exportSources={sources} onExportNotes={onExportNotes}/>);
        const exportToggle = screen.getByRole('button', {name: '导出笔记 PDF'});
        expect(exportToggle).toHaveAttribute('aria-expanded', 'false');
        expect(screen.queryByRole('checkbox', {name: '选择导出 库内文献'})).not.toBeInTheDocument();
        fireEvent.click(exportToggle);
        expect(exportToggle).toHaveAttribute('aria-expanded', 'true');
        expect(screen.getByRole('button', {name: '导出笔记 PDF（0）'})).toBeDisabled();
        fireEvent.click(screen.getByText('库内文献'));
        expect(screen.getByRole('checkbox', {name: '选择导出 库内文献'})).toBeChecked();
        fireEvent.click(screen.getByRole('checkbox', {name: '选择导出 旧文献'}));
        fireEvent.click(screen.getByRole('button', {name: '导出笔记 PDF（2）'}));
        await waitFor(() => expect(onExportNotes).toHaveBeenCalledWith(sources));
        expect(await screen.findByRole('status')).toHaveTextContent('笔记 PDF 已导出');
    });

    it('removes inaccessible selections and reports export failures', async () => {
        const onExportNotes = vi.fn().mockRejectedValue(new Error('保存失败'));
        const {rerender} = render(<AnnotationManagerWorkspace {...base} exportSources={sources}
                                                              onExportNotes={onExportNotes}/>);
        fireEvent.click(screen.getByRole('button', {name: '导出笔记 PDF'}));
        fireEvent.click(screen.getByRole('checkbox', {name: '选择导出 库内文献'}));
        fireEvent.click(screen.getByRole('checkbox', {name: '选择导出 旧文献'}));
        rerender(<AnnotationManagerWorkspace {...base} exportSources={[sources[1]]} onExportNotes={onExportNotes}/>);
        await waitFor(() => expect(screen.getByRole('button', {name: '导出笔记 PDF（1）'})).toBeEnabled());
        fireEvent.click(screen.getByRole('button', {name: '导出笔记 PDF（1）'}));
        expect(await screen.findByRole('alert')).toHaveTextContent('保存失败');
        expect(onExportNotes).toHaveBeenCalledWith([sources[1]]);
    });
});


describe('annotation manager reading and filtering', () => {
    const annotations: PersistedAnnotationRecord[] = [
        {
            id: 1,
            documentKey: 'paper:one',
            page: 12,
            type: 'note',
            color: '#facc15',
            text: '阅读时应该记住这段',
            quote: 'Working memory is limited.',
            areas: [],
            createdAt: '2026-10-01',
            updatedAt: '2026-10-03',
            documentDisplayName: '库内文献',
            documentPath: 'one.pdf',
            documentMissing: false,
        },
        {
            id: 2,
            documentKey: 'paper:one',
            page: 8,
            type: 'highlight',
            color: '#4ade80',
            text: null,
            quote: '需要参考的概念',
            areas: [],
            createdAt: '2026-10-01',
            updatedAt: '2026-10-02',
            documentDisplayName: '库内文献',
            documentPath: 'one.pdf',
            documentMissing: false,
        },
        {
            id: 3,
            documentKey: 'desktop:/old.pdf',
            page: 9,
            type: 'note',
            color: '#60a5fa',
            text: '已经移动的原文仍有笔记',
            quote: null,
            areas: [],
            createdAt: '2026-10-01',
            updatedAt: '2026-10-01',
            documentDisplayName: '旧文献',
            documentPath: '/old.pdf',
            documentMissing: true,
        },
    ];

    it('displays notes and quotes together, finds annotations by text, document or page and preserves access to missing document notes', () => {
        const onOpenAnnotation = vi.fn();
        render(<AnnotationManagerWorkspace {...base} title="批注管理" annotations={annotations}
                                           canOpenAnnotation={annotation => !annotation.documentMissing}
                                           onOpenAnnotation={onOpenAnnotation}/>);
        const documentGroup = screen.getByRole('region', {name: '库内文献'});
        expect(within(documentGroup).getAllByRole('article')).toHaveLength(2);
        expect(within(documentGroup).getByText('阅读时应该记住这段')).toBeInTheDocument();
        expect(within(documentGroup).getByText('Working memory is limited.')).toBeInTheDocument();

        const search = screen.getByRole('searchbox', {name: '搜索批注'});
        fireEvent.change(search, {target: {value: 'WORKING MEMORY'}});
        expect(screen.getAllByRole('article')).toHaveLength(1);
        fireEvent.click(screen.getByRole('button', {name: /查看原文 阅读时应该记住这段/}));
        expect(onOpenAnnotation).toHaveBeenCalledWith(annotations[0]);

        fireEvent.change(search, {target: {value: '旧文献 第9页'}});
        expect(screen.getAllByRole('article')).toHaveLength(1);
        expect(screen.getByText('已经移动的原文仍有笔记')).toBeInTheDocument();
        expect(screen.getByRole('button', {name: /无法打开 已经移动的原文仍有笔记/})).toBeDisabled();

        fireEvent.change(search, {target: {value: ''}});
        fireEvent.change(screen.getByRole('combobox', {name: '筛选批注类型'}), {target: {value: 'highlight'}});
        expect(screen.getAllByRole('article')).toHaveLength(1);
        expect(screen.getByText('需要参考的概念')).toBeInTheDocument();
        fireEvent.change(search, {target: {value: '不存在'}});
        expect(screen.queryByRole('article')).not.toBeInTheDocument();
        expect(screen.getByText('没有匹配的批注。')).toBeInTheDocument();
    });

    it('keeps export selections while filtering and collapsing the panel', async () => {
        const onExportNotes = vi.fn().mockResolvedValue(true);
        render(<AnnotationManagerWorkspace {...base} annotations={annotations.filter(annotation => annotation.type === 'note')}
                                           exportSources={sources} onExportNotes={onExportNotes}/>);
        const exportToggle = screen.getByRole('button', {name: '导出笔记 PDF'});
        fireEvent.click(exportToggle);
        const search = screen.getByRole('searchbox', {name: '搜索导出文献'});
        fireEvent.change(search, {target: {value: '库内'}});
        fireEvent.click(screen.getByRole('button', {name: '选择当前全部结果'}));
        fireEvent.change(search, {target: {value: '旧文献'}});
        fireEvent.click(screen.getByRole('checkbox', {name: '选择导出 旧文献'}));
        fireEvent.click(exportToggle);
        expect(screen.getByText('阅读时应该记住这段')).toBeInTheDocument();
        fireEvent.click(exportToggle);
        fireEvent.change(screen.getByRole('searchbox', {name: '搜索导出文献'}), {target: {value: ''}});
        expect(screen.getByRole('checkbox', {name: '选择导出 库内文献'})).toBeChecked();
        expect(screen.getByRole('checkbox', {name: '选择导出 旧文献'})).toBeChecked();
        fireEvent.click(screen.getByRole('button', {name: '导出笔记 PDF（2）'}));
        await waitFor(() => expect(onExportNotes).toHaveBeenCalledOnce());
        expect(onExportNotes).toHaveBeenCalledWith(sources);
    });
});
