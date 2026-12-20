import {act, renderHook} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';
import type {Bookmark, ReaderAnnotation} from '../../annotations/annotationModels';
import type {DocumentSession} from '../../documents/documentModels';
import type {PersistenceApi} from '../../persistence/persistenceApi';
import {useReaderDecorations} from './useReaderDecorations';

const bookmark: Bookmark = {
    id: 7,
    documentKey: 'desktop:/tmp/book.pdf',
    page: 3,
    title: 'Page 3',
    note: null,
    createdAt: '2026-07-18T00:00:00.000Z',
    updatedAt: '2026-07-18T00:00:00.000Z',
};

const activeSession: DocumentSession = {
    id: 'session-book',
    documentKey: bookmark.documentKey,
    title: 'book.pdf',
    source: {
        kind: 'desktop-path',
        path: '/tmp/book.pdf',
        name: 'book.pdf',
    },
    page: 3,
    totalPages: 10,
    progress: 0.3,
    zoom: 1,
    history: {
        currentPage: 3,
        backStack: [],
        forwardStack: [],
    },
    status: 'ready',
    errorMessage: null,
    restored: false,
    updatedAt: '2026-07-18T00:00:00.000Z',
};

describe('useReaderDecorations bookmarks', () => {
    it('does not repopulate cleared bookmarks when a save completes after locking', async () => {
        let finish!: (value: Bookmark) => void;
        const pending = new Promise<Bookmark>((resolve) => {
            finish = resolve;
        });
        const persistence = {saveBookmark: vi.fn(() => pending)} as unknown as PersistenceApi;
        const {result} = renderHook(() => useReaderDecorations({activeSession, persistence}));
        let saving!: Promise<void>;
        act(() => {
            saving = result.current.addBookmarkForActivePage();
        });
        act(() => result.current.forgetDocumentDecorations([bookmark.documentKey]));
        await act(async () => {
            finish(bookmark);
            await saving;
        });
        expect(result.current.bookmarksByDocument).toEqual({});
    });

    it('does not repopulate cleared annotations when a save completes after locking', async () => {
        let finish!: (value: ReaderAnnotation) => void;
        const pending = new Promise<ReaderAnnotation>((resolve) => {
            finish = resolve;
        });
        const persistence = {saveAnnotation: vi.fn(() => pending)} as unknown as PersistenceApi;
        const {result} = renderHook(() => useReaderDecorations({activeSession, persistence}));
        let saving!: Promise<ReaderAnnotation | undefined>;
        act(() => {
            saving = result.current.saveAnnotationForActiveDocument({
                page: 3,
                type: 'note',
                color: '#fff',
                text: 'private',
                quote: null,
                areas: []
            });
        });
        act(() => result.current.forgetDocumentDecorations([bookmark.documentKey]));
        await act(async () => {
            finish({
                id: 7,
                documentKey: bookmark.documentKey,
                page: 3,
                type: 'note',
                color: '#fff',
                text: 'private',
                quote: null,
                areas: [],
                createdAt: '',
                updatedAt: ''
            });
            expect(await saving).toBeUndefined();
        });
        expect(result.current.annotationsByDocument).toEqual({});
    });

    it('keeps annotations visible when persistence rejects deletion', async () => {
        const annotation: ReaderAnnotation = {
            id: 7,
            documentKey: bookmark.documentKey,
            page: 3,
            type: 'note',
            color: '#fff',
            text: 'my note',
            quote: null,
            areas: [],
            tagIds: [],
            createdAt: '',
            updatedAt: ''
        };
        const persistence = {
            listBookmarks: vi.fn().mockResolvedValue([]), listAnnotations: vi.fn().mockResolvedValue([annotation]),
            deleteAnnotation: vi.fn().mockRejectedValue(new Error('disk full')),
        } as unknown as PersistenceApi;
        const {result} = renderHook(() => useReaderDecorations({activeSession, persistence}));
        await act(async () => {
            await result.current.loadDocumentDecorations(bookmark.documentKey);
        });
        await expect(result.current.deleteAnnotationForDocument(bookmark.documentKey, 7)).rejects.toThrow('disk full');
        expect(result.current.annotationsByDocument[bookmark.documentKey]).toEqual([annotation]);
    });
    it('persists a normalized title and note before updating loaded local state', async () => {
        const persistence = {
            listBookmarks: vi.fn().mockResolvedValue([bookmark]),
            listAnnotations: vi.fn().mockResolvedValue([]),
            saveBookmark: vi
                .fn()
                .mockImplementation(async (savedBookmark: Bookmark) => savedBookmark),
        } as unknown as PersistenceApi;
        const {result} = renderHook(() =>
            useReaderDecorations({
                activeSession,
                persistence,
            }),
        );

        await act(async () => {
            await result.current.loadDocumentDecorations(bookmark.documentKey);
            await result.current.updateBookmarkForDocument(bookmark.documentKey, bookmark, {
                title: '  核心结论  ',
                note: '  对照第 3 节  ',
            });
        });

        expect(persistence.saveBookmark).toHaveBeenCalledWith(
            expect.objectContaining({
                id: bookmark.id,
                title: '核心结论',
                note: '对照第 3 节',
            }),
        );
        expect(result.current.bookmarksByDocument[bookmark.documentKey][0]).toMatchObject({
            title: '核心结论',
            note: '对照第 3 节',
        });
    });

    it('keeps the loaded bookmark unchanged when an update fails', async () => {
        const persistence = {
            listBookmarks: vi.fn().mockResolvedValue([bookmark]),
            listAnnotations: vi.fn().mockResolvedValue([]),
            saveBookmark: vi.fn().mockRejectedValue(new Error('save failed')),
        } as unknown as PersistenceApi;
        const {result} = renderHook(() =>
            useReaderDecorations({
                activeSession,
                persistence,
            }),
        );

        await act(async () => {
            await result.current.loadDocumentDecorations(bookmark.documentKey);
        });

        await expect(
            act(async () => {
                await result.current.updateBookmarkForDocument(bookmark.documentKey, bookmark, {
                    title: '核心结论',
                    note: '对照第 3 节',
                });
            }),
        ).rejects.toThrow('save failed');
        expect(result.current.bookmarksByDocument[bookmark.documentKey]).toEqual([bookmark]);
    });

    it('persists rename and delete operations before updating local state', async () => {
        const persistence = {
            listBookmarks: vi.fn().mockResolvedValue([bookmark]),
            listAnnotations: vi.fn().mockResolvedValue([]),
            saveBookmark: vi
                .fn()
                .mockImplementation(async (savedBookmark: Bookmark) => savedBookmark),
            deleteBookmark: vi.fn().mockResolvedValue(undefined),
        } as unknown as PersistenceApi;
        const {result} = renderHook(() =>
            useReaderDecorations({
                activeSession,
                persistence,
            }),
        );

        await act(async () => {
            await result.current.loadDocumentDecorations(bookmark.documentKey);
        });

        await act(async () => {
            await result.current.renameBookmarkForDocument(
                bookmark.documentKey,
                bookmark,
                '  核心结论  ',
            );
        });

        expect(persistence.saveBookmark).toHaveBeenCalledWith(
            expect.objectContaining({
                id: bookmark.id,
                title: '核心结论',
            }),
        );
        expect(result.current.bookmarksByDocument[bookmark.documentKey][0].title).toBe('核心结论');

        await act(async () => {
            await result.current.deleteBookmarkForDocument(bookmark.documentKey, bookmark.id!);
        });

        expect(persistence.deleteBookmark).toHaveBeenCalledWith(bookmark.id);
        expect(result.current.bookmarksByDocument[bookmark.documentKey]).toEqual([]);
    });

    it('keeps local bookmarks when deletion fails', async () => {
        const persistence = {
            listBookmarks: vi.fn().mockResolvedValue([bookmark]),
            listAnnotations: vi.fn().mockResolvedValue([]),
            deleteBookmark: vi.fn().mockRejectedValue(new Error('delete failed')),
        } as unknown as PersistenceApi;
        const {result} = renderHook(() =>
            useReaderDecorations({
                activeSession,
                persistence,
            }),
        );

        await act(async () => {
            await result.current.loadDocumentDecorations(bookmark.documentKey);
        });

        await expect(
            act(async () => {
                await result.current.deleteBookmarkForDocument(bookmark.documentKey, bookmark.id!);
            }),
        ).rejects.toThrow('delete failed');
        expect(result.current.bookmarksByDocument[bookmark.documentKey]).toEqual([bookmark]);
    });
});

describe('selection annotations', () => {
    const selection = {
        page: 3, type: 'note' as const, text: null, quote: '阅读是一场与作者的对话。', color: '#facc15',
        areas: [{pageIndex: 2, top: 23, left: 14, width: 32, height: 2.2}],
    };

    function setup() {
        let nextId = 1;
        const records = new Map<number, ReaderAnnotation>();
        const saveAnnotation = vi.fn(async (input: ReaderAnnotation) => {
            const id = input.id ?? nextId++;
            const saved = {...records.get(id), ...input, id};
            records.set(id, saved);
            return saved;
        });
        const listAnnotations = vi.fn(async () => [...records.values()]);
        const persistence = {
            saveAnnotation, listAnnotations,
            listBookmarks: async () => [],
            deleteAnnotation: async (id: number) => { records.delete(id); },
        } as unknown as PersistenceApi;
        const {result} = renderHook(() => useReaderDecorations({activeSession, persistence}));
        return {result, saveAnnotation, listAnnotations, records};
    }

    it('keeps draft styling local, then updates the whole saved mark by id without losing tags or text', async () => {
        const {result, records, saveAnnotation} = setup();
        const key = activeSession.documentKey;
        await act(async () => {
            const draft = await result.current.beginNote(selection);
            await result.current.updateAnnotationForDocument(key, draft!, {type: 'underline'});
        });
        expect(saveAnnotation).not.toHaveBeenCalled();
        const [styled] = result.current.annotationsByDocument[key];
        expect(styled).toMatchObject({id: null, type: 'underline'});
        await act(async () => {
            const saved = await result.current.saveAnnotationForActiveDocument({
                ...selection, type: styled.type, text: '留在原文上', tagIds: [3],
            }, styled);
            const highlight = await result.current.updateAnnotationForDocument(key, saved!, {type: 'highlight'});
            await result.current.updateAnnotationForDocument(key, highlight!, {color: '#4ade80'});
        });
        expect(records.size).toBe(1);
        expect(records.get(1)).toMatchObject({
            ...selection, type: 'highlight', text: '留在原文上', tagIds: [3], color: '#4ade80', createdAt: styled.createdAt,
        });
        expect(result.current.annotationsByDocument[key]).toEqual([records.get(1)]);
    });

    it('reuses the original id, text, tags and colour after reselecting a saved note', async () => {
        const {result, records, saveAnnotation} = setup();
        const original = {...selection, documentKey: activeSession.documentKey, id: 8, text: '我的理解',
            tagIds: [2, 6], createdAt: '2026-06-01', updatedAt: '2026-08-01'};
        records.set(8, original);
        await act(async () => {
            await result.current.loadDocumentDecorations(activeSession.documentKey);
            expect(await result.current.saveAnnotationForActiveDocument({...selection, color: '#4ade80'})).toEqual(original);
        });
        expect(saveAnnotation).not.toHaveBeenCalled();
        expect(records.size).toBe(1);
    });

    it('coalesces fast repeated gestures and sees a committed note before React re-renders', async () => {
        const {result, records, saveAnnotation} = setup();
        await act(async () => {
            await result.current.loadDocumentDecorations(activeSession.documentKey);
            const add = result.current.saveAnnotationForActiveDocument;
            const [first, repeat] = await Promise.all([add(selection), add(selection)]);
            expect(first?.id).toBe(1);
            expect(repeat).toEqual(first);
            expect(await add(selection)).toEqual(first);
        });
        expect(saveAnnotation).toHaveBeenCalledTimes(1);
        expect(records.size).toBe(1);
    });

    it('waits for annotations on open instead of adding an empty copy while the document loads', async () => {
        const {result, listAnnotations, saveAnnotation} = setup();
        let finish!: (records: ReaderAnnotation[]) => void;
        listAnnotations.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
        const saved = {...selection, documentKey: activeSession.documentKey, id: 7, text: '旧笔记', createdAt: '', updatedAt: ''};
        await act(async () => {
            const loading = result.current.loadDocumentDecorations(activeSession.documentKey);
            const adding = result.current.saveAnnotationForActiveDocument(selection);
            finish([saved]);
            await loading;
            expect(await adding).toMatchObject(saved);
        });
        expect(saveAnnotation).not.toHaveBeenCalled();
    });

    it('allows retry after a failed insert and recreation after deleting the original', async () => {
        const {result, records, saveAnnotation} = setup();
        saveAnnotation.mockRejectedValueOnce(new Error('write failed'));
        await act(async () => {
            await result.current.loadDocumentDecorations(activeSession.documentKey);
            const add = result.current.saveAnnotationForActiveDocument;
            await expect(add(selection)).rejects.toThrow('write failed');
            const saved = await add(selection);
            await result.current.deleteAnnotationForDocument(activeSession.documentKey, saved!.id!);
            expect((await add(selection))?.id).toBe(2);
        });
        expect(records.size).toBe(1);
    });

    it('keeps identical selections in different documents independent and clears drafts on lock', async () => {
        const persistence = {listAnnotations: vi.fn(async () => []), saveAnnotation: vi.fn()} as unknown as PersistenceApi;
        const {result, rerender} = renderHook(
            session => useReaderDecorations({activeSession: session, persistence}), {initialProps: activeSession},
        );
        const other = {...activeSession, documentKey: 'paper:other', id: 'other'};
        await act(async () => {
            const [first, again] = await Promise.all([result.current.beginNote(selection), result.current.beginNote(selection)]);
            expect(first).toBe(again);
        });
        rerender(other);
        await act(async () => { await result.current.beginNote(selection); });
        expect(result.current.annotationsByDocument[activeSession.documentKey]).toHaveLength(1);
        expect(result.current.annotationsByDocument[other.documentKey]).toHaveLength(1);
        expect(persistence.saveAnnotation).not.toHaveBeenCalled();
        act(() => result.current.forgetDocumentDecorations([other.documentKey]));
        expect(result.current.annotationsByDocument[activeSession.documentKey]).toHaveLength(1);
        expect(result.current.annotationsByDocument[other.documentKey]).toBeUndefined();
    });

    it('never resurrects a selection after a late load from a locked document', async () => {
        const {result, listAnnotations, saveAnnotation} = setup();
        let finish!: (items: ReaderAnnotation[]) => void;
        listAnnotations.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
        await act(async () => {
            const pending = result.current.beginNote(selection);
            result.current.forgetDocumentDecorations([activeSession.documentKey]);
            finish([]);
            expect(await pending).toBeUndefined();
        });
        expect(result.current.annotationsByDocument).toEqual({});
        expect(saveAnnotation).not.toHaveBeenCalled();
    });

    it('coalesces an unanchored draft by its own key and still allows later page notes', async () => {
        const {result, records, saveAnnotation} = setup();
        await act(async () => {
            const draft = await result.current.addPageNote();
            expect(draft).toBeDefined();
            const input = {...selection, quote: null, areas: [], text: '页面上的疑问'};
            const save = () => result.current.saveAnnotationForActiveDocument(input, draft);
            const [first, second] = await Promise.all([save(), save()]);
            expect(first).toEqual(second);
            expect(saveAnnotation).toHaveBeenCalledOnce();
            const next = await result.current.addPageNote();
            expect(next?.createdAt).not.toEqual(draft?.createdAt);
            expect(next?.id).toBeNull();
        });
        expect(records.size).toBe(1);
    });

    it('does not merge page notes or other passages with the same quote', async () => {
        const {result, records} = setup();
        await act(async () => {
            await result.current.loadDocumentDecorations(activeSession.documentKey);
            const add = result.current.saveAnnotationForActiveDocument;
            await add(selection);
            await add({...selection, areas: [{...selection.areas[0], top: 62}]});
            await add({...selection, areas: [], quote: null, text: '第一条'});
            await add({...selection, areas: [], quote: null, text: '第二条'});
        });
        expect(records.size).toBe(4);
    });
});
