import {fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';
import {TagManager} from './TagManager';
import type {TagDashboard} from './tagModels';

const dashboard: TagDashboard = {
    overview: {totalTags: 1, activeTags: 1, totalUsage: 4, orphanTags: 0},
    tags: [
        {
            id: 1,
            name: '深度学习',
            color: '#2563eb',
            usageCount: 4,
            documentCount: 2,
            annotationCount: 2,
            recentUsedAt: '2026-07-07T09:42:00Z',
            createdAt: '2026-07-01T08:00:00Z',
            updatedAt: '2026-07-07T09:42:00Z',
            description: '深度学习 相关文献与批注',
        },
    ],
    details: [
        {
            tag: {
                id: 1,
                name: '深度学习',
                color: '#2563eb',
                usageCount: 4,
                documentCount: 2,
                annotationCount: 2,
                recentUsedAt: '2026-07-07T09:42:00Z',
                createdAt: '2026-07-01T08:00:00Z',
                updatedAt: '2026-07-07T09:42:00Z',
                description: '深度学习 相关文献与批注',
            },
            documents: [],
            folderDistribution: [],
            activities: [],
        },
    ],
    recommendations: [],
};

function renderTagManager({onCloseDetail = vi.fn()} = {}) {
    const persistence = {
        loadTagDashboard: vi.fn().mockResolvedValue(dashboard),
        createTag: vi.fn().mockResolvedValue({
            id: 2,
            name: '计算机视觉',
            color: '#2563eb',
            documentCount: 0,
            annotationCount: 0,
            createdAt: '2026-07-07T10:00:00Z',
            updatedAt: '2026-07-07T10:00:00Z',
        }),
        renameTag: vi.fn(),
        deleteTag: vi.fn(),
        mergeTags: vi.fn(),
    } as unknown as Parameters<typeof TagManager>[0]['persistence'];

    render(
        <TagManager
            persistence={persistence}
            onTagsChange={vi.fn()}
            onCloseDetail={onCloseDetail}
            onOpenDocument={vi.fn()}
        />,
    );

    return {persistence, onCloseDetail};
}

describe('TagManager', () => {
    it('renders the dashboard shell from backend data', async () => {
        renderTagManager();

        expect(await screen.findByRole('heading', {name: '标签管理'})).toBeInTheDocument();
        expect(screen.getByText('标签概览')).toBeInTheDocument();
        expect(screen.getByText('标签云')).toBeInTheDocument();
        expect(screen.getByText('标签详情')).toBeInTheDocument();
        await waitFor(() => expect(screen.getAllByText('深度学习').length).toBeGreaterThan(0));
    });

    it('closes only the selected detail panel content', async () => {
        const {onCloseDetail} = renderTagManager();

        await screen.findByRole('heading', {name: '标签管理'});
        expect(
            within(screen.getByRole('complementary', {name: '标签详情'})).getByText(
                '深度学习 相关文献与批注',
            ),
        ).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', {name: '关闭标签详情'}));

        expect(onCloseDetail).toHaveBeenCalledTimes(1);
        expect(screen.getByRole('heading', {name: '标签管理'})).toBeInTheDocument();
        expect(screen.getByRole('button', {name: '创建标签'})).toBeInTheDocument();
        expect(screen.getByText('暂无标签详情')).toBeInTheDocument();

        const table = screen.getByRole('region', {name: '全部标签'});
        fireEvent.click(within(table).getByRole('button', {name: '深度学习'}));

        expect(
            within(screen.getByRole('complementary', {name: '标签详情'})).getByText(
                '深度学习 相关文献与批注',
            ),
        ).toBeInTheDocument();
    });

    it('filters tags from the toolbar', async () => {
        renderTagManager();

        await screen.findAllByText('深度学习');
        fireEvent.change(screen.getByLabelText('搜索标签名称或描述'), {
            target: {value: '不存在'},
        });

        const table = screen.getByRole('region', {name: '全部标签'});
        expect(within(table).getByRole('heading', {name: '全部标签（0）'})).toBeInTheDocument();
        expect(within(table).queryByRole('button', {name: /深度学习/})).not.toBeInTheDocument();
    });

    it('shows the current color filter with a visible swatch', async () => {
        renderTagManager();

        await screen.findByRole('heading', {name: '标签管理'});
        const colorFilter = screen.getByLabelText('颜色筛选');

        expect(colorFilter.closest('.tag-dashboard-select')).toBeInTheDocument();
        expect(document.querySelector('.tag-color-filter-dot')).toBeInTheDocument();

        fireEvent.change(colorFilter, {target: {value: '#2563eb'}});

        expect(screen.getByRole('option', {name: '蓝色 #2563eb'})).toBeInTheDocument();
    });

    it('creates a tag and refreshes the dashboard', async () => {
        const {persistence} = renderTagManager();

        await screen.findByRole('heading', {name: '标签管理'});
        fireEvent.click(screen.getByRole('button', {name: '创建标签'}));
        fireEvent.change(screen.getByLabelText('标签名称'), {target: {value: '计算机视觉'}});
        fireEvent.click(screen.getByRole('button', {name: '确认'}));

        await waitFor(() =>
            expect(persistence.createTag).toHaveBeenCalledWith({name: '计算机视觉', color: '#2563eb'}),
        );
        await waitFor(() => expect(persistence.loadTagDashboard).toHaveBeenCalledTimes(2));
    });

    it('traps focus, supports keyboard color selection, ignores IME Escape, and restores trigger focus', async () => {
        renderTagManager();

        await screen.findByRole('heading', {name: '标签管理'});
        const trigger = screen.getByRole('button', {name: '创建标签'});
        trigger.focus();
        fireEvent.click(trigger);

        const dialog = screen.getByRole('dialog', {name: '创建标签'});
        const nameInput = screen.getByLabelText('标签名称');
        expect(nameInput).toHaveFocus();

        const firstColor = screen.getByRole('radio', {name: '选择颜色 #2563eb'});
        expect(firstColor).toHaveAttribute('aria-checked', 'true');
        fireEvent.keyDown(firstColor, {key: 'ArrowRight'});
        expect(screen.getByRole('radio', {name: '选择颜色 #f97316'})).toHaveAttribute('aria-checked', 'true');

        fireEvent.keyDown(dialog, {key: 'Escape', isComposing: true, keyCode: 229});
        expect(screen.getByRole('dialog', {name: '创建标签'})).toBeInTheDocument();

        fireEvent.keyDown(dialog, {key: 'Escape'});
        expect(screen.queryByRole('dialog', {name: '创建标签'})).not.toBeInTheDocument();
        expect(trigger).toHaveFocus();
    });
});
