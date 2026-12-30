import {ChevronDown, ChevronRight, ChevronsDown, ChevronsUp, FileText, ListTree, PencilLine, Plus, Search, X} from 'lucide-react';
import {type KeyboardEvent, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import type {ViewerOutlineItem} from '../viewer/viewerTypes';
import {ReaderDrawer} from './ReaderDrawer';
import type {ReaderOutline} from './hooks/useReaderOutline';
import {startOutlineDraft} from './outlineEditing';
import {canJumpToOutlineItem, findOutlineMatches} from './outlineSearch';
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
    const [query, setQuery] = useState('');
    const searchInput = useRef<HTMLInputElement>(null);
    const composing = useRef(false);
    const resultButtons = useRef(new Map<ViewerOutlineItem, HTMLButtonElement>());
    const matches = useMemo(() => findOutlineMatches(items ?? [], query), [items, query]);
    const availableMatches = matches.filter(({item}) => canJumpToOutlineItem(item, pageCount));
    const searching = query.trim().length > 0;
    useEffect(() => {
        setQuery('');
        composing.current = false;
    }, [items, documentTitle]);
    // Reset before the new tree is interactive so the first click on a
    // same-page chapter cannot be overwritten by a delayed load effect.
    useLayoutEffect(() => {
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
        if (!canJumpToOutlineItem(item, pageCount) || item.page === null) return;
        setPicked(item);
        onJumpToPage(item.page);
    };
    const clearSearch = () => {
        setQuery('');
        searchInput.current?.focus();
    };
    const focusResult = (index: number) => {
        const item = availableMatches[index]?.item;
        if (!item) return;
        const button = resultButtons.current.get(item);
        button?.focus();
        revealChapter(button ?? null);
    };
    const resultKeyDown = (event: KeyboardEvent<HTMLButtonElement>, item: ViewerOutlineItem) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        const index = availableMatches.findIndex(match => match.item === item);
        if (event.key === 'Enter') {
            event.preventDefault();
            jump(item);
        } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
            event.preventDefault();
            const last = availableMatches.length - 1;
            focusResult(event.key === 'Home' ? 0 : event.key === 'End' ? last :
                event.key === 'ArrowDown' ? (index + 1) % availableMatches.length :
                    (index - 1 + availableMatches.length) % availableMatches.length);
        }
    };
    const canEdit = Boolean(outline && !outline.loadFailed && pageCount && items);
    const edit = () => outline?.edit(startOutlineDraft(items ?? [], currentPage, selection.current));
    const hasBranches = Boolean(items?.some((item) => item.children.length > 0)) && !error;
    const actions = <div className="pdf-outline-actions" role="group" aria-label="目录展开控制">
        <button type="button" className="toolbar-icon-button" title="全部展开" aria-label="全部展开"
                disabled={!hasBranches || searching} onClick={() => setBranches(items ?? [], true)}>
            <ChevronsDown size={16}/>
        </button>
        <button type="button" className="toolbar-icon-button" title="全部折叠" aria-label="全部折叠"
                disabled={!hasBranches || searching} onClick={() => setBranches(items ?? [], false)}>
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
        {items?.length && !error ? <div className="outline-search" role="search" aria-label="目录查找">
            <div className="outline-search-field">
                <Search size={15} aria-hidden="true"/>
                <input ref={searchInput} type="search" aria-label="查找目录" placeholder="查找章节标题"
                       aria-describedby="outline-search-hint" aria-controls={searching ? 'outline-search-results' : undefined}
                       value={query} onChange={event => setQuery(event.target.value)}
                       onCompositionStart={() => { composing.current = true; }}
                       onCompositionEnd={() => { composing.current = false; }}
                       onKeyDown={event => {
                           if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) {
                               if (event.key === 'Escape') event.stopPropagation();
                               return;
                           }
                           if (!searching || !availableMatches.length) return;
                           if (event.key === 'Enter') {
                               event.preventDefault();
                               jump(availableMatches[0].item);
                           } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                               event.preventDefault();
                               focusResult(event.key === 'ArrowDown' ? 0 : availableMatches.length - 1);
                           }
                       }}/>
                {query && <button type="button" className="toolbar-icon-button" aria-label="清空目录查找"
                                  title="清空目录查找" onClick={clearSearch}><X size={14} aria-hidden="true"/></button>}
            </div>
            <p id="outline-search-hint" role={searching ? 'status' : undefined}>
                {searching ? `${matches.length} 个匹配，${availableMatches.length} 个可跳转` : '按标题查找任意层级章节'}
                {searching && availableMatches.length > 0 && <span>Enter 跳转 · ↑↓ 选择</span>}
            </p>
        </div> : null}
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
                        : searching ? <nav id="outline-search-results" aria-label="目录查找结果">
                            {matches.length ? <ol className="outline-search-results">
                                {matches.map(({item, ancestors}, index) => {
                                    const available = canJumpToOutlineItem(item, pageCount);
                                    const context = ancestors.map(ancestor => ancestor.title).join(' › ') || '顶层章节';
                                    const contextId = `outline-search-context-${index}`;
                                    const unavailableId = `outline-search-unavailable-${index}`;
                                    return <li key={item.id}>
                                        <button type="button" className="outline-search-target" disabled={!available}
                                                aria-label={item.page === null ? item.title : `${item.title}，第 ${item.page} 页`}
                                                aria-describedby={available ? contextId : `${contextId} ${unavailableId}`}
                                                aria-current={item === selection.current ? 'page' : undefined}
                                                title={`${context} › ${item.title}`}
                                                ref={button => {
                                                    if (button) resultButtons.current.set(item, button);
                                                    else resultButtons.current.delete(item);
                                                }}
                                                onClick={() => jump(item)} onKeyDown={event => resultKeyDown(event, item)}>
                                            <span className="outline-search-copy"><strong>{item.title}</strong>
                                                <small id={contextId}>{context}</small></span>
                                            <span className="outline-search-page">{item.page ?? '—'}</span>
                                        </button>
                                        {!available && <p id={unavailableId} className="outline-search-unavailable">
                                            {item.page === null ? '此目录项没有目标页' : '超出文档页数，请编辑目录校正页码'}
                                        </p>}
                                    </li>;
                                })}
                            </ol> : <div className="outline-search-empty">
                                <p>没有匹配的章节，试试其他标题关键词。</p>
                                <button type="button" className="toolbar-text-button" onClick={clearSearch}>显示完整目录</button>
                            </div>}
                        </nav> : <nav aria-label="章节导航">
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
    const outOfRange = item.page !== null && !canJumpToOutlineItem(item, pageCount);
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
