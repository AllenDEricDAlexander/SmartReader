import {type ComponentType, useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react';
import type {AnnotationKey, AnnotationTarget, ReaderAnnotation} from '../annotations/annotationModels';
import type {ViewerController} from './viewerController';
import type {
    ViewerDocumentInfo, ViewerHighlightSelection, ViewerLoadError, ViewerProgress,
    ViewerRestoreState, ViewerSearchState, ViewerSource,
} from './viewerTypes';

export type PdfRendererProps = {
    fileUrl: string;
    annotations: ReaderAnnotation[];
    annotationTarget?: AnnotationTarget | null;
    onOpenAnnotation?(id: AnnotationKey): void;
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
    annotationTarget?: AnnotationTarget | null;
    onOpenAnnotation?(id: AnnotationKey): void;
    onHighlightSelection?(selection: ViewerHighlightSelection): void;
    onProgressChange(progress: ViewerProgress): void;
    loadingTimeoutMs?: number;
    onLoadError?(error: ViewerLoadError): void;
    onSearchStateChange?(state: ViewerSearchState): void;
    onDocumentInfo?(info: ViewerDocumentInfo): void;
    controller?: ViewerController;
    renderer?: PdfRenderer;
};

export type PdfEngineProps = PdfRendererProps & {
    restore?: ViewerRestoreState;
    controller?: ViewerController;
    onPasswordRequired(): void;
    onDocumentInfo(info: ViewerDocumentInfo): void;
    sessionId: string;
};

type SessionProps = Omit<PdfViewerBridgeProps, 'renderer'> & {
    engine: {render: PdfRenderer} | {Viewer: ComponentType<PdfEngineProps>};
};

/** Each source owns its own timeout, progress and late-callback guards, regardless of the renderer. */
export function PdfViewerSession({source, ...props}: SessionProps) {
    if (!source) return <div className="viewer-empty">No PDF selected</div>;
    return <ActivePdfViewerSession {...props} key={`${source.sessionId}:${source.url}`} source={source}/>;
}

function ActivePdfViewerSession({
    source, annotations = [], annotationTarget, onOpenAnnotation, onHighlightSelection, onProgressChange,
    loadingTimeoutMs = 15000, onLoadError, onSearchStateChange, onDocumentInfo, controller, engine,
}: SessionProps & {source: ViewerSource}) {
    const customRenderer = 'render' in engine ? engine.render : null;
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
        if (!customRenderer || !controller) {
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
    }, [controller, customRenderer, reportZoom]);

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

    const rendering: PdfRendererProps = {
        fileUrl: source.url,
        annotations,
        annotationTarget,
        onOpenAnnotation,
        onHighlightSelection: onHighlightSelection ? reportSelection : undefined,
        onPageChange: reportPage,
        onZoomChange: reportZoom,
        onLoadError: handleLoadError,
        onSearchStateChange: reportSearch,
    };
    if ('render' in engine) return engine.render(rendering);
    const {Viewer} = engine;
    return <Viewer {...rendering}
                   restore={source.restore}
                   controller={controller}
                   onPasswordRequired={handlePasswordRequired}
                   onDocumentInfo={reportInfo}
                   sessionId={source.sessionId}/>;
}
