import {useLayoutEffect, useMemo, useState} from 'react';
import {createPortal} from 'react-dom';
import {annotationKey, type AnnotationKey, type HighlightAreaRecord, type ReaderAnnotation} from '../annotations/annotationModels';

type Mark = {annotation: ReaderAnnotation; area: HighlightAreaRecord; index: number};

type PdfHighlightsProps = {
    annotations: ReaderAnnotation[];
    pages: Map<number, HTMLElement>;
    selectedId?: AnnotationKey;
};

export function PdfHighlights({annotations, pages, selectedId}: PdfHighlightsProps) {
    const byPage = useMemo(() => {
        const result = new Map<number, Mark[]>();
        for (const annotation of annotations) {
            annotation.areas.forEach((area, index) => {
                const page = area.pageIndex + 1;
                const marks = result.get(page) ?? [];
                marks.push({annotation, area, index});
                result.set(page, marks);
            });
        }
        return result;
    }, [annotations]);

    return Array.from(byPage, ([number, marks]) => {
        const page = pages.get(number);
        return page ? <PageHighlights key={number} page={page} marks={marks} selectedId={selectedId}/> : null;
    });
}

function PageHighlights({page, marks, selectedId}: {page: HTMLElement; marks: Mark[]; selectedId?: AnnotationKey}) {
    const [layer] = useState(() => {
        const node = document.createElement('div');
        node.className = 'reader-highlight-layer';
        node.setAttribute('aria-hidden', 'true');
        return node;
    });

    useLayoutEffect(() => {
        // PDF.js clears a page's children on zoom and page eviction, often
        // reusing the very same page element. React owns only the layer contents.
        const attach = () => {
            if (layer.parentNode !== page) page.append(layer);
        };
        attach();
        const observer = new MutationObserver(attach);
        observer.observe(page, {childList: true});
        return () => {
            observer.disconnect();
            layer.remove();
        };
    }, [layer, page]);

    return createPortal(marks.map(({annotation, area, index}) => {
        const {color, type} = annotation;
        const id = annotationKey(annotation);
        return (
            <div key={`${id}-${index}`} data-annotation-id={id} data-selected={selectedId === id || undefined}
                 className={`reader-highlight reader-highlight-${type}`}
                 style={{
                     color, left: `${area.left}%`, top: `${area.top}%`, width: `${area.width}%`, height: `${area.height}%`,
                 }}/>
        );
    }), layer);
}
