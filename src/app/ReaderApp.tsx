import {
    type ChangeEvent,
    lazy,
    type SetStateAction,
    Suspense,
    useCallback,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
} from 'react';
import {version} from '../../package.json';
import {BlobUrlCache} from '../cache/blobUrlCache';
import {PdfByteCache} from '../cache/pdfByteCache';
import {hasDroppedDirectory, readDroppedPdfs} from '../platform/dropZone';
import {
    closeDocumentSession,
    createEmptyDocumentState,
    markSessionError,
    recordHardNavigation,
    updateSessionProgress,
} from '../documents/documentSessionStore';
import type {FavoriteDocument} from '../favorites/favoriteModels';
import type {HomeSidebarPage} from '../home/HomeSidebar';
import {
    type BookmarkDeleteResult,
    type BookmarkManagementRecord,
    type BookmarkUpdateInput,
    flattenBookmarkDashboard,
} from '../home/bookmarkManagementUtils';
import type {
    BookmarkDashboard,
    CacheStats,
    PersistedAnnotationRecord,
    PersistedDocument,
} from '../persistence/persistenceApi';
import {createDebouncedFlush} from '../persistence/debounce';
import {defaultReaderPreferences, mergeReaderPreferences} from '../preferences/preferencesStore';
import type {ReaderTheme} from '../preferences/preferencesModels';
import {ThemeSwitcher} from '../preferences/ThemeSwitcher';
import type {SettingsSection} from '../settings/SettingsWorkspace';
import type {Tag} from '../tags/tagModels';
import {annotationKey, isNote, type MarkupChange, type AnnotationKey, type AnnotationTarget, type Bookmark, type ReaderAnnotation} from '../annotations/annotationModels';
import {useDocumentOpening} from '../reader/hooks/useDocumentOpening';
import {useReaderCommands} from '../reader/hooks/useReaderCommands';
import {useStableCallback} from '../reader/hooks/useStableCallback';
import {useReadingTime} from '../reader/hooks/useReadingTime';
import {useReaderDecorations} from '../reader/hooks/useReaderDecorations';
import {useReaderNavigation} from '../reader/hooks/useReaderNavigation';
import {useReaderPersistence} from '../reader/hooks/useReaderPersistence';
import {useSessionRestore} from '../reader/hooks/useSessionRestore';
import {ReaderTabs} from '../reader/ReaderTabs';
import {useBookTabs} from '../manuscripts/useBookTabs';
import {GlobalSearchPanel} from '../search/GlobalSearchPanel';
import {LibraryWorkspace} from '../library/LibraryWorkspace';
import {exportDocumentNotesPdf, type NotesExportSource} from '../library/exportPaperNotes';
import {paperToPersistedDocument} from '../library/libraryPersistence';
import {paperIdFromDocumentKey} from '../library/libraryModels';
import {errorMessage} from '../library/libraryService';
import {AnnotationManagerWorkspace} from '../workspaces/AnnotationManagerWorkspace';
import {SessionRestoreWorkspace} from '../workspaces/SessionRestoreWorkspace';
import type {GlobalSearchResult} from '../search/globalSearch';
import {ViewerController} from '../viewer/viewerController';
import {
    emptySearchState,
    type ViewerDocumentInfo,
    type ViewerHighlightSelection,
    type ViewerLoadError,
    type ViewerProgress,
    type ViewerSearchState,
    type ViewerSource,
} from '../viewer/viewerTypes';
import type {AppWorkspace, ReaderAppProps} from './appTypes';
import {ReaderViewerContent} from './ReaderViewerContent';
import {ReaderWorkspaceSwitch} from './ReaderWorkspaceSwitch';
import {useLibraryView, useResearch} from './ResearchContext';
import {
    countRestorablePersistedTabs,
    mapSessionsToPersistedTabs,
    mapSessionToPersistedDocument,
    mergeRecentDocuments,
    upsertRecentDocument,
} from './readerAppMappers';

const BookShelf = lazy(() => import('../manuscripts/BookShelf'));
const ManuscriptWorkspace = lazy(() => import('../manuscripts/ManuscriptWorkspace'));
const AiAssistant = lazy(() => import('../ai/AiAssistant').then(({AiAssistant}) => ({default: AiAssistant})));

const emptyBookmarks: Bookmark[] = [];
const emptyAnnotations: ReaderAnnotation[] = [];
const bookmarkProviderErrorMessage = '书签加载失败，请重试。';
const annotationProviderErrorMessage = '批注加载失败，请重试。';
const defaultCacheStats: CacheStats = {
    usedBytes: 0,
    totalBytes: 5 * 1024 ** 3,
    fileCount: 0,
};
const appVersion = {
    version,
    build: null,
};

export function ReaderApp({
                              startupPreferences,
                              bridge: providedBridge,
                              persistence: providedPersistence,
                              viewerController,
                              viewerRenderer,
                          }: ReaderAppProps) {
    const research = useResearch();
    const libraryView = useLibraryView(research?.library);
    const [appError, setAppError] = useState<string | null>(null);
    const [themeError, setThemeError] = useState<string | null>(startupPreferences?.error ?? null);
    const windowShownRef = useRef(false);
    const [importing, setImporting] = useState(false);
    const [importProgress, setImportProgress] = useState('');
    const importingRef = useRef(false);
    const homeDropPendingRef = useRef(false);
    const {bridge, persistence, sessionPersistence} = useReaderPersistence({
        bridge: providedBridge,
        persistence: providedPersistence,
    });
    const [documents, setDocuments] = useState(createEmptyDocumentState);
    const [viewerSource, setViewerSource] = useState<ViewerSource | null>(null);
    const [viewerReadyIdentity, setViewerReadyIdentity] = useState<string | null>(null);
    const [defaultSidebarOpen, setDefaultSidebarOpen] = useState(true);
    const [sidebarOpenByDocument, setSidebarOpenByDocument] = useState<Record<string, boolean>>({});
    const [searchText, setSearchText] = useState('');
    const [searchComposing, setSearchComposing] = useState(false);
    const searchDispatched = useRef(false);
    const [searchState, setSearchState] = useState<ViewerSearchState>(emptySearchState);
    const [documentInfo, setDocumentInfo] = useState<ViewerDocumentInfo | null>(null);
    const searchInputRef = useRef<HTMLInputElement>(null);
    const focusSearchInput = useCallback(() => {
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
    }, []);
    const [pageDraft, setPageInput] = useState<string | null>(null);
    const [workspaceOverride, setWorkspaceOverride] = useState<AppWorkspace | null>('home');
    const [workspaceReturnTarget, setWorkspaceReturnTarget] = useState<'home' | 'reader' | 'manuscript' | null>(
        null,
    );
    const [homeSidebarPage, setHomeSidebarPage] = useState<HomeSidebarPage>('home');
    const [settingsInitialSection, setSettingsInitialSection] =
        useState<SettingsSection>('shortcuts');
    const [settingsOpen, setSettingsOpen] = useState(false);
    const [settingsNavigationRequest, setSettingsNavigationRequest] = useState(0);
    const [readerPreferences, setReaderPreferences] = useState(startupPreferences?.preferences ?? defaultReaderPreferences);
    const [preferencesLoaded, setPreferencesLoaded] = useState(Boolean(startupPreferences));
    const [preferencesLoadSucceeded, setPreferencesLoadSucceeded] = useState(Boolean(startupPreferences && !startupPreferences.error));
    const [settingsSaving, setSettingsSaving] = useState(false);
    const [recentDocuments, setRecentDocuments] = useState<PersistedDocument[]>([]);
    const [favoriteDocuments, setFavoriteDocuments] = useState<FavoriteDocument[]>([]);
    const [sessionRestoreCount, setSessionRestoreCount] = useState(0);
    const [cacheStats, setCacheStats] = useState(defaultCacheStats);
    const [globalSearchOpen, setGlobalSearchOpen] = useState(false);
    const [globalSearchQuery, setGlobalSearchQuery] = useState('');
    const [bookmarkDashboard, setBookmarkDashboard] = useState<BookmarkDashboard | null>(null);
    const [bookmarkDashboardLoading, setBookmarkDashboardLoading] = useState(false);
    const [bookmarkDashboardError, setBookmarkDashboardError] = useState<string | null>(null);
    const [annotationsLoading, setAnnotationsLoading] = useState(false);
    const [globalSearchAnnotations, setGlobalSearchAnnotations] = useState<
        PersistedAnnotationRecord[]
    >([]);
    const [globalSearchAnnotationError, setGlobalSearchAnnotationError] = useState<string | null>(
        null,
    );
    const displayRecentDocuments = useMemo(() => research ? [
            ...libraryView.papers.filter((paper) => !paper.recentHidden).map(paperToPersistedDocument),
            ...recentDocuments.filter((document) => !document.documentKey.startsWith('paper:')),
        ].sort((a, b) => (b.lastOpenedAt ?? '').localeCompare(a.lastOpenedAt ?? '')) : recentDocuments,
        [libraryView.papers, recentDocuments, research]);
    const displayFavoriteDocuments = useMemo(() => research ? [
        ...libraryView.papers.filter((paper) => paper.favorite).map(paperToPersistedDocument),
        ...favoriteDocuments.filter((document) => !document.documentKey.startsWith('paper:')),
    ] : favoriteDocuments, [favoriteDocuments, libraryView.papers, research]);
    const displayAnnotations = useMemo(() => research ? [
        ...libraryView.papers.flatMap((paper) => paper.annotations.map((annotation) => ({
            ...annotation,
            documentDisplayName: paper.fileName, documentPath: null, documentMissing: false,
        }))),
        ...globalSearchAnnotations.filter((annotation) => !annotation.documentKey.startsWith('paper:')),
    ] : globalSearchAnnotations, [globalSearchAnnotations, libraryView.papers, research]);
    const displayBookmarkDashboard = useMemo(() => {
        if (!research) return bookmarkDashboard;
        const groups = [
            ...(bookmarkDashboard?.groups ?? []).filter((group) => !group.document.documentKey.startsWith('paper:')),
            ...libraryView.papers.filter((paper) => paper.bookmarks.length).map((paper) => ({
                document: paperToPersistedDocument(paper),
                bookmarkCount: paper.bookmarks.length,
                bookmarks: paper.bookmarks,
            })),
        ];
        return {groups, totalBookmarks: groups.reduce((total, group) => total + group.bookmarkCount, 0)};
    }, [bookmarkDashboard, libraryView.papers, research]);
    const noteExportSources = useMemo(() => {
        const sources = new Map<string, NotesExportSource>();
        for (const paper of libraryView.papers) {
            const documentKey = `paper:${paper.id}`;
            sources.set(documentKey, {
                documentKey,
                displayName: paper.metadata.title || paper.fileName,
                detail: paper.metadata.title ? paper.fileName : null
            });
        }
        for (const annotation of displayAnnotations) {
            if (!sources.has(annotation.documentKey)) sources.set(annotation.documentKey, {
                documentKey: annotation.documentKey,
                displayName: annotation.documentDisplayName || annotation.documentPath || annotation.documentKey,
                detail: annotation.documentPath,
            });
        }
        for (const {document} of displayBookmarkDashboard?.groups ?? []) {
            if (!sources.has(document.documentKey)) sources.set(document.documentKey, {
                documentKey: document.documentKey,
                displayName: document.displayName || document.path || document.documentKey,
                detail: document.path,
            });
        }
        return [...sources.values()];
    }, [displayAnnotations, displayBookmarkDashboard, libraryView.papers]);
    const globalSearchBookmarks = useMemo(() => flattenBookmarkDashboard(displayBookmarkDashboard), [displayBookmarkDashboard]);
    const [pendingGlobalSearchJump, setPendingGlobalSearchJump] = useState<{
        documentKey: string;
        page: number;
    } | null>(null);
    const [availableTags, setAvailableTags] = useState<Tag[]>([]);
    const [annotationTarget, setAnnotationTarget] = useState<AnnotationTarget | null>(null);
    const annotationRequest = useRef(0);
    const tagsMutatedRef = useRef(false);
    const hadReaderSessionsRef = useRef(false);
    const bookmarkDashboardRequestRef = useRef(0);
    const annotationRefreshRequestRef = useRef(0);
    const blobUrlCache = useMemo(() => new BlobUrlCache(), []);
    const pdfByteCache = useMemo(() => new PdfByteCache(), []);
    const documentPersistence = useMemo(() => new Map<string, ReturnType<typeof createDebouncedFlush<PersistedDocument>>>(), [persistence]);
    const defaultViewerController = useMemo(() => new ViewerController(), []);
    const activeViewerController = viewerController ?? defaultViewerController;
    const bridgeViewerController =
        activeViewerController instanceof ViewerController
            ? activeViewerController
            : defaultViewerController;

    const visibleLibraryIds = libraryView.papers.map((paper) => paper.id).join(',');
    const displayDocuments = useMemo(() => {
        if (!research) return documents;
        const sessions = documents.sessions.filter((session) => session.source.kind !== 'library'
            || research.library.getPaper(session.source.paperId) !== undefined);
        return {
            ...documents,
            sessions,
            activeSessionId: sessions.some((session) => session.id === documents.activeSessionId) ? documents.activeSessionId : null
        };
    }, [documents, research, visibleLibraryIds]);
    const activeSession = displayDocuments.sessions.find((session) => session.id === displayDocuments.activeSessionId) ?? null;
    const activeDocumentKey = activeSession?.documentKey;
    const sidebarOpen = activeDocumentKey ? sidebarOpenByDocument[activeDocumentKey] ?? defaultSidebarOpen : defaultSidebarOpen;
    const setSidebarOpen = useCallback((update: SetStateAction<boolean>) => {
        if (!activeDocumentKey) {
            setDefaultSidebarOpen(update);
            return;
        }
        setSidebarOpenByDocument((current) => ({
            ...current,
            [activeDocumentKey]: typeof update === 'function'
                ? update(current[activeDocumentKey] ?? defaultSidebarOpen) : update,
        }));
    }, [activeDocumentKey, defaultSidebarOpen]);
    const activeWorkspace: AppWorkspace =
        workspaceOverride ?? (activeSession ? 'reader' : 'home');
    const pageInput = pageDraft ?? String(activeSession?.page ?? '');
    useLayoutEffect(() => {
        setPageInput(null);
    }, [activeSession?.id, activeSession?.page, activeWorkspace]);

    const books = useBookTabs(activeWorkspace, () => {
        setWorkspaceOverride('manuscript');
        setWorkspaceReturnTarget(null);
    }, () => {
        setWorkspaceOverride('home');
        setHomeSidebarPage('manuscripts');
    });
    useReadingTime({
        library: research?.library, session: activeSession, active: activeWorkspace === 'reader',
        ready: Boolean(viewerSource && viewerSource.sessionId === activeSession?.id
            && viewerReadyIdentity === `${viewerSource.sessionId}:${viewerSource.url}`), onError: setAppError
    });

    const {
        annotationsByDocument,
        bookmarksByDocument,
        addBookmarkForActivePage,
        addPageNote: createPageNote,
        beginNote,
        deleteBookmarkForDocument,
        deleteAnnotationForDocument,
        importAnnotationsForDocument,
        loadDocumentDecorations,
        forgetDocumentDecorations,
        saveAnnotationForActiveDocument,
        toggleAnnotationTagForDocument,
        updateAnnotationForDocument,
        updateBookmarkForDocument,
    } = useReaderDecorations({activeSession, persistence});

    // Closing a tab and restoring a different session both retire local drafts.
    const openKeys = useRef(new Set<string>());
    useLayoutEffect(() => {
        const next = new Set(displayDocuments.sessions.map(session => session.documentKey));
        const removed = [...openKeys.current].filter(key => !next.has(key));
        openKeys.current = next;
        if (removed.length) {
            forgetDocumentDecorations(removed);
            setAnnotationTarget(current => current && removed.includes(current.documentKey) ? null : current);
        }
    }, [displayDocuments.sessions, forgetDocumentDecorations]);

    // Single release entrance for viewer-held resources. Closing a tab revokes
    // its own blob URL; this covers teardown paths that never go through a close,
    // such as a failed restore replacing the whole session set.
    useEffect(
        () => () => {
            blobUrlCache.clear();
            pdfByteCache.clear();
        },
        [blobUrlCache, pdfByteCache],
    );

    const mergeRestoredRecentDocuments = useCallback(
        (update: SetStateAction<PersistedDocument[]>) => {
            if (typeof update === 'function') {
                setRecentDocuments(update);
                return;
            }

            setRecentDocuments((current) => mergeRecentDocuments(current, update));
        },
        [],
    );

    const {restoreSession} = useSessionRestore({
        bridge,
        blobUrlCache,
        loadDocumentDecorations,
        pdfByteCache,
        persistence,
        library: research?.library,
        preferences: readerPreferences,
        preferencesLoaded,
        setDocuments,
        setRecentDocuments: mergeRestoredRecentDocuments,
        setSidebarOpen: setDefaultSidebarOpen,
        setViewerSource,
    });

    useEffect(() => {
        if (!research) return;
        void research.library.initialize().catch((error) => setAppError(errorMessage(error)));
        return research.library.onLocked((ids) => {
            const keys = new Set(ids.map((id) => `paper:${id}`));
            sessionPersistence.cancel();
            for (const key of keys) {
                documentPersistence.get(key)?.cancel();
                documentPersistence.delete(key);
                pdfByteCache.delete(key);
            }
            forgetDocumentDecorations([...keys]);
            setDocuments((current) => {
                let next = current;
                for (const session of current.sessions) {
                    if (keys.has(session.documentKey)) {
                        blobUrlCache.revokeForSession(session.id);
                        next = closeDocumentSession(next, session.id);
                    }
                }
                const active = next.sessions.find((session) => session.id === next.activeSessionId);
                const url = active ? blobUrlCache.getForSession(active.id) : null;
                setViewerSource(active && url ? {
                    sessionId: active.id,
                    url,
                    restore: {page: active.page, zoom: active.zoom}
                } : null);
                return next;
            });
            setRecentDocuments((items) => items.filter((item) => !keys.has(item.documentKey)));
            setFavoriteDocuments((items) => items.filter((item) => !keys.has(item.documentKey)));
            annotationRefreshRequestRef.current++;
            bookmarkDashboardRequestRef.current++;
            setAnnotationsLoading(false);
            setBookmarkDashboardLoading(false);
            setGlobalSearchAnnotations((items) => items.filter((item) => !keys.has(item.documentKey)));
            setBookmarkDashboard((current) => current ? {
                groups: current.groups.filter((group) => !keys.has(group.document.documentKey)),
                totalBookmarks: current.groups.filter((group) => !keys.has(group.document.documentKey)).reduce((sum, group) => sum + group.bookmarkCount, 0),
            } : null);
            setSearchState(emptySearchState);
            setSearchText('');
            setSearchComposing(false);
            setGlobalSearchQuery('');
            setGlobalSearchOpen(false);
            setAnnotationTarget(null);
            setDocumentInfo(null);
        });
    }, [blobUrlCache, documentPersistence, forgetDocumentDecorations, pdfByteCache, research, sessionPersistence]);


    useLayoutEffect(() => {
        if (!preferencesLoaded) return;
        const root = document.documentElement;
        const previousTheme = root.getAttribute('data-theme');
        let cancelled = false;
        root.setAttribute('data-theme', readerPreferences.theme);
        const backgroundColor = getComputedStyle(root).getPropertyValue('--sr-bg').trim();
        const nativeTheme = readerPreferences.theme === 'dark' ? 'dark' : 'light';
        const appearance = backgroundColor && bridge.setWindowBackgroundColor
            ? bridge.setWindowBackgroundColor(backgroundColor, nativeTheme) : Promise.resolve();
        void appearance.catch((error) => {
            if (!cancelled) setAppError(`窗口外观同步失败：${errorMessage(error)}`);
        }).then(async () => {
            if (!cancelled && !windowShownRef.current && bridge.showWindow) {
                await bridge.showWindow();
                windowShownRef.current = true;
            }
        }).catch((error) => {
            if (!cancelled) setAppError(`窗口显示失败：${errorMessage(error)}`);
        });
        return () => {
            cancelled = true;
            if (previousTheme === null) root.removeAttribute('data-theme');
            else root.setAttribute('data-theme', previousTheme);
        };
    }, [bridge, readerPreferences.theme, preferencesLoaded]);

    useEffect(() => {
        let cancelled = false;
        if (!startupPreferences) {
            setPreferencesLoadSucceeded(false);
            persistence
                .loadPreferences()
                .then((preferences) => {
                    if (!cancelled) {
                        setReaderPreferences(mergeReaderPreferences(preferences));
                        setPreferencesLoadSucceeded(true);
                        setThemeError(null);
                    }
                })
                .catch((error) => {
                    if (!cancelled) setThemeError(`设置加载失败，暂时无法切换主题：${errorMessage(error)}`);
                })
                .finally(() => {
                    if (!cancelled) {
                        setPreferencesLoaded(true);
                    }
                });
        }

        persistence
            .listFavoriteDocuments()
            .then((favorites) => {
                if (!cancelled) {
                    setFavoriteDocuments(favorites);
                }
            })
            .catch(() => undefined);

        persistence
            .listTags()
            .then((tags) => {
                if (!cancelled && !tagsMutatedRef.current) {
                    setAvailableTags(tags);
                }
            })
            .catch(() => undefined);

        persistence
            .loadCacheStats()
            .then((stats) => {
                if (!cancelled) {
                    setCacheStats(stats);
                }
            })
            .catch(() => {
                if (!cancelled) {
                    setCacheStats(defaultCacheStats);
                }
            });

        persistence
            .loadReaderSession()
            .then((session) => {
                if (!cancelled) {
                    setSessionRestoreCount(session ? countRestorablePersistedTabs(session.tabs) : 0);
                }
            })
            .catch(() => {
                if (!cancelled) {
                    setSessionRestoreCount(0);
                }
            });

        return () => {
            cancelled = true;
        };
    }, [persistence, startupPreferences]);

    useLayoutEffect(() => {
        annotationRequest.current++;
        // A previous location request must not override a later reading position
        // when the viewer is remounted after visiting another workspace or tab.
        if (activeWorkspace !== 'reader') setAnnotationTarget(null);
        else setAnnotationTarget(current => current?.documentKey === activeDocumentKey ? current : null);
    }, [activeSession?.id, activeDocumentKey, activeWorkspace]);

    useEffect(() => {
        const hasSessions = displayDocuments.sessions.length > 0;

        if (!hasSessions && !hadReaderSessionsRef.current) {
            return;
        }

        if (hasSessions) {
            hadReaderSessionsRef.current = true;
        }

        const persistedTabs = mapSessionsToPersistedTabs(displayDocuments.sessions);
        setSessionRestoreCount(persistedTabs.length);

        sessionPersistence.schedule({
            activeDocumentKey: activeSession?.documentKey ?? null,
            sidebarOpen,
            tabs: persistedTabs,
        });
    }, [displayDocuments, activeSession, sidebarOpen, sessionPersistence]);

    useEffect(() => {
        const flushBeforeUnload = () => {
            void sessionPersistence.flushNow();
            for (const writer of documentPersistence.values()) void writer.flushNow();
        };

        window.addEventListener('beforeunload', flushBeforeUnload);
        return () => {
            window.removeEventListener('beforeunload', flushBeforeUnload);
            sessionPersistence.cancel();
            for (const writer of documentPersistence.values()) writer.cancel();
        };
    }, [documentPersistence, sessionPersistence]);

    const syncRecentDocumentImmediately = useCallback(
        (document: PersistedDocument) => {
            setRecentDocuments((current) => upsertRecentDocument(current, document));
            void Promise.resolve(persistence.saveDocument(document)).catch((error) => setAppError(errorMessage(error)));
        },
        [persistence],
    );

    const syncRecentDocumentProgress = useCallback(
        (document: PersistedDocument) => {
            setRecentDocuments((current) => upsertRecentDocument(current, document));
            let writer = documentPersistence.get(document.documentKey);
            if (!writer) {
                writer = createDebouncedFlush((record: PersistedDocument) => Promise.resolve(persistence.saveDocument(record))
                    .catch((error) => setAppError(errorMessage(error))), 250);
                documentPersistence.set(document.documentKey, writer);
            }
            writer.schedule(document);
        },
        [documentPersistence, persistence],
    );

    const handleDocumentOpened = useCallback(
        (document: PersistedDocument) => {
            syncRecentDocumentImmediately(document);
        },
        [syncRecentDocumentImmediately],
    );

    const handleDocumentSessionActivated = useCallback((_documentKey: string) => {
        setWorkspaceOverride(null);
        setWorkspaceReturnTarget(null);
    }, []);

    const {
        handleBrowserFileChange,
        handleDrop,
        openPdf,
        openDesktopPath,
        openLibraryPaper,
        reopenDesktopSession,
        reopenRecentDocument: readRecentDocument,
    } = useDocumentOpening({
        blobUrlCache,
        bridge,
        documents,
        loadDocumentDecorations,
        onDocumentOpened: handleDocumentOpened,
        onDocumentSessionActivated: handleDocumentSessionActivated,
        pdfByteCache,
        persistence,
        library: research?.library,
        onError: setAppError,
        setDocuments,
        setRecentDocuments,
        setViewerSource,
    });

    const importPdfs = useCallback(async (folderId?: string, chooseDirectory = false, droppedFiles?: Array<string | File>) => {
        if (!research || importingRef.current) return [];
        const importedIds: string[] = [];
        importingRef.current = true;
        setImporting(true);
        setImportProgress(droppedFiles ? '正在准备导入 PDF…' : '请选择要导入的 PDF…');
        try {
            const paths = droppedFiles ?? (chooseDirectory ? await bridge.selectNativePdfFolder?.() : await bridge.selectNativePdfPaths?.());
            let imported = 0;
            const failures: string[] = [];
            if (paths) {
                for (let index = 0; index < paths.length; index += 1) {
                    setImportProgress(`正在导入并建立索引 ${index + 1} / ${paths.length}`);
                    try {
                        const source = paths[index];
                        const opened = typeof source === 'string' ? await bridge.readDesktopPdf(source)
                            : {bytes: new Uint8Array(await source.arrayBuffer()), source: {name: source.name}};
                        const paper = await research.library.importPdf(opened.bytes, opened.source.name, {
                            folderId, ...('path' in opened.source ? {sourcePath: opened.source.path} : {}),
                        });
                        importedIds.push(paper.id);
                        imported += 1;
                    } catch (error) {
                        failures.push(errorMessage(error));
                    }
                }
            } else {
                const opened = await bridge.openNativePdf();
                if (opened) {
                    const paper = await research.library.importPdf(opened.bytes, opened.source.name, {
                        folderId,
                        sourcePath: opened.source.path
                    });
                    importedIds.push(paper.id);
                    imported = 1;
                }
            }
            setImportProgress(imported ? `已导入 ${imported} 份 PDF，相同内容会自动合并。${failures.length ? ` ${failures.length} 份失败。` : ''}`
                : droppedFiles?.length === 0 ? '拖入的文件夹中没有 PDF。'
                    : chooseDirectory && paths?.length === 0 ? '所选文件夹没有 PDF，或已取消选择。' : '未导入文件。');
            if (failures.length) setAppError(`部分文件导入失败：${[...new Set(failures)].join('；')}`);
            if (imported && homeSidebarPage === 'home') setHomeSidebarPage('myDocuments');
        } catch (error) {
            setAppError(errorMessage(error));
            setImportProgress('导入失败，可重新选择文件。');
        } finally {
            importingRef.current = false;
            setImporting(false);
        }
        return [...new Set(importedIds)];
    }, [bridge, homeSidebarPage, research]);

    const handleHomeDrop = useCallback(async (event: React.DragEvent<HTMLElement>) => {
        event.preventDefault();
        event.stopPropagation();
        if (importingRef.current || homeDropPendingRef.current) return;
        homeDropPendingRef.current = true;
        try {
            if (!hasDroppedDirectory(event.dataTransfer)) {
                await handleDrop(event);
                return;
            }
            if (!research) throw new Error('文件夹批量导入仅在桌面客户端可用。');
            const {files} = await readDroppedPdfs(event.dataTransfer);
            if (!files.length) throw new Error('拖入的文件夹中没有 PDF。');
            await importPdfs(undefined, false, files);
        } catch (error) {
            setAppError(errorMessage(error));
        } finally {
            homeDropPendingRef.current = false;
        }
    }, [handleDrop, importPdfs, research]);

    const handleHomePathDrop = useCallback(async (paths: string[]) => {
        if (importingRef.current || homeDropPendingRef.current) return;
        homeDropPendingRef.current = true;
        try {
            if (!bridge.resolveDroppedPdfPaths) throw new Error('当前环境无法读取拖入的文件或文件夹。');
            const resolved = await bridge.resolveDroppedPdfPaths(paths);
            if (!resolved.pdfPaths.length) throw new Error(resolved.hasDirectories ? '拖入的文件夹中没有 PDF。' : '仅支持 PDF 文件或文件夹');
            if (resolved.hasDirectories) {
                if (!research) throw new Error('文件夹批量导入仅在桌面客户端可用。');
                await importPdfs(undefined, false, resolved.pdfPaths);
            } else {
                for (const path of resolved.pdfPaths) {
                    try {
                        await openDesktopPath(path);
                    } catch (error) {
                        setAppError(errorMessage(error));
                    }
                }
            }
        } catch (error) {
            setAppError(errorMessage(error));
        } finally {
            homeDropPendingRef.current = false;
        }
    }, [bridge, importPdfs, openDesktopPath, research]);

    const openResearchPaper = useCallback(async (id: string, page?: number) => {
        try {
            const access = research?.library.captureAccess();
            if (access === undefined || !research?.library.canAccess(id, access)) throw new Error('请先解锁文献所在的文件夹。');
            const existing = documents.sessions.find((session) => session.documentKey === `paper:${id}`);
            const url = existing ? blobUrlCache.getForSession(existing.id) : null;
            if (existing && url) {
                setDocuments((current) => {
                    if (!research.library.canAccess(id, access) || !current.sessions.some((session) => session.id === existing.id)) return current;
                    const next = page === undefined ? current : recordHardNavigation(current, existing.id, page);
                    const session = next.sessions.find((candidate) => candidate.id === existing.id)!;
                    setViewerSource({sessionId: session.id, url, restore: {page: session.page, zoom: session.zoom}});
                    return {...next, activeSessionId: existing.id};
                });
                if (activeWorkspace === 'reader' && activeSession?.id === existing.id && page !== undefined) activeViewerController.jumpToPage(page);
                setWorkspaceOverride(null);
                setWorkspaceReturnTarget(null);
            } else {
                await openLibraryPaper(id, page);
            }
        } catch (error) {
            setAppError(errorMessage(error));
        }
    }, [activeSession?.id, activeViewerController, activeWorkspace, blobUrlCache, documents.sessions, openLibraryPaper, research]);

    useEffect(() => {
        const showUnhandled = (event: PromiseRejectionEvent) => {
            event.preventDefault();
            setAppError(errorMessage(event.reason));
        };
        window.addEventListener('unhandledrejection', showUnhandled);
        return () => window.removeEventListener('unhandledrejection', showUnhandled);
    }, []);

    const {
        closeReaderSession,
        handleViewerWheel,
        jumpToActiveDocumentPage,
        jumpToPage,
        selectNextReaderSession,
        selectPreviousReaderSession,
        selectReaderSession,
        stepHistoryBack,
        stepHistoryForward,
    } = useReaderNavigation({
        activeSession,
        activeViewerController,
        blobUrlCache,
        setDocuments,
        setViewerSource,
    });

    const refreshBookmarkDashboard = useCallback(async () => {
        bookmarkDashboardRequestRef.current += 1;
        const requestId = bookmarkDashboardRequestRef.current;
        setBookmarkDashboardLoading(true);
        setBookmarkDashboardError(null);

        try {
            const dashboard = await persistence.loadBookmarkDashboard();
            if (requestId === bookmarkDashboardRequestRef.current) {
                setBookmarkDashboard(dashboard);
                setBookmarkDashboardError(null);
            }
        } catch {
            if (requestId === bookmarkDashboardRequestRef.current) {
                setBookmarkDashboardError(bookmarkProviderErrorMessage);
            }
        } finally {
            if (requestId === bookmarkDashboardRequestRef.current) {
                setBookmarkDashboardLoading(false);
            }
        }
    }, [persistence]);

    const refreshGlobalSearchAnnotations = useCallback(() => {
        annotationRefreshRequestRef.current += 1;
        const requestId = annotationRefreshRequestRef.current;
        setAnnotationsLoading(true);
        setGlobalSearchAnnotationError(null);

        void persistence
            .listAllAnnotations()
            .then((annotations) => {
                if (requestId === annotationRefreshRequestRef.current) {
                    setGlobalSearchAnnotations(annotations);
                    setGlobalSearchAnnotationError(null);
                }
            })
            .catch(() => {
                if (requestId === annotationRefreshRequestRef.current) {
                    setGlobalSearchAnnotations([]);
                    setGlobalSearchAnnotationError(annotationProviderErrorMessage);
                }
            })
            .finally(() => {
                if (requestId === annotationRefreshRequestRef.current) setAnnotationsLoading(false);
            });
    }, [persistence]);

    const refreshGlobalSearchCollections = useCallback(() => {
        void refreshBookmarkDashboard();
        refreshGlobalSearchAnnotations();
    }, [refreshBookmarkDashboard, refreshGlobalSearchAnnotations]);

    const updateManagedBookmark = useCallback(
        async (bookmark: BookmarkManagementRecord, updates: BookmarkUpdateInput) => {
            const saved = await updateBookmarkForDocument(
                bookmark.documentKey,
                bookmark,
                updates,
            );
            if (!saved || saved.id === null) {
                throw new Error('bookmark is not persisted');
            }
            await refreshBookmarkDashboard();
        },
        [refreshBookmarkDashboard, updateBookmarkForDocument],
    );

    const deleteManagedBookmarks = useCallback(
        async (
            bookmarks: BookmarkManagementRecord[],
        ): Promise<BookmarkDeleteResult> => {
            const succeededIds: number[] = [];
            const failedIds: number[] = [];

            for (const bookmark of bookmarks) {
                if (bookmark.id === null) {
                    continue;
                }
                try {
                    await deleteBookmarkForDocument(bookmark.documentKey, bookmark.id);
                    succeededIds.push(bookmark.id);
                } catch {
                    failedIds.push(bookmark.id);
                }
            }

            await refreshBookmarkDashboard();
            return {succeededIds, failedIds};
        },
        [deleteBookmarkForDocument, refreshBookmarkDashboard],
    );

    const handleRenameBookmark = useCallback(
        async (bookmark: Bookmark, title: string) => {
            const saved = await updateBookmarkForDocument(bookmark.documentKey, bookmark, {
                title,
                note: bookmark.note,
            });
            if (saved?.id != null) {
                await refreshBookmarkDashboard();
            }
        },
        [refreshBookmarkDashboard, updateBookmarkForDocument],
    );

    const handleDeleteBookmark = useCallback(
        async (bookmark: Bookmark) => {
            if (bookmark.id === null) {
                return;
            }
            await deleteBookmarkForDocument(bookmark.documentKey, bookmark.id);
            await refreshBookmarkDashboard();
        },
        [deleteBookmarkForDocument, refreshBookmarkDashboard],
    );

    const refreshRecentDocuments = useCallback(() => {
        void persistence
            .listRecentDocuments()
            .then(setRecentDocuments)
            .catch(() => undefined);
    }, [persistence]);

    const openGlobalSearch = useCallback(() => {
        setGlobalSearchOpen(true);
        refreshGlobalSearchCollections();
    }, [refreshGlobalSearchCollections]);

    const recordToolReturnTarget = useCallback(() => {
        if (activeWorkspace === 'home' || activeWorkspace === 'reader' || activeWorkspace === 'manuscript') {
            setWorkspaceReturnTarget(activeWorkspace);
        }
    }, [activeWorkspace]);

    const openSettingsWorkspace = useCallback((initialSection?: SettingsSection) => {
        recordToolReturnTarget();
        if (initialSection) {
            setSettingsInitialSection(initialSection);
            setSettingsNavigationRequest((request) => request + 1);
        }
        setSettingsOpen(true);
        setWorkspaceOverride('settings');
    }, [recordToolReturnTarget]);

    const openHomeWorkspace = useCallback(() => {
        setWorkspaceOverride('home');
        setHomeSidebarPage('home');
        setWorkspaceReturnTarget(null);
    }, []);

    const handleCloseReaderSession = useCallback((sessionId: string) => {
        if (!documents.sessions.some((session) => session.id === sessionId)) return;

        closeReaderSession(sessionId);
        if (activeWorkspace === 'home' || activeWorkspace === 'reader') openHomeWorkspace();
    }, [activeWorkspace, closeReaderSession, documents.sessions, openHomeWorkspace]);

    const closeToolWorkspace = useCallback(() => {
        setWorkspaceOverride(workspaceReturnTarget === 'manuscript' && books.current
            ? 'manuscript' : workspaceReturnTarget === 'home' ? 'home' : null);
        setWorkspaceReturnTarget(null);
    }, [books.current, workspaceReturnTarget]);

    const closeSettingsWorkspace = useCallback(() => {
        setSettingsOpen(false);
        if (activeWorkspace === 'settings') closeToolWorkspace();
    }, [activeWorkspace, closeToolWorkspace]);

    const closeActiveTab = useCallback(() => {
        if (activeWorkspace === 'settings') closeSettingsWorkspace();
        else if (activeWorkspace === 'manuscript' && books.current) void books.close(books.current);
        else if (activeSession) handleCloseReaderSession(activeSession.id);
    }, [activeSession, activeWorkspace, books.current, books.close, closeSettingsWorkspace, handleCloseReaderSession]);

    const openShortcutWorkspace = useCallback(
        (workspace: Extract<AppWorkspace, 'import' | 'compare' | 'annotations' | 'bookmarks'>) => {
            if (workspace === 'annotations') {
                refreshGlobalSearchAnnotations();
            }
            if (workspace === 'bookmarks') {
                void refreshBookmarkDashboard();
            }
            recordToolReturnTarget();
            setWorkspaceOverride(workspace);
        },
        [recordToolReturnTarget, refreshBookmarkDashboard, refreshGlobalSearchAnnotations],
    );
    const openHomeSidebarPage = useCallback((page: HomeSidebarPage) => {
        if (page === 'notes') refreshGlobalSearchCollections();
        setWorkspaceOverride('home');
        setHomeSidebarPage(page);
    }, [refreshGlobalSearchCollections]);

    const openReaderSession = useCallback(
        (sessionId: string) => {
            if (!documents.sessions.some((session) => session.id === sessionId)) {
                return;
            }

            selectReaderSession(sessionId);
            setWorkspaceOverride(null);
            setWorkspaceReturnTarget(null);
        },
        [documents.sessions, selectReaderSession],
    );
    const reopenRecentDocument = useCallback(async (document: PersistedDocument) => {
        const live = displayDocuments.sessions.find((session) => session.documentKey === document.documentKey);
        if (live && live.status !== 'error' && blobUrlCache.getForSession(live.id)) {
            if (live.source.kind === 'library' && !research?.library.getPaper(live.source.paperId)) return false;
            openReaderSession(live.id);
            return true;
        }
        return readRecentDocument(document);
    }, [blobUrlCache, displayDocuments.sessions, openReaderSession, readRecentDocument, research]);

    const openPdfAndIgnoreResult = useCallback(() => {
        void openPdf().catch(() => undefined);
    }, [openPdf]);

    const selectAdjacentTab = useCallback((direction: number) => {
        if (books.tabs.length) {
            const tabs = [
                ...displayDocuments.sessions.map(session => ({
                    active: activeWorkspace === 'reader' && session.id === activeSession?.id,
                    select: () => openReaderSession(session.id),
                })),
                ...books.tabs.map(book => ({
                    active: activeWorkspace === 'manuscript' && book === books.current,
                    select: () => books.select(book),
                })),
                ...(settingsOpen ? [{active: activeWorkspace === 'settings', select: () => openSettingsWorkspace()}] : []),
            ];
            const current = tabs.findIndex(tab => tab.active);
            const index = current < 0 && direction < 0 ? tabs.length - 1 : (current + direction + tabs.length) % tabs.length;
            tabs[index].select();
            return;
        }
        if (!settingsOpen) {
            if (direction > 0) selectNextReaderSession();
            else selectPreviousReaderSession();
            return;
        }
        const sessions = displayDocuments.sessions;
        const currentIndex = activeWorkspace === 'settings' ? sessions.length
            : Math.max(0, sessions.findIndex((session) => session.id === activeSession?.id));
        const nextIndex = (currentIndex + direction + sessions.length + 1) % (sessions.length + 1);
        if (nextIndex === sessions.length) openSettingsWorkspace();
        else openReaderSession(sessions[nextIndex].id);
    }, [activeSession?.id, activeWorkspace, books.tabs, books.current, books.select, displayDocuments.sessions, openReaderSession, openSettingsWorkspace,
        selectNextReaderSession, selectPreviousReaderSession, settingsOpen]);

    const selectAnnotation = useCallback((documentKey: string, id: AnnotationKey | null, locate: boolean) => {
        annotationRequest.current++;
        setAnnotationTarget(id === null ? null : {documentKey, id, locate});
        if (id !== null) setSidebarOpenByDocument(current => current[documentKey] ? current : {...current, [documentKey]: true});
    }, []);

    const openViewerNote = useStableCallback((id: AnnotationKey) => {
        if (activeDocumentKey) selectAnnotation(activeDocumentKey, id, false);
    });

    const showAnnotation = useStableCallback(async (operation: Promise<ReaderAnnotation | undefined>) => {
        const request = ++annotationRequest.current;
        try {
            const saved = await operation;
            if (request !== annotationRequest.current || !saved || saved.documentKey !== activeDocumentKey) return;
            if (saved.type === 'note' || saved.id === null) selectAnnotation(saved.documentKey, annotationKey(saved), false);
            else if (sidebarOpen) setAnnotationTarget({
                documentKey: saved.documentKey, id: annotationKey(saved), locate: false, focusEditor: false,
            });
        } catch (error) {
            if (request === annotationRequest.current) setAppError(errorMessage(error));
        }
    });
    const addPageNote = useStableCallback(() => showAnnotation(createPageNote()));

    const {commandRegistry} = useReaderCommands({
        activeSession,
        activeViewerController,
        addBookmarkForActivePage,
        addPageNote,
        closeActiveTab,
        focusSearchInput,
        openGlobalSearch,
        openPdf: openPdfAndIgnoreResult,
        selectNextSession: () => selectAdjacentTab(1),
        selectPreviousSession: () => selectAdjacentTab(-1),
        setPreferencesOpen: (open) => {
            if (open) {
                openSettingsWorkspace();
            } else {
                closeSettingsWorkspace();
            }
        },
        setSidebarOpen,
        shortcutsEnabled: !globalSearchOpen,
        writing: activeWorkspace === 'manuscript',
        stepHistoryBack,
        stepHistoryForward,
        shortcuts: readerPreferences.shortcuts,
    });

    // Falling back to a fresh `[]` gave these a new identity on every render,
    // which defeated memoisation all the way down into the viewer.
    const managedActivePaper = activeSession?.source.kind === 'library'
        ? libraryView.papers.find((paper) => `paper:${paper.id}` === activeSession.documentKey) : undefined;
    const activeBookmarks = managedActivePaper?.bookmarks ?? (activeSession
        ? (bookmarksByDocument[activeSession.documentKey] ?? emptyBookmarks)
        : emptyBookmarks);
    const localAnnotations = activeDocumentKey ? annotationsByDocument[activeDocumentKey] ?? emptyAnnotations : emptyAnnotations;
    const activeAnnotations = useMemo(() => {
        if (!managedActivePaper) return localAnnotations;
        const saved = managedActivePaper.annotations;
        // The library can publish a committed record before its save promise settles.
        const drafts = localAnnotations.filter(item => item.id === null && !saved.some(note => note.createdAt === item.createdAt));
        return drafts.length ? [...saved, ...drafts] : saved;
    }, [localAnnotations, managedActivePaper?.annotations]);
    const favoriteDocumentKeys = useMemo(
        () => new Set(displayFavoriteDocuments.map((document) => document.documentKey)),
        [displayFavoriteDocuments],
    );
    const activeSessionIsFavorite = activeSession
        ? favoriteDocumentKeys.has(activeSession.documentKey)
        : false;
    const selectedAnnotation = annotationTarget?.documentKey === activeDocumentKey ? annotationTarget : null;

    const handleToggleFavorite = useCallback(
        async (documentKey: string, favorite: boolean) => {
            try {
                const session = documents.sessions.find(
                    (candidate) => candidate.documentKey === documentKey,
                );
                const recent = recentDocuments.find((document) => document.documentKey === documentKey);

                if (favorite && session?.source.kind === 'browser-file') {
                    await persistence.saveDocument(mapSessionToPersistedDocument(session));
                }

                await persistence.setDocumentFavorite(documentKey, favorite);

                setFavoriteDocuments((current) => {
                    if (!favorite) {
                        return current.filter((document) => document.documentKey !== documentKey);
                    }

                    const nextFavorite: FavoriteDocument = session
                        ? {
                            documentKey: session.documentKey,
                            displayName: session.title,
                            path: session.source.kind === 'desktop-path' ? session.source.path : null,
                            lastPage: session.page,
                            progress: session.progress,
                            pageCount: null,
                            missing: false,
                            lastOpenedAt: null,
                            tagIds: [],
                        }
                        : {
                            documentKey,
                            displayName: recent?.displayName ?? documentKey,
                            path: recent?.path ?? null,
                            lastPage: recent?.lastPage ?? 1,
                            progress: recent?.progress ?? 0,
                            pageCount: recent?.pageCount ?? null,
                            missing: recent?.missing ?? false,
                            lastOpenedAt: null,
                            tagIds: [],
                        };

                    return [
                        ...current.filter((document) => document.documentKey !== documentKey),
                        nextFavorite,
                    ].sort((left, right) => left.displayName.localeCompare(right.displayName));
                });
            } catch {
                return;
            }
        },
        [documents.sessions, persistence, recentDocuments],
    );

    const handleBatchUnfavorite = useCallback(async (documentKeys: string[]) => {
        const failed: string[] = [];
        const access = research?.library.captureAccess();
        for (const key of documentKeys) {
            try {
                const paperId = paperIdFromDocumentKey(key);
                if (paperId !== null && research && access !== undefined && !research.library.canAccess(paperId, access)) {
                    throw new Error('文献访问状态已变化。');
                }
                await persistence.setDocumentFavorite(key, false);
                setFavoriteDocuments((current) => current.filter((document) => document.documentKey !== key));
            } catch {
                failed.push(key);
            }
        }
        return failed;
    }, [persistence, research]);

    const handleToggleDocumentTag = useCallback(
        async (document: PersistedDocument, tag: Tag, selected: boolean) => {
            try {
                if (selected) {
                    await persistence.attachDocumentTag(document.documentKey, tag.id);
                } else {
                    await persistence.detachDocumentTag(document.documentKey, tag.id);
                }

                refreshRecentDocuments();
                void persistence.listTags().then((tags) => {
                    tagsMutatedRef.current = true;
                    setAvailableTags(tags);
                });
            } catch {
                return;
            }
        },
        [persistence, refreshRecentDocuments],
    );

    const handleRemoveRecentDocuments = useCallback(
        async (documentsToRemove: PersistedDocument[]) => {
            try {
                await Promise.all(
                    documentsToRemove.map(async (document) => {
                        await persistence.removeRecentDocument(document.documentKey);
                        setRecentDocuments((current) =>
                            current.filter((item) => item.documentKey !== document.documentKey),
                        );
                    }),
                );
            } catch (error) {
                setAppError(`移除记录失败：${errorMessage(error)}`);
            }
        },
        [persistence],
    );

    const handleClearRecentDocuments = useCallback(async () => {
        try {
            await persistence.clearRecentDocuments();
            setRecentDocuments([]);
        } catch (error) {
            setAppError(`清除记录失败：${errorMessage(error)}`);
        }
    }, [persistence]);

    const handleToggleActiveFavorite = useCallback(() => {
        if (!activeSession) {
            return;
        }

        return handleToggleFavorite(activeSession.documentKey, !activeSessionIsFavorite);
    }, [activeSession, activeSessionIsFavorite, handleToggleFavorite]);

    const handleToggleAnnotationTag = useCallback(
        (annotation: ReaderAnnotation, tag: Tag, selected: boolean) => {
            if (!activeSession || annotation.documentKey !== activeSession.documentKey) {
                return;
            }

            return toggleAnnotationTagForDocument(
                activeSession.documentKey,
                annotationKey(annotation),
                tag.id,
                selected,
            );
        },
        [activeSession, toggleAnnotationTagForDocument],
    );
    const handleDeleteAnnotation = useStableCallback(async (documentKey: string, id: AnnotationKey) => {
        await deleteAnnotationForDocument(documentKey, id);
        setAnnotationTarget(current => current?.documentKey === documentKey && current.id === id ? null : current);
    });
    const handleChangeMarkup = useStableCallback(async (annotation: ReaderAnnotation, change: MarkupChange) => {
        if (annotation.documentKey !== activeDocumentKey) return;
        await updateAnnotationForDocument(annotation.documentKey, annotation, change);
    });
    const handleSaveAnnotationNote = useCallback(
        async (annotation: ReaderAnnotation, text: string) => {
            if (!activeSession || annotation.documentKey !== activeSession.documentKey) return;
            if (annotation.id !== null) {
                await updateAnnotationForDocument(annotation.documentKey, annotation, {text});
                return;
            }
            const {page, areas, color, quote, tagIds} = annotation;
            const saved = await saveAnnotationForActiveDocument({
                type: annotation.type, page, areas, color, quote, text, ...(tagIds?.length ? {tagIds} : {}),
            }, annotation);
            if (saved?.id == null) return;
            setAnnotationTarget(current => current?.documentKey === saved.documentKey && current.id === annotationKey(annotation)
                ? {...current, id: annotationKey(saved), locate: false} : current);
        },
        [activeSession, saveAnnotationForActiveDocument, updateAnnotationForDocument],
    );
    const searchKeyword = searchText.trim();
    useEffect(() => {
        if (activeWorkspace !== 'reader' || activeSession?.status !== 'ready' || searchComposing) return;
        if (searchDispatched.current) {
            searchDispatched.current = false;
            activeViewerController.search('');
            setSearchState(emptySearchState);
        }
        if (!searchKeyword) return;

        const timer = window.setTimeout(() => {
            searchDispatched.current = true;
            activeViewerController.search(searchKeyword);
        }, 180);
        return () => window.clearTimeout(timer);
    }, [activeSession?.id, activeSession?.status, activeViewerController, activeWorkspace, searchComposing, searchKeyword, viewerSource?.url]);

    const findRecentDocumentForRecord = useCallback(
        (documentKey: string, path: string | null) =>
            recentDocuments.find(
                (document) =>
                    document.documentKey === documentKey || (Boolean(path) && document.path === path),
            ) ?? null,
        [recentDocuments],
    );

    // Clearing history only hides a desktop record. Resolve the original identity
    // from persistence instead of trusting a path copied into a bookmark or a hit.
    const resolveDesktopRecord = useCallback(async (documentKey: string, path: string | null) => {
        const recent = findRecentDocumentForRecord(documentKey, path);
        if (recent) return recent;
        if (!documentKey.startsWith('desktop:') || !persistence.getDocument) return null;
        try {
            const stored = await persistence.getDocument(documentKey);
            return stored?.documentKey === documentKey && stored.path && !stored.missing ? stored : null;
        } catch {
            return null;
        }
    }, [findRecentDocumentForRecord, persistence]);

    const canOpenRecordPage = useCallback(
        (documentKey: string, path: string | null, missing: boolean) => {
            if (missing) {
                return false;
            }

            const paperId = paperIdFromDocumentKey(documentKey);
            if (research && paperId) return Boolean(research.library.getPaper(paperId));

            return (
                activeSession?.documentKey === documentKey ||
                Boolean(findRecentDocumentForRecord(documentKey, path)) ||
                (documentKey.startsWith('desktop:') && Boolean(persistence.getDocument))
            );
        },
        [activeSession, findRecentDocumentForRecord, persistence, research, libraryView.papers],
    );

    const openRecordPage = useCallback(
        async (documentKey: string, path: string | null, page: number, missing: boolean, annotationId?: number | null) => {
            if (missing) {
                return;
            }

            if (annotationId != null) selectAnnotation(documentKey, annotationId, true);
            const paperId = paperIdFromDocumentKey(documentKey);
            if (research && paperId) {
                await openResearchPaper(paperId, page);
                return;
            }

            if (activeSession?.documentKey === documentKey) {
                jumpToActiveDocumentPage(page);
                setPendingGlobalSearchJump(null);
                setWorkspaceOverride(null);
                return;
            }

            const record = await resolveDesktopRecord(documentKey, path);
            if (!record?.path || !await reopenRecentDocument(record)) {
                setPendingGlobalSearchJump(null);
                setAppError('无法打开该文件，请检查文件位置后重试。');
                return;
            }
            setWorkspaceOverride(null);
            setPendingGlobalSearchJump({documentKey: record.documentKey, page});
        },
        [activeSession, resolveDesktopRecord, jumpToActiveDocumentPage, reopenRecentDocument, research, openResearchPaper, selectAnnotation],
    );

    const handleGlobalSearchResult = useCallback(async (result: GlobalSearchResult) => {
        if (!result.documentKey || result.missing) return;
        setGlobalSearchOpen(false);
        if (result.source === 'fullText' && result.query) {
            setWorkspaceOverride(null);
            setSearchText(result.query);
            setSearchComposing(false);
            activeViewerController.openSearch();
            return;
        }
        await openRecordPage(result.documentKey, result.path, result.page ?? 1, false);
    }, [activeViewerController, openRecordPage]);

    const openCompareDocument = useCallback(
        async (document: PersistedDocument) => {
            const opened = await reopenRecentDocument(document);

            if (!opened) {
                return;
            }

            setWorkspaceOverride(null);
        },
        [reopenRecentDocument],
    );

    const openFavoriteDocument = useCallback(
        async (document: FavoriteDocument) => {
            const paperId = paperIdFromDocumentKey(document.documentKey);
            if (research && paperId) {
                try {
                    await openLibraryPaper(paperId);
                    return true;
                } catch (error) {
                    setAppError(errorMessage(error));
                    return false;
                }
            }
            const recentDocument = await resolveDesktopRecord(document.documentKey, document.path);

            if (!recentDocument) {
                return false;
            }

            const opened = await reopenRecentDocument(recentDocument);

            if (opened) {
                setWorkspaceOverride(null);
            }

            return opened;
        },
        [resolveDesktopRecord, reopenRecentDocument, research, openLibraryPaper],
    );

    const openImportPdf = useCallback(async () => {
        const opened = await openPdf();

        if (opened) {
            setWorkspaceOverride(null);
        }
    }, [openPdf]);

    const handleImportBrowserFileChange = useCallback(
        (event: ChangeEvent<HTMLInputElement>) => {
            void handleBrowserFileChange(event);
            setWorkspaceOverride(null);
        },
        [handleBrowserFileChange],
    );

    useEffect(() => {
        if (
            !pendingGlobalSearchJump ||
            !activeSession ||
            activeSession.documentKey !== pendingGlobalSearchJump.documentKey
        ) {
            return;
        }

        jumpToActiveDocumentPage(pendingGlobalSearchJump.page);
        setPendingGlobalSearchJump(null);
    }, [activeSession, jumpToActiveDocumentPage, pendingGlobalSearchJump]);

    const handleSavePreferences = useCallback(
        async (preferences: typeof readerPreferences) => {
            setSettingsSaving(true);
            try {
                await persistence.savePreferences(preferences);
                setReaderPreferences(preferences);
                setPreferencesLoadSucceeded(true);
                setThemeError(null);
            } finally {
                setSettingsSaving(false);
            }
        },
        [persistence],
    );
    const handleThemeChange = useCallback(
        async (theme: ReaderTheme) => {
            if (!preferencesLoadSucceeded || settingsSaving || theme === readerPreferences.theme) return;

            const nextPreferences = {...readerPreferences, theme};
            setThemeError(null);
            setReaderPreferences(nextPreferences);
            try {
                await handleSavePreferences(nextPreferences);
            } catch (error) {
                setReaderPreferences(readerPreferences);
                setThemeError(`主题保存失败，已恢复原主题：${errorMessage(error)}`);
            }
        },
        [preferencesLoadSucceeded, readerPreferences, settingsSaving, handleSavePreferences],
    );
    const handleWorkbenchDragOver = useCallback(
        (event: React.DragEvent<HTMLElement>) => {
            event.preventDefault();

            if (activeWorkspace === 'home') {
                return;
            }
        },
        [activeWorkspace],
    );
    const handleWorkbenchDrop = useCallback(
        (event: React.DragEvent<HTMLElement>) => {
            event.preventDefault();

            if (activeWorkspace === 'home') {
                return;
            }

            void handleDrop(event);
        },
        [activeWorkspace, handleDrop],
    );

    const handleHighlightSelection = useStableCallback((selection: ViewerHighlightSelection) => {
        const anchor = {page: selection.page, color: selection.color, quote: selection.selectedText, areas: selection.areas};
        void showAnnotation(selection.kind === 'note'
            ? beginNote(anchor)
            : saveAnnotationForActiveDocument({...anchor, type: selection.kind, text: null}));
    });

    const handleViewerProgress = useStableCallback((progress: ViewerProgress) => {
        if (progress.sessionId !== viewerSource?.sessionId) return;
        if (progress.totalPages !== null) setViewerReadyIdentity(`${viewerSource.sessionId}:${viewerSource.url}`);
        setDocuments((current) => {
            const next = updateSessionProgress(current, progress.sessionId, {
                page: progress.page,
                totalPages: progress.totalPages,
                zoom: progress.zoom,
            });
            const updatedSession = next.sessions.find((session) => session.id === progress.sessionId);

            if (updatedSession?.source.kind === 'desktop-path' || updatedSession?.source.kind === 'library') {
                const existingRecentDocument = recentDocuments.find(
                    (document) => document.documentKey === updatedSession.documentKey,
                );
                syncRecentDocumentProgress(
                    mapSessionToPersistedDocument(updatedSession, existingRecentDocument),
                );
            }

            return next;
        });
    });

    const handleViewerLoadError = useStableCallback((error: ViewerLoadError) => {
        if (!activeSession || activeSession.id !== viewerSource?.sessionId) return;
        setViewerReadyIdentity(null);
        setDocuments((current) =>
            activeSession ? markSessionError(current, activeSession.id, error.message) : current,
        );
    });

    const handleSearchStateChange = useStableCallback((state: ViewerSearchState) => {
        setSearchState(state);
    });

    const handleDocumentInfo = useStableCallback((info: ViewerDocumentInfo) => {
        if (info.sessionId !== activeSession?.id || info.sessionId !== viewerSource?.sessionId) return;
        setDocumentInfo(info);
    });

    const handleLocateFile = useCallback(async (document: Pick<PersistedDocument, 'documentKey' | 'path'>) => {
        const paperId = paperIdFromDocumentKey(document.documentKey);
        const paper = paperId ? research?.library.getPaper(paperId) : null;
        if (paperId && !paper) throw new Error('文献已锁定或不存在，请解锁后重试。');
        const path = paperId ? paper?.sourcePath : document.path;
        if (typeof path !== 'string' || !path) {
            throw new Error(paperId
                ? '此文献未保存原文件路径。请从本地重新导入同一 PDF，以关联原文件；已有笔记和阅读进度会保留。'
                : '此文件没有可定位的本地路径。浏览器临时文件无法在文件管理器中定位。');
        }
        if (!bridge.revealFile) throw new Error('当前环境不支持定位本地文件，请使用桌面客户端。');
        await bridge.revealFile(path);
    }, [bridge, research]);

    useLayoutEffect(() => {
        setDocumentInfo(null);
        setSearchText('');
        setSearchState(emptySearchState);
        setSearchComposing(false);
        searchDispatched.current = false;
    }, [viewerSource?.sessionId, viewerSource?.url]);

    // Memoised so viewer props only change when the document, its annotations or
    // the controller actually change — not on every progress update.
    const viewerContent = useMemo(
        () => (
            <ReaderViewerContent
                activeSession={activeSession}
                viewerSource={viewerSource}
                annotations={activeAnnotations}
                annotationTarget={selectedAnnotation}
                onOpenAnnotation={openViewerNote}
                controller={bridgeViewerController}
                renderer={viewerRenderer}
                onOpenPdf={openPdfAndIgnoreResult}
                onRetry={reopenDesktopSession}
                onHighlightSelection={handleHighlightSelection}
                onSearchStateChange={handleSearchStateChange}
                onDocumentInfo={handleDocumentInfo}
                onProgressChange={handleViewerProgress}
                onLoadError={handleViewerLoadError}
            />
        ),
        [
            activeSession,
            viewerSource,
            activeAnnotations,
            selectedAnnotation,
            openViewerNote,
            bridgeViewerController,
            viewerRenderer,
            openPdfAndIgnoreResult,
            reopenDesktopSession,
            handleHighlightSelection,
            handleSearchStateChange,
            handleDocumentInfo,
            handleViewerProgress,
            handleViewerLoadError,
        ],
    );

    const librarySearchResults = useMemo<GlobalSearchResult[]>(() => globalSearchOpen && globalSearchQuery.trim() && research
        ? research.library.search(globalSearchQuery, {limit: 12}).map((hit) => ({
            id: `library:${hit.paperId}:${hit.page}`, source: 'library',
            title: research.library.getPaper(hit.paperId)?.metadata.title ?? '文献',
            subtitle: `第 ${hit.page} 页 · ${hit.snippet}`, actionLabel: '打开文献',
            documentKey: `paper:${hit.paperId}`, path: null, page: hit.page,
        })) : [], [globalSearchOpen, globalSearchQuery, libraryView.papers, research]);
    const reportExportError = (failure: unknown) => {
        if (failure instanceof Error && failure.name === 'NotesExportCleanupError') setAppError(failure.message);
    };
    const libraryWorkspace = research ?
        <LibraryWorkspace library={research.library} ai={research.ai} persistence={persistence} tags={availableTags}
                          onExportError={reportExportError}
                          onOpenPaper={openResearchPaper} onImport={async (folderId) => {
            await importPdfs(folderId);
        }} onOpenAiSettings={() => openSettingsWorkspace('ai')}
                          importing={importing} importProgress={importProgress}
                          initialFolderView={homeSidebarPage === 'folders'}/> : null;
    const workspaceContent = homeSidebarPage === 'manuscripts'
        ? <Suspense fallback={<div role="status">正在载入书稿…</div>}><BookShelf onOpen={books.open}/></Suspense>
        : research && (homeSidebarPage === 'myDocuments' || homeSidebarPage === 'folders') ? libraryWorkspace
        : research && homeSidebarPage === 'ai' ? (
                <Suspense fallback={<p role="status">正在加载 AI 研究助手…</p>}>
                    <AiAssistant library={research.library} ai={research.ai} theme={readerPreferences.theme}
                                 onOpenPaper={openResearchPaper} onAddPdfs={() => importPdfs()}
                                 onOpenSettings={() => openSettingsWorkspace('ai')}
                                 onOpenUsage={() => openSettingsWorkspace('ai-usage')}/>
                </Suspense>
            )
            : research && homeSidebarPage === 'notes' ? <AnnotationManagerWorkspace title="笔记管理"
                                                                                    annotations={displayAnnotations.filter(isNote)}
                                                                                    exportSources={noteExportSources}
                                                                                    onExportNotes={(sources) => exportDocumentNotesPdf(research.library, persistence, sources).catch((failure: unknown) => {
                                                                                        reportExportError(failure);
                                                                                        throw failure;
                                                                                    })}
                                                                                    exportSourcesError={globalSearchAnnotationError || bookmarkDashboardError ? '部分旧文档的批注或书签加载失败，文献列表可能不完整；请重新打开笔记管理后重试。' : null}
                                                                                    error={globalSearchAnnotationError}
                                                                                    canOpenAnnotation={(annotation) => canOpenRecordPage(annotation.documentKey, annotation.documentPath, annotation.documentMissing)}
                                                                                    onOpenAnnotation={(annotation) => void openRecordPage(annotation.documentKey, annotation.documentPath, annotation.page, annotation.documentMissing, annotation.id)}/>
                : research && homeSidebarPage === 'sessionRestore' ?
                    <SessionRestoreWorkspace sessions={displayDocuments.sessions}
                                             documents={displayRecentDocuments} onSelectSession={openReaderSession}
                                             onOpenDocument={reopenRecentDocument}
                                             onRestore={() => restoreSession(undefined, true)}/> : null;

    return (
        <main
            className={`app-shell ${activeWorkspace}-mode`}
            aria-label="SmartReader workbench"
            onDragOver={handleWorkbenchDragOver}
            onDrop={handleWorkbenchDrop}
        >
            {appError || libraryView.error || themeError ? <div className="app-operation-error" role="alert">
                <span>{appError ?? libraryView.error ?? themeError}</span>
                <button type="button" aria-label="关闭提示" onClick={() => {
                    setAppError(null);
                    setThemeError(null);
                }}>关闭
                </button>
            </div> : null}
            {activeWorkspace === 'home' || activeWorkspace === 'reader' || activeWorkspace === 'settings' || activeWorkspace === 'manuscript' ? (
                <ReaderTabs
                    activeBookId={activeWorkspace === 'manuscript' ? books.current?.id : undefined}
                    books={books.tabs.map(book => ({
                        id: book.id, title: book.getSnapshot().project.title, select: () => books.select(book),
                        close: () => void books.close(book),
                    }))}
                    sessions={displayDocuments.sessions}
                    activeSessionId={displayDocuments.activeSessionId}
                    homeActive={activeWorkspace === 'home'}
                    settingsOpen={settingsOpen}
                    settingsActive={activeWorkspace === 'settings'}
                    onOpenSettings={() => openSettingsWorkspace()}
                    onCloseSettings={closeSettingsWorkspace}
                    canOpenNativePdf={() => bridge.canOpenNativePdf?.() ?? true}
                    onOpenHome={openHomeWorkspace}
                    onOpenPdf={openPdf}
                    onBrowserFileChange={handleBrowserFileChange}
                    onSelectSession={openReaderSession}
                    onCloseSession={handleCloseReaderSession}
                />
            ) : null}
            {books.tabs.map(book => (
                <section key={book.id} hidden={activeWorkspace !== 'manuscript' || books.current !== book}
                         className="manuscript-panel" aria-label={book.getSnapshot().project.title}>
                    <Suspense fallback={<div role="status">正在打开书稿…</div>}>
                        <ManuscriptWorkspace session={book} active={activeWorkspace === 'manuscript' && books.current === book}
                                             onShelf={() => openHomeSidebarPage('manuscripts')}/>
                    </Suspense>
                </section>
            ))}
            <ReaderWorkspaceSwitch
                themeSwitcher={
                    <ThemeSwitcher
                        theme={readerPreferences.theme}
                        disabled={!preferencesLoadSucceeded || settingsSaving}
                        onChange={(theme) => void handleThemeChange(theme)}
                    />
                }
                workspaceContent={workspaceContent}
                importContent={research ? <LibraryWorkspace
                    library={research.library}
                    ai={research.ai}
                    persistence={persistence}
                    tags={availableTags}
                    onExportError={reportExportError}
                    onOpenPaper={openResearchPaper}
                    onImport={async (folderId) => {
                        await importPdfs(folderId);
                    }}
                    onOpenAiSettings={() => openSettingsWorkspace('ai')}
                    onClose={closeToolWorkspace}
                    importing={importing}
                    importProgress={importProgress}
                    initialFolderView
                /> : undefined}
                onImportFolder={research ? async () => {
                    await importPdfs(undefined, true);
                } : undefined}
                importing={importing}
                activeAnnotations={activeAnnotations}
                activeBookmarks={activeBookmarks}
                activeSession={activeSession}
                activeSessionIsFavorite={activeSessionIsFavorite}
                activeSidebarPage={homeSidebarPage}
                activeViewerController={activeViewerController}
                readerTextController={bridgeViewerController}
                activeWorkspace={activeWorkspace}
                appVersion={appVersion}
                availableTags={availableTags}
                cacheStats={cacheStats}
                commandRegistry={commandRegistry}
                documents={displayDocuments}
                favoriteDocuments={displayFavoriteDocuments}
                libraryPapers={libraryView.papers}
                globalSearchAnnotationError={globalSearchAnnotationError}
                globalSearchAnnotations={displayAnnotations}
                bookmarkDashboard={displayBookmarkDashboard}
                bookmarkDashboardError={bookmarkDashboardError}
                bookmarkDashboardLoading={bookmarkDashboardLoading}
                pageInput={pageInput}
                persistence={persistence}
                readerPreferences={readerPreferences}
                preferencesReady={preferencesLoadSucceeded}
                recentDocuments={displayRecentDocuments}
                searchState={searchState}
                documentInfo={documentInfo}
                searchInputRef={searchInputRef}
                searchText={searchText}
                setSearchComposing={setSearchComposing}
                selectedAnnotation={selectedAnnotation}
                sessionRestoreCount={sessionRestoreCount}
                settingsInitialSection={settingsInitialSection}
                settingsOpen={settingsOpen}
                settingsNavigationRequest={settingsNavigationRequest}
                closeSettingsWorkspace={closeSettingsWorkspace}
                settingsSaving={settingsSaving}
                sidebarOpen={sidebarOpen}
                viewerContent={viewerContent}
                addBookmarkForActivePage={addBookmarkForActivePage}
                addPageNote={addPageNote}
                canOpenNativePdf={() => bridge.canOpenNativePdf?.() ?? true}
                onLocateFile={handleLocateFile}
                canOpenRecordPage={canOpenRecordPage}
                closeToolWorkspace={closeToolWorkspace}
                deleteBookmark={handleDeleteBookmark}
                deleteManagedBookmarks={deleteManagedBookmarks}
                deleteAnnotationForDocument={handleDeleteAnnotation}
                handleBrowserFileChange={handleBrowserFileChange}
                handleImportBrowserFileChange={handleImportBrowserFileChange}
                handleDrop={handleHomeDrop}
                handleHomePathDrop={handleHomePathDrop}
                handleChangeMarkup={handleChangeMarkup}
                handleSaveAnnotationNote={handleSaveAnnotationNote}
                handleSavePreferences={handleSavePreferences}
                handleToggleActiveFavorite={handleToggleActiveFavorite}
                handleToggleAnnotationTag={handleToggleAnnotationTag}
                handleToggleDocumentTag={handleToggleDocumentTag}
                handleToggleFavorite={handleToggleFavorite}
                handleBatchUnfavorite={handleBatchUnfavorite}
                handleRemoveRecentDocuments={handleRemoveRecentDocuments}
                handleClearRecentDocuments={handleClearRecentDocuments}
                handleViewerWheel={handleViewerWheel}
                importAnnotationsForDocument={importAnnotationsForDocument}
                jumpToActiveDocumentPage={jumpToActiveDocumentPage}
                jumpToPage={jumpToPage}
                onTagsChange={(update) => {
                    tagsMutatedRef.current = true;
                    setAvailableTags(update);
                }}
                openCompareDocument={openCompareDocument}
                openFavoriteDocument={openFavoriteDocument}
                openGlobalSearch={openGlobalSearch}
                openHomeSidebarPage={openHomeSidebarPage}
                openImportPdf={openImportPdf}
                openPdf={openPdf}
                openRecordPage={openRecordPage}
                openSettingsWorkspace={openSettingsWorkspace}
                openShortcutWorkspace={openShortcutWorkspace}
                renameBookmark={handleRenameBookmark}
                refreshBookmarkDashboard={refreshBookmarkDashboard}
                reopenRecentDocument={reopenRecentDocument}
                setPageInput={setPageInput}
                setSearchText={setSearchText}
                setSelectedAnnotationId={id => {
                    if (activeDocumentKey) selectAnnotation(activeDocumentKey, id, true);
                }}
                setSidebarOpen={setSidebarOpen}
                updateManagedBookmark={updateManagedBookmark}
            />
            {globalSearchOpen && <GlobalSearchPanel
                libraryResults={librarySearchResults}
                loading={bookmarkDashboardLoading || annotationsLoading}
                onRetry={refreshGlobalSearchCollections}
                open
                query={globalSearchQuery}
                recentDocuments={displayRecentDocuments}
                favoriteDocuments={displayFavoriteDocuments}
                bookmarks={globalSearchBookmarks}
                annotations={displayAnnotations}
                bookmarkError={bookmarkDashboardError}
                annotationError={globalSearchAnnotationError}
                activeSession={
                    activeSession
                        ? {
                            documentKey: activeSession.documentKey,
                            title: activeSession.title,
                        }
                        : null
                }
                onQueryChange={setGlobalSearchQuery}
                onSelectResult={(result) => void handleGlobalSearchResult(result)}
                onClose={() => setGlobalSearchOpen(false)}
            />}
        </main>
    );
}
