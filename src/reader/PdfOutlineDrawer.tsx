import {ChevronDown, ChevronRight, ChevronsDown, ChevronsUp, FileText, ListTree, PencilLine, Plus} from 'lucide-react';
import {useEffect, useMemo, useState} from 'react';
import type {ViewerOutlineItem} from '../viewer/viewerTypes';
import {ReaderDrawer} from './ReaderDrawer';
import type {ReaderOutline} from './hooks/useReaderOutline';
import {startOutlineDraft} from './outlineEditing';
import {PdfOutlineEditor} from './PdfOutlineEditor';
import './pdfOutline.css';

type PdfOutlineDrawerProps = {
    open: boolean;
    documentTitle: string;
    items?: ViewerOutlineItem[];
    error?: string;
    pageCount?: number | null;
    outline?: ReaderOutline;
    currentPage: number;
    onJumpToPage(page: number): void;
    onClose(): void;
};

function branchIds(items: ViewerOutlineItem[]): string[] {
    return items.flatMap((item) => item.children.length > 0 ? [item.id, ...branchIds(item.children)] : []);
}

function chapterPath(items: ViewerOutlineItem[], matches: (item: ViewerOutlineItem, index: number) => boolean) {
    let index = 0;
    const path: ViewerOutlineItem[] = [];
    function visit(nodes: ViewerOutlineItem[]): boolean {
        for (const item of nodes) {
            path.push(item);
            if (matches(item, index++) || visit(item.children)) return true;
            path.pop();
        }
        return false;
    }
    visit(items);
    return path;
}

function revealChapter(button: HTMLButtonElement | null) {
    button?.scrollIntoView?.({block: 'nearest'});
}

type ChapterSelection = {
    current?: ViewerOutlineItem;
    collapsed?: ViewerOutlineItem;
    saved?: ViewerOutlineItem;
};

export function PdfOutlineDrawer({
                                     open,
                                     documentTitle,
                                     items: embedded,
                                     error: embeddedError,
                                     pageCount,
                                     outline,
                                     currentPage,
                                     onJumpToPage,
                                     onClose
                                 }: PdfOutlineDrawerProps) {
    const loading = outline && outline.custom === undefined && !outline.loadFailed;
    const items = loading ? undefined : outline?.custom ?? embedded;
    const error = loading || outline?.custom ? undefined : embeddedError;
    const savedIndex = outline?.savedIndex;
    const savedPath = useMemo(() => items && savedIndex !== undefined
        ? chapterPath(items, (_, index) => index === savedIndex) : [], [items, savedIndex]);
    const [picked, setPicked] = useState<ViewerOutlineItem>();
    const [expanded, setExpanded] = useState(() => new Set(items?.filter((item) => item.children.length > 0).map((item) => item.id)));
    useEffect(() => {
        setPicked(savedPath.at(-1));
        const initial = new Set(items?.filter(item => item.children.length > 0).map(item => item.id));
        for (const ancestor of savedPath.slice(0, -1)) initial.add(ancestor.id);
        setExpanded(initial);
    }, [items, savedPath]);
    const setBranches = (branches: ViewerOutlineItem[], expand: boolean) => {
        setExpanded((current) => {
            const next = new Set(current);
            for (const id of branchIds(branches)) {
                if (expand) next.add(id);
                else next.delete(id);
            }
            return next;
        });
    };
    const toggleBranch = (id: string) => setExpanded((current) => {
        const next = new Set(current);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
    });
    if (!open) return null;
    if (outline?.draft && pageCount) {
        return <PdfOutlineEditor draft={outline.draft} outline={outline} pageCount={pageCount}
                                 currentPage={currentPage} onJumpToPage={onJumpToPage}
                                 onClose={onClose}/>;
    }
    // Two chapters can start on the same page. Prefer the one the reader chose.
    const path = chapterPath(items ?? [], item => picked?.page === currentPage ? item === picked : item.page === currentPage);
    const selection: ChapterSelection = {
        current: path.at(-1),
        collapsed: path.slice(0, -1).find(item => !expanded.has(item.id)),
        saved: savedPath.at(-1),
    };
    const jump = (item: ViewerOutlineItem) => {
        if (item.page === null) return;
        setPicked(item);
        onJumpToPage(item.page);
    };
    const canEdit = Boolean(outline && !outline.loadFailed && pageCount && items);
    const edit = () => outline?.edit(startOutlineDraft(items ?? [], currentPage, selection.current));
    const hasBranches = Boolean(items?.some((item) => item.children.length > 0)) && !error;
    const actions = <div className="pdf-outline-actions" role="group" aria-label="目录展开控制">
        <button type="button" className="toolbar-icon-button" title="全部展开" aria-label="全部展开"
                disabled={!hasBranches} onClick={() => setBranches(items ?? [], true)}>
            <ChevronsDown size={16}/>
        </button>
        <button type="button" className="toolbar-icon-button" title="全部折叠" aria-label="全部折叠"
                disabled={!hasBranches} onClick={() => setBranches(items ?? [], false)}>
            <ChevronsUp size={16}/>
        </button>
    </div>;
    return <ReaderDrawer id="reader-outline" title="PDF 目录" icon={<ListTree size={16} aria-hidden="true"/>}
                         headerActions={actions} onClose={onClose}>
        <div className="pdf-outline-document" title={documentTitle}>
            <FileText size={14} aria-hidden="true"/><span>{documentTitle}</span>
            {outline?.custom && <small>自定义</small>}
            {canEdit && (items?.length || outline?.custom) ? (
                <button type="button" className="toolbar-text-button" onClick={edit} title="编辑目录">
                    <PencilLine size={14}/>编辑目录
                </button>
            ) : null}
        </div>
        <section className="pdf-outline-panel" aria-label="目录内容">
            {outline?.loadFailed && <div className="outline-load-error" role="alert">
                自定义目录读取失败，暂时显示内置目录。
                <button type="button" className="text-link-button" onClick={outline.load}>重试</button>
            </div>}
            {error ? <p role="alert">{error}</p>
                : !items ? <p role="status">正在读取目录…</p>
                    : items.length === 0 ? <p className="muted-copy">
                        {outline?.custom ? '自定义目录已清空。' : '此 PDF 没有内置目录。'}
                    </p>
                        : <nav aria-label="章节导航">
                            <ul className="pdf-outline-list">
                                {items.map((item) => <OutlineItem key={item.id} item={item} selection={selection}
                                                                  pageCount={pageCount} onJump={jump}
                                                                  expanded={expanded} onToggle={toggleBranch}
                                                                  onSetBranches={setBranches}/>)}
                            </ul>
                        </nav>}
            {canEdit && !items?.length && !outline?.custom ? <button type="button"
                className="outline-create" onClick={edit}><Plus size={15}/>新建目录</button> : null}
        </section>
    </ReaderDrawer>;
}

function OutlineItem({item, selection, pageCount, onJump, expanded, onToggle, onSetBranches}: {
    item: ViewerOutlineItem;
    selection: ChapterSelection;
    pageCount?: number | null;
    onJump(item: ViewerOutlineItem): void;
    expanded: ReadonlySet<string>;
    onToggle(id: string): void;
    onSetBranches(items: ViewerOutlineItem[], expand: boolean): void;
}) {
    const isExpanded = expanded.has(item.id);
    const hasChildren = item.children.length > 0;
    const outOfRange = item.page !== null && pageCount != null && item.page > pageCount;
    return <li>
        <div className="pdf-outline-row">
            {hasChildren ? <button type="button" className="pdf-outline-toggle"
                                   aria-label={`${isExpanded ? '收起' : '展开'} ${item.title}`}
                                   title={`${isExpanded ? '收起' : '展开'}（按住 Option/Alt 连同子目录）`}
                                   aria-expanded={isExpanded}
                                   onClick={(event) => event.altKey ? onSetBranches([item], !isExpanded) : onToggle(item.id)}>
                {isExpanded ? <ChevronDown size={14}/> : <ChevronRight size={14}/>}
            </button> : <span className="pdf-outline-spacer"/>}
            <button type="button" className="pdf-outline-target" disabled={item.page === null || outOfRange}
                    aria-label={item.page === null ? item.title : `${item.title}，第 ${item.page} 页`}
                    ref={item === selection.saved ? revealChapter : undefined}
                    aria-current={item === selection.current ? 'page' : item === selection.collapsed ? 'location' : undefined}
                    title={outOfRange ? '超出文档页数，请编辑目录校正页码' :
                        item.page === null ? `${item.title} · 此目录项没有文档内目标页` : `${item.title} · 第 ${item.page} 页`}
                    onClick={() => onJump(item)}>
                <span>{item.title}</span>{item.page !== null ? <small>{item.page}</small> : null}
            </button>
        </div>
        {hasChildren && isExpanded ? <ul className="pdf-outline-list pdf-outline-children">
            {item.children.map((child) => <OutlineItem key={child.id} item={child} selection={selection}
                                                       pageCount={pageCount} onJump={onJump}
                                                       expanded={expanded} onToggle={onToggle}
                                                       onSetBranches={onSetBranches}/>)}
        </ul> : null}
    </li>;
}
