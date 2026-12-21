import {Check, Highlighter, NotebookPen, PencilLine, Trash2, Underline, X} from 'lucide-react';
import {useLayoutEffect, useRef, useState} from 'react';
import {useMarkupEditor} from '../reader/annotations/NoteDrafts';
import {annotationColors, annotationKey, defaultAnnotationColor, type AnnotationKey, type MarkupChange, type ReaderAnnotation} from '../annotations/annotationModels';
import type {PageSelectionSnapshot} from './pdfSelection';
import type {ViewerSelectionKind} from './viewerTypes';
import './selectionMarkup.css';

type SelectionMarkupMenuProps = {
    selection: PageSelectionSnapshot;
    existing?: ReaderAnnotation;
    pages: Map<number, HTMLElement>;
    container: HTMLElement;
    onApply(kind: ViewerSelectionKind, color: string): void;
    onOpenNote?(id: AnnotationKey): void;
    onDismiss(): void;
};

export function SelectionMarkupMenu({
    selection, existing, pages, container, onApply, onOpenNote, onDismiss,
}: SelectionMarkupMenuProps) {
    const editor = useMarkupEditor(existing);
    const [confirmDelete, setConfirmDelete] = useState(false);
    const trash = useRef<HTMLButtonElement>(null);
    const [newColor, setNewColor] = useState(defaultAnnotationColor);
    const color = existing?.color ?? newColor;
    const style = existing && (existing.type === 'underline' ? 'underline' : 'highlight');
    const disabled = Boolean(existing && (!editor || editor.busy));
    const noteLabel = existing?.type === 'note' || existing?.id === null ? '编辑笔记'
        : editor?.hasText ? '编辑备注' : '添加备注';

    const draft = existing?.id === null;
    const deleteLabel = draft ? '放弃草稿' : '删除标记';
    const deletePrompt = draft ? '放弃这条笔记草稿？'
        : editor?.hasUnsavedText ? '删除标记及备注？未保存的修改也会丢失。'
        : '删除标记及其备注？';

    function cancelDelete() {
        setConfirmDelete(false);
        trash.current?.focus({preventScroll: true});
    }

    function changeMarkup(change: MarkupChange) {
        setConfirmDelete(false);
        // After a re-selection the native blue selection masks the new colour.
        window.getSelection()?.removeAllRanges();
        void editor?.change(change);
    }

    function applyStyle(type: 'highlight' | 'underline') {
        if (!existing) onApply(type, color);
        else if (style !== type) changeMarkup({type});
    }

    const menu = useRef<HTMLDivElement>(null);

    useLayoutEffect(() => {
        const element = menu.current;
        if (!element) return;
        // Position relative to the viewer, outside PDF.js pages. Keep controls
        // reachable for text near the page edge, at any zoom or drawer width.
        const place = () => {
            const bounds = container.getBoundingClientRect();
            const visible = selection.areas.flatMap(area => {
                const page = pages.get(area.pageIndex + 1)?.getBoundingClientRect();
                if (!page) return [];
                const left = page.left - bounds.left + page.width * area.left / 100;
                const top = page.top - bounds.top + page.height * area.top / 100;
                const bottom = top + page.height * area.height / 100;
                return bottom > 0 && top < bounds.height ? [{left, top, bottom}] : [];
            });
            element.style.visibility = visible.length ? 'visible' : 'hidden';
            if (!visible.length) return;
            const first = visible[0];
            const below = visible[visible.length - 1].bottom + 8;
            const maxTop = container.clientHeight - element.offsetHeight - 6;
            const maxLeft = container.clientWidth - element.offsetWidth - 6;
            const above = first.top - element.offsetHeight - 8;
            const top = below <= maxTop || above < 6 ? below : above;
            element.style.left = `${Math.max(6, Math.min(first.left, maxLeft))}px`;
            element.style.top = `${Math.max(6, Math.min(top, maxTop))}px`;
        };
        const escape = (event: KeyboardEvent) => {
            if (event.key !== 'Escape' || event.isComposing) return;
            if (confirmDelete) {
                event.preventDefault();
                event.stopPropagation();
                cancelDelete();
            } else onDismiss();
        };
        const outside = (event: PointerEvent) => {
            if (!element.contains(event.target as Node) && !container.contains(event.target as Node)) onDismiss();
        };
        place();
        const observer = new ResizeObserver(place);
        observer.observe(container);
        observer.observe(element);
        container.addEventListener('scroll', place, {passive: true});
        document.addEventListener('keydown', escape, confirmDelete);
        document.addEventListener('pointerdown', outside);
        return () => {
            observer.disconnect();
            container.removeEventListener('scroll', place);
            document.removeEventListener('keydown', escape, confirmDelete);
            document.removeEventListener('pointerdown', outside);
        };
    }, [container, onDismiss, pages, selection, confirmDelete]);

    return (
        <div ref={menu} className="selection-markup-menu" role="group" aria-label={existing ? '编辑标记' : '标注所选文本'}
             aria-busy={editor?.busy}
             onMouseDown={event => event.preventDefault()}>
            <div className="selection-markup-colors">
                {annotationColors.map(option => (
                    <button key={option.value} type="button" aria-label={option.label} title={option.label}
                            aria-pressed={option.value === color} disabled={disabled} onClick={() => {
                                if (!existing) setNewColor(option.value);
                                else if (option.value !== color) changeMarkup({color: option.value});
                            }}>
                        <span style={{backgroundColor: option.value}}>
                            {option.value === color && <Check size={12} strokeWidth={3}/>}
                        </span>
                    </button>
                ))}
            </div>
            <div className="selection-markup-actions">
                <button type="button" className="selection-style" title="高亮" aria-label="高亮"
                        aria-pressed={style && style === 'highlight'} disabled={disabled} onClick={() => applyStyle('highlight')}>
                    <Highlighter size={16}/>{existing && '高亮'}
                </button>
                <button type="button" className="selection-style" title="下划线" aria-label="下划线"
                        aria-pressed={style && style === 'underline'} disabled={disabled} onClick={() => applyStyle('underline')}>
                    <Underline size={16}/>{existing && '下划线'}
                </button>
                {existing && onOpenNote ? (
                    <button type="button" className="selection-write-note" onClick={() => onOpenNote(annotationKey(existing))}>
                        <PencilLine size={15}/>{noteLabel}
                    </button>
                ) : (
                    <button type="button" className="selection-write-note" onClick={() => onApply('note', color)}>
                        <NotebookPen size={15}/>写笔记
                    </button>
                )}
                {editor?.remove && (
                    <button type="button" ref={trash} className="selection-delete" disabled={disabled}
                            title={deleteLabel} aria-label={deleteLabel}
                            aria-expanded={editor.needsDeleteConfirmation ? confirmDelete : undefined}
                            onClick={() => {
                                if (editor.needsDeleteConfirmation) setConfirmDelete(value => !value);
                                else void editor.remove?.();
                            }}>
                        <Trash2 size={15}/>
                    </button>
                )}
                <button type="button" aria-label={existing ? '关闭标记工具' : '取消标注'} title="关闭 (Esc)" onClick={onDismiss}>
                    <X size={15}/>
                </button>
            </div>
            {confirmDelete && editor?.remove && (
                <div className="selection-delete-confirm" role="group" aria-label={deletePrompt}>
                    <span>{deletePrompt}</span>
                    <button type="button" autoFocus onClick={cancelDelete} disabled={disabled}>取消</button>
                    <button type="button" className="selection-delete" disabled={disabled}
                            onClick={() => void editor.remove?.()}>{draft ? '确认放弃' : '确认删除'}</button>
                </div>
            )}
            {editor?.error && <div className="selection-markup-error" role="alert">{editor.error}</div>}
        </div>
    );
}
