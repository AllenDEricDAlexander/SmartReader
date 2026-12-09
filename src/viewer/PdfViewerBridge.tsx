import {
    getDocument,
    GlobalWorkerOptions,
    PasswordResponses,
    type PDFDocumentLoadingTask,
    type PDFDocumentProxy,
} from 'pdfjs-dist';
import {EventBus, PDFFindController, PDFLinkService, PDFViewer,} from 'pdfjs-dist/web/pdf_viewer.mjs';
import 'pdfjs-dist/web/pdf_viewer.css';
import {type CSSProperties, memo, useCallback, useEffect, useId, useLayoutEffect, useRef, useState,} from 'react';
import {createPortal} from 'react-dom';
import {annotationColors, defaultAnnotationColor, type ReaderAnnotation,} from '../annotations/annotationModels';
import {pdfDocumentAssets} from '../platform/pdfAssets';
import {PdfPasswordPrompt} from './PdfPasswordPrompt';
import {loadPdfOutline, type PdfOutlineDocument} from './pdfOutline';
import {readPdfPageText} from './pdfPageText';
import {attachPagePreview, PdfPagePreviewCache, previewCacheKey, removePagePreview,} from './pdfPreviewCache';
import {PdfSearchAdapter} from './pdfSearchAdapter';
import {type PageSelectionSnapshot, readViewerSelection} from './pdfSelection';
import type {ViewerController} from './viewerController';
import {
    defaultSearchOptions,
    type ViewerDocumentInfo,
    type ViewerHighlightSelection,
    type ViewerLoadError,
    type ViewerProgress,
    type ViewerRestoreState,
    type ViewerSearchState,
    type ViewerSelectionKind,
    type ViewerSource,
} from './viewerTypes';
import {maxZoom, minZoom} from './zoomLevels';

type PdfDocumentMetadataInfo = {
    PDFFormatVersion?: string;
    Title?: string;
    Author?: string;
    Subject?: string;
    Keywords?: string;
    Creator?: string;
    Producer?: string;
};

type PdfBridgeDocument = PDFDocumentProxy & PdfOutlineDocument;

export type PdfRendererProps = {
    fileUrl: string;
    annotations: ReaderAnnotation[];
    onHighlightSelection?(selection: ViewerHighlightSelection): void;
    onPageChange(page: number, totalPages: number | null): void;
    onZoomChange(zoom: number): void;
    onLoadError?(error: ViewerLoadError): void;
    onSearchStateChange?(state: ViewerSearchState): void;
};

export type PdfRenderer = (props: PdfRendererProps) => JSX.Element;

export type PdfViewerBridgeProps = {
    source: ViewerSource | null;
    annotations?: ReaderAnnotation[];
    onHighlightSelection?(selection: ViewerHighlightSelection): void;
    onProgressChange(progress: ViewerProgress): void;
    loadingTimeoutMs?: number;
    onLoadError?(error: ViewerLoadError): void;
    onSearchStateChange?(state: ViewerSearchState): void;
    onDocumentInfo?(info: ViewerDocumentInfo): void;
    controller?: ViewerController;
    renderer?: PdfRenderer;
};

export function PdfViewerBridge({
                                    source,
                                    annotations = [],
                                    onHighlightSelection,
                                    onProgressChange,
                                    loadingTimeoutMs = 15000,
                                    onLoadError,
                                    onSearchStateChange,
                                    onDocumentInfo,
                                    controller,
                                    renderer,
                                }: PdfViewerBridgeProps) {
    if (!source) {
        return <div className="viewer-empty">No PDF selected</div>;
    }

    return (
        <ActivePdfViewerBridge
            key={`${source.sessionId}:${source.url}`}
            source={source}
            annotations={annotations}
            controller={controller}
            renderer={renderer}
            onHighlightSelection={onHighlightSelection}
            onProgressChange={onProgressChange}
            loadingTimeoutMs={loadingTimeoutMs}
            onLoadError={onLoadError}
            onSearchStateChange={onSearchStateChange}
            onDocumentInfo={onDocumentInfo}
        />
    );
}

function ActivePdfViewerBridge({
                                   source,
                                   annotations,
                                   onHighlightSelection,
                                   onProgressChange,
                                   loadingTimeoutMs,
                                   onLoadError,
                                   onSearchStateChange,
                                   onDocumentInfo,
                                   controller,
                                   renderer,
                               }: {
    source: ViewerSource;
    annotations: ReaderAnnotation[];
    onHighlightSelection?(selection: ViewerHighlightSelection): void;
    onProgressChange(progress: ViewerProgress): void;
    loadingTimeoutMs: number;
    onLoadError?(error: ViewerLoadError): void;
    onSearchStateChange?(state: ViewerSearchState): void;
    onDocumentInfo?(info: ViewerDocumentInfo): void;
    controller?: ViewerController;
    renderer?: PdfRenderer;
}) {
    const alive = useRef(true);
    const callbacks = useRef({onHighlightSelection, onSearchStateChange, onDocumentInfo});
    useLayoutEffect(() => {
        alive.current = true;
        return () => {
            alive.current = false;
        };
    }, []);
    useLayoutEffect(() => {
        callbacks.current = {onHighlightSelection, onSearchStateChange, onDocumentInfo};
    }, [onHighlightSelection, onSearchStateChange, onDocumentInfo]);

    const reportSelection = useCallback((selection: ViewerHighlightSelection) => {
        if (alive.current) callbacks.current.onHighlightSelection?.(selection);
    }, []);
    const reportSearch = useCallback((state: ViewerSearchState) => {
        if (alive.current) callbacks.current.onSearchStateChange?.(state);
    }, []);
    const reportInfo = useCallback((info: ViewerDocumentInfo) => {
        if (alive.current) callbacks.current.onDocumentInfo?.(info);
    }, []);

    const currentPageRef = useRef(1);
    const totalPageCountRef = useRef<number | null>(null);
    const currentZoomRef = useRef(source.restore?.zoom ?? 1);
    const hasReportedLoadRef = useRef(false);
    const onLoadErrorRef = useRef(onLoadError);
    const onProgressChangeRef = useRef(onProgressChange);
    const [loadError, setLoadError] = useState<ViewerLoadError | null>(null);

    useEffect(() => {
        onLoadErrorRef.current = onLoadError;
        onProgressChangeRef.current = onProgressChange;
    }, [onLoadError, onProgressChange]);

    useLayoutEffect(() => {
        currentPageRef.current = 1;
        totalPageCountRef.current = null;
        currentZoomRef.current = source.restore?.zoom ?? 1;
        hasReportedLoadRef.current = false;
        setLoadError(null);
    }, [source.sessionId, source.url]);

    const handleLoadError = useCallback((error: ViewerLoadError) => {
        if (!alive.current) return;
        hasReportedLoadRef.current = true;
        setLoadError(error);
        onLoadErrorRef.current?.(error);
    }, []);

    // A document asking for a password has responded — it is waiting on the user,
    // not hung. Without this the watchdog fires while the password is being typed.
    const handlePasswordRequired = useCallback(() => {
        hasReportedLoadRef.current = true;
    }, []);

    useEffect(() => {
        const timeoutId = window.setTimeout(() => {
            if (hasReportedLoadRef.current) {
                return;
            }

            handleLoadError({
                status: 'timeout',
                message: 'PDF loading timed out',
            });
        }, loadingTimeoutMs);

        return () => window.clearTimeout(timeoutId);
    }, [source.sessionId, source.url, loadingTimeoutMs, handleLoadError]);

    const reportProgress = useCallback(() => {
        if (!alive.current) return;
        onProgressChangeRef.current({
            sessionId: source.sessionId,
            page: currentPageRef.current,
            totalPages: totalPageCountRef.current,
            zoom: currentZoomRef.current,
        });
    }, [source.sessionId]);

    const reportPage = useCallback(
        (page: number, totalPages: number | null) => {
            hasReportedLoadRef.current = true;
            currentPageRef.current = page;
            totalPageCountRef.current = totalPages;
            reportProgress();
        },
        [reportProgress],
    );

    const reportZoom = useCallback(
        (zoom: number) => {
            hasReportedLoadRef.current = true;
            currentZoomRef.current = zoom;
            reportProgress();
        },
        [reportProgress],
    );

    useEffect(() => {
        if (!renderer || !controller) {
            return undefined;
        }

        controller.bind({
            jumpToPage: () => undefined,
            openSearch: () => undefined,
            search: () => undefined,
            searchNext: () => undefined,
            searchPrevious: () => undefined,
            jumpToMatch: () => undefined,
            zoomIn: () => undefined,
            zoomOut: () => undefined,
            zoomTo: reportZoom,
            fitWidth: () => undefined,
            fitPage: () => undefined,
        });

        return () => controller.clear();
    }, [controller, renderer, reportZoom]);

    if (loadError) {
        const isTimeout = loadError.status === 'timeout';

        return (
            <section className="viewer-load-error" role="alert">
                <h2>{isTimeout ? 'PDF loading timed out' : 'PDF failed to load'}</h2>
                <p>
                    {isTimeout
                        ? 'The PDF viewer did not finish loading this document.'
                        : loadError.message}
                </p>
            </section>
        );
    }

    if (renderer) {
        return renderer({
            fileUrl: source.url,
            annotations,
            onHighlightSelection: onHighlightSelection ? reportSelection : undefined,
            onPageChange: reportPage,
            onZoomChange: reportZoom,
            onLoadError: handleLoadError,
            onSearchStateChange: reportSearch,
        });
    }

    return (
        <PdfJsViewer
            fileUrl={source.url}
            restore={source.restore}
            annotations={annotations}
            controller={controller}
            onHighlightSelection={onHighlightSelection ? reportSelection : undefined}
            onPageChange={reportPage}
            onZoomChange={reportZoom}
            onLoadError={handleLoadError}
            onPasswordRequired={handlePasswordRequired}
            onDocumentInfo={reportInfo}
            sessionId={source.sessionId}
            onSearchStateChange={reportSearch}
        />
    );
}

const PREVIEW_WINDOW_BEHIND = 2;
const PREVIEW_WINDOW_AHEAD = 4;

const PdfJsViewer = memo(function PdfJsViewer({
                                                  fileUrl,
                                                  restore,
                                                  annotations,
                                                  onHighlightSelection,
                                                  controller,
                                                  onPageChange,
                                                  onZoomChange,
                                                  onLoadError,
                                                  onPasswordRequired,
                                                  onDocumentInfo,
                                                  sessionId,
                                                  onSearchStateChange,
                                              }: PdfRendererProps & {
    restore?: ViewerRestoreState;
    controller?: ViewerController;
    onLoadError?(error: ViewerLoadError): void;
    onPasswordRequired?(): void;
    onDocumentInfo?(info: ViewerDocumentInfo): void;
    sessionId: string;
}) {
    const eyeCareFilterId = `pdf-eye-care-${useId().replace(/:/g, '')}`;
    const containerRef = useRef<HTMLDivElement | null>(null);
    const viewerRef = useRef<HTMLDivElement | null>(null);
    const previewCacheRef = useRef(new PdfPagePreviewCache());
    const scaleRef = useRef(restore?.zoom ?? 1);

    const [loadPercentage, setLoadPercentage] = useState(0);
    const [isDocumentReady, setIsDocumentReady] = useState(false);
    const [passwordPrompt, setPasswordPrompt] = useState<{
        status: 'required' | 'wrong';
        submit(password: string): void;
    } | null>(null);
    const [pageElements, setPageElements] = useState<Map<number, HTMLElement>>(() => new Map());
    const [pendingSelection, setPendingSelection] = useState<PageSelectionSnapshot | null>(null);

    const onSearchStateChangeRef = useRef(onSearchStateChange);
    const onHighlightSelectionRef = useRef(onHighlightSelection);
    const onPageChangeRef = useRef(onPageChange);
    const onZoomChangeRef = useRef(onZoomChange);
    const onLoadErrorRef = useRef(onLoadError);
    const onPasswordRequiredRef = useRef(onPasswordRequired);
    const onDocumentInfoRef = useRef(onDocumentInfo);
    const restoreRef = useRef(restore);

    useEffect(() => {
        onSearchStateChangeRef.current = onSearchStateChange;
        onHighlightSelectionRef.current = onHighlightSelection;
        onPageChangeRef.current = onPageChange;
        onZoomChangeRef.current = onZoomChange;
        onLoadErrorRef.current = onLoadError;
        onPasswordRequiredRef.current = onPasswordRequired;
        onDocumentInfoRef.current = onDocumentInfo;
        restoreRef.current = restore;
    }, [
        onSearchStateChange,
        onHighlightSelection,
        onPageChange,
        onZoomChange,
        onLoadError,
        onPasswordRequired,
        onDocumentInfo,
        restore,
    ]);

    const reportDocumentInfo = useCallback(
        async (doc: PdfBridgeDocument, isDisposed: () => boolean) => {
            if (!onDocumentInfoRef.current || isDisposed()) {
                return;
            }

            let info: PdfDocumentMetadataInfo = {};
            const outline = loadPdfOutline(doc)
                .then((items) => ({outline: items}))
                .catch(() => ({
                    outline: [],
                    outlineError: 'PDF 目录读取失败，请重新打开文档。',
                }));

            try {
                info = ((await doc.getMetadata())?.info ?? {}) as PdfDocumentMetadataInfo;
            } catch {
                info = {};
            }

            const resolvedOutline = await outline;
            if (isDisposed()) {
                return;
            }

            onDocumentInfoRef.current({
                sessionId,
                pageCount: doc.numPages,
                pdfVersion: info.PDFFormatVersion ?? null,
                title: info.Title ?? null,
                author: info.Author ?? null,
                subject: info.Subject ?? null,
                keywords: info.Keywords ?? null,
                creator: info.Creator ?? null,
                producer: info.Producer ?? null,
                ...resolvedOutline,
            });
        },
        [sessionId],
    );

    useEffect(() => {
        const container = containerRef.current;
        const viewer = viewerRef.current;
        if (!container || !viewer) {
            return undefined;
        }

        if (!GlobalWorkerOptions.workerSrc) {
            GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';
        }

        let disposed = false;
        const docKey = `${sessionId}:${fileUrl}`;
        const previewCache = previewCacheRef.current;
        let pdfDocument: PdfBridgeDocument | null = null;
        let loadingTask: PDFDocumentLoadingTask | null = null;
        const pageTexts = new Map<number, Promise<string>>();

        setIsDocumentReady(false);
        setLoadPercentage(0);
        setPasswordPrompt(null);
        setPendingSelection(null);
        setPageElements(new Map());
        scaleRef.current = restoreRef.current?.zoom ?? 1;

        const eventBus = new EventBus();
        const linkService = new PDFLinkService({eventBus});
        const findController = new PDFFindController({linkService, eventBus});
        const pdfViewer = new PDFViewer({
            container,
            viewer,
            eventBus,
            linkService,
            findController,
            removePageBorders: false,
        });
        linkService.setViewer(pdfViewer);

        const searchAdapter = new PdfSearchAdapter(
            eventBus,
            findController,
            pdfViewer,
            (state) => {
                if (!disposed) {
                    onSearchStateChangeRef.current?.(state);
                }
            },
        );

        const warmPreviewsAround = (centerPage: number) => {
            if (disposed || !pdfDocument) {
                return;
            }
            const start = Math.max(1, centerPage - PREVIEW_WINDOW_BEHIND);
            const end = Math.min(pdfDocument.numPages, centerPage + PREVIEW_WINDOW_AHEAD);

            for (let pageNumber = start; pageNumber <= end; pageNumber += 1) {
                const pageView = pdfViewer.getPageView(pageNumber - 1);
                const pageDiv: HTMLElement | undefined = pageView?.div;
                if (!pageDiv || pageDiv.querySelector('.canvasWrapper > canvas')) {
                    continue;
                }
                const rotation = pageView?.rotation ?? 0;
                const key = previewCacheKey(docKey, pageNumber, rotation);
                const cached = previewCache.get(key);
                if (cached) {
                    attachPagePreview(pageDiv, cached);
                    continue;
                }
                void previewCache.renderPreview(pdfDocument, docKey, pageNumber, rotation).then((canvas) => {
                    if (disposed || !canvas) {
                        return;
                    }
                    const latestDiv: HTMLElement | undefined = pdfViewer.getPageView(pageNumber - 1)?.div;
                    if (latestDiv && !latestDiv.querySelector('.canvasWrapper > canvas')) {
                        attachPagePreview(latestDiv, canvas);
                    }
                });
            }
        };

        const syncPageElements = () => {
            if (disposed) {
                return;
            }
            const next = new Map<number, HTMLElement>();
            viewer.querySelectorAll<HTMLElement>('.page[data-page-number]').forEach((el) => {
                const pageNumber = Number.parseInt(el.dataset.pageNumber ?? '', 10);
                if (Number.isInteger(pageNumber) && pageNumber >= 1) {
                    next.set(pageNumber, el);
                }
            });
            setPageElements(next);
        };

        const handlePagesInit = () => {
            if (disposed || !pdfDocument) {
                return;
            }
            const initialRestore = restoreRef.current;
            const targetScale = initialRestore?.zoom ?? 1;
            const clampedScale = Math.max(minZoom, Math.min(maxZoom, targetScale));
            scaleRef.current = clampedScale;
            pdfViewer.currentScale = clampedScale;

            const targetPage = Math.max(1, Math.min(initialRestore?.page ?? 1, pdfDocument.numPages));
            if (pdfViewer.currentPageNumber !== targetPage) {
                pdfViewer.currentPageNumber = targetPage;
            }

            syncPageElements();
            onPageChangeRef.current(targetPage, pdfDocument.numPages);
            onZoomChangeRef.current(pdfViewer.currentScale || clampedScale);
            warmPreviewsAround(targetPage);
        };

        const handlePageChanging = (event: { pageNumber: number }) => {
            if (disposed || !pdfDocument) {
                return;
            }
            syncPageElements();
            onPageChangeRef.current(event.pageNumber, pdfDocument.numPages);
            warmPreviewsAround(event.pageNumber);
        };

        const handleScaleChanging = (event: { scale: number }) => {
            if (disposed) {
                return;
            }
            scaleRef.current = event.scale;
            onZoomChangeRef.current(event.scale);
        };

        const handlePageRendered = (event: {
            pageNumber: number;
            source?: { div?: HTMLElement; canvas?: HTMLCanvasElement; rotation?: number };
        }) => {
            if (disposed) {
                return;
            }
            const pageDiv = event.source?.div;
            if (pageDiv) {
                removePagePreview(pageDiv);
                setPageElements((prev) => {
                    if (prev.get(event.pageNumber) === pageDiv) {
                        return prev;
                    }
                    const next = new Map(prev);
                    next.set(event.pageNumber, pageDiv);
                    return next;
                });
            }
            const renderedCanvas = event.source?.canvas;
            if (renderedCanvas) {
                const key = previewCacheKey(docKey, event.pageNumber, event.source?.rotation ?? 0);
                previewCache.captureFromCanvas(key, renderedCanvas);
            }
        };

        eventBus.on('pagesinit', handlePagesInit);
        eventBus.on('pagechanging', handlePageChanging);
        eventBus.on('scalechanging', handleScaleChanging);
        eventBus.on('pagerendered', handlePageRendered);

        if (controller) {
            controller.bind({
                async readPageText(requestedSession, page) {
                    if (disposed || !pdfDocument || requestedSession !== sessionId) {
                        throw new Error('PDF 阅读器尚未准备好读取正文。');
                    }
                    let text = pageTexts.get(page);
                    if (!text) {
                        text = pdfDocument.getPage(page).then(readPdfPageText).catch((error: unknown) => {
                            pageTexts.delete(page);
                            throw error;
                        });
                        pageTexts.set(page, text);
                    }
                    return text;
                },
                jumpToPage: (page) => {
                    if (!pdfDocument) return;
                    const clamped = Math.max(1, Math.min(page, pdfDocument.numPages));
                    pdfViewer.currentPageNumber = clamped;
                },
                openSearch: () => undefined,
                search: (keyword, options = defaultSearchOptions) => {
                    searchAdapter.search(keyword, options);
                },
                searchNext: () => searchAdapter.searchNext(),
                searchPrevious: () => searchAdapter.searchPrevious(),
                jumpToMatch: (index) => searchAdapter.jumpToMatch(index),
                zoomIn: () => {
                    if (scaleRef.current < maxZoom) {
                        const nextScale = Math.min(maxZoom, Number((scaleRef.current + 0.1).toFixed(2)));
                        pdfViewer.currentScale = nextScale;
                    }
                },
                zoomOut: () => {
                    if (scaleRef.current > minZoom) {
                        const nextScale = Math.max(minZoom, Number((scaleRef.current - 0.1).toFixed(2)));
                        pdfViewer.currentScale = nextScale;
                    }
                },
                zoomTo: (scale) => {
                    if (Number.isFinite(scale)) {
                        pdfViewer.currentScale = Math.max(minZoom, Math.min(maxZoom, scale));
                    }
                },
                fitWidth: () => {
                    pdfViewer.currentScaleValue = 'page-width';
                },
                fitPage: () => {
                    pdfViewer.currentScaleValue = 'page-fit';
                },
            });
        }

        loadingTask = getDocument({
            url: fileUrl,
            ...pdfDocumentAssets,
        });

        loadingTask.onProgress = (progress: { loaded: number; total?: number }) => {
            if (disposed) return;
            if (progress.total && progress.total > 0) {
                setLoadPercentage(Math.min(100, Math.round((progress.loaded / progress.total) * 100)));
            }
        };

        loadingTask.onPassword = (updatePassword: (password: string) => void, reason: number) => {
            if (disposed) return;
            onPasswordRequiredRef.current?.();
            setPasswordPrompt({
                status: reason === PasswordResponses.INCORRECT_PASSWORD ? 'wrong' : 'required',
                submit: (password: string) => updatePassword(password),
            });
        };

        void loadingTask.promise
            .then((doc) => {
                if (disposed) {
                    void loadingTask?.destroy().catch(() => undefined);
                    return;
                }
                pdfDocument = doc as PdfBridgeDocument;
                setPasswordPrompt(null);
                setIsDocumentReady(true);
                pdfViewer.setDocument(doc);
                linkService.setDocument(doc);
                void reportDocumentInfo(pdfDocument, () => disposed);
            })
            .catch((error: unknown) => {
                if (disposed) return;
                const message =
                    error instanceof Error && error.message ? error.message : 'PDF failed to load';
                onLoadErrorRef.current?.({status: 'error', message});
            });

        return () => {
            disposed = true;
            searchAdapter.dispose();
            controller?.clear();
            eventBus.off('pagesinit', handlePagesInit);
            eventBus.off('pagechanging', handlePageChanging);
            eventBus.off('scalechanging', handleScaleChanging);
            eventBus.off('pagerendered', handlePageRendered);
            pdfViewer.cleanup();
            previewCache.clearDoc(docKey);
            viewer.replaceChildren();
            void loadingTask?.destroy().catch(() => undefined);
        };
    }, [fileUrl, sessionId, controller, reportDocumentInfo]);

    const handleMouseUp = useCallback(() => {
        if (!onHighlightSelectionRef.current || !viewerRef.current) {
            return;
        }
        const snapshot = readViewerSelection(viewerRef.current);
        setPendingSelection(snapshot);
    }, []);

    const handleMouseDown = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
        const target = event.target as HTMLElement | null;
        if (target?.closest('.selection-markup-menu')) {
            return;
        }
        setPendingSelection(null);
    }, []);

    const selectionTargetPage = pendingSelection
        ? pageElements.get(pendingSelection.page) ?? null
        : null;

    return (
        <div
            className="pdf-viewer-bridge"
            style={{'--sr-eye-care-filter': `url("#${eyeCareFilterId}")`} as CSSProperties}
        >
            <svg className="pdf-theme-filters" width="0" height="0" aria-hidden="true" focusable="false">
                <defs>
                    <filter id={eyeCareFilterId} colorInterpolationFilters="sRGB">
                        {/* Tint the bitmap directly: white becomes #C7EDCC and black stays
                black, independently of the canvas compositor at each zoom. */}
                        <feColorMatrix
                            type="matrix"
                            values={`${199 / 255} 0 0 0 0
                0 ${237 / 255} 0 0 0
                0 0 ${204 / 255} 0 0
                0 0 0 1 0`}
                        />
                    </filter>
                </defs>
            </svg>

            {!isDocumentReady && !passwordPrompt && (
                <div className="viewer-loading" role="status">
                    Loading PDF {loadPercentage}%
                </div>
            )}

            {passwordPrompt && (
                <PdfPasswordPrompt
                    status={passwordPrompt.status}
                    onSubmit={passwordPrompt.submit}
                />
            )}

            <div
                ref={containerRef}
                className="pdf-viewer-container"
                onMouseDown={handleMouseDown}
                onMouseUp={handleMouseUp}
            >
                <div ref={viewerRef} className="pdfViewer"/>
            </div>

            {Array.from(pageElements.entries()).map(([pageNumber, pageElement]) => {
                const pageAnnotations = annotations.flatMap((annotation) =>
                    annotation.areas
                        .filter((area) => area.pageIndex === pageNumber - 1)
                        .map((area, index) => ({
                            key: `${annotation.id}-${area.pageIndex}-${area.top}-${area.left}-${index}`,
                            area,
                            color: annotation.color,
                            type: annotation.type,
                        })),
                );
                if (pageAnnotations.length === 0) {
                    return null;
                }
                return createPortal(
                    <div className="reader-highlight-layer" aria-hidden="true">
                        {pageAnnotations.map(({key, area, color, type}) => (
                            <div
                                key={key}
                                className={`reader-highlight reader-highlight-${type}`}
                                style={{
                                    left: `${area.left}%`,
                                    top: `${area.top}%`,
                                    width: `${area.width}%`,
                                    height: `${area.height}%`,
                                    ...(type === 'underline'
                                        ? {borderBottom: `2px solid ${color}`}
                                        : {background: color}),
                                }}
                            />
                        ))}
                    </div>,
                    pageElement,
                    `highlights-${pageNumber}`,
                );
            })}

            {pendingSelection && selectionTargetPage && onHighlightSelection &&
                createPortal(
                    <SelectionMarkupMenu
                        left={pendingSelection.anchor.left}
                        top={pendingSelection.anchor.top}
                        onApply={(kind, color) => {
                            onHighlightSelectionRef.current?.({
                                selectedText: pendingSelection.selectedText,
                                page: pendingSelection.page,
                                areas: pendingSelection.areas,
                                kind,
                                color,
                            });
                            window.getSelection()?.removeAllRanges();
                            setPendingSelection(null);
                        }}
                        onDismiss={() => {
                            window.getSelection()?.removeAllRanges();
                            setPendingSelection(null);
                        }}
                    />,
                    selectionTargetPage,
                    'selection-markup-menu',
                )}
        </div>
    );
});

const selectionActions: { kind: ViewerSelectionKind; label: string }[] = [
    {kind: 'highlight', label: '高亮'},
    {kind: 'underline', label: '下划线'},
    {kind: 'note', label: '笔记'},
];

function SelectionMarkupMenu({
                                 left,
                                 top,
                                 onApply,
                                 onDismiss,
                             }: {
    left: number;
    top: number;
    onApply(kind: ViewerSelectionKind, color: string): void;
    onDismiss(): void;
}) {
    const [color, setColor] = useState(defaultAnnotationColor);

    return (
        <div
            className="selection-markup-menu"
            role="group"
            aria-label="标注所选文本"
            style={{left: `${left}%`, top: `${top}%`}}
        >
            <div className="selection-markup-colors">
                {annotationColors.map((option) => (
                    <button
                        key={option.value}
                        type="button"
                        className={
                            option.value === color
                                ? 'selection-color-swatch selected'
                                : 'selection-color-swatch'
                        }
                        style={{backgroundColor: option.value}}
                        aria-label={option.label}
                        aria-pressed={option.value === color}
                        onClick={() => setColor(option.value)}
                    />
                ))}
            </div>
            <div className="selection-markup-actions">
                {selectionActions.map((action) => (
                    <button
                        key={action.kind}
                        type="button"
                        className="selection-markup-action"
                        onClick={() => onApply(action.kind, color)}
                    >
                        {action.label}
                    </button>
                ))}
                <button
                    type="button"
                    className="selection-markup-action ghost"
                    aria-label="取消标注"
                    onClick={onDismiss}
                >
                    取消
                </button>
            </div>
        </div>
    );
}
