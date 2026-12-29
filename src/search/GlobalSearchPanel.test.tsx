import {fireEvent, render, screen} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';
import {GlobalSearchPanel} from './GlobalSearchPanel';

describe('GlobalSearchPanel', () => {
    it('navigates between search input and results with ArrowDown/ArrowUp and guards IME Escape', () => {
        const onClose = vi.fn();
        render(
            <GlobalSearchPanel
                open
                query="attention"
                recentDocuments={[
                    {
                        documentKey: 'desktop:/papers/attention.pdf',
                        path: '/papers/attention.pdf',
                        displayName: 'Attention Is All You Need.pdf',
                        fileSize: 1024,
                        modifiedAt: null,
                        lastOpenedAt: null,
                        pageCount: 15,
                        lastPage: 3,
                        progress: 0.2,
                        missing: false,
                        tagIds: [],
                    },
                ]}
                favoriteDocuments={[]}
                bookmarks={[
                    {
                        id: 1,
                        documentKey: 'desktop:/papers/attention.pdf',
                        documentDisplayName: 'Attention Is All You Need.pdf',
                        documentPath: '/papers/attention.pdf',
                        documentMissing: false,
                        page: 5,
                        title: 'Attention Mechanism Note',
                        note: null,
                        createdAt: '2026-07-01T00:00:00Z',
                        updatedAt: '2026-07-01T00:00:00Z',
                    },
                ]}
                annotations={[]}
                bookmarkError={null}
                annotationError={null}
                activeSession={null}
                onQueryChange={vi.fn()}
                onSelectResult={vi.fn()}
                onClose={onClose}
            />,
        );

        const dialog = screen.getByRole('dialog', {name: '全局搜索'});
        const input = screen.getByRole('searchbox', {name: '全局搜索关键词'});
        expect(input).toHaveFocus();

        fireEvent.keyDown(input, {key: 'ArrowDown'});
        const firstResult = screen.getByRole('button', {name: /文件.*打开文件/});
        expect(firstResult).toHaveFocus();

        fireEvent.keyDown(firstResult, {key: 'ArrowDown'});
        const secondResult = screen.getByRole('button', {name: /书签.*跳转书签/});
        expect(secondResult).toHaveFocus();

        fireEvent.keyDown(secondResult, {key: 'ArrowUp'});
        expect(firstResult).toHaveFocus();

        fireEvent.keyDown(firstResult, {key: 'ArrowUp'});
        expect(input).toHaveFocus();

        fireEvent.keyDown(dialog, {key: 'Escape', isComposing: true, keyCode: 229});
        expect(onClose).not.toHaveBeenCalled();

        fireEvent.keyDown(dialog, {key: 'Escape'});
        expect(onClose).toHaveBeenCalledTimes(1);
    });
});
