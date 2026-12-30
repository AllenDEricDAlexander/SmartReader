import {useLayoutEffect, useMemo, useRef, useState} from 'react';
import {pdfBlob} from '../cache/pdfResources';
import {errorMessage, type LibraryService} from '../library/libraryService';
import type {ComparisonControls, ReferenceSource} from '../reader/hooks/useReaderComparisons';
import {useStableCallback} from '../reader/hooks/useStableCallback';
import {ViewerController} from '../viewer/viewerController';
import type {ViewerProgress, ViewerSource} from '../viewer/viewerTypes';

type ReferenceLoad = {
    reference: ReferenceSource;
    source: ViewerSource | null;
    pageCount: number | null;
    error?: string;
};

/** The primary PDF stays in the reader. This hook owns only the temporary reference viewer. */
export function useComparePane(library?: LibraryService, comparison?: ComparisonControls, primaryId?: string) {
    const [load, setLoad] = useState<ReferenceLoad>();
    const generation = useRef(0);
    const controller = useMemo(() => new ViewerController(), []);
    const state = comparison?.state;
    const reference = state?.reference;
    const sameBook = reference?.kind === 'current';
    const primaryUrl = sameBook ? comparison?.currentUrl : undefined;
    const paperId = sameBook ? primaryId : reference?.kind === 'paper' ? reference.paperId : undefined;
    const paper = paperId ? library?.getPaper(paperId) : undefined;
    const available = paperId ? Boolean(paper) : sameBook || reference?.kind === 'file';
    const current = load?.reference === reference && available ? load : undefined;
    const error = current?.error;
    const restore = useStableCallback(() => ({page: state?.referencePage ?? 1, zoom: state?.referenceZoom ?? 1}));
    const close = comparison?.close;
    const update = comparison?.update;

    useLayoutEffect(() => {
        if (!reference) {
            setLoad(undefined);
            return;
        }
        if (!available) {
            close?.();
            return;
        }
        if (error) return;
        if (sameBook && !primaryUrl) return;
        const sessionId = `reference:${++generation.current}`;
        let active = true;
        let ownedUrl: string | undefined;
        const release = () => {
            active = false;
            controller.clear();
            if (ownedUrl) URL.revokeObjectURL(ownedUrl);
            ownedUrl = undefined;
        };
        const unsubscribe = paperId && library ? library.onLocked(ids => {
            if (!ids.includes(paperId)) return;
            release();
            close?.();
        }) : undefined;
        const start = async () => {
            if (!active) return;
            // A second view of the same book borrows the live reader URL. The
            // main session remains its only owner, including during a vault lock.
            let url = primaryUrl;
            if (reference.kind !== 'current') {
                let blob: Blob;
                if (reference.kind === 'file') blob = reference.file;
                else {
                    const id = reference.paperId;
                    if (!library?.getPaper(id)) throw new Error('对照文献不可用，请重新选择。');
                    const token = library.captureAccess();
                    const bytes = await library.readPdf(id);
                    if (!active) return;
                    if (!library.canAccess(id, token)) throw new Error('文献访问状态已变化，请重新选择。');
                    blob = pdfBlob(bytes);
                }
                ownedUrl = URL.createObjectURL(blob);
                url = ownedUrl;
            }
            if (!url) return;
            setLoad({reference, source: {url, sessionId, restore: restore()}, pageCount: null});
        };
        void Promise.resolve().then(start).catch((failure: unknown) => {
            if (active) {
                setLoad({reference, source: null, pageCount: null, error: errorMessage(failure)});
                update?.({pageOffset: null});
            }
        });
        return () => {
            unsubscribe?.();
            release();
        };
    }, [reference, controller, library, paperId, primaryUrl, sameBook, available, close, update, error, restore]);

    const progress = useStableCallback(({sessionId, page, totalPages, zoom}: ViewerProgress) => {
        if (!current?.source || current.source.sessionId !== sessionId) return;
        if (totalPages && totalPages !== current.pageCount) setLoad({...current, pageCount: totalPages});
        update?.({referencePage: page, referenceZoom: zoom});
    });
    const fail = useStableCallback((sessionId: string, message: string) => {
        if (current?.source?.sessionId !== sessionId) return;
        setLoad({...current, source: null, pageCount: null, error: message || 'PDF 加载失败，请重试。'});
        update?.({pageOffset: null});
    });

    return {
        paper, sameBook, controller, source: current?.source, page: state?.referencePage ?? 1,
        pageCount: current?.pageCount ?? null, ready: Boolean(current?.source && current.pageCount),
        error, progress, fail, retry: () => setLoad(undefined),
    };
}

export type ReferenceViewer = ReturnType<typeof useComparePane>;
