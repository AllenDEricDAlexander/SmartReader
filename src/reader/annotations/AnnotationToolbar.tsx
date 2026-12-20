import {Check, Copy, Ellipsis, ListFilter, Plus, Upload} from 'lucide-react';
import {useEffect, useRef, useState} from 'react';
import type {ReaderAnnotation} from '../../annotations/annotationModels';
import {exportAnnotations} from '../../annotations/annotationStore';

type AnnotationToolbarProps = {
    annotations: ReaderAnnotation[];
    bookmarksOpen: boolean;
    filter: string;
    filters: Record<string, string>;
    onFilterChange(value: string): void;
    onAddBookmark(): void | Promise<void>;
    onAddNote(): void | Promise<void>;
    onImportAnnotations(json: string): Promise<void>;
};

export function AnnotationToolbar({
    annotations, bookmarksOpen, filter, filters, onFilterChange, onAddBookmark, onAddNote, onImportAnnotations,
}: AnnotationToolbarProps) {
    const [open, setOpen] = useState(false);
    const [json, setJson] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [message, setMessage] = useState('');
    const more = useRef<HTMLButtonElement>(null);
    const tools = useRef<HTMLDivElement>(null);
    const saved = annotations.filter(item => item.id !== null);
    const action = bookmarksOpen ? '添加书签' : '添加页面笔记';

    useEffect(() => {
        if (!open) return;
        const dismiss = (event: PointerEvent) => {
            if (!tools.current?.contains(event.target as Node)) setOpen(false);
        };
        const escape = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                setOpen(false);
                more.current?.focus();
            }
        };
        document.addEventListener('pointerdown', dismiss);
        document.addEventListener('keydown', escape);
        return () => {
            document.removeEventListener('pointerdown', dismiss);
            document.removeEventListener('keydown', escape);
        };
    }, [open]);

    async function transfer(importing: boolean) {
        if (busy) return;
        setError('');
        setMessage('');
        setBusy(true);
        try {
            if (importing) {
                await onImportAnnotations(json);
                setJson('');
                onFilterChange('all');
                setMessage('已导入批注。');
            } else {
                await navigator.clipboard.writeText(exportAnnotations(saved));
                setMessage('已复制批注 JSON。');
            }
        } catch {
            setError(importing ? '导入失败，请检查批注 JSON 并重试。' : '复制失败，请检查剪贴板权限。');
        } finally {
            setBusy(false);
        }
    }

    return (
        <div className="annotation-toolbar">
            {!bookmarksOpen && <label className="annotation-filter" data-filtered={filter !== 'all'}
                                      title={`筛选批注 · ${filters[filter]}`}>
                <ListFilter size={16} aria-hidden="true"/>
                <select aria-label="筛选批注" value={filter} onChange={event => onFilterChange(event.target.value)}>
                    {Object.entries(filters).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
            </label>}
            <button type="button" aria-label={action} title={action}
                    onClick={() => void (bookmarksOpen ? onAddBookmark() : onAddNote())}>
                <Plus size={17} aria-hidden="true"/>
            </button>
            {!bookmarksOpen && <div ref={tools} className="annotation-more">
                <button ref={more} type="button" title="批注导入与导出" aria-label="批注导入与导出"
                        aria-expanded={open} onClick={() => {setOpen(!open); setMessage(''); setError('');}}>
                    <Ellipsis size={17} aria-hidden="true"/>
                </button>
                {open && <div className="annotation-transfer" role="group" aria-label="批注导入与导出">
                    <button type="button" disabled={busy || !saved.length} onClick={() => void transfer(false)}>
                        <Copy size={14}/>复制批注 JSON
                    </button>
                    <label>导入批注
                        <textarea aria-label="Annotation import JSON" value={json} disabled={busy}
                                  placeholder="粘贴批注 JSON" rows={3}
                                  onChange={event => {setJson(event.target.value); setError(''); setMessage('');}}/>
                    </label>
                    <button type="button" disabled={busy || !json.trim()} onClick={() => void transfer(true)}>
                        <Upload size={14}/>导入 JSON
                    </button>
                    {message && <p role="status"><Check size={14}/>{message}</p>}
                    {error && <p role="alert">{error}</p>}
                </div>}
            </div>}
        </div>
    );
}
