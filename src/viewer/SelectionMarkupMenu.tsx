import {Check, Highlighter, NotebookPen, PencilLine, Underline, X} from 'lucide-react';
import {useLayoutEffect, useRef, useState} from 'react';
import {selectionAnnotation} from '../annotations/annotationAnchors';
import {annotationColors, annotationKey, defaultAnnotationColor, type AnnotationKey, type ReaderAnnotation} from '../annotations/annotationModels';
import type {PageSelectionSnapshot} from './pdfSelection';
import type {ViewerSelectionKind} from './viewerTypes';
import './selectionMarkup.css';

type SelectionMarkupMenuProps = {
    selection: PageSelectionSnapshot;
    annotations: ReaderAnnotation[];
    pages: Map<number, HTMLElement>;
    container: HTMLElement;
    onApply(kind: ViewerSelectionKind, color: string): void;
    onOpenNote?(id: AnnotationKey): void;
    onDismiss(): void;
};

export function SelectionMarkupMenu({
    selection, annotations, pages, container, onApply, onOpenNote, onDismiss,
}: SelectionMarkupMenuProps) {
    const existing = selectionAnnotation(annotations, {
        page: selection.page, areas: selection.areas, type: 'note', quote: selection.selectedText,
    });
    const [color, setColor] = useState(existing?.color ?? defaultAnnotationColor);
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
            if (event.key === 'Escape') onDismiss();
        };
        const outside = (event: PointerEvent) => {
            if (!element.contains(event.target as Node) && !container.contains(event.target as Node)) onDismiss();
        };
        place();
        const observer = new ResizeObserver(place);
        observer.observe(container);
        observer.observe(element);
        container.addEventListener('scroll', place, {passive: true});
        document.addEventListener('keydown', escape);
        document.addEventListener('pointerdown', outside);
        return () => {
            observer.disconnect();
            container.removeEventListener('scroll', place);
            document.removeEventListener('keydown', escape);
            document.removeEventListener('pointerdown', outside);
        };
    }, [container, onDismiss, pages, selection]);

    return (
        <div ref={menu} className="selection-markup-menu" role="group" aria-label="标注所选文本"
             onMouseDown={event => event.preventDefault()}>
            <div className="selection-markup-colors">
                {annotationColors.map(option => (
                    <button key={option.value} type="button" aria-label={option.label} title={option.label}
                            aria-pressed={option.value === color} onClick={() => setColor(option.value)}>
                        <span style={{backgroundColor: option.value}}>
                            {option.value === color && <Check size={12} strokeWidth={3}/>}
                        </span>
                    </button>
                ))}
            </div>
            <div className="selection-markup-actions">
                <button type="button" title="高亮" aria-label="高亮" onClick={() => onApply('highlight', color)}>
                    <Highlighter size={16}/>
                </button>
                <button type="button" title="下划线" aria-label="下划线" onClick={() => onApply('underline', color)}>
                    <Underline size={16}/>
                </button>
                {existing && onOpenNote ? (
                    <button type="button" className="selection-write-note" onClick={() => onOpenNote(annotationKey(existing))}>
                        <PencilLine size={15}/>编辑笔记
                    </button>
                ) : (
                    <button type="button" className="selection-write-note" onClick={() => onApply('note', color)}>
                        <NotebookPen size={15}/>写笔记
                    </button>
                )}
                <button type="button" aria-label="取消标注" title="取消标注 (Esc)" onClick={onDismiss}>
                    <X size={15}/>
                </button>
            </div>
        </div>
    );
}
