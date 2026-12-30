import {
    type Dispatch,
    lazy,
    type ReactNode,
    type RefObject,
    type SetStateAction,
    Suspense,
    useEffect,
    useLayoutEffect,
    useRef,
    useState,
    type WheelEvent
} from 'react';
import type {AnnotationKey, AnnotationTarget, Bookmark, ReaderAnnotation} from '../annotations/annotationModels';
import type {DocumentSession} from '../documents/documentModels';
import type {PersistedBookmark, PersistedDocument} from '../persistence/persistenceApi';
import type {Tag} from '../tags/tagModels';
import {ReaderLeftPanel} from '../reader/ReaderLeftPanel';
import {ReaderDocumentInfoDrawer} from '../reader/ReaderDocumentInfoDrawer';
import {AnnotationPanel} from '../reader/annotations/AnnotationPanel';
import {ReaderStatusBar} from '../reader/ReaderStatusBar';
import {ReaderToolbar} from '../reader/ReaderToolbar';
import {ReaderWorkspace} from '../reader/ReaderWorkspace';
import {PdfOutlineDrawer} from '../reader/PdfOutlineDrawer';
import type {ReaderOutline} from '../reader/hooks/useReaderOutline';
import type {ViewerActions} from '../viewer/viewerController';
import type {ViewerDocumentInfo, ViewerSearchState,} from '../viewer/viewerTypes';
import type {SettingsSection} from '../settings/SettingsWorkspace';
import type {ComparisonControls} from '../reader/hooks/useReaderComparisons';
import type {PdfRenderer} from '../viewer/DeferredPdfViewer';
import {ComparePane, ComparisonActions} from '../workspaces/ComparePane';
import {useComparePane} from '../workspaces/useComparePane';
import {useLibraryView, useResearch} from './ResearchContext';

const ComparePaperPicker = lazy(() => import('../workspaces/ComparePaperPicker')
    .then(({ComparePaperPicker}) => ({default: ComparePaperPicker})));

type ReaderWorkspaceViewProps = {
    themeSwitcher?: ReactNode;
    comparison?: ComparisonControls;
    sessions?: DocumentSession[];
    viewerRenderer?: PdfRenderer;
    readerReady?: boolean;
    onOpenReference?(id: string, page: number): void;
    activeAnnotations: ReaderAnnotation[];
    activeBookmarks: PersistedBookmark[];
    activeSession: DocumentSession;
    activeSessionIsFavorite: boolean;
    activeViewerController: ViewerActions;
    availableTags: Tag[];
    pageInput: string;
    searchState: ViewerSearchState;
    documentInfo: ViewerDocumentInfo | null;
    outline?: ReaderOutline;
    documentRecord: PersistedDocument | null;
    searchInputRef: RefObject<HTMLInputElement>;
    searchText: string;
    selectedAnnotation: AnnotationTarget | null;
    sidebarOpen: boolean;
    viewerContent: ReactNode;
    readerAi?: { open: boolean; setOpen(open: boolean): void; render(onClose: () => void): ReactNode };
    addBookmarkForActivePage(): void;
    addPageNote(): void;
    deleteBookmark(bookmark: Bookmark): void | Promise<void>;
    deleteAnnotationForDocument(documentKey: string, annotationId: AnnotationKey): void | Promise<void>;
    handleSaveAnnotationNote(annotation: ReaderAnnotation, text: string): void | Promise<void>;
    handleToggleActiveFavorite(): void;
    handleToggleAnnotationTag(annotation: ReaderAnnotation, tag: Tag, selected: boolean): void | Promise<void>;
    handleViewerWheel(event: WheelEvent<HTMLElement>): void;
    importAnnotationsForDocument(documentKey: string, json: string): Promise<void>;
    jumpToActiveDocumentPage(page: number): void;
    jumpToPage(page: number): void;
    openSettingsWorkspace(initialSection?: SettingsSection): void;
    renameBookmark(bookmark: Bookmark, title: string): void | Promise<void>;
    setPageInput(value: string): void;
    setSearchText(value: string): void;
    setSearchComposing(composing: boolean): void;
    setSelectedAnnotationId(annotationId: AnnotationKey | null): void;
    setSidebarOpen: Dispatch<SetStateAction<boolean>>;
};

export function ReaderWorkspaceView({
                                        themeSwitcher,
                                        comparison,
                                        sessions = [],
                                        viewerRenderer,
                                        readerReady,
                                        onOpenReference,
                                        activeAnnotations,
                                        activeBookmarks,
                                        activeSession,
                                        activeSessionIsFavorite,
                                        activeViewerController,
                                        availableTags,
                                        pageInput,
                                        searchState,
                                        documentInfo,
                                        outline,
                                        documentRecord,
                                        searchInputRef,
                                        searchText,
                                        selectedAnnotation,
                                        sidebarOpen,
                                        viewerContent,
                                        readerAi,
                                        addBookmarkForActivePage,
                                        addPageNote,
                                        deleteBookmark,
                                        deleteAnnotationForDocument,
                                        handleSaveAnnotationNote,
                                        handleToggleActiveFavorite,
                                        handleToggleAnnotationTag,
                                        handleViewerWheel,
                                        importAnnotationsForDocument,
                                        jumpToActiveDocumentPage,
                                        jumpToPage,
                                        openSettingsWorkspace,
                                        renameBookmark,
                                        setPageInput,
                                        setSearchText,
                                        setSearchComposing,
                                        setSelectedAnnotationId,
                                        setSidebarOpen,
                                    }: ReaderWorkspaceViewProps) {
    const [outlineOpen, setOutlineOpen] = useState(false);
    const [documentInfoOpen, setDocumentInfoOpen] = useState(false);
    const outlineButton = useRef<HTMLButtonElement>(null);
    const documentInfoButton = useRef<HTMLButtonElement>(null);
    const aiButton = useRef<HTMLButtonElement>(null);
    const compareButton = useRef<HTMLButtonElement>(null);
    const primaryViewport = useRef<HTMLElement>(null);
    const library = useResearch()?.library;
    const {papers} = useLibraryView(library);
    const [picking, setPicking] = useState(false);
    const state = comparison?.state;
    const wasComparing = useRef(false);
    const continueAt = useRef<number | null>(null);
    const primaryId = activeSession.source.kind === 'library' ? activeSession.source.paperId : '';
    const peer = useComparePane(library, comparison, primaryId);
    const primary = {
        page: activeSession.page, pageCount: activeSession.totalPages,
        ready: readerReady ?? activeSession.status === 'ready', controller: activeViewerController,
    };
    const split = state && comparison ? {state, primary, peer, update: comparison.update} : null;
    useLayoutEffect(() => library?.onLocked(() => setPicking(false)), [library]);
    useEffect(() => {
        if (wasComparing.current && !state) {
            // PDF.js restores the old scroll anchor when the scale changes.
            // Navigate only after restoring the single-column scale.
            activeViewerController.zoomTo(activeSession.zoom);
            if (continueAt.current !== null) {
                jumpToPage(continueAt.current);
                continueAt.current = null;
            }
            compareButton.current?.focus({preventScroll: true});
        }
        wasComparing.current = Boolean(state);
    }, [state, activeSession.zoom, activeViewerController, jumpToPage]);
    const toggleComparison = () => {
        if (state) comparison?.close();
        else setPicking(true);
    };
    const readReference = () => {
        if (peer.sameBook) {
            continueAt.current = peer.page;
            comparison?.close();
        } else if (peer.paper) onOpenReference?.(peer.paper.id, peer.page);
    };
    const outlineVisible = outlineOpen && activeSession.status !== 'error';
    const activeDocumentInfo = documentInfo?.sessionId === activeSession.id ? documentInfo : null;
    const goToAdjacentPage = (delta: number) => {
        const nextPage = Math.max(1, activeSession.page + delta);
        const capped =
            activeSession.totalPages != null ? Math.min(activeSession.totalPages, nextPage) : nextPage;
        if (capped !== activeSession.page) jumpToPage(capped);
    };

    return (
        <ReaderWorkspace
            toolbar={
                <ReaderToolbar
                    themeSwitcher={themeSwitcher}
                    compareButtonRef={compareButton}
                    onToggleCompare={comparison ? toggleComparison : undefined}
                    comparisonActions={split ? <ComparisonActions {...split}/> : undefined}
                    activeSession={activeSession}
                    searchText={searchText}
                    searchState={searchState}
                    searchInputRef={searchInputRef}
                    pageInput={pageInput}
                    sidebarOpen={sidebarOpen}
                    outlineOpen={outlineVisible}
                    outlineButtonRef={outlineButton}
                    onToggleOutline={() => {
                        if (!outlineOpen) outline?.load();
                        setOutlineOpen(open => !open);
                    }}
                    documentInfoOpen={documentInfoOpen}
                    documentInfoButtonRef={documentInfoButton}
                    onToggleDocumentInfo={() => {
                        readerAi?.setOpen(false);
                        setDocumentInfoOpen((open) => !open);
                    }}
                    aiOpen={readerAi?.open}
                    aiButtonRef={aiButton}
                    onToggleAi={readerAi ? () => {
                        setDocumentInfoOpen(false);
                        readerAi.setOpen(!readerAi.open);
                    } : undefined}
                    onSearchTextChange={setSearchText}
                    onPageInputChange={setPageInput}
                    onSearchCompositionChange={setSearchComposing}
                    onSearchNext={() => activeViewerController.searchNext()}
                    onSearchPrevious={() => activeViewerController.searchPrevious()}
                    onJumpToPage={() => {
                        const page = Number(pageInput);
                        if (Number.isSafeInteger(page) && page > 0) jumpToPage(page);
                    }}
                    onPagePrevious={() => goToAdjacentPage(-1)}
                    onPageNext={() => goToAdjacentPage(1)}
                    onToggleSidebar={() => setSidebarOpen((open) => !open)}
                    onAddBookmark={addBookmarkForActivePage}
                    onAddNote={addPageNote}
                    isFavorite={activeSessionIsFavorite}
                    onToggleFavorite={handleToggleActiveFavorite}
                    onOpenPreferences={() => openSettingsWorkspace()}
                />
            }
            outlineDrawer={
                <PdfOutlineDrawer
                    key={`outline:${activeSession.id}`}
                    open={outlineVisible}
                    documentTitle={activeSession.title}
                    items={activeDocumentInfo?.outline}
                    error={activeDocumentInfo?.outlineError}
                    currentPage={activeSession.page}
                    pageCount={activeDocumentInfo?.pageCount ?? activeSession.totalPages}
                    outline={outline}
                    onJumpToPage={jumpToActiveDocumentPage}
                    onClose={() => {
                        setOutlineOpen(false);
                        outlineButton.current?.focus();
                    }}
                />
            }
            leftPanel={sidebarOpen ? (
                <ReaderLeftPanel activeSession={activeSession}>
                    <AnnotationPanel
                        bookmarks={activeBookmarks}
                        annotations={activeAnnotations}
                        target={selectedAnnotation}
                        tags={availableTags}
                        onJumpToPage={jumpToActiveDocumentPage}
                        currentPage={activeSession.page}
                        onAddBookmark={addBookmarkForActivePage}
                        onDeleteBookmark={deleteBookmark}
                        onRenameBookmark={renameBookmark}
                        onAddNote={addPageNote}
                        onSelectAnnotation={setSelectedAnnotationId}
                        onSaveNote={handleSaveAnnotationNote}
                        onToggleTag={handleToggleAnnotationTag}
                        onDeleteAnnotation={id => deleteAnnotationForDocument(activeSession.documentKey, id)}
                        onImportAnnotations={json => importAnnotationsForDocument(activeSession.documentKey, json)}
                    />
                </ReaderLeftPanel>
            ) : null}
            viewer={
                <div className={state ? 'reader-spread is-comparing' : 'reader-spread'}
                     data-swapped={state?.swapped}
                     style={state ? {gridTemplateColumns: `minmax(0, ${state.split}fr) 12px minmax(0, ${100 - state.split}fr)`} : undefined}>
                    <section className="viewer-surface" ref={primaryViewport} aria-label="PDF viewer surface"
                             onWheel={event => {
                                 if (state && (event.metaKey || event.ctrlKey)) comparison?.update({primaryFit: null});
                                 handleViewerWheel(event);
                             }}>
                        {viewerContent}
                    </section>
                    {split && comparison && <ComparePane {...split} primaryRef={primaryViewport}
                        primaryTitle={library?.getPaper(primaryId)?.metadata.title || activeSession.title}
                        primaryAnnotations={activeAnnotations}
                        primaryZoom={split.state.primaryZoom ?? activeSession.zoom} renderer={viewerRenderer}
                        onJump={jumpToPage} onPick={() => setPicking(true)} onClose={comparison.close}
                        onOpenReference={peer.sameBook || (peer.paper && onOpenReference) ? readReference : undefined}/>}
                    {picking && comparison && <Suspense fallback={<p className="compare-picker-loading" role="status">正在载入文献列表…</p>}>
                        <ComparePaperPicker papers={papers} otherId={primaryId} currentId={peer.paper?.id ?? ''}
                            openIds={sessions.flatMap(session => session.source.kind === 'library' ? [session.source.paperId] : [])}
                            onClose={() => setPicking(false)}
                            onCompareCurrent={!primaryId ? () => {
                                comparison.select({kind: 'current'});
                                setPicking(false);
                            } : undefined}
                            onSelect={paperId => {
                                comparison.select(paperId === primaryId ? {kind: 'current'} : {kind: 'paper', paperId});
                                setPicking(false);
                            }}
                            onSelectFile={file => {
                                comparison.select({kind: 'file', file});
                                setPicking(false);
                            }}/>
                    </Suspense>}
                </div>
            }
            documentInfoDrawer={documentInfoOpen ? (
                <ReaderDocumentInfoDrawer
                    key={`info:${activeSession.id}`}
                    activeSession={activeSession}
                    documentInfo={activeDocumentInfo}
                    documentRecord={documentRecord}
                    isFavorite={activeSessionIsFavorite}
                    onJumpToPage={jumpToActiveDocumentPage}
                    onToggleFavorite={handleToggleActiveFavorite}
                    onClose={() => {
                        setDocumentInfoOpen(false);
                        documentInfoButton.current?.focus();
                    }}
                />
            ) : null}
            aiDrawer={readerAi?.open ? readerAi.render(() => {
                readerAi.setOpen(false);
                aiButton.current?.focus({preventScroll: true});
            }) : null}
            statusBar={<ReaderStatusBar activeSession={activeSession} controller={activeViewerController}
                                        comparisonOffset={state?.pageOffset}/>}
        />
    );
}
