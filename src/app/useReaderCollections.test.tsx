import {act, renderHook, waitFor} from '@testing-library/react';
import {expect, it, vi} from 'vitest';
import {paperFixture} from '../library/libraryUiTestUtils';
import type {PersistedAnnotationRecord} from '../persistence/persistenceApi';
import {useReaderCollections} from './useReaderCollections';

const record: PersistedAnnotationRecord = {
    id: 1, type: 'note', page: 1, text: '一条笔记', quote: null, color: 'blue', areas: [],
    createdAt: '', updatedAt: '', documentKey: 'desktop:/a', documentDisplayName: 'A', documentMissing: false,
    documentPath: '/a',
};

function props(): Parameters<typeof useReaderCollections>[0] {
    return {
        desktop: {
            listAllAnnotations: vi.fn(async () => [record, {...record, documentKey: 'paper:stale'}]),
            loadBookmarkDashboard: vi.fn(async () => ({groups: [], totalBookmarks: 0})),
        },
        recent: [], favorites: [], workspace: 'reader', sidebar: 'home', papers: [], searchOpen: false,
    };
}

it('builds the annotation and bookmark projections on demand and drops managed results on lock', async () => {
    let annotations = 0;
    let bookmarks = 0;
    const paper = {
        ...paperFixture('a'),
        get annotations() { annotations++; return [{...record, documentKey: 'paper:a'}]; },
        get bookmarks() { bookmarks++; return []; },
    };
    const input = props();
    input.papers = [paper];
    const {result, rerender} = renderHook(useReaderCollections, {initialProps: input});
    expect([annotations, bookmarks]).toEqual([0, 0]);
    rerender({...input, workspace: 'annotations'});
    expect([annotations, bookmarks]).toEqual([1, 0]);
    rerender({...input, workspace: 'home', sidebar: 'notes'});
    expect([annotations, bookmarks]).toEqual([1, 1]);
    act(() => result.current.refreshGlobalSearchCollections());
    await waitFor(() => expect(result.current.notes).toHaveLength(2));
    expect(result.current.noteExportSources.map(item => item.documentKey)).toEqual(['paper:a', 'desktop:/a']);
    rerender({...input, workspace: 'home', sidebar: 'notes', papers: []});
    expect(result.current.notes).toEqual([record]);
    expect(result.current.noteExportSources.map(item => item.documentKey)).toEqual(['desktop:/a']);
    expect(input.desktop.listAllAnnotations).toHaveBeenCalledOnce();
    expect(input.desktop.loadBookmarkDashboard).toHaveBeenCalledOnce();
});

it('discards superseded reads, ignores a late post-lock response, and allows retry after an error', async () => {
    const input = props();
    input.searchOpen = true;
    let resolve!: (records: PersistedAnnotationRecord[]) => void;
    const pending = () => new Promise<PersistedAnnotationRecord[]>(done => { resolve = done; });
    const read = vi.mocked(input.desktop.listAllAnnotations);
    read.mockImplementationOnce(pending);
    const {result} = renderHook(useReaderCollections, {initialProps: input});
    let first!: Promise<void>;
    act(() => { first = result.current.refreshGlobalSearchAnnotations(); });
    await act(() => result.current.refreshGlobalSearchAnnotations());
    await act(async () => { resolve([]); await first; });
    expect(result.current.displayAnnotations).toEqual([record]);
    read.mockImplementationOnce(pending);
    act(() => {
        first = result.current.refreshGlobalSearchAnnotations();
        result.current.invalidateCollections();
    });
    await act(async () => { resolve([]); await first; });
    expect(result.current.displayAnnotations).toEqual([record]);
    expect(result.current.annotationsLoading).toBe(false);
    read.mockRejectedValueOnce(new Error('unavailable'));
    await act(() => result.current.refreshGlobalSearchAnnotations());
    expect(result.current.globalSearchAnnotationError).toBe('批注加载失败，请重试。');
    expect(result.current.displayAnnotations).toEqual([]);
    await act(() => result.current.refreshGlobalSearchAnnotations());
    expect(result.current.globalSearchAnnotationError).toBeNull();
    expect(result.current.displayAnnotations).toEqual([record]);
});
