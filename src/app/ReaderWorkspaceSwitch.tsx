import type {ChangeEvent, Dispatch, DragEvent, ReactNode, RefObject, SetStateAction, WheelEvent,} from 'react';
import {useEffect, useState} from 'react';
import type {AnnotationKey, AnnotationTarget, Bookmark, ReaderAnnotation} from '../annotations/annotationModels';
import type {DocumentSession, DocumentState} from '../documents/documentModels';
import type {FavoriteDocument} from '../favorites/favoriteModels';
import type {Paper} from '../library/libraryModels';
import {HomeDashboard} from '../home/HomeDashboard';
import type {HomeSidebarPage} from '../home/HomeSidebar';
import type {
    BookmarkDeleteResult,
    BookmarkManagementRecord,
    BookmarkUpdateInput,
} from '../home/bookmarkManagementUtils';
import type {
    BookmarkDashboard,
    CacheStats,
    PersistedAnnotationRecord,
    PersistedBookmark,
    PersistedDocument,
    PdfOutlinePersistence,
} from '../persistence/persistenceApi';
import type {ReaderPreferences} from '../preferences/preferencesModels';
import {type SettingsSection, SettingsWorkspace} from '../settings/SettingsWorkspace';
import type {Tag} from '../tags/tagModels';
import {TagManager} from '../tags/TagManager';
import {ReaderAiDrawer, type ReaderAiTurn} from '../reader/ReaderAiDrawer';
import type {ViewerActions, ViewerController} from '../viewer/viewerController';
import type {ViewerDocumentInfo, ViewerSearchState,} from '../viewer/viewerTypes';
import {AnnotationManagerWorkspace} from '../workspaces/AnnotationManagerWorkspace';
import {BookmarkManagerWorkspace} from '../workspaces/BookmarkManagerWorkspace';
import type {ComparisonControls} from '../reader/hooks/useReaderComparisons';
import type {PdfRenderer} from '../viewer/DeferredPdfViewer';
import {ImportWorkspace} from '../workspaces/ImportWorkspace';
import {useResearch} from './ResearchContext';
import type {AppWorkspace} from './appTypes';
import {type ChangeMarkup, NoteDrafts} from '../reader/annotations/NoteDrafts';
import {ReaderWorkspaceView} from './ReaderWorkspaceView';
import {useReaderOutline} from '../reader/hooks/useReaderOutline';

type AppVersion = {
    version: string;
    build: string | null;
};

type ReaderWorkspaceSwitchProps = {
    themeSwitcher?: ReactNode;
    workspaceContent?: ReactNode;
    importContent?: ReactNode;
    comparison?: ComparisonControls;
    readerReady?: boolean;
    viewerRenderer?: PdfRenderer;
    onComparePapers?(ids: [string, string]): void;
    onOpenReference?(id: string, page: number): void;
    onImportFolder?(): void | Promise<void>;
    importing?: boolean;
    activeAnnotations: ReaderAnnotation[];
    activeBookmarks: PersistedBookmark[];
    activeSession: DocumentSession | null;
    activeSessionIsFavorite: boolean;
    activeSidebarPage: HomeSidebarPage;
    activeViewerController: ViewerActions;
    readerTextController?: ViewerController;
    activeWorkspace: AppWorkspace;
    appVersion: AppVersion;
    availableTags: Tag[];
    cacheStats: CacheStats;
    commandRegistry: Parameters<typeof SettingsWorkspace>[0]['commandRegistry'];
    documents: DocumentState;
    favoriteDocuments: FavoriteDocument[];
    libraryPapers?: readonly Paper[];
    globalSearchAnnotationError: string | null;
    globalSearchAnnotations: PersistedAnnotationRecord[];
    bookmarkDashboard: BookmarkDashboard | null;
    bookmarkDashboardError: string | null;
    bookmarkDashboardLoading: boolean;
    pageInput: string;
    persistence: Parameters<typeof TagManager>[0]['persistence'] & PdfOutlinePersistence;
    readerPreferences: ReaderPreferences;
    preferencesReady?: boolean;
    recentDocuments: PersistedDocument[];
    searchState: ViewerSearchState;
    documentInfo: ViewerDocumentInfo | null;
    searchInputRef: RefObject<HTMLInputElement>;
    searchText: string;
    selectedAnnotation: AnnotationTarget | null;
    sessionRestoreCount: number;
    settingsInitialSection: SettingsSection;
    settingsOpen?: boolean;
    settingsNavigationRequest?: number;
    closeSettingsWorkspace?(): void;
    settingsSaving: boolean;
    sidebarOpen: boolean;
    viewerContent: ReactNode;
    addBookmarkForActivePage(): void;
    addPageNote(): void;
    canOpenNativePdf(): boolean;
    onLocateFile?(document: Pick<PersistedDocument, 'documentKey' | 'path'>): void | Promise<void>;
    canOpenRecordPage(documentKey: string, documentPath: string | null, documentMissing: boolean): boolean;
    closeToolWorkspace(): void;
    deleteBookmark(bookmark: Bookmark): void | Promise<void>;
    deleteManagedBookmarks(
        bookmarks: BookmarkManagementRecord[],
    ): Promise<BookmarkDeleteResult>;
    deleteAnnotationForDocument(documentKey: string, annotationId: AnnotationKey): void | Promise<void>;
    handleBrowserFileChange(event: ChangeEvent<HTMLInputElement>): void;
    handleImportBrowserFileChange(event: ChangeEvent<HTMLInputElement>): void;
    handleDrop(event: DragEvent<HTMLElement>): void | Promise<void>;
    handleHomePathDrop?(paths: string[]): void | Promise<void>;
    handleChangeMarkup?: ChangeMarkup;
    handleSaveAnnotationNote(annotation: ReaderAnnotation, text: string): void | Promise<void>;
    handleSavePreferences(preferences: ReaderPreferences): Promise<void>;
    handleToggleActiveFavorite(): void;
    handleToggleAnnotationTag(annotation: ReaderAnnotation, tag: Tag, selected: boolean): void | Promise<void>;
    handleToggleDocumentTag(document: PersistedDocument, tag: Tag, selected: boolean): void | Promise<void>;
    handleToggleFavorite(documentKey: string, favorite: boolean): void | Promise<void>;
    handleBatchUnfavorite?(documentKeys: string[]): Promise<string[]>;
    handleRemoveRecentDocuments(documents: PersistedDocument[]): void | Promise<void>;
    handleClearRecentDocuments(): void | Promise<void>;
    handleViewerWheel(event: WheelEvent<HTMLElement>): void;
    importAnnotationsForDocument(documentKey: string, json: string): Promise<void>;
    jumpToActiveDocumentPage(page: number): void;
    jumpToPage(page: number): void;
    onTagsChange(update: SetStateAction<Tag[]>): void;
    openFavoriteDocument(document: FavoriteDocument): void | Promise<void | boolean>;
    openGlobalSearch(): void;
    openHomeSidebarPage(page: HomeSidebarPage): void;
    openImportPdf(): Promise<void>;
    openPdf(): Promise<boolean>;
    openRecordPage(
        documentKey: string,
        documentPath: string | null,
        page: number,
        documentMissing: boolean,
        annotationId?: number | null,
    ): Promise<void>;
    openSettingsWorkspace(initialSection?: SettingsSection): void;
    openShortcutWorkspace(workspace: AppWorkspace): void;
    renameBookmark(bookmark: Bookmark, title: string): void | Promise<void>;
    refreshBookmarkDashboard(): void | Promise<void>;
    reopenRecentDocument(document: PersistedDocument): Promise<boolean>;
    setPageInput(value: string): void;
    setSearchText(value: string): void;
    setSearchComposing(composing: boolean): void;
    setSelectedAnnotationId(annotationId: AnnotationKey | null): void;
    setSidebarOpen: Dispatch<SetStateAction<boolean>>;
    updateManagedBookmark(
        bookmark: BookmarkManagementRecord,
        updates: BookmarkUpdateInput,
    ): Promise<void>;
};

export function ReaderWorkspaceSwitch({
                                          themeSwitcher,
                                          workspaceContent,
                                          importContent,
                                          comparison,
                                          readerReady,
                                          viewerRenderer,
                                          onComparePapers,
                                          onOpenReference,
                                          onImportFolder,
                                          importing,
                                          activeAnnotations,
                                          activeBookmarks,
                                          activeSession,
                                          activeSessionIsFavorite,
                                          activeSidebarPage,
                                          activeViewerController,
                                          readerTextController,
                                          activeWorkspace,
                                          appVersion,
                                          availableTags,
                                          cacheStats,
                                          commandRegistry,
                                          documents,
                                          favoriteDocuments,
                                          libraryPapers,
                                          globalSearchAnnotationError,
                                          globalSearchAnnotations,
                                          bookmarkDashboard,
                                          bookmarkDashboardError,
                                          bookmarkDashboardLoading,
                                          pageInput,
                                          persistence,
                                          readerPreferences,
                                          preferencesReady = true,
                                          recentDocuments,
                                          searchState,
                                          documentInfo,
                                          searchInputRef,
                                          searchText,
                                          selectedAnnotation,
                                          sessionRestoreCount,
                                          settingsInitialSection,
                                          settingsOpen = false,
                                          settingsNavigationRequest = 0,
                                          closeSettingsWorkspace,
                                          settingsSaving,
                                          sidebarOpen,
                                          viewerContent,
                                          addBookmarkForActivePage,
                                          addPageNote,
                                          canOpenNativePdf,
                                          onLocateFile,
                                          canOpenRecordPage,
                                          closeToolWorkspace,
                                          deleteBookmark,
                                          deleteManagedBookmarks,
                                          deleteAnnotationForDocument,
                                          handleBrowserFileChange,
                                          handleImportBrowserFileChange,
                                          handleDrop,
                                          handleHomePathDrop,
                                          handleChangeMarkup,
                                          handleSaveAnnotationNote,
                                          handleSavePreferences,
                                          handleToggleActiveFavorite,
                                          handleToggleAnnotationTag,
                                          handleToggleDocumentTag,
                                          handleToggleFavorite,
                                          handleBatchUnfavorite,
                                          handleRemoveRecentDocuments,
                                          handleClearRecentDocuments,
                                          handleViewerWheel,
                                          importAnnotationsForDocument,
                                          jumpToActiveDocumentPage,
                                          jumpToPage,
                                          onTagsChange,
                                          openFavoriteDocument,
                                          openGlobalSearch,
                                          openHomeSidebarPage,
                                          openImportPdf,
                                          openPdf,
                                          openRecordPage,
                                          openSettingsWorkspace,
                                          openShortcutWorkspace,
                                          renameBookmark,
                                          refreshBookmarkDashboard,
                                          reopenRecentDocument,
                                          setPageInput,
                                          setSearchText,
                                          setSearchComposing,
                                          setSelectedAnnotationId,
                                          setSidebarOpen,
                                          updateManagedBookmark,
                                      }: ReaderWorkspaceSwitchProps) {
    const research = useResearch();
    const outline = useReaderOutline(documents.sessions, activeSession, persistence);
    const [readerAiOpen, setReaderAiOpen] = useState(false);
    const [readerAiTurns, setReaderAiTurns] = useState(new Map<string, readonly ReaderAiTurn[]>());

    useEffect(() => {
        if (!readerAiTurns.size) return;
        const availableIds = new Set(documents.sessions.map(({id}) => id));
        if ([...readerAiTurns.keys()].some((id) => !availableIds.has(id))) {
            setReaderAiTurns((current) => new Map([...current].filter(([id]) => availableIds.has(id))));
        }
    }, [documents.sessions, readerAiTurns]);

    return (
        <NoteDrafts sessions={documents.sessions} onChangeMarkup={handleChangeMarkup} onDeleteAnnotation={deleteAnnotationForDocument}
                    target={activeWorkspace === 'reader' && sidebarOpen ? selectedAnnotation : null}>
            {settingsOpen || activeWorkspace === 'settings' ? (
                <div className="settings-tab-panel" hidden={activeWorkspace !== 'settings'}>
                    <SettingsWorkspace
                        active={activeWorkspace === 'settings'}
                        appVersion={appVersion}
                        cacheStats={cacheStats}
                        commandRegistry={commandRegistry}
                        preferences={readerPreferences}
                        openSessionCount={documents.sessions.length}
                        recentDocumentCount={recentDocuments.length}
                        initialSection={settingsInitialSection}
                        navigationRequest={settingsNavigationRequest}
                        saving={settingsSaving}
                        onClose={closeSettingsWorkspace ?? closeToolWorkspace}
                        onSave={handleSavePreferences}
                    />
                </div>
            ) : null}
            {activeWorkspace === 'import' ? (
                importContent ?? <ImportWorkspace
                    onOpenPdf={openImportPdf}
                    onBrowserFileChange={handleImportBrowserFileChange}
                    canOpenNativePdf={canOpenNativePdf}
                    onClose={closeToolWorkspace}
                />
            ) : null}
            {activeWorkspace === 'annotations' ? (
                <AnnotationManagerWorkspace
                    annotations={globalSearchAnnotations}
                    error={globalSearchAnnotationError}
                    canOpenAnnotation={(annotation) =>
                        canOpenRecordPage(
                            annotation.documentKey,
                            annotation.documentPath,
                            annotation.documentMissing,
                        )
                    }
                    onClose={closeToolWorkspace}
                    onOpenAnnotation={(annotation) =>
                        void openRecordPage(
                            annotation.documentKey,
                            annotation.documentPath,
                            annotation.page,
                            annotation.documentMissing,
                            annotation.id,
                        )
                    }
                />
            ) : null}
            {activeWorkspace === 'bookmarks' ? (
                <BookmarkManagerWorkspace
                    dashboard={bookmarkDashboard}
                    loading={bookmarkDashboardLoading}
                    error={bookmarkDashboardError}
                    canOpenBookmark={(bookmark) =>
                        canOpenRecordPage(bookmark.documentKey, bookmark.documentPath, bookmark.documentMissing)
                    }
                    onClose={closeToolWorkspace}
                    onOpenPdf={openPdf}
                    onOpenBookmark={(bookmark) =>
                        void openRecordPage(
                            bookmark.documentKey,
                            bookmark.documentPath,
                            bookmark.page,
                            bookmark.documentMissing,
                        )
                    }
                    onUpdateBookmark={updateManagedBookmark}
                    onDeleteBookmarks={deleteManagedBookmarks}
                    onRefresh={refreshBookmarkDashboard}
                />
            ) : null}
            {activeWorkspace === 'tags' ? (
                <TagManager
                    persistence={persistence}
                    onTagsChange={onTagsChange}
                    onCloseDetail={() => undefined}
                    onOpenDocument={(documentKey, documentPath, page, missing) =>
                        void openRecordPage(documentKey, documentPath, page, missing)
                    }
                />
            ) : null}
            {activeWorkspace === 'reader' && activeSession ? (
                <ReaderWorkspaceView
                    key={activeSession.id}
                    outline={outline}
                    comparison={comparison}
                    readerReady={readerReady}
                    sessions={documents.sessions}
                    viewerRenderer={viewerRenderer}
                    onOpenReference={onOpenReference}
                    themeSwitcher={themeSwitcher}
                    activeAnnotations={activeAnnotations}
                    activeBookmarks={activeBookmarks}
                    activeSession={activeSession}
                    activeSessionIsFavorite={activeSessionIsFavorite}
                    activeViewerController={activeViewerController}
                    availableTags={availableTags}
                    pageInput={pageInput}
                    searchState={searchState}
                    documentInfo={documentInfo}
                    documentRecord={
                        recentDocuments.find(
                            (document) => document.documentKey === activeSession.documentKey,
                        ) ?? null
                    }
                    searchInputRef={searchInputRef}
                    searchText={searchText}
                    selectedAnnotation={selectedAnnotation}
                    sidebarOpen={sidebarOpen}
                    viewerContent={viewerContent}
                    readerAi={research && readerTextController ? {
                        open: readerAiOpen,
                        setOpen: setReaderAiOpen,
                        render: (onClose) => <ReaderAiDrawer
                            ai={research.ai}
                            library={research.library}
                            session={activeSession}
                            turns={readerAiTurns.get(activeSession.id) ?? []}
                            readPageText={(page) => readerTextController.readPageText(activeSession.id, page)}
                            onAddTurn={(turn) => setReaderAiTurns((current) => new Map(current).set(activeSession.id, [
                                ...(current.get(activeSession.id) ?? []), turn,
                            ]))}
                            onClear={() => setReaderAiTurns((current) => {
                                const next = new Map(current);
                                next.delete(activeSession.id);
                                return next;
                            })}
                            onJumpToPage={jumpToActiveDocumentPage}
                            onOpenSettings={() => openSettingsWorkspace('ai')}
                            onOpenUsage={() => openSettingsWorkspace('ai-usage')}
                            onClose={onClose}
                        />,
                    } : undefined}
                    addBookmarkForActivePage={addBookmarkForActivePage}
                    addPageNote={addPageNote}
                    deleteBookmark={deleteBookmark}
                    deleteAnnotationForDocument={deleteAnnotationForDocument}
                    handleSaveAnnotationNote={handleSaveAnnotationNote}
                    handleToggleActiveFavorite={handleToggleActiveFavorite}
                    handleToggleAnnotationTag={handleToggleAnnotationTag}
                    handleViewerWheel={handleViewerWheel}
                    importAnnotationsForDocument={importAnnotationsForDocument}
                    jumpToActiveDocumentPage={jumpToActiveDocumentPage}
                    jumpToPage={jumpToPage}
                    openSettingsWorkspace={openSettingsWorkspace}
                    renameBookmark={renameBookmark}
                    setPageInput={setPageInput}
                    setSearchText={setSearchText}
                    setSearchComposing={setSearchComposing}
                    setSelectedAnnotationId={setSelectedAnnotationId}
                    setSidebarOpen={setSidebarOpen}
                />
            ) : null}
            {activeWorkspace === 'home' ? (
                <HomeDashboard
                    themeSwitcher={themeSwitcher}
                    workspaceContent={workspaceContent}
                    preferences={readerPreferences}
                    preferencesReady={preferencesReady}
                    preferencesDisabled={settingsSaving}
                    onSavePreferences={handleSavePreferences}
                    onImportFolder={onImportFolder}
                    onOpenAi={research ? () => openHomeSidebarPage('ai') : undefined}
                    taskStatus={importing ? 'importing' : 'idle'}
                    recentDocuments={recentDocuments}
                    favoriteDocuments={favoriteDocuments}
                    libraryPapers={libraryPapers}
                    bookmarkDashboard={bookmarkDashboard}
                    bookmarkDashboardLoading={bookmarkDashboardLoading}
                    bookmarkDashboardError={bookmarkDashboardError}
                    availableTags={availableTags}
                    activeSidebarPage={activeSidebarPage}
                    counts={{
                        recentFiles: recentDocuments.length,
                        favoriteFiles: favoriteDocuments.length,
                        restorableSessions: sessionRestoreCount,
                    }}
                    tagPersistence={persistence}
                    onTagsChange={onTagsChange}
                    onOpenTagDocument={(documentKey, documentPath, page, documentMissing) =>
                        void openRecordPage(documentKey, documentPath, page, documentMissing)
                    }
                    onOpenPdf={openPdf}
                    onDropPdf={handleDrop}
                    onDropPaths={handleHomePathDrop}
                    onBrowserFileChange={handleBrowserFileChange}
                    onReopenRecentDocument={reopenRecentDocument}
                    onLocateFile={onLocateFile}
                    onOpenFavoriteDocument={(document) => openFavoriteDocument(document)}
                    canOpenBookmark={(bookmark) =>
                        canOpenRecordPage(bookmark.documentKey, bookmark.documentPath, bookmark.documentMissing)
                    }
                    onOpenBookmark={(bookmark) =>
                        void openRecordPage(
                            bookmark.documentKey,
                            bookmark.documentPath,
                            bookmark.page,
                            bookmark.documentMissing,
                        )
                    }
                    onUpdateBookmark={updateManagedBookmark}
                    onDeleteBookmarks={deleteManagedBookmarks}
                    onRefreshBookmarks={refreshBookmarkDashboard}
                    onToggleFavorite={handleToggleFavorite}
                    onBatchUnfavorite={handleBatchUnfavorite}
                    onToggleDocumentTag={handleToggleDocumentTag}
                    onRemoveRecentDocuments={handleRemoveRecentDocuments}
                    onClearRecentDocuments={handleClearRecentDocuments}
                    canOpenNativePdf={canOpenNativePdf}
                    onOpenGlobalSearch={openGlobalSearch}
                    onOpenImport={() => openShortcutWorkspace('import')}
                    onComparePapers={onComparePapers}
                    onOpenAnnotations={() => openShortcutWorkspace('annotations')}
                    onOpenBookmarks={() => {
                        openHomeSidebarPage('bookmarks');
                        void refreshBookmarkDashboard();
                    }}
                    onOpenHome={() => openHomeSidebarPage('home')}
                    onOpenRecentFiles={() => openHomeSidebarPage('recentFiles')}
                    onOpenFavoriteFiles={() => openHomeSidebarPage('favoriteFiles')}
                    onOpenSessionRestore={() => openHomeSidebarPage('sessionRestore')}
                    onOpenMyDocuments={() => openHomeSidebarPage('myDocuments')}
                    onOpenFolders={() => openHomeSidebarPage('folders')}
                    onOpenNotes={() => openHomeSidebarPage('notes')}
                    onOpenManuscripts={() => openHomeSidebarPage('manuscripts')}
                    onOpenShortcutSettings={() => openSettingsWorkspace('shortcuts')}
                    onOpenSettings={() => openSettingsWorkspace()}
                    onOpenTags={() => openHomeSidebarPage('tags')}
                />
            ) : null}
        </NoteDrafts>
    );
}
