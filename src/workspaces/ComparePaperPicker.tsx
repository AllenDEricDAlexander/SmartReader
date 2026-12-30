import {Columns2, FolderOpen, Search} from 'lucide-react';
import {type ChangeEvent, useLayoutEffect, useRef, useState} from 'react';
import {BookList} from '../components/book-list/BookList';
import {paperBookItem} from '../components/book-list/bookListAdapters';
import {useBookListPagination} from '../components/book-list/useBookListPagination';
import {LibraryDialog} from '../library/LibraryDialog';
import type {Paper} from '../library/libraryModels';
import {MAX_PDF_BYTES} from '../library/libraryService';
import {isBrowserPdfFile} from '../platform/browserFilePicker';
import './comparePaperPicker.css';

type ComparePaperPickerProps = {
    papers: Paper[];
    currentId: string;
    otherId: string;
    openIds?: readonly string[];
    onSelect(paperId: string): void;
    onSelectFile(file: File): void;
    onCompareCurrent?(): void;
    onClose(): void;
};

type FileFeedback = {kind: 'checking'} | {kind: 'error'; message: string};

function matchesQuery(paper: Paper, terms: readonly string[]) {
    if (!terms.length) return true;
    const {title, authors, journal, year, doi} = paper.metadata;
    const searchable = [title, paper.fileName, ...authors, journal, year, doi].join(' ').toLocaleLowerCase();
    return terms.every(term => searchable.includes(term));
}

function PaperDetails({paper, currentId, otherId, opened}: {
    paper: Paper;
    currentId: string;
    otherId: string;
    opened: boolean;
}) {
    const {authors, journal, year, doi} = paper.metadata;
    const metadata = [authors.join('、'), journal, year, doi].filter(Boolean).join(' · ');
    const selectedComparison = paper.id === currentId;
    const mainPaper = paper.id === otherId;
    return <>
        {metadata && <small title={metadata}>{metadata}</small>}
        {(selectedComparison || mainPaper || opened) && <span className="compare-paper-statuses">
            {selectedComparison && <span className="compare-paper-status is-current">已选对照</span>}
            {mainPaper && <span className="compare-paper-status">当前阅读</span>}
            {mainPaper && !selectedComparison && <span className="compare-paper-status">可对照本篇不同页</span>}
            {opened && !mainPaper && !selectedComparison && <span className="compare-paper-status">已打开</span>}
        </span>}
    </>;
}

export function ComparePaperPicker({papers, currentId, otherId, openIds, onSelect, onSelectFile,
                                    onCompareCurrent, onClose}: ComparePaperPickerProps) {
    const [query, setQuery] = useState('');
    const [fileFeedback, setFileFeedback] = useState<FileFeedback | null>(null);
    const searchRef = useRef<HTMLInputElement>(null);
    const fileInput = useRef<HTMLInputElement>(null);
    const fileRequest = useRef(0);
    const hadPickerFocus = useRef(false);
    const searchTerms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    const opened = new Set(openIds);
    // The caller supplies the current accessible papers. Derive the result and
    // visible page directly so a lock or removal never leaves a cached row.
    const rank = (id: string) => id === otherId ? 2 : Number(opened.has(id));
    const matched = papers.filter(paper => matchesQuery(paper, searchTerms))
        .sort((left, right) => rank(right.id) - rank(left.id));
    const page = useBookListPagination(matched, query.trim());

    // A pending file check belongs to this dialog and its current document pair.
    useLayoutEffect(() => {
        setFileFeedback(null);
        return () => { fileRequest.current += 1; };
    }, [currentId, otherId]);

    useLayoutEffect(() => {
        // An accessible row can disappear while focused (for example, when its
        // document is locked). Restore a useful focus target inside the dialog.
        if (hadPickerFocus.current && document.activeElement === document.body) searchRef.current?.focus();
    });

    function invalidateFileSelection() {
        fileRequest.current += 1;
        setFileFeedback(null);
    }

    async function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = '';
        invalidateFileSelection();
        if (!file) return;
        const request = fileRequest.current;
        if (!isBrowserPdfFile(file) || file.size === 0 || file.size > MAX_PDF_BYTES) {
            setFileFeedback({kind: 'error', message: '请选择非空且不超过 128 MB 的 PDF 文件。'});
            return;
        }
        setFileFeedback({kind: 'checking'});
        let header: string;
        try {
            const bytes = new Uint8Array(await file.slice(0, 1024).arrayBuffer());
            header = new TextDecoder().decode(bytes);
        } catch {
            if (request === fileRequest.current) {
                setFileFeedback({kind: 'error', message: '无法读取所选 PDF，请重新选择。'});
            }
            return;
        }
        if (request !== fileRequest.current) return;
        if (!header.includes('%PDF-')) {
            setFileFeedback({kind: 'error', message: '所选文件不是有效的 PDF，请重新选择。'});
            return;
        }
        setFileFeedback(null);
        onSelectFile(file);
    }

    return <div className="compare-paper-picker-boundary" onFocusCapture={() => {hadPickerFocus.current = true;}}
                onKeyDownCapture={event => {
                    if (event.nativeEvent.isComposing || event.keyCode === 229) {
                        event.stopPropagation();
                    } else if (event.ctrlKey || event.metaKey || event.altKey) {
                        // Preserve native text editing, while keeping workspace
                        // shortcuts from running behind the active dialog.
                        if (event.key === 'Tab') event.preventDefault();
                        event.stopPropagation();
                    }
                }}>
        <LibraryDialog title="选择对照文献" wide onClose={() => {
            invalidateFileSelection();
            onClose();
        }}>
            <div className="compare-paper-picker">
                <div className="compare-paper-picker-toolbar">
                    <div className="compare-paper-search">
                        <Search size={16} aria-hidden="true"/>
                        <input ref={searchRef} type="search" aria-label="搜索对比文献" data-autofocus value={query}
                               placeholder="标题、文件名、作者、期刊、年份或 DOI" onChange={event => setQuery(event.target.value)}/>
                    </div>
                    <input ref={fileInput} type="file" hidden accept=".pdf,application/pdf" aria-label="选择本地对照 PDF"
                           onChange={event => void handleFileChange(event)}/>
                    {onCompareCurrent && <button type="button" className="compare-paper-local"
                        title="对照当前 PDF 的不同页" onClick={() => {
                            invalidateFileSelection();
                            onCompareCurrent();
                        }}><Columns2 size={16} aria-hidden="true"/>对照本篇</button>}
                    <button type="button" className="compare-paper-local" title="打开本地 PDF，不导入文献库" onClick={() => {
                        invalidateFileSelection();
                        fileInput.current?.click();
                    }}><FolderOpen size={16} aria-hidden="true"/>打开本地 PDF</button>
                </div>
                {fileFeedback?.kind === 'checking' && <p role="status" className="compare-paper-checking">正在检查 PDF 文件…</p>}
                {fileFeedback?.kind === 'error' && <p role="alert" className="library-error compare-paper-file-error">{fileFeedback.message}</p>}
                {matched.length ? <BookList items={page.items.map(paperBookItem)} columns={['name']}
                    label="对比文献列表" compact showHeader={false} pagination={page.pagination} rowOpens
                    onOpen={item => {
                        invalidateFileSelection();
                        onSelect(item.source.id);
                    }} openLabel={item => `选择 ${item.name}`}
                    rowClassName={item => item.source.id === currentId ? 'compare-paper-current' : undefined}
                    renderNameDetails={item => <PaperDetails paper={item.source} currentId={currentId} otherId={otherId}
                        opened={opened.has(item.source.id)}/>}/>
                    : <p role="status" className="compare-paper-empty">{papers.length
                        ? '未找到匹配的文献，请尝试其他关键词。' : '暂无可访问的文献，可直接打开本地 PDF。'}</p>}
            </div>
        </LibraryDialog>
    </div>;
}
