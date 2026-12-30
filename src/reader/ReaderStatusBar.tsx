import type {DocumentSession} from '../documents/documentModels';
import type {ViewerActions} from '../viewer/viewerController';
import {ViewControls} from '../viewer/ViewControls';
import {maxZoom, minZoom} from '../viewer/zoomLevels';

type ReaderStatusBarProps = {
    activeSession: DocumentSession | null;
    controller: ViewerActions;
    comparisonOffset?: number | null;
};

export function ReaderStatusBar({activeSession, controller, comparisonOffset}: ReaderStatusBarProps) {
    const sourceLabel =
        activeSession?.source.kind === 'library' ? '本地文献库' : activeSession?.source.kind === 'desktop-path' ? '本地文件' : activeSession ? '浏览器文件' : '无文档';
    const pageLabel = activeSession
        ? `第 ${activeSession.page}${activeSession.totalPages ? ` / ${activeSession.totalPages}` : ''} 页`
        : '—';
    const progressLabel = activeSession ? `进度 ${Math.round(activeSession.progress * 100)}%` : '—';

    return (
        <footer className="reader-status-bar" aria-label="阅读状态">
            <div className="reader-status-details">
                <span className="status-pill">{comparisonOffset !== undefined ? '主文献' : sourceLabel}</span>
                <span>{progressLabel}</span>
                <span>{pageLabel}</span>
                {activeSession && activeSession.source.kind !== 'desktop-path' && activeSession.source.kind !== 'library' ? (
                    <span>浏览器打开不跨重启恢复</span>
                ) : null}
            </div>
            {comparisonOffset !== undefined ? <div className="compare-status" role="status">
                <span>查找与批注用于主文献</span>
                <strong>{comparisonOffset === null ? '独立翻页' : comparisonOffset === 0 ? '同页联动'
                    : `对照文献偏移 ${comparisonOffset > 0 ? '+' : '−'}${Math.abs(comparisonOffset)} 页`}</strong>
            </div> : <ViewControls
                key={activeSession?.id}
                label="阅读"
                scale={activeSession?.zoom ?? 1}
                disabled={!activeSession || activeSession.status !== 'ready'}
                canZoomIn={(activeSession?.zoom ?? 1) < maxZoom}
                canZoomOut={(activeSession?.zoom ?? 1) > minZoom}
                onZoomIn={() => controller.zoomIn()}
                onZoomOut={() => controller.zoomOut()}
                onSelectScale={(scale) => controller.zoomTo(scale)}
                onFitWidth={() => controller.fitWidth()}
                onFitPage={() => controller.fitPage()}
            />}
        </footer>
    );
}
