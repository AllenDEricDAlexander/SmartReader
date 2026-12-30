import {useEffect, useState} from 'react';
import {ReaderErrorState} from '../reader/ReaderErrorState';
import {PdfViewerSession, type PdfViewerBridgeProps} from './PdfViewerSession';

export type {PdfRenderer} from './PdfViewerSession';

type ViewerModule = Pick<typeof import('./PdfViewerBridge'), 'PdfViewerBridge'>;
type LoadState = ViewerModule | 'loading' | 'error';

// Only the renderer module is shared between tabs and comparison panes. Neither
// the source URL nor any document callbacks are retained by the module cache.
export function createDeferredPdfViewer(load: () => Promise<ViewerModule>) {
    let loaded: ViewerModule | undefined;
    let pending: Promise<ViewerModule> | undefined;

    function loadModule() {
        pending ??= load().then(module => {
            loaded = module;
            return module;
        }).finally(() => {
            pending = undefined;
        });
        return pending;
    }

    function NativeViewer(props: PdfViewerBridgeProps) {
        const [state, setState] = useState<LoadState>(() => loaded ?? 'loading');

        useEffect(() => {
            if (state !== 'loading') return;
            let mounted = true;
            void loadModule().then(
                module => { if (mounted) setState(module); },
                () => { if (mounted) setState('error'); },
            );
            return () => { mounted = false; };
        }, [state]);

        if (state === 'loading') return <div className="viewer-loading" role="status">正在载入 PDF 阅读器…</div>;
        if (state === 'error') {
            return <ReaderErrorState title="无法载入 PDF 阅读器" message="请重试。如仍无法加载，请重新启动应用。"
                                     canRetry onRetry={() => setState(loaded ?? 'loading')}/>;
        }
        return <state.PdfViewerBridge {...props}/>;
    }

    return function DeferredPdfViewer({renderer, ...props}: PdfViewerBridgeProps) {
        if (!props.source) return <div className="viewer-empty">No PDF selected</div>;
        if (renderer) return <PdfViewerSession {...props} engine={{render: renderer}}/>;
        return <NativeViewer {...props}/>;
    };
}

export const DeferredPdfViewer = createDeferredPdfViewer(() => import('./PdfViewerBridge'));
