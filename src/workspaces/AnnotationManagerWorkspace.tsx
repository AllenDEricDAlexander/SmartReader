import {ArrowUpRight, ChevronDown, Download, FileText, Highlighter, NotebookPen, Search, Underline, X} from 'lucide-react';
import {type CSSProperties, useEffect, useId, useMemo, useRef, useState} from 'react';
import {isNote} from '../annotations/annotationModels';
import type {NotesExportSource} from '../library/exportPaperNotes';
import {BookList} from '../components/book-list/BookList';
import {formatDateTime, formatShortDate} from '../home/homeDisplayUtils';
import type {PersistedAnnotationRecord} from '../persistence/persistenceApi';
import './noteExport.css';

type AnnotationManagerWorkspaceProps = {
    title?: string;
    annotations: PersistedAnnotationRecord[];
    error: string | null;
    canOpenAnnotation(annotation: PersistedAnnotationRecord): boolean;
    onClose?(): void;
    onOpenAnnotation(annotation: PersistedAnnotationRecord): void;
    exportSources?: NotesExportSource[];
    exportSourcesError?: string | null;
    onExportNotes?(sources: NotesExportSource[]): Promise<boolean>;
};

const annotationKinds = {
    note: {label: '笔记', Icon: NotebookPen},
    highlight: {label: '高亮', Icon: Highlighter},
    underline: {label: '下划线', Icon: Underline},
} as const;

type AnnotationFilter = 'all' | PersistedAnnotationRecord['type'];

function matchesSearch(query: string, values: readonly (string | null | undefined)[]) {
    const haystack = values.filter(Boolean).join(' ').normalize('NFKC').toLocaleLowerCase();
    return query.normalize('NFKC').trim().toLocaleLowerCase().split(/\s+/).every(term => haystack.includes(term));
}

function documentName(annotation: PersistedAnnotationRecord) {
    return annotation.documentDisplayName || annotation.documentKey;
}

export function AnnotationManagerWorkspace({
                                               title = '批注管理',
                                               annotations,
                                               error,
                                               canOpenAnnotation,
                                               onClose,
                                               onOpenAnnotation,
                                               exportSources,
                                               exportSourcesError,
                                               onExportNotes,
                                           }: AnnotationManagerWorkspaceProps) {
    const notesOnly = title === '笔记管理';
    const itemLabel = notesOnly ? '笔记' : '批注';
    const [query, setQuery] = useState('');
    const [filter, setFilter] = useState<AnnotationFilter>('all');
    const [exportOpen, setExportOpen] = useState(false);
    const [exportQuery, setExportQuery] = useState('');
    const [selected, setSelected] = useState<Set<string>>(() => new Set());
    const [exporting, setExporting] = useState(false);
    const [exportMessage, setExportMessage] = useState<string | null>(null);
    const [exportError, setExportError] = useState<string | null>(null);
    const exportInFlight = useRef(false);
    const exportPanelId = useId();
    const searchId = useId();
    const contentRef = useRef<HTMLDivElement>(null);

    const groups = useMemo(() => {
        const filtered = annotations.filter(annotation =>
            (notesOnly || filter === 'all' || annotation.type === filter || (filter === 'note' && isNote(annotation))) &&
            matchesSearch(query, [
                annotation.text, annotation.quote, documentName(annotation), annotation.documentPath,
                annotationKinds[annotation.type]?.label, `第 ${annotation.page} 页`, `第${annotation.page}页`,
            ])
        ).sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
        const grouped = new Map<string, {name: string; entries: PersistedAnnotationRecord[]}>();
        for (const annotation of filtered) {
            const group = grouped.get(annotation.documentKey);
            if (group) group.entries.push(annotation);
            else grouped.set(annotation.documentKey, {name: documentName(annotation), entries: [annotation]});
        }
        return Array.from(grouped.entries());
    }, [annotations, query, filter, notesOnly]);
    const visibleCount = groups.reduce((count, [, group]) => count + group.entries.length, 0);
    const exportAvailable = Boolean(exportSources && onExportNotes);
    const filteredExportSources = exportSources?.filter(source => matchesSearch(exportQuery, [source.displayName, source.detail])) ?? [];
    const selectedSources = exportSources?.filter(source => selected.has(source.documentKey)) ?? [];
    const allVisibleSelected = filteredExportSources.length > 0 && filteredExportSources.every(source => selected.has(source.documentKey));
    const exportFeedback = exportError
        ? <p className="annotation-manager-error" role="alert">{exportError}</p>
        : exportMessage ? <p className="annotation-manager-status" role="status">{exportMessage}</p> : null;

    useEffect(() => {
        if (!exportSources) return;
        const available = new Set(exportSources.map((source) => source.documentKey));
        setSelected((current) => {
            const next = new Set([...current].filter((key) => available.has(key)));
            return next.size === current.size ? current : next;
        });
    }, [exportSources]);

    useEffect(() => {
        if (contentRef.current) contentRef.current.scrollTop = 0;
    }, [query, filter]);

    const exportSelected = async () => {
        if (!onExportNotes || !selectedSources.length || exportInFlight.current) return;
        exportInFlight.current = true;
        setExporting(true);
        setExportMessage(null);
        setExportError(null);
        try {
            if (await onExportNotes(selectedSources)) {
                setExportMessage('笔记 PDF 已导出。导出文件未加密，请妥善保存。');
            }
        } catch (failure) {
            setExportError(failure instanceof Error ? failure.message : '导出失败，请重试。');
        } finally {
            exportInFlight.current = false;
            setExporting(false);
        }
    };

    return (
        <section className="tool-workspace annotation-manager" aria-label={`${title}工作区`}>
            <header className="annotation-manager-header">
                <h1>{title}</h1>
                <div className="annotation-manager-actions">
                    {exportAvailable && (
                        <button type="button" className="annotation-manager-export-toggle"
                                aria-expanded={exportOpen} aria-controls={exportPanelId}
                                onClick={() => {
                                    setExportOpen(open => !open);
                                    if (contentRef.current) contentRef.current.scrollTop = 0;
                                }}>
                            <Download size={15} aria-hidden="true"/>
                            {exporting ? '正在导出…' : '导出笔记 PDF'}
                            <ChevronDown size={13} aria-hidden="true"/>
                        </button>
                    )}
                    {onClose ? (
                        <button type="button" className="annotation-manager-close" aria-label="返回首页" title="返回首页" onClick={onClose}>
                            <X size={18} aria-hidden="true"/>
                        </button>
                    ) : null}
                </div>
            </header>
            <div className="annotation-manager-toolbar">
                <div className="annotation-manager-toolbar-content">
                    <label className="annotation-manager-search" htmlFor={searchId}>
                        <Search size={16} aria-hidden="true"/>
                        <input id={searchId} type="search" aria-label={`搜索${itemLabel}`}
                               placeholder={`搜索${itemLabel}、摘录、文献或页码`}
                               value={query} onChange={event => setQuery(event.target.value)}/>
                    </label>
                    {!notesOnly && (
                        <select className="annotation-manager-filter" aria-label="筛选批注类型"
                                value={filter} onChange={event => setFilter(event.target.value as AnnotationFilter)}>
                            <option value="all">全部类型</option>
                            {Object.entries(annotationKinds).map(([kind, {label}]) => (
                                <option value={kind} key={kind}>{label}</option>
                            ))}
                        </select>
                    )}
                    <span className="annotation-manager-count" aria-live="polite">
                        {visibleCount === annotations.length ? `${annotations.length} 条${itemLabel}` : `${visibleCount} / ${annotations.length} 条${itemLabel}`}
                    </span>
                </div>
            </div>
            <div className="annotation-manager-scroll" ref={contentRef}>
                <div className="annotation-manager-content">
                    {exportAvailable && (
                        <section className="notes-export-panel" id={exportPanelId} aria-label="按文献导出笔记" hidden={!exportOpen}
                                 aria-busy={exporting}>
                            {exportOpen && <>
                                <div className="notes-export-heading">
                                    <h2>选择要导出的文献</h2>
                                    <span>{selectedSources.length} 篇已选</span>
                                </div>
                                <p className="notes-export-description">选择一篇或多篇文献，导出笔记、摘录和书签备注。PDF 不包含原文页面。</p>
                                <p className="notes-export-notice">加密文献需先解锁，导出文件不加密。请选择不存在的新文件名。</p>
                                {exportSourcesError && <p role="alert" className="annotation-manager-error">{exportSourcesError}</p>}
                                <div className="notes-export-controls">
                                    <label className="annotation-manager-search notes-export-search">
                                        <Search size={15} aria-hidden="true"/>
                                        <input type="search" aria-label="搜索导出文献" placeholder="搜索文献" value={exportQuery}
                                               onChange={event => setExportQuery(event.target.value)}/>
                                    </label>
                                    <button type="button" disabled={exporting || !filteredExportSources.length}
                                            onClick={() => setSelected(current => {
                                                const next = new Set(current);
                                                for (const source of filteredExportSources) {
                                                    if (allVisibleSelected) next.delete(source.documentKey);
                                                    else next.add(source.documentKey);
                                                }
                                                return next;
                                            })}>
                                        {allVisibleSelected ? '取消选择当前结果' : '选择当前全部结果'}
                                    </button>
                                </div>
                                {filteredExportSources.length > 0 ? (
                                    <div className="notes-export-list">
                                        <BookList compact showHeader={false} label="选择导出文献"
                                                  items={filteredExportSources.map(source => ({
                                                      key: source.documentKey,
                                                      name: source.displayName,
                                                      source,
                                                      subtitle: source.detail !== source.displayName ? source.detail : null,
                                                  }))}
                                                  columns={['selection', 'name']}
                                                  selection={{
                                                      selectedKeys: selected,
                                                      nameSelects: true,
                                                      itemLabel: item => `选择导出 ${item.name}`,
                                                      isDisabled: () => exporting,
                                                      onChange: (item, checked) => setSelected(current => {
                                                          const next = new Set(current);
                                                          if (checked) next.add(item.key);
                                                          else next.delete(item.key);
                                                          return next;
                                                      }),
                                                  }}/>
                                    </div>
                                ) : <p className="annotation-manager-empty">{exportSources?.length ? '没有匹配的文献。' : '暂无可导出的文献。'}</p>}
                                <div className="notes-export-actions">
                                    {exportOpen && exportFeedback}
                                    <button type="button" disabled={exporting} onClick={() => setExportOpen(false)}>收起</button>
                                    <button type="button" className="primary-action" disabled={!selectedSources.length || exporting}
                                            onClick={() => void exportSelected()}>
                                        <Download size={15} aria-hidden="true"/>
                                        {exporting ? '正在导出…' : `导出笔记 PDF（${selectedSources.length}）`}
                                    </button>
                                </div>
                            </>}
                        </section>
                    )}
                    {!exportOpen && exportFeedback}
                    {error && <p className="annotation-manager-error" role="alert">{error}</p>}
                    {groups.length > 0 ? (
                        <div className="annotation-manager-groups">
                            {groups.map(([key, group]) => (
                                <section className="annotation-manager-document" key={key} aria-label={group.name}>
                                    <header className="annotation-manager-document-heading">
                                        <FileText size={16} aria-hidden="true"/>
                                        <h2 title={group.name}>{group.name}</h2>
                                        <span>{group.entries.length} 条</span>
                                    </header>
                                    <div className="annotation-manager-entries">
                                        {group.entries.map((annotation, index) => (
                                            <AnnotationEntry key={annotation.id ?? `${annotation.createdAt}:${annotation.page}:${index}`}
                                                             annotation={annotation}
                                                             canOpen={canOpenAnnotation(annotation)}
                                                             onOpen={() => onOpenAnnotation(annotation)}/>
                                        ))}
                                    </div>
                                </section>
                            ))}
                        </div>
                    ) : !error ? (
                        <p className="annotation-manager-empty">
                            {annotations.length > 0 ? `没有匹配的${itemLabel}。` : `暂无${itemLabel}。阅读 PDF 时添加的${itemLabel}会显示在这里。`}
                        </p>
                    ) : null}
                </div>
            </div>
        </section>
    );
}

function AnnotationEntry({annotation, canOpen, onOpen}: {
    annotation: PersistedAnnotationRecord;
    canOpen: boolean;
    onOpen(): void;
}) {
    const {label, Icon} = annotationKinds[annotation.type] ?? {label: '批注', Icon: FileText};
    const note = annotation.text?.trim() ? annotation.text : null;
    const quote = annotation.quote?.trim() ? annotation.quote : null;
    const preview = note || quote || label;
    const location = `第 ${annotation.page} 页`;
    const action = canOpen ? '查看原文' : '无法打开';
    return (
        <article className="annotation-manager-entry" style={{'--annotation-ink': annotation.color} as CSSProperties}>
            {note && <p className="annotation-manager-note">{note}</p>}
            {quote && quote !== note && <blockquote className="annotation-manager-quote">{quote}</blockquote>}
            {!note && !quote && <p className="annotation-manager-blank">未填写内容</p>}
            <div className="annotation-manager-entry-header">
                <div className="annotation-manager-entry-meta">
                    <span className="annotation-manager-kind">
                        <Icon size={14} aria-hidden="true"/>
                        {annotation.type === 'note' && !quote ? '页面笔记' : label}
                    </span>
                    <span>{location}</span>
                    <time dateTime={annotation.updatedAt} title={formatDateTime(annotation.updatedAt)}>{formatShortDate(annotation.updatedAt)}</time>
                </div>
                <button type="button" className="annotation-manager-open"
                        disabled={!canOpen}
                        aria-label={`${action} ${preview.slice(0, 80)} · ${documentName(annotation)} · ${location}`}
                        title={canOpen ? undefined : '原文当前不可用，笔记内容仍可查看。'}
                        onClick={onOpen}>
                    {action}
                    {canOpen && <ArrowUpRight size={14} aria-hidden="true"/>}
                </button>
            </div>
        </article>
    );
}
