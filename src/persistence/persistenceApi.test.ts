import {describe, expect, it, vi} from 'vitest';
import {type CacheStats, createPersistenceApi, type PersistedDocument} from './persistenceApi';

describe('persistenceApi', () => {
    it('saves a document through Tauri invoke', async () => {
        const invoke = vi.fn().mockResolvedValue(undefined);
        const api = createPersistenceApi(invoke);
        const document: PersistedDocument = {
            documentKey: 'desktop:/tmp/book.pdf',
            path: '/tmp/book.pdf',
            displayName: 'book.pdf',
            fileSize: 120,
            modifiedAt: '2026-06-15T00:00:00Z',
            pageCount: 20,
            lastPage: 3,
            progress: 0.15,
            missing: false,
            lastOpenedAt: '2026-07-08T09:00:00Z',
            tagIds: [2],
        };

        await api.saveDocument(document);

        expect(invoke).toHaveBeenCalledWith('save_document', {document});
    });

    it('looks up a document by its stable key independently of the recent-file list', async () => {
        const document = {documentKey: 'desktop:/tmp/hidden.pdf', displayName: 'hidden.pdf'};
        const invoke = vi.fn().mockResolvedValueOnce(document).mockResolvedValueOnce(null);
        const api = createPersistenceApi(invoke);
        await expect(api.getDocument!(document.documentKey)).resolves.toEqual(document);
        expect(invoke).toHaveBeenNthCalledWith(1, 'get_document', {documentKey: document.documentKey});
        await expect(api.getDocument!('desktop:/tmp/missing.pdf')).resolves.toBeNull();
        expect(invoke).toHaveBeenNthCalledWith(2, 'get_document', {documentKey: 'desktop:/tmp/missing.pdf'});
    });

    it('lists recent documents through Tauri invoke', async () => {
        const invoke = vi.fn().mockResolvedValue([{documentKey: 'desktop:/tmp/book.pdf'}]);
        const api = createPersistenceApi(invoke);

        await expect(api.listRecentDocuments()).resolves.toEqual([
            {documentKey: 'desktop:/tmp/book.pdf'},
        ]);
    });

    it('saves and loads reader sessions', async () => {
        const invoke = vi.fn().mockResolvedValue([{documentKey: 'desktop:/tmp/book.pdf', page: 4}]);
        const api = createPersistenceApi(invoke);

        await api.saveReaderSession({
            activeDocumentKey: 'desktop:/tmp/book.pdf',
            sidebarOpen: true,
            tabs: [
                {
                    documentKey: 'desktop:/tmp/book.pdf',
                    tabOrder: 0,
                    page: 4,
                    zoom: 1.25,
                    history: {currentPage: 4, backStack: [1], forwardStack: []},
                },
            ],
        });

        expect(invoke).toHaveBeenCalledWith('save_reader_session', {
            session: {
                activeDocumentKey: 'desktop:/tmp/book.pdf',
                sidebarOpen: true,
                tabs: [
                    {
                        documentKey: 'desktop:/tmp/book.pdf',
                        tabOrder: 0,
                        page: 4,
                        zoom: 1.25,
                        history: {currentPage: 4, backStack: [1], forwardStack: []},
                    },
                ],
            },
        });

        await api.loadReaderSession();
        expect(invoke).toHaveBeenCalledWith('load_reader_session');
    });

    it('passes custom, empty and reset outlines through separate native commands', async () => {
        const documentKey = 'desktop:/tmp/book.pdf';
        const items = [{title: 'Chapter', page: null, depth: 0}, {title: 'Section', page: 5, depth: 1}];
        const invoke = vi.fn().mockResolvedValueOnce(items);
        const api = createPersistenceApi(invoke);
        await expect(api.loadPdfOutlineOverride(documentKey)).resolves.toEqual(items);
        expect(invoke).toHaveBeenCalledWith('load_pdf_outline_override', {documentKey});
        for (const next of [items, [], null]) {
            await api.savePdfOutlineOverride(documentKey, next);
            expect(invoke).toHaveBeenLastCalledWith('save_pdf_outline_override', {documentKey, items: next});
        }
    });

    it('persists bookmarks and annotations', async () => {
        const invoke = vi.fn().mockResolvedValue([]);
        const api = createPersistenceApi(invoke);

        await api.saveBookmark({
            id: null,
            documentKey: 'desktop:/tmp/book.pdf',
            page: 3,
            title: 'Method',
            note: null,
            createdAt: '2026-06-16T00:00:00Z',
            updatedAt: '2026-06-16T00:00:00Z',
        });
        await api.listBookmarks('desktop:/tmp/book.pdf');
        await api.deleteBookmark(8);

        await api.saveAnnotation({
            id: null,
            documentKey: 'desktop:/tmp/book.pdf',
            page: 5,
            type: 'highlight',
            color: '#facc15',
            text: 'Important',
            quote: 'quoted text',
            areas: [{pageIndex: 4, top: 10, left: 12, height: 3, width: 30}],
            createdAt: '2026-06-16T00:00:00Z',
            updatedAt: '2026-06-16T00:00:00Z',
        });
        await api.listAnnotations('desktop:/tmp/book.pdf');
        await api.deleteAnnotation(9);

        expect(invoke).toHaveBeenCalledWith('save_bookmark', {
            bookmark: expect.objectContaining({note: null}),
        });
        expect(invoke).toHaveBeenCalledWith('list_bookmarks', {
            documentKey: 'desktop:/tmp/book.pdf',
        });
        expect(invoke).toHaveBeenCalledWith('delete_bookmark', {id: 8});
        expect(invoke).toHaveBeenCalledWith('save_annotation', expect.any(Object));
        expect(invoke).toHaveBeenCalledWith('list_annotations', {
            documentKey: 'desktop:/tmp/book.pdf',
        });
        expect(invoke).toHaveBeenCalledWith('delete_annotation', {id: 9});
    });

    it('loads the bookmark dashboard and forwards nullable notes', async () => {
        const dashboard = {
            totalBookmarks: 1,
            groups: [
                {
                    document: {
                        documentKey: 'desktop:/tmp/book.pdf',
                        displayName: 'book.pdf',
                        path: '/tmp/book.pdf',
                        missing: false,
                        fileSize: 4096,
                        pageCount: 20,
                    },
                    bookmarkCount: 1,
                    bookmarks: [
                        {
                            id: 7,
                            documentKey: 'desktop:/tmp/book.pdf',
                            page: 3,
                            title: 'Method',
                            note: null,
                            createdAt: '2026-07-20T00:00:00Z',
                            updatedAt: '2026-07-20T00:00:00Z',
                        },
                    ],
                },
            ],
        };
        const invoke = vi.fn().mockResolvedValue(dashboard);
        const api = createPersistenceApi(invoke);

        await expect(api.loadBookmarkDashboard()).resolves.toEqual(dashboard);
        expect(invoke).toHaveBeenCalledWith('load_bookmark_dashboard');
    });

    it('persists reader preferences', async () => {
        const invoke = vi.fn().mockResolvedValue(null);
        const api = createPersistenceApi(invoke);
        const preferences = {
            theme: 'eye-care' as const,
            homeWelcomeEnabled: false,
            homeQuickTipsEnabled: false,
            homeDesktopIntegrationEnabled: false,
            homeZoom: 1.5,
            homeRecentViewMode: 'cards' as const,
            checkUpdatesOnStartup: false,
            sessionRestoreEnabled: true,
            restoreScope: 'all' as const,
            defaultZoomMode: 'fit-width' as const,
            shortcuts: {
                'file.open': 'Meta+O',
                'tab.close': 'Meta+W',
                'find.open': 'Meta+F',
                'find.next': 'Meta+G',
                'find.previous': 'Shift+Meta+G',
                'global.search.open': 'Meta+K',
                'sidebar.toggle': 'Meta+B',
                'zoom.in': 'Meta+=',
                'zoom.out': 'Meta+-',
                'zoom.fitWidth': 'Meta+0',
                'zoom.fitPage': 'Meta+9',
                'page.focus': 'Meta+L',
                'history.back': 'Meta+[',
                'history.forward': 'Meta+]',
                'tab.next': 'Control+Tab',
                'tab.previous': 'Shift+Control+Tab',
                'bookmark.add': 'Meta+D',
                'annotation.note': 'Meta+Shift+N',
                'preferences.open': 'Meta+,',
                'annotation.export': null,
                'annotation.import': null,
            },
        };

        await api.savePreferences(preferences);
        invoke.mockResolvedValueOnce(preferences);
        await expect(api.loadPreferences()).resolves.toEqual(preferences);

        expect(invoke).toHaveBeenCalledWith('save_preferences', {preferences});
        expect(invoke).toHaveBeenCalledWith('load_preferences');
    });

    it('loads cache stats through Tauri invoke', async () => {
        const cacheStats: CacheStats = {
            usedBytes: 4096,
            totalBytes: 5 * 1024 * 1024 * 1024,
            fileCount: 2,
        };
        const invoke = vi.fn().mockResolvedValue(cacheStats);
        const api = createPersistenceApi(invoke);

        await expect(api.loadCacheStats()).resolves.toEqual(cacheStats);

        expect(invoke).toHaveBeenCalledWith('load_cache_stats');
    });

    it('persists favorites and tags through Tauri invoke', async () => {
        const invoke = vi.fn().mockResolvedValue([]);
        const api = createPersistenceApi(invoke);

        await api.setDocumentFavorite('desktop:/tmp/book.pdf', true);
        await api.listFavoriteDocuments();
        await api.createTag({name: '机器学习', color: '#2563eb'});
        await api.renameTag(1, '深度学习');
        await api.deleteTag(1);
        await api.mergeTags({sourceTagId: 1, targetTagId: 2});
        await api.listTags();
        await api.removeRecentDocument('desktop:/tmp/book.pdf');
        await api.clearRecentDocuments();
        await api.attachDocumentTag('desktop:/tmp/book.pdf', 2);
        await api.detachDocumentTag('desktop:/tmp/book.pdf', 2);
        await api.attachAnnotationTag(7, 2);
        await api.detachAnnotationTag(7, 2);

        expect(invoke).toHaveBeenCalledWith('set_document_favorite', {
            documentKey: 'desktop:/tmp/book.pdf',
            favorite: true,
        });
        expect(invoke).toHaveBeenCalledWith('list_favorite_documents');
        expect(invoke).toHaveBeenCalledWith('create_tag', {
            input: {name: '机器学习', color: '#2563eb'},
        });
        expect(invoke).toHaveBeenCalledWith('rename_tag', {id: 1, name: '深度学习'});
        expect(invoke).toHaveBeenCalledWith('delete_tag', {id: 1});
        expect(invoke).toHaveBeenCalledWith('merge_tags', {
            input: {sourceTagId: 1, targetTagId: 2},
        });
        expect(invoke).toHaveBeenCalledWith('list_tags');
        expect(invoke).toHaveBeenCalledWith('remove_recent_document', {
            documentKey: 'desktop:/tmp/book.pdf',
        });
        expect(invoke).toHaveBeenCalledWith('clear_recent_documents');
        expect(invoke).toHaveBeenCalledWith('attach_document_tag', {
            documentKey: 'desktop:/tmp/book.pdf',
            tagId: 2,
        });
        expect(invoke).toHaveBeenCalledWith('detach_document_tag', {
            documentKey: 'desktop:/tmp/book.pdf',
            tagId: 2,
        });
        expect(invoke).toHaveBeenCalledWith('attach_annotation_tag', {annotationId: 7, tagId: 2});
        expect(invoke).toHaveBeenCalledWith('detach_annotation_tag', {annotationId: 7, tagId: 2});
    });

    it('loads the tag dashboard through Tauri invoke', async () => {
        const invoke = vi.fn().mockResolvedValue({
            overview: {totalTags: 0, activeTags: 0, totalUsage: 0, orphanTags: 0},
            tags: [],
            details: [],
            recommendations: [],
        });
        const api = createPersistenceApi(invoke);

        await api.loadTagDashboard();

        expect(invoke).toHaveBeenCalledWith('load_tag_dashboard');
    });
});
