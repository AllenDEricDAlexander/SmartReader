import {FileText, Search, X} from 'lucide-react';
import {type KeyboardEvent, type ReactNode, useEffect, useId, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import type {
    PersistedAnnotationRecord,
    PersistedBookmarkRecord,
    PersistedDocument,
} from '../persistence/persistenceApi';
import type {FavoriteDocument} from '../favorites/favoriteModels';
import {
    buildGlobalSearchResults,
    type GlobalSearchActiveSession,
    type GlobalSearchResult,
    type GlobalSearchSource,
} from './globalSearch';
import './globalSearch.css';

type GlobalSearchPanelProps = {
    libraryResults?: GlobalSearchResult[];
    loading?: boolean;
    open: boolean;
    query: string;
    recentDocuments: PersistedDocument[];
    favoriteDocuments: FavoriteDocument[];
    bookmarks: PersistedBookmarkRecord[];
    annotations: PersistedAnnotationRecord[];
    bookmarkError: string | null;
    annotationError: string | null;
    activeSession: GlobalSearchActiveSession | null;
    onQueryChange(query: string): void;
    onSelectResult(result: GlobalSearchResult): void;
    onClose(): void;
    onRetry?(): void;
};

const sourceLabels: Record<GlobalSearchSource, string> = {
    file: '文件',
    bookmark: '书签',
    annotation: '批注',
    fullText: '全文',
    library: '文献全文',
};
const focusRestoreMarker = 'globalSearchRestoreFocus';
const sources: GlobalSearchSource[] = ['file', 'bookmark', 'annotation', 'fullText', 'library'];
type SourceFilter = GlobalSearchSource | 'all';

export function GlobalSearchPanel({
    libraryResults,
    loading = false,
    open,
    query,
    recentDocuments,
    favoriteDocuments,
    bookmarks,
    annotations,
    bookmarkError,
    annotationError,
    activeSession,
    onQueryChange,
    onSelectResult,
    onClose,
    onRetry,
}: GlobalSearchPanelProps) {
    const inputRef = useRef<HTMLInputElement>(null);
    const dialogRef = useRef<HTMLElement>(null);
    const resultsRef = useRef<HTMLDivElement>(null);
    const composingRef = useRef(false);
    const previousFocusRef = useRef<HTMLElement | null>(null);
    const [sourceFilter, setSourceFilter] = useState<SourceFilter>('all');
    const keyboardHelpId = useId();
    const countHelpId = useId();
    const normalizedQuery = query.trim();
    const results = useMemo(
        () =>
            normalizedQuery ? [...(libraryResults ?? []), ...buildGlobalSearchResults({
                query,
                recentDocuments,
                favoriteDocuments,
                bookmarks,
                annotations,
                activeSession,
            })] : [],
        [activeSession, annotations, bookmarks, favoriteDocuments, query, recentDocuments, libraryResults, normalizedQuery],
    );
    const sourceCounts = useMemo(() => {
        const counts: Record<SourceFilter, number> = {
            all: results.length, file: 0, bookmark: 0, annotation: 0, fullText: 0, library: 0,
        };
        for (const result of results) {
            counts[result.source] += 1;
        }
        return counts;
    }, [results]);
    const visibleResults = sourceFilter === 'all'
        ? results
        : results.filter((result) => result.source === sourceFilter);
    const firstAvailableResult = visibleResults.find((result) => !result.missing);
    const availableCount = visibleResults.filter((result) => !result.missing).length;
    const providerErrors = [bookmarkError, annotationError].filter(
        (error): error is string => Boolean(error),
    );

    useEffect(() => {
        if (!open || !normalizedQuery) {
            setSourceFilter('all');
            composingRef.current = false;
        }
    }, [open, normalizedQuery]);

    useEffect(() => {
        if (!open) {
            return;
        }

        previousFocusRef.current =
            document.activeElement instanceof HTMLElement ? document.activeElement : null;
        inputRef.current?.focus();

        return () => {
            const previousFocus = previousFocusRef.current;
            previousFocusRef.current = null;

            if (previousFocus?.isConnected) {
                previousFocus.dataset[focusRestoreMarker] = 'true';
                previousFocus.focus();
                queueMicrotask(() => {
                    if (previousFocus.dataset[focusRestoreMarker] === 'true') {
                        delete previousFocus.dataset[focusRestoreMarker];
                    }
                });
            }
        };
    }, [open]);

    useEffect(() => {
        const dialog = dialogRef.current;
        const active = document.activeElement;
        if (open && dialog && (active === document.body || (active instanceof HTMLElement && active.matches(':disabled')))) {
            inputRef.current?.focus();
        }
    }, [loading, open, providerErrors.length, results]);

    useLayoutEffect(() => {
        if (open && resultsRef.current) {
            resultsRef.current.scrollTop = 0;
        }
    }, [normalizedQuery, open, sourceFilter]);

    const selectSource = (source: SourceFilter) => {
        setSourceFilter(source);
        inputRef.current?.focus();
    };

    const handleDialogKeyDown = (event: KeyboardEvent<HTMLElement>) => {
        if (composingRef.current || event.nativeEvent.isComposing || event.keyCode === 229) {
            return;
        }

        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            onClose();
            return;
        }

        if (event.key === 'Enter' && document.activeElement === inputRef.current) {
            event.preventDefault();
            if (firstAvailableResult) {
                resultsRef.current?.querySelector<HTMLButtonElement>('[data-first-available="true"]')
                    ?.scrollIntoView?.({block: 'nearest'});
                onSelectResult(firstAvailableResult);
            }
            return;
        }

        if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
            const resultButtons = Array.from(
                event.currentTarget.querySelectorAll<HTMLButtonElement>('.global-search-result:not(:disabled)'),
            );
            if (resultButtons.length > 0) {
                const active = document.activeElement;
                if (active === inputRef.current && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
                    event.preventDefault();
                    resultButtons[event.key === 'ArrowDown' ? 0 : resultButtons.length - 1]?.focus();
                    return;
                }
                const resultIndex = resultButtons.indexOf(active as HTMLButtonElement);
                if (resultIndex >= 0) {
                    event.preventDefault();
                    if (event.key === 'Home' || event.key === 'End') {
                        resultButtons[event.key === 'Home' ? 0 : resultButtons.length - 1]?.focus();
                    } else if (event.key === 'ArrowUp' && resultIndex === 0) {
                        inputRef.current?.focus();
                    } else {
                        const next = event.key === 'ArrowDown'
                            ? (resultIndex + 1) % resultButtons.length
                            : resultIndex - 1;
                        resultButtons[next]?.focus();
                    }
                    return;
                }
            }
        }

        if (event.key !== 'Tab') {
            return;
        }

        const focusableElements = getFocusableElements(event.currentTarget);

        if (focusableElements.length === 0) {
            return;
        }

        event.preventDefault();
        const activeIndex = focusableElements.indexOf(document.activeElement as HTMLElement);
        const currentIndex = activeIndex >= 0 ? activeIndex : 0;
        const nextIndex = event.shiftKey
            ? (currentIndex - 1 + focusableElements.length) % focusableElements.length
            : (currentIndex + 1) % focusableElements.length;

        focusableElements[nextIndex].focus();
    };

    if (!open) {
        return null;
    }

    return createPortal(
        <div className="global-search-overlay" role="presentation" onMouseDown={onClose}>
            <section
                ref={dialogRef}
                aria-label="全局搜索"
                aria-modal="true"
                className="global-search-dialog"
                data-has-query={Boolean(normalizedQuery)}
                role="dialog"
                onKeyDown={handleDialogKeyDown}
                onMouseDown={(event) => event.stopPropagation()}
            >
                <header className="global-search-header">
                    <h2>全局搜索</h2>
                    <button type="button" aria-label="关闭全局搜索" onClick={onClose}>
                        <X size={18} aria-hidden="true"/>
                    </button>
                </header>

                <label className="global-search-input">
                    <Search size={18} aria-hidden="true"/>
                    <input
                        ref={inputRef}
                        aria-label="全局搜索关键词"
                        aria-describedby={keyboardHelpId}
                        placeholder="搜索文件、书签、批注..."
                        type="search"
                        value={query}
                        onChange={(event) => onQueryChange(event.target.value)}
                        onCompositionStart={() => { composingRef.current = true; }}
                        onCompositionEnd={() => { composingRef.current = false; }}
                    />
                    {query ? (
                        <button type="button" className="global-search-clear" aria-label="清空搜索关键词"
                                onClick={() => {
                                    setSourceFilter('all');
                                    onQueryChange('');
                                    inputRef.current?.focus();
                                }}>
                            <X size={16} aria-hidden="true"/>
                        </button>
                    ) : null}
                </label>

                {normalizedQuery ? (
                    <div className="global-search-filters" role="group" aria-label="搜索来源">
                        {(['all', ...sources] as SourceFilter[]).map((source) => (
                            <button key={source} type="button" aria-pressed={sourceFilter === source}
                                    aria-label={`${source === 'all' ? '全部' : sourceLabels[source]}，显示 ${sourceCounts[source]} 条结果`}
                                    aria-describedby={countHelpId}
                                    onClick={() => selectSource(source)}>
                                <span>{source === 'all' ? '全部' : sourceLabels[source]}</span>
                                <span className="global-search-filter-count" aria-hidden="true">{sourceCounts[source]}</span>
                            </button>
                        ))}
                    </div>
                ) : null}

                <div ref={resultsRef} className="global-search-results" aria-busy={loading}>
                    {normalizedQuery && (visibleResults.length > 0 || !loading) ? (
                        <p className="global-search-summary" role="status" aria-live="polite" aria-atomic="true">
                            当前显示 {visibleResults.length} 条结果 · {availableCount} 条可打开
                            {sourceFilter !== 'all' ? ` · ${sourceLabels[sourceFilter]}` : ''}
                        </p>
                    ) : null}
                    {loading ? <p className="global-search-loading" role="status">正在加载搜索内容…</p> : null}
                    {providerErrors.length > 0 ? (
                        <div className="global-search-provider-errors" role="status">
                            {providerErrors.map((error) => (
                                <p key={error}>{error}</p>
                            ))}
                            {onRetry ? (
                                <button type="button" disabled={loading} onClick={() => {
                                    inputRef.current?.focus();
                                    onRetry();
                                }}>重试加载</button>
                            ) : null}
                        </div>
                    ) : null}
                    {!normalizedQuery ? (
                        <div className="global-search-empty">
                            <FileText size={20} aria-hidden="true"/>
                            <span>输入关键词搜索文件、书签、批注和当前文档全文。</span>
                        </div>
                    ) : visibleResults.length === 0 && loading ? null : visibleResults.length === 0 ? (
                        <div className="global-search-empty">
                            <FileText size={20} aria-hidden="true"/>
                            <span>没有找到匹配结果。</span>
                            {sourceFilter !== 'all' ? (
                                <>
                                    <span>试试其他来源，或返回全部结果。</span>
                                    <button type="button" onClick={() => selectSource('all')}>查看全部结果</button>
                                </>
                            ) : null}
                        </div>
                    ) : (
                        <>
                            {availableCount === 0 ? (
                                <p className="global-search-unavailable" role="status">匹配的文件均已缺失，暂时无法打开。</p>
                            ) : null}
                            {visibleResults.map((result) => (
                                <button
                                    key={result.id}
                                    type="button"
                                    className="global-search-result"
                                    data-first-available={result === firstAvailableResult || undefined}
                                    disabled={result.missing}
                                    onClick={() => onSelectResult(result)}
                                >
                                    <span className={`global-search-source ${result.source}`}>
                                        {sourceLabels[result.source]}
                                    </span>
                                    <span className="global-search-result-main">
                                        <strong title={result.title}>{highlightField(result.title, normalizedQuery)}</strong>
                                        <span title={result.subtitle}>{highlightField(result.subtitle, normalizedQuery)}</span>
                                        {result.matchText ? (
                                            <span className="global-search-match-context">
                                                {highlightField(result.matchText, normalizedQuery)}
                                            </span>
                                        ) : null}
                                    </span>
                                    <span className="global-search-action">
                                        {result.actionLabel}
                                        {result === firstAvailableResult ? <kbd aria-hidden="true">Enter</kbd> : null}
                                    </span>
                                </button>
                            ))}
                        </>
                    )}
                </div>
                <footer className="global-search-footer">
                    <p className="global-search-keyboard-help" id={keyboardHelpId}>
                        <span><kbd>↑</kbd><kbd>↓</kbd> 选择结果</span>
                        <span><kbd>Enter</kbd> 打开结果</span>
                        <span><kbd>Esc</kbd> 关闭</span>
                    </p>
                    <p className="global-search-count-help" id={countHelpId}>各来源有展示上限，可缩小关键词继续查找。</p>
                </footer>
            </section>
        </div>,
        document.body,
    );
}

function highlightField(value: string, query: string) {
    const matchIndex = query ? value.toLowerCase().indexOf(query.toLowerCase()) : -1;
    const start = value.length > 140 && matchIndex >= 0 ? Math.max(0, matchIndex - 28) : 0;
    const end = value.length > 140 ? Math.min(value.length, Math.max(start + 120, matchIndex + query.length + 48)) : value.length;
    const preview = `${start > 0 ? '…' : ''}${value.slice(start, end)}${end < value.length ? '…' : ''}`;

    if (preview === value && matchIndex < 0) {
        return value;
    }
    if (value.toLowerCase() === query.toLowerCase()) {
        return <mark className="global-search-match">{value}</mark>;
    }

    return <>
        <span className="global-search-result-label">{value}</span>
        <span className="global-search-visible-field" data-truncated={start > 0 || end < value.length || undefined}
              aria-hidden="true">{highlightMatches(preview, query)}</span>
    </>;
}

function highlightMatches(value: string, query: string) {
    if (!query) {
        return value;
    }
    const normalizedValue = value.toLowerCase();
    const normalizedQuery = query.toLowerCase();
    const parts: ReactNode[] = [];
    let cursor = 0;
    let index = normalizedValue.indexOf(normalizedQuery);
    while (index >= 0) {
        parts.push(value.slice(cursor, index));
        parts.push(<mark key={index} className="global-search-match">{value.slice(index, index + query.length)}</mark>);
        cursor = index + query.length;
        index = normalizedValue.indexOf(normalizedQuery, cursor);
    }
    parts.push(value.slice(cursor));
    return parts;
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
    return Array.from(
        container.querySelectorAll<HTMLElement>(
            'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])',
        ),
    )
        .filter((element) => element.getAttribute('aria-hidden') !== 'true')
        .sort((first, second) => first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
}
