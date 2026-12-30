import {type RefObject, useEffect, useRef, useState} from 'react';
import {
    ArrowLeftRight, ArrowRightToLine, BookOpen, ChevronDown, ChevronLeft, ChevronRight, GripVertical,
    Link2, Maximize, Minus, MoveHorizontal, Plus, Unlink2, X,
} from 'lucide-react';
import type {ReaderAnnotation} from '../annotations/annotationModels';
import type {ComparisonControls, FitMode, ReaderComparison} from '../reader/hooks/useReaderComparisons';
import {ReaderErrorState} from '../reader/ReaderErrorState';
import {DeferredPdfViewer, type PdfRenderer} from '../viewer/DeferredPdfViewer';
import {maxZoom, minZoom} from '../viewer/zoomLevels';
import type {ReferenceViewer} from './useComparePane';
import {type PageControl, useLinkedPages} from './useLinkedPages';
import './compareWorkspace.css';

type Side = '左侧' | '右侧';
type SpreadProps = {
    state: ReaderComparison;
    update: ComparisonControls['update'];
    primary: PageControl;
    peer: ReferenceViewer;
};

export function ComparisonActions({state, update, primary, peer}: SpreadProps) {
    const {pageOffset, swapped} = state;
    const ready = useLinkedPages(primary, peer, pageOffset);
    return <div className="toolbar-group compare-actions" role="group" aria-label="对比操作">
        <button type="button" disabled={!ready} aria-pressed={pageOffset !== null}
                className="toolbar-text-button" aria-label="联动翻页"
                title={pageOffset === null ? '按当前页码差同步翻页，缩放仍然独立' : '取消联动，左右独立翻页'}
                onClick={() => update({pageOffset: pageOffset === null ? peer.page - primary.page : null})}>
            {pageOffset === null ? <Unlink2 size={15}/> : <Link2 size={15}/>}<span>联动翻页</span>
        </button>
        <button type="button" onClick={() => update({swapped: !swapped})} aria-label="交换左右"
                className="toolbar-text-button" title="交换左右，保留文献的页码和缩放比例">
            <ArrowLeftRight size={15}/><span>交换左右</span>
        </button>
    </div>;
}

function PaneToolbar({side, pane, zoom, fit, setFit, jump}: {
    side: Side;
    pane: PageControl;
    zoom: number;
    fit: FitMode;
    setFit(mode: FitMode): void;
    jump(page: number): void;
}) {
    const {page, pageCount, ready, controller} = pane;
    const [draft, setDraft] = useState<string | null>(null);
    const target = Number(draft ?? page);
    const valid = Number.isInteger(target) && target >= 1 && target <= (pageCount ?? 0);
    const reset = () => setDraft(null);
    const zoomBy = (direction: number) => {
        setFit(null);
        if (direction > 0) controller.zoomIn();
        else if (direction < 0) controller.zoomOut();
        else controller.zoomTo(1);
    };
    return <div className="compare-page-tools" role="group" aria-label={`${side}阅读工具`}>
        <form noValidate onSubmit={event => {
            event.preventDefault();
            if (ready && valid) jump(target);
            reset();
        }} onBlur={event => {
            if (!event.currentTarget.contains(event.relatedTarget)) reset();
        }}>
            <button type="button" aria-label={`${side}上一页`} title="上一页" disabled={!ready || page <= 1}
                    onClick={() => { reset(); jump(page - 1); }}><ChevronLeft size={16}/></button>
            <input aria-label={`${side}页码`} type="number" inputMode="numeric" min={1} max={pageCount ?? undefined}
                   title={pageCount ? `输入 1 至 ${pageCount}，按回车跳转` : '页码'} value={draft ?? (ready ? page : '')}
                   placeholder="—" disabled={!ready} aria-invalid={draft !== null && !valid}
                   onChange={event => setDraft(event.target.value)} onFocus={event => event.target.select()}
                   onMouseDown={event => {
                       if (event.button !== 0 || event.currentTarget === document.activeElement) return;
                       event.preventDefault();
                       event.currentTarget.focus();
                   }}
                   onKeyDown={event => {
                       if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                       if (event.key === 'Escape') { event.preventDefault(); reset(); }
                   }}/>
            <span>/ {ready ? pageCount : '—'}</span>
            <button type="submit" aria-label="跳转" title="跳转到输入的页码" disabled={!ready || !valid}
                    onMouseDown={event => event.preventDefault()}><ArrowRightToLine size={14}/></button>
            <button type="button" aria-label={`${side}下一页`} title="下一页" disabled={!ready || page >= (pageCount ?? 0)}
                    onClick={() => { reset(); jump(page + 1); }}><ChevronRight size={16}/></button>
        </form>
        <div>
            <button type="button" aria-label={`${side}缩小`} title="缩小" disabled={!ready || zoom <= minZoom}
                    onClick={() => zoomBy(-1)}><Minus size={15}/></button>
            <button type="button" aria-label={`${side}恢复原始大小`} title="恢复到 100%" disabled={!ready}
                    onClick={() => zoomBy(0)}>
                <output aria-label={`${side}缩放比例`}>{ready ? `${Math.round(zoom * 100)}%` : '—'}</output>
            </button>
            <button type="button" aria-label={`${side}放大`} title="放大" disabled={!ready || zoom >= maxZoom}
                    onClick={() => zoomBy(1)}><Plus size={15}/></button>
        </div>
        <div>
            <button type="button" disabled={!ready} aria-label="适合宽度" title="适合宽度" aria-pressed={fit === 'width'}
                    onClick={() => setFit('width')}><MoveHorizontal size={15}/></button>
            <button type="button" disabled={!ready} aria-label="适合页面" title="适合页面" aria-pressed={fit === 'page'}
                    onClick={() => setFit('page')}><Maximize size={14}/></button>
        </div>
    </div>;
}

function usePaneFit(containerRef: RefObject<HTMLElement>, {ready, controller}: PageControl, fit: FitMode) {
    useEffect(() => {
        const container = containerRef.current;
        if (!fit || !ready || !container) return;
        const applyFit = () => fit === 'width' ? controller.fitWidth() : controller.fitPage();
        applyFit();
        if (typeof ResizeObserver === 'undefined') return;
        let width = container.clientWidth;
        let height = container.clientHeight;
        let timer: number | undefined;
        const observer = new ResizeObserver(() => {
            if (width === container.clientWidth && height === container.clientHeight) return;
            width = container.clientWidth;
            height = container.clientHeight;
            window.clearTimeout(timer);
            timer = window.setTimeout(applyFit, 100);
        });
        observer.observe(container);
        return () => { observer.disconnect(); window.clearTimeout(timer); };
    }, [fit, ready, controller, containerRef]);
}

type ComparePaneProps = SpreadProps & {
    primaryRef: RefObject<HTMLElement>;
    primaryTitle: string;
    primaryAnnotations: ReaderAnnotation[];
    primaryZoom: number;
    renderer?: PdfRenderer;
    onPick(): void;
    onOpenReference?(): void;
    onClose(): void;
    onJump(page: number): void;
};

// Only the header is added for the primary document. Its existing PDF canvas,
// selection and annotation handlers remain mounted in ReaderWorkspaceView.
export function ComparePane({state, update, primary, peer, primaryRef, primaryTitle, primaryAnnotations, primaryZoom,
                             renderer, onPick, onOpenReference, onClose, onJump}: ComparePaneProps) {
    const {swapped, split} = state;
    const referenceRef = useRef<HTMLDivElement>(null);
    const {paper, source, error} = peer;
    const title = peer.sameBook ? primaryTitle : state.reference.kind === 'file' ? state.reference.file.name
        : paper?.metadata.title || paper?.fileName;
    const annotations = peer.sameBook ? primaryAnnotations : paper?.annotations;
    usePaneFit(primaryRef, primary, state.primaryFit);
    usePaneFit(referenceRef, peer, state.referenceFit);
    const resize = (value: number) => update({split: Math.max(32, Math.min(68, Math.round(value)))});

    return <>
        <header className="compare-heading compare-primary-heading" aria-label="主文献工具栏">
            <div className="compare-title">
                <span>主文献</span>
                <strong title={primaryTitle}>{primaryTitle}</strong>
            </div>
            <PaneToolbar side={swapped ? '右侧' : '左侧'} pane={primary} zoom={primaryZoom} fit={state.primaryFit}
                         setFit={primaryFit => update({primaryFit})} jump={onJump}/>
        </header>
        <div className="compare-divider" role="separator" aria-label="调整左右窗格宽度" tabIndex={0}
             aria-orientation="vertical" aria-valuemin={32} aria-valuemax={68} aria-valuenow={split}
             aria-valuetext={`左侧 ${split}%，右侧 ${100 - split}%`} title="拖动或按左右方向键调整，双击恢复等宽"
             onDoubleClick={() => resize(50)}
             onKeyDown={event => {
                 if (event.key === 'ArrowLeft') resize(split - 5);
                 else if (event.key === 'ArrowRight') resize(split + 5);
                 else if (event.key === 'Home') resize(32);
                 else if (event.key === 'End') resize(68);
                 else if (event.key === 'Enter') resize(50);
                 else return;
                 event.preventDefault();
             }}
             onPointerDown={event => {
                 if (event.button !== 0) return;
                 event.currentTarget.setPointerCapture(event.pointerId);
             }}
             onPointerMove={event => {
                 if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
                 const rect = event.currentTarget.parentElement?.getBoundingClientRect();
                 if (rect?.width) resize((event.clientX - rect.left) * 100 / rect.width);
             }}>
            <GripVertical size={14} aria-hidden="true"/>
        </div>
        <header className="compare-heading compare-reference-heading" aria-label="对照文献工具栏">
            <div className="compare-title">
                <span>对照</span>
                <button type="button" className="compare-paper-trigger" aria-label="更换对照文献" aria-haspopup="dialog"
                        title={title} onClick={event => { event.currentTarget.focus(); onPick(); }}>
                    <span>{title}</span><ChevronDown size={15}/>
                </button>
                {onOpenReference && <button type="button" aria-label="单独阅读对照文献" title="在阅读器中打开当前页"
                                              disabled={!peer.ready} onClick={onOpenReference}><BookOpen size={16}/></button>}
                <button type="button" aria-label="关闭对照文献" title="返回单栏阅读" onClick={onClose}><X size={16}/></button>
            </div>
            <PaneToolbar key={source?.sessionId ?? 'empty'} side={swapped ? '左侧' : '右侧'} pane={peer}
                         zoom={state.referenceZoom} fit={state.referenceFit} setFit={referenceFit => update({referenceFit})}
                         jump={page => peer.controller.jumpToPage(page)}/>
        </header>
        <section className="compare-reference" aria-label="对照文献" onWheel={event => {
            if (!(event.ctrlKey || event.metaKey) || !peer.ready) return;
            event.preventDefault();
            update({referenceFit: null});
            if (event.deltaY < 0) peer.controller.zoomIn();
            else peer.controller.zoomOut();
        }}>
            <div className="compare-reference-viewer" ref={referenceRef}>
                {error ? <ReaderErrorState title="无法打开对照文献" message={error} canRetry onRetry={peer.retry}/>
                    : source ? <DeferredPdfViewer key={source.sessionId} source={source}
                        annotations={annotations} controller={peer.controller} renderer={renderer}
                        onProgressChange={peer.progress} onLoadError={failure => peer.fail(source.sessionId, failure.message)}/>
                    : <p role="status">正在读取对照文献…</p>}
            </div>
            {annotations && source && !error && annotations.length > 0 ? (
                <details key={source.sessionId} className="compare-notes">
                    <summary>已有批注 · {annotations.length}（只读）</summary>
                    <ul>{annotations.map((record, index) => <li key={record.id ?? index}>
                        <button type="button" disabled={!peer.ready} onClick={() => peer.controller.jumpToPage(record.page)}>
                            第 {record.page} 页
                        </button>
                        {record.quote ? <blockquote>{record.quote}</blockquote> : null}
                        {record.text ? <p>{record.text}</p> : null}
                    </li>)}</ul>
                </details>
            ) : null}
        </section>
    </>;
}
